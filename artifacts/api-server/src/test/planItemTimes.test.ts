/**
 * A plan item's start is a true instant for a flight and the hour somebody wrote for a dinner, in one column.
 * domain/trips/services/PlanItemTime.ts decides which, and the plan routes, the timeline, the daily brief and the
 * Safe Return suggestion go by it. What nothing settles stays `unsettled`: its digits are shown, nothing is decided.
 *
 * Run: node --import tsx/esm --test src/test/planItemTimes.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { applyProposal } from "../compass/CompassAutopilotEngine.js";
import { cityTimezone, fixedCityTimezone, registerCityCoordinates } from "../compass/CompassGraphEngine.js";
import { buildTripCompassTodayProjection } from "../domain/trips/projections/TripCompassTodayProjection.js";
import { buildDailyBrief, unplannedDaysAhead } from "../lib/dailyBriefEngine.js";
import { shouldSuggest } from "../services/safeReturn/SafeReturnTriggerService.js";
import tripsRouter from "../routes/trips.js";
import planRouter from "../routes/plan.js";
import projectionsRouter from "../server/trips/readRoutes/tripProjections.js";
import dailyBriefRouter from "../routes/dailyBrief.js";
import safeReturnRouter from "../routes/safeReturn.js";
import reservationsRouter from "../routes/tripReservations.js";
import { _setTestOpenAI } from "../lib/openai.js";
import { endForPlan, planTimesForCreate, readTripZones, reviewAsWritten, withPlanTimes } from "../server/trips/planItemTimes.js";
import { extractReservations } from "../server/trips/integrationAdapters/reservationExtract.js";
import { reservationImportFixture } from "./helpers/reservationImportFixture.js";
import { clocksFor, digits, endInstant, exactly, isUnderWay, itemTime, knownMoments, momentIn, needsMoveEvidence, NO_ZONES, planItemTime, readTimeText, storedMs, timeFields, upNext, usableZone, withTypedMark, type BookingEvidence, type ItemTime, type PlanTimeEvidence, type TimeKind, type TripZones, daysInTheWay, overlapScales } from "../domain/trips/services/PlanItemTime.js";
import { hourClocks, planHourZone, reviewedTimes } from "../../../../travel-buddy-standalone/src/lib/bookingTime.ts";

const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const [ALICE, BOB, TRIP, BOOKING, OTHER_TRIP] = [id(1), id(2), id(3), id(4), id(5)];
const BKK = "Asia/Bangkok";
const at = (iso: string) => Date.parse(iso);

// ── The helper ───────────────────────────────────────────────────────────────

const NOTHING: PlanTimeEvidence = { bookings: new Map(), moves: new Map() };
const zones = (base: string | null, stages: TripZones["stages"] = []): TripZones => ({ base, stages });
const row = (o: Record<string, unknown> = {}) => ({ id: id(100), category: "activity", source_type: "manual", source_id: null, day_date: "2031-05-10", starts_at: "2031-05-10T19:00:00+00:00", ends_at: null, ...o });
const booking = (o: Partial<BookingEvidence> = {}): PlanTimeEvidence =>
  ({ bookings: new Map([[BOOKING, { startsAt: at("2031-05-10T19:00:00Z"), endsAt: null, text: null, endText: null, lost: false, ...o }]]), moves: new Map() });
const kindOf = (o: Record<string, unknown>, evidence = NOTHING) => planItemTime(row(o), evidence, zones(BKK)).kind;

describe("kind", () => {
  it("goes by the source of the row", () => {
    for (const source_type of ["layover_session", "layover_activity", "opportunity", "rent_buddy", "event", "trail", "roam"]) assert.equal(kindOf({ source_type }), "moment", source_type);
    for (const source_type of ["meetup", "place", "telegraph", "compass", "hidden_gem", "hidden_gem_by_submitter"]) assert.equal(kindOf({ source_type }), "written", source_type);
    assert.equal(kindOf({}), "written", "typed by hand, with its day");
    assert.equal(kindOf({ day_date: null }), "moment", "an accepted add_plan proposal: no form stores an hour without a day");
    assert.equal(kindOf({ day_date: null, starts_at: null }), "written", "no hour yet: one that is added comes from the form");
  });

  it("does not guess an unknown source, nor a row read without one", () => {
    for (const source_type of ["something_new", "", null, undefined]) assert.equal(kindOf({ source_type }), "unsettled", String(source_type));
  });

  it("reads a booking by its own text", () => {
    const b = { source_id: BOOKING };
    assert.equal(kindOf(b, booking()), "moment", "entered by hand");
    assert.equal(kindOf(b, booking({ text: "2031-05-10T19:00:00Z" })), "moment", "the text has an offset");
    assert.equal(kindOf(b, booking({ text: "2031-05-10T19:00" })), "written", "no offset: the digits were kept");
    assert.equal(kindOf({ ...b, starts_at: "2031-05-10T00:00:00+00:00" }, booking({ text: "2031-05-10" })), "day", "only a date");
    assert.equal(kindOf(b, booking({ text: "2031-05-10T15:00" })), "moment", "reviewed on the booking: the reviewed instant");
  });

  it("leaves a booking unsettled when it is gone, unread, of another trip, or does not account for the hour", () => {
    const b = { source_id: BOOKING };
    assert.equal(kindOf(b), "unsettled", "deleted, or of another trip");
    assert.equal(kindOf({ source_id: "not-a-booking" }, booking()), "unsettled");
    assert.equal(kindOf(b, { ...booking(), bookings: null }), "unsettled", "unread");
    assert.equal(kindOf(b, booking({ lost: true })), "unsettled", "pasted, and what was read from it is gone");
    assert.equal(kindOf(b, booking({ text: "10 May, 7 pm" })), "unsettled", "nobody can compare that text");
    assert.equal(kindOf({ ...b, starts_at: "2031-05-10T20:00:00+00:00" }, booking({ text: "2031-05-10T17:00", startsAt: at("2031-05-10T17:00:00Z") })), "unsettled", "the booking was imported again with another hour");
  });

  it("leaves a plan hour unsettled once its booking no longer accounts for it, also when that is an instant", () => {
    const b = { source_id: BOOKING };
    const changed = { startsAt: at("2031-05-10T09:00:00Z") };
    assert.equal(kindOf(b, booking({ ...changed, text: "2031-05-10T16:00:00+07:00" })), "unsettled", "imported again, now with an offset: the row still holds the old digits");
    assert.equal(kindOf(b, booking(changed)), "unsettled", "entered by hand: another hour was typed in the plan, or the booking was changed");
    assert.equal(kindOf(b, booking({ ...changed, text: "2031-05-11T02:00:00+07:00" })), "moment", "the text names this instant, whatever was reviewed since");
    assert.equal(kindOf({ ...b, starts_at: null }, booking(changed)), "unsettled", "no hour of its own");
  });

  it("reads the end of a booking by its own text", () => {
    const end = (o: Row, e: Partial<BookingEvidence>) => planItemTime(row({ source_id: BOOKING, starts_at: "2031-05-10T15:00:00+00:00", ...o }), booking({ startsAt: at("2031-05-10T15:00:00Z"), text: "2031-05-10T15:00", ...e }), zones(BKK));
    const told = (t: ReturnType<typeof end>) => [t.kind, t.endKind, t.shownEnd, endInstant(t)];
    assert.deepEqual(told(end({ ends_at: "2031-05-10T18:00:00+00:00" }, { endText: "2031-05-10T18:00" })), ["written", "written", "2031-05-10T18:00:00", "2031-05-10T11:00:00.000Z"], "CONTROL");
    assert.deepEqual(told(end({ ends_at: "2031-05-12T00:00:00+00:00" }, { endText: "2031-05-12" })), ["written", "day", null, null], "only a date: no midnight is its hour");
    assert.deepEqual(told(end({ ends_at: "2031-05-10T18:00:00+00:00" }, { startsAt: at("2031-05-10T08:00:00Z"), text: "2031-05-10T15:00:00+07:00", endText: "2031-05-10T18:00" })), ["unsettled", "unsettled", "2031-05-10T18:00:00", null], "nothing is known of the end of a row whose start is not accounted for");
    assert.deepEqual(told(end({ starts_at: "2031-05-10T08:00:00+00:00", ends_at: "2031-05-10T18:00:00+00:00" }, { startsAt: at("2031-05-10T08:00:00Z"), text: "2031-05-10T15:00:00+07:00", endText: "2031-05-10T18:00" })), ["moment", "written", "2031-05-10T18:00:00", "2031-05-10T11:00:00.000Z"], "18:00 in Bangkok, not at 01:00");
    assert.deepEqual(told(end({ ends_at: "2031-05-10T15:30:00+00:00" }, { endText: "2031-05-10T22:30:00+07:00" })), ["written", "moment", "2031-05-10T22:30:00", "2031-05-10T15:30:00.000Z"]);
    const reviewed = { ends_at: "2031-05-10T19:00:00+00:00" };
    assert.deepEqual(told(end(reviewed, { endsAt: at("2031-05-10T19:00:00Z"), endText: "2031-05-10T18:00" })), ["written", "unsettled", "2031-05-10T19:00:00", null], "a review stored it as digits or as an instant");
    assert.deepEqual(told(end(reviewed, { endText: "2031-05-10T18:00" })), ["written", "unsettled", "2031-05-10T19:00:00", null], "it is not the booking's");
    assert.equal(end({ ...reviewed, starts_at: "2031-05-10T08:00:00+00:00" }, { startsAt: at("2031-05-10T08:00:00Z"), endsAt: at("2031-05-10T19:00:00Z"), endText: null }).endKind, "moment", "both were reviewed");
  });

  it("does not take the end for an instant because the start was moved", () => {
    const moved: PlanTimeEvidence = { bookings: new Map(), moves: new Map([[id(100), new Set([at("2031-05-10T12:00:00Z")])]]), moveEnds: new Map() };
    const r = row({ starts_at: "2031-05-10T12:00:00+00:00", ends_at: "2031-05-10T21:00:00+00:00" });
    const t = planItemTime(r, moved, zones(BKK));
    assert.deepEqual([t.kind, t.endKind, endInstant(t)], ["moment", "written", "2031-05-10T14:00:00.000Z"]);
    assert.equal(planItemTime(r, { ...moved, moveEnds: new Map([[id(100), new Set([at("2031-05-10T21:00:00Z")])]]) }, zones(BKK)).endKind, "moment", "the move named it");
  });

  it("knows an accepted move by its instant, and nothing of the rest when the moves are unread", () => {
    const moved: PlanTimeEvidence = { bookings: new Map(), moves: new Map([[id(100), new Set([at("2031-05-10T19:00:00Z")])]]) };
    assert.equal(kindOf({}, moved), "moment");
    assert.equal(kindOf({ source_type: "something_new" }, moved), "moment");
    assert.equal(kindOf({ starts_at: "2031-05-10T18:00:00+00:00" }, moved), "written", "typed anew after the move");
    const unread = { ...NOTHING, moves: null };
    assert.equal(kindOf({}, unread), "unsettled");
    assert.equal(kindOf({ source_type: "event" }, unread), "moment", "a move decides nothing here");
    assert.equal(kindOf({ starts_at: null }, unread), "written", "no hour to doubt");
  });

  it("counts the first hour of what has no end as under way, but nothing of a journey", () => {
    const start = "2031-05-10T12:00:00+00:00", offset = { startsAt: at(start), text: "2031-05-10T19:00:00+07:00" };
    const on = (category: string, e: Partial<BookingEvidence>, after: number) => { const r = row({ source_id: BOOKING, category, starts_at: start }); return isUnderWay({ ...r, plan_time: planItemTime(r, booking({ ...offset, ...e }), zones(BKK)) }, at(start) + after * 60_000); };
    assert.deepEqual([on("activity", {}, 10), on("activity", {}, 61)], [true, false]);
    assert.equal(on("transport", { travels: true }, 10), false, "nobody knows how long the flight is in the air");
  });

  it("knows what is next also beside an hour that nobody can place, when that comes later on every clock", () => {
    const at0 = at("2031-05-10T00:00:00Z"), exact = (n: number, h: number) => ({ id: n, starts_at: digits(at0 + h * 3_600_000), plan_time: { ...planItemTime(row({}), NOTHING, zones(BKK)), start: { earliest: at0 + h * 3_600_000, latest: at0 + h * 3_600_000 } } });
    const vague = (h: number) => ({ ...exact(9, h), plan_time: { ...exact(9, h).plan_time, start: { earliest: at0 + (h - 14) * 3_600_000, latest: at0 + (h + 12) * 3_600_000 } } });
    const found = (rows: ReturnType<typeof exact>[]) => { const { next, sure } = upNext(rows, at0, at0 + 24 * 3_600_000); return [next?.id ?? null, sure]; };
    assert.deepEqual(found([exact(1, 3), vague(20)]), [1, true], "it begins six hours after midnight at the earliest");
    assert.deepEqual(found([exact(1, 3), vague(16)]), [1, false], "it can begin before the next one");
    assert.deepEqual(found([vague(20)]), [null, false], "nothing else is ahead: then it can fall into the time that is asked about");
    assert.deepEqual(found([exact(1, 3), vague(-13)]), [1, true], "over on every clock");
  });

  it("asks no move about an hour typed over that of a booking: its mark says that it came later", () => {
    const typed = { source_id: BOOKING, starts_at: withTypedMark("2031-05-10T19:00:00Z", { start: true, end: false }) };
    assert.equal(kindOf(typed, { ...booking(), moves: null }), "written", "the moves are unread");
    assert.equal(kindOf(typed, { ...booking(), moves: new Map([[id(100), new Set([at("2031-05-10T19:00:00Z")])]]) }), "written", "an earlier move named an instant with the same digits");
    assert.equal(kindOf({ source_id: BOOKING }, { ...booking({ text: "2031-05-10T19:00" }), moves: null }), "unsettled", "CONTROL: without the mark");
  });

  it("knows no end while the moves are unread, unless it is a moment without them", () => {
    const start = "2031-05-10T08:00:00+00:00", offered = { startsAt: at(start), text: "2031-05-10T15:00:00+07:00" };
    const tour = (ends_at: string, endText: string, o: Row = {}) => ({ r: row({ source_id: BOOKING, starts_at: start, ends_at, ...o }), e: booking({ ...offered, endText }) });
    const none: PlanTimeEvidence = { bookings: new Map(), moves: new Map() };
    const cases: Array<[string, { r: Row; e: PlanTimeEvidence }, TimeKind, TimeKind]> = [
      ["an end written beside a start with an offset", tour("2031-05-10T18:00:00+00:00", "2031-05-10T18:00"), "moment", "written"],
      ["an end typed in the plan beside such a start", tour("2031-05-10T18:30:00+00:00", "2031-05-10T18:00:00+07:00", { starts_at: withTypedMark("2031-05-10T08:00:00Z", { start: false, end: true }) }), "moment", "written"],
      ["only a date", tour("2031-05-11T00:00:00+00:00", "2031-05-11"), "moment", "day"],
      ["an end alone", { r: row({ starts_at: null, ends_at: "2031-05-10T21:00:00+00:00" }), e: none }, "written", "written"],
      ["CONTROL: an end with an offset", tour("2031-05-10T11:00:00+00:00", "2031-05-10T18:00:00+07:00"), "moment", "moment"],
      ["CONTROL: an event", { r: row({ source_type: "event", ends_at: "2031-05-10T21:00:00+00:00" }), e: none }, "moment", "moment"],
    ];
    for (const [name, { r, e }, kind, end] of cases) {
      const settled = end === "moment";
      const [known, unread] = [new Map(), null].map((moves) => planItemTime(r as never, { ...e, moves }, zones(BKK)));
      assert.deepEqual([known!.kind, known!.endKind], [kind, end], name);
      assert.deepEqual([unread!.kind, unread!.endKind], [kind, settled ? end : "unsettled"], `${name}, unread`);
      if (!settled) assert.deepEqual([exactly(unread!.end), endInstant(unread!)], [null, null], `${name}, unread: nobody rings then`);
      assert.equal(needsMoveEvidence(r as never, e), !settled, `${name}: the moves are asked only where they can change something`);
    }
  });
});

describe("zone and moment", () => {
  const start = (iso: string, zone: string) => exactly(itemTime("written", { starts_at: iso }, zones(zone)).start);

  it("reads both nights of a clock change as the app does", () => {
    assert.equal(start("2031-03-09T02:30:00+00:00", "America/New_York"), at("2031-03-09T07:30:00Z"), "skipped: one hour later, 03:30 EDT");
    assert.equal(start("2031-11-02T01:30:00+00:00", "America/New_York"), null, "twice: two moments");
    assert.equal(start("2031-11-02T02:30:00+00:00", "America/New_York"), at("2031-11-02T07:30:00Z"), "after it: EST");
    assert.equal(start("2031-10-05T02:15:00+00:00", "Australia/Lord_Howe"), at("2031-10-04T16:15:00Z"), "a clock that skips half an hour");
    assert.equal(momentIn("Pacific/Apia", at("2011-12-30T12:00:00Z")), null, "a day that never was");
    assert.equal(itemTime("written", { starts_at: "2031-03-09T02:30:00+00:00" }, zones("America/New_York")).shownStart, "2031-03-09T02:30:00", "shown as written");
  });

  it("never takes an unknown zone for UTC", () => {
    for (const bad of ["Mars/Phobos", "", "+07:00", null, undefined, 7]) assert.equal(usableZone(bad), null, String(bad));
    const t = planItemTime(row({ source_type: "meetup" }), NOTHING, NO_ZONES);
    assert.deepEqual(t.start, { earliest: at("2031-05-10T05:00:00Z"), latest: at("2031-05-11T07:00:00Z") });
    assert.equal(exactly(t.start), null);
    assert.equal(t.zone, null);
    assert.equal(t.shownStart, "2031-05-10T19:00:00");
    const flight = planItemTime(row({ source_type: "event", day_date: null }), NOTHING, NO_ZONES);
    assert.deepEqual([flight.zone, flight.day, flight.shownStart, exactly(flight.start)], [null, null, null, null], "it may have been typed");
    const copied = new Map([[id(77), { startsAt: at("2031-05-10T19:00:00Z"), endsAt: null }]]);
    assert.equal(exactly(planItemTime(row({ source_type: "event", source_id: id(77), day_date: null }), { ...NOTHING, copied }, NO_ZONES).start), at("2031-05-10T19:00:00Z"), "as its event has it: an exact time needs no zone");
  });

  it("takes the zone of the one stage that covers the hour", () => {
    const tokyo = { zone: "Asia/Tokyo", from: at("2031-05-10T00:00:00Z"), to: at("2031-05-12T00:00:00Z") };
    const zoneOf = (stages: TripZones["stages"], o = {}) => planItemTime(row({ source_type: "meetup", ...o }), NOTHING, zones(BKK, stages)).zone;
    assert.equal(zoneOf([tokyo]), "Asia/Tokyo");
    assert.equal(zoneOf([tokyo], { starts_at: "2031-05-20T19:00:00+00:00" }), BKK, "outside it: the trip's own");
    assert.equal(zoneOf([tokyo, { ...tokyo, zone: BKK }]), null, "two zones settle nothing");
    assert.equal(zoneOf([{ ...tokyo, zone: null }]), null, "a stage in a zone nobody knows is not the trip's zone");
    assert.equal(zoneOf([{ ...tokyo, to: null }]), "Asia/Tokyo", "an open end covers what follows");
    assert.equal(zoneOf([{ ...tokyo, from: null, to: null }]), BKK, "a stage without times covers nothing");
  });

  it("shows the written hours of a journey as they were written, and names no moment for them", () => {
    const stages = [{ zone: BKK, from: null, to: at("2031-05-10T04:00:00Z") }, { zone: "Asia/Tokyo", from: at("2031-05-10T08:00:00Z"), to: null }];
    const flight = { source_type: "place", category: "transport", starts_at: "2031-05-10T10:00:00+00:00", ends_at: "2031-05-10T18:00:00+00:00" };
    const t = planItemTime(row(flight), NOTHING, zones(BKK, stages));
    assert.deepEqual([t.zone, exactly(t.start), endInstant(t)], [BKK, null, null], "18:00 in Tokyo, or wherever it lands");
    assert.deepEqual([t.shownEnd, t.end], ["2031-05-10T18:00:00", { earliest: at("2031-05-10T04:00:00Z"), latest: at("2031-05-11T06:00:00Z") }], "somewhere on earth");
    const unknown = planItemTime(row(flight), NOTHING, zones(null, stages));
    assert.deepEqual([unknown.zone, exactly(unknown.start), endInstant(unknown)], [BKK, null, null], "nobody knows the clock between the stages");
    const both = planItemTime(row(flight), NOTHING, zones(BKK, [stages[1], { ...stages[1], zone: "Asia/Seoul" }, { ...stages[1], zone: BKK }]));
    assert.deepEqual([both.zone, exactly(both.end), endInstant(both)], [BKK, null, null], "it lies in one of several zones");
    const home = planItemTime(row({ ...flight, starts_at: "2031-05-11T10:00:00+00:00", ends_at: "2031-05-11T18:00:00+00:00" }), NOTHING, zones(BKK, [{ ...stages[1], to: at("2031-05-11T04:00:00Z") }]));
    assert.deepEqual([home.zone, endInstant(home)], ["Asia/Tokyo", null], "it lands after the last stage: nobody knows where");
  });

  it("has no exact start either where it may have been typed on another clock, whatever the dates of the stages say", () => {
    const evening = { starts_at: "2031-05-10T19:00:00+00:00", ends_at: "2031-05-10T21:00:00+00:00" }, tokyo = (from: string | null, to: string | null) => [{ zone: "Asia/Tokyo", from: from === null ? null : at(from), to: to === null ? null : at(to) }];
    const seen = (o: Record<string, unknown>, z: TripZones, e = NOTHING) => { const t = planItemTime(row({ ...evening, ...o }), e, z); return [t.shownStart?.slice(11, 16) ?? null, exactly(t.start), exactly(t.end)]; };
    const outbound = booking({ startsAt: at(evening.starts_at), endsAt: at(evening.ends_at), text: "2031-05-10T19:00", endText: "2031-05-10T21:00", travels: true } as Partial<BookingEvidence>);
    assert.deepEqual(seen({ source_id: BOOKING, category: "transport" }, zones(BKK), outbound), ["19:00", null, null], "the outbound flight leaves from home, which is on no list of the trip");
    assert.deepEqual(seen({ category: "transport" }, zones(BKK)), ["19:00", null, null], "typed by hand it is no better known");
    assert.deepEqual(seen({}, zones(BKK, tokyo("2031-05-10T00:00:00Z", null))), ["19:00", null, null], "dinner on the day of travel: in Bangkok before it, or in Tokyo after it");
    const typed = { source_type: "opportunity", starts_at: "2031-05-10T12:00:00+00:00", ends_at: "2031-05-10T14:00:00+00:00" };
    for (const [from, to] of [["2031-05-01T00:00:00Z", "2031-05-05T00:00:00Z"], ["2031-05-20T00:00:00Z", null], [null, null]]) assert.deepEqual(seen(typed, zones(BKK, tokyo(from!, to!))), ["19:00", null, null], `the dates ${from} to ${to} can have come later than the hour`);
    assert.deepEqual(seen({}, zones(BKK)), ["19:00", at("2031-05-10T12:00:00Z"), at("2031-05-10T14:00:00Z")], "CONTROL: one clock, and not a journey");
    assert.deepEqual(seen(typed, zones(BKK, [{ zone: BKK, from: null, to: null }])), ["19:00", at("2031-05-10T12:00:00Z"), at("2031-05-10T14:00:00Z")], "CONTROL");
  });

  it("ends an evening where it began, also when it runs past the end of its stage", () => {
    const evening = { source_type: "meetup", category: "dining", day_date: "2031-05-14", starts_at: "2031-05-14T21:00:00+00:00", ends_at: "2031-05-15T01:00:00+00:00" };
    const midnight = at("2031-05-14T15:00:00Z"); // in Tokyo
    const end = (z: TripZones) => { const t = planItemTime(row(evening), NOTHING, z); return [t.zone, endInstant(t)]; };
    const tokyo = { zone: "Asia/Tokyo", from: at("2031-05-12T00:00:00Z"), to: midnight };
    for (const base of [BKK, "America/New_York", null]) assert.deepEqual(end(zones(base, [tokyo])), ["Asia/Tokyo", null], `after the stage 01:00 can be on the trip's own clock too, trip zone ${base}`);
    assert.deepEqual(end(zones("Asia/Tokyo", [tokyo])), ["Asia/Tokyo", "2031-05-14T16:00:00.000Z"], "one clock");
    assert.deepEqual(end(zones(BKK, [tokyo, { zone: BKK, from: midnight, to: null }])), ["Asia/Tokyo", null], "another stage follows, and 01:00 can be there");
    assert.deepEqual(end(zones(BKK, [{ ...tokyo, from: midnight, to: null }])), [BKK, null], "before a new stage in which 01:00 can be");
    assert.deepEqual(end(zones(BKK, [{ ...tokyo, from: midnight + 2 * 3_600_000, to: null }])), [BKK, null], "or which has begun by then on the clock of the evening");
    assert.deepEqual(end(zones(BKK, [{ ...tokyo, from: midnight + 4 * 3_600_000, to: null }])), [BKK, null], "well before it, but another stage is on another clock");
    assert.deepEqual(end(zones(BKK, [{ zone: "Asia/Ho_Chi_Minh", from: midnight, to: null }])), [BKK, "2031-05-14T18:00:00.000Z"], "CONTROL: every clock of the trip shows the same");
    assert.deepEqual(end(zones(null, [{ ...tokyo, from: midnight, to: null }])), [null, null], "it began in a zone nobody knows");
    const concert = planItemTime(row({ ...evening, source_type: "event", starts_at: "2031-05-14T12:00:00+00:00", ends_at: "2031-05-14T16:00:00+00:00" }), NOTHING, zones(BKK, [tokyo]));
    assert.equal(concert.shownEnd, "2031-05-15T01:00:00");
  });

  it("takes the end of a stage for the start of the next one", () => {
    const change = at("2031-05-11T17:00:00Z");
    const t = planItemTime(row({ source_type: "event", day_date: null, starts_at: "2031-05-11T17:00:00+00:00" }), NOTHING, zones(null, [{ zone: BKK, from: null, to: change }, { zone: "Asia/Tokyo", from: change, to: null }]));
    assert.deepEqual([t.zone, t.day], ["Asia/Tokyo", "2031-05-12"]);
  });

  it("knows no end that lies before its start", () => {
    const moved: PlanTimeEvidence = { ...NOTHING, moves: new Map([[id(100), new Set([at("2031-05-10T15:00:00Z")])]]), moveEnds: new Map() };
    const t = planItemTime(row({ starts_at: "2031-05-10T15:00:00+00:00", ends_at: "2031-05-10T21:00:00+00:00" }), moved, zones(BKK)); // 19:00 to 21:00, moved to 22:00
    assert.deepEqual([t.shownStart, t.endKind, t.end, endInstant(t)], ["2031-05-10T22:00:00", "unsettled", null, null]);
    const short = planItemTime(row({ ends_at: "2031-05-10T19:00:00+00:00" }), NOTHING, zones(BKK));
    assert.deepEqual([short.endKind, exactly(short.end), endInstant(short)], ["written", at("2031-05-10T12:00:00Z"), null], "no timer runs from its start to its start");
  });

  it("names the end for a timer only where start and end are settled and the end is known exactly", () => {
    const end = (o: Record<string, unknown>, z: string | null = BKK) => endInstant(planItemTime(row({ source_type: "place", ends_at: "2031-05-10T21:00:00+00:00", ...o }), NOTHING, zones(z)));
    assert.equal(end({}), "2031-05-10T14:00:00.000Z");
    assert.equal(end({ source_type: "event" }), "2031-05-10T21:00:00.000Z");
    assert.equal(end({ source_type: "event" }, null), null, "an instant that may have been typed does too");
    for (const o of [{ starts_at: null }, { ends_at: null }, { source_type: "something_new" }]) assert.equal(end(o), null, JSON.stringify(o));
    assert.equal(end({}, null), null, "a written hour does");
    assert.equal(end({ starts_at: "2031-03-30T01:00:00Z", ends_at: "2031-03-30T02:30:00Z" }, "Europe/Berlin"), "2031-03-30T01:30:00.000Z", "skipped: one hour later, 03:30");
    assert.equal(end({ starts_at: "2031-10-26T01:00:00Z", ends_at: "2031-10-26T02:30:00Z" }, "Europe/Berlin"), null, "twice: two moments, and a timer for one of them could be an hour off");
    assert.equal(end({ starts_at: "2031-10-26T01:00:00Z", ends_at: "2031-10-26T03:00:00Z" }, "Europe/Berlin"), "2031-10-26T02:00:00.000Z", "after it: once");
  });

  it("puts a booking on the day of the hour it shows", () => {
    const b = { source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T20:00:00+00:00" }; // the day in UTC: the trip had no zone of its own
    const held = booking({ startsAt: at("2031-05-10T20:00:00Z") });
    const t = planItemTime(row(b), held, zones(BKK));
    assert.deepEqual([t.kind, t.day, t.shownStart], ["moment", "2031-05-11", "2031-05-11T03:00:00"]);
    assert.equal(planItemTime(row(b), held, NO_ZONES).day, "2031-05-10", "no zone: the day it was given");
    assert.equal(planItemTime(row({ ...b, source_type: "event" }), NOTHING, zones(BKK)).day, "2031-05-10", "a day somebody chose for an event stays");
    assert.equal(planItemTime(row(b), booking(), zones(BKK)).day, "2031-05-10", "unsettled: its stored day");
  });

  it("shows an unsettled hour as stored, on its day, and lets nobody decide from it", () => {
    const t = planItemTime(row({ source_type: "something_new", day_date: null, ends_at: "2031-05-10T21:00:00+00:00" }), NOTHING, zones(BKK));
    assert.deepEqual({ ...t, order: null }, { kind: "unsettled", endKind: "unsettled", zone: null, day: "2031-05-10", shownStart: "2031-05-10T19:00:00", shownEnd: "2031-05-10T21:00:00", start: null, end: null, order: null });
    assert.equal(planItemTime(row({ source_type: "something_new", day_date: "2031-05-11" }), NOTHING, zones(BKK)).day, "2031-05-11");
  });

  it("puts a booking without an offset on the day of its digits", () => {
    const wrongDay = { source_id: BOOKING, day_date: "2031-05-09", starts_at: "2031-05-10T00:00:00+00:00" }; // how a New York trip stored it
    const t = planItemTime(row(wrongDay), booking({ text: "2031-05-10" }), zones("America/New_York"));
    assert.deepEqual([t.kind, t.day, t.shownStart, t.start], ["day", "2031-05-10", null, null]);
  });

  it("reads time text", () => {
    assert.equal(readTimeText("2031-05-10T19:00:00.123+07")?.instantMs, at("2031-05-10T12:00:00Z"));
    assert.equal(readTimeText("2031-05-10 19:00-0330")?.instantMs, at("2031-05-10T22:30:00Z"));
    assert.equal(storedMs("2031-05-10T19:00:00"), at("2031-05-10T19:00:00Z"), "the database reads it as UTC");
    for (const bad of ["2031-02-30T10:00", "2031-05-10T24:00", "10 May", "", null, 5]) assert.equal(readTimeText(bad), null, String(bad));
    assert.equal(digits(at("2031-05-10T19:00:00Z")), "2031-05-10T19:00:00");
  });
});

// ── The whole table ──────────────────────────────────────────────────────────

/**
 * Kind x place in the trip x zone known, unknown or unread x start or end x journey or not x own or withheld.
 * In every layout one stage ends on 14 May at 09:00Z: 18:00 in Tokyo, 16:00 in Bangkok, 10:00 in London.
 */
describe("the table of zones, ends and timers", () => {
  const [TYO, LDN] = ["Asia/Tokyo", "Europe/London"];
  const [S, E, H] = [at("2031-05-12T00:00:00Z"), at("2031-05-14T09:00:00Z"), 3_600_000];
  const stage = (zone: string | null, from: number | null, to: number | null) => ({ zone, from, to });
  const trips: Record<string, TripZones> = {
    last: zones(LDN, [stage(TYO, S, E)]), // nothing follows but the trip's own zone
    gap: zones(LDN, [stage(TYO, S, E), stage(BKK, E + 24 * H, null)]),
    shortGap: zones(LDN, [stage(TYO, S, E), stage(BKK, E + H, null)]),
    west: zones(LDN, [stage(TYO, S, E), stage(BKK, E, null)]),
    east: zones(LDN, [stage(BKK, S, E), stage(TYO, E, null)]),
    sameClock: zones(LDN, [stage(BKK, S, E), stage("Asia/Ho_Chi_Minh", E, null)]),
    overlap: zones(LDN, [stage(BKK, S, E), stage(TYO, E - H, null)]),
    ownEast: zones(TYO, [stage(BKK, S, E)]),
    noOwn: zones(null, [stage(TYO, S, E)]),
    unknown: zones(LDN, [stage(null, S, E)]),
    unread: NO_ZONES,
    oneClock: zones(BKK, [stage("Asia/Ho_Chi_Minh", S, E), stage(BKK, null, null)]),
  };
  const zoneOf = (kind: TimeKind, iso: string, trip: string) => itemTime(kind, { starts_at: iso }, trips[trip]).zone;

  it("has one zone for every instant", () => {
    const [last, gap, shortGap, west, east, noOwn, unknown, unread] = ["last", "gap", "shortGap", "west", "east", "noOwn", "unknown", "unread"];
    const cells: Array<[string, Record<string, string | null>]> = [
      ["2031-05-11T23:59:00Z", { [last]: LDN, [gap]: LDN, [west]: LDN, [east]: LDN, [noOwn]: null, [unknown]: LDN, [unread]: null }], // before the first stage
      ["2031-05-12T00:00:00Z", { [last]: TYO, [gap]: TYO, [west]: TYO, [east]: BKK, [noOwn]: TYO, [unknown]: null, [unread]: null }], // its start
      ["2031-05-14T08:59:00Z", { [last]: TYO, [gap]: TYO, [west]: TYO, [east]: BKK, [noOwn]: TYO, [unknown]: null, [unread]: null }], // inside
      ["2031-05-14T08:30:00Z", { overlap: null, oneClock: "Asia/Ho_Chi_Minh" }], // in two stages at once: on two clocks, or on clocks that show the same
      ["2031-05-14T09:00:00Z", { [last]: TYO, [gap]: TYO, [shortGap]: TYO, [west]: BKK, [east]: TYO, [noOwn]: TYO, [unknown]: null, [unread]: null }], // its end
      ["2031-05-14T09:01:00Z", { [last]: LDN, [gap]: LDN, [shortGap]: LDN, [west]: BKK, [east]: TYO, [noOwn]: null, [unknown]: LDN, [unread]: null }], // after it, or in the gap
      ["2031-05-20T09:00:00Z", { [last]: LDN, [gap]: BKK, [west]: BKK, [east]: TYO, [noOwn]: null, [unknown]: LDN, [unread]: null }],
    ];
    for (const [iso, expected] of cells) for (const [trip, zone] of Object.entries(expected)) assert.equal(zoneOf("moment", iso, trip), zone, `${iso} ${trip}`);
  });

  it("has one zone for every written hour, or says that it has none", () => {
    const cells: Array<[string, Record<string, string | null>]> = [
      ["2031-05-12T00:30", { last: LDN, west: LDN, unread: null }], // 23:30Z on the 11th in London
      ["2031-05-12T08:59", { last: null, noOwn: null, unread: null }], // before the start in Tokyo, and in London the trip is in Tokyo by then
      ["2031-05-12T09:00", { last: TYO, west: TYO, noOwn: TYO, unknown: null, unread: null }], // its start
      ["2031-05-14T15:59", { last: TYO, west: TYO, east: BKK, sameClock: BKK, overlap: null, unread: null }], // in the overlap the trip is in two zones
      ["2031-05-14T16:00", { west: null, east: BKK, sameClock: "Asia/Ho_Chi_Minh" }], // the end in Bangkok, or the start there
      ["2031-05-14T17:00", { last: TYO, west: null, shortGap: null, east: null }], // two clocks show it, or (going east) none
      ["2031-05-14T18:00", { last: TYO, gap: TYO, shortGap: null, west: null, east: TYO, ownEast: null, noOwn: TYO, unknown: null, unread: null }], // the end in Tokyo; at home there the stage in Bangkok ends just then
      ["2031-05-14T18:01", { last: LDN, gap: LDN, shortGap: BKK, west: BKK, east: TYO, ownEast: TYO, noOwn: null, unread: null }],
    ];
    for (const [iso, expected] of cells) for (const [trip, zone] of Object.entries(expected)) assert.equal(zoneOf("written", iso, trip), zone, `${iso} ${trip}`);
    for (const kind of ["day", "unsettled"] as const) for (const trip of Object.keys(trips)) assert.equal(zoneOf(kind, "2031-05-14T18:00", trip), null, kind);
  });

  it("rings a timer at the end, or offers none", () => {
    const dinner = (from: string, to: string, trip: string, o: Row = {}, kind: TimeKind = "written", endKind: TimeKind = kind, came = false) =>
      endInstant(itemTime(kind, { category: "dining", starts_at: `2031-05-14T${from}`, ends_at: `2031-05-14T${to}`, ...o }, trips[trip], endKind, o.category === "transport", { start: came, end: came }))?.slice(11, 16) ?? null;
    const travels = { category: "transport" };
    assert.equal(dinner("07:00", "09:30", "last"), null, "in Tokyo, or at home: the trip has both clocks");
    assert.equal(dinner("07:00", "09:30", "oneClock"), "02:30", "CONTROL: every clock of the trip reads it alike");
    for (const trip of ["last", "gap", "west", "shortGap", "unknown", "unread"]) assert.equal(dinner("18:00", "20:00", trip), null, `${trip}: it begins exactly as a stage ends, and 20:00 can be on another clock`);
    assert.equal(dinner("16:00", "18:00", "last"), null, "it ends exactly then in Tokyo, or eight hours later at home in London");
    assert.equal(dinner("08:00", "10:00", "last"), null, "in Tokyo, or at home just as the stage ends");
    assert.equal(dinner("13:00", "15:00", "ownEast"), null, "in Bangkok, or at home in Tokyo");
    assert.equal(dinner("16:00", "18:00", "last", travels), null, "18:00 in Tokyo or at home in London");
    assert.equal(dinner("16:00", "18:00", "noOwn", travels), null, "or on the trip's own clock, which nobody knows");
    assert.equal(dinner("08:00", "12:00", "noOwn", { ...travels, starts_at: "2031-05-13T08:00", ends_at: "2031-05-13T12:00" }), null, "a train inside the stage, or a flight out of it: the stage it leaves says nothing of where it arrives");
    assert.equal(dinner("15:00", "20:00", "west", travels), null, "from Tokyo it can land in Bangkok, or change planes in Hong Kong");
    assert.equal(dinner("16:30", "20:00", "west", travels), null, "it can have left Bangkok itself");
    assert.equal(dinner("09:00Z", "20:00", "west", {}, "moment", "written"), null, "as one stage ends and the next begins: whose 20:00?");
    assert.equal(dinner("00:00Z", "09:30", "oneClock", {}, "moment", "written"), "02:30", "CONTROL: only one clock");
    for (const trip of Object.keys(trips)) for (const o of [{}, travels]) {
      assert.equal(dinner("09:00Z", "11:00Z", trip, o, "moment", "moment", true), "11:00", "what came as an exact time needs no zone");
      assert.equal(dinner("09:00Z", "11:00Z", trip, o, "moment"), trip === "oneClock" && o !== travels ? "11:00" : null, `${trip}: an instant that may have been typed does`);
      for (const [kind, endKind] of [["day", "moment"], ["unsettled", "unsettled"], ["written", "day"], ["moment", "day"], ["moment", "unsettled"], ["day", "written"]] as const) assert.equal(dinner("09:00Z", "11:00Z", trip, o, kind, endKind), null, `${kind} ${endKind}`);
    }
  });

  /** Every half hour from the 11th to the 16th. */
  const times: number[] = []; for (let ms = at("2031-05-11T00:00:00Z"); ms < at("2031-05-16T00:00:00Z"); ms += H / 2) times.push(ms);
  const shownAs = (ms: number, trip: string) => itemTime("moment", { starts_at: digits(ms) }, trips[trip]);

  it("never rings at another moment than the end of what was written on the clock of that moment", () => {
    let rings = 0;
    for (const trip of Object.keys(trips)) for (const ms of times) for (const [category, hours] of [["dining", 2], ["transport", 2], ["transport", 9]] as const) {
      const began = shownAs(ms, trip); const ends = ms + hours * H;
      if (!began.zone) continue; // nobody can write on a clock that is not there: such trips are in the table below
      const landed = category === "dining" ? digits(ends + (storedMs(began.shownStart)! - ms)) : shownAs(ends, trip).shownStart;
      if (!landed || landed < began.shownStart!) continue; // the database takes no end before its start
      const rung = endInstant(itemTime("written", { category, starts_at: began.shownStart, ends_at: landed }, trips[trip]));
      if (rung !== null) { rings++; assert.equal(rung, new Date(ends).toISOString(), `${trip} ${category} ${began.shownStart} to ${landed}`); }
    }
    assert.ok(rings > 200, `CONTROL: ${rings} timers`);
  });

  /**
   * The rule once more, in another way than the code has it: a list of what every clock shows at every half hour. An hour
   * is one moment when every clock of the trip names the same. What a form may STORE is more: `meant` has, for each
   * written hour, only the clocks on which it can have been typed.
   */
  const LA = "America/Los_Angeles", IST = "Asia/Kolkata", HAN = "Asia/Ho_Chi_Minh";
  const days: number[] = []; for (let ms = at("2031-05-07T00:00:00Z"); ms < at("2031-05-20T00:00:00Z"); ms += H / 2) days.push(ms);
  const shows = new Map([TYO, LDN, BKK, LA, IST, HAN].map((zone) => {
    const clock = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "medium" }); // 2031-05-14 18:00:00
    const seen = new Map<string, number[]>();
    for (const ms of days) { const wall = clock.format(ms).replace(" ", "T"); seen.set(wall, [...(seen.get(wall) ?? []), ms]); }
    return [zone, seen] as const;
  }));
  const moments = (zone: string, wall: string) => shows.get(zone)!.get(wall) ?? [];
  const dated = (s: TripZones["stages"][number]) => s.from !== null || s.to !== null;
  const within = (s: TripZones["stages"][number], ms: number) => (s.from ?? -Infinity) <= ms && ms <= (s.to ?? Infinity);
  /** The half hours at which some clock on earth shows it. */
  const somewhere = (wall: string) => { const ms = at(`${wall}Z`); const all: number[] = []; for (let t = ms - 14 * H; t <= ms + 12 * H; t += H / 2) all.push(t); return all; };

  /** The clocks on which it can have been written; "?" for one nobody knows. */
  function meant(trip: TripZones, wall: string): { all: Set<string>; byStage: boolean } {
    const all = new Set<string>();
    for (const s of trip.stages) for (const ms of s.zone ? moments(s.zone, wall) : somewhere(wall)) {
      if (!within(s, ms)) continue;
      all.add(s.zone ?? "?");
      if (s.zone && ms !== s.to) for (const o of trip.stages) if (dated(o) && within(o, ms) && ms !== o.to) all.add(o.zone ?? "?"); // two stages at once
    }
    const byStage = all.size > 0;
    for (const ms of trip.base ? moments(trip.base, wall) : somewhere(wall)) {
      const over = trip.stages.filter((s) => dated(s) && within(s, ms));
      if (over.length === 0 || (byStage && over.every((s) => s.to === ms))) all.add(trip.base ?? "?");
    }
    return { all, byStage };
  }
  /** The moment of an hour that is read on every clock of the trip, stages without dates too. */
  function rightTimer(trip: TripZones, travels: boolean, end: string | null): string | null {
    const found = [trip.base, ...trip.stages.map((s) => s.zone)].map((zone) => (zone && end ? moments(zone, end) : []));
    const named = new Set(found.flat());
    return travels || found.some((all) => all.length === 0) || named.size !== 1 ? null : new Date([...named][0]).toISOString(); // no stage says where a journey lands
  }
  /** The instant that the app's review form may make of an end. */
  function storedEnd(trip: TripZones, travels: boolean, start: string, end: string): string | null {
    if (travels) return null;
    const ends = meant(trip, end);
    const began = meant(trip, start).all;
    if (ends.all.size === 0 || began.size === 0) return null;
    const clocks = [...new Set([...ends.all, ...began])];
    if (clocks.includes("?") || clocks.some((zone) => moments(zone, end).length === 0)) return null;
    const named = new Set(clocks.flatMap((zone) => moments(zone, end)));
    return named.size === 1 ? new Date([...named][0]).toISOString() : null;
  }

  /** Own zone x no, one, two or three stages x east or west x gap, touching, overlapping, open or without a date x zones nobody knows. */
  const layouts: Record<string, TripZones> = { ...trips };
  for (const own of [TYO, LDN, BKK, LA, null]) {
    layouts[`${own}`] = zones(own);
    for (const there of [TYO, LDN, LA, IST, null]) {
      layouts[`${own}, ${there}`] = zones(own, [stage(there, S, E)]);
      layouts[`${own}, ${there} from`] = zones(own, [stage(there, S, null)]);
      layouts[`${own}, ${there} until`] = zones(own, [stage(there, null, E)]);
    }
    layouts[`${own}, no date`] = zones(own, [stage(TYO, null, null)]);
    layouts[`${own}, ${BKK} beside no date`] = zones(own, [stage(BKK, S, E), stage(TYO, null, null)]);
    layouts[`${own}, ${TYO} beside the same without a date`] = zones(own, [stage(TYO, S, E), stage(TYO, null, null)]);
    layouts[`${own}, two beside no date`] = zones(own, [stage(TYO, S, S + 24 * H), stage(BKK, S + 24 * H, E), stage(null, null, null)]);
    layouts[`${own}, own without a date`] = zones(own, [stage(own, null, null)]);
    for (const [one, two] of [[TYO, LA], [LA, TYO], [BKK, HAN], [LDN, null], [own, TYO]]) {
      const middle = at("2031-05-13T03:00:00Z");
      for (const [name, wait] of [["gap", 20], ["short gap", 1], ["touching", 0], ["overlapping", -5]] as const) layouts[`${own}, ${one} ${name} ${two}`] = zones(own, [stage(one, S, middle), stage(two, middle + wait * H, E)]);
    }
    layouts[`${own}, three`] = zones(own, [stage(TYO, S, S + 20 * H), stage(LA, S + 30 * H, S + 40 * H), stage(BKK, S + 40 * H, E)]);
    layouts[`${own}, three back`] = zones(own, [stage(LA, S, S + 20 * H), stage(own, S + 20 * H, S + 40 * H), stage(TYO, S + 39 * H, E)]);
  }
  const booked = (type: string) => ({ bookings: new Map([[BOOKING, { startsAt: null, endsAt: null, text: null, endText: null, lost: false, travels: type !== "stay" && type !== "activity" }]]) });

  it("offers a timer exactly where every clock of the trip names one moment", () => {
    const walls: string[] = []; for (let ms = at("2031-05-11T00:00:00Z"); ms < at("2031-05-15T12:00:00Z"); ms += H * 6.5) walls.push(digits(ms));
    let rings = 0, none = 0;
    for (const [name, trip] of Object.entries(layouts)) for (const wall of walls) for (const hours of [2, 9]) {
      const end = digits(at(`${wall}Z`) + hours * H);
      for (const category of ["dining", "transport"]) for (const kind of ["written", "moment"] as const) {
        const right = rightTimer(trip, category === "transport", end);
        const time = itemTime(kind, { category, starts_at: wall, ends_at: end }, trip, "written");
        const inOrder = kind === "written" || right === null || at(right) > at(`${wall}Z`); // an end before its start is none
        assert.equal(endInstant(time), inOrder ? right : null, `${name}: ${category} ${kind} ${wall} to ${end}`);
        if (right) rings++; else none++;
      }
    }
    assert.ok(rings > 500 && none > 3000, `CONTROL: ${rings} with a timer, ${none} without`);
  });

  it("does so for every category and every kind of start and end", () => {
    const kinds = ["moment", "written", "day", "unsettled"] as const; let exact = 0, none = 0;
    for (const [i, [name, trip]] of Object.entries(layouts).entries()) for (const [w, wall] of ["2031-05-11T13:00:00", "2031-05-12T12:00:00", "2031-05-14T09:00:00", "2031-05-14T18:00:00"].entries()) {
      const end = digits(at(`${wall}Z`) + 3 * H);
      for (const [c, category] of ["accommodation", "activity", "dining", "free_time", "meeting_point", "other", "transport"].entries()) for (const kind of (i + c) % 4 === w ? kinds : []) for (const endKind of kinds) { // each category once on every trip, at one of the four hours
        const time = itemTime(kind, { category, starts_at: wall, ends_at: end }, trip, endKind);
        const settled = (kind === "moment" || kind === "written") && (endKind === "moment" || endKind === "written");
        let right = settled ? rightTimer(trip, category === "transport", endKind === "moment" ? time.shownEnd : end) : null;
        if (right && endKind === "moment") assert.equal(right, `${end}.000Z`, `${name}: the shown hour is that of the instant`);
        const began = kind === "moment" ? `${wall}.000Z` : rightTimer(trip, false, wall);
        if (right && began && right <= began) right = null; // it ends before it begins, or as it does
        if (right) exact++; else none++;
        const rung = endInstant(time);
        assert.equal(rung, right, `${name}: ${category} ${kind} ${endKind} ${wall} to ${end}`);
      }
    }
    assert.ok(exact > 500 && none > 10_000, `CONTROL: ${exact}, ${none}`);
  });

  /**
   * The other way round: from what happens to what is written. Somebody leaves the only stage of the trip and lands
   * anywhere on earth. Nothing on the trip says where, so the end that was written there may ring nowhere.
   */
  it("never rings for a journey out of the only stage, wherever it lands and however the stage is dated", () => {
    let cells = 0;
    const write = (zone: string, ms: number) => [...shows.get(zone)!].find(([, all]) => all.includes(ms))![0];
    for (const own of [null, TYO, BKK, LDN, LA]) for (const from of [BKK, TYO, null]) for (const [dates, s] of Object.entries({ dated: stage(from, S, E), open: stage(from, S, null), until: stage(from, null, E), undated: stage(from, null, null) })) {
      const trip = zones(own, [s]);
      for (let left = S; left < E; left += 9 * H) for (const hours of [1, 3, 11]) for (const lands of [TYO, LDN, BKK, LA, IST, HAN]) {
        if (left + hours * H > E) continue; // after the stage the trip's own zone has a say, but no stage: in the table above
        const end = write(lands, left + hours * H), wall = write(from ?? TYO, left);
        const name = `${own}, ${from} ${dates}: ${wall} to ${end} in ${lands}`;
        for (const kind of ["written", "moment"] as const) {
          const starts_at = kind === "written" ? wall : digits(left);
          if (kind === "written" && end < wall) continue; // the database takes no end before its start
          assert.equal(endInstant(itemTime(kind, { category: "transport", starts_at, ends_at: end }, trip, "written")), null, `${kind} ${name}`);
          for (const [category, travels] of [["transport", false], ["other", true]] as const) {
            const known = booking({ startsAt: storedMs(starts_at), endsAt: storedMs(end), text: kind === "written" ? wall : `${starts_at}Z`, endText: end, travels });
            const t = planItemTime(row({ source_id: BOOKING, category, starts_at, ends_at: end }), known, trip);
            assert.deepEqual([t.kind, t.endKind, endInstant(t)], [kind, "written", null], `${kind} booking ${name}`);
            cells++;
          }
        }
      }
    }
    assert.ok(cells > 10_000, `CONTROL: ${cells}`);
  });

  it("never rings for a journey into a stage or between two, which can land in a third place first", () => {
    const [DXB, HKG, IBK] = ["Asia/Dubai", "Asia/Hong_Kong", "Europe/Istanbul"];
    const may10 = at("2031-05-10T00:00:00Z"), day20 = at("2031-05-20T00:00:00Z"), noon = at("2031-05-10T05:00:00Z");
    // Where it left, where it lands, and the trip. The digits of each of these ends lie in a stage that does not hold the start.
    const legs: Array<[string, string, string, string, TripZones]> = [
      ["2031-05-09T20:20:00", LDN, "2031-05-10T07:00:00", DXB, zones(BKK, [stage(BKK, may10 - 7 * H, day20)])],
      ["2031-05-09T11:00:00", LA, "2031-05-10T05:30:00", LDN, zones(LA, [stage(IBK, may10 - 3 * H, day20)])],
      ["2031-05-10T10:00:00", BKK, "2031-05-10T14:00:00", HKG, zones(BKK, [stage(BKK, null, noon), stage(TYO, noon, null)])],
      ["2031-05-09T22:00:00", TYO, "2031-05-10T02:30:00", BKK, zones(IST, [stage(IST, may10 - 5.5 * H, day20)])],
      ["2031-05-10T10:00:00", BKK, "2031-05-10T18:00:00", TYO, zones(BKK, [stage(BKK, null, noon), stage(TYO, noon, null)])], // also where it does end in the stage
    ];
    for (const [starts_at, , ends_at, lands, trip] of legs) {
      const flown = { startsAt: storedMs(starts_at), endsAt: storedMs(ends_at), text: starts_at, endText: ends_at };
      const rows = [[row({ category: "transport", starts_at, ends_at }), NOTHING], [row({ category: "other", starts_at, ends_at }), NOTHING], [row({ source_type: "telegraph", category: "other", starts_at, ends_at }), NOTHING],
        [row({ source_id: BOOKING, category: "transport", starts_at, ends_at }), booking({ ...flown, travels: true })], [row({ source_id: BOOKING, category: "activity", starts_at, ends_at }), booking({ ...flown, travels: true })]] as const;
      for (const [r, evidence] of rows) {
        const t = planItemTime(r, evidence, trip);
        assert.deepEqual([t.kind, exactly(t.start), exactly(t.end), endInstant(t), t.shownStart, t.shownEnd], ["written", null, null, null, starts_at, ends_at], `${lands}: ${r.source_type} ${r.category}`);
        const landed = momentIn(lands, storedMs(ends_at)!)!;
        assert.ok(t.end!.earliest <= landed && landed <= t.end!.latest, `${lands}: the real landing is within what is said`);
      }
      // An instant that a review made of such an end, on whichever clock: the confirmation names no offset.
      const read = `${digits(momentIn(trip.base!, storedMs(ends_at)!)!)}Z`;
      const reviewed = planItemTime(row({ source_id: BOOKING, category: "transport", starts_at: `${digits(momentIn(trip.base!, storedMs(starts_at)!)!)}Z`, ends_at: read }), booking({ ...flown, startsAt: momentIn(trip.base!, storedMs(starts_at)!), endsAt: at(read), travels: true }), trip);
      assert.deepEqual([reviewed.kind, reviewed.endKind, exactly(reviewed.start), exactly(reviewed.end), endInstant(reviewed)], ["moment", "moment", null, null, null], `${lands}: reviewed`);
      // CONTROL: an offset in the confirmation is an exact time, on every trip.
      const [from, to] = [`${digits(momentIn(lands, storedMs(ends_at)!)! - 2 * H)}Z`, `${digits(momentIn(lands, storedMs(ends_at)!)!)}Z`];
      const exact = planItemTime(row({ source_id: BOOKING, category: "transport", starts_at: from, ends_at: to }), booking({ startsAt: at(from), endsAt: at(to), text: from, endText: to, travels: true }), trip);
      assert.deepEqual([exactly(exact.start), endInstant(exact)], [at(from), new Date(at(to)).toISOString()], `CONTROL: ${lands} with an offset`);
    }
    // What stays in one place keeps its timer, and so does a stay whose category somebody changed to "other".
    const lunch = { starts_at: "2031-05-10T12:00:00+00:00", ends_at: "2031-05-10T14:00:00+00:00" };
    for (const category of ["accommodation", "activity", "dining", "free_time", "meeting_point"]) assert.equal(endInstant(planItemTime(row({ category, ...lunch }), NOTHING, zones(BKK))), "2031-05-10T07:00:00.000Z", `CONTROL: ${category}`);
    assert.equal(endInstant(planItemTime(row({ source_id: BOOKING, category: "other", ...lunch }), booking({ startsAt: at("2031-05-10T12:00:00Z"), endsAt: at("2031-05-10T14:00:00Z"), text: "2031-05-10T12:00", endText: "2031-05-10T14:00", travels: false }), zones(BKK))), "2031-05-10T07:00:00.000Z", "CONTROL: the booking says what it is");
    const EVENT = id(77), copied = row({ source_type: "event", source_id: EVENT, category: "transport", ...lunch });
    const copies = new Map([[EVENT, { startsAt: at("2031-05-10T12:00:00Z"), endsAt: at("2031-05-10T14:00:00Z") }]]);
    assert.equal(endInstant(planItemTime(copied, { ...NOTHING, copied: copies }, zones(BKK))), "2031-05-10T14:00:00.000Z", "a boat trip copied from its event");
    assert.equal(endInstant(planItemTime({ ...copied, ends_at: "2031-05-10T15:00:00+00:00" }, { ...NOTHING, copied: copies }, zones(BKK))), null, "and changed since");
  });

  it("rings at no typed end while a stage without dates is on another clock, and at every end that came as an instant", () => {
    const EVENT = id(77);
    const [starts_at, ends_at] = ["2031-05-13T11:00:00+00:00", "2031-05-13T13:00:00+00:00"];
    const copies = new Map([[EVENT, { startsAt: storedMs(starts_at), endsAt: storedMs(ends_at) }]]);
    const undated = { other: stage(TYO, null, null), same: stage(HAN, null, null), nobody: stage(null, null, null) };
    const copy = (o: Row = {}) => row({ source_type: "event", source_id: EVENT, starts_at, ends_at, ...o });
    const none = { bookings: new Map(), moves: new Map() };
    const rung = (r: Row, evidence: any, stages: TripZones["stages"], own: string | null = BKK) => endInstant(planItemTime(r as any, evidence, zones(own, stages)));
    const end = "2031-05-13T13:00:00.000Z";
    for (const dates of [[], [stage(BKK, S, E)]]) {
      assert.equal(rung(copy(), { ...none, copied: copies }, [...dates, undated.other]), end, "a copy of an event as it is");
      assert.equal(rung(copy(), none, [...dates, undated.other]), null, "the event could not be read, or is gone");
      assert.equal(rung(copy({ ends_at: "2031-05-13T14:00:00+00:00" }), { ...none, copied: copies }, [...dates, undated.other]), null, "its end was moved");
      assert.equal(rung(copy({ starts_at: "2031-05-13T10:00:00+00:00" }), { ...none, copied: copies }, [...dates, undated.other]), null, "its start was");
      assert.equal(rung(copy(), none, [...dates, undated.nobody]), null);
      assert.equal(rung(copy(), none, [...dates, undated.same]), end, "a clock that shows the same leaves no doubt");
      assert.equal(rung(copy(), none, dates), end, "CONTROL: no such stage");
    }
    assert.equal(rung(copy(), none, [undated.other], null), null, "and no clock at all beside it");
    const booked = (endText: string | null) => booking({ startsAt: storedMs(starts_at), endsAt: storedMs(ends_at), text: "2031-05-13T18:00+07:00", endText });
    const stay = row({ source_id: BOOKING, starts_at, ends_at });
    assert.equal(rung(stay, booked("2031-05-13T20:00+07:00"), [undated.other]), end, "its confirmation names the offset");
    assert.equal(rung(stay, booked("2031-05-13T19:00+07:00"), [undated.other]), null, "another end was typed in the review");
    const proposal = row({ starts_at, ends_at, day_date: null });
    assert.equal(rung(proposal, none, [undated.other]), null, "an accepted proposal");
    assert.equal(rung(proposal, none, []), end, "CONTROL");
  });

  it("knows a journey by its booking, whatever the category says", () => {
    const flown = { startsAt: at("2031-05-13T10:00:00Z"), endsAt: at("2031-05-13T15:00:00Z"), text: "2031-05-13T10:00", endText: "2031-05-13T15:00" };
    for (const category of ["accommodation", "activity", "dining", "free_time", "meeting_point", "other", "transport"]) for (const type of ["flight", "transport", "stay", "activity", "other"]) {
      const travels = booked(type).bookings.get(BOOKING)!.travels;
      const t = planItemTime(row({ source_id: BOOKING, category, starts_at: "2031-05-13T10:00:00+00:00", ends_at: "2031-05-13T15:00:00+00:00" }), booking({ ...flown, travels }), zones(TYO));
      assert.equal(endInstant(t), travels || category === "transport" ? null : "2031-05-13T06:00:00.000Z", `${type} as ${category}: nobody knows where it arrives`);
      assert.equal(t.shownEnd, "2031-05-13T15:00:00", "it is shown as written all the same");
    }
  });

  it("rings neither hours late nor hours early around a stage to the west or to the east", () => {
    const from = at("2031-05-10T10:00:00Z"), to = at("2031-05-12T10:00:00Z");
    const lunch = (own: string, there: string, starts_at: string, ends_at: string, category = "dining", z = zones(own, [stage(there, from, to)])) => { const t = itemTime("written", { category, starts_at, ends_at }, z); return [t.zone, endInstant(t)]; };
    assert.deepEqual(lunch(TYO, "Europe/Paris", "2031-05-10T13:00", "2031-05-10T15:00"), ["Europe/Paris", null], "lunch in Tokyo before the flight: it rang seven hours late");
    assert.deepEqual(lunch(TYO, LA, "2031-05-10T13:00", "2031-05-10T15:00"), [LA, null], "it rang 16 hours late");
    assert.deepEqual(lunch(LDN, TYO, "2031-05-12T13:00", "2031-05-12T15:00"), [TYO, null], "at home after the stage: it rang eight hours early");
    assert.deepEqual(lunch(TYO, "Europe/Paris", "2031-05-10T09:00", "2031-05-10T11:00"), [TYO, null], "in the morning, by the dates in Tokyo: the trip has another clock all the same");
    assert.deepEqual(lunch(TYO, "Europe/Paris", "2031-05-11T13:00", "2031-05-11T15:00"), ["Europe/Paris", null], "and inside the stage");
    assert.deepEqual(lunch(TYO, TYO, "2031-05-11T13:00", "2031-05-11T15:00"), [TYO, "2031-05-11T06:00:00.000Z"], "CONTROL: one clock");
    assert.deepEqual(lunch(LDN, TYO, "2031-05-10T10:00", "2031-05-11T07:00", "transport", zones(LDN)), [LDN, null], "a flight to Tokyo on a trip without stages: it rang eight hours late");
    assert.deepEqual(lunch(TYO, LDN, "2031-05-10T11:00", "2031-05-10T15:00", "transport", zones(TYO)), [TYO, null], "and one from Tokyo: eight hours early");
    assert.deepEqual(lunch(LDN, TYO, "2031-05-10T01:00", "2031-05-10T20:00", "transport"), [LDN, null], "and one into the stage, which can change planes on the way");
  });

  it("is the same in the app's review form", () => {
    for (const [name, trip] of Object.entries(layouts)) for (const ms of times.filter((_, i) => i % 7 === 0)) {
      const [app, server] = [hourClocks(digits(ms), trip), clocksFor("written", ms, trip)];
      assert.deepEqual([[...app.stages], [...app.own]], [[...server.stages], [...server.own]], `${name} ${digits(ms)}`);
    }
  });

  it("makes an instant of an end in the app's review form only where the table names that moment", () => {
    let instants = 0, kept = 0, refused = 0, journeys = 0;
    for (const [name, trip] of Object.entries(layouts)) for (const ms of times.filter((_, i) => i % 17 === 0)) for (const hours of [2, 9]) for (const type of ["flight", "transport", "activity"]) {
      const [from, to] = [digits(ms), digits(ms + hours * H)];
      const text = (wall: string) => wall.slice(0, 16);
      const b = { created_from: "paste", startsAt: `${digits(ms - H)}Z`, endsAt: `${to}Z`, extraction: { startsAt: text(digits(ms - H)), endsAt: text(to) }, timeZone: null, tripZones: trip };
      const now = trip.stages.filter(dated); // where an hour is stored, a stage without dates is left out
      const right = storedEnd({ ...trip, stages: now }, type !== "activity", from, to);
      const r = reviewedTimes(b, { startsAt: text(from).replace("T", " "), endsAt: text(to).replace("T", " "), type }, null);
      if (type !== "activity") { journeys++; assert.deepEqual(r, { ok: true, startsAt: `${from}.000Z`, endsAt: `${to}.000Z`, written: ["startsAt"] }, `${name}: ${type} ${from} to ${to}`); continue; }
      if (!r.ok) { refused++; continue; }
      if (r.endsAt === `${to}.000Z`) { kept++; if (!r.written) assert.ok(right === null || right === r.endsAt, `${name}: ${type} ${from} to ${to} stays as it was written`); continue; }
      instants++; assert.equal(r.endsAt, right, `${name}: ${type} ${from} to ${to}`);
    }
    assert.ok(instants > 200 && kept > 50 && refused > 200 && journeys > 2000, `CONTROL: ${instants}, ${kept}, ${refused}, ${journeys}`);
  });

  it("tells another member no more than the digits, and says it alike", () => {
    const told = (kind: TimeKind, starts_at: string, trip = "last") => { const { effectiveDay: _, ...f } = timeFields(itemTime(kind, { starts_at, ends_at: "2031-05-14T20:00" }, trips[trip]) as ItemTime, true); return f; };
    const none = { timeZone: null, endInstant: null };
    for (const trip of Object.keys(trips)) {
      for (const kind of ["written", "unsettled"] as const) assert.deepEqual(told(kind, "2031-05-14T18:00", trip), { timeKind: "unsettled", ...none }, `${kind} ${trip}`);
      for (const kind of ["written", "day", "unsettled"] as const) assert.deepEqual(told(kind, "2031-05-14T00:00", trip), { timeKind: "day", ...none }, `${kind} ${trip}`);
      assert.deepEqual(told("moment", "2031-05-14T09:00:00Z", trip), { timeKind: "moment", timeZone: zoneOf("moment", "2031-05-14T09:00:00Z", trip), endInstant: null }, trip);
    }
  });
});

// ── A database ───────────────────────────────────────────────────────────────

type Row = Record<string, any>;
let db: Record<string, Row[]>;
let broken: Set<string>;
/** Tables that answer so many reads and fail from then on. */
let failAfter = new Map<string, number>();
let commands: Row[];

/** timestamptz and 2750's CHECK, as the database applies them. A booking has no such CHECK. */
function stamp(r: Row): Row {
  for (const k of ["starts_at", "ends_at"]) if (typeof r[k] === "string") r[k] = `${digits(storedMs(r[k])!)}${/:\d{2}(\.\d{0,5}[1-9])0*(?:Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(r[k])?.[1] ?? ""}+00:00`; // PostgreSQL keeps millionths
  return r;
}
const inverted = (r: Row) => r.starts_at && r.ends_at && storedMs(r.ends_at)! < storedMs(r.starts_at)!;

function client(): any {
  return {
    auth: { getUser: async (token: string) => ({ data: { user: token === "bob" ? { id: BOB } : { id: ALICE } }, error: null }) },
    rpc: async (name: string, args: any) => {
      if (name !== "trip_kernel_execute") return { data: null, error: null };
      const c = args.p_command; commands.push(c);
      const r = c.type === "ADD_PLAN" ? { ...item(900, {}), ...c.payload } : db.trip_plan_items.find((x) => x.id === c.payload.item_id)!;
      if (c.type !== "ADD_PLAN") Object.assign(r, c.payload.patch);
      return { data: { ok: true, version: 2, event_id: id(901), result: stamp(r) }, error: null };
    },
    from(table: string) {
      const tests: Array<(r: Row) => boolean> = [];
      let write: { op: "insert" | "update" | "delete" | "upsert"; value: Row } | null = null;
      const run = () => {
        const left = write ? undefined : failAfter.get(table); if (left !== undefined) failAfter.set(table, left - 1);
        if ((broken.has(table) || (left !== undefined && left <= 0)) && !write) return { data: null, error: { code: "57014", message: `${table} unreadable` } };
        const all = (db[table] ??= []);
        if (write && write.op !== "update" && write.op !== "delete") {
          const added = stamp({ id: id(800 + all.length), removed_at: null, created_at: "2031-01-01T00:00:00+00:00", updated_at: "2031-01-01T00:00:00+00:00", ...write.value });
          if (inverted(added)) return { data: null, error: { code: "23514", message: "interval" } };
          all.push(added); return { data: [added], error: null };
        }
        const hit = all.filter((r) => tests.every((t) => t(r)));
        if (write?.op === "update") for (const r of hit) { const next = stamp({ ...r, ...write.value, ...(table === "trip_reservations" && r.version ? { version: r.version + 1 } : {}) }); // the trigger of 2784
          if (table !== "trip_reservations" && inverted(next)) return { data: null, error: { code: "23514", message: "interval" } }; Object.assign(r, next); }
        if (write?.op === "delete") db[table] = all.filter((r) => !hit.includes(r));
        return { data: hit.map((r) => ({ ...r })), error: null, count: hit.length };
      };
      const one = async () => { const r = run(); return { ...r, data: r.data?.[0] ?? null }; };
      const b: any = {
        eq: (c: string, v: unknown) => (tests.push((r) => r[c] === v), b), neq: (c: string, v: unknown) => (tests.push((r) => r[c] !== v), b),
        is: (c: string, v: unknown) => (tests.push((r) => (r[c] ?? null) === v), b), in: (c: string, v: unknown[]) => (tests.push((r) => v.includes(r[c])), b),
        insert: (value: Row) => ((write = { op: "insert", value }), b), upsert: (value: Row) => ((write = { op: "upsert", value }), b),
        update: (value: Row) => ((write = { op: "update", value }), b), delete: () => ((write = { op: "delete", value: {} }), b),
        maybeSingle: one, single: one, then: (ok: any, no: any) => Promise.resolve().then(run).then(ok, no),
      };
      for (const same of ["select", "order", "limit", "or", "not", "gte", "lte", "gt", "lt", "contains", "range"]) b[same] = () => b;
      return b;
    },
  };
}

const item = (n: number, o: Row): Row => ({
  id: id(n), trip_id: TRIP, creator_id: ALICE, title: `Item ${n}`, category: "activity", status: "tentative", source_type: "manual", source_id: null,
  day_date: null, starts_at: null, ends_at: null, location_name: null, notes: null, sort_order: 0, visibility: "members", lock_type: "flexible",
  location_is_private: false, lat: null, lng: null, removed_at: null, privacy_scope: "crew", created_at: "2031-01-01T00:00:00+00:00", updated_at: "2031-01-01T00:00:00+00:00", ...o,
});
const dinner = (o: Row = {}) => item(10, { title: "Dinner", source_type: "meetup", source_id: id(60), starts_at: "2031-05-10T19:00:00+00:00", ...o });
const flight = (o: Row = {}) => item(11, { title: "Flight", source_type: "event", source_id: id(61), starts_at: "2031-05-10T11:00:00+00:00", ...o }); // 18:00 in Bangkok
const stray = (o: Row = {}) => item(12, { title: "Stray", source_type: "something_new", day_date: "2031-05-10", starts_at: "2031-05-10T18:30:00+00:00", ...o });
const plan = (...rows: Row[]) => { db.trip_plan_items = rows; };
const move = (planId: string, starts_at: string) => { db.trip_proposals = [{ trip_id: TRIP, proposal_type: "move_plan", status: "accepted", payload_json: { plan_id: planId, starts_at } }]; };

let server: Server; let base = "";
async function call(method: string, path: string, body?: unknown, who = "alice"): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/api${path}`, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", connection: "close" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const patch = async (n: number, body: unknown) => { const r = await call("PATCH", `/trips/${TRIP}/plan/items/${id(n)}`, body); return { ...r, row: db.trip_plan_items.find((x) => x.id === id(n))! }; };
const create = async (body: Row) => { const r = await call("POST", `/trips/${TRIP}/plan/items`, { title: "New", ...body }); return { ...r, row: db.trip_plan_items.at(-1) }; };
const times = (i: any) => [i.timeKind, i.timeZone, i.effectiveDay];

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, info() {}, warn() {} }; next(); });
  for (const r of [tripsRouter, planRouter, projectionsRouter, dailyBriefRouter, safeReturnRouter, reservationsRouter]) app.use("/api", r);
  server = createServer(app);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { _setTestClient(null, false); _setTestServiceClient(null); server.close(); });
beforeEach(() => {
  broken = new Set(); failAfter = new Map(); commands = [];
  db = {
    trips: [{ id: TRIP, owner_id: ALICE, title: "Thailand", plan_edit_permission: "all_members", start_date: "2031-05-09", end_date: "2031-05-12", timezone: BKK, status: "active", destination_city: null, version: 1 }],
    trip_members: [ALICE, BOB].map((user_id) => ({ trip_id: TRIP, user_id, role: user_id === ALICE ? "owner" : "member", status: "accepted" })),
    trip_plan_items: [], meetups: [{ id: id(60), status: "confirmed", trip_id: TRIP, creator_id: ALICE, visibility: "trip", title: "Dinner", starts_at: "2031-05-10T19:00:00+00:00" }],
    feature_flags: [{ flag: "safe_return_enabled", enabled: true }],
  };
  const c = client(); _setTestClient(c, true); _setTestServiceClient(c);
});

// ── What the trip's zone may come from ───────────────────────────────────────

describe("the zone of a trip", () => {
  const read = async (o: Row) => { Object.assign(db.trips[0], { timezone: null, ...o }); return readTripZones(client(), TRIP); };

  it("is its own, else that of its destination, else nobody's", async () => {
    assert.equal((await read({ timezone: "Asia/Tokyo", destination_lat: 13.75, destination_lng: 100.5 }))?.base, "Asia/Tokyo");
    assert.equal((await read({ destination_lat: 13.75, destination_lng: 100.5 }))?.base, BKK);
    assert.equal((await read({ timezone: "Mars/Phobos", destination_lat: 13.75, destination_lng: 100.5 }))?.base, BKK, "an unusable zone is none");
    assert.equal((await read({ destination_lat: null, destination_lng: null, destination_city: "Cebu City" }))?.base, "Asia/Manila");
    assert.equal((await read({ timezone: "Mars/Phobos", destination_city: null }))?.base, null, "and never UTC");
    assert.equal((await read({ destination_lat: 0, destination_lng: 0 }))?.base, null, "a provider's empty point");
  });

  it("never comes from what other trips taught this server", async () => {
    registerCityCoordinates("Learnedville", 13.75, 100.5);
    assert.equal(cityTimezone("Learnedville"), BKK, "CONTROL: learned");
    assert.equal(fixedCityTimezone("Learnedville"), null);
    assert.equal((await read({ destination_lat: null, destination_lng: null, destination_city: "Learnedville" }))?.base, null);
  });

  it("is not settled by the first of several cities", async () => {
    db.trip_destinations = [{ trip_id: TRIP, city: "Tokyo", lat: 35.68, lng: 139.69 }];
    assert.equal((await read({ destination_lat: 13.75, destination_lng: 100.5 }))?.base, null);
    db.trip_destinations = [{ trip_id: TRIP, city: "Chiang Mai", lat: 18.79, lng: 98.98 }];
    assert.equal((await read({}))?.base, BKK);
  });

  it("is unknown when the trip or its stages cannot be read", async () => {
    for (const [count, base] of [[999, BKK], [1000, undefined]] as const) { // the database gives no more than a thousand rows, and does not say that there are more
      db.trip_stages = Array.from({ length: count }, () => ({ trip_id: TRIP, timezone: BKK, state: "planned", starts_at: null, ends_at: null }));
      assert.equal((await read({ timezone: BKK }))?.base, base, `${count} stages`);
    }
    for (const table of ["trips", "trip_stages"]) {
      broken = new Set([table]);
      assert.equal(await readTripZones(client(), TRIP), null, table);
      const [t] = await withPlanTimes(client(), TRIP, [dinner()]);
      assert.deepEqual([t.plan_time.zone, exactly(t.plan_time.start)], [null, null], table);
    }
  });

  it("leaves a cancelled stage out", async () => {
    db.trip_stages = [{ trip_id: TRIP, timezone: "Asia/Tokyo", state: "cancelled", starts_at: "2031-05-01T00:00:00+00:00", ends_at: "2031-05-30T00:00:00+00:00" }];
    assert.equal((await withPlanTimes(client(), TRIP, [dinner()]))[0].plan_time.zone, BKK);
    db.trip_stages[0].state = "planned";
    assert.equal((await withPlanTimes(client(), TRIP, [dinner()]))[0].plan_time.zone, "Asia/Tokyo");
  });
});

/** Several zones and stages, as in the table above, and what a person types on such a trip. */
describe("an hour that is typed for an event", () => {
  it("is shown by the plan as it was typed, in the zone that the form named, or is refused by both", async () => {
    const [S, E, H] = [at("2031-05-12T00:00:00Z"), at("2031-05-14T09:00:00Z"), 3_600_000];
    const names = ["Asia/Tokyo", BKK, "Asia/Ho_Chi_Minh", "Europe/London", "America/Los_Angeles", null];
    const spans: Array<Array<[number | null, number | null]>> = [[], [[null, null]], [[S, E]], [[S, null]], [[null, E]], [[S, E], [null, null]], [[S, E], [E, null]], [[S, E], [E - 5 * H, null]], [[S, E], [E + 2 * H, null]]];
    const wire = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
    let saved = 0, refused = 0;
    for (const base of names) for (const span of spans) for (const [one, two] of [["Asia/Tokyo", BKK], [BKK, "Asia/Tokyo"], [BKK, "Asia/Ho_Chi_Minh"], ["Europe/London", null], ["America/Los_Angeles", "Asia/Tokyo"]] as const) {
      db.trips[0].timezone = base;
      db.trip_stages = span.map(([from, to], i) => ({ trip_id: TRIP, timezone: i ? two : one, state: "planned", starts_at: wire(from), ends_at: wire(to) }));
      const tripZones = (await readTripZones(client(), TRIP))!;
      const walls = [digits(E + H), digits(E + 7 * H), digits(E + 9 * H), digits(E - 7 * H)]; // the change of stage itself, on the clock of each zone
      for (let ms = at("2031-05-11T10:00:00Z"); ms < at("2031-05-15T12:00:00Z"); ms += 7.5 * H) walls.push(digits(ms));
      for (const wall of walls) {
        const name = `${base}, ${JSON.stringify(db.trip_stages)}: ${wall}`;
        const named = planHourZone({ day: new Date(`${wall.slice(0, 10)}T12:00:00`), hour: new Date(`2000-01-01T${wall.slice(11)}`) }, tripZones)!;
        const time = await planTimesForCreate(client(), TRIP, { startsAt: wall, sourceType: "event" });
        assert.equal(time.ok, named.zone !== null, name);
        if (!time.ok) { refused++; continue; }
        const shown = itemTime("moment", { starts_at: time.patch.startsAt! }, tripZones);
        assert.equal(shown.shownStart, wall, name);
        assert.equal(itemTime("moment", { starts_at: time.patch.startsAt! }, zones(named.zone)).shownStart, wall, `${name} in ${named.zone}`);
        saved++;
      }
    }
    db.trips[0].timezone = BKK; plan(flight());
    db.trip_stages = [["Asia/Bangkok", S, E], ["Asia/Tokyo", E, null]].map(([timezone, from, to]) => ({ trip_id: TRIP, timezone, state: "planned", starts_at: wire(from as number), ends_at: wire(to as number | null) }));
    const change = await patch(11, { dayDate: "2031-05-14", startsAt: "2031-05-14T16:00:00", readIn: BKK });
    assert.deepEqual([change.status, change.row.starts_at], [400, "2031-05-10T11:00:00+00:00"], "16:00 in Bangkok is the start of the stage in Tokyo: the plan would show 18:00");
    assert.match(change.body.message, /^One stage of the trip ends and another begins at this hour/);
    assert.ok(saved > 1000 && refused > 1000, `CONTROL: ${saved} saved, ${refused} refused`);
  });
});

// ── GET /plan and the timeline ───────────────────────────────────────────────

describe("GET /trips/:id/plan", () => {
  const read = async (who = "alice") => { const r = await call("GET", `/trips/${TRIP}/plan`, undefined, who); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.items as any[]; };

  it("says how each hour is to be read, keeps startsAt as stored, and sorts the day by when things happen", async () => {
    plan(dinner({ day_date: "2031-05-10" }), flight({ day_date: "2031-05-10" }), stray(), item(13, { title: "No hour", day_date: "2031-05-10" }), item(14, { title: "Undated" }));
    const items = await read();
    assert.deepEqual(items.map((i) => i.title), ["Flight", "Stray", "Dinner", "No hour", "Undated"], "18:00, 18:30 as stored, 19:00");
    assert.deepEqual(items.map(times), [["moment", BKK, "2031-05-10"], ["unsettled", null, "2031-05-10"], ["written", BKK, "2031-05-10"], ["written", BKK, "2031-05-10"], ["written", BKK, null]]);
    assert.equal(items[2].startsAt, "2031-05-10T19:00:00+00:00");
    assert.equal("plan_time" in items[0], false);
  });

  it("puts a copied meetup and an event on their day without storing one", async () => {
    plan(item(13, { title: "Next day", day_date: "2031-05-11" }), dinner(), flight({ starts_at: "2031-05-10T18:00:00+00:00" })); // 01:00 on the 11th in Bangkok
    const items = await read();
    assert.deepEqual(items.map((i) => [i.title, i.dayDate, i.effectiveDay]), [["Dinner", null, "2031-05-10"], ["Flight", null, "2031-05-11"], ["Next day", "2031-05-11", "2031-05-11"]]);
  });

  it("keeps an item without an hour on its own day", async () => {
    plan(item(13, { title: "Next day", day_date: "2031-05-11", starts_at: "2031-05-11T09:00:00+00:00" }), item(14, { title: "No hour", day_date: "2031-05-10" }), dinner());
    assert.deepEqual((await read()).map((i) => i.title), ["Dinner", "No hour", "Next day"]);
  });

  it("keeps the order people gave to items of one hour", async () => {
    plan(dinner({ sort_order: 2 }), item(13, { title: "First", day_date: "2031-05-10", starts_at: "2031-05-10T19:00:00+00:00", sort_order: 1 }));
    assert.deepEqual((await read()).map((i) => i.title), ["First", "Dinner"]);
  });

  it("reads another member's private booking as a moment, and says nothing else of it", async () => {
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: "2031-05-10T11:00:00+00:00", created_from: "manual", extraction: null }];
    plan(item(15, { title: "Hotel Secret", source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T11:00:00+00:00", location_is_private: true }));
    const [slot] = await read("bob");
    assert.deepEqual(times(slot), ["moment", BKK, "2031-05-10"]);
    assert.deepEqual([slot.title, slot.sourceId, slot.locationWithheld], ["Private plan", null, true]);
    assert.doesNotMatch(JSON.stringify(slot), /Secret|reservation|booking/i);
    assert.deepEqual(times((await read())[0]), times(slot), "its owner reads the same");
  });

  it("does not tell by the kind that a private item is a booking, or that its booking is gone", async () => {
    const midnight = { day_date: "2031-05-10", starts_at: "2031-05-10T00:00:00+00:00", ends_at: "2031-05-10T22:00:00+00:00", location_is_private: true };
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: midnight.starts_at, created_from: "paste", extraction: { startsAt: "2031-05-10" } }];
    plan(item(15, { ...midnight }), item(16, { ...midnight, source_id: BOOKING }), item(17, { ...midnight, source_id: id(99) }));
    assert.deepEqual((await read()).map((i) => i.timeKind).sort(), ["day", "unsettled", "written"], "CONTROL: their owner");
    const told = (items: any[]) => items.map((i) => [...times(i), i.endInstant]);
    assert.deepEqual(told(await read("bob")), Array(3).fill(["day", null, "2031-05-10", null]));
    const timeline = async (who: string) => (await call("GET", `/trips/${TRIP}/timeline`, undefined, who)).body.days.find((d: any) => d.iso === "2031-05-10").items;
    assert.equal(new Set((await timeline("bob")).map((i: any) => JSON.stringify(i.local))).size, 1);
    db.trip_plan_items = db.trip_plan_items.map((r) => ({ ...r, starts_at: "2031-05-10T15:00:00+00:00" }));
    assert.deepEqual(told(await read("bob")), Array(3).fill(["unsettled", null, "2031-05-10", null]), "their digits, as before");
    db.meetups = [];
    const { body } = await call("GET", `/trips/${TRIP}/daily-brief?date=2031-05-10`, undefined, "bob");
    assert.deepEqual(told(body.brief.planPreview), told(await read("bob")));
  });

  it("does not tell it by a missing warning or by the free time either", async () => {
    const hours = { creator_id: ALICE, day_date: "2031-05-10", starts_at: "2031-05-10T15:00:00+00:00", ends_at: "2031-05-10T17:00:00+00:00" };
    const mine = item(18, { ...hours, title: "Mine", creator_id: BOB, starts_at: "2031-05-10T16:00:00+00:00" });
    db.meetups = [];
    const seen = async (source_id: string | null, who: string) => {
      plan(mine, item(15, { ...hours, source_id, location_is_private: true }));
      const conflicts = (await call("GET", `/trips/${TRIP}/timeline`, undefined, who)).body.conflicts.length;
      const { body } = await call("GET", `/trips/${TRIP}/daily-brief?date=2031-05-10`, undefined, who);
      return [(await read(who)).map((i) => i.warnings), conflicts, body.brief.openWindows, body.brief.summaryText];
    };
    const typed = await seen(null, "bob");
    assert.deepEqual(typed.slice(0, 2), [[[], []], 0]);
    assert.deepEqual((typed[2] as any[]).map((w) => [w.startTime, w.endTime]), [["09:00", "15:00"], ["17:00", "22:00"]]);
    assert.deepEqual(await seen(id(99), "bob"), typed, "its booking is gone");
    assert.deepEqual((await seen(null, "alice")).slice(0, 2), [[["time_overlap"], ["time_overlap"]], 1], "CONTROL: its owner");
    Object.assign(hours, { starts_at: "2031-05-10T00:00:00+00:00", ends_at: "2031-05-10T10:00:00+00:00" });
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: hours.starts_at, created_from: "paste", extraction: { startsAt: "2031-05-10" } }];
    const date = await seen(BOOKING, "bob");
    assert.deepEqual(date, await seen(null, "bob"), "a booking that names only its date");
    assert.deepEqual([(date[2] as any[]).map((w) => [w.startTime, w.endTime]), date[3]], [[["09:00", "16:00"], ["17:00", "22:00"]], "2 plan items today with 2 free windows."], "sent as only a date: it has no hours in the brief either");
    Object.assign(hours, { ends_at: null });
    assert.deepEqual((await seen(BOOKING, "bob")).slice(2), date.slice(2), "nor without an end");
    assert.deepEqual((await seen(BOOKING, "alice")).slice(2), date.slice(2), "as its owner is told");
  });

  it("sends the end as an instant where it is settled", async () => {
    plan(dinner({ ends_at: "2031-05-10T21:00:00+00:00" }), stray({ ends_at: "2031-05-10T21:00:00+00:00" }));
    assert.deepEqual((await read()).map((i) => [i.title, i.endInstant]), [["Stray", null], ["Dinner", "2031-05-10T14:00:00.000Z"]]);
  });

  it("compares no end of another kind than its start", async () => {
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: "2031-05-10T15:00:00+00:00", ends_at: "2031-05-12T00:00:00+00:00", created_from: "paste", extraction: { startsAt: "2031-05-10T15:00", endsAt: "2031-05-12" } }];
    const stay = item(15, { title: "Stay", source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T15:00:00+00:00", ends_at: "2031-05-12T00:00:00+00:00" });
    const show = item(16, { title: "Show", day_date: "2031-05-10", starts_at: "2031-05-10T20:00:00+00:00", ends_at: "2031-05-10T22:00:00+00:00" });
    const conflicts = async () => (await call("GET", `/trips/${TRIP}/timeline`)).body.conflicts.length;
    plan(stay, show);
    assert.deepEqual([(await read()).flatMap((i) => i.warnings), await conflicts()], [[], 0]);
    plan(show, { ...stay, source_id: null });
    assert.deepEqual([(await read()).flatMap((i) => i.warnings), await conflicts()], [["time_overlap", "time_overlap"], 1], "CONTROL");
  });

  it("compares a plan with what is on the days it runs into, save for a stay", async () => {
    const hike = item(15, { title: "Hike", day_date: "2031-05-10", starts_at: "2031-05-10T09:00:00+00:00", ends_at: "2031-05-12T18:00:00+00:00" });
    const show = item(16, { title: "Show", day_date: "2031-05-12", starts_at: "2031-05-12T17:00:00+00:00", ends_at: "2031-05-12T20:00:00+00:00" });
    const seen = async (...items: Row[]) => {
      plan(...items);
      const t = (await call("GET", `/trips/${TRIP}/timeline`)).body;
      return [(await read()).map((i) => i.warnings.includes("time_overlap")), t.conflicts.map((c: any) => c.shortfallMinutes), t.days.filter((d: any) => d.conflictIds.length > 0).map((d: any) => d.iso)];
    };
    assert.deepEqual(await seen(hike, show), [[true, true], [60], ["2031-05-10", "2031-05-12"]]);
    assert.deepEqual(await seen(hike, { ...show, starts_at: "2031-05-12T18:00:00+00:00" }), [[false, false], [], []], "it begins as the other ends");
    assert.deepEqual(await seen({ ...hike, category: "accommodation" }, show), [[false, false], [], []], "people go out during a stay");
    assert.deepEqual(await seen(hike, { ...show, title: "Fair", day_date: "2031-05-11", starts_at: "2031-05-11T10:00:00+00:00" }), [[true, true], [1920], ["2031-05-10", "2031-05-11"]], "two that share two days are one conflict");
    assert.deepEqual(await seen({ ...hike, ends_at: "9999-12-31T00:00:00+00:00" }, { ...show, day_date: "2031-06-20", starts_at: "2031-06-20T10:00:00+00:00", ends_at: "2031-06-20T11:00:00+00:00" }), [[false, false], [], []], "a slip of the pen is not followed for ever");
  });

  it("counts a night train on the day it arrives, and a hired car or a pass only on its first day", () => {
    const at = (iso: string) => { const ms = Date.parse(iso); return { earliest: ms, latest: ms }; };
    const days = (from: string, to: string, over: Row = {}, category = "transport") =>
      daysInTheWay({ category, plan_time: { start: at(from), end: at(to), shownEnd: to.slice(0, 16), journey: true, ...over } } as any, from.slice(0, 10));
    assert.deepEqual(days("2031-05-10T22:00:00Z", "2031-05-11T07:00:00Z"), ["2031-05-10", "2031-05-11"], "a night train");
    assert.deepEqual(days("2031-05-10T22:00:00Z", "2031-05-12T07:00:00Z"), ["2031-05-10", "2031-05-11", "2031-05-12"], "a train of a day and a half");
    assert.deepEqual(days("2031-05-10T09:00:00Z", "2031-05-15T09:00:00Z"), ["2031-05-10"], "a hired car");
    assert.deepEqual(days("2031-05-10T09:00:00Z", "2031-05-12T09:00:00Z"), ["2031-05-10"], "a hired car for a weekend, 48 hours to the minute");
    assert.deepEqual(days("2031-05-10T09:00:00Z", "2031-05-13T09:00:00Z", {}, "other"), ["2031-05-10"], "a pass for three days");
    assert.deepEqual(days("2031-05-10T22:00:00Z", "2031-05-11T07:00:00Z", { end: null }), ["2031-05-10"], "nobody knows when it arrives");
    assert.deepEqual(days("2031-05-10T09:00:00Z", "2031-05-13T18:00:00Z", { journey: undefined }, "activity"), ["2031-05-10", "2031-05-11", "2031-05-12", "2031-05-13"], "CONTROL: a tour of four days");
  });

  it("keeps an item whose day is not known on the scale, once", () => {
    const at = (iso: string) => { const ms = Date.parse(iso); return { earliest: ms, latest: ms }; };
    const row = { id: "layover", plan_time: { day: null, start: at("2031-05-10T11:00:00Z"), end: at("2031-05-11T06:00:00Z"), shownEnd: null } } as any;
    assert.deepEqual(overlapScales([row]).moments, [{ id: "layover", dayDate: null, startsAt: "2031-05-10T11:00:00.000Z", endsAt: "2031-05-11T06:00:00.000Z" }]);
  });

  it("compares a written hour with an instant by when they happen, not by their digits", async () => {
    const hours = (from: string, to: string | null) => ({ starts_at: `2031-05-10T${from}:00+00:00`, ends_at: to && `2031-05-10T${to}:00+00:00` });
    const event = flight({ day_date: "2031-05-10", ...hours("12:00", "13:00") }); // 19:00 to 20:00 in Bangkok
    const seen = async (...items: Row[]) => { plan(event, ...items); const t = (await call("GET", `/trips/${TRIP}/timeline`)).body; return [(await read()).map((i) => i.warnings.length), t.conflicts.map((c: any) => c.shortfallMinutes)]; };
    const lunch = item(16, { title: "Lunch", day_date: "2031-05-10", ...hours("12:00", "13:00") });
    const meal = item(17, { title: "Meal", day_date: "2031-05-10", ...hours("19:30", "20:30") });
    assert.deepEqual(await seen(lunch), [[0, 0], []], "seven hours apart, though their digits are the same");
    assert.deepEqual(await seen(meal), [[1, 1], [30]], "at the same time, though their digits are hours apart");
    assert.deepEqual(await seen({ ...meal, day_date: null, source_type: "meetup", source_id: id(60) }), [[1, 1], [30]], "also a copied meetup, which has no stored day");
    assert.deepEqual(await seen({ ...lunch, id: id(18), title: "Second" }, lunch), [[1, 1, 0], [60]], "two written hours");
    db.trips[0].timezone = null;
    assert.deepEqual(await seen(meal), [[0, 0], []], "nobody knows when the meal is: nothing is claimed");
    assert.deepEqual(await seen(lunch), [[0, 0], []]);
    plan({ ...event, ends_at: null }, { ...lunch, ends_at: null });
    assert.deepEqual((await read()).flatMap((i) => i.warnings), [], "nor from the digits when neither has an end");
    assert.deepEqual(await seen(meal, item(18, { title: "Show", day_date: "2031-05-10", ...hours("20:00", "22:00") })), [[0, 1, 1], [30]], "two written hours are on one clock, whichever it is");
    db.trips[0].timezone = "Asia/Tokyo"; db.trip_stages = [{ trip_id: TRIP, timezone: BKK, state: "planned", starts_at: "2031-05-10T10:00:00+00:00", ends_at: null }];
    const before = item(16, { title: "Lunch", day_date: "2031-05-10", ...hours("17:30", "18:30") }); // 08:30Z at home, or 10:30Z there
    assert.deepEqual(await seen(before, { ...before, id: id(17), title: "Lunch with Bob" }), [[1, 1, 0], [60]], "their moment is not settled, their digits are the same");
  });

  it("counts of an end that nobody can place only what is sure", async () => {
    const ride = (to: string) => item(16, { title: "Ride", category: "transport", day_date: "2031-05-10", starts_at: "2031-05-10T19:30:00+00:00", ends_at: `2031-05-10T${to}:00+00:00` });
    const seen = async (from: string, r = ride("23:00")) => { plan(flight({ day_date: "2031-05-10", starts_at: `2031-05-10T${from}:00+00:00`, ends_at: "2031-05-10T14:00:00+00:00" }), r); return [(await read()).map((i) => i.warnings.length), (await call("GET", `/trips/${TRIP}/timeline`)).body.conflicts.length]; };
    assert.deepEqual(await seen("12:00"), [[0, 0], 0], "nobody knows on whose clock it leaves");
    assert.deepEqual(await seen("12:45"), [[0, 0], 0], "it may have arrived by then: nobody knows on which clock its end is");
    assert.deepEqual(await seen("12:45", { ...ride("23:00"), category: "activity" }), [[1, 1], 1], "CONTROL");
  });

  it("puts a date-only booking west of UTC on its own day, and tells nobody that it is a booking", async () => {
    Object.assign(db.trips[0], { timezone: "America/Los_Angeles", start_date: "2031-05-10", end_date: "2031-05-14" });
    const midnight = "2031-05-10T00:00:00+00:00";
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: midnight, created_from: "paste", extraction: { startsAt: "2031-05-10" } }];
    const stay = (o: Row = {}) => item(15, { title: "Stay", category: "accommodation", source_id: BOOKING, day_date: "2031-05-09", starts_at: midnight, ...o }); // the day the database worked out
    const seen = async (r: Row, who = "alice") => { plan(r); const [i] = await read(who); return i; };
    const own = await seen(stay());
    assert.deepEqual([own.dayDate, own.effectiveDay, own.warnings], ["2031-05-09", "2031-05-10", []]);
    const told = ({ sourceType: _, ...i }: any) => i;
    const secret = { location_is_private: true };
    const booked = told(await seen(stay(secret), "bob"));
    assert.deepEqual([booked.dayDate, booked.effectiveDay, booked.warnings, booked.timeKind], ["2031-05-10", "2031-05-10", [], "day"]);
    assert.deepEqual(booked, told(await seen(stay({ ...secret, source_id: null, day_date: "2031-05-10" }), "bob")), "as a midnight typed by hand");
    const timeline = (await (async () => { plan(stay(secret)); return call("GET", `/trips/${TRIP}/timeline`, undefined, "bob"); })()).body;
    assert.deepEqual(timeline.days.flatMap((d: any) => d.items.map((i: any) => [d.iso, i.dayDate, i.warnings])), [["2031-05-10", "2031-05-10", []]]);
    db.trip_reservations[0].extraction.startsAt = "2031-05-09"; db.trip_reservations[0].starts_at = "2031-05-09T00:00:00+00:00";
    assert.deepEqual((await seen(stay({ starts_at: "2031-05-09T00:00:00+00:00", day_date: "2031-05-08" }))).warnings, ["outside_trip_dates"], "CONTROL: the day before the trip");
    assert.deepEqual((await seen(dinner({ starts_at: "2031-05-20T19:00:00+00:00" }))).warnings, ["outside_trip_dates"], "a copied meetup is on a day too, though none is stored");
    Object.assign(db.trips[0], { timezone: null });
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: "2031-05-09T20:00:00+00:00", created_from: "manual", extraction: null }];
    assert.deepEqual((await seen(stay({ starts_at: "2031-05-09T20:00:00+00:00" }))).warnings, [], "in an unknown zone it can be the 10th");
  });

  it("leaves a row unsettled once its booking was imported again with another time", async () => {
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: "2031-05-10T15:00:00+00:00", created_from: "paste", extraction: { startsAt: "2031-05-10T15:00" } }];
    plan(item(15, { source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T15:00:00+00:00", ends_at: "2031-05-10T16:00:00+00:00" }));
    assert.equal((await read())[0].timeKind, "written");
    Object.assign(db.trip_reservations[0], { starts_at: "2031-05-10T09:00:00+00:00", extraction: { startsAt: "2031-05-10T16:00:00+07:00" } });
    const [i] = await read();
    assert.deepEqual([...times(i), i.startsAt, i.endInstant], ["unsettled", null, "2031-05-10", "2031-05-10T15:00:00+00:00", null]);
  });

  it("keeps the hour of a booking that was an instant when a changed confirmation is imported", async () => {
    db.feature_flags.push({ flag: "reservation_import_enabled", enabled: true });
    const c = client(); const rpc = c.rpc;
    c.rpc = (name: string, args: any) => (name === "trip_write_reservation_import" ? reservationImportFixture(c.from)(name, args) : rpc(name, args));
    _setTestServiceClient(c);
    const paste = async (startsAt: string, endsAt: string) => {
      const content = JSON.stringify({ reservations: [{ type: "flight", title: "TG1", confirmationRef: "ABC", startsAt, endsAt, confidence: 0.9 }] });
      _setTestOpenAI({ chat: { completions: { create: async () => ({ choices: [{ message: { content } }] }) } } } as any);
      const r = await call("POST", `/trips/${TRIP}/reservations/import`, { text: "Your flight, all hours +07:00" });
      assert.equal(r.status, 201, JSON.stringify(r.body));
    };
    try {
      await paste("2031-05-10T15:00:00+07:00", "2031-05-10T17:00:00+07:00");
      const [b] = db.trip_reservations;
      plan(item(15, { source_id: b.id, category: "transport", day_date: "2031-05-10", starts_at: b.starts_at, ends_at: b.ends_at }));
      const before = times((await read())[0]);
      assert.deepEqual([...before, (await read())[0].endInstant], ["moment", BKK, "2031-05-10", "2031-05-10T10:00:00.000Z"]);
      // The hours stay, but the confirmation names no such end any more: no timer.
      for (const [from, to] of [["2031-05-10T16:00:00+07:00", "2031-05-10T18:00:00+07:00"], ["2031-05-10T19:00", "2031-05-10T21:00"], ["10 May, 8 pm", "10 May, 9 pm"]]) {
        await paste(from, to);
        assert.equal(db.trip_reservations.length, 1, "the same booking");
        const [i] = await read();
        assert.deepEqual([i.startsAt, ...times(i), i.endInstant], ["2031-05-10T08:00:00+00:00", ...before, null], from);
      }
    } finally { _setTestOpenAI(null); }
  });

  it("keeps showing only the date of a booking that named no hour when a changed confirmation is imported", async () => {
    db.feature_flags.push({ flag: "reservation_import_enabled", enabled: true }); db.meetups = [];
    const c = client(); const rpc = c.rpc;
    c.rpc = (name: string, args: any) => (name === "trip_write_reservation_import" ? reservationImportFixture(c.from)(name, args) : rpc(name, args));
    _setTestServiceClient(c);
    const paste = async (startsAt: string, endsAt: string) => {
      const content = JSON.stringify({ reservations: [{ type: "stay", title: "Hotel", confirmationRef: "ABC", startsAt, endsAt, confidence: 0.9 }] });
      _setTestOpenAI({ chat: { completions: { create: async () => ({ choices: [{ message: { content } }] }) } } } as any);
      assert.equal((await call("POST", `/trips/${TRIP}/reservations/import`, { text: "Your stay" })).status, 201);
    };
    try {
      await paste("2031-05-10", "2031-05-12");
      const [b] = db.trip_reservations;
      plan(item(15, { source_id: b.id, category: "accommodation", day_date: "2031-05-10", starts_at: b.starts_at, ends_at: b.ends_at }));
      const seen = async () => { const [row] = await withPlanTimes(client(), TRIP, db.trip_plan_items); const { brief } = (await call("GET", `/trips/${TRIP}/daily-brief?date=2031-05-10`)).body; return [...times((await read())[0]), row.plan_time.endKind, row.plan_time.shownStart, row.plan_time.shownEnd, brief.openWindows]; };
      const before = await seen();
      assert.deepEqual(before.slice(0, 6), ["day", null, "2031-05-10", "day", null, null]);
      for (const [from, to] of [["2031-05-11", "2031-05-13"], ["2031-05-11T15:00", "2031-05-13T11:00"], ["2031-05-11T15:00:00+07:00", "2031-05-13T11:00:00+07:00"], ["11 May", "13 May"]]) {
        await paste(from, to);
        assert.equal(db.trip_reservations.length, 1, "the same booking");
        assert.deepEqual(await seen(), before, from);
      }
      Object.assign(db.trip_plan_items[0], { starts_at: "2031-05-10T19:00:00+00:00", ends_at: null });
      assert.equal((await read())[0].timeKind, "unsettled", "CONTROL: an hour typed in the plan is not a date");
      Object.assign(db.trip_reservations[0], { starts_at: "2031-05-10T00:00:00+00:00" }); Object.assign(db.trip_plan_items[0], { starts_at: "2031-05-10T00:00:00+00:00" });
      db.trip_reservations[0].extraction.startsAt = "2031-05-11";
      assert.deepEqual(times((await read())[0]), ["moment", BKK, "2031-05-10"], "reviewed since to 07:00 in Bangkok, the same instant as that midnight");
    } finally { _setTestOpenAI(null); }
  });

  it("leaves a row unsettled once its booking is removed, belongs to another trip or cannot be read", async () => {
    const stay = () => plan(item(15, { source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T11:00:00+00:00" }));
    const b = { id: BOOKING, trip_id: TRIP, starts_at: "2031-05-10T11:00:00+00:00", created_from: "manual", extraction: null };
    db.trip_reservations = [b]; stay();
    assert.equal((await read())[0].timeKind, "moment", "CONTROL");
    db.trip_reservations = [{ ...b, trip_id: OTHER_TRIP }];
    assert.deepEqual(times((await read())[0]), ["unsettled", null, "2031-05-10"]);
    db.trip_reservations = [];
    assert.deepEqual(times((await read())[0]), ["unsettled", null, "2031-05-10"]);
    db.trip_reservations = [b]; broken = new Set(["trip_reservations"]);
    assert.deepEqual(times((await read())[0]), ["unsettled", null, "2031-05-10"]);
  });

  it("follows the source of a row that was changed afterwards", async () => {
    plan(dinner());
    assert.equal((await read())[0].timeKind, "written");
    db.trip_plan_items[0].source_type = "something_new";
    assert.deepEqual(times((await read())[0]), ["unsettled", null, "2031-05-10"]);
  });

  it("knows an accepted move that carries an offset, and doubts the row when the moves cannot be read", async () => {
    plan(dinner({ day_date: "2031-05-10" }));
    move(id(10), "2031-05-10T19:00:00.000Z");
    assert.equal((await read())[0].timeKind, "moment");
    move(id(10), "2031-05-10T19:00:00");
    assert.equal((await read())[0].timeKind, "written", "a payload in the written frame is a written hour");
    broken = new Set(["trip_proposals"]);
    assert.equal((await read())[0].timeKind, "unsettled");
  });

  it("finds an accepted move that named only the end, and promises no end while the moves cannot be read", async () => {
    const tour = { starts_at: "2031-05-10T08:00:00+00:00", ends_at: "2031-05-10T18:00:00+00:00" };
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, type: "activity", created_from: "paste", extraction: { startsAt: "2031-05-10T15:00:00+07:00", endsAt: "2031-05-10T18:00" }, ...tour }];
    plan(item(15, { ...tour, source_id: BOOKING, day_date: "2031-05-10" }));
    const end = async () => { const [i] = await read(); return [i.timeKind, i.endInstant]; };
    assert.deepEqual(await end(), ["moment", "2031-05-10T11:00:00.000Z"], "18:00 as it was written");
    db.trip_plan_items[0]!.ends_at = "2031-05-10T13:00:00+00:00";
    assert.deepEqual(await end(), ["moment", null], "nothing says what this end is");
    db.trip_proposals = [{ trip_id: TRIP, proposal_type: "move_plan", status: "accepted", payload_json: { plan_id: id(15), ends_at: "2031-05-10T20:00:00+07:00" } }];
    assert.deepEqual(await end(), ["moment", "2031-05-10T13:00:00.000Z"], "the move does");
    db.trip_plan_items[0]!.ends_at = tour.ends_at;
    broken = new Set(["trip_proposals"]);
    assert.deepEqual(await end(), ["moment", null], "a move may have set these digits as an instant");
    assert.equal((await withPlanTimes(client() as never, TRIP, db.trip_plan_items as never))[0]!.plan_time.unread, true, "it is a failed read, and no fact about the booking");
  });

  it("claims no overlap from an unsettled hour", async () => {
    const twin = item(16, { title: "Twin", day_date: "2031-05-10", starts_at: "2031-05-10T18:30:00+00:00" });
    plan(stray(), twin);
    assert.deepEqual((await read()).flatMap((i) => i.warnings), []);
    plan(stray({ source_type: "place" }), twin);
    assert.deepEqual((await read()).flatMap((i) => i.warnings), ["time_overlap", "time_overlap"], "CONTROL");
  });

  it("answers the same on the plan's map", async () => {
    plan(dinner({ lat: 1, lng: 2 }), stray({ lat: 1, lng: 2 }));
    const { body } = await call("GET", `/trips/${TRIP}/plan/map`);
    assert.deepEqual(body.items.map(times), [["written", BKK, "2031-05-10"], ["unsettled", null, "2031-05-10"]]);
  });
});

describe("GET /trips/:id/timeline", () => {
  it("groups and orders by the same day and moment, and shows no local time it cannot know", async () => {
    plan(dinner(), flight(), stray());
    const { status, body } = await call("GET", `/trips/${TRIP}/timeline`);
    assert.equal(status, 200, JSON.stringify(body));
    const day = body.days.find((d: any) => d.iso === "2031-05-10");
    assert.deepEqual(day.items.map((i: any) => [i.title, i.timeKind, i.local.timezone, i.local.localStartsAt]), [
      ["Flight", "moment", BKK, "2031-05-10T18:00"], ["Stray", "unsettled", null, null], ["Dinner", "written", BKK, "2031-05-10T19:00"],
    ]);
    assert.equal(day.items[2].dayDate, null, "the stored day is not rewritten");
    assert.deepEqual([body.undated, body.conflicts], [[], []]);
  });

  it("shows the local time on the clock of the plan, also at the end of the last stage and with a stage without a start", async () => {
    const stage = (timezone: string, starts_at: string | null, ends_at: string | null) => ({ trip_id: TRIP, timezone, state: "planned", starts_at, ends_at });
    const local = async (n: number) => { const { body } = await call("GET", `/trips/${TRIP}/timeline`); const i = body.days.flatMap((d: any) => d.items).find((x: any) => x.id === id(n)); return [i.timeZone, i.local.timezone, i.local.localStartsAt, i.local.localEndsAt]; };
    db.trip_stages = [stage("Asia/Tokyo", "2031-05-09T00:00:00+00:00", "2031-05-10T09:00:00+00:00")];
    plan(flight({ starts_at: "2031-05-10T09:00:00+00:00", ends_at: "2031-05-10T10:00:00+00:00" }), dinner({ starts_at: "2031-05-10T18:00:00+00:00" }));
    assert.deepEqual([await local(11), await local(10)], [["Asia/Tokyo", "Asia/Tokyo", "2031-05-10T18:00", "2031-05-10T19:00"], ["Asia/Tokyo", "Asia/Tokyo", "2031-05-10T18:00", null]]);
    db.trip_stages = [stage("Asia/Tokyo", null, "2031-05-10T09:00:00+00:00")];
    plan(flight({ starts_at: "2031-05-10T08:00:00+00:00" }));
    assert.deepEqual(await local(11), ["Asia/Tokyo", "Asia/Tokyo", "2031-05-10T17:00", null]);
  });

  it("claims no conflict from an unsettled hour", async () => {
    const twin = item(16, { day_date: "2031-05-10", starts_at: "2031-05-10T18:30:00+00:00", ends_at: "2031-05-10T20:00:00+00:00" });
    plan(stray({ ends_at: "2031-05-10T20:00:00+00:00" }), twin);
    assert.deepEqual((await call("GET", `/trips/${TRIP}/timeline`)).body.conflicts, []);
    db.trip_plan_items[0].source_type = "place";
    assert.equal((await call("GET", `/trips/${TRIP}/timeline`)).body.conflicts.length, 1, "CONTROL");
  });
});

// ── Creating ─────────────────────────────────────────────────────────────────

describe("POST /trips/:id/plan/items and the add doors", () => {
  it("keeps the digits of a written hour, whatever offset hangs on them", async () => {
    const media = await create({ sourceType: "place", sourceId: "p1", dayDate: "2031-05-10", startsAt: "2031-05-10T10:00:00.000Z", endsAt: "2031-05-10T12:00:00.000Z" });
    assert.equal(media.status, 201, JSON.stringify(media.body));
    assert.deepEqual([media.row!.starts_at, media.row!.ends_at], ["2031-05-10T10:00:00+00:00", "2031-05-10T12:00:00+00:00"]);
    assert.deepEqual(times(media.body), ["written", BKK, "2031-05-10"]);
    const byHand = await create({ dayDate: "2031-05-10", startsAt: "2031-05-10T19:00:00+07:00" });
    assert.equal(byHand.row!.starts_at, "2031-05-10T19:00:00+00:00");
    assert.equal((await create({ dayDate: "2031-05-10", startsAt: "soon" })).status, 400);
  });

  it("stores an hour without a day as the moment it will be read as, or refuses it", async () => {
    const zoned = await create({ startsAt: "2031-05-10T19:00:00", endsAt: "2031-05-10T21:00:00" });
    assert.deepEqual([zoned.row!.starts_at, zoned.row!.ends_at], ["2031-05-10T12:00:00+00:00", "2031-05-10T14:00:00+00:00"]);
    assert.deepEqual(times(zoned.body), ["moment", BKK, "2031-05-10"]);
    db.trips[0].timezone = null;
    const before = db.trip_plan_items.length;
    const refused = await create({ startsAt: "2031-05-10T19:00:00" });
    assert.equal(refused.status, 400);
    assert.match(refused.body.message, /time zone/);
    broken = new Set(["trips"]);
    assert.notEqual((await create({ startsAt: "2031-05-10T19:00:00" })).status, 201);
    assert.equal(db.trip_plan_items.length, before, "nothing was stored");
    broken = new Set();
    assert.equal((await create({ startsAt: "2031-05-10T19:00:00Z" })).status, 201, "an instant needs no zone");
  });

  it("stores no end as a moment when nobody can say on whose clock it is", async () => {
    const add = (o: Row) => create({ startsAt: "2031-05-10T10:00:00", endsAt: "2031-05-10T18:00:00", ...o });
    const flown = await add({ category: "transport" });
    assert.deepEqual([flown.status, flown.body.message, db.trip_plan_items.length], [400, "We cannot tell which time zone this ends in, so the end cannot be saved. Leave the end out.", 0]);
    assert.equal((await add({ category: "transport", endsAt: "2031-05-10T18:00:00+09:00" })).row!.ends_at, "2031-05-10T09:00:00+00:00", "an offset says it");
    assert.equal((await add({ category: "activity" })).row!.ends_at, "2031-05-10T11:00:00+00:00");
    db.trip_stages = [{ trip_id: TRIP, timezone: "Asia/Tokyo", state: "planned", starts_at: "2031-05-10T08:00:00+00:00", ends_at: null }];
    assert.deepEqual([(await add({ category: "transport" })).status, (await add({ category: "other" })).status], [400, 400], "it can land in Tokyo, or change planes on the way");
    const evening = await add({ category: "activity" });
    assert.deepEqual([evening.status, /Bangkok time or Tokyo time/.test(evening.body.message)], [400, true], "it began in Bangkok, and 18:00 is only in Tokyo");
  });

  it("writes nothing for a booking it cannot read", async () => {
    broken = new Set(["trip_reservations"]);
    const r = await create({ sourceId: BOOKING, dayDate: "2031-05-10", startsAt: "2031-05-10T19:00:00" });
    assert.equal(r.status, 503);
    assert.equal(db.trip_plan_items.length, 0);
  });

  it("answers the fields after adding a meetup, and stores no day for it", async () => {
    const r = await call("POST", `/meetups/${id(60)}/add-to-trip-plan`, { tripId: TRIP });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([r.body.dayDate, r.body.startsAt, ...times(r.body)], [null, "2031-05-10T19:00:00+00:00", "written", BKK, "2031-05-10"]);
  });

  it("does so for a place from Discover as well, by either write path", async () => {
    db.discovery_places = [{ id: id(70), name: "Wat Arun", status: "active", submitted_by: ALICE, lat: 13.7, lng: 100.4, category: "culture", place_type: null, image_url: null, city: "Bangkok" }];
    for (const kernel of [false, true]) {
      plan(); if (kernel) db.feature_flags.push({ flag: "trip_kernel_enabled", enabled: true });
      const r = await call("POST", `/places/${id(70)}/add-to-trip-plan`, { tripId: TRIP, dayDate: "2031-05-10", startsAt: "2031-05-10T10:00:00+07:00" });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.deepEqual([r.body.startsAt, ...times(r.body)], ["2031-05-10T10:00:00+00:00", "written", BKK, "2031-05-10"], `kernel ${kernel}`);
      const m = await call("POST", `/meetups/${id(60)}/add-to-trip-plan`, { tripId: TRIP });
      assert.deepEqual([m.status, ...times(m.body)], [201, "written", BKK, "2031-05-10"], `kernel ${kernel}`);
    }
  });

  it("sends the same times to the Trip Kernel", async () => {
    db.feature_flags.push({ flag: "trip_kernel_enabled", enabled: true });
    const made = await create({ dayDate: "2031-05-10", startsAt: "2031-05-10T19:00:00Z" });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(commands[0].payload.starts_at, "2031-05-10T19:00:00");
    assert.deepEqual(times(made.body), ["written", BKK, "2031-05-10"]);
    plan(dinner());
    const changed = await patch(10, { title: "Late dinner", dayDate: null, startsAt: null });
    assert.deepEqual([commands[1].type, commands[1].payload.patch], ["UPDATE_PLAN", { title: "Late dinner" }]);
    assert.deepEqual(times(changed.body), ["written", BKK, "2031-05-10"]);
  });
});

// ── Changing ─────────────────────────────────────────────────────────────────

describe("PATCH /trips/:id/plan/items/:itemId", () => {
  /** What the installed app sends for a corrected note: everything, and no endsAt. */
  const oldForm = (o: Row) => ({ title: "Dinner", category: "dining", locationName: null, status: "tentative", lockType: "flexible", notes: "window seat", ...o });

  it("keeps the hour when an older app edits a note on an item without a day", async () => {
    for (const make of [dinner, flight, (o: Row = {}) => stray({ day_date: null, ...o })]) {
      const stored = make({ ends_at: "2031-05-10T22:00:00+00:00" }); plan({ ...stored });
      const r = await patch(Number(stored.id.slice(0, 8)), oldForm({ dayDate: null, startsAt: null }));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual([r.row.notes, r.row.day_date, r.row.starts_at, r.row.ends_at], ["window seat", null, stored.starts_at, stored.ends_at], stored.title);
      assert.equal(r.body.startsAt, stored.starts_at);
    }
  });

  it("clears it when the time is really cleared", async () => {
    plan(dinner({ ends_at: "2031-05-10T22:00:00+00:00" }));
    const today = await patch(10, { dayDate: null, startsAt: null, endsAt: null });
    assert.deepEqual([today.row.starts_at, today.row.ends_at], [null, null]);
    plan(dinner({ day_date: "2031-05-10", ends_at: "2031-05-10T22:00:00+00:00" }));
    const older = await patch(10, oldForm({ dayDate: null, startsAt: null }));
    assert.deepEqual([older.row.day_date, older.row.starts_at, older.row.ends_at], [null, null, null], "it had a day: the person took it away, and no end is left behind");
  });

  it("does not turn a hand-written hour into a moment by taking its day away", async () => {
    plan(item(20, { day_date: "2031-05-10", starts_at: "2031-05-10T19:00:00+00:00", ends_at: "2031-05-10T20:00:00+00:00" }));
    const r = await patch(20, { dayDate: null });
    assert.deepEqual([r.row.day_date, r.row.starts_at, r.row.ends_at], [null, null, null]);
  });

  it("moves the end with the start", async () => {
    plan(dinner({ day_date: "2031-05-10", ends_at: "2031-05-10T21:00:00+00:00" }));
    const r = await patch(10, { dayDate: "2031-05-10", startsAt: "2031-05-10T22:00:00" });
    assert.equal(r.status, 200, "2750's CHECK refused this start beside the old end");
    assert.deepEqual([r.row.starts_at, r.row.ends_at], ["2031-05-10T22:00:00+00:00", "2031-05-11T00:00:00+00:00"]);
    const own = await patch(10, { startsAt: "2031-05-10T18:00:00", endsAt: "2031-05-10T18:30:00Z" });
    assert.deepEqual([own.row.starts_at, own.row.ends_at], ["2031-05-10T18:00:00+00:00", "2031-05-10T18:30:00+00:00"]);
  });

  it("drops an end that was left behind without a start and now lies before it", async () => {
    plan(item(20, { day_date: "2031-05-10", ends_at: "2031-05-09T21:00:00+00:00" }));
    assert.equal((await patch(20, { dayDate: "2031-05-10", startsAt: "2031-05-10T19:00:00" })).row.ends_at, null);
  });

  it("moves the hour with a new day", async () => {
    plan(item(20, { day_date: "2031-05-10", starts_at: "2031-05-10T19:00:00+00:00", ends_at: "2031-05-10T21:00:00+00:00" }), dinner());
    const r = await patch(20, { dayDate: "2031-05-12" });
    assert.deepEqual([r.row.day_date, r.row.starts_at, r.row.ends_at], ["2031-05-12", "2031-05-12T19:00:00+00:00", "2031-05-12T21:00:00+00:00"]);
    const copy = await patch(10, { dayDate: "2031-05-10" });
    assert.deepEqual([copy.row.day_date, copy.row.starts_at], ["2031-05-10", "2031-05-10T19:00:00+00:00"], "the day it already stood on");
  });

  it("reads an hour without an offset for a moment in the trip's zone, or refuses it", async () => {
    plan(flight({ day_date: "2031-05-10", ends_at: "2031-05-10T13:00:00+00:00" }));
    const older = await patch(11, oldForm({ dayDate: "2031-05-10", startsAt: "2031-05-10T18:00:00" }));
    assert.deepEqual([older.row.starts_at, older.row.ends_at], ["2031-05-10T11:00:00+00:00", "2031-05-10T13:00:00+00:00"], "18:00 in Bangkok: unchanged");
    const today = await patch(11, { dayDate: "2031-05-10", startsAt: "2031-05-10T20:30:00+07:00" });
    assert.deepEqual([today.row.starts_at, today.row.ends_at, ...times(today.body)], ["2031-05-10T13:30:00+00:00", "2031-05-10T15:30:00+00:00", "moment", BKK, "2031-05-10"]);
    db.trips[0].timezone = "Mars/Phobos";
    const refused = await patch(11, { dayDate: "2031-05-10", startsAt: "2031-05-10T09:00:00" });
    assert.equal(refused.status, 400);
    assert.match(refused.body.message, /time zone/);
    assert.doesNotMatch(refused.body.message, /day and the time together/, "they were together");
    assert.deepEqual([refused.row.starts_at, refused.row.notes], ["2031-05-10T13:30:00+00:00", "window seat"], "nothing was stored; the note is from before");
  });

  it("saves the rest of an older app's form, and leaves the time alone, where no zone can read it", async () => {
    db.trips[0].timezone = null;
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: "2031-05-10T11:00:00+00:00", created_from: "manual", extraction: null }];
    const stay = { day_date: "2031-05-10", starts_at: "2031-05-10T11:00:00+00:00", ends_at: "2031-05-10T13:00:00+00:00" };
    for (const make of [flight, (o: Row) => item(11, { source_id: BOOKING, ...o })]) {
      plan(make(stay));
      const note = await patch(11, oldForm({ dayDate: "2031-05-10", startsAt: "2031-05-10T18:00:00" }));
      assert.deepEqual([note.status, note.row.notes, note.row.starts_at, note.row.ends_at, note.body.timeKind], [200, "window seat", stay.starts_at, stay.ends_at, "moment"]);
      const typed = await patch(11, oldForm({ notes: "aisle", dayDate: "2031-05-10", startsAt: "2031-05-10T18:10:00" }));
      assert.notDeepEqual([typed.status, typed.row.starts_at], [200, stay.starts_at], "no zone is ten minutes off: this hour was typed");
      plan(make({ ...stay }));
      const day = await patch(11, oldForm({ notes: "aisle", dayDate: "2031-05-11", startsAt: "2031-05-11T18:00:00" }));
      assert.notDeepEqual([day.status, day.row.starts_at, day.row.day_date], [200, stay.starts_at, "2031-05-10"], "another day is a change of the time and is not dropped in silence");
    }
  });

  it("does not drop an hour in silence that an older app's form changed to one on two clocks", async () => {
    db.trip_stages = [{ trip_id: TRIP, timezone: "Europe/Paris", state: "planned", starts_at: "2031-05-10T12:00:00+00:00", ends_at: null }];
    plan(flight({ day_date: "2031-05-10" })); // 18:00 in Bangkok
    const typed = await patch(11, oldForm({ dayDate: "2031-05-10", startsAt: "2031-05-10T18:30:00" }));
    assert.deepEqual([typed.status, typed.row.starts_at], [400, "2031-05-10T11:00:00+00:00"]);
    assert.match(typed.body.message, /Paris time or Bangkok time/);
    const note = await patch(11, oldForm({ dayDate: "2031-05-10", startsAt: "2031-05-10T18:00:00" }));
    assert.deepEqual([note.status, note.row.notes, note.row.starts_at], [200, "window seat", "2031-05-10T11:00:00+00:00"], "the hour it shows was not changed");
  });

  it("reads the hour of an event on a new day in the stage of that day", async () => {
    db.trip_stages = [{ trip_id: TRIP, timezone: "Asia/Tokyo", state: "planned", starts_at: "2031-05-12T00:00:00+00:00", ends_at: "2031-05-14T00:00:00+00:00" }];
    plan(flight({ starts_at: "2031-05-10T13:00:00+00:00" })); // 20:00 in Bangkok
    const r = await patch(11, { dayDate: "2031-05-13", startsAt: "2031-05-13T20:00:00" });
    assert.deepEqual([r.row.starts_at, ...times(r.body)], ["2031-05-13T11:00:00+00:00", "moment", "Asia/Tokyo", "2031-05-13"]);
  });

  it("reads an hour typed for the end of the last stage there, and refuses one that nobody can place", async () => {
    const stage = (timezone: string, starts_at: string, ends_at: string | null) => ({ trip_id: TRIP, timezone, state: "planned", starts_at, ends_at });
    const typed = async (hour: string, day = "2031-05-14") => { plan(flight()); return patch(11, { dayDate: day, startsAt: `${day}T${hour}:00` }); };
    const tokyo = stage("Asia/Tokyo", "2031-05-12T00:00:00+00:00", "2031-05-14T09:00:00+00:00");
    db.trip_stages = [tokyo];
    db.trips[0].timezone = "Asia/Tokyo";
    const leaves = await typed("18:00");
    assert.deepEqual([leaves.row.starts_at, ...times(leaves.body)], ["2031-05-14T09:00:00+00:00", "moment", "Asia/Tokyo", "2031-05-14"]);
    db.trips[0].timezone = BKK;
    const atHome = await typed("18:00");
    assert.deepEqual([atHome.status, atHome.row.starts_at, atHome.body.message], [400, "2031-05-10T11:00:00+00:00", "We cannot tell which time zone the trip is in at this hour: it could be Tokyo time or Bangkok time. Nothing was saved. Choose another hour."]);
    db.trips[0].timezone = "Asia/Tokyo"; db.trip_stages = [stage("Europe/Paris", "2031-05-12T10:00:00+00:00", null)];
    const before = await typed("13:00", "2031-05-12"); // at home, hours before the stage in the west begins: it was stored as 11:00Z
    assert.deepEqual([before.status, before.row.starts_at], [400, "2031-05-10T11:00:00+00:00"]);
    assert.match(before.body.message, /Paris time or Tokyo time/);
    assert.equal((await typed("09:00", "2031-05-12")).row.starts_at, "2031-05-12T00:00:00+00:00", "CONTROL: only one clock shows it");
    const made = await create({ startsAt: "2031-05-12T13:00:00" });
    assert.deepEqual([made.status, /Paris time or Tokyo time/.test(made.body.message)], [400, true], "a new item too");
    db.trips[0].timezone = BKK;
    db.trip_stages = [tokyo, stage("Asia/Seoul", "2031-05-14T09:00:00+00:00", null)];
    assert.deepEqual([(await typed("18:00")).row.starts_at, times((await typed("18:00")).body)[1]], ["2031-05-14T09:00:00+00:00", "Asia/Seoul"], "one clock: it is the start of the next stage");
    db.trip_stages = [tokyo, stage(BKK, "2031-05-14T09:00:00+00:00", null)];
    const either = await typed("17:30");
    assert.deepEqual([either.status, either.row.starts_at], [400, "2031-05-10T11:00:00+00:00"]);
    assert.match(either.body.message, /cannot tell which time zone the trip is in at this hour/, "the trip's own zone is known: the text must not deny it");
  });

  it("knows a layover by its own session, and by nothing else once one of its hours was changed", async () => {
    db.trip_stages = [{ trip_id: TRIP, timezone: "Asia/Tokyo", state: "planned", starts_at: null, ends_at: null }];
    db.layover_sessions = [{ id: id(62), arrival_time: "2031-05-10T11:00:00+00:00", departure_time: "2031-05-10T17:30:00+00:00" }];
    const stop = item(11, { source_type: "layover_session", source_id: id(62), category: "transport", day_date: "2031-05-10", starts_at: "2031-05-10T11:00:00+00:00", ends_at: "2031-05-10T17:30:00+00:00" });
    const end = async (o: Row = {}) => { plan({ ...stop, ...o }); return (await call("GET", `/trips/${TRIP}/plan`)).body.items[0].endInstant; };
    assert.equal(await end(), "2031-05-10T17:30:00.000Z");
    assert.equal(await end({ ends_at: "2031-05-10T18:30:00+00:00" }), null);
    db.layover_sessions[0].departure_time = "2031-05-10T16:00:00+00:00"; assert.equal(await end(), null, "the session was changed since");
    db.layover_sessions = []; assert.equal(await end(), null);
  });

  it("saves an hour beside a stage without dates, shows it as it was typed, and rings no timer there", async () => {
    const undated = { trip_id: TRIP, timezone: "Asia/Tokyo", state: "planned", starts_at: null, ends_at: null };
    db.trip_stages = [undated]; db.events = [{ id: id(61), starts_at: "2031-05-10T11:00:00+00:00", ends_at: "2031-05-10T13:00:00+00:00" }];
    plan(flight({ ends_at: "2031-05-10T13:00:00+00:00" }));
    const listed = async () => (await call("GET", `/trips/${TRIP}/plan`)).body;
    const before = await listed();
    assert.deepEqual(before.tripZones, { base: BKK, stages: [{ zone: "Asia/Tokyo", from: null, to: null }] }, "by which the form names the zone");
    assert.equal(before.items[0].endInstant, "2031-05-10T13:00:00.000Z", "a copied event is an instant wherever the trip goes");
    const r = await patch(11, { dayDate: "2031-05-10", startsAt: "2031-05-10T20:00:00", readIn: BKK });
    assert.deepEqual([r.status, r.row.starts_at, r.row.ends_at, "readIn" in r.row], [200, "2031-05-10T13:00:00+00:00", "2031-05-10T15:00:00+00:00", false], JSON.stringify(r.body));
    assert.deepEqual([...times(r.body), r.body.endInstant], ["moment", BKK, "2031-05-10", null], "it may have been meant in Tokyo");
    const made = await create({ startsAt: "2031-05-10T20:00:00" });
    assert.deepEqual([made.status, made.row!.starts_at], [201, "2031-05-10T13:00:00+00:00"]);
    undated.starts_at = "2031-05-12T00:00:00+00:00" as any;
    assert.equal((await listed()).items[0].endInstant, null, "the stage begins after it, but the dates can have come later than the hour");
    undated.starts_at = "2031-05-10T00:00:00+00:00" as any;
    const moved = (await listed()).items[0];
    assert.deepEqual([...times(moved), moved.endInstant], ["moment", "Asia/Tokyo", "2031-05-10", null], "the stage covers it now: 20:00 is shown as 22:00, and nobody knows whose 20:00 it was");
    plan(flight({ ends_at: "2031-05-10T13:00:00+00:00" }));
    assert.equal((await listed()).items[0].endInstant, "2031-05-10T13:00:00.000Z", "CONTROL: the event as it was copied is still an instant");
    undated.timezone = "Asia/Ho_Chi_Minh"; plan(flight({ starts_at: "2031-05-10T13:00:00+00:00", ends_at: "2031-05-10T15:00:00+00:00" }));
    assert.equal((await listed()).items[0].endInstant, "2031-05-10T15:00:00.000Z", "CONTROL: a stage on the clock of the trip leaves no doubt");
    Object.assign(undated, { timezone: "Asia/Tokyo", starts_at: null }); broken = new Set(["events"]); plan(flight({ ends_at: "2031-05-10T13:00:00+00:00" }));
    assert.equal((await listed()).items[0].endInstant, null, "the event could not be read");
    broken = new Set(["trip_stages"]);
    assert.equal((await listed()).tripZones, null, "unread is said, and is not unknown");
  });

  it("does not read an hour in another zone than the form has named", async () => {
    plan(flight());
    const typed = (readIn: string | null, startsAt = "2031-05-10T20:00:00") => patch(11, { dayDate: "2031-05-10", startsAt, readIn });
    for (const named of ["Asia/Tokyo", null, "Mars/Phobos"]) {
      const r = await typed(named);
      assert.deepEqual([r.status, r.row.starts_at], [400, "2031-05-10T11:00:00+00:00"], String(named));
      assert.match(r.body.message, /^This hour is now read in Asia\/Bangkok, which the form did not say\. Nothing was saved\./);
    }
    assert.equal((await typed("Asia/Ho_Chi_Minh")).row.starts_at, "2031-05-10T13:00:00+00:00", "another name for the same hour");
    db.trip_stages = [{ trip_id: TRIP, timezone: null, state: "planned", starts_at: "2031-05-12T00:00:00+00:00", ends_at: "2031-05-14T00:00:00+00:00" }];
    const nobody = await patch(11, { dayDate: "2031-05-13", startsAt: "2031-05-13T20:00:00", readIn: null });
    assert.deepEqual([nobody.status, nobody.body.message], [400, "At this hour the trip is in a stage whose time zone we do not know. Nothing was saved. Choose an hour outside that stage."]);
    // What this app sends is never taken for the untouched form of an older one, not even the hour it shows on the day that is stored.
    plan(flight({ day_date: "2031-05-10", starts_at: "2031-05-10T20:00:00+00:00" })); // 03:00 on the 11th in Bangkok
    assert.equal((await patch(11, { title: "x", dayDate: "2031-05-10", startsAt: "2031-05-10T03:00:00", readIn: BKK })).row.starts_at, "2031-05-09T20:00:00+00:00");
    plan(flight());
    db.trips[0].timezone = null; db.trip_stages = [];
    const none = await patch(11, { title: "x", dayDate: "2031-05-10", startsAt: "2031-05-10T20:00:00", readIn: null });
    assert.deepEqual([none.status, none.row.title], [400, "Flight"]);
    assert.match(none.body.message, /give the trip a stage with its dates/);
  });

  it("refuses an hour that the plan would show as another one", async () => {
    db.trips[0].timezone = "Europe/London"; plan(flight());
    const skipped = await patch(11, { dayDate: "2031-03-30", startsAt: "2031-03-30T01:30:00", readIn: "Europe/London" });
    assert.deepEqual([skipped.status, skipped.row.starts_at], [400, "2031-05-10T11:00:00+00:00"]);
    assert.match(skipped.body.message, /clocks are changed that day and skip this hour/);
    const at19 = await patch(11, { dayDate: "2031-05-10", startsAt: "2031-05-10T19:00:00", readIn: "Europe/London" });
    assert.deepEqual([at19.status, at19.body.timeZone, at19.row.starts_at], [200, "Europe/London", "2031-05-10T18:00:00+00:00"], "CONTROL");
  });

  it("leaves the time alone when an older app sends the stored day with an hour of the day before or after", async () => {
    const held = (o: Row) => { db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, created_from: "manual", extraction: null, ...o }]; };
    for (const [timezone, stored, sent] of [
      [null, { day_date: "2031-05-11", starts_at: "2031-05-11T01:30:00+00:00" }, "2031-05-11T21:30:00"], // 21:30 on the 10th in New York
      [BKK, { day_date: "2031-05-10", starts_at: "2031-05-10T20:00:00+00:00" }, "2031-05-10T03:00:00"], // 03:00 on the 11th in Bangkok
    ] as const) for (const o of [{ source_id: BOOKING }, { source_type: "event" }]) {
      db.trips[0].timezone = timezone; held({ starts_at: stored.starts_at });
      plan(item(20, { ...stored, ...o }));
      const r = await patch(20, oldForm({ dayDate: stored.day_date, startsAt: sent }));
      assert.deepEqual([r.status, r.row.notes, r.row.day_date, r.row.starts_at, r.body?.timeKind], [200, "window seat", stored.day_date, stored.starts_at, "moment"], JSON.stringify([timezone, o]));
    }
    const typed = await patch(20, oldForm({ dayDate: "2031-05-10", startsAt: "2031-05-10T04:00:00" }));
    assert.equal(typed.row.starts_at, "2031-05-09T21:00:00+00:00", "CONTROL: another hour is a change");
  });

  it("keeps the instant of a booking whose hour was not changed, and shows another one as it was typed", async () => {
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: "2031-05-10T11:00:00+00:00", ends_at: "2031-05-10T13:00:00+00:00", created_from: "manual", extraction: null }];
    const stay = () => plan(item(20, { source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T11:00:00+00:00", ends_at: "2031-05-10T13:00:00+00:00" }));
    for (const startsAt of ["2031-05-10T18:00:00", "2031-05-10T18:00:00+07:00"]) {
      stay();
      const note = await patch(20, oldForm({ dayDate: "2031-05-10", startsAt }));
      assert.deepEqual([note.row.starts_at, note.row.ends_at, note.body.timeKind], ["2031-05-10T11:00:00+00:00", "2031-05-10T13:00:00+00:00", "moment"], startsAt);
    }
    const typed = await patch(20, { dayDate: "2031-05-10", startsAt: "2031-05-10T20:30:00+07:00" });
    assert.deepEqual([typed.row.starts_at, typed.row.ends_at, typed.body.timeKind, typed.body.endInstant], ["2031-05-10T20:30:00.000003+00:00", "2031-05-10T22:30:00+00:00", "written", null], "a manual booking without a kind may be a journey");
    stay(); broken = new Set(["trip_stages"]);
    assert.deepEqual([(await patch(20, { startsAt: "2031-05-10T18:00:00" })).status, db.trip_plan_items[0].starts_at], [503, "2031-05-10T11:00:00+00:00"], "it may be the hour the item has");
    db.trip_plan_items[0].source_type = "something_new";
    assert.equal((await patch(20, { startsAt: "2031-05-10T18:00:00" })).row.starts_at, "2031-05-10T18:00:00+00:00", "no zone would settle this one");
  });

  it("does not drop an hour typed for an event that has none", async () => {
    db.trips[0].timezone = null;
    plan(flight({ day_date: "2031-05-10", starts_at: null, ends_at: null }));
    assert.equal((await patch(11, oldForm({ dayDate: "2031-05-10", startsAt: "2031-05-10T18:00:00" }))).status, 400);
  });

  it("moves a booking to the day it is given, since its hour names the day", async () => {
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: "2031-05-10T20:00:00+00:00", ends_at: null, created_from: "manual", extraction: null }];
    plan(item(20, { source_id: BOOKING, day_date: "2031-05-11", starts_at: "2031-05-10T20:00:00+00:00", ends_at: null })); // 03:00 on the 11th in Bangkok
    assert.equal((await patch(20, { dayDate: "2031-05-11" })).row.starts_at, "2031-05-10T20:00:00+00:00", "that is its day already");
    const r = await patch(20, { dayDate: "2031-05-13" });
    assert.deepEqual([r.status, r.row.starts_at, r.body.effectiveDay, r.body.timeKind], [200, "2031-05-13T03:00:00.000001+00:00", "2031-05-13", "written"]);
  });

  it("stores an end so that it is read as it was typed", async () => {
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, type: "activity", starts_at: "2031-05-10T08:00:00+00:00", created_from: "paste", extraction: { startsAt: "2031-05-10T15:00:00+07:00", endsAt: "2031-05-10T18:00" } }];
    plan(item(20, { source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T08:00:00+00:00" }));
    const same = await patch(20, { endsAt: "2031-05-10T18:00:00+07:00" });
    assert.deepEqual([same.row.ends_at, same.body.endInstant], ["2031-05-10T18:00:00+00:00", "2031-05-10T11:00:00.000Z"]);
    const other = await patch(20, { endsAt: "2031-05-10T19:00:00+07:00" });
    assert.deepEqual([other.row.ends_at, other.body.endInstant, other.body.timeKind], ["2031-05-10T19:00:00+00:00", "2031-05-10T12:00:00.000Z", "moment"]);
    const start = await patch(20, { startsAt: "2031-05-10T16:00:00+07:00" });
    assert.deepEqual([start.row.starts_at, start.row.ends_at], ["2031-05-10T16:00:00.000003+00:00", "2031-05-10T20:00:00+00:00"], "15:00 to 19:00, an hour later");
  });

  it("moves the arrival of a flight by the hours it shows, on the clock it lands on, or drops it", async () => {
    const [left, lands] = ["2031-05-10T03:00:00+00:00", "2031-05-10T09:00:00+00:00"]; // 10:00 in Bangkok, 18:00 in Tokyo
    const tokyo = { trip_id: TRIP, timezone: "Asia/Tokyo", state: "planned", starts_at: "2031-05-10T09:00:00+00:00", ends_at: null };
    const flown = (stages: Row[]) => {
      db.trip_stages = stages; db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, type: "flight", starts_at: left, ends_at: lands, created_from: "paste", extraction: { type: "flight", startsAt: "2031-05-10T10:00+07:00", endsAt: "2031-05-10T18:00+09:00" } }];
      plan(item(20, { source_id: BOOKING, category: "transport", day_date: "2031-05-10", starts_at: left, ends_at: lands }));
    };
    const moved = async (o: Row) => { const r = await patch(20, o); return [r.status, r.row.starts_at, r.row.ends_at, r.body.endInstant]; };
    flown([tokyo]); assert.deepEqual(await moved({ dayDate: "2031-05-11" }), [200, "2031-05-11T10:00:00.000003+00:00", "2031-05-11T18:00:00+00:00", null], "a day later it lands at 18:00 in Tokyo, not at 16:00");
    flown([tokyo]); assert.deepEqual(await moved({ startsAt: "2031-05-10T11:00:00" }), [200, "2031-05-10T11:00:00.000003+00:00", "2031-05-10T19:00:00+00:00", null], "an hour later: 19:00");
    flown([tokyo]); assert.deepEqual(await moved({ startsAt: "2031-05-10T10:00:00" }), [200, left, lands, "2031-05-10T09:00:00.000Z"], "CONTROL: its own hour changes nothing");
    flown([{ ...tokyo, timezone: null }]); assert.deepEqual(await moved({ startsAt: "2031-05-10T11:00:00+07:00" }), [200, "2031-05-10T11:00:00.000001+00:00", null, null], "nobody knows what hour it lands at: it is dropped");
  });

  it("says why an end cannot be saved instead of failing on it", async () => {
    db.trips[0].timezone = "America/New_York";
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: "2031-05-10T17:00:00+00:00", ends_at: "2031-05-10T18:00:00+00:00", created_from: "manual", extraction: null }];
    plan(item(20, { source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T17:00:00+00:00", ends_at: "2031-05-10T18:00:00+00:00" }), dinner({ day_date: "2031-05-10" }));
    const later = await patch(20, { endsAt: "2031-05-10T15:00:00-04:00" }); // 15:00 beside a start at 13:00, but its digits lie before 17:00Z
    assert.deepEqual([later.status, later.row.ends_at], [400, "2031-05-10T18:00:00+00:00"]);
    assert.match(later.body.message, /beside the start this plan has/);
    const before = await patch(10, { endsAt: "2031-05-10T18:00:00" });
    assert.deepEqual([before.status, before.body.message], [400, "The end is before the start."]);
    assert.equal((await create({ dayDate: "2031-05-10", startsAt: "2031-05-10T19:00:00", endsAt: "2031-05-10T18:00:00" })).status, 400);
  });

  describe("an hour typed in the plan over that of a booking", () => {
    const booked = (o: Row = {}, text: Row = {}): Row => ({ id: BOOKING, trip_id: TRIP, user_id: ALICE, type: "activity", title: "Dinner", status: "confirmed", created_from: "paste", version: 1, starts_at: "2031-05-10T19:00:00+00:00", ends_at: "2031-05-10T21:00:00+00:00", extraction: { type: "activity", startsAt: "2031-05-10T19:00", endsAt: "2031-05-10T21:00", ...text }, ...o });
    const seat = (o: Row = {}, b: Row = booked()) => { db.trip_reservations = [b]; plan(item(20, { source_id: BOOKING, day_date: "2031-05-10", starts_at: b.starts_at, ends_at: b.ends_at, ...o })); };
    const shown = async () => { const [i] = (await call("GET", `/trips/${TRIP}/plan`)).body.items; return [i.startsAt.slice(0, 16), i.endsAt?.slice(0, 16) ?? null, i.timeKind, i.endInstant]; };
    const edit = async (o: Row, who = "alice") => { const r = await call("PATCH", `/trips/${TRIP}/plan/items/${id(20)}`, o, who); assert.equal(r.status, 200, JSON.stringify([o, r.body])); return shown(); };
    const typed = (start: string, end: string | null, until: string | null) => [start, end, "written", until];
    const [H1930, H2130] = ["2031-05-10T19:30", "2031-05-10T21:30"];

    it("keeps its timer on a trip with one clock, by either write path, and leaves the booking alone", async () => {
      for (const kernel of [false, true]) for (const type of ["activity", "stay"]) for (const who of ["alice", "bob"]) { // Bob may not edit the booking
        if (kernel) db.feature_flags = [{ flag: "trip_kernel_enabled", enabled: true }];
        seat({ creator_id: who === "bob" ? BOB : ALICE }, booked({ type }, { type }));
        const before = JSON.stringify(db.trip_reservations), name = `${type}, kernel ${kernel}, ${who}`;
        assert.deepEqual(await edit({ startsAt: `${H1930}:00` }, who), typed(H1930, H2130, "2031-05-10T14:30:00.000Z"), name);
        assert.deepEqual(await edit({ startsAt: "2031-05-10T20:00:00" }, who), typed("2031-05-10T20:00", "2031-05-10T22:00", "2031-05-10T15:00:00.000Z"), `${name}: a second time`);
        assert.deepEqual(await edit({ dayDate: "2031-05-12" }, who), typed("2031-05-12T20:00", "2031-05-12T22:00", "2031-05-12T15:00:00.000Z"), `${name}: and to another day`);
        assert.deepEqual(await edit({ dayDate: "2031-05-10", startsAt: "2031-05-10T19:00:00" }, who), typed("2031-05-10T19:00", "2031-05-10T21:00", "2031-05-10T14:00:00.000Z"), `${name}: and back`);
        assert.equal(db.trip_plan_items[0].starts_at, "2031-05-10T19:00:00+00:00", "that is the hour of the booking again, so nothing marks it");
        assert.deepEqual(await edit({ endsAt: "2031-05-10T22:00:00" }, who), typed("2031-05-10T19:00", "2031-05-10T22:00", "2031-05-10T15:00:00.000Z"), `${name}: only the end`);
        assert.deepEqual(await edit({ notes: "Table 4" }, who), typed("2031-05-10T19:00", "2031-05-10T22:00", "2031-05-10T15:00:00.000Z"), `${name}: a note changes nothing of it`);
        assert.equal(JSON.stringify(db.trip_reservations), before, name);
      }
    });

    it("has none where the clocks of the trip differ, or one is unknown, and never on a journey", async () => {
      const stage = (timezone: string | null) => { db.trip_stages = [{ trip_id: TRIP, timezone, state: "planned", starts_at: null, ends_at: null }]; };
      for (const zone of ["Asia/Tokyo", null]) { stage(zone); seat(); assert.deepEqual(await edit({ startsAt: `${H1930}:00` }), typed(H1930, H2130, null), String(zone)); }
      stage("Asia/Ho_Chi_Minh"); seat(); assert.equal((await edit({ startsAt: `${H1930}:00` }))[3], "2031-05-10T14:30:00.000Z", "another name for the same clock");
      db.trip_stages = [];
      for (const type of ["flight", "transport"]) { seat({ category: "transport" }, booked({ type }, { type })); assert.deepEqual(await edit({ startsAt: `${H1930}:00` }), typed(H1930, H2130, null), type); }
    });

    it("goes by the hour also where the booking came with offsets, and is exact again when it is moved back", async () => {
      const exact = () => seat({}, booked({ starts_at: "2031-05-10T12:00:00+00:00", ends_at: "2031-05-10T14:00:00+00:00" }, { startsAt: "2031-05-10T19:00+07:00", endsAt: "2031-05-10T21:00+07:00" }));
      exact(); assert.deepEqual(await edit({ startsAt: `${H1930}:00` }), typed(H1930, H2130, "2031-05-10T14:30:00.000Z"));
      assert.deepEqual(await edit({ startsAt: "2031-05-10T19:00:00" }), ["2031-05-10T12:00", "2031-05-10T14:00", "moment", "2031-05-10T14:00:00.000Z"]);
      // Also where 19:00 could be on the clock of a stage that ended an hour before: the plan showed this hour for it.
      db.trip_stages = [{ trip_id: TRIP, timezone: "Asia/Tokyo", state: "planned", starts_at: "2031-05-09T00:00:00+00:00", ends_at: "2031-05-10T11:00:00+00:00" }]; exact();
      await edit({ startsAt: "2031-05-10T23:00:00" });
      assert.deepEqual((await edit({ startsAt: "2031-05-10T19:00:00" })).slice(0, 3), ["2031-05-10T12:00", "2031-05-10T14:00", "moment"]);
      db.trip_stages = [];
      // 12:00 typed has the digits of the instant that the booking holds, and is another time.
      exact(); assert.deepEqual(await edit({ startsAt: "2031-05-10T12:00:00" }), typed("2031-05-10T12:00", "2031-05-10T14:00", "2031-05-10T07:00:00.000Z"));
    });

    it("is never guessed: an hour without the mark stays without a timer, also when it is sent again", async () => {
      const old = { starts_at: "2031-05-10T12:30:00+00:00", ends_at: "2031-05-10T14:30:00+00:00" }; // an instant or digits: the row does not say
      const open = ["2031-05-10T12:30", "2031-05-10T14:30", "unsettled", null];
      seat(old); assert.deepEqual(await shown(), open);
      assert.deepEqual(await edit({ startsAt: "2031-05-10T12:30:00" }), open);
      assert.deepEqual(await edit(oldForm({ dayDate: "2031-05-10", startsAt: "2031-05-10T12:30:00" })), open, "every save of an older app");
      assert.deepEqual((await edit(oldForm({ dayDate: "2031-05-10", startsAt: "2031-05-10T19:30:00" }))).slice(2), ["unsettled", null], "the hour of the phone, which nobody need have typed");
      seat(old); assert.deepEqual(await edit({ startsAt: "2031-05-10T20:00:00" }), typed("2031-05-10T20:00", "2031-05-10T22:00", null), "the start was typed now, the end only went along");
      db.trip_reservations = []; assert.deepEqual((await shown()).slice(2), ["unsettled", null], "without its booking nobody knows whether it is a journey");
      seat(); await edit({ startsAt: `${H1930}:00` }); broken = new Set(["trip_reservations"]);
      assert.deepEqual((await shown()).slice(2), ["unsettled", null]);
    });

    it("gives way to a later review, an accepted move and a removed end", async () => {
      seat(); await edit({ startsAt: `${H1930}:00` });
      db.trip_reservations = [booked({ starts_at: "2031-05-11T18:00:00+00:00", ends_at: "2031-05-11T20:00:00+00:00", version: 2 }, { startsAt: "2031-05-11T18:00", endsAt: "2031-05-11T20:00" })];
      assert.deepEqual(await shown(), typed(H1930, H2130, "2031-05-10T14:30:00.000Z"), "the plan is not moved by a review that leaves it alone");
      // Digits typed in the plan are another time than the same digits of an instant: without the command that moves the item, the review says so and saves nothing.
      db.feature_flags.push({ flag: "reservation_import_enabled", enabled: true });
      const before = JSON.stringify(db.trip_reservations);
      const r = await call("POST", `/trips/${TRIP}/reservations/${BOOKING}/confirm`, { addToPlan: true, reviewed: { version: 2, title: "Dinner", type: "activity", startsAt: `${H1930}:00Z`, endsAt: `${H2130}:00Z` } });
      assert.deepEqual([r.status, JSON.stringify(db.trip_reservations)], [503, before], JSON.stringify(r.body));
      Object.assign(db.trip_plan_items[0], stamp({ starts_at: "2031-05-11T18:00:00Z", ends_at: "2031-05-11T20:00:00Z" })); // what trip_confirm_reviewed_reservation writes
      assert.deepEqual(await shown(), typed("2031-05-11T18:00", "2031-05-11T20:00", "2031-05-11T13:00:00.000Z"));

      seat(); await edit({ startsAt: `${H1930}:00` });
      db.trip_proposals = [{ trip_id: TRIP, proposal_type: "move_plan", status: "accepted", payload_json: { plan_id: id(20), starts_at: "2031-05-10T11:00:00Z", ends_at: "2031-05-10T13:00:00Z" } }];
      Object.assign(db.trip_plan_items[0], stamp({ starts_at: "2031-05-10T11:00:00Z", ends_at: "2031-05-10T13:00:00Z" }));
      assert.deepEqual(await shown(), ["2031-05-10T11:00", "2031-05-10T13:00", "moment", "2031-05-10T13:00:00.000Z"]);
      Object.assign(db.trip_plan_items[0], stamp({ starts_at: "2031-05-10T18:00:00.000003Z", ends_at: "2031-05-10T13:00:00Z" })); db.trip_plan_items[0].starts_at = "2031-05-10T10:00:00.000003+00:00";
      assert.equal((await shown())[3], null, "a move that named only an end: what the mark at the start says of it is no longer true");

      db.trip_proposals = []; seat(); await edit({ endsAt: "2031-05-10T22:00:00" });
      assert.deepEqual(await edit({ endsAt: null }), typed("2031-05-10T19:00", null, null));
      assert.equal(db.trip_plan_items[0].starts_at, "2031-05-10T19:00:00+00:00");
    });

    it("does not tell another member of a private item that it is a booking", async () => {
      seat({ location_is_private: true, privacy_scope: "crew" }); await edit({ startsAt: `${H1930}:00` });
      const stored = db.trip_plan_items[0].starts_at as string; assert.match(stored, /\.\d{5}[1-9]/, "the stored hour carries the mark");
      const [slot] = (await call("GET", `/trips/${TRIP}/plan`, undefined, "bob")).body.items;
      assert.deepEqual([slot.locationWithheld, slot.startsAt, Date.parse(slot.endsAt)], [true, `${H1930}:00+00:00`, Date.parse(`${H2130}:00Z`)]);
    });

    it("puts no mark where the table would refuse it", async () => {
      seat(); await edit({ startsAt: `${H1930}:00`, endsAt: `${H1930}:00` });
      assert.deepEqual([db.trip_plan_items[0].starts_at, db.trip_plan_items[0].ends_at], [`${H1930}:00+00:00`, `${H1930}:00+00:00`]);
    });
  });

  it("refuses the caller before it says anything about the time of a private item", async () => {
    db.trips[0].timezone = null;
    const secret = (o: Row) => plan(item(11, { title: "Secret", creator_id: BOB, privacy_scope: "private", location_is_private: true, day_date: "2031-05-10", starts_at: "2031-05-10T11:00:00+00:00", ...o }));
    for (const o of [{ source_type: "event" }, { source_type: "manual" }]) {
      secret(o);
      const r = await patch(11, { title: "x", startsAt: "2031-05-10T10:00:00" });
      assert.deepEqual([r.status, r.row.title], [403, "Secret"], o.source_type);
    }
    secret({ source_type: "event" });
    const time = await patch(11, { startsAt: "2031-05-10T10:00:00" });
    assert.deepEqual([time.status, time.body.message, time.row.starts_at], [403, "Only the person who added this private plan can change it.", "2031-05-10T11:00:00+00:00"]);
  });

  it("answers the fields when only the people of a plan are chosen anew", async () => {
    plan(dinner({ privacy_scope: "selected_participants" }));
    const r = await patch(10, { selectedMemberIds: [BOB] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.selectedMemberIds, ...times(r.body)], [[BOB], "written", BKK, "2031-05-10"]);
  });

  it("keeps the digits of a written hour", async () => {
    plan(dinner({ day_date: "2031-05-10" }));
    assert.equal((await patch(10, { startsAt: "2031-05-10T20:00:00+07:00" })).row.starts_at, "2031-05-10T20:00:00+00:00");
  });

  it("stores the hour of an accepted proposal as written when it is given its day", async () => {
    const proposed = item(20, { starts_at: "2031-05-10T12:00:00+00:00", ends_at: "2031-05-10T14:00:00+00:00" }); // 19:00 to 21:00 in Bangkok
    plan({ ...proposed });
    const r = await patch(20, { dayDate: "2031-05-11" });
    assert.deepEqual([r.row.starts_at, r.row.ends_at, r.body.timeKind], ["2031-05-11T19:00:00+00:00", "2031-05-11T21:00:00+00:00", "written"]);
    plan({ ...proposed }); db.trips[0].timezone = null;
    const refused = await patch(20, { dayDate: "2031-05-11" });
    assert.deepEqual([refused.status, refused.row.day_date], [400, null], "without a zone its hour would be lost");
  });

  it("makes a written hour of one typed over an accepted move", async () => {
    plan(dinner({ day_date: "2031-05-10", starts_at: "2031-05-10T13:00:00+00:00" })); move(id(10), "2031-05-10T13:00:00Z");
    const r = await patch(10, { startsAt: "2031-05-10T21:00:00+07:00" });
    assert.deepEqual([r.row.starts_at, r.body.timeKind], ["2031-05-10T21:00:00+00:00", "written"]);
    const same = await patch(10, { startsAt: "2031-05-10T13:00:00" });
    assert.deepEqual([same.status, same.row.starts_at], [400, "2031-05-10T21:00:00+00:00"], "these digits would be read as the move");
  });

  it("shows an hour typed for an unsettled row as typed, and leaves the hour alone otherwise", async () => {
    plan(stray({ ends_at: "2031-05-10T19:30:00+00:00" }));
    const note = await patch(12, { notes: "x", dayDate: "2031-05-11" });
    assert.deepEqual([note.row.starts_at, ...times(note.body)], ["2031-05-10T18:30:00+00:00", "unsettled", null, "2031-05-11"]);
    const typed = await patch(12, { startsAt: "2031-05-11T20:00:00+07:00" });
    assert.deepEqual([typed.row.starts_at, typed.body.timeKind], ["2031-05-11T20:00:00+00:00", "unsettled"], "the row cannot carry that it was typed");
  });

  it("keeps the day a person gives a booking that only had a date", async () => {
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: "2031-05-10T00:00:00+00:00", created_from: "paste", extraction: { startsAt: "2031-05-10" } }];
    plan(item(20, { source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T00:00:00+00:00" }));
    assert.equal((await call("GET", `/trips/${TRIP}/plan`)).body.items[0].timeKind, "day");
    const r = await patch(20, { dayDate: "2031-05-11" });
    assert.deepEqual([r.row.starts_at, r.body.effectiveDay], [null, "2031-05-11"], "and no midnight appears as its hour");
    for (const [ends_at, kept] of [["2031-05-14T00:00:00+00:00", true], ["2031-05-10T00:00:00+00:00", false]] as const) {
      plan(item(20, { source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T00:00:00+00:00", ends_at }));
      assert.equal((await patch(20, { dayDate: "2031-05-11" })).row.ends_at, kept ? ends_at : null, "the last day is another date, which nobody touched");
    }
  });

  it("keeps a midnight that is typed for a booking that only had a date", async () => {
    const dated = (o: Row = {}) => { plan(item(20, { source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T00:00:00+00:00", ...o })); };
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, type: "stay", starts_at: "2031-05-10T00:00:00+00:00", ends_at: "2031-05-12T00:00:00+00:00", created_from: "paste", extraction: { type: "stay", startsAt: "2031-05-10", endsAt: "2031-05-12" } }];
    dated();
    const typed = await patch(20, { dayDate: "2031-05-10", startsAt: "2031-05-10T00:00:00", readIn: BKK });
    assert.deepEqual([typed.status, typed.row.starts_at, ...times(typed.body)], [200, "2031-05-10T00:00:00.000001+00:00", "written", BKK, "2031-05-10"]);
    const later = await patch(20, { dayDate: "2031-05-11" });
    assert.deepEqual([later.row.starts_at, later.body.timeKind], ["2031-05-11T00:00:00.000001+00:00", "written"], "it goes with the day like every other hour");
    dated({ ends_at: "2031-05-12T00:00:00+00:00" });
    const end = await patch(20, { startsAt: "2031-05-10T15:00:00", endsAt: "2031-05-12T00:00:00" });
    assert.deepEqual([end.row.starts_at, end.body.endInstant], ["2031-05-10T15:00:00.000003+00:00", "2031-05-11T17:00:00.000Z"], "so is one typed for the end");
    // The date as it is stored is no typed hour, nor is what an older app sends back with its whole form.
    for (const body of [{ startsAt: "2031-05-10T00:00:00+00:00" }, { startsAt: "2031-05-10" }, oldForm({ dayDate: "2031-05-10", startsAt: "2031-05-10T00:00:00" })]) {
      dated();
      const r = await patch(20, body);
      assert.deepEqual([r.status, r.row.starts_at, r.body.timeKind], [200, "2031-05-10T00:00:00+00:00", "day"], JSON.stringify(body));
    }
  });

  it("keeps the last day of a stay without an hour until it lies before the new day", async () => {
    const stay = (o: Row = {}) => plan(item(20, { day_date: "2031-05-11", ends_at: "2031-05-14T00:00:00+00:00", ...o }));
    stay();
    const note = await patch(20, oldForm({ dayDate: "2031-05-11", startsAt: null }));
    assert.deepEqual([note.row.notes, note.row.ends_at], ["window seat", "2031-05-14T00:00:00+00:00"], "an older app's note");
    assert.equal((await patch(20, { dayDate: "2031-05-13" })).row.ends_at, "2031-05-14T00:00:00+00:00");
    assert.equal((await patch(20, { dayDate: "2031-05-16" })).row.ends_at, null);
    stay();
    assert.deepEqual((({ day_date, ends_at }) => [day_date, ends_at])((await patch(20, oldForm({ dayDate: null, startsAt: null }))).row), [null, null], "it goes with its day");
  });

  it("writes nothing when it cannot tell how the time is kept", async () => {
    plan(item(20, { source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T11:00:00+00:00" }), dinner());
    broken = new Set(["trip_reservations", "trip_proposals"]);
    assert.equal((await patch(20, { startsAt: "2031-05-10T19:00:00" })).status, 503);
    assert.equal((await patch(10, { dayDate: "2031-05-12" })).status, 503);
    assert.deepEqual(db.trip_plan_items.map((r) => r.starts_at), ["2031-05-10T11:00:00+00:00", "2031-05-10T19:00:00+00:00"]);
    assert.equal((await patch(20, { notes: "only a note" })).status, 200, "a note needs none of it");
  });
});

// ── The daily brief ──────────────────────────────────────────────────────────

describe("a move by Autopilot", () => {
  const OWNED = { trip_id: TRIP, user_id: ALICE, issue_type: "transport_delay", dedupe_key: "fix:delay:x" };
  /** Confirms "move it by so many minutes", worked out on the stored values as buildRepairProposals does it. */
  const shift = async (minutes: number, before?: { starts_at: string; ends_at: string | null }) => {
    db.feature_flags.push({ flag: "trip_kernel_enabled", enabled: true });
    const [row] = db.trip_plan_items; const { starts_at: start, ends_at: end } = before ?? row;
    const later = (t: string | null) => t && new Date(storedMs(t)! + minutes * 60_000).toISOString();
    const r = await applyProposal(client(), { id: id(700), ...OWNED, changes: [{ itemId: row.id, title: row.title, lockType: "flexible", before: { startsAt: start, endsAt: end }, after: { startsAt: later(start), endsAt: later(end) } }] });
    const shown = (await call("GET", `/trips/${TRIP}/plan`)).body.items[0];
    return { r, row: db.trip_plan_items[0], shown, at: (await withPlanTimes(client(), TRIP, db.trip_plan_items))[0].plan_time };
  };
  const booked = (o: Row = {}, extraction: Row | null = null) => {
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, type: "activity", starts_at: "2031-05-10T12:00:00+00:00", ends_at: "2031-05-10T14:00:00+00:00", created_from: extraction ? "paste" : "manual", extraction, ...o }];
    plan(item(20, { source_id: BOOKING, day_date: "2031-05-10", starts_at: db.trip_reservations[0].starts_at, ends_at: db.trip_reservations[0].ends_at }));
  };

  it("keeps the hour of a booking: 19:00 in Bangkok becomes 19:30, whether it was a moment, written or typed", async () => {
    const half = ["2031-05-10T19:30:00", "2031-05-10T21:30:00", "2031-05-10T12:30:00.000Z", BKK];
    const told = (m: Awaited<ReturnType<typeof shift>>) => [m.at.shownStart, m.at.shownEnd, knownMoments(m.at).startsAt, m.at.zone];
    booked();
    const exact = await shift(30);
    assert.deepEqual([exact.r.applied, exact.r.blocked, told(exact), exact.shown.effectiveDay], [1, [], half, "2031-05-10"]);
    booked({ starts_at: "2031-05-10T19:00:00+00:00", ends_at: "2031-05-10T21:00:00+00:00" }, { type: "activity", startsAt: "2031-05-10T19:00", endsAt: "2031-05-10T21:00" });
    const written = await shift(30);
    assert.deepEqual([told(written), written.at.kind], [half, "written"]);
    const again = await shift(-30);
    assert.deepEqual([again.at.shownStart, again.at.shownEnd, again.at.kind], ["2031-05-10T19:00:00", "2031-05-10T21:00:00", "written"], "and once more, from the hour that was typed");
  });

  it("keeps the hour of an item that an accepted proposal had moved, and of an event", async () => {
    plan(dinner({ day_date: "2031-05-10", starts_at: "2031-05-10T13:00:00+00:00" })); move(id(10), "2031-05-10T13:00:00Z");
    assert.deepEqual((await shift(30)).at.shownStart, "2031-05-10T20:30:00");
    plan(dinner({ day_date: "2031-05-10", ends_at: "2031-05-10T21:00:00+00:00" }));
    db.trip_proposals = [{ trip_id: TRIP, proposal_type: "move_plan", status: "accepted", payload_json: { plan_id: id(10), ends_at: "2031-05-10T21:00:00Z" } }]; // 04:00 of the next day
    const ended = await shift(30);
    assert.deepEqual([ended.at.shownStart, ended.at.shownEnd], ["2031-05-10T19:30:00", "2031-05-11T04:30:00"], "one that moved only the end");
    plan(flight({ day_date: "2031-05-10" }));
    const event = await shift(30);
    assert.deepEqual([event.row.starts_at, event.at.kind, event.at.shownStart], ["2031-05-10T11:30:00+00:00", "moment", "2031-05-10T18:30:00"], "an instant stays one");
    db.trips[0].timezone = null; plan(flight({ day_date: "2031-05-10" }));
    assert.equal((await shift(30)).row.starts_at, "2031-05-10T11:30:00+00:00", "also where nobody knows the zone");
  });

  it("takes the day with it past midnight, but not that of an item which stood on another day than its hour", async () => {
    const late = { starts_at: "2031-05-10T23:45:00+00:00" };
    plan(dinner({ day_date: "2031-05-10", ...late }));
    assert.deepEqual([(await shift(30)).row.starts_at, db.trip_plan_items[0].day_date], ["2031-05-11T00:15:00+00:00", "2031-05-11"]);
    plan(dinner({ day_date: "2031-05-12", ...late }));
    assert.deepEqual([(await shift(30)).row.day_date], ["2031-05-12"]);
    booked({ starts_at: "2031-05-10T16:45:00+00:00", ends_at: null }); // 23:45
    const m = await shift(30);
    assert.deepEqual([m.row.day_date, m.at.day, m.at.shownStart], ["2031-05-11", "2031-05-11", "2031-05-11T00:15:00"]);
  });

  it("gives an item without a day none past midnight, for its moment would then be read as an hour typed by hand", async () => {
    plan(item(12, { starts_at: "2031-05-10T16:45:00+00:00" })); // an accepted suggestion: 23:45
    const m = await shift(30);
    assert.deepEqual([m.r.applied, m.row.starts_at, m.row.day_date], [1, "2031-05-10T17:15:00+00:00", null]);
    assert.deepEqual([m.at.kind, m.at.shownStart, m.at.day, m.shown.effectiveDay], ["moment", "2031-05-11T00:15:00", "2031-05-11", "2031-05-11"]);
  });

  it("keeps the hour of a booking whose end nothing settles", async () => {
    booked(); db.trip_plan_items[0].ends_at = "2031-05-10T21:00:00+00:00"; // 21:00 as an older form stored it, or 21:00 UTC?
    const before = (await withPlanTimes(client(), TRIP, db.trip_plan_items))[0].plan_time;
    assert.deepEqual([before.kind, before.endKind, before.shownStart], ["moment", "unsettled", "2031-05-10T19:00:00"]);
    const m = await shift(30);
    assert.deepEqual([m.r.blocked, m.at.shownStart, knownMoments(m.at).startsAt], [[], "2031-05-10T19:30:00", "2031-05-10T12:30:00.000Z"]);
  });

  it("leaves an item that stands elsewhere since the suggestion was made, and does not work out another hour for it", async () => {
    plan(dinner({ day_date: "2031-05-10", starts_at: "2031-05-10T20:00:00+00:00" }));
    const m = await shift(30, { starts_at: "2031-05-10T19:00:00+00:00", ends_at: "2031-05-10T21:00:00+00:00" });
    assert.deepEqual([m.r.applied, m.r.blocked, m.row.starts_at, m.row.ends_at], [0, ["Dinner: it was changed after this was suggested, so it stays as it is"], "2031-05-10T20:00:00+00:00", null], "nor does it get back an end that was taken away since");
  });

  it("moves nothing and says so where nobody can tell the hour", async () => {
    booked(); db.trips[0].timezone = null;
    const unknown = await shift(30);
    assert.deepEqual([unknown.r.applied, commands.length, unknown.row.starts_at], [0, 0, "2031-05-10T12:00:00+00:00"]);
    assert.match(unknown.r.blocked[0]!, /^Item 20: We do not know this trip's time zone at this hour/);
    db.trips[0].timezone = BKK; plan(dinner({ day_date: "2031-05-10" })); broken = new Set(["trip_proposals"]);
    const unread = await shift(30);
    assert.deepEqual([unread.r.applied, commands.length], [0, 0]);
    assert.match(unread.r.blocked[0]!, /^Dinner: We could not check how this plan's time is kept/);
    assert.deepEqual([unread.r.unread, unknown.r.unread], [true, undefined], "only the one can be tried again");

    broken = new Set(["trip_stages"]); plan(flight({ day_date: "2031-05-10", starts_at: "2031-05-10T16:45:00+00:00" })); // 23:45: does it pass midnight?
    const event = await shift(30);
    assert.deepEqual([event.r.applied, event.r.unread, commands.length, event.row.starts_at, event.row.day_date], [0, true, 0, "2031-05-10T16:45:00+00:00", "2031-05-10"]);
    assert.match(event.r.blocked[0]!, /^Flight: We could not check how this plan's time is kept/);
  });
});

describe("the plan of the daily brief", () => {
  const brief = async () => { const r = await call("GET", `/trips/${TRIP}/daily-brief?date=2031-05-10`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const engine = (planItems: any[]) => buildDailyBrief({ tripId: TRIP, userId: ALICE, date: "2031-05-10", briefType: "trip_context", destination: null, tripStartDate: "2031-05-09", tripEndDate: "2031-05-12", planItems, meetups: [], recommendations: [], preferenceProfile: null });

  it("lists the rows of the day in order, says how their hours are read, and cuts free time on the trip's clock", async () => {
    plan(dinner(), flight(), item(13, { title: "Tomorrow", day_date: "2031-05-11" }));
    const { brief: b } = await brief();
    assert.deepEqual(b.planPreview.map((i: any) => [i.title, i.startsAt, ...times(i)]), [
      ["Flight", "2031-05-10T11:00:00+00:00", "moment", BKK, "2031-05-10"], ["Dinner", "2031-05-10T19:00:00+00:00", "written", BKK, "2031-05-10"],
    ]);
    assert.deepEqual(b.openWindows.map((w: any) => [w.startTime, w.endTime]), [["09:00", "18:00"], ["20:00", "22:00"]]);
    assert.deepEqual(b.gapDays, ["2031-05-12"], "the 9th is over");
  });

  it("names the next five days without a plan, however many have gone by", () => {
    const days = (today: string) => unplannedDaysAhead(new Set(["2031-05-12"]), "2031-05-01", "2031-05-18", today);
    assert.deepEqual(days("2031-05-10"), ["2031-05-11", "2031-05-13", "2031-05-14", "2031-05-15", "2031-05-16"]);
    assert.deepEqual(days("2031-04-20")[0], "2031-05-01", "before the trip its first day counts");
    assert.deepEqual([days("2031-05-18"), days("2031-06-01")], [[], []]);
  });

  it("shows an unsettled row on its day and claims no free time beside it", async () => {
    plan(stray({ day_date: null }));
    const rows = await withPlanTimes(client(), TRIP, db.trip_plan_items);
    const b = engine(rows);
    assert.deepEqual(b.planPreview.map((i) => [i.startsAt, ...times(i)]), [["2031-05-10T18:30:00+00:00", "unsettled", null, "2031-05-10"]]);
    assert.deepEqual([b.openWindows, b.summaryText], [[], "1 plan item today."]);
    db.trips[0].timezone = null;
    assert.deepEqual(engine(await withPlanTimes(client(), TRIP, [flight({ day_date: "2031-05-10" })])).openWindows, [], "nor beside a moment in an unknown zone");
  });

  it("calls no day free on which an event in an unknown zone may be", async () => {
    db.trips[0].timezone = null;
    plan(flight()); // 11:00Z on the 10th: from 23:00 on the 9th to 01:00 on the 11th
    const { brief: b } = await brief();
    assert.deepEqual([b.planPreview, b.openWindows, b.gapDays, b.warnings], [[], [], ["2031-05-12"], []]);
    assert.match(b.summaryText, /may be today, but its time zone is not known/);
    assert.equal(b.quickActions.some((a: any) => /Plan today|Fill free time/.test(a.label)), false);
    plan(flight({ starts_at: "2031-05-12T11:00:00+00:00" }));
    const free = engine(await withPlanTimes(client(), TRIP, db.trip_plan_items));
    assert.deepEqual([free.openWindows.length, free.gapDays], [1, []], "CONTROL: no clock on earth shows the 10th then");
  });

  it("goes by no day that was only guessed for a booking in an unknown zone", async () => {
    db.meetups = []; db.trips[0].timezone = null;
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: "2031-05-10T20:00:00+00:00", created_from: "manual", extraction: null }];
    plan(item(15, { source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T20:00:00+00:00" })); // 03:00 on the 11th in Bangkok
    const b = (await call("GET", `/trips/${TRIP}/daily-brief?date=2031-05-11`)).body.brief;
    assert.deepEqual([b.planPreview, b.openWindows, b.gapDays], [[], [], ["2031-05-12"]]);
    assert.match(b.summaryText, /may be today/);
    assert.equal(b.quickActions.some((a: any) => /Plan today|Fill free time/.test(a.label)), false);
    const own = engine(await withPlanTimes(client(), TRIP, db.trip_plan_items));
    assert.equal(own.planPreview.length, 1, "it is listed on the day it was given");
    db.trips[0].timezone = "Europe/London";
    assert.equal(engine(await withPlanTimes(client(), TRIP, db.trip_plan_items)).gapDays.includes("2031-05-11"), true, "CONTROL: its zone is known");
  });

  it("claims no free time during a flight that lands in another zone", async () => {
    db.trips[0].timezone = null;
    db.trip_stages = [{ trip_id: TRIP, timezone: BKK, state: "planned", starts_at: null, ends_at: "2031-05-10T04:00:00+00:00" }, { trip_id: TRIP, timezone: "Asia/Tokyo", state: "planned", starts_at: "2031-05-10T08:00:00+00:00", ends_at: null }];
    const flown = { starts_at: "2031-05-10T03:00:00+00:00", ends_at: "2031-05-10T09:00:00+00:00" }; // 10:00 in Bangkok to 18:00 in Tokyo
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, created_from: "paste", extraction: { startsAt: "2031-05-10T10:00:00+07:00", endsAt: "2031-05-10T18:00:00+09:00" }, ...flown }];
    const rows = await withPlanTimes(client(), TRIP, [item(15, { ...flown, source_id: BOOKING, category: "transport", day_date: "2031-05-10" }), dinner({ day_date: "2031-05-10" })]);
    assert.deepEqual(engine(rows).openWindows.map((w) => [w.startTime, w.endTime]), [["20:00", "22:00"]]);
  });

  it("claims no free time while a longer plan still runs, and calls no early hour an evening", async () => {
    const at = (from: string, to: string) => ({ day_date: "2031-05-10", starts_at: `2031-05-10T${from}:00+00:00`, ends_at: `2031-05-10T${to}:00+00:00` });
    const free = async (...plans: Array<[string, string]>) => engine(await withPlanTimes(client(), TRIP, plans.map(([from, to], i) => item(15 + i, at(from, to))))).openWindows.map((w) => [w.label, w.startTime, w.endTime]);
    assert.deepEqual(await free(["10:00", "18:00"], ["11:00", "12:00"]), [["Free evening", "18:00", "22:00"]], "the tour goes on behind lunch");
    assert.deepEqual(await free(["03:00", "05:00"]), [["Free after your last plan", "09:00", "22:00"]]);
    assert.deepEqual(await free(["03:00", "05:00"], ["12:00", "13:00"]), [["Free window", "09:00", "12:00"], ["Free after your last plan", "13:00", "22:00"]]);
  });

  it("claims no free time beside an end that is an instant in an unknown zone", async () => {
    db.trips[0].timezone = null;
    const tour = { starts_at: "2031-05-10T10:00:00+00:00", ends_at: "2031-05-10T11:00:00+00:00" };
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, created_from: "paste", extraction: { startsAt: "2031-05-10T10:00", endsAt: "2031-05-10T18:00:00+07:00" }, ...tour }];
    const b = engine(await withPlanTimes(client(), TRIP, [item(15, { ...tour, source_id: BOOKING, day_date: "2031-05-10" })]));
    assert.deepEqual([b.openWindows, b.summaryText], [[], "1 plan item today."]);
  });

  it("claims no free time beside an end that nothing settles", async () => {
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, starts_at: "2031-05-10T10:00:00+00:00", ends_at: "2031-05-10T12:00:00+00:00", created_from: "paste", extraction: { startsAt: "2031-05-10T10:00", endsAt: "2031-05-10T12:00" } }];
    const tour = { source_id: BOOKING, day_date: "2031-05-10", starts_at: "2031-05-10T10:00:00+00:00" };
    const windows = async (ends_at: string) => engine(await withPlanTimes(client(), TRIP, [item(15, { ...tour, ends_at })])).openWindows.map((w) => [w.startTime, w.endTime]);
    assert.deepEqual(await windows("2031-05-10T12:00:00+00:00"), [["12:00", "22:00"]], "CONTROL");
    assert.deepEqual(await windows("2031-05-10T13:00:00+00:00"), []);
  });

  it("does not keep what it built on a read that failed only then", async () => {
    plan(dinner({ day_date: "2031-05-10" }));
    for (const [method, path] of [["POST", "/refresh"], ["GET", "?date=2031-05-10"]] as const) {
      db.daily_briefs = []; db.trips[0].timezone = method === "GET" ? "Asia/Tokyo" : BKK; // a stored brief of before is of another zone
      failAfter = new Map([["trip_proposals", method === "GET" ? 2 : 1]]);
      const built = await call(method, `/trips/${TRIP}/daily-brief${path}`, method === "POST" ? { date: "2031-05-10" } : undefined);
      assert.equal(built.body.brief.planPreview[0].timeKind, "unsettled", `CONTROL ${method}: the read of the build failed, not the one before it`);
      failAfter = new Map();
      const next = await brief();
      assert.deepEqual([next.fromCache, next.brief.planPreview[0].timeKind], [undefined, "written"], method);
    }
  });

  it("is built again when the zone or the evidence behind a stored brief changes", async () => {
    plan(dinner({ day_date: "2031-05-10" }));
    broken = new Set(["trip_proposals"]);
    await call("POST", `/trips/${TRIP}/daily-brief/refresh`, { date: "2031-05-10" });
    assert.equal((await brief()).brief.planPreview[0].timeKind, "unsettled");
    broken = new Set();
    assert.equal((await brief()).brief.planPreview[0].timeKind, "written", "a failed read is not kept for the day");
    assert.equal((await brief()).fromCache, true, "CONTROL: nothing changed");
    db.trips[0].timezone = "Asia/Tokyo";
    assert.equal((await brief()).brief.planPreview[0].timeZone, "Asia/Tokyo");
  });

  it("is built again when only the end of a booking changed its kind", async () => {
    db.meetups = [];
    const tour = { starts_at: "2031-05-10T10:00:00+00:00", ends_at: "2031-05-10T12:00:00+00:00" };
    db.trip_reservations = [{ id: BOOKING, trip_id: TRIP, type: "activity", created_from: "paste", extraction: { startsAt: "2031-05-10T10:00", endsAt: "2031-05-10T12:00" }, ...tour }];
    plan(item(15, { ...tour, source_id: BOOKING, day_date: "2031-05-10" }));
    assert.equal((await brief()).brief.planPreview[0].endInstant, "2031-05-10T05:00:00.000Z");
    assert.equal((await brief()).fromCache, true, "CONTROL: nothing changed");
    Object.assign(db.trip_reservations[0], { ends_at: "2031-05-10T17:00:00+00:00", extraction: { startsAt: "2031-05-10T10:00", endsAt: "2031-05-10T17:00" } });
    const next = await brief();
    assert.deepEqual([next.fromCache, next.brief.planPreview[0].endInstant, next.brief.openWindows], [undefined, null, []]);
  });

  it("is refused, not empty, when the plan cannot be read", async () => {
    const { fetchBriefData } = await import("../routes/dailyBrief.js");
    broken = new Set(["trip_plan_items"]);
    await assert.rejects(fetchBriefData(client(), TRIP, ALICE), /plan of the brief/);
  });
});

// ── The Safe Return suggestion ───────────────────────────────────────────────

describe("GET /me/safe-return/suggest/:planItemId", () => {
  const late = async (r: Row) => {
    plan(r);
    const res = await call("GET", `/me/safe-return/suggest/${r.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.reasons.includes("late_night_activity");
  };

  it("goes by the hour on the clock where the plan is", async () => {
    assert.equal(await late(flight({ starts_at: "2031-05-10T15:30:00+00:00" })), true, "an event at 22:30 in Bangkok");
    assert.equal(await late(flight({ starts_at: "2031-05-10T22:30:00+00:00" })), false, "05:30 in Bangkok");
    assert.equal(await late(dinner({ starts_at: "2031-05-10T22:30:00+00:00" })), true);
    assert.equal(await late(dinner()), false);
  });

  it("counts the hours after midnight", async () => {
    assert.equal(await late(dinner({ starts_at: "2031-05-11T00:00:00+00:00" })), true);
    assert.equal(await late(dinner({ starts_at: "2031-05-11T04:59:00+00:00" })), true);
    assert.equal(await late(dinner({ starts_at: "2031-05-11T05:00:00+00:00" })), false);
    assert.equal(shouldSuggest({ id: "x", category: "activity", startsAt: "2031-05-11T01:00:00+07:00", dayDate: null, locationName: null }, "u").reasons.includes("late_night_activity"), true, "read from the text, not through the server's zone");
  });

  it("takes no hour from an unsettled row, nor from a moment in an unknown zone", async () => {
    assert.equal(await late(stray({ starts_at: "2031-05-10T23:00:00+00:00" })), false);
    db.trips[0].timezone = null;
    assert.equal(await late(flight({ starts_at: "2031-05-10T23:00:00+00:00" })), false);
    assert.equal(await late(dinner({ starts_at: "2031-05-10T23:00:00+00:00" })), true, "a written hour needs no zone");
  });

  it("does not answer 'nothing to suggest' when only a failed read hides the hour", async () => {
    const ask = async (r: Row) => { plan(r); const res = await call("GET", `/me/safe-return/suggest/${r.id}`); return [res.status, res.body.suggest]; };
    const event = flight({ starts_at: "2031-05-10T15:30:00+00:00" }), late = dinner({ starts_at: "2031-05-10T23:00:00+00:00" });
    broken = new Set(["trip_stages"]);
    assert.deepEqual([await ask(event), await ask(late)], [[503, undefined], [200, true]], "the written hour needs no zone");
    broken = new Set(["trip_proposals"]);
    assert.deepEqual([await ask(event), await ask(late), await ask({ ...late, category: "nightlife" })], [[200, true], [503, undefined], [200, true]], "another reason still counts");
    broken = new Set(["trip_reservations"]);
    assert.deepEqual(await ask(item(20, { source_id: BOOKING, starts_at: "2031-05-10T15:30:00+00:00" })), [503, undefined]);
    broken = new Set();
    assert.deepEqual(await ask(stray({ starts_at: "2031-05-10T23:00:00+00:00" })), [200, false], "really unsettled: no reason, and no error");
  });

  it("does not call an unread item missing", async () => {
    plan(dinner()); broken = new Set(["trip_plan_items"]);
    assert.equal((await call("GET", `/me/safe-return/suggest/${id(10)}`)).status, 503);
  });
});

// ── Reservations ─────────────────────────────────────────────────────────────

describe("the zone of a reservation", () => {
  const stay = (n: number, o: Row): Row => ({ id: id(n), trip_id: TRIP, user_id: ALICE, type: "stay", title: `Stay ${n}`, status: "pending_confirm", created_from: "paste", starts_at: null, ends_at: null, extraction: {}, version: 1, ...o });
  const rows = () => [
    stay(41, { starts_at: "2031-05-10T11:00:00+00:00", extraction: { startsAt: "2031-05-10T11:00:00Z" } }),
    stay(42, { starts_at: "2031-05-10T06:00:00+00:00", extraction: { startsAt: "2031-05-10T06:00" } }),
    stay(43, { starts_at: "2031-05-20T06:00:00+00:00", extraction: null }), stay(44, {}),
  ];
  const zonesOf = (b: any) => b.reservations.map((r: any) => r.timeZone);
  const listed = async () => zonesOf((await call("GET", `/trips/${TRIP}/reservations`)).body);
  beforeEach(() => { db.feature_flags.push({ flag: "reservation_import_enabled", enabled: true }); });
  after(() => _setTestOpenAI(null));

  it("is the one the plan shows the booking in: of the stage, else of the trip or its destination", async () => {
    db.trip_reservations = rows();
    Object.assign(db.trips[0], { timezone: null, destination_lat: 13.75, destination_lng: 100.5 });
    assert.deepEqual(await listed(), [BKK, BKK, BKK, BKK]);
    db.trip_stages = [{ trip_id: TRIP, timezone: "Asia/Tokyo", state: "planned", starts_at: "2031-05-10T10:00:00+00:00", ends_at: "2031-05-12T00:00:00+00:00" }];
    assert.deepEqual(await listed(), ["Asia/Tokyo", BKK, BKK, BKK], "06:00 written is before the stage, 11:00Z in it");
    plan(...db.trip_reservations.slice(0, 2).map((b, i) => item(20 + i, { source_id: b.id, starts_at: b.starts_at, day_date: "2031-05-10" })));
    const items = (await call("GET", `/trips/${TRIP}/plan`)).body.items;
    assert.deepEqual(new Set(items.map((i: any) => i.timeZone)), new Set(["Asia/Tokyo", BKK]));
  });

  it("is null, not the phone's or UTC, when nothing settles it, and is not sent when it cannot be read", async () => {
    db.trip_reservations = rows().slice(0, 1);
    broken = new Set(["trip_stages"]);
    const [unread] = (await call("GET", `/trips/${TRIP}/reservations`)).body.reservations;
    assert.deepEqual([unread.id, "timeZone" in unread, unread.tripZones], [id(41), false, null], "null says that they could not be read");
    broken = new Set(); db.trips[0].timezone = "Mars/Phobos";
    assert.deepEqual(await listed(), [null]);
  });

  it("comes with the zones of the trip, for a start that is moved into another stage", async () => {
    db.trip_reservations = rows().slice(0, 1);
    db.trip_stages = [{ trip_id: TRIP, timezone: "Asia/Tokyo", state: "planned", starts_at: "2031-05-12T00:00:00+00:00", ends_at: null }];
    const [b] = (await call("GET", `/trips/${TRIP}/reservations`)).body.reservations;
    assert.deepEqual(b.tripZones, { base: BKK, stages: [{ zone: "Asia/Tokyo", from: at("2031-05-12T00:00:00Z"), to: null }] });
  });

  it("keeps a reviewed hour as it was written where no clock is known, and never the digits without that text", async () => {
    db.trips[0].timezone = null;
    const written = () => stay(42, { starts_at: "2031-05-10T06:00:00+00:00", ends_at: "2031-05-10T09:00:00+00:00", extraction: { startsAt: "2031-05-10T06:00", endsAt: "2031-05-10T09:00", title: "Stay" } });
    const review = (o: Row = {}, addToPlan = true) => call("POST", `/trips/${TRIP}/reservations/${id(42)}/confirm`, { addToPlan, reviewed: { version: 1, title: "Stay", type: "stay", startsAt: "2031-05-10T07:00:00.000Z", endsAt: "2031-05-10T09:00:00.000Z", written: ["startsAt"], ...o } });
    const shown = async () => { const [i] = (await call("GET", `/trips/${TRIP}/plan`)).body.items; return i && [i.startsAt, i.endsAt, i.timeKind, i.endInstant]; };
    const kept = ["2031-05-10T07:00:00+00:00", "2031-05-10T09:00:00+00:00", "written", null];
    db.trip_reservations = [written()]; plan();
    assert.equal((await review()).status, 200);
    assert.deepEqual([db.trip_reservations[0].extraction.startsAt, db.trip_reservations[0].extraction.title, await shown()], ["2031-05-10T07:00:00", "Stay", kept]);

    // Without the mark an instant is what it says it is: the plan has to know the difference.
    db.trip_reservations = [written()]; plan();
    await review({ written: undefined });
    assert.notEqual((await shown())![2], "written", "CONTROL");

    // Beside an instant it is refused, and nothing is written.
    db.trip_reservations = [written()]; db.trip_reservations[0].extraction.endsAt = "2031-05-10T16:00+07:00"; plan();
    const before = JSON.stringify(db.trip_reservations);
    const beside = await review();
    assert.deepEqual([beside.status, JSON.stringify(db.trip_reservations), db.trip_plan_items.length], [400, before, 0]);
    assert.match(beside.body.message, /cannot be kept as it was written beside an exact time/);
    db.trip_reservations = [stay(42, { extraction: null })];
    assert.equal((await review()).status, 400, "no text that could say it");
    db.trip_reservations = [{ ...written(), version: 3 }];
    assert.deepEqual([(await review()).status, db.trip_reservations[0].version], [409, 3], "changed meanwhile");

    // Through the command that confirms in one step: the text comes first, and a form that failed can be sent again.
    db.feature_flags.push({ flag: "trip_kernel_enabled", enabled: true });
    db.trip_reservations = [written()]; plan();
    const sent: Row[] = []; let fails = true;
    const c = client(); const rpc = c.rpc;
    c.rpc = async (name: string, args: any) => {
      if (name !== "trip_confirm_reviewed_reservation") return rpc(name, args);
      const b = db.trip_reservations[0]; sent.push({ version: args.p.version, held: b.version, text: b.extraction.startsAt, at: b.starts_at });
      return fails ? { data: null, error: { message: "down" } } : { data: { reservation: b, planItem: null, tripVersion: 2 }, error: null };
    };
    _setTestClient(c, true); _setTestServiceClient(c);
    assert.equal((await review()).status, 503);
    fails = false;
    assert.equal((await review()).status, 200, "the same form once more");
    assert.deepEqual(sent, [2, 3].map((version) => ({ version, held: version, text: "2031-05-10T07:00:00", at: "2031-05-10T07:00:00+00:00" })));
    assert.equal((await review()).status, 200);
    db.trip_reservations[0].version = 9;
    assert.equal((await review()).status, 409, "but not after somebody else changed it");
  });

  it("takes an outdated form only when it is the same one that was kept", async () => {
    db.trips[0].timezone = null;
    const held = () => stay(42, { starts_at: "2031-05-10T10:00:00+00:00", ends_at: "2031-05-10T12:00:00+00:00", extraction: { startsAt: "2031-05-10T10:00", endsAt: "2031-05-10T12:00" } });
    const send = (o: Row, addToPlan = false) => call("POST", `/trips/${TRIP}/reservations/${id(42)}/confirm`, { addToPlan, reviewed: { version: 1, title: "Stay", type: "stay", startsAt: "2031-05-10T10:15:00.000Z", endsAt: "2031-05-10T12:00:00.000Z", written: ["startsAt"], ...o } });
    const now = () => { const [b] = db.trip_reservations; return [b.version, b.title, b.starts_at, b.ends_at, b.extraction.startsAt]; };
    // The database raises the version with every update (2784).
    const c = client(); const from = c.from;
    c.from = (table: string) => { const q = from(table); if (table !== "trip_reservations") return q; const update = q.update.bind(q); q.update = (value: Row) => update({ ...value, version: Number(db.trip_reservations[0].version) + 1 }); return q; };
    _setTestClient(c, true); _setTestServiceClient(c);
    for (const other of [{ startsAt: "2031-05-10T10:00:00.000Z", title: "Another", written: undefined }, { startsAt: "2031-05-10T10:30:00.000Z" }, { endsAt: "2031-05-10T13:00:00.000Z", written: ["endsAt", "startsAt"] }, { endsAt: null }, { written: ["startsAt", "endsAt"] }]) for (const addToPlan of [false, true]) {
      db.trip_reservations = [held()]; plan();
      assert.equal((await send({})).status, 200);
      const kept = now();
      assert.deepEqual(kept, [2, "Stay", "2031-05-10T10:15:00+00:00", "2031-05-10T12:00:00+00:00", "2031-05-10T10:15:00"]);
      assert.deepEqual([(await send(other, addToPlan)).status, now()], [409, kept], JSON.stringify(other));
      assert.equal((await send({})).status, 200, "CONTROL: the same form, whose answer was lost");
      assert.deepEqual(now().slice(1), kept.slice(1));
    }
  });

  it("lets the hours of a train inside one stage be corrected, and shows them as they were typed without a timer", async () => {
    for (const zone of [BKK, "America/Los_Angeles"]) for (const type of ["transport", "flight", "other"]) for (const [name, start, end] of [["start", "10:15", "11:30"], ["end", "10:00", "11:45"], ["both", "10:15", "11:45"]]) {
      db.trips[0].timezone = zone;
      db.trip_stages = [{ trip_id: TRIP, timezone: zone, state: "planned", starts_at: "2031-05-09T00:00:00+00:00", ends_at: "2031-05-20T00:00:00+00:00" }];
      db.trip_reservations = [stay(42, { type, title: "Train", starts_at: "2031-05-10T10:00:00+00:00", ends_at: "2031-05-10T11:30:00+00:00", extraction: { type, startsAt: "2031-05-10T10:00", endsAt: "2031-05-10T11:30" } })]; plan();
      const [b] = (await call("GET", `/trips/${TRIP}/reservations`)).body.reservations;
      const form = reviewedTimes(b, { startsAt: `2031-05-10 ${start}`, endsAt: `2031-05-10 ${end}`, type }, b.timeZone);
      assert.ok(form.ok, `${zone} ${type} ${name}: ${JSON.stringify(form)}`);
      const { startsAt, endsAt, written } = form;
      const r = await call("POST", `/trips/${TRIP}/reservations/${id(42)}/confirm`, { addToPlan: true, reviewed: { version: 1, title: "Train", type, startsAt, endsAt, written } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const [i] = (await call("GET", `/trips/${TRIP}/plan`)).body.items;
      assert.deepEqual([i.startsAt, i.endsAt, i.timeKind, i.timeZone, i.endInstant], [`2031-05-10T${start}:00+00:00`, `2031-05-10T${end}:00+00:00`, "written", zone, null], `${zone} ${type} ${name}`);
    }
  });

  it("keeps the timer and the calendar of a dinner or a stay whose end alone was corrected, or that has no start", async () => {
    const c = client(), rpc = c.rpc;
    c.rpc = (name: string, args: any) => (name === "trip_reservation_calendar_review" ? Promise.resolve({ data: { version: db.trip_reservations[0].version, mode: args.p.mode ?? null, places: [] }, error: null }) : rpc(name, args));
    _setTestClient(c, true); _setTestServiceClient(c);
    const edit = async (type: string, o: Row, endsAt: string) => {
      db.trip_reservations = [stay(42, { type, title: "Dinner", starts_at: "2031-05-10T19:00:00+00:00", ends_at: "2031-05-10T21:00:00+00:00", ...o, extraction: { type, startsAt: "2031-05-10T19:00", endsAt: "2031-05-10T21:00", ...o.extraction } })]; plan();
      const [b] = (await call("GET", `/trips/${TRIP}/reservations`)).body.reservations;
      const form = reviewedTimes({ ...b, startsAt: b.starts_at, endsAt: b.ends_at }, { startsAt: b.starts_at ? "2031-05-10 19:00" : "", endsAt, type }, b.timeZone);
      assert.ok(form.ok, JSON.stringify(form));
      const { ok: _, ...times } = form;
      const r = await call("POST", `/trips/${TRIP}/reservations/${id(42)}/confirm`, { addToPlan: true, reviewed: { version: 1, title: "Dinner", type, ...times } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return (await call("GET", `/trips/${TRIP}/plan`)).body.items[0];
    };
    for (const type of ["activity", "stay"]) {
      const i = await edit(type, {}, "2031-05-10 22:00");
      assert.deepEqual([i.startsAt, i.endsAt, i.endInstant], ["2031-05-10T19:00:00+00:00", "2031-05-10T22:00:00+00:00", "2031-05-10T15:00:00.000Z"], type);
      const timed = await call("POST", `/trips/${TRIP}/reservations/${id(42)}/calendar`, { mode: "timed", origin: id(1), destination: id(2), version: db.trip_reservations[0].version });
      assert.deepEqual([timed.status, db.trip_reservations[0].starts_at, db.trip_reservations[0].ends_at], [200, "2031-05-10T12:00:00+00:00", "2031-05-10T15:00:00+00:00"], `${type}: ${JSON.stringify(timed.body)}`);
      // One that an earlier version of the app stored without saying so: nobody knows on whose clock, and the reason says that and no more.
      db.trip_reservations = [stay(42, { type, status: "confirmed", starts_at: "2031-05-10T19:00:00+00:00", ends_at: "2031-05-10T22:00:00+00:00", extraction: { type, startsAt: "2031-05-10T19:00", endsAt: "2031-05-10T21:00" } })];
      const old = await call("POST", `/trips/${TRIP}/reservations/${id(42)}/calendar`, { mode: "timed", origin: id(1), destination: id(2), version: 1 });
      assert.equal(old.status, 400);
      assert.match(old.body.message, /the exact end of this reservation, .* It was entered in a way that does not say which time zone it is in\. You can also paste a confirmation/);
      // Without a start its end is shown as it was typed, not as the hour of UTC.
      const only = await edit(type, { starts_at: null, extraction: { startsAt: null } }, "2031-05-10 22:00");
      const [timedRow] = await withPlanTimes(client(), TRIP, [db.trip_plan_items[0]] as any[]);
      assert.deepEqual([only.startsAt, timedRow.plan_time.shownEnd, timedRow.plan_time.endKind], [null, "2031-05-10T22:00:00", "moment"], type);
    }
  });

  it("leaves everything else in the notes as somebody wrote it", () => {
    const flown = (ends_at: string) => ({ id: BOOKING, type: "flight", starts_at: "2031-05-10T17:00:00+00:00", ends_at, extraction: { startsAt: "2031-05-10T17:00", endsAt: ends_at.slice(0, 16) } });
    const [early, late] = [flown("2031-05-10T11:00:00+00:00"), flown("2031-05-10T23:00:00+00:00")], line = "Arrival: 10 May 2031, 11:00, as the booking has it.";
    for (const notes of ["Seat 12A\n\nTaxi: call Ann\n\nGate B", "\n\nSeat 12A\n", "Seat 12A\r\n\r\nGate B", "  indented\n\n\n", "x"]) {
      const added = endForPlan(early, notes);
      assert.deepEqual(added, { ends_at: null, notes: `${notes}\n${line}` });
      assert.deepEqual(endForPlan(early, added.notes), added, "once more changes nothing");
      assert.deepEqual(endForPlan(late, added.notes), { ends_at: late.ends_at, notes }, JSON.stringify(notes));
      assert.deepEqual(endForPlan(late, notes), { ends_at: late.ends_at, notes }, "CONTROL");
    }
    for (const none of [null, ""]) assert.equal(endForPlan(early, none).notes, line);
    assert.equal(endForPlan(late, line).notes, null);
  });

  it("confirms a flight that lands at an earlier hour than it left, and keeps its arrival in the notes of the plan", async () => {
    const flown = (o: Row = {}) => stay(42, { type: "flight", title: "Flight", confirmation_ref: "AB12", starts_at: "2031-05-10T17:00:00+00:00", ends_at: "2031-05-10T11:00:00+00:00", extraction: { type: "flight", startsAt: "2031-05-10T17:00", endsAt: "2031-05-10T11:00" }, ...o });
    const send = (o: Row = {}, addToPlan = true) => call("POST", `/trips/${TRIP}/reservations/${id(42)}/confirm`, { addToPlan, reviewed: { version: 1, title: "Flight", type: "flight", startsAt: "2031-05-10T17:00:00.000Z", endsAt: "2031-05-10T11:00:00.000Z", ...o } });
    const booked = () => { const [b] = db.trip_reservations; return [b.status, b.starts_at, b.ends_at]; };
    const planned = () => db.trip_plan_items.map((i) => [i.starts_at, i.ends_at, i.notes]);
    const both = ["confirmed", "2031-05-10T17:00:00+00:00", "2031-05-10T11:00:00+00:00"];
    for (const kernel of [false, true]) {
      if (kernel) db.feature_flags.push({ flag: "trip_kernel_enabled", enabled: true });
      const c = client(), rpc = c.rpc; let down = false;
      c.rpc = async (name: string, args: any) => {
        assert.notEqual(name, "trip_confirm_reviewed_reservation", "it copies both times to the plan item, whose table refuses them");
        if (down) return { data: null, error: { message: "down" } };
        const r = await rpc(name, args); if (args.p_command?.type === "ADD_PLAN") db.trip_plan_items = [r.data.result];
        return r;
      };
      _setTestClient(c, true); _setTestServiceClient(c);
      const on = `kernel ${kernel}`;
      db.trip_reservations = [flown()]; plan();
      assert.equal((await send({}, false)).status, 200, on);
      assert.deepEqual([booked(), planned()], [both, []], on);

      db.trip_reservations = [flown()]; plan();
      if (kernel) { // the plan could not be reached: the same form can be sent again
        down = true; assert.notEqual((await send()).status, 200); assert.deepEqual([booked(), planned()], [both, []]); down = false;
      }
      assert.equal((await send()).status, 200, on);
      assert.deepEqual([booked(), planned()], [both, [["2031-05-10T17:00:00+00:00", null, "Arrival: 10 May 2031, 11:00, as the booking has it."]]], on);
      const [i] = (await call("GET", `/trips/${TRIP}/plan`)).body.items;
      assert.deepEqual([i.startsAt, i.endsAt, i.endInstant], ["2031-05-10T17:00:00+00:00", null, null], on);

      // Without a review the arrival goes there too, and nothing is refused.
      db.trip_reservations = [flown({ confirmation_ref: null, ends_at: "2031-05-10T00:00:00+00:00", extraction: { type: "flight", startsAt: "2031-05-10T17:00", endsAt: "2031-05-10" } })]; plan();
      assert.equal((await call("POST", `/trips/${TRIP}/reservations/${id(42)}/confirm`, { addToPlan: true })).status, 200, on);
      assert.deepEqual(planned(), [["2031-05-10T17:00:00+00:00", null, "Arrival: 10 May 2031, as the booking has it."]], on);

      // An item whose hour somebody typed in the plan goes back to the booking's, also when the digits are the same.
      if (kernel) {
        db.trip_reservations = [flown({ confirmation_ref: null })]; plan(item(20, { source_id: id(42), category: "transport", day_date: "2031-05-10", starts_at: "2031-05-10T17:00:00.000001+00:00", notes: "Arrival: 10 May 2031, 11:00, as the booking has it." }));
        assert.deepEqual([(await send()).status, db.trip_plan_items[0].starts_at], [200, "2031-05-10T17:00:00+00:00"]);
      }

      // An item that is in the plan already keeps what somebody wrote there.
      const linked = item(20, { source_id: id(42), category: "transport", day_date: "2031-05-10", starts_at: "2031-05-10T16:00:00+00:00", ends_at: "2031-05-10T18:00:00+00:00", notes: "Seat 4A\nArrival: 10 May 2031, 10:00, as the booking has it." });
      db.trip_reservations = [flown()]; plan({ ...linked });
      const again = await send();
      if (kernel) assert.deepEqual([again.status, planned()], [200, [["2031-05-10T17:00:00+00:00", null, "Seat 4A\nArrival: 10 May 2031, 11:00, as the booking has it."]]]);
      else assert.deepEqual([again.status, planned(), db.trip_reservations[0].status], [503, [[linked.starts_at, linked.ends_at, linked.notes]], "pending_confirm"], "as every other change of a linked item");
    }
    // An arrival that the item can hold itself is no longer in its notes.
    const c = client(), rpc = c.rpc;
    c.rpc = async (name: string, args: any) => {
      if (name !== "trip_confirm_reviewed_reservation") return rpc(name, args);
      Object.assign(db.trip_reservations[0], { status: "confirmed", starts_at: args.p.startsAt, ends_at: args.p.endsAt }); Object.assign(db.trip_plan_items[0], { starts_at: args.p.startsAt, ends_at: args.p.endsAt });
      return { data: { reservation: { ...db.trip_reservations[0] }, planItem: { ...db.trip_plan_items[0] }, tripVersion: 2 }, error: null };
    };
    _setTestClient(c, true); _setTestServiceClient(c);
    db.trip_reservations = [flown()]; plan(item(20, { source_id: id(42), category: "transport", starts_at: "2031-05-10T17:00:00+00:00", notes: "Seat 4A\nArrival: 10 May 2031, 11:00, as the booking has it." }));
    const later = await send({ endsAt: "2031-05-10T23:00:00.000Z", written: ["endsAt"] });
    assert.deepEqual([later.status, later.body.planItem.notes, db.trip_plan_items[0].notes], [200, "Seat 4A", "Seat 4A"]);
  });

  it("is put on the day of the hour it shows, also after a review, and Compass finds it there", async () => {
    // 19:00 as somebody wrote it: as an instant that would be 02:00 of the next day in Bangkok.
    const dinnerOf = (o: Row = {}) => stay(42, { type: "activity", title: "Dinner", starts_at: "2031-05-10T19:00:00+00:00", extraction: { type: "activity", startsAt: "2031-05-10T19:00" }, ...o });
    const confirm = (body: Row = {}) => call("POST", `/trips/${TRIP}/reservations/${id(42)}/confirm`, { addToPlan: true, ...body });
    const compass = async (day: string) => { for (const i of db.trip_plan_items) i.privacy_scope ??= null; const r = await buildTripCompassTodayProjection(client(), TRIP, ALICE, day); assert.ok(r.ok, JSON.stringify(r)); return r.projection.items.map((i) => i.hour); };
    for (const kernel of [false, true]) {
      if (kernel) db.feature_flags.push({ flag: "trip_kernel_enabled", enabled: true });
      const c = client(), rpc = c.rpc;
      c.rpc = async (name: string, args: any) => {
        if (name !== "trip_confirm_reviewed_reservation") { const r = await rpc(name, args); if (args.p_command?.type === "ADD_PLAN") db.trip_plan_items = [r.data.result]; return r; }
        const [b] = db.trip_reservations; Object.assign(b, stamp({ status: "confirmed", starts_at: args.p.startsAt, ends_at: args.p.endsAt }), { version: b.version + 1 });
        db.trip_plan_items = [item(20, { source_id: b.id, starts_at: b.starts_at, day_date: "2031-05-11" })]; // 4303 counts the day in the trip's zone
        return { data: { reservation: { ...b }, planItem: { ...db.trip_plan_items[0] }, tripVersion: 2 }, error: null };
      };
      _setTestClient(c, true); _setTestServiceClient(c);
      const on = `kernel ${kernel}`;
      db.trip_reservations = [dinnerOf()]; plan();
      assert.deepEqual([(await confirm()).status, db.trip_plan_items[0]!.day_date], [200, "2031-05-10"], on);
      assert.deepEqual([await compass("2031-05-10"), await compass("2031-05-11")], [["19:00"], []], on);
      if (kernel) {
        commands = []; db.trip_reservations = [dinnerOf()]; plan();
        const r = await confirm({ reviewed: { version: 1, title: "Dinner", type: "activity", startsAt: "2031-05-10T19:00:00.000Z", endsAt: null } });
        assert.deepEqual([r.status, r.body.planItem.day_date, db.trip_plan_items[0]!.day_date], [200, "2031-05-10", "2031-05-10"]);
        assert.deepEqual(commands.map((k) => [k.type, k.payload.patch]), [["UPDATE_PLAN", { day_date: "2031-05-10" }]], "and nothing else is written");
        assert.deepEqual([await compass("2031-05-10"), await compass("2031-05-11")], [["19:00"], []]);
      }
      // One with an offset stands on the day that the clock of the trip shows, and where no clock is known on that of before.
      db.trip_reservations = [dinnerOf({ starts_at: "2031-05-10T19:00:00+00:00", extraction: { type: "activity", startsAt: "2031-05-10T19:00:00Z" } })]; plan();
      assert.deepEqual([(await confirm()).status, db.trip_plan_items[0]!.day_date], [200, "2031-05-11"], `${on}, an instant`);
      db.trips[0].timezone = null; db.trip_reservations = [dinnerOf({ extraction: { type: "activity", startsAt: "2031-05-10T19:00:00Z" } })]; plan();
      assert.deepEqual([(await confirm()).status, db.trip_plan_items[0]!.day_date], [200, "2031-05-10"], `${on}, an instant in no known zone`);
      db.trips[0].timezone = BKK;
    }
  });

  it("refuses an end before its start where both are on one clock, or further apart than two clocks can be", async () => {
    const offsets = { type: "flight", startsAt: "2031-05-10T17:00Z", endsAt: "2031-05-10T18:00Z" }, digitsOf = { type: "flight", startsAt: "2031-05-10T17:00", endsAt: "2031-05-10T18:00" };
    for (const [type, extraction, endsAt, ok] of [
      ["flight", digitsOf, "2031-05-10T17:00:00Z", true], ["flight", digitsOf, "2031-05-09T15:00:00Z", true], ["flight", digitsOf, "2031-05-09T14:59:00Z", false], ["flight", offsets, "2031-05-10T17:00:00Z", false],
      ["activity", { ...digitsOf, type: "activity" }, "2031-05-10T17:00:00Z", false], ["stay", { ...digitsOf, type: "stay" }, "2031-05-10T11:00:00Z", false], ["activity", digitsOf, "2031-05-10T11:00:00Z", true],
    ] as const) {
      db.trip_reservations = [stay(42, { type, starts_at: "2031-05-10T17:00:00+00:00", ends_at: "2031-05-10T18:00:00+00:00", extraction })]; plan();
      const before = JSON.stringify(db.trip_reservations);
      const r = await call("POST", `/trips/${TRIP}/reservations/${id(42)}/confirm`, { reviewed: { version: 1, title: "Trip", type, startsAt: "2031-05-10T17:00:00Z", endsAt, ...(extraction === offsets ? { exact: ["endsAt"] } : { written: ["endsAt"] }) } });
      assert.equal(r.status, ok ? 200 : 400, `${type} ${extraction.type} ${endsAt}: ${JSON.stringify(r.body)}`);
      if (!ok) assert.deepEqual([r.body.message, JSON.stringify(db.trip_reservations)], ["The end is not after the start. Nothing was saved. Check both times.", before]);
    }
  });

  it("keeps an exact time of a flight exact when it is changed in the zone the form names", async () => {
    const flight = () => stay(42, { type: "flight", title: "Flight", starts_at: "2031-05-10T03:00:00+00:00", ends_at: "2031-05-10T09:00:00+00:00", extraction: { type: "flight", startsAt: "2031-05-10T10:00+07:00", endsAt: "2031-05-10T18:00+09:00" } });
    const confirm = (reviewed: Row) => call("POST", `/trips/${TRIP}/reservations/${id(42)}/confirm`, { addToPlan: true, reviewed: { version: 1, title: "Flight", type: "flight", ...reviewed } });
    const ends = async () => (await call("GET", `/trips/${TRIP}/plan`)).body.items[0].endInstant;
    db.trip_stages = [{ trip_id: TRIP, timezone: "Asia/Tokyo", state: "planned", starts_at: "2031-05-10T09:00:00+00:00", ends_at: null }];
    db.trip_reservations = [flight()]; plan();
    const [b] = (await call("GET", `/trips/${TRIP}/reservations`)).body.reservations;
    const { ok, ...form } = reviewedTimes({ ...b, startsAt: b.starts_at, endsAt: b.ends_at }, { startsAt: "2031-05-10 10:00", endsAt: "2031-05-10 16:30", type: "flight" }, b.timeZone);
    assert.deepEqual([ok, form], [true, { startsAt: "2031-05-10T03:00:00.000Z", endsAt: "2031-05-10T09:30:00.000Z", exact: ["endsAt"] }]);
    assert.equal((await confirm(form)).status, 200);
    assert.deepEqual([db.trip_reservations[0].extraction.startsAt, db.trip_reservations[0].extraction.endsAt], ["2031-05-10T10:00+07:00", "2031-05-10T09:30:00.000Z"]);
    assert.equal(await ends(), "2031-05-10T09:30:00.000Z");
    // An hour that came without an offset does not become exact because a form says so.
    db.trip_reservations = [{ ...flight(), extraction: { type: "flight", startsAt: "2031-05-10T10:00+07:00", endsAt: "2031-05-10T18:00" } }]; plan();
    assert.equal((await confirm(form)).status, 200);
    assert.deepEqual([db.trip_reservations[0].extraction.endsAt, await ends()], ["2031-05-10T18:00", null]);
    // Beside it a changed hour that was written stays so.
    db.trip_reservations = [{ ...flight(), ends_at: "2031-05-10T18:00:00+00:00", extraction: { type: "flight", startsAt: "2031-05-10T10:00+07:00", endsAt: "2031-05-10T18:00" } }]; plan();
    assert.equal((await confirm({ startsAt: "2031-05-10T03:30:00.000Z", endsAt: "2031-05-10T18:30:00.000Z", exact: ["startsAt"], written: ["endsAt"] })).status, 200);
    const [i] = (await call("GET", `/trips/${TRIP}/plan`)).body.items;
    assert.deepEqual([i.startsAt, i.timeKind, i.endsAt, i.endInstant], ["2031-05-10T03:30:00+00:00", "moment", "2031-05-10T18:30:00+00:00", null]);
  });

  it("takes no written hours for a booking that was changed or cancelled since", () => {
    const held = { id: BOOKING, type: "activity", created_from: "paste", status: "confirmed", version: 3, starts_at: "2031-05-10T10:00:00+00:00", ends_at: null, extraction: { startsAt: "2031-05-10T10:00" } };
    const review = (o: Row) => { const r = reviewAsWritten({ ...held, ...o }, { version: 3, startsAt: "2031-05-10T11:00:00.000Z", endsAt: null, written: ["startsAt"] }); return r.ok || r.code; };
    assert.deepEqual([review({}), review({ version: 4 }), review({ status: "cancelled" })], [true, "conflict", "conflict"]);
  });

  it("lets the calendar take only the exact times of a booking, and stores the moments that digits mean", async () => {
    const c = client(), rpc = c.rpc, reviewed: Array<[string, number]> = []; let answer: Row | null = null;
    c.rpc = (name: string, args: any) => (name === "trip_reservation_calendar_review" ? (reviewed.push([args.p.mode ?? "read", args.p.version ?? 0]), Promise.resolve(answer ?? { data: { version: db.trip_reservations[0].version, mode: args.p.mode ?? null, places: [] }, error: null })) : rpc(name, args));
    _setTestClient(c, true); _setTestServiceClient(c);
    const exact = { starts_at: "2031-05-10T03:00:00+00:00", ends_at: "2031-05-10T05:00:00+00:00" }, digitsOf = { starts_at: "2031-05-10T10:00:00+00:00", ends_at: "2031-05-10T12:00:00+00:00" };
    const written = { startsAt: "2031-05-10T10:00", endsAt: "2031-05-10T12:00" }, offsets = { startsAt: "2031-05-10T10:00+07:00", endsAt: "2031-05-10T14:00+09:00" };
    const send = (body: Row) => call("POST", `/trips/${TRIP}/reservations/${id(42)}/calendar`, body);
    const timed = (version = 1) => send({ mode: "timed", origin: id(1), destination: id(2), version });
    const held = () => { const [b] = db.trip_reservations; return [b.starts_at, b.ends_at, b.version]; };
    const booked = (type: string, times: Row, text: Row) => { db.trip_reservations = [stay(42, { status: "confirmed", type, ...times, extraction: { type, ...text } })]; reviewed.length = 0; };
    for (const [type, times, text, ok] of [["flight", exact, offsets, true], ["flight", digitsOf, written, false], ["flight", exact, written, false], ["activity", digitsOf, written, true], ["activity", exact, written, true]] as const) {
      booked(type, times, text);
      const r = await timed(), stores = ok && times === digitsOf;
      assert.deepEqual([r.status, reviewed, held()], ok ? [200, stores ? [["read", 0], ["timed", 2]] : [["timed", 1]], [exact.starts_at, exact.ends_at, stores ? 2 : 1]] : [400, [], [times.starts_at, times.ends_at, 1]], `${type} ${times.starts_at} ${text.startsAt}`);
      if (!ok) assert.match(r.body.message, /^We do not know the exact start and end of this reservation, .* A journey can leave and arrive in different time zones, .* such as 18:00 \+09:00\.$/);
      assert.equal((await send({ mode: "withdraw", version: held()[2] })).status, 200, "it can still be withdrawn");
    }
    // The hour is shown as before, in the booking and in the plan item that still holds its digits.
    booked("activity", digitsOf, written); plan(item(20, { source_id: id(42), category: "activity", day_date: "2031-05-10", ...digitsOf }));
    const shownNow = async () => { const [i] = (await call("GET", `/trips/${TRIP}/plan`)).body.items, [b] = (await call("GET", `/trips/${TRIP}/reservations`)).body.reservations; return [i.startsAt, i.timeKind, i.endInstant, b.timeZone]; };
    const before = await shownNow(); assert.equal((await timed()).status, 200); assert.deepEqual(await shownNow(), before);
    // Nothing is written for somebody who may not review it, or over a booking that has changed; and what cannot be written is said.
    booked("activity", digitsOf, written); answer = { data: { error: "forbidden" }, error: null };
    assert.deepEqual([(await timed()).status, held()], [403, [digitsOf.starts_at, digitsOf.ends_at, 1]]);
    answer = { data: null, error: { message: "down" } }; assert.deepEqual([(await timed()).status, held()[2]], [503, 1]);
    answer = null; assert.deepEqual([(await timed(7)).status, held()[2]], [409, 1]);
    // Why not, truly: another clock on the trip, only a date, zones that could not be read.
    db.trip_stages = [{ trip_id: TRIP, timezone: "Asia/Tokyo", state: "planned", starts_at: null, ends_at: null }];
    assert.match((await timed()).body.message, /exact start and end .* cannot tell which moment its hours are in the time zones of this trip\. Check the trip's destination and the time zones of its stages\./);
    broken = new Set(["trip_stages"]); assert.equal((await timed()).status, 503); broken = new Set(); db.trip_stages = [];
    booked("stay", { ...digitsOf, ends_at: "2031-05-12T00:00:00+00:00" }, { ...written, endsAt: "2031-05-12" });
    assert.match((await timed()).body.message, /the exact end of this reservation, .* It names a date without an hour\. .* Or mark it as lodging only\.$/);
  });

  it("takes an offset only from the text that was pasted, and reads an hour without one on no clock of its own", async () => {
    const read = async (text: string, times: Row) => {
      _setTestOpenAI({ chat: { completions: { create: async (ask: any) => { asked = ask.messages[0].content; return { choices: [{ message: { content: JSON.stringify({ reservations: [{ type: "flight", title: "TG1", confidence: 0.9, ...times }] }) } }] }; } } } } as any);
      const { reservations: [b] } = await extractReservations(text); return [b.startsAt, b.endsAt, b.cancellationDeadlineAt];
    };
    let asked = "";
    const zulu = { startsAt: "2031-05-10T18:00:00Z", endsAt: "2031-05-10T21:30:00.000Z", cancellationDeadlineAt: "2031-05-09T12:00Z" };
    const plain = ["2031-05-10T18:00:00", "2031-05-10T21:30:00.000", "2031-05-09T12:00"];
    for (const text of ["Bangkok 18:00, Tokyo 21:30", "Departs 18:00 ICT, arrives 21:30 JST", "Departs 18:00 (GMT+7)", "Hotel Zulu, 18:00", "Call +66 2 134 5000"]) assert.deepEqual(await read(text, zulu), plain, text);
    for (const text of ["All times in UTC. 18:00 to 21:30", "18:00 GMT", "DTSTART:20310510T180000Z", "18:00+00:00"]) assert.deepEqual(await read(text, zulu), Object.values(zulu), text);
    assert.doesNotMatch(asked, /\d{2}:\d{2}(:\d{2})?Z/, "the instruction shows no hour with an offset nobody wrote");
    const at7 = { startsAt: "2031-05-10T18:00:00+07:00", endsAt: undefined, cancellationDeadlineAt: undefined };
    for (const text of ["18:00 (+07:00)", "18:00 +0700", "18:00+07", "18:00 UTC+7", "18:00 (GMT +07:00)", "2031-05-10T18:00:00+07:00"]) assert.equal((await read(text, at7))[0], at7.startsAt, text);
    for (const text of ["18:00 in Bangkok", "18:00 GMT", "18:00+09:00", "UTC+7:30"]) assert.equal((await read(text, at7))[0], plain[0], text);
    const west = { ...at7, startsAt: "2031-05-10T22:00:00-07:00" };
    for (const text of ["2031-05-10T22:00:00-07:00", "22:00 -0700", "22:00 (UTC-7)", "22:00 (\u221207:00)"]) assert.equal((await read(text, west))[0], west.startsAt, text);
    for (const text of ["Open 22:00-07:00", "Los Angeles 22:00 PDT"]) assert.equal((await read(text, west))[0], "2031-05-10T22:00:00", text);

    // Stored: on a server whose own clock is another one, the digits stay the digits.
    db.feature_flags.push({ flag: "reservation_import_enabled", enabled: true });
    const c = client(), rpc = c.rpc;
    c.rpc = (name: string, args: any) => (name === "trip_write_reservation_import" ? reservationImportFixture(c.from)(name, args) : rpc(name, args));
    _setTestServiceClient(c);
    const zone = process.env.TZ;
    try {
      process.env.TZ = "America/New_York";
      assert.notEqual(Date.parse("2031-05-10T18:00:00"), at("2031-05-10T18:00:00Z"), "CONTROL: this server is not on UTC");
      await read("Departs 18:00", { startsAt: "2031-05-10T18:00:00", endsAt: "2031-05-10T21:30:00Z", cancellationDeadlineAt: "9 May 2031 12:00" });
      const r = await call("POST", `/trips/${TRIP}/reservations/import`, { text: "Departs 18:00, arrives 21:30" });
      const [b] = db.trip_reservations;
      assert.deepEqual([r.status, b.starts_at, b.ends_at, b.cancellation_deadline_at], [201, "2031-05-10T18:00:00+00:00", "2031-05-10T21:30:00+00:00", null], JSON.stringify(r.body));
      const made = await call("POST", `/trips/${TRIP}/reservations`, { type: "activity", title: "Tour", startsAt: "2031-05-10T18:00:00" });
      assert.deepEqual([made.status, db.trip_reservations.at(-1)!.starts_at], [201, "2031-05-10T18:00:00+00:00"]);
    } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; _setTestOpenAI(null); }
  });

  it("knows a journey whose type somebody changed in the review", async () => {
    const times = { starts_at: "2031-05-10T10:00:00+00:00", ends_at: "2031-05-10T14:00:00+00:00", extraction: { type: "flight", startsAt: "2031-05-10T10:00", endsAt: "2031-05-10T14:00" } };
    for (const [type, was, rings] of [["activity", "flight", false], ["stay", "other", false], ["activity", "activity", true], ["stay", undefined, true]] as const) {
      db.trip_reservations = [stay(42, { ...times, type, extraction: { ...times.extraction, type: was } })];
      plan(item(20, { source_id: id(42), category: "activity", day_date: "2031-05-10", starts_at: times.starts_at, ends_at: times.ends_at }));
      const [i] = (await call("GET", `/trips/${TRIP}/plan`)).body.items;
      assert.equal(i.endInstant, rings ? "2031-05-10T07:00:00.000Z" : null, `${type}, imported as ${was}`);
    }
  });

  it("comes with an import too, where a changed start is typed", async () => {
    const content = JSON.stringify({ reservations: [{ type: "stay", title: "Stay", startsAt: "2031-05-10", confidence: 0.9 }] });
    _setTestOpenAI({ chat: { completions: { create: async () => ({ choices: [{ message: { content } }] }) } } } as any);
    const c = client(); const rpc = c.rpc;
    c.rpc = async (name: string, args: any) => (name === "trip_write_reservation_import" ? { data: { reservations: rows().slice(0, 1), createdCount: 1 }, error: null } : rpc(name, args));
    _setTestServiceClient(c);
    const r = await call("POST", `/trips/${TRIP}/reservations/import`, { text: "Your stay" });
    assert.deepEqual([r.status, zonesOf(r.body), r.body.createdCount], [201, [BKK], 1], JSON.stringify(r.body));
  });
});

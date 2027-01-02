/**
 * The readers of the plan that decide by the moment (phase of the trip, "now" and "next" in a chat, the route chain,
 * outcomes, the replan, meeting points, the warnings of Compass) go by domain/trips/services/PlanItemTime.ts: a written
 * hour is a moment only where every clock of the trip reads it alike, and that of a journey never is one.
 *
 * Run: node --import tsx/esm --test src/test/planTimeReaders.test.ts
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { buildRepairProposals, computeHeartbeat, detectTimingConflicts, fetchPlanItems } from "../compass/CompassAutopilotEngine.js";
import { buildTripHealthProjection } from "../domain/trips/projections/TripHealthProjection.js";
import { readPostTripInputs } from "../domain/trips/projections/TripPostTripProjections.js";
import { buildTripPulseProjection } from "../domain/trips/projections/TripPulseProjection.js";
import { buildTripRouteChainProjection } from "../domain/trips/projections/TripRouteChainProjection.js";
import { buildTripTelegraphProjection } from "../domain/trips/projections/TripTelegraphProjection.js";
import { buildTripTodayProjection } from "../domain/trips/projections/TripTodayProjection.js";
import { previewImpact } from "../domain/trips/services/TripImpactPreview.js";
import { loadImpactState } from "../domain/trips/services/TripImpactState.js";
import { computeReadiness } from "../domain/trips/services/tripReadiness.js";
import { meetingPointExpiryMs } from "../lib/mapProducers/meetingPointProducer.js";
import { withPlanTimesOfTrips } from "../server/trips/planItemTimes.js";
import { makeClient as routeClient } from "./highlightRouteHarness.js";
import { base, makeClient } from "./tripHealthProjection.test.js";

type Row = Record<string, any>;
const OWNER = "11111111-1111-1111-1111-111111111111", TRIP = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", OTHER_TRIP = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaab";
const id = (n: number) => `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, "0")}`;
const NOW = new Date("2026-09-13T05:30:00.000Z"); // 12:30 in Bangkok
/** An hour as somebody wrote it: stored as its digits. */
const at = (hhmm: string) => `2026-09-13T${hhmm}:00.000Z`;
const item = (n: number, o: Row): Row => ({
  id: id(n), trip_id: TRIP, title: `item ${n}`, category: "activity", status: "confirmed", source_type: "manual", source_id: null, day_date: "2026-09-13", starts_at: null, ends_at: null, sort_order: n,
  lat: 13.7, lng: 100.5 + n / 100, location_name: null, creator_id: OWNER, location_is_private: false, privacy_scope: "crew", plan_scope: "ALL_CREW", removed_at: null, ...o,
});
const LUNCH = item(1, { starts_at: at("12:00"), ends_at: at("13:00") });
const MUSEUM = item(2, { starts_at: at("15:00"), ends_at: at("17:00") });
const TRAIN = (o: Row = {}) => item(3, { category: "transport", starts_at: at("12:00"), ends_at: at("13:00"), ...o });

function client(items: Row[], timezone: string | null = "Asia/Bangkok", o: Record<string, Row[]> = {}): any {
  const t = base();
  Object.assign(t.trips![0]!, { timezone, destination_city: null });
  return makeClient({ ...t, trip_commitments: [], trip_plan_items: items, trip_stages: [], trip_proposals: [], trip_reservations: [], trip_transport_segments: [], events: [], ...o });
}

describe("readers that decide by the moment", () => {
  let sc: any;
  beforeEach(() => { sc = client([LUNCH, MUSEUM]); });

  it("a plan is under way in its own hours, on the clock of the trip; a journey with a written end is not known to be", async () => {
    const phase = async (c: any, now = NOW) => { const r = await buildTripHealthProjection(c, TRIP, OWNER, { now }); assert.ok(r.ok, JSON.stringify(r)); return r.projection.phase; };
    assert.deepEqual([(await phase(sc)).phase, (await phase(sc)).evidence.activePlanId], ["ACTIVE_PLAN", id(1)]);
    assert.notEqual((await phase(sc, new Date("2026-09-13T12:30:00.000Z"))).evidence.activePlanId, id(1), "at 12:30 UTC lunch is long over");
    assert.notEqual((await phase(client([TRAIN()]))).phase, "ACTIVE_PLAN");
    assert.equal((await phase(client([TRAIN({ status: "in_progress" })]))).phase, "ACTIVE_PLAN", "unless somebody says so");
    assert.notEqual((await phase(client([LUNCH], null))).phase, "ACTIVE_PLAN", "nobody knows whose 12:00 it is");
  });

  it("a chat is told what is surely going on and what is surely next", async () => {
    const context = async (c: any, now = NOW) => { const r = await buildTripTelegraphProjection(c, TRIP, OWNER, [OWNER], { now }); assert.ok(r.ok, JSON.stringify(r)); return [r.projection.currentPlan?.id ?? null, r.projection.nextPlan?.id ?? null]; };
    assert.deepEqual(await context(sc), [id(1), id(2)]);
    assert.deepEqual(await context(sc, new Date("2026-09-13T12:30:00.000Z")), [null, null]);
    assert.deepEqual(await context(client([TRAIN(), MUSEUM])), [null, id(2)]);
    assert.deepEqual(await context(client([LUNCH, MUSEUM], null)), [null, null], "on some clock both can be over");
    const r = await buildTripTelegraphProjection(sc, TRIP, OWNER, [OWNER], { now: NOW });
    assert.ok(r.ok && r.projection.currentPlan);
    assert.deepEqual([r.projection.currentPlan.startsAt, r.projection.currentPlan.endsAt], [at("12:00"), at("13:00")], "the hours stay as written");
  });

  it("what is on in a chat is on by its end, and for an hour without one; a journey only by exact times", async () => {
    const current = async (o: Row, minutes: number, timezone: string | null = "Asia/Bangkok") => { const r = await buildTripTelegraphProjection(client([item(1, { starts_at: at("12:00"), ...o })], timezone), TRIP, OWNER, [OWNER], { now: new Date(Date.parse(at("05:00")) + minutes * 60_000) }); assert.ok(r.ok); return [r.projection.currentPlan?.id, r.projection.nextPlan?.id].map(Boolean); };
    assert.deepEqual([await current({}, 0), await current({}, 59), await current({}, 60), await current({}, 3000)], [[true, false], [true, false], [false, false], [false, false]]);
    assert.deepEqual([await current({ ends_at: at("14:00") }, 119), await current({ ends_at: at("14:00") }, 120)], [[true, false], [false, false]]);
    for (const minutes of [-600, -30, 30, 600]) assert.deepEqual(await current({ category: "transport" }, minutes), [false, false], `a written journey, ${minutes}`);
  });

  it("the Autopilot goes by moments for the next item and for the time that a cancelled one frees", async () => {
    const tables = (items: Row[]) => ({ trips: [{ id: TRIP, owner_id: OWNER, timezone: "Asia/Bangkok", start_date: "2026-09-13", end_date: "2026-09-13", destination_city: null }], trip_stages: [], trip_proposals: [], trip_autopilot_settings: [], trip_autopilot_proposals: [], meetups: [], trip_plan_items: items });
    const next = async (items: Row[], now: string) => (await computeHeartbeat(routeClient(tables(items)) as any, TRIP, OWNER, { nowMs: Date.parse(at(now)) })).nextItem?.id ?? null;
    assert.deepEqual([await next([LUNCH, MUSEUM], "04:00"), await next([LUNCH, MUSEUM], "06:00"), await next([LUNCH, MUSEUM], "10:00"), await next([TRAIN()], "04:00")], [id(1), id(2), null, null]);
    const pulled = async (items: Row[]) => {
      const r = await fetchPlanItems(routeClient(tables(items)) as any, TRIP, OWNER); assert.equal(r.status, "ok"); if (r.status !== "ok") return null;
      const [p] = buildRepairProposals(r.items, [{ type: "item_cancelled", severity: "high", itemIds: [id(1)], reason: "Closed.", dedupeKey: "x", meta: { itemId: id(1) } }] as any, { enabled: true, allowMoveFlexible: true, allowMoveOptional: true, allowRemoveOptional: false } as any);
      return p!.changes.slice(1).map((c: any) => [c.itemId, c.after.startsAt]);
    };
    const flexible = { lock_type: "flexible" };
    assert.deepEqual(await pulled([LUNCH, { ...MUSEUM, ...flexible }]), [[id(2), at("13:00")]], "two hours at most");
    const show = { ...flexible, source_type: "opportunity", starts_at: at("05:30"), ends_at: at("06:30") }; // 12:30 in Bangkok; its digits lie before 12:00
    assert.deepEqual(await pulled([LUNCH, item(4, show)]), [[id(4), at("05:00")]]);
    assert.deepEqual(await pulled([LUNCH, item(4, { ...show, starts_at: at("04:00") })]), [], "at 11:00 it is before lunch");
    assert.deepEqual(await pulled([LUNCH, item(4, { ...show, starts_at: at("13:00"), ends_at: null, source_type: "something_new" })]), [], "nobody knows when it is");
  });

  it("the route leaves an item at its end, and at no known moment after a journey", async () => {
    const hop = async (items: Row[]) => { const r = await buildTripRouteChainProjection(client(items), TRIP, { now: NOW, viewerId: OWNER }); assert.ok(r.ok, JSON.stringify(r)); assert.equal(r.projection.hops.length, 1); return r.projection.hops[0]!; };
    const after = await hop([MUSEUM, LUNCH]);
    assert.equal(after.departAt, "2026-09-13T06:00:00.000Z");
    assert.ok(after.arrivalAtBound && after.travel.boundMinutes !== null);
    const landed = await hop([MUSEUM, TRAIN()]);
    assert.deepEqual([landed.departAt, landed.arrivalAtBound, landed.expectedArrivalAt, landed.travel.expectedMinutes], [null, null, null, null]);
    assert.ok(landed.travel.boundMinutes !== null, "how long it takes at least is known");
  });

  it("an outcome is dated by the known end, else the known start, else the day", async () => {
    const read = async (c: any) => { const r = await readPostTripInputs(c, TRIP, OWNER, { now: NOW }); assert.ok(r.ok); return r.inputs.planItems.map((p) => [p.startsAt, p.endsAt]); };
    assert.deepEqual(await read(client([LUNCH, TRAIN()])), [["2026-09-13T05:00:00.000Z", "2026-09-13T06:00:00.000Z"], [null, null]]);
    assert.deepEqual(await read(client([LUNCH], null)), [[null, null]]);
    assert.deepEqual(await read(client([{ ...LUNCH, creator_id: OTHER_TRIP, location_is_private: true }])), [[null, null]], "another member's private item: its moment would say more of it than the plan does");
  });

  it("the replan and the preview of a change go by moments", async () => {
    const booking = (o: Row) => ({ id: id(9), trip_id: TRIP, title: "B", status: "confirmed", created_from: "paste", starts_at: at("12:00"), ends_at: at("13:00"), user_id: OWNER, extraction: { startsAt: "2026-09-13T12:00", endsAt: "2026-09-13T13:00" }, ...o });
    const read = async (type: string, o: Row = {}) => { const r = await loadImpactState(client([LUNCH, TRAIN()], "Asia/Bangkok", { trip_reservations: [booking({ type, ...o })] }), TRIP, { now: NOW, viewerId: OWNER }); assert.ok(r.ok, JSON.stringify(r)); return r.state; };
    const state = await read("activity");
    assert.deepEqual([...state.plans, ...state.reservations].map((p) => [p.startsAt, p.endsAt]), [["2026-09-13T05:00:00.000Z", "2026-09-13T06:00:00.000Z"], [null, null], ["2026-09-13T05:00:00.000Z", "2026-09-13T06:00:00.000Z"]]);
    assert.equal((await read("flight")).reservations[0]!.endsAt, null);
    const exact = { starts_at: at("05:00"), ends_at: at("06:00"), extraction: { startsAt: "2026-09-13T12:00+07:00", endsAt: "2026-09-13T14:00+08:00" } };
    assert.equal((await read("flight", exact)).reservations[0]!.endsAt, at("06:00"), "CONTROL: an offset is an exact time");
  });

  it("the preview follows a festival past local midnight, but leaves a hotel guest free to go out", async () => {
    // In Bangkok this slot starts on the 14th, though both timestamps still say the 13th in UTC.
    const add = { kind: "add_plan", targetId: null, startsAt: at("18:00"), endsAt: at("19:00") } as const;
    const span = { starts_at: at("22:00"), ends_at: "2026-09-15T10:00:00.000Z" };
    const loaded = await loadImpactState(client([item(1, span), item(2, { ...span, category: "accommodation" })]), TRIP, { viewerId: OWNER });
    assert.ok(loaded.ok);
    const conflicts = previewImpact(add, loaded.state, NOW.getTime()).commitmentConflicts;
    assert.deepEqual(conflicts.map(c => c.planIds), [[id(1), "proposed"]]);
    assert.match(conflicts[0]!.detail, /2026-09-14/);
  });

  it("the preview finds a plan by its moments where the stage has another date than the trip's own zone", async () => {
    const EVENT = id(70), BOOKED = id(71), z = (day: number, hhmm: string) => `2026-09-${day}T${hhmm}:00.000Z`;
    const met = async (base: string, stage: string, plan: Row, slot: [string, string], tables: Record<string, Row[]> = {}) => {
      const stages = [{ id: id(80), trip_id: TRIP, timezone: stage, starts_at: z(14, "18:00"), ends_at: z(17, "00:00"), state: "planned" }];
      const loaded = await loadImpactState(client([plan], base, { trip_stages: stages, ...tables }), TRIP, { viewerId: OWNER });
      assert.ok(loaded.ok, JSON.stringify(loaded));
      return { day: loaded.state.plans[0]!.dayDate, pairs: previewImpact({ kind: "add_plan", targetId: null, startsAt: slot[0], endsAt: slot[1] }, loaded.state, NOW.getTime()).commitmentConflicts.map((c) => c.planIds) };
    };
    const show = (o: Row = {}) => item(1, { source_type: "event", source_id: EVENT, starts_at: z(14, "19:00"), ends_at: z(14, "21:00"), day_date: null, ...o });
    const events = { events: [{ id: EVENT, starts_at: z(14, "19:00"), ends_at: z(14, "21:00") }] };
    const slot: [string, string] = [z(14, "19:30"), z(14, "20:30")], clash = [[id(1), "proposed"]];
    for (const day_date of [null, "2026-09-14"]) {
      assert.deepEqual(await met("Asia/Tokyo", "America/Los_Angeles", show({ day_date }), slot, events), { day: "2026-09-14", pairs: clash }, "the stage is a date behind");
    }
    assert.deepEqual(await met("America/Los_Angeles", "Asia/Tokyo", show(), slot, events), { day: "2026-09-15", pairs: clash }, "the stage is a date ahead");
    assert.deepEqual((await met("Asia/Tokyo", "America/Los_Angeles", show(), [z(14, "21:00"), z(14, "22:00")], events)).pairs, [], "CONTROL: it begins when the event ends");

    // From Tokyo on the 14th at 17:00 to Los Angeles, where it is 11:00 on the same date. At 01:00 on the 15th in Tokyo they are in the air.
    const flight = item(1, { category: "transport", source_id: BOOKED, starts_at: z(14, "08:00"), ends_at: z(14, "18:00"), day_date: "2026-09-14" });
    const booking = { id: BOOKED, trip_id: TRIP, title: "Flight", type: "flight", status: "confirmed", created_from: "paste", user_id: OWNER, starts_at: z(14, "08:00"), ends_at: z(14, "18:00"),
      extraction: { startsAt: "2026-09-14T17:00+09:00", endsAt: "2026-09-14T11:00-07:00" } };
    assert.deepEqual(await met("Asia/Tokyo", "America/Los_Angeles", flight, [z(14, "16:00"), z(14, "17:00")], { trip_reservations: [booking] }), { day: "2026-09-14", pairs: clash }, "a flight that lands on the date it left");

    const hotel = show({ category: "accommodation", starts_at: z(14, "19:00"), ends_at: z(17, "17:00") });
    const nights = { events: [{ id: EVENT, starts_at: z(14, "19:00"), ends_at: z(17, "17:00") }] };
    assert.deepEqual((await met("Asia/Tokyo", "America/Los_Angeles", hotel, [z(15, "19:30"), z(15, "20:30")], nights)).pairs, [], "CONTROL: a guest goes out on the days after the first");
  });

  it("a meeting point is shown until it is over on every clock, each trip on its own", async () => {
    const c = client([], "Asia/Bangkok"); const from = c.from;
    const trips = [{ id: TRIP, timezone: "Asia/Bangkok" }, { id: OTHER_TRIP, timezone: "America/Los_Angeles" }];
    c.from = (table: string) => (table === "trips" ? makeClient({ trips }).from("trips") : from(table));
    const meet = (n: number, trip_id: string, o: Row = {}) => item(n, { trip_id, category: "meeting_point", source_type: "meetup", starts_at: at("18:00"), ends_at: at("19:00"), ...o });
    const rows = await withPlanTimesOfTrips(c, [meet(1, TRIP), meet(2, OTHER_TRIP), meet(3, TRIP, { ends_at: null }), meet(4, TRIP, { ends_at: at("20:30") })]);
    const over = new Map(rows.map((r) => [r.id, new Date(meetingPointExpiryMs(r as any)!).toISOString()]));
    assert.deepEqual([1, 2, 3, 4].map((n) => over.get(id(n))), ["2026-09-13T12:00:00.000Z", "2026-09-14T02:00:00.000Z", "2026-09-13T12:00:00.000Z", "2026-09-13T13:30:00.000Z"]);
  });

  it("a meeting point whose hour nobody can place stays on the map until it is surely over", async () => {
    const until = async (o: Row, extra?: Row) => {
      const [row] = await withPlanTimesOfTrips(client([], "Asia/Bangkok", extra), [item(1, { trip_id: TRIP, category: "meeting_point", source_type: "meetup", starts_at: at("18:00"), ends_at: at("19:00"), ...o })]);
      return [row.plan_time.kind, row.plan_time.endKind, new Date(meetingPointExpiryMs(row as any)!).toISOString()];
    };
    const booking = (o: Row) => ({ source_type: "manual", source_id: id(9), ...o });
    assert.deepEqual(await until(booking({})), ["unsettled", "unsettled", "2026-09-14T21:00:00.000Z"], "its booking is gone: up to 26 hours after its digits");
    assert.deepEqual(await until(booking({ ends_at: null })), ["unsettled", "unsettled", "2026-09-14T21:00:00.000Z"], "an hour of grace after the latest start");
    const dates = { trip_reservations: [{ id: id(9), trip_id: TRIP, type: "activity", status: "confirmed", created_from: "paste", starts_at: at("00:00"), ends_at: null, extraction: { startsAt: "2026-09-13" } }] };
    assert.deepEqual(await until(booking({ starts_at: at("00:00"), ends_at: null }), dates), ["day", "day", "2026-09-14T13:00:00.000Z"], "a date without an hour: all of that day, on every clock");
  });

  it("Compass compares two plans on one scale only", async () => {
    const found = async (items: Row[]) => { const r = await fetchPlanItems(routeClient({ trips: [{ id: TRIP, owner_id: OWNER, timezone: "Asia/Bangkok" }], trip_stages: [], trip_proposals: [], trip_plan_items: items }) as any, TRIP, OWNER); assert.equal(r.status, "ok", JSON.stringify(r)); return r.status === "ok" ? detectTimingConflicts(r.items).map((i) => i.reason) : []; };
    const boat = { source_type: "opportunity", starts_at: at("05:30"), ends_at: at("07:00") }; // 12:30 to 14:00 in Bangkok
    assert.deepEqual(await found([LUNCH, item(4, boat)]), ['"item 1" (12:00–13:00) overlaps "item 4" at 12:30.']);
    assert.deepEqual(await found([item(5, { starts_at: at("05:00"), ends_at: at("06:00") }), item(4, boat)]), [], "05:00 written and 05:30 as an instant are seven hours apart");
    assert.deepEqual(await found([TRAIN({ ends_at: at("12:20") }), item(4, boat)]), [], "nobody knows when the train arrives");
    assert.equal((await found([LUNCH, TRAIN({ starts_at: at("12:10"), ends_at: at("12:20") })])).length, 1, "but at the minute it leaves, nobody can be at lunch");
    const show = (o: Row) => item(6, { starts_at: at("12:30"), ends_at: at("14:00"), ...o });
    assert.equal((await found([LUNCH, show({})])).length, 1, "CONTROL: two written hours");
    assert.deepEqual(await found([TRAIN({ ends_at: at("14:00") }), show({})]), [], "its written arrival is on another clock, so it is in no one's way");
    assert.deepEqual(await found([LUNCH, show({ source_id: id(9) })]), [], "its booking is gone: nobody knows what 12:30 means");
    assert.deepEqual(await found([LUNCH, show({ creator_id: OTHER_TRIP, location_is_private: true })]), [], "another member's private item: the viewer is not told what its hour is, so a warning would tell");
  });

  /** A plan at 20:00 as somebody wrote it, on a trip in Auckland: by its digits that is 08:00 UTC of the same day, and a show at 21:00 there. */
  const AUCKLAND = "Pacific/Auckland";
  const evening = (n: number, o: Row = {}) => item(n, { title: "Walking tour", starts_at: at("20:00"), ends_at: at("22:00"), ...o });
  const show = (n: number, startsAt: string, o: Row = {}) => item(n, { title: "Beach show", source_type: "opportunity", day_date: null, starts_at: startsAt, ends_at: null, ...o });

  it("rain counts for the days that a plan stands on, on the clock of the trip", async () => {
    const rained = async (items: Row[], date: string, timezone: string | null = AUCKLAND, extra: Record<string, Row[]> = {}) => {
      const c = client(items, timezone, { weather_cache: [{ destination: "Auckland", date_key: `${date}:${date}`, fetched_at: "2026-09-12T18:00:00.000Z", forecasts_json: [{ date, precipMm: 9, weatherCode: 63, summary: "Rain" }] }], ...extra });
      const from = c.from; c.from = (t: string) => (t === "trips" ? makeClient({ trips: [{ ...base().trips![0]!, timezone, destination_city: "Auckland" }] }).from(t) : from(t));
      const r = await buildTripPulseProjection(c, TRIP, OWNER, { now: new Date("2026-09-12T20:00:00.000Z") }); assert.ok(r.ok, JSON.stringify(r));
      return r.projection.signals.flatMap((s) => s.effects.filter((e) => e.kind === "plan_invalidated").flatMap((e) => e.subjectIds));
    };
    const breakfast = show(2, "2026-09-12T20:30:00.000Z"); // 08:30 on the 13th
    assert.deepEqual([await rained([evening(1), breakfast], "2026-09-13"), await rained([evening(1), breakfast], "2026-09-12")], [[id(1), id(2)], []]);
    const booking = { source_id: id(9), day_date: "2026-09-14", ends_at: null }; // the day that was counted in the trip's zone when it was confirmed
    const paste = { trip_reservations: [{ id: id(9), trip_id: TRIP, type: "activity", status: "confirmed", created_from: "paste", starts_at: at("20:00"), ends_at: null, extraction: { startsAt: "2026-09-13T20:00" } }] };
    assert.deepEqual([await rained([evening(1, booking)], "2026-09-13", AUCKLAND, paste), await rained([evening(1, booking)], "2026-09-14", AUCKLAND, paste)], [[id(1)], []]);
    const until = (endsAt: string, day: string) => rained([evening(1, { source_id: id(9), ends_at: `${endsAt.slice(0, 10)}T10:00:00.000Z` })], day, AUCKLAND, { trip_reservations: [{ ...paste.trip_reservations[0]!, extraction: { startsAt: "2026-09-13T20:00", endsAt } }] });
    assert.deepEqual([await until("2026-09-14T10:00", "2026-09-14"), await until("2026-09-14T10:00", "2026-09-15")], [[id(1)], []], "it ends on the next day");
    const stay = [evening(1, { source_id: id(9), ends_at: "2026-09-15T00:00:00.000Z" })];
    assert.deepEqual(await rained(stay, "2026-09-15", AUCKLAND, { trip_reservations: [{ ...paste.trip_reservations[0]!, extraction: { startsAt: "2026-09-13T20:00", endsAt: "2026-09-15" } }] }), [id(1)], "also where its end is only a date");
    const exact = { trip_reservations: [{ ...paste.trip_reservations[0]!, extraction: { startsAt: "2026-09-13T20:00:00Z" } }] };
    assert.deepEqual(await rained([evening(1, booking)], "2026-09-14", null, exact), [], "nobody knows the zone, so its day was only guessed");
  });

  it("the Autopilot puts an item on the day it stands on, by which it looks up the weather", async () => {
    const booking = { id: id(9), trip_id: TRIP, type: "activity", status: "confirmed", created_from: "paste", starts_at: at("20:00"), ends_at: null, extraction: { startsAt: "2026-09-13T20:00" } };
    const r = await fetchPlanItems(routeClient({ trips: [{ id: TRIP, owner_id: OWNER, timezone: AUCKLAND }], trip_stages: [], trip_proposals: [], trip_reservations: [booking], trip_plan_items: [evening(1, { source_id: id(9), day_date: "2026-09-14", ends_at: null }), show(2, "2026-09-12T20:30:00.000Z")] }) as any, TRIP, OWNER);
    assert.ok(r.status === "ok", JSON.stringify(r));
    assert.deepEqual(r.items.map((i) => [i.id, i.dayDate]).sort(), [[id(1), "2026-09-13"], [id(2), "2026-09-13"]]);
  });

  it("a day of the trip is covered by the plans that stand on it", async () => {
    const open = async (items: Row[]) => {
      const r = await computeReadiness(routeClient({ trips: [{ id: TRIP, owner_id: OWNER, timezone: AUCKLAND, start_date: "2026-09-12", end_date: "2026-09-14", destination_city: null }], trip_members: [], trip_stages: [], trip_proposals: [], trip_reservations: [], trip_plan_items: items }), TRIP);
      return (r.items.find((i) => i.dedupeKey === "plan:gaps")?.actionRef as { dates: string[] }).dates;
    };
    assert.deepEqual(await open([]), ["2026-09-12", "2026-09-13", "2026-09-14"]);
    assert.deepEqual(await open([evening(1)]), ["2026-09-12", "2026-09-14"], "20:00 on the 13th");
    assert.deepEqual(await open([show(2, "2026-09-12T20:30:00.000Z")]), ["2026-09-12", "2026-09-14"], "08:30 on the 13th, which is the 12th in UTC");
    assert.deepEqual(await open([evening(1, { starts_at: "2026-09-14T00:30:00.000Z", ends_at: null })]), ["2026-09-12", "2026-09-14"], "half past midnight, on the evening of the 13th");
  });

  it("no day is called open on which a plan can stand whose day nobody knows", async () => {
    const days = async (items: Row[], { timezone = null as string | null, unread = [] as string[] } = {}) => {
      const tables = { trips: [{ id: TRIP, owner_id: OWNER, timezone, start_date: "2026-09-11", end_date: "2026-09-14", destination_city: null }], trip_members: [], trip_stages: [], trip_proposals: [], trip_reservations: [], trip_plan_items: items };
      const { items: said } = await computeReadiness(routeClient(tables, { errors: Object.fromEntries(unread.map((table) => [table, { message: "unreadable" }])) }), TRIP);
      const gaps = said.find((i) => i.dedupeKey === "plan:gaps");
      return gaps?.status === "action_needed" ? (gaps.actionRef as { dates: string[] }).dates : [gaps?.status, gaps?.title, gaps?.detail?.split(",")[0]];
    };
    const noon = show(2, "2026-09-12T12:00:00.000Z"); // on some clock it is 02:00 on the 13th
    assert.deepEqual(await days([noon]), ["2026-09-11", "2026-09-14"], "the 12th or the 13th");
    assert.deepEqual(await days([noon], { timezone: AUCKLAND }), ["2026-09-11", "2026-09-12", "2026-09-14"], "where the zone is known it is the 13th alone");
    assert.deepEqual(await days([evening(1)]), ["2026-09-11", "2026-09-12", "2026-09-14"], "an hour typed for a day stands on that one");

    const unchecked = (why: string) => ["unknown", "Open days could not be checked", why];
    assert.deepEqual(await days([noon], { timezone: AUCKLAND, unread: ["trip_stages"] }), unchecked("We could not read what tells the day of some plan items"));
    assert.deepEqual(await days([noon], { timezone: AUCKLAND, unread: ["trip_plan_items"] }), unchecked("We could not read this trip's plan items"));
    assert.deepEqual(await days([], { timezone: AUCKLAND, unread: ["trip_stages"] }), ["2026-09-11", "2026-09-12", "2026-09-13", "2026-09-14"], "without plans there is nothing to read them for");
  });

  it("what is on, and what comes after a late arrival, goes by moments", async () => {
    const today = async (c: any, now: Date) => { const r = await buildTripTodayProjection(c, TRIP, OWNER, { now }); assert.ok(r.ok, JSON.stringify(r)); return r.projection; };
    const { currentPlan } = await today(client([LUNCH, MUSEUM]), NOW);
    assert.deepEqual([currentPlan?.startsAt, currentPlan?.endsAt], ["2026-09-13T05:00:00.000Z", "2026-09-13T06:00:00.000Z"]);

    // B is needed at 10:05 UTC, and the way from A, which begins at 10:00, takes at least an hour and a half: there at 11:30 or later, 18:30 in Bangkok.
    const [a, b] = base().trip_commitments!;
    const items = [
      item(1, { starts_at: at("08:00") }), item(2, { starts_at: at("20:00") }), item(3, { starts_at: "2026-09-14T04:00:00.000Z" }),
      item(4, { starts_at: at("20:00"), source_type: "opportunity" }), item(5, { starts_at: at("20:00"), source_type: "something_new" }), item(6, { starts_at: at("20:00"), creator_id: OTHER_TRIP, location_is_private: true }),
    ];
    const late = await today(client(items, "Asia/Bangkok", { trip_commitments: [a!, { ...b!, required_arrival_at: at("10:05"), prep_duration: "01:30:00" }] }), new Date(at("09:00")));
    const { fired, affectedIds } = late.riskTriggers.find((t) => t.kind === "tight_arrival")!;
    // 08:00 was 01:00 UTC, and 04:00 is 21:00 UTC. Nobody knows when the fifth is, and the viewer is not told when the sixth, a private one, is.
    assert.deepEqual([fired, affectedIds.filter((one) => one.startsWith("cccccccc")).sort()], [true, [id(2), id(3), id(4)]]);
  });
});

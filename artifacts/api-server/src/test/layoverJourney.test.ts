/**
 * census-trips TR425: a layover nested in one part of a trip. The PURE rules of
 * services/airport/LayoverJourney.ts, and what the three routes answer when a
 * table cannot be read or the gates are shut (fake-backed). What the routes do
 * to real rows is src/test/db/layoverJourney.db.test.ts.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/layoverJourney.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import type { FlightSegment } from "../domain/trips/services/TripFlightSegments.js";
import { currentLayover } from "../domain/trips/services/TripOperationalPhase.js";
import { detectConnections, proposeLink, tripConnections } from "../services/airport/LayoverConnectionDetection.js";
import { layoverOfNow } from "../services/airport/LayoverSessionService.js";
import {
  agreementOf, CANDIDATE_NEAR_MS, isHandedOver, journeyCandidates, linkedFlights, placementOf, PLACEMENT_STATUSES,
  type LegsById, type TripLeg,
} from "../services/airport/LayoverJourney.js";
import airportRouter from "../routes/airport.js";
import connectionsRouter from "../routes/layoverConnections.js";
import journeyRouter from "../routes/layoverJourney.js";
import { airportRow, makeLayoverDb } from "./helpers/fakeLayoverDb.js";

const H = 3_600_000;
const T0 = Date.parse("2030-06-01T08:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

const TRIP = "11111111-1111-4111-8111-111111111111";
const OTHER_TRIP = "99999999-9999-4999-8999-999999999999";
const ANA = "aaaaaaaa-0000-4000-8000-000000000001";
const BOB = "bbbbbbbb-0000-4000-8000-000000000002";

function flight(id: string, over: Partial<FlightSegment> = {}): FlightSegment {
  return {
    id, tripId: TRIP, legId: null, carrierCode: "BA", flightNumber: "286", designator: "BA286",
    departureAirport: "SFO", arrivalAirport: "LHR",
    scheduledDepartureAt: iso(T0 - 10 * H), scheduledArrivalAt: iso(T0),
    estimatedDepartureAt: null, estimatedArrivalAt: null,
    departureTerminal: null, arrivalTerminal: null, departureGate: null, arrivalGate: null,
    status: "unknown", statusSource: null, statusObservedAt: null, bookingRef: "ABC123", createdBy: ANA, state: "planned",
    ...over,
  };
}
/** Lands at LHR at T0. */
const inbound = (over: Partial<FlightSegment> = {}) => flight("in", over);
/** Leaves LHR at T0 + 6h. */
const onward = (over: Partial<FlightSegment> = {}) => flight("out", {
  flightNumber: "1442", designator: "BA1442", departureAirport: "LHR", arrivalAirport: "EDI",
  scheduledDepartureAt: iso(T0 + 6 * H), scheduledArrivalAt: iso(T0 + 7.5 * H), ...over,
});

function leg(id: string, fromStageId: string, toStageId: string, over: Partial<TripLeg> = {}): TripLeg {
  return { id, tripId: TRIP, legType: "flight", fromStageId, toStageId, fromLabel: "San Francisco", toLabel: "London", startsAt: null, endsAt: null, ...over };
}
const legsOf = (...legs: TripLeg[]): LegsById => new Map(legs.map((l) => [l.id, l]));

const session = (over: Partial<Record<"arrivalTime" | "departureTime" | "boardingTime", string | null>> = {}) => ({
  arrivalTime: iso(T0), departureTime: iso(T0 + 6 * H), boardingTime: null as string | null, ...over,
}) as { arrivalTime: string; departureTime: string; boardingTime: string | null };

describe("placementOf: which part of the trip a layover is in, from the flights' legs and nothing else", () => {
  const L1 = leg("l1", "sfo", "lon");
  const L2 = leg("l2", "lon", "edi", { fromLabel: "London", toLabel: "Edinburgh" });
  const L3 = leg("l3", "par", "rom");

  it("within_leg: both flights carry one leg, so the leg is flown with a connection; no stage is named", () => {
    const p = placementOf({ arrival: inbound({ legId: "l1" }), departure: onward({ legId: "l1" }), legs: legsOf(L1, L2) });
    assert.equal(p.status, "within_leg");
    assert.equal(p.arrivalLeg?.id, "l1");
    assert.equal(p.departureLeg?.id, "l1");
    assert.equal(p.stageId, null);
    assert.deepEqual(Object.keys(p.arrivalLeg!).sort(), ["endsAt", "fromLabel", "fromStageId", "id", "legType", "startsAt", "toLabel", "toStageId"], "the wire shape; whose leg it is stays inside");
  });

  it("between_legs: two legs that meet, and the stage they meet in", () => {
    const p = placementOf({ arrival: inbound({ legId: "l1" }), departure: onward({ legId: "l2" }), legs: legsOf(L1, L2) });
    assert.deepEqual([p.status, p.stageId, p.arrivalLeg?.id, p.departureLeg?.id], ["between_legs", "lon", "l1", "l2"]);
  });

  it("legs_disagree: two legs that do not meet, and two that meet the wrong way round", () => {
    const apart = placementOf({ arrival: inbound({ legId: "l1" }), departure: onward({ legId: "l3" }), legs: legsOf(L1, L3) });
    assert.deepEqual([apart.status, apart.stageId], ["legs_disagree", null]);
    const backwards = placementOf({ arrival: inbound({ legId: "l2" }), departure: onward({ legId: "l1" }), legs: legsOf(L1, L2) });
    assert.equal(backwards.status, "legs_disagree", "l2 ends where l1 does not begin");
  });

  it("one_leg: one of the two carries a leg, or one flight is linked and does", () => {
    const legs = legsOf(L1);
    assert.equal(placementOf({ arrival: inbound({ legId: "l1" }), departure: onward(), legs }).status, "one_leg");
    assert.equal(placementOf({ arrival: inbound(), departure: onward({ legId: "l1" }), legs }).status, "one_leg");
    const alone = placementOf({ arrival: inbound({ legId: "l1" }), departure: null, legs });
    assert.deepEqual([alone.status, alone.arrivalLeg?.id, alone.departureLeg], ["one_leg", "l1", null]);
  });

  it("no_leg / not_linked / flight_removed", () => {
    const legs = legsOf(L1);
    assert.equal(placementOf({ arrival: inbound(), departure: onward(), legs }).status, "no_leg");
    assert.equal(placementOf({ arrival: null, departure: onward(), legs }).status, "no_leg");
    assert.equal(placementOf({ arrival: null, departure: null, legs }).status, "not_linked");
    const removed = placementOf({ arrival: null, departure: onward({ legId: "l1" }), flightGone: true, legs });
    assert.deepEqual([removed.status, removed.departureLeg?.id], ["flight_removed", "l1"], "what is left still says where it is");
    assert.equal(placementOf({ arrival: null, departure: null, flightGone: true, legs }).status, "flight_removed");
    assert.equal(placementOf({ arrival: null, departure: null, flightGone: null, legs }).status, "unknown", "whether one was removed could not be read");
  });

  it("the airports and the times that would fit say nothing: without a leg on the flights there is no placement", () => {
    const fitting = legsOf(leg("l9", "sfo", "lon", { startsAt: iso(T0 - 10 * H), endsAt: iso(T0) }), leg("l8", "lon", "edi", { startsAt: iso(T0 + 6 * H), endsAt: iso(T0 + 7.5 * H) }));
    const p = placementOf({ arrival: inbound(), departure: onward(), legs: fitting });
    assert.deepEqual(p, { status: "no_leg", arrivalLeg: null, departureLeg: null, stageId: null });
  });

  it("a leg of ANOTHER trip is no leg of this one, even when its row was read", () => {
    const foreign = leg("lx", "sfo", "lon", { tripId: OTHER_TRIP });
    const both = placementOf({ arrival: inbound({ legId: "lx" }), departure: onward({ legId: "lx" }), legs: legsOf(foreign) });
    assert.deepEqual(both, { status: "no_leg", arrivalLeg: null, departureLeg: null, stageId: null });
    assert.equal(placementOf({ arrival: inbound({ legId: "lx" }), departure: onward({ legId: "l2" }), legs: legsOf(foreign, L2) }).status, "one_leg");
  });

  it("unknown: a flight has a leg and the legs could not be read. Without a leg id there truly is none", () => {
    const p = placementOf({ arrival: inbound({ legId: "l1" }), departure: onward(), legs: null });
    assert.deepEqual(p, { status: "unknown", arrivalLeg: null, departureLeg: null, stageId: null });
    assert.equal(placementOf({ arrival: inbound(), departure: onward(), legs: null }).status, "no_leg");
    assert.equal(placementOf({ arrival: null, departure: null, legs: null }).status, "not_linked");
  });

  it("the vocabulary is the one the app is told", () => {
    assert.deepEqual([...PLACEMENT_STATUSES], ["within_leg", "between_legs", "one_leg", "legs_disagree", "no_leg", "flight_removed", "not_linked", "unknown"]);
  });
});

describe("tripConnections: a cancelled flight does not hide the connection behind it", () => {
  const keys = (flights: FlightSegment[]) => tripConnections(flights).map((c) => c.key);
  /** London to Edinburgh, leaving `at` hours after the inbound lands. */
  const toEdinburgh = (id: string, at: number, over: Partial<FlightSegment> = {}) => flight(id, {
    departureAirport: "LHR", arrivalAirport: "EDI", scheduledDepartureAt: iso(T0 + at * H), scheduledArrivalAt: iso(T0 + (at + 1.5) * H), ...over,
  });
  const cancelled = { status: "cancelled" } as const;

  it("the traveller was rebooked: the cancelled connection stays, and the one they are on now is there too", () => {
    const flights = [inbound(), toEdinburgh("off", 4, cancelled), toEdinburgh("new", 8)];
    assert.deepEqual(detectConnections(flights).map((c) => c.key), ["in:off"], "a pair is what follows each other: that meaning is kept");
    assert.deepEqual(keys(flights), ["in:off", "in:new"]);
    assert.deepEqual(keys([...flights].reverse()), ["in:off", "in:new"], "in the order of time, however they were entered");
    assert.deepEqual(keys([inbound(), toEdinburgh("off", 8, cancelled), toEdinburgh("new", 4)]), ["in:new"], "rebooked on an earlier one: it was never hidden, and the flight behind it is no connection");
  });

  it("twice in a row; and both flights of a connection, with new ones for both or for none", () => {
    assert.deepEqual(keys([inbound(), toEdinburgh("off1", 4, cancelled), toEdinburgh("off2", 6, cancelled), toEdinburgh("new", 9)]), ["in:off1", "in:new"]);
    assert.deepEqual(keys([inbound(cancelled), toEdinburgh("off", 4, cancelled)]), ["in:off"], "nothing else to fly: the trip says what is cancelled");
    const laterInbound = flight("in2", { scheduledDepartureAt: iso(T0 - 6 * H), scheduledArrivalAt: iso(T0 + 4 * H) });
    assert.ok(keys([inbound(cancelled), laterInbound, toEdinburgh("off", 5, cancelled), toEdinburgh("new", 9)]).includes("in2:new"));
  });

  it("the connection a traveller's own layover is on stays in the list; a link that is no connection adds none", () => {
    const flights = [inbound(), toEdinburgh("off1", 4, cancelled), toEdinburgh("off2", 6, cancelled), toEdinburgh("new", 9)];
    const on = (arrivalSegmentId: string | null, departureSegmentId: string | null) => tripConnections(flights, [{ arrivalSegmentId, departureSegmentId }]).map((c) => c.key);
    assert.deepEqual(on("in", "off2"), ["in:off1", "in:off2", "in:new"]);
    assert.deepEqual([on("in", "new"), on("in", null), on("off1", "new"), on("in", "gone")], Array(4).fill(["in:off1", "in:new"]));
  });

  it("a cancelled inbound, whether the new one lands before it or after it", () => {
    const later = flight("in2", { scheduledDepartureAt: iso(T0 - 8 * H), scheduledArrivalAt: iso(T0 + 2 * H) });
    assert.deepEqual(keys([inbound(cancelled), later, toEdinburgh("out", 6)]), ["in2:out"]);
    const earlier = flight("in0", { scheduledDepartureAt: iso(T0 - 13 * H), scheduledArrivalAt: iso(T0 - 3 * H) });
    assert.deepEqual(keys([inbound(cancelled), earlier, toEdinburgh("out", 6)]), ["in0:out", "in:out"]);
  });

  it("a journey with a second layover: each connection once, and the one after the cancelled flight is still there", () => {
    const toSingapore = (id: string, at: number, over: Partial<FlightSegment> = {}) => flight(id, { departureAirport: "LHR", arrivalAirport: "SIN", scheduledDepartureAt: iso(T0 + at * H), scheduledArrivalAt: iso(T0 + (at + 13) * H), ...over });
    const home = flight("home", { departureAirport: "SIN", arrivalAirport: "SYD", scheduledDepartureAt: iso(T0 + 26 * H), scheduledArrivalAt: iso(T0 + 34 * H) });
    assert.deepEqual(keys([inbound(), toSingapore("off", 6, cancelled), toSingapore("new", 8), home]), ["in:off", "in:new", "new:home"]);
  });

  it("a flight cancelled in between can make a stay out of two flights: they connect once it is gone, and only where they meet", () => {
    const day = [inbound(), toEdinburgh("out", 3, cancelled), flight("back", { departureAirport: "EDI", arrivalAirport: "LHR", scheduledDepartureAt: iso(T0 + 7 * H), scheduledArrivalAt: iso(T0 + 8.5 * H), ...cancelled }), flight("home", { departureAirport: "LHR", arrivalAirport: "SFO", scheduledDepartureAt: iso(T0 + 12 * H), scheduledArrivalAt: iso(T0 + 23 * H) })];
    assert.ok(keys(day).includes("in:home"), "the trip to Edinburgh is off: the traveller waits in London");
    assert.ok(!keys([day[0]!, day[1]!, { ...day[2]!, status: "scheduled" }, day[3]!]).includes("in:home"), "the flight back still flies: it lands in between");
  });

  it("nothing cancelled: what detectConnections finds; two travellers' flights are never paired; a time nobody knows comes last", () => {
    const bobs = [flight("bin", { createdBy: BOB, scheduledArrivalAt: iso(T0 - H) }), toEdinburgh("bout", 5, { createdBy: BOB })];
    assert.deepEqual(keys([inbound(), onward(), ...bobs]), ["bin:bout", "in:out"]);
    assert.deepEqual(keys([inbound(), toEdinburgh("off", 4, cancelled), ...bobs.map((f) => ({ ...f, id: `x${f.id}` })), toEdinburgh("new", 8)]), ["xbin:xbout", "in:off", "in:new"]);
    assert.deepEqual(keys([inbound({ scheduledArrivalAt: null, createdBy: BOB }), toEdinburgh("late", 6, { createdBy: BOB }), flight("a"), toEdinburgh("b", 6)]), ["a:b", "in:late"]);
  });
});

describe("linkedFlights: an empty side is read with what the row still says", () => {
  const link = (over: Record<string, unknown> = {}) => ({ arrivalSegmentId: null, departureSegmentId: null, connectionType: null, detectedSource: "manual", ...over }) as Parameters<typeof linkedFlights>[0];
  const flights = [inbound(), onward()];

  it("a typed layover that was never linked is not missing anything", () => {
    assert.deepEqual(linkedFlights(link(), flights), { arrival: null, departure: null, gone: false });
  });

  it("linked to one flight on purpose is not a pair that lost one", () => {
    const one = linkedFlights(link({ arrivalSegmentId: "in" }), flights);
    assert.deepEqual([one.arrival?.id, one.departure, one.gone], ["in", null, false]);
    const lost = linkedFlights(link({ arrivalSegmentId: "in", connectionType: "single_booking" }), flights);
    assert.deepEqual([lost.arrival?.id, lost.departure, lost.gone], ["in", null, true], "a connection type is written with a pair only");
  });

  it("a pair with none left has lost them, and so has an id that names no flight of this trip; that a layover was started from the trip's flights says nothing", () => {
    assert.equal(linkedFlights(link({ detectedSource: "trip_itinerary", connectionType: "unknown" }), []).gone, true);
    assert.equal(linkedFlights(link({ detectedSource: "trip_itinerary" }), flights).gone, false, "its traveller may have taken it off them");
    assert.equal(linkedFlights(link({ arrivalSegmentId: "in", departureSegmentId: "elsewhere" }), flights).gone, true);
    const whole = linkedFlights(link({ arrivalSegmentId: "in", departureSegmentId: "out", connectionType: "single_booking", detectedSource: "trip_itinerary" }), flights);
    assert.deepEqual([whole.arrival?.id, whole.departure?.id, whole.gone], ["in", "out", false]);
  });
});

describe("agreementOf: does the layover still count with its flights' times", () => {
  it("in sync to the minute; the best-known time decides; each side is reported", () => {
    const a = agreementOf(session({ arrivalTime: iso(T0 + 20_000) }), { arrival: inbound(), departure: onward() });
    assert.equal(a.inSync, true);
    assert.deepEqual(a.departure, { flight: iso(T0 + 6 * H), layover: iso(T0 + 6 * H) });
    const late = agreementOf(session(), { arrival: inbound({ estimatedArrivalAt: iso(T0 + 2 * H) }), departure: onward() });
    assert.equal(late.inSync, false);
    assert.deepEqual(late.arrival, { flight: iso(T0 + 2 * H), layover: iso(T0) });
    assert.equal(agreementOf(session(), { arrival: inbound(), departure: onward({ scheduledDepartureAt: iso(T0 + 6 * H + 60_000) }) }).inSync, false, "a whole minute is another time");
  });

  it("nothing linked disagrees with nothing; an unknown time is shown as unknown and is no disagreement", () => {
    assert.deepEqual(agreementOf(session(), { arrival: null, departure: null }), { inSync: true, arrival: null, departure: null });
    const unknown = agreementOf(session(), { arrival: inbound({ scheduledArrivalAt: null }), departure: null });
    assert.deepEqual(unknown, { inSync: true, arrival: { flight: null, layover: iso(T0) }, departure: null });
  });
});

describe("proposeLink: the one rule the attach writes by and the suggestions are made with", () => {
  const propose = (over: Partial<Parameters<typeof proposeLink>[0]> = {}) => proposeLink({ session: session(), iata: "LHR", arrival: inbound(), departure: onward(), nowMs: T0 - 12 * H, ...over });
  const refusal = (r: ReturnType<typeof proposeLink>) => (r.ok ? "accepted" : r.reason);

  it("a pair: both flights' best-known times, and what their bookings say", () => {
    const r = propose({ arrival: inbound({ estimatedArrivalAt: iso(T0 + H) }), departure: onward({ bookingRef: "abc123 " }) });
    assert.deepEqual(r, { ok: true, connectionType: "single_booking", arrivalTime: iso(T0 + H), departureTime: iso(T0 + 6 * H), boardingTime: null });
  });

  it("one flight: its side takes the flight's time and the other keeps the layover's; nothing is said about bookings", () => {
    const typed = session({ arrivalTime: iso(T0 - H), departureTime: iso(T0 + 5 * H) });
    assert.deepEqual(propose({ session: typed, departure: null }), { ok: true, connectionType: null, arrivalTime: iso(T0), departureTime: iso(T0 + 5 * H), boardingTime: null });
    assert.deepEqual(propose({ session: typed, arrival: null }), { ok: true, connectionType: null, arrivalTime: iso(T0 - H), departureTime: iso(T0 + 6 * H), boardingTime: null });
  });

  it("wrong airport, on either side, and a flight that was diverted away from this one", () => {
    const elsewhere = propose({ arrival: inbound({ arrivalAirport: "CDG" }), departure: null });
    assert.equal(refusal(elsewhere), "wrong_airport");
    assert.match(elsewhere.ok ? "" : elsewhere.message, /BA286 lands at CDG, and this layover is at LHR/);
    assert.equal(refusal(propose({ arrival: null, departure: onward({ departureAirport: "LGW" }) })), "wrong_airport");
    assert.equal(refusal(propose({ iata: "CDG" })), "wrong_airport");
    assert.equal(refusal(propose({ arrival: inbound({ status: "diverted" }) })), "wrong_airport");
    assert.equal(refusal(propose({ arrival: onward(), departure: inbound() })), "wrong_airport", "the two the wrong way round");
  });

  it("a cancelled flight is nothing to count on", () => {
    assert.equal(refusal(propose({ arrival: inbound({ status: "cancelled" }), departure: null })), "flight_cancelled");
    assert.equal(refusal(propose({ departure: onward({ status: "cancelled" }) })), "flight_cancelled");
  });

  it("a pair must be a connection: within a day, and one person's", () => {
    assert.equal(refusal(propose({ departure: onward({ scheduledDepartureAt: iso(T0 + 25 * H), scheduledArrivalAt: iso(T0 + 26 * H) }) })), "not_a_connection");
    const two = propose({ departure: onward({ createdBy: BOB }) });
    assert.equal(refusal(two), "not_a_connection");
    assert.match(two.ok ? "" : two.message, /two different people/);
  });

  it("an unknown time is named, never guessed", () => {
    const pair = propose({ arrival: inbound({ scheduledArrivalAt: null }) });
    assert.equal(refusal(pair), "undetermined");
    assert.deepEqual(pair.ok ? [] : pair.unknowns, ["inbound_scheduled_arrival_unknown", "inbound_arrival_unknown"]);
    const one = propose({ arrival: null, departure: onward({ scheduledDepartureAt: null }) });
    assert.deepEqual([refusal(one), one.ok ? [] : one.unknowns], ["undetermined", ["onward_departure_unknown"]]);
  });

  it("the window: not over, not inside out, at most 48 hours", () => {
    assert.equal(refusal(propose({ nowMs: T0 + 6 * H })), "already_departed");
    assert.equal(refusal(propose({ departure: onward({ status: "departed" }) })), "already_departed", "it has left, whatever its hour says");
    assert.equal(refusal(propose({ arrival: inbound({ estimatedArrivalAt: iso(T0 + 7 * H) }) })), "connection_missed");
    const late = propose({ arrival: inbound({ scheduledArrivalAt: iso(T0 + 9 * H) }), departure: null });
    assert.equal(refusal(late), "connection_missed");
    assert.match(late.ok ? "" : late.message, /lands after your layover ends/);
    assert.equal(refusal(propose({ session: session({ departureTime: iso(T0 + 48 * H) }), departure: null })), "accepted", "48 hours exactly");
    assert.equal(refusal(propose({ session: session({ departureTime: iso(T0 + 48 * H + 60_000) }), departure: null })), "window_too_long");
  });

  it("a boarding time stays while it lies in the new window, and is dropped when it does not", () => {
    const boarding = (at: number, over: Partial<Parameters<typeof proposeLink>[0]> = {}) => {
      const r = propose({ session: session({ boardingTime: iso(at) }), ...over });
      return r.ok ? r.boardingTime : r.reason;
    };
    assert.equal(boarding(T0 + 5.5 * H), iso(T0 + 5.5 * H));
    assert.equal(boarding(T0 + 6 * H), iso(T0 + 6 * H), "boarding at the departure is still inside");
    assert.equal(boarding(T0 + 5.5 * H, { departure: onward({ estimatedDepartureAt: iso(T0 + 5 * H) }) }), null, "the flight now leaves before it");
    assert.equal(boarding(T0 + 0.5 * H, { arrival: inbound({ estimatedArrivalAt: iso(T0 + H) }) }), null, "the traveller lands after it");
  });
});

describe("journeyCandidates: only what the attach would accept, whole connections first", () => {
  const base = {
    session: session(), iata: "LHR", userId: ANA, linked: { arrival: null, departure: null },
    trips: [{ tripId: TRIP, title: "Edinburgh", flights: [inbound(), onward()] }], pairsInUse: new Set<string>(), nowMs: T0 - 12 * H,
  };
  const ids = (c: ReturnType<typeof journeyCandidates>) => c.map((x) => [x.tripId, x.arrivalSegment?.id ?? null, x.departureSegment?.id ?? null]);

  it("a connection is offered whole, and its flights are not offered again one by one", () => {
    const c = journeyCandidates(base);
    assert.deepEqual(ids(c), [[TRIP, "in", "out"]]);
    assert.equal(c[0]!.tripTitle, "Edinburgh");
  });

  it("a single flight at this airport, near the layover", () => {
    assert.deepEqual(ids(journeyCandidates({ ...base, trips: [{ tripId: TRIP, title: "t", flights: [inbound()] }] })), [[TRIP, "in", null]]);
    assert.deepEqual(ids(journeyCandidates({ ...base, trips: [{ tripId: TRIP, title: "t", flights: [onward()] }] })), [[TRIP, null, "out"]]);
  });

  it("not: another airport, further than a day away, a pair another layover holds, a cancelled flight", () => {
    assert.deepEqual(ids(journeyCandidates({ ...base, iata: "CDG" })), []);
    const week = 7 * 24 * H;
    const far = [inbound({ scheduledDepartureAt: iso(T0 + week), scheduledArrivalAt: iso(T0 + week + 10 * H) }), onward({ scheduledDepartureAt: iso(T0 + week + 16 * H), scheduledArrivalAt: iso(T0 + week + 18 * H) })];
    assert.deepEqual(ids(journeyCandidates({ ...base, trips: [{ tripId: TRIP, title: "t", flights: far }] })), []);
    const edge = [inbound({ scheduledDepartureAt: iso(T0 - CANDIDATE_NEAR_MS - 10 * H), scheduledArrivalAt: iso(T0 - CANDIDATE_NEAR_MS) })];
    assert.deepEqual(ids(journeyCandidates({ ...base, trips: [{ tripId: TRIP, title: "t", flights: edge }] })), [[TRIP, "in", null]], "a day away is still near");
    assert.deepEqual(ids(journeyCandidates({ ...base, pairsInUse: new Set(["in:out"]) })), [], "nor its halves one by one");
    assert.deepEqual(ids(journeyCandidates({ ...base, trips: [{ tripId: TRIP, title: "t", flights: [inbound({ status: "cancelled" })] }] })), []);
  });

  it("the flight a traveller was rebooked on is found behind the cancelled one it replaces", () => {
    const rebooked = flight("new", { departureAirport: "LHR", arrivalAirport: "EDI", scheduledDepartureAt: iso(T0 + 9 * H), scheduledArrivalAt: iso(T0 + 10.5 * H) });
    const flights = [inbound(), onward({ status: "cancelled" }), rebooked];
    const c = journeyCandidates({ ...base, linked: { arrival: flights[0]!, departure: flights[1]! }, trips: [{ tripId: TRIP, title: "t", flights }] });
    assert.deepEqual(ids(c), [[TRIP, "in", "new"]]);
  });

  it("a connection that is missed on the latest times is not offered; a flight of it that still works alone is", () => {
    const flights = [inbound({ estimatedArrivalAt: iso(T0 + 8 * H) }), onward()];
    assert.deepEqual(ids(journeyCandidates({ ...base, trips: [{ tripId: TRIP, title: "t", flights }] })), [[TRIP, null, "out"]]);
  });

  it("what is linked and in sync is not offered; after its flight moved it is, and first", () => {
    const linked = { arrival: inbound(), departure: onward() };
    assert.deepEqual(ids(journeyCandidates({ ...base, linked })), []);
    const moved = [inbound(), onward({ estimatedDepartureAt: iso(T0 + 40 * H) })];
    const nearer = [flight("in2", { scheduledArrivalAt: iso(T0 + 2 * H), createdBy: BOB }), flight("out2", { departureAirport: "LHR", arrivalAirport: "EDI", scheduledDepartureAt: iso(T0 + 6 * H), createdBy: BOB })];
    const c = journeyCandidates({ ...base, linked: { arrival: moved[0]!, departure: moved[1]! }, trips: [{ tripId: TRIP, title: "t", flights: [...moved, ...nearer] }] });
    assert.deepEqual(ids(c)[0], [TRIP, "in", "out"], "however far its flight has moved");
    assert.ok(ids(c).some(([, a]) => a === "in2"));
  });

  it("the traveller's own flights come before a fellow traveller's, and trips keep the order they are given in", () => {
    const bobs = [flight("bin", { createdBy: BOB }), flight("bout", { departureAirport: "LHR", arrivalAirport: "EDI", scheduledDepartureAt: iso(T0 + 6 * H), createdBy: BOB })];
    const c = journeyCandidates({ ...base, trips: [{ tripId: OTHER_TRIP, title: "o", flights: [flight("x", { tripId: OTHER_TRIP })] }, { tripId: TRIP, title: "t", flights: [...bobs, inbound(), onward()] }] });
    assert.deepEqual(ids(c), [[OTHER_TRIP, "x", null], [TRIP, "in", "out"], [TRIP, "bin", "bout"]]);
  });

  it("every suggestion passes the attach's own rule", () => {
    const many = Array.from({ length: 12 }, (_, i) => flight(`f${i}`, i % 2 === 0
      ? { scheduledArrivalAt: iso(T0 + (i - 6) * 3 * H), createdBy: i % 3 === 0 ? ANA : BOB, estimatedArrivalAt: i === 4 ? iso(T0 + 30 * H) : null }
      : { departureAirport: "LHR", arrivalAirport: "EDI", scheduledDepartureAt: iso(T0 + (i - 6) * 3 * H + 5 * H), createdBy: i % 3 === 0 ? ANA : BOB }));
    const c = journeyCandidates({ ...base, trips: [{ tripId: TRIP, title: "t", flights: many }] });
    assert.ok(c.length > 0);
    for (const x of c) assert.equal(proposeLink({ session: base.session, iata: "LHR", arrival: x.arrivalSegment, departure: x.departureSegment, nowMs: base.nowMs }).ok, true);
  });
});

describe("isHandedOver: landed, not left, and live", () => {
  const at = (status: string, nowMs: number) => isHandedOver({ status: status as never, arrivalTime: iso(T0), departureTime: iso(T0 + 6 * H) }, nowMs);
  it("from the landing to the departure, for a live layover only", () => {
    assert.deepEqual([at("active", T0 - 1), at("active", T0), at("active", T0 + 6 * H - 1), at("active", T0 + 6 * H)], [false, true, true, false]);
    assert.equal(at("returning", T0 + H), true, "on the way back to the airport is still the layover");
    for (const ended of ["completed", "cancelled", "expired"]) assert.equal(at(ended, T0 + H), false);
  });
});

// ── the routes, when a table cannot be read ──────────────────────────────────

const TOKENS = { ana: "ana-token", bob: "bob-token" };
const SESSION = "44444444-4444-4444-8444-444444444444";
const IN = "22222222-2222-4222-8222-222222222222";
const OUT = "33333333-3333-4333-8333-333333333333";
const LEG = "55555555-5555-4555-8555-555555555555";
const STAGE_A = "66666666-6666-4666-8666-666666666661";
const STAGE_B = "66666666-6666-4666-8666-666666666662";

let server: http.Server;
let base = "";
let tables: Record<string, any[]>;
let touched: string[] = [];
/** Every stored row. The fake makes an empty table when one is asked for, which is not a write. */
const stored = () => JSON.stringify(Object.entries(tables).filter(([, rows]) => rows.length > 0));

function segmentRow(id: string, over: Record<string, unknown>) {
  return {
    id, trip_id: TRIP, leg_id: null, mode: "flight", carrier_code: "BA", flight_number: "286",
    departure_airport_iata: "SFO", arrival_airport_iata: "LHR",
    planned_departure_at: null, planned_arrival_at: null, estimated_departure_at: null, estimated_arrival_at: null,
    departure_terminal: null, arrival_terminal: null, departure_gate: null, arrival_gate: null,
    flight_status: "unknown", flight_status_source: null, flight_status_observed_at: null, booking_ref: "ABC123", created_by: ANA, state: "planned", updated_at: null,
    ...over,
  };
}

/** Ana's trip with a connection at LHR whose two flights carry one leg, and her layover on it. */
function stage(opts: { flags?: Record<string, boolean>; failures?: Record<string, { message: string; code?: string }>; legId?: string | null } = {}) {
  const now = Date.now();
  const legId = opts.legId === undefined ? LEG : opts.legId;
  const flags = { airport_mode_enabled: true, layover_flight_connections_enabled: true, ...opts.flags };
  tables = {
    feature_flags: Object.entries(flags).map(([flag, enabled]) => ({ flag, enabled })),
    airport_profiles: [airportRow({ id: "ap-lhr", iata_code: "LHR", name: "London Heathrow", city: "London", country: "United Kingdom", country_code: "GB", timezone: "Europe/London", verified: true })],
    trips: [{ id: TRIP, owner_id: ANA, title: "Edinburgh", status: "active" }],
    trip_members: [
      { trip_id: TRIP, user_id: ANA, role: "owner", status: "accepted", permissions: null },
      { trip_id: TRIP, user_id: BOB, role: "member", status: "accepted", permissions: null },
    ],
    trip_transport_segments: [
      segmentRow(IN, { leg_id: legId, planned_departure_at: iso(now - 10 * H), planned_arrival_at: iso(now - H) }),
      segmentRow(OUT, { leg_id: legId, flight_number: "1442", departure_airport_iata: "LHR", arrival_airport_iata: "EDI", planned_departure_at: iso(now + 6 * H), planned_arrival_at: iso(now + 7.5 * H) }),
    ],
    trip_legs: [{ id: LEG, trip_id: TRIP, from_stage_id: STAGE_A, to_stage_id: STAGE_B, leg_type: "flight", starts_at: null, ends_at: null }],
    trip_stages: [
      { id: STAGE_A, trip_id: TRIP, stage_type: "city", city_id: "city-sf", place_id: null },
      { id: STAGE_B, trip_id: TRIP, stage_type: "lodging", city_id: null, place_id: "hotel" },
    ],
    canonical_locations: [{ id: "city-sf", kind: "city", name: "San Francisco", city: null }],
    places: [{ id: "hotel", name: "The Quiet Hotel", city: null }],
    layover_sessions: [{
      id: SESSION, user_id: ANA, airport_id: "ap-lhr", trip_id: TRIP, status: "active", state: "DETECTED",
      arrival_time: iso(now - H), departure_time: iso(now + 6 * H), boarding_time: null, layover_minutes: 420,
      flight_type: "international", manual_iata: "LHR", manual_city: "London",
      arrival_segment_id: IN, departure_segment_id: OUT, connection_type: "single_booking", detected_source: "trip_itinerary",
    }],
    layover_events: [], trip_plan_items: [],
  };
  const db = makeLayoverDb(tables, { users: { [TOKENS.ana]: ANA, [TOKENS.bob]: BOB }, failures: opts.failures ?? {} });
  touched = [];
  const from = db.from;
  db.from = (table: string) => { touched.push(table); return from(table); };
  _setTestClient(db, true);
}

function send(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: any; raw: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const payload = body === undefined ? "" : JSON.stringify(body);
    const req = http.request({
      hostname: url.hostname, port: Number(url.port), path: url.pathname, method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": Buffer.byteLength(payload) },
    }, (res) => {
      let raw = ""; res.setEncoding("utf8"); res.on("data", (c) => { raw += c; });
      res.on("end", () => { let parsed: any; try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = raw; } resolve({ status: res.statusCode ?? 0, body: parsed, raw }); });
    });
    req.on("error", reject); if (payload) req.write(payload); req.end();
  });
}

const CONNECTIONS = `/api/trips/${TRIP}/layover-connections`;
const JOURNEY = `/api/airport/sessions/${SESSION}/journey`;

describe("layoverOfNow: THE layover of a traveller who has several, for whoever asks without naming one", () => {
  type Window = readonly [from: number, to: number];
  /** "a" was started last, "b" before it. */
  const layovers = (windows: readonly Window[]) => windows.map(([from, to], i) => ({ id: "abc"[i]!, arrival_time: iso(T0 + from * H), departure_time: iso(T0 + to * H) }));
  const named = (at: number, ...windows: Window[]) => layoverOfNow(layovers(windows), T0 + at * H)?.id ?? null;

  it("the one under way, from the minute it begins to the minute its flight leaves; else the next; else the one started last", () => {
    const [london, singapore] = [[2, 8], [21, 27]] as const;
    const hours = [0, 2, 7.9, 8, 15, 21, 26.9, 27];
    assert.deepEqual(hours.map((at) => named(at, singapore, london)), ["b", "b", "b", "a", "a", "a", "a", "a"]);
    assert.deepEqual(hours.map((at) => named(at, london, singapore)), ["a", "a", "a", "b", "b", "b", "b", "a"], "the order they were started in changes nothing until both are over");
  });

  it("two at once: the one that began last, then the one that ends first; and two that begin together: the one that ends first", () => {
    assert.equal(named(5, [0, 10], [4, 9], [3, 6]), "b");
    assert.equal(named(5, [4, 9], [4, 6]), "b");
    assert.equal(named(1, [4, 9], [4, 6]), "b");
  });

  it("the only one is always the one, and none is none; one whose times cannot be read does not hide one that is under way", () => {
    assert.deepEqual([-5, 3, 50].map((at) => named(at, [2, 8])), ["a", "a", "a"]);
    assert.equal(named(3), null);
    const [unread, running] = [{ id: "x", arrival_time: "?", departure_time: "?" }, layovers([[2, 8]])[0]!];
    assert.deepEqual([layoverOfNow([unread, running], T0 + 3 * H)?.id, layoverOfNow([unread], T0 + 3 * H)?.id], ["a", "x"]);
  });

  it("Today never names another: every way to put three layovers into five hours, at every half hour", () => {
    const windows: Window[] = [0, 1, 2, 3, 4].flatMap((from) => [1, 2, 3, 4, 5].filter((to) => to > from).map((to) => [from, to] as const));
    let underWay = 0;
    for (const x of windows) for (const y of windows) for (const z of windows) {
      const rows = layovers([x, y, z]);
      const plan = rows.map((r) => ({ id: `line-${r.id}`, source_type: "layover_session", source_id: r.id, creator_id: ANA, status: "confirmed", starts_at: r.arrival_time, ends_at: r.departure_time }));
      for (let at = -0.5; at <= 5.5; at += 0.5) {
        const [today, own] = [currentLayover(plan, ANA, T0 + at * H), layoverOfNow(rows, T0 + at * H)!];
        const runs = Date.parse(own.arrival_time) <= T0 + at * H && T0 + at * H < Date.parse(own.departure_time);
        assert.equal(runs, today !== null);
        // Of two with the very same hours each side takes the first by the id it has.
        if (today) { underWay++; assert.deepEqual([own.arrival_time, own.departure_time], [today.starts_at, today.ends_at], JSON.stringify([x, y, z, at])); }
      }
    }
    assert.ok(underWay > 20_000, String(underWay));
  });
});

describe("the routes: a table that cannot be read is said, and a shut gate reads nothing", () => {
  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((r: any, _res: any, next: any) => { r.log = { error() {}, info() {}, warn() {}, debug() {} }; next(); });
    for (const r of [airportRouter, connectionsRouter, journeyRouter]) app.use("/api", r);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  after(() => { server?.close(); _setTestClient(null as any, false); });

  it("the staged trip answers whole: legs with their names, the placement, and the running layover", async () => {
    stage();
    const r = await send("GET", CONNECTIONS, TOKENS.ana);
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.degraded, false, r.raw);
    assert.deepEqual(r.body.legs, [{ id: LEG, legType: "flight", fromStageId: STAGE_A, toStageId: STAGE_B, fromLabel: "San Francisco", toLabel: "lodging", startsAt: null, endsAt: null }]);
    assert.ok(!r.raw.includes("The Quiet Hotel"), "the place somebody sleeps at is not a name for a stage");
    assert.equal(r.body.connections[0].placement.status, "within_leg");
    assert.equal(r.body.running.length, 1);
    assert.deepEqual([r.body.running[0].sessionId, r.body.running[0].handedOver, r.body.running[0].timezone, r.body.running[0].connectionKey], [SESSION, true, "Europe/London", `${IN}:${OUT}`]);
  });

  it("trip-side: unreadable legs do not take the connections down. They are named, and the placement is unknown", async () => {
    for (const table of ["trip_legs", "trip_stages"]) {
      stage({ failures: { [`${table}:select`]: { message: "boom" } } });
      const r = await send("GET", CONNECTIONS, TOKENS.ana);
      assert.equal(r.status, 200, `${table}: ${r.raw}`);
      assert.equal(r.body.connections.length, 1);
      assert.deepEqual(r.body.connections[0].placement, { status: "unknown", arrivalLeg: null, departureLeg: null, stageId: null });
      assert.equal(r.body.running[0].placement.status, "unknown");
      assert.deepEqual(r.body.legs, []);
      assert.equal(r.body.degraded, true);
      assert.deepEqual(r.body.degradedReasons, [`${table}_unreadable`]);
    }
  });

  it("trip-side: flights without a leg are placed no_leg even then, because there is none to read", async () => {
    stage({ failures: { "trip_legs:select": { message: "boom" } }, legId: null });
    const r = await send("GET", CONNECTIONS, TOKENS.ana);
    assert.equal(r.body.connections[0].placement.status, "no_leg");
    assert.deepEqual(r.body.degradedReasons, ["trip_legs_unreadable"], "the picker's list is still said to be unread");
  });

  it("trip-side: a stage is named by its city, a place by the city it is in, and what is no city by the kind of stage", async () => {
    stage();
    tables.places[0].city = "London";
    tables.canonical_locations[0].kind = "country"; // a stage hung on a country: its name is not a city's
    const [leg] = (await send("GET", CONNECTIONS, TOKENS.ana)).body.legs;
    assert.deepEqual([leg.fromLabel, leg.toLabel], ["city", "London"]);
  });

  it("trip-side: an unreadable city name leaves the kind of stage, and says so", async () => {
    for (const [table, labels] of [["canonical_locations", ["city", "lodging"]], ["places", ["San Francisco", "lodging"]]] as const) {
      stage({ failures: { [`${table}:select`]: { message: "boom" } } });
      const r = await send("GET", CONNECTIONS, TOKENS.ana);
      assert.equal(r.status, 200, r.raw);
      assert.deepEqual([r.body.legs[0].fromLabel, r.body.legs[0].toLabel], labels);
      assert.equal(r.body.connections[0].placement.status, "within_leg");
      assert.deepEqual(r.body.degradedReasons, ["leg_labels_unreadable"]);
    }
  });

  it("trip-side: unreadable layovers are a 503, never 'none is running'; an unreadable airport leaves its zone unknown", async () => {
    stage({ failures: { "layover_sessions:select": { message: "boom" } } });
    assert.equal((await send("GET", CONNECTIONS, TOKENS.ana)).status, 503);
    stage({ failures: { "airport_profiles:select": { message: "boom" } } });
    const r = await send("GET", CONNECTIONS, TOKENS.ana);
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual([r.body.running[0].iata, r.body.running[0].timezone], ["LHR", null]);
    assert.ok(r.body.degradedReasons.includes("airport_profiles_unreadable"));
  });

  it("a typed layover without a flight is asked for its history: only a removed flight counts, and one that cannot be read is unknown", async () => {
    const event = (metadata: unknown, minutesAgo = 0) => ({ id: "e", session_id: SESSION, user_id: ANA, event_type: "session_updated", metadata, created_at: iso(Date.now() - minutesAgo * 60_000) });
    const removed = { flightRemoved: { segmentId: IN, side: "arrival" } };
    for (const [what, events, failures, status] of [
      ["never linked", [event({}), event({ flightLink: {} })], undefined, "not_linked"],
      ["lost its flight", [event(removed), event({ flightLink: {} }, 5)], undefined, "flight_removed"],
      ["lost it, and was linked or moved since", [event(removed, 5), event({ flightLink: {} })], undefined, "not_linked"],
      ["unreadable", [], { "layover_events:select": { message: "boom" } }, "unknown"],
    ] as const) {
      stage({ failures });
      Object.assign(tables.layover_sessions[0], { arrival_segment_id: null, departure_segment_id: null, connection_type: null, detected_source: "manual" });
      tables.layover_events.push(...events);
      const [trip, own] = [await send("GET", CONNECTIONS, TOKENS.ana), await send("GET", JOURNEY, TOKENS.ana)];
      assert.deepEqual([trip.status, trip.body.running[0].placement.status, own.status, own.body.placement.status], [200, status, 200, status], `${what}: ${own.raw}`);
      assert.ok(own.body.candidates.length > 0, `${what}: and the flights it could be linked to are offered`);
    }
  });

  it("trip-side: a layover whose flight has gone is not running, though no sweep has ended its row yet", async () => {
    stage();
    tables.layover_sessions[0].departure_time = iso(Date.now() - 60_000);
    const r = await send("GET", CONNECTIONS, TOKENS.ana);
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(r.body.running, []);
    assert.equal(tables.layover_sessions[0].status, "active", "and reading it changed nothing");
  });

  it("layover-side: each unreadable table is a 503 with its reason, on the read and on the write, and nothing is written", async () => {
    for (const [table, reason] of [
      ["layover_sessions", "session_unreadable"], ["trips", "trip_unreadable"], ["trip_transport_segments", "flights_unreadable"],
      ["trip_legs", "legs_unreadable"], ["trip_stages", "legs_unreadable"],
    ] as const) {
      stage({ failures: { [`${table}:select`]: { message: "boom" } } });
      const before = JSON.stringify(tables.layover_sessions);
      const read = await send("GET", JOURNEY, TOKENS.ana);
      assert.deepEqual([read.status, read.body.reason, read.body.error, read.body.retryable], [503, reason, "degraded_unavailable", true], `${table}: ${read.raw}`);
      const write = await send("POST", JOURNEY, TOKENS.ana, { tripId: TRIP, arrivalSegmentId: IN, departureSegmentId: OUT });
      assert.deepEqual([write.status, write.body.reason], [503, reason], `${table}: ${write.raw}`);
      assert.equal(JSON.stringify(tables.layover_sessions), before, `${table}: nothing was written`);
    }
  });

  it("layover-side: a write the database refuses is a 503, and one that finds the pair taken is a 409", async () => {
    stage({ failures: { "layover_sessions:update": { message: "boom" } } });
    const broken = await send("POST", JOURNEY, TOKENS.ana, { tripId: TRIP, arrivalSegmentId: IN, departureSegmentId: OUT });
    assert.deepEqual([broken.status, broken.body.reason], [503, "write_failed"], broken.raw);
    stage({ failures: { "layover_sessions:update": { message: "duplicate key", code: "23505" } } });
    const taken = await send("POST", JOURNEY, TOKENS.ana, { tripId: TRIP, arrivalSegmentId: IN, departureSegmentId: OUT });
    assert.deepEqual([taken.status, taken.body.error, taken.body.reason], [409, "conflict", "pair_in_use"], taken.raw);
    stage({ failures: { "layover_sessions:update": { message: "violates foreign key", code: "23503" } } });
    const removed = await send("POST", JOURNEY, TOKENS.ana, { tripId: TRIP, arrivalSegmentId: IN, departureSegmentId: OUT });
    assert.deepEqual([removed.status, removed.body.reason], [404, "flight_not_in_trip"], removed.raw);
  });

  it("the way back: what cannot be read is said before anything is written, and a write the database refuses leaves the layover and its line in the plan", async () => {
    for (const [failure, reason] of [
      ["layover_sessions:select", "session_unreadable"], ["airport_profiles:select", "airport_unreadable"], ["trip_members:select", "flights_unreadable"],
      ["trip_transport_segments:select", "flights_unreadable"], ["layover_sessions:update", "write_failed"],
    ] as const) {
      stage({ failures: { [failure]: { message: "boom" } } });
      tables.trip_plan_items = [{ id: "line", trip_id: TRIP, creator_id: ANA, source_type: "layover_session", source_id: SESSION, status: "confirmed", removed_at: null }];
      const before = stored();
      const r = await send("DELETE", JOURNEY, TOKENS.ana);
      assert.deepEqual([r.status, r.body.error, r.body.reason, r.body.retryable], [503, "degraded_unavailable", reason, true], `${failure}: ${r.raw}`);
      assert.equal(stored(), before, failure);
    }
  });

  it("the body names a trip and at least one flight, by id, and nothing else", async () => {
    stage();
    const before = JSON.stringify(tables.layover_sessions);
    for (const body of [
      {}, { tripId: TRIP }, { tripId: TRIP, arrivalSegmentId: null, departureSegmentId: null }, { arrivalSegmentId: IN },
      { tripId: "x", arrivalSegmentId: IN }, { tripId: TRIP, arrivalSegmentId: "------------------------------------" },
      { tripId: TRIP, arrivalSegmentId: IN, status: "completed" },
    ]) {
      const r = await send("POST", JOURNEY, TOKENS.ana, body);
      assert.deepEqual([r.status, r.body.error], [400, "invalid_payload"], `${JSON.stringify(body)}: ${r.raw}`);
    }
    assert.equal((await send("GET", "/api/airport/sessions/not-an-id/journey", TOKENS.ana)).status, 400);
    assert.equal(JSON.stringify(tables.layover_sessions), before);
  });

  it("with either gate shut every route answers feature_disabled and reads no trip, no flight and no layover", async () => {
    for (const off of ["airport_mode_enabled", "layover_flight_connections_enabled"]) {
      stage({ flags: { [off]: false } });
      const before = stored();
      for (const [method, path, body] of [
        ["GET", CONNECTIONS, undefined], ["POST", CONNECTIONS, { arrivalSegmentId: IN, departureSegmentId: OUT }],
        ["GET", JOURNEY, undefined], ["POST", JOURNEY, { tripId: TRIP, arrivalSegmentId: IN }], ["DELETE", JOURNEY, undefined],
      ] as const) {
        touched = [];
        const r = await send(method, path, TOKENS.ana, body);
        assert.deepEqual([r.status, r.body.error], [404, "feature_disabled"], `${off} ${method} ${path}: ${r.raw}`);
        assert.deepEqual(touched.filter((t) => !["feature_flags", "profiles"].includes(t)), [], `${off} ${method} ${path}`);
      }
      assert.equal(stored(), before);
    }
  });

  it("a fellow traveller sees the trip's flights and legs, and nothing of Ana's layover", async () => {
    stage();
    const trip = await send("GET", CONNECTIONS, TOKENS.bob);
    assert.equal(trip.status, 200, trip.raw);
    assert.equal(trip.body.connections[0].arrivalSegment.designator, "BA286");
    assert.equal(trip.body.connections[0].arrivalSegment.bookingRef, null);
    assert.equal(trip.body.connections[0].session, null);
    assert.deepEqual(trip.body.running, []);
    assert.ok(!trip.raw.includes(SESSION) && !trip.raw.includes("ABC123"));
    assert.equal((await send("GET", JOURNEY, TOKENS.bob)).status, 404);
    const before = JSON.stringify(tables.layover_sessions);
    const write = await send("POST", JOURNEY, TOKENS.bob, { tripId: TRIP, arrivalSegmentId: IN });
    assert.deepEqual([write.status, write.body.error], [404, "not_found"], write.raw);
    assert.equal(JSON.stringify(tables.layover_sessions), before);
  });
});

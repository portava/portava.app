/**
 * A trip's flights and the layovers on them: the rules that need no database (census-trips TR425).
 * What they do to stored rows is src/test/db/layoverTripSync.db.test.ts.
 *
 * Run: node --import tsx/esm --test src/test/layoverTripSync.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  bestKnownArrival, bestKnownDeparture, editFlightPayload, overtakenObservation, rowToFlightSegment, TRANSPORT_SEGMENT_STATES,
  type FlightObservation, type FlightSegment,
} from "../domain/trips/services/TripFlightSegments.js";
import { mayChangeFlight } from "../domain/trips/policies/tripPolicy.js";
import { flightSegmentView } from "../server/trips/flightSegmentRoute.js";
import { flightChanges, eventsForChanges, lifecycleEventFor } from "../services/airport/LayoverFlightStatus.js";
import { backToFitting, newsFor, stillSo, wordsFor } from "../services/airport/LayoverFlightNotice.js";
import { assessMissedConnection } from "../services/airport/LayoverConnectionDetection.js";

const iso = (hhmm: string) => `2030-06-01T${hhmm}:00.000Z`;
/** SQ 638, Singapore 10:00 to Tokyo 17:00, as the database stores it. */
const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "f1", trip_id: "t1", mode: "flight", carrier_code: "SQ", flight_number: "638", departure_airport_iata: "SIN", arrival_airport_iata: "NRT",
  planned_departure_at: iso("10:00"), planned_arrival_at: iso("17:00"), estimated_departure_at: null, estimated_arrival_at: null,
  flight_status: "unknown", flight_status_source: null, flight_status_observed_at: null, state: "planned", updated_at: iso("06:00"),
  booking_ref: "PNR123", created_by: "ana", ...over,
});
const flight = (over: Record<string, unknown> = {}): FlightSegment => rowToFlightSegment(row(over));

describe("a flight cancelled in the trip is a cancelled flight", () => {
  it("the state wins over what was observed, and says who said so and when: a traveller, at the row's last write", () => {
    const f = flight({ state: "cancelled", flight_status: "scheduled", flight_status_source: "feed", flight_status_observed_at: iso("05:00") });
    assert.deepEqual([f.state, f.status, f.statusSource, f.statusObservedAt], ["cancelled", "cancelled", "traveller", iso("06:00")], "a feed never reported this cancellation");
  });

  it("a cancellation that was observed keeps its own source; every other state leaves the observed status alone", () => {
    const observed = flight({ state: "cancelled", flight_status: "cancelled", flight_status_source: "feed", flight_status_observed_at: iso("05:00") });
    assert.deepEqual([observed.status, observed.statusSource, observed.statusObservedAt], ["cancelled", "feed", iso("05:00")]);
    for (const state of TRANSPORT_SEGMENT_STATES.filter((s) => s !== "cancelled")) {
      const f = flight({ state, flight_status: "delayed", flight_status_source: "feed", flight_status_observed_at: iso("05:00") });
      assert.deepEqual([f.state, f.status, f.statusSource], [state, "delayed", "feed"]);
    }
  });

  it("a row read without the column, or with a state this code does not know, has no state and is not cancelled by it", () => {
    for (const state of [undefined, null, "teleported"]) {
      const f = flight({ state });
      assert.deepEqual([f.state, f.status], [null, "unknown"]);
    }
  });

  it("so the connection it was part of is missed, and the layover hears of it as it would from a feed", () => {
    const [before, after] = [flight(), flight({ state: "cancelled" })];
    const changes = flightChanges(before, after);
    assert.deepEqual(changes.status, { from: "unknown", to: "cancelled" });
    assert.deepEqual(eventsForChanges(after, changes).map((e) => e.eventType), ["flight.cancelled"]);
    assert.equal(lifecycleEventFor("departure", changes, { missedConnection: null, before: null, after: null }), "DEPARTURE_CANCELLED");
    const risk = assessMissedConnection({
      airport: { id: "sin", iataCode: "SIN", timezone: "Asia/Singapore", verified: true, domesticBufferMin: 60, internationalBufferMin: 120, immigrationExtraMin: 30, checkedBagsExtraMin: 15, trafficExtraMin: 20 } as any,
      arrivalTime: iso("04:00"), departureTime: bestKnownDeparture(after).at, boardingTime: null, flightType: "international", immigrationRequired: false, checkedBags: false,
      basis: { arrival: "scheduled", departure: "scheduled" }, arrivalStatus: "unknown", departureStatus: after.status,
    });
    assert.equal(risk.risk, "missed", JSON.stringify(risk));
  });
});

describe("a booking reference is for the person who entered it", () => {
  it("they see it; an owner, a crew-mate and a reader nobody named do not", () => {
    const f = flight();
    assert.equal(flightSegmentView(f, "ana").bookingRef, "PNR123");
    for (const viewer of ["bob", "", undefined as unknown as string]) assert.equal(flightSegmentView(f, viewer).bookingRef, null);
  });

  it("a flight whose author is unknown shows it to nobody, not even to a viewer who is unknown too", () => {
    const f = flight({ created_by: null });
    assert.equal(f.bookingRef, "PNR123");
    for (const viewer of ["ana", null as unknown as string, undefined as unknown as string]) assert.equal(flightSegmentView(f, viewer).bookingRef, null);
  });

  it("everything else about the flight is the crew's, with the basis of its times", () => {
    const { bookingRef, ...shared } = flightSegmentView(flight({ estimated_departure_at: iso("11:00") }), "bob");
    assert.equal(bookingRef, null);
    assert.deepEqual([shared.designator, shared.createdBy, shared.bestKnownDeparture, shared.bestKnownArrival], ["SQ638", "ana", { at: iso("11:00"), basis: "estimated" }, { at: iso("17:00"), basis: "scheduled" }]);
  });
});

describe("who may change a flight", () => {
  it("the person who entered it, the owner and a co-host; no other member", () => {
    const f = flight();
    for (const [user, role, may] of [["ana", "member", true], ["ana", "viewer", true], ["bob", "owner", true], ["bob", "co_host", true], ["bob", "member", false], ["bob", "viewer", false]] as const) {
      assert.equal(mayChangeFlight(f, user, role), may, `${user} as ${role}`);
    }
    assert.equal(mayChangeFlight({ createdBy: null }, "bob", "member"), false);
  });
});

describe("what is said to the others on a changed flight", () => {
  const leaving = { side: "departure", countsWith: iso("10:00") } as const, landing = { side: "arrival", countsWith: iso("17:00") } as const;
  const departs = (hhmm: string) => newsFor(flight({ estimated_departure_at: iso(hhmm) }), leaving);
  const lands = (hhmm: string) => newsFor(flight({ estimated_arrival_at: iso(hhmm) }), landing);

  it("an earlier departure always, a later one from five minutes on, another landing from ten: only the earlier departure is important", () => {
    assert.deepEqual(["09:59", "10:00", "10:04", "10:05"].map((t) => departs(t)?.important ?? null), [true, null, null, false]);
    assert.deepEqual(["16:50", "16:51", "17:09", "17:10"].map((t) => lands(t)?.important ?? null), [false, null, null, false]);
    assert.equal(newsFor(flight({ planned_arrival_at: null }), landing), null, "a flight that does not say when it lands contradicts nobody");
    assert.deepEqual(newsFor(flight({ state: "cancelled", estimated_departure_at: iso("08:00") }), leaving), { what: "cancelled", at: null, important: true });
  });

  it("where nobody knows the airport's clock no time is said, and a flight without a number is still told apart", () => {
    const earlier = departs("08:30")!;
    assert.deepEqual(wordsFor(flight(), leaving, earlier, "Asia/Singapore"), { title: "SQ638 now leaves at 16:30", body: "Your layover still counts with 18:00. Open it to use the new time." });
    assert.deepEqual(wordsFor(flight(), leaving, earlier, null), { title: "SQ638 now leaves at another time", body: "Your layover still counts with the old one. Open it to use the new time." });
    assert.equal(wordsFor({ designator: null }, leaving, earlier, null).title, "Your next flight now leaves at another time");
    const gone = { what: "removed", at: null, important: false } as const;
    assert.deepEqual(wordsFor({ designator: null }, landing, gone, null), { title: "The flight you arrive on was taken out of your trip", body: "Your layover still counts with it. Open it to check your plans." });
  });
});

describe("what is said when a flight fits a layover again", () => {
  const leaving = { side: "departure", countsWith: iso("10:00") } as const, landing = { side: "arrival", countsWith: iso("17:00") } as const;
  const back = (told: string | null, before = flight()) => backToFitting(before, flight(), leaving, told)?.what ?? null;
  it("only to somebody who last knew otherwise", () => {
    assert.deepEqual([back(null), back("fits"), back("cancelled"), back(iso("08:30"))], [null, null, "fits", "fits"]);
    assert.deepEqual(["09:59", "10:00", "10:04", "10:05"].map((t) => back(iso(t))), ["fits", null, null, "fits"], "an earlier departure was told from the first minute on; any other word that is off by less than counts still holds");
    assert.deepEqual(["16:50", "16:51", "17:09", "17:10"].map((t) => backToFitting(flight(), flight(), landing, iso(t))?.what ?? null), ["fits", null, null, "fits"]);
    for (const told of [null, "fits"]) assert.equal(back(told, flight({ state: "cancelled" })), "fits", "it was cancelled by a report of their own, of which nobody told them");
  });
  it("what was told once is no longer so when the flight was something else since", () => {
    const so = (told: string, over: Record<string, unknown> = {}) => stillSo(told, flight(over), leaving);
    assert.deepEqual([so("cancelled"), so("cancelled", { state: "cancelled" }), so(iso("10:00"), { state: "cancelled" })], [false, true, false]);
    assert.deepEqual(["09:55", "09:56", "10:04", "10:05"].map((t) => so(iso(t))), [false, true, true, false]);
    assert.deepEqual([so("fits"), so("fits", { estimated_departure_at: iso("09:00") })], [true, false]);
  });
  it("in words, also where nobody knows the airport's clock", () => {
    const news = backToFitting(flight(), flight(), leaving, "cancelled")!;
    assert.deepEqual(wordsFor(flight(), leaving, news, "Asia/Singapore"), { title: "SQ638 leaves at 18:00 after all", body: "Your layover counts with 18:00, so there is nothing to change." });
    assert.deepEqual(wordsFor(flight(), leaving, news, null), { title: "SQ638 leaves as planned after all", body: "Your layover counts with that, so there is nothing to change." });
  });
});

describe("what is said to somebody who is on the way back to the airport", () => {
  it("does not send them to take over a time that can no longer be taken over", () => {
    const layover = { side: "departure", countsWith: iso("10:00"), returning: true } as const;
    const news = newsFor(flight({ estimated_departure_at: iso("08:30") }), layover)!;
    assert.equal(wordsFor(flight(), layover, news, "Asia/Singapore").body, "Your layover still counts with 18:00. Open it to check your way back.");
  });
});

describe("a new booked time, and what was estimated before it", () => {
  /** The flight after the edit, once what was overtaken has been cleared. */
  const settled = (before: Record<string, unknown>, edit: Record<string, unknown>) => {
    const after = { ...before, ...edit };
    const o = overtakenObservation(rowToFlightSegment(row(before)), rowToFlightSegment(row(after)));
    const cleared = { ...after, ...("estimatedDepartureAt" in (o ?? {}) ? { estimated_departure_at: null } : {}), ...("estimatedArrivalAt" in (o ?? {}) ? { estimated_arrival_at: null } : {}), ...("status" in (o ?? {}) ? { flight_status: "unknown" } : {}) };
    return { o, flight: rowToFlightSegment(row(cleared)) };
  };
  const late = { estimated_departure_at: iso("11:00"), estimated_arrival_at: iso("18:00"), flight_status: "delayed" };

  const cases: Array<[string, Record<string, unknown>, Record<string, unknown>, FlightObservation | null, [string, string], [string, string]]> = [
    ["both times booked anew: both estimates go, and 'delayed' with them", late, { planned_departure_at: iso("14:00"), planned_arrival_at: iso("21:00") },
      { estimatedDepartureAt: null, estimatedArrivalAt: null, status: null }, [iso("14:00"), "scheduled"], [iso("21:00"), "scheduled"]],
    ["only the departure: the landing keeps its estimate, and is still late", late, { planned_departure_at: iso("12:00") },
      { estimatedDepartureAt: null }, [iso("12:00"), "scheduled"], [iso("18:00"), "estimated"]],
    ["only the landing: the departure keeps its delay", late, { planned_arrival_at: iso("17:30") },
      { estimatedArrivalAt: null }, [iso("11:00"), "estimated"], [iso("17:30"), "scheduled"]],
    ["the departure is booked past the estimated landing: that estimate cannot be true", { ...late, estimated_arrival_at: iso("16:00") }, { planned_departure_at: iso("16:30") },
      { estimatedDepartureAt: null, estimatedArrivalAt: null, status: null }, [iso("16:30"), "scheduled"], [iso("17:00"), "scheduled"]],
    ["nothing was estimated but it was called delayed: the new time is the answer", { flight_status: "delayed" }, { planned_departure_at: iso("12:00") },
      { status: null }, [iso("12:00"), "scheduled"], [iso("17:00"), "scheduled"]],
    ["it is boarding: that is no measurement against a schedule", { ...late, flight_status: "boarding" }, { planned_departure_at: iso("14:00"), planned_arrival_at: iso("21:00") },
      { estimatedDepartureAt: null, estimatedArrivalAt: null }, [iso("14:00"), "scheduled"], [iso("21:00"), "scheduled"]],
    ["the same instant, written another way, is no new time", late, { planned_departure_at: "2030-06-01T18:00:00+08:00", leg_id: "l1" },
      null, [iso("11:00"), "estimated"], [iso("18:00"), "estimated"]],
    ["nothing was ever observed", {}, { planned_departure_at: iso("12:00") },
      null, [iso("12:00"), "scheduled"], [iso("17:00"), "scheduled"]],
  ];
  for (const [name, before, edit, expected, departure, arrival] of cases) {
    it(name, () => {
      const { o, flight: f } = settled(before, edit);
      assert.deepEqual(o, expected);
      assert.deepEqual([bestKnownDeparture(f).at, bestKnownDeparture(f).basis], departure);
      assert.deepEqual([bestKnownArrival(f).at, bestKnownArrival(f).basis], arrival);
    });
  }

  it("the command carries what was asked and nothing else: a leg taken off is null, a time that was not sent is not there", () => {
    assert.deepEqual(editFlightPayload("f1", { legId: null }), { segment_id: "f1", patch: { leg_id: null } });
    assert.deepEqual(editFlightPayload("f1", { scheduledArrivalAt: iso("18:00") }), { segment_id: "f1", patch: { planned_arrival_at: iso("18:00") } });
  });
});

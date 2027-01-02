/**
 * "Arrived only": the crew learns that somebody arrived, after that person's OWN check-in and only while it
 * counts, and never where they are.
 *
 * Run: node --import tsx/esm --test src/test/tripCrewArrivedOnly.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict"; import http from "node:http"; import express from "express";
import { _setTestClient } from "../lib/http.js"; import { _setTestServiceClient } from "../lib/supabase.js"; import geofenceRouter from "../routes/geofence.js";
import { canSeePresence, ownArrivalCounts, type OwnArrival } from "../domain/trips/policies/tripPresencePolicy.js";
import { buildCrewCard, type RawMemberLocation } from "../domain/trips/services/tripCrewLocation.js";
import { getCrewMap } from "../domain/trips/services/TripCrewLocationService.js";
import { passiveAreaIsOver, tripDaysHaveBegun } from "../domain/trips/services/TripCrewSharingStanding.js";
import { crewStore, type CrewStore, type Query } from "./helpers/crewStore.js";

const TRIP = "trip-1", ELSEWHERE = "trip-2", ALICE = "alice", BOB = "bob", OWNER = "owner";
const NOW = Date.parse("2026-12-23T12:00:00.000Z"), MIN = 60_000, HOUR = 60 * MIN;
const at = (ms: number) => new Date(NOW + ms).toISOString();

const arrival = (over: Partial<OwnArrival> = {}): OwnArrival => ({ status: "arrived", checkedInAt: at(-HOUR), updatedAt: at(-HOUR), opensAt: null, ...over });

describe("which check-in counts", () => {
  const CASES: Array<[string, OwnArrival | null, boolean]> = [
    ["none", null, false],
    ["arrived an hour ago", arrival(), true],
    ["late", arrival({ status: "late" }), true],
    ["on the way", arrival({ status: "on_the_way" }), false],
    ["left again", arrival({ status: "left" }), false],
    ["marked arrived by the trip owner, no check-in", arrival({ checkedInAt: null }), false],
    ["marked arrived by the trip owner long after an own check-in", arrival({ checkedInAt: at(-3 * HOUR), updatedAt: at(-MIN) }), false],
    ["the two times of one write", arrival({ updatedAt: at(-HOUR + 12) }), true],
    ["exactly four hours ago", arrival({ checkedInAt: at(-4 * HOUR), updatedAt: at(-4 * HOUR) }), true],
    ["more than four hours ago", arrival({ checkedInAt: at(-4 * HOUR - 1), updatedAt: at(-4 * HOUR - 1) }), false],
    ["in the future", arrival({ checkedInAt: at(MIN), updatedAt: at(MIN) }), false],
    ["a time that cannot be read", arrival({ checkedInAt: "soon" }), false],
    ["a time of the last change that cannot be read", arrival({ updatedAt: null }), false],
    ["the check-in opens later than it was made", arrival({ opensAt: at(-MIN) }), false],
    ["the check-in was open", arrival({ opensAt: at(-2 * HOUR) }), true],
  ];
  for (const [name, evidence, counts] of CASES) it(`${name}: ${counts ? "yes" : "no"}`, () => assert.equal(ownArrivalCounts(evidence, NOW), counts));

  it("the decision cannot be asked without it: a caller that leaves the check-in out is refused", () => {
    const asked = { ghostModeEnabled: false, defaultVisibility: "arrived_only", liveShareExpiresAt: null, shareArrivalStatus: true };
    // @ts-expect-error ownArrival is required
    assert.equal(canSeePresence(asked, NOW).allowed, false);
    assert.deepEqual(canSeePresence({ ...asked, ownArrival: arrival() }, NOW), { allowed: true, via: "own_arrival" });
    assert.equal(canSeePresence({ ...asked, ownArrival: arrival(), shareArrivalStatus: false }, NOW).allowed, false);
  });
});

const POSITION = { city: "Cebu City", district: "IT Park", country: "PH", updatedAt: at(-MIN), lastKnownAt: at(-2 * MIN), source: "gps", accuracyMeters: 10, lat: 10.3157, lng: 123.8854 };
type Prefs = NonNullable<RawMemberLocation["prefs"]>;
const raw = (prefs: Partial<Prefs> = {}, over: Partial<RawMemberLocation> = {}): RawMemberLocation => ({
  userId: ALICE, name: "Alice", handle: "alice", avatarUrl: null, locationState: POSITION, hotelBlurEnabled: false,
  prefs: { defaultVisibility: "arrived_only", ghostModeEnabled: false, shareArrivalStatus: true, shareSafeReturnStatus: false, ...prefs },
  checkInStatus: null, hasSafeReturnActive: false, liveShare: null, ...over,
});
/** The card of somebody of whom there is no position at all. */
const NOTHING_KNOWN = { areaLabel: null, exactCoords: null, updatedAt: null, freshness: null, freshnessClass: "OFFLINE", observedAt: null, observedAtSource: null, source: null, confidence: "INSUFFICIENT" };
function saysNothingOfThePosition(card: object) {
  assert.deepEqual(Object.fromEntries(Object.keys(NOTHING_KNOWN).map((key) => [key, (card as any)[key]])), NOTHING_KNOWN);
}

describe("the card", () => {
  it("without a check-in it is the card of somebody who shares nothing, to the last field", () => {
    const card = buildCrewCard(raw(), NOW);
    assert.equal(card.statusLabel, "not_shared");
    saysNothingOfThePosition(card);
    assert.deepEqual(card, buildCrewCard(raw({ defaultVisibility: "hidden" }), NOW));
    assert.deepEqual(card, buildCrewCard(raw({}, { locationState: null }), NOW));
  });
  it("with an override of the trip owner it is the same card", () => {
    assert.deepEqual(buildCrewCard(raw({}, { checkInStatus: "arrived", ownArrival: arrival({ checkedInAt: null }) }), NOW), buildCrewCard(raw(), NOW));
  });
  it("after a check-in it says 'arrived' and nothing of the position", () => {
    const card = buildCrewCard(raw({}, { checkInStatus: "late", ownArrival: arrival({ status: "late" }) }), NOW);
    assert.deepEqual([card.statusLabel, card.planCheckInStatus, card.presenceReason], ["arrived", "arrived", null]);
    saysNothingOfThePosition(card);
  });
  it("with the arrival status switched off it says nothing at all", () => {
    assert.deepEqual(buildCrewCard(raw({ shareArrivalStatus: false }, { checkInStatus: "arrived", ownArrival: arrival() }), NOW), buildCrewCard(raw(), NOW));
  });
  it("a Safe Return that the person shares is named, without an area", () => {
    for (const ownArrival of [null, arrival({ checkedInAt: null }), arrival()]) {
      const card = buildCrewCard(raw({ shareSafeReturnStatus: true }, { hasSafeReturnActive: true, checkInStatus: "arrived", ownArrival }), NOW);
      assert.deepEqual([card.statusLabel, card.safeReturnActive, card.planCheckInStatus], ["safe_return_active", true, ownArrival?.checkedInAt ? "arrived" : null]);
      saysNothingOfThePosition(card);
    }
    assert.equal(buildCrewCard(raw({}, { hasSafeReturnActive: true }), NOW).statusLabel, "not_shared");
  });
  it("a live share shows its area as before, and no arrival that somebody else set", () => {
    const liveShare = { id: "s", visibilityLevel: "neighborhood" as const, expiresAt: at(HOUR) };
    const card = buildCrewCard(raw({}, { liveShare, checkInStatus: "arrived" }), NOW);
    assert.deepEqual([card.statusLabel, card.areaLabel, card.freshnessClass, card.planCheckInStatus], ["live_sharing_active", "IT Park, Cebu City", "LIVE", null]);
  });
  it("Ghost Mode wins over the arrival", () => {
    assert.equal(buildCrewCard(raw({ ghostModeEnabled: true }, { ownArrival: arrival() }), NOW).statusLabel, "location_hidden");
  });
});

// ── getCrewMap: what is read ─────────────────────────────────────────────────
const checkIn = (over: object = {}) => ({ user_id: ALICE, trip_id: TRIP, geofence_id: "point-1", status: "arrived", checked_in_at: at(-HOUR), updated_at: at(-HOUR), override_by: null, ...over });
function world(checkIns: any[], over: Record<string, any[]> = {}): CrewStore {
  return crewStore({
    trips: [{ id: TRIP, owner_id: OWNER, status: "active" }],
    trip_members: [ALICE, BOB].map((user_id) => ({ trip_id: TRIP, user_id, role: "member", status: "accepted" })),
    profiles: [ALICE, BOB, OWNER].map((id) => ({ id, username: id, account_status: "active" })),
    trip_crew_location_preferences: [{ trip_id: TRIP, user_id: ALICE, default_visibility: "arrived_only", share_arrival_status: true }],
    user_location_state: [{ user_id: ALICE, city: "Cebu City", district: "IT Park", country: "PH", updated_at: at(-MIN), last_known_at: at(-MIN), source: "gps", accuracy_meters: 10 }],
    plan_checkins: checkIns, plan_geofences: [{ id: "point-1", trip_id: TRIP, plan_item_id: null, check_in_window_start: null }],
    ...over,
  });
}
const cardOf = async (store: CrewStore) => (await getCrewMap(store.client, TRIP, BOB, NOW)).members.find((m) => m.userId === ALICE)!;

describe("the crew map", () => {
  const withItem = (over: object) => ({ plan_geofences: [{ id: "point-1", trip_id: TRIP, plan_item_id: "item-1", check_in_window_start: null }],
    trip_plan_items: [{ id: "item-1", trip_id: TRIP, starts_at: at(-HOUR), ends_at: at(HOUR), day_date: "2026-12-23", removed_at: null, status: "confirmed", ...over }] });
  const CASES: Array<[string, CrewStore, string]> = [
    ["no check-in", world([]), "not_shared"],
    ["the person's own check-in", world([checkIn()]), "arrived"],
    ["the trip owner's override without a check-in", world([checkIn({ checked_in_at: null, override_by: OWNER })]), "not_shared"],
    ["the override first, the person's own check-in after it", world([checkIn({ override_by: OWNER })]), "arrived"],
    ["an own check-in that an override brought back", world([checkIn({ checked_in_at: at(-3 * HOUR), updated_at: at(-MIN), override_by: OWNER })]), "not_shared"],
    ["a check-in of another trip", world([checkIn({ trip_id: ELSEWHERE, geofence_id: "point-2" })]), "not_shared"],
    ["a later check-in elsewhere", world([checkIn(), checkIn({ trip_id: ELSEWHERE, geofence_id: "point-2", checked_in_at: at(-MIN), updated_at: at(-MIN) })]), "not_shared"],
    ["an earlier check-in elsewhere", world([checkIn({ trip_id: ELSEWHERE, geofence_id: "point-2", checked_in_at: at(-2 * HOUR), updated_at: at(-2 * HOUR) }), checkIn()]), "arrived"],
    ["somebody else's check-in", world([checkIn({ user_id: BOB })]), "not_shared"],
    ["the plan item goes on", world([checkIn()], withItem({})), "arrived"],
    ["its written hours decide nothing: over an hour ago", world([checkIn()], withItem({ starts_at: at(-3 * HOUR), ends_at: at(-HOUR) })), "arrived"],
    ["its written hours decide nothing: they cannot be read", world([checkIn()], withItem({ starts_at: "soon", ends_at: "late", day_date: "2027-01-01" })), "arrived"],
    ["more than four hours, although the plan item goes on", world([checkIn({ checked_in_at: at(-4 * HOUR - 1), updated_at: at(-4 * HOUR - 1) })], withItem({ ends_at: at(9 * HOUR) })), "not_shared"],
    ["the check-in opens later than it was made", world([checkIn()], { plan_geofences: [{ id: "point-1", trip_id: TRIP, plan_item_id: null, check_in_window_start: at(24 * HOUR) }] }), "not_shared"],
    ["the plan item was removed", world([checkIn()], withItem({ removed_at: at(-MIN) })), "not_shared"],
    ["the plan item was given a new time", world([checkIn()], withItem({ status: "moved" })), "arrived"], ...["done", "cancelled", "skipped"].map((status): [string, CrewStore, string] => [`the plan item is ${status}`, world([checkIn()], withItem({ status })), "not_shared"]),
    ["the plan item is not there", world([checkIn()], { ...withItem({}), trip_plan_items: [] }), "not_shared"],
    ["the meeting point is not there", world([checkIn()], { plan_geofences: [] }), "not_shared"],
  ];
  for (const [name, store, label] of CASES) it(`${name}: ${label}`, async () => {
    const card = await cardOf(store);
    assert.equal(card.statusLabel, label);
    saysNothingOfThePosition(card);
  });

  it("a check-in that cannot be read shows nothing, whichever part is missing", async () => {
    for (const table of ["plan_checkins", "plan_geofences", "trip_plan_items"]) {
      const store = world([checkIn()], withItem({}));
      assert.equal((await cardOf(store)).statusLabel, "arrived");
      store.fails = (q: Query) => q.table === table;
      const card = await cardOf(store);
      assert.equal(card.statusLabel, "not_shared", table);
      saysNothingOfThePosition(card);
    }
  });
});

describe("two full days after the last day of the trip", () => {
  const TRIP_ROW = { id: TRIP, owner_id: OWNER, status: "active", start_date: "2026-12-10" };
  // NOW is noon in UTC on the 23rd. In Kiritimati (UTC+14) it is the 24th already, in Pago Pago (UTC-11) it is still 01:00 on the 23rd.
  const OVER: Array<[string, object, boolean]> = [
    ["no end date", { end_date: null, timezone: null }, false],
    ["the last day was the 21st, no zone", { end_date: "2026-12-21", timezone: null }, false],
    ["the last day was the 20th, no zone", { end_date: "2026-12-20", timezone: null }, true],
    ["the last day was the 21st, in Kiritimati", { end_date: "2026-12-21", timezone: "Pacific/Kiritimati" }, true],
    ["the last day was the 22nd, in Kiritimati", { end_date: "2026-12-22", timezone: "Pacific/Kiritimati" }, false],
    ["the last day was the 20th, in Pago Pago", { end_date: "2026-12-20", timezone: "Pacific/Pago_Pago" }, true],
    ["the last day was the 21st, in Pago Pago", { end_date: "2026-12-21", timezone: "Pacific/Pago_Pago" }, false],
    ["the last day was half a year ago", { end_date: "2026-06-05", timezone: "Asia/Manila" }, true],
  ];
  const old = (trip: object, prefs: object = {}, over: Record<string, any[]> = {}, checkIns: any[] = [checkIn()]) => world(checkIns, {
    trips: [{ ...TRIP_ROW, ...trip }],
    trip_crew_location_preferences: [{ trip_id: TRIP, user_id: ALICE, default_visibility: "neighborhood", share_arrival_status: true, share_safe_return_status: true, ...prefs }], ...over });
  const PAST = { end_date: "2026-12-20", timezone: null };

  for (const [name, trip, over] of OVER) it(`${name}: the area is ${over ? "not shown any more" : "shown as before"}`, async () => {
    const card = await cardOf(old(trip, {}, {}, []));
    if (over) { assert.equal(card.statusLabel, "not_shared"); saysNothingOfThePosition(card); }
    else assert.deepEqual([card.statusLabel, card.areaLabel], ["neighborhood", "IT Park, Cebu City"]);
    const arrivedOnly = await cardOf(old(trip, { default_visibility: "arrived_only" }));
    assert.deepEqual([arrivedOnly.statusLabel, arrivedOnly.planCheckInStatus], over ? ["not_shared", null] : ["arrived", "arrived"]);
  });

  it("the last instant that counts is the last of the second day", () => {
    const trip = { end_date: "2026-12-20", timezone: null }, turn = Date.parse("2026-12-23T00:00:00.000Z");
    assert.deepEqual([passiveAreaIsOver(trip, turn - 1), passiveAreaIsOver(trip, turn)], [false, true]);
    assert.deepEqual([passiveAreaIsOver({ ...trip, timezone: "Pacific/Pago_Pago" }, turn + 11 * HOUR - 1), passiveAreaIsOver({ ...trip, timezone: "Pacific/Pago_Pago" }, turn + 11 * HOUR)], [false, true]);
    assert.equal(passiveAreaIsOver({ ...trip, timezone: "Nowhere/Land" }, turn), true, "a zone that does not exist is counted as UTC");
    assert.equal(passiveAreaIsOver({ end_date: "soon" }, turn), true, "a date that cannot be read shows nothing");
  });

  it("an arrival is not shown any more either", async () => {
    const card = await cardOf(old(PAST));
    assert.deepEqual([card.statusLabel, card.planCheckInStatus], ["not_shared", null]);
    saysNothingOfThePosition(card);
  });

  it("a live share runs on, with its area", async () => {
    const share = { id: "s", trip_id: TRIP, user_id: ALICE, status: "active", visibility_level: "neighborhood", allowed_member_ids: [BOB], expires_at: at(HOUR), purpose: "live_session_sharing" };
    for (const default_visibility of ["hidden", "neighborhood", "arrived_only"]) {
      const card = await cardOf(old(PAST, { default_visibility }, { trip_crew_location_sessions: [share] }));
      assert.deepEqual([card.statusLabel, card.areaLabel, card.liveShareActive, card.planCheckInStatus], ["live_sharing_active", "IT Park, Cebu City", true, null], default_visibility);
    }
    assert.equal((await cardOf(old(PAST, {}, { trip_crew_location_sessions: [{ ...share, expires_at: at(-1) }] }))).statusLabel, "not_shared", "and not after its end");
  });

  it("a Safe Return that the person shares is not hidden by the date; one that they do not share shows nothing", async () => {
    const running = { safe_return_sessions: [{ user_id: ALICE, trip_id: TRIP, status: "active" }] };
    const card = await cardOf(old(PAST, {}, running));
    assert.deepEqual([card.statusLabel, card.areaLabel, card.safeReturnActive, card.planCheckInStatus], ["safe_return_active", "IT Park, Cebu City", true, null]);
    assert.equal((await cardOf(old(PAST, { default_visibility: "arrived_only" }, running))).statusLabel, "safe_return_active");
    const unshared = await cardOf(old(PAST, { share_safe_return_status: false }, running));
    assert.equal(unshared.statusLabel, "not_shared");
    saysNothingOfThePosition(unshared);
  });

  it("somebody who left or was removed and is only invited again shows nothing of what they chose before: they could not switch it off", async () => {
    const share = { id: "s", trip_id: TRIP, user_id: ALICE, status: "active", visibility_level: "neighborhood", allowed_member_ids: [BOB], expires_at: at(HOUR), purpose: "live_session_sharing" };
    const everything = { safe_return_sessions: [{ user_id: ALICE, status: "active" }], trip_crew_location_sessions: [share] };
    for (const default_visibility of ["neighborhood", "arrived_only"]) for (const seat of [{ role: "invited", status: "invited" }, { role: "member", status: "invited" }]) {
      const store = old({ end_date: null }, { default_visibility }, everything), alice = store.tables.trip_members!.find((row) => row.user_id === ALICE)!;
      assert.notEqual((await cardOf(store)).statusLabel, "not_shared", "control: as a member");
      Object.assign(alice, seat);
      const card = await cardOf(store);
      assert.deepEqual([card.statusLabel, card.safeReturnActive, card.liveShareActive, card.planCheckInStatus], ["not_shared", false, false, null], `${default_visibility}, ${seat.role}`);
      saysNothingOfThePosition(card);
      Object.assign(alice, { role: "member", status: "accepted" });
      assert.notEqual((await cardOf(store)).statusLabel, "not_shared", "and again as a member");
    }
  });
});

describe("'arrived' next to an area: only the person's own check-in says so, and only for four hours", () => {
  const shown = (default_visibility: string) => ({ trip_crew_location_preferences: [{ trip_id: TRIP, user_id: ALICE, default_visibility, share_arrival_status: true }] });
  const old = checkIn({ checked_in_at: at(-5 * HOUR), updated_at: at(-5 * HOUR) });
  for (const level of ["city_only", "neighborhood", "nearby"]) {
    it(`${level}: an hour after the check-in yes, after five hours no, and the area stays`, async () => {
      const fresh = await cardOf(world([checkIn()], shown(level))), later = await cardOf(world([old], shown(level)));
      assert.deepEqual([fresh.statusLabel, fresh.planCheckInStatus], ["arrived", "arrived"]);
      assert.notEqual(later.statusLabel, "arrived");
      assert.equal(later.planCheckInStatus, null);
      assert.ok(later.areaLabel);
      assert.equal(later.areaLabel, fresh.areaLabel);
    });
    it(`${level}: the trip owner's override without a check-in is no arrival`, async () => {
      for (const status of ["arrived", "late"]) {
        const card = await cardOf(world([checkIn({ status, checked_in_at: null, override_by: OWNER })], shown(level)));
        assert.notEqual(card.statusLabel, "arrived");
        assert.equal(card.planCheckInStatus, null);
      }
    });
  }
  it("in a live share and beside a Safe Return it is the same", () => {
    const liveShare = { id: "s", visibilityLevel: "neighborhood" as const, expiresAt: at(HOUR) };
    for (const over of [{ liveShare }, { hasSafeReturnActive: true }]) {
      const card = (ownArrival: OwnArrival | null) => buildCrewCard(raw({ defaultVisibility: "city_only", shareSafeReturnStatus: true }, { ...over, checkInStatus: "arrived", ownArrival }), NOW).planCheckInStatus;
      assert.deepEqual([card(arrival()), card(arrival({ checkedInAt: at(-5 * HOUR), updatedAt: at(-5 * HOUR) })), card(arrival({ checkedInAt: null })), card(null)], ["arrived", null, null, null]);
    }
  });
  it("what says no arrival is shown as it is stored", async () => {
    assert.equal((await cardOf(world([checkIn({ status: "on_the_way", checked_in_at: null })], shown("city_only")))).planCheckInStatus, "on_the_way");
  });
  it("a check-in whose point or plan cannot be read is not shown, and the map says that check-ins are missing", async () => {
    for (const table of ["plan_checkins", "plan_geofences"]) {
      const store = world([checkIn()], shown("city_only"));
      assert.ok(!(await getCrewMap(store.client, TRIP, BOB, NOW)).checkInsUnreadable);
      store.fails = (q: Query) => q.table === table;
      const map = await getCrewMap(store.client, TRIP, BOB, NOW);
      assert.equal(map.checkInsUnreadable, true, table);
      assert.equal(map.members.find((m) => m.userId === ALICE)!.planCheckInStatus, null);
    }
  });
});

describe("a Safe Return belongs to its own trip", () => {
  const dayFrom = (days: number) => new Date(NOW + days * 86_400_000).toISOString().slice(0, 10);
  const shown = { trip_crew_location_preferences: [{ trip_id: TRIP, user_id: ALICE, default_visibility: "neighborhood", share_arrival_status: true, share_safe_return_status: true }] };
  const on = async (trip_id: string | null, end_date: string | null, start_date: string | null = "2026-06-01", timezone: string | null = "UTC") => {
    const store = world([], { ...shown, safe_return_sessions: [{ user_id: ALICE, trip_id, status: "active" }], trips: [{ id: TRIP, owner_id: OWNER, status: "active", start_date, end_date, timezone }] });
    const card = await cardOf(store);
    return [card.safeReturnActive, card.statusLabel, card.areaLabel];
  };
  const LONG_AGO = "2026-06-10", AREA = "IT Park, Cebu City";
  it("half a year after the trip only one of this trip is shown", async () => {
    assert.deepEqual(await on(TRIP, LONG_AGO), [true, "safe_return_active", AREA]);
    assert.deepEqual(await on("another-trip", LONG_AGO), [false, "not_shared", null]);
    assert.deepEqual(await on(null, LONG_AGO), [false, "not_shared", null]);
  });
  it("on the days of the trip one without a trip is shown too, and one of another trip is not", async () => {
    assert.deepEqual(await on(TRIP, null), [true, "safe_return_active", AREA]);
    assert.deepEqual(await on(null, null), [true, "safe_return_active", AREA]);
    assert.deepEqual(await on("another-trip", null), [false, "neighborhood", AREA]);
  });
  it("one without a trip is nobody's business before the trip begins; one of this trip is shown", async () => {
    const WITHOUT = [false, "neighborhood", AREA], SHOWN = [true, "safe_return_active", AREA];
    for (const [name, first, zone, expected] of [
      ["in two months", dayFrom(60), "UTC", WITHOUT],
      ["the day after tomorrow", dayFrom(2), "UTC", WITHOUT],
      ["tomorrow", dayFrom(1), "UTC", SHOWN],
      ["today", dayFrom(0), "UTC", SHOWN],
      ["the day after tomorrow, without a zone", dayFrom(2), null, WITHOUT],
      ["tomorrow, without a zone", dayFrom(1), null, SHOWN],
      ["no first day", null, "UTC", WITHOUT],
      ["a first day that cannot be read", "soon", "UTC", WITHOUT],
    ] as const) {
      assert.deepEqual(await on(null, dayFrom(90), first, zone), expected, name);
      assert.deepEqual(await on(TRIP, dayFrom(90), first, zone), SHOWN, `${name}: of this trip`);
    }
  });
  it("the map asks the database for both ends of the trip", async () => {
    const store = world([], shown), from = store.client.from, asked: string[] = [];
    store.client.from = (table: string) => { const b = from(table), select = b.select; b.select = (columns: string, ...rest: any[]) => { if (table === "trips") asked.push(columns); return select(columns, ...rest); }; return b; };
    await cardOf(store);
    assert.ok(asked.some((columns) => ["start_date", "end_date", "timezone"].every((c) => columns.split(", ").includes(c))), asked.join(" | "));
  });
  it("the first day is counted in the trip's zone", () => {
    const trip = { start_date: "2026-08-10" }, dayBefore = Date.parse("2026-08-09T00:00:00Z"), H = 3_600_000;
    for (const [timezone, turn] of [[null, dayBefore], ["Nowhere/Land", dayBefore], ["Pacific/Kiritimati", dayBefore - 14 * H], ["Pacific/Pago_Pago", dayBefore + 11 * H]] as const) {
      assert.deepEqual([tripDaysHaveBegun({ ...trip, timezone }, turn - 1), tripDaysHaveBegun({ ...trip, timezone }, turn)], [false, true], String(timezone));
    }
    assert.equal(tripDaysHaveBegun(null, dayBefore), false);
  });
});

describe("somebody who is only invited", () => {
  for (const default_visibility of ["arrived_only", "neighborhood"]) it(`learns of no arrival and no Safe Return (${default_visibility})`, async () => {
    const rows = { trip_crew_location_preferences: [{ trip_id: TRIP, user_id: ALICE, default_visibility, share_arrival_status: true, share_safe_return_status: true }] };
    const invited = (store: CrewStore) => { Object.assign(store.tables.trip_members!.find((row) => row.user_id === BOB)!, { role: "invited", status: "invited" }); return store; };
    for (const over of [rows, { ...rows, safe_return_sessions: [{ user_id: ALICE, trip_id: TRIP, status: "active" }] }]) {
      const said = (card: any) => [card.statusLabel, card.planCheckInStatus, card.safeReturnActive];
      const nothing = ["location_hidden", null, false];
      assert.notDeepEqual(said(await cardOf(world([checkIn()], over))), said(await cardOf(world([], rows))), "control: a member is told");
      assert.deepEqual(said(await cardOf(invited(world([checkIn()], over)))), nothing);
    }
    const unread = invited(world([checkIn()], rows)); unread.fails = (q) => q.table === "plan_checkins";
    assert.equal((await getCrewMap(unread.client, TRIP, BOB, NOW)).checkInsUnreadable, false, "and not of one that could not be read");
  });
  it("sees who is coming, and of nobody where they are, until they accept", async () => {
    const share = { id: "s", trip_id: TRIP, user_id: ALICE, status: "active", visibility_level: "neighborhood", allowed_member_ids: [BOB], expires_at: at(HOUR), purpose: "live_session_sharing" };
    for (const default_visibility of ["city_only", "neighborhood", "nearby", "arrived_only", "hidden"]) for (const ghost_mode_enabled of [false, true]) {
      const rows = { trip_crew_location_preferences: [{ trip_id: TRIP, user_id: ALICE, default_visibility, ghost_mode_enabled, share_arrival_status: true, share_safe_return_status: true }], trip_crew_location_sessions: [share] };
      for (const seat of [{ role: "invited", status: "invited" }, { role: "member", status: "invited" }]) {
        const store = world([checkIn()], rows), bob = store.tables.trip_members!.find((row) => row.user_id === BOB)!;
        if (!ghost_mode_enabled) assert.equal((await cardOf(store)).areaLabel, "IT Park, Cebu City", "control: a member sees the share");
        Object.assign(bob, seat);
        const card = await cardOf(store);
        // The same card whatever this person chose, so that it says nothing about them; and not "Not sharing", which would.
        assert.deepEqual([card.statusLabel, card.liveShareActive, card.liveShareExpiresAt, card.safeReturnActive, card.planCheckInStatus, card.ghostMode],
          ["location_hidden", false, null, false, null, false], `${default_visibility}, ghost ${ghost_mode_enabled}, ${seat.role}`);
        saysNothingOfThePosition(card);
        assert.equal(card.userId, ALICE, "but who is coming is told");
        Object.assign(bob, { role: "member", status: "accepted" });
        if (!ghost_mode_enabled) assert.equal((await cardOf(store)).areaLabel, "IT Park, Cebu City", "and once they have accepted, they see it");
      }
    }
  });
  it("a Safe Return does not bring the area back for them after the trip", async () => {
    const store = world([], { trip_crew_location_preferences: [{ trip_id: TRIP, user_id: ALICE, default_visibility: "neighborhood", share_safe_return_status: true }],
      safe_return_sessions: [{ user_id: ALICE, trip_id: TRIP, status: "active" }], trips: [{ id: TRIP, owner_id: OWNER, status: "active", end_date: "2026-06-10", timezone: "UTC" }] });
    assert.equal((await cardOf(store)).areaLabel, "IT Park, Cebu City", "control: a member sees it");
    Object.assign(store.tables.trip_members!.find((row) => row.user_id === BOB)!, { role: "invited", status: "invited" });
    saysNothingOfThePosition(await cardOf(store));
  });
});

describe("the owner moves the meeting point", () => {
  let server: http.Server, base = "";
  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
    app.use("/api", geofenceRouter);
    await new Promise<void>((ok) => { server = app.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${(server.address() as any).port}/api`; ok(); }); });
  });
  after(() => new Promise<void>((ok) => server.close(() => ok())));
  const POINT = { id: "point-1", trip_id: TRIP, plan_item_id: null, check_in_window_start: null, lat: 10.33, lng: 123.9, check_in_radius_m: 150 };
  const before2 = [checkIn(), checkIn({ user_id: OWNER, status: "late" }), checkIn({ user_id: "carol", status: "excused" })];
  const lunch = (over: Record<string, any[]> = {}) => { const store = world(before2.map((row) => ({ ...row })), { plan_geofences: [{ ...POINT }], feature_flags: [{ flag: "plan_geofence_enabled", enabled: true }], geofence_admin_settings: [], ...over });
    store.client.auth.getUser = async () => ({ data: { user: { id: OWNER } }, error: null }); return store; };
  const save = async (store: CrewStore, body: object) => {
    _setTestClient(store.client, true); _setTestServiceClient(store.client);
    const res = await fetch(`${base}/trips/${TRIP}/geofence`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer owner" }, body: JSON.stringify({ lat: POINT.lat, lng: POINT.lng, checkInRadiusM: 150, ...body }) });
    return { status: res.status, body: await res.json() as any };
  };
  const FAR = { lat: POINT.lat + 0.045 }, points = (store: CrewStore) => store.tables.plan_checkins!.map((row) => row.geofence_id); // about five kilometers

  it("whoever had arrived at the old place has not arrived at the new one; it stays on record that they were on the trip", async () => {
    const store = lunch();
    assert.equal((await cardOf(store)).statusLabel, "arrived", "control");
    assert.equal((await save(store, FAR)).status, 201);
    assert.equal(store.tables.plan_geofences![0]!.lat, FAR.lat);
    assert.deepEqual([(await cardOf(store)).statusLabel, (await cardOf(store)).planCheckInStatus], ["not_shared", null]);
    assert.deepEqual(points(store), [null, null, "point-1"], "what the owner has noted for somebody stays");
    assert.deepEqual(store.tables.plan_checkins!.map((row) => [row.trip_id, row.status, row.checked_in_at, row.updated_at]), before2.map((row) => [row.trip_id, row.status, row.checked_in_at, row.updated_at]));
    store.tables.plan_checkins!.push(checkIn({ checked_in_at: at(-MIN), updated_at: at(-MIN) }));
    assert.equal((await cardOf(store)).statusLabel, "arrived", "a check-in at the new place counts");
  });
  it("another name, another opening time or a pin that is put right leaves the arrivals", async () => {
    for (const body of [{ locationName: "Lunch" }, { checkInWindowStart: at(-2 * HOUR) }, { lat: POINT.lat + 0.0009 }]) { // the last one is a hundred meters
      const store = lunch();
      assert.equal((await save(store, body)).status, 201);
      assert.deepEqual([points(store), (await cardOf(store)).statusLabel], [["point-1", "point-1", "point-1"], "arrived"], JSON.stringify(body));
    }
    const wide = lunch({ plan_geofences: [{ ...POINT, check_in_radius_m: 5000 }] });
    await save(wide, { lat: POINT.lat + 0.0027 }); // three hundred meters, and the new circle is small again
    assert.deepEqual(points(wide), [null, null, "point-1"]);
  });
  it("a save without a place, and the 0, 0 of older apps, leave the place and the arrivals", async () => {
    for (const none of [{ lat: undefined, lng: undefined }, { lat: 0, lng: 0 }]) {
      const store = lunch();
      assert.equal((await save(store, { ...none, checkInRadiusM: 250 })).status, 201);
      const [kept] = store.tables.plan_geofences!;
      assert.deepEqual([kept!.lat, kept!.lng, kept!.check_in_radius_m, points(store)], [POINT.lat, POINT.lng, 250, ["point-1", "point-1", "point-1"]]);
    }
    for (const over of [{ plan_geofences: [] }, { plan_geofences: [{ ...POINT, lat: 0, lng: 0 }] }]) {
      const { status, body } = await save(lunch(over), { lat: undefined, lng: undefined });
      assert.deepEqual([status, body.message], [400, "Choose the meeting place first."]);
    }
  });
  it("the host sees the name of their own place before it is revealed, and hears when the place itself is lost", async () => {
    const mine = async (over: object) => { const store = lunch({ plan_geofences: [{ ...POINT, exact_visibility: "exact_private_host_reveal", host_revealed: false, location_name: "Noodle bar", ...over }] });
      _setTestClient(store.client, true); _setTestServiceClient(store.client);
      return (await (await fetch(`${base}/trips/${TRIP}/geofence`, { headers: { authorization: "Bearer owner" } })).json() as any).geofence; };
    const whole = await mine({});
    assert.deepEqual([whole.locationName, whole.locationLabel, whole.exactLocationRevealed, whole.placeMissing], ["Noodle bar", "Noodle bar", false, undefined]);
    assert.equal((await mine({ lat: 0, lng: 0 })).placeMissing, true);
  });
  it("when the arrivals cannot be taken off it, the point stays where it is", async () => {
    const store = lunch(); store.fails = (q) => q.table === "plan_checkins" && q.op === "update";
    const { status, body } = await save(store, FAR);
    assert.deepEqual([status, body.error, store.tables.plan_geofences![0]!.lat], [503, "degraded_unavailable", POINT.lat]);
    store.fails = () => false;
    assert.equal((await save(store, FAR)).status, 201);
    assert.deepEqual(points(store), [null, null, "point-1"], "the next try does all of it");
  });
  it("a check-in at the old place that comes in while the point is being moved does not count either", async () => {
    const store = lunch({ plan_checkins: [] });
    store.before = (q) => { if (q.table === "plan_geofences" && q.op === "update") store.tables.plan_checkins!.push(checkIn({ checked_in_at: at(-1000), updated_at: at(-1000) })); };
    assert.equal((await save(store, FAR)).status, 201);
    assert.deepEqual(points(store), [null]);
  });
  it("the first point of a trip and one without a place ask for nothing", async () => {
    for (const plan_geofences of [[], [{ ...POINT, lat: null, lng: null }]]) {
      const store = lunch({ plan_geofences }); store.fails = (q) => q.table === "plan_checkins";
      assert.equal((await save(store, FAR)).status, 201);
    }
  });
});

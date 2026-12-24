/**
 * Trips spec §17.1 / §3.2 — `buildTripHealthProjection`, the reads that feed
 * health and phase, their refusals, and (below) the §19.2-style read and the
 * timeline's derived AT_RISK plans. census-trips TR38–TR45, TR314, TR317,
 * TR396.
 */
import { canonicalPlaceFixture } from "./helpers/canonicalPlaceFixture.js";
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { buildTripHealthProjection } from "../domain/trips/projections/TripHealthProjection.js";
import { _resetTripMetrics } from "../domain/trips/services/tripMetrics.js";
import { DRIVE_METRES_PER_SECOND, DRIVE_WAIT_SECONDS, WALK_MAX_METRES } from "../domain/trips/contracts/TravelTimeProvider.js";

const OWNER_ID  = "11111111-1111-1111-1111-111111111111";
const MEMBER_ID = "22222222-2222-2222-2222-222222222222";
const TRIP_ID   = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const PLACE_A   = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb1";
const PLACE_B   = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb2";
const EARTH_RADIUS_M = 6_371_008.8;
const northOf = (lat: number, lng: number, metres: number) => ({ lat: lat + (metres / EARTH_RADIUS_M) * (180 / Math.PI), lng });
const ORIGIN = { lat: 48.8566, lng: 2.3522 };
const DEST = northOf(ORIGIN.lat, ORIGIN.lng, WALK_MAX_METRES * 5);
const TRAVEL_MIN = Math.ceil((WALK_MAX_METRES * 5 / DRIVE_METRES_PER_SECOND + DRIVE_WAIT_SECONDS) / 60);

type Row = Record<string, any>;
export function makeClient(tables: Record<string, Row[]>, errorOn: string[] = []) {
  return {
    auth: { getUser: async (token: string) => token === "owner-token" ? { data: { user: { id: OWNER_ID } }, error: null } : token === "member-token" ? { data: { user: { id: MEMBER_ID } }, error: null } : token === "other-token" ? { data: { user: { id: "33333333-3333-3333-3333-333333333333" } }, error: null } : { data: { user: null }, error: { message: "invalid" } } },
    from(table: string) {
      if (errorOn.includes(table)) {
        const f: any = { select: () => f, eq: () => f, in: () => f, is: () => f, or: () => f, gt: () => f, order: () => f, limit: () => f,
          maybeSingle: async () => ({ data: null, error: { message: `${table} unavailable` } }),
          then: (onF: any, onR: any) => Promise.resolve({ data: null, error: { message: `${table} unavailable` } }).then(onF, onR) };
        return f;
      }
      if (table === "places") return canonicalPlaceFixture(tables.places ?? []);
      const filters: Array<(r: Row) => boolean> = []; let single = false;
      const settle = () => { const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r))); return { data: single ? rows[0] ?? null : rows, error: null }; };
      const chain: any = {
        select: () => chain,
        eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return chain; },
        in: (c: string, v: any[]) => { filters.push((r) => v.includes(r[c])); return chain; },
        is: (c: string, v: any) => { filters.push((r) => (r[c] ?? null) === v); return chain; },
        or: () => chain, gt: () => chain, order: () => chain, limit: () => chain,
        maybeSingle: async () => { single = true; return settle(); },
        then: (onF: any, onR: any) => Promise.resolve(settle()).then(onF, onR),
      };
      return chain;
    },
  };
}

const T = (hhmm: string, day = "13") => `2026-09-${day}T${hhmm}:00.000Z`;
const NOW = new Date(T("12:00"));
const commitment = (id: string, o: Row = {}) => ({ id, trip_id: TRIP_ID, type: "event", starts_at: null, required_arrival_at: null, place_id: null, lateness_tolerance: null, prep_duration: null, flexibility: "flexible", ...o });
export const base = (): Record<string, Row[]> => ({
  trips: [{ id: TRIP_ID, owner_id: OWNER_ID, version: 9, title: "Paris", destination_city: "Paris", start_date: "2026-09-12", end_date: "2026-09-15", status: "active", timezone: "Europe/Paris" }],
  trip_members: [{ trip_id: TRIP_ID, user_id: OWNER_ID, role: "owner", status: "accepted" }, { trip_id: TRIP_ID, user_id: MEMBER_ID, role: "member", status: "accepted" }],
  trip_commitments: [commitment("A", { starts_at: T("10:00"), place_id: PLACE_A }), commitment("B", { required_arrival_at: T("16:00"), place_id: PLACE_B })],
  places: [{ id: PLACE_A, latitude: ORIGIN.lat, longitude: ORIGIN.lng }, { id: PLACE_B, latitude: DEST.lat, longitude: DEST.lng }],
  trip_risks: [], safe_return_sessions: [], trip_crew_location_preferences: [], trip_plan_items: [], meetups: [],
  feature_flags: [{ flag: "trip_operational_projections_enabled", enabled: true }],
});

beforeEach(() => _resetTripMetrics());

/**
 * tripStatus must come from the INJECTED clock, not the real one.
 *
 * The bug these pin: `computeTripStatus` called `todayInTimezone(timezone)`
 * without threading `now` through, so it read `new Date()`. Every other
 * derivation in this projection uses the injected instant, so the response
 * could carry a phase computed at one time beside a status computed at
 * another.
 *
 * It hid because the fixture above only disagrees with the real clock for part
 * of the day: its trip ends 2026-09-15 and its timezone is Europe/Paris, so the
 * suite passed until 22:09 UTC on 2026-09-15 — the moment Paris rolled over to
 * the 16th — and failed from then on.
 *
 * These two cases do not have that property. One sits far in the past and one
 * far in the future, so whatever day the suite is run, the real clock
 * contradicts at least one of them: drop the `now` argument again and a
 * concrete one of these goes red immediately, not eventually.
 */
describe("tripStatus is read from the injected clock, at any wall-clock time", () => {
  const statusFor = async (start: string, end: string, now: string) => {
    const tables = base();
    tables.trips = [{ ...tables.trips[0], start_date: start, end_date: end }];
    tables.trip_commitments = [];
    const r = await buildTripHealthProjection(
      makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: new Date(now) },
    );
    assert.ok(r.ok, JSON.stringify(r));
    return r.projection.tripStatus;
  };

  it("a window long past by the real clock is ACTIVE when now is inside it", async () => {
    // Real clock says "completed" forever. Only the injected clock says active.
    assert.equal(
      await statusFor("2020-01-01", "2020-01-31", "2020-01-15T12:00:00.000Z"),
      "active",
    );
  });

  it("a window far in the future by the real clock is ACTIVE when now is inside it", async () => {
    // Real clock says "upcoming" for decades. Only the injected clock says active.
    assert.equal(
      await statusFor("2099-01-01", "2099-01-31", "2099-01-15T12:00:00.000Z"),
      "active",
    );
  });

  it("still reports completed when the injected clock is past the window", async () => {
    // The fix must not simply pin "active" — the comparison still has to happen.
    assert.equal(
      await statusFor("2020-01-01", "2020-01-31", "2020-03-01T12:00:00.000Z"),
      "completed",
    );
  });

  it("still reports upcoming when the injected clock is before the window", async () => {
    assert.equal(
      await statusFor("2099-01-01", "2099-01-31", "2098-12-01T12:00:00.000Z"),
      "upcoming",
    );
  });
});

describe("buildTripHealthProjection — health and phase from the same reads", () => {
  it("HEALTHY and FREE_TIME inside the window, under the envelope, with counts of what was looked at", async () => {
    const r = await buildTripHealthProjection(makeClient(base()) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, JSON.stringify(r));
    const p = r.projection;
    assert.equal(p.projectionSchemaVersion, 1); assert.equal(p.sourceTripVersion, 9); assert.equal(p.freshness, "live");
    assert.equal(p.health, "HEALTHY"); assert.deepEqual(p.reasons, []); assert.deepEqual([...p.surfacePriority], []);
    assert.equal(p.phase.phase, "FREE_TIME"); assert.equal(p.phase.evidence.windowId, "fw:A:B");
    assert.equal(p.tripStatus, "active");
    assert.deepEqual(p.counted, { conflicts: 0, openRisks: 0, activeDisruptions: 0, needsHelp: 0, hops: { infeasible: 0, unknown: 0 } });
    assert.equal(p.derivedFrom.freedomSourceTripVersion, 9);
  });
  it("tripStatus follows the INJECTED clock, in both directions — not the wall clock", async () => {
    // The case above asserts "active" from a `now` inside the trip's window, and
    // it passed for three days for the wrong reason: `computeTripStatus` took no
    // `now`, read the real date, and happened to agree. It went red in 17 places
    // at midnight Europe/Paris on 2026-09-15 — see
    // `src/test/tripStatusInjectedClock.test.ts` for the full account.
    //
    // ONE DIRECTION IS NOT A PIN. Threading the clock has to be shown to change
    // the answer, or a hardcoded "active" would satisfy the assertion above.
    const after = await buildTripHealthProjection(
      makeClient(base()) as any, TRIP_ID, OWNER_ID,
      { now: new Date("2026-09-20T12:00:00.000Z") },
    );
    assert.ok(after.ok, JSON.stringify(after));
    assert.equal(after.projection.tripStatus, "completed");

    const before = await buildTripHealthProjection(
      makeClient(base()) as any, TRIP_ID, OWNER_ID,
      { now: new Date("2026-09-01T12:00:00.000Z") },
    );
    assert.ok(before.ok, JSON.stringify(before));
    assert.equal(before.projection.tripStatus, "upcoming");
  });
  it("a conflict makes it AT_RISK with the priority order; a NEEDS_HELP member makes it DISRUPTED and the phase DISRUPTED", async () => {
    const tables = base();
    tables.trip_commitments = [commitment("A", { starts_at: T("10:00"), place_id: PLACE_A }), commitment("B", { required_arrival_at: T("10:05"), place_id: PLACE_B })];
    let r = await buildTripHealthProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok);
    assert.equal(r.projection.health, "AT_RISK");
    assert.deepEqual(r.projection.reasons.map((x) => x.code).sort(), ["FEASIBILITY_INFEASIBLE", "TRIP_TEMPORAL_CONFLICT"]);
    assert.equal(r.projection.counted.hops.infeasible, 1);
    assert.deepEqual([...r.projection.surfacePriority], ["logistics", "affected_commitments", "recovery"]);
    assert.notEqual(r.projection.phase.phase, "DISRUPTED", "AT_RISK is not DISRUPTED");

    tables.safe_return_sessions = [{ id: "s1", user_id: MEMBER_ID, trip_id: TRIP_ID, status: "active", escalation_level: 2, timer_start_at: T("11:00"), timer_end_at: T("13:00"), notify_trip_crew_enabled: true, closed_at: null, updated_at: T("11:00") }];
    r = await buildTripHealthProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok);
    assert.equal(r.projection.health, "DISRUPTED");
    assert.equal(r.projection.reasons[0]!.code, "SAFETY_NEEDS_HELP");
    assert.deepEqual(r.projection.reasons[0]!.subjectIds, [MEMBER_ID]);
    assert.equal(r.projection.phase.phase, "DISRUPTED");
  });
  it("a NEEDS_HELP member who has not opted in is not a reason for another viewer, and is one for themself", async () => {
    const tables = base();
    tables.safe_return_sessions = [{ id: "s1", user_id: MEMBER_ID, trip_id: TRIP_ID, status: "missed", escalation_level: 0, timer_start_at: T("11:00"), timer_end_at: T("11:30"), notify_trip_crew_enabled: false, closed_at: null, updated_at: T("11:30") }];
    const owner = await buildTripHealthProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(owner.ok); assert.equal(owner.projection.health, "HEALTHY");
    const self = await buildTripHealthProjection(makeClient(tables) as any, TRIP_ID, MEMBER_ID, { now: NOW });
    assert.ok(self.ok); assert.equal(self.projection.health, "DISRUPTED");
  });
  it("the risk register: realised → DISRUPTED, high/high open → AT_RISK, mitigated → nothing", async () => {
    const tables = base();
    tables.trip_risks = [{ id: "r1", trip_id: TRIP_ID, likelihood: "high", impact: "high", status: "open" }, { id: "r2", trip_id: TRIP_ID, likelihood: "high", impact: "high", status: "mitigated" }];
    let r = await buildTripHealthProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok); assert.equal(r.projection.health, "AT_RISK"); assert.equal(r.projection.counted.openRisks, 1);
    tables.trip_risks.push({ id: "r3", trip_id: TRIP_ID, likelihood: "low", impact: "low", status: "realised" });
    r = await buildTripHealthProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok); assert.equal(r.projection.health, "DISRUPTED");
  });
  it("ACTIVE_PLAN when a plan item is under way; TRANSIT after the window's leave-by", async () => {
    const tables = base();
    tables.trip_plan_items = [{ id: "p1", trip_id: TRIP_ID, category: "activity", source_type: "opportunity", status: "confirmed", starts_at: T("11:30"), ends_at: T("12:30"), day_date: "2026-09-13", removed_at: null, privacy_scope: "crew" }]; // census-trips §96: a crew plan — a scope-excluded one is not the viewer's phase
    let r = await buildTripHealthProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok); assert.equal(r.projection.phase.phase, "ACTIVE_PLAN"); assert.equal(r.projection.phase.evidence.activePlanId, "p1");
    const leaveBy = new Date(Date.parse(T("16:00")) - TRAVEL_MIN * 60_000 + 60_000);
    r = await buildTripHealthProjection(makeClient(base()) as any, TRIP_ID, OWNER_ID, { now: leaveBy });
    assert.ok(r.ok); assert.equal(r.projection.phase.phase, "TRANSIT"); assert.equal(r.projection.phase.evidence.inTransitTo, "B");
  });
  it("refuses FEATURE_DISABLED when trip_operational_projections_enabled is off, naming the flag", async () => {
    const tables = base(); tables.feature_flags = [];
    const r = await buildTripHealthProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(!r.ok && r.reason === "FEATURE_DISABLED");
    assert.match(r.message, /trip_operational_projections_enabled is off/);
  });
  it("every read that feeds it is refused when it fails — health over 'no risks' is HEALTHY by construction", async () => {
    for (const table of ["trips", "trip_commitments", "trip_risks", "safe_return_sessions", "trip_crew_location_preferences", "trip_plan_items"]) {
      const r = await buildTripHealthProjection(makeClient(base(), [table]) as any, TRIP_ID, OWNER_ID, { now: NOW });
      assert.ok(!r.ok && r.reason === "TRIP_PROJECTION_UNAVAILABLE", table);
    }
  });
});

describe("§11.3 regroup flips the priority switch while the checkpoint is open (2794, TR198)", () => {
  it("an open regroup with someone still expected is REGROUP_OPEN → SAFETY_EVENT (location coordination); met, it is not", async () => {
    const tables = base();
    tables.trip_meeting_checkpoints = [{ id: "cp1", trip_id: TRIP_ID, label: "Fountain", purpose: "regroup", status: "open" }];
    tables.trip_meeting_checkpoint_participants = [
      { checkpoint_id: "cp1", user_id: OWNER_ID, arrival_state: "arrived" },
      { checkpoint_id: "cp1", user_id: MEMBER_ID, arrival_state: "en_route" },
    ];
    let r = await buildTripHealthProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok);
    const reason = r.projection.reasons.find((x) => x.code === "REGROUP_OPEN")!;
    assert.ok(reason, "REGROUP_OPEN is a reason");
    assert.equal(reason.level, "ATTENTION");
    assert.deepEqual(reason.subjectIds, [MEMBER_ID], "the one not yet arrived");
    assert.match(reason.detail, /1 of 2 not yet arrived/);
    assert.equal(r.projection.attention.mode, "SAFETY_EVENT", "§17.2: location coordination");
    assert.equal(r.projection.attention.suppression.discovery, true);

    tables.trip_meeting_checkpoint_participants[1]!.arrival_state = "arrived";
    r = await buildTripHealthProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok);
    assert.equal(r.projection.reasons.some((x) => x.code === "REGROUP_OPEN"), false, "everyone arrived: nothing to coordinate");
    assert.equal(r.projection.attention.mode, "NORMAL");

    tables.trip_meeting_checkpoint_participants[1]!.arrival_state = "pending";
    tables.trip_meeting_checkpoints[0]!.purpose = "safety";
    r = await buildTripHealthProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok);
    assert.equal(r.projection.reasons.find((x) => x.code === "REGROUP_OPEN")!.level, "AT_RISK", "a safety checkpoint weighs more");

    tables.trip_meeting_checkpoints[0]!.purpose = "planned";
    r = await buildTripHealthProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok);
    assert.equal(r.projection.reasons.some((x) => x.code === "REGROUP_OPEN"), false, "a planned meetup is not a coordination event");
  });
  it("unreadable checkpoints refuse the projection rather than reporting a calm trip", async () => {
    const r = await buildTripHealthProjection(makeClient(base(), ["trip_meeting_checkpoints"]) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, "TRIP_PROJECTION_UNAVAILABLE");
  });
});

describe("a pause in Settings — trip health does not name who hides", () => {
  it("somebody who hides in Settings and is only on the way is not named; a missed check-in is, and settings that cannot be read refuse", async () => {
    const session = { id: "s1", user_id: MEMBER_ID, trip_id: TRIP_ID, status: "active", escalation_level: 2, timer_start_at: T("11:00"), timer_end_at: T("13:00"), notify_trip_crew_enabled: true, closed_at: null, updated_at: T("11:00") };
    const read = async (over: Row, settings: Record<string, Row[]>, errorOn: string[] = [], viewer = OWNER_ID) =>
      buildTripHealthProjection(makeClient({ ...base(), safe_return_sessions: [{ ...session, ...over }], ...settings }, errorOn) as any, TRIP_ID, viewer, { now: NOW });
    const count = async (...args: Parameters<typeof read>) => { const r = await read(...args); assert.ok(r.ok, JSON.stringify(r)); return { n: r.projection.counted.needsHelp, named: JSON.stringify(r.projection.reasons).includes(MEMBER_ID) }; };
    for (const hidden of [{ location_preferences: [{ user_id: MEMBER_ID, sharing_paused: true }] }, { location_preferences: [{ user_id: MEMBER_ID, location_mode: "off" }] }, { user_privacy_settings: [{ user_id: MEMBER_ID, allow_location_sharing: false }] }] as Record<string, Row[]>[]) {
      assert.deepEqual(await count({}, hidden), { n: 0, named: false });
      assert.equal((await count({ timer_end_at: T("11:30") }, hidden)).n, 1, "the time is over and nobody said they are safe");
      assert.equal((await count({ status: "missed", timer_end_at: T("11:30") }, hidden, ["location_preferences"])).n, 1, "a call for help does not wait for the settings");
      assert.equal((await count({}, hidden, [], MEMBER_ID)).n, 1, "their own view stays complete");
    }
    assert.equal((await count({}, {})).n, 1, "nobody hides");
    const unread = await read({}, {}, ["location_preferences"]);
    assert.equal(unread.ok, false); assert.equal((unread as any).reason, "TRIP_PROJECTION_UNAVAILABLE");
  });
});

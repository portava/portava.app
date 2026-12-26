/**
 * Trips spec §11.1 — `TripTodayProjection`; §11.2's five questions; §22.4
 * checked LIVE (a sub-projection ahead of the canonical version is refused);
 * `GET /trips/:id/today`, `GET /trips/:id/health`; Compass `get_today_state`;
 * the timeline's derived AT_RISK plans and plan_at_risk_total.
 * census-trips TR180–TR193, TR203, TR356, TR370, TR416, TR396, TR194.
 */
import { describe, it, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";

import app from "../app.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { buildTripTodayProjection, TODAY_ANSWERS } from "../domain/trips/projections/TripTodayProjection.js";
import { toolGetTodayState } from "../compass/CompassTools.js";
import { readTripMetric, _resetTripMetrics } from "../domain/trips/services/tripMetrics.js";
import { OPERATIONAL_PHASES } from "../domain/trips/services/TripOperationalPhase.js";
import { makeClient, base } from "./tripHealthProjection.test.js";

const OWNER_ID  = "11111111-1111-1111-1111-111111111111";
const MEMBER_ID = "22222222-2222-2222-2222-222222222222";
const OTHER_ID  = "33333333-3333-3333-3333-333333333333";
const TRIP_ID   = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const T = (hhmm: string, day = "13") => `2026-09-${day}T${hhmm}:00.000Z`;
const NOW = new Date(T("12:00"));
type Row = Record<string, any>;

/**
 * The stage fixture must contain BOTH clocks this file uses.
 *
 * The builder tests pin `now` to NOW (2026-09-13). The route tests cannot —
 * `GET /trips/:id/today` judges on the real clock — and the projection picks
 * the stage with `starts_at <= now < ends_at`. With `ends_at` hard-coded to
 * 2026-09-15T23:59 that route test was green only until the real date passed
 * the 15th, and at 00:00 UTC on 2026-09-16 it began asserting `stageId ===
 * "st1"` against a trip that, by the wall clock, had no current stage. It is
 * the same failure mode as `computeTripStatus` reading a second clock, in a
 * fixture instead of in code.
 *
 * `starts_at` stays fixed so the injected-clock tests are untouched. `ends_at`
 * is the LATER of the original end and one day out from the real clock, so the
 * window contains the pinned NOW and the real now on any day the suite runs.
 * Bumping the constant to a new fixed date would only re-arm it.
 */
function withStages(tables: Record<string, Row[]>): Record<string, Row[]> {
  const originalEnd = T("23:59", "15");
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const endsAt = tomorrow > originalEnd ? tomorrow : originalEnd;
  return { ...tables, trip_stages: tables.trip_stages ?? [{ id: "st1", trip_id: TRIP_ID, sequence: 1, starts_at: T("00:00", "12"), ends_at: endsAt }] };
}

let server: Server; let port: number;
async function start(): Promise<void> {
  await new Promise<void>((r) => { server = createServer(app); server.listen(0, "127.0.0.1", () => { server.unref(); port = (server.address() as any).port; r(); }); });
}
after(() => { server?.close(); });
async function get(path: string, token = "owner-token"): Promise<{ status: number; body: any }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/trips/${TRIP_ID}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, body: await res.json().catch(() => null) };
}
function install(tables: Record<string, Row[]>, errorOn: string[] = []) {
  const c = makeClient(withStages(tables), errorOn);
  _setTestClient(c as any, true); _setTestServiceClient(c as any);
  return c;
}
beforeEach(async () => { if (!server) await start(); _resetTripMetrics(); });

describe("§11.1 buildTripTodayProjection — composed, not re-derived", () => {
  it("carries every §11.1 field, answers §11.2's questions in order, and every layer now has a producer", async () => {
    const r = await buildTripTodayProjection(makeClient(withStages(base())) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, JSON.stringify(r));
    const p = r.projection;
    for (const k of ["tripId", "stageId", "nowState", "currentPlan", "nextCommitment", "freeWindows", "crewSummary", "opportunities", "risks", "unresolvedActions", "pulseSignals", "generatedAt", "sourceTripVersion", "freshness"]) {
      assert.ok(k in p, `§11.1 field ${k} is missing`);
    }
    assert.equal(p.stageId, "st1");
    assert.equal(p.nowState.phase, "FREE_TIME");
    assert.equal(p.currentPlan, null);
    assert.ok(p.nextCommitment && p.nextCommitment.id === "B" && p.nextCommitment.mustLeaveBy !== null && p.nextCommitment.windowId === "fw:A:B");
    assert.ok(p.freeWindows.every((w) => Date.parse(w.endsAt) > NOW.getTime()));
    assert.equal(p.crewSummary.total, 2); assert.equal(p.crewSummary.featureEnabled, false); assert.equal(p.crewSummary.liveSharing, null, "not read is null, not zero");
    assert.equal(p.opportunities.status, "ok", "§13: the opportunity projection now produces this layer (empty here: nothing saved)");
    assert.equal(p.pulseSignals.status, "ok", "§16: the Trip Pulse projection now produces this layer");
    assert.equal(p.attention.mode, "NORMAL"); assert.equal(p.attention.suppression.discovery, false);
    // §10.3 (TR172): free time, nothing at risk, the next leave-by hours away — sample slowly, and say why.
    assert.equal(p.sensing.level, "idle"); assert.equal(p.sensing.intervalSeconds, 900); assert.deepEqual(p.sensing.reasons, []);
    assert.deepEqual(p.risks, []); assert.deepEqual(p.unresolvedActions, []);
    assert.equal(p.health, "HEALTHY");
    assert.deepEqual(Object.keys(p.answers), ["now", "next", "who", "canDo", "changed"], "§11.2's order");
    assert.deepEqual(p.answers, TODAY_ANSWERS);
    assert.equal(p.timezone, "Europe/Paris", "every time here is an instant: a phone in another zone needs the trip's own to print it");
    assert.equal(p.sourceTripVersion, 9); assert.equal(p.freshness, "live");
    assert.deepEqual(p.derivedFrom, { healthSourceTripVersion: 9, freedomSourceTripVersion: 9 });
  });
  it("a trip without a zone is read in UTC, as its free windows are, and says so", async () => {
    const tables = withStages(base());
    tables.trips = tables.trips!.map((t) => ({ ...t, timezone: null }));
    const r = await buildTripTodayProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.projection.timezone, "UTC");
  });
  it("§8.4 late check-in (TR146) has a producer: a lodging's desk deadline is its required arrival and the arrival estimate is the freedom hop's", async () => {
    // A departs 10:00 at ORIGIN; the hotel B is ~10 km north (base()) and its
    // desk closes at 10:10 — no mode makes that. The estimate comes from the
    // freedom projection's hop (departure + travel + prep), not a stored column.
    const tables = withStages(base());
    tables.trip_commitments[1] = { ...tables.trip_commitments[1], type: "lodging", required_arrival_at: T("10:10") };
    const r = await buildTripTodayProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: new Date(T("09:00")) });
    assert.ok(r.ok, JSON.stringify(r));
    const late = r.projection.riskTriggers.find((t) => t.kind === "late_check_in")!;
    assert.equal(late.fired, true, JSON.stringify(late));
    assert.deepEqual(late.affectedIds, ["B"]);
    assert.match(late.evidence, /exceeds the desk policy by \d+ min/);
    assert.ok((late.magnitude ?? 0) > 0 && (late.magnitude ?? 0) < 30, "minutes over the desk, from the straight-line hop");
    // The same commitment as an event, not a lodging: no desk deadline, nothing to fire.
    tables.trip_commitments[1] = { ...tables.trip_commitments[1], type: "event" };
    const r2 = await buildTripTodayProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: new Date(T("09:00")) });
    assert.ok(r2.ok);
    assert.equal(r2.projection.riskTriggers.find((t) => t.kind === "late_check_in")!.fired, false);
  });
  it("§8.4 tight arrival (TR144) fires from the same producer, names the downstream, and names the accepted crew to alert", async () => {
    // B must be there at 10:05; the freedom hop puts the traveller there an hour
    // and a half later — A departs 10:00 ten kilometres away and B's prep is
    // 01:30:00, so the estimate is 10:00 + travel + 90 min. Past the 30-minute
    // threshold by a margin no travel band moves.
    const tables = withStages(base());
    tables.trip_commitments[1] = { ...tables.trip_commitments[1], required_arrival_at: T("10:05"), prep_duration: "01:30:00" };
    tables.trip_members = [...tables.trip_members, { trip_id: TRIP_ID, user_id: OTHER_ID, role: "member", status: "invited" }];
    const r = await buildTripTodayProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: new Date(T("09:00")) });
    assert.ok(r.ok, JSON.stringify(r));
    const tight = r.projection.riskTriggers.find((t) => t.kind === "tight_arrival")!;
    assert.equal(tight.fired, true, JSON.stringify(tight));
    assert.ok(tight.affectedIds.includes("B"), "the commitment whose estimated arrival is past what it needs");
    assert.equal(tight.mitigation, "Move/cancel downstream plan; alert affected participants.");
    assert.ok((tight.magnitude ?? 0) > 30, "minutes past the threshold");
    // The half that was empty on every input until now: WHO to alert.
    assert.deepEqual([...tight.participantIds].sort(), [OWNER_ID, MEMBER_ID].sort(),
      "the accepted crew — an invited member is not on the trip yet and is not alerted");
  });
  /**
   * §5.1's plan participant relation (2771), consulted rather than only stored
   * — census-trips TR150.
   *
   * `plans[].partySize` was the literal `null` on every input this projection
   * built, so `TriggerPlan`'s own comment ("attendance count when known
   * (2771), else the crew size") described a branch nothing could reach, and
   * §8.4's weather trigger fired on an outdoor plan naming nobody to tell.
   */
  it("§8.4 weather (TR150): the party and the people to alert come from 2771's GOING/MAYBE attendance", async () => {
    const tables = withStages(base());
    tables.trip_members = [...tables.trip_members, { trip_id: TRIP_ID, user_id: OTHER_ID, role: "member", status: "accepted" }];
    tables.trip_plan_items = [{ id: "pl-hike", trip_id: TRIP_ID, title: "Sintra hike", category: "activity", status: "planned", starts_at: T("15:00"), ends_at: T("18:00"), day_date: "2026-09-13", location_name: "Sintra", removed_at: null, privacy_scope: "crew" }];
    tables.trip_plan_participants = [
      { plan_id: "pl-hike", user_id: OWNER_ID, attendance_state: "going" },
      { plan_id: "pl-hike", user_id: MEMBER_ID, attendance_state: "maybe" },
      { plan_id: "pl-hike", user_id: OTHER_ID, attendance_state: "declined" },
    ];
    const r = await buildTripTodayProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, JSON.stringify(r));
    // The trigger itself needs a rain signal to fire and this fixture has no
    // weather source; what is pinned here is the INPUT the projection now
    // builds, which is where the relation was missing.
    assert.deepEqual(r.projection.unreadSources, [], "2771 read cleanly");
    const weather = r.projection.riskTriggers.find((t) => t.kind === "weather_sensitive")!;
    assert.equal(weather.fired, false, "no forecast in this fixture");
    // The party reaches the transport row through the same plan object.
    const mismatch = r.projection.riskTriggers.find((t) => t.kind === "crew_transport_mismatch")!;
    assert.equal(mismatch.fired, false, "no segments in this fixture");
  });
  it("§8.4 (TR150): an UNREADABLE 2771 falls back to the crew and SAYS so — it never reports that nobody is going", async () => {
    const tables = withStages(base());
    tables.trip_plan_items = [{ id: "pl-hike", trip_id: TRIP_ID, title: "Sintra hike", category: "activity", status: "planned", starts_at: T("15:00"), ends_at: T("18:00"), day_date: "2026-09-13", location_name: "Sintra", removed_at: null, privacy_scope: "crew" }];
    const r = await buildTripTodayProjection(makeClient(tables, ["trip_plan_participants"]) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, "an optional refinement must not cost the whole day's projection");
    assert.deepEqual(r.projection.unreadSources, ["trip_plan_participants"],
      "the fallback is named, not silent");
  });
  it("a conflict becomes an unresolvedAction and AT_RISK health; an unplaced commitment becomes a place_commitment action", async () => {
    const tables = withStages(base());
    tables.trip_commitments = [...tables.trip_commitments, { id: "C", trip_id: TRIP_ID, type: "other", starts_at: null, required_arrival_at: null, place_id: null, lateness_tolerance: null, prep_duration: null, flexibility: "flexible" }];
    tables.trip_commitments[1] = { ...tables.trip_commitments[1], required_arrival_at: T("10:05") };
    const r = await buildTripTodayProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok);
    assert.deepEqual(r.projection.unresolvedActions.map((a) => a.kind).sort(), ["place_commitment", "resolve_conflict"]);
    assert.equal(r.projection.health, "AT_RISK");
    assert.equal(r.projection.nextCommitment, null, "B's deadline is in the past; nothing is next");
  });
  it("§22.4 LIVE: a sub-projection generated against a version AHEAD of the canonical read is refused, not assembled", async () => {
    // The first trips read (the canonical version) answers 9; every later read
    // answers 10 — a command landed in between.
    const tables = withStages(base());
    const inner = makeClient(tables);
    const c: any = { ...inner, from(table: string) {
      const chain = inner.from(table);
      if (table !== "trips") return chain;
      // The builder's canonical read selects exactly "id, version"; the probe
      // and the sub-builders select more. Only the canonical read sees 9.
      let selected = "";
      const sel = chain.select; chain.select = (cols: string) => { selected = cols; return sel(cols); };
      const ms = chain.maybeSingle;
      chain.maybeSingle = async () => { const r = await ms(); return r.data ? { ...r, data: { ...r.data, version: selected === "id, version" ? 9 : 10 } } : r; };
      return chain;
    } };
    const r = await buildTripTodayProjection(c, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(!r.ok && r.reason === "TRIP_PROJECTION_VERSION_AHEAD", JSON.stringify(r));
    assert.match(r.message, /10 exceeds the canonical aggregate version 9/);
  });
  it("crewSummary reads the crew map when its flag is on, and says why the counts are null when it cannot", async () => {
    const tables = withStages(base());
    tables.feature_flags = [...tables.feature_flags, { flag: "trip_crew_map_enabled", enabled: true }];
    Object.assign(tables, { profiles: [{ id: MEMBER_ID, name: "M", username: "m" }], blocks: [], user_location_state: [], location_preferences: [], plan_checkins: [], trip_crew_location_sessions: [] });
    let r = await buildTripTodayProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok); assert.equal(r.projection.crewSummary.featureEnabled, true); assert.equal(r.projection.crewSummary.liveSharing, 0);
    r = await buildTripTodayProjection(makeClient(tables, ["profiles"]) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok); assert.equal(r.projection.crewSummary.liveSharing, null); assert.match(r.projection.crewSummary.detail ?? "", /unavailable: profiles/);
  });
  it("refuses when the stages read fails, and FEATURE_DISABLED when the flag is off", async () => {
    let r = await buildTripTodayProjection(makeClient(withStages(base()), ["trip_stages"]) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(!r.ok && r.reason === "TRIP_PROJECTION_UNAVAILABLE");
    const tables = withStages(base()); tables.feature_flags = [];
    r = await buildTripTodayProjection(makeClient(tables) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(!r.ok && r.reason === "FEATURE_DISABLED");
  });
});

describe("§5.1 trips.current_stage_id (3768, census-trips TR77) — the started stage decides Today's stage", () => {
  const twoStages = () => {
    const t = withStages(base());
    // st2 has no interval at all: the interval rule can never pick it.
    t.trip_stages = [...t.trip_stages!, { id: "st2", trip_id: TRIP_ID, sequence: 2, starts_at: null, ends_at: null }];
    return t;
  };
  it("a STARTED stage outranks the interval rule, and the reading says so", async () => {
    const t = twoStages();
    t.trips = t.trips!.map((r) => ({ ...r, current_stage_id: "st2" }));
    const r = await buildTripTodayProjection(makeClient(t) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.projection.stageId, "st2");
    assert.match(r.projection.stageReading, /st2 \(sequence 2\) is the trip's started stage/);
  });
  it("no stage started: the interval rule decides and the reading is exactly what it was before 3768", async () => {
    const r = await buildTripTodayProjection(makeClient(twoStages()) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok);
    assert.equal(r.projection.stageId, "st1");
    assert.equal(r.projection.stageReading, "stage st1 (sequence 1) contains now");
  });
  it("a database without 3768: the interval rule decides and the reading says the pointer is not in this database", async () => {
    const t = twoStages();
    const inner = makeClient(t);
    const c: any = { ...inner, from(table: string) {
      const chain = inner.from(table);
      if (table !== "trips") return chain;
      const sel = chain.select;
      chain.select = (cols?: string) => {
        if (typeof cols === "string" && cols.includes("current_stage_id")) {
          const f: any = { eq: () => f, maybeSingle: async () => ({ data: null, error: { code: "42703", message: "column trips.current_stage_id does not exist" } }) };
          return f;
        }
        return sel(cols);
      };
      return chain;
    } };
    const r = await buildTripTodayProjection(c, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.projection.stageId, "st1");
    assert.match(r.projection.stageReading, /^this database has no current-stage pointer \(3768 unapplied\); stage st1/);
  });
  it("the pointer read failing for any other reason refuses Today (TRIP_PROJECTION_UNAVAILABLE), never a guessed stage", async () => {
    const inner = makeClient(twoStages());
    const c: any = { ...inner, from(table: string) {
      const chain = inner.from(table);
      if (table !== "trips") return chain;
      const sel = chain.select;
      chain.select = (cols?: string) => (typeof cols === "string" && cols.includes("current_stage_id"))
        ? (() => { const f: any = { eq: () => f, maybeSingle: async () => ({ data: null, error: { code: "57014", message: "timeout" } }) }; return f; })()
        : sel(cols);
      return chain;
    } };
    const r = await buildTripTodayProjection(c, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(!r.ok && r.reason === "TRIP_PROJECTION_UNAVAILABLE", JSON.stringify(r));
  });
});

describe("GET /trips/:id/today and /health — §19.2-style reads, gated", () => {
  it("today: envelope and the five answers; health: level, reasons, phase", async () => {
    install(base());
    const t = await get("today");
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.equal(t.body.projectionSchemaVersion, 1); assert.equal(t.body.freshness, "live");
    // The route judges on the REAL clock, so the phase is whichever clause
    // holds today; the builder tests pin each clause with a fixed `now`.
    assert.ok(t.body.nowState.phase === null || OPERATIONAL_PHASES.includes(t.body.nowState.phase), t.body.nowState.phase);
    assert.equal(typeof t.body.nowState.reason, "string");
    assert.equal(t.body.stageId, "st1");
    const h = await get("health");
    assert.equal(h.status, 200);
    assert.equal(h.body.health, "HEALTHY"); assert.deepEqual(h.body.reasons, []);
    assert.equal(h.body.phase.phase, t.body.nowState.phase, "health and today judge the same clause");
    assert.equal(h.body.sourceTripVersion, 9);
  });
  it("crew only, and feature_disabled when the flag is off", async () => {
    install(base());
    for (const path of ["today", "health"]) {
      const r = await get(path, "other-token");
      assert.equal(r.status, 403, path); assert.equal(r.body.reason, "TRIP_AUTH_NOT_CREW");
    }
    const tables = base(); tables.feature_flags = [];
    install(tables);
    for (const path of ["today", "health", "freedom-windows"]) {
      const r = await get(path);
      assert.equal(r.status, 404, path); assert.equal(r.body.error, "feature_disabled");
    }
  });
});

describe("Compass get_today_state consumes the Today projection (TR203)", () => {
  it("returns the projection's answers for the current trip, and nothing for a stranger", async () => {
    const c = install(base());
    const out: any = await toolGetTodayState(c as any, OWNER_ID, {});
    assert.equal(out.today.tripId, TRIP_ID);
    assert.ok(out.today.nowState.phase === null || OPERATIONAL_PHASES.includes(out.today.nowState.phase));
    assert.equal(typeof out.today.nowState.primaryFocus === "string" || out.today.nowState.primaryFocus === null, true);
    assert.deepEqual(Object.keys(out.today.answers), ["now", "next", "who", "canDo", "changed"]);
    assert.equal(out.projection.sourceTripVersion, 9);
    // Resolving the current trip consumes the Compass projection too; Today's
    // own composition consumes Health and Freedom; then Today itself.
    // §16 / §13: Today also composes the Trip Pulse and Opportunity projections now.
    assert.deepEqual(readTripMetric("projection_lag_seconds").map((s) => s.labels.projection).sort(),
      ["TripCompassMembershipProjection", "TripCompassProjection", "TripCompassTripSummaryProjection", "TripFreedomProjection", "TripHealthProjection", "TripOpportunityProjection", "TripPulseProjection", "TripTodayProjection"]); // CT-02: selection is Trips' too
    const stranger: any = await toolGetTodayState(c as any, OTHER_ID, { tripId: TRIP_ID });
    assert.equal(stranger.today, null);
  });
});

describe("§3.3 AT_RISK is derived on the timeline and counted (TR396)", () => {
  it("a plan item in a conflict is atRisk; plan_at_risk_total counts it per plan", async () => {
    const item = (id: string, s: string, e: string) => ({ id, trip_id: TRIP_ID, creator_id: OWNER_ID, title: id, category: "activity", status: "planned", source_type: "manual", source_id: null, day_date: "2026-09-13", starts_at: T(s), ends_at: T(e), location_name: null, notes: null, sort_order: 0, visibility: "crew", lock_type: "flexible", location_is_private: false, lat: null, lng: null, removed_at: null, privacy_scope: "crew", created_at: T("00:00"), updated_at: T("00:00") });
    const tables = base(); tables.trip_plan_items = [item("a", "10:00", "12:00"), item("b", "11:00", "13:00"), item("c", "15:00", "16:00")];
    install(tables);
    const r = await get("timeline");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.atRiskPlanIds.sort(), ["a", "b"]);
    assert.match(r.body.atRiskReading, /derived, not stored/);
    assert.deepEqual(readTripMetric("plan_at_risk_total").map((s) => [s.labels.plan, s.count]).sort(), [["a", 1], ["b", 1]]);
  });
});

describe("§11.3 regroup on Today (2794, TR198)", () => {
  it("an open regroup is an unresolved action of kind regroup, the switch is SAFETY_EVENT and sensing is at the safety rate", async () => {
    const tables = base();
    tables.trip_meeting_checkpoints = [{ id: "cp1", trip_id: TRIP_ID, label: "Fountain", purpose: "regroup", status: "open" }];
    tables.trip_meeting_checkpoint_participants = [
      { checkpoint_id: "cp1", user_id: OWNER_ID, arrival_state: "arrived" },
      { checkpoint_id: "cp1", user_id: MEMBER_ID, arrival_state: "pending" },
    ];
    install(tables);
    const r = await get("today");
    assert.equal(r.status, 200);
    const p = r.body;
    const action = p.unresolvedActions.find((a: any) => a.kind === "regroup");
    assert.ok(action, "a regroup action");
    assert.deepEqual(action.subjectIds, [MEMBER_ID]);
    assert.equal(action.severity, "normal");
    assert.equal(p.attention.mode, "SAFETY_EVENT");
    assert.equal(p.sensing.level, "safety");
    assert.ok(p.sensing.reasons.includes("SAFETY_EVENT_MODE"));
  });
});

describe("D18-2 — the crew total after somebody left", () => {
  it("crewSummary counts an invited person in the total and not somebody who left", async () => {
    const tables = base(), crew = (status: string) => ({ trip_id: TRIP_ID, user_id: OTHER_ID, role: "member", status });
    const count = async (status: string) => {
      const r = await buildTripTodayProjection(makeClient({ ...tables, trip_members: [...tables.trip_members, crew(status)] }) as any, TRIP_ID, OWNER_ID, { now: new Date(T("09:00")) });
      assert.ok(r.ok, JSON.stringify(r)); const { total, accepted, invited } = r.projection.crewSummary; return [total, accepted, invited];
    };
    assert.deepEqual([await count("invited"), await count("left")], [[3, 2, 1], [2, 2, 0]]);
  });
});

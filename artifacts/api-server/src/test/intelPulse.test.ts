/**
 * IG §19 Neighborhood Pulse aggregation (Table 28 thresholded aggregate).
 *
 * Proves: the pulse is a per-subject-deduped distribution; it is WITHHELD below
 * the subject-count floor (never thinned or partial); 'no_data' vs 'below_threshold'
 * are distinguished; and the state_version changes with the underlying set (ETag),
 * which the last block asks of the real route and the installed supabase-js client.
 */
import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { computeNeighborhoodPulse, MIN_PULSE_SUBJECTS, type PulseSnapshotInput } from "../lib/intelPulse.js";
import intelReadModelsRouter from "../routes/intelReadModels.js";
import { _setTestClient } from "../lib/http.js";
import { _clearPromotedScopeCache } from "../lib/liveClaimRead.js";
import { mountRouterApp, type ProjectionApp } from "./helpers/fakeMapDb.js";
import { makeOracle, type Row } from "./helpers/postgrestOracle.js";

const snap = (subjectId: string, level: string, observedAt = "2026-09-04T20:00:00.000Z"): PulseSnapshotInput =>
  ({ subjectId, claimType: "crowd.level", value: { level }, observedAt });

describe("computeNeighborhoodPulse", () => {
  it("is 'no_data' with no crowd snapshots", () => {
    const p = computeNeighborhoodPulse([]);
    assert.equal(p.exposable, false);
    assert.equal(p.reason, "no_data");
    assert.equal(p.subjectCount, 0);
  });

  it("WITHHOLDS the aggregate below the subject-count floor (no small-cohort exposure)", () => {
    const below = Array.from({ length: MIN_PULSE_SUBJECTS - 1 }, (_, i) => snap(`p${i}`, "busy"));
    const p = computeNeighborhoodPulse(below);
    assert.equal(p.exposable, false);
    assert.equal(p.reason, "below_threshold");
    assert.deepEqual(p.levels, {}, "no distribution leaks below threshold");
    // The COUNT is part of what the floor refuses. routes/intelReadModels.ts
    // serves pulse.subjectCount on every response, withheld or not, so returning
    // the real below-floor size here published it.
    assert.equal(p.subjectCount, 0, "the below-floor cohort SIZE is withheld too");
    assert.equal(p.freshestObservedAt, null, "and so is the freshest observation time");
  });

  it("exposes a distribution once the subject floor is cleared", () => {
    const at = MIN_PULSE_SUBJECTS;
    const snaps = [
      ...Array.from({ length: at - 1 }, (_, i) => snap(`p${i}`, "busy")),
      snap(`p${at}`, "packed"),
    ];
    const p = computeNeighborhoodPulse(snaps);
    assert.equal(p.exposable, true);
    assert.equal(p.reason, "ok");
    assert.equal(p.subjectCount, at);
    assert.equal(p.levels.busy, at - 1);
    assert.equal(p.levels.packed, 1);
  });

  it("dedupes multiple snapshots per subject to the FRESHEST", () => {
    const snaps = [
      snap("p1", "quiet", "2026-09-04T18:00:00.000Z"),
      snap("p1", "packed", "2026-09-04T20:00:00.000Z"), // freshest for p1
      snap("p2", "busy"), snap("p3", "busy"),
    ];
    const p = computeNeighborhoodPulse(snaps);
    assert.equal(p.subjectCount, 3, "p1 counted once");
    assert.equal(p.levels.packed, 1);
    assert.equal(p.levels.busy, 2);
    assert.equal(p.levels.quiet, undefined, "the stale p1 value is not counted");
  });

  it("ignores non-crowd.level and unparseable values", () => {
    const snaps = [
      snap("p1", "busy"), snap("p2", "busy"), snap("p3", "busy"),
      { subjectId: "p4", claimType: "queue.wait", value: { min: 10 }, observedAt: "2026-09-04T20:00:00.000Z" },
      { subjectId: "p5", claimType: "crowd.level", value: 42 as any, observedAt: "2026-09-04T20:00:00.000Z" },
    ];
    const p = computeNeighborhoodPulse(snaps);
    assert.equal(p.subjectCount, 3);
  });

  it("state_version tracks subject count, freshness and the distribution (ETag driver)", () => {
    const a = computeNeighborhoodPulse([snap("p1", "busy"), snap("p2", "busy"), snap("p3", "busy")]);
    const b = computeNeighborhoodPulse([snap("p1", "busy"), snap("p2", "busy")]);
    assert.notEqual(a.stateVersion, b.stateVersion);
    // The token used to end after the count and the freshest time, and this case said
    // that two different exposable sets could then not collide. These four did: they
    // differ only in which levels there are, or in how many subjects are at each.
    const front = `3:${a.freshestObservedAt}:`;
    const tokens = [["busy", "busy", "busy"], ["busy", "busy", "packed"], ["busy", "packed", "packed"], ["packed", "packed", "packed"]]
      .map((levels) => computeNeighborhoodPulse(levels.map((level, i) => snap(`p${i}`, level))).stateVersion);
    assert.deepEqual(tokens.map((t) => t.startsWith(front)), [true, true, true, true]);
    assert.equal(new Set(tokens).size, 4);
  });
});

// ── The below-floor response discloses NOTHING about the rows it refused ──────
//
// The leak this fixes: `levels` was suppressed but `subjectCount` and
// `state_version` (which was `${subjectCount}:${freshestObservedAt}`) were served
// anyway by routes/intelReadModels.ts. A caller could read a neighborhood twice —
// or read two adjacent neighborhoods — and difference the count and the
// millisecond-precision observation time back into a single venue's live state.
// Every below-floor cohort must therefore produce the SAME bytes.
describe("computeNeighborhoodPulse — below the floor, every cohort looks identical", () => {
  const freshIso = "2026-09-04T23:59:59.123Z";
  const oldIso = "2026-09-04T18:00:00.000Z";

  // Sizes derived from the gate's own constant, never hard-coded: 1 .. floor-1.
  const belowFloorSizes = Array.from({ length: MIN_PULSE_SUBJECTS - 1 }, (_, i) => i + 1);

  it("is sanity-checked to actually exercise a below-floor range", () => {
    assert.ok(belowFloorSizes.length >= 1, "MIN_PULSE_SUBJECTS must leave a below-floor range to test");
    for (const n of belowFloorSizes) assert.ok(n < MIN_PULSE_SUBJECTS);
  });

  it("returns byte-identical output for every below-floor cohort size and freshness", () => {
    const shapes = belowFloorSizes.flatMap((n) => [
      Array.from({ length: n }, (_, i) => snap(`p${i}`, "packed", freshIso)),
      Array.from({ length: n }, (_, i) => snap(`q${i}`, "dead", oldIso)),
    ]);
    const results = shapes.map((s) => computeNeighborhoodPulse(s));
    for (const r of results) assert.equal(r.exposable, false);
    const first = JSON.stringify(results[0]);
    for (const r of results) {
      assert.equal(JSON.stringify(r), first, "two below-floor cohorts must be indistinguishable on the wire");
    }
  });

  it("the withheld state_version carries neither the cohort size nor an observation time", () => {
    const one = computeNeighborhoodPulse([snap("only", "packed", freshIso)]);
    assert.equal(one.reason, "below_threshold");
    assert.ok(!one.stateVersion.includes(freshIso), "no observation timestamp in the ETag driver");
    assert.ok(!/\d/.test(one.stateVersion.replace(/below_threshold/g, "")), "no cohort count in the ETag driver");
    assert.equal(one.freshestObservedAt, null);
    assert.equal(one.subjectCount, 0);
  });

  it("no_data and below_threshold do not share an ETag (a 304 must not serve the wrong body)", () => {
    const empty = computeNeighborhoodPulse([]);
    const one = computeNeighborhoodPulse([snap("only", "packed", freshIso)]);
    assert.notEqual(empty.stateVersion, one.stateVersion);
    // ...and the empty token keeps its historic spelling, which is also the
    // literal routes/intelReadModels.ts emits when Live is globally off, so
    // "nothing to show" reads the same whatever the cause.
    assert.equal(empty.stateVersion, "0:-");
  });

  it("crossing the floor is the ONLY thing that changes the token", () => {
    const below = computeNeighborhoodPulse(
      Array.from({ length: MIN_PULSE_SUBJECTS - 1 }, (_, i) => snap(`p${i}`, "busy", freshIso)),
    );
    const at = computeNeighborhoodPulse(
      Array.from({ length: MIN_PULSE_SUBJECTS }, (_, i) => snap(`p${i}`, "busy", freshIso)),
    );
    assert.equal(below.exposable, false);
    assert.equal(at.exposable, true);
    assert.notEqual(below.stateVersion, at.stateVersion);
    assert.equal(at.subjectCount, MIN_PULSE_SUBJECTS, "the count is published only once it has cleared its own floor");
  });
});

// ── What a client that already holds a pulse is told ──────────────────────────
describe("GET /v1/neighborhoods/:id/pulse — the version stands for the distribution that is served", () => {
  const VIEWER = "71111111-1111-4111-8111-111111111111";
  const TOKEN = "pulse-version-token";
  const at = (time: string): string => `2026-09-04T${time}:00.000Z`;

  /** The live crowd level of one venue of the neighborhood, as the projection stores it. */
  const venue = (n: number, level: string, observed: string): Row => ({
    id: `7200000${n}-0000-4000-8000-000000000000`, subject_id: `7300000${n}-0000-4000-8000-000000000000`,
    zone_id: "", claim_type: "crowd.level", value: { level }, observed_at: at(observed), expires_at: at("21:00"),
    privacy_eligible: true, conflict_state: "none",
  });

  const released = (scope_key: string, over: Row = {}): Row => ({ scope_key, promoted_at: at("12:00"), expires_at: null, withdrawn_at: null, ...over });

  let app: ProjectionApp | null = null;
  before(() => { mock.timers.enable({ apis: ["Date"], now: new Date(at("20:30")) }); });
  after(async () => { mock.timers.reset(); await app?.close(); _setTestClient(null, false); });

  async function get(ifNoneMatch?: string | null) {
    const res = await fetch(`${app!.baseUrl}/api/v1/neighborhoods/an-thuong/pulse`, {
      headers: { Authorization: `Bearer ${TOKEN}`, ...(ifNoneMatch ? { "If-None-Match": ifNoneMatch } : {}) },
    });
    const text = await res.text();
    return { status: res.status, etag: res.headers.get("etag"), pulse: text === "" ? null : JSON.parse(text).pulse };
  }

  /** The neighborhood with these venues and released scopes, served by the real route. */
  async function neighborhood(venues: Row[], scopes: Row[] = [released("|crowd.level")], failReads: Record<string, { code: string; message: string }> = {}) {
    await app?.close();
    _clearPromotedScopeCache();
    const on = ["intel_live_label_crowd", "intel_claim_projection_crowd", "intel_capture_quick_signal", "intel_limited_live"];
    const db = makeOracle({
      failReads,
      tables: {
        profiles: [{ id: VIEWER, account_status: "active" }],
        user_account_states: [],
        feature_flags: [...on.map((flag) => ({ flag, enabled: true })), { flag: "disable_intel_live_labels", enabled: false }],
        places: venues.map((v) => ({
          id: v.subject_id, neighborhood: "an-thuong", moderation_status: "visible", merged_into_place_id: null,
        })),
        intel_state_snapshots: venues, intel_live_promoted_scopes: scopes,
      },
    });
    db.client.auth.getUser = async () => ({ data: { user: { id: VIEWER } }, error: null });
    app = await mountRouterApp(intelReadModelsRouter, db.client, { token: TOKEN, userId: VIEWER });
    return db;
  }

  it("gives the new distribution to a client that holds the old one, though the count and the newest report are the same", async () => {
    // The third venue has the newest report, and keeps it to the end.
    const [first, second, third] = [venue(1, "quiet", "20:10"), venue(2, "quiet", "20:12"), venue(3, "busy", "20:25")];
    const db = await neighborhood([first, second, third]);

    const held = await get();
    assert.equal(held.status, 200);
    assert.deepEqual(held.pulse, { exposable: true, reason: "ok", subjectCount: 3, levels: { quiet: 2, busy: 1 } });
    assert.equal((await get(held.etag)).status, 304, "nothing has changed yet");

    db.rows("intel_state_snapshots").reverse(); // the read asks for no order: now "busy" comes first
    assert.equal((await get(held.etag)).status, 304, "the same rows in another order are the same pulse");

    // The pulse says how many venues are at a level and not which, so two that change
    // places change nothing in it. A version that moved would tell what it leaves out.
    [first.value, third.value] = [third.value, first.value];
    assert.equal((await get(held.etag)).status, 304, "the same distribution over other venues is the same pulse");

    Object.assign(second, { value: { level: "busy" }, observed_at: at("20:20") });
    const next = await get(held.etag);
    assert.equal(next.status, 200, "one more venue has filled up");
    assert.deepEqual(next.pulse, { exposable: true, reason: "ok", subjectCount: 3, levels: { quiet: 1, busy: 2 } });
    assert.equal((await get(next.etag)).status, 304);
  });

  const NOTHING = { exposable: false, reason: "no_data", subjectCount: 0, levels: {} };
  const three = () => [venue(1, "quiet", "20:10"), venue(2, "quiet", "20:12"), venue(3, "busy", "20:25")];
  for (const [why, scopes] of [
    ["was never released", []],
    ["was released for another kind of report only", [released("|queue.wait")]],
    ["was withdrawn", [released("|crowd.level", { withdrawn_at: at("20:29") })]],
    ["has a release that ended", [released("|crowd.level", { expires_at: at("20:29") })]],
  ] as Array<[string, Row[]]>) {
    it(`counts no venue whose scope ${why}`, async () => {
      await neighborhood(three(), scopes);
      const { status, pulse } = await get();
      assert.equal(status, 200);
      assert.deepEqual(pulse, NOTHING);
    });
  }

  it("counts only the venues of the released zones, and the floor holds for what is left", async () => {
    const inZone = (zone: string) => [1, 2, 3].map((n) => ({ ...venue(n, "busy", "20:10"), zone_id: zone }));
    const other = [4, 5].map((n) => ({ ...venue(n, "quiet", "20:12"), zone_id: "z2" }));
    await neighborhood([...inZone("z1"), ...other], [released("z1|crowd.level")]);
    assert.deepEqual((await get()).pulse, { exposable: true, reason: "ok", subjectCount: 3, levels: { busy: 3 } });
    await neighborhood([...inZone("z1"), ...other], [released("z2|crowd.level")]);
    const few = await get();
    assert.deepEqual([few.pulse.exposable, few.pulse.reason, few.pulse.levels], [false, "below_threshold", {}]);
  });

  it("an unreadable list of released scopes is an error, not a quiet neighborhood", async () => {
    await neighborhood(three(), [], { intel_live_promoted_scopes: { code: "57014", message: "canceling statement due to statement timeout" } });
    const { status, pulse } = await get();
    assert.equal(status, 500);
    assert.equal(pulse, undefined, "no pulse is told");
  });
});

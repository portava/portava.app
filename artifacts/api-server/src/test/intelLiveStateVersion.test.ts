/**
 * GET /v1/experiences/:id/live-state gives two different answers two different
 * versions, and one answer one version.
 *
 * The version (state_version, and the ETag made from it) used to be the state, the
 * number of claims, their newest observedAt and their earliest validUntil. Answers
 * that differ can share all four, and a client that asked with If-None-Match then
 * got a 304 and kept the old one:
 *   • the nightly job (lib/intelPatternScheduler) writes the patterns of every
 *     weekday and hour with the same dates, so 21:00 looked like 20:00;
 *   • the projection (lib/intelProjection) rewrites a live claim every five minutes
 *     under the same id, and with the same dates unless somebody new reported.
 *
 * WHAT RUNS HERE. The real route, the real job, the real projection writer and the
 * installed supabase-js client, over helpers/postgrestOracle. Only the clock is
 * mocked. Each case also holds what must still be answered with 304, because a
 * version that always moved would pass the other half.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/intelLiveStateVersion.test.ts
 */
import { describe, it, beforeEach, afterEach, after, mock } from "node:test";
import assert from "node:assert/strict";

import intelReadModelsRouter from "../routes/intelReadModels.js";
import { _setTestClient } from "../lib/http.js";
import { CLAIM_TYPES, PRIVACY_THRESHOLD_V1 } from "../lib/intelContracts.js";
import { runPatternLearningPass } from "../lib/intelPatternScheduler.js";
import { projectAndStore } from "../lib/intelProjection.js";
import { deriveComponents } from "../lib/intelProjectionAggregator.js";
import { invalidateFreshnessPolicyCache } from "../lib/freshnessPolicy.js";
import { _clearPromotedScopeCache } from "../lib/liveClaimRead.js";
import { mountRouterApp, type ProjectionApp } from "./helpers/fakeMapDb.js";
import { makeOracle, type OracleHandle, type Row } from "./helpers/postgrestOracle.js";

/** Enough different people for a claim to be served at all (the k-anonymity floor). */
const K = PRIVACY_THRESHOLD_V1.minUniqueActors;

const VIEWER = "61111111-1111-4111-8111-111111111111";
const TOKEN = "live-state-version-token";
const PLACE = "62222222-2222-4222-8222-222222222222";
const CROWD = "63333333-3333-4333-8333-333333333333";
const QUEUE = "64444444-4444-4444-8444-444444444444";

/** A time of day in UTC, counted in days from Friday 4 September 2026. */
const at = (day: number, time: string): Date => {
  const [hour, minute, second = "0"] = time.split(":");
  return new Date(Date.UTC(2026, 8, 4 + day, Number(hour), Number(minute), Number(second)));
};
const goTo = (day: number, time: string): void => mock.timers.setTime(at(day, time).getTime());

let app: ProjectionApp | null = null;

/** Start the route over a world that holds these rows; the previous world is closed. */
async function serve(tables: Record<string, Row[]>): Promise<OracleHandle> {
  await app?.close();
  _clearPromotedScopeCache();
  invalidateFreshnessPolicyCache();
  const on = ["intel_live_label_crowd", "intel_claim_projection_crowd", "intel_capture_quick_signal", "intel_limited_live", "intel_pattern_learning"];
  const oracle = makeOracle({
    tables: {
      profiles: [{ id: VIEWER, account_status: "active" }],
      user_account_states: [],
      places: [{ id: PLACE, moderation_status: "visible", merged_into_place_id: null }],
      feature_flags: [...on.map((flag) => ({ flag, enabled: true })), { flag: "disable_intel_live_labels", enabled: false }],
      intel_live_promoted_scopes: ["|crowd.level", "|queue.wait"].map((scope_key) => ({ scope_key, expires_at: null, withdrawn_at: null })),
      freshness_policies: CLAIM_TYPES.map((c) => ({ claim_type: c.claimType, ttl_seconds: c.ttlSeconds, note: c.note })),
      intel_claims: [],
      intel_observations: [],
      intel_historical_patterns: [],
      intel_state_snapshots: [],
      intel_state_snapshot_versions: [],
      ...tables,
    },
    // The projection upserts on this key, so a claim keeps its row and its id.
    unique: { intel_state_snapshots: ["subject_id", "zone_id", "claim_type"] },
  });
  oracle.client.auth.getUser = async (token: string) =>
    token === TOKEN
      ? { data: { user: { id: VIEWER } }, error: null }
      : { data: { user: null }, error: { message: "bad token" } };
  app = await mountRouterApp(intelReadModelsRouter, oracle.client, { token: TOKEN, userId: VIEWER });
  return oracle;
}

async function get(ifNoneMatch?: string | null) {
  const res = await fetch(`${app!.baseUrl}/api/v1/experiences/${PLACE}/live-state`, {
    headers: { Authorization: `Bearer ${TOKEN}`, ...(ifNoneMatch ? { "If-None-Match": ifNoneMatch } : {}) },
  });
  const text = await res.text();
  const body = text === "" ? null : JSON.parse(text);
  return { status: res.status, etag: res.headers.get("etag"), body, claims: (body?.claims ?? []) as Row[] };
}
type Answer = Awaited<ReturnType<typeof get>>;

const levels = (answer: Answer): unknown[] => [answer.status, answer.claims.map((c) => c.value.level).sort()];
const NOT_MODIFIED = [304, []];

describe("§19 GET /v1/experiences/:id/live-state — the version stands for the claims that are served", () => {
  beforeEach(() => { mock.timers.enable({ apis: ["Date"], now: at(0, "20:30") }); });
  afterEach(() => { mock.timers.reset(); });
  after(async () => { await app?.close(); _setTestClient(null, false); });

  it("typical: gives the next hour's and the next day's pattern to a client that holds this hour's", async () => {
    // One visit each by K people in the last four weeks, for two zones of the place.
    const visits = (day: number, hour: string, indoors: string, terrace: string): Row[] =>
      [[null, indoors], ["terrace", terrace]].flatMap(([zone_id, level]) =>
        Array.from({ length: K }, (_, i): Row => ({
          subject_id: PLACE, zone_id, claim_type: "crowd.level", value: { level },
          observed_at: at(day - 7 * ((i % 4) + 1), hour).toISOString(), actor_id: `person-${i}`, group_key: null, moderation_state: "allowed",
        })));
    const db = await serve({
      intel_observations: [
        ...visits(0, "20:15", "busy", "packed"),
        ...visits(0, "21:15", "quiet", "moderate"),
        ...visits(1, "20:15", "dead", "quiet"),
      ],
    });
    await runPatternLearningPass({ client: db.client, now: at(0, "03:00") });
    const rows = db.rows("intel_historical_patterns");
    rows.forEach((r, i) => { r.id = `65555555-5555-4555-8555-55555555555${i}`; }); // the table's default
    assert.equal(rows.length, 6);
    assert.equal(new Set(rows.map((r) => `${r.computed_at} ${r.window_days}`)).size, 1, "one night, one kind: all six have the same dates");

    const friday20 = await get();
    assert.deepEqual(levels(friday20), [200, ["busy", "packed"]]);

    goTo(0, "20:59:59");
    assert.deepEqual(levels(await get(friday20.etag)), NOT_MODIFIED, "still the same hour");
    rows.reverse(); // nothing orders the rows of one night, so the table may return them the other way round
    assert.deepEqual(levels(await get(friday20.etag)), NOT_MODIFIED, "still the same patterns");

    goTo(0, "21:00");
    assert.deepEqual(levels(await get(friday20.etag)), [200, ["moderate", "quiet"]]);
    goTo(1, "20:30");
    assert.deepEqual(levels(await get(friday20.etag)), [200, ["dead", "quiet"]]);

    goTo(7, "20:30");
    assert.deepEqual(levels(await get(friday20.etag)), NOT_MODIFIED, "a week later the same patterns answer again");
  });

  it("live: gives a claim that the projection has rewritten to a client that holds it, though nobody has reported since", async () => {
    // The row exists, so every pass updates it and the id stays.
    const db = await serve({ intel_state_snapshots: [{ id: CROWD, subject_id: PLACE, zone_id: "", claim_type: "crowd.level" }] });
    const observedAt = at(0, "20:20");
    const ttl = CLAIM_TYPES.find((c) => c.claimType === "crowd.level")!.ttlSeconds * 1000;
    const pass = () => projectAndStore(db.client, PLACE, [{
      claimType: "crowd.level", value: { level: "busy" },
      observedAt: observedAt.toISOString(), publicationAnchorAt: at(0, "20:00").toISOString(),
      distinctActors: K, distinctGroups: PRIVACY_THRESHOLD_V1.minIndependentGroups, maxGroupShare: PRIVACY_THRESHOLD_V1.maxSingleGroupShare,
      // The same evidence every time. Only its age moves, and the confidence with it.
      components: deriveComponents({
        distinctActors: K, agrees: 3, disagrees: 0, maxPresenceLevel: "P4", hasEvidence: true,
        sourceClass: "verified_firsthand", ageRatio: (Date.now() - observedAt.getTime()) / ttl, conflicting: false,
      }),
    }], { now: new Date() });

    goTo(0, "20:24");
    await pass();
    const first = await get();
    assert.deepEqual(levels(first), [200, ["busy"]]);

    // The clock alone moves `truth`, which describes the answer at `generated_at`. It must not move the version.
    goTo(0, "20:28");
    assert.deepEqual(levels(await get(first.etag)), NOT_MODIFIED, "no pass in between");
    assert.notEqual((await get()).body.truth.freshness, first.body.truth.freshness, "though a new answer would grade the freshness anew");

    goTo(0, "20:29");
    await pass();
    const second = await get(first.etag);
    assert.deepEqual(levels(second), [200, ["busy"]]);
    const [before, now] = [first.claims[0]!, second.claims[0]!];
    assert.deepEqual([now.id, now.observedAt, now.validUntil], [before.id, before.observedAt, before.validUntil], "the same row with the same dates");
    assert.ok(now.confidence < before.confidence, "and five minutes less confidence");
  });

  it("live: moves with every field of any claim that is served, and with nothing that is not", async () => {
    const minutes = (time: string) => at(0, time).toISOString();
    const crowd: Row = {
      id: CROWD, subject_id: PLACE, zone_id: "", claim_type: "crowd.level", value: { level: "busy" }, confidence: 0.8,
      source_count: 30, distinct_actors: 30, source_class: "verified_firsthand", conflict_state: "none", privacy_eligible: true,
      observed_at: minutes("20:10"), expires_at: minutes("20:55"), computed_at: minutes("20:25"),
    };
    // The newest and the first to expire, so none of the changes below reaches the dates of the whole answer.
    const queue: Row = {
      ...crowd, id: QUEUE, claim_type: "queue.wait", value: { state: "short" },
      observed_at: minutes("20:25"), expires_at: minutes("20:45"),
    };
    const seen = (answer: Answer) => answer.claims.find((c) => c.id === CROWD)!;

    const served: [change: Row, field: (c: Row) => unknown, now: unknown][] = [
      [{ value: { level: "packed" } }, (c) => c.value.level, "packed"],
      [{ confidence: 0.79 }, (c) => c.confidence, 0.79],
      [{ confidence: 0.6 }, (c) => c.state, "emerging"],
      [{ conflict_state: "contextualized" }, (c) => c.conflictState, "minor"],
      [{ conflict_state: "material" }, (c) => c.conflictState, "material"],
      [{ source_count: 100 }, (c) => c.sourceCountBucket, "many"],
      [{ source_class: "firsthand_unverified" }, (c) => c.sourceClass, "firsthand_unverified"],
      [{ observed_at: minutes("20:20"), expires_at: minutes("21:05") }, (c) => c.validUntil, minutes("21:05")],
    ];
    for (const [change, field, now] of served) {
      await serve({ intel_state_snapshots: [{ ...crowd, ...change }, queue] });
      const changed = await get();
      const db = await serve({ intel_state_snapshots: [{ ...crowd }, queue] });
      const held = await get();
      assert.notDeepEqual(field(seen(held)), now);

      Object.assign(db.rows("intel_state_snapshots")[0]!, change);
      const next = await get(held.etag);
      assert.equal(next.status, 200, JSON.stringify(change));
      assert.deepEqual(field(seen(next)), now);
      assert.deepEqual([next.etag, (await get(next.etag)).status], [changed.etag, 304], "and the same claims always have the same version");
    }

    // One more report, inside the same bucket: the exact number is withheld, so its movement is too.
    const db = await serve({ intel_state_snapshots: [{ ...crowd }, queue] });
    const held = await get();
    Object.assign(db.rows("intel_state_snapshots")[0]!, { source_count: 31, distinct_actors: 31, computed_at: minutes("20:30") });
    assert.equal((await get(held.etag)).status, 304);
  });
});

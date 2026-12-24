/**
 * GET /v1/experiences/:id/typical-patterns withholds a pattern with too few
 * people behind it.
 *
 * A row of intel_historical_patterns can stand on ONE person: the nightly job
 * (lib/intelPatternLearning, PATTERN_MINIMUMS) and the table's CHECK (migration
 * 2279) count visits and dates, and for three of the five kinds they ask for no
 * number of different people. lib/liveClaimRead.readTypicalPatterns refuses such
 * a row. This route reads the same table itself and did not, so one person's
 * weekly visits came back as a pattern of the place, with a cohort badge on it.
 *
 * WHAT RUNS HERE. The real routes, the real job and the installed supabase-js
 * client, over helpers/postgrestOracle. It keeps what the job writes, orders and
 * limits as asked, and returns only the columns a read selected. A floor over a
 * column nobody selected would withhold EVERY pattern, so the cases also hold
 * the twin that must still be returned.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/intelTypicalPatternsKAnonymity.test.ts
 */
import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";

import intelReadModelsRouter from "../routes/intelReadModels.js";
import { _setTestClient } from "../lib/http.js";
import { PRIVACY_THRESHOLD_V1 } from "../lib/intelContracts.js";
import { runPatternLearningPass } from "../lib/intelPatternScheduler.js";
import { mountRouterApp, type ProjectionApp } from "./helpers/fakeMapDb.js";
import { makeOracle, type OracleHandle, type Row } from "./helpers/postgrestOracle.js";

/** The floor, from the constant: a literal here would stop proving anything the day it moves. */
const K = PRIVACY_THRESHOLD_V1.minUniqueActors;

const VIEWER = "41111111-1111-4111-8111-111111111111";
const TOKEN = "typical-patterns-token";
const PLACE = "42222222-2222-4222-8222-222222222222";
const OTHER_PLACE = "43333333-3333-4333-8333-333333333333";

/** A Friday, 20:30 UTC. Fixed, because /live-state answers for the current weekday and hour only. */
const NOW = new Date("2026-09-04T20:30:00.000Z");
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000).toISOString();

/** A stored pattern of enough people, in the bucket NOW falls in. */
function pattern(over: Row = {}): Row {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    subject_id: PLACE,
    zone_id: null,
    claim_family: "crowd.level",
    pattern_kind: "typical_crowd_by_weekday_hour",
    time_band: "hour_20",
    dow: 5,
    value_json: { level: "busy" },
    cohort_size: 4 * K,
    distinct_contributors: K,
    distinct_dates: 8,
    window_days: 120,
    confidence: 0.6,
    source_label: "historical_pattern",
    is_invalidation: false,
    computed_at: daysAgo(1),
    ...over,
  };
}

let app: ProjectionApp | null = null;

/** Start the routes over a world that holds these rows; the previous world is closed. */
async function serve(tables: { patterns?: Row[]; observations?: Row[] }): Promise<OracleHandle> {
  await app?.close();
  const oracle = makeOracle({
    tables: {
      profiles: [{ id: VIEWER, account_status: "active" }],
      user_account_states: [],
      places: [PLACE, OTHER_PLACE].map((id) => ({ id, moderation_status: "visible", merged_into_place_id: null })),
      // Only the job is on. The Live labels stay off, so /live-state falls to the typical rung.
      feature_flags: [{ flag: "intel_pattern_learning", enabled: true }],
      intel_claims: [],
      intel_observations: tables.observations ?? [],
      intel_historical_patterns: tables.patterns ?? [],
    },
  });
  oracle.client.auth.getUser = async (token: string) =>
    token === TOKEN
      ? { data: { user: { id: VIEWER } }, error: null }
      : { data: { user: null }, error: { message: "bad token" } };
  app = await mountRouterApp(intelReadModelsRouter, oracle.client, { token: TOKEN, userId: VIEWER });
  return oracle;
}

async function get(place: string, model: "typical-patterns" | "live-state", ifNoneMatch?: string) {
  const res = await fetch(`${app!.baseUrl}/api/v1/experiences/${place}/${model}`, {
    headers: { Authorization: `Bearer ${TOKEN}`, ...(ifNoneMatch ? { "If-None-Match": ifNoneMatch } : {}) },
  });
  const text = await res.text();
  return { status: res.status, etag: res.headers.get("etag"), body: text === "" ? null : JSON.parse(text) };
}

/** The patterns the route returns for PLACE over exactly these stored rows. */
async function returned(patterns: Row[]): Promise<Row[]> {
  await serve({ patterns });
  const answer = await get(PLACE, "typical-patterns");
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body.patterns;
}

describe("§12 GET /v1/experiences/:id/typical-patterns — the k-anonymity floor", () => {
  before(() => { mock.timers.enable({ apis: ["Date"], now: NOW }); });
  after(async () => { mock.timers.reset(); await app?.close(); _setTestClient(null, false); });

  it("one person's eight visits are stored by the job and returned by no route; enough people's are returned by both", async () => {
    // Same weekday and hour, one visit a week. The job counts a visit as one
    // person on one date, so one person needs eight dates to reach its minimum.
    const visit = (place: string, person: string, weeksAgo: number): Row => ({
      subject_id: place, zone_id: null, claim_type: "crowd.level", value: { level: "busy" },
      observed_at: daysAgo(7 * weeksAgo), actor_id: person, group_key: null, moderation_state: "allowed",
    });
    const db = await serve({
      observations: [
        ...Array.from({ length: 8 }, (_, i) => visit(PLACE, "one-person", i + 1)),
        ...Array.from({ length: K }, (_, i) => visit(OTHER_PLACE, `person-${i}`, (i % 4) + 1)),
      ],
    });
    await runPatternLearningPass({ client: db.client, now: NOW });

    // Both rows are in the table, so what a route leaves out is withheld, not missing.
    assert.deepEqual(
      db.rows("intel_historical_patterns").map((r) => [r.subject_id, r.cohort_size, r.distinct_contributors]),
      [[PLACE, 8, 1], [OTHER_PLACE, K, K]],
    );

    const one = await get(PLACE, "typical-patterns");
    assert.equal(one.status, 200, JSON.stringify(one.body));
    assert.deepEqual(one.body.patterns, [], "one person's routine is not a pattern of the place");
    const oneLive = await get(PLACE, "live-state");
    assert.deepEqual([oneLive.status, oneLive.body.state, oneLive.body.claims], [200, "unknown", []]);

    const many = await get(OTHER_PLACE, "typical-patterns");
    assert.deepEqual(many.body.patterns.map((p: Row) => p.value), [{ level: "busy" }]);
    const manyLive = await get(OTHER_PLACE, "live-state");
    assert.deepEqual([manyLive.body.state, manyLive.body.claims.map((c: Row) => c.value)], ["typical", [{ level: "busy" }]]);
  });

  it("holds for every kind: the smallest row the table accepts and one person too few are withheld, the floor is returned", async () => {
    // The minimums of migration 2279's CHECK. venue_to_venue_movement is not
    // here: it is the one kind whose CHECK asks for that many people itself.
    const smallest: Row[] = [
      { pattern_kind: "typical_crowd_by_weekday_hour", cohort_size: 8, distinct_dates: 4, distinct_contributors: 1 },
      { pattern_kind: "peak_arrival_time", cohort_size: 12, distinct_dates: 6, distinct_contributors: 1 },
      { pattern_kind: "recurring_queue", claim_family: "queue.wait", cohort_size: 10, distinct_dates: 5, distinct_contributors: 1 },
      { pattern_kind: "typical_crowd_mix", claim_family: "crowd.mix", cohort_size: 15, distinct_dates: 3, distinct_contributors: 5 },
    ];
    const withPeople = (n: number) =>
      smallest.map((r) => pattern({ ...r, cohort_size: Math.max(r.cohort_size, n), distinct_contributors: n }));

    assert.deepEqual(await returned(smallest.map(pattern)), []);
    assert.deepEqual(await returned(withPeople(K - 1)), []);
    assert.deepEqual(
      (await returned(withPeople(K))).map((p) => p.pattern_kind).sort(),
      smallest.map((r) => r.pattern_kind).sort(),
    );
  });

  it("lets the latest row decide: an older row of enough people is not returned in its place", async () => {
    const otherHour = pattern({ time_band: "hour_21", value_json: { level: "moderate" }, computed_at: daysAgo(3) });
    const values = async (rows: Row[]) => (await returned(rows)).map((p) => p.value);

    assert.deepEqual(
      await values([
        otherHour,
        pattern({ value_json: { level: "quiet" }, distinct_contributors: 4 * K, computed_at: daysAgo(2) }),
        pattern({ value_json: { level: "busy" }, distinct_contributors: K - 1, computed_at: daysAgo(1) }),
      ]),
      [{ level: "moderate" }],
      "neither the latest row nor the one before it; the other hour is its own scope and stays",
    );
    assert.deepEqual(
      await values([
        pattern({ value_json: { level: "quiet" }, distinct_contributors: 1, computed_at: daysAgo(2) }),
        pattern({ value_json: { level: "busy" }, distinct_contributors: K, computed_at: daysAgo(1) }),
      ]),
      [{ level: "busy" }],
      "an older row of too few people does not hold back a newer one of enough",
    );
  });

  it("counts a row without a number as nobody", async () => {
    for (const distinct_contributors of [undefined, null, String(K)]) {
      assert.deepEqual(await returned([pattern({ distinct_contributors })]), [], `distinct_contributors: ${JSON.stringify(distinct_contributors)}`);
    }
  });

  it("leaves no trace of a withheld row: the answer is the one for a place without patterns", async () => {
    await serve({ patterns: [] });
    const none = await get(PLACE, "typical-patterns");
    assert.deepEqual([none.status, none.body.patterns], [200, []]);

    // A version that counted the withheld row, or the tombstone the job later
    // writes over it, would still say that somebody comes here regularly.
    const tooFew = pattern({ distinct_contributors: 1, computed_at: daysAgo(2) });
    const tombstone = pattern({
      id: "45555555-5555-4555-8555-555555555555", supersedes_id: tooFew.id,
      is_invalidation: true, invalidation_reason: "source_provenance_invalidated",
      value_json: {}, cohort_size: 0, distinct_contributors: 0, distinct_dates: 0, confidence: null,
    });
    for (const patterns of [[tooFew], [tooFew, tombstone]]) {
      await serve({ patterns });
      assert.deepEqual(await get(PLACE, "typical-patterns"), none); // status, ETag and the whole body
    }
  });

  it("does not answer 304 to a client that still holds the pattern once its latest row has too few people", async () => {
    const db = await serve({ patterns: [pattern({ computed_at: daysAgo(2) })] });
    const held = await get(PLACE, "typical-patterns");
    assert.equal(held.body.patterns.length, 1);
    assert.equal((await get(PLACE, "typical-patterns", held.etag!)).status, 304, "nothing has changed yet");

    db.rows("intel_historical_patterns").push(pattern({ distinct_contributors: K - 1, computed_at: daysAgo(1) }));
    const revalidated = await get(PLACE, "typical-patterns", held.etag!);
    assert.deepEqual([revalidated.status, revalidated.body?.patterns], [200, []]);
  });
});

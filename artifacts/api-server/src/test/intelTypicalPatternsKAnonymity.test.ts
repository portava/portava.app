/**
 * GET /v1/experiences/:id/typical-patterns withholds a pattern whose number of
 * contributors is below the k-anonymity floor.
 *
 * A row of intel_historical_patterns can stand on ONE person: until migration
 * 4415 the nightly job (lib/intelPatternLearning, PATTERN_MINIMUMS) and the
 * table's CHECK (2279) counted visits and dates, and for three of the five kinds
 * asked for no number of contributors. Such rows cannot be changed or deleted.
 * lib/liveClaimRead.readTypicalPatterns refuses them. This route reads the same
 * table itself and did not, so one person's eight weekly visits came back as a
 * pattern of the place.
 *
 * WHAT RUNS HERE. The real route and the installed supabase-js client, over
 * helpers/postgrestOracle; the first case also runs the real job and asks
 * /live-state. The oracle keeps what is written, orders and limits as asked, and
 * returns only the columns a read selected. A floor over a column nobody selected
 * would withhold EVERY pattern, so the cases also hold the twin that must still
 * be returned.
 *
 * The last block holds the other thing both readers leave out, over the same
 * rows: a pattern whose own window has passed.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/intelTypicalPatternsKAnonymity.test.ts
 */
import { describe, it, before, beforeEach, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";

import intelReadModelsRouter from "../routes/intelReadModels.js";
import { _setTestClient } from "../lib/http.js";
import { PRIVACY_THRESHOLD_V1 } from "../lib/intelContracts.js";
import { PATTERN_MINIMUMS, type PatternKind } from "../lib/intelPatternLearning.js";
import { runPatternLearningPass } from "../lib/intelPatternScheduler.js";
import { sourceCountBucket } from "../lib/liveClaimRead.js";
import { mountRouterApp, type ProjectionApp } from "./helpers/fakeMapDb.js";
import { makeOracle, type OracleHandle, type Row } from "./helpers/postgrestOracle.js";
import { account, consentRow, contributorRpcs, storedId } from "./helpers/storedContributors.js";

/** The floor, read from the constant so that this file moves with it. */
const K = PRIVACY_THRESHOLD_V1.minUniqueActors;

const VIEWER = "41111111-1111-4111-8111-111111111111";
const TOKEN = "typical-patterns-token";
const PLACE = "42222222-2222-4222-8222-222222222222";
const OTHER_PLACE = "43333333-3333-4333-8333-333333333333";

/** A Friday, 20:30 UTC. Fixed, because /live-state answers for the current weekday and hour only. */
const NOW = new Date("2026-09-04T20:30:00.000Z");
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000).toISOString();

/** A stored pattern at the floor, in the bucket NOW falls in. */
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

/** The row the job writes over a pattern it withdraws. */
function tombstone(over: Row = {}): Row {
  return pattern({
    id: "45555555-5555-4555-8555-555555555555",
    is_invalidation: true, invalidation_reason: "source_provenance_invalidated",
    value_json: {}, cohort_size: 0, distinct_contributors: 0, distinct_dates: 0, window_days: 0, confidence: null,
    ...over,
  });
}

let app: ProjectionApp | null = null;

/** Start the routes over a world that holds these rows; the previous world is closed. */
async function serve(tables: { patterns?: Row[]; observations?: Row[] }): Promise<OracleHandle> {
  await app?.close();
  const consent = Array.from({ length: K + 1 }, (_, i) => consentRow(account(i)));
  const oracle = makeOracle({
    rpc: contributorRpcs(consent),
    tables: {
      intel_contribution_consent: consent,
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
const values = (patterns: Row[]) => patterns.map((p) => p.value);

describe("§12 GET /v1/experiences/:id/typical-patterns — the k-anonymity floor", () => {
  before(() => { mock.timers.enable({ apis: ["Date"], now: NOW }); });
  after(async () => { mock.timers.reset(); await app?.close(); _setTestClient(null, false); });

  it("one person's eight visits, stored before the job asked for more people, are returned by no route; a pattern at the floor is returned by both", async () => {
    // Same weekday and hour, one visit a week, under the ids the table holds: they
    // change every week (migration 3002). What the job makes of them is the
    // subject of intelPatternPeople.test.ts.
    const visit = (place: string, person: number, weeksAgo: number): Row => ({
      id: `visit-${person}-${weeksAgo}`, subject_id: place, zone_id: null, claim_type: "crowd.level", value: { level: "busy" },
      observed_at: daysAgo(7 * weeksAgo), actor_id: storedId(account(person), weeksAgo), group_key: null, moderation_state: "allowed",
    });
    const db = await serve({
      patterns: [pattern({ cohort_size: 8, distinct_contributors: 1 })],
      observations: Array.from({ length: K }, (_, i) => visit(OTHER_PLACE, i + 1, (i % 4) + 1)),
    });

    // The row is in the table, so what a route leaves out is withheld, not missing.
    const one = await get(PLACE, "typical-patterns");
    assert.equal(one.status, 200, JSON.stringify(one.body));
    assert.deepEqual(one.body.patterns, [], "one person's routine is not a pattern of the place");
    const oneLive = await get(PLACE, "live-state");
    assert.deepEqual([oneLive.status, oneLive.body.state, oneLive.body.claims], [200, "unknown", []]);

    await runPatternLearningPass({ client: db.client, now: NOW });

    const many = await get(OTHER_PLACE, "typical-patterns");
    assert.deepEqual(values(many.body.patterns), [{ level: "busy" }]);
    const manyLive = await get(OTHER_PLACE, "live-state");
    assert.deepEqual([manyLive.body.state, values(manyLive.body.claims)], ["typical", [{ level: "busy" }]]);

    // Derived fields only: the number the floor compares does not leave the server.
    const [shown] = many.body.patterns;
    assert.deepEqual(Object.keys(shown).sort(), [
      "band", "claim_family", "cohort_bucket", "confidence", "dow", "pattern_kind", "source_label", "time_band", "value",
    ]);
    assert.equal(shown.cohort_bucket, sourceCountBucket(K));
  });

  it("holds for every kind: a row at the table's own minimums and one contributor too few are withheld, the floor is returned", async () => {
    // The minimums of migration 2279's CHECK, with one contributor where it asks
    // for none. venue_to_venue_movement is not here: its CHECK asks for K itself.
    const atMinimum: Row[] = [
      { pattern_kind: "typical_crowd_by_weekday_hour", cohort_size: 8, distinct_dates: 4, distinct_contributors: 1 },
      { pattern_kind: "peak_arrival_time", cohort_size: 12, distinct_dates: 6, distinct_contributors: 1 },
      { pattern_kind: "recurring_queue", claim_family: "queue.wait", zone_id: "terrace", cohort_size: 10, distinct_dates: 5, distinct_contributors: 1 },
      { pattern_kind: "typical_crowd_mix", claim_family: "crowd.mix", cohort_size: 15, distinct_dates: 1, distinct_contributors: 5 },
    ];
    const withContributors = (n: number) =>
      atMinimum.map((r) => pattern({ ...r, cohort_size: Math.max(r.cohort_size, n), distinct_contributors: n }));

    assert.deepEqual(await returned(atMinimum.map((r) => pattern(r))), []);
    assert.deepEqual(await returned(withContributors(K - 1)), []);
    assert.deepEqual(
      (await returned(withContributors(K))).map((p) => p.pattern_kind).sort(),
      atMinimum.map((r) => r.pattern_kind).sort(),
    );
  });

  it("lets the latest row decide: an older row at the floor is returned in place of neither a withheld nor a withdrawn one", async () => {
    // Another hour, weekday and zone are scopes of their own and stay.
    const others = [
      pattern({ time_band: "hour_21", value_json: { level: "moderate" }, computed_at: daysAgo(3) }),
      pattern({ dow: 6, value_json: { level: "packed" }, computed_at: daysAgo(4) }),
      pattern({ zone_id: "terrace", value_json: { level: "quiet" }, computed_at: daysAgo(5) }),
    ];
    const older = pattern({ value_json: { level: "lively" }, distinct_contributors: 4 * K, computed_at: daysAgo(2) });
    for (const latest of [pattern({ distinct_contributors: K - 1 }), tombstone()]) {
      assert.deepEqual(values(await returned([...others, older, latest])), others.map((r) => r.value_json));
    }

    // The other way round, an older row below the floor holds nothing back.
    assert.deepEqual(
      values(await returned([pattern({ value_json: { level: "lively" }, distinct_contributors: 1, computed_at: daysAgo(2) }), pattern()])),
      [{ level: "busy" }],
    );
  });

  it("returns no number from which the people or their reports can be worked out", async () => {
    // 11 of 17 people and 41 of 64: unrounded, each fraction names its own number.
    const db = await serve({ patterns: [pattern({ cohort_size: 90, distinct_contributors: 17, confidence: 11 / 17 })] });
    const said = async () => {
      const [typical] = (await get(PLACE, "typical-patterns")).body.patterns, [live] = (await get(PLACE, "live-state")).body.claims;
      return [[typical.confidence, typical.band, typical.cohort_bucket], [live.confidence, live.band, live.sourceCountBucket]];
    };
    // The bucket is of 17 people and not of 90 visits.
    assert.deepEqual(await said(), [[0.6, "likely_current", "few"], [0.6, "likely_current", "few"]]);
    assert.notEqual(sourceCountBucket(90), sourceCountBucket(17), "the premise");
    Object.assign(db.rows("intel_historical_patterns")[0]!, { distinct_contributors: 64, confidence: 41 / 64 });
    assert.deepEqual(await said(), [[0.6, "likely_current", "several"], [0.6, "likely_current", "several"]]);
  });

  it("counts a row without a number as zero", async () => {
    for (const distinct_contributors of [undefined, null, 0, String(K)]) {
      assert.deepEqual(await returned([pattern({ distinct_contributors })]), [], `distinct_contributors: ${JSON.stringify(distinct_contributors)}`);
    }
  });

  it("leaves no trace of a withheld row: the answer is the one for a place without patterns", async () => {
    await serve({ patterns: [] });
    const none = await get(PLACE, "typical-patterns");
    assert.deepEqual([none.status, none.body.patterns], [200, []]);

    // A version that counted the withheld row, or the tombstone the job later
    // writes over it, would still say that somebody comes here regularly.
    const withheld = pattern({ distinct_contributors: 1, computed_at: daysAgo(2) });
    for (const patterns of [[withheld], [withheld, tombstone()]]) {
      await serve({ patterns });
      assert.deepEqual(await get(PLACE, "typical-patterns"), none); // status, ETag and the whole body
    }
  });

  it("does not answer 304 to a client that holds a pattern which was renewed, or whose latest row is below the floor", async () => {
    const evening = { time_band: "hour_21", value_json: { level: "moderate" } };
    const db = await serve({ patterns: [pattern({ computed_at: daysAgo(3) }), pattern({ ...evening, computed_at: daysAgo(4) })] });
    const rows = db.rows("intel_historical_patterns");
    const levels = (answer: Awaited<ReturnType<typeof get>>) => [answer.status, answer.body?.patterns.map((p: Row) => p.value.level)];

    const held = await get(PLACE, "typical-patterns");
    assert.deepEqual(levels(held), [200, ["busy", "moderate"]]);
    assert.equal((await get(PLACE, "typical-patterns", held.etag!)).status, 304, "nothing has changed yet");

    // As many patterns as before: only the time of the newest one tells.
    rows.push(pattern({ value_json: { level: "quiet" }, computed_at: daysAgo(2) }));
    const renewed = await get(PLACE, "typical-patterns", held.etag!);
    assert.deepEqual(levels(renewed), [200, ["quiet", "moderate"]]);

    // The newest returned row stays the same: only the number of patterns tells.
    rows.push(pattern({ ...evening, distinct_contributors: K - 1, computed_at: daysAgo(1) }));
    assert.deepEqual(levels(await get(PLACE, "typical-patterns", renewed.etag!)), [200, ["quiet"]]);
  });
});

// ── A pattern is returned only while its window lasts ─────────────────────────
//
// lib/intelPatternLearning.patternWindowPassed, asked of both routes. That a passed
// row is left out at all, and that no older row steps in, is the last case of
// intelPatternPeople.test.ts. Here is what goes with it: where each window ends, what
// a row without a window means, and what a client is told that still holds the pattern.
describe("§12 both routes — a pattern is returned only while its window lasts", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();
  /** Move the clock. By whole weeks, because /live-state answers for the current weekday and hour only. */
  const goToWeek = (n: number): void => mock.timers.setTime(NOW.getTime() + n * 7 * DAY);
  /** The last whole week before the window of this kind ends. */
  const lastWeekOf = (kind: PatternKind): number => Math.ceil(PATTERN_MINIMUMS[kind].windowDays / 7) - 1;

  /** The twin that must still be returned: another zone is another scope. */
  const terrace = (over: Row = {}): Row => pattern({ zone_id: "terrace", value_json: { level: "moderate" }, ...over });

  /** What both routes return for PLACE at the current time. */
  async function answers() {
    const [typical, live] = [await get(PLACE, "typical-patterns"), await get(PLACE, "live-state")];
    assert.deepEqual([typical.status, live.status], [200, 200], JSON.stringify([typical.body, live.body]));
    return { typical: values(typical.body.patterns), live: values(live.body.claims), state: live.body.state };
  }
  /** The answer when these are the patterns that hold. */
  const both = (...held: unknown[]) => ({ typical: held, live: held, state: held.length > 0 ? "typical" : "unknown" });

  before(() => { app = null; }); // the block above has closed its own
  beforeEach(() => { mock.timers.enable({ apis: ["Date"], now: NOW }); });
  afterEach(() => { mock.timers.reset(); });
  after(async () => { await app?.close(); _setTestClient(null, false); });

  it("gives each kind its own window: returned to its last millisecond, left out from its end on", async () => {
    for (const [pattern_kind, { windowDays }] of Object.entries(PATTERN_MINIMUMS)) {
      const aged = (ms: number) => pattern({ pattern_kind, window_days: windowDays, computed_at: ago(ms) });
      await serve({ patterns: [aged(windowDays * DAY - 1)] });
      assert.deepEqual(await answers(), both({ level: "busy" }), `${pattern_kind}: a millisecond short of ${windowDays} days`);
      await serve({ patterns: [aged(windowDays * DAY)] });
      assert.deepEqual(await answers(), both(), `${pattern_kind}: ${windowDays} days old`);
    }
  });

  it("reads window_days = 0, the column's default, as no window at all: such a row is never returned", async () => {
    // Not even in the instant it was computed, when 0 days have only just begun.
    for (const window_days of [0, null, undefined]) {
      for (const computed_at of [ago(0), ago(DAY)]) {
        await serve({ patterns: [pattern({ window_days, computed_at }), terrace()] });
        assert.deepEqual(await answers(), both({ level: "moderate" }), `window_days ${window_days}, computed at ${computed_at}`);
      }
    }
  });

  it("leaves out a row without a readable date, and only that row", async () => {
    await serve({ patterns: [pattern({ computed_at: "infinity" }), terrace()] }); // a timestamptz can be that
    assert.deepEqual(await answers(), both({ level: "moderate" }));
  });

  it("takes only its own scope with it, and holds back no newer row", async () => {
    // By its own numbers the older row still holds, so a reader that dropped passed
    // rows first and took the latest of the rest would return it.
    const older = pattern({ value_json: { level: "quiet" }, window_days: 365, computed_at: daysAgo(200) });
    await serve({ patterns: [older, pattern({ computed_at: daysAgo(121) }), terrace()] });
    assert.deepEqual(await answers(), both({ level: "moderate" }));

    await serve({ patterns: [pattern({ value_json: { level: "quiet" }, computed_at: daysAgo(121) }), pattern()] });
    assert.deepEqual(await answers(), both({ level: "busy" }));
  });

  it("does not answer 304 to a client that holds a pattern whose window has passed, though no row was written", async () => {
    // Two patterns of one night. The queue's window is the shorter one.
    await serve({
      patterns: [
        pattern({ computed_at: ago(0) }),
        pattern({
          claim_family: "queue.wait", pattern_kind: "recurring_queue", value_json: { state: "long" },
          window_days: PATTERN_MINIMUMS.recurring_queue.windowDays, computed_at: ago(0),
        }),
      ],
    });
    for (const model of ["typical-patterns", "live-state"] as const) {
      const shown = (answer: Awaited<ReturnType<typeof get>>) =>
        [answer.status, values((model === "live-state" ? answer.body?.claims : answer.body?.patterns) ?? [])];
      goToWeek(0);
      const first = await get(PLACE, model);
      assert.equal((shown(first)[1] as unknown[]).length, 2);

      goToWeek(lastWeekOf("recurring_queue"));
      assert.equal((await get(PLACE, model, first.etag!)).status, 304, `${model}: both windows still last, nothing has changed`);

      goToWeek(lastWeekOf("recurring_queue") + 1);
      const second = await get(PLACE, model, first.etag!);
      assert.deepEqual(shown(second), [200, [{ level: "busy" }]], `${model}: the queue's window has passed`);

      goToWeek(lastWeekOf("typical_crowd_by_weekday_hour") + 1);
      assert.deepEqual(shown(await get(PLACE, model, second.etag!)), [200, []], `${model}: both windows have passed`);
    }
  });

  it("keeps a passed row out of the version too: the answer is the one for a place that never had it", async () => {
    const lasting = pattern({ computed_at: daysAgo(100) });
    // Newer than the row that is returned, so a version that counted it would show its date.
    const passed = terrace({ window_days: 90, computed_at: daysAgo(91) });

    for (const [stored, never] of [[[lasting, passed], [lasting]], [[passed], []]] as Row[][][]) {
      await serve({ patterns: stored! });
      const answer = await get(PLACE, "typical-patterns");
      assert.deepEqual(values(answer.body.patterns), never!.map((r) => r.value_json));
      await serve({ patterns: never! });
      assert.deepEqual(answer, await get(PLACE, "typical-patterns")); // status, ETag and the whole body
    }
  });
});

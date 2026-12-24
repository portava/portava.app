/**
 * A typical pattern is returned while its window lasts, and by no route after it.
 *
 * A row of intel_historical_patterns holds for `window_days` from `computed_at`.
 * The nightly job (lib/intelPatternScheduler) writes a newer row while enough
 * people keep reporting, and a tombstone when a source claim was retracted,
 * superseded or rejected. Where people simply stop reporting it writes nothing,
 * so the last row stays the latest one, and both readers returned it for ever.
 * They now judge its age by one rule: lib/liveClaimRead.patternValidUntil.
 *
 * WHAT RUNS HERE. The real routes, the real job and the installed supabase-js
 * client, over helpers/postgrestOracle, as in intelTypicalPatternsKAnonymity.
 * Only the clock is mocked. An expired row stays in the table, so what a route
 * leaves out is withheld, not missing. A rule that withheld every row would pass
 * that half, so each case also holds a row that must still be returned.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/intelTypicalPatternsExpiry.test.ts
 */
import { describe, it, beforeEach, afterEach, after, mock } from "node:test";
import assert from "node:assert/strict";

import intelReadModelsRouter from "../routes/intelReadModels.js";
import { _setTestClient } from "../lib/http.js";
import { PRIVACY_THRESHOLD_V1 } from "../lib/intelContracts.js";
import { PATTERN_MINIMUMS, type PatternKind } from "../lib/intelPatternLearning.js";
import { runPatternLearningPass } from "../lib/intelPatternScheduler.js";
import { mountRouterApp, type ProjectionApp } from "./helpers/fakeMapDb.js";
import { makeOracle, type OracleHandle, type Row } from "./helpers/postgrestOracle.js";

/** Enough different people for a pattern to be returned at all (the k-anonymity floor). */
const K = PRIVACY_THRESHOLD_V1.minUniqueActors;

const VIEWER = "51111111-1111-4111-8111-111111111111";
const TOKEN = "pattern-expiry-token";
const PLACE = "52222222-2222-4222-8222-222222222222";

const DAY = 24 * 60 * 60 * 1000;
/** A Friday, 20:30 UTC. Every case starts here. */
const NOW = new Date("2026-09-04T20:30:00.000Z");
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();

/** Move the clock. By whole weeks, because /live-state answers for the current weekday and hour only. */
const goToWeek = (n: number): void => mock.timers.setTime(NOW.getTime() + n * 7 * DAY);
/** The last whole week inside the window the job writes for this kind; the week after it is outside. */
const lastWeekOf = (kind: PatternKind): number => Math.floor(PATTERN_MINIMUMS[kind].windowDays / 7);

/** A stored pattern of enough people, in the weekday and hour NOW falls in. */
function pattern(over: Row = {}): Row {
  return {
    id: "54444444-4444-4444-8444-444444444444",
    subject_id: PLACE,
    zone_id: null,
    claim_family: "crowd.level",
    pattern_kind: "typical_crowd_by_weekday_hour",
    time_band: "hour_20",
    dow: 5,
    value_json: { level: "busy" },
    cohort_size: 2 * K,
    distinct_contributors: K,
    distinct_dates: 8,
    window_days: PATTERN_MINIMUMS.typical_crowd_by_weekday_hour.windowDays,
    confidence: 0.6,
    source_label: "historical_pattern",
    is_invalidation: false,
    computed_at: ago(0),
    ...over,
  };
}

/** The twin that must still be returned: another zone is another scope. */
const terrace = (over: Row = {}): Row => pattern({ zone_id: "terrace", value_json: { level: "moderate" }, ...over });

let app: ProjectionApp | null = null;

/** Start the routes over a world that holds these rows; the previous world is closed. */
async function serve(tables: { patterns?: Row[]; observations?: Row[] }): Promise<OracleHandle> {
  await app?.close();
  const oracle = makeOracle({
    tables: {
      profiles: [{ id: VIEWER, account_status: "active" }],
      user_account_states: [],
      places: [{ id: PLACE, moderation_status: "visible", merged_into_place_id: null }],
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

const MODELS = ["typical-patterns", "live-state"] as const;
type Model = (typeof MODELS)[number];

async function get(model: Model, ifNoneMatch?: string | null) {
  const res = await fetch(`${app!.baseUrl}/api/v1/experiences/${PLACE}/${model}`, {
    headers: { Authorization: `Bearer ${TOKEN}`, ...(ifNoneMatch ? { "If-None-Match": ifNoneMatch } : {}) },
  });
  const text = await res.text();
  const body = text === "" ? null : JSON.parse(text);
  const rows: Row[] | undefined = model === "live-state" ? body?.claims : body?.patterns;
  return { status: res.status, etag: res.headers.get("etag"), body, values: rows?.map((r) => r.value) };
}

/** What both routes return for PLACE at the current time. */
async function answers() {
  const [typical, live] = [await get("typical-patterns"), await get("live-state")];
  assert.deepEqual([typical.status, live.status], [200, 200], JSON.stringify([typical.body, live.body]));
  return { typical: typical.values, live: live.values, state: live.body.state };
}
/** The answer when these are the patterns that hold. */
const both = (...values: unknown[]) => ({ typical: values, live: values, state: values.length > 0 ? "typical" : "unknown" });

describe("§12 a typical pattern is returned only while its window lasts", () => {
  beforeEach(() => { mock.timers.enable({ apis: ["Date"], now: NOW }); });
  afterEach(() => { mock.timers.reset(); });
  after(async () => { await app?.close(); _setTestClient(null, false); });

  it("where people stop reporting, both routes return the job's last pattern until its window ends, and neither after it", async () => {
    // One visit each by K people at this weekday and hour, on the last four Fridays.
    const db = await serve({
      observations: Array.from({ length: K }, (_, i): Row => ({
        subject_id: PLACE, zone_id: null, claim_type: "crowd.level", value: { level: "busy" },
        observed_at: ago(7 * DAY * ((i % 4) + 1)), actor_id: `person-${i}`, group_key: null, moderation_state: "allowed",
      })),
    });
    const night = () => runPatternLearningPass({ client: db.client, now: new Date() });
    await night();
    assert.deepEqual(await answers(), both({ level: "busy" }));

    const lastWeek = lastWeekOf("typical_crowd_by_weekday_hour");
    goToWeek(lastWeek);
    await night();
    assert.deepEqual(await answers(), both({ level: "busy" }), "still inside the window");

    for (const week of [lastWeek + 1, 2 * 52]) {
      goToWeek(week);
      await night();
      assert.deepEqual(await answers(), both(), `week ${week}: nobody has reported here for longer than the window`);
    }

    // The job never retired it: the table holds the one row of the first night and no
    // tombstone, so nothing but its age can have taken the pattern out of the answers.
    assert.deepEqual(
      db.rows("intel_historical_patterns").map((r) => [r.is_invalidation ?? false, r.computed_at, r.window_days]),
      [[false, NOW.toISOString(), PATTERN_MINIMUMS.typical_crowd_by_weekday_hour.windowDays]],
    );
  });

  it("gives each kind its own window: returned in its last millisecond, left out in the next", async () => {
    for (const [pattern_kind, { windowDays }] of Object.entries(PATTERN_MINIMUMS)) {
      const aged = (ms: number) => pattern({ pattern_kind, window_days: windowDays, computed_at: ago(ms) });

      await serve({ patterns: [aged(windowDays * DAY)] });
      assert.deepEqual(await answers(), both({ level: "busy" }), `${pattern_kind}: ${windowDays} days old`);
      assert.equal((await get("live-state")).body.valid_until, NOW.toISOString(), "the date /live-state gives is the end the rule uses");

      await serve({ patterns: [aged(windowDays * DAY + 1)] });
      assert.deepEqual(await answers(), both(), `${pattern_kind}: a millisecond older than ${windowDays} days`);
    }
  });

  it("lets the latest row decide: when it has expired, no older row is returned in its place", async () => {
    // By its own numbers the older row still holds, so a reader that dropped expired
    // rows first and took the latest of the rest would return it.
    const older = pattern({ value_json: { level: "quiet" }, window_days: 365, computed_at: ago(200 * DAY) });

    await serve({ patterns: [older, pattern({ window_days: 120, computed_at: ago(121 * DAY) }), terrace()] });
    assert.deepEqual(await answers(), both({ level: "moderate" }), "the other zone is its own scope and stays");

    // The job writes no window_days on a tombstone, so it holds the default, 0. That
    // must not expire the tombstone itself and bring the retired pattern back.
    const tombstone = pattern({
      is_invalidation: true, invalidation_reason: "source_provenance_invalidated", value_json: {}, confidence: null,
      cohort_size: 0, distinct_contributors: 0, distinct_dates: 0, window_days: 0, computed_at: ago(199 * DAY),
    });
    await serve({ patterns: [older, tombstone, terrace()] });
    assert.deepEqual(await answers(), both({ level: "moderate" }));

    // The other way round, an expired older row does not hold back a newer one.
    await serve({ patterns: [pattern({ value_json: { level: "quiet" }, window_days: 120, computed_at: ago(121 * DAY) }), pattern()] });
    assert.deepEqual(await answers(), both({ level: "busy" }));
  });

  it("reads window_days = 0, the column's default, as no window stated: such a row is never returned", async () => {
    // Not even in the instant it was computed, when 0 days have not yet passed.
    for (const window_days of [0, null, undefined]) {
      for (const computed_at of [ago(0), ago(DAY)]) {
        await serve({ patterns: [pattern({ window_days, computed_at }), terrace({ window_days: 1 })] });
        assert.deepEqual(await answers(), both({ level: "moderate" }), `window_days ${window_days}, computed at ${computed_at}`);
      }
    }
  });

  it("leaves out a row whose end cannot be told, and only that row", async () => {
    // The table accepts both: a date that is no date, and an end past the last one JavaScript can hold.
    for (const over of [{ computed_at: "infinity" }, { window_days: 2 ** 31 - 1 }]) {
      await serve({ patterns: [pattern(over), terrace()] });
      assert.deepEqual(await answers(), both({ level: "moderate" }), JSON.stringify(over));
    }
  });

  it("does not answer 304 to a client that holds an expired pattern, though no row was written", async () => {
    // Two patterns of one night. The queue's window is the shorter one.
    await serve({
      patterns: [
        pattern(),
        pattern({
          claim_family: "queue.wait", pattern_kind: "recurring_queue", value_json: { state: "long" },
          window_days: PATTERN_MINIMUMS.recurring_queue.windowDays,
        }),
      ],
    });
    for (const model of MODELS) {
      goToWeek(0);
      const first = await get(model);
      assert.equal(first.values?.length, 2);

      goToWeek(lastWeekOf("recurring_queue"));
      assert.equal((await get(model, first.etag)).status, 304, `${model}: both windows still last, nothing has changed`);

      goToWeek(lastWeekOf("recurring_queue") + 1);
      const second = await get(model, first.etag);
      assert.deepEqual([second.status, second.values], [200, [{ level: "busy" }]], `${model}: the queue's window has ended`);

      goToWeek(lastWeekOf("typical_crowd_by_weekday_hour") + 1);
      const third = await get(model, second.etag);
      assert.deepEqual([third.status, third.values], [200, []], `${model}: both windows have ended`);
    }
  });

  it("keeps an expired row out of the version too: the answer is the one for a place that never had it", async () => {
    const lasting = pattern({ window_days: 120, computed_at: ago(100 * DAY) });
    // Newer than the row that is returned, so a version that counted it would show its date.
    const expired = terrace({ window_days: 90, computed_at: ago(91 * DAY) });

    for (const [stored, never] of [[[lasting, expired], [lasting]], [[expired], []]]) {
      await serve({ patterns: stored });
      const answer = await get("typical-patterns");
      assert.deepEqual(answer.values, never.map((r) => r.value_json));
      await serve({ patterns: never });
      assert.deepEqual(answer, await get("typical-patterns")); // status, ETag and the whole body
    }
  });
});

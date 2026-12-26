/**
 * Typical patterns count people: 4424_intel_pattern_cohorts.sql and 4425_intel_pattern_min_contributors.sql.
 *
 * In a clone of the harness database. The contributor ids are the ones migration 3002's own function makes, one per
 * account and week. The nightly job, both routes that return patterns and the installed supabase-js client are the real
 * ones; the bridge turns each request into SQL that runs as service_role. The clock is fixed, so every visit is on the
 * same weekday at the same hour.
 *
 * Run: scripts/local-db/up.sh, then
 *      LOCAL_DB_URL=… node --import tsx/esm --test src/test/db/intelPatternCohorts.db.test.ts
 */
import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, useDatabase } from "./localDb.ts";
import { migration, rollback } from "./proposalFixtures.ts";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.ts";
import { _clearTestClient } from "../../lib/http.ts";
import intelReadModelsRouter from "../../routes/intelReadModels.ts";
import { PRIVACY_THRESHOLD_V1 } from "../../lib/intelContracts.ts";
import { PATTERN_KINDS, PATTERN_MINIMUMS } from "../../lib/intelPatternLearning.ts";
import { runPatternLearningPass } from "../../lib/intelPatternScheduler.ts";
import { mountRouterApp, type ProjectionApp } from "../helpers/fakeMapDb.ts";
import { countCohorts } from "../helpers/storedContributors.ts";

const K = PRIVACY_THRESHOLD_V1.minUniqueActors;
const CLONE = `pattern_people_${process.pid}`, VIEWER = randomUUID();
const urlFor = (db: string) => LOCAL_DB_URL.replace(/\/[^/?]*(\?.*)?$/, `/${db}$1`);

/** A Friday, 20:30 UTC. Visits are whole weeks before it. */
const NOW = new Date("2026-09-04T20:30:00.000Z"), DAY_MS = 86_400_000;
const [ONE, TWO, ENOUGH] = [randomUUID(), randomUUID(), randomUUID()];
const account = (n: number) => `md5('pattern person ${n}')::uuid`;

interface Visit { place?: string; person: number; weeksAgo: number; level?: string; minutes?: number }
/** Reports as the table holds them: the id is 3002's for that account in that week. */
const visitsSql = (visits: Visit[]) => `
SET session_replication_role = replica;
INSERT INTO public.intel_observations (actor_id, subject_kind, subject_id, claim_type, value, source_class, capture_surface, moderation_state, observed_at, received_at, idempotency_key) VALUES
${visits.map((v) => {
  const at = `'${new Date(NOW.getTime() - v.weeksAgo * 7 * DAY_MS + (v.minutes ?? 0) * 60_000).toISOString()}'::timestamptz`;
  return `(public.intel_contributor_token(${account(v.person)}, ${at}), 'experience', '${v.place ?? ENOUGH}', 'crowd.level', '{"level":"${v.level ?? "busy"}"}', 'firsthand_unverified', 'quick_signal', 'allowed', ${at}, ${at}, '${randomUUID()}')`;
}).join(",\n")};
RESET session_replication_role;`;
const weekly = (place: string, people: number, weeks: number, first: number): Visit[] =>
  Array.from({ length: people * weeks }, (_, i) => ({ place, person: first + Math.floor(i / weeks), weeksAgo: (i % weeks) + 1 }));
/** `n` people, one visit each, over four weeks: the fewest dates the job accepts. */
const once = (place: string, n: number, first: number): Visit[] => Array.from({ length: n }, (_, i) => ({ place, person: first + i, weeksAgo: (i % 4) + 1 }));

/** The function's answer for these visits, each group named by its number. */
function cohorts(groups: Visit[][], values: string[] = ["busy", "quiet"]): number[][] {
  const all = groups.flatMap((g, i) => g.map((v) => ({ ...v, group: i })));
  const at = (v: Visit) => `'${new Date(NOW.getTime() - v.weeksAgo * 7 * DAY_MS + (v.minutes ?? 0) * 60_000).toISOString()}'::timestamptz`;
  return JSON.parse(exec(`SET LOCAL ROLE service_role;
    SELECT to_json(public.intel_pattern_cohorts(ARRAY[${all.map((v) => v.group)}]::integer[], ARRAY[${all.map((v) => `public.intel_contributor_token(${account(v.person)}, ${at(v)})`)}]::uuid[],
      ARRAY[${all.map((v) => values.indexOf(v.level ?? "busy"))}]::integer[], ARRAY[${all.map(at)}]));`, { single: true }).join("")) as number[][];
}

const CHECK = "intel_historical_patterns_min_cohort";
const checkText = () => scalar(`SELECT translate(pg_get_constraintdef(oid), chr(10), ' ') FROM pg_constraint WHERE conname = '${CHECK}'`);
const patterns = () => rows<{ subject_id: string; distinct_contributors: number; is_invalidation: boolean; cohort_size: number }>(
  "SELECT subject_id, distinct_contributors, is_invalidation, cohort_size FROM public.intel_historical_patterns ORDER BY computed_at, subject_id");
/** One stored row, in the bucket NOW falls in. Refused rows throw. */
const storePattern = (place: string, over: Record<string, string> = {}) => {
  const row: Record<string, string> = { subject_id: `'${place}'`, claim_family: "'crowd.level'", pattern_kind: "'typical_crowd_by_weekday_hour'", time_band: "'hour_20'", dow: "5",
    value_json: `'{"level":"busy"}'`, cohort_size: "16", distinct_contributors: "16", distinct_dates: "8", window_days: "120", confidence: "0.6", computed_at: `'${new Date(NOW.getTime() - DAY_MS).toISOString()}'`, ...over };
  exec(`INSERT INTO public.intel_historical_patterns (${Object.keys(row)}) VALUES (${Object.values(row)});`);
};

describe("typical patterns count people, over migration 3002's own contributor ids", { skip: !HAVE_DB, timeout: 240_000 }, () => {
  let pool: pg.Pool, client: any, app: ProjectionApp;
  const admin = (sql: string) => { useDatabase(urlFor("postgres")); try { exec(sql, { timeoutMs: 180_000 }); } finally { useDatabase(urlFor(CLONE)); } };
  const pass = (nights = 0) => runPatternLearningPass({ client, now: new Date(NOW.getTime() + nights * DAY_MS) });

  /** What each route says about a place now. */
  async function shown(place: string): Promise<{ typical: string[]; live: string }> {
    const get = async (model: string) => {
      const res = await fetch(`${app.baseUrl}/api/v1/experiences/${place}/${model}`, { headers: { Authorization: "Bearer me" } });
      const body: any = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      return body;
    };
    return { typical: (await get("typical-patterns")).patterns.map((p: any) => p.value.level), live: (await get("live-state")).state };
  }
  const SHOWN = { typical: ["busy"], live: "typical" }, WITHHELD = { typical: [], live: "unknown" };

  before(async () => {
    admin(`DROP DATABASE IF EXISTS "${CLONE}";`);
    admin(`CREATE DATABASE "${CLONE}" TEMPLATE "${new URL(LOCAL_DB_URL).pathname.slice(1)}";`);
    exec(`INSERT INTO auth.users (id, email) VALUES ('${VIEWER}', 'viewer@local.test'); INSERT INTO public.profiles (id, handle, name) VALUES ('${VIEWER}', 'pp_${VIEWER.slice(0, 8)}', 'Ana') ON CONFLICT (id) DO NOTHING;
      SET session_replication_role = replica;
      INSERT INTO public.places (id, name, normalized_name) VALUES ${[ONE, TWO, ENOUGH].map((p, i) => `('${p}', 'Place ${i}', 'place ${i}')`)};
      UPDATE public.feature_flags SET enabled = (flag = 'intel_pattern_learning');`);
    // Each week's pepper comes with its first report, long before anybody counts.
    exec(`SELECT public.intel_contributor_token(${account(1)}, t) FROM generate_series('${NOW.toISOString()}'::timestamptz - interval '26 weeks', '${NOW.toISOString()}', '7 days') t;`);
    pool = new pg.Pool({ connectionString: urlFor(CLONE), max: 4 });
    const engine: BridgeEngine = {
      query: async (sql) => (await pool.query(sql)).rows,
      async request(statements, role, claims) {
        const c = await pool.connect();
        try {
          await c.query(`BEGIN; SET LOCAL ROLE ${role}; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
          let out: pg.QueryResult | undefined;
          for (const one of statements) out = await c.query(one);
          await c.query("COMMIT");
          const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
          return typeof v === "string" ? v : JSON.stringify(v ?? null);
        } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
      },
    };
    client = makeBridge(engine, { url: "https://pattern-people.invalid", tokens: () => ({ me: VIEWER }) }).client;
    app = await mountRouterApp(intelReadModelsRouter, client, { token: "me", userId: VIEWER });
    mock.timers.enable({ apis: ["Date"], now: NOW });
  });
  after(async () => {
    mock.timers.reset();
    await app?.close();
    _clearTestClient();
    await pool?.end();
    admin(`DROP DATABASE IF EXISTS "${CLONE}" WITH (FORCE);`);
  });
  beforeEach(() => {
    exec(`SET session_replication_role = replica;
      DELETE FROM public.intel_historical_patterns; DELETE FROM public.intel_observations; DELETE FROM public.intel_contribution_consent;
      INSERT INTO public.intel_contribution_consent (user_id, enabled, consent_version, consented_at)
        SELECT md5('pattern person ' || n)::uuid, true, 'intel_contributions_v1', '2026-01-01' FROM generate_series(1, 60) n;`);
    exec(rollback(4425)); // each case says which of the two it needs
    exec(migration(4424));
  });

  it("the function counts people and visits, one vote each, and says nothing about a group with too few people", () => {
    // Two people share no id and one person has another id every week, or the rest would prove nothing.
    assert.equal(scalar(`SELECT count(DISTINCT public.intel_contributor_token(${account(1)}, t)) FROM generate_series('2026-05-01'::timestamptz, '2026-08-07', '7 days') t`), String(K));

    // One person fifteen times, two people eight times each, one too few, and enough, where person 1 also comes back twice.
    const back: Visit[] = [{ person: 1, weeksAgo: 5 }, { person: 1, weeksAgo: 5, minutes: 9 }];
    assert.deepEqual(cohorts([weekly(ONE, 1, K, 1), weekly(ONE, 2, 8, 2), once(ONE, K - 1, 1), [...once(ONE, K, 1), ...back]]), [[3, K, K + 1, K + 2, 5, 0, K]]);
    assert.deepEqual(cohorts([once(ONE, K - 1, 1)]), []);

    // Eight people say quiet once. The seven others say busy three times each, and one of the eight said busy before.
    const votes = [...once(ONE, 8, 1).map((v) => ({ ...v, level: "quiet" })), ...weekly(ONE, 7, 3, 9), { person: 1, weeksAgo: 9 }];
    assert.deepEqual(cohorts([votes]), [[0, K, 30, 30, 5, 1, 8]]);
    // Of equals the first value number, whatever the order of the reports.
    const tie = Array.from({ length: K + 1 }, (_, i): Visit => ({ person: i + 1, weeksAgo: 1, level: i % 2 ? "busy" : "quiet" }));
    assert.deepEqual([cohorts([tie]), cohorts([[...tie].reverse()])].map((c) => c[0]!.slice(5)), [[0, 8], [0, 8]]);
  });

  it("the function counts consent as it is now, and by the same rule as 3310", () => {
    const group = once(ONE, K, 1);
    for (const ends of ["enabled = false, withdrawn_at = now()", "withdrawn_at = now()"]) {
      const before = scalar(`SELECT array_length(public.intel_consented_contributor_tokens(ARRAY[public.intel_contributor_token(${account(1)}, '${NOW.toISOString()}')]), 1)`);
      assert.deepEqual([before, cohorts([group]).length], ["1", 1]);
      exec(`SET session_replication_role = replica; UPDATE public.intel_contribution_consent SET ${ends} WHERE user_id = ${account(1)};`);
      const now = scalar(`SELECT coalesce(array_length(public.intel_consented_contributor_tokens(ARRAY[public.intel_contributor_token(${account(1)}, '${NOW.toISOString()}')]), 1), 0)`);
      assert.deepEqual([now, cohorts([group]).length], ["0", 0], ends);
      exec(`SET session_replication_role = replica; UPDATE public.intel_contribution_consent SET enabled = true, withdrawn_at = NULL WHERE user_id = ${account(1)};`);
    }
    // An account that is gone, and an id nobody has.
    exec(`SET session_replication_role = replica; DELETE FROM public.intel_contribution_consent WHERE user_id = ${account(2)};`);
    assert.deepEqual(cohorts([group]), []);
  });

  it("the stand-in that the ordinary tests count with gives the function's answers", () => {
    exec(`SET session_replication_role = replica; UPDATE public.intel_contribution_consent SET withdrawn_at = now() WHERE user_id IN (${[1, 2, 3, 4, 5].map(account)});`);
    let seed = 7; // the same groups in every run
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const values = ["busy", "quiet", "packed"];
    const groups = Array.from({ length: 30 }, () => Array.from({ length: 14 + random(60) }, (): Visit =>
      ({ person: 1 + random(24), weeksAgo: 1 + random(9), minutes: random(3) * 10, level: values[random(3)]! })));
    const flat = groups.flatMap((g, i) => g.map((v) => ({ ...v, group: i })));
    const expected = countCohorts({
      p_group: flat.map((v) => v.group), p_contributor: flat.map((v) => `${v.person} ${v.weeksAgo}`), p_value: flat.map((v) => values.indexOf(v.level!)),
      p_at: flat.map((v) => new Date(NOW.getTime() - v.weeksAgo * 7 * DAY_MS + v.minutes! * 60_000).toISOString()),
    }, (id) => Number(id.split(" ")[0]) > 5 ? id.split(" ")[0] : undefined);
    assert.ok(expected.length > 5 && expected.length < groups.length - 5, `both kinds of group (${expected.length} of ${groups.length})`);
    assert.deepEqual(cohorts(groups, values), expected);
  });

  it("only the server may call the function, it refuses arrays that do not match, and it stores nothing", () => {
    const call = "SELECT public.intel_pattern_cohorts(ARRAY[1], ARRAY[gen_random_uuid()], ARRAY[0], ARRAY[now()])";
    for (const role of ["anon", "authenticated"]) assert.match(psql(`SET ROLE ${role}; ${call}`).stderr, /permission denied for function intel_pattern_cohorts/);
    assert.equal(scalar(`SET ROLE service_role; ${call}`), "{}");
    assert.match(psql("SELECT public.intel_pattern_cohorts(ARRAY[1,1], ARRAY[gen_random_uuid()], ARRAY[0], ARRAY[now()])").stderr, /differ in length/);
    assert.match(psql("SELECT public.intel_pattern_cohorts(array_fill(1, ARRAY[200001]), array_fill(gen_random_uuid(), ARRAY[200001]), array_fill(0, ARRAY[200001]), array_fill(now(), ARRAY[200001]))").stderr, /200001 reports in one call/);
    // A week in which nobody reported gets no pepper from being asked about.
    const peppers = () => scalar("SELECT count(*) FROM public.intel_contributor_pepper");
    const before = peppers();
    assert.notEqual(before, "0");
    scalar("SELECT public.intel_pattern_cohorts(ARRAY[1], ARRAY[gen_random_uuid()], ARRAY[0], ARRAY['2031-01-01'::timestamptz])");
    assert.equal(peppers(), before);
  });

  it("one person's fifteen weekly visits and two people's eight each are returned by no route; fifteen people's are, until one withdraws", async () => {
    exec(visitsSql([...weekly(ONE, 1, K, 1), ...weekly(TWO, 2, 8, 2), ...once(ENOUGH, K, 10)]));
    // What the job stored before it counted people. Both rows pass the floor.
    for (const place of [ONE, TWO]) storePattern(place, { distinct_contributors: String(K) });
    assert.deepEqual([await shown(ONE), await shown(TWO)], [SHOWN, SHOWN], "the premise");

    assert.deepEqual(await pass(), { skipped: false, reason: null, observations: 2 * K + 16, patternsWritten: 1, invalidationsWritten: 2 });
    assert.deepEqual([await shown(ONE), await shown(TWO), await shown(ENOUGH)], [WITHHELD, WITHHELD, SHOWN]);
    assert.deepEqual(patterns().filter((p) => p.subject_id === ENOUGH).map((p) => [p.distinct_contributors, p.cohort_size]), [[K, K]]);

    exec(`SET session_replication_role = replica; UPDATE public.intel_contribution_consent SET enabled = false, withdrawn_at = now() WHERE user_id = ${account(10)};`);
    await pass(1);
    assert.deepEqual(await shown(ENOUGH), WITHHELD, "one of exactly enough people is gone");
    assert.equal((await pass(2)).invalidationsWritten, 0, "and is not withdrawn again every night");
  });

  it("without the function the job writes nothing, and says why", async () => {
    exec(rollback(4424));
    exec(visitsSql(once(ENOUGH, K, 1)));
    storePattern(TWO);
    const { reason, patternsWritten, invalidationsWritten } = await pass();
    assert.deepEqual([reason, patternsWritten, invalidationsWritten, patterns().length], ["people_uncounted", 0, 0, 1]);
  });

  it("4425 refuses while an older job still writes, and applies after one pass of this one", async () => {
    const before = checkText();
    storePattern(ONE, { distinct_contributors: "2", computed_at: "now() - interval '1 day'" });
    assert.match(psql(migration(4425)).stderr, /1 scope\(s\) end in a pattern with fewer than 15 contributors/);
    assert.equal(checkText(), before, "nothing is left half done");

    // The pass as it would run now: the tombstone it writes is newer than the row.
    await runPatternLearningPass({ client, now: new Date(Number(scalar("SELECT floor(extract(epoch FROM now()) * 1000)"))) });
    exec(migration(4425));
    assert.match(checkText()!, /distinct_contributors >= 15.*NOT VALID$/);
    // An older row, of a job that no longer runs, does not stop it.
    exec(rollback(4425));
    storePattern(TWO, { distinct_contributors: "2", computed_at: "now() - interval '4 days'" });
    exec(migration(4425));
    exec(migration(4425)); // a second time changes nothing
  });

  it("4425 asks for the job's minimums, for every kind, and its rollback for those of 2279", () => {
    const before = checkText();
    exec(migration(4425));
    for (const kind of PATTERN_KINDS) {
      const min = PATTERN_MINIMUMS[kind];
      assert.equal(min.minContributors, K, kind);
      const store = (people: number, dates: number) => storePattern(ONE, {
        pattern_kind: `'${kind}'`, cohort_size: String(Math.max(min.minCohort, people)), distinct_contributors: String(people), distinct_dates: String(dates) });
      store(K, min.minDates);
      assert.throws(() => store(K - 1, min.minDates), new RegExp(CHECK), `${kind}: one person too few`);
      if (min.minDates > 0) assert.throws(() => store(K, min.minDates - 1), new RegExp(CHECK), `${kind}: one date too few`);
    }
    storePattern(ONE, { is_invalidation: "true", invalidation_reason: "'no_longer_qualifies'", cohort_size: "0", distinct_contributors: "0", distinct_dates: "0" });

    exec(rollback(4425));
    assert.equal(checkText(), before);
    storePattern(ONE, { cohort_size: "8", distinct_contributors: "1", distinct_dates: "4" });
  });
});

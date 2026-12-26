/**
 * The nightly pattern job counts PEOPLE who consent now, and withdraws a pattern
 * that has lost them.
 *
 * Both readers of intel_historical_patterns withhold a row with fewer than
 * PRIVACY_THRESHOLD_V1.minUniqueActors distinct_contributors. That is only worth
 * what the number is. The job counted stored contributor ids over up to 120 days,
 * and since migration 3002 such an id changes every week. It also counted people
 * who had withdrawn their consent, it left an old row standing when too little was
 * left to derive a new one, and it let one person's many reports outvote others.
 *
 * WHAT RUNS HERE. The real job, both real routes and the installed supabase-js
 * client over helpers/postgrestOracle, with contributor ids in the form the table
 * holds (helpers/storedContributors). Each case asks the routes, not the job. The
 * same over PostgreSQL and the real ids: src/test/db/intelPatternCohorts.db.test.ts.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/intelPatternPeople.test.ts
 */
import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";

import intelReadModelsRouter from "../routes/intelReadModels.js";
import { _setTestClient } from "../lib/http.js";
import { PRIVACY_THRESHOLD_V1 } from "../lib/intelContracts.js";
import { runPatternLearningPass } from "../lib/intelPatternScheduler.js";
import { mountRouterApp, type ProjectionApp } from "./helpers/fakeMapDb.js";
import { makeOracle, type OracleWorld, type Row } from "./helpers/postgrestOracle.js";
import { account, consentRow, contributorRpcs, storedId } from "./helpers/storedContributors.js";

const K = PRIVACY_THRESHOLD_V1.minUniqueActors;
const VIEWER = "71111111-1111-4111-8111-111111111111";
const TOKEN = "pattern-people-token";
const PLACE = "72222222-2222-4222-8222-222222222222";
const PLACE_2 = "73333333-3333-4333-8333-333333333333";
const PLACE_3 = "74444444-4444-4444-8444-444444444444";

/** A Friday, 20:30 UTC. Every visit below falls on a Friday at that time. */
const NOW = new Date("2026-09-04T20:30:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

let ids = 0;
const nextId = () => `80000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`;

const visit = (place: string | null, person: number, weeksAgo: number, over: Row = {}): Row => ({
  id: nextId(), subject_id: place, zone_id: null, claim_type: "crowd.level", value: { level: "busy" },
  observed_at: new Date(NOW.getTime() - weeksAgo * 7 * DAY_MS).toISOString(),
  actor_id: storedId(account(person), weeksAgo), group_key: null, moderation_state: "allowed", ...over,
});
/** `people` persons, numbered from `first`, each on `weeks` Fridays in a row. */
const visits = (place: string, people: number, weeks: number, first = 1): Row[] =>
  Array.from({ length: people * weeks }, (_, i) => visit(place, first + Math.floor(i / weeks), (i % weeks) + 1));
/** K persons, one visit each, spread over four Fridays: the least the job accepts for K people. */
const enough = (place: string, first = 1): Row[] =>
  Array.from({ length: K }, (_, i) => visit(place, first + i, (i % 4) + 1));

const pattern = (over: Row = {}): Row => ({
  id: nextId(), subject_id: PLACE, zone_id: null, claim_family: "crowd.level", pattern_kind: "typical_crowd_by_weekday_hour",
  time_band: "hour_20", dow: 5, value_json: { level: "busy" }, cohort_size: 2 * K, distinct_contributors: K, distinct_dates: 8,
  window_days: 120, confidence: 0.6, source_label: "historical_pattern", is_invalidation: false,
  computed_at: new Date(NOW.getTime() - DAY_MS).toISOString(), ...over,
});

let app: ProjectionApp | null = null;

/** A database with these rows, everybody up to number 60 consenting, and the two routes on top of it. */
async function world(rows: { observations?: Row[]; patterns?: Row[] }, over: Partial<OracleWorld> = {}) {
  await app?.close();
  const consent = Array.from({ length: 60 }, (_, i) => consentRow(account(i + 1)));
  const db = makeOracle({
    tables: {
      profiles: [{ id: VIEWER, account_status: "active" }],
      user_account_states: [],
      places: [PLACE, PLACE_2, PLACE_3].map((id) => ({ id, moderation_status: "visible", merged_into_place_id: null })),
      feature_flags: [{ flag: "intel_pattern_learning", enabled: true }],
      intel_claims: [],
      intel_contribution_consent: consent,
      intel_observations: rows.observations ?? [],
      intel_historical_patterns: rows.patterns ?? [],
    },
    rpc: contributorRpcs(consent),
    defaults: { intel_historical_patterns: () => ({ id: nextId(), is_invalidation: false, distinct_contributors: 0, window_days: 0 }) },
    ...over,
  });
  db.client.auth.getUser = async (t: string) =>
    t === TOKEN ? { data: { user: { id: VIEWER } }, error: null } : { data: { user: null }, error: { message: "bad token" } };
  app = await mountRouterApp(intelReadModelsRouter, db.client, { token: TOKEN, userId: VIEWER });
  return {
    client: db.client,
    consent,
    observations: db.rows("intel_observations"),
    patterns: db.rows("intel_historical_patterns"),
    /** One nightly pass, `nights` nights from now. */
    pass: (nights = 0) => runPatternLearningPass({ client: db.client, now: new Date(NOW.getTime() + nights * DAY_MS) }),
  };
}

/** What each route says about a place now: the values of its patterns, and the live-state rung. */
async function shown(place: string): Promise<{ typical: string[]; live: string }> {
  const get = async (model: string) => {
    const res = await fetch(`${app!.baseUrl}/api/v1/experiences/${place}/${model}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    assert.equal(res.status, 200);
    return (await res.json()) as any;
  };
  const [typical, live] = [await get("typical-patterns"), await get("live-state")];
  return { typical: typical.patterns.map((p: Row) => p.value.level), live: live.state };
}
const SHOWN = { typical: ["busy"], live: "typical" };
const WITHHELD = { typical: [], live: "unknown" };

describe("§12 nightly pattern job — people, consent and lost evidence", () => {
  before(() => { mock.timers.enable({ apis: ["Date"], now: NOW }); });
  after(async () => { mock.timers.reset(); await app?.close(); _setTestClient(null, false); });

  it("one person's fifteen weekly visits, and two people's eight each, are returned by no route; enough people's are", async () => {
    const db = await world({ observations: [...visits(PLACE, 1, K), ...visits(PLACE_2, 2, 8, 2), ...enough(PLACE_3, 4)] });
    await db.pass();

    assert.deepEqual(
      db.patterns.map((r) => [r.subject_id, r.cohort_size, r.distinct_contributors]), [[PLACE_3, K, K]],
      "fifteen visits, sixteen visits and fifteen people: only the last is stored",
    );
    assert.deepEqual(await shown(PLACE), WITHHELD);
    assert.deepEqual(await shown(PLACE_2), WITHHELD);
    assert.deepEqual(await shown(PLACE_3), SHOWN);
  });

  it("one person's many reports do not outvote fourteen others", async () => {
    const quiet = enough(PLACE).slice(1).map((r) => ({ ...r, value: { level: "quiet" } }));
    const db = await world({ observations: [...visits(PLACE, 1, K), ...quiet] });
    await db.pass();
    assert.deepEqual((await shown(PLACE)).typical, ["quiet"]);
    // Everybody's last word counts, not their most frequent one.
    db.observations.push(...Array.from({ length: K - 1 }, (_, i) => visit(PLACE, i + 2, 0, { value: { level: "busy" } })));
    await db.pass(1);
    assert.deepEqual((await shown(PLACE)).typical, ["busy"]);
  });

  it("a number stored before the job counted people is gone after one pass", async () => {
    const old = { distinct_contributors: 16, cohort_size: 16 };
    const db = await world({
      patterns: [pattern(old), pattern({ ...old, subject_id: PLACE_2 })],
      // Two people still come to the first place. To the second nobody has come lately.
      observations: visits(PLACE, 2, 8),
    });
    assert.deepEqual([await shown(PLACE), await shown(PLACE_2)], [SHOWN, SHOWN], "the premise: such rows pass the floor");
    await db.pass();
    assert.deepEqual([await shown(PLACE), await shown(PLACE_2)], [WITHHELD, WITHHELD]);
  });

  it("a person who withdraws consent no longer counts, and the pattern goes the next night", async () => {
    // Either mark alone ends a consent, as in lib/intelConsent.hasValidIntelConsent.
    for (const end of [{ enabled: false }, { withdrawn_at: NOW.toISOString() }]) {
      const db = await world({ observations: enough(PLACE) });
      await db.pass();
      assert.deepEqual(await shown(PLACE), SHOWN);

      Object.assign(db.consent[0]!, end);
      await db.pass(1);
      assert.deepEqual(await shown(PLACE), WITHHELD, "one of exactly enough people is gone");
      assert.deepEqual([db.patterns.length, db.patterns.at(-1)!.invalidation_reason], [2, "no_longer_qualifies"]);
    }
  });

  it("a pattern whose visits are gone is withdrawn once; one that still qualifies, or that another job derives, stays", async () => {
    const db = await world({
      observations: [...enough(PLACE), ...enough(PLACE_3, 30)],
      patterns: [pattern({ subject_id: PLACE_2, pattern_kind: "peak_arrival_time" })],
    });
    await db.pass();
    assert.deepEqual([await shown(PLACE), await shown(PLACE_2), await shown(PLACE_3)], [SHOWN, SHOWN, SHOWN]);

    db.observations.splice(0, K); // as after everybody behind the first place deleted their account
    await db.pass(1);
    assert.deepEqual([await shown(PLACE), await shown(PLACE_2), await shown(PLACE_3)], [WITHHELD, SHOWN, SHOWN]);

    await db.pass(2);
    const tombstones = db.patterns.filter((r) => r.is_invalidation);
    assert.deepEqual(tombstones.map((r) => [r.subject_id, r.invalidation_reason, r.dow]), [[PLACE, "no_longer_qualifies", 5]]);
  });

  it("writes nothing at all when it cannot tell how many people are behind the reports, or cannot read everything", async () => {
    const failed = { code: "57014", message: "canceling statement due to statement timeout" };
    const answers = (data: unknown, error: unknown = null) => ({ rpc: { intel_pattern_cohorts: () => ({ data, error }) } });
    const broken: [string, Partial<OracleWorld>, string][] = [
      ["the count fails", answers(null, failed), "people_uncounted"],
      ["the function is not there", { rpc: {} }, "people_uncounted"],
      ["the answer is no list", answers(null), "people_uncounted"],
      ["the answer is about a group nobody asked for", answers([[7, K, K, K, 4, 0, K]]), "people_uncounted"],
      ["the answer names a value nobody reported", answers([[0, K, K, K, 4, 3, K]]), "people_uncounted"],
      ["observations", { failReads: { intel_observations: failed } }, "error"],
      ["stored patterns", { failReads: { intel_historical_patterns: failed } }, "error"],
    ];
    for (const [what, over, reason] of broken) {
      // One place would get a new row, the other would lose its pattern.
      const db = await world({ observations: enough(PLACE), patterns: [pattern({ subject_id: PLACE_2 })] }, over);
      const result = await db.pass();
      assert.deepEqual([result.reason, db.patterns.length], [reason, 1], `${what}: unknown is neither "nobody" nor "gone"`);
    }
  });

  it("says so when a withdrawal could not be written, and still writes the new patterns", async () => {
    const db = await world({ observations: enough(PLACE), patterns: [pattern({ subject_id: PLACE_2 })] });
    const insert = db.client.from("intel_historical_patterns").insert;
    const from = db.client.from.bind(db.client);
    db.client.from = (table: string) => Object.assign(from(table), {
      insert(this: any, rows: Row[]) {
        return rows[0]?.is_invalidation ? Promise.resolve({ data: null, error: { code: "57014", message: "timeout" } }) : insert.call(this, rows);
      },
    });
    const result = await db.pass();
    assert.deepEqual([result.reason, result.patternsWritten, result.invalidationsWritten], ["error", 1, 0]);
    assert.deepEqual([await shown(PLACE), await shown(PLACE_2)], [SHOWN, SHOWN], "the lapsed one is still there, which is what the reason is for");
  });

  it("sees everything although the server cuts each answer short", async () => {
    // Fewer rows per answer than there are visits, consenting people or stored
    // patterns: two nights of nine scopes, five for the place and four for a zone.
    const night = (daysAgo: number) => Array.from({ length: 9 }, (_, i) =>
      pattern({ subject_id: PLACE_2, dow: i % 5, zone_id: i < 5 ? null : "terrace", computed_at: new Date(NOW.getTime() - daysAgo * DAY_MS).toISOString() }));
    const [last, before] = [night(1), night(2)];
    const db = await world({ observations: enough(PLACE, 40), patterns: [...last, ...before] }, { maxRows: 7 });
    await db.pass();
    assert.deepEqual(await shown(PLACE), SHOWN);
    assert.deepEqual(
      db.patterns.filter((r) => r.is_invalidation).map((r) => r.supersedes_id).sort(), last.map((r) => r.id).sort(),
      "one withdrawal per scope, of its newest row",
    );
  });

  it("a report without a known place makes no pattern", async () => {
    const db = await world({ observations: [...enough(PLACE), ...enough(PLACE).map((r) => ({ ...r, id: nextId(), subject_id: null, zone_id: "beach" }))] });
    await db.pass();
    assert.deepEqual(db.patterns.map((r) => r.subject_id), [PLACE], "one invalid subject would make the database refuse the whole night");
  });

  it("neither route returns a pattern whose window has passed, even if no pass has run since", async () => {
    const computed = (daysAgo: number) => ({ computed_at: new Date(NOW.getTime() - daysAgo * DAY_MS).toISOString() });
    await world({ patterns: [
      pattern(computed(119)),
      pattern({ subject_id: PLACE_2, ...computed(120) }),
      // The latest row still decides: when it has passed, no older one is shown.
      pattern({ subject_id: PLACE_3, ...computed(100), window_days: 90 }), pattern({ subject_id: PLACE_3, ...computed(110) }),
    ] });
    assert.deepEqual([await shown(PLACE), await shown(PLACE_2), await shown(PLACE_3)], [SHOWN, WITHHELD, WITHHELD]);
  });
});

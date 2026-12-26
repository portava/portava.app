/**
 * Proposal without a number: the table itself refuses a typical pattern with fewer than 15
 * people behind it, whatever writes it.
 *
 * Executed on an in-process PostgreSQL: the real 2279, then the proposal, then
 * its real rollback. A row stored between the two shows what NOT VALID means here:
 * it stays, unchanged, and only new rows are held to the rule.
 *
 * Run: node --import tsx/esm --test src/test/intelPatternContributorsCheck.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

import { PRIVACY_THRESHOLD_V1 } from "../lib/intelContracts.js";
import { PATTERN_MINIMUMS } from "../lib/intelPatternLearning.js";

const FILE = "intel_pattern_min_contributors.sql";
const K = PRIVACY_THRESHOLD_V1.minUniqueActors;
const migration = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");
const proposal = () => readFileSync(new URL(`./db/proposals/${FILE}`, import.meta.url), "utf8");
const rollback = () => readFileSync(new URL("./db/proposals/intel_pattern_min_contributors.rollback.sql", import.meta.url), "utf8");
const PLACE = "91111111-1111-4111-8111-111111111111";

describe("at least 15 people behind every stored pattern", () => {
  let db: PGlite;
  /** One row at the visits and dates 2279 asks of its kind, with this many people. */
  const store = (kind: string, people: number, tombstone = false) => {
    const min = PATTERN_MINIMUMS[kind as keyof typeof PATTERN_MINIMUMS];
    return db.query(
      `INSERT INTO intel_historical_patterns(subject_id, claim_family, pattern_kind, time_band, dow, value_json, cohort_size,
         distinct_dates, distinct_contributors, is_invalidation, invalidation_reason)
       VALUES ($1, 'crowd.level', $2, 'hour_20', 5, '{}', $3, $4, $5, $6, $7)`,
      [PLACE, kind, Math.max(min.minCohort, people), min.minDates, people, tombstone, tombstone ? "no_longer_qualifies" : null],
    );
  };
  const people = async () => (await db.query<{ n: number }>("SELECT distinct_contributors AS n FROM intel_historical_patterns ORDER BY 1")).rows.map((r) => r.n);

  before(async () => {
    db = new PGlite();
    const guards = migration("2130_intel_storage.sql").match(/CREATE OR REPLACE FUNCTION public\.intel_append_only(?:_stmt)?\(\)[\s\S]*?\n\$\$;/g)!;
    assert.equal(guards.length, 2);
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.places(id uuid PRIMARY KEY);
      CREATE TABLE public.feature_flags(flag text PRIMARY KEY, enabled boolean NOT NULL, description text);
      CREATE TABLE public.intel_state_snapshots(id uuid PRIMARY KEY);
      CREATE TABLE public.schema_migration_ledger(filename text PRIMARY KEY);
      INSERT INTO public.schema_migration_ledger VALUES ('${FILE}'), ('2279_intel_historical_patterns.sql');
      INSERT INTO public.places VALUES ('${PLACE}');
      ${guards.join("\n")}`);
    await db.exec(migration("2279_intel_historical_patterns.sql"));
  });
  after(async () => { await db?.close(); });

  it("refuses 14 people for every kind, and keeps the row that was stored before", async () => {
    await store("typical_crowd_by_weekday_hour", 1);
    assert.deepEqual(await people(), [1], "2279 alone lets one person's routine in");

    await db.exec(proposal());
    for (const kind of Object.keys(PATTERN_MINIMUMS)) {
      await assert.rejects(store(kind, K - 1), /intel_historical_patterns_min_c/, `${kind} with ${K - 1} people`);
    }
    assert.deepEqual(await people(), [1]);
  });

  it("accepts 15 for every kind, and a tombstone without people", async () => {
    for (const kind of Object.keys(PATTERN_MINIMUMS)) await store(kind, K);
    await store("typical_crowd_by_weekday_hour", 0, true);
    assert.deepEqual(await people(), [0, 1, ...Object.keys(PATTERN_MINIMUMS).map(() => K)]);
  });

  it("can be applied again, and its rollback leaves 2279's own minimums and the stored rows", async () => {
    await db.exec(proposal());
    await db.exec(rollback());
    const before = await people();
    await assert.rejects(store("typical_crowd_mix", 4), /intel_historical_patterns_min_cohort/);
    await store("typical_crowd_mix", 5);
    assert.deepEqual(await people(), [...before, 5].sort((a, b) => a - b));
    assert.deepEqual((await db.query("SELECT filename FROM schema_migration_ledger")).rows, [{ filename: "2279_intel_historical_patterns.sql" }]);
  });
});

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { VideoSegmentNativeCluster } from './memoryVideoSegmentsPostgresFixture.js';

// Migration 0198 seeded the contributor tiers with a `metadata` column that
// stamp_definitions does not have, so on a database built from the baseline the
// rows never existed and every contributor award was `definition_not_found`.
// This runs the real baseline table and the real migrations on PostgreSQL 17.
const binary = process.env.PORTAVA_TEST_POSTGRES_BIN;
const cluster = binary ? new VideoSegmentNativeCluster(binary) : null;
async function sql(script: string) {
  const connection = cluster!.session();
  try { return await connection.query(script + ';'); } finally { await connection.close(); }
}
const migration = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
const baseline = readFileSync(new URL('../../baseline/20260819_baseline_structure.sql', import.meta.url), 'utf8');
function baselineBlock(pattern: RegExp, what: string) {
  const match = baseline.match(pattern);
  assert.ok(match, `baseline must contain ${what}`);
  return match[0];
}
let legacyError = '';

describe('Place contributor stamp tiers: real PostgreSQL 17', { skip: !binary ? 'PORTAVA_TEST_POSTGRES_BIN is required for the native gate' : false }, () => {
  before(async () => {
    await cluster!.start();
    await sql(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;
      ${baselineBlock(/CREATE TABLE public\.stamp_definitions \([\s\S]*?\n\);/, 'stamp_definitions')}
      ${baselineBlock(/ALTER TABLE ONLY public\.stamp_definitions\s+ADD CONSTRAINT stamp_definitions_pkey PRIMARY KEY \(id\);/, 'its primary key')}
      ${baselineBlock(/ALTER TABLE ONLY public\.stamp_definitions\s+ADD CONSTRAINT stamp_definitions_slug_key UNIQUE \(slug\);/, 'its unique slug')}
      ALTER TABLE public.stamp_definitions ADD COLUMN evidences_presence boolean NOT NULL DEFAULT false`);
    // 0198 as it stands, on the baseline table: it must fail, which is why the tiers never existed.
    try { await sql(migration('0198_place_contributor_stamps.sql')); } catch (error) { legacyError = String(error); }
    await sql(migration('4076_place_contributor_stamp_tiers.sql'));
  });
  after(async () => { await cluster?.close(); });

  test('0198 cannot seed the tiers on the baseline table: it names a column the table lacks', async () => {
    assert.match(legacyError, /metadata/);
    assert.equal(await sql(`SELECT count(*) FROM public.stamp_definitions WHERE slug LIKE 'place_contributor%' AND slug NOT LIKE '%_bronze' AND slug NOT LIKE '%_silver' AND slug NOT LIKE '%_gold'`), '0');
  });

  test('4076 seeds exactly the three tiers the worker awards, active and repeatable per place', async () => {
    assert.equal(
      await sql(`SELECT string_agg(slug || ':' || stamp_type || ':' || is_repeatable || ':' || is_active || ':' || visibility_default || ':' || evidences_presence, ',' ORDER BY slug) FROM public.stamp_definitions WHERE slug LIKE 'place_contributor%'`),
      'place_contributor_bronze:place_contributor:true:true:private:false,place_contributor_gold:place_contributor:true:true:private:false,place_contributor_silver:place_contributor:true:true:private:false');
    assert.equal(await sql(`SELECT count(*) FROM public.stamp_definitions WHERE slug = 'place_contributor'`), '0', 'the bare slug stays unseeded: nothing awards it any more');
  });

  test('applying 4076 again changes nothing and an edited definition is not overwritten', async () => {
    await sql(`UPDATE public.stamp_definitions SET name = 'Edited by an admin' WHERE slug = 'place_contributor_gold'`);
    await sql(migration('4076_place_contributor_stamp_tiers.sql'));
    assert.equal(await sql(`SELECT count(*) FROM public.stamp_definitions WHERE slug LIKE 'place_contributor_%'`), '3');
    assert.equal(await sql(`SELECT name FROM public.stamp_definitions WHERE slug = 'place_contributor_gold'`), 'Edited by an admin');
  });
  test('incompatible pre-existing tiers block the seed without rewriting definitions or leaving partial inserts', async () => {
    const seed = migration('4076_place_contributor_stamp_tiers.sql');
    for (const edit of [
      "visibility_default = 'public'", "is_repeatable = false", "max_awards_per_user = 1",
      "criteria_type = 'automatic'", "criteria = '{}'::jsonb", "evidences_presence = true",
    ]) {
      await sql(`UPDATE public.stamp_definitions SET ${edit} WHERE slug = 'place_contributor_gold';
        DELETE FROM public.stamp_definitions WHERE slug = 'place_contributor_silver'`);
      const read = "SELECT jsonb_agg(to_jsonb(s) ORDER BY slug)::text FROM public.stamp_definitions s";
      const before = await sql(read);
      try {
        await assert.rejects(sql(seed), /POSTCONDITION FAILED .*4076/, edit);
        assert.equal(await sql(read), before);
      } finally {
        await sql("UPDATE public.stamp_definitions SET visibility_default = 'private', is_repeatable = true, max_awards_per_user = NULL, criteria_type = 'manual', criteria = NULL, evidences_presence = false WHERE slug = 'place_contributor_gold'");
        await sql(seed);
      }
    }
  });
});

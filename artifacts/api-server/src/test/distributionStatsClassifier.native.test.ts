import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { VideoSegmentNativeCluster } from './memoryVideoSegmentsPostgresFixture.js';

// Why this test exists: every earlier test of the underexposure classifier used
// a fake Supabase client or an in-memory model with a TEXT column, so none of
// them could see that the real column is public.underexposure_status_enum and
// that the writers assigned a label it does not have. This one runs the actual
// baseline DDL and the actual migrations on a real PostgreSQL 17 cluster.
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
const status = (item: string) => sql(`SELECT underexposure_status::text FROM content_distribution_stats WHERE item_id = '${item}'`);
const counters = (item: string) => sql(`SELECT eligible_impressions || ',' || negative_signal_count FROM content_distribution_stats WHERE item_id = '${item}'`);

let preFixIncrementError = '';
let preFixNegativeSignalError = '';

describe('Discovery underexposure classifier: real PostgreSQL 17', { skip: !binary ? 'PORTAVA_TEST_POSTGRES_BIN is required for the native gate' : false }, () => {
  before(async () => {
    await cluster!.start();
    // The real baseline objects, taken from the baseline file itself so any drift in
    // the column type or its labels changes what this test exercises.
    await sql(`DROP SCHEMA public CASCADE; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      ${baselineBlock(/CREATE TYPE public\.underexposure_status_enum AS ENUM \([^;]*\);/, 'the underexposure enum')}
      ${baselineBlock(/CREATE TABLE public\.content_distribution_stats \([^;]*\);/, 'content_distribution_stats')}
      ${baselineBlock(/ALTER TABLE ONLY public\.content_distribution_stats\s+ADD CONSTRAINT content_distribution_stats_pkey PRIMARY KEY \(content_type, content_id\);/, 'its primary key')};
      CREATE TABLE public.rank_events (outcome text)`);
    // The chain that defines the two writers on every real database.
    await sql(migration('2059_content_distribution_stats.sql'));
    await sql(migration('2297_rank_events_dismiss_outcome.sql'));
    // Reproduce the defect on the chain as it stood before 4075: the call that reaches
    // the threshold must raise, for both writers.
    await sql(`INSERT INTO content_distribution_stats (item_id, eligible_impressions) VALUES ('pre-negative', 100)`);
    try { await sql(`SELECT increment_distribution_stats('pre-increment', 'viewer', false, 1)`); } catch (error) { preFixIncrementError = String(error); }
    try { await sql(`SELECT record_distribution_negative_signal('pre-negative', 'viewer')`); } catch (error) { preFixNegativeSignalError = String(error); }
    await sql(migration('4075_distribution_stats_classify_enum.sql'));
  });
  after(async () => { await cluster?.close(); });

  test('before 4075 both writers fail on the call that reaches the threshold', () => {
    assert.match(preFixIncrementError, /underexposure_status/, 'increment_distribution_stats must have failed on the status assignment');
    assert.match(preFixNegativeSignalError, /underexposure_status/, 'record_distribution_negative_signal must have failed on the status assignment');
  });

  test('the enum keeps its four original labels and gains normal', async () => {
    assert.equal(
      await sql(`SELECT string_agg(enumlabel, ',' ORDER BY enumsortorder) FROM pg_enum WHERE enumtypid = 'public.underexposure_status_enum'::regtype`),
      'pending_evaluation,boosting,evaluated,suppressed,normal');
  });

  test('below the threshold an item stays pending; the threshold call classifies it boosting', async () => {
    await sql(`DO $$ BEGIN FOR i IN 1..99 LOOP PERFORM increment_distribution_stats('low-negatives', 'viewer', false); END LOOP; END $$`);
    assert.equal(await status('low-negatives'), 'pending_evaluation');
    assert.equal(await counters('low-negatives'), '99,0');
    await sql(`SELECT increment_distribution_stats('low-negatives', 'viewer', false)`);
    assert.equal(await status('low-negatives'), 'boosting');
    assert.equal(await counters('low-negatives'), '100,0');
    assert.equal(await sql(`SELECT first_evaluated_at IS NOT NULL FROM content_distribution_stats WHERE item_id = 'low-negatives'`), 't');
  });

  test('a negative-signal rate at or above the suppression rate classifies the item normal', async () => {
    await sql(`DO $$ BEGIN FOR i IN 1..100 LOOP PERFORM increment_distribution_stats('high-negatives', 'viewer', i <= 40); END LOOP; END $$`);
    assert.equal(await status('high-negatives'), 'normal');
    assert.equal(await counters('high-negatives'), '100,40');
  });

  test('the negative-signal writer re-classifies at exactly the suppression rate and never moves the impression count', async () => {
    await sql(`DO $$ BEGIN FOR i IN 1..100 LOOP PERFORM increment_distribution_stats('dismissed', 'viewer', false); END LOOP; END $$`);
    assert.equal(await status('dismissed'), 'boosting');
    await sql(`DO $$ BEGIN FOR i IN 1..29 LOOP PERFORM record_distribution_negative_signal('dismissed', 'viewer'); END LOOP; END $$`);
    assert.equal(await status('dismissed'), 'boosting', '29 of 100 is below the 0.3 suppression rate');
    await sql(`SELECT record_distribution_negative_signal('dismissed', 'viewer')`);
    assert.equal(await status('dismissed'), 'normal', '30 of 100 reaches the 0.3 suppression rate');
    assert.equal(await counters('dismissed'), '100,30', 'a dismissal must not change the exposure denominator');
    await sql(`SELECT record_distribution_negative_signal('never-shown', 'viewer')`);
    assert.equal(await status('never-shown'), 'pending_evaluation', 'a dismissal of an unseen item records no exposure and classifies nothing');
    assert.equal(await counters('never-shown'), '0,1');
  });

  test('only service_role can execute either writer', async () => {
    for (const signature of ['increment_distribution_stats(text,text,boolean,integer,double precision)', 'record_distribution_negative_signal(text,text,integer,double precision)']) {
      assert.equal(await sql(`SELECT has_function_privilege('service_role', 'public.${signature}', 'EXECUTE')`), 't', signature);
      assert.equal(await sql(`SELECT has_function_privilege('anon', 'public.${signature}', 'EXECUTE')`), 'f', signature);
      assert.equal(await sql(`SELECT has_function_privilege('authenticated', 'public.${signature}', 'EXECUTE')`), 'f', signature);
    }
  });

  test('applying 4075 again changes nothing', async () => {
    await sql(migration('4075_distribution_stats_classify_enum.sql'));
    assert.equal(await sql(`SELECT count(*) FROM pg_enum WHERE enumtypid = 'public.underexposure_status_enum'::regtype AND enumlabel = 'normal'`), '1');
    assert.equal(await status('dismissed'), 'normal');
  });
});

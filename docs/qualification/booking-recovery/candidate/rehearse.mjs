// Local qualification only. Never run against a supplied database directly.
// The template is a disposable local-db/up.sh run with LOCAL_DB_TO=4435.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { candidate, manifest } from './bundle.mjs';
import { checksumOf, planApply, runPlan, TRIAL_FEE_RULE_SQL, PR827_OBJECTS_SQL } from '../../../../scripts/src/apply-migrations.ts';

const local = process.env.LOCAL_DB_URL ?? '';
assert.match(local, /^postgresql:\/\/postgres@127\.0\.0\.1:[1-9]\d{1,4}\/portava_local$/);
const cluster = process.env.PORTAVA_TEST_CLUSTER_ID ?? '';
assert.match(cluster, /^\d{15,22}$/);
const port = new URL(local).port;
const name = 'booking_owner_roam_notices_' + process.pid + '_' + randomUUID().slice(0, 8);
function query(db, input) {
  return execFileSync('psql', ['-XqAtw', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-h', '127.0.0.1', '-p', port, '-d', db],
    { input, encoding: 'utf8', stdio: 'pipe', env: { PATH: process.env.PATH, LC_ALL: 'C' } }).trim();
}
const admin = sql => query('postgres', sql);
const sql = text => query(name, text);
assert.equal(admin('select system_identifier from pg_control_system()'), cluster);
assert.equal(admin('show cron.launch_active_jobs'), 'off');
assert.equal(readFileSync(new URL('manifest.csv', import.meta.url), 'utf8'), manifest);
const migrations = new URL('../../../../artifacts/api-server/src/migrations/', import.meta.url);
const after = readdirSync(migrations).filter(f => /^\d{4}_.*\.sql$/.test(f) && f >= '4435').sort();
assert.match(after[0], /^4440_/);
assert.match(after.at(-1), /^4501_/);
const pinnedFiles = after.map(f => f + ',' + checksumOf(readFileSync(new URL(f, migrations), 'utf8'))).join('\n');
assert.equal(checksumOf(pinnedFiles), 'e114a49a489aeeaea243efa1385649dd805ee47966f67bf40863f58f01a82a10', 'review the migration sequence and bytes after 4434');
const pairs = candidate.map(c => ({ filename: c.name + '.sql', sql: c.forward }));
const chain = [...pairs, ...after.map(filename => ({ filename, sql: readFileSync(new URL(filename, migrations), 'utf8') }))];
const receipts = () => JSON.parse(sql("select coalesce(json_agg(l order by filename),'[]') from public.schema_migration_ledger l where filename >= '4435'"));
const marker = 'isolated booking qualification';
async function apply(files) {
  const plan = planApply(files, receipts());
  for (const key of ['drifted', 'orphaned', 'unproven']) assert.deepEqual(plan[key], []);
  assert.deepEqual(plan.pending, files.map(f => f.filename));
  const outcomes = await runPlan(plan.pending, f => files.find(d => d.filename === f).sql,
    async (_, statement) => { sql(statement); }, { appliedBy: 'ci', notes: marker });
  assert.deepEqual(outcomes.filter(o => o.status !== 'applied'), []);
  const rows = receipts();
  const retry = planApply(files, rows);
  assert.deepEqual(retry.pending, []);
  assert.deepEqual(retry.skipped, plan.pending);
  assert.ok(rows.every(r => r.notes === marker && r.applied_by === 'ci'));
  return rows;
}
// Only these two synthetic receipts can be removed, in the same transaction as
// their corresponding reversal. Never clear an unexpected or unproven row.
function reverse(i) {
  const f = pairs[i];
  const guard = `DO $receipt$ BEGIN
    DELETE FROM public.schema_migration_ledger
      WHERE filename = '${f.filename}' AND checksum = '${checksumOf(f.sql)}'
        AND applied_by = 'ci' AND notes = '${marker}';
    IF NOT FOUND THEN RAISE EXCEPTION 'missing qualification receipt'; END IF;
  END $receipt$;`;
  assert.match(candidate[i].reverse, /^BEGIN;\n/);
  sql(candidate[i].reverse.replace(/^BEGIN;\n/, 'BEGIN;\n' + guard + '\n'));
}
admin('CREATE DATABASE ' + name + ' TEMPLATE portava_local');
try {
  assert.equal(sql('select system_identifier from pg_control_system()'), cluster);
  // The integrated 4434 template contains both histories. Only an isolated
  // clone may rehearse this held combination. Require all five owner marks.
  assert.deepEqual(sql(PR827_OBJECTS_SQL).split('\n').sort(), [
    '4044_rent_buddy_package_itineraries.sql', '4053_trail_audit_minimization.sql',
    '4059_discovery_request_event_retention.sql', '4075_discovery_shadow_event_retention.sql',
    '4076_creator_booking_rate_publication.sql'
  ]);
  assert.equal(sql(TRIAL_FEE_RULE_SQL), '');
  assert.deepEqual(receipts(), []);
  const owner = () => sql("select md5(prosrc) from pg_proc where oid='public.trail_mixed_claim(uuid,uuid)'::regprocedure");
  const prior = owner();
  sql("insert into public.feature_flags(flag,enabled) values ('shared_moments_enabled',false) on conflict(flag) do update set enabled=false");
  const first = await apply(pairs);
  assert.throws(() => reverse(0), /reverse checkout first/);
  assert.deepEqual(receipts(), first);
  reverse(1);
  assert.throws(() => reverse(1), /missing qualification receipt/);
  reverse(0);
  assert.deepEqual(receipts(), []);
  assert.equal(owner(), prior);
  const rows = await apply(chain);
  assert.equal(rows.length, chain.length);
  assert.notEqual(owner(), prior);
  assert.equal(sql(TRIAL_FEE_RULE_SQL), '');
  assert.equal(sql("select bool_or(has_function_privilege(r, 'public.trail_close_unused_pair(uuid,uuid,uuid)','execute')) from unnest(array['anon','authenticated','service_role']) r"), 'f');
  assert.equal(sql("select to_regclass('public.rab_supplementary_charges') is not null"), 't');
  console.log(JSON.stringify({ server: sql('show server_version'), reversed: 2, retryPending: 0,
    applied: rows.map(({filename, checksum}) => ({ filename, checksum })) }));
} finally {
  admin('DROP DATABASE ' + name);
}

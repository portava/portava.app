// Disposable 4434 seed only. Rehearse the held pair AFTER the recorded 4496
// history, independently of rehearse.mjs (which tests filename order).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { candidate, manifest } from './bundle.mjs';
import { approvedPlan } from '../../migration-crosswalk-dec18/verify-release-plan.mjs';
import {
  checksumOf, guardAgainstSecondPlanner, planApply, runPlan, PR827_MARKS,
  PR827_OBJECTS_SQL, TRIAL_FEE_RULE_SQL
} from '../../../../scripts/src/apply-migrations.ts';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
assert.equal(manifest, read('manifest.csv'));
assert.equal(checksumOf(manifest), 'f8e5113a88f98741bab0e3b01a2a423717ffe66fefaae50c47ca3d69291ff858');
assert.equal(checksumOf(approvedPlan), '6a6ca3966ef599cffe68c7371832f623dd70b194c13fa4993593105ece0f244c');
const history = approvedPlan.trimEnd().split('\n').slice(1).map(line => {
  const [position, filename, digest] = line.split(',');
  const sql = read('../../../../artifacts/api-server/src/migrations/' + filename);
  assert.equal(checksumOf(sql), digest, filename);
  return { position: Number(position), filename, sql };
}).filter(f => f.filename >= '4435');

// The last 15 additions were installed together after the other 136 files.
// Pin their ordered filename/checksum digest separately (December 29, 4bba4ee5ec).
const added = new Set([124, 125, 126, 136, 137, 140, 142, 143, 145, 146, 147, 148, 149, 150, 151]);
const earlier = history.filter(f => !added.has(f.position));
const last = history.filter(f => added.has(f.position));
assert.equal(earlier.length, 26);
assert.equal(checksumOf(last.map(f => f.filename + '|' + checksumOf(f.sql)).join('\n')),
  'e400d468c14b952625af7a7d0177a834ca35334a17e954acf33e3fdb9f2f17cb');
const pair = candidate.map(c => ({ filename: c.name + '.sql', sql: c.forward }));
const all = [...history, ...pair];
const marker = 'isolated booking after 4496';
const local = process.env.LOCAL_DB_URL ?? '';
const cluster = process.env.PORTAVA_TEST_CLUSTER_ID ?? '';
assert.match(local, /^postgresql:\/\/postgres@127\.0\.0\.1:[1-9]\d{1,4}\/portava_local$/);
assert.match(cluster, /^\d{15,22}$/);
const port = new URL(local).port;
const name = 'booking_owner_roam_notices_' + process.pid + '_' + randomUUID().slice(0, 8);
function query(database, input) {
  return execFileSync('psql', ['-XqAtw', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-h', '127.0.0.1', '-p', port, '-d', database],
    { input, encoding: 'utf8', stdio: 'pipe', env: { PATH: process.env.PATH, LC_ALL: 'C' } }).trim();
}
const admin = text => query('postgres', text);
const sql = text => query(name, text);
const receipts = () => JSON.parse(sql("SELECT coalesce(json_agg(l ORDER BY filename),'[]') FROM public.schema_migration_ledger l"));
const suffix = () => receipts().filter(r => r.filename >= '4435');

function checkPlan(files, expected) {
  const rows = suffix();
  const plan = planApply(files, rows);
  for (const key of ['drifted', 'orphaned', 'unproven']) assert.deepEqual(plan[key], []);
  assert.deepEqual(plan.pending, expected.map(f => f.filename));
  assert.equal(plan.skipped.length, rows.length);
  assert.ok(rows.every(r => r.applied_by === 'ci' && r.notes === marker));
}

// In this clean-history scenario, decline even an unleased unfinished job.
// The candidate's own lease and pause guards remain in its transaction.
const idle = `
SET LOCAL lock_timeout='3s';
LOCK TABLE public.trail_mixed_recoveries, public.roam_core_jobs, public.rab_owner_operations,
 public.payment_webhook_events, public.feature_flags IN SHARE ROW EXCLUSIVE MODE;
DO $drain$ BEGIN
 IF EXISTS (SELECT FROM public.trail_mixed_recoveries WHERE status <> 'completed')
 OR EXISTS (SELECT FROM public.rab_owner_operations WHERE state IN ('held','executing'))
 OR EXISTS (SELECT FROM public.roam_core_jobs WHERE state IN ('queued','needs_review')
            OR (lease IS NOT NULL AND due > clock_timestamp()))
 THEN RAISE EXCEPTION 'unfinished booking work'; END IF;
 IF EXISTS (SELECT FROM public.payment_webhook_events WHERE processed_at IS NULL)
 THEN RAISE EXCEPTION 'unprocessed payment webhook'; END IF;
END $drain$;`;
const inTransaction = (statement, setup) => {
  assert.match(statement, /^BEGIN;\n/);
  return statement.replace(/^BEGIN;\n/, () => 'BEGIN;\n' + setup + '\n');
};
async function apply(files, interrupt = false) {
  const outcomes = await runPlan(files.map(f => f.filename), file => files.find(f => f.filename === file).sql,
    async (file, statement, phase) => {
      if (phase === 'apply') {
        statement = guardAgainstSecondPlanner(file, statement);
        if (pair.some(f => f.filename === file)) statement = inTransaction(statement, idle);
        if (interrupt) {
          // Simulate a failed checkout transaction after the receipt insert.
          assert.match(statement, /COMMIT;$/);
          statement = statement.replace(/COMMIT;$/, "DO $fault$ BEGIN RAISE EXCEPTION 'interrupted checkout'; END $fault$;");
        }
      }
      sql(statement);
    }, { appliedBy: 'ci', notes: marker });
  if (interrupt) {
    assert.equal(outcomes[0].status, 'failed');
    assert.match(outcomes[0].detail, /interrupted checkout/);
  } else assert.deepEqual(outcomes.filter(o => o.status !== 'applied'), []);
}

function reversal(i) {
  const f = pair[i];
  return inTransaction(candidate[i].reverse, idle + `
DO $receipt$ BEGIN
 DELETE FROM public.schema_migration_ledger WHERE filename = '${f.filename}'
   AND checksum = '${checksumOf(f.sql)}' AND applied_by = 'ci' AND notes = '${marker}';
 IF NOT FOUND THEN RAISE EXCEPTION 'missing qualification receipt'; END IF;
END $receipt$;`);
}

const refused = [];
function refuse(statement, reason, fixture = '') {
  const before = receipts();
  // psql may close stdin on the first failing statement of a large batch.
  // Check the database refusal even if the parent also sees EPIPE.
  assert.throws(() => sql(inTransaction(statement, fixture)), err => reason.test(err.stderr));
  assert.deepEqual(receipts(), before);
  refused.push(reason.source);
}

// Compare function definitions and grants as well as the payment triggers.
// A matching receipt alone cannot prove the tax guards survived the reversal.
const catalog = () => JSON.parse(sql(`
 SELECT json_object_agg(k,encode(sha256(convert_to(v,'UTF8')),'hex')) FROM (
  SELECT oid::regprocedure::text AS k, pg_get_functiondef(oid) || coalesce(proacl::text,'') AS v
  FROM pg_proc WHERE pronamespace='public'::regnamespace AND prokind='f' AND proname ~ '^(trail|roam|rab)_'
  UNION ALL
  SELECT tgname,pg_get_triggerdef(oid) FROM pg_trigger
  WHERE tgrelid='public.rent_buddy_booking_payments'::regclass AND NOT tgisinternal
 ) facts`));
const checkRights = (fixture = '') => {
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const rights = sql(`BEGIN;
      ${fixture}
      SELECT
      has_function_privilege('${role}','public.trail_close_unused_pair(uuid,uuid,uuid)','EXECUTE'),
      has_table_privilege('${role}','public.trail_closed_pairs','SELECT,INSERT,UPDATE,DELETE'),
      has_function_privilege('${role}','public.trail_mixed_claim(uuid,uuid)','EXECUTE'),
      has_function_privilege('${role}','public.rab_authorize_supplement(uuid,uuid,uuid,uuid,bigint,bigint,text)','EXECUTE'),
      has_table_privilege('${role}','public.rab_supplementary_charges','SELECT'),
      has_table_privilege('${role}','public.rab_supplementary_charges','INSERT,UPDATE,DELETE');
      ROLLBACK;`);
    assert.equal(rights, role === 'service_role' ? 'f|f|t|t|t|f' : 'f|f|f|f|f|f', role);
  }
};

assert.equal(admin('SELECT system_identifier FROM pg_control_system()'), cluster);
assert.equal(admin('SHOW cron.launch_active_jobs'), 'off');
assert.equal(admin('SHOW cron.database_name'), 'postgres');
admin('CREATE DATABASE ' + name + ' TEMPLATE portava_local');
try {
  assert.equal(sql('SELECT system_identifier FROM pg_control_system()'), cluster);
  assert.deepEqual(sql(PR827_OBJECTS_SQL).split('\n').sort(), Object.keys(PR827_MARKS).sort());
  assert.equal(sql(TRIAL_FEE_RULE_SQL), '');
  assert.deepEqual(suffix(), []);
  await apply(earlier);
  checkPlan(history, last);
  await apply(last);
  checkPlan(all, pair);
  const base = receipts();
  const prior = catalog();
  const [recovery, checkout] = pair;
  refuse(recovery.sql, /pause Roam/, "DELETE FROM public.feature_flags WHERE flag='shared_moments_enabled';");
  sql("INSERT INTO public.feature_flags(flag,enabled) VALUES ('shared_moments_enabled',false) ON CONFLICT(flag) DO UPDATE SET enabled=false");
  const busy = lease => `INSERT INTO public.trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam,due,lease)
    SELECT gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,gen_random_uuid(),
      gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),now()+interval '15 minutes',${lease};`;
  refuse(recovery.sql, /drain workers/, busy('gen_random_uuid()'));
  refuse(inTransaction(recovery.sql, idle), /unfinished booking work/, busy('NULL'));
  refuse(checkout.sql, /unexpected paired owner/);
  assert.deepEqual(catalog(), prior);

  await apply([recovery]);
  const partial = receipts();
  refuse(inTransaction(checkout.sql, idle), /unprocessed payment webhook/,
    `INSERT INTO public.payment_webhook_events(provider,provider_event_id,endpoint,event_type,occurred_at,received_at)
     VALUES ('stripe','booking_fixture','connect','payout.paid',now(),now());`);
  await apply([checkout], true);
  assert.deepEqual(receipts(), partial);
  assert.equal(sql("SELECT to_regclass('public.rab_supplementary_charges') IS NULL"), 't');
  checkPlan(all, [checkout]);
  await apply([checkout]);
  checkPlan(all, []);
  checkRights();
  const installed = catalog();
  assert.notDeepEqual(installed, prior);
  // The checker must detect excess access. Its transaction always rolls back.
  assert.throws(() => checkRights('GRANT EXECUTE ON FUNCTION public.trail_close_unused_pair(uuid,uuid,uuid) TO anon;'),
    { code: 'ERR_ASSERTION', actual: 't|f|f|f|f|f', message: /anon/ });
  checkRights();
  refuse(reversal(0), /reverse checkout first/);
  refuse(reversal(1), /missing qualification receipt/,
    `UPDATE public.schema_migration_ledger SET checksum=repeat('0',64) WHERE filename='${checkout.filename}';`);
  sql(reversal(1));
  assert.deepEqual(receipts(), partial);
  refuse(reversal(0), /paired evidence remains/,
    `INSERT INTO public.trail_closed_pairs(id,rab,roam,version,generation,stop,booking,link,reason)
     VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,
       gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'expired');`);
  sql(reversal(0));
  assert.deepEqual(receipts(), base);
  assert.deepEqual(catalog(), prior);
  checkPlan(all, pair);
  await apply(pair);
  checkPlan(all, []);
  checkRights();
  assert.deepEqual(catalog(), installed);
  assert.deepEqual(receipts().filter(r => !pair.some(f => f.filename === r.filename)), base);
  assert.equal(sql(TRIAL_FEE_RULE_SQL), '');
  console.log(JSON.stringify({ server: sql('SHOW server_version'), approvedPlan: checksumOf(approvedPlan),
    manifest: checksumOf(manifest), earlier: earlier.length, last: last.length, retained: base.length,
    resumed: checkout.filename, reversed: pair.map(f => f.filename).reverse(), restoredFacts: Object.keys(prior).length,
    refused, retryPending: 0, receipts: suffix().map(({filename, checksum}) => ({filename, checksum})) }, null, 2));
} finally {
  admin('DROP DATABASE ' + name);
}

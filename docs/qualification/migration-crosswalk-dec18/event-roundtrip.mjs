// Run against the disposable release arm only. Every write goes to a new clone.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MIGRATIONS_DIR, checksumOf, listMigrationFiles, runPlan } from '../../../scripts/src/apply-migrations.ts';

const url = new URL(process.env.LOCAL_DB_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.username, 'postgres');
assert.equal(url.pathname, '/crosswalk');
assert.ok(url.port && !url.search && !url.password && !url.hash);
const server = 'postgresql://postgres@127.0.0.1:' + url.port + '/';
const clone = 'evt_' + randomUUID().replaceAll('-', '');
function sql(input, database = clone, flags = []) {
  const r = spawnSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', ...flags, server + database], {
    input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(r.stderr || String(r.error));
  return r.stdout.trim();
}
const ids = ['3906', '4337', '4356', '4357', '4358', '4359', '4364'];
const rollback = new URL('../../../db/rollback/', import.meta.url);
const file = (names, pattern) => {
  const matches = names.filter(n => pattern.test(n));
  assert.equal(matches.length, 1, String(pattern));
  return matches[0];
};
const files = ids.map(id => file(listMigrationFiles(MIGRATIONS_DIR), new RegExp('^' + id + '_')));
const read = name => readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
const undo = id => readFileSync(new URL(file(readdirSync(rollback), new RegExp('-' + id + '-.*-rollback.sql$')), rollback), 'utf8');
const paused = "SET rumazi.event_writers_paused = 'on';\n";
const catalog = () => sql(readFileSync(new URL('catalog.sql', import.meta.url), 'utf8'), clone, ['-v','full=true']);
function checkOwners() {
  assert.equal(sql(`SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace
    AND proname IN ('event_guard_seat','event_guard_attendance','event_guard_standing',
      'event_guard_manager_decision','event_require_attendance_manager','event_remove_cohost',
      'event_manage_rsvp','event_withdraw_excess_offers','event_claim_offer_withdrawal_pushes',
      'claim_waitlist_seat','accept_waitlist_seat')
    AND NOT prosecdef AND has_function_privilege('service_role',oid,'execute')
    AND NOT has_function_privilege('anon',oid,'execute')
    AND NOT has_function_privilege('authenticated',oid,'execute')`), '11', 'service-only event functions');
  assert.equal(sql(`SELECT count(*) FROM pg_trigger WHERE tgenabled='O'
    AND tgname IN ('event_admission_lock','event_admission_seat','event_admission_offer',
      'event_admission_attendance','event_standing_guard','event_manager_rights',
      'event_manager_review','event_manager_attendance','event_capacity_offers')`), '11', 'enabled event triggers');
  assert.equal(sql(`SELECT count(DISTINCT c.oid),count(*) FROM pg_class c JOIN pg_policy p ON p.polrelid=c.oid
    WHERE c.relnamespace='public'::regnamespace AND c.relrowsecurity
      AND c.relname IN ('events','event_rsvps','event_waitlist','event_attendee_states',
        'event_roles','event_join_requests','event_cohosts')`), '7|21', 'event row security');
}
const receipts = () => sql("SELECT filename,checksum FROM public.schema_migration_ledger ORDER BY filename COLLATE \"C\";");
const history = () => ['event_rsvps','event_waitlist','event_attendee_states'].map(table =>
  sql(`SELECT to_jsonb(t) FROM public.${table} t WHERE event_id='${event}' ORDER BY user_id`));
const [event, host, guest, holder] = Array.from({length: 4}, () => randomUUID());
assert.equal(sql("SELECT current_setting('cron.launch_active_jobs',true)", 'postgres'), 'off');
assert.equal(sql("SELECT to_regclass('crosswalk.ddl') IS NOT NULL", 'crosswalk'), 't');
sql('CREATE DATABASE ' + clone + ' TEMPLATE crosswalk', 'postgres');
try {
  for (const name of files) assert.equal(sql(`SELECT checksum FROM public.schema_migration_ledger WHERE filename='${name}'`), checksumOf(read(name)), name);
  sql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.events(id,host_id,title,state,max_attendees) VALUES ('${event}','${host}','Rehearsal','waitlist',2);
    INSERT INTO public.event_rsvps(event_id,user_id,status) VALUES ('${event}','${guest}','going');
    INSERT INTO public.event_waitlist(event_id,user_id,position,offer_expires_at) VALUES ('${event}','${holder}',1,now()+interval '1 day');
    INSERT INTO public.event_attendee_states(event_id,user_id,confirmed_by,confirmed_at) VALUES ('${event}','${guest}','${host}',now());
    COMMIT;`);
  checkOwners();
  const prior = history(), before = catalog(), ledger = receipts();
  assert.ok(prior.every(Boolean));
  assert.throws(() => sql(undo('4337')), /Pause event writers/);
  assert.throws(() => sql(paused + undo('4337')), /Roll back 4364/);
  for (const id of [...ids].reverse()) {
    if (id === '4337') {
      const altered = change => sql(paused + undo(id).replace('BEGIN;', () => 'BEGIN;\n' + change));
      assert.throws(() => altered("UPDATE public.schema_migration_ledger SET checksum=repeat('0',64) WHERE filename='4337_event_admission.sql';"), /Missing or changed receipt/);
      assert.throws(() => altered("CREATE OR REPLACE FUNCTION public.event_guard_seat() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;"), /Unexpected event admission function/);
    }
    sql(paused + undo(id));
    assert.deepEqual(history(), prior);
    assert.equal(sql(`SELECT count(*) FROM public.schema_migration_ledger WHERE filename='${files[ids.indexOf(id)]}'`), '0');
  }
  const results = await runPlan(files, read, async (_, statement) => sql(statement), {appliedBy: 'ci', notes: 'event rehearsal'});
  assert.deepEqual(results.map(r => r.status), ids.map(() => 'applied'), JSON.stringify(results));
  checkOwners();
  assert.equal(receipts(), ledger);
  assert.deepEqual(history(), prior);
  const after = catalog();
  if (before !== after) {
    const old = new Set(before.split('\n')), now = new Set(after.split('\n'));
    throw new Error('Catalog changed: ' + [...old].filter(l => !now.has(l)).concat([...now].filter(l => !old.has(l))).join('\n').slice(0,1000));
  }
  console.log('Seven event migrations restored. Catalog, checksums and all three histories match.');
} finally {
  sql('DROP DATABASE ' + clone, 'postgres');
}

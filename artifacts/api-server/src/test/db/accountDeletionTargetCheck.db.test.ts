/** The read-only target check names every leftover that makes a database unsafe
 * for the current deletion worker. Each world is built inside one transaction
 * and rolled back, so nothing here survives. */
import { describe, it } from 'node:test'; import '../helpers/withoutRulings.js';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs'; import { RECEIPT_CAVEATS } from '../../services/accountDeletion/receiptEvidence.js';
import { HAVE_DB, exec, psql } from './localDb.js';

const script = readFileSync(new URL('../../../../../docs/qualification/claude-erasure-reconciliation/target-check.sql', import.meta.url), 'utf8');
const OPERATOR = '4411_trail_payment_operator_hold.sql', OPERATOR_ROLLBACK = '../../../../../db/rollback/2026-12-22-4411-trail-payment-operator-hold-rollback.sql';
const rollback4403 = readFileSync(new URL('../../../../../db/rollback/2026-12-19-4403-account-deletion-open-ends-rollback.sql', import.meta.url), 'utf8');
// Exercise recovery from databases reversed with the former script. Pin those exact bytes
// so a change to the current script cannot silently redefine the historical scenario.
function legacyRollback4403() {
  const historical = rollback4403.replace(/-- Begin 4411 dependency check[^]*?-- End 4411 dependency check\n/, '');
  assert.equal(createHash('sha256').update(historical).digest('hex'), '612c546b0555b9c394f05b15bb42989658ee35f18b6ba00be530b95a2136e405');
  return historical.replace(/^(BEGIN|COMMIT);$/gm, '');
}
const query = script.slice(script.indexOf('WITH retired AS'), script.indexOf('ROLLBACK;'));

describe('account deletion target check', { skip: !HAVE_DB }, () => {
  const check = (world: string) => JSON.parse(exec(`BEGIN;\n${world}\n${query}\nROLLBACK;`).at(-1)!);
  /** One receipt as each past writer left it. */
  const row = (status: string, columns: Record<string, string> = {}) => {
    const id = randomUUID(), all: Record<string, string> = { user_id: `'${id}'`, status: `'${status}'`, recovery_verified: 'true', ...columns };
    return `INSERT INTO auth.users(id,email) VALUES('${id}','${id}@synthetic.invalid');
      INSERT INTO profiles(id,handle,name) VALUES('${id}','synth_${id.slice(0, 8)}','SYNTHETIC') ON CONFLICT (id) DO NOTHING;
      INSERT INTO user_deletion_requests(${Object.keys(all)}) VALUES(${Object.values(all).map(value => value.replaceAll('$id', id))});`;
  };
  const claimed = (lease: string) => ({ execution_token: `'${randomUUID()}'`, execution_started_at: 'now()', execution_lease_expires_at: lease });

  it('runs as shipped, read-only, and finds a current schema clear', () => {
    const found = JSON.parse(exec(script).at(-1)!);
    assert.deepEqual([found.verdict, found.retired_objects, found.worker_gate_ready, found.profile_goes_with_its_identity], ['clear', [], true, true]);
    assert.match(script, /^BEGIN TRANSACTION READ ONLY;$/m);
    assert.notEqual(psql(`BEGIN TRANSACTION READ ONLY; ${row('pending')} ROLLBACK;`).status, 0, 'a write inside it is refused');
  });
  it('blocks on any object of the retired scheduler proposals', () => {
    for (const [world, object] of [
      ['CREATE FUNCTION public.account_deletion_transition(text) RETURNS int LANGUAGE sql AS $$SELECT 1$$;', 'function account_deletion_transition'],
      ['CREATE FUNCTION public.account_deletion_auth_due(text,text) RETURNS int LANGUAGE sql AS $$SELECT 1$$;', 'function account_deletion_auth_due'],
      ['ALTER TABLE public.user_deletion_requests ADD COLUMN auth_check_after timestamptz;', 'column user_deletion_requests.auth_check_after'],
      ["CREATE SCHEMA IF NOT EXISTS supabase_migrations; CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text,name text); INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES('4366','4366_account_deletion_synthetic');", 'ledger supabase_migrations.schema_migrations'],
      // The shape the Supabase CLI writes, and one stored under a timestamp.
      ["CREATE SCHEMA IF NOT EXISTS supabase_migrations; CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text,name text); INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES('4365','account_deletion_transition');", 'ledger supabase_migrations.schema_migrations'],
      ["CREATE SCHEMA IF NOT EXISTS supabase_migrations; CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text,name text); INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES('20261218010101','account_deletion_receipt_recovery');", 'ledger supabase_migrations.schema_migrations'],
    ] as const) {
      const found = check(world);
      assert.deepEqual([found.verdict, found.retired_objects], ['blocked', [object]]);
    }
  });
  it('blocks where the worker itself would refuse, or could never settle', () => {
    const refused = check('CREATE OR REPLACE FUNCTION public.account_deletion_terminal_ready(p_protocol integer) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT false$$;');
    assert.deepEqual([refused.verdict, refused.worker_gate_ready], ['blocked', false]);
    const silent = check('CREATE OR REPLACE FUNCTION public.account_deletion_terminal_ready(p_protocol integer) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT NULL::boolean$$;');
    assert.deepEqual([silent.verdict, silent.worker_gate_ready], ['blocked', false]);
    const missing = check('DROP FUNCTION public.account_deletion_terminal_ready(integer) CASCADE;');
    assert.deepEqual([missing.verdict, missing.worker_gate_ready], ['blocked', false]);
    const kept = check(`DO $$ DECLARE c record; BEGIN FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='public.profiles'::regclass AND confrelid='auth.users'::regclass AND contype='f'
      LOOP EXECUTE format('ALTER TABLE public.profiles DROP CONSTRAINT %I',c.conname); END LOOP; END $$;`);
    assert.deepEqual([kept.verdict, kept.profile_goes_with_its_identity], ['blocked', false]);
    for (const world of ['DROP FUNCTION public.account_deletion_rules_ready();', 'ALTER TABLE public.rent_buddy_bookings DISABLE TRIGGER account_deletion_refuses_booking;', 'REVOKE INSERT ON public.identity_copies_unconfirmed FROM service_role;',
      'DROP FUNCTION public.account_deletion_checks_ready();', 'ALTER TABLE public.user_deletion_requests DISABLE TRIGGER refuse_claim_while_held;', 'REVOKE INSERT ON public.identity_redaction_requests FROM service_role;',
      'DROP FUNCTION public.account_trail_payment_needs_operator(uuid);', 'REVOKE EXECUTE ON FUNCTION public.account_trail_payment_needs_operator(uuid) FROM service_role;', 'ALTER TABLE public.user_deletion_requests DISABLE TRIGGER refuse_claim_while_operator_needed;', 'DROP TRIGGER refuse_identity_deletion_while_operator_needed ON public.user_deletion_requests;', 'CREATE OR REPLACE FUNCTION public.account_trail_payment_needs_operator(p_user uuid) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT NULL::boolean$$;']) {
      const lax = check(world); assert.deepEqual([lax.verdict, lax.worker_gate_ready], ['blocked', false], world);
    }
  });
  it('is blocked while the app itself could write a table past the server, whichever right that is', () => {
    const right = (world: string) => { const { verdict, tables_the_app_key_can_write: n } = check(world); return [verdict, n]; };
    assert.deepEqual(right(''), ['clear', 0], '4399 is installed here');
    // What the app had before 4399: every right on every table, and a policy for each row.
    const [verdict, open] = right('GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated;'); assert.equal(verdict, 'blocked'); assert.ok(open > 400, String(open));
    for (const world of ['GRANT INSERT ON public.posts TO authenticated;', 'GRANT DELETE ON public.messages TO anon;', 'GRANT UPDATE (handle) ON public.profiles TO authenticated;', 'GRANT TRUNCATE ON public.trips TO authenticated;', 'GRANT INSERT ON public.posts TO PUBLIC;']) assert.deepEqual(right(world), ['blocked', 1], world);
    assert.deepEqual(right('GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon, authenticated;'), ['clear', 0], 'reading writes nothing');
    assert.deepEqual(right('CREATE TABLE IF NOT EXISTS public.site_waitlist(email text); GRANT INSERT ON public.site_waitlist TO anon;'), ['clear', 0], 'the list of the launch page stays open, as 4399 leaves it');
    assert.deepEqual(right('ALTER ROLE anon RENAME TO synthetic_a; ALTER ROLE authenticated RENAME TO synthetic_b;'), ['clear', 0], 'a database without the two roles is answered as well');
  });
  it('is blocked by the rollback of 4402, which takes its receipt along and keeps a reference, and clear once it is back', () => {
    const file = '4402_account_deletion_owner_rules.sql', body = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/^(BEGIN|COMMIT);$/gm, '');
    const up = body(`../../migrations/${file}`), down = body('../../../../../db/rollback/2026-12-19-4402-account-deletion-owner-rules-rollback.sql');
    const receipt = (name: string) => `INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('${name}','synthetic','ci') ON CONFLICT (filename) DO NOTHING;`;
    // Remove later guards first, then restore each together with its receipt.
    const later = body('../../../../../db/rollback/2026-12-24-4419-booking-records-without-person-rollback.sql') + body(OPERATOR_ROLLBACK) + body('../../../../../db/rollback/2026-12-19-4403-account-deletion-open-ends-rollback.sql');
    const restore = ['4403_account_deletion_open_ends.sql', OPERATOR, '4419_booking_records_without_person.sql'].map(name => body(`../../migrations/${name}`) + receipt(name)).join('\n');
    const kept = "INSERT INTO identity_copies_unconfirmed(provider,reference) VALUES('stripe','vs_synthetic_rollback');";
    const expect = (condition: string) => `DO $$ BEGIN IF (${condition}) IS DISTINCT FROM true THEN RAISE EXCEPTION 'synthetic: not as expected'; END IF; END $$;`;
    const gone = (name: string) => expect(`NOT EXISTS(SELECT 1 FROM schema_migration_ledger WHERE filename='${name}')`), read = '4397_rescue_response_deletion_read.sql';
    for (const [before, table] of [['', "to_regclass('public.identity_copies_unconfirmed') IS NULL"], [kept, "(SELECT count(*) FROM identity_copies_unconfirmed WHERE reference='vs_synthetic_rollback')=1"]] as const) {
      const undone = `${receipt(file)}${before}${later}${down}${gone(file)}${expect(table)}`, back = check(`${undone}${up}${receipt(file)}${restore}${before && expect(table)}`), without = check(undone);
      assert.deepEqual([without.verdict, without.worker_gate_ready, back.verdict, back.worker_gate_ready], ['blocked', false, 'clear', true]);
    }
    assert.equal(check(`${receipt(read)}${body('../../../../../db/rollback/2026-12-19-4397-rescue-response-deletion-read-rollback.sql')}${gone(read)}`).worker_gate_ready, true, 'the rollback of 4397 takes its receipt along too');
  });
  it('requires both operator triggers to be enabled and bound to the operator check', () => {
    for (const name of ['refuse_claim_while_operator_needed', 'refuse_identity_deletion_while_operator_needed']) {
      const disabled = check(`ALTER TABLE public.user_deletion_requests DISABLE TRIGGER ${name};`);
      assert.deepEqual([disabled.verdict, disabled.worker_gate_ready], ['blocked', false], name);
      const replaced = check(`DROP TRIGGER ${name} ON public.user_deletion_requests;
        CREATE TRIGGER ${name} BEFORE UPDATE ON public.user_deletion_requests FOR EACH ROW
        EXECUTE FUNCTION public.refuse_deletion_while_held();`);
      assert.deepEqual([replaced.verdict, replaced.worker_gate_ready], ['blocked', false], name);
    }
  });
  it('refuses to roll back 4403 before 4411 while the operator hold is installed', () => {
    const down = rollback4403.replace(/^(BEGIN|COMMIT);$/gm, '');
    const refused = psql(`BEGIN;\n${down}\nROLLBACK;`);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /ROLLBACK REFUSED \(4403\): roll back 4411 first/);
    assert.equal(check('').worker_gate_ready, true);
  });
  it('is blocked by the rollback of 4403, which loses no request, no file name and no check, and clear once it is back', () => {
    const file = '4403_account_deletion_open_ends.sql', body = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/^(BEGIN|COMMIT);$/gm, '');
    // 4411 stands on 4403: it is undone first, and comes back last.
    const up = `${body(`../../migrations/${file}`)}${body(`../../migrations/${OPERATOR}`)}`, down = `${body(OPERATOR_ROLLBACK)}${body('../../../../../db/rollback/2026-12-19-4403-account-deletion-open-ends-rollback.sql')}`;
    assert.deepEqual([check(`${down}${body(`../../migrations/${file}`)}`).worker_gate_ready, check(`${down}${up}`).worker_gate_ready], [false, true], 'not ready without 4411');
    const receipt = `INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('${file}','synthetic','ci') ON CONFLICT (filename) DO NOTHING;`;
    const expect = (what: string, condition: string) => `DO $$ BEGIN IF (${condition}) IS DISTINCT FROM true THEN RAISE EXCEPTION 'synthetic: ${what}'; END IF; END $$;`;
    const gone = expect('the receipt of the migration stays', `NOT EXISTS(SELECT 1 FROM schema_migration_ledger WHERE filename='${file}')`);
    const none = expect('an empty table stays', ['identity_redaction_requests', 'account_deletion_files_unconfirmed', 'account_deletion_receipt_checks'].map(table => `to_regclass('public.${table}') IS NULL`).join(' AND '));
    const without = check(`${receipt}${down}${gone}${none}`), back = check(`${receipt}${down}${up}`);
    assert.deepEqual([without.verdict, without.worker_gate_ready, back.verdict, back.worker_gate_ready], ['blocked', false, 'clear', true]);
    const done = row('completed', { user_id: 'NULL', failure_code: "'auth_delete_confirmed'", worker_version: "'2026-12-19.1+storage-unconfirmed'" }), one = "(SELECT deletion_request_id FROM user_deletion_requests WHERE status='completed')";
    const filled = `${receipt}${done}${row('failed', { retry_count: '1', worker_version: "'2026-12-19.1'" })} INSERT INTO account_deletion_files_unconfirmed SELECT ${one},'post-media','SYNTHETIC/1.jpg';
      INSERT INTO identity_redaction_requests(provider,reference,sequence,phase,user_id,nonce) SELECT 'stripe','vs_synthetic_rollback',1,'dispatched',user_id,gen_random_uuid() FROM user_deletion_requests WHERE status='failed';`;
    const kept = expect('a file name is lost', "(SELECT count(*) FROM account_deletion_files_unconfirmed WHERE path='SYNTHETIC/1.jpg')=1"), asked = expect('a request is lost', "(SELECT count(*) FROM identity_redaction_requests WHERE reference='vs_synthetic_rollback' AND phase='dispatched')=1");
    assert.equal(check(`${filled}${down}${kept}`).verdict, 'blocked');
    const again = check(`${filled}${down}${up}${kept}${asked}`); assert.deepEqual([again.worker_gate_ready, again.receipts_needing_review], [true, { finished_with_unconfirmed_copies: 1 }]);
    const closed = `INSERT INTO account_deletion_receipt_checks(deletion_request_id,reason) SELECT ${one},'SYNTHETIC'; DELETE FROM account_deletion_files_unconfirmed;`, stays = expect('a check is lost', '(SELECT count(*) FROM account_deletion_receipt_checks)=1');
    const looked = check(`${filled}${closed}${down}${stays}${up}${stays}`); assert.deepEqual([looked.verdict, looked.receipts_needing_review], ['clear', {}]);
  });
  it('is blocked by the rollback of 4411, which leaves the guard of 4403 alone, and clear once it is back', () => {
    const body = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/^(BEGIN|COMMIT);$/gm, ''), up = body(`../../migrations/${OPERATOR}`), down = body(OPERATOR_ROLLBACK);
    const expect = (what: string, condition: string) => `DO $$ BEGIN IF (${condition}) IS DISTINCT FROM true THEN RAISE EXCEPTION 'synthetic: ${what}'; END IF; END $$;`;
    const guards = (name: string) => `(SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND tgrelid='public.user_deletion_requests'::regclass AND tgfoid=to_regprocedure('public.${name}()'))`, held = guards('refuse_deletion_while_held'), operator = guards('refuse_deletion_while_operator_needed');
    const receipt = `INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('${OPERATOR}','synthetic','ci') ON CONFLICT (filename) DO NOTHING;`;
    const same = "(SELECT md5(prosrc) FROM pg_proc WHERE oid='public.refuse_deletion_while_held()'::regprocedure)=(SELECT body FROM older)", undone = `${receipt}CREATE TEMP TABLE older ON COMMIT DROP AS SELECT md5(prosrc) AS body FROM pg_proc WHERE oid='public.refuse_deletion_while_held()'::regprocedure;
      ${down}${expect('the guard of 4403 changed', `${same} AND ${held}=2`)}${expect('the receipt of the migration stays', `NOT EXISTS(SELECT 1 FROM schema_migration_ledger WHERE filename='${OPERATOR}')`)}
      ${expect('the question stays', "to_regprocedure('public.account_trail_payment_needs_operator(uuid)') IS NULL")}${expect('its guard stays', "to_regprocedure('public.refuse_deletion_while_operator_needed()') IS NULL")}`;
    const without = check(undone), back = check(`${undone}${up}${expect('the guards did not come back', `${same} AND ${held}=2 AND ${operator}=2`)}`); assert.deepEqual([without.verdict, without.worker_gate_ready, back.verdict, back.worker_gate_ready], ['blocked', false, 'clear', true]);
    // Undone after 4403 instead of before it, it leaves nothing behind that would stop 4403 from coming back.
    const base = body('../../migrations/4403_account_deletion_open_ends.sql'), off = legacyRollback4403(), wrong = `${off}${down}${expect('a guard stays', "to_regprocedure('public.refuse_deletion_while_held()') IS NULL")}`;
    const late = check(`${wrong}${base}${up}`); assert.deepEqual([check(wrong).worker_gate_ready, late.verdict, late.worker_gate_ready], [false, 'clear', true]);
    // 4403 undone and applied again while 4411 is there: the database goes on asking its question.
    const around = check(`${off}${expect('4411 went with 4403', `${operator}=2`)}${base}${expect('a guard is missing', `${held}=2 AND ${operator}=2`)}`); assert.deepEqual([check(off).worker_gate_ready, around.verdict, around.worker_gate_ready], [false, 'clear', true]);
    // An older 4395 knows no closed case. On that one it does not start either, and says which it needs.
    for (const [gone, says] of [['trail_fare_open_case(uuid)', /4411 needs the 4395 in which an operator can close a case/], ['trail_fare_return_owed(uuid)', /4411 needs the 4395 in which an operator can record money that was sent back by hand/], ['refuse_deletion_while_held()', /4411 needs 4395 and 4403/]] as const) {
      const refused = psql(`BEGIN; DROP FUNCTION public.${gone} CASCADE; ${down}${up} ROLLBACK;`); assert.notEqual(refused.status, 0, gone); assert.match(refused.stderr, says); }
  });
  // Only the former rollback of 4403 leads here. The guard of 4411 is the one that is left, and the question of 4403 that it asks as well is gone.
  it('lets no claim and no last step through while 4403 is undone and 4411 is still there, and both once 4403 is back', () => {
    const base = readFileSync(new URL('../../migrations/4403_account_deletion_open_ends.sql', import.meta.url), 'utf8').replace(/^(BEGIN|COMMIT);$/gm, ''), off = legacyRollback4403();
    const lease = "now()+interval '1 hour'", on = (name: string) => `(SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND tgrelid='public.user_deletion_requests'::regclass AND tgfoid=to_regprocedure('public.${name}()'))`;
    const guards = (held: number) => `DO $$ BEGIN IF ${on('refuse_deletion_while_held')}<>${held} OR ${on('refuse_deletion_while_operator_needed')}<>2 THEN RAISE EXCEPTION 'synthetic: other guards than expected'; END IF; END $$;`;
    // Nobody here has a payment. So nothing but the missing question can stop them.
    for (const [when, request, step] of [
      ['the claim', row('pending'), `UPDATE user_deletion_requests SET status='executing',execution_token=gen_random_uuid(),execution_started_at=now(),execution_lease_expires_at=${lease} WHERE status='pending'`],
      ['the last step', row('executing', claimed(lease)), "UPDATE user_deletion_requests SET execution_subject_id=user_id,failure_code='auth_delete_dispatched' WHERE status='executing'"],
    ] as const) {
      const attempt = (world: string) => psql(`BEGIN; ${request} ${world} ${step} RETURNING 'went through'; ROLLBACK;`);
      for (const [told, world] of [['with both', guards(2)], ['with 4403 back', `${off}${base}${guards(2)}`]] as const) { const done = attempt(world); assert.equal(done.status, 0, `${when} ${told}: ${done.stderr}`); assert.equal(done.stdout.match(/went through/g)?.length, 1, `${when} ${told}`); }
      const refused = attempt(`${off}${guards(0)}`); assert.notEqual(refused.status, 0, `${when} without 4403`); assert.doesNotMatch(refused.stdout, /went through/);
      assert.match(refused.stderr, /function public\.account_trail_payment_open\(uuid\) does not exist[^]*refuse_deletion_while_operator_needed\(\)/, `${when} without 4403`);
    }
  });
  it('refuses preflight and rollback of 4395 when 4403 was removed before 4411', () => {
    const body = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
      .replace(/^(BEGIN(?: TRANSACTION READ ONLY)?|COMMIT|ROLLBACK);$/gm, '');
    const remove4403 = legacyRollback4403();
    const preflight = body('../../../../../docs/qualification/rc-capture-withdrawal/preflight.sql');
    const rollback = body('../../../../../db/rollback/2026-12-18-4395-trail-payment-cancellation-rollback.sql');
    for (const sql of [preflight, rollback]) {
      const refused = psql(`BEGIN;\n${remove4403}\n${sql}\nROLLBACK;`);
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /4411 is installed/);
    }
    assert.equal(check('').worker_gate_ready, true);
  });
  it('blocks where a trip would go with its owner', () => {
    const key = (action: string) => `ALTER TABLE public.trips DROP CONSTRAINT trips_owner_id_fkey; ${action && `ALTER TABLE public.trips ADD CONSTRAINT trips_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES public.profiles(id) ${action};`}`;
    for (const action of ['ON DELETE CASCADE', '', 'ON DELETE RESTRICT', 'ON DELETE SET NULL NOT VALID']) {
      const found = check(key(action)); assert.deepEqual([found.verdict, found.trip_stays_without_its_owner], ['blocked', false], action || 'no key at all');
    }
    const found = check(key('ON DELETE SET NULL')); assert.deepEqual([found.verdict, found.trip_stays_without_its_owner], ['clear', true]);
  });
  it('counts the copies an identity provider never confirmed, and every finished receipt with a mark until somebody closes it', () => {
    const done = (worker: string) => row('completed', { user_id: 'NULL', failure_code: "'auth_delete_confirmed'", worker_version: `'${worker}'` });
    const kept = "INSERT INTO public.identity_copies_unconfirmed(provider,reference) VALUES('stripe','vs_synthetic_target_check');";
    const closed = "INSERT INTO public.account_deletion_receipt_checks(deletion_request_id,reason) SELECT deletion_request_id,'SYNTHETIC' FROM public.user_deletion_requests;";
    for (const [worker, needs] of [['2026-12-18.6+identity-copy-unconfirmed', 'finished_with_unconfirmed_copies'], ['2026-12-18.5+identity-copy-unconfirmed', 'finished_with_unconfirmed_copies'],
      ['2026-12-19.1+storage-unconfirmed', 'finished_with_unconfirmed_copies'], ['2026-12-19.1+earlier-counts-unknown.generated-copy-unconfirmed', 'finished_with_unconfirmed_copies'], ['2026-12-19.1+earlier-counts-unknown', 'finished_with_unknown_counts'], ['2026-12-17.2', 'finished_before_outcomes_were_recorded']]) {
      const found = check(`${done(worker!)} ${kept}`); assert.deepEqual([found.verdict, found.identity_copies_never_confirmed, found.receipts_needing_review], ['review_receipts', 1, { [needs!]: 1 }], worker);
      assert.doesNotMatch(JSON.stringify(found), /vs_synthetic/);
      const after = check(`${done(worker!)} ${closed}`); assert.deepEqual([after.verdict, after.receipts_needing_review], ['clear', {}], `${worker}, closed`);
    }
    assert.equal(check(`${done('2026-12-19.1')} ${kept}`).verdict, 'clear', 'a kept reference alone needs nobody');
  });
  it('refuses to answer a role that row-level security hides receipts from', () => {
    const asked = psql(`BEGIN; ${row('failed', { retry_count: '1' })} CREATE ROLE synthetic_auditor; GRANT USAGE ON SCHEMA public TO synthetic_auditor; GRANT SELECT ON ALL TABLES IN SCHEMA public TO synthetic_auditor;
      SET LOCAL ROLE synthetic_auditor; SET LOCAL row_security = off; ${query} ROLLBACK;`);
    assert.notEqual(asked.status, 0); assert.match(asked.stderr, /row-level security/);
  });
  it('counts the receipts each past writer left for a person', () => {
    const dispatched = { ...claimed("'infinity'"), execution_subject_id: "'$id'", failure_code: "'auth_delete_dispatched'" };
    const done = (worker: string) => row('completed', { user_id: 'NULL', failure_code: "'auth_delete_confirmed'", worker_version: `'${worker}'` });
    const failed = (worker: string, retries = 1) => row('failed', { retry_count: String(retries), worker_version: `'${worker}'` });
    const found = check([
      row('pending'), failed('2026-12-18.3'), failed('2026-12-18.10', 4), failed('2026-12-18.3+earlier-counts-unknown'), failed('2026-12-18.2'), failed('2026-12-18.2', 2), failed('2026-12-17.2'),
      done('2026-12-18.3'), done('2026-12-18.3+earlier-counts-unknown'), done('2026-12-18.3+storage-unconfirmed'), done('2026-12-18.3+identity-requests-unrecorded'), done('2026-12-18.2'),
      row('executed'), row('failed', { retry_count: '1' }), row('failed', { recovery_verified: 'false' }),
      row('executing', claimed("'infinity'")), row('executing', claimed("now()+interval '1 hour'")), row('executing', dispatched),
    ].join('\n'));
    assert.equal(found.verdict, 'review_receipts');
    assert.deepEqual(found.receipts_needing_review, { completed_without_confirmed_identity_removal: 1, earlier_removals_unknown: 4, failed_without_a_vendor_record: 1, finished_with_unconfirmed_copies: 2, finished_with_unknown_counts: 1, finished_before_outcomes_were_recorded: 1,
      from_before_recovery: 1, claimed_and_never_reported_back: 1, claimed_under_a_retired_lease: 1, identity_deletion_dispatched: 1 });
    assert.deepEqual([found.receipts, found.dispatched_and_held_by_a_saved_collection], [18, 0]);
    assert.deepEqual(found.worker_versions, { none: 7, '2026-12-17.2': 1, '2026-12-18.2': 3, '2026-12-18.3': 6, '2026-12-18.10': 1 });
  });
  it('trusts a stamp exactly as the worker does', () => {
    const of = (status: 'failed' | 'completed', worker: string) => check(status === 'failed' ? row('failed', { retry_count: '1', worker_version: `'${worker}'` })
      : row('completed', { user_id: 'NULL', failure_code: "'auth_delete_confirmed'", worker_version: `'${worker}'` }));
    const caveats = RECEIPT_CAVEATS.filter(caveat => caveat !== 'earlier-counts-unknown');
    for (const caveat of [...caveats, 'identity-requests-unrecorded.storage-unconfirmed', caveats.join('.')]) assert.deepEqual(of('failed', `2026-12-18.3+${caveat}`).receipts_needing_review, { failed_with_unconfirmed_copies: 1 }, caveat);
    for (const stamp of ['2027-01-01.1+new-unknown', '2026-12-18.3+made-up', '2026-12-18.3+a+storage-unconfirmed', '2026-12-18.2+made-up', 'worker']) {
      assert.deepEqual(of('failed', stamp).receipts_needing_review, { earlier_removals_unknown: 1 }, stamp);
      assert.deepEqual(of('completed', stamp).receipts_needing_review, { [stamp.includes('storage-unconfirmed') ? 'finished_with_unconfirmed_copies' : 'finished_before_outcomes_were_recorded']: 1 }, stamp);
    }
    assert.deepEqual(of('completed', '2027-01-01.1+storage-unconfirmed.new-unknown').receipts_needing_review, { finished_with_unconfirmed_copies: 1 });
    assert.equal(of('failed', '2026-12-18.202612181200').verdict, 'clear', 'a long revision number is still a number');
  });
  it('finds open deletions with commitments the service cannot read', () => {
    const found = check(`${row('pending')} INSERT INTO public.trail_party_funding(trip,request,version,generation,payer,currency,planned,valid_until,uncovered)
      SELECT gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,user_id,'USD',100,1,0 FROM user_deletion_requests;`);
    assert.deepEqual([found.verdict, found.open_deletions_with_unread_records], ['review_receipts', { trail_trip_funding: 1 }]);
  });
  /** 4397 gives the service role this one read. A target without it is the case here. */
  const BEFORE_4397 = 'REVOKE SELECT (buddy) ON public.rab_rescue_responses FROM service_role;';
  it('flags an open Buddy profile even with zero rescue replies when the worker cannot check the hold', () => {
    const owner = `${BEFORE_4397} ${row('pending')} INSERT INTO public.rent_buddy_profiles(user_id,city)
      SELECT user_id,'SYNTHETIC' FROM public.user_deletion_requests WHERE status='pending';`;
    const found = check(owner);
    assert.equal(found.verdict, 'review_receipts');
    assert.equal(found.buddy_owners_with_uncheckable_rescue_hold, 1);
    assert.deepEqual(found.open_deletions_with_unread_records, {});
    assert.equal(check(row('pending')).buddy_owners_with_uncheckable_rescue_hold, 0);
    const readable = check(owner + ' GRANT SELECT (buddy) ON public.rab_rescue_responses TO service_role;');
    assert.deepEqual([readable.verdict, readable.buddy_owners_with_uncheckable_rescue_hold], ['clear', 0]);
    const other = check(owner + ' GRANT SELECT (revision) ON public.rab_rescue_responses TO service_role;');
    assert.deepEqual([other.verdict, other.buddy_owners_with_uncheckable_rescue_hold], ['review_receipts', 1]);
    const older = check(owner + ' ALTER TABLE public.rab_rescue_responses RENAME TO absent_responses;');
    assert.deepEqual([older.verdict, older.buddy_owners_with_uncheckable_rescue_hold], ['clear', 0]);
  });
  it('counts only open Buddy owners and keeps retired objects blocking even when there are unread holds', () => {
    const world = [
      BEFORE_4397, row('pending'), row('failed', { retry_count: '1' }), row('executing', claimed("'infinity'")),
      row('executed'), "INSERT INTO public.rent_buddy_profiles(user_id,city) SELECT user_id,'SYNTHETIC' FROM public.user_deletion_requests;",
      'ALTER TABLE public.user_deletion_requests ADD COLUMN auth_check_after timestamptz;',
    ].join('\n');
    const found = check(world);
    assert.deepEqual([found.verdict, found.buddy_owners_with_uncheckable_rescue_hold], ['blocked', 3]);
  });
  it('counts the rows that name a file whose path is not their person\'s, and only those', () => {
    const mine = randomUUID(), theirs = randomUUID(), other = randomUUID(), asset = randomUUID();
    const person = (id: string) => `INSERT INTO auth.users(id,email) VALUES('${id}','${id}@synthetic.invalid'); INSERT INTO profiles(id,handle,name) VALUES('${id}','synth_${id.slice(0, 8)}','SYNTHETIC') ON CONFLICT (id) DO NOTHING;`;
    // Rows that a restore or an old backfill left are refused to a new writer.
    const world = (assets: Array<[owner: string, uploader: string, path: string, thumb?: string]>, posts: Array<[path: string, thumb?: string, feed?: string]> = []) => `${person(mine)} ${person(theirs)} SET LOCAL session_replication_role=replica;
      ${assets.map(([owner, uploader, path, thumb], i) => `INSERT INTO media_assets(id,owner_user_id,uploader_user_id,storage_bucket,storage_path,thumbnail_path,media_type,mime_type,width,height) VALUES('${i ? randomUUID() : asset}','${owner}','${uploader}','post-media','${path}',${thumb ? `'${thumb}'` : 'NULL'},'image','image/jpeg',10,10);`).join('\n')}
      ${posts.length ? `INSERT INTO posts(id,author_id,content,visibility,status) VALUES('${other}','${mine}','SYNTHETIC','private','active');` : ''}
      ${posts.map(([path, thumb, feed]) => `INSERT INTO post_media(post_id,user_id,media_type,mime_type,storage_path,thumbnail_storage_path,feed_storage_path) VALUES('${other}','${mine}','image','image/jpeg','${path}',${thumb ? `'${thumb}'` : 'NULL'},${feed ? `'${feed}'` : 'NULL'});`).join('\n')}`;
    const rows = (...args: Parameters<typeof world>) => { const found = check(world(...args)); return [found.verdict, found.rows_naming_a_file_not_known_to_be_theirs]; };
    assert.deepEqual(rows([[mine, mine, `_recovered/${asset}/${other}/original.jpg`], [mine, mine, `${mine}/1.jpg`, `${mine}/1.thumb.jpg`], [mine, mine, `stories/${mine}/1.jpg`]],
      [[`${mine}/1.jpg`, `${mine}/1.thumb.jpg`, `${mine}/1.feed.jpg`], [''], [`covers/${mine}/1.jpg`], [`_recovered/${asset}/${other}/original.jpg`]]), ['clear', {}]);
    assert.deepEqual(rows([[mine, mine, `${theirs}/1.jpg`], [mine, mine, `${mine}/2.jpg`, `${theirs}/2.thumb.jpg`], [mine, theirs, `${theirs}/3.jpg`], [mine, mine, 'generated-visuals/event/1/hero.webp'],
      [mine, mine, `_recovered/${other}/${other}/original.jpg`], [mine, mine, `${mine}/../${theirs}/4.jpg`], [mine, mine, `${mine}/5.jpg`], [mine, theirs, `${mine}/6.jpg`]],
    [[`${theirs}/1.jpg`], [`${mine}/1.jpg`, `${theirs}/1.thumb.jpg`, `${theirs}/1.feed.jpg`], [`${mine}/2.jpg`, undefined, `stories/${theirs}/2.jpg`], [`${mine}/3.jpg`]]),
    ['review_receipts', { media_records: 7, post_media_rows: 3 }]);
  });
  it('counts a media record whose whole list of files the worker would refuse', () => {
    const mine = randomUUID(), theirs = randomUUID(), asset = randomUUID(), post = randomUUID(), at = `${asset}/${post}`;
    const person = (id: string) => `INSERT INTO auth.users(id,email) VALUES('${id}','${id}@synthetic.invalid'); INSERT INTO profiles(id,handle,name) VALUES('${id}','synth_${id.slice(0, 8)}','SYNTHETIC') ON CONFLICT (id) DO NOTHING;`;
    const record = (path: string, owner = mine) => `INSERT INTO media_assets(id,owner_user_id,uploader_user_id,storage_bucket,storage_path,media_type,mime_type,width,height) VALUES('${asset}','${owner}','${owner}','post-media','${path}','image','image/jpeg',10,10);`;
    const shown = (user: string, path: string, columns = '', values = '') => `INSERT INTO posts(id,author_id,content,visibility,status) VALUES('${post}','${user}','SYNTHETIC','private','active');
      INSERT INTO post_media(post_id,user_id,media_type,mime_type,storage_path${columns}) VALUES('${post}','${user}','image','image/jpeg','${path}'${values});`;
    const was = (sourcePath: string) => `INSERT INTO media_asset_lifecycle_events(media_asset_id,actor_user_id,event_type,details) VALUES('${asset}','${mine}','retention_original_prepared','${JSON.stringify({ bucket: 'post-media', sourcePath, retainedPath: `_retained/${at}/original` })}');`;
    const rows = (world: string) => { const found = check(`${person(mine)} ${person(theirs)} SET LOCAL session_replication_role=replica; ${world}`); return [found.verdict, found.rows_naming_a_file_not_known_to_be_theirs]; };
    const clear = ['clear', {}], records = ['review_receipts', { media_records: 1 }], both = ['review_receipts', { media_records: 1, post_media_rows: 1 }], posts = ['review_receipts', { post_media_rows: 1 }];
    const foreignCopy = record(`${mine}/1.jpg`) + shown(mine, `${mine}/1.jpg`, ',feed_storage_path', `,'${theirs}/1.feed.jpg'`);
    const stranger = record(`${mine}/1.jpg`) + shown(theirs, `${mine}/1.jpg`);
    for (const [what, world, expected] of [
      ['a post of somebody else', stranger, both],
      ['a copy of somebody else', foreignCopy, both],
      ['a copy nobody can place', record(`${mine}/1.jpg`) + shown(mine, `${mine}/1.jpg`, ',recovery_snapshot', `,'{"thumbnail_url":"x"}'`), records],
      ['a copy that has its place', record(`${mine}/1.jpg`) + shown(mine, `${mine}/1.jpg`, ',thumbnail_storage_path,recovery_snapshot', `,'${mine}/1.thumb.jpg','{"thumbnail_url":"x"}'`), clear],
      ['a first file of somebody else', record(`_recovered/${at}/original.jpg`) + was(`${theirs}/1.jpg`), records],
      ['a first file of their own', record(`_recovered/${at}/original.jpg`) + was(`${mine}/1.jpg`), clear],
      ['a path with an empty part', record(`${mine}//1.jpg`), records],
      ['an empty place for the thumbnail', `${record(`${mine}/1.jpg`)} UPDATE media_assets SET thumbnail_path='' WHERE id='${asset}';`, records],
      ['a path that is too long once every sign in it counts in full', record(`${mine}/${'😀'.repeat(1006)}`), records],
      ['the longest path with such signs that is accepted', record(`${mine}/${'😀'.repeat(1005)}`), clear],
      ['a place in Storage that the removal does not accept', record(`${mine}/1.jpg`).replace("'post-media'", "'Post_Media'"), records],
      ['a size below zero', `${record(`${mine}/1.jpg`)} UPDATE media_assets SET size_bytes=-1 WHERE id='${asset}';`, records],
      ...['%2e%2e', '%2E', '.%2e', '%2E.'].map(step => [`a path with the escaped step ${step}`, record(`${mine}/${step}/${theirs}/1.jpg`) + shown(mine, `${mine}/${step}/${theirs}/1.jpg`), both]),
      ['a path with an escaped slash around a step', record(`${mine}/a%2f..%2F1.jpg`) + shown(mine, `${mine}/a%2f..%2F1.jpg`), both],
      ['a name with a percent sign, an escaped dot or an escaped slash in it', record(`${mine}/50%.jpg`) + shown(mine, `${mine}/1%2ejpg`, ',feed_storage_path', `,'${mine}/a%2Fb.feed.jpg'`), ['review_receipts', {}]],
      ['their own folder in capital letters', record(`${mine.toUpperCase()}/1.jpg`) + shown(mine, `${mine.toUpperCase()}/1.jpg`), clear],
      ['a path with a backslash', record(`${mine}/a\\1.jpg`), records],
      ['a path that leaves its folder', record(`_recovered/${asset}/../../${mine}/1.jpg`), records],
      ['a restored file of their own', record(`_recovered/${at}/original.jpg`) + shown(mine, `_recovered/${at}/original.jpg`), clear],
      ['a restored file of somebody else', record(`_recovered/${at}/original.jpg`, theirs) + shown(mine, `_recovered/${at}/original.jpg`), ['review_receipts', { media_records: 1, post_media_rows: 1 }]],
      ['a restored file whose record is gone', shown(mine, `_recovered/${at}/original.jpg`), clear],
      ['a path that only looks restored', shown(mine, `_recovered/${asset}/original.jpg`), posts],
    ] as Array<[string, string, unknown]>) assert.deepEqual(rows(world), expected, what);
    // A database before 4041 has no list. The record's own two paths still count.
    const before = 'DROP FUNCTION public.media_permanent_purge_paths(uuid) CASCADE;';
    for (const [world, expected] of [[record(`${theirs}/1.jpg`), records], [`${record(`${mine}/1.jpg`)} UPDATE media_assets SET thumbnail_path='' WHERE id='${asset}';`, records], [record(`${mine}/1.jpg`), clear], [stranger, posts]] as const) assert.deepEqual(rows(world + before), expected);
  });
  it('counts the rows whose file Storage may have under another name, in every place that names one', () => {
    const mine = randomUUID(), asset = randomUUID(), post = randomUUID();
    const world = (path: string, thumb: string | null, shown: [string, string | null, string | null]) => { const lit = (value: string | null) => value === null ? 'NULL' : `'${value}'`; return `INSERT INTO auth.users(id,email) VALUES('${mine}','${mine}@synthetic.invalid');
      INSERT INTO profiles(id,handle,name) VALUES('${mine}','synth_${mine.slice(0, 8)}','SYNTHETIC') ON CONFLICT (id) DO NOTHING; SET LOCAL session_replication_role=replica;
      INSERT INTO media_assets(id,owner_user_id,uploader_user_id,storage_bucket,storage_path,thumbnail_path,media_type,mime_type,width,height) VALUES('${asset}','${mine}','${mine}','post-media','${mine}/${path}',${lit(thumb && `${mine}/${thumb}`)},'image','image/jpeg',10,10);
      INSERT INTO posts(id,author_id,content,visibility,status) VALUES('${post}','${mine}','SYNTHETIC','private','active');
      INSERT INTO post_media(post_id,user_id,media_type,mime_type,storage_path,thumbnail_storage_path,feed_storage_path) VALUES('${post}','${mine}','image','image/jpeg',${shown.map(name => lit(name && `${mine}/${name}`)).join(',')});`; };
    const told = (...args: Parameters<typeof world>) => { const found = check(world(...args)); return [found.verdict, found.rows_whose_file_may_have_another_name, found.rows_naming_a_file_not_known_to_be_theirs]; };
    const media = { media_records: 1 }, posts = { post_media_rows: 1 };
    for (const [what, args, counted] of [
      ['a question mark', ['1.jpg?v=2', null, ['2.jpg', null, null]], media], ['a hash in the thumbnail', ['1.jpg', '1#.jpg', ['2.jpg', null, null]], media], ['a space at the end', ['1.jpg ', null, ['2.jpg', null, null]], media],
      ['an escaped sign in a post', ['1.jpg', null, ['a%20b.jpg', null, null]], posts], ['one in its thumbnail', ['1.jpg', null, ['2.jpg', 'a%0Ab.jpg', null]], posts], ['one in its feed copy', ['1.jpg', null, ['2.jpg', null, 'a%C3%BC.jpg']], posts],
      // 4041 lists what a post says about copies for the record of the same file.
      ['a copy of the photo of the record', ['1.jpg', null, ['1.jpg', 'a%20b.jpg', null]], { ...media, ...posts }],
    ] as Array<[string, Parameters<typeof world>, unknown]>) assert.deepEqual(told(...args), ['review_receipts', counted, {}], what);
    for (const name of ['1.jpg', '50%.jpg', '1%2.jpg', 'a b.jpg', 'ü+&.jpg']) assert.deepEqual(told(name, `t-${name}`, [name, `t-${name}`, `f-${name}`]), ['clear', {}, {}], name);
  });
  it('finds a dispatched deletion that a Saved collection refuses', () => {
    const found = check(`${row('executing', { ...claimed("'infinity'"), execution_subject_id: "'$id'", failure_code: "'auth_delete_dispatched'" })}
      INSERT INTO collections(owner_id,name,is_default) SELECT user_id,'Saved',true FROM user_deletion_requests WHERE status='executing';`);
    assert.equal(found.dispatched_and_held_by_a_saved_collection, 1);
  });
});

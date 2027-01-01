/** Releasing a deletion that never reported back (4455), over the route and a real database.
 * The attempts are the real executor, stopped at a call. Deletion is switched on only while a
 * case needs one that was cut off; everything an administrator does here is done with it OFF.
 *
 * A stop before and after every single write is in the proposal's own test
 * (docs/qualification/account-deletion-recovery). Here: the installation, the route, the
 * marker the claim sets, and that a release can neither start nor finish a deletion. */
import { after, before, describe, it } from 'node:test'; import '../helpers/withoutRulings.js';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import express from 'express';
import adminRouter from '../../routes/admin.js';
import { _setTestClient } from '../../lib/http.js';
import { _setTestServiceClient } from '../../lib/supabase.js';
import { DELETION_SWITCHED_OFF } from '../../services/accountDeletion/deletionSwitch.js';
import { executeAccountDeletion, reconcileAccountDeletion } from '../../services/accountDeletion/AccountDeletionService.js';
import { readDeletionReconciliation } from '../../services/accountDeletion/DeletionReconciliation.js';
import { RELEASE_MIGRATION } from '../../services/accountDeletion/interruptedRelease.js';
import { interruptionHarness, nth, type Fault, type Row } from '../helpers/accountDeletionInterruption.js';
import { openPressedLayoverDb, PRESSED_SKIP_REASON } from './pressedLayoverDb.js';
import { migration, rollback } from './proposalFixtures.js';

const INSTALL = migration(4455), UNDO = rollback(4455), RELEASE = 'public.release_interrupted_account_deletion(uuid,uuid,uuid,text)';

describe('release of an interrupted account deletion', { skip: PRESSED_SKIP_REASON }, () => {
  let db: Awaited<ReturnType<typeof openPressedLayoverDb>>, h: ReturnType<typeof interruptionHarness>, admin: string, server: Server, base: string;
  const previous = process.env.ACCOUNT_DELETION_ENABLED;
  type Subject = Awaited<ReturnType<ReturnType<typeof interruptionHarness>['requested']>>;
  /** Installs the file, or takes it back, as the applier and an operator do. */
  const install = async () => { await db.exec(INSTALL); await db.exec(`INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('${RELEASE_MIGRATION.filename}','${RELEASE_MIGRATION.checksum}','manual')`); };
  const refused = async (sql: string, words: RegExp) => { await assert.rejects(db.exec(sql), words); await db.exec('ROLLBACK'); };
  const forget = () => db.exec('UPDATE user_deletion_requests SET earlier_counts_unknown=false WHERE earlier_counts_unknown');
  const present = async () => (await h.one(`SELECT to_regprocedure('${RELEASE}') IS NOT NULL AS release, to_regprocedure('public.mark_unknown_deletion_counts()') IS NOT NULL AS mark,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='user_deletion_requests' AND column_name='earlier_counts_unknown') AS marker,
    EXISTS(SELECT 1 FROM schema_migration_ledger WHERE filename='${RELEASE_MIGRATION.filename}') AS listed`))!;
  const ALL = { release: true, mark: true, marker: true, listed: true }, NONE = { release: false, mark: false, marker: false, listed: false };

  before(async () => {
    delete process.env.ACCOUNT_DELETION_ENABLED;
    db = await openPressedLayoverDb(); admin = (await db.seedUser('release-admin')).id;
    await db.exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`);
    h = interruptionHarness(db, admin);
    await db.exec(UNDO); // A migrated database has 4455. The first case needs one from before it.
    const app = express(); app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, error() {}, debug() {} }; next(); }); app.use(express.json()); app.use(adminRouter);
    server = createServer(app); await new Promise<void>(done => server.listen(0, '127.0.0.1', done)); base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(async () => {
    if (previous === undefined) delete process.env.ACCOUNT_DELETION_ENABLED; else process.env.ACCOUNT_DELETION_ENABLED = previous;
    _setTestClient(null, false); _setTestServiceClient(null);
    if (server) await new Promise(done => server.close(done));
    await db?.close();
  });

  /** The only place where an attempt may run: it is cut off, or it is the reviewed one after a release. */
  async function attempt(s: Subject, fault?: Fault, pause?: (call: string) => Promise<void> | void) {
    const w = h.worker(s.user, fault, pause); process.env.ACCOUNT_DELETION_ENABLED = 'true';
    try { return { w, outcome: await executeAccountDeletion(w.client, s.user, s.opts) }; } finally { delete process.env.ACCOUNT_DELETION_ENABLED; }
  }
  const age = (s: Subject) => db.exec(`UPDATE moderation_actions SET created_at=created_at-interval '16 minutes' WHERE target_user_id='${s.user}' AND action_type='account_permanent_deletion_authorized'`);
  async function cutOff(call = 'rpc/erase_account_post') { const s = await h.requested(); await attempt(s, { mode: 'stop-after', at: nth(call) }); await age(s); return s; }
  /** An administrator, over HTTP. `calls` is everything the server then asked of the database and the providers. */
  async function http(s: Subject, method: 'GET' | 'POST', path: string, body?: Row, actor = admin) {
    const w = h.worker(s.user), auth = { ...w.client.auth, getUser: async () => ({ data: { user: { id: actor } }, error: null }) };
    const client = new Proxy(w.client, { get: (target, key) => key === 'auth' ? auth : Reflect.get(target, key) }) as any;
    _setTestClient(client, true); _setTestServiceClient(client);
    const response = await fetch(`${base}/admin/deletion-requests${path}`, { method, headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as any, calls: w.calls };
  }
  const idOf = async (s: Subject) => String((await h.receiptOf(s.generation)).deletion_request_id);
  const reconcile = async (s: Subject, body: Row = {}, actor?: string) => http(s, 'POST', `/${await idOf(s)}/reconcile`, { generation: s.generation, reason: 'The worker was stopped with its server', ...body }, actor);
  /** A digest of every row of every table, the sign-in identities and the stored files. */
  async function everything() {
    const tables = await db.query<Row>(`SELECT format('%I.%I',schemaname,tablename) AS name FROM pg_tables WHERE schemaname IN ('public','auth','storage') ORDER BY 1`), found: Record<string, string> = {};
    for (let from = 0; from < tables.length; from += 40) for (const row of await db.query<Row>(tables.slice(from, from + 40).map(({ name }) =>
      `SELECT '${name}' AS name, count(*)||':'||coalesce(sum(hashtextextended(t::text,0)::numeric),0) AS digest FROM ${name} t`).join(' UNION ALL '))) found[row.name] = row.digest;
    return { ...found, files: [...h.objects].sort().join() };
  }
  const changed = (a: Record<string, string>, b: Record<string, string>) => Object.keys({ ...a, ...b }).filter(name => a[name] !== b[name]).sort();
  const marked = async (s: Subject) => (await h.one(`SELECT earlier_counts_unknown AS u FROM user_deletion_requests WHERE recovery_generation='${s.generation}'`))!.u;
  let stuck: Subject, legacy: Subject, known: Subject;

  it('CONTROL: without 4455 an attempt that was cut off is stuck for good', async () => {
    assert.deepEqual(await present(), NONE);
    stuck = await cutOff(); const row = await h.receiptOf(stuck.generation);
    assert.deepEqual([row.status, row.execution_subject_id], ['executing', null]);
    assert.equal((await attempt(stuck)).outcome.steps[0]!.error, 'deletion_not_claimable');
    const { status, body } = await reconcile(stuck);
    assert.deepEqual([status, body.error], [409, 'conflict']); assert.match(body.message, /remains on hold/);
    assert.deepEqual(await h.receiptOf(stuck.generation), row, 'nothing moved it');
    const found = await readDeletionReconciliation(db.client, await idOf(stuck));
    assert.ok(found.kind === 'ok' && found.report.nextAction === 'hold_for_decision' && /4455 is not installed/.test(found.report.decisionNeeded!));
    const listed = (await http(stuck, 'GET', '')).body.requests.find((item: Row) => item.id === row.deletion_request_id);
    assert.deepEqual([listed.can_release, listed.can_reconcile], [false, false]);
  });
  it('installs once, marks only counts that were never recorded, and undoes itself only when no marker would be lost', async () => {
    known = await h.requested(); legacy = await h.requested();
    await db.exec(`UPDATE user_deletion_requests SET recovery_verified=false WHERE recovery_generation='${legacy.generation}'`);
    const prior = await h.receiptOf(legacy.generation);
    await install(); assert.deepEqual(await present(), ALL);
    assert.deepEqual([await marked(known), await marked(legacy), await marked(stuck)], [false, true, false], 'the attempt that was cut off had stamped its receipt, so its counts are known'); assert.deepEqual(await h.receiptOf(legacy.generation), prior, 'no number was made up');
    await refused(INSTALL, /already installed/); await refused(UNDO, /unknown earlier counts exist/);
    assert.deepEqual([await present(), await marked(legacy)], [ALL, true], 'the refusal lost nothing');
    await forget(); await db.exec(UNDO); assert.deepEqual(await present(), NONE); await refused(UNDO, /not the 4455 one/);
    await install(); assert.deepEqual([await present(), await marked(legacy)], [ALL, true], 'a new installation finds the same receipts');
    for (const [role, may] of [['anon', false], ['authenticated', false], ['service_role', true]] as const) assert.equal((await h.one(`SELECT has_function_privilege('${role}','${RELEASE}','EXECUTE') AS ok`))!.ok, may, role);
    await db.exec(`BEGIN; CREATE OR REPLACE FUNCTION ${RELEASE.replace('(uuid,uuid,uuid,text)', '(p_actor uuid,p_request uuid,p_generation uuid,p_reason text)')} RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb'`);
    await refused(UNDO.replace('BEGIN;', ''), /not the 4455 one/); assert.deepEqual(await present(), ALL);
  });
  it('with deletion OFF a release changes the receipt, its audit record, and nothing else anywhere', async () => {
    assert.equal(process.env.ACCOUNT_DELETION_ENABLED, undefined);
    const s = await cutOff('rpc/remove_account_media_asset'), content = await h.content(s.user), token = (await h.receiptOf(s.generation)).execution_token, before = await everything();
    assert.ok(content.auth === 1 && content.bytes.length > 0, 'there is something left that a deletion would take');    const { status, body, calls } = await reconcile(s);
    assert.deepEqual([status, body], [200, { ok: true, completed: false, released: true, alreadyReleased: false, deletionRequestId: await idOf(s), generation: s.generation }]);
    assert.deepEqual(calls.filter(call => !call.startsWith('GET ')), ['rpc/settle_account_auth_deletion', 'rpc/release_interrupted_account_deletion'], 'no file, no sign-in identity, no claim');
    assert.deepEqual(changed(before, await everything()), ['public.moderation_actions', 'public.user_deletion_requests']);
    assert.deepEqual(await h.content(s.user), content);
    const row = await h.receiptOf(s.generation);
    assert.deepEqual([row.status, row.user_id, row.execution_token, row.failure_code, row.retry_count], ['failed', s.user, null, 'execution_interrupted', 1]);
    const audit = await db.query<Row>(`SELECT performed_by,reason,metadata FROM moderation_actions WHERE target_user_id='${s.user}' AND action_type='account_permanent_deletion_interrupted'`);
    assert.deepEqual(audit, [{ performed_by: admin, reason: 'The worker was stopped with its server', metadata: { deletion_request_id: row.deletion_request_id, generation: s.generation, execution_token: token } }]);

    // Nothing goes on from there while deletion is off: not a new attempt, not a confirmation, not a second release.
    const released = await everything();
    const refusedAttempt = await http(s, 'POST', `/${s.user}/execute`, { generation: s.generation, reason: 'Synthetic attempt' });
    assert.equal(refusedAttempt.status, 409, JSON.stringify(refusedAttempt.body)); assert.ok(JSON.stringify(refusedAttempt.body).includes(DELETION_SWITCHED_OFF));
    const w = h.worker(s.user); assert.deepEqual([(await executeAccountDeletion(w.client, s.user, s.opts)).ok, w.calls], [false, []], 'it does not even ask the database');
    assert.equal((await reconcileAccountDeletion(db.client, row.deletion_request_id, s.opts)).ok, false);
    const twice = (await reconcile(s)).body; assert.deepEqual([twice.released, twice.alreadyReleased, twice.completed], [true, true, false], 'asking again only repeats the answer');
    assert.deepEqual([changed(released, await everything()), h.authCount(s.user)], [[], 0]);
    const found = await readDeletionReconciliation(db.client, row.deletion_request_id);
    assert.ok(found.kind === 'ok' && found.report.phase === 'failed' && /switched off on this server/.test(found.report.decisionNeeded!), JSON.stringify(found));
  });
  it('refuses with a reason, and changes nothing, for the wrong moment, person, request or stage', async () => {
    const s = await h.requested(); await attempt(s, { mode: 'stop-after', at: nth('rpc/erase_account_post') });
    const sent = await h.requested(); await attempt(sent, { mode: 'stop-before', at: nth('auth.deleteUser') }); await age(sent);
    const idle = await h.requested(), before = await everything();
    const early = await reconcile(s); assert.deepEqual([early.status, /less than 15 minutes ago/.test(early.body.message)], [409, true], JSON.stringify(early.body));
    for (const item of [sent, idle]) { const held = await reconcile(item); assert.deepEqual([held.status, /remains on hold/.test(held.body.message)], [409, true], JSON.stringify(held.body)); }
    assert.equal((await reconcile(s, { generation: randomUUID() })).status, 409); assert.equal((await reconcile(s, { reason: '  ' })).status, 400);
    assert.equal((await reconcile(s, {}, s.user)).status, 403);
    assert.deepEqual(changed(before, await everything()), [], 'nothing changed');
    await age(s); await db.exec(`INSERT INTO user_account_states(user_id,state) VALUES('${admin}','suspended')`);
    try { const banned = await reconcile(s); assert.equal(banned.body.released, undefined); assert.ok(banned.status >= 400); } finally { await db.exec(`DELETE FROM user_account_states WHERE user_id='${admin}'`); }
    const pair = await Promise.all([reconcile(s), reconcile(s)]);
    assert.ok(pair.some(({ body }) => body.released === true && body.alreadyReleased === false), JSON.stringify(pair.map(({ body }) => body)));
    assert.equal((await h.one(`SELECT count(*)::int AS n FROM moderation_actions WHERE target_user_id='${s.user}' AND action_type='account_permanent_deletion_interrupted'`))!.n, 1, 'two administrators at once release it once');
  });
  it('a worker that comes back after the release cannot delete the sign-in identity, and a reviewed attempt completes the same receipt', async () => {
    const s = await h.requested(); let met = false;
    const { outcome } = await attempt(s, undefined, async call => {
      if (met || call !== 'rpc/prepare_account_auth_deletion') return;
      met = true; await age(s); assert.deepEqual((await db.client.rpc('release_interrupted_account_deletion', { p_actor: admin, p_request: await idOf(s), p_generation: s.generation, p_reason: 'Synthetic release' })).data, { ok: true, alreadyReleased: false });
    });
    assert.deepEqual([met, outcome.ok, h.authCount(s.user), await h.authPresent(s.user)], [true, false, 0, true]);
    assert.equal((await h.receiptOf(s.generation)).status, 'failed');
    const id = await idOf(s); assert.equal((await attempt(s)).outcome.ok, true);
    const row = await h.receiptOf(s.generation);
    assert.deepEqual([row.deletion_request_id, row.status, row.deleted_counts, row.tombstoned_counts, h.authCount(s.user)], [id, 'completed', { posts: 1, media_assets: 1, media_events: 2 }, { posts: 1 }, 1]);
  });
  it('the claim marks a later receipt whose earlier counts nobody recorded, and no other', async () => {
    const old = await h.requested(), clean = await h.requested(), refusedOnce = await h.requested();
    await db.exec(`UPDATE user_deletion_requests SET recovery_verified=false WHERE recovery_generation='${old.generation}'; UPDATE user_deletion_requests SET status='failed',retry_count=1 WHERE recovery_generation='${refusedOnce.generation}'`);
    assert.deepEqual(await Promise.all([old, clean, refusedOnce].map(marked)), [false, false, false]);
    // `clean` is claimed for the first time. `refusedOnce` failed before it wrote the fence, so it erased nothing.
    for (const s of [old, clean, refusedOnce]) await attempt(s, { mode: 'stop-after', at: nth('rpc/claim_account_permanent_deletion') });
    assert.deepEqual(await Promise.all([old, clean, refusedOnce].map(marked)), [true, false, false]);
    // One that got as far as erasing and left no stamp: what the next attempt counts may not be all.
    const stamped = await cutOff(), partly = await cutOff(); await db.exec(`UPDATE user_deletion_requests SET worker_version=NULL WHERE recovery_generation='${partly.generation}'`);
    const offered = (await http(stamped, 'GET', '')).body.requests.find((item: Row) => item.recovery_generation === stamped.generation), due = await readDeletionReconciliation(db.client, await idOf(stamped));
    assert.deepEqual([offered.can_release, offered.can_reconcile, due.kind === 'ok' && due.report.nextAction], [true, false, 'resolve_hold_then_review'], 'the queue and the report offer it');
    for (const s of [stamped, partly]) { assert.equal((await reconcile(s)).body.released, true); assert.equal(await marked(s), false); assert.equal((await attempt(s)).outcome.ok, true); }
    assert.equal(await marked(stamped), false, 'a worker that counts leaves its stamp, and its counts are known'); assert.deepEqual([await marked(partly), (await h.receiptOf(partly.generation)).status], [true, 'completed'], 'the marker survives completion');
    assert.match(String((await h.receiptOf(partly.generation)).worker_version), /earlier-counts-unknown/, 'the service says the same');
  });
});

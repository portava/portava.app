/** Account deletion interrupted by real process death, then replayed.
 *
 * Each worker is its own process with its own database sessions. It is killed
 * with SIGKILL at a named call, so what survives is what was committed and what
 * the providers wrote to their own file (erasureProviders.ts). Every case is
 * replayed by a restarted worker and a competing one at the same time.
 *
 * The question asked after every case is put to the provider, not the receipt:
 * was any irreversible effect performed twice?
 *
 * `releaseForTest` stands in for the release authority the owner has not
 * decided. It is SQL in a disposable database and not a product path: nothing in
 * the product releases a claim whose worker vanished.
 * Evidence and limits: docs/qualification/claude-erasure-reconciliation/README.md */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { DELETION_WORKER_VERSION, type DeletionOutcome, type reconcileAccountDeletion } from '../../services/accountDeletion/AccountDeletionService.js';
import type { DeletionPhase, DeletionReconciliation, DeletionReconciliationResult } from '../../services/accountDeletion/DeletionReconciliation.js';
import { REFUSING_REFERENCES } from '../../services/accountDeletion/erasureHolds.js';
import { interruptionHarness, type Row } from '../helpers/accountDeletionInterruption.js';
import { openErasureProviders, type ErasureProviders } from '../helpers/erasureProviders.js';
import { erasureWorkers, type Worker } from '../helpers/erasureWorkers.js';
import type { Stop } from '../helpers/erasureWorker.js';
import { openPressedLayoverDb, PRESSED_SKIP_REASON } from './pressedLayoverDb.js';

type ReconciliationOutcome = Awaited<ReturnType<typeof reconcileAccountDeletion>>;

describe('account deletion interrupted by process death', { skip: PRESSED_SKIP_REASON, concurrency: 4 }, () => {
  let db: Awaited<ReturnType<typeof openPressedLayoverDb>>, h: ReturnType<typeof interruptionHarness>, admin: string;
  let auth: pg.Pool, providers: ErasureProviders, pool: ReturnType<typeof erasureWorkers>, folder: string;
  const idle: Worker[] = [];
  const openProviders = () => openErasureProviders(join(folder, 'providers.jsonl'), async id => Boolean((await auth.query('DELETE FROM auth.users WHERE id=$1', [id])).rowCount));

  before(async () => {
    db = await openPressedLayoverDb();
    admin = (await db.seedUser('erasure-operator')).id;
    await db.exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`);
    h = interruptionHarness(db, admin);
    folder = mkdtempSync(join(tmpdir(), 'erasure-providers-'));
    auth = new pg.Pool({ connectionString: db.databaseUrl!, max: 4, application_name: 'erasure-auth-provider' });
    providers = await openProviders();
    pool = erasureWorkers(db.databaseUrl!, providers.url);
    idle.push(...await Promise.all(Array.from({ length: 6 }, () => pool.start())));
  });
  after(async () => {
    try { await pool?.close(); await providers?.close(); await auth?.end(); }
    finally {
      for (let wait = 0; db && wait < 50 && (await db.query<Row>(`SELECT 1 FROM pg_stat_activity WHERE application_name LIKE 'erasure-%'`)).length; wait++) await new Promise(done => setTimeout(done, 100));
      await db?.close(); if (folder) rmSync(folder, { recursive: true });
    }
  });

  const take = async () => idle.pop() ?? pool.start();
  const give = (worker: Worker) => { if (worker.alive()) idle.push(worker); };

  interface Subject { user: string; thread: string; generation: string; opts: { actorId: string; generation: string; reason: string }; request: string; redaction: string; canonical: string; draft: string; bulk: string[] }
  /** One account with every kind of external object, an identity check held by a
   * vendor, and the default Saved collection every account gets. */
  async function subject(): Promise<Subject> {
    const account = await h.requested(), redaction = `vs_${randomUUID()}`, { user } = account;
    for (const path of [...h.objects].filter(path => path.includes(`/${user}/`))) providers.put(path);
    await db.exec(`INSERT INTO identity_verifications(user_id,provider,provider_session_id,provider_verification_ref,status) VALUES('${user}','stripe','${redaction}','${redaction}','verified');
      INSERT INTO collections(owner_id,name,is_default,position) VALUES('${user}','Saved',true,0)`);
    return { ...account, redaction, request: (await receipt(account)).deletion_request_id,
      canonical: `post-media/${user}/asset.jpg`, draft: `post-media/${user}/draft.jpg`, bulk: [`post-media/${user}/1700000000001.jpg`, `post-media/${user}/story.jpg`] };
  }
  const receipt = (s: { generation: string }) => h.receiptOf(s.generation);
  const execute = (worker: Worker, s: Subject, ...stops: Stop[]) => worker.run<DeletionOutcome>('execute', [s.user, s.opts], ...stops);
  async function interrupt(s: Subject, stop: Omit<Stop, 'then'>) {
    const worker = await take();
    assert.equal(await execute(worker, s, { ...stop, then: 'die' }).result, null, `the process died ${stop.at} ${stop.call}`);
    assert.equal(worker.alive(), false);
  }
  /** A restarted worker and a competing one, at the same moment. */
  async function replay(s: Subject): Promise<DeletionOutcome[]> {
    const pair = await Promise.all([take(), take()]);
    const outcomes = await Promise.all(pair.map(worker => execute(worker, s).result));
    pair.forEach(give);
    return outcomes as DeletionOutcome[];
  }
  async function confirm(s: Subject, workers = 2): Promise<ReconciliationOutcome[]> {
    const taken = await Promise.all(Array.from({ length: workers }, take));
    const outcomes = await Promise.all(taken.map(worker => worker.run<ReconciliationOutcome>('reconcile', [s.request, s.opts]).result));
    taken.forEach(give);
    return outcomes as ReconciliationOutcome[];
  }
  async function report(s: Subject): Promise<DeletionReconciliation> {
    const worker = await take(), before = await snapshot(s);
    const result = await worker.run<DeletionReconciliationResult>('report', [s.request, s.generation]).result;
    give(worker);
    assert.equal(result?.kind, 'ok'); assert.ok(result?.kind === 'ok');
    assert.deepEqual(await snapshot(s), before, 'the report changes nothing');
    const text = JSON.stringify(result.report);
    for (const secret of [s.user, s.redaction, before.receipt.execution_token, 'asset.jpg', 'draft.jpg']) if (secret) assert.equal(text.includes(secret), false, 'the report names no person, token, path or vendor reference');
    return result.report;
  }
  const sends = (s: Subject) => [...providers.requests('storage.remove', s.user), ...providers.requests('auth.delete', s.user), ...providers.requests('vendor.redact', s.redaction)];
  const snapshot = async (s: Subject): Promise<{ receipt: Row; content: Row; objects: string[]; sends: number; audit: number }> => {
    const { bytes: _, ...content } = await h.content(s.user);
    return { receipt: await receipt(s), content, objects: providers.objectsUnder(s.user), sends: sends(s).length,
      audit: (await db.query<Row>(`SELECT count(*)::int AS n FROM moderation_actions WHERE target_user_id='${s.user}' OR metadata->>'deletion_request_id'='${s.request}'`))[0]!.n };
  };
  /** The rule every case ends on. */
  function assertNothingRepeated(s: Subject) {
    const applied = sends(s).filter(entry => entry.applied).map(entry => `${entry.kind} ${entry.target}`);
    assert.deepEqual(applied.filter((effect, at) => applied.indexOf(effect) !== at), [], 'no irreversible effect was performed twice');
    assert.ok(providers.requests('auth.delete', s.user).length <= 1, 'the identity deletion was sent at most once');
    assert.ok(providers.requests('vendor.redact', s.redaction).length <= 1, 'the vendor erasure was sent at most once');
  }
  const GONE = { account: null, auth: 0, posts: 0, assets: 0, stories: 0, drafts: 0, events: 0 };
  const FULL = { deleted: { posts: 1, media_assets: 1, media_events: 2 }, tombstoned: { posts: 1 } };
  async function assertComplete(s: Subject, stamp = DELETION_WORKER_VERSION) {
    const { receipt: r, content, objects } = await snapshot(s);
    assert.deepEqual([r.status, r.user_id, r.execution_subject_id, r.failure_code], ['completed', null, null, 'auth_delete_confirmed']);
    assert.deepEqual({ deleted: r.deleted_counts, tombstoned: r.tombstoned_counts }, FULL);
    assert.deepEqual([content, objects, r.worker_version], [GONE, [], stamp]);
    assert.equal((await db.query<Row>(`SELECT count(*)::int AS n FROM moderation_actions WHERE action_type='account_permanent_deletion_reconciled' AND metadata->>'deletion_request_id'='${s.request}'`))[0]!.n, 1, 'one completion audit');
    assertNothingRepeated(s);
  }
  /** Every way back in while a vanished worker still holds the claim. */
  async function assertHeld(s: Subject, phase: DeletionPhase, reconciled: string) {
    const before = await snapshot(s);
    for (const outcome of await replay(s)) assert.deepEqual([outcome.ok, outcome.steps[0]!.error], [false, 'deletion_not_claimable']);
    for (const outcome of await confirm(s)) assert.deepEqual(outcome, { ok: false, error: reconciled });
    const recovery = await db.client.rpc('recover_deleted_account', { p_actor: admin, p_user: s.user, p_generation: s.generation, p_reason: 'Synthetic recovery' });
    assert.equal(recovery.data.error, 'permanent_deletion_started');
    assert.equal((await db.client.rpc('request_recoverable_account_deletion', { p_user: s.user })).data.error, 'permanent_deletion_started');
    assert.deepEqual(await snapshot(s), before, 'a held request does not change');
    const found = await report(s);
    assert.deepEqual([found.phase, found.nextAction], [phase, 'hold_for_decision']);
    assert.ok(found.decisionNeeded);
    return found;
  }
  /** See the file header: not a product path. */
  async function releaseForTest(s: Subject) {
    const released = await db.query<Row>(`UPDATE user_deletion_requests SET status='failed',execution_token=NULL,execution_lease_expires_at=NULL,failure_code='execution_incomplete',retry_count=retry_count+1
      WHERE recovery_generation='${s.generation}' AND status='executing' AND execution_subject_id IS NULL RETURNING 1 AS ok`);
    assert.equal(released.length, 1);
  }
  const ok = (outcomes: Array<{ ok: boolean }>) => outcomes.filter(outcome => outcome.ok).length;

  // ── Before and around the claim ───────────────────────────────────────────
  it('dies before the claim: nothing happened, and one of two replays completes', async () => {
    const s = await subject();
    await interrupt(s, { call: 'rpc/claim_account_permanent_deletion', at: 'before' });
    assert.deepEqual([(await report(s)).phase, (await report(s)).receipt.deleted.posts], ['pending', { value: 0, meaning: 'total' }]);
    assert.equal(ok(await replay(s)), 1);
    await assertComplete(s);
  });
  it('dies after the claim: held, with proof that nothing was erased', async () => {
    const s = await subject(), before = await snapshot(s);
    await interrupt(s, { call: 'rpc/claim_account_permanent_deletion', at: 'after' });
    const found = await assertHeld(s, 'claimed_nothing_erased', 'terminal_dispatch_unverified');
    assert.deepEqual([found.evidence.erasureBegan, found.receipt.deleted.posts], [false, { value: null, meaning: 'unknown' }]);
    assert.ok(found.attempts.currentStartedAt);
    const now = await snapshot(s);
    assert.deepEqual([now.content, now.objects, now.sends], [before.content, before.objects, 0]);
    await releaseForTest(s);
    assert.equal(ok(await replay(s)), 1);
    // The harness release records no counts, so an earlier attempt stays unknown.
    await assertComplete(s, `${DELETION_WORKER_VERSION}+earlier-counts-unknown`);
  });

  // ── Each external effect: before it, after it, and after its receipt ──────
  type Point = { name: string; stop: Omit<Stop, 'then'>; sent?: string; stamp?: string; stuck?: true };
  const storage = (nth: number, at: Stop['at']) => ({ call: 'storage.remove', nth, at });
  const points: Point[] = [
    { name: 'canonical object, intent recorded but never sent', stop: storage(1, 'before'), stuck: true },
    { name: 'canonical object removed, receipt not written', stop: storage(1, 'after'), sent: 'storage.remove' },
    { name: 'canonical object removed and receipted', stop: { call: 'rpc/advance_media_object_purge:absent', at: 'after' }, sent: 'storage.remove' },
    { name: 'draft upload, never sent', stop: storage(2, 'before') },
    { name: 'draft upload removed, row still there', stop: storage(2, 'after'), sent: 'storage.remove' },
    { name: 'draft upload removed and its row deleted', stop: { call: 'DELETE composer_upload_intents', at: 'after' }, sent: 'storage.remove' },
    { name: 'remaining objects, never sent', stop: storage(3, 'before') },
    { name: 'remaining objects removed, posts still there', stop: storage(3, 'after'), sent: 'storage.remove' },
    { name: 'remaining objects removed and the first post erased', stop: { call: 'rpc/erase_account_post', at: 'after' }, sent: 'storage.remove' },
    { name: 'vendor erasure, intent recorded but never sent', stop: { call: 'vendor.redact', at: 'before' }, stamp: '+identity-copy-unconfirmed' },
    { name: 'vendor erasure sent, answer not recorded', stop: { call: 'vendor.redact', at: 'after' }, sent: 'vendor.redact', stamp: '+identity-copy-unconfirmed' },
    { name: 'vendor erasure sent and recorded', stop: { call: 'POST moderation_actions:accepted', at: 'after' }, sent: 'vendor.redact' },
    { name: 'all content erased, before the identity fence', stop: { call: 'rpc/prepare_account_auth_deletion', at: 'before' }, sent: 'vendor.redact' },
  ];
  for (const point of points) it(`dies at: ${point.name}`, async () => {
    const s = await subject();
    await interrupt(s, point.stop);
    if (point.sent) assert.ok(sends(s).some(entry => entry.kind === point.sent && entry.applied), 'the effect had happened');
    const found = await assertHeld(s, 'claimed_partly_erased', 'terminal_dispatch_unverified');
    assert.equal(found.reasons.includes('identity_vendor_outcome_unknown'), point.stamp !== undefined);
    for (const count of Object.values(found.receipt.deleted)) assert.notEqual(count.meaning, 'total', 'an unfinished attempt never reports a total');
    await releaseForTest(s);
    const outcomes = await replay(s);
    if (point.stuck) {
      // A recorded intent with the object still there may mean a request in
      // flight. Nothing sends it again, so the deletion stays unfinished.
      assert.equal(ok(outcomes), 0);
      assert.deepEqual([providers.objectsUnder(s.user).includes(s.canonical), providers.requests('storage.remove', s.canonical).length], [true, 0]);
      const stuck = await report(s);
      assert.deepEqual([stuck.phase, stuck.evidence.mediaObjectsUnknown, stuck.reasons.includes('media_outcome_unknown')], ['failed', 1, true]);
      assertNothingRepeated(s);
      return;
    }
    assert.equal(ok(outcomes), 1);
    const finished = outcomes.find(outcome => outcome.ok)!;
    assert.equal(finished.warnings.some(text => text.includes('identity')), point.stamp !== undefined, 'an unconfirmed vendor copy is said out loud');
    await assertComplete(s, DELETION_WORKER_VERSION + (point.stamp ?? ''));
  });

  // ── The identity deletion: fenced, sent once, never sent again ────────────
  for (const [name, stop] of [
    ['recorded, never sent', { call: 'rpc/prepare_account_auth_deletion', at: 'after' }],
    ['about to be sent', { call: 'auth.delete', at: 'before' }],
  ] as const) it(`dies with the identity deletion ${name}: held, and never sent by a replay`, async () => {
    const s = await subject();
    await interrupt(s, stop);
    await assertHeld(s, 'dispatched_identity_present', 'auth_deletion_unsettled');
    assert.equal(providers.requests('auth.delete', s.user).length, 0);
  });
  for (const [name, stop, phase] of [
    ['sent, reply lost', { call: 'auth.delete', at: 'after' }, 'dispatched_identity_absent'],
    ['done, before settlement', { call: 'rpc/settle_account_auth_deletion', at: 'before' }, 'dispatched_identity_absent'],
    ['settled, reply lost', { call: 'rpc/settle_account_auth_deletion', at: 'after' }, 'completed_confirmed'],
    ['settled, before finalization', { call: 'rpc/finish_account_deletion_attempt', at: 'before' }, 'completed_confirmed'],
    ['finalized, reply lost', { call: 'rpc/finish_account_deletion_attempt', at: 'after' }, 'completed_confirmed'],
  ] as const) it(`dies with the identity deletion ${name}: two reconcilers complete it once`, async () => {
    const s = await subject();
    await interrupt(s, stop);
    const found = await report(s);
    assert.deepEqual([found.phase, found.nextAction, found.decisionNeeded], [phase, phase === 'completed_confirmed' ? 'none' : 'confirm_result', null]);
    for (const outcome of await replay(s)) assert.equal(outcome.ok, false, 'a replay never erases again');
    const confirmed = await confirm(s);
    assert.equal(ok(confirmed), 2);
    assert.equal(confirmed.filter(outcome => outcome.ok && !outcome.alreadyCompleted).length, phase === 'completed_confirmed' ? 0 : 1);
    await assertComplete(s);
    assert.deepEqual((await report(s)).receipt.deleted.media_events, { value: 2, meaning: 'total' });
  });

  // ── Old workers and old replies against newer decisions ───────────────────
  it('a worker holding an old request cannot act on the newer one', async () => {
    const s = await subject(), before = await snapshot(s), worker = await take();
    const late = execute(worker, s, { call: 'rpc/claim_account_permanent_deletion', at: 'before', then: 'pause' });
    await late.paused;
    assert.equal((await db.client.rpc('recover_deleted_account', { p_actor: s.user, p_user: s.user, p_generation: s.generation, p_reason: 'Synthetic change of mind' })).data.ok, true);
    const newer = String((await db.client.rpc('request_recoverable_account_deletion', { p_user: s.user })).data.generation);
    late.resume();
    assert.equal((await late.result)!.ok, false); give(worker);
    assert.notEqual(newer, s.generation);
    const now = await h.receiptOf(newer), { bytes: _, ...content } = await h.content(s.user);
    assert.deepEqual([now.status, now.retry_count, now.worker_version], ['pending', 0, null]);
    assert.deepEqual([{ ...content, account: before.content.account }, sends(s)], [before.content, []]);
    const stale = await take();
    assert.equal((await stale.run<DeletionReconciliationResult>('report', [s.request, s.generation]).result)!.kind, 'moved_on');
    assert.deepEqual(await stale.run('reconcile', [s.request, s.opts]).result, { ok: false, error: 'deletion_changed' });
    give(stale);
  });
  for (const [name, stop] of [
    ['before erasing anything', { call: 'rpc/claim_account_permanent_deletion', at: 'after' }],
    ['before the vendor erasure', { call: 'vendor.redact', at: 'before' }],
    ['after the vendor erasure', { call: 'vendor.redact', at: 'after' }],
    ['before the identity fence', { call: 'rpc/prepare_account_auth_deletion', at: 'before' }],
  ] as const) it(`a worker that wakes ${name}, after another finished, changes nothing`, async () => {
    const s = await subject(), worker = await take();
    const late = execute(worker, s, { ...stop, then: 'pause' });
    await late.paused;
    const old = (await receipt(s)).execution_token;
    await releaseForTest(s);
    assert.equal(ok(await replay(s)), 1);
    const finished = await receipt(s);
    late.resume();
    assert.equal((await late.result)!.ok, false);
    assert.deepEqual(await receipt(s), finished, 'the finished receipt belongs to the worker that finished it');
    for (const success of [true, false]) assert.equal(await worker.run('rpc', ['finish_account_deletion_attempt', { p_request: s.request, p_token: old, p_success: success }]).result, false);
    give(worker);
    assert.deepEqual([(await h.content(s.user)).auth, providers.objectsUnder(s.user)], [0, []]);
    assertNothingRepeated(s);
  });
  it('an old token cannot release the claim of the worker that replaced it', async () => {
    const s = await subject(), [first, second] = await Promise.all([take(), take()]);
    const late = execute(first!, s, { call: 'rpc/claim_account_permanent_deletion', at: 'after', then: 'pause' });
    await late.paused; const old = (await receipt(s)).execution_token;
    await releaseForTest(s);
    const current = execute(second!, s, { call: 'rpc/erase_media_events_for_actor', at: 'before', then: 'pause' });
    await current.paused; const held = await receipt(s);
    late.resume(); assert.equal((await late.result)!.ok, false);
    assert.notEqual(held.execution_token, old);
    assert.deepEqual(await receipt(s), held, 'the second claim is untouched');
    current.resume(); assert.equal((await current.result)!.ok, true);
    [first!, second!].forEach(give); assertNothingRepeated(s);
  });

  // ── What an attempt could not confirm survives to the final receipt ───────
  const fails = (call: string, at: Stop['at'] = 'before'): Stop => ({ call, at, then: 'fail' });
  /** A step every later one depends on, so the attempt ends `failed` and may be retried. */
  const LATER_STEP = fails('rpc/erase_memory_for_user');
  async function failThenRetry(s: Subject, ...stops: Stop[]) {
    const worker = await take(), first = await execute(worker, s, ...stops, LATER_STEP).result; give(worker);
    assert.equal(first!.ok, false); assert.equal((await receipt(s)).status, 'failed');
    const outcomes = await replay(s); assert.equal(ok(outcomes), 1);
    return outcomes.find(outcome => outcome.ok)!;
  }
  it('an accepted vendor erasure is not sent again when its row outlives the attempt', async () => {
    const s = await subject();
    assert.deepEqual((await failThenRetry(s, fails('DELETE identity_verifications'))).warnings, []);
    assert.equal(providers.requests('vendor.redact', s.redaction).length, 1);
    await assertComplete(s);
  });
  for (const mode of ['lost', 'refuse'] as const) it(`a vendor erasure with no answer (${mode}) stays unknown on the completed receipt`, async () => {
    const s = await subject();
    providers.fail('vendor.redact', s.redaction, mode);
    const retried = await failThenRetry(s);
    assert.ok(retried.warnings.some(text => text.includes(s.redaction)), 'the operator is told which reference to check');
    await assertComplete(s, `${DELETION_WORKER_VERSION}+identity-copy-unconfirmed`);
  });
  it('objects whose removal was refused stay on the completed receipt', async () => {
    const s = await subject();
    providers.fail('storage.remove', s.bulk[0]!, 'refuse');
    const retried = await failThenRetry(s);
    assert.ok(retried.warnings.some(text => text.includes('stored object')));
    assert.deepEqual(providers.objectsUnder(s.user), [...s.bulk].sort(), 'the rows that named them are gone');
    assert.equal((await receipt(s)).worker_version, `${DELETION_WORKER_VERSION}+storage-unconfirmed`);
    assert.ok((await report(s)).reasons.includes('storage-unconfirmed'));
  });
  it('an attempt from before counts were recorded stays unknown through every later one', async () => {
    const s = await subject();
    await db.exec(`UPDATE user_deletion_requests SET status='failed',retry_count=1,execution_started_at=now(),failure_code='execution_incomplete' WHERE recovery_generation='${s.generation}'`);
    assert.deepEqual((await report(s)).receipt.deleted.posts, { value: null, meaning: 'unknown' });
    const retried = await failThenRetry(s);
    assert.ok(retried.warnings.some(text => text.includes('earlier attempt are unknown')));
    await assertComplete(s, `${DELETION_WORKER_VERSION}+earlier-counts-unknown`);
    assert.deepEqual((await report(s)).receipt.deleted.posts, { value: 1, meaning: 'at_least' });
  });

  // ── Settlement against an identity deletion that is still running ─────────
  it('settling during the cascade waits for it instead of cancelling it', async () => {
    const s = await subject();
    await interrupt(s, { call: 'auth.delete', at: 'before' });
    const [cascade, gate] = [await auth.connect(), await auth.connect()], worker = await take();
    try {
      // Hold the cascade after it has taken the identity and before it reaches the receipt.
      await gate.query('BEGIN'); await gate.query('SELECT 1 FROM user_deletion_requests WHERE recovery_generation=$1 FOR UPDATE', [s.generation]);
      const removed = cascade.query('DELETE FROM auth.users WHERE id=$1', [s.user]).then(() => 'deleted', error => String(error.code));
      await waiting(1);
      const settled = worker.run<ReconciliationOutcome>('reconcile', [s.request, s.opts]).result;
      await waiting(2);
      await gate.query('ROLLBACK');
      assert.equal(await removed, 'deleted', 'the identity deletion is never the deadlock victim');
      assert.equal((await settled)!.ok, true);
    } finally { cascade.release(); gate.release(); give(worker); }
    assert.equal((await receipt(s)).status, 'completed');
    async function waiting(sessions: number) {
      for (let tries = 0; tries < 200; tries++) {
        const [row] = await db.query<Row>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name LIKE 'erasure-%' AND wait_event_type='Lock'
          AND (query LIKE '%${s.user}%' OR query LIKE '%${s.request}%' OR query LIKE 'DELETE FROM auth.users%')`);
        if (row!.n >= sessions) return;
        await new Promise(done => setTimeout(done, 25));
      }
      throw new Error('the sessions never met');
    }
  });

  // ── Records the schema refuses to lose ────────────────────────────────────
  const booking = async (traveler: string, buddy: string) => {
    const id = randomUUID();
    await db.exec(`INSERT INTO rent_buddy_profiles(user_id,city) SELECT '${buddy}','SYNTHETIC' WHERE NOT EXISTS(SELECT 1 FROM rent_buddy_profiles WHERE user_id='${buddy}');
      INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,status) SELECT '${id}',id,'${traveler}',current_date,1,'SYNTHETIC','local_guide','completed' FROM rent_buddy_profiles WHERE user_id='${buddy}'`);
    return id;
  };
  const stranger = async () => (await db.seedUser('erasure-other')).id;
  const holds: Array<[string, string, (s: Subject) => Promise<void>]> = [
    ['a ledger row', 'ledger_records', async s => db.exec(`INSERT INTO creator_attributions(creator_type,subject_kind,subject_id,value_event,attribution_basis,beneficiary_user_id,rule_version,idempotency_key)
      VALUES('trail_builder','trail','${randomUUID()}','route_completion','seam_no_producer','${s.user}','creator-rules/trail-builder/v1','${randomUUID()}')`)],
    ["another person's booking with them", 'rent_a_buddy_records', async s => { await booking(await stranger(), s.user); }],
    ['a support report on their booking', 'rent_a_buddy_records', async s => {
      const id = await booking(s.user, await stranger());
      await db.exec(`INSERT INTO rent_buddy_support_reports(booking_id,category) SELECT '${id}',(enum_range(null::rb_support_category))[1]`);
    }],
    ['evidence on a report they filed', 'report_evidence', async s => db.exec(`WITH filed AS (INSERT INTO reports(reporter_id,target_type,target_id,reason_code) VALUES('${s.user}','profile','${randomUUID()}','spam') RETURNING id)
      INSERT INTO report_evidence(report_id,evidence_type) SELECT id,'content_snapshot' FROM filed`)],
  ];
  for (const [name, hold, place] of holds) it(`${name} stops the deletion before anything is erased`, async () => {
    const s = await subject(); await place(s); const before = await snapshot(s);
    for (const outcome of await replay(s)) assert.deepEqual([outcome.ok, outcome.steps], [false, [{ step: 'authorize_permanent_deletion', ok: false, error: `erasure_held:${hold}` }]]);
    assert.deepEqual(await snapshot(s), before);
    const found = await report(s);
    assert.deepEqual([found.phase, found.nextAction, found.reasons], ['pending', 'resolve_hold_then_review', [`held_${hold}`]]);
    assert.equal((await db.client.rpc('recover_deleted_account', { p_actor: s.user, p_user: s.user, p_generation: s.generation, p_reason: 'Synthetic change of mind' })).data.ok, true, 'the account can still be recovered');
    // The database agrees: this identity could not have been removed.
    await assert.rejects(auth.query('DELETE FROM auth.users WHERE id=$1', [s.user]));
  });
  it('an ordinary booking is no hold', async () => {
    const s = await subject(); await booking(s.user, await stranger());
    const outcomes = await replay(s);
    assert.equal(ok(outcomes), 1, JSON.stringify(outcomes.map(outcome => outcome.steps.filter(step => !step.ok)))); await assertComplete(s);
  });
  it('a hold that cannot be read stops the deletion too', async () => {
    // rab_rescue_responses is private even from the service role (4306).
    const s = await subject(); await db.exec(`INSERT INTO rent_buddy_profiles(user_id,city) VALUES('${s.user}','SYNTHETIC')`);
    const before = await snapshot(s);
    for (const outcome of await replay(s)) assert.deepEqual([outcome.ok, outcome.steps[0]!.error], [false, 'erasure_hold_unreadable']);
    assert.deepEqual(await snapshot(s), before);
    assert.deepEqual([(await report(s)).nextAction, (await report(s)).reasons], ['resolve_hold_then_review', ['erasure_hold_unreadable']]);
  });
  it('a hold that appears during the erasure stops it before the identity is dispatched', async () => {
    const s = await subject(), worker = await take();
    const run = execute(worker, s, { call: 'PATCH collections', at: 'before', then: 'pause' });
    await run.paused; await holds[0]![2](s); run.resume();
    assert.equal((await run.result)!.steps.at(-1)!.error, 'erasure_held:ledger_records'); give(worker);
    const now = await receipt(s);
    assert.deepEqual([now.status, now.execution_subject_id, providers.requests('auth.delete', s.user).length], ['failed', null, 0]);
    assert.deepEqual([(await report(s)).nextAction, (await report(s)).receipt.deleted.posts], ['resolve_hold_then_review', { value: 1, meaning: 'total' }]);
  });
  it('a dispatch the database refused says which records refuse it', async () => {
    const s = await subject();
    await interrupt(s, { call: 'auth.delete', at: 'before' });
    await db.exec(`UPDATE collections SET is_default=true WHERE owner_id='${s.user}'`);
    const found = await report(s);
    assert.deepEqual([found.phase, found.nextAction, found.reasons.includes('default_saved_collection')], ['dispatched_identity_present', 'hold_for_decision', true]);
    assert.match(found.decisionNeeded!, /refuses to remove the identity/);
  });

  it('the hold list is exactly what the live schema refuses', async () => {
    const refusing = await db.query<Row>(`WITH RECURSIVE reach(rel,path) AS (
        SELECT 'auth.users'::regclass::oid, ARRAY['auth.users'::regclass::oid]
        UNION SELECT c.conrelid, r.path||c.conrelid FROM reach r JOIN pg_constraint c ON c.confrelid=r.rel AND c.contype='f' AND c.confdeltype='c' AND NOT c.conrelid=ANY(r.path) AND array_length(r.path,1)<7),
      gone AS (SELECT DISTINCT rel FROM reach)
      SELECT c.confrelid::regclass::text AS parent, c.conrelid::regclass::text AS child, (SELECT string_agg(attname,',' ORDER BY attname) FROM pg_attribute WHERE attrelid=c.conrelid AND attnum=ANY(c.conkey)) AS columns
      FROM pg_constraint c JOIN gone ON gone.rel=c.confrelid WHERE c.contype='f' AND c.confdeltype IN ('a','r') AND c.conrelid<>c.confrelid`);
    const listed = new Set(REFUSING_REFERENCES.flatMap(({ owned, references }) => references.map(([table, column]) => `${owned} <- ${table}.${column}`)));
    // Each of these goes with the account or is erased before the identity, but for the last.
    const settledEarlier = new Set(['availability_audience_policies <- availability_windows.audience_policy_id,user_id', 'composer_upload_intents <- posts.composer_upload_operation_id',
      'post_destination_references <- posts.post_reference_id', 'media_assets <- message_attachments.media_asset_id', 'rent_buddy_addons <- rent_buddy_booking_addons.addon_id',
      'rent_buddy_packages <- rab_experience_editions.package_id', 'rent_buddy_packages <- rent_buddy_bookings.package_id', 'rent_buddy_profiles <- rent_buddy_payouts.buddy_id',
      'trust_events <- trust_caps.source_event_id', 'trust_events <- trust_reviews.source_event_id',
      // Private, and its foreign key guarantees a listed rab_payer_reservations row beside it.
      'rent_buddy_bookings <- rab_unsubmitted_releases.booking_id']);
    const found = refusing.map(row => `${row.parent} <- ${row.child}.${row.columns}`);
    assert.deepEqual(found.filter(key => !listed.has(key) && !settledEarlier.has(key)).sort(), [], 'a new refusing reference needs a hold');
    assert.deepEqual([...listed, ...settledEarlier].filter(key => !found.includes(key) && key !== 'rent_buddy_bookings <- rent_buddy_earnings_entries.booking_id').sort(), [], 'a listed reference no longer refuses');
  });
  it('a restarted provider remembers everything it did', async () => {
    const s = await subject(); assert.equal(ok(await replay(s)), 1);
    const again = await openProviders();
    try {
      assert.deepEqual(again.objectsUnder(s.user), providers.objectsUnder(s.user));
      for (const [kind, part] of [['storage.remove', s.user], ['auth.delete', s.user], ['vendor.redact', s.redaction]] as const)
        assert.deepEqual(again.requests(kind, part), providers.requests(kind, part));
    } finally { await again.close(); }
  });
});

import { pr827Root } from './replayHistory.js'; import '../helpers/withoutRulings.js';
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
 * `release` is the product's own way on (4455): an administrator gives back the
 * claim of a worker that vanished, 15 minutes after its attempt began. Only the
 * wait is shortened here, by moving the recorded start back.
 * Evidence and limits: docs/qualification/claude-erasure-reconciliation/README.md */
import { after, before, describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { DELETION_WORKER_VERSION, executeAccountDeletion, type DeletionOutcome, type reconcileAccountDeletion } from '../../services/accountDeletion/AccountDeletionService.js';
import { ACCOUNT_FILE_COLUMNS, LASTING_REMOVALS } from '../../services/accountDeletion/accountFiles.js';
import type { DeletionPhase, DeletionReconciliation, DeletionReconciliationResult } from '../../services/accountDeletion/DeletionReconciliation.js';
import { BOOKING_HOLDS, BOOKING_UNDERWAY, erasureHoldRefusal, OPERATOR_HOLDS, PAYMENT_HOLDS, REFUSING_REFERENCES, UNCHECKED_RECORDS } from '../../services/accountDeletion/erasureHolds.js';
import { RELEASE_MIGRATION } from '../../services/accountDeletion/interruptedRelease.js';
import { RECEIPT_CAVEATS } from '../../services/accountDeletion/receiptEvidence.js';
import { closeReceipt, openReceipts, receiptMarks } from '../../services/accountDeletion/openReceipts.js';
import { erasureUnconfirmed } from '../../services/identityVerification/erasureReply.js';
import { purgeExpiredVerificationRecords } from '../../services/identityVerification/retention.js';
import { rebuildProjection } from '../../services/memoryProjections/derivativeRegistry.js';
import type { ProjectionId, ProjectionScope } from '../../services/memoryProjections/projectionRegistry.js';
import { partPathFor } from '../../lib/postcardMediaTransport.js';
import { LEFTOVER_IDS } from '../../lib/deletion/leftoverIds.js';
import { PERSON_COLUMN } from '../../lib/deletion/personColumns.js';
import { personColumnsOf } from '../../scripts/checkDeletionCoverage.js';
import { BASELINE_PATH } from '../../scripts/parseBaselineSchema.js';
import { REVIEWED_FILE_COLUMNS } from '../helpers/accountFileColumns.js';
import { interruptionHarness, type Row } from '../helpers/accountDeletionInterruption.js';
import { openErasureProviders, type ErasureProviders } from '../helpers/erasureProviders.js';
import { erasureWorkers, type Worker } from '../helpers/erasureWorkers.js'; import { everyStep, sessionsEnded, type OpenSession } from '../helpers/endOfSuite.js';
import type { Stop } from '../helpers/erasureWorker.js'; import { DELETION_SWITCHED_OFF } from '../../services/accountDeletion/deletionSwitch.js';
import { openPressedLayoverDb, PRESSED_SKIP_REASON } from './pressedLayoverDb.js';
import { HAVE_DB, LOCAL_DB_URL } from './localDb.js';
import { paidChangeWorld, type World } from './paidChangeWorld.js';
import { fixture } from './proposalFixtures.js';

/** A stopped case fails by name instead of holding the whole job. */
const it = (name: string, run: (context: import("node:test").TestContext) => Promise<void>) => test(name, { timeout: 120_000 }, run);

type ReconciliationOutcome = Awaited<ReturnType<typeof reconcileAccountDeletion>>;

/** What the support screen reads (openFarePayments): the page that begins right after the payment before this one. */
const operatorsPage = (id: string) => `SELECT trail_fare_payment_window((SELECT id FROM trail_fare_instructions WHERE id<'${id}' ORDER BY id DESC LIMIT 1))->'payments' @> '[{"instruction":"${id}"}]' AS listed`;

import { enableSyntheticDeletion } from "../helpers/permanentDeletionRollout.js";
describe('account deletion interrupted by process death', { skip: PRESSED_SKIP_REASON, concurrency: 4 }, () => {
  enableSyntheticDeletion();
  let db: Awaited<ReturnType<typeof openPressedLayoverDb>>, h: ReturnType<typeof interruptionHarness>, admin: string;
  let auth: pg.Pool, providers: ErasureProviders, pool: ReturnType<typeof erasureWorkers>, folder: string;
  const idle: Worker[] = [];
  const openProviders = () => openErasureProviders(join(folder, 'providers.jsonl'), async id => Boolean((await auth.query('DELETE FROM auth.users WHERE id=$1', [id])).rowCount));

  before(async () => {
    db = await openPressedLayoverDb();
    admin = (await db.seedUser('erasure-operator')).id;
    await db.exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`);
    // This database replays the migrations without the applier, which writes the receipt that the server asks for.
    await db.exec(`INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('${RELEASE_MIGRATION.filename}','${RELEASE_MIGRATION.checksum}','manual') ON CONFLICT (filename) DO NOTHING`);
    h = interruptionHarness(db, admin);
    folder = mkdtempSync(join(tmpdir(), 'erasure-providers-'));
    auth = new pg.Pool({ connectionString: db.databaseUrl!, max: 4, application_name: 'erasure-auth-provider' });
    providers = await openProviders();
    pool = erasureWorkers(db.databaseUrl!, providers.url);
    idle.push(...await Promise.all(Array.from({ length: 6 }, () => pool.start())));
  });
  after(() => everyStep(() => pool?.close(), () => providers?.close(), () => auth?.end(), () => db && sessionsEnded(sql => db.query<OpenSession>(sql), 'erasure-'),
    () => db?.close(), () => { if (folder) rmSync(folder, { recursive: true }); }));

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
  /** The names a deletion kept for an administrator, because it could not confirm the files gone. */
  const unconfirmedFiles = async (s: Subject) => (await db.query<Row>(`SELECT bucket||'/'||path AS target FROM account_deletion_files_unconfirmed WHERE deletion_request_id='${s.request}' ORDER BY 1`)).map(row => String(row.target));
  const sends = (s: Subject) => [...providers.requests('storage.remove', s.user), ...providers.requests('auth.delete', s.user), ...providers.requests('vendor.redact', s.redaction)];
  const snapshot = async (s: Subject): Promise<{ receipt: Row; content: Row; objects: string[]; sends: number; audit: number; asked: number; files: number }> => {
    const { bytes: _, ...content } = await h.content(s.user);
    return { receipt: await receipt(s), content, objects: providers.objectsUnder(s.user), sends: sends(s).length,
      audit: (await db.query<Row>(`SELECT count(*)::int AS n FROM moderation_actions WHERE target_user_id='${s.user}' OR metadata->>'deletion_request_id'='${s.request}'`))[0]!.n,
      asked: (await db.query<Row>(`SELECT count(*)::int AS n FROM identity_redaction_requests WHERE user_id='${s.user}'`))[0]!.n, files: (await unconfirmedFiles(s)).length };
  };
  /** The rule every case ends on. */
  function assertNothingRepeated(s: Subject) {
    const applied = sends(s).filter(entry => entry.applied).map(entry => `${entry.kind} ${entry.target}`);
    assert.deepEqual(applied.filter((effect, at) => applied.indexOf(effect) !== at), [], 'no irreversible effect was performed twice');
    assert.ok(providers.requests('auth.delete', s.user).length <= 1, 'the identity deletion was sent at most once');
    assert.ok(providers.requests('vendor.redact', s.redaction).filter(entry => !['reject', 'deny'].includes(entry.refused!)).length <= 1, 'the vendor erasure was sent at most once, unless the vendor proved it did nothing');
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
    assert.deepEqual([found.phase, found.nextAction], [phase, phase.startsWith('claimed_') ? 'wait_then_refresh' : 'hold_for_decision'], 'a claim only just taken may still be at work');
    assert.ok(found.decisionNeeded);
    return found;
  }
  /** See the file header. */
  async function release(s: Subject) {
    const ask = async () => (await db.client.rpc('release_interrupted_account_deletion', { p_actor: admin, p_request: s.request, p_generation: s.generation, p_reason: 'Synthetic release' })).data;
    assert.equal((await ask()).error, 'deletion_still_running');
    await db.exec(`UPDATE moderation_actions SET created_at=created_at-interval '16 minutes' WHERE action_type='account_permanent_deletion_authorized' AND metadata->>'deletion_request_id'='${s.request}'`);
    assert.equal((await report(s)).nextAction, 'resolve_hold_then_review'); assert.deepEqual(await ask(), { ok: true, alreadyReleased: false });
  }
  const ok = (outcomes: Array<{ ok: boolean }>) => outcomes.filter(outcome => outcome.ok).length;
  const named = async (s: Subject, reference = s.redaction) => (await db.query<Row>(`SELECT (SELECT count(*) FROM identity_redaction_requests WHERE user_id='${s.user}' AND reference='${reference}')
    + (SELECT count(*) FROM identity_verifications WHERE user_id='${s.user}' AND '${reference}' IN (provider_session_id,provider_verification_ref)) > 0 AS yes`))[0]!.yes as boolean;
  /** The vendor refused, or was never asked. Every step that names a table or an
   * object has run. The sign-in identity is kept, so the next attempt can ask. */
  async function assertKeptForVendor(s: Subject) {
    const { receipt: r, content, objects } = await snapshot(s);
    assert.deepEqual([r.status, r.user_id, r.execution_subject_id, r.worker_version], ['failed', s.user, null, `${DELETION_WORKER_VERSION}+identity-copy-unconfirmed`]);
    assert.deepEqual({ deleted: r.deleted_counts, tombstoned: r.tombstoned_counts }, FULL);
    assert.deepEqual([content, objects], [{ ...GONE, account: 'deleted', auth: 1 }, []], 'every named step has run, whatever the vendor did');
    assert.deepEqual([await named(s), providers.requests('auth.delete', s.user).length, await keptCopies(s)], [true, 0, []], 'the vendor can still be asked about its copy');
    const found = await report(s);
    assert.deepEqual([found.phase, found.recoveryOpen, found.nextAction, found.reasons.includes('identity_vendor_not_erased')], ['failed', false, 'review_and_execute', true]);
    assert.match(found.decisionNeeded!, /until it has refused often enough.*did not take the request 1 of 3 times/);
    assertNothingRepeated(s);
  }
  const keptCopies = async (s: Subject) => (await db.query<Row>(`SELECT to_jsonb(c) AS kept FROM identity_copies_unconfirmed c WHERE reference='${s.redaction}'`)).map(row => row.kept);
  const untold = (s: Subject, outcomes: DeletionOutcome[]) => assert.equal(JSON.stringify(outcomes.map(({ steps, warnings }) => [steps, warnings])).includes(s.redaction), false, 'no reply names the reference beside the person');
  /** Nobody asks again, and the deletion finishes. The receipt says that a copy may
   * remain, and only the vendor's own reference is kept, where nothing leads to the person. */
  async function finishesWithoutAnswer(s: Subject, caveats: string): Promise<DeletionOutcome[]> {
    const outcomes = await replay(s);
    assert.equal(ok(outcomes), 1, JSON.stringify(outcomes.map(({ steps }) => steps.filter(step => !step.ok)))); untold(s, outcomes);
    await assertComplete(s, `${DELETION_WORKER_VERSION}+${caveats}`);
    assert.deepEqual(await keptCopies(s), [{ provider: 'stripe', reference: s.redaction }]);
    return outcomes;
  }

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
    await release(s);
    // No attempt wrote the erasure fence, so none reached an erasing step. Nothing
    // is unknown about it, and the vendor is asked for the first time.
    const ready = await report(s);
    assert.deepEqual([ready.reasons, ready.receipt.deleted.posts], [['records_not_checked'], { value: 0, meaning: 'total' }]);
    assert.equal(ok(await replay(s)), 1); await assertComplete(s);
    assert.equal(providers.requests('vendor.redact', s.redaction).length, 1);
  });

  // ── Each external effect: before it, after it, and after its receipt ──────
  type Point = { name: string; stop: Omit<Stop, 'then'>; done?: Effect; next: Effect; unanswered?: true; stuck?: true };
  type Effect = 'canonical' | 'draft' | 'bulk' | 'redaction' | 'identity';
  const storage = (nth: number, at: Stop['at']) => ({ call: 'storage.remove', nth, at });
  const target = (s: Subject, effect: Effect) => (effect === 'bulk' ? s.bulk[0]! : effect === 'identity' ? s.user : s[effect]);
  const points: Point[] = [
    { name: 'canonical object, intent recorded but never sent', stop: storage(1, 'before'), next: 'canonical', stuck: true },
    { name: 'canonical object removed, receipt not written', stop: storage(1, 'after'), done: 'canonical', next: 'draft' },
    { name: 'canonical object removed and receipted', stop: { call: 'rpc/advance_media_object_purge:absent', at: 'after' }, done: 'canonical', next: 'draft' },
    { name: 'draft upload, never sent', stop: storage(2, 'before'), done: 'canonical', next: 'draft' },
    { name: 'draft upload removed, row still there', stop: storage(2, 'after'), done: 'draft', next: 'bulk' },
    { name: 'draft upload removed and its row deleted', stop: { call: 'DELETE composer_upload_intents', at: 'after' }, done: 'draft', next: 'bulk' },
    { name: 'remaining objects, never sent', stop: storage(3, 'before'), done: 'draft', next: 'bulk' },
    { name: 'remaining objects removed, posts still there', stop: storage(3, 'after'), done: 'bulk', next: 'redaction' },
    { name: 'remaining objects removed and the first post erased', stop: { call: 'rpc/erase_account_post', at: 'after' }, done: 'bulk', next: 'redaction' },
    { name: 'vendor erasure, intent recorded but never sent', stop: { call: 'vendor.redact', at: 'before' }, done: 'bulk', next: 'redaction', unanswered: true },
    { name: 'vendor erasure sent, answer not recorded', stop: { call: 'vendor.redact', at: 'after' }, done: 'redaction', next: 'identity', unanswered: true },
    { name: 'vendor erasure sent and recorded', stop: { call: 'POST identity_redaction_requests:accepted', at: 'after' }, done: 'redaction', next: 'identity' },
    { name: 'all content erased, before the identity fence', stop: { call: 'rpc/prepare_account_auth_deletion', at: 'before' }, done: 'redaction', next: 'identity' },
  ];
  for (const point of points) it(`dies at: ${point.name}`, async () => {
    const s = await subject();
    await interrupt(s, point.stop);
    if (point.done) assert.ok(sends(s).some(entry => entry.target === target(s, point.done!) && entry.applied), `${point.done} was already gone`);
    assert.ok(!sends(s).some(entry => entry.target === target(s, point.next)), `${point.next} had not been asked for`);
    const found = await assertHeld(s, 'claimed_partly_erased', 'terminal_dispatch_unverified');
    assert.equal(found.reasons.includes('identity_vendor_outcome_unknown'), point.unanswered === true);
    for (const count of Object.values(found.receipt.deleted)) assert.notEqual(count.meaning, 'total', 'an unfinished attempt never reports a total');
    await release(s);
    // The answer is unknown, so nothing asks again and nothing forgets the question.
    if (point.unanswered) { await finishesWithoutAnswer(s, 'identity-copy-unconfirmed'); return; }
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
    assert.deepEqual(outcomes.find(outcome => outcome.ok)!.warnings.filter(text => text.includes('identity')), []);
    await assertComplete(s);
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
  for (const [name, stop, caveats] of [
    ['before erasing anything', { call: 'rpc/claim_account_permanent_deletion', at: 'after' }, null],
    ['before the vendor erasure', { call: 'vendor.redact', at: 'before' }, 'identity-copy-unconfirmed'],
    ['after the vendor erasure', { call: 'vendor.redact', at: 'after' }, 'identity-copy-unconfirmed'],
    ['before the identity fence', { call: 'rpc/prepare_account_auth_deletion', at: 'before' }, null],
  ] as const) it(`a worker that wakes ${name}, after another finished, changes nothing`, async () => {
    const s = await subject(), worker = await take();
    const late = execute(worker, s, { ...stop, then: 'pause' });
    await late.paused;
    const old = (await receipt(s)).execution_token;
    await release(s);
    if (caveats) await finishesWithoutAnswer(s, caveats);
    else assert.equal(ok(await replay(s)), 1);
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
    // Without a vendor to wait for, the second claim can run to its end.
    await db.exec(`DELETE FROM identity_verifications WHERE user_id='${s.user}'`);
    const late = execute(first!, s, { call: 'rpc/claim_account_permanent_deletion', at: 'after', then: 'pause' });
    await late.paused; const old = (await receipt(s)).execution_token;
    await release(s);
    const current = execute(second!, s, { call: 'rpc/erase_media_events_for_actor', at: 'before', then: 'pause' });
    await current.paused; const held = await receipt(s);
    late.resume(); assert.equal((await late.result)!.ok, false);
    assert.notEqual(held.execution_token, old);
    assert.deepEqual(await receipt(s), held, 'the second claim is untouched');
    current.resume(); assert.equal((await current.result)!.ok, true);
    [first!, second!].forEach(give); assertNothingRepeated(s);
  });

  it('the original token, replayed, counts nothing twice and dispatches nothing twice', async () => {
    const s = await subject();
    await interrupt(s, { call: 'rpc/prepare_account_auth_deletion', at: 'before' });
    const held = await receipt(s), claim = { p_request: s.request, p_token: held.execution_token, p_generation: s.generation, p_policy: 'synthetic', p_worker: held.worker_version };
    const call = async (fn: string, args: Row) => { const { data, error } = await db.client.rpc(fn, args); return error ? 'refused' : data; };
    assert.deepEqual(await call('erase_media_events_for_actor', { p_actor: s.user, p_limit: 500, p_admin: admin, ...claim }), { deleted: 0, more: false });
    await call('erase_account_post', { p_actor: s.user, p_post_id: s.thread, p_admin: admin, ...claim });
    const { policy_version: _, ...counted } = await receipt(s), { policy_version: __, ...first } = held;
    assert.deepEqual(counted, first, 'a step repeated by its own worker adds nothing');
    const dispatch = { p_actor: admin, p_deleted: {}, p_tombstoned: {}, ...claim };
    assert.deepEqual([await call('prepare_account_auth_deletion', dispatch), await call('prepare_account_auth_deletion', dispatch)], [true, false], 'one dispatch for one token');
    assert.equal(await call('finish_account_deletion_attempt', { p_request: s.request, p_token: held.execution_token, p_success: false }), false, 'a dispatched claim is never released');
    assert.equal(await call('finish_account_deletion_attempt', { p_request: s.request, p_token: held.execution_token, p_success: true }), false);
    assert.equal((await receipt(s)).status, 'executing'); assertNothingRepeated(s);
  });

  // ── What an attempt could not confirm survives to the final receipt ───────
  const fails = (call: string, at: Stop['at'] = 'before'): Stop => ({ call, at, then: 'fail' });
  /** A step every later one depends on, so the attempt ends `failed` and may be retried. */
  const LATER_STEP = fails('rpc/erase_memory_for_user');
  async function failOnce(s: Subject, ...stops: Stop[]): Promise<DeletionOutcome> {
    const worker = await take(), first = await execute(worker, s, ...stops).result; give(worker);
    assert.equal(first!.ok, false); assert.equal((await receipt(s)).status, 'failed');
    return first!;
  }
  async function failThenRetry(s: Subject, ...stops: Stop[]) {
    await failOnce(s, ...stops, LATER_STEP);
    const outcomes = await replay(s); assert.equal(ok(outcomes), 1);
    return outcomes.find(outcome => outcome.ok)!;
  }
  it('an accepted vendor erasure is not sent again when its row outlives the attempt', async () => {
    const s = await subject();
    assert.deepEqual((await failThenRetry(s, fails('DELETE identity_verifications'))).warnings, []);
    assert.equal(providers.requests('vendor.redact', s.redaction).length, 1);
    await assertComplete(s);
  });
  it('a vendor request that could not be recorded is not sent, and its row is kept for the retry', async () => {
    const s = await subject(), worker = await take();
    const first = await execute(worker, s, fails('POST identity_redaction_requests:dispatched'), { ...fails('POST identity_redaction_requests:dispatched'), nth: 2 }).result; give(worker);
    assert.deepEqual([first!.ok, first!.steps.at(-1)!.step], [false, 'request_provider_verification_deletion']);
    assert.ok(first!.warnings.some(text => /kept its row/.test(text))); untold(s, [first!]);
    assert.equal(providers.requests('vendor.redact', s.redaction).length, 0);
    assert.equal((await db.query<Row>(`SELECT count(*)::int AS n FROM identity_verifications WHERE user_id='${s.user}'`))[0]!.n, 1);
    const outcomes = await replay(s); assert.equal(ok(outcomes), 1);
    assert.equal(providers.requests('vendor.redact', s.redaction).length, 1);
    await assertComplete(s);
  });
  /** An earlier attempt that reached its first erasing step. */
  const began = (s: Subject) => db.exec(`INSERT INTO media_event_erasure_fences(user_id) VALUES('${s.user}')`);
  const marked = async () => { const s = await subject(); await db.exec(`UPDATE user_deletion_requests SET worker_version='${DELETION_WORKER_VERSION}+storage-unconfirmed',retry_count=1 WHERE recovery_generation='${s.generation}'`); await began(s); return s; };
  it('a lost claim reply keeps what an earlier attempt could not confirm', async () => {
    const s = await marked(), worker = await take();
    const first = await execute(worker, s, fails('rpc/claim_account_permanent_deletion', 'after')).result; give(worker);
    assert.equal(first!.ok, false);
    assert.match(erasureHoldRefusal(first!)!, /ready for another reviewed attempt.*can no longer be recovered/);
    const released = await receipt(s);
    assert.deepEqual([released.status, released.worker_version], ['failed', `${DELETION_WORKER_VERSION}+storage-unconfirmed`]);
    assert.equal(ok(await replay(s)), 1); await assertComplete(s, `${DELETION_WORKER_VERSION}+storage-unconfirmed`);
  });
  it('an attempt that cannot read what the earlier one left erases nothing, and loses nothing', async () => {
    const unread = [2, 3, 4, 5].map((nth): Stop => ({ call: 'GET user_deletion_requests', nth, at: 'before', then: 'fail' })); // the first comes before the claim: when they asked
    // Readable again before the attempt closes: its mark survives. Never readable: every mark is assumed.
    for (const [reads, mark, asked] of [[2, 'storage-unconfirmed', 1], [4, RECEIPT_CAVEATS.join('.'), 0]] as const) {
      const s = await marked(), worker = await take(), before = await snapshot(s);
      const stopped = await execute(worker, s, ...unread.slice(0, reads)).result; give(worker);
      assert.deepEqual([stopped!.ok, stopped!.steps], [false, [{ step: 'read_earlier_attempt', ok: false, error: 'earlier_evidence_unreadable' }]]);
      const after = await snapshot(s), row = await receipt(s);
      assert.deepEqual([after.content, after.objects, after.sends], [before.content, before.objects, before.sends], 'nothing was erased or sent');
      assert.deepEqual([row.status, row.worker_version], ['failed', `${DELETION_WORKER_VERSION}+${mark}`]);
      if (asked) { assert.equal(ok(await replay(s)), 1); await assertComplete(s, `${DELETION_WORKER_VERSION}+${mark}`); }
      else await finishesWithoutAnswer(s, mark);
      assert.equal(providers.requests('vendor.redact', s.redaction).length, asked);
    }
  });
  it('a first attempt that cannot read its own receipt leaves nothing unknown behind', async () => {
    const s = await subject(), before = await snapshot(s);
    const first = await failOnce(s, ...[2, 3, 4, 5].map((nth): Stop => ({ call: 'GET user_deletion_requests', nth, at: 'before', then: 'fail' })));
    assert.match(erasureHoldRefusal(first)!, /could not be read.*This attempt erased nothing.*can no longer be recovered/);
    const { content, objects, sends: sent } = await snapshot(s), found = await report(s);
    assert.deepEqual([content, objects, sent], [before.content, before.objects, 0]);
    assert.deepEqual([found.evidence.erasureBegan, found.recoveryOpen, found.nextAction, found.reasons], [false, false, 'review_and_execute', ['records_not_checked']]);
    assert.equal(ok(await replay(s)), 1); await assertComplete(s);
    assert.equal(providers.requests('vendor.redact', s.redaction).length, 1);
  });
  it('a claim whose release is not confirmed says that it may be held', async () => {
    const s = await subject();
    const worker = await take(), first = await execute(worker, s, fails('rpc/claim_account_permanent_deletion', 'after'), fails('rpc/finish_account_deletion_attempt')).result; give(worker);
    assert.equal(first!.ok, false); assert.equal((await receipt(s)).status, 'executing');
    assert.match(erasureHoldRefusal(first!)!, /may be held, and if it is, the account can no longer be recovered/);
  });
  it('a vendor refusal that a later attempt settles leaves no caveat', async () => {
    const s = await subject(), worker = await take();
    providers.fail('vendor.redact', s.redaction, 'reject');
    const first = await execute(worker, s, LATER_STEP).result; give(worker);
    assert.ok(first!.warnings.some(text => /did not confirm that it erased 1 copy/.test(text))); untold(s, [first!]);
    assert.equal((await receipt(s)).worker_version, `${DELETION_WORKER_VERSION}+identity-copy-unconfirmed`);
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual(providers.requests('vendor.redact', s.redaction).map(entry => [entry.applied, entry.refused]), [[false, 'reject'], [true, undefined]], 'the journal named it after its row was gone');
    await assertComplete(s);
  });
  it('what a worker without a record may have asked is never asked again', async () => {
    const s = await subject();
    await db.exec(`UPDATE user_deletion_requests SET status='failed',retry_count=1,execution_started_at=now(),failure_code='execution_incomplete',worker_version='2026-12-18.2',policy_version='synthetic',
      deleted_counts='{"posts":0}',tombstoned_counts='{"posts":0}' WHERE recovery_generation='${s.generation}'`); await began(s);
    const before = await report(s);
    assert.deepEqual([before.reasons.includes('outcomes_not_recorded'), before.evidence.identityVendor], [true, null]);
    await finishesWithoutAnswer(s, 'identity-copy-unconfirmed.identity-requests-unrecorded.storage-unconfirmed');
    assert.equal(providers.requests('vendor.redact', s.redaction).length, 0);
    const after = await report(s);
    assert.deepEqual([after.phase, after.nextAction], ['completed_confirmed', 'check_and_close']); assert.match(after.decisionNeeded!, /kept no record of it.*not confirmed removed.*Close the receipt/);
  });
  /** Every table that holds this text anywhere in a row, whatever its columns are. */
  const everywhere = async (text: string) => (await db.query<Row>(`SELECT c.oid::regclass::text AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_%'
      AND (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %s t WHERE t::text LIKE %L', c.oid::regclass, '%${text}%'), false, true, '')))[1]::text<>'0' ORDER BY 1`)).map(row => row.name);
  for (const mode of ['lost', 'refuse', 'vague'] as const) it(`a vendor that never answers (${mode}) does not stop the deletion, and what is kept leads to nobody`, async () => {
    const s = await subject(), logs: string[] = [], worker = await pool.start(logs);
    providers.fail('vendor.redact', s.redaction, mode);
    assert.deepEqual([await everywhere(s.redaction), (await everywhere(s.user)).length > 5], [['identity_verifications'], true], 'the search finds what is there');
    const outcome = (await execute(worker, s).result)!;
    assert.deepEqual([outcome.ok, outcome.steps.filter(({ ok }) => !ok).map(({ step }) => step)], [true, ['request_provider_verification_deletion']]);
    assert.ok(outcome.warnings.some(text => /only its own reference is kept, without this person/.test(text))); untold(s, [outcome]);
    await assertComplete(s, `${DELETION_WORKER_VERSION}+identity-copy-unconfirmed`);
    assert.equal(providers.requests('vendor.redact', s.redaction).length, 1);
    // The receipt, the audit and every other table are part of this search.
    assert.deepEqual(await everywhere(s.redaction), ['identity_copies_unconfirmed']);
    assert.deepEqual(await keptCopies(s), [{ provider: 'stripe', reference: s.redaction }], 'no person, request, administrator or time');
    for (let tries = 0; !logs.join('').includes('executeAccountDeletion: finished') && tries < 100; tries++) await new Promise(done => setTimeout(done, 25));
    assert.match(logs.join(''), /executeAccountDeletion: finished/); assert.equal(logs.join('').includes(s.redaction), false, 'no log line names the reference');
    const found = await report(s);
    assert.deepEqual([found.phase, found.nextAction, found.evidence.closed, found.reasons], ['completed_confirmed', 'check_and_close', false, ['identity-copy-unconfirmed']]); assert.match(found.decisionNeeded!, /reference is kept without the person/);
  });
  it('a reference that could not be kept holds the identity, and the next attempt keeps it without asking again', async () => {
    for (const at of ['before', 'after'] as const) {
      const s = await subject(); providers.fail('vendor.redact', s.redaction, 'lost');
      const first = await failOnce(s, fails('POST identity_copies_unconfirmed', at));
      assert.deepEqual([first.steps.at(-1), (await h.content(s.user)).auth], [{ step: 'confirm_identity_provider_erasure', ok: false, error: 'identity_copy_unsettled:not_kept' }, 1]);
      assert.match(erasureHoldRefusal(first)!, /could not be kept for a later check.*without asking again/);
      // The record names the reference beside the person, so it goes with the person.
      const keys = (await db.query<Row>(`SELECT nonce FROM identity_redaction_requests WHERE user_id='${s.user}' AND reference='${s.redaction}'`)).map(row => String(row.nonce));
      assert.deepEqual([keys.length, await everywhere(keys[0]!)], [1, ['identity_redaction_requests']]);
      await finishesWithoutAnswer(s, 'identity-copy-unconfirmed'); assert.deepEqual(await everywhere(keys[0]!), []);
      assert.equal(providers.requests('vendor.redact', s.redaction).length, 1);
    }
  });
  it('an account role can neither read nor write the kept references, and no service can change one', async () => {
    assert.deepEqual((await db.query<Row>(`SELECT r||' '||p AS key FROM unnest(ARRAY['anon','authenticated','service_role']) r, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p
      WHERE has_table_privilege(r,'identity_copies_unconfirmed',p) ORDER BY 1`)).map(row => row.key), ['service_role INSERT', 'service_role SELECT']);
    assert.deepEqual((await db.query<Row>(`SELECT attname FROM pg_attribute WHERE attrelid='identity_copies_unconfirmed'::regclass AND attnum>0 AND NOT attisdropped ORDER BY attnum`)).map(row => row.attname), ['provider', 'reference']);
  });
  for (const [name, arrange] of [
    ['refuses', async (s: Subject) => { providers.fail('vendor.redact', s.redaction, 'reject'); return async () => {}; }],
    ['is not the one configured', async (s: Subject) => { await db.exec(`UPDATE identity_verifications SET provider='persona' WHERE user_id='${s.user}'`);
      // The right vendor is configured again. A journal entry and a row are the same question.
      return () => db.exec(`UPDATE identity_redaction_requests SET provider='stripe' WHERE user_id='${s.user}'`); }],
  ] as const) it(`a vendor that ${name} keeps the identity, and the next attempt asks again`, async () => {
    const s = await subject(), putRight = await arrange(s);
    await failOnce(s);
    await assertKeptForVendor(s);
    await putRight();
    assert.equal(ok(await replay(s)), 1);
    assert.equal(providers.requests('vendor.redact', s.redaction).filter(entry => entry.applied).length, 1);
    await assertComplete(s);
  });
  it('a verification the vendor never reported on is asked for by its session', async () => {
    const s = await subject();
    await db.exec(`UPDATE identity_verifications SET provider_verification_ref=NULL,status='created' WHERE user_id='${s.user}'`);
    assert.equal(ok(await replay(s)), 1);
    assert.equal(providers.requests('vendor.redact', s.redaction).filter(entry => entry.applied).length, 1, 'the session names the vendor copy');
    await assertComplete(s);
  });
  for (const [name, stop] of [
    ['after the vendor answered', { call: 'vendor.redact', at: 'after' }], ['before the rows go', { call: 'DELETE identity_verifications', at: 'before' }], ['after the rows went', { call: 'PATCH collections', at: 'before' }],
  ] as const) it(`a verification started ${name} is asked for before the identity goes`, async () => {
    const s = await subject(), late = `vs_${randomUUID()}`, worker = await take();
    const run = execute(worker, s, { ...stop, then: 'pause' });
    await run.paused; await db.exec(`INSERT INTO identity_verifications(user_id,provider,provider_session_id,status) VALUES('${s.user}','stripe','${late}','created')`); run.resume();
    assert.equal((await run.result)!.ok, false); give(worker);
    assert.deepEqual([await named(s, late), (await h.content(s.user)).auth, providers.requests('vendor.redact', late).length], [true, 1, 0]);
    assert.equal(ok(await replay(s)), 1);
    assert.equal(providers.requests('vendor.redact', late).length, 1);
    await assertComplete(s);
  });
  const unstored = (phase: string, times: number) => Array.from({ length: times }, (_, at): Stop => ({ call: `POST identity_redaction_requests:${phase}`, nth: at + 1, at: 'before', then: 'fail' }));
  it('a vendor answer that could not be stored does not hold back the attempt that heard it', async () => {
    const s = await subject(), worker = await take(), first = await execute(worker, s, ...unstored('accepted', 20)).result; give(worker);
    assert.equal(first!.ok, true); await assertComplete(s);
  });
  it('a short outage does not lose the answer, whichever it was', async () => {
    for (const refused of [false, true]) {
      const s = await subject(); if (refused) providers.fail('vendor.redact', s.redaction, 'reject');
      const first = await failOnce(s, ...unstored(refused ? 'not_performed' : 'accepted', 2), LATER_STEP);
      assert.ok(!first.warnings.some(text => text.includes('could not be stored')));
      assert.equal(ok(await replay(s)), 1);
      assert.equal(providers.requests('vendor.redact', s.redaction).filter(entry => entry.applied).length, 1);
      await assertComplete(s);
    }
  });
  it('an answer that could never be stored is told to the operator before it is forgotten', async () => {
    for (const refused of [false, true]) {
      const s = await subject(); if (refused) providers.fail('vendor.redact', s.redaction, 'reject');
      const first = await failOnce(s, ...unstored(refused ? 'not_performed' : 'accepted', 20), LATER_STEP);
      assert.ok(first.warnings.some(text => text.includes('could not be stored') && text.includes(refused ? 'did not erase a copy' : 'accepted the erasure')), JSON.stringify(first.warnings)); untold(s, [first]);
      await finishesWithoutAnswer(s, 'identity-copy-unconfirmed');
      assert.equal(providers.requests('vendor.redact', s.redaction).length, 1, 'nothing stored proves that it may be asked again');
    }
  });
  it('a dispatch that was recorded without a reply is still sent once', async () => {
    const s = await subject(), worker = await take();
    const first = await execute(worker, s, fails('POST identity_redaction_requests:dispatched', 'after'), { ...fails('GET identity_redaction_requests'), nth: 2 }).result; give(worker);
    assert.equal(first!.ok, true, JSON.stringify(first!.steps.filter(step => !step.ok)));
    assert.equal(providers.requests('vendor.redact', s.redaction).length, 1); await assertComplete(s);
  });
  it('a dispatch nobody can confirm is not sent, and the operator is not told that a retry settles it', async () => {
    const s = await subject();
    const first = await failOnce(s, fails('POST identity_redaction_requests:dispatched', 'after'), ...[2, 3].map((nth): Stop => ({ ...fails('GET identity_redaction_requests'), nth })));
    assert.ok(first.warnings.some(text => /could not be confirmed as recorded.*somebody has to check with the provider/.test(text)), JSON.stringify(first.warnings));
    await finishesWithoutAnswer(s, 'identity-copy-unconfirmed');
    assert.equal(providers.requests('vendor.redact', s.redaction).length, 0);
  });
  it('a vendor that does not answer holds back nothing another attempt can erase', async () => {
    const s = await subject();
    providers.fail('vendor.redact', s.redaction, 'lost');
    await failOnce(s, fails('DELETE stories'), LATER_STEP);
    assert.deepEqual([(await h.content(s.user)).stories, (await report(s)).nextAction], [1, 'review_and_execute']);
    await finishesWithoutAnswer(s, 'identity-copy-unconfirmed');
  });
  it('objects whose removal was refused stay on the completed receipt', async () => {
    const s = await subject();
    providers.fail('storage.remove', s.bulk[0]!, 'refuse');
    const retried = await failThenRetry(s);
    assert.ok(retried.warnings.some(text => text.includes('stored object')));
    assert.deepEqual([providers.objectsUnder(s.user), await unconfirmedFiles(s)], [[], []], 'the rows that named them are gone, and their names were kept for the next attempt');
    assert.equal((await receipt(s)).worker_version, `${DELETION_WORKER_VERSION}+storage-unconfirmed`, 'a mark is never taken back');
    const found = await report(s);
    assert.deepEqual([found.reasons, found.nextAction], [['storage-unconfirmed'], 'check_and_close']);
  });
  it('a refused removal is on the receipt before any row naming the object goes, posts or not', async () => {
    const s = await subject(), story = s.bulk[1]!;
    await db.exec(`DELETE FROM posts WHERE author_id='${s.user}'`);
    providers.fail('storage.remove', story, 'refuse');
    await interrupt(s, { call: 'DELETE stories', at: 'after' });
    assert.equal((await receipt(s)).worker_version, `${DELETION_WORKER_VERSION}+storage-unconfirmed`);
    assert.ok((await report(s)).reasons.includes('storage-unconfirmed'));
    assert.ok(providers.objectsUnder(s.user).includes(story));
  });
  it('an attempt from before counts were recorded stays unknown through every later one', async () => {
    const s = await subject();
    await db.exec(`UPDATE user_deletion_requests SET status='failed',retry_count=1,execution_started_at=now(),failure_code='execution_incomplete' WHERE recovery_generation='${s.generation}'`); await began(s);
    assert.deepEqual((await report(s)).receipt.deleted.posts, { value: null, meaning: 'unknown' });
    await failOnce(s, LATER_STEP);
    const retried = await finishesWithoutAnswer(s, 'earlier-counts-unknown.identity-copy-unconfirmed.identity-requests-unrecorded.storage-unconfirmed');
    assert.ok(retried.some(({ warnings }) => warnings.some(text => text.includes('earlier attempt are unknown'))));
    assert.deepEqual((await report(s)).receipt.deleted.posts, { value: 1, meaning: 'at_least' });
  });

  // ── Settlement against an identity deletion that is still running ─────────
  it('settling during the cascade waits for it instead of cancelling it', async () => {
    const s = await subject();
    await interrupt(s, { call: 'auth.delete', at: 'before' });
    const [cascade, gate] = [await auth.connect(), await auth.connect()], worker = await take(); let met = false;
    const own = (await cascade.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
    try {
      // Hold the cascade at the profile: it has the identity and has not reached the receipt.
      await gate.query('BEGIN'); await gate.query('SELECT 1 FROM profiles WHERE id=$1 FOR UPDATE', [s.user]);
      const removed = cascade.query('DELETE FROM auth.users WHERE id=$1', [s.user]).then(() => 'deleted', error => String(error.code));
      await waiting(1);
      const settled = worker.run<ReconciliationOutcome>('reconcile', [s.request, s.opts]).result;
      await waiting(2);
      await gate.query('ROLLBACK');
      assert.equal(await removed, 'deleted', 'the identity deletion is never the deadlock victim');
      assert.equal((await settled)!.ok, true);
      met = true;
    } finally { cascade.release(!met); gate.release(!met); if (met) give(worker); }
    assert.equal((await receipt(s)).status, 'completed');
    async function waiting(sessions: number) {
      for (let tries = 0; tries < 200; tries++) {
        const [row] = await db.query<Row>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name LIKE 'erasure-%' AND wait_event_type='Lock'
          AND (query LIKE '%${s.user}%' OR query LIKE '%${s.request}%' OR pid=${own})`);
        if (row!.n >= sessions) return;
        await new Promise(done => setTimeout(done, 25));
      }
      throw new Error('the sessions never met');
    }
  });

  it('settling just before the cascade does not make it the deadlock victim', async () => {
    // Settlement queues for the receipt first here. Without the identity check it
    // would take the receipt, wait for the identity, and cancel the cascade.
    const s = await subject();
    await interrupt(s, { call: 'auth.delete', at: 'before' });
    const [cascade, gate] = [await auth.connect(), await auth.connect()], worker = await take(); let met = false;
    const own = (await cascade.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
    const locks = async () => (await db.query<Row>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name LIKE 'erasure-%' AND wait_event_type='Lock'
      AND (query LIKE '%${s.user}%' OR query LIKE '%${s.request}%' OR pid=${own})`))[0]!.n as number;
    try {
      await gate.query('BEGIN'); await gate.query('SELECT 1 FROM user_deletion_requests WHERE recovery_generation=$1 FOR UPDATE', [s.generation]);
      let answered = false;
      const settled = worker.run<ReconciliationOutcome>('reconcile', [s.request, s.opts]).result.finally(() => { answered = true; });
      for (let tries = 0; !answered && tries < 200 && await locks() < 1; tries++) await new Promise(done => setTimeout(done, 25));
      assert.ok(answered || await locks() > 0, 'settlement neither answered nor queued');
      const queued = answered ? 0 : 1, removed = cascade.query('DELETE FROM auth.users WHERE id=$1', [s.user]).then(() => 'deleted', error => String(error.code));
      for (let tries = 0; tries < 200 && await locks() < queued + 1; tries++) await new Promise(done => setTimeout(done, 25));
      assert.ok(await locks() >= queued + 1, 'the identity deletion never queued behind the receipt');
      await gate.query('ROLLBACK');
      assert.equal(await removed, 'deleted', 'the identity deletion is never the deadlock victim');
      assert.deepEqual(await settled, { ok: false, error: 'auth_deletion_unsettled' });
      met = true;
    } finally { cascade.release(!met); gate.release(!met); if (met) give(worker); }
    assert.equal(ok(await confirm(s, 1)), 1); assert.equal((await receipt(s)).status, 'completed');
  });

  // ── Records the schema refuses to lose ────────────────────────────────────
  const booking = async (traveler: string, buddy: string) => {
    const id = randomUUID();
    await db.exec(`INSERT INTO rent_buddy_profiles(user_id,city) SELECT '${buddy}','SYNTHETIC' WHERE NOT EXISTS(SELECT 1 FROM rent_buddy_profiles WHERE user_id='${buddy}');
      INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,status) SELECT '${id}',id,'${traveler}',current_date,1,'SYNTHETIC','local_guide','completed' FROM rent_buddy_profiles WHERE user_id='${buddy}'`);
    return id;
  };
  const stranger = async () => (await db.seedUser('erasure-other')).id;
  const moment = async (by?: string) => { const id = randomUUID(), owner = by ?? await stranger();
    await db.exec(`WITH trip AS (INSERT INTO trips(title,destination_city,owner_id) VALUES('SYNTHETIC','SYNTHETIC','${owner}') RETURNING id)
      INSERT INTO shared_moments(id,owner_id,title,trip_id) SELECT '${id}','${owner}','SYNTHETIC',id FROM trip`);
    return id;
  };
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
    ['the chat of their own circle', 'circle_chat', async s => db.exec(`INSERT INTO message_threads(thread_type,circle_owner_id,title) VALUES('circle','${s.user}','SYNTHETIC')`)],
    ["somebody's plan inside a subgroup they made", 'trip_subgroup_plan', async s => db.exec(`WITH trip AS (INSERT INTO trips(title,destination_city,owner_id) VALUES('SYNTHETIC','SYNTHETIC','${await stranger()}') RETURNING id),
        grouped AS (INSERT INTO trip_subgroups(trip_id,name,created_by) SELECT id,'SYNTHETIC','${s.user}' FROM trip RETURNING id,trip_id)
      INSERT INTO trip_plan_items(trip_id,title,plan_scope,subgroup_id) SELECT trip_id,'SYNTHETIC','subgroup',id FROM grouped`)],
    ['two captions that would become one row', 'moment_contributions', async s => { const id = await moment();
      await db.exec(`INSERT INTO shared_moment_contributions(moment_id,contributor_id,caption) VALUES('${id}',NULL,'SYNTHETIC'),('${id}','${s.user}','SYNTHETIC')`); }],
  ];
  for (const [name, hold, place] of holds) it(`${name} stops the deletion before anything is erased`, async () => {
    const s = await subject(); await place(s); const before = await snapshot(s);
    for (const outcome of await replay(s)) assert.deepEqual([outcome.ok, outcome.steps], [false, [{ step: 'authorize_permanent_deletion', ok: false, error: `erasure_held:${hold}` }]]);
    assert.deepEqual(await snapshot(s), before);
    const found = await report(s);
    assert.deepEqual([found.phase, found.recoveryOpen, found.nextAction, found.reasons], ['pending', true, 'resolve_hold_then_review', [`held_${hold}`, 'records_not_checked']]);
    assert.equal((await db.client.rpc('recover_deleted_account', { p_actor: s.user, p_user: s.user, p_generation: s.generation, p_reason: 'Synthetic change of mind' })).data.ok, true, 'the account can still be recovered');
    // The database agrees: this identity could not have been removed.
    await assert.rejects(auth.query('DELETE FROM auth.users WHERE id=$1', [s.user]));
  });
  /** Nothing in the schema keeps a dispute: it goes with the traveller's booking. */
  const dispute = async (s: Subject, status: string, booked = 'disputed', on?: string) => { const id = on ?? await booking(s.user, await stranger());
    await db.exec(`UPDATE rent_buddy_bookings SET status='${booked}' WHERE id='${id}'; INSERT INTO rent_buddy_disputes(booking_id,raised_by,reason,status) SELECT '${id}',p.user_id,(enum_range(null::rent_buddy_dispute_reason))[1],'${status}' FROM rent_buddy_bookings b JOIN rent_buddy_profiles p ON p.id=b.buddy_id WHERE b.id='${id}'`);
    return id; };
  const disputes = async (id: string) => (await db.query<Row>(`SELECT count(*)::int AS n FROM rent_buddy_disputes WHERE booking_id='${id}'`))[0]!.n as number;
  for (const [status, booked] of [['open', 'disputed'], ['open', 'completed'], ['reviewing', 'completed']] as const) it(`a dispute that is ${status} on a ${booked} booking stops the deletion instead of vanishing with it`, async () => {
    const s = await subject(), id = await dispute(s, status, booked), before = await snapshot(s);
    for (const outcome of await replay(s)) assert.deepEqual([outcome.ok, outcome.steps[0]!.error], [false, 'erasure_held:open_dispute']);
    assert.deepEqual([await snapshot(s), await disputes(id)], [before, 1]);
    const found = await report(s);
    assert.deepEqual([found.recoveryOpen, found.nextAction, found.reasons], [true, 'resolve_hold_then_review', ['held_open_dispute', 'records_not_checked']]);
    await db.exec(`UPDATE rent_buddy_disputes SET status='resolved',resolved_at=now() WHERE booking_id='${id}'; UPDATE rent_buddy_bookings SET status='completed' WHERE id='${id}'`);
    assert.equal(ok(await replay(s)), 1); await assertComplete(s);
  });
  it('an ordinary booking is no hold', async () => {
    const s = await subject(); await booking(s.user, await stranger());
    const outcomes = await replay(s);
    assert.equal(ok(outcomes), 1, JSON.stringify(outcomes.map(outcome => outcome.steps.filter(step => !step.ok)))); await assertComplete(s);
  });
  it('a hold that cannot be read stops the deletion too, and 4397 opens just the read it needs', async () => {
    // 4306 keeps rab_rescue_responses private even from the service role.
    const sql = (path: string) => db.exec(readFileSync(new URL(path, import.meta.url), 'utf8'));
    const grant = () => sql('../../migrations/4397_rescue_response_deletion_read.sql');
    const readable = async () => (await db.query<Row>(`SELECT r||'.'||attname AS key FROM pg_attribute, unnest(ARRAY['anon','authenticated','service_role']) r
      WHERE attrelid='rab_rescue_responses'::regclass AND attnum>0 AND NOT attisdropped AND has_column_privilege(r,attrelid,attnum,'SELECT,INSERT,UPDATE,REFERENCES')`)).map(row => row.key);
    const s = await subject(); await db.exec(`INSERT INTO rent_buddy_profiles(user_id,city) VALUES('${s.user}','SYNTHETIC')`);
    await sql('../../../../../db/rollback/2026-12-19-4397-rescue-response-deletion-read-rollback.sql');
    try {
      assert.deepEqual(await readable(), []);
      const before = await snapshot(s);
      for (const outcome of await replay(s)) assert.deepEqual([outcome.ok, outcome.steps[0]!.error], [false, 'erasure_hold_not_permitted']);
      assert.deepEqual(await snapshot(s), before);
      assert.deepEqual([(await report(s)).nextAction, (await report(s)).reasons], ['resolve_hold_then_review', ['erasure_hold_not_permitted', 'records_not_checked']]);
    } finally { await grant(); }
    await grant();
    assert.deepEqual(await readable(), ['service_role.buddy']);
    assert.equal(ok(await replay(s)), 1); await assertComplete(s);
  });
  it('a hold that appears with the claim stops the attempt before it erases anything', async () => {
    const s = await subject(), before = await snapshot(s), worker = await take();
    const run = execute(worker, s, { call: 'rpc/claim_account_permanent_deletion', at: 'after', then: 'pause' });
    await run.paused; await holds[0]![2](s); run.resume();
    const outcome = (await run.result)!; give(worker);
    assert.deepEqual(outcome.steps, [{ step: 'check_erasure_holds', ok: false, error: 'erasure_held:ledger_records' }]);
    assert.match(erasureHoldRefusal(outcome)!, /This attempt erased nothing.*can no longer be recovered/);
    const now = await snapshot(s);
    assert.deepEqual([now.receipt.status, now.content, now.objects, now.sends], ['failed', before.content, before.objects, 0]);
    const found = await report(s);
    assert.deepEqual([found.evidence.erasureBegan, found.nextAction, found.recoveryOpen], [false, 'resolve_hold_then_review', false]);
    const recovery = await db.client.rpc('recover_deleted_account', { p_actor: s.user, p_user: s.user, p_generation: s.generation, p_reason: 'Synthetic change of mind' });
    assert.equal(recovery.data.error, 'permanent_deletion_started', 'the claim alone closed it');
  });
  it('names the records this service cannot read before it sends anyone to execute', async () => {
    const found = await report(await subject());
    assert.deepEqual([found.nextAction, found.notChecked, found.reasons], ['review_and_execute', Object.keys(UNCHECKED_RECORDS), ['records_not_checked']]);
    assert.match(found.decisionNeeded!, /look first/);
  });

  // ── Rows the erasure itself would leave in a shape the schema refuses ─────
  it('a post shared into a moment without a caption goes with the post', async () => {
    const s = await subject(), id = await moment(), second = await moment(), theirs = await stranger();
    await db.exec(`INSERT INTO shared_moment_contributions(moment_id,contributor_id,post_id) SELECT '${id}','${s.user}',id FROM posts WHERE author_id='${s.user}';
      INSERT INTO shared_moment_contributions(moment_id,contributor_id,media_asset_id) SELECT '${second}','${s.user}',id FROM media_assets WHERE owner_user_id='${s.user}';
      INSERT INTO shared_moment_contributions(moment_id,contributor_id,media_asset_id,caption) SELECT '${id}','${s.user}',id,'Kept words' FROM media_assets WHERE owner_user_id='${s.user}';
      INSERT INTO shared_moment_contributions(moment_id,contributor_id,caption) VALUES('${id}','${theirs}','Their words')`);
    const outcomes = await replay(s);
    assert.equal(ok(outcomes), 1, JSON.stringify(outcomes.map(outcome => outcome.steps.filter(step => !step.ok))));
    await assertComplete(s);
    assert.deepEqual((await db.query<Row>(`SELECT contributor_id,post_id,media_asset_id,caption FROM shared_moment_contributions WHERE moment_id IN ('${id}','${second}') ORDER BY caption`)),
      [{ contributor_id: null, post_id: null, media_asset_id: null, caption: 'Kept words' }, { contributor_id: theirs, post_id: null, media_asset_id: null, caption: 'Their words' }]);
  });
  it('everything in a moment of their own goes with them, captions and approvals included', async () => {
    const s = await subject(), theirs = await stranger(), own = await moment(s.user);
    await db.exec(`INSERT INTO shared_moment_contributions(moment_id,contributor_id,approved_by,caption,post_id) SELECT '${own}','${s.user}','${s.user}','SYNTHETIC',id FROM posts WHERE author_id='${s.user}';
      INSERT INTO shared_moment_contributions(moment_id,contributor_id,approved_by,caption) VALUES('${own}','${theirs}','${s.user}','Their words'),('${own}',NULL,NULL,'SYNTHETIC')`);
    const outcomes = await replay(s);
    assert.equal(ok(outcomes), 1, JSON.stringify(outcomes.map(outcome => outcome.steps.filter(step => !step.ok))));
    await assertComplete(s);
    assert.deepEqual(await db.query(`SELECT id FROM shared_moments WHERE id='${own}' UNION ALL SELECT id FROM shared_moment_contributions WHERE moment_id='${own}'`), []);
  });
  it('a profile share kept for another person\'s reply lets the identity go', async () => {
    const s = await subject(), shared = randomUUID(), other = await stranger();
    await db.exec(`BEGIN; INSERT INTO posts(id,author_id,content,visibility,status,post_reference_id) VALUES('${shared}','${s.user}','Shared to profile','public','active','${shared}');
      INSERT INTO post_destination_references(id,owner_id,profile_post_id,operation_id,intent_hash) VALUES('${shared}','${s.user}','${shared}','${randomUUID()}','${'a'.repeat(64)}'); COMMIT;
      INSERT INTO posts_comments(post_id,user_id,body) VALUES('${shared}','${other}','Retained reply')`);
    const outcomes = await replay(s);
    assert.equal(ok(outcomes), 1, JSON.stringify(outcomes.map(outcome => outcome.steps.filter(step => !step.ok))));
    assert.deepEqual([(await receipt(s)).status, (await receipt(s)).tombstoned_counts], ['completed', { posts: 2 }]);
    assert.deepEqual(await db.query<Row>(`SELECT author_id,post_reference_id,(SELECT count(*)::int FROM posts_comments WHERE post_id='${shared}') AS replies FROM posts WHERE id='${shared}'`), [{ author_id: null, post_reference_id: null, replies: 1 }]);
    assertNothingRepeated(s);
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
  it('a dispute opened after the dispatch is not called a refusal, because the deletion would take it', async () => {
    const s = await subject(), id = await booking(s.user, await stranger());
    await interrupt(s, { call: 'auth.delete', at: 'before' });
    await dispute(s, 'open', 'disputed', id); const found = await report(s);
    assert.deepEqual([found.phase, found.nextAction, found.reasons], ['dispatched_identity_present', 'hold_for_decision', ['held_open_dispute', 'records_not_checked']]);
    assert.match(found.decisionNeeded!, /Whether it was sent is unknown.*dispute on one of their bookings disappears/); assert.doesNotMatch(found.decisionNeeded!, /refuses/);
    await auth.query('DELETE FROM auth.users WHERE id=$1', [s.user]);
    assert.equal(await disputes(id), 0, 'the database does not refuse');
  });

  /** Every table the identity deletion reaches by cascade. */
  const GONE_TABLES = `WITH RECURSIVE reach(rel,path) AS (
      SELECT 'auth.users'::regclass::oid, ARRAY['auth.users'::regclass::oid]
      UNION SELECT c.conrelid, r.path||c.conrelid FROM reach r JOIN pg_constraint c ON c.confrelid=r.rel AND c.contype='f' AND c.confdeltype='c' AND NOT c.conrelid=ANY(r.path) AND array_length(r.path,1)<7),
    gone AS (SELECT DISTINCT rel FROM reach)`;
  const listed = new Set(REFUSING_REFERENCES.flatMap(({ owned, references }) => references.map(([table, column]) => `${owned} <- ${table}.${column}`)));
  it('the hold list is exactly the foreign keys the live schema refuses', async () => {
    const refusing = await db.query<Row>(`${GONE_TABLES}
      SELECT c.confrelid::regclass::text AS parent, c.conrelid::regclass::text AS child, (SELECT string_agg(attname,',' ORDER BY attname) FROM pg_attribute WHERE attrelid=c.conrelid AND attnum=ANY(c.conkey)) AS columns
      FROM pg_constraint c JOIN gone ON gone.rel=c.confrelid WHERE c.contype='f' AND c.confdeltype IN ('a','r') AND c.conrelid<>c.confrelid`);
    // Each of these goes with the account or is erased before the identity, but for the last.
    const settledEarlier = new Set(['availability_audience_policies <- availability_windows.audience_policy_id,user_id', 'composer_upload_intents <- posts.composer_upload_operation_id',
      'media_assets <- message_attachments.media_asset_id', 'rent_buddy_addons <- rent_buddy_booking_addons.addon_id',
      'rent_buddy_packages <- rab_experience_editions.package_id', 'rent_buddy_packages <- rent_buddy_bookings.package_id', 'rent_buddy_profiles <- rent_buddy_payouts.buddy_id',
      'trust_events <- trust_caps.source_event_id', 'trust_events <- trust_reviews.source_event_id',
      // release_kept_profile_shares lets go of it. The commented share above proves it.
      'post_destination_references <- posts.post_reference_id',
      // Private, and its foreign key guarantees a listed rab_payer_reservations row beside it.
      'rent_buddy_bookings <- rab_unsubmitted_releases.booking_id']);
    const found = refusing.map(row => `${row.parent} <- ${row.child}.${row.columns}`);
    const elsewhere = new Set(['rent_buddy_bookings <- rent_buddy_earnings_entries.booking_id', 'profiles <- message_threads.circle_owner_id', 'trip_subgroups <- trip_plan_items.subgroup_id']);
    assert.deepEqual(found.filter(key => !listed.has(key) && !settledEarlier.has(key)).sort(), [], 'a new refusing reference needs a hold');
    assert.deepEqual([...listed, ...settledEarlier].filter(key => !found.includes(key) && !elsewhere.has(key)).sort(), [], 'a listed reference no longer refuses');
  });
  it('every column the cascade empties against a rule on its own row is held, settled or harmless', async () => {
    const emptied = await db.query<Row>(`${GONE_TABLES}
      SELECT c.confrelid::regclass::text||' <- '||c.conrelid::regclass::text||'.'||a.attname AS key
      FROM pg_constraint c JOIN gone ON gone.rel=c.confrelid JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
      WHERE c.contype='f' AND c.confdeltype IN ('n','d') AND (a.attnotnull
        OR EXISTS(SELECT 1 FROM pg_constraint k WHERE k.conrelid=c.conrelid AND k.contype='c' AND a.attnum=ANY(k.conkey))
        OR EXISTS(SELECT 1 FROM pg_index i WHERE i.indrelid=c.conrelid AND i.indisunique AND i.indnullsnotdistinct AND a.attnum=ANY(i.indkey))) ORDER BY 1`);
    const reviewed: Record<string, string> = {
      ...(pr827Root ? {
        'profiles <- rent_buddy_package_itineraries.author_user_id': '4087 verify_tour_revision_author clears author_revision before the paired check on SET NULL. Tombstoning also clears both.',
      } : {}),
      'layover_sessions <- layover_events.session_id': 'the rule lets a live event have no session',
      'trip_transport_segments <- layover_sessions.arrival_segment_id': 'empty is allowed', 'trip_transport_segments <- layover_sessions.departure_segment_id': 'empty is allowed',
      'memory_episodes <- memory_episodes.merged_into_id': 'both rows are one person\'s and go in one statement',
      'memory_projections <- memory_feedback.projection_id': 'erase_memory_for_user removes both first',
      'memories <- memory_import_batch_items.memory_id': 'a trigger marks the item revoked in the same delete',
      'memories <- memory_shared_experience_invitations.participant_memory_id': 'empty is allowed',
      'profiles <- payment_parties.profile_id': 'a trigger (3823) stamps the removal in the same update', 'auth.users <- ban_return_signs.user_id': 'a trigger (4422) sets the end of the two years in the same update',
      'stories <- recording_capture_stamps.story_id': 'empty is allowed', 'trip_subgroups <- safe_return_sessions.subgroup_id': 'empty is allowed',
      'trip_transport_segments <- trip_transport_segments.fallback_of': 'empty is allowed',
      'profiles <- shared_moment_contributions.contributor_id': 'the moment_contributions hold', 'media_assets <- shared_moment_contributions.media_asset_id': 'deleted first when it has no caption',
    };
    const keys = emptied.map(row => String(row.key)), held = (key: string) => listed.has(key);
    assert.deepEqual(keys.filter(key => !held(key) && !(key in reviewed)), [], 'a new emptied column under a rule needs a hold or a reason');
    assert.deepEqual(Object.keys(reviewed).filter(key => !keys.includes(key)), [], 'a reviewed column no longer needs a reason');
  });
  it('every row the cascade empties twice before its parent goes has been reviewed', async () => {
    // Two updates of one row in one transaction make PostgreSQL check its other
    // keys again. If the parent went first, that refuses the whole deletion, and
    // which goes first depends on the order the keys were created in.
    const twice = await db.query<Row>(`${GONE_TABLES}, emptied AS (SELECT c.conrelid AS rel FROM pg_constraint c JOIN gone ON gone.rel=c.confrelid WHERE c.contype='f' AND c.confdeltype IN ('n','d') GROUP BY 1 HAVING count(*)>1)
      SELECT DISTINCT e.rel::regclass::text AS key FROM emptied e JOIN pg_constraint k ON k.conrelid=e.rel AND k.contype='f' AND k.confdeltype NOT IN ('n','d') JOIN gone ON gone.rel=k.confrelid
      WHERE k.confrelid NOT IN ('public.profiles'::regclass,'auth.users'::regclass) ORDER BY 1`);
    const reviewed: Record<string, string> = {
      shared_moment_contributions: 'delete_sourceless_moment_contributions removes their rows in their own moments', posts: 'erased or anonymised one by one before the identity',
      live_place_recaps: 'the moment_recap hold', rent_buddy_policy_flags: 'a rent_a_buddy hold', rent_buddy_safety_events: 'a rent_a_buddy hold',
      buddy_booking_change_requests: 'only the other party may answer', rent_buddy_earnings_ledger: 'needs a booking with oneself', rent_buddy_tag_consents: 'needs a request to oneself',
      rent_buddy_payouts: 'needs an administrator who held and released the payout of their own booking', trust_reviews: 'needs an administrator who reviewed themselves',
      safe_return_live_shares: 'needs somebody who is their own contact',
    };
    const keys = twice.map(row => String(row.key));
    assert.deepEqual([keys.filter(key => !(key in reviewed)), Object.keys(reviewed).filter(key => !keys.includes(key))], [[], []]);
  });
  it('every trigger that can refuse the cascade\'s deletes has been reviewed', async () => {
    const raising = await db.query<Row>(`${GONE_TABLES}
      SELECT t.tgrelid::regclass::text||'.'||t.tgname AS key FROM pg_trigger t JOIN gone ON gone.rel=t.tgrelid JOIN pg_proc p ON p.oid=t.tgfoid
      WHERE NOT t.tgisinternal AND t.tgtype&8=8 AND p.prosrc ~* 'raise\\s+exception' ORDER BY 1`);
    const reviewed: Record<string, string> = {
      ...(pr827Root ? {
        'buddy_booking_events.protect_traveler_completion_audit': '4072 refuses direct service_role changes. The Auth deletion cascade runs under the database owner of the parent, outside that role.',
        'rent_buddy_package_itineraries.rent_buddy_sync_landmark_photos': '4045 DELETE schedules expiry and returns OLD before the photo validation for inserts and updates.',
      } : {}),
      'collection_items.collection_gem_bookmark_bridge': 'raises only for a write that disagrees', 'hidden_gem_saves.hidden_gem_bookmark_bridge': 'raises only for a write that disagrees',
      'collections.enforce_default_collection_no_delete': 'release_default_collection',
      'creator_attributions.ca_erasure_policy_undecided': 'the ledger_records hold', 'creator_earning_entries.cee_erasure_policy_undecided': 'the ledger_records hold',
      'creator_ledger_audit_events.clae_erasure_policy_undecided': 'the ledger_records hold', 'rent_buddy_earnings_entries.rbee_erasure_policy_undecided': 'the ledger_records hold',
      'media_assets.reported_content_client_guard': 'clients only', 'rent_buddy_profiles.reported_content_client_guard': 'clients only',
      'media_assets.retained_media_purge_guard': 'confirm_account_media_before_auth proves none is left', 'post_media.postcard_retention_source_guard': 'allows the executing deletion',
      'post_media.postcard_media_source_retired': 'raises only outside read committed', 'media_image_understanding_consents.media_image_understanding_consent_invalidation': 'raises only on update',
      'memory_corrections.memory_corrections_erasure_only': 'allows the cascade of a deleted memory or account',
      'rent_buddy_packages.rab_protect_studio_package': 'every edition is also a listed rent_a_buddy hold', 'safe_return_sessions.layover_safe_return_timer_guard': 'clients only on delete',
      'trip_reservation_events.trip_reservation_events_no_delete': 'allows it once its reservation is gone', 'notification_allowance_assignments.notification_allowance_assignments_keep': 'allows it once the account is gone',
    };
    const keys = raising.map(row => String(row.key));
    assert.deepEqual(keys.filter(key => !(key in reviewed)), [], 'a new raising delete trigger needs a hold or a reason');
    assert.deepEqual(Object.keys(reviewed).filter(key => !keys.includes(key)), []);
  });
  // ── Every stored file, and every row that outlasts the account ────────────
  /** One upload is three objects, and a row names only the first (routes/posts.ts). */
  let uploads = 0;
  const upload = (owner: string) => { const base = `post-media/${owner}/${1_700_000_001_000 + ++uploads}`;
    for (const kind of ['.jpg', '.thumb.jpg', '.feed.jpg']) providers.put(base + kind);
    return `${base}.jpg`; };
  const thread = `WITH t AS (INSERT INTO message_threads(thread_type) VALUES('direct') RETURNING id)`;
  const postOf = (user: string) => `WITH p AS (INSERT INTO posts(author_id,content,visibility,status) VALUES('${user}','SYNTHETIC','private','active') RETURNING id)`;
  /** One statement for each column that can name a file of theirs. */
  const NAMED: Record<string, (user: string, file: string, other: string) => string> = {
    'stories.media_url': (u, f) => `INSERT INTO stories(owner_id,media_url,media_type) VALUES('${u}','${f}','image')`,
    'messages.media_url': (u, f) => `${thread} INSERT INTO messages(thread_id,sender_id,body,msg_type,media_url,media_type) SELECT id,'${u}','SYNTHETIC','media','${f}','image' FROM t`,
    'messages.body': (u, f) => `${thread} INSERT INTO messages(thread_id,sender_id,body,msg_type) SELECT id,'${u}','{"kind":"MEDIA_ALBUM","envelopeVersion":"1","schema":"media_album.v1","payload":{"assets":[{"url":"https://elsewhere.invalid/1.jpg","mediaType":"image"},{"url":"${f}","mediaType":"image"}]}}','media_album' FROM t`,
    'hidden_gems.image_url': (u, f) => `INSERT INTO hidden_gems(name,category,city,submitted_by,image_url) VALUES('SYNTHETIC','other','SYNTHETIC','${u}','${f}')`,
    'reviews.photos': (u, f) => `INSERT INTO reviews(reviewer_id,entity_type,entity_id,rating,photos) VALUES('${u}','trip','${randomUUID()}',5,ARRAY['${f}'])`,
    'posts.media_urls': (u, f) => `INSERT INTO posts(author_id,content,visibility,status,media_urls) VALUES('${u}','SYNTHETIC','private','active',ARRAY['${f}'])`,
    'memory_items.media_url': (u, f) => `WITH m AS (INSERT INTO memories(owner_id) VALUES('${u}') RETURNING id) INSERT INTO memory_items(memory_id,media_url) SELECT id,'${f}' FROM m`,
    'highlights.media_url': (u, f) => `INSERT INTO highlights(owner_id,media_url,media_type,expires_at) VALUES('${u}','${f}','image',now()+interval '1 day')`,
    'highlights.media_thumbnail_url': (u, f) => `INSERT INTO highlights(owner_id,media_url,media_thumbnail_url,media_type,expires_at) VALUES('${u}','https://elsewhere.invalid/1.mp4','${f}','video',now()+interval '1 day')`,
    'passport_memories.photo_url': (u, f) => `INSERT INTO passport_memories(user_id,photo_url) VALUES('${u}','${f}')`,
    'passport_postcards.media_url': (u, f) => `WITH p AS (INSERT INTO posts(author_id,content,visibility,status) VALUES('${u}','SYNTHETIC','private','active') RETURNING id) INSERT INTO passport_postcards(post_id,user_id,media_url) SELECT id,'${u}','${f}' FROM p`,
    'rent_buddy_profiles.cover_photo_url': (u, f) => `INSERT INTO rent_buddy_profiles(user_id,city,cover_photo_url) VALUES('${u}','SYNTHETIC','${f}')`,
    'rent_buddy_profiles.gallery_urls': (u, f) => `UPDATE rent_buddy_profiles SET gallery_urls=ARRAY['${f}'] WHERE user_id='${u}'`,
    'rent_buddy_profiles.intro_video_url': (u, f) => `UPDATE rent_buddy_profiles SET intro_video_url='${f}' WHERE user_id='${u}'`,
    // A live review needs a verified visit, which is not what this is about.
    'rent_buddy_reviews.photos': (u, f, o) => `BEGIN; SET LOCAL session_replication_role=replica; WITH b AS (INSERT INTO rent_buddy_profiles(user_id,city) VALUES('${o}','SYNTHETIC') RETURNING id), k AS (INSERT INTO rent_buddy_bookings(buddy_id,traveler_id,booking_date,duration_h,city,category,status)
      SELECT id,'${u}',current_date,1,'SYNTHETIC','local_guide','completed' FROM b RETURNING id) INSERT INTO rent_buddy_reviews(booking_id,reviewer_id,reviewee_id,role,rating,photos) SELECT id,'${u}','${o}','traveler',5,ARRAY['${f}'] FROM k; COMMIT`,
    'event_media.media_url': (u, f, o) => `WITH e AS (INSERT INTO events(title,host_id) VALUES('SYNTHETIC','${o}') RETURNING id) INSERT INTO event_media(event_id,uploader_id,media_url) SELECT id,'${u}','${f}' FROM e`,
    'event_posts.media_urls': (u, f, o) => `WITH e AS (INSERT INTO events(title,host_id) VALUES('SYNTHETIC','${o}') RETURNING id) INSERT INTO event_posts(event_id,author_id,body,media_urls) SELECT id,'${u}','SYNTHETIC',ARRAY['${f}'] FROM e`,
    'event_drafts.data': (u, f) => `INSERT INTO event_drafts(host_id,data) VALUES('${u}','{"title":"SYNTHETIC","cover":{"url":"${f}"}}')`,
    'collections.cover_url': (u, f) => `INSERT INTO collections(owner_id,name,cover_url) VALUES('${u}','SYNTHETIC','${f}')`,
    'post_media.public_url': (u, f) => `${postOf(u)} INSERT INTO post_media(post_id,user_id,media_type,mime_type,public_url) SELECT id,'${u}','image','image/jpeg','${f}' FROM p`,
    'post_media.thumbnail_url': (u, f) => `${postOf(u)} INSERT INTO post_media(post_id,user_id,media_type,mime_type,thumbnail_url) SELECT id,'${u}','image','image/jpeg','${f}' FROM p`,
    'post_media.feed_url': (u, f) => `${postOf(u)} INSERT INTO post_media(post_id,user_id,media_type,mime_type,feed_url) SELECT id,'${u}','image','image/jpeg','${f}' FROM p`,
    'post_media.recovery_snapshot': (u, f) => `${postOf(u)} INSERT INTO post_media(post_id,user_id,media_type,mime_type,recovery_snapshot) SELECT id,'${u}','image','image/jpeg','{"thumbnail_url":"${f}"}' FROM p`,
    'memory_command_receipts.result_json': (u, f) => `WITH m AS (INSERT INTO memories(owner_id) VALUES('${u}') RETURNING id), e AS (INSERT INTO memory_domain_events(memory_id,sequence,type,actor_user_id,occurred_at) SELECT id,1,'memory.corrected','${u}',now() FROM m RETURNING event_id,memory_id)
      INSERT INTO memory_command_receipts(actor_user_id,idempotency_key,command_id,command_type,memory_id,event_id,event_type,result_json) SELECT '${u}','${randomUUID()}',gen_random_uuid(),'ADD_MEDIA',memory_id,event_id,'memory.corrected','{"media_url":"${f}"}' FROM e`,
    'story_publication_receipts.upload_key': (u, f) => `INSERT INTO story_publication_receipts(owner_id,operation_id,upload_key,state) VALUES('${u}',gen_random_uuid(),'${f}','cancelled')`,
    'appeals.evidence_url': (u, f) => `INSERT INTO appeals(appellant_id,target_type,target_id,reason,evidence_url) VALUES('${u}','post','${randomUUID()}','SYNTHETIC','${f}')`,
  };
  const keep = async (user: string, file: string) => db.exec(`INSERT INTO media_assets(owner_user_id,uploader_user_id,storage_bucket,storage_path,thumbnail_path,media_type,mime_type,size_bytes,width,height,moderation_status,processing_status)
    VALUES('${user}','${user}','post-media','${file.replace('post-media/', '')}','${file.replace('post-media/', '').replace('.jpg', '.thumb.jpg')}','image','image/jpeg',100,10,10,'approved','ready')`);
  for (const registered of [false, true]) it(`every copy of every file they stored goes${registered ? ', registered as a media asset or not' : ''}`, async () => {
    const s = await subject(), other = await stranger(), files: Record<string, string> = {};
    for (const [column, name] of Object.entries(NAMED)) { files[column] = upload(s.user); await db.exec(name(s.user, files[column]!, other)); if (registered) await keep(s.user, files[column]!); }
    const outcomes = await replay(s), left = providers.objectsUnder(s.user);
    assert.equal(ok(outcomes), 1, JSON.stringify(outcomes.map(outcome => outcome.steps.filter(step => !step.ok))));
    assert.deepEqual(Object.entries(files).flatMap(([column, file]) => left.filter(path => path.startsWith(file.slice(0, -4))).map(path => `${column} ${path.slice(file.length - 4)}`)), [], 'every file is gone');
    assert.deepEqual([left, (await receipt(s)).status], [[], 'completed']);
  });
  it('Storage refusing the copies of a registered photo leaves the attempt unfinished, and the next one removes them', async () => {
    const s = await subject(), file = upload(s.user), copy = file.replace('.jpg', '.feed.jpg'); await keep(s.user, file);
    providers.fail('storage.remove', copy, 'refuse');
    const worker = await take(), first = (await execute(worker, s).result)!; give(worker);
    assert.deepEqual([first.ok, first.steps.find(step => !step.ok)!.step, providers.requests('auth.delete', s.user).length], [false, 'erase_canonical_account_media', 0]);
    assert.deepEqual(providers.objectsUnder(s.user).filter(path => path.startsWith(file.slice(0, -4))).sort(), [copy, file.replace('.jpg', '.thumb.jpg'), file].sort(), 'the row still names the original, so nothing is lost sight of');
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual([providers.objectsUnder(s.user), (await receipt(s)).status, providers.requests('auth.delete', s.user).length], [[], 'completed', 1]);
  });
  it('a file of somebody else, named by one of their rows, stays', async () => {
    const s = await subject(), other = await stranger(), files = Object.entries(NAMED).map(([, name]) => { const file = upload(other); return { file, sql: name(s.user, file, other) }; });
    for (const { sql } of files) await db.exec(sql);
    const before = providers.objectsUnder(other);
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual([providers.objectsUnder(other), before.length], [before, files.length * 3]);
  });
  const mediaRecord = (user: string, file: string) => `SELECT storage_path, owner_user_id, deleted_at, purge_status FROM media_assets WHERE storage_path='${file.replace('post-media/', '')}' AND '${user}' IN (owner_user_id,uploader_user_id)`;
  it('a media record that names the file of somebody else stops the deletion before anything changes', async () => {
    const s = await subject(), other = await stranger(), theirs = upload(other), mine = upload(s.user);
    await keep(s.user, theirs); await keep(s.user, mine);
    const before = await snapshot(s), record = (await db.query<Row>(mediaRecord(s.user, theirs)))[0];
    for (const outcome of await replay(s)) {
      assert.deepEqual([outcome.ok, outcome.steps[0]!.error], [false, 'erasure_held:foreign_media_file']);
      assert.match(erasureHoldRefusal(outcome)!, /names a file that is not known to be theirs.*never taken down or restored/);
    }
    const found = await report(s);
    assert.deepEqual([found.nextAction, found.reasons, found.evidence.erasureBegan], ['resolve_hold_then_review', ['held_foreign_media_file', 'records_not_checked'], false]);
    assert.match(found.decisionNeeded!, /names a file that is not known to be theirs.*never taken down or restored/);
    assert.deepEqual([await snapshot(s), (await db.query<Row>(mediaRecord(s.user, theirs)))[0], providers.objectsUnder(other).length, providers.objectsUnder(s.user).length >= 3], [before, record, 3, true]);
    // The correction: the record belongs to whoever the file belongs to.
    await db.exec(`UPDATE media_assets SET owner_user_id='${other}',uploader_user_id='${other}' WHERE storage_path='${theirs.replace('post-media/', '')}'`);
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual([providers.objectsUnder(s.user), providers.objectsUnder(other).length, (await db.query<Row>(mediaRecord(other, theirs))).length], [[], 3, 1]);
  });
  // The removal takes everything 4041 lists for a record and refuses the whole list
  // over one entry. Such rows are older than the triggers that refuse them, so
  // `unguarded` writes around those.
  const pathOf = (file: string) => file.replace('post-media/', ''), copyOf = (file: string, kind: string) => pathOf(file).replace('.jpg', `.${kind}.jpg`);
  const unguarded = (sql: string) => db.exec(`BEGIN; SET LOCAL session_replication_role=replica; ${sql}; COMMIT`).catch(async error => { await db.exec('ROLLBACK'); throw error; });
  /** A post of this person that shows the file, with whatever it says about copies. */
  async function shows(user: string, file: string, more: Record<string, string> = {}) {
    const post = randomUUID(), media = randomUUID(), columns = { storage_path: pathOf(file), processing_status: 'ready', moderation_status: 'approved', ...more };
    await unguarded(`INSERT INTO posts(id,author_id,content,visibility,status) VALUES('${post}','${user}','SYNTHETIC','private','active');
      INSERT INTO post_media(id,post_id,user_id,media_type,mime_type,${Object.keys(columns)}) VALUES('${media}','${post}','${user}','image','image/jpeg',${Object.values(columns).map(value => `'${value}'`)})`);
    return { post, media };
  }
  const record = (id: string, owner: string, uploader: string, storage_path: string) => `INSERT INTO media_assets(id,owner_user_id,uploader_user_id,storage_bucket,storage_path,media_type,mime_type,size_bytes,width,height,moderation_status,processing_status)
    VALUES('${id}','${owner}','${uploader}','post-media','${storage_path}','image','image/jpeg',100,10,10,'approved','ready')`;
  /** A record that was taken down and restored, with the journal 4041 keeps of it. */
  async function restoredRecord(user: string, first: string): Promise<string> {
    const [id, generation, prepared, copied, reservation] = Array.from({ length: 5 }, () => randomUUID()), retained = `_retained/${id}/${generation}/original`, restored = `_recovered/${id}/${reservation}/original.jpg`;
    const event = (at: string, type: string, details: Row) => `('${at}','${id}','${user}','${type}','${JSON.stringify({ generation, ...details })}')`;
    await unguarded(`${record(id!, user, user, restored)}; INSERT INTO media_asset_lifecycle_events(id,media_asset_id,actor_user_id,event_type,details) VALUES
      ${event(prepared!, 'retention_original_prepared', { bucket: 'post-media', sourcePath: first, retainedPath: retained })},
      ${event(copied!, 'retention_original_copied', { preparationId: prepared })},
      ${event(randomUUID(), 'retention_original_removed', { preparationId: prepared, copyId: copied, sourceAbsent: true })},
      ${event(reservation!, 'restoration_prepared', { bucket: 'post-media', sourcePath: retained, retainedPath: retained, destinationPath: restored, dependencies: [] })},
      ${event(randomUUID(), 'restoration_activated', { reservationId: reservation })}`);
    return providers.put(`post-media/${restored}`), `post-media/${restored}`;
  }
  const DOUBTS: Record<string, { hold: string; make: (s: Subject, other: string) => Promise<unknown> }> = {
    'an old post of somebody else that shows their registered photo': { hold: 'media_post_conflict', make: async (s, other) => { const mine = upload(s.user); await keep(s.user, mine); await shows(other, mine); } },
    'their own post, naming a copy of somebody else for a registered photo': { hold: 'media_post_conflict', make: async (s, other) => { const mine = upload(s.user); await keep(s.user, mine); await shows(s.user, mine, { feed_storage_path: copyOf(upload(other), 'feed') }); } },
    'a photo they sent in for somebody else, whose post names copies of that person': { hold: 'media_post_conflict', make: async (s, other) => { const mine = upload(s.user), theirs = upload(other);
      await unguarded(record(randomUUID(), other, s.user, pathOf(mine))); await shows(other, mine, { thumbnail_storage_path: copyOf(theirs, 'thumb'), feed_storage_path: copyOf(theirs, 'feed') }); } },
    'a path of their own with an empty part': { hold: 'foreign_media_file', make: s => unguarded(record(randomUUID(), s.user, s.user, `${s.user}//1700000000000.jpg`)) },
    'a path of their own with a backslash': { hold: 'foreign_media_file', make: s => unguarded(record(randomUUID(), s.user, s.user, `${s.user}\\1700000000000.jpg`)) },
    'a path of their own with an escaped step out of its folder': { hold: 'foreign_media_file', make: s => unguarded(record(randomUUID(), s.user, s.user, `${s.user}/.%2E/1700000000000.jpg`)) },
    'their own post, naming a copy by an escaped step out of its folder': { hold: 'media_post_conflict', make: async (s, other) => { const mine = upload(s.user); await keep(s.user, mine); await shows(s.user, mine, { thumbnail_storage_path: `${s.user}/%2e%2e/${copyOf(upload(other), 'thumb')}` }); } },
    'a path that is too long once every sign in it counts in full': { hold: 'foreign_media_file', make: s => unguarded(record(randomUUID(), s.user, s.user, `${s.user}/${'😀'.repeat(1100)}.jpg`)) },
    'a place in Storage that the removal does not accept': { hold: 'foreign_media_file', make: s => unguarded(record(randomUUID(), s.user, s.user, pathOf(upload(s.user))).replace("'post-media'", "'Post_Media'")) },
    'a size below zero': { hold: 'foreign_media_file', make: s => unguarded(record(randomUUID(), s.user, s.user, pathOf(upload(s.user))).replace(',100,', ',-1,')) },
    'a name that Storage reads as the file of a record of somebody else': { hold: 'foreign_media_file', make: async (s, other) => { await unguarded(record(randomUUID(), s.user, s.user, `${s.user}/a%20b.jpg`)); await unguarded(record(randomUUID(), other, other, `${s.user}/a b.jpg`)); } },
    'a name that Storage reads as a file in a post of somebody else': { hold: 'foreign_media_file', make: async (s, other) => { await unguarded(record(randomUUID(), s.user, s.user, `${s.user}/1.jpg?v=2`)); await shows(other, `post-media/${s.user}/1.jpg`); } },
    'a name whose smaller copy is the file of a record of somebody else': { hold: 'foreign_media_file', make: async (s, other) => { await unguarded(record(randomUUID(), s.user, s.user, `${s.user}/1700000000101.jpg?v=2`)); await unguarded(record(randomUUID(), other, other, `${s.user}/1700000000101.thumb.jpg`)); } },
    'a name whose smaller copy is in a post of somebody else': { hold: 'foreign_media_file', make: async (s, other) => { await unguarded(record(randomUUID(), s.user, s.user, `${s.user}/1700000000101.jpg?v=2`)); await shows(other, upload(other), { feed_storage_path: `${s.user}/1700000000101.feed.jpg` }); } },
    'a smaller copy whose original is the file of a record of somebody else': { hold: 'foreign_media_file', make: async (s, other) => { await unguarded(record(randomUUID(), s.user, s.user, `${s.user}/1700000000102.thumb.jpg?v=2`)); await unguarded(record(randomUUID(), other, other, `${s.user}/1700000000102.png`)); } },
    'a copy in their own post that Storage reads as the file of a record of somebody else': { hold: 'foreign_media_file', make: async (s, other) => { const mine = upload(s.user); await keep(s.user, mine); await shows(s.user, mine, { thumbnail_storage_path: `${s.user}/a%20b.jpg` }); await unguarded(record(randomUUID(), other, other, `${s.user}/a b.jpg`)); } },
    'a name that Storage reads as a step out of its folder': { hold: 'foreign_media_file', make: (s, other) => unguarded(record(randomUUID(), s.user, s.user, `${s.user}/%252e%252e/${other}/1.jpg`)) },
    'a path that leaves the folder of its restored record': { hold: 'foreign_media_file', make: s => { const id = randomUUID(); return unguarded(record(id, s.user, s.user, `_recovered/${id}/../../${s.user}/1700000000000.jpg`)); } },
    'a post they took down, with a copy whose place was never stored': { hold: 'unlocated_media_copy', make: async s => { const mine = upload(s.user); await keep(s.user, mine);
      const { post, media } = await shows(s.user, mine, { thumbnail_url: mine.replace('.jpg', '.thumb.jpg') });
      assert.equal((await db.query<Row>(`SELECT withdraw_postcard_media('${s.user}','${post}','${media}','approved') AS done`))[0]!.done, true); } },
    'a restored record whose first file was the one of somebody else': { hold: 'foreign_media_file', make: (s, other) => restoredRecord(s.user, pathOf(upload(other))) },
  };
  for (const [what, { hold, make }] of Object.entries(DOUBTS)) it(`${what} stops the deletion while it can still be undone`, async () => {
    const s = await subject(), other = await stranger(); await make(s, other);
    const before = await snapshot(s), theirs = providers.objectsUnder(other);
    for (const outcome of await replay(s)) {
      assert.deepEqual([outcome.ok, outcome.steps[0]!.error], [false, `erasure_held:${hold}`]);
      assert.match(erasureHoldRefusal(outcome)!, /no correction exists, and the owner has to decide/i);
    }
    const found = await report(s);
    assert.deepEqual([found.nextAction, found.reasons, found.evidence.erasureBegan, found.recoveryOpen], ['resolve_hold_then_review', [`held_${hold}`, 'records_not_checked'], false, true]);
    assert.match(found.decisionNeeded!, /no correction exists, and the owner has to decide/i);
    assert.deepEqual([await snapshot(s), providers.objectsUnder(other)], [before, theirs]);
  });
  it('an empty place for a thumbnail stops the deletion while it can still be undone, and can be corrected', async () => {
    const s = await subject(); await unguarded(`UPDATE media_assets SET thumbnail_path='' WHERE owner_user_id='${s.user}'`);
    assert.deepEqual((await replay(s)).map(outcome => outcome.steps[0]!.error), Array(2).fill('erasure_held:foreign_media_file'));
    assert.equal((await report(s)).recoveryOpen, true);
    await db.exec(`UPDATE media_assets SET thumbnail_path=NULL WHERE owner_user_id='${s.user}'`);
    assert.equal(ok(await replay(s)), 1); await assertComplete(s);
  });
  it('a key with a question mark, a hash, a space or a percent sign is asked about by its whole name, and goes', async () => {
    const s = await subject(), other = await stranger(), keys = ['9?v=1.jpg', '8#v=1.jpg', '7 50%.jpg', '6%3F.jpg'].map(end => `${s.user}/170000000000${end}`), told = `post-media/${s.user}/1700000000005?v=1.jpg`;
    for (const key of keys) { providers.put(`post-media/${key}`); await unguarded(record(randomUUID(), s.user, s.user, key)); }
    providers.put(told); await db.exec(NAMED['stories.media_url']!(s.user, told, s.user));
    const theirs = upload(other); await db.exec(NAMED['highlights.media_url']!(s.user, `${theirs}?${s.user}/1.jpg`, other));
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual([providers.objectsUnder(s.user), providers.objectsUnder(other).length, (await receipt(s)).status], [[], 3, 'completed']);
  });
  /** The real client puts the name into the address as it is given, and Storage reads it there. */
  async function uploadAs(given: string): Promise<string> {
    const worker = await take(), key = await worker.run<string>('upload', [given]).result; give(worker); return key!.slice('post-media/'.length);
  }
  it('a file that Storage keeps under another name than its record gives goes with the record', async () => {
    const s = await subject(), other = await stranger(), at = (name: string) => `${s.user}/${name}`;
    const names = { 'a%20b.jpg': 'a b.jpg', 'c?v=1.jpg': 'c', 'd#1.jpg': 'd', 'e%2Bf.jpg': 'e+f.jpg', '1700000000101.jpg?v=2': '1700000000101.jpg', '1700000000102.thumb.jpg?v=2': '1700000000102.thumb.jpg' };
    for (const [given, stored] of Object.entries(names)) { assert.equal(await uploadAs(at(given)), at(stored)); await unguarded(record(randomUUID(), s.user, s.user, at(given))); }
    for (const copy of ['101.thumb.jpg', '101.feed.jpg', '102.png', '102.feed.jpg']) providers.put(`post-media/${at(`1700000000${copy}`)}`);
    // Really stored under the name in the record, and beside it a file that has a record of its own.
    for (const exact of ['g%20h.jpg', 'g h.jpg', 'i?v=1.jpg']) { providers.put(`post-media/${at(exact)}`); await unguarded(record(randomUUID(), s.user, s.user, at(exact))); }
    // Only a post or a story names these.
    await uploadAs(at('j.jpg?v=2')); await shows(s.user, `post-media/${at('j.jpg?v=2')}`);
    providers.put(`post-media/${at('k#1.jpg')}`); await db.exec(NAMED['stories.media_url']!(s.user, `post-media/${at('k#1.jpg')}`, s.user));
    providers.put(`post-media/${other}/a b.jpg`); const theirs = providers.objectsUnder(other);
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual([providers.objectsUnder(s.user), providers.objectsUnder(other), (await receipt(s)).status], [[], theirs, 'completed']);
  });
  it('a file that only a post names by another name is kept while a record of somebody else has it, and the receipt says so', async () => {
    const s = await subject(), other = await stranger(), at = (name: string) => `${s.user}/${name}`, kept = `post-media/${at('1700000000103.jpg')}`;
    for (const end of ['.jpg', '.thumb.jpg', '.feed.jpg']) providers.put(`post-media/${at(`1700000000103${end}`)}`);
    await shows(s.user, `post-media/${at('1700000000103.jpg?v=2')}`); await unguarded(record(randomUUID(), other, other, at('1700000000103.jpg')));
    const outcomes = await replay(s), done = outcomes.find(outcome => outcome.ok)!;
    assert.deepEqual([ok(outcomes), done.steps.find(step => !step.ok)], [1, { step: 'collect_renamed_paths', ok: false, error: '1 of them belong to a row of somebody else' }]);
    assert.deepEqual([providers.objectsUnder(s.user), (await receipt(s)).worker_version, await unconfirmedFiles(s)], [[kept], `${DELETION_WORKER_VERSION}+storage-unconfirmed`, [kept]]);
  });
  // ── No file is left without a name (owner, 2026-12-22) ──
  /** One file that a post names by another name, and that a record of somebody else has. It stays, and only its name can lead there. */
  async function doubtful() {
    const s = await subject(), other = await stranger(), kept = upload(s.user); await shows(s.user, `${kept}?v=2`); await unguarded(record(randomUUID(), other, other, pathOf(kept)));
    return { s, kept, still: async () => Number((await db.query<Row>(`SELECT count(*) AS n FROM post_media WHERE user_id='${s.user}' AND storage_path='${pathOf(kept)}?v=2'`))[0]!.n) };
  }
  const MARKED = `${DELETION_WORKER_VERSION}+storage-unconfirmed`, KEEPS_NAMES = 'POST account_deletion_files_unconfirmed';
  async function assertNameKept(s: Subject, kept: string) {
    assert.deepEqual([(await receipt(s)).status, (await receipt(s)).worker_version, await unconfirmedFiles(s), providers.objectsUnder(s.user)], ['completed', MARKED, [kept], [kept]]);
    const row = (await openReceipts(db.client, 199))!.receipts.find(({ id }) => id === s.request)!; assert.deepEqual([row.marks, row.files.map(({ bucket, path }) => `${bucket}/${path}`)], [['storage-unconfirmed'], [kept]], 'an administrator is led to it'); assertNothingRepeated(s);
  }
  for (const at of ['before', 'after'] as const) it(`a file name whose storing fails ${at} the write stops the deletion while the rows still give it, and the next attempt stores it`, async () => {
    const { s, kept, still } = await doubtful(), stopped = await failOnce(s, fails(KEEPS_NAMES, at));
    assert.deepEqual([stopped.steps.at(-1)!.step, await still(), (await receipt(s)).worker_version, providers.requests('auth.delete', s.user).length], ['record_storage_outcome', 1, DELETION_WORKER_VERSION, 0]);
    assert.match(erasureHoldRefusal(stopped)!, /rows that name those files were kept\. Start another reviewed attempt/); assert.ok((await h.content(s.user)).stories === 1, 'no row went');
    assert.equal(ok(await replay(s)), 1); await assertNameKept(s, kept);
  });
  for (const [what, stop, rows, names] of [['before a file name is stored', { call: KEEPS_NAMES, at: 'before' }, 1, 0], ['right after a file name is stored', { call: KEEPS_NAMES, at: 'after' }, 1, 1], ['once the rows with the files go', { call: 'DELETE stories', at: 'after' }, 0, 1]] as const) it(`a worker that dies ${what} loses no name`, async () => {
    const { s, kept, still } = await doubtful(); await interrupt(s, stop);
    assert.deepEqual([await still(), await unconfirmedFiles(s)], [rows, names ? [kept] : []], 'a row still gives it, or the list does'); await assertHeld(s, 'claimed_partly_erased', 'terminal_dispatch_unverified');
    await release(s); const outcomes = await replay(s); assert.equal(ok(outcomes), 1, JSON.stringify(outcomes.map(({ steps }) => steps.filter(step => !step.ok)))); assert.equal((await receipt(s)).status, 'completed');
    assert.deepEqual([await unconfirmedFiles(s), providers.objectsUnder(s.user)], [[kept], [kept]]); assert.match(String((await receipt(s)).worker_version), /storage-unconfirmed/);
  });
  for (const [list, nth, reads] of [['stories', 1, 'story media'], ['highlights', 1, 'highlights'], ['posts', 1, 'post upload'], ['account_deletion_files_unconfirmed', 1, 'earlier unconfirmed']] as const) it(`a list of files that cannot be read (${list}) stops the deletion before any row that names one goes, and the next attempt takes them all`, async () => {
    const s = await subject(), other = await stranger(); for (const column of ['stories.media_url', 'highlights.media_url', 'posts.media_urls']) await db.exec(NAMED[column]!(s.user, upload(s.user), other));
    const file = upload(s.user); await shows(s.user, `${file}?v=2`); const { stories, posts } = await h.content(s.user);
    const stopped = await failOnce(s, { ...fails(`GET ${list}`), nth }); assert.deepEqual(stopped.steps.at(-1), { step: 'confirm_file_names', ok: false, error: `file_names_unread:${reads}` });
    assert.match(erasureHoldRefusal(stopped)!, /could be read: .*rows that name their files were kept/);
    const now = await h.content(s.user); assert.deepEqual([now.stories, now.posts, now.auth, (await receipt(s)).worker_version, (await receipt(s)).status], [stories, posts, 1, DELETION_WORKER_VERSION, 'failed'], 'and no lasting mark');
    const outcomes = await replay(s); assert.equal(ok(outcomes), 1, JSON.stringify(outcomes.map(({ steps }) => steps.filter(step => !step.ok)))); assert.deepEqual([providers.objectsUnder(s.user), await unconfirmedFiles(s), (await receipt(s)).worker_version, (await receipt(s)).status], [[], [], DELETION_WORKER_VERSION, 'completed']);
  });
  it('a file in their folder written in capital letters goes as well, whoever names it', async () => {
    const s = await subject(), at = (name: string) => `post-media/${s.user.toUpperCase()}/${name}`;
    for (const name of ['1700000000104.jpg', '1700000000104.thumb.jpg', '1700000000104.feed.jpg', '1700000000105.jpg', '1700000000106.jpg']) providers.put(at(name));
    await shows(s.user, at('1700000000104.jpg')); await db.exec(NAMED['stories.media_url']!(s.user, at('1700000000105.jpg'), s.user)); await unguarded(record(randomUUID(), s.user, s.user, pathOf(at('1700000000106.jpg'))));
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual([providers.objectsUnder(s.user.toUpperCase()), providers.objectsUnder(s.user), (await receipt(s)).worker_version], [[], [], DELETION_WORKER_VERSION]);
  });
  it('a file under another name that could not be removed leaves the deletion unfinished, and the next attempt takes it', async () => {
    const s = await subject(), stored = await uploadAs(`${s.user}/a%20b.jpg`); await unguarded(record(randomUUID(), s.user, s.user, `${s.user}/a%20b.jpg`));
    await unguarded(`DELETE FROM media_assets WHERE storage_path='${pathOf(s.canonical)}'`);
    const worker = await take(), first = (await execute(worker, s, { call: 'storage.remove', nth: 1, at: 'before', then: 'fail' }).result)!; give(worker);
    assert.deepEqual([first.ok, first.steps.find(step => !step.ok)!.step, providers.objectsUnder(s.user).includes(`post-media/${stored}`)], [false, 'erase_canonical_account_media', true]);
    assert.equal(ok(await replay(s)), 1); assert.deepEqual([providers.objectsUnder(s.user).includes(`post-media/${stored}`), (await receipt(s)).status], [false, 'completed']);
  });
  it('a media record that names an upload only by its smaller copy takes the upload with it', async () => {
    const s = await subject(), photo = upload(s.user), film = `post-media/${s.user}/${1_700_000_001_000 + ++uploads}`;
    for (const end of ['.mp4', '.thumb.jpg', '.feed.jpg', '.mp4.poster.jpg']) providers.put(film + end);
    for (const [at, thumb] of [copyOf(photo, 'thumb'), pathOf(`${film}.mp4.poster.jpg`)].entries()) {
      const id = randomUUID(), cover = `${s.user}/cover-${at}.jpg`; providers.put(`post-media/${cover}`);
      await unguarded(`${record(id, s.user, s.user, cover)}; UPDATE media_assets SET thumbnail_path='${thumb}' WHERE id='${id}'`);
    }
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual([providers.objectsUnder(s.user), (await receipt(s)).status], [[], 'completed']);
  });
  for (const down of [false, true]) it(`with direct edits denied, an API change after the last check closes recovery, and ${down ? 'nobody can correct it once it is taken down' : 'they can still correct it while it is up'}`, async () => {
    const s = await subject(), { post, media } = await shows(s.user, s.canonical), hold = down ? 'unlocated_media_copy' : 'media_post_conflict';
    const worker = await take(), run = execute(worker, s, { call: 'rpc/media_permanent_purge_paths', nth: 3, at: 'before', then: 'pause' });
    await run.paused; assert.equal((await receipt(s)).status, 'executing');
    // Since 4399 only the API writes this table. It asks whose row it is, as here.
    await assert.rejects(db.asUser<Row>(s.user, `UPDATE post_media SET sort_order=sort_order WHERE id='${media}' RETURNING id`), /permission denied/);
    const write = async (change: string) => (await db.query<Row>(`WITH done AS (UPDATE post_media SET ${change} WHERE id='${media}' AND user_id='${s.user}' RETURNING id) SELECT id FROM done`));
    assert.equal((await write(down ? "thumbnail_url='https://example.invalid/x.jpg'" : `thumbnail_storage_path='${s.user}//x.jpg'`)).length, 1, 'the person can still write');
    if (down) assert.equal((await db.query<Row>(`SELECT withdraw_postcard_media('${s.user}','${post}','${media}','approved') AS done`))[0]!.done, true);
    run.resume(); const first = (await run.result)!; give(worker);
    assert.deepEqual([first.ok, first.steps.find(step => !step.ok)!.step, providers.requests('storage.remove', s.user).length], [false, 'erase_canonical_account_media', 0]);
    assert.deepEqual((await replay(s)).map(outcome => outcome.steps[0]!.error), Array(2).fill(`erasure_held:${hold}`), 'a later attempt stops before its claim');
    const found = await report(s);
    assert.deepEqual([found.phase, found.nextAction, found.reasons[0], found.recoveryOpen], ['failed', 'resolve_hold_then_review', `held_${hold}`, false]);
    if (down) {
      for (const sql of [`UPDATE post_media SET thumbnail_url=NULL WHERE id='${media}'`, `UPDATE post_media SET thumbnail_storage_path='${s.user}/asset.thumb.jpg' WHERE id='${media}'`, `DELETE FROM post_media WHERE id='${media}'`, `DELETE FROM posts WHERE id='${post}'`]) await assert.rejects(db.query(sql), /postcard_/, 'not even the database owner');
      return;
    }
    assert.equal((await write('thumbnail_storage_path=NULL')).length, 1);
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual([providers.objectsUnder(s.user), (await receipt(s)).status], [[], 'completed']);
  });
  /** The clean-up job for media (retryFailedMediaPurges), after an interrupted deletion. */
  it('the clean-up passes over what a failed deletion left, and leaves no file behind for good', async () => {
    const age = (where: string, at = '2025-01-01') => unguarded(`UPDATE media_assets SET updated_at='${at}' WHERE ${where}`);
    const state = async (id: string) => (await db.query<Row>(`SELECT purge_status FROM media_assets WHERE id='${id}'`))[0]?.purge_status;
    const clean = async () => { const worker = await take(), { pageExhausted: _, ...result } = (await worker.run<Row>('retryMediaPurges', [1]).result)!; give(worker); return result; };
    // Somebody sent in a photo for another person, and is the one who leaves. The
    // deletion takes records in the order of their ids, so it reaches this one first.
    const s = await subject(), other = await stranger(), mine = upload(s.user), id = '00000000-0000-4000-8000-00000000000a';
    await unguarded(record(id, other, s.user, pathOf(mine)));
    await interrupt(s, { call: 'rpc/advance_media_object_purge:manifest', at: 'before' }); await age(`id='${id}'`);
    assert.deepEqual([await clean(), await state(id), providers.requests('storage.remove', s.user).filter(entry => entry.target === mine).length], [{ attempted: 1, completed: 0, failed: 1, skipped: 0, refused: 0 }, 'failed', 0], 'it does not know who is leaving, and refuses');
    await release(s); await age(`id='${id}'`);
    // A file an administrator decided to remove, behind that record in the queue.
    const decided = (await subject()).user, asset = (await db.query<Row>(`SELECT id FROM media_assets WHERE owner_user_id='${decided}'`))[0]!.id as string;
    const taken = await db.client.rpc('retire_media_asset', { p_asset: asset, p_actor: decided }); assert.equal(taken.data?.ok, true, JSON.stringify(taken));
    const generation = (await db.query<Row>(`SELECT recovery_generation FROM media_assets WHERE id='${asset}'`))[0]!.recovery_generation;
    const allowed = await db.client.rpc('authorize_media_permanent_deletion', { p_actor: admin, p_asset: asset, p_generation: generation, p_reason: 'Synthetic permanent removal' }); assert.equal(allowed.data?.ok, true, JSON.stringify(allowed));
    await age(`id='${asset}'`, '2025-01-02');
    assert.deepEqual([await clean(), await state(id), await state(asset)], [{ attempted: 1, completed: 1, failed: 0, skipped: 0, refused: 1 }, 'failed', 'completed']);
    assert.equal(providers.objectsUnder(decided).includes(`post-media/${decided}/asset.jpg`), false);
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual([providers.objectsUnder(s.user), await state(id)], [[], undefined], 'the next attempt of the deletion takes it');
  });
  it('once the other account is gone, so is its old post, and each deletion takes its own files', async () => {
    const s = await subject(), other = await subject(), mine = upload(s.user); await keep(s.user, mine); await shows(other.user, mine);
    assert.deepEqual((await replay(s)).map(outcome => outcome.steps[0]!.error), Array(2).fill('erasure_held:media_post_conflict'));
    assert.equal(ok(await replay(other)), 1);
    assert.deepEqual([providers.objectsUnder(other.user), providers.objectsUnder(s.user).filter(path => path.startsWith(mine.slice(0, -4))).length], [[], 3]);
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual(providers.objectsUnder(s.user), []);
  });
  it('once their own post no longer names it, the copy of somebody else stays and the deletion goes through', async () => {
    const s = await subject(), other = await stranger(), mine = upload(s.user); await keep(s.user, mine);
    const { media } = await shows(s.user, mine, { feed_storage_path: copyOf(upload(other), 'feed') });
    assert.deepEqual((await replay(s)).map(outcome => outcome.steps[0]!.error), Array(2).fill('erasure_held:media_post_conflict'));
    await db.exec(`UPDATE post_media SET feed_storage_path='${copyOf(mine, 'feed')}' WHERE id='${media}'`);
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual([providers.objectsUnder(s.user), providers.objectsUnder(other).length], [[], 3]);
  });
  it('a post that is still up with such a copy, and a restored record of their own, hold nothing', async () => {
    const s = await subject(), mine = upload(s.user), first = upload(s.user); await keep(s.user, mine);
    await shows(s.user, mine, { thumbnail_url: mine.replace('.jpg', '.thumb.jpg') });
    const restored = await restoredRecord(s.user, pathOf(first)), before = await report(s); await shows(s.user, restored);
    assert.deepEqual([before.nextAction, before.reasons], ['review_and_execute', ['records_not_checked']]);
    const outcomes = await replay(s), done = outcomes.find(outcome => outcome.ok)!;
    assert.equal(ok(outcomes), 1, JSON.stringify(outcomes.map(outcome => outcome.steps.filter(step => !step.ok))));
    assert.deepEqual([providers.objectsUnder(s.user), providers.objectsUnder(restored.split('/')[2]!), done.warnings.filter(text => /restored/.test(text))], [[], [], []]);
    assert.equal((await receipt(s)).worker_version, DELETION_WORKER_VERSION, 'nothing is in doubt');
  });
  it('a restored file that belongs to the record of somebody else is kept, and the receipt says so', async () => {
    const s = await subject(), other = await stranger(), restored = await restoredRecord(other, pathOf(upload(other))), asset = restored.split('/')[2]!; await shows(s.user, restored);
    const outcomes = await replay(s), done = outcomes.find(outcome => outcome.ok)!;
    assert.deepEqual([ok(outcomes), done.warnings.filter(text => /restored/.test(text))], [1, ['1 restored file(s) named by their posts belong to the media record of another account and were kept — those objects may remain in storage']]);
    assert.equal((await receipt(s)).worker_version, `${DELETION_WORKER_VERSION}+storage-unconfirmed`); assert.deepEqual(await unconfirmedFiles(s), [restored]);
    assert.deepEqual([providers.objectsUnder(asset), (await db.query<Row>(`SELECT owner_user_id FROM media_assets WHERE id='${asset}'`))[0]?.owner_user_id], [[restored], other]);
  });
  it('a post that names the file of somebody else loses its own files only', async () => {
    const s = await subject(), other = await stranger(), path = (file: string) => file.replace('post-media/', ''), theirs = upload(other), mine = upload(s.user), post = randomUUID();
    // 2083 made such rows from post texts. A new writer is refused.
    await db.exec(`INSERT INTO posts(id,author_id,content,visibility,status) VALUES('${post}','${s.user}','SYNTHETIC','private','active');
      INSERT INTO post_media(post_id,user_id,media_type,mime_type,storage_path,thumbnail_storage_path,feed_storage_path) VALUES
        ('${post}','${s.user}','image','image/jpeg','${path(theirs)}','${path(theirs).replace('.jpg', '.thumb.jpg')}','${path(theirs).replace('.jpg', '.feed.jpg')}'),
        ('${post}','${s.user}','image','image/jpeg','${path(mine)}',NULL,NULL)`);
    const outcomes = await replay(s), done = outcomes.find(outcome => outcome.ok)!;
    assert.equal(ok(outcomes), 1);
    assert.deepEqual([providers.objectsUnder(s.user), providers.objectsUnder(other).length], [[], 3]);
    assert.deepEqual(done.warnings.filter(text => /somebody else/.test(text)), ['3 post media name(s) lead to a file of somebody else. Those files were kept']);
    assert.doesNotMatch(String((await receipt(s)).worker_version), /storage-unconfirmed/, 'nothing of theirs was left');
  });
  it('a name that looks like theirs and leads nowhere marks the receipt', async () => {
    const s = await subject(); await db.exec(NAMED['reviews.photos']!(s.user, `post-media/${s.user}%2F1700000000000.jpg`, ''));
    const outcomes = await replay(s), done = outcomes.find(outcome => outcome.ok)!;
    assert.deepEqual([ok(outcomes), done.steps.find(step => !step.ok)], [1, { step: 'collect_unclear_paths', ok: false, error: '1 stored file name(s) lead to no object' }]);
    assert.equal((await receipt(s)).worker_version, `${DELETION_WORKER_VERSION}+storage-unconfirmed`); assert.deepEqual(await unconfirmedFiles(s), [`post-media/${s.user}%2F1700000000000.jpg`]);
  });
  it('a post that names a file by an escaped step out of their folder marks the receipt, and takes nothing there', async () => {
    const s = await subject(), other = await stranger(), theirs = upload(other); await shows(s.user, upload(s.user), { thumbnail_storage_path: `${s.user}/%2E%2e/${pathOf(theirs)}` });
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual([providers.objectsUnder(s.user), providers.objectsUnder(other).length, (await receipt(s)).worker_version], [[], 3, `${DELETION_WORKER_VERSION}+storage-unconfirmed`]);
    assert.deepEqual(await unconfirmedFiles(s), [`post-media/${s.user}/%2E%2e/${pathOf(theirs)}`]);
  });
  it('more named files than one page holds all go', async () => {
    const s = await subject(), count = 1_203, files = Array.from({ length: count }, (_, i) => `post-media/memories/${s.user}/${i}.jpg`);
    // Each file is flushed to disk, in the process that also answers for Storage:
    // let it answer the cases running beside this one.
    for (const [i, file] of files.entries()) { providers.put(file); if (i % 10 === 0) await new Promise(setImmediate); }
    await db.exec(`INSERT INTO appeals(appellant_id,target_type,target_id,reason,evidence_url) SELECT '${s.user}','post',gen_random_uuid(),'SYNTHETIC','post-media/memories/${s.user}/'||i||'.jpg' FROM generate_series(0,${count - 1}) i`);
    const outcomes = await replay(s), done = outcomes.find(outcome => outcome.ok)!;
    assert.deepEqual([ok(outcomes), done.steps.find(step => step.step === 'collect_appeals_file_paths')!.count, providers.objectsUnder(s.user)], [1, count, []]);
  });
  it('open reports against the person are named, and do not stop the deletion', async () => {
    const s = await subject(), other = await stranger(), reports = (status: string, modern: string) => `
      INSERT INTO reports(reporter_id,target_type,target_id,reason_code,status) VALUES('${other}','user','${s.user}','other','${status}');
      INSERT INTO moderation_reports(reporter_id,subject_type,subject_id,subject_user_id,category,status) VALUES('${other}','user','${s.user}','${s.user}','other','${modern}');`;
    await db.exec(reports('resolved', 'dismissed') + reports('dismissed', 'actioned'));
    assert.deepEqual([(await report(s)).evidence.openReports, (await report(s)).reasons.includes('open_reports')], [0, false]);
    await db.exec(reports('open', 'open') + reports('in_review', 'reviewing'));
    const found = await report(s);
    assert.deepEqual([found.nextAction, found.reasons, found.evidence.openReports], ['review_and_execute', ['open_reports', 'records_not_checked'], 4]);
    assert.match(found.decisionNeeded!, /Reports about this person are still open/);
    assert.equal(ok(await replay(s)), 1);
  });
  it('a profile photo, a cover and a recording nobody published go too', async () => {
    const s = await subject(), recording = randomUUID(), named = [`profile-media/avatars/${s.user}/${randomUUID()}.jpg`, `profile-media/covers/${s.user}/cover.jpg`, `post-media/${s.user}/capture-stamps/${recording}.mp4`, `post-media/memories/${s.user}/1.jpg`];
    named.forEach(path => providers.put(path));
    await db.exec(`UPDATE profiles SET avatar_url='${named[0]}',cover_photo_url='${named[1]}' WHERE id='${s.user}';
      INSERT INTO recording_capture_stamps(id,owner_id,token_hash,expires_at,sha256,storage_path,sealed_at) VALUES('${recording}','${s.user}','${'a'.repeat(64)}',now()+interval '1 hour','${randomUUID().replaceAll('-', '').repeat(2)}','${named[2]!.replace('post-media/', '')}',now());
      WITH m AS (INSERT INTO memories(owner_id) VALUES('${s.user}') RETURNING id) INSERT INTO memory_items(memory_id,media_url) SELECT id,'${named[3]}' FROM m`);
    assert.equal(ok(await replay(s)), 1);
    assert.deepEqual(providers.objectsUnder(s.user), []);
  });
  for (const [call, place, left] of [
    ['DELETE messages', (u: string) => `${thread} INSERT INTO messages(thread_id,sender_id,body) SELECT id,'${u}','SYNTHETIC outlasting ${u}' FROM t`, (u: string) => `SELECT count(*)::int AS n FROM messages WHERE body LIKE '%${u}'`],
    ['DELETE hidden_gems', (u: string) => `INSERT INTO hidden_gems(name,category,city,submitted_by) VALUES('SYNTHETIC ${u}','other','SYNTHETIC','${u}')`, (u: string) => `SELECT count(*)::int AS n FROM hidden_gems WHERE name LIKE '%${u}'`],
    ['DELETE compass_memories', (u: string) => `INSERT INTO compass_memories(user_id,scope,content) VALUES('${u}','long_term','SYNTHETIC')`, (u: string) => `SELECT count(*)::int AS n FROM compass_memories WHERE user_id='${u}'`],
    ['rpc/erase_intel_for_actor', () => 'SELECT 1', () => 'SELECT 0 AS n'],
  ] as const) it(`one refused ${call} keeps the identity, and the next attempt finishes`, async () => {
    const s = await subject(); await db.exec(place(s.user));
    const first = await failOnce(s, fails(call)), last = first.steps.at(-1)!;
    assert.deepEqual([last.step, last.ok, providers.requests('auth.delete', s.user).length], ['confirm_lasting_removals', false, 0]);
    assert.match(erasureHoldRefusal(first)!, /would outlast the account: [a-z ]+\. Start another reviewed attempt/);
    assert.deepEqual([(await report(s)).phase, (await report(s)).nextAction], ['failed', 'review_and_execute']);
    assert.equal(ok(await replay(s)), 1); await assertComplete(s);
    assert.equal((await db.query<Row>(left(s.user)))[0]!.n, 0);
  });
  it('a reported no-show that nobody has settled stops the deletion as an open dispute', async () => {
    const s = await subject(), id = await booking(s.user, await stranger());
    await db.exec(`UPDATE rent_buddy_bookings SET status='no_show_pending' WHERE id='${id}'`);
    const before = await snapshot(s);
    for (const outcome of await replay(s)) assert.deepEqual([outcome.ok, outcome.steps[0]!.error], [false, 'erasure_held:open_dispute']);
    assert.deepEqual([await snapshot(s), (await report(s)).nextAction], [before, 'resolve_hold_then_review']);
  });
  it('every column that can hold the name of a file is collected or has a reason', async () => {
    const found = (await db.query<Row>(`${GONE_TABLES}, loose AS (SELECT DISTINCT c.conrelid AS rel FROM pg_constraint c WHERE c.contype='f' AND c.confdeltype IN ('n','d') AND c.confrelid IN ('auth.users'::regclass,'public.profiles'::regclass))
      SELECT DISTINCT a.attrelid::regclass::text||'.'||a.attname AS key FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid AND c.relnamespace='public'::regnamespace
      WHERE a.attrelid IN (SELECT rel FROM gone UNION SELECT rel FROM loose) AND a.attnum>0 AND NOT a.attisdropped AND (a.atttypid IN ('jsonb'::regtype,'json'::regtype,'jsonb[]'::regtype) OR a.atttypid IN ('text'::regtype,'text[]'::regtype,'varchar'::regtype)
        AND a.attname ~ '(^|_)(url|uri|path|file|photo|image|avatar|thumbnail|poster|video|audio|selfie|attachment|media|ref|reference|key|object|cover|icon|logo|picture|artwork|banner|src)s?(_snapshot)?$') ORDER BY 1`)).map(row => String(row.key));
    const byHand = ['stories.media_url', 'messages.media_url', 'messages.media_thumbnail_url', 'hidden_gems.image_url', 'reviews.photos', 'memory_items.media_url', 'profiles.avatar_url', 'profiles.cover_photo_url',
      'posts.media_urls', 'posts.media_thumbnail_url', 'post_media.storage_path', 'post_media.feed_storage_path', 'post_media.thumbnail_storage_path', 'media_assets.storage_path', 'media_assets.thumbnail_path', 'composer_upload_intents.storage_paths'];
    const listed = ACCOUNT_FILE_COLUMNS.flatMap(({ table, columns }) => columns.map(column => `${table}.${column}`)), collected = new Set([...byHand, ...listed]);
    assert.ok(found.length > 300, `the schema was read (${found.length})`);
    assert.deepEqual(listed.filter(key => !(key in NAMED) && key !== 'recording_capture_stamps.storage_path'), [], 'the cases above run on every one of them');
    assert.deepEqual(found.filter(key => !collected.has(key) && !(key in REVIEWED_FILE_COLUMNS)), [], 'a new column that can name a file has to be collected, or given a reason');
    assert.deepEqual(Object.keys(REVIEWED_FILE_COLUMNS).filter(key => collected.has(key) || !found.includes(key)), [], 'a reviewed column no longer needs a reason');
  });
  it('the removals that must succeed are exactly those whose rows the identity would leave behind', async () => {
    const account = await h.requested(), worker = h.worker(account.user);
    assert.equal((await executeAccountDeletion(worker.client, account.user, account.opts)).ok, true);
    assert.ok(worker.writes.size > 40, 'the steps were seen');
    const links = new Map((await db.query<Row>(`SELECT c.conrelid::regclass::text||'.'||a.attname AS key, string_agg(c.confdeltype::text,'') AS rule FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey) WHERE c.contype='f' GROUP BY 1`)).map(row => [String(row.key), String(row.rule)]));
    const behind = [...worker.writes].filter(write => !links.get(write.split(' ')[1]!)?.includes('c')).sort();
    const lasting = ['DELETE compass_memories.user_id', 'DELETE hidden_gems.submitted_by', 'DELETE messages.sender_id', 'DELETE notifications.actor_id'];
    // The foreign key empties the first one as well, which is all that step does.
    // The other steps already stop the attempt when they fail.
    const harmless = ['PATCH intel_mission_candidates.accepted_by', 'PATCH layover_objective_facts.stated_by', 'PATCH posts.author_id', 'DELETE shared_moment_contributions.contributor_id'];
    assert.deepEqual(behind, [...lasting, ...harmless].sort());
    // erase_intel_for_actor is the fifth: its tables carry a token and no link to the account.
    assert.deepEqual(Object.keys(LASTING_REMOVALS).sort(), ['delete_compass_memories', 'delete_hidden_gems', 'delete_messages', 'delete_notifications_actor', 'erase_intel_contributions']);
  });
  // ── A Buddy booking that is agreed or under way ───────────────────────────
  const move = (id: string, status: string) => db.exec(`UPDATE rent_buddy_bookings SET status='${status}' WHERE id='${id}'`);
  const standing = async (id: string) => (await db.query<Row>(`SELECT status FROM rent_buddy_bookings WHERE id='${id}'`))[0]?.status as string | undefined;
  const UNDERWAY = ['confirmed', 'scheduled', 'in_progress', 'completed_pending_traveler_confirmation'];
  for (const [side, status] of [...UNDERWAY.map(status => ['traveller', status] as const), ...UNDERWAY.map(status => ['Buddy', status] as const)]) it(`a ${status} booking stops the deletion of its ${side} before anything is erased`, async () => {
    const s = await subject(), other = await stranger(), id = await (side === 'traveller' ? booking(s.user, other) : booking(other, s.user));
    await move(id, status); const before = await snapshot(s), found = await report(s);
    // Somebody else's booking refuses to lose its Buddy anyway, whatever its status.
    const held = side === 'traveller' ? ['buddy_booking'] : ['buddy_booking', 'rent_a_buddy_records'];
    assert.deepEqual([found.recoveryOpen, found.nextAction, found.reasons, found.evidence.bookingsUnderway], [true, 'resolve_hold_then_review', [...held.map(hold => `held_${hold}`), 'records_not_checked'], 1]);
    if (side === 'traveller') assert.equal(found.decisionNeeded, BOOKING_HOLDS, 'this is settled, so the report asks nobody to decide'); else assert.match(found.decisionNeeded!, /finished or cancelled first/);
    for (const outcome of await replay(s)) {
      assert.deepEqual([outcome.ok, outcome.steps], [false, [{ step: 'authorize_permanent_deletion', ok: false, error: `erasure_held:${held.join(',')}` }]]);
      assert.match(erasureHoldRefusal(outcome)!, /finished or cancelled first.*This attempt erased nothing/);
    }
    assert.deepEqual([await snapshot(s), await standing(id)], [before, status]);
    if (side === 'Buddy') return;
    await move(id, 'cancelled_by_traveler');
    assert.equal(ok(await replay(s)), 1); await assertComplete(s);
  });
  // A Buddy is held by any booking with them, so only one that did not exist at the last look gets as far as the claim.
  for (const side of ['traveller', 'Buddy'] as const) it(`a booking agreed just before the claim stops the claim itself for its ${side}, and the account can still be recovered`, async () => {
    const s = await subject(), other = await stranger(), agreed = () => (side === 'traveller' ? booking(s.user, other) : booking(other, s.user)), earlier = side === 'traveller' && await agreed(), before = await snapshot(s), worker = await take();
    const run = execute(worker, s, { call: 'rpc/claim_account_permanent_deletion', at: 'before', then: 'pause' });
    await run.paused; await move(earlier || await agreed(), 'scheduled'); run.resume();
    const outcome = (await run.result)!; give(worker);
    assert.deepEqual(outcome.steps, [{ step: 'authorize_permanent_deletion', ok: false, error: 'erasure_held:buddy_booking' }]);
    assert.deepEqual([await snapshot(s), (await report(s)).recoveryOpen], [before, true]);
  });
  it('nobody can agree or make a booking with a person whose deletion is running or was stopped', async () => {
    const s = await subject(), buddy = await stranger(), other = await stranger(), open = await booking(s.user, buddy), theirs = await booking(other, buddy), worker = await take();
    await move(open, 'requested'); await move(theirs, 'requested');
    const tries = async () => Promise.all([() => move(open, 'scheduled'), () => booking(s.user, buddy), () => booking(other, s.user)].map(attempt => attempt().then(() => 'made', error => String(error.message))));
    const refused = Array(3).fill('booking_party_unavailable');
    const run = execute(worker, s, { call: 'storage.remove', at: 'after', then: 'pause' }, LATER_STEP);
    await run.paused; assert.deepEqual(await tries(), refused); run.resume();
    assert.equal((await run.result)!.ok, false); give(worker);
    assert.equal((await receipt(s)).status, 'failed'); assert.deepEqual(await tries(), refused);
    await move(theirs, 'scheduled'); assert.equal(await standing(theirs), 'scheduled', 'nobody else is affected');
    await move(open, 'declined');
    assert.equal(ok(await replay(s)), 1); await assertComplete(s);
  });
  it('a claim waits for a booking that is being agreed, and a booking does not wait for a claim', async () => {
    const s = await subject(), other = await stranger(), id = await booking(s.user, other), worker = await take(), [first, second] = await Promise.all([auth.connect(), auth.connect()]); let met = false;
    const waits = async () => (await db.query<Row>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%${s.generation}%'`))[0]!.n as number;
    try {
      await first.query('BEGIN'); await first.query("UPDATE rent_buddy_bookings SET status='scheduled' WHERE id=$1", [id]);
      let answered = false; const run = execute(worker, s).result.finally(() => { answered = true; });
      for (let tries = 0; !answered && tries < 400 && await waits() === 0; tries++) await new Promise(done => setTimeout(done, 25));
      assert.deepEqual([answered, await waits()], [false, 1], 'the claim waits'); await first.query('COMMIT');
      assert.deepEqual((await run)!.steps, [{ step: 'authorize_permanent_deletion', ok: false, error: 'erasure_held:buddy_booking' }]);
      assert.deepEqual([(await receipt(s)).status, (await report(s)).recoveryOpen], ['pending', true]);
      await move(id, 'cancelled_by_buddy');
      await second.query('BEGIN'); await second.query('SELECT 1 FROM user_deletion_requests WHERE recovery_generation=$1 FOR UPDATE', [s.generation]);
      await first.query("SET statement_timeout='5s'");
      await assert.rejects(first.query("UPDATE rent_buddy_bookings SET status='scheduled' WHERE id=$1", [id]), /booking_party_unavailable/, 'refused at once, not after a wait');
      await first.query('RESET statement_timeout'); await second.query('ROLLBACK'); met = true;
    } finally { first.release(!met); second.release(!met); }
    give(worker); assert.equal(ok(await replay(s)), 1); await assertComplete(s);
  });
  it('the database and the service mean the same bookings, and a deletion does not start without the rules', async () => {
    assert.deepEqual((await db.query<Row>(`SELECT s::text AS status FROM unnest(enum_range(null::rent_buddy_booking_status)) s WHERE buddy_booking_underway(s) ORDER BY 1`)).map(row => row.status), [...BOOKING_UNDERWAY].sort());
    const s = await subject(), before = await snapshot(s), worker = await take();
    const outcome = (await execute(worker, s, fails('rpc/account_deletion_rules_ready')).result)!; give(worker);
    assert.deepEqual([outcome.ok, outcome.steps.map(({ error }) => error)], [false, ['Permanent deletion reconciliation schema is unavailable']]);
    assert.deepEqual(await snapshot(s), before);
  });
  // ── What an attempt leaves open, and who sees it (4403) ───────────────────
  const aged = (s: Subject, interval: string, where = 'true') => db.exec(`UPDATE identity_redaction_requests SET created_at=created_at-interval '${interval}' WHERE user_id='${s.user}' AND ${where}`);
  const alone = async (s: Subject) => { const worker = await take(), outcome = (await execute(worker, s).result)!; give(worker); return outcome; };
  it('a vendor that refuses three times does not hold the deletion for ever, and only its reference stays', async () => {
    const s = await subject();
    for (const turn of [1, 2]) {
      providers.fail('vendor.redact', s.redaction, 'deny'); await failOnce(s);
      const found = await report(s); assert.match(found.decisionNeeded!, new RegExp(`stripe did not take the request ${turn} of 3 times, most recently http_404\\.`));
      assert.deepEqual([found.phase, (await h.content(s.user)).auth, await keptCopies(s)], ['failed', 1, []]);
    }
    providers.fail('vendor.redact', s.redaction, 'deny');
    const last = await alone(s); untold(s, [last]);
    assert.deepEqual([last.ok, last.steps.filter(({ ok }) => !ok).map(({ step }) => step)], [true, ['request_provider_verification_deletion']]);
    await assertComplete(s, `${DELETION_WORKER_VERSION}+identity-copy-unconfirmed`);
    assert.deepEqual([providers.requests('vendor.redact', s.redaction).length, await everywhere(s.redaction), await keptCopies(s)], [3, ['identity_copies_unconfirmed'], [{ provider: 'stripe', reference: s.redaction }]]);
  });
  it('a refusal that can be put right here needs three days before it ends', async () => {
    const s = await subject();
    for (const turn of [1, 2, 3]) { providers.fail('vendor.redact', s.redaction, 'reject'); await failOnce(s); assert.match((await report(s)).decisionNeeded!, new RegExp(`${turn} of 3 times, most recently http_429\\. This can be put right here, so it does not end before 20`)); }
    await aged(s, '3 days', 'sequence=1');
    assert.match((await report(s)).decisionNeeded!, /3 of 3 times, most recently http_429\. It is not asked again\./);
    await finishesWithoutAnswer(s, 'identity-copy-unconfirmed');
    assert.equal(providers.requests('vendor.redact', s.redaction).length, 3, 'nobody asks a fourth time');
  });
  it('a refusal that ended and a verification that started since are two copies, and the new one is asked for', async () => {
    const s = await subject(), late = `vs_${randomUUID()}`;
    for (let turn = 0; turn < 3; turn++) providers.fail('vendor.redact', s.redaction, 'deny');
    await failOnce(s); await failOnce(s);
    await db.exec(`INSERT INTO identity_verifications(user_id,provider,provider_session_id,status) VALUES('${s.user}','stripe','${late}','created')`);
    const last = await alone(s); assert.equal(last.ok, true); await assertComplete(s, `${DELETION_WORKER_VERSION}+identity-copy-unconfirmed`);
    assert.deepEqual([providers.requests('vendor.redact', late).map(({ applied }) => applied), await everywhere(late)], [[true], []]);
  });

  /** The 90-day clean-up, over the same provider. */
  async function cleanUp(s: Subject): Promise<string> {
    return purgeExpiredVerificationRecords(db.client as never, { redactor: async (_provider, _mode, reference) => {
      const answer = await fetch(`${providers.url}/vendor/v1/identity/verification_sessions/${reference}/redact`, { method: 'POST', headers: { 'x-synthetic-worker': 'clean-up' } });
      if (!answer.ok) throw Object.assign(new Error('refused'), { httpStatus: answer.status });
      if (!['processing', 'redacted'].includes((await answer.json() as Row).redaction?.status)) throw erasureUnconfirmed('Stripe Identity');
    } }).then(() => 'clean', (error: Error) => error.message).then(told => { assert.ok(!told.includes(s.redaction) && !told.includes(s.user)); return told; });
  }
  const overdue = async () => { const s = await subject();
    await unguarded(`UPDATE identity_verifications SET status='failed',provider_mode='test',updated_at=now()-interval '91 days' WHERE user_id='${s.user}'`); return s; };
  const checks = async (s: Subject) => (await db.query<Row>(`SELECT count(*)::int AS n FROM identity_verifications WHERE user_id='${s.user}'`))[0]!.n as number;
  // One after the other: each pass goes over every overdue row there is.
  it('the 90-day clean-up and a deletion share one record, so neither repeats the other', async () => {
    const asked = await overdue(); await cleanUp(asked);
    assert.deepEqual([await checks(asked), providers.requests('vendor.redact', asked.redaction).length], [0, 1]);
    assert.equal(ok(await replay(asked)), 1); await assertComplete(asked);
    assert.equal(providers.requests('vendor.redact', asked.redaction).length, 1, 'the deletion found the answer');

    const silent = await overdue(); providers.fail('vendor.redact', silent.redaction, 'lost');
    assert.match(await cleanUp(silent), /not_confirmed/); assert.match(await cleanUp(silent), /no_answer_yet/);
    assert.deepEqual([await checks(silent), providers.requests('vendor.redact', silent.redaction).length], [1, 1]);
    await finishesWithoutAnswer(silent, 'identity-copy-unconfirmed'); assert.equal(providers.requests('vendor.redact', silent.redaction).length, 1, 'the deletion did not ask again');

    const waits = await overdue(); providers.fail('vendor.redact', waits.redaction, 'lost'); await cleanUp(waits); await aged(waits, '25 hours');
    await cleanUp(waits); assert.deepEqual([await checks(waits), await keptCopies(waits), providers.requests('vendor.redact', waits.redaction).length], [0, [{ provider: 'stripe', reference: waits.redaction }], 1], 'after a day the row goes and the reference stays');

    const claimed = await overdue(), worker = await take(), run = execute(worker, claimed, { call: 'vendor.redact', at: 'before', then: 'pause' });
    await run.paused; await cleanUp(claimed); assert.deepEqual([await checks(claimed), providers.requests('vendor.redact', claimed.redaction).length], [1, 0], 'the deletion has begun, so the clean-up leaves the copy to it');
    run.resume(); assert.equal((await run.result)!.ok, true); give(worker); await assertComplete(claimed);

    for (let round = 0; round < 3; round++) {
      const both = await overdue(), racer = await take(); await Promise.all([cleanUp(both), execute(racer, both).result, cleanUp(both)]); give(racer);
      assert.equal(providers.requests('vendor.redact', both.redaction).length, 1, 'at the same moment, and still one request');
    }
  });
  it('the shared record is forgotten once nobody needs it, and not before', async () => {
    const forget = () => db.client.rpc('forget_settled_identity_requests'), left = async (s: Subject) => (await db.query<Row>(`SELECT phase FROM identity_redaction_requests WHERE user_id='${s.user}' ORDER BY sequence,phase`)).map(row => row.phase);
    const record = async (phases: string[], arrange: (s: Subject) => Promise<unknown> = async () => {}, age = '8 days') => { const s = await subject(); await db.exec(`DELETE FROM identity_verifications WHERE user_id='${s.user}'`);
      for (const phase of phases) await db.exec(`INSERT INTO identity_redaction_requests(provider,reference,sequence,phase,user_id,reason,nonce) VALUES('stripe','${s.redaction}',1,'${phase}','${s.user}',${phase === 'not_performed' ? "'http_404'" : 'NULL'},gen_random_uuid())`);
      await aged(s, age); await arrange(s); return s; };
    const answered = ['dispatched', 'accepted'], keep = (s: Subject) => db.exec(`INSERT INTO identity_copies_unconfirmed(provider,reference) VALUES('stripe','${s.redaction}')`);
    const goes = [await record(answered), await record(['dispatched'], keep), await record(['dispatched', 'not_performed'], keep)];
    const stays = [await record(answered, undefined, '6 days'), await record(['dispatched']), await record(['dispatched', 'not_performed']),
      await record(answered, s => db.exec(`INSERT INTO identity_verifications(user_id,provider,provider_session_id,status) VALUES('${s.user}','stripe','${s.redaction}','failed')`)),
      await record(answered, s => db.exec(`INSERT INTO identity_verifications(user_id,provider,provider_session_id,provider_verification_ref,status) VALUES('${s.user}','stripe','vs_${randomUUID()}','${s.redaction}','failed')`)),
      await record(answered, s => unguarded(`UPDATE user_deletion_requests SET status='failed' WHERE recovery_generation='${s.generation}'`))];
    const before = await Promise.all(stays.map(left)); assert.equal((await forget()).error, null);
    assert.deepEqual(await Promise.all(goes.map(left)), [[], [], []]); assert.deepEqual(await Promise.all(stays.map(left)), before);
  });

  it('copies of their memories go with the memories, and other people keep theirs without this person', async () => {
    const s = await subject(), other = await stranger(), third = await stranger(), [mine, theirs, told, event, policy] = Array.from({ length: 5 }, () => randomUUID());
    await db.exec(`INSERT INTO memories(id,owner_id,title,caption,visibility,state,starts_at) VALUES('${mine}','${s.user}','LEAVER TITLE','LEAVER CAPTION','public','published',now()),('${theirs}','${other}','KEPT TITLE','KEPT','public','published',now());
      INSERT INTO memory_tags(memory_id,tagged_user_id,status) VALUES('${theirs}','${s.user}','approved'),('${theirs}','${third}','approved'),('${mine}','${other}','approved')`);
    const built = async (id: ProjectionId, scope: ProjectionScope) => { const made = await rebuildProjection(db.client as never, id, scope, new Date()); assert.ok(made.ok, JSON.stringify(made)); return made.value.rows; };
    const own = { owner_id: s.user, viewer_id: s.user }, others = { owner_id: other, viewer_id: other };
    assert.match(JSON.stringify(await built('MemoryTimelineProjection', own)), /LEAVER TITLE/); await built('PublicMemoryProjection', { owner_id: s.user });
    assert.ok(JSON.stringify(await built('MemoryTimelineProjection', others)).includes(s.user)); await built('PeopleMemoryProjection', { ...others, person_id: s.user }); await built('PeopleMemoryProjection', { ...others, person_id: third });
    await built('ProfileHighlightProjection', { owner_id: other, viewer_id: s.user });
    const copies = async (where: string) => (await db.query<Row>(`SELECT count(*)::int AS n FROM memory_derivative_registry WHERE ${where}`))[0]!.n as number;
    await db.exec(`INSERT INTO memory_derivative_registry(owner_id,projection_id,scope_key,audience,destination,builder_version,source_version,payload_json,row_count) VALUES('${other}','Unforeseen','Unforeseen|owner:${other}|${event}','OWNER','x','1','1','[{"nested":{"who":"${s.user}"}}]',1);
      INSERT INTO memory_domain_events(event_id,memory_id,policy_owner_id,sequence,type,occurred_at) VALUES('${told}','${mine}',NULL,1,'memory.created',now()),('${event}','${theirs}',NULL,1,'memory.created',now()),('${policy}',NULL,'${s.user}',1,'resurfacing.policy_changed',now());
      INSERT INTO memory_event_outbox(event_id,memory_id,policy_owner_id,type) VALUES('${told}','${mine}',NULL,'memory.created'),('${event}','${theirs}',NULL,'memory.created'),('${policy}',NULL,'${s.user}','resurfacing.policy_changed')`);
    assert.ok(await copies(`owner_id='${s.user}'`) >= 2 && await copies(`memory_derivative_registry::text LIKE '%${s.user}%'`) >= 6);
    const answered = await alone(s); assert.equal(answered.ok, true, JSON.stringify(answered.steps.filter(step => !step.ok)));
    assert.deepEqual([await copies(`memory_derivative_registry::text LIKE '%${s.user}%'`), await copies(`payload_json::text LIKE '%LEAVER%'`)], [0, 0]);
    const kept = (await db.query<Row>(`SELECT payload_json FROM memory_derivative_registry WHERE owner_id='${other}' AND projection_id='MemoryTimelineProjection'`))[0]!.payload_json;
    assert.deepEqual([kept.length, kept[0].title, kept[0].people], [1, 'KEPT TITLE', [third]], 'the rest of their copy is untouched');
    assert.equal(await copies(`scope_key LIKE '%person:${third}'`), 1);
    assert.deepEqual((await db.query<Row>(`SELECT event_id FROM memory_event_outbox WHERE memory_id IN ('${mine}','${theirs}') OR policy_owner_id='${s.user}'`)).map(row => row.event_id), [event]);
    await assert.rejects(db.exec(`INSERT INTO memory_derivative_registry(owner_id,projection_id,scope_key,audience,destination,builder_version,source_version) VALUES('${s.user}','Late','Late|owner:${s.user}','OWNER','x','1','1')`), /foreign key/, 'nothing can make a new one');
  });

  it('every part of a postcard video that was never finished goes, and nothing beside it', async () => {
    const s = await subject(), post = randomUUID(), [ready, cut, whole] = [randomUUID(), randomUUID(), randomUUID()], folder = `post-media/${s.user}/${post}`, other = await stranger();
    const files = [`${folder}/${ready}.mp4`, ...['poster', 'feed', 'thumb'].map(copy => `${folder}/${ready}.mp4.${copy}.jpg`), ...[0, 1, 2].map(index => `post-media/${partPathFor(`${s.user}/${post}/${cut}.mov`, index)}`), `post-media/${partPathFor(`${s.user}/${post}/${whole}.mp4`, 0)}`, `${folder}/${whole}.mp4`];
    const strange = [`post-media/${other}/${post}/${cut}.mov`, `post-media/${partPathFor(`${other}/${post}/${cut}.mov`, 0)}`]; for (const file of [...files, ...strange]) providers.put(file);
    await unguarded(`INSERT INTO posts(id,author_id,content,visibility,status) VALUES('${post}','${s.user}','SYNTHETIC','private','active');
      INSERT INTO post_media(id,post_id,user_id,media_type,mime_type,storage_path,processing_status) VALUES('${ready}','${post}','${s.user}','video','video/mp4','${s.user}/${post}/${ready}.mp4','failed'),
        ('${cut}','${post}','${s.user}','video','video/quicktime','${s.user}/${post}/${cut}.mov','pending'),('${whole}','${post}','${s.user}','video','video/mp4','${s.user}/${post}/${whole}.mp4','pending')`);
    assert.equal((await alone(s)).ok, true);
    assert.deepEqual([providers.objectsUnder(s.user), providers.objectsUnder(other).length, (await receipt(s)).worker_version], [[], 2, DELETION_WORKER_VERSION]);
    // The same for a media record that no post names any more. Its own cleanup is the only one that can still find them.
    const lone = await subject(), path = `${lone.user}/${post}/${cut}.mp4`; for (const file of [path, `${path}.poster.jpg`, partPathFor(path, 0), partPathFor(path, 1)]) providers.put(`post-media/${file}`);
    await unguarded(`INSERT INTO media_assets(owner_user_id,uploader_user_id,storage_bucket,storage_path,media_type,mime_type,size_bytes,width,height,moderation_status,processing_status)
      VALUES('${lone.user}','${lone.user}','post-media','${path}','video','video/mp4',128,1,1,'approved','ready')`);
    assert.equal((await alone(lone)).ok, true); assert.deepEqual([providers.objectsUnder(lone.user), (await receipt(lone)).worker_version], [[], DELETION_WORKER_VERSION]);
  });

  it('a file that Storage passes over is counted as left, named for administrators, and gone with the next attempt', async () => {
    const s = await subject(); providers.fail('storage.remove', s.bulk[0]!, 'keep');
    const first = await failOnce(s, LATER_STEP);
    assert.ok(first.warnings.some(text => /storage objects in post-media may remain/.test(text)), JSON.stringify(first.warnings));
    assert.deepEqual([providers.objectsUnder(s.user), await unconfirmedFiles(s)], [[s.bulk[0]], [s.bulk[0]]], 'the answer was 200, and one name was missing in it');
    assert.equal(ok(await replay(s)), 1); await assertComplete(s, `${DELETION_WORKER_VERSION}+storage-unconfirmed`); assert.deepEqual(await unconfirmedFiles(s), []);
  });
  it('a name kept by an attempt that stopped before its mark was stored is tried again, and does not outlive a clean receipt', async () => {
    const s = await subject(); providers.fail('storage.remove', s.bulk[0]!, 'keep');
    // The second call writes the mark, just after the name. Its failure keeps the rows, so the next attempt starts without a mark.
    await failOnce(s, { ...fails('rpc/erase_media_events_for_actor'), nth: 2 });
    assert.deepEqual([(await receipt(s)).worker_version, await unconfirmedFiles(s), providers.objectsUnder(s.user).includes(s.bulk[0]!)], [DELETION_WORKER_VERSION, [s.bulk[0]], true]);
    assert.equal(ok(await replay(s)), 1); await assertComplete(s);
    assert.deepEqual([await unconfirmedFiles(s), providers.objectsUnder(s.user)], [[], []]);
  });
  it('a finished deletion with a mark stays in a list with its file names until an administrator closes it', async () => {
    const s = await subject(), clean = await subject(), stuck = s.bulk[0]!; for (let tries = 0; tries < 3; tries++) providers.fail('storage.remove', stuck, 'keep');
    const last = await alone(s); assert.equal(last.ok, true); assert.equal((await alone(clean)).ok, true); assert.ok(last.warnings.every(text => !text.includes('1700000000001')), 'the reply names no file');
    const listed = async (subject: Subject) => (await openReceipts(db.client, 199))!.receipts.find(row => row.id === subject.request);
    const [bucket, path] = [stuck.slice(0, stuck.indexOf('/')), stuck.slice(stuck.indexOf('/') + 1)], row = (await listed(s))!;
    assert.deepEqual([row.marks, row.fileCount, row.files, row.generation, await listed(clean)], [['storage-unconfirmed'], 1, [{ bucket, path }], s.generation, undefined]);
    assert.deepEqual([await receiptMarks(db.client, s.request), await receiptMarks(db.client, clean.request)], [['storage-unconfirmed'], []]);
    const found = await report(s); assert.deepEqual([found.nextAction, found.evidence.closed], ['check_and_close', false]); assert.ok(!JSON.stringify(found).includes('1700000000001'));
    const person = await stranger(), [banned, idle] = [await stranger(), await stranger()];
    await db.exec(`UPDATE profiles SET role='admin' WHERE id IN ('${banned}','${idle}'); UPDATE profiles SET account_status='deactivated' WHERE id='${idle}'; INSERT INTO user_account_states(user_id,state) VALUES('${banned}','banned')`);
    const close = (more: Partial<{ actorId: string; generation: string; reason: string; files: number }> = {}, id = s.request) => closeReceipt(db.client, id, { actorId: admin, generation: s.generation, reason: 'Looked in Storage', files: 1, ...more });
    for (const actorId of [person, banned, idle, randomUUID()]) assert.match(JSON.stringify(await close({ actorId })), /active administrator/);
    // Closing deletes the names, so every one of them has to be on the screen first.
    const late = `synthetic/${'x'.repeat(8)}`; await db.exec(`INSERT INTO account_deletion_files_unconfirmed SELECT '${s.request}','avatars','${late}'||lpad(n::text,4,'0') FROM generate_series(1,650) n`);
    const all = (await listed(s))!; assert.deepEqual([all.fileCount, all.files.length, new Set(all.files.map(file => `${file.bucket}/${file.path}`)).size], [651, 651, 651]);
    assert.match(JSON.stringify(await close({ files: 100 })), /More file names are kept than were shown/); assert.equal((await unconfirmedFiles(s)).length, 651, 'nothing was closed');
    await db.exec(`DELETE FROM account_deletion_files_unconfirmed WHERE deletion_request_id='${s.request}' AND bucket='avatars'`);
    assert.match(JSON.stringify(await close({ reason: '  ' })), /a reason/); for (const changed of [close({ generation: randomUUID() }), close({}, randomUUID())]) assert.match(JSON.stringify(await changed), /has changed/);
    const open = await subject(); assert.match(JSON.stringify(await close({ generation: open.generation }, open.request)), /not finished/);
    assert.deepEqual([(await listed(s))?.fileCount, await unconfirmedFiles(s)], [1, [stuck]], 'none of these closed it');
    assert.deepEqual((await Promise.all([close(), close(), close()])).map(answer => JSON.stringify(answer)).sort(), [false, true, true].map(alreadyClosed => JSON.stringify({ kind: 'closed', alreadyClosed })).sort());
    assert.deepEqual([await listed(s), await unconfirmedFiles(s), await receiptMarks(db.client, s.request)], [undefined, [], ['storage-unconfirmed']], 'the names are gone and the mark stays');
    const after = await report(s); assert.deepEqual([after.nextAction, after.evidence.closed, after.decisionNeeded], ['none', true, null]);
    assert.deepEqual((await db.query<Row>(`SELECT closed_by,reason FROM account_deletion_receipt_checks WHERE deletion_request_id='${s.request}'`)), [{ closed_by: admin, reason: 'Looked in Storage' }]);
  });

  // ── A payment, a dispute or a no-show that comes between the question and the write ──
  /** `back`: what the latest report says went back. `shared`: others owe a share of the same fare. One who is not named never answered. */
  type Fare = { claimed?: boolean; seen?: string; credit?: 'open' | 'posted' | 'no effect'; disputes?: string[]; back?: number; shared?: boolean | string[] };
  async function fare(user: string, { claimed = true, seen, credit, disputes = [], back = 0, shared = false }: Fare): Promise<string> {
    const id = randomUUID(), later = (index: number) => `now()+interval '${index} minutes'`;
    await unguarded(`INSERT INTO trail_fare_instructions(id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until,claimed_at) VALUES('${id}','${randomUUID()}','${randomUUID()}','${randomUUID()}','${randomUUID()}',0,'${user}','x','${id}','${id}','{}',0,${claimed ? 'now()' : 'NULL'});
      ${seen ? `INSERT INTO trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) VALUES('${id}',now(),${back},${seen === 'captured' ? 100 : 0},1,0,'${seen === 'captured' ? 'succeeded' : seen}');` : ''}
      ${credit ? `INSERT INTO trail_fare_credit_requests(instruction,credit,amount_minor,command_key,operation,no_effect_event) VALUES('${id}','${id}',50,'${id}','re_${id}',${credit === 'no effect' ? "'evt'" : 'NULL'});` : ''}
      ${credit === 'posted' ? `INSERT INTO trail_posted_fare_movements(instruction,processor,operation,kind,minor,currency,journal_key) VALUES('${id}','stripe','re_${id}','refund',50,'EUR','${`${id}${id}`.replaceAll('-', '')}');` : ''}
      ${disputes.map((state, index) => `INSERT INTO trail_fare_disputes(instruction,processor,dispute,provider_time,state_rank,state,amount_minor,currency) VALUES('${id}','stripe','dp_${id}',${later(index)},${index},'${state}',100,'EUR');`).join('\n')} SELECT 1`);
    if (shared) await unguarded(`UPDATE trail_fare_instructions SET capture_claimed_at=now(),material='{"amount_minor":100,"currency":"EUR"}' WHERE id='${id}';
      INSERT INTO trail_fare_bookings(issuer,booking,binding,quote_id,line_index,trip_id,invoice) SELECT issuer,booking,'[]',quote_id,line_index,trip_id,jsonb_build_object('shares','${JSON.stringify(Object.fromEntries([user, ...(shared === true ? [randomUUID()] : shared)].map(payer => [payer, 100])))}'::jsonb) FROM trail_fare_instructions WHERE id='${id}'`);
    return id;
  }
  /** Somebody else's share of the fare `of`. `paused`: they withdrew while the first share was being taken (4395). */
  async function share(of: string, user: string, { sent = true, paused = false, taken = false }: { sent?: boolean; paused?: boolean; taken?: boolean }): Promise<string> {
    const id = randomUUID();
    await unguarded(`INSERT INTO trail_fare_instructions(id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until,claimed_at,capture_claimed_at,withdrawal_requested_at)
      SELECT '${id}',request_id,trip_id,version_id,quote_id,line_index,'${user}',issuer,booking,'${id}',material,0,${sent ? 'now()' : 'NULL'},${taken ? 'now()' : 'NULL'},${paused ? 'now()' : 'NULL'} FROM trail_fare_instructions WHERE id='${of}';
      ${sent ? `INSERT INTO trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) VALUES('${id}',now(),0,${taken ? 100 : 0},1,${taken ? 0 : 100},'${taken ? 'succeeded' : 'requires_capture'}');` : ''} SELECT 1`);
    return id;
  }
  /** What the operators have: they end a share that was not taken, and close the case of one that was. `more`: what they are going to send back by hand. */
  const operator = async (act: 'cancel' | 'close', id: string, more: { by_hand?: number } = {}) => { const { data, error } = await db.client.rpc(`trail_fare_operator_${act}`, { operator: admin, instruction_id: id, case_ref: 'SYNTHETIC-45', ...(act === 'close' ? { seen: (await db.query<Row>(`SELECT trail_fare_case_seen('${id}') AS seen`))[0]!.seen } : {}), ...more }); assert.equal(error, null); return data as Row; };
  /** They sent money back by hand, or say that such an entry was wrong. `about`: for which credit. Nought: nothing was sent for that one. */
  const sentBack = async (id: string, amount: number, entry = randomUUID(), more: { about?: string; case_ref?: string } = {}) => { const { data, error } = await db.client.rpc('trail_fare_operator_return', { operator: admin, instruction_id: id, entry, case_ref: `SYNTHETIC-${entry}`, amount, ...more }); assert.equal(error, null); return data as Row; };
  /** The processor returned money that nobody asked for here. Nobody guesses what it was for: an operator says that it was this refund or credit (4395). */
  const wasFor = async (id: string, credit = id) => { const { data, error } = await db.client.rpc('trail_fare_operator_replaced', { operator: admin, instruction_id: id, entry: randomUUID(), case_ref: 'SYNTHETIC-45', refused: credit, instead: null }); assert.equal(error, null); return data as Row; };
  const corrected = async (entry: unknown) => { const { data, error } = await db.client.rpc('trail_fare_operator_correct', { operator: admin, entry, case_ref: 'SYNTHETIC-WRONG' }); assert.equal(error, null); return data as Row; };
  /** They say that a refund is no further money, because the carrier granted the same money once more as `instead`. */
  const replacedBy = async (id: string, refused: string, instead: string) => { const { data, error } = await db.client.rpc('trail_fare_operator_replaced', { operator: admin, instruction_id: id, entry: randomUUID(), case_ref: 'SYNTHETIC-SAME', refused, instead }); assert.equal(error, null); return data as Row; };
  const closeCases = async (user: string) => { for (const { id } of await db.query<Row>(`SELECT id FROM trail_fare_instructions WHERE payer='${user}' AND trail_fare_open_case(id)`)) assert.deepEqual(await operator('close', id as string), { closed: true }); };
  const paymentOpen = async (user: string) => (await db.client.rpc('account_trail_payment_open', { p_user: user })).data;
  it('a Trail payment is open until the provider has captured or cancelled it, refunded it and settled its dispute', async () => {
    const other = await stranger(); await fare(other, {});
    for (const [told, shape, open] of [['a permission that was never sent', { claimed: false }, false], ['sent, with no word back', {}, true], ['authorised only', { seen: 'requires_capture' }, true], ['captured', { seen: 'captured' }, false], ['cancelled', { seen: 'canceled' }, false],
      ['a refund under way', { seen: 'captured', credit: 'open' }, true], ['refunded', { seen: 'captured', credit: 'posted' }, false], ['a refund that had no effect', { seen: 'captured', credit: 'no effect' }, false],
      ['a dispute', { seen: 'captured', disputes: ['needs_response'] }, true], ['a dispute under review', { seen: 'captured', disputes: ['needs_response', 'under_review'] }, true], ['a dispute that was won', { seen: 'captured', disputes: ['needs_response', 'won'] }, false],
      ['a dispute that was lost', { seen: 'captured', disputes: ['under_review', 'lost'] }, false]] as Array<[string, Fare, boolean]>) {
      const user = await stranger(); assert.equal(await paymentOpen(user), false); await fare(user, shape); assert.equal(await paymentOpen(user), open, told);
    }
  });
  const needsOperator = async (user: string) => { const { data, error } = await db.client.rpc('account_trail_payment_needs_operator', { p_user: user }); assert.equal(error, null); return data; };
  const onOperatorsList = async (id: string) => (await db.query<Row>(operatorsPage(id)))[0]!.listed as boolean;
  const openCase = async (id: string) => (await db.query<Row>(`SELECT trail_fare_open_case('${id}') AS open`))[0].open as boolean;
  /** The money went back, as the processor reports it: a later report, with the whole amount. */
  const wentBack = (id: string, minor = 100, hours = 1) => unguarded(`INSERT INTO trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) VALUES('${id}',now()+interval '${hours} hours',${minor},100,1,0,'succeeded')`);
  it('T74 checks ten settled fares within five seconds per operator question and trigger', async (t) => {
    const user = await stranger();
    // Half of each went back and is booked. Without a refund 4395 answers before it works anything out, and nothing would be measured.
    for (let n = 0; n < 10; n++) await fare(user, { seen: 'captured', credit: 'posted', back: 50, shared: [] });
    const asked = await auth.connect();
    try {
      await asked.query('BEGIN');
      // Isolate the installed trigger function from unrelated erasure checks.
      // The worker and trigger-removal cases below cover the actual request table.
      await asked.query(`
        CREATE TEMP TABLE deletion_probe(user_id uuid, status text, execution_subject_id uuid) ON COMMIT DROP;
        INSERT INTO deletion_probe VALUES ('${user}', 'scheduled', NULL);
        CREATE TRIGGER check_claim BEFORE UPDATE OF status ON deletion_probe
          FOR EACH ROW EXECUTE FUNCTION public.refuse_deletion_while_operator_needed();
        CREATE TRIGGER check_dispatch BEFORE UPDATE OF execution_subject_id ON deletion_probe
          FOR EACH ROW EXECUTE FUNCTION public.refuse_deletion_while_operator_needed();
        SET LOCAL statement_timeout='5s';
      `);
      for (const jit of ['on', 'off']) {
        await asked.query('SET LOCAL jit = ' + jit);
        await asked.query('SAVEPOINT before_claim');
        const started = Date.now();
        const question = await asked.query('SELECT public.account_trail_payment_needs_operator($1) AS needed', [user]);
        assert.equal(question.rows[0].needed, false);
        const claim = Date.now();
        assert.equal((await asked.query("UPDATE deletion_probe SET status='executing'")).rowCount, 1);
        const dispatch = Date.now();
        assert.equal((await asked.query('UPDATE deletion_probe SET execution_subject_id=user_id')).rowCount, 1);
        t.diagnostic(`jit=${jit} operator=${claim-started}ms claim=${dispatch-claim}ms dispatch=${Date.now()-dispatch}ms`);
        await asked.query('ROLLBACK TO before_claim');
      }
      // Compiling the rules of 4395 can take longer than the question may, so 4411 turns that off for all that it asks, whatever the session says.
      await asked.query(`SET LOCAL jit = on; CREATE OR REPLACE FUNCTION public.trail_fare_open_case(instruction_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$ SELECT current_setting('jit') <> 'off' $$`);
      assert.deepEqual((await asked.query('SELECT public.account_trail_payment_needs_operator($1) AS compiled, public.trail_fare_open_case(NULL) AS otherwise', [user])).rows, [{ compiled: false, otherwise: true }]);
      assert.equal((await asked.query("UPDATE deletion_probe SET status='executing'")).rowCount, 1); assert.equal((await asked.query('UPDATE deletion_probe SET execution_subject_id=user_id')).rowCount, 1);
    } finally {
      try { await asked.query('ROLLBACK'); } finally { asked.release(); }
    }
  });
  it('a taken Trail payment needs an operator while the other share cannot follow, or while a granted refund did not arrive', async () => {
    const other = await stranger(); await fare(other, { seen: 'captured', shared: true });
    for (const [told, shape, needs] of [['a permission that was never sent', { claimed: false }, false], ['sent, with no word back', {}, false], ['authorised only', { seen: 'requires_capture' }, false], ['captured', { seen: 'captured' }, false], ['cancelled', { seen: 'canceled' }, false],
      ['captured, and nobody else can pay their share', { seen: 'captured', shared: true }, true], ['the same, with part of it back', { seen: 'captured', shared: true, credit: 'posted', back: 50 }, true], ['the same, with all of it back', { seen: 'captured', shared: true, back: 100 }, false],
      ['the same, lost in a dispute', { seen: 'captured', shared: true, disputes: ['under_review', 'lost'] }, false], ['not captured, and nobody else can pay their share', { seen: 'canceled', shared: true }, false],
      ['a refund under way', { seen: 'captured', credit: 'open' }, false], ['refunded in part, as granted', { seen: 'captured', credit: 'posted', back: 50 }, false], ['a refund that the processor refused', { seen: 'captured', credit: 'no effect' }, true],
      ['a refund that failed after it was reported', { seen: 'captured', credit: 'posted' }, true], ['a refund that was refused, and all of it back in the end', { seen: 'captured', credit: 'no effect', back: 100 }, false], ['a refund that was refused, and as much back in another way', { seen: 'captured', credit: 'no effect', back: 50 }, false]] as Array<[string, Fare, boolean]>) {
      // 4395 decides what an open case is, and may come to know more of them. Each of those holds as well.
      const user = await stranger(); assert.equal(await needsOperator(user), false); const id = await fare(user, shape), held = await needsOperator(user); assert.equal(held, needs || await openCase(id), told);
      if (shape.shared && needs) assert.equal(await openCase(id), true, told);
      // Whatever the operators see for this person stops the deletion, by the one question or the other.
      if (await onOperatorsList(id)) assert.ok(held || await paymentOpen(user), `${told}: on the operators' list, and holds nothing`);
      if (needs) { await wentBack(id); assert.equal(await needsOperator(user), false, `${told}: it ends once the money went back`); }
    }
  });
  it('a taken Trail payment that a newer fare of the same person waits for needs an operator', async () => {
    const user = await stranger(), taken = await fare(user, { seen: 'captured' }), waits = await fare(user, { claimed: false }), asked = await auth.connect();
    try {
      // Whether the newer one can still be paid depends on a whole trip. Only here, and only until the end of this transaction, it can.
      await asked.query('BEGIN'); await asked.query(`SET LOCAL session_replication_role=replica; UPDATE trail_fare_instructions SET activity='{"is":"synthetic","departs":null}' WHERE id IN ('${taken}','${waits}'); UPDATE trail_fare_instructions SET capture_claimed_at=now()-interval '1 hour' WHERE id='${taken}';
        CREATE OR REPLACE FUNCTION public.trail_fare_over(instruction_id uuid) RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$ SELECT false $$`);
      const answer = async () => (await asked.query(`SELECT account_trail_payment_needs_operator('${user}') AS needs, trail_fare_blocks_new('${taken}') AS blocks`)).rows[0];
      assert.deepEqual(await answer(), { needs: true, blocks: true });
      // An operator closes the case. The next fare that waits for the same money opens it again.
      await asked.query('SAVEPOINT closed'); assert.deepEqual((await asked.query(`SELECT trail_fare_operator_close('${admin}','${taken}','SYNTHETIC-45',trail_fare_case_seen('${taken}')) AS said`)).rows[0].said, { closed: true }); assert.deepEqual(await answer(), { needs: false, blocks: false });
      await asked.query(`INSERT INTO trail_fare_instructions(id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until,activity,created_at) SELECT gen_random_uuid(),gen_random_uuid(),trip_id,version_id,gen_random_uuid(),line_index,payer,issuer,'another',native_receipt,material,0,activity,clock_timestamp()+interval '1 minute' FROM trail_fare_instructions WHERE id='${waits}'`);
      assert.deepEqual(await answer(), { needs: true, blocks: true }); await asked.query('ROLLBACK TO SAVEPOINT closed');
      await asked.query(`UPDATE trail_fare_instructions SET withdrawn_at=now() WHERE id='${waits}'`); assert.deepEqual(await answer(), { needs: false, blocks: false });
    } finally { await asked.query('ROLLBACK'); asked.release(); }
  });
  it('a case that an operator closed holds nobody, and a fare that nobody can finish holds only those who paid for it', async () => {
    // Three share one fare. Two paid. The third withdrew while they did, so 4395 paused that until an operator decides.
    for (const sent of [true, false]) {
      const [ana, cam, ben, elsewhere] = [await stranger(), await stranger(), await stranger(), await stranger()], told = sent ? 'his share was sent' : 'his share was never sent';
      const first = await fare(ana, { seen: 'captured', shared: [cam, ben] }), second = await share(first, cam, { taken: true }), paused = await share(first, ben, { sent, paused: true }); await fare(elsewhere, { seen: 'captured' });
      const held = async () => { const asked: Array<[boolean, boolean]> = []; for (const user of [ana, cam, ben, elsewhere]) asked.push([await needsOperator(user), await paymentOpen(user)]); return asked; }, free = [false, false];
      // A share that was sent has no outcome, which is the question of 4403. One that was never sent took nothing from him.
      assert.deepEqual(await held(), [[true, false], [true, false], [false, sent], free], told);
      for (const id of [first, second]) assert.deepEqual([await operator('close', id), await onOperatorsList(id)], [{ error: 'conflict' }, true], 'what is paused cannot be closed'); assert.deepEqual(await held(), [[true, false], [true, false], [false, sent], free], told);
      assert.equal((await operator('cancel', paused)).instruction, paused); if (sent) await unguarded(`INSERT INTO trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) VALUES('${paused}',now()+interval '1 minute',0,0,2,0,'canceled')`);
      // He pays nothing, so both of the others still wait for somebody to decide. Each is a case of its own.
      assert.deepEqual(await held(), [[true, false], [true, false], free, free], told);
      assert.deepEqual([await operator('close', first), await openCase(first), await held()], [{ closed: true }, false, [free, [true, false], free, free]], told);
      assert.deepEqual([await operator('close', second), await held()], [{ closed: true }, [free, free, free, free]], told);
    }
  });
  it('closing a case cannot erase the payer while an accepted refund awaits its final event', async () => {
    const s = await subject();
    const id = await fare(s.user, { seen: 'captured', credit: 'open' });
    await unguarded(`UPDATE trail_fare_credit_requests SET asked_at=now()-interval '2 hours' WHERE instruction='${id}'`);
    assert.deepEqual([await openCase(id), await paymentOpen(s.user)], [true, true]);
    assert.deepEqual(await operator('close', id), { closed: true });
    // The money has not arrived yet, so closing ends neither hold, and the payment can still be found on the operators' list.
    const holds = async () => [await paymentOpen(s.user), await needsOperator(s.user)];
    assert.deepEqual([await openCase(id), await holds(), await onOperatorsList(id)], [false, [true, true], true]);
    const before = await snapshot(s);
    const outcomes = await replay(s);
    assert.ok(outcomes.length > 0);
    for (const outcome of outcomes) {
      assert.deepEqual(outcome.steps, [{ step: 'authorize_permanent_deletion', ok: false, error: 'erasure_held:trail_payment,trail_payment_operator' }]);
    }
    assert.deepEqual(await snapshot(s), before);
    // Once the refund is booked 4403 lets go. 4411 does not before the processor reports as much as returned.
    await unguarded(`INSERT INTO trail_posted_fare_movements(instruction,processor,operation,kind,minor,currency,journal_key)
      VALUES('${id}','stripe','re_${id}','refund',50,'EUR','${(id + id).replaceAll('-', '')}')`);
    assert.deepEqual(await holds(), [false, true]);
    await wentBack(id, 49);
    assert.deepEqual(await holds(), [false, true]);
    await wentBack(id, 50, 2);
    assert.deepEqual(await holds(), [false, false]);
    assert.equal((await alone(s)).ok, true);
    await assertComplete(s);
  });
  it('a refund that never arrived holds on after an operator closed the case, until the money is back', async () => {
    for (const [told, shape] of [['refused, and nobody else can pay', { credit: 'no effect', shared: true }], ['failed after it was reported, and nobody else can pay', { credit: 'posted', shared: true }], ['refused', { credit: 'no effect' }], ['failed after it was reported', { credit: 'posted' }]] as Array<[string, Fare]>) {
      const user = await stranger(), id = await fare(user, { seen: 'captured', ...shape }), other = await stranger(); assert.deepEqual([await needsOperator(user), await needsOperator(other)], [true, false], told);
      await closeCases(user); assert.deepEqual([await openCase(id), await needsOperator(user)], [false, true], `${told}: closed`);
      // Less than was granted is not enough. As much is, in whatever way it went back. If that fails as well, it holds again.
      await wentBack(id, 49); assert.equal(await needsOperator(user), true, `${told}: part of it`);
      await wentBack(id, 50, 2); await closeCases(user);
      if (shape.credit === 'no effect') { assert.equal(await needsOperator(user), true, `${told}: as much as was granted, and nobody said yet what it was for`); assert.equal((await wasFor(id)).owed, 0); }
      assert.equal(await needsOperator(user), false, `${told}: as much as was granted`);
      await wentBack(id, 0, 3); await closeCases(user); assert.equal(await needsOperator(user), true, `${told}: failed later`);
      await wentBack(id, 100, 4); assert.equal(await needsOperator(user), false, `${told}: all of it`);
    }
    // Never answered, and an operator closed the case: a later 4395 ends the request with the case. 4403 lets go then, and this hold stays, because nothing says that the money arrived.
    const silent = await stranger(), lost = await fare(silent, { seen: 'captured', credit: 'open' }), sql = (event: string) => unguarded(`UPDATE trail_fare_credit_requests SET no_effect_event=${event} WHERE instruction='${lost}'`);
    assert.equal(await paymentOpen(silent), true, 'no answer yet'); await sql(`'closed:SYNTHETIC-45'`); await closeCases(silent);
    assert.deepEqual([await openCase(lost), await paymentOpen(silent), await needsOperator(silent)], [false, false, true], 'closed without an answer');
    await wentBack(lost, 50); assert.equal(await needsOperator(silent), false, 'settled in another way, as the processor reports it');
    // Refused, and granted once more under a new number. Nothing on record says that the second stands for the first, so both have to arrive.
    const user = await stranger(), id = await fare(user, { seen: 'captured', credit: 'no effect' }), next = randomUUID();
    await unguarded(`INSERT INTO trail_fare_credit_requests(instruction,credit,amount_minor,command_key,operation) VALUES('${id}','${next}',50,'${next}','re_${next}')`); assert.deepEqual([await needsOperator(user), await paymentOpen(user)], [true, true], 'under way');
    await unguarded(`INSERT INTO trail_posted_fare_movements(instruction,processor,operation,kind,minor,currency,journal_key) VALUES('${id}','stripe','re_${next}','refund',50,'EUR','${`${next}${next}`.replaceAll('-', '')}')`); await wentBack(id, 50); await closeCases(user);
    assert.deepEqual([await needsOperator(user), await paymentOpen(user)], [true, false], 'the second one arrived'); await wentBack(id, 100, 2); assert.equal(await needsOperator(user), false, 'all of it');
  });
  for (const [told, shape] of [['refused, and nobody else can pay', { credit: 'no effect', shared: true }], ['refused', { credit: 'no effect' }], ['failed after it was reported', { credit: 'posted' }]] as Array<[string, Fare]>) {
    it(`Manual refund ends the deletion hold and correcting it restores the hold — ${told}`, async () => {
      const user = await stranger(), id = await fare(user, { seen: 'captured', ...shape }), other = await stranger(), theirs = await fare(other, { seen: 'captured', credit: 'no effect' });
      // Taken payments: held by 4411 and on the operators' list are the same thing, so whoever is held can be found there.
      const stands = async (needs: boolean, open: boolean, when: string) => assert.deepEqual([await needsOperator(user), await onOperatorsList(id), await paymentOpen(user), await openCase(id), await needsOperator(other), await onOperatorsList(theirs)], [needs, needs, false, open, true, true], `${told}: ${when}`);
      await stands(true, true, 'before'); await closeCases(user);
      await stands(true, false, 'closing is no record');
      assert.deepEqual(await sentBack(id, 101), { error: 'too_much' }); await stands(true, false, 'more than was taken is not recorded');
      const first = await sentBack(id, 20); assert.equal(first.owed, 30); await stands(true, false, 'a part');
      const second = await sentBack(id, 30); assert.equal(second.owed, 0); await stands(false, false, 'all of it');
      assert.deepEqual(await corrected(second.entry), { corrected: true, owed: 30 }); await closeCases(user); await stands(true, false, 'the entry was wrong');
      // The rest by hand once more, and by the processor: either ends it.
      const third = await sentBack(id, 30); await stands(false, false, 'recorded again'); await corrected(third.entry); await closeCases(user); await stands(true, false, 'wrong again');
      await wentBack(id, 30); if (shape.credit === 'no effect') { await stands(true, true, 'the processor reports as much as the rest, and somebody has to say that it was this money'); assert.equal((await wasFor(id)).owed, 0); await closeCases(user); }
      await stands(false, false, 'the processor reports the rest');
      const rows = await db.query<Row>(`SELECT amount_minor::int AS amount, corrected_at IS NOT NULL AS corrected FROM trail_fare_outside_returns WHERE instruction='${id}' AND answer='sent' ORDER BY recorded_at`);
      assert.deepEqual(rows, [{ amount: 20, corrected: false }, { amount: 30, corrected: true }, { amount: 30, corrected: true }], `${told}: every entry stays`);
    });
  }
  it('money that the processor returned after all, on top of what was sent back by hand, holds until an operator has looked at it', async () => {
    const user = await stranger(), id = await fare(user, { seen: 'captured', credit: 'no effect' }); await sentBack(id, 50); assert.deepEqual([await needsOperator(user), await openCase(id)], [false, false]);
    await unguarded(`UPDATE trail_fare_credit_requests SET no_effect_event=NULL WHERE instruction='${id}'; INSERT INTO trail_posted_fare_movements(instruction,processor,operation,kind,minor,currency,journal_key) VALUES('${id}','stripe','re_${id}','refund',50,'EUR','${`${id}${id}`.replaceAll('-', '')}')`); await wentBack(id, 50);
    assert.deepEqual([await openCase(id), await needsOperator(user), await onOperatorsList(id)], [true, true, true], 'it went back twice'); await closeCases(user); assert.deepEqual([await needsOperator(user), await onOperatorsList(id)], [false, false], 'an operator closed it');
  });
  it('a later credit of the carrier that waits for what an operator knows holds the payer until they said that it went back by hand', async () => {
    const user = await stranger(), id = await fare(user, { seen: 'captured' }), stands = async (needs: boolean, when: string) => assert.deepEqual([await needsOperator(user), await onOperatorsList(id)], [needs, needs], when); await stands(false, 'nothing has to go back');
    await unguarded(`UPDATE trail_fare_instructions SET held_credits=jsonb_build_object('synthetic',jsonb_build_object('amount_minor',30,'at',clock_timestamp())) WHERE id='${id}'`); await stands(true, 'the credit waits');
    await closeCases(user); await stands(true, 'closing says nothing about the money'); assert.deepEqual(await sentBack(id, 30), { error: 'which_credit' }, 'what a later credit is for has to be said'); const entry = await sentBack(id, 30, randomUUID(), { about: 'synthetic' }); assert.equal(entry.owed, 0); await stands(false, 'it went back by hand');
    await corrected(entry.entry); await stands(true, 'the entry was wrong');
    await wentBack(id, 29); await stands(true, 'one unit is still owed');
    await wentBack(id, 30, 2); await stands(true, 'the processor reports it, and nobody said yet that it was this money'); assert.equal((await wasFor(id, 'synthetic')).owed, 0); await stands(false, 'it was');
  });
  /** The carrier credited this after an operator had closed the case, so 4395 holds it until they say what it is. */
  const creditedLater = async (id: string, credit: string, minor: number) => { await unguarded(`UPDATE trail_fare_instructions SET held_credits=held_credits||jsonb_build_object('${credit}',jsonb_build_object('amount_minor',${minor},'at',clock_timestamp())) WHERE id='${id}'`); };
  /** The payer asks for a credit, and the processor books it. The report about the money comes on its own. */
  const booked = async (id: string, credit: string, minor: number) => { await unguarded(`INSERT INTO trail_fare_credit_requests(instruction,credit,amount_minor,command_key,operation) VALUES('${id}','${credit}',${minor},'${credit}','re_${credit}');
    INSERT INTO trail_posted_fare_movements(instruction,processor,operation,kind,minor,currency,journal_key) VALUES('${id}','stripe','re_${credit}','refund',${minor},'EUR','${`${credit}${credit}`.replaceAll('-', '')}')`); };
  /** Held by 4411, and on the list on which an operator can end that. For a taken payment these are the same thing. */
  const waits = (user: string, id: string) => async (expected: boolean, when: string) => assert.deepEqual([await needsOperator(user), await onOperatorsList(id), await paymentOpen(user)], [expected, expected, false], when);
  it('a refused refund still holds after its case was closed and nothing was sent by hand for the credit that came later, until the money went back', async () => {
    const user = await stranger(), id = await fare(user, { seen: 'captured', credit: 'no effect' }), later = randomUUID(), stands = waits(user, id);
    await closeCases(user); await stands(true, 'refused, and closed'); await creditedLater(id, later, 50); await stands(true, 'the same money once more');
    const nothing = await sentBack(id, 0, randomUUID(), { about: later }); assert.equal(nothing.error, undefined); assert.ok(Number(nothing.owed) >= 50, JSON.stringify(nothing)); await stands(true, 'nothing went back by hand, as they truly say'); await closeCases(user); await stands(true, 'closed again');
    await booked(id, later, 50); await stands(true, 'booked, and not reported'); await wentBack(id, 50); await closeCases(user);
    // Nothing on record says that both are the same money, so the first is still owed. An operator can say so. If that was wrong, it is owed again.
    await stands(true, 'the later one arrived'); const same = await replacedBy(id, id, later); assert.equal(same.owed, 0); await stands(false, 'it was the same money');
    assert.deepEqual(await corrected(same.entry), { corrected: true, owed: 50 }); await stands(true, 'it was not the same money'); await wentBack(id, 100, 2); await stands(false, 'both went back');
  });
  it('a credit that waits for an operator holds until its money went back, also when nothing was sent by hand for it', async () => {
    for (const [told, ends] of [['the payer takes it', async (id: string, credit: string) => { await booked(id, credit, 30); await wentBack(id, 30); }], ['an operator sends it by hand', async (id: string, credit: string) => { assert.equal((await sentBack(id, 30, randomUUID(), { about: credit })).owed, 0); }]] as const) {
      const user = await stranger(), id = await fare(user, { seen: 'captured' }), credit = randomUUID(), stands = waits(user, id); await stands(false, 'nothing has to go back');
      await creditedLater(id, credit, 30); await stands(true, `${told}: it waits`); assert.equal((await sentBack(id, 0, randomUUID(), { about: credit })).owed, 30); await stands(true, `${told}: nothing was sent, so it is still to come`);
      await ends(id, credit); await stands(false, told);
    }
  });
  it('a refund that stands for a refused one frees nobody before it arrived itself, and two cannot stand for each other', async () => {
    const user = await stranger(), id = await fare(user, { seen: 'captured', credit: 'no effect' }), second = randomUUID(), third = randomUUID(), stands = waits(user, id);
    await unguarded(`INSERT INTO trail_fare_credit_requests(instruction,credit,amount_minor,command_key,operation,no_effect_event) VALUES('${id}','${second}',50,'${second}','re_${second}','evt')`);
    assert.equal((await replacedBy(id, id, second)).owed, 50); await stands(true, 'the second one was refused as well');
    assert.deepEqual(await replacedBy(id, second, id), { error: 'conflict' }); await closeCases(user); await stands(true, 'not in a ring');
    await unguarded(`INSERT INTO trail_fare_credit_requests(instruction,credit,amount_minor,command_key,operation) VALUES('${id}','${third}',49,'${third}','re_${third}')`);
    assert.deepEqual(await replacedBy(id, second, third), { error: 'smaller' }, 'an operator has to say that the smaller amount is the right one'); assert.equal(await needsOperator(user), true, 'less money does not stand for more');
    // The first 49 that the processor reports are the ones that are on their way.
    await wentBack(id, 98); assert.equal(await needsOperator(user), true, 'one unit is still owed'); await wentBack(id, 99, 2); assert.equal(await needsOperator(user), true, 'as much went back, and nobody said yet what it was for'); assert.equal((await wasFor(id, second)).owed, 0); assert.equal(await needsOperator(user), false, 'it was this money');
  });
  it('what an operator promised to send when they closed the case holds until it is on record, or until they take that back', async () => {
    for (const recorded of [true, false]) {
      const user = await stranger(), id = await fare(user, { seen: 'captured', shared: true }), stands = waits(user, id); await stands(true, 'nobody else can pay');
      assert.deepEqual(await operator('close', id, { by_hand: 100 }), { closed: true }); assert.equal(await openCase(id), false); await stands(true, 'promised');
      if (recorded) { assert.equal((await sentBack(id, 40, randomUUID(), { case_ref: 'SYNTHETIC-45' })).owed, 60); await stands(true, 'a part'); assert.equal((await sentBack(id, 60, randomUUID(), { case_ref: 'SYNTHETIC-45/2' })).error, 'other_case'); await stands(true, 'another case has to ask first'); await wentBack(id, 60); await stands(true, 'the rest went back in another way, and whoever promised it has to see that they do not send it'); await closeCases(user); } else assert.deepEqual(await operator('close', id, { by_hand: 0 }), { closed: true });
      await stands(false, recorded ? 'all of it is back' : 'they send nothing');
    }
  });
  it('money that the payer\'s bank takes back after an operator recorded some holds again until somebody has looked at it', async () => {
    const user = await stranger(), id = await fare(user, { seen: 'captured', credit: 'no effect' }), stands = waits(user, id);
    const dispute = (name: string, state: string, rank: 0 | 1 | 2) => unguarded(`INSERT INTO trail_fare_disputes(instruction,processor,dispute,provider_time,state_rank,state,amount_minor,currency) VALUES('${id}','stripe','${name}_${id}',now()+interval '${rank} minutes',${rank},'${state}',100,'EUR')`);
    await stands(true, 'refused'); await dispute('dp', 'needs_response', 0); assert.equal(await paymentOpen(user), true, 'the bank has not decided');
    // The bank may take the same money, so nothing is recorded or closed until it has.
    assert.deepEqual([await sentBack(id, 50), await operator('close', id)], [{ error: 'dispute_open' }, { error: 'dispute_open' }]); await dispute('dp', 'won', 2); await sentBack(id, 50); await stands(false, 'the bank left it, and the money went back by hand');
    await dispute('dq', 'lost', 2); await stands(true, 'more went back than was taken'); await closeCases(user); await stands(false, 'an operator closed it');
  });
  it('money that the processor returned by itself frees nobody before an operator said that it was this money, and holds again if that was wrong', async () => {
    const user = await stranger(), id = await fare(user, { seen: 'captured', credit: 'no effect' }), stands = waits(user, id); await stands(true, 'refused');
    await wentBack(id, 20); await stands(true, 'a part came back by itself'); assert.equal((await wasFor(id)).owed, 30); await stands(true, 'it covers no more than there is of it');
    await wentBack(id, 50, 2); await stands(true, 'the rest as well'); const same = await wasFor(id); assert.equal(same.owed, 0); await closeCases(user); await stands(false, 'all of it was this money');
    assert.deepEqual(await corrected(same.entry), { corrected: true, owed: 30 }); await stands(true, 'the last of it was not');
  });
  // Money that went back for something else frees nobody from a later credit. Each of these once made what is owed fall to nought (T37, T38 and T42 of the review of 4395).
  const laterCredit = async () => { const user = await stranger(), id = await fare(user, { seen: 'captured', shared: true }); return { user, id, credit: randomUUID(), stands: waits(user, id) }; };
  it('a later credit that the processor refuses still holds, although as much was sent by hand for something else before', async () => {
    const { user, id, credit, stands } = await laterCredit(); await closeCases(user); assert.equal((await sentBack(id, 50)).owed, 0); await stands(false, 'nothing has to go back'); await creditedLater(id, credit, 50);
    assert.equal((await sentBack(id, 0, randomUUID(), { about: credit })).owed, 50); await stands(true, 'the payer can take it');
    await unguarded(`INSERT INTO trail_fare_credit_requests(instruction,credit,amount_minor,command_key,operation,no_effect_event) VALUES('${id}','${credit}',50,'${credit}','re_${credit}','evt')`);
    await stands(true, 'the processor refused it'); await closeCases(user); await stands(true, 'refused, and closed'); assert.equal((await sentBack(id, 50, randomUUID(), { about: credit })).owed, 0); await stands(false, 'sent by hand');
  });
  it('an amount that an operator records without saying what for does not take a later credit from the payer, and it goes on holding', async () => {
    const { user, id, credit, stands } = await laterCredit(), own = { case_ref: 'SYNTHETIC-45' }; assert.deepEqual(await operator('close', id, { by_hand: 30 }), { closed: true }); await creditedLater(id, credit, 20);
    assert.deepEqual(await sentBack(id, 0, randomUUID(), { about: credit }), { error: 'other_case', case: own.case_ref }); await stands(true, 'only the case that promised the 30 can say whether the 20 are a part of them');
    assert.equal((await sentBack(id, 0, randomUUID(), { ...own, about: credit })).error, undefined); const unnamed = await sentBack(id, 30, randomUUID(), own); await stands(true, 'nobody said what the 30 are for'); assert.deepEqual(unnamed, { error: 'which_credit' });
    assert.equal((await sentBack(id, 30, randomUUID(), { ...own, about: '' })).owed, 20); await closeCases(user); await stands(true, 'they were for something else, and the payer can still take the credit');
    await booked(id, credit, 20); await wentBack(id, 20); await closeCases(user); await stands(false, 'the payer took it');
  });
  it('a part that was sent for a later credit leaves the rest owed, although more than the credit went back in all', async () => {
    const { user, id, credit, stands } = await laterCredit(); await closeCases(user); await sentBack(id, 50); await creditedLater(id, credit, 50);
    const part = await sentBack(id, 10, randomUUID(), { about: credit }); await closeCases(user); await stands(true, 'a part of it'); assert.equal(part.owed, 40);
    assert.equal((await sentBack(id, 40, randomUUID(), { about: credit })).owed, 0); await stands(false, 'the rest');
  });
  /** The payer reads what the carrier credited, and asks for it: the real answer of 4285 and 4395 to a credit, not a row that a test wrote.
   *  Their screen only reads. It offers nothing that is held or does not fit, so nobody ever asks for that: reading alone has to put it on record. */
  const carrierCredits = async (user: string, id: string, minor: number) => {
    await unguarded(`UPDATE trail_fare_instructions SET capture_claimed_at=coalesce(capture_claimed_at,now()),material='{"amount_minor":100,"currency":"EUR","locator":{},"settlement":{"processor":"fake","chargeModel":"platform"}}' WHERE id='${id}'`);
    const { trip_id, request_id } = (await db.query<Row>(`SELECT trip_id,request_id FROM trail_fare_instructions WHERE id='${id}'`))[0]!, credit = randomUUID();
    const p = { instruction: id, payer: user, issuer: 'x', booking: id, native_receipt: id, locator: {}, currency: 'EUR', amount_minor: minor, credit, command_key: `trail-fare-credit:${credit.replaceAll('-', '').repeat(2)}` };
    const ask = async (more: Row = {}) => { const { data, error } = await db.client.rpc('trail_fare_credit', { actor: user, target: trip_id, request_id, p: { ...p, ...more } }); assert.equal(error, null); return data as Row | null; };
    return { credit, read: () => ask({ mode: 'read' }), take: () => ask() };
  };
  const owed = async (id: string) => Number((await db.query<Row>(`SELECT trail_fare_return_owed('${id}') AS owed`))[0]!.owed);
  // The first credit after money went back directly at the processor: no case, no entry, no request.
  for (const same of [true, false]) it(`a first credit after money that went back directly at the processor holds until an operator said ${same ? 'that it was this money' : 'that it was something else'}`, async () => {
    const user = await stranger(), id = await fare(user, { seen: 'captured' }), stands = waits(user, id); await wentBack(id, 50); await stands(false, 'the carrier has credited nothing yet');
    const first = await carrierCredits(user, id, 50);
    assert.deepEqual(await first.read(), { state: 'held' }, 'it may be the same money'); await stands(true, 'the payer only looked, and nobody said what the 50 were'); assert.equal(await owed(id), 50);
    assert.deepEqual(await first.take(), { state: 'held' }, 'nobody can take it yet'); await closeCases(user); await stands(true, 'closed, and still nobody said it');
    if (same) {
      const answer = await wasFor(id, first.credit); assert.equal(answer.owed, 0); await closeCases(user); await stands(false, 'it was this money'); assert.notEqual((await first.take())?.reserved, true, 'and it does not go back twice');
      assert.deepEqual(await corrected(answer.entry), { corrected: true, owed: 50 }); await stands(true, 'the answer was wrong'); return;
    }
    assert.equal((await sentBack(id, 0, randomUUID(), { about: first.credit })).owed, 50); await stands(true, 'it is still to come'); assert.deepEqual(await first.read(), { state: 'available' });
    assert.equal((await first.take())?.reserved, true); assert.equal(await paymentOpen(user), true, 'on its way');
  });
  // A credit that is larger than what is left of the payment was stored nowhere, so nobody was held and nobody was asked.
  it('a credit that does not fit beside money that went back directly holds, and what is left of it is owed', async () => {
    const user = await stranger(), id = await fare(user, { seen: 'captured' }), stands = waits(user, id); await wentBack(id, 30); await stands(false, 'the carrier has credited nothing yet');
    const all = await carrierCredits(user, id, 100); assert.notEqual((await all.read())?.state, 'available', 'more than is left'); await stands(true, 'the carrier returned all of it, and 70 did not go back'); assert.equal(await owed(id), 70);
    assert.notEqual((await all.take())?.reserved, true, 'nobody can take more than is left'); await closeCases(user); await stands(true, 'closed, and nothing was sent');
    assert.equal((await wasFor(id, all.credit)).owed, 70); await stands(true, 'the 30 were a part of it');
    await wentBack(id, 99, 2); await stands(true, 'one unit is still owed');
    await wentBack(id, 100, 3); await stands(false, 'everything that was taken is back');
  });
  it('a second credit that does not fit beside a refund that arrived holds, and no more than what is left is owed', async () => {
    const user = await stranger(), id = await fare(user, { seen: 'captured' }), stands = waits(user, id); await booked(id, randomUUID(), 40); await wentBack(id, 40); await stands(false, 'the first credit arrived');
    const second = await carrierCredits(user, id, 80); assert.notEqual((await second.read())?.state, 'available', 'more than is left'); await stands(true, '60 are left, and none of them went back'); assert.equal(await owed(id), 60);
    assert.notEqual((await second.take())?.reserved, true, 'nobody can take more than is left'); await closeCases(user); await stands(true, 'closed, and nothing was sent'); await wentBack(id, 100, 2); await closeCases(user); await stands(false, 'everything that was taken is back');
  });
  // Only the newest credit is offered. One that the payer saw before and did not take was stored nowhere, so nobody was held and nobody was asked.
  it('a credit that the payer saw and did not take holds once the carrier stated a newer one, also after that one was taken', async () => {
    const user = await stranger(), id = await fare(user, { seen: 'captured' }), holds = async (when: string) => { assert.deepEqual([await needsOperator(user), await onOperatorsList(id)], [true, true], when); assert.ok(await owed(id) >= 30, when); };
    const first = await carrierCredits(user, id, 30); assert.deepEqual(await first.read(), { state: 'available' }, 'it fits, and nobody has to be asked');
    const second = await carrierCredits(user, id, 20); assert.deepEqual(await second.read(), { state: 'held' }); await holds('the payer is not offered the 30 any more');
    for (const { credit } of [first, second]) assert.equal((await sentBack(id, 0, randomUUID(), { about: credit })).error, undefined); await holds('money of its own, both of them');
    assert.equal((await second.take())?.reserved, true, 'now the payer can take the 20'); await unguarded(`UPDATE trail_fare_credit_requests SET operation='re_${second.credit}' WHERE instruction='${id}' AND credit='${second.credit}';
      INSERT INTO trail_posted_fare_movements(instruction,processor,operation,kind,minor,currency,journal_key) VALUES('${id}','stripe','re_${second.credit}','refund',20,'EUR','${second.credit.replaceAll('-', '').repeat(2)}')`); await wentBack(id, 20);
    await holds('the 20 do not settle the 30'); assert.equal(await owed(id), 30);
    assert.equal((await sentBack(id, 30, randomUUID(), { about: first.credit })).owed, 0); await closeCases(user); await waits(user, id)(false, 'both went back');
  });
  // The owner decided on 23 December 2026 that a credit goes back although the payer never asks for it. So it is owed as soon as it is on record, and the account waits for the money.
  // Whether an operator sees it as well is not asked here: nobody has to do anything for one that goes back by itself.
  it('a credit that the payer saw and never asked for holds until the money went back', async () => {
    const user = await stranger(), id = await fare(user, { seen: 'captured' }), held = async () => [await needsOperator(user) || await paymentOpen(user), await owed(id)];
    assert.deepEqual(await held(), [false, 0], 'nothing was credited'); const only = await carrierCredits(user, id, 30); assert.deepEqual(await only.read(), { state: 'available' }); assert.deepEqual(await held(), [true, 30], 'credited, and nobody asked for it');
    assert.equal(await openCase(id), false, 'there is no case that an operator could close'); assert.deepEqual(await only.read(), { state: 'available' }, 'that it holds is no question, and the payer can still take it');
    assert.equal((await only.take())?.reserved, true); assert.equal((await held())[0], true, 'it is on its way');
    assert.equal((await db.query<Row>(`SELECT count(*)::int AS n FROM trail_fare_credit_requests WHERE instruction='${id}' AND credit='${only.credit}' AND amount_minor=30 AND no_effect_event IS NULL`))[0]!.n, 1);
    await unguarded(`UPDATE trail_fare_credit_requests SET operation='re_${only.credit}' WHERE instruction='${id}' AND credit='${only.credit}';
      INSERT INTO trail_posted_fare_movements(instruction,processor,operation,kind,minor,currency,journal_key) VALUES('${id}','stripe','re_${only.credit}','refund',30,'EUR','${only.credit.replaceAll('-', '').repeat(2)}')`); await wentBack(id, 30);
    assert.deepEqual(await held(), [false, 0], 'it went back');
  });
  // After a lost dispute nobody reads or offers a credit of that fare again. So one that the payer saw before is no longer theirs to take, and somebody has to say whether the bank's money was a part of it.
  it('a credit that the payer saw holds once a lost dispute keeps them from taking it', async () => {
    const user = await stranger(), id = await fare(user, { seen: 'captured' }), stands = waits(user, id), credit = await carrierCredits(user, id, 30); assert.deepEqual(await credit.read(), { state: 'available' });
    const decided = (name: string, state: 'won' | 'lost') => unguarded(`INSERT INTO trail_fare_disputes(instruction,processor,dispute,provider_time,state_rank,state,amount_minor,currency) VALUES('${id}','stripe','${name}_${id}',now(),2,'${state}',20,'EUR')`);
    await decided('dp', 'won'); assert.deepEqual(await credit.read(), { state: 'available' }, 'the bank left the money, and the payer can still take it');
    await decided('dq', 'lost'); await stands(true, 'the bank took 20, and nobody said whether they are a part of the 30'); assert.equal(await owed(id), 30); await closeCases(user); await stands(true, 'closed, and still nobody said it');
    assert.equal((await sentBack(id, 0, randomUUID(), { about: credit.credit })).owed, 30, 'they are not'); await stands(true, 'the payer cannot take it, so it goes back by hand');
    assert.equal((await sentBack(id, 30, randomUUID(), { about: credit.credit })).owed, 0); await closeCases(user); await stands(false, 'it was sent');
  });
  // The same credit against a whole deletion: before the claim, in the moments in which only the database can stop it, and after a lost dispute.
  const heldBy = (hold: string, step = 'authorize_permanent_deletion') => ({ step, ok: false, error: `erasure_held:${hold}` });
  /** Two workers are refused before the claim, nothing changes, and the account can still be recovered. */
  const refusedWhole = async (s: Subject, before: Awaited<ReturnType<typeof snapshot>>, hold: string, when: string) => {
    const outcomes = await replay(s), found = await report(s), now = await snapshot(s);
    for (const outcome of outcomes) { assert.deepEqual([outcome.ok, outcome.steps], [false, [heldBy(hold)]], when); assert.match(erasureHoldRefusal(outcome)!, /This attempt erased nothing/, when); }
    assert.deepEqual(now, before, `${when}: nothing was claimed or erased`);
    assert.deepEqual([found.phase, found.recoveryOpen, found.nextAction, hold.split(',').every(each => (found.reasons as readonly string[]).includes(`held_${each}`))], ['pending', true, 'resolve_hold_then_review', true], when);
    return outcomes[0]!;
  };
  const creditRow = async (id: string, credit: string) => (await db.query<Row>(`SELECT (SELECT held_credits->'${credit}' FROM trail_fare_instructions WHERE id='${id}') AS seen, (SELECT count(*)::int FROM trail_fare_credit_requests WHERE instruction='${id}' AND credit='${credit}') AS asked`))[0]!;
  const acceptedBy = (id: string, credit: string) => unguarded(`UPDATE trail_fare_credit_requests SET operation='re_${credit}' WHERE instruction='${id}' AND credit='${credit}'`);
  const bookedAs = (id: string, credit: string, minor: number) => unguarded(`INSERT INTO trail_posted_fare_movements(instruction,processor,operation,kind,minor,currency,journal_key) VALUES('${id}','stripe','re_${credit}','refund',${minor},'EUR','${credit.replaceAll('-', '').repeat(2)}')`);
  /** The payer takes it, and it goes all the way back. `total`: what the processor reports as returned by then. */
  const goesBack = async (id: string, only: Awaited<ReturnType<typeof carrierCredits>>, minor: number, total = minor, hours = 1) => {
    assert.equal((await only.take())?.reserved, true, 'the payer can still take it'); await acceptedBy(id, only.credit); await bookedAs(id, only.credit, minor); await wentBack(id, total, hours);
  };
  /** What the database itself says to a worker that never asked. Nothing stays of it. */
  const straight = async (sql: string) => { const asked = await auth.connect(); try { await asked.query('BEGIN'); await asked.query(sql); return 'let through'; } catch (error) { return (error as Error).message; } finally { await asked.query('ROLLBACK'); asked.release(); } };

  it('a deletion is refused before the claim while there is a credit that the payer saw and never asked for, the payer can still take it, and the next attempt completes once the money went back', async () => {
    const s = await subject(), id = await fare(s.user, { seen: 'captured' }), only = await carrierCredits(s.user, id, 30), before = await snapshot(s);
    assert.deepEqual([await needsOperator(s.user), await paymentOpen(s.user)], [false, false], 'nobody opened it yet, so it is on record nowhere (known limit)');
    assert.deepEqual(await only.read(), { state: 'available' }); const seen = await creditRow(id, only.credit); assert.equal(seen.asked, 0);
    await refusedWhole(s, before, 'trail_payment_operator', 'seen and never asked for');
    assert.match(await straight(`UPDATE user_deletion_requests SET status='executing' WHERE deletion_request_id='${s.request}'`), /trail_payment_needs_operator/, 'the database refuses a worker that never asked');
    assert.match(OPERATOR_HOLDS, /not on that list.*goes back by itself about a day after it was first on record/); assert.deepEqual([await onOperatorsList(id), await openCase(id)], [false, false], 'as the refusal says: it is not on the list, and there is no case that an operator could close');
    const early = await take(); await assert.rejects(execute(early, s, { call: 'rpc/prepare_account_auth_deletion', at: 'before', then: 'pause' }).paused, { message: 'execute ended without reaching the pause: authorize_permanent_deletion (erasure_held:trail_payment_operator)' }, 'whoever waits for a later step hears why it never came'); give(early);
    assert.deepEqual([await creditRow(id, only.credit), await only.read()], [seen, { state: 'available' }], 'the refused attempts did not touch the credit');
    assert.equal((await only.take())?.reserved, true, 'the payer takes it after the refusals');
    await refusedWhole(s, before, 'trail_payment', 'taken, and on its way');
    await acceptedBy(id, only.credit); await refusedWhole(s, before, 'trail_payment', 'the processor accepted it');
    await bookedAs(id, only.credit, 30);
    await refusedWhole(s, before, 'trail_payment_operator', 'booked, and the processor does not report it as returned');
    await wentBack(id, 30); assert.deepEqual([await needsOperator(s.user), await paymentOpen(s.user), await owed(id)], [false, false, 0], 'it went back');
    const outcomes = await replay(s); assert.equal(ok(outcomes), 1, JSON.stringify(outcomes.map(outcome => outcome.steps.filter(step => !step.ok)))); await assertComplete(s);
  });
  it('an account that was not deleted because of such a credit is recovered, and its owner takes the credit', async () => {
    const s = await subject(), id = await fare(s.user, { seen: 'captured' }), only = await carrierCredits(s.user, id, 30), before = await snapshot(s); assert.deepEqual(await only.read(), { state: 'available' });
    await refusedWhole(s, before, 'trail_payment_operator', 'before the recovery');
    const recovery = await db.client.rpc('recover_deleted_account', { p_actor: s.user, p_user: s.user, p_generation: s.generation, p_reason: 'Synthetic change of mind' }); assert.equal(recovery.data.ok, true, JSON.stringify(recovery));
    assert.equal((await h.content(s.user)).account, 'active'); assert.deepEqual(await only.read(), { state: 'available' }); await goesBack(id, only, 30); assert.equal((await creditRow(id, only.credit)).asked, 1); assert.deepEqual([await needsOperator(s.user), await paymentOpen(s.user)], [false, false], 'nothing holds any more');
    for (const outcome of await replay(s)) { assert.deepEqual([outcome.ok, outcome.steps.map(({ error }) => error)], [false, ['deletion_not_claimable']], 'the old request deletes nobody'); }
    assert.deepEqual([(await h.content(s.user)).auth, sends(s).length], [1, 0]);
  });
  it('a credit that the payer sees for the first time just before the claim stops the claim in the database', async () => {
    const s = await subject(), id = await fare(s.user, { seen: 'captured' }), only = await carrierCredits(s.user, id, 30), before = await snapshot(s), worker = await take();
    const run = execute(worker, s, { call: 'rpc/claim_account_permanent_deletion', at: 'before', then: 'pause' }); await run.paused;
    assert.deepEqual([await needsOperator(s.user), await only.read(), await needsOperator(s.user)], [false, { state: 'available' }, true], 'the worker has asked already, and only now is there a credit'); run.resume();
    const outcome = (await run.result)!; give(worker);
    assert.deepEqual(outcome.steps, [heldBy('trail_payment_operator')]); assert.match(erasureHoldRefusal(outcome)!, /This attempt erased nothing/); assert.doesNotMatch(erasureHoldRefusal(outcome)!, /can no longer be recovered/);
    assert.deepEqual([await snapshot(s), (await report(s)).recoveryOpen, await only.read()], [before, true, { state: 'available' }], 'nothing was claimed, and it can still be taken');
    await goesBack(id, only, 30); assert.equal(ok(await replay(s)), 1); await assertComplete(s);
  });
  it('a credit that the payer sees for the first time just before the identity goes keeps the identity', async () => {
    const s = await subject(), id = await fare(s.user, { seen: 'captured' }), only = await carrierCredits(s.user, id, 30), worker = await take();
    const run = execute(worker, s, { call: 'rpc/prepare_account_auth_deletion', at: 'before', then: 'pause' }); await run.paused;
    assert.deepEqual([await needsOperator(s.user), await only.read(), await needsOperator(s.user)], [false, { state: 'available' }, true]);
    assert.match(await straight(`UPDATE user_deletion_requests SET execution_subject_id=user_id WHERE deletion_request_id='${s.request}'`), /trail_payment_needs_operator/); run.resume();
    const outcome = (await run.result)!; give(worker);
    assert.deepEqual([outcome.ok, outcome.steps.find(step => !step.ok)], [false, heldBy('trail_payment_operator', 'prepare_auth_deletion')]); assert.match(erasureHoldRefusal(outcome)!, /already erased content/);
    const now = await receipt(s), found = await report(s);
    assert.deepEqual([now.status, now.execution_subject_id, (await h.content(s.user)).auth, providers.requests('auth.delete', s.user).length], ['failed', null, 1, 0]); assert.deepEqual([found.recoveryOpen, found.nextAction], [false, 'resolve_hold_then_review']);
    // The content is gone by then. The credit is still theirs, and the next attempt waits for it before it claims anything. In this database only a press of the payer ends that, and somebody
    // whose content is gone cannot get into the app any more. How it goes back without them is at the end of this file.
    const between = await snapshot(s); for (const again of await replay(s)) assert.deepEqual(again.steps, [heldBy('trail_payment_operator')]); assert.deepEqual([await snapshot(s), await only.read()], [between, { state: 'available' }]);
    await goesBack(id, only, 30); assert.equal(ok(await replay(s)), 1); await assertComplete(s);
  });
  /** What the payer's screen sends for a credit of 30, for a transaction that a case ends itself. */
  const payerSends = (id: string, credit: string, more = '') => `SELECT trail_fare_credit(payer,trip_id,request_id,jsonb_build_object('instruction',id,'payer',payer,'issuer',issuer,'booking',booking,'native_receipt',native_receipt,'locator','{}'::jsonb,'currency','EUR','amount_minor',30,'credit','${credit}','command_key','trail-fare-credit:${credit.replaceAll('-', '').repeat(2)}'${more})) AS said FROM trail_fare_instructions WHERE id='${id}'`;
  it('a first look at a credit that is not finished yet makes the claim and the last step wait, and then stops them', async () => {
    const worker = await take(), [one, two] = await Promise.all([auth.connect(), auth.connect()]); let met = false;
    // While a transaction is open here, only these two connections are used: another case may hold the shared one, and wait for this transaction.
    try {
      for (const last of [false, true]) {
        const s = await subject(), id = await fare(s.user, { seen: 'captured' }), only = await carrierCredits(s.user, id, 30), before = await snapshot(s); let answered = false;
        const waiting = async () => (await two.query(`SELECT EXISTS(SELECT FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%${s.generation}%') AS waits`)).rows[0].waits as boolean;
        const run = execute(worker, s, { call: last ? 'rpc/prepare_account_auth_deletion' : 'rpc/claim_account_permanent_deletion', at: 'before', then: 'pause' }); await run.paused;
        await one.query('BEGIN'); assert.deepEqual((await one.query(payerSends(id, only.credit, `,'mode','read'`))).rows[0].said, { state: 'available' });
        assert.equal((await two.query(`SELECT account_trail_payment_needs_operator('${s.user}') AS needs`)).rows[0].needs, false, 'for everybody else there is no credit yet');
        run.resume(); const done = run.result.finally(() => { answered = true; });
        for (let tries = 0; !answered && tries < 400 && !await waiting(); tries++) await new Promise(next => setTimeout(next, 25)); assert.deepEqual([answered, await waiting()], [false, true], 'the deletion waits for the reading'); await one.query('COMMIT');
        const failed = (await done)!.steps.filter(step => !step.ok);
        assert.deepEqual(failed, [heldBy('trail_payment_operator', last ? 'prepare_auth_deletion' : 'authorize_permanent_deletion')]); assert.equal(providers.requests('auth.delete', s.user).length, 0);
        if (last) assert.deepEqual([(await receipt(s)).status, (await h.content(s.user)).auth], ['failed', 1]); else assert.deepEqual([await snapshot(s), (await report(s)).recoveryOpen], [before, true], 'nothing was claimed');
        assert.deepEqual(await only.read(), { state: 'available' });
      }
      met = true;
    } finally { one.release(!met); two.release(!met); }
    give(worker);
  });
  // 4403 answers before the guard of 4411 waits for whoever is changing the payment. So a refund that is asked for in that moment is known only after the wait.
  for (const last of [false, true]) for (const lands of [true, false]) it(`a payer who takes a credit in the same moment as ${last ? 'the last step' : 'the claim'} makes it wait, and ${lands ? 'the deletion is refused until the money went back' : 'the deletion goes on when nothing came of it'}`, async () => {
    // While the transaction is open, only these two connections are used, as above. They are its own: the end of a deletion needs one of the pool.
    const worker = await take(), [one, two] = [0, 1].map(() => new pg.Client({ connectionString: db.databaseUrl!, application_name: 'erasure-payer' })) as [pg.Client, pg.Client];
    try {
      await Promise.all([one.connect(), two.connect()]);
      const s = await subject(), id = await fare(s.user, { seen: 'captured' }), only = await carrierCredits(s.user, id, 30), before = await snapshot(s); let answered = false;
      const waiting = async () => (await two.query(`SELECT EXISTS(SELECT FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%${s.generation}%') AS waits`)).rows[0].waits as boolean;
      const run = execute(worker, s, { call: last ? 'rpc/prepare_account_auth_deletion' : 'rpc/claim_account_permanent_deletion', at: 'before', then: 'pause' }); await run.paused;
      await one.query('BEGIN'); assert.equal((await one.query(payerSends(id, only.credit))).rows[0].said.reserved, true);
      assert.deepEqual((await two.query(`SELECT account_trail_payment_open('${s.user}') AS open, account_trail_payment_needs_operator('${s.user}') AS needs`)).rows, [{ open: false, needs: false }], 'for everybody else nothing is on its way yet');
      run.resume(); const done = run.result.finally(() => { answered = true; });
      for (let tries = 0; !answered && tries < 400 && !await waiting(); tries++) await new Promise(next => setTimeout(next, 25)); assert.deepEqual([answered, await waiting()], [false, true], 'the deletion waits for the payer');
      await one.query(lands ? 'COMMIT' : 'ROLLBACK'); const outcome = (await done)!;
      if (lands) {
        assert.deepEqual(outcome.steps.filter(step => !step.ok), [heldBy('trail_payment', last ? 'prepare_auth_deletion' : 'authorize_permanent_deletion')]);
        assert.deepEqual([await needsOperator(s.user), await paymentOpen(s.user)], [false, true], 'no operator has to do anything: the refund is on its way');
        assert.deepEqual([(await h.content(s.user)).auth, providers.requests('auth.delete', s.user).length], [1, 0], 'the identity stays');
        if (last) { const now = await receipt(s); assert.deepEqual([now.status, now.execution_subject_id], ['failed', null]); assert.match(erasureHoldRefusal(outcome)!, /already erased content/); }
        else { assert.deepEqual([await snapshot(s), (await report(s)).recoveryOpen], [before, true], 'nothing was claimed'); assert.match(erasureHoldRefusal(outcome)!, /This attempt erased nothing/); }
        const between = await snapshot(s); for (const again of await replay(s)) assert.deepEqual(again.steps, [heldBy('trail_payment')]); assert.deepEqual(await snapshot(s), between);
        await acceptedBy(id, only.credit); await bookedAs(id, only.credit, 30); await wentBack(id, 30); assert.equal(ok(await replay(s)), 1);
      } else assert.deepEqual([outcome.ok, (await creditRow(id, only.credit)).asked], [true, 0], 'nobody asked for anything in the end');
      await assertComplete(s);
    } finally { await Promise.all([one.end(), two.end()]); }
    give(worker);
  });
  for (const looked of [false, true]) it(`after a lost dispute a deletion is refused until an operator recorded that the credit was sent by hand, and the next one completes: the payer ${looked ? 'looked again' : 'did not look'} while the bank decided`, async () => {
    const s = await subject(), id = await fare(s.user, { seen: 'captured' }), only = await carrierCredits(s.user, id, 30), before = await snapshot(s); assert.deepEqual(await only.read(), { state: 'available' });
    const bank = (state: string, rank: 0 | 2) => unguarded(`INSERT INTO trail_fare_disputes(instruction,processor,dispute,provider_time,state_rank,state,amount_minor,currency) VALUES('${id}','stripe','dp_${id}',now()+interval '${rank} minutes',${rank},'${state}',20,'EUR')`);
    await bank('needs_response', 0); if (looked) assert.deepEqual(await only.read(), { state: 'held' }); assert.equal('open' in (await creditRow(id, only.credit)).seen, !looked); await refusedWhole(s, before, 'trail_payment,trail_payment_operator', `the bank has not decided (looked=${looked})`);
    await bank('lost', 2);
    const refused = await refusedWhole(s, before, 'trail_payment_operator', 'the bank took 20'); assert.match(erasureHoldRefusal(refused)!, /an operator records that they sent it back by hand/); assert.equal(await onOperatorsList(id), true);
    const [read, taken] = [await only.read(), await only.take()]; assert.notEqual(read?.state, 'available'); assert.notEqual(taken?.reserved, true, 'the payer cannot take it any more'); assert.equal((await creditRow(id, only.credit)).asked, 0);
    await closeCases(s.user); await refusedWhole(s, before, 'trail_payment_operator', 'closed, and nothing was sent');
    assert.equal((await sentBack(id, 0, randomUUID(), { about: only.credit })).owed, 30); await refusedWhole(s, before, 'trail_payment_operator', 'the 20 are no part of it');
    const part = await sentBack(id, 29, randomUUID(), { about: only.credit }); assert.equal(part.owed, 1); await refusedWhole(s, before, 'trail_payment_operator', 'one unit is still owed');
    const rest = await sentBack(id, 1, randomUUID(), { about: only.credit }); assert.equal(rest.owed, 0);
    await closeCases(s.user); assert.deepEqual([await needsOperator(s.user), await paymentOpen(s.user), await onOperatorsList(id)], [false, false, false], 'it was sent');
    const outcomes = await replay(s); assert.equal(ok(outcomes), 1); await assertComplete(s);
    assert.deepEqual(await db.query<Row>(`SELECT count(*)::int AS entries, count(*) FILTER (WHERE recorded_by<>'${admin}')::int AS others FROM trail_fare_outside_returns WHERE instruction='${id}'`), [{ entries: 3, others: 0 }], 'what the operator wrote down stays');
  });
  // A case promised 40 before the carrier credited 40, and said that these are other money. Sending the one does not settle the other, in either order.
  // The payer asks for the credit after the promise was made or changed, so when they asked says nothing about which of the two is meant.
  for (const [told, creditFirst, promised] of [['the credit first', true, 40], ['the promise first', false, 40], ['the credit first, and the promise was raised once the payer could take the credit', true, 30]] as const) it(`money that a case promised besides a later credit holds until both were sent: ${told}`, async () => {
    const { user, id, stands } = await laterCredit(), own = { case_ref: 'SYNTHETIC-45' }; assert.deepEqual(await operator('close', id, { by_hand: promised }), { closed: true }); await stands(true, 'promised');
    const later = await carrierCredits(user, id, 40); assert.deepEqual(await later.read(), { state: 'held' }, 'it may be the promised money'); assert.equal((await sentBack(id, 0, randomUUID(), { ...own, about: later.credit })).owed, promised + 40, 'both go back');
    if (promised < 40) assert.deepEqual(await operator('close', id, { by_hand: 40 }), { closed: true }); assert.equal(await owed(id), 80, 'the promise is 40 now'); assert.deepEqual(await later.read(), { state: 'available' });
    assert.equal((await later.take())?.reserved, true); await unguarded(`UPDATE trail_fare_credit_requests SET operation='re_${later.credit}',no_effect_event='evt' WHERE instruction='${id}' AND credit='${later.credit}'`);
    await stands(true, 'the processor refused it'); assert.equal(await owed(id), 80);
    const [one, two] = creditFirst ? [later.credit, ''] : ['', later.credit];
    assert.equal((await sentBack(id, 40, randomUUID(), { ...own, about: one })).owed, 40, 'the other 40 are still to be sent'); await stands(true, 'one of the two was sent');
    assert.equal((await sentBack(id, 40, randomUUID(), { ...own, about: two })).owed, 0); await closeCases(user); await stands(false, 'both were sent');
  });
  // In these nobody asked for a refund. Only the entry said that the money has to go back, so 4395 has to remember that it was wrong.
  const WRONG_ENTRIES = [['recorded', ['all']], ['closed, then recorded', ['close', 'all']], ['a part recorded, then closed', ['part', 'close']]] as const;
  for (const [told, steps] of WRONG_ENTRIES) it(`a corrected entry holds again without a refund that was asked for, where the other share cannot follow: ${told}`, async () => {
    const user = await stranger(), id = await fare(user, { seen: 'captured', shared: true }); let entry: unknown;
    const stands = async (needs: boolean, when: string) => assert.deepEqual([await needsOperator(user), await onOperatorsList(id)], [needs, needs], when);
    await stands(true, 'before'); for (const step of steps) { if (step === 'close') assert.deepEqual(await operator('close', id), { closed: true }); else entry = (await sentBack(id, step === 'all' ? 100 : 40)).entry; }
    await stands(false, 'settled'); assert.equal((await corrected(entry)).corrected, true); await stands(true, 'the entry was wrong');
    assert.equal((await sentBack(id, 100)).owed, 0); await stands(false, 'a right entry for all of it');
  });
  /** A taken payment that a newer fare of the same person waits for, until the newer one is taken as well. Whether that one can still be paid depends
   * on a whole trip: only here, and only until the end of this transaction, it can. */
  async function paidTwice(run: (on: { taken: string; needs: (expected: boolean, when: string) => Promise<void>; said: (call: string) => Promise<Row>; newerIsTaken: () => Promise<void>; reports: (refunded: number, hours: number) => Promise<void> }) => Promise<void>): Promise<void> {
    const user = await stranger(), taken = await fare(user, { seen: 'captured' }), newer = await fare(user, { claimed: false }), asked = await auth.connect();
    try {
      await asked.query('BEGIN'); await asked.query(`SET LOCAL session_replication_role=replica; UPDATE trail_fare_instructions SET activity='{"is":"synthetic","departs":null}' WHERE id IN ('${taken}','${newer}'); UPDATE trail_fare_instructions SET capture_claimed_at=now()-interval '1 hour' WHERE id='${taken}';
        CREATE OR REPLACE FUNCTION public.trail_fare_over(instruction_id uuid) RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$ SELECT false $$`);
      await run({ taken,
        needs: async (expected, when) => assert.deepEqual((await asked.query(`SELECT account_trail_payment_needs_operator('${user}') AS needs, (${operatorsPage(taken)})`)).rows, [{ needs: expected, listed: expected }], when),
        said: async call => (await asked.query(`SELECT ${call} AS said`)).rows[0].said,
        newerIsTaken: async () => { await asked.query(`UPDATE trail_fare_instructions SET claimed_at=now(),capture_claimed_at=now() WHERE id='${newer}'; INSERT INTO trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) VALUES('${newer}',now(),0,100,1,0,'succeeded')`); },
        reports: async (refunded, hours) => { await asked.query(`INSERT INTO trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) VALUES('${taken}',now()+interval '${hours} hours',${refunded},100,1,0,'succeeded')`); } });
    } finally { await asked.query('ROLLBACK'); asked.release(); }
  }
  for (const [told, steps] of WRONG_ENTRIES) it(`a corrected entry holds again without a refund that was asked for, where the newer fare was paid meanwhile: ${told}`, () => paidTwice(async ({ taken, needs, said, newerIsTaken }) => {
    const byHand = (entry: string, amount: number) => said(`trail_fare_operator_return('${admin}','${taken}','${entry}','SYNTHETIC-${entry}',${amount})`), entry = randomUUID(), right = randomUUID();
    await needs(true, 'before'); for (const step of steps) { if (step === 'close') assert.deepEqual(await said(`trail_fare_operator_close('${admin}','${taken}','SYNTHETIC-45',trail_fare_case_seen('${taken}'))`), { closed: true }); else assert.deepEqual(await byHand(entry, step === 'all' ? 100 : 40), { entry, owed: 0 }); }
    await needs(false, 'settled'); await newerIsTaken(); await needs(false, 'the newer fare is paid');
    assert.equal((await said(`trail_fare_operator_correct('${admin}','${entry}','SYNTHETIC-WRONG')`)).corrected, true); await needs(true, 'the entry was wrong, and both are paid');
    assert.deepEqual(await byHand(right, 100), { entry: right, owed: 0 }); await needs(false, 'a right entry for all of it');
  }));
  it('a repeated observation of a reversal keeps its review identity, a later reversal gets a new one', () => paidTwice(async ({ taken, needs, newerIsTaken, reports, said }) => {
    const seen = () => said(`trail_fare_case_seen('${taken}')`);
    await reports(100, 1);
    await newerIsTaken();
    await reports(0, 2);
    await needs(true, 'reversed');
    const first = await seen();
    await reports(0, 3);
    assert.equal(await seen(), first);
    await reports(100, 4);
    await needs(false, 'returned again');
    await reports(0, 5);
    await needs(true, 'second reversal');
    assert.notEqual(await seen(), first);
  }));
  it('a refund at the processor that nobody asked for here, and that fails after the newer fare was paid, holds until the money went back', () => paidTwice(async ({ needs, newerIsTaken, reports }) => {
    await needs(true, 'before'); await reports(100, 1); await needs(false, 'it went back'); await newerIsTaken(); await needs(false, 'the newer fare is paid');
    await reports(0, 2); await needs(true, 'the refund failed, and both are paid'); await reports(100, 3); await needs(false, 'it went back after all');
  }));
  it('a payer is deleted once the money is on record, not when the case is closed, and a corrected entry stops them again', async () => {
    const s = await subject(), id = await fare(s.user, { seen: 'captured', credit: 'no effect' }), before = await snapshot(s), refused = [{ step: 'authorize_permanent_deletion', ok: false, error: 'erasure_held:trail_payment_operator' }];
    const stopped = async (told: string) => { for (const outcome of await replay(s)) { assert.deepEqual(outcome.steps, refused, told); assert.match(erasureHoldRefusal(outcome)!, /an operator records that they sent it back by hand.*This attempt erased nothing/); } assert.deepEqual([await snapshot(s), (await report(s)).recoveryOpen], [before, true], told); };
    await stopped('refused'); await closeCases(s.user); await stopped('closed, and nothing recorded'); const wrong = await sentBack(id, 50);
    // The entry is corrected between the question of the worker and the claim, and once more just before the identity goes. The database asks again both times.
    const worker = await take(), run = execute(worker, s, { call: 'rpc/claim_account_permanent_deletion', at: 'before', then: 'pause' }); await run.paused; assert.deepEqual(await corrected(wrong.entry), { corrected: true, owed: 50 }, 'nothing is claimed yet'); run.resume();
    assert.deepEqual((await run.result)!.steps, refused); assert.deepEqual([await snapshot(s), (await report(s)).recoveryOpen], [before, true], 'nothing was claimed'); const again = await sentBack(id, 50); await closeCases(s.user); // 4395 may keep the case of a corrected entry open until somebody closes it.
    const late = execute(worker, s, { call: 'rpc/prepare_account_auth_deletion', at: 'before', then: 'pause' }); await late.paused; assert.deepEqual(await corrected(again.entry), { corrected: true, owed: 50 }, 'the account can still be kept'); late.resume(); const outcome = (await late.result)!; give(worker);
    assert.deepEqual([outcome.steps.find(step => !step.ok), (await receipt(s)).status, (await h.content(s.user)).auth, providers.requests('auth.delete', s.user).length], [{ step: 'prepare_auth_deletion', ok: false, error: 'erasure_held:trail_payment_operator' }, 'failed', 1, 0]);
    const right = await sentBack(id, 50); await closeCases(s.user); assert.equal(ok(await replay(s)), 1); await assertComplete(s);
    // What the operators wrote down is about the money. It stays without them, and names no account but the operator's.
    assert.deepEqual(await db.query<Row>(`SELECT count(*)::int AS entries, count(*) FILTER (WHERE corrected_at IS NULL)::int AS standing, count(*) FILTER (WHERE recorded_by<>'${admin}')::int AS others FROM trail_fare_outside_returns WHERE instruction='${id}'`), [{ entries: 3, standing: 1, others: 0 }]);
    // If the last one was wrong as well, nothing can bring the account back. Whoever corrects it hears that, and the payment is on their list.
    assert.deepEqual([await corrected(right.entry), await onOperatorsList(id)], [{ corrected: true, owed: 50, leaving: true }, true]);
  });
  it('an entry that is corrected in the same moment stops the claim and the last step, or its answer says that the account is going', async () => {
    const s = await subject(), id = await fare(s.user, { seen: 'captured', credit: 'no effect' }), before = await snapshot(s), worker = await take(), [one, two] = await Promise.all([auth.connect(), auth.connect()]); let met = false;
    const correct = async (entry: unknown) => (await one.query(`SELECT trail_fare_operator_correct('${admin}','${entry}','SYNTHETIC-WRONG') AS said`)).rows[0].said as Row;
    // While a transaction is open here, only these two connections are used: another case may hold the shared one, and wait for this transaction.
    const waits = async (sql: string, answered: () => boolean) => { const now = async () => (await two.query(sql)).rows[0].waits as boolean; for (let tries = 0; !answered() && tries < 400 && !await now(); tries++) await new Promise(done => setTimeout(done, 25)); assert.deepEqual([answered(), await now()], [false, true], 'one waits for the other'); };
    const pause = { call: 'rpc/prepare_account_auth_deletion', at: 'before', then: 'pause' } as const;
    try {
      for (const step of ['authorize_permanent_deletion', 'prepare_auth_deletion']) {
        const wrong = await sentBack(id, 50), last = step === 'prepare_auth_deletion'; await closeCases(s.user); let answered = false;
        // For everybody else the entry still stands when the database asks, because the correction is not finished.
        const correcting = async () => { await one.query('BEGIN'); assert.deepEqual(await correct(wrong.entry), { corrected: true, owed: 50 }); assert.equal((await two.query(`SELECT account_trail_payment_needs_operator('${s.user}') AS needs`)).rows[0].needs, false); };
        if (!last) await correcting(); const run = execute(worker, s, ...(last ? [pause] : [])); if (last) { await run.paused; await correcting(); run.resume(); }
        const done = run.result.finally(() => { answered = true; }); await waits(`SELECT EXISTS(SELECT FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%${s.generation}%') AS waits`, () => answered); await one.query('COMMIT');
        assert.deepEqual((await done)!.steps.filter(each => !each.ok), [{ step, ok: false, error: 'erasure_held:trail_payment_operator' }]); if (!last) assert.deepEqual([await snapshot(s), (await report(s)).recoveryOpen], [before, true], 'nothing was claimed');
      }
      assert.deepEqual([(await receipt(s)).status, (await h.content(s.user)).auth, providers.requests('auth.delete', s.user).length], ['failed', 1, 0]);
      // The other way round: the identity is being handed over, and the correction comes too late to stop it.
      const late = await sentBack(id, 50); await closeCases(s.user); const run = execute(worker, s, pause); await run.paused; const pid = (await one.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
      await two.query('BEGIN'); await two.query(`UPDATE user_deletion_requests SET execution_subject_id=user_id,failure_code='auth_delete_dispatched' WHERE deletion_request_id=$1`, [s.request]);
      let told = false; const said = correct(late.entry).finally(() => { told = true; }); await waits(`SELECT cardinality(pg_blocking_pids(${pid}))>0 AS waits`, () => told); await two.query('COMMIT');
      assert.deepEqual(await said, { corrected: true, owed: 50, leaving: true }); assert.equal(await onOperatorsList(id), true); run.resume(); await run.result; met = true;
    } finally { one.release(!met); two.release(!met); }
    give(worker);
  });
  // Only inside transactions: other cases run at the same time. accountRecovery.db.test.ts has the worker with a trigger that is really off.
  it('the question of 4411 has no answer while one of its triggers is missing or off', async () => {
    const s = await subject(), before = await snapshot(s), NAMES = ['refuse_claim_while_operator_needed', 'refuse_identity_deletion_while_operator_needed'], table = 'public.user_deletion_requests';
    const inside = async (change: string, sql: string) => { const asked = await auth.connect(); try { await asked.query('BEGIN'); await asked.query('LOCK TABLE auth.users IN SHARE ROW EXCLUSIVE MODE'); await asked.query(change); return (await asked.query(sql)).rows[0]; } finally { await asked.query('ROLLBACK'); asked.release(); } };
    const question = `SELECT account_trail_payment_needs_operator('${s.user}') AS needs`; assert.deepEqual(await inside('SELECT 1', question), { needs: false });
    for (const name of NAMES) {
      const other = `DROP TRIGGER ${name} ON ${table}; CREATE TRIGGER ${name} BEFORE UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION public.refuse_deletion_while_held()`;
      for (const change of [`ALTER TABLE ${table} DISABLE TRIGGER ${name}`, `ALTER TABLE ${table} ENABLE REPLICA TRIGGER ${name}`, `DROP TRIGGER ${name} ON ${table}`, `ALTER TRIGGER ${name} ON ${table} RENAME TO synthetic`, other]) assert.deepEqual(await inside(change, question), { needs: null }, change);
      assert.deepEqual(await inside(`ALTER TABLE ${table} ENABLE ALWAYS TRIGGER ${name}`, question), { needs: false }, 'always is on as well');
    }
    // The trigger that is left refuses too, for a worker that never asked.
    await assert.rejects(inside(`ALTER TABLE ${table} DISABLE TRIGGER ${NAMES[1]}`, `UPDATE ${table} SET status='executing' WHERE user_id='${s.user}'`), /trail_payment_operator_unknown/);
    assert.deepEqual([await snapshot(s), (await report(s)).recoveryOpen], [before, true]);
  });
  it('4411 lets nobody go when 4395 gives no plain answer about a payment', async () => {
    const user = await stranger(), asked = await auth.connect(); await fare(user, { seen: 'captured' }); assert.equal(await needsOperator(user), false);
    try { for (const [name, type] of [['trail_fare_open_case', 'boolean'], ['trail_fare_return_owed', 'bigint']]) {
      await asked.query('BEGIN'); await asked.query(`CREATE OR REPLACE FUNCTION public.${name}(instruction_id uuid) RETURNS ${type} LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$ SELECT NULL::${type} $$`);
      assert.deepEqual((await asked.query(`SELECT account_trail_payment_needs_operator('${user}') AS needs`)).rows, [{ needs: true }], name); await asked.query('ROLLBACK');
    } } finally { await asked.query('ROLLBACK'); asked.release(); }
  });
  it('a refund that was accepted and never confirmed holds on after the case was closed, until its event arrives', async () => {
    for (const shared of [false, true]) {
      const user = await stranger(), id = await fare(user, { seen: 'captured', credit: 'open', shared }); // A later 4395 keeps the time, and closes such a case after an hour.
      await unguarded(`DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='trail_fare_credit_requests'::regclass AND attname='asked_at') THEN UPDATE trail_fare_credit_requests SET asked_at=now()-interval '2 hours' WHERE instruction='${id}'; END IF; END $$`);
      assert.equal(await paymentOpen(user), true, 'accepted'); await closeCases(user);
      assert.deepEqual([await openCase(id), await paymentOpen(user), await needsOperator(user), await onOperatorsList(id)],
        [false, true, true, true], 'closing the case leaves the overdue refund on the list and the deletion hold in place');
      await unguarded(`INSERT INTO trail_posted_fare_movements(instruction,processor,operation,kind,minor,currency,journal_key) VALUES('${id}','stripe','re_${id}','refund',50,'EUR','${`${id}${id}`.replaceAll('-', '')}')`); await wentBack(id, 50); await closeCases(user);
      assert.deepEqual([await paymentOpen(user), await needsOperator(user), await onOperatorsList(id)],
        [false, false, false], 'the confirmed refund clears both holds and the operator listing');
    }
  });
  it('4411 can be undone and installed again without letting go of anybody it held', async () => {
    const body = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/^(BEGIN|COMMIT);$/gm, ''), up = body('../../migrations/4411_trail_payment_operator_hold.sql'), down = body('../../../../../db/rollback/2026-12-22-4411-trail-payment-operator-hold-rollback.sql');
    const [waiting, closed, unpaid] = [await stranger(), await stranger(), await stranger()], asked = await auth.connect();
    await fare(waiting, { seen: 'captured', shared: true }); await fare(closed, { seen: 'captured', shared: true }); await fare(unpaid, { seen: 'captured', shared: true, credit: 'no effect' }); await closeCases(closed); await closeCases(unpaid);
    const byHand = await stranger(); await sentBack(await fare(byHand, { seen: 'captured', credit: 'no effect' }), 50);
    const answers = async () => (await asked.query(`SELECT account_trail_payment_needs_operator(u::uuid) AS needs FROM unnest(ARRAY['${waiting}','${closed}','${unpaid}','${byHand}']) WITH ORDINALITY t(u,n) ORDER BY n`)).rows.map(row => row.needs);
    const guard = async () => (await asked.query(`SELECT string_agg(t.tgname||' '||t.tgenabled::text||' '||md5(p.prosrc),', ' ORDER BY t.tgname) AS body FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid='public.user_deletion_requests'::regclass AND NOT t.tgisinternal`)).rows[0].body as string;
    try {
      await asked.query('BEGIN'); const before = [await answers(), await guard()]; assert.deepEqual(before[0], [true, false, true, false]);
      await asked.query(down); assert.notEqual(await guard(), before[1]); assert.equal((await asked.query(`SELECT to_regprocedure('public.account_trail_payment_needs_operator(uuid)') AS f`)).rows[0].f, null);
      // The case an operator closed belongs to 4395, and stays closed.
      await asked.query(up); assert.deepEqual([await answers(), await guard()], before);
    } finally { await asked.query('ROLLBACK'); asked.release(); }
  });
  it('a taken Trail payment that needs an operator stops the deletion before anything is erased, and lets it go once it is settled', async () => {
    const s = await subject(), id = await fare(s.user, { seen: 'captured', shared: true }), before = await snapshot(s), found = await report(s);
    assert.deepEqual([found.nextAction, found.reasons.includes('held_trail_payment_operator'), found.reasons.includes('held_trail_payment'), found.decisionNeeded], ['resolve_hold_then_review', true, false, OPERATOR_HOLDS]);
    for (const outcome of await replay(s)) { assert.deepEqual(outcome.steps, [{ step: 'authorize_permanent_deletion', ok: false, error: 'erasure_held:trail_payment_operator' }]); assert.match(erasureHoldRefusal(outcome)!, /Usually an operator has to settle it.*This attempt erased nothing/); }
    assert.deepEqual([await snapshot(s), (await report(s)).recoveryOpen], [before, true]);
    await wentBack(id); assert.equal(ok(await replay(s)), 1); await assertComplete(s);
  });
  it('a closed case lets the deletion of the payer go, and whoever withdrew can be deleted before it is closed', async () => {
    const payer = await subject(), other = await subject(), id = await fare(payer.user, { seen: 'captured', shared: [other.user] }), paused = await share(id, other.user, { sent: false, paused: true }), before = await snapshot(payer);
    const stopped = async (told: string) => { for (const outcome of await replay(payer)) assert.deepEqual(outcome.steps, [{ step: 'authorize_permanent_deletion', ok: false, error: 'erasure_held:trail_payment_operator' }], told); assert.deepEqual([await snapshot(payer), (await report(payer)).recoveryOpen], [before, true], told); };
    await stopped('paused'); assert.equal(ok(await replay(other)), 1); await assertComplete(other);
    // His share stays on record without him, so an operator can still end it.
    await stopped('the other is gone'); assert.equal((await operator('cancel', paused)).payer, other.user); await stopped('his share has ended');
    assert.deepEqual(await operator('close', id), { closed: true }); assert.equal(ok(await replay(payer)), 1); await assertComplete(payer);
  });
  it('a question about the payment without an answer stops the deletion wherever it is asked, and the next attempt asks again', async () => {
    const asks = 'rpc/account_trail_payment_needs_operator', s = await subject(), before = await snapshot(s), worker = await take();
    for (const at of ['before', 'after'] as const) assert.deepEqual((await execute(worker, s, fails(asks, at)).result)!.steps, [{ step: 'authorize_permanent_deletion', ok: false, error: 'erasure_hold_unreadable' }], at);
    assert.deepEqual([await snapshot(s), (await report(s)).recoveryOpen], [before, true], 'nothing was claimed'); give(worker);
    // Asked again right after the claim, and before the identity goes.
    const claimed = await failOnce(s, { ...fails(asks), nth: 2 }); assert.deepEqual([claimed.steps.at(-1), (await snapshot(s)).content, (await snapshot(s)).objects], [{ step: 'check_erasure_holds', ok: false, error: 'erasure_hold_unreadable' }, before.content, before.objects]);
    const last = await failOnce(s, { ...fails(asks, 'after'), nth: 3 }); assert.deepEqual([last.steps.find(step => !step.ok), providers.requests('auth.delete', s.user).length], [{ step: 'prepare_auth_deletion', ok: false, error: 'erasure_hold_unreadable' }, 0]);
    assert.equal(ok(await replay(s)), 1); await assertComplete(s);
  });
  it('a worker that dies while a taken payment comes to need an operator leaves a request that waits for it', async () => {
    const s = await subject(); await interrupt(s, { call: 'rpc/claim_account_permanent_deletion', at: 'after' }); await assertHeld(s, 'claimed_nothing_erased', 'terminal_dispatch_unverified');
    await fare(s.user, { seen: 'captured', shared: true }); const before = await snapshot(s); await release(s);
    for (const outcome of await replay(s)) assert.deepEqual(outcome.steps, [{ step: 'authorize_permanent_deletion', ok: false, error: 'erasure_held:trail_payment_operator' }]);
    const now = await snapshot(s); assert.deepEqual([now.content, now.objects, now.sends], [before.content, before.objects, 0]);
    await closeCases(s.user); assert.equal(ok(await replay(s)), 1); await assertComplete(s);
  });
  it('an open Trail payment stops the deletion before anything is erased, and lets it go once it has ended', async () => {
    const s = await subject(), id = await fare(s.user, { seen: 'requires_capture' }), before = await snapshot(s), found = await report(s);
    assert.deepEqual([found.nextAction, found.reasons.includes('held_trail_payment'), found.decisionNeeded], ['resolve_hold_then_review', true, PAYMENT_HOLDS]);
    for (const outcome of await replay(s)) { assert.deepEqual(outcome.steps, [{ step: 'authorize_permanent_deletion', ok: false, error: 'erasure_held:trail_payment' }]); assert.match(erasureHoldRefusal(outcome)!, /Trail payment.*This attempt erased nothing/); }
    assert.deepEqual([await snapshot(s), (await report(s)).recoveryOpen], [before, true]);
    await unguarded(`UPDATE trail_fare_observations SET state='canceled' WHERE instruction='${id}'`); assert.equal((await alone(s)).ok, true); await assertComplete(s);
  });
  const LATE: Record<string, { hold: string; make: (s: Subject, id: string) => Promise<unknown>; end: (s: Subject, id: string) => Promise<unknown> }> = {
    'a Trail payment': { hold: 'trail_payment', make: s => fare(s.user, {}), end: s => unguarded(`DELETE FROM trail_fare_instructions WHERE payer='${s.user}'`) },
    'a taken payment that needs an operator': { hold: 'trail_payment_operator', make: s => fare(s.user, { seen: 'captured', shared: true }), end: s => closeCases(s.user) },
    'a withdrawal of somebody else that was paused': { hold: 'trail_payment_operator', make: async s => { const other = await stranger(); await share(await fare(s.user, { seen: 'captured', shared: [other] }), other, { sent: false, paused: true }); },
      end: async s => { for (const { id } of await db.query<Row>(`SELECT h.id FROM trail_fare_instructions g JOIN trail_fare_instructions h ON h.booking=g.booking AND h.payer<>g.payer AND h.withdrawn_at IS NULL WHERE g.payer='${s.user}'`)) await operator('cancel', id as string); await closeCases(s.user); } },
    'a refund that was refused': { hold: 'trail_payment_operator', make: s => fare(s.user, { seen: 'captured', credit: 'no effect' }), end: async s => { for (const { id } of await db.query<Row>(`SELECT id FROM trail_fare_instructions WHERE payer='${s.user}'`)) await wentBack(id as string); } },
    'a dispute on a booking': { hold: 'open_dispute', make: (s, id) => db.exec(`INSERT INTO rent_buddy_disputes(booking_id,raised_by,reason,status) VALUES('${id}','${s.user}',(enum_range(null::rent_buddy_dispute_reason))[1],'open')`),
      end: (_, id) => unguarded(`DELETE FROM rent_buddy_disputes WHERE booking_id='${id}'`) },
    'a reported no-show': { hold: 'open_dispute', make: (_, id) => move(id, 'no_show_pending'), end: (_, id) => move(id, 'completed') },
    'a booking marked disputed': { hold: 'open_dispute', make: (_, id) => move(id, 'disputed'), end: (_, id) => move(id, 'completed') },
  };
  for (const [what, { hold, make, end }] of Object.entries(LATE)) it(`${what} that begins just before the claim, or just before the identity goes, stops it in the database`, async () => {
    // A finished booking holds nothing, and what happens to it may still change.
    const s = await subject(), id = await booking(s.user, await stranger()), before = await snapshot(s), worker = await take(), run = execute(worker, s, { call: 'rpc/claim_account_permanent_deletion', at: 'before', then: 'pause' });
    await run.paused; await make(s, id); run.resume();
    assert.deepEqual((await run.result)!.steps, [{ step: 'authorize_permanent_deletion', ok: false, error: `erasure_held:${hold}` }]);
    assert.deepEqual([await snapshot(s), (await report(s)).recoveryOpen], [before, true], 'nothing was claimed'); await end(s, id);
    const again = execute(worker, s, { call: 'rpc/prepare_account_auth_deletion', at: 'before', then: 'pause' }); await again.paused; await make(s, id); again.resume();
    const stopped = (await again.result)!; give(worker);
    assert.deepEqual([stopped.ok, stopped.steps.find(step => !step.ok)], [false, { step: 'prepare_auth_deletion', ok: false, error: `erasure_held:${hold}` }]); assert.match(erasureHoldRefusal(stopped)!, /already erased content/);
    assert.deepEqual([(await receipt(s)).status, (await h.content(s.user)).auth, providers.requests('auth.delete', s.user).length], ['failed', 1, 0]);
    await end(s, id); assert.equal(ok(await replay(s)), 1); await assertComplete(s);
  });

  it('a deletion does not start unless every check of 4403 is in place', async () => {
    // An identity deletion of the case before may still be under way. Wait for it first: it locks the same tables in another order.
    const ready = async (change: string) => { const asked = await auth.connect();
      try { await asked.query('BEGIN'); await asked.query('LOCK TABLE auth.users IN SHARE ROW EXCLUSIVE MODE'); await asked.query(change); return (await asked.query('SELECT account_deletion_checks_ready() AS ready')).rows[0].ready; } finally { await asked.query('ROLLBACK'); asked.release(); } };
    assert.equal(await ready('SELECT 1'), true);
    for (const change of ['ALTER TABLE user_deletion_requests DISABLE TRIGGER refuse_claim_while_held', 'ALTER TABLE user_deletion_requests DISABLE TRIGGER refuse_identity_deletion_while_held', 'DROP TRIGGER refuse_claim_while_held ON user_deletion_requests',
      'ALTER TABLE memory_derivative_registry DROP CONSTRAINT memory_derivative_registry_owner_fkey', 'REVOKE INSERT ON identity_redaction_requests FROM service_role', 'REVOKE SELECT ON account_deletion_receipt_checks FROM service_role', 'REVOKE DELETE ON account_deletion_files_unconfirmed FROM service_role',
      ...['account_trail_payment_open(uuid)', 'forget_settled_identity_requests()', 'erase_memory_for_user(uuid)', 'open_account_deletion_receipts(integer)', 'close_account_deletion_receipt(uuid,uuid,uuid,text)'].map(name => `REVOKE EXECUTE ON FUNCTION ${name} FROM service_role`)]) assert.equal(await ready(change), false, change);
    const s = await subject(), before = await snapshot(s), worker = await take(), outcome = (await execute(worker, s, fails('rpc/account_deletion_checks_ready')).result)!; give(worker);
    assert.deepEqual([outcome.ok, outcome.steps.map(({ error }) => error), await snapshot(s)], [false, ['Permanent deletion reconciliation schema is unavailable'], before]);
  });
  it('only the service reads the new records, and it changes none of them in place', async () => {
    const rights = (await db.query<Row>(`SELECT t||' '||r||' '||string_agg(p,' ' ORDER BY p) AS key FROM unnest(ARRAY['identity_redaction_requests','account_deletion_files_unconfirmed','account_deletion_receipt_checks']) t, unnest(ARRAY['anon','authenticated','service_role']) r, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p
      WHERE has_table_privilege(r,t,p) GROUP BY t,r ORDER BY 1`)).map(row => row.key);
    assert.deepEqual(rights, ['account_deletion_files_unconfirmed service_role DELETE INSERT SELECT', 'account_deletion_receipt_checks service_role SELECT', 'identity_redaction_requests service_role INSERT SELECT']);
    assert.deepEqual(await db.query<Row>(`SELECT r, p.proname FROM pg_proc p, unnest(ARRAY['anon','authenticated']) r WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('account_trail_payment_open','account_trail_payment_needs_operator','forget_settled_identity_requests','open_account_deletion_receipts','close_account_deletion_receipt','account_deletion_checks_ready','refuse_deletion_while_held','refuse_deletion_while_operator_needed','erase_memory_for_user') AND has_function_privilege(r,p.oid,'EXECUTE')`), []);
  });
  it('the columns that need a ruling are those of the live schema, and what is called gone is gone', async () => {
    const read = personColumnsOf(BASELINE_PATH).columns, tables = new Set((await db.query<Row>(`SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')`)).map(row => row.relname as string));
    const live = (await db.query<Row>(`SELECT c.relname||'.'||a.attname||' '||replace(format_type(a.atttypid,-1),'character varying','text') AS key FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
      WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND NOT c.relispartition AND NOT EXISTS(SELECT 1 FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='f' AND a.attnum=ANY(k.conkey)) AND a.attname ~ '${PERSON_COLUMN.source}'
        AND (format_type(a.atttypid,-1) IN ('uuid','uuid[]') OR format_type(a.atttypid,-1) IN ('text','text[]','character varying','character varying[]') AND a.attname ~ '_(ids?|key)$')`)).map(row => row.key as string);
    // A table this database cannot have (an extension is missing) is read from its migration only.
    assert.deepEqual(read.filter(({ table }) => tables.has(table)).map(({ table, column, type }) => `${table}.${column} ${type}`).sort(), live.sort());
    const s = await subject(), outcome = await alone(s), steps = new Set(outcome.steps.map(({ step }) => step)); assert.equal(outcome.ok, true);
    for (const { table, holds } of LEFTOVER_IDS.filter(({ ruling }) => ruling === 'gone')) {
      const [, step, parent] = /\((?:(\w+)|with the ([^()]+)|cleared when the receipt is completed)\)$/.exec(holds) ?? assert.fail(holds);
      if (step) assert.ok(steps.has(step), `${table}: the deletion has no step ${step}`);
      if (parent && tables.has(table)) assert.ok((await db.query<Row>(`SELECT 1 FROM pg_constraint WHERE conrelid='public.${table}'::regclass AND contype='f' AND confdeltype='c' AND confrelid NOT IN ('auth.users'::regclass,'public.profiles'::regclass)`)).length > 0, `${table}: nothing ties it to ${parent}`);
    }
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
  it('the off switch refuses every attempt and changes nothing, also where every question is answered with yes', async () => {
    const off = await pool.start(), [fresh, failed, sent, regretted] = [await subject(), await subject(), await subject(), await subject()], allow = (value: string | null) => off.run('allowDeletion', [value]).result;
    for (const [question, args] of [['account_deletion_terminal_ready', { p_protocol: 4 }], ['account_deletion_rules_ready', {}], ['account_deletion_checks_ready', {}]] as const) assert.equal(await off.run('rpc', [question, args]).result, true, question);
    await failOnce(failed, LATER_STEP); await interrupt(sent, { call: 'auth.delete', at: 'after' });
    for (const value of [null, '', 'false', 'TRUE', '1', ' true']) {
      await allow(value);
      for (const [told, s] of [['never started', fresh], ['failed once', failed], ['waits for its result', sent]] as const) {
        const before = await snapshot(s), outcome = (await execute(off, s).result)!;
        assert.deepEqual([outcome.ok, outcome.steps.map(({ error }) => error), await snapshot(s)], [false, [DELETION_SWITCHED_OFF], before], `${told}, ${JSON.stringify(value)}`);
      }
    }
    // What erases nothing goes on: the report, a recovery, and confirming a result.
    assert.equal((await off.run<DeletionReconciliationResult>('report', [fresh.request, fresh.generation]).result)!.kind, 'ok');
    assert.equal((await off.run('rpc', ['recover_deleted_account', { p_actor: regretted.user, p_user: regretted.user, p_generation: regretted.generation, p_reason: 'Synthetic change of mind' }]).result).ok, true);
    assert.equal((await off.run<ReconciliationOutcome>('reconcile', [sent.request, sent.opts]).result)!.ok, true); await assertComplete(sent);
    // On again, both go on where they were.
    await allow('true'); for (const s of [fresh, failed]) { assert.equal((await execute(off, s).result)!.ok, true); assert.equal((await receipt(s)).status, 'completed'); assertNothingRepeated(s); }
    await assertComplete(fresh); give(off);
  });
});

/** The same credit in a database with the change that sends it back by itself (fixtures/trailCreditReturnProposal.sql). That is no migration yet, so it gets a database of its own, and the cases above go on saying
 *  what holds without it. The payments here are real ones: the server's own code charges them, looks at them in the background and sends the money, at a processor and a carrier that live in this process
 *  (paidChangeWorld.ts). Once a payer has asked for the deletion, nothing is asked for in their name any more. */
describe('a credit that nobody asked for goes back during a deletion', { skip: !HAVE_DB }, () => {
  enableSyntheticDeletion();
  let w: World, server: Awaited<ReturnType<World['worker']>>, eraser: Worker, pool: ReturnType<typeof erasureWorkers>, providers: ErasureProviders, auth: pg.Pool, folder: string;
  before(async () => {
    w = await paidChangeWorld(); await w.db.query(fixture('trailCreditReturnProposal'));
    await w.db.query("UPDATE trail_fare_instructions SET credit_look_at='infinity'"); // Payments of other cases may have come with the copy.
    const own = new URL(LOCAL_DB_URL); own.pathname = `/${await w.one<string>('SELECT current_database()')}`;
    folder = mkdtempSync(join(tmpdir(), 'erasure-credits-')); auth = new pg.Pool({ connectionString: own.href, max: 2, application_name: 'erasure-auth-provider' });
    providers = await openErasureProviders(join(folder, 'providers.jsonl'), async id => Boolean((await auth.query('DELETE FROM auth.users WHERE id=$1', [id])).rowCount));
    pool = erasureWorkers(own.href, providers.url); [server, eraser] = await Promise.all([w.worker(), pool.start()]);
  });
  after(() => everyStep(() => pool?.close(), () => providers?.close(), () => auth?.end(), () => w && sessionsEnded(async sql => (await w.db.query<OpenSession>(sql)).rows, 'erasure-'),
    () => w?.close(), () => { if (folder) rmSync(folder, { recursive: true }); }));

  /** Somebody who paid 12.00 for each of so many activities on other people's trips, and then asked for their account to be deleted. */
  async function payer(who: 'ben' | 'cam', ...hours: number[]) {
    const paid: Awaited<ReturnType<typeof pays>>[] = []; for (const hour of hours) paid.push(await pays(who, hour));
    const user = w.id[who], { ok: asked, generation } = await w.command('request_recoverable_account_deletion($1)', [user]); assert.equal(asked, true);
    // They asked an hour ago: a deletion does not start in the first minute (accountClosing.ts).
    await w.all("UPDATE user_deletion_requests SET requested_at=requested_at-interval '1 hour' WHERE user_id=$1", [user]);
    return paid.map(payment => ({ ...payment, attempt: (...stops: Stop[]) => eraser.run<DeletionOutcome>('execute', [user, { actorId: w.id.admin, generation, reason: 'Synthetic deletion of a payer' }], ...stops) }));
  }
  async function pays(who: 'ben' | 'cam', hour: number) {
    const day = await w.day(`Activity of ${who} at ${hour}`, { currency: 'USD', hour, budget: 5000, crew: ['ana', who] }), booking = await day.offer({ shares: { [who]: 1200 } });
    await booking.share(); await booking.agree(); booking.confirm(`activity-${who}-${hour}`);
    return { id: await w.buy(server, booking, who), user: w.id[who], trip: booking.locator.trip, credits: (credit: string, minor: number) => booking.credit(credit, who, minor) };
  }
  type Payer = Awaited<ReturnType<typeof payer>>[number];
  /** So many hours pass for this payment: every time that it remembers for its credits is moved back. Then the background service runs once, and the processor's reports arrive. */
  async function later({ id }: Payer, ...passes: number[]) {
    for (const hours of passes) {
      await w.all(`WITH t AS (SELECT $2*interval '1 hour' AS gone), asked AS (UPDATE trail_fare_credit_requests SET asked_at=asked_at-gone,tried_at=tried_at-gone FROM t WHERE instruction=$1)
        UPDATE trail_fare_instructions i SET credit_look_at=credit_look_at-gone,held_credits=(SELECT coalesce(jsonb_object_agg(c.key,c.value||(SELECT coalesce(jsonb_object_agg(m.key,(m.value#>>'{}')::timestamptz-gone),'{}')
          FROM jsonb_each(c.value) m WHERE m.key IN ('at','tried','taken_at'))),'{}') FROM jsonb_each(i.held_credits) c) FROM t WHERE id=$1`, [id, hours]);
      assert.ok(await server.call('tick'), 'the background service ran'); for (const { httpStatus } of await w.deliver(server)) assert.equal(httpStatus, 200, 'the report is in the books');
    }
  }
  /** Whether the payment still holds the deletion, and how much came back so far. */
  const stands = async ({ id, user }: Payer) => ({ holds: await w.one<boolean>('SELECT account_trail_payment_needs_operator($1) OR account_trail_payment_open($1)', [user]), back: (await w.standing(id))!.refunded });
  /** What the app is told about the account (GET /me/account-status), whether its owner can still take the deletion back, and whether the sign-in still exists. */
  const account = async ({ user }: Payer) => (await w.all(`SELECT s->>'accountStatus' AS told, s->>'selfRecoverableUntil' IS NOT NULL AS recoverable, EXISTS(SELECT FROM auth.users WHERE id=$1) AS sign_in FROM account_recovery_status($1) s`, [user]))[0];
  const waiting = { told: 'pending_deletion', recoverable: true, sign_in: true }, emptied = { told: 'deleted', recoverable: false, sign_in: true }, gone = { told: null, recoverable: false, sign_in: false };
  const failed = (outcome: DeletionOutcome | null) => outcome!.steps.filter(step => !step.ok), refusedAt = (step: string) => [{ step, ok: false, error: 'erasure_held:trail_payment_operator' }];
  const refunds = () => w.operations.filter(({ method }) => method === 'refundPayment').map(({ outcome }) => outcome);

  it('goes back without its payer, whether it is read before the claim, once the content is gone or after the identity went, and the deletion completes', async () => {
    const [p, second, third] = await payer('ben', 1, 2, 3) as [Payer, Payer, Payer];
    /** The carrier credits so much of one of the payments, and a day later that is read for the first time. Then `meanwhile`. A day after it was read, it goes back. */
    const goesBack = async (p: Payer, credit: string, minor: number, meanwhile: () => Promise<void>) => {
      p.credits(credit, minor); assert.deepEqual(await stands(p), { holds: false, back: 0 }, 'nobody has read it yet');
      await later(p, 25); assert.deepEqual(await stands(p), { holds: true, back: 0 }, 'now it is on record, and owed'); await meanwhile();
      await later(p, 23); assert.deepEqual(await stands(p), { holds: true, back: 0 }, 'for a day it is left to its payer');
      await later(p, 2, 1); assert.deepEqual(await stands(p), { holds: false, back: minor }, 'it went back');
    };
    await goesBack(p, 'before the claim', 100, async () => {
      const refused = (await p.attempt().result)!; assert.deepEqual(refused.steps, refusedAt('authorize_permanent_deletion')); assert.match(erasureHoldRefusal(refused)!, /goes back by itself about a day after.*This attempt erased nothing/);
      assert.deepEqual(await account(p), waiting);
    });
    // A later credit of the same payment does not go by itself, and it holds the deletion as well. An operator settles it.
    p.credits('a later one', 50); await later(p, 25, 25, 1); assert.deepEqual([await stands(p), failed(await p.attempt().result)], [{ holds: true, back: 100 }, refusedAt('authorize_permanent_deletion')]);
    assert.equal((await server.call('takeOver', w.id.admin, p.id, { case: 'CASE-2', credit: 'a later one' })).sends, 50); assert.equal((await server.call('byHand', w.id.admin, p.id, { case: 'CASE-2', entry: randomUUID(), amount_minor: 50, credit: 'a later one' })).owed, 0);
    assert.deepEqual(await stands(p), { holds: false, back: 100 }, 'the 50 were sent by hand');
    const run = p.attempt({ call: 'rpc/prepare_account_auth_deletion', at: 'before', then: 'pause' }); await run.paused; assert.deepEqual(await account(p), emptied);
    await goesBack(second, 'once the content is gone', 300, async () => {
      run.resume(); const stopped = (await run.result)!; assert.deepEqual(failed(stopped), refusedAt('prepare_auth_deletion')); assert.match(erasureHoldRefusal(stopped)!, /goes back by itself about a day after.*This attempt already erased content/);
      assert.deepEqual(failed(await p.attempt().result), refusedAt('authorize_permanent_deletion'), 'the next attempt waits for it as well'); assert.deepEqual(await account(p), emptied);
    });
    const done = (await p.attempt().result)!; assert.deepEqual([done.ok, failed(done), await account(p)], [true, [], gone]);
    // Nobody had read this one, so it could stop nothing. It is still their money.
    await goesBack(third, 'after the identity went', 200, async () => assert.deepEqual(await account(p), gone)); assert.deepEqual(refunds(), Array(3).fill('ok:succeeded'), 'one refund for each');
  });
  it('is settled by an operator when the carrier cannot be read any more, and the deletion goes on', async () => {
    const [p] = await payer('cam', 25) as [Payer], credit = 'from the carrier', sent = refunds(); p.credits(credit, 300);
    const offer = async () => (await server.call('history', p.user, p.trip)).find(({ id }: Row) => id === p.id).refund_offer?.amount_minor ?? null; assert.equal(await offer(), 300);
    assert.deepEqual(failed(await p.attempt().result), refusedAt('authorize_permanent_deletion')); assert.deepEqual([await stands(p), await account(p)], [{ holds: true, back: 0 }, waiting]);
    w.desk.credits.clear(); await later(p, 25, 1, 24); assert.deepEqual(await stands(p), { holds: true, back: 0 }, 'only what the carrier still states goes back by itself');
    // As the refusal says: it is not on the list, and a search for the person finds it.
    const listed = () => w.one<boolean>(operatorsPage(p.id)), found: Row[] = (await server.call('find', p.user)).payments; assert.deepEqual([await listed(), found.map(({ instruction, by_itself: [c] }) => [instruction, c.credit, c.amount, c.how])], [false, [[p.id, credit, 300, 'waits']]]);
    // Taken over first, then sent, then recorded.
    assert.deepEqual(await server.call('takeOver', w.id.admin, p.id, { case: 'CASE-1', credit }), { taken: true, sends: 300, since: null, stated: null }, 'and that the carrier cannot be read'); assert.deepEqual([await listed(), await stands(p)], [true, { holds: true, back: 0 }], 'it is on the list now, and still owed');
    assert.equal((await server.call('byHand', w.id.admin, p.id, { case: 'CASE-1', entry: randomUUID(), amount_minor: 300, credit })).owed, 0); assert.deepEqual([await listed(), await stands(p)], [false, { holds: false, back: 0 }]);
    // The carrier states it again. It went back by hand, so nobody is offered it, and nothing is sent.
    p.credits(credit, 300); await later(p, 25, 25, 1); assert.deepEqual([await offer(), refunds(), await stands(p)], [null, sent, { holds: false, back: 0 }]);
    const done = (await p.attempt().result)!; assert.deepEqual([done.ok, failed(done), await account(p)], [true, [], gone]);
  });
});

/** The end of the suites above. Until 28 December 2026 they waited five seconds and then dropped the database all the same, so a connection that stayed was never told. */
describe('how these suites end', { skip: !HAVE_DB }, () => {
  const other = new URL(LOCAL_DB_URL); other.pathname = '/postgres';
  let ask: pg.Client; const name = `suite-end-${randomUUID()}`, ended = (within?: number) => sessionsEnded(async sql => (await ask.query<OpenSession>(sql)).rows, name, within);
  const connected = async (url = LOCAL_DB_URL) => { const one = new pg.Client({ connectionString: url, application_name: name }); await one.connect(); return one; };
  before(async () => { ask = new pg.Client({ connectionString: LOCAL_DB_URL }); await ask.connect(); });
  after(() => ask?.end());

  it('goes on once its sessions are gone, also when one takes a moment', async () => {
    await (await connected()).end(); await ended();
    const slow = await connected(); let gone = false; const closing = new Promise(done => setTimeout(done, 500)).then(() => { gone = true; return slow.end(); });
    await ended(); assert.equal(gone, true, 'it waited for the slow one'); await closing;
  });

  it('fails when a session stays, names it, and leaves it to the caller', async () => {
    const stays = await connected();
    try { await assert.rejects(ended(300), new RegExp(`^Error: 1 database session\\(s\\) still connected after 300 ms: ${name} \\(idle\\)$`)); assert.equal((await stays.query('SELECT 1')).rowCount, 1); }
    finally { await stays.end(); }
    await ended();
  });

  it('does not wait for the same name on another database, nor for another name on this one', async () => {
    const [elsewhere, stranger] = [await connected(other.href), new pg.Client({ connectionString: LOCAL_DB_URL, application_name: 'suite-other' })]; await stranger.connect();
    try { await ended(0); } finally { await elsewhere.end(); await stranger.end(); }
  });

  it('finishes every step after one that failed, and tells every failure', async () => {
    const stays = await connected(), did: string[] = [];
    await assert.rejects(everyStep(() => { did.push('close'); }, () => ended(0), () => stays.end(), () => { did.push('drop'); }), /still connected after 0 ms/); assert.deepEqual(did, ['close', 'drop']);
    await assert.rejects(everyStep(() => { throw new Error('first'); }, () => Promise.reject(new Error('second')), () => { did.push('folder'); }), /2 steps of the clean-up failed: first; second/); assert.equal(did.at(-1), 'folder');
    await everyStep(() => undefined, () => ended());
  });
});

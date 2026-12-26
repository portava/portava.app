/** Pictures and videos that an AI provider made, in a whole permanent deletion.
 *
 * Every worker is a process of its own over real PostgreSQL with every migration. It is
 * killed with SIGKILL around each outside effect, and two new ones then try at the same
 * time. Storage and the provider are stand-ins that write down what they did before they
 * answer (erasureProviders.ts). So what counts is what they say and what the tables hold,
 * not the receipt. The rules for one draft are in accountDeletionGeneratedMedia.test.ts.
 *
 * `release` stands in for a decision the owner has not made, and `leasesEnd` and `later`
 * for the time that passes. They are SQL in a disposable database, and nothing in the product does them. */
import { after, before, describe, it as test } from 'node:test'; import '../helpers/withoutRulings.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { DELETION_WORKER_VERSION, type DeletionOutcome } from '../../services/accountDeletion/AccountDeletionService.js';
import type { DeletionReconciliationResult } from '../../services/accountDeletion/DeletionReconciliation.js';
import { erasureHoldRefusal } from '../../services/accountDeletion/erasureHolds.js';
import { openReceipts } from '../../services/accountDeletion/openReceipts.js';
import { GENERATED_COPY_LEFT } from '../../services/accountDeletion/receiptEvidence.js';
import { interruptionHarness, type Row } from '../helpers/accountDeletionInterruption.js';
import { openErasureProviders, type ErasureProviders, type ProviderFault } from '../helpers/erasureProviders.js';
import type { Stop } from '../helpers/erasureWorker.js';
import { erasureWorkers, type Worker } from '../helpers/erasureWorkers.js';
import { enableSyntheticDeletion } from '../helpers/permanentDeletionRollout.js';
import { openPressedLayoverDb, PRESSED_SKIP_REASON } from './pressedLayoverDb.js';

/** A stopped case fails by name instead of holding the whole job. */
const it = (name: string, run: () => Promise<void>) => test(name, { timeout: 120_000 }, run);
const BUCKET = 'generated-media-private', WISH = 'SYNTHETIC wish of', STEP = 'erase_generated_media', CLAIM = 'rpc/media_generation_claim', ROW = 'DELETE media_generation_jobs', RECEIPT = 'rpc/erase_media_events_for_actor';
const MARKED = `${DELETION_WORKER_VERSION}+generated-copy-unconfirmed`, HOUR = 60 * 60 * 1000;
const SETTINGS = { HIGGSFIELD_CREDENTIALS: 'test-id:synthetic', HIGGSFIELD_OUTPUT_HOSTS: 'media.example.com', HIGGSFIELD_DATA_POLICY_REVIEWED: 'true',
  HIGGSFIELD_WEBHOOK_BASE_URL: 'https://app.example.com', HIGGSFIELD_WEBHOOK_SECRET: `whsec_${Buffer.alloc(32).toString('base64')}`, REDIS_URL: 'redis://127.0.0.1:9' };

describe('generated pictures and videos in an account deletion', { skip: PRESSED_SKIP_REASON, concurrency: 4 }, () => {
  enableSyntheticDeletion();
  let db: Awaited<ReturnType<typeof openPressedLayoverDb>>, h: ReturnType<typeof interruptionHarness>, sql: pg.Pool, providers: ErasureProviders, pool: ReturnType<typeof erasureWorkers>, folder: string;
  let neighbour: string, theirs: Draft, untouched: Row[];
  const idle: Worker[] = [];
  /** A worker that can reach the provider. */
  const fresh = async () => { const worker = await pool.start(); await worker.run('settings', [SETTINGS]).result; return worker; };

  before(async () => {
    db = await openPressedLayoverDb();
    const admin = (await db.seedUser('erasure-operator')).id;
    await db.exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`);
    h = interruptionHarness(db, admin);
    folder = mkdtempSync(join(tmpdir(), 'erasure-providers-'));
    sql = new pg.Pool({ connectionString: db.databaseUrl!, max: 4, application_name: 'erasure-auth-provider' });
    providers = await openErasureProviders(join(folder, 'providers.jsonl'), async id => Boolean((await sql.query('DELETE FROM auth.users WHERE id=$1', [id])).rowCount));
    pool = erasureWorkers(db.databaseUrl!, providers.url);
    idle.push(...await Promise.all(Array.from({ length: 5 }, fresh)));
    neighbour = (await db.seedUser('erasure-neighbour')).id; theirs = await draft(neighbour, 0, { stored: true, copied: true }); await draft(neighbour, 1, { state: 'queued' }); untouched = await rows(neighbour);
  });
  after(async () => {
    try { await pool?.close(); await providers?.close(); await sql?.end(); }
    finally {
      for (let wait = 0; db && wait < 50 && (await db.query<Row>(`SELECT 1 FROM pg_stat_activity WHERE application_name LIKE 'erasure-%'`)).length; wait++) await new Promise(done => setTimeout(done, 100));
      await db?.close(); if (folder) rmSync(folder, { recursive: true });
    }
  });

  const take = async () => idle.pop() ?? fresh();
  const give = (worker: Worker) => { if (worker.alive()) idle.push(worker); };
  const rows = async (owner: string) => (await sql.query<Row>('SELECT * FROM media_generation_jobs WHERE owner_user_id=$1 ORDER BY id', [owner])).rows;

  interface Draft { id: string; request: string; file: string }
  /** One draft. They are worked on in the order of `place`. `stored`: its file is in Storage
   * and the row says where. `copied`: the provider has a copy that the row's receipt names. */
  async function draft(owner: string, place: number, { stored = false, copied = false, ...values }: Row = {}): Promise<Draft> {
    const id = `${place}${randomUUID().slice(1)}`, request = randomUUID(), path = `${owner}/${id}/output.${values.kind === 'video' ? 'mp4' : 'webp'}`;
    const row: Row = { id, owner_user_id: owner, client_request_id: randomUUID(), request_hash: 'a'.repeat(64), kind: 'image', model: 'synthetic', provider_input: { prompt: `${WISH} ${owner}` }, consent_version: 'v1', estimated_cost_usd: 0.01, state: 'ready',
      ...(stored && { storage_path: path }), ...(copied && { submission_started_at: new Date(), provider_receipt: { requestId: request, statusUrl: `https://api.higgsfield.ai/requests/${request}/status` } }), ...values };
    if (stored) providers.put(`${BUCKET}/${path}`); if (copied) providers.picture(request);
    // A new draft is announced over Realtime, which this database has not. No trigger, then.
    const client = await sql.connect();
    try { await client.query('BEGIN; SET LOCAL session_replication_role=replica'); await client.query(`INSERT INTO media_generation_jobs(${Object.keys(row)}) VALUES(${Object.keys(row).map((_, at) => `$${at + 1}`)})`, Object.values(row)); }
    finally { await client.query('COMMIT'); client.release(); }
    return { id, request, file: `${BUCKET}/${path}` };
  }
  interface Subject { user: string; generation: string; opts: { actorId: string; generation: string; reason: string }; request: string; picture: Draft; running: Draft; drafts: Draft[] }
  /** A draft of every kind. The person had deleted the last but one, and Storage had passed
   * over its file. */
  async function everyKind(user: string): Promise<Draft[]> {
    const drafts = [await draft(user, 0, { stored: true, copied: true }), await draft(user, 1, { state: 'running', copied: true }), await draft(user, 2, { kind: 'video', stored: true, provider_cleaned: true }), await draft(user, 3, { state: 'deleted', provider_cleaned: true }), await draft(user, 4, { state: 'queued' })];
    providers.put(drafts[3]!.file); return drafts;
  }
  /** An account that asked for its deletion, with content of its own and those drafts. */
  async function subject(): Promise<Subject> {
    const { user, generation, opts } = await h.requested(), drafts = await everyKind(user);
    for (const path of [...h.objects].filter(path => path.includes(`/${user}/`))) providers.put(path);
    return { user, generation, opts, request: (await h.receiptOf(generation)).deletion_request_id, picture: drafts[0]!, running: drafts[1]!, drafts };
  }
  const execute = (worker: Worker, s: Subject, ...stops: Stop[]) => worker.run<DeletionOutcome>('execute', [s.user, s.opts], ...stops);
  const alone = async (s: Subject, ...stops: Stop[]) => { const worker = await take(), outcome = (await execute(worker, s, ...stops).result)!; give(worker); return outcome; };
  /** A restarted worker and a competing one, at the same moment. */
  async function replay(s: Subject): Promise<DeletionOutcome[]> {
    const pair = [await take(), await take()], outcomes = await Promise.all(pair.map(worker => execute(worker, s).result));
    pair.forEach(give);
    return outcomes as DeletionOutcome[];
  }
  const ok = (outcomes: DeletionOutcome[]) => outcomes.filter(outcome => outcome.ok).length;
  const release = async (s: Subject) => assert.equal((await sql.query(`UPDATE user_deletion_requests SET status='failed',execution_token=NULL,execution_lease_expires_at=NULL,failure_code='execution_incomplete',retry_count=retry_count+1
    WHERE recovery_generation=$1 AND status='executing' AND execution_subject_id IS NULL`, [s.generation])).rowCount, 1);
  const leasesEnd = (s: Subject) => sql.query(`UPDATE media_generation_jobs SET lease_until=now()-interval '1 second' WHERE owner_user_id=$1 AND lease_until IS NOT NULL`, [s.user]);
  const leased = async (s: Subject) => (await sql.query('SELECT 1 FROM media_generation_jobs WHERE owner_user_id=$1 AND lease_until>now()', [s.user])).rowCount;
  /** Rows, files, and copies at the provider. */
  const left = async (s: Pick<Subject, 'user' | 'drafts'>) => [(await rows(s.user)).length, providers.objectsUnder(s.user).filter(file => file.startsWith(BUCKET)).length, s.drafts.filter(({ request }) => providers.hasPicture(request)).length];
  const asked = (draft: Draft) => providers.requests('generation.remove', draft.request);
  /** A request that may have arrived `hours` ago, and nobody knows. It is worked on last. */
  const unanswered = (s: Subject, hours: number) => draft(s.user, 5, { state: 'running', submission_started_at: new Date(Date.now() - hours * HOUR) });
  const later = (s: Subject, time: string) => sql.query(`UPDATE media_generation_jobs SET submission_started_at=submission_started_at-$2::interval WHERE owner_user_id=$1`, [s.user, time]);
  const stamp = async (s: Subject) => (await h.receiptOf(s.generation)).worker_version;
  const report = async (s: Subject) => { const worker = await take(), found = await worker.run<DeletionReconciliationResult>('report', [s.request, s.generation]).result; give(worker); assert.ok(found?.kind === 'ok'); return found.report; };

  /** The rule every case ends on. */
  async function assertGone(s: Subject, stamped = DELETION_WORKER_VERSION) {
    const receipt = await h.receiptOf(s.generation);
    assert.deepEqual([receipt.status, receipt.user_id, receipt.worker_version], ['completed', null, stamped]);
    assert.deepEqual([await left(s), providers.objectsUnder(s.user), await h.authPresent(s.user)], [[0, 0, 0], [], false]);
    for (const draft of [s.picture, s.running]) assert.equal(asked(draft).filter(({ applied }) => applied).length, 1, 'the provider deleted each copy, once');
    assert.deepEqual([await rows(neighbour), providers.objectsUnder(neighbour), providers.hasPicture(theirs.request), asked(theirs)], [untouched, [theirs.file], true, []], 'nobody else lost anything');
  }
  /** It stopped at the drafts and the administrator reads why. What comes after them is as it
   * was, and another attempt may start. */
  async function assertStopped(s: Subject, outcome: DeletionOutcome, why: RegExp, stamped = DELETION_WORKER_VERSION) {
    assert.deepEqual([outcome.ok, outcome.steps.at(-1)!.step, outcome.steps.at(-1)!.ok], [false, STEP, false]);
    assert.ok(outcome.warnings.some(text => /^AI drafts of this person, pictures or videos, are left — the account deletion is unfinished; retry is safe/.test(text) && why.test(text)), outcome.warnings.join('\n'));
    const told = erasureHoldRefusal(outcome)!; assert.match(told, why); assert.match(told, /This attempt already erased content, so the account can no longer be recovered/);
    const receipt = await h.receiptOf(s.generation), { posts, stories, auth } = await h.content(s.user);
    assert.deepEqual([receipt.status, receipt.worker_version, posts, stories, auth], ['failed', stamped, 2, 1, 1], 'nothing after it has gone');
    const { phase, nextAction } = await report(s); assert.deepEqual([phase, nextAction], ['failed', 'review_and_execute']);
  }

  it('takes every draft with its file and the copy at the provider, and the words of the request are nowhere any more', async () => {
    const s = await subject(), words = `${WISH} ${s.user}`;
    const everywhere = async () => (await db.query<Row>(`SELECT c.oid::regclass::text AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_%'
      AND (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %s t WHERE t::text LIKE %L', c.oid::regclass, '%${words}%'), false, true, '')))[1]::text<>'0' ORDER BY 1`)).map(row => row.name);
    assert.deepEqual([await left(s), await everywhere()], [[5, 3, 2], ['media_generation_jobs']], 'the search finds what is there');
    const outcome = await alone(s), at = outcome.steps.findIndex(({ step }) => step === STEP);
    assert.deepEqual([outcome.ok, outcome.warnings, outcome.steps[at - 1]!.step, outcome.steps[at]], [true, [], 'erase_account_composer_uploads', { step: STEP, ok: true, count: 5 }]);
    await assertGone(s); assert.deepEqual(await everywhere(), []);
    assert.deepEqual([asked(s.picture).length, asked(s.running).length], [1, 1]);
  });
  it('nothing else would take the rows: an identity can go, and they stay', async () => {
    const user = (await db.seedUser('erasure-cascade')).id; await draft(user, 0);
    await sql.query('DELETE FROM auth.users WHERE id=$1', [user]);
    assert.deepEqual([await h.authPresent(user), (await rows(user)).length], [false, 1]); await sql.query('DELETE FROM media_generation_jobs WHERE owner_user_id=$1', [user]);
  });

  // ── Killed around each outside effect, for the first draft and at the end ───
  const remove = (at: Stop['at'], nth = 3) => ({ call: 'storage.remove', nth, at }); // two removals of other files come first
  const points: Array<{ name: string; stop: Omit<Stop, 'then'>; then: number[]; held: boolean }> = [
    { name: 'before the first draft is taken', stop: { call: CLAIM, at: 'before' }, then: [5, 3, 2], held: false },
    { name: 'once the first draft is taken', stop: { call: CLAIM, at: 'after' }, then: [5, 3, 2], held: true },
    { name: 'before its file is removed', stop: remove('before'), then: [5, 3, 2], held: true },
    { name: 'after its file was removed', stop: remove('after'), then: [5, 2, 2], held: true },
    { name: 'before the provider is asked', stop: { call: 'generation.remove', at: 'before' }, then: [5, 2, 2], held: true },
    { name: 'after the provider deleted its copy', stop: { call: 'generation.remove', at: 'after' }, then: [5, 2, 1], held: true },
    { name: 'before its row is deleted', stop: { call: ROW, at: 'before' }, then: [5, 2, 1], held: true },
    { name: 'after its row was deleted', stop: { call: ROW, at: 'after' }, then: [4, 2, 1], held: false },
    { name: 'after the file that no row names was removed', stop: remove('after', 6), then: [2, 0, 0], held: true },
    { name: 'after the last row was deleted', stop: { call: ROW, nth: 5, at: 'after' }, then: [0, 0, 0], held: false },
  ];
  for (const { name, stop, then, held } of points) it(`dies ${name}: nothing is left without its row, and one of two replays finishes`, async () => {
    const s = await subject(), worker = await take();
    assert.equal(await execute(worker, s, { ...stop, then: 'die' }).result, null); assert.equal(worker.alive(), false);
    assert.deepEqual(await left(s), then);
    const kept = await rows(s.user), files = providers.objectsUnder(s.user).filter(file => file.startsWith(BUCKET));
    for (const { id, file, request } of s.drafts) if (files.includes(file) || providers.hasPicture(request)) assert.ok(kept.some(row => row.id === id), 'what is left still has its row');
    assert.equal(await leased(s), held ? 1 : 0);
    await release(s);
    if (held) {
      // The dead worker still has its lease. The other drafts go, and the deletion stops for this one.
      const outcomes = await replay(s), stopped = outcomes.filter(({ steps }) => steps.at(-1)!.step === STEP); assert.ok(stopped.length > 0);
      for (const outcome of stopped) await assertStopped(s, outcome, /still holds it.*in a few minutes/);
      assert.deepEqual([ok(outcomes), (await rows(s.user)).length], [0, 1]);
      await leasesEnd(s);
    }
    assert.equal(ok(await replay(s)), 1); await assertGone(s);
  });

  // ── The provider ──────────────────────────────────────────────────────────
  for (const [mode, name, why] of [
    ['running', 'is still making the picture', /still making one of these drafts/], ['refuse', 'is unavailable', /did not confirm that it deleted its copy of a draft/], ['reject', 'has a limit', /did not confirm/], ['lost', 'does what it is asked and the answer is lost', /did not answer/],
    ['deny', 'does not know the request', /does not know the request for a draft, or it belongs to another account/], ['vague', 'does what it is asked and does not say so', /did not confirm/],
  ] as Array<[ProviderFault['mode'], string, RegExp]>) it(`a provider that ${name} stops the deletion there, and the next attempt asks again and finishes`, async () => {
    const s = await subject(); providers.fail('generation.remove', s.picture.request, mode);
    const first = await alone(s);
    await assertStopped(s, first, why); assert.ok((await rows(s.user)).some(row => row.id === s.picture.id && row.provider_receipt.requestId === s.picture.request && row.lease_until === null), 'the row that names the copy is there, and free');
    assert.equal((await left(s))[1], 0, 'every file went all the same');
    assert.equal(ok(await replay(s)), 1); await assertGone(s); assert.equal(asked(s.picture).length, 2);
  });
  it('a server where the provider is not set up asks nobody and stops, and one where it is finishes', async () => {
    const s = await subject(), worker = await take(); await worker.run('settings', [{ HIGGSFIELD_CREDENTIALS: null }]).result;
    await assertStopped(s, (await execute(worker, s).result)!, /not set up on this server/);
    assert.deepEqual([await left(s), asked(s.picture).length], [[2, 0, 2], 0]);
    await worker.run('settings', [SETTINGS]).result; give(worker);
    assert.equal(ok(await replay(s)), 1); await assertGone(s);
  });
  it('a film that the provider is still making after a week goes, and the receipt says so', async () => {
    const s = await subject(), film = await draft(s.user, 6, { kind: 'video', stored: true, copied: true, submission_started_at: new Date(Date.now() - (7 * 24 - 1) * HOUR) });
    for (const _ of [1, 2]) providers.fail('generation.remove', film.request, 'running');
    await assertStopped(s, await alone(s), /still making one of these drafts/); assert.deepEqual((await rows(s.user)).map(row => row.id), [film.id]);
    await later(s, '1 hour'); const last = await alone(s); assert.deepEqual([last.ok, last.warnings, asked(film).length], [true, [GENERATED_COPY_LEFT], 2]);
    await assertGone(s, MARKED); assert.ok((await report(s)).reasons.includes('generated-copy-unconfirmed'));
  });
  it('a request whose answer was lost is waited for a whole day and never sent again, and then the receipt says what nobody could ask', async () => {
    const s = await subject(), lost = await unanswered(s, 1), never: Stop = { call: 'generation.other', at: 'before', then: 'die' }, why = /for a draft was lost.* After .* GMT an attempt goes on even if the AI provider has confirmed nothing/;
    await assertStopped(s, await alone(s, never), why); assert.deepEqual((await rows(s.user)).map(row => row.id), [lost.id]);
    await later(s, '22 hours 55 minutes'); await assertStopped(s, await alone(s, never), why);
    await later(s, '5 minutes');
    const last = await alone(s, never); assert.deepEqual([last.ok, last.warnings, last.steps.find(({ step }) => step === STEP)!.count], [true, [GENERATED_COPY_LEFT], 1]);
    await assertGone(s, MARKED); assert.equal(asked(lost).length, 0);
    const { nextAction, reasons, decisionNeeded } = await report(s); assert.deepEqual([nextAction, reasons], ['check_and_close', ['generated-copy-unconfirmed']]); assert.match(decisionNeeded!, /only the provider can tell/);
    const open = (await openReceipts(db.client, 199))!.receipts.find(({ id }) => id === s.request); assert.deepEqual([open?.marks, open?.fileCount], [['generated-copy-unconfirmed'], 0], 'an administrator is led to it');
  });

  // ── The mark is on the receipt before the row goes ─────────────────────────
  // The receipt is written once at the start of an attempt, and the second time for the mark.
  for (const [name, stop, marked] of [
    ['before the mark is stored', { call: RECEIPT, nth: 2, at: 'before' }, false], ['after the mark was stored', { call: RECEIPT, nth: 2, at: 'after' }, true], ['after the mark, before the row is deleted', { call: ROW, nth: 6, at: 'before' }, true],
  ] as Array<[string, Omit<Stop, 'then'>, boolean]>) it(`dies ${name}: the row is there, and the receipt ends with the mark`, async () => {
    const s = await subject(), lost = await unanswered(s, 24), worker = await take();
    assert.equal(await execute(worker, s, { ...stop, then: 'die' }).result, null);
    assert.deepEqual([(await rows(s.user)).map(row => row.id), await stamp(s)], [[lost.id], marked ? MARKED : DELETION_WORKER_VERSION]);
    await release(s); await leasesEnd(s);
    assert.equal(ok(await replay(s)), 1); await assertGone(s, MARKED);
  });
  for (const [name, at] of [['that cannot be stored', 'before'], ['whose answer is lost', 'after']] as const) it(`a mark ${name} keeps the row and stops the deletion, and the next attempt finishes`, async () => {
    const s = await subject(), lost = await unanswered(s, 24);
    const first = await alone(s, { call: RECEIPT, nth: 2, at, then: 'fail' });
    await assertStopped(s, first, /could not be written on the receipt\. The record of the draft was kept/); assert.deepEqual([(await rows(s.user)).map(row => row.id), first.warnings.includes(GENERATED_COPY_LEFT)], [[lost.id], false]);
    assert.equal(ok(await replay(s)), 1); await assertGone(s, MARKED);
  });
  it('a draft that went with a mark leaves it to every later attempt', async () => {
    const s = await subject(); await unanswered(s, 24); providers.fail('generation.remove', s.picture.request, 'running');
    const first = await alone(s); await assertStopped(s, first, /still making one of these drafts/, MARKED); assert.deepEqual([(await rows(s.user)).map(row => row.id), first.warnings.includes(GENERATED_COPY_LEFT)], [[s.picture.id], true]);
    assert.ok((await report(s)).reasons.includes('generated-copy-unconfirmed'));
    const last = await alone(s); assert.deepEqual([last.ok, last.warnings.length], [true, 1]); assert.match(last.warnings[0]!, /^An earlier attempt removed the record of an AI draft/); await assertGone(s, MARKED);
  });

  // ── Beside the generation worker ──────────────────────────────────────────
  it('a draft the generation worker is busy with is left to it, and an event for one that went is finished work', async () => {
    const s = await subject(), busy = await take(), working = busy.run('deliver', [s.picture.id], { call: 'generation.remove', at: 'before', then: 'pause' });
    await working.paused; const [held] = await rows(s.user);
    await assertStopped(s, await alone(s), /working on one of these drafts/); assert.deepEqual([await rows(s.user), await left(s)], [[held], [1, 1, 1]], 'not a column of it changed');
    working.resume(); await working.result; assert.deepEqual([(await rows(s.user))[0]!.provider_cleaned, asked(s.picture).length], [true, 1]);
    assert.equal(ok(await replay(s)), 1); await assertGone(s);
    for (const { id } of s.drafts) assert.equal(await busy.run('deliver', [id]).result, null); give(busy); // it would throw for one that somebody holds
  });
  it('a draft that arrives after the step keeps the identity, and the next attempt takes it', async () => {
    const s = await subject(), worker = await take(), run = execute(worker, s, { call: 'PATCH profiles', at: 'before', then: 'pause' });
    await run.paused; assert.deepEqual(await left(s), [0, 0, 0]); await draft(s.user, 0, { state: 'queued' }); run.resume();
    const outcome = (await run.result)!; give(worker);
    assert.deepEqual([outcome.ok, outcome.steps.at(-1)!.step, await h.authPresent(s.user), providers.requests('auth.delete', s.user).length], [false, 'confirm_account_media_before_auth', true, 0]);
    assert.match(erasureHoldRefusal(outcome)!, /was made while this attempt ran.*takes it as well/); assert.equal(ok(await replay(s)), 1); await assertGone(s);
  });
  it('and so does one that arrives after the last look, while the folders are read', async () => {
    const s = await subject(), worker = await take(), run = execute(worker, s, { call: 'storage.list', at: 'before', then: 'pause' });
    await run.paused; await draft(s.user, 0, { state: 'queued' }); run.resume();
    const outcome = (await run.result)!; give(worker);
    assert.deepEqual([outcome.ok, outcome.steps.at(-1)!.step, (await h.receiptOf(s.generation)).status, await h.authPresent(s.user), providers.requests('auth.delete', s.user).length], [false, 'prepare_auth_deletion', 'failed', true, 0], 'the one request to remove the identity was not spent');
    assert.match(erasureHoldRefusal(outcome)!, /was made while this attempt ran.*takes it as well/); assert.equal(ok(await replay(s)), 1); await assertGone(s);
  });
  it('removal of the content alone takes the drafts, and leaves the account', async () => {
    const user = (await db.seedUser('erasure-content')).id, drafts = await everyKind(user), worker = await take();
    const outcome = (await worker.run<DeletionOutcome>('execute', [user, { actorId: null, contentOnly: true }]).result)!; give(worker);
    assert.deepEqual([outcome.steps.filter(({ ok }) => !ok), outcome.steps.find(({ step }) => step === STEP), await left({ user, drafts }), await h.authPresent(user)], [[], { step: STEP, ok: true, count: 5 }, [0, 0, 0], true]);
  });
});

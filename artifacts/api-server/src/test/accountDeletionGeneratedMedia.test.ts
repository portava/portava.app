/** What an account deletion does with the pictures and videos that an AI provider made for
 * the person (services/accountDeletion/generatedMedia.ts).
 *
 * The rows are in a real PostgreSQL (PGlite) with the real migration 4025, behind the real
 * supabase-js client. The adapter of the provider is the real one. Stand-ins are only the
 * network behind it, and Storage, which answers as it was measured (storageAddress.ts).
 * Every case looks at the rows, the files and the provider afterwards. A whole deletion,
 * with real processes that are killed, is in db/accountDeletionGeneratedMedia.db.test.ts. */
import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import { Redis } from 'ioredis';
import { logger } from '../lib/logger.js';
import { GENERATION_BUCKET, GenerationError, HiggsfieldProvider, models } from '../lib/media/generation/higgsfield.js';
import { processGenerationJob } from '../lib/media/generation/service.js';
import { deliver, DELIVERY_TRIES, generationWorkerReport, pauseAfterTry, startHiggsfieldGenerationWorker } from '../lib/media/generation/worker.js';
import { _setTestServiceClient } from '../lib/supabase.js';
import { generationWebhookHandler } from '../routes/mediaGenerationWebhook.js';
import { executeAccountDeletion } from '../services/accountDeletion/AccountDeletionService.js';
import { GENERATED_DRAFT_MADE } from '../services/accountDeletion/erasureHolds.js';
import { assertNoGeneratedMedia, eraseGeneratedMedia, PROVIDER_KEEPS_MS, PROVIDER_MAKES_MS } from '../services/accountDeletion/generatedMedia.js';
import { GENERATED_COPY_LEFT } from '../services/accountDeletion/receiptEvidence.js';
import type { PressedDb } from './db/pressedLayoverDb.js';
import { lit, makeBridge, type BridgeEngine, type BridgeFault } from './db/postgrestSqlBridge.js';
import { interruptionHarness, nth, type Fault, type Row } from './helpers/accountDeletionInterruption.js';
import { awaitLoggerTransportReady } from './helpers/loggerTransportReady.js';
import { enableSyntheticDeletion } from './helpers/permanentDeletionRollout.js';
import { OBJECT_MISSING } from './helpers/storageAddress.js';

const ENV = { HIGGSFIELD_CREDENTIALS: 'test-id:test-secret', HIGGSFIELD_OUTPUT_HOSTS: 'media.example.com', HIGGSFIELD_DATA_POLICY_REVIEWED: 'true',
  HIGGSFIELD_WEBHOOK_BASE_URL: 'https://app.example.com', HIGGSFIELD_WEBHOOK_SECRET: `whsec_${Buffer.alloc(32, 7).toString('base64')}`, REDIS_URL: 'redis://127.0.0.1:6379' };
const WISH = 'SYNTHETIC a wish in their own words', CLAIM = 'rpc/media_generation_claim', ROWS = 'media_generation_jobs', MINUTE = 60_000, HOUR = 60 * MINUTE;
const MIGRATION = readFileSync(new URL('../migrations/4025_higgsfield_generation_jobs.sql', import.meta.url), 'utf8');
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('pictures and videos an AI provider made, when their owner is deleted', () => {
  enableSyntheticDeletion();
  const db = new PGlite(), logged: string[] = [], secrets = new Set<string>([WISH]);
  const engine: BridgeEngine = {
    query: async sql => (await db.query<Row>(sql)).rows,
    request: (statements, role, claims) => db.transaction(async tx => {
      await tx.exec(`SET LOCAL ROLE ${role}; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let last: { rows: unknown[] } = { rows: [] };
      for (const statement of statements) last = await tx.query(statement);
      const value = last.rows[0] && Object.values(last.rows[0])[0];
      return typeof value === 'string' ? value : JSON.stringify(value ?? null);
    }) as Promise<string>,
  };
  const bridge = makeBridge(engine, { url: 'http://generated-media.invalid', tokens: () => ({}) });
  const h = interruptionHarness({ client: bridge.client, query: engine.query, exec: async (sql: string) => { await db.exec(sql); } } as unknown as PressedDb, randomUUID());
  before(async () => {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA realtime; CREATE TABLE realtime.messages(topic text,extension text);
      CREATE FUNCTION realtime.send(jsonb,text,text,boolean) RETURNS void LANGUAGE sql AS 'SELECT'; CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql AS 'SELECT NULL::text';
      CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid'; CREATE TABLE public.feature_flags(flag text PRIMARY KEY,enabled boolean);
      CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      CREATE TABLE public.profiles(id uuid PRIMARY KEY,account_status text); CREATE TABLE public.user_account_states(user_id uuid CONSTRAINT user_account_states_user_id_fkey REFERENCES public.profiles(id),state text,expires_at timestamptz);
      GRANT SELECT ON public.feature_flags,public.profiles,public.user_account_states TO service_role; GRANT USAGE ON SCHEMA realtime TO service_role;`);
    await db.exec(MIGRATION); await awaitLoggerTransportReady(); // some cases stop the clock
    for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) mock.method(logger, level, (...line: unknown[]) => { logged.push(JSON.stringify(line)); });
  });
  after(async () => { mock.restoreAll(); await db.close(); });

  /** The provider: the requests it knows, the copies it has, what it was asked, and what it
   * says instead of the usual answer the next time it is asked for a copy. It says "deleted"
   * again for one that was deleted before. */
  const known = new Set<string>(), copies = new Set<string>(), asked: string[] = [], says = new Map<string, Array<() => Response>>();
  const network = (async (url: string, init: RequestInit) => {
    const [, id] = /^https:\/\/api\.higgsfield\.ai\/requests\/([0-9a-f-]{36})$/.exec(url) ?? [];
    asked.push(`${init.method} ${id ?? 'something else'}`);
    const instead = says.get(id!)?.shift();
    if (instead) return instead();
    if (init.method !== 'DELETE' || !known.has(id!)) return json({ detail: 'Not found' }, 404);
    copies.delete(id!); return json({ request_id: id, status: 'deleted' });
  }) as unknown as typeof fetch;
  const provider = new HiggsfieldProvider(ENV, network);
  const asks = (request: string) => asked.filter(line => line.includes(request)).length;

  interface Draft { id: string; request: string; path: string; file: string }
  /** One draft. `stored`: its file is in Storage and the row says where. `copied`: the
   * provider has a copy, and the row has the receipt that names it. */
  async function draft(owner: string, { stored = false, copied = false, ...values }: Row = {}): Promise<Draft> {
    const id = randomUUID(), request = randomUUID(), path = `${owner}/${id}/output.${values.kind === 'video' ? 'mp4' : 'webp'}`, file = `${GENERATION_BUCKET}/${path}`;
    const row: Row = { id, owner_user_id: owner, client_request_id: randomUUID(), request_hash: 'a'.repeat(64), kind: 'image', model: 'synthetic', provider_input: { prompt: WISH }, consent_version: 'v1', estimated_cost_usd: 0.01, state: 'ready',
      ...(stored && { storage_path: path }), ...(copied && { submission_started_at: ago(MINUTE), provider_receipt: receipt(request) }), ...values };
    if (stored) h.objects.add(file); if (copied) { copies.add(request); known.add(request); }
    await db.query(`INSERT INTO media_generation_jobs(${Object.keys(row)}) VALUES(${Object.keys(row).map((_, at) => `$${at + 1}`)})`, Object.values(row).map(value => value && typeof value === 'object' ? JSON.stringify(value) : value));
    for (const secret of [owner, id, request]) secrets.add(secret);
    return { id, request, path, file };
  }
  const receipt = (request: string) => ({ requestId: request, statusUrl: `https://api.higgsfield.ai/requests/${request}/status` });
  const rows = async (owner: string) => (await db.query<Row>(`SELECT * FROM media_generation_jobs WHERE owner_user_id='${owner}' ORDER BY id`)).rows;
  const set = (draft: { id: string }, change: string) => db.exec(`UPDATE media_generation_jobs SET ${change} WHERE id='${draft.id}'`);
  /** Two minutes later. */
  const leasesEnd = (owner: string) => db.exec(`UPDATE media_generation_jobs SET lease_until=now()-interval '1 second' WHERE owner_user_id='${owner}' AND lease_until IS NOT NULL`);
  /** What is left of a person: rows, files, and copies that the provider still has. */
  const left = async (owner: string, ...drafts: Draft[]) => [(await rows(owner)).length, [...h.objects].filter(file => file.includes(owner)).length, drafts.filter(({ request }) => copies.has(request)).length];

  /** `marked`: how often it asked for the mark on the receipt. */
  interface Attempt { went: number | null; marked: number; why: string | null; calls: string[] }
  const down = { data: null, error: { status: 503, message: 'unavailable' } };
  /** One attempt. `pause` runs before a call to the database or to Storage, `fault` changes
   * one of them, and `unread` is the list or the question (from 1) that gets a 500. With
   * `unmarked` the receipt cannot be written. From the call for which `dies` says yes, nothing
   * this process tries reaches anybody. Whatever the attempt says or logs is searched for
   * everything private. */
  async function attempt(owner: string, { fault, pause, storage, by = provider, unread, unmarked, dies }: { fault?: Fault; pause?: Parameters<typeof h.worker>[2]; storage?: any; by?: Pick<HiggsfieldProvider, 'remove'>; unread?: number; unmarked?: boolean; dies?: (call: string, index: number) => boolean } = {}): Promise<Attempt> {
    const worker = h.worker(owner, fault, pause), calls: string[] = []; let dead = false, marked = 0; logged.length = 0;
    const reaches = (call: string) => { dead ||= dies?.(call, calls.length) ?? false; if (!dead) calls.push(call); return !dead; };
    const gate: BridgeFault = ({ method, target }) => { const call = target.startsWith('rpc/') ? target : `${method} ${target}`;
      return reaches(call) && !(call === `GET ${ROWS}` && calls.filter(made => made === call).length === unread) ? null : { status: 500, body: { code: 'XX000', message: `Synthetic 500 for ${owner}: ${WISH}` } }; }; // what a database says can hold anything
    const places = storage ?? worker.client.storage, gated = { getBucket: (id: string) => places.getBucket(id), from: (bucket: string) => { const api = places.from(bucket);
      return { info: (name: string) => api.info(name), remove: async (names: string[]) => reaches('storage.remove') ? api.remove(names) : down }; } };
    const client = new Proxy(worker.client, { get: (target, key) => key === 'storage' ? gated : Reflect.get(target, key) });
    bridge.faults.push(gate);
    try {
      const mark = async () => { if (!reaches('mark') || unmarked) throw new Error('Media event erasure unconfirmed'); marked++; };
      const [went, why] = await eraseGeneratedMedia(client, owner, mark, { remove: async (receipt: any) => { if (!reaches('provider')) throw new GenerationError('provider_transport_failed', true); return by.remove(receipt); } } as HiggsfieldProvider)
        .then(count => [count, null] as const, error => [null, String(error.message)] as const);
      for (const text of [why ?? '', ...logged]) for (const secret of secrets) assert.equal(text.includes(secret), false, 'neither the reason nor a log line says which draft it was');
      return { went, marked, why, calls };
    } finally { bridge.faults.splice(bridge.faults.indexOf(gate), 1); }
  }
  const done = (went: number): Omit<Attempt, 'calls'> => ({ went, marked: 0, why: null });
  const outcome = ({ calls: _, ...rest }: Attempt) => rest;

  it('every draft goes, whatever its state, with its file and the copy at the provider, and nobody else loses anything', async () => {
    const [me, other] = [randomUUID(), randomUUID()], cleaned = { provider_cleaned: true, provider_receipt: receipt(randomUUID()) };
    const open = [await draft(me, { stored: true, copied: true }), await draft(me, { kind: 'video', stored: true, copied: true }), await draft(me, { state: 'running', copied: true }), await draft(me, { state: 'failed', copied: true }), await draft(me, { state: 'blocked', copied: true, delete_requested: true })];
    for (const values of [{ stored: true, ...cleaned }, { state: 'queued' }, { state: 'queued', delete_requested: true }, { state: 'deleted', ...cleaned }, { state: 'deleted', provider_cleaned: true }, { state: 'failed', provider_cleaned: true }]) await draft(me, values);
    const theirs = await Promise.all([draft(other, { stored: true, copied: true }), draft(other, { state: 'queued' }), draft(other, { stored: true, ...cleaned })]), before = await rows(other);
    assert.deepEqual(outcome(await attempt(me)), done(11));
    assert.deepEqual(await left(me, ...open), [0, 0, 0]);
    for (const { request } of open) assert.equal(asks(request), 1, 'the provider was asked once for each copy it had');
    assert.equal(asks(cleaned.provider_receipt.requestId), 0, 'and not for one it had already deleted');
    assert.deepEqual([await rows(other), await left(other, ...theirs), theirs.map(({ request }) => asks(request))], [before, [3, 2, 1], [0, 0, 0]]);
    assert.deepEqual(outcome(await attempt(me)), done(0), 'again, there is nothing to do');
  });
  it('the file goes first, then the copy at the provider, and the row last', async () => {
    const me = randomUUID(), mine = await draft(me, { stored: true, copied: true }), seen: unknown[] = [];
    const { calls } = await attempt(me, { pause: async call => { seen.push([call, ...await left(me, mine)]); } });
    assert.deepEqual(calls, [`GET ${ROWS}`, CLAIM, 'storage.remove', 'provider', `DELETE ${ROWS}`, `GET ${ROWS}`, `GET ${ROWS}`]);
    assert.deepEqual(seen.slice(2, 5), [['storage.remove', 1, 1, 1], [`DELETE ${ROWS}`, 1, 0, 0], [`GET ${ROWS}`, 0, 0, 0]], 'rows, files and copies before each call');
  });
  it('a person without a draft costs one question', async () => {
    assert.deepEqual(await attempt(randomUUID()), { ...done(0), calls: [`GET ${ROWS}`] });
  });
  it('a draft the person had deleted before has lost its path, and a file that Storage passed over then goes now', async () => {
    const me = randomUUID(), tombstones = [await draft(me, { state: 'deleted', provider_cleaned: true }), await draft(me, { state: 'deleted', kind: 'video', provider_cleaned: true })];
    for (const { file } of tombstones) h.objects.add(file);
    assert.deepEqual([outcome(await attempt(me)), await left(me)], [done(2), [0, 0, 0]]);
  });

  // ── The lease ─────────────────────────────────────────────────────────────
  it('a draft that somebody works on stays as it is, the others go, and it goes when the lease has ended', async () => {
    const me = randomUUID(), busy = await draft(me, { stored: true, copied: true }), free = await draft(me, { stored: true, copied: true });
    await set(busy, `lease_until=now()+interval '30 seconds', lease_token=gen_random_uuid()`); const [before] = (await rows(me)).filter(({ id }) => id === busy.id);
    const first = await attempt(me);
    assert.equal(first.went, null); assert.match(first.why!, /working on one of these drafts.*in a few minutes/);
    assert.deepEqual([await rows(me), await left(me, busy, free), asks(busy.request)], [[before], [1, 1, 1], 0]);
    await leasesEnd(me);
    assert.deepEqual([outcome(await attempt(me)), await left(me, busy)], [done(1), [0, 0, 0]]);
  });
  it('a draft that went after the list was read is no reason to stop, and one that cannot be read is no draft that went', async () => {
    const me = randomUUID(); await draft(me, { stored: true }); const [row] = await rows(me);
    assert.deepEqual(outcome(await attempt(me, { pause: async call => { if (call === CLAIM) await db.exec(`DELETE FROM media_generation_jobs WHERE id='${row!.id}'`); } })), done(0));
    const again = await draft(me, { stored: true }); await set(again, `lease_until=now()+interval '30 seconds'`);
    // The claim answers with nothing, and the question whether the row is still there gets no answer.
    assert.match((await attempt(me, { unread: 2 })).why!, /could not be read/); assert.deepEqual(await left(me), [1, 2, 0]);
  });
  it('a draft that cannot go yet is given back at once, unless the attempt was cut off', async () => {
    const me = randomUUID(), mine = await draft(me, { copied: true }), lease = async () => { const [row] = await rows(me); return [row!.lease_until, row!.lease_token]; };
    says.set(mine.request, [() => json({}, 409), () => json({}, 409), () => json({}, 409)]);
    let held: unknown[] = [];
    await attempt(me, { pause: async call => { if (call === `PATCH ${ROWS}`) held = await lease(); } });
    assert.ok(held.every(Boolean), 'it was held until then'); assert.deepEqual(await lease(), [null, null]);
    // Somebody else took it over in the meantime: it is theirs to give back.
    await attempt(me, { pause: async call => { if (call === `PATCH ${ROWS}`) await set(mine, `lease_token='${me}'`); } });
    assert.equal((await lease())[1], me); await leasesEnd(me);
    await attempt(me, { dies: call => call === `PATCH ${ROWS}` }); assert.ok((await lease()).every(Boolean));
  });
  it('a draft that could not be taken does not keep the others', async () => {
    const me = randomUUID(), mine = [await draft(me, { stored: true }), await draft(me, { stored: true }), await draft(me, { stored: true })];
    const { why, went } = await attempt(me, { fault: { mode: 'refused', at: nth(CLAIM, 2) } });
    assert.deepEqual([went, why, await left(me, ...mine)], [null, 'A draft, or the list of them, could not be read. Start the next attempt, which goes on.', [1, 1, 0]]);
    assert.deepEqual([outcome(await attempt(me)), await left(me)], [done(1), [0, 0, 0]]);
  });
  // The generation worker serves nobody while it waits for a draft, so none is held for long.
  for (const [call, name, why] of [[CLAIM, 'is asked for a draft', /could not be read/], [`DELETE ${ROWS}`, 'is told to delete the row', /could not be read/], [`PATCH ${ROWS}`, 'gets a draft back', /still making one of these drafts/]] as const) it(`a database that never answers when it ${name} is waited for five seconds`, async () => {
    const me = randomUUID(), mine = await draft(me, { copied: true }); if (call.startsWith('PATCH')) says.set(mine.request, [() => json({}, 409)]);
    let hangs!: () => void, ended: Attempt | undefined; const reached = new Promise<void>(go => { hangs = go; });
    mock.timers.enable({ apis: ['setTimeout'] });
    try { void attempt(me, { pause: async made => { if (made === call) { hangs(); await new Promise(() => {}); } } }).then(got => { ended = got; }); await reached; mock.timers.tick(5000); }
    finally { mock.timers.reset(); }
    await until('the attempt has ended', () => ended !== undefined); assert.match(ended!.why!, why); assert.equal((await rows(me)).length, 1);
  });
  it('a row that somebody else took over is not deleted under their hands', async () => {
    const me = randomUUID(), mine = await draft(me, { stored: true, copied: true });
    const { why } = await attempt(me, { pause: async call => { if (call === `DELETE ${ROWS}`) await set(mine, `lease_token=gen_random_uuid()`); } });
    assert.match(why!, /record of a draft was not confirmed removed/); assert.deepEqual(await left(me, mine), [1, 0, 0]);
    await leasesEnd(me); assert.deepEqual([outcome(await attempt(me)), await left(me, mine)], [done(1), [0, 0, 0]]);
  });

  // ── The provider ──────────────────────────────────────────────────────────
  /** The time after which a draft goes without a yes, as the administrator reads it. */
  const goesOn = (sent: number) => ` After ${new Date(sent + PROVIDER_KEEPS_MS).toUTCString()} an attempt goes on even if the AI provider has confirmed nothing: every request told it to delete what it made by itself, three hours after it was finished.`;
  const timeout = { remove: async () => { throw new GenerationError('provider_timeout', true); } }, notSetUp = (gap: keyof typeof ENV) => new HiggsfieldProvider({ ...ENV, [gap]: undefined }, network);
  const KEY = 'The AI provider refused the key of this server (HIGGSFIELD_CREDENTIALS) when it was asked to delete its copy of a draft. Whoever runs the server has to put it right, and then the next attempt asks again.';
  const NO_YES = 'The AI provider did not confirm that it deleted its copy of a draft. Start the next attempt later, which asks again.', SILENCE = 'The AI provider did not answer when it was asked to delete its copy of a draft. Start the next attempt later, which asks again.';
  const NOT_SET_UP = 'The AI provider is not set up on this server, so nobody could ask it to delete its copy of a draft. Whoever runs the server has to set it up, and then the next attempt asks.';
  /** Every way to get no yes. `asks`: whether the provider is reached. `marks`: whether the
   * receipt says so once the draft goes. */
  for (const [name, { answer, by, values, asks: reached = 1, marks = 1 }, why] of [
    ['lost its answer to the request', { values: { provider_receipt: null }, asks: 0 }, 'The answer to a request for a draft was lost, so nothing here names the copy that the AI provider may have.'],
    ['left a receipt that names nothing', { values: { provider_receipt: { requestId: 'x', statusUrl: 'https://evil.example/' } }, asks: 0 }, 'What was stored of the answer to a request for a draft cannot be used, so nothing here names the copy that the AI provider has.'],
    ['cannot be reached', { answer: () => { throw new TypeError('fetch failed'); } }, SILENCE], ['answers too late', { by: timeout, asks: 0 }, SILENCE],
    ['refuses the key', { answer: () => json({ detail: 'test-secret' }, 401) }, KEY], ['forbids it', { answer: () => json({}, 403) }, KEY],
    ['has a limit', { answer: () => json({}, 429) }, NO_YES], ['fails', { answer: () => json({}, 500) }, NO_YES], ['answers without a body', { answer: () => new Response(null, { status: 204 }) }, NO_YES],
    ['answers with a page', { answer: () => new Response('<html>', { headers: { 'content-type': 'text/html' } }) }, NO_YES], ['does not say that it deleted', { answer: () => json({ status: 'queued' }) }, NO_YES],
    ['has no key here', { by: notSetUp('HIGGSFIELD_CREDENTIALS'), asks: 0 }, NOT_SET_UP], ['has no queue here', { by: notSetUp('REDIS_URL'), asks: 0 }, NOT_SET_UP],
    ['does not know the request', { answer: () => json({ detail: 'Not found' }, 404), marks: 0 }, 'The AI provider does not know the request for a draft, or it belongs to another account there. If this server had another key when the draft was made, only that one can ask for it.'],
  ] as Array<[string, { answer?: () => Response; by?: Pick<HiggsfieldProvider, 'remove'>; values?: Row; asks?: number; marks?: number }, string]>) it(`a provider that ${name} keeps the draft for a day, and then it goes${marks ? ' and the receipt gets a mark' : ''}`, async () => {
    const me = randomUUID(), sent = Date.now() - PROVIDER_KEEPS_MS + 2 * MINUTE, mine = await draft(me, { stored: true, copied: true, submission_started_at: new Date(sent).toISOString(), ...values }); await draft(me, { stored: true });
    if (answer) says.set(mine.request, [answer, answer]);
    assert.deepEqual(outcome(await attempt(me, { by })), { went: null, marked: 0, why: why + goesOn(sent) });
    assert.deepEqual([(await rows(me)).map(({ id, lease_until }) => [id, lease_until]), await left(me, mine), asks(mine.request)], [[[mine.id, null]], [1, 0, 1], reached], 'its file is gone, and so is the other draft');
    await set(mine, `submission_started_at=submission_started_at-interval '2 minutes'`);
    const last = await attempt(me, { by });
    assert.deepEqual([outcome(last), await left(me), asks(mine.request)], [{ went: 1, marked: marks, why: null }, [0, 0, 0], reached * 2], 'it was asked once more before the draft went');
    if (marks) assert.deepEqual(last.calls.slice(-4), ['mark', `DELETE ${ROWS}`, `GET ${ROWS}`, `GET ${ROWS}`], 'the mark comes first, and then the row goes');
  });
  it('a provider that says for a week that it is still making a draft holds it no longer, and it never goes without the mark', async () => {
    const me = randomUUID(), sent = Date.now() - PROVIDER_MAKES_MS + 2 * MINUTE, mine = await draft(me, { stored: true, copied: true, submission_started_at: new Date(sent).toISOString() }), busy = () => json({}, 409);
    says.set(mine.request, [busy, busy, busy, busy]);
    assert.deepEqual(outcome(await attempt(me)), { went: null, marked: 0, why: 'The AI provider is still making one of these drafts, and deletes nothing before it is done. Start the next attempt later.' }); assert.deepEqual(await left(me, mine), [1, 0, 1], 'its file here is gone');
    await set(mine, `submission_started_at=submission_started_at-interval '2 minutes'`);
    const kept = await attempt(me, { unmarked: true }); assert.match(kept.why!, /could not be written on the receipt\. The record of the draft was kept/); assert.deepEqual([kept.went, await left(me, mine)], [null, [1, 0, 1]], 'no mark, so it stays');
    const last = await attempt(me); assert.deepEqual([outcome(last), await left(me), asks(mine.request)], [{ went: 1, marked: 1, why: null }, [0, 0, 0], 3]);
    assert.deepEqual(last.calls.slice(-4), ['mark', `DELETE ${ROWS}`, `GET ${ROWS}`, `GET ${ROWS}`], 'the mark comes first, and then the row goes');
    assert.equal(PROVIDER_MAKES_MS, 7 * 86400000, 'the app gives a draft up after the same time (lib/media/generation/worker.ts)');
  });
  it('a provider that says yes the second time leaves no mark, however old the draft is', async () => {
    for (const sent of [ago(MINUTE), ago(PROVIDER_KEEPS_MS + HOUR), ago(PROVIDER_MAKES_MS - HOUR)]) {
      const me = randomUUID(), mine = await draft(me, { stored: true, copied: true, submission_started_at: sent }); says.set(mine.request, [() => json({}, 409)]);
      const first = await attempt(me); assert.deepEqual([first.went, first.marked, first.why], [null, 0, 'The AI provider is still making one of these drafts, and deletes nothing before it is done. Start the next attempt later.'], 'as long as it makes the picture it has nothing to delete, also after a day');
      assert.deepEqual([outcome(await attempt(me)), await left(me, mine), asks(mine.request)], [done(1), [0, 0, 0], 2]);
    }
  });
  it('a copy that was deleted before gets the same yes', async () => {
    const me = randomUUID(), mine = await draft(me, { stored: true, copied: true }); copies.delete(mine.request);
    assert.deepEqual([outcome(await attempt(me)), await left(me), asks(mine.request)], [done(1), [0, 0, 0], 1]);
  });
  it('a silent provider is asked once for the drafts that stay in any case, and once for each that goes', async () => {
    const me = randomUUID(), old = { stored: true, copied: true, submission_started_at: ago(PROVIDER_KEEPS_MS) }, recent = await Promise.all(Array.from({ length: 3 }, () => draft(me, { stored: true, copied: true }))), due = [await draft(me, old), await draft(me, old)]; const questions: string[] = [];
    const { went, marked, why } = await attempt(me, { by: { remove: async ({ requestId }) => { questions.push(requestId); throw new GenerationError('provider_timeout', true); } } });
    assert.deepEqual([went, marked, why!.startsWith(`${SILENCE} After `)], [null, 2, true], 'one reason is given once');
    assert.deepEqual([questions.filter(id => recent.some(({ request }) => request === id)).length, due.filter(({ request }) => questions.includes(request)).length, questions.length], [1, 2, 3]);
    assert.deepEqual([(await rows(me)).map(({ id }) => id), await left(me, ...recent)], [recent.map(({ id }) => id).sort(), [3, 0, 3]], 'and every file went');
    assert.deepEqual([outcome(await attempt(me)), await left(me, ...recent)], [done(3), [0, 0, 0]]);
  });
  it('a draft stays until its mark is on the receipt', async () => {
    const me = randomUUID(); await draft(me, { state: 'failed', submission_started_at: ago(PROVIDER_KEEPS_MS) }); await draft(me, { state: 'queued' });
    const { why } = await attempt(me, { unmarked: true });
    assert.match(why!, /could not be written on the receipt\. The record of the draft was kept\. Start the next attempt/); assert.deepEqual(await left(me), [1, 0, 0]);
    assert.deepEqual(outcome(await attempt(me)), { went: 1, marked: 1, why: null });
  });

  // ── A request whose answer was lost ───────────────────────────────────────
  it('a request whose answer was lost is never sent again, and the time it waits for does not move', async () => {
    const me = randomUUID(), sent = Date.now() - PROVIDER_KEEPS_MS + 2 * MINUTE, before = asked.length;
    // The worker says "cleaned" of a draft it gave up, although nobody asked the provider.
    const mine = [await draft(me, { state: 'running', submission_started_at: new Date(sent).toISOString() }), await draft(me, { state: 'failed', provider_cleaned: true, submission_started_at: new Date(sent - MINUTE).toISOString() })];
    const first = await attempt(me);
    assert.ok(first.why!.endsWith(goesOn(sent)), 'it names the later one of the two'); assert.deepEqual([first.went, first.marked, await left(me)], [null, 0, [2, 0, 0]]);
    assert.equal((await attempt(me)).why, first.why);
    for (const one of mine) await set(one, `submission_started_at=submission_started_at-interval '3 minutes'`);
    assert.deepEqual([outcome(await attempt(me)), await left(me)], [{ went: 2, marked: 2, why: null }, [0, 0, 0]]);
    assert.equal(asked.length, before, 'nothing was sent to the provider at any time');
  });
  it('a request that never reached the provider leaves nothing to wait for', async () => {
    const me = randomUUID(); await db.exec(`INSERT INTO feature_flags VALUES('higgsfield_generation_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true; INSERT INTO profiles VALUES('${me}','active')`);
    const refused = await draft(me, { state: 'queued', model: models.image.id }), [job] = (await db.query<any>(`SELECT * FROM media_generation_claim('${refused.id}')`)).rows;
    await processGenerationJob(bridge.client, job, ENV, new HiggsfieldProvider(ENV, (async () => json({ detail: 'no credits' }, 402)) as unknown as typeof fetch));
    assert.deepEqual((await rows(me)).map(row => [row.state, row.failure_code]), [['failed', 'provider_http_402']]); assert.deepEqual(outcome(await attempt(me)), done(1));
  });
  it('the wait is longer than what every request tells the provider', async () => {
    let told = 0; const request = randomUUID();
    await new HiggsfieldProvider(ENV, (async (_: string, init: RequestInit) => { told = Number((init.headers as Record<string, string>)['Hf-Expires-After']); return json({ request_id: request, status_url: receipt(request).statusUrl }); }) as unknown as typeof fetch).submit(randomUUID(), 'image', {});
    assert.equal(told, 3 * 60 * 60, 'the reasons speak of three hours'); assert.equal(PROVIDER_KEEPS_MS, 24 * HOUR, 'and it has to wait for its turn and be made before they begin: the document says a day');
  });
  it('the worker writes down when it sent a request last, not when it sent the first one', async () => {
    const me = randomUUID(), mine = await draft(me, { state: 'running', model: models.image.id, submission_started_at: ago(PROVIDER_KEEPS_MS) });
    await db.exec(`INSERT INTO feature_flags VALUES('higgsfield_generation_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true; INSERT INTO profiles VALUES('${me}','active')`);
    const [job] = (await db.query<any>(`SELECT * FROM media_generation_claim('${mine.id}')`)).rows, began = Date.now();
    await assert.rejects(processGenerationJob(bridge.client, job, ENV, { submit: async () => { throw new GenerationError('provider_timeout', true); } } as any));
    const [row] = await rows(me); assert.ok(row!.submission_started_at.getTime() >= began, 'the second request may have arrived as well');
    assert.match((await attempt(me)).why!, /for a draft was lost/); assert.deepEqual(await left(me), [1, 0, 0]);
  });

  // ── The file ──────────────────────────────────────────────────────────────
  it('a row that names any other file leaves that file, the provider and the row alone', async () => {
    const [me, other] = [randomUUID(), randomUUID()], theirs = await draft(other, { stored: true });
    for (const strange of [theirs.path, `${me}/${theirs.id}/output.webp`, `${me}/../${theirs.path}`, 'output.webp', '']) {
      const mine = await draft(me, { copied: true, storage_path: strange }); h.objects.add(`${GENERATION_BUCKET}/${strange}`);
      const removed = h.removals.length, { why } = await attempt(me);
      assert.match(why!, /names a file that is not where drafts are stored/);
      assert.deepEqual([h.removals.length, h.objects.has(`${GENERATION_BUCKET}/${strange}`), asks(mine.request), (await rows(me)).length], [removed, true, 0, 1], JSON.stringify(strange));
      await db.exec(`DELETE FROM media_generation_jobs WHERE id='${mine.id}'`);
    }
    for (const ending of ['output.png', 'output.webp.jpg', 'input.webp']) { const mine = await draft(me); await set(mine, `storage_path='${me}/${mine.id}/${ending}'`); assert.match((await attempt(me)).why!, /names a file/); await db.exec(`DELETE FROM media_generation_jobs WHERE id='${mine.id}'`); }
    assert.equal(h.objects.has(theirs.file), true);
  });
  it('a list that names a draft of somebody else takes nothing of it', async () => {
    const [me, other] = [randomUUID(), randomUUID()], theirs = await draft(other, { stored: true, copied: true });
    const wrong: BridgeFault = ({ method, target, params }) => method === 'GET' && target === ROWS && params.has('owner_user_id') && !params.has('id') ? { status: 200, body: [{ id: theirs.id }] } : null;
    let first = true; bridge.faults.push(asks => first && (first = false, wrong(asks)) || null);
    try { assert.match((await attempt(me)).why!, /names a file that is not where drafts are stored/); } finally { bridge.faults.pop(); }
    assert.deepEqual([await left(other, theirs), asks(theirs.request), (await rows(other))[0]!.lease_token], [[1, 1, 1], 0, null], 'and it was given back');
  });
  it('an id in capital letters is the same person', async () => {
    const me = randomUUID(); await draft(me, { stored: true });
    assert.deepEqual([outcome(await attempt(me.toUpperCase())), await left(me)], [done(1), [0, 0, 0]]);
  });
  const noBucket = { data: null, error: { ...OBJECT_MISSING, message: 'Bucket not found' } };
  const hangsUp = async () => { throw new Error('synthetic timeout'); };
  /** Storage that says this to a removal, to a question about a file, and about a bucket. */
  const storageSaying = (remove: object, info: object, bucket: (id: string) => object = id => ({ data: { id }, error: null })) => ({ getBucket: async (id: string) => bucket(id), from: () => ({ remove: async () => remove, info: async () => info }) });
  for (const [name, storage] of [
    ['refuses', storageSaying(down, { data: { id: 'x' }, error: null })], ['passes over the file', storageSaying({ data: [], error: null }, { data: { id: 'x' }, error: null })],
    ['cannot say whether it is gone', storageSaying({ data: [], error: null }, down)], ['shows this client no bucket at all', storageSaying(noBucket, noBucket, () => noBucket)],
    ['cannot say whether it has the bucket', storageSaying(noBucket, noBucket, id => id === GENERATION_BUCKET ? down : { data: { id }, error: null })],
    ['does not answer at all', { getBucket: hangsUp, from: () => ({ remove: hangsUp, info: hangsUp }) }],
  ] as const) it(`Storage that ${name} keeps the row and does not reach the provider, and the next attempt finishes`, async () => {
    const me = randomUUID(), mine = await draft(me, { stored: true, copied: true });
    const { why, went } = await attempt(me, { storage });
    assert.equal(went, null); assert.match(why!, /did not confirm that the file of a draft is gone/); assert.deepEqual([await left(me, mine), asks(mine.request)], [[1, 1, 1], 0]);
    assert.deepEqual([outcome(await attempt(me)), await left(me, mine)], [done(1), [0, 0, 0]]);
  });
  it('without the bucket there is no file, and the rest goes', async () => {
    const me = randomUUID(), mine = await draft(me, { copied: true });
    assert.deepEqual([outcome(await attempt(me, { storage: storageSaying(noBucket, noBucket, id => id === GENERATION_BUCKET ? noBucket : { data: { id }, error: null }) })), await left(me, mine)], [done(1), [0, 0, 0]]);
  });

  // ── The rows ──────────────────────────────────────────────────────────────
  it('without the table there is nothing to do, and a table that cannot be read is no empty one', async () => {
    const me = randomUUID(), mine = await draft(me, { stored: true });
    await db.exec('ALTER TABLE media_generation_jobs RENAME TO elsewhere');
    const absent = makeBridge(engine, { url: 'http://older-database.invalid', tokens: () => ({}) }).client;
    try { assert.equal(await eraseGeneratedMedia(absent, me, async () => assert.fail('nothing to mark'), provider), 0); await assertNoGeneratedMedia(absent, me); }
    finally { await db.exec('ALTER TABLE elsewhere RENAME TO media_generation_jobs'); }
    assert.deepEqual(await left(me), [1, 1, 0]);
    const { why, calls } = await attempt(me, { unread: 1 });
    assert.match(why!, /could not be read/); assert.deepEqual([calls, await left(me)], [[`GET ${ROWS}`], [1, 1, 0]]);
    await assert.rejects(eraseGeneratedMedia({ from: () => { const q: any = { select: () => q, eq: () => q, order: () => q, limit: async () => ({ data: null, error: null }) }; return q; } } as any, me, async () => assert.fail('nothing to mark'), provider), /could not be read/, 'an answer with neither rows nor an error');
    assert.match(logged.at(-1)!, /"code":"no rows"/, 'the log says why');
    assert.equal(h.objects.has(mine.file), true);
  });
  it('a refused deletion of the row stops, and a lost answer to one that happened does not', async () => {
    const me = randomUUID(); await draft(me, { stored: true });
    assert.match((await attempt(me, { fault: { mode: 'refused', at: nth(`DELETE ${ROWS}`) } })).why!, /record of a draft was not confirmed removed/); assert.deepEqual(await left(me), [1, 0, 0]);
    assert.deepEqual([outcome(await attempt(me, { fault: { mode: 'lost', at: nth(`DELETE ${ROWS}`) } })), await left(me)], [done(1), [0, 0, 0]]);
  });
  it('a draft that is added while the others go stops the deletion, now and just before the identity goes', async () => {
    const me = randomUUID(); await draft(me); let added: Promise<Draft> | undefined;
    // The smallest id there is, so the list that goes on after the last one cannot meet it.
    const first = await attempt(me, { pause: async call => { if (call === `DELETE ${ROWS}`) { added ??= draft(me, { state: 'queued' }); await set(await added, `id='00000000-0000-4000-8000-${me.slice(-12)}'`); } } });
    assert.match(first.why!, /added in the meantime/); assert.deepEqual(await left(me), [1, 0, 0]);
    await assert.rejects(assertNoGeneratedMedia(bridge.client, me), { message: GENERATED_DRAFT_MADE }); assert.deepEqual(outcome(await attempt(me)), done(1)); await assertNoGeneratedMedia(bridge.client, me);
    bridge.faults.push(({ target }) => target === ROWS ? { status: 500, body: { code: 'XX000', message: `Synthetic 500 ${me}` } } : null);
    try { await assert.rejects(assertNoGeneratedMedia(bridge.client, me), { message: GENERATED_DRAFT_MADE }, 'whoever cannot look has not seen that there is none'); } finally { bridge.faults.pop(); }
  });
  it('no draft is started after forty-five seconds, but one is in every attempt, and the next one goes on', async () => {
    const me = randomUUID(), mine = await Promise.all(Array.from({ length: 5 }, () => draft(me, { stored: true, copied: true }))); let clock = 0; const time = mock.method(performance, 'now', () => clock);
    const takes = (seconds: number) => ({ by: { remove: async (receipt: any) => { clock += seconds * 1000; await provider.remove(receipt); } } }), MORE = 'There are more drafts than one attempt takes, which is no fault. Continue: start the next attempt, which goes on with the rest.';
    try {
      assert.deepEqual([outcome(await attempt(me, takes(20))), await left(me, ...mine)], [{ went: null, marked: 0, why: MORE }, [2, 2, 2]], 'they were started after 0, 20 and 40 seconds');
      assert.deepEqual([outcome(await attempt(me, takes(50))), await left(me, ...mine)], [{ went: null, marked: 0, why: MORE }, [1, 1, 1]]);
      assert.deepEqual([outcome(await attempt(me, takes(50))), await left(me, ...mine)], [done(1), [0, 0, 0]]);
    } finally { time.mock.restore(); }
  });
  it('more drafts than one page holds all go, also past one that stays', async () => {
    const me = randomUUID(), other = randomUUID(); await draft(other, { stored: true });
    await db.exec(`INSERT INTO media_generation_jobs(owner_user_id,client_request_id,request_hash,kind,model,provider_input,consent_version,estimated_cost_usd,state,provider_cleaned) SELECT '${me}',gen_random_uuid(),'a','image','synthetic','{}','v1',0.01,'deleted',true FROM generate_series(1,203)`);
    const [first] = await rows(me); await db.exec(`UPDATE media_generation_jobs SET lease_until=now()+interval '5 minutes' WHERE id='${first!.id}'`);
    const { why, calls } = await attempt(me);
    assert.match(why!, /working on one of these drafts/); assert.deepEqual([(await rows(me)).map(({ id }) => id), await left(other)], [[first!.id], [1, 1, 0]]);
    assert.equal(calls.filter(call => call === `GET ${ROWS}`).length, 4, 'two pages, the end of the list, and the question about the one that stays');
    await leasesEnd(me); assert.deepEqual(outcome(await attempt(me)), done(1));
  });
  it('a second page that cannot be read is not the end of the list', async () => {
    const me = randomUUID();
    await db.exec(`INSERT INTO media_generation_jobs(owner_user_id,client_request_id,request_hash,kind,model,provider_input,consent_version,estimated_cost_usd,state,provider_cleaned) SELECT '${me}',gen_random_uuid(),'a','image','synthetic','{}','v1',0.01,'deleted',true FROM generate_series(1,203)`);
    const { why } = await attempt(me, { unread: 2 });
    assert.equal(why, 'A draft, or the list of them, could not be read. Start the next attempt, which goes on.'); assert.equal((await rows(me)).length, 3);
  });
  it('drafts that stay for different reasons are each named, and an answer that is missing for one does not keep the others or hold it', async () => {
    const me = randomUUID(), [busy, making, lost, unclear, free] = [await draft(me, { copied: true }), await draft(me, { copied: true }), await draft(me, { submission_started_at: ago(MINUTE) }), await draft(me, { copied: true }), await draft(me, { stored: true, copied: true })];
    await set(busy, `lease_until=now()+interval '30 seconds'`); says.set(making.request, [() => json({}, 409)]);
    // The deletion of one row gets no answer, and neither does the question whether it is gone.
    let failing = 0; const gate: BridgeFault = ({ method, target, params }) => { if (method === 'DELETE' && target === ROWS && params.get('id') === `eq.${unclear.id}`) failing = 1; else if (!(failing === 1 && method === 'GET' && target === ROWS)) return null; else failing = 2; return { status: 500, body: { code: 'XX000', message: 'Synthetic 500' } }; };
    bridge.faults.push(gate);
    try {
      const { why } = await attempt(me);
      for (const reason of [/working on one of these drafts/, /still making one of these drafts/, /The answer to a request for a draft was lost/, /could not be read/, /an attempt goes on even if/]) assert.match(why!, reason);
      assert.equal(failing, 2, 'both questions were asked');
      assert.deepEqual((await rows(me)).map(({ id }) => id).sort(), [busy, making, lost, unclear].map(({ id }) => id).sort());
      assert.deepEqual([(await rows(me)).find(({ id }) => id === unclear.id)!.lease_until, [...h.objects].some(file => file.includes(free.id))], [null, false], 'the unclear one is free again, and the last one is gone');
    } finally { bridge.faults.splice(bridge.faults.indexOf(gate), 1); }
  });
  it('two attempts at the same time take each draft once', async () => {
    const me = randomUUID(), mine = await Promise.all(Array.from({ length: 6 }, () => draft(me, { stored: true, copied: true })));
    await Promise.all([attempt(me), attempt(me)]);
    assert.deepEqual([await left(me, ...mine), mine.map(({ request }) => asks(request))], [[0, 0, 0], mine.map(() => 1)]);
  });
  it('an attempt that dies at any call leaves nothing without the row that names it, and the next one finishes', async () => {
    const plan = async (me: string) => [await draft(me, { stored: true, copied: true }), await draft(me, { state: 'queued' }), await draft(me, { state: 'deleted', provider_cleaned: true }), await draft(me, { state: 'failed', submission_started_at: ago(PROVIDER_KEEPS_MS) })];
    const whole = randomUUID(); await plan(whole); const { calls } = await attempt(whole); assert.equal(calls.length, 17);
    for (const [index, call] of calls.entries()) {
      const me = randomUUID(), mine = await plan(me), where = `dies before ${call} (${index})`; h.objects.add(mine[2]!.file);
      const cut = await attempt(me, { dies: (_, at) => at === index }); assert.equal(cut.went, null, where);
      const kept = await rows(me), unconfirmed = kept.some(row => row.id === mine[3]!.id);
      for (const { id, file, request } of mine) if (h.objects.has(file) || copies.has(request)) assert.ok(kept.some(row => row.id === id), `${where}: something is left that no row names`);
      if (!unconfirmed) assert.equal(cut.marked, 1, `${where}: it went without a mark`);
      await leasesEnd(me);
      assert.deepEqual([outcome(await attempt(me)), await left(me, ...mine)], [{ went: kept.length, marked: unconfirmed ? 1 : 0, why: null }, [0, 0, 0]], where);
    }
  });

  // ── In the deletion ───────────────────────────────────────────────────────
  /** Everything but the drafts is empty and says yes. */
  const service = (owner: string) => {
    const empty: any = { then: (done: (answer: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(done), maybeSingle: async () => ({ data: null, error: null }) }, ours = h.worker(owner).client;
    const query: any = new Proxy(empty, { get: (target, key) => key in target ? target[key] : () => query });
    return { from: (table: string) => table === ROWS ? ours.from(table) : query, rpc: (name: string, args: object) => name.startsWith('media_generation') ? ours.rpc(name, args) : Promise.resolve({ data: true, error: null }), storage: ours.storage, auth: ours.auth };
  };
  it('the step comes right after the uploads of drafts, stops the deletion while something is left, and says why', async () => {
    const me = randomUUID(), busy = await draft(me, { stored: true }); await set(busy, `lease_until=now()+interval '30 seconds'`);
    const stopped = await executeAccountDeletion(service(me), me, { actorId: null, contentOnly: true }), names = stopped.steps.map(({ step }) => step);
    assert.deepEqual([stopped.ok, names.slice(-2)], [false, ['erase_account_composer_uploads', 'erase_generated_media']], 'nothing comes after it');
    assert.equal(stopped.warnings.length, 1); assert.match(stopped.warnings[0]!, /^AI drafts of this person, pictures or videos, are left — the account deletion is unfinished; retry is safe\. The server is working on one of these drafts/);
    await leasesEnd(me); await draft(me, { state: 'failed', submission_started_at: ago(PROVIDER_KEEPS_MS) });
    const passed = await executeAccountDeletion(service(me), me, { actorId: null, contentOnly: true }), at = passed.steps.findIndex(({ step }) => step === 'erase_generated_media');
    assert.deepEqual([passed.steps[at], passed.steps.length > at + 10, await left(me)], [{ step: 'erase_generated_media', ok: true, count: 2 }, true, [0, 0, 0]], 'removal of content alone takes them as well');
    assert.deepEqual(passed.warnings.filter(text => /AI/.test(text)), [GENERATED_COPY_LEFT], 'without a receipt the reply is what says it');
  });

  // ── What still names a draft after it went: the queue, a timer, a callback ─
  it('an event for a draft that went is finished work, one for a draft somebody holds comes back, and an answer that cannot be read is neither', async () => {
    const me = randomUUID(), [gone, held, free] = [await draft(me), await draft(me), await draft(me, { provider_cleaned: true })];
    await db.exec(`DELETE FROM media_generation_jobs WHERE id='${gone.id}'`); await set(held, `lease_until=now()+interval '30 seconds'`); const before = await rows(me);
    await deliver(bridge.client, gone.id); assert.deepEqual(await rows(me), before);
    await assert.rejects(deliver(bridge.client, held.id), { code: 'generation_lease_busy', retryable: true }); assert.deepEqual(await rows(me), before);
    for (const unread of [CLAIM, ROWS]) {
      const gate: BridgeFault = ({ target }) => target === unread ? { status: 500, body: {} } : null; bridge.faults.push(gate);
      try { await assert.rejects(deliver(bridge.client, gone.id), { code: 'generation_queue_unavailable', retryable: true }, `${unread} cannot be read`); } finally { bridge.faults.pop(); }
    }
    const silent: any = { rpc: async () => ({ data: [], error: null }), from: () => ({ select: () => ({ eq: () => ({ limit: async () => ({ data: null, error: null }) }) }) }) };
    await assert.rejects(deliver(silent, gone.id), { code: 'generation_queue_unavailable' }, 'an answer with neither rows nor an error');
    await deliver(bridge.client, free.id); const now = (await rows(me)).find(({ id }) => id === free.id)!;
    assert.deepEqual([now.lease_until, now.lease_token], [null, null]); assert.ok(now.updated_at > before.find(({ id }) => id === free.id)!.updated_at, 'the worker still does its work');
  });
  /** The few commands of Redis that the consumer sends, over one stream in memory. */
  async function redis() {
    const waiting: string[][] = [], acknowledged: string[] = [], sockets = new Set<Socket>(); let last = 0, reader: (() => void) | undefined;
    const text = (value: string) => `$${Buffer.byteLength(value)}\r\n${value}\r\n`, list = (...items: string[]) => `*${items.length}\r\n${items.join('')}`;
    const add = (job: string) => { waiting.push([`${++last}-0`, job]); reader?.(); };
    async function answer([command, ...words]: string[]): Promise<string> {
      switch (command!.toUpperCase()) {
        case 'INFO': return text('redis_version:7.2.0\r\nloading:0\r\n');
        case 'XAUTOCLAIM': return list(text('0-0'), list(), list());
        case 'XREADGROUP': {
          if (waiting.length === 0) await new Promise<void>(go => { reader = go; });
          const [id, job] = waiting.shift()!;
          return list(list(text('stream'), list(list(text(id!), list(text('job'), text(job!))))));
        }
        case 'XADD': add(words.at(-1)!); return text(`${last}-0`);
        case 'XACK': acknowledged.push(words[2]!); return ':1\r\n';
        case 'XDEL': return ':1\r\n';
        default: return '+OK\r\n';
      }
    }
    const server = createServer(socket => {
      let heard = ''; sockets.add(socket); socket.on('error', () => {});
      socket.on('data', async chunk => {
        heard += chunk;
        // A command is a count, and then a length and a text for each of its words.
        for (let count = /^\*(\d+)\r\n/.exec(heard); count; count = /^\*(\d+)\r\n/.exec(heard)) {
          const parts = heard.slice(count[0].length).split('\r\n'), size = Number(count[1]) * 2;
          if (parts.length <= size) return;
          heard = parts.slice(size).join('\r\n'); socket.write(await answer(parts.slice(0, size).filter((_, at) => at % 2 === 1)));
        }
      });
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const close = async () => { for (const socket of sockets) socket.destroy(); server.close(); await once(server, 'close'); };
    return { url: `redis://127.0.0.1:${(server.address() as AddressInfo).port}`, add, added: () => last, acknowledged, waiting, close };
  }
  const until = async (what: string, yes: () => boolean) => { for (let tries = 0; !yes(); tries++) { assert.ok(tries < 400, what); await new Promise(go => setTimeout(go, 10)); } };
  /** The consumer of the queue is started by `run`, and has ended when this returns. */
  async function consuming(run: (queue: Awaited<ReturnType<typeof redis>>) => Promise<void>) {
    const queue = await redis(), kept = Object.keys(ENV).map(name => [name, process.env[name]] as const), complaints = mock.method(console, 'error', () => {}), requests = mock.method(globalThis, 'fetch', network);
    // The one that puts events into the queue is never closed by the product.
    const clients = new Set<Redis>(), connect = Redis.prototype.connect, connects = mock.method(Redis.prototype, 'connect', function (this: Redis) { clients.add(this); return connect.call(this); });
    await db.exec('DELETE FROM media_generation_jobs'); Object.assign(process.env, ENV, { REDIS_URL: queue.url }); _setTestServiceClient(bridge.client);
    try { await run(queue); }
    finally {
      for (const client of clients) client.disconnect();
      await queue.close(); await until('the consumer has ended', () => /stopped/.test(generationWorkerReport().detail)); for (const stand of [complaints, requests, connects]) stand.mock.restore(); _setTestServiceClient(null);
      for (const [name, value] of kept) { if (value === undefined) Reflect.deleteProperty(process.env, name); else process.env[name] = value; }
    }
  }
  it('an event for a draft that went does not hold up the drafts of anybody else, and a callback for it changes nothing', () => consuming(async queue => {
    const [me, other] = [randomUUID(), randomUUID()], mine = await draft(me, { copied: true }), theirs = await draft(other, { provider_cleaned: true }), busy = await draft(other, { provider_cleaned: true });
    queue.add(mine.id); queue.add(theirs.id); assert.deepEqual(outcome(await attempt(me)), done(1));
    startHiggsfieldGenerationWorker(); await until('both events are done', () => queue.acknowledged.length === 2);
    const { status, consecutiveFailures } = generationWorkerReport(); assert.deepEqual([status, consecutiveFailures], ['healthy', 0]);
    const touched = async () => (await rows(other)).filter(row => row.updated_at > row.created_at).map(({ id }) => id); assert.deepEqual(await touched(), [theirs.id], 'the other person was served');

    // One that somebody holds is tried again until it is free, as before.
    await set(busy, `lease_until=now()+interval '30 seconds'`); queue.add(busy.id); await until('it failed once', () => generationWorkerReport().consecutiveFailures === 1);
    assert.equal(queue.acknowledged.length, 2); await leasesEnd(other); await until('it is done as well', () => queue.acknowledged.length === 3); assert.equal((await touched()).length, 2);

    const body = Buffer.from(JSON.stringify({ request_id: mine.request, status: 'completed', payload: { images: [{ url: 'https://media.example.com/a.webp' }] } })), time = String(Math.floor(Date.now() / 1000)), before = await rows(other), replies: number[] = [];
    const headers = { 'webhook-id': 'msg_1', 'webhook-timestamp': time, 'webhook-signature': `v1,${createHmac('sha256', Buffer.alloc(32, 7)).update(`msg_1.${time}.`).update(body).digest('base64')}` };
    await generationWebhookHandler({ params: { id: mine.id }, body, headers } as any, { sendStatus: (code: number) => { replies.push(code); } } as any);
    assert.deepEqual([replies, await rows(me), await rows(other), queue.waiting], [[503], [], before, []], 'nothing is stored and nothing is queued');
  }));
  /** Every wait of this process goes through `changed`, which says how long it really takes. */
  const waiting = (changed: (ms: number) => number | (() => Promise<number>)) => { const real = globalThis.setTimeout;
    return mock.method(globalThis, 'setTimeout', ((go: () => void, ms: number, ...rest: unknown[]) => { const instead = changed(ms); return typeof instead === 'number' ? real(go, instead, ...rest) : real(() => { void instead().then(() => go()); }, 0); }) as typeof setTimeout); };
  it('a delivery is tried for longer than a lease lasts, so a worker that died with a draft does not stop the next one', () => consuming(async queue => {
    const lease = Number(/lease_until=now\(\)\+interval '(\d+) seconds'/.exec(MIGRATION)![1]) * 1000, pauses = new Set(Array.from({ length: DELIVERY_TRIES }, (_, tries) => pauseAfterTry(tries)));
    const owner = randomUUID(), held = await draft(owner, { provider_cleaned: true }), [taken] = (await db.query<any>(`SELECT * FROM media_generation_claim('${held.id}')`)).rows; let clock = 0; assert.ok(taken.lease_token);
    // Only the pauses between two tries are cut short. The lease ends when their sum says so.
    const time = waiting(ms => pauses.has(ms) ? async () => { if ((clock += ms) > lease) await leasesEnd(owner); return 0; } : ms);
    try { queue.add(held.id); startHiggsfieldGenerationWorker(); await until('it is served, or the consumer has stopped', () => queue.acknowledged.length === 1 || /stopped/.test(generationWorkerReport().detail)); } finally { time.mock.restore(); }
    assert.deepEqual([queue.acknowledged.length, generationWorkerReport().status], [1, 'healthy'], `after ${clock / 1000} seconds of a lease of ${lease / 1000}`);
  }));
  it('an overdue draft is not sent again, and whatever cannot go yet is tried again after an hour and not at once', () => consuming(async queue => {
    const me = randomUUID(), week = { created_at: ago(8 * 24 * HOUR), submission_started_at: ago(8 * 24 * HOUR), model: models.image.id }, waits: number[] = [], before = asked.length;
    await db.exec(`INSERT INTO feature_flags VALUES('higgsfield_generation_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true; INSERT INTO profiles VALUES('${me}','active')`);
    const making = await draft(me, { ...week, state: 'running', copied: true }); says.set(making.request, Array.from({ length: 1000 }, () => () => json({}, 409)));
    const later = [await draft(me, { state: 'ready', provider_cleaned: true }), await draft(me, { state: 'ready', provider_cleaned: true, created_at: ago(-60 * 24 * HOUR) })];
    for (const values of [{ state: 'failed', provider_cleaned: true }, { state: 'failed', provider_cleaned: true, submission_started_at: null }, { state: 'running' }, { state: 'queued', submission_started_at: null }, { state: 'ready', delete_requested: true, provider_receipt: receipt(randomUUID()) }, { state: 'failed', copied: true }]) await draft(me, { ...week, ...values });
    const time = waiting(ms => { if (ms > MINUTE) waits.push(ms); return ms; });
    try {
      startHiggsfieldGenerationWorker(); let events = -1, quiet = 0;
      for (let looks = 0; looks < 40 && quiet < 3; looks++) { quiet = queue.added() === events && queue.acknowledged.length === events ? quiet + 1 : 0; events = queue.added(); await new Promise(go => setTimeout(go, 100)); }
      assert.equal(quiet, 3, `${events} events, and they do not end`);
    } finally { time.mock.restore(); }
    assert.deepEqual(asked.slice(before).filter(line => !line.startsWith('DELETE')), [], 'nothing was sent');
    assert.deepEqual((await rows(me)).filter(({ state }) => state !== 'deleted').map(({ id }) => id), [making.id, ...later.map(({ id }) => id)].sort(), 'the others went, and this one is still being made');
    assert.ok(waits.includes(HOUR) && waits.every(ms => ms >= HOUR && ms < 2 ** 31), 'a longer wait than that would be over at once');
  }));
});

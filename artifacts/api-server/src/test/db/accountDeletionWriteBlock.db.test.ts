/**
 * What a person can still save while their account is being deleted for good, against the
 * real database, the real claim and the real routes.
 *
 * PROVEN HERE
 *   from the claim on    a message, a post, a photo and a note are refused, also after an attempt
 *                        that failed, while reading and everybody else go on
 *   what stays open      a call for help, a Safe Return and a report are served, and afterwards
 *                        nothing of that names the person
 *   what came in late    is gone afterwards, or stops the attempt before the identity, and the next
 *                        one finishes
 *   the start            not in the first minute, only once, and an account that was still active is
 *                        closed first
 *   the end              a server that still remembers the sign-in saves nothing for somebody who is gone,
 *                        and neither does a job that takes them for an active account
 *
 * Only the sign-in service and the file storage are stand-ins (helpers/accountDeletionInterruption.ts).
 *
 * Run: PATH=/usr/lib/postgresql/16/bin:$PATH LOCAL_DB_URL=… PRESSED_SNAPSHOT_ROOT=… \
 *   node --import tsx/esm --test src/test/db/accountDeletionWriteBlock.db.test.ts
 */
import assert from 'node:assert/strict'; import '../helpers/withoutRulings.js';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { after, before, beforeEach, describe, test } from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { createMemory } from '../../compass/CompassMemoryService.js';
import { resolveAccountRestriction } from '../../lib/accountStateGate.js';
import { _setTestClient } from '../../lib/http.js';
import { globalErrorHandler } from '../../lib/errorEnvelope.js';
import { _markHotPathCacheableForTest, _resetHotPathCachesForTest } from '../../lib/hotPathCache.js';
import { GENERATION_POLICY } from '../../lib/media/generation/higgsfield.js';
import { _resetRateLimit } from '../../lib/rateLimit.js';
import router from '../../routes/index.js';
import { createMediaGenerationRouter } from '../../routes/mediaGeneration.js';
import { executeAccountDeletion, type DeletionOutcome } from '../../services/accountDeletion/AccountDeletionService.js';
import { _setClosingWaitForTest } from '../../services/accountDeletion/accountClosing.js';
import { noticeAudienceAllowed } from '../../services/notifications/noticeAudience.js';
import { NotificationService } from '../../services/notifications/NotificationService.js';
import { interruptionHarness, nth, type Fault, type Row } from '../helpers/accountDeletionInterruption.js';
import { enableSyntheticDeletion } from '../helpers/permanentDeletionRollout.js';
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb } from './pressedLayoverDb.js';

/** A stopped case fails by name instead of holding the whole job. */
const it = (name: string, run: () => Promise<void>) => test(name, { timeout: 120_000 }, run);
const REFUSED = [403, 'account_deletion_started', 'This account is being deleted, so nothing new can be saved.'];

describe('an account that is being deleted for good', { skip: PRESSED_SKIP_REASON }, () => {
  enableSyntheticDeletion();
  let db: PressedDb, h: ReturnType<typeof interruptionHarness>, admin: { id: string; token: string }, server: Server, base: string, photo: Buffer;
  const stored: string[] = [];

  before(async () => {
    db = await openPressedLayoverDb();
    admin = await db.seedUser('deletion-operator'); await db.exec(`UPDATE profiles SET role='admin' WHERE id='${admin.id}'`);
    h = interruptionHarness(db, admin.id); await db.setFlag('safe_return_enabled', true);
    photo = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
    db.client.storage.from = ((bucket: string) => ({ upload: async (path: string) => { stored.push(`${bucket}/${path}`); return { data: { path }, error: null }; } })) as any;
    const app = express(), quiet = { info() {}, debug() {}, warn() {}, error() {} };
    app.use((req: any, _res, next) => { req.log = quiet; next(); }); app.use(express.json());
    // The routes for AI drafts as they are once a provider is set up. The queue behind them is not, so nothing is ever sent.
    app.use('/api', createMediaGenerationRouter({ HIGGSFIELD_CREDENTIALS: 'synthetic:synthetic', HIGGSFIELD_OUTPUT_HOSTS: 'media.example.com', HIGGSFIELD_DATA_POLICY_REVIEWED: 'true', HIGGSFIELD_WEBHOOK_BASE_URL: 'https://app.example.com',
      HIGGSFIELD_WEBHOOK_SECRET: `whsec_${Buffer.alloc(32, 7).toString('base64')}`, REDIS_URL: 'redis://synthetic.invalid' }));
    app.use('/api', router); app.use(globalErrorHandler);
    _setTestClient(db.client, true);
    server = createServer(app); await new Promise<void>(done => server.listen(0, '127.0.0.1', done)); base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
  });
  after(async () => { server?.closeAllConnections(); if (server) await new Promise(done => server.close(done)); _setTestClient(null, false); await db?.close(); });
  beforeEach(() => _resetRateLimit());

  const all = (sql: string) => db.query<Row>(sql), count = async (sql: string) => Number((await all(`SELECT count(*)::int AS n FROM ${sql}`))[0]!.n);
  async function call(token: string, method: string, path: string, body?: unknown) {
    const raw = Buffer.isBuffer(body);
    const reply = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': raw ? 'image/png' : 'application/json' } : {}) }, ...(body ? { body: raw ? new Uint8Array(body) : JSON.stringify(body) } : {}) });
    const text = await reply.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* no JSON */ }
    return { status: reply.status, body: json, said: [reply.status, json?.reason, json?.message] };
  }
  /** Somebody who asked for the deletion an hour ago, a friend, and the chat between them. */
  async function people() {
    const s = await h.requested(), friend = await db.seedUser('friend-of-the-owner'), chat = randomUUID(), token = Object.keys(db.tokens).find(key => db.tokens[key] === s.user)!;
    await db.exec(`INSERT INTO message_threads(id,thread_type,created_by) VALUES('${chat}','direct','${friend.id}');
      INSERT INTO message_thread_members(thread_id,user_id,role) VALUES('${chat}','${s.user}','member'),('${chat}','${friend.id}','member')`);
    return { ...s, token, friend, chat };
  }
  type People = Awaited<ReturnType<typeof people>>;
  /** Each kind of thing that a person saves, sent to the route the app uses. */
  const saves = (chat: string, words: string) => [
    ['POST', `/threads/${chat}/messages`, { body: words }], ['POST', '/posts', { content: words, visibility: 'public' }],
    ['POST', '/media/upload', photo], ['POST', '/compass/me/memories/teach', { statement: words }],
  ] as const;
  const saveAll = async (token: string, chat: string, words: string) => { const said: unknown[][] = []; for (const [method, path, body] of saves(chat, words)) said.push((await call(token, method, path, body)).said); return said; };
  /** Runs the real deletion. `during` runs once, right before the named call. */
  async function erase(s: People, during?: { before: string; nth?: number; run: () => Promise<unknown> }, fault?: Fault): Promise<DeletionOutcome> {
    const at = during && nth(during.before, during.nth); let ran = false;
    const worker = h.worker(s.user, fault, async (name, index) => { if (at?.(name, index)) { ran = true; await during!.run(); } });
    const outcome = await executeAccountDeletion(worker.client, s.user, s.opts);
    if (during) assert.ok(ran, `the deletion came to ${during.before}`);
    return outcome;
  }
  const finished = (outcome: DeletionOutcome) => assert.equal(outcome.ok, true, JSON.stringify(outcome.steps.filter(({ ok }) => !ok)));
  const gone = async (s: People) => assert.deepEqual([await h.authPresent(s.user), (await h.receiptOf(s.generation)).status, h.authCount(s.user)], [false, 'completed', 1]);

  it('refuses a message, a post, a photo and a note from the claim on, and serves reading and everybody else', async () => {
    const s = await people(), words = `SYNTHETIC ${s.user}`; let during: Record<string, unknown> = {};
    const asked = await saveAll(s.token, s.chat, words);
    assert.deepEqual(asked.map(([status]) => status), [201, 201, 403, 201], 'who only asked goes on as before; no photo is taken from anybody who asked');
    assert.notEqual(asked[2]![1], 'account_deletion_started');
    finished(await erase(s, { before: 'DELETE messages', run: async () => {
      stored.length = 0;
      during = { theirs: await saveAll(s.token, s.chat, `${words} late`), photos: stored.length, reads: (await call(s.token, 'GET', `/threads/${s.chat}/messages`)).status, status: (await call(s.token, 'GET', '/me/account-status')).status,
        friend: (await saveAll(s.friend.token, s.chat, 'SYNTHETIC reply')).map(([status]) => status), back: (await call(s.token, 'DELETE', '/me/delete-request')).status, active: (await call(s.token, 'POST', '/me/reactivate')).status };
    } }));
    assert.deepEqual(during, { theirs: [REFUSED, REFUSED, REFUSED, REFUSED], photos: 0, reads: 200, status: 200, friend: [201, 201, 201, 201], back: 409, active: 409 });
    await gone(s);
    assert.deepEqual([await count(`messages WHERE body LIKE '${words}%'`), await count(`posts WHERE content LIKE '${words}%'`), await count(`compass_memories WHERE user_id='${s.user}'`)], [0, 0, 0]);
    assert.deepEqual([await count(`messages WHERE sender_id='${s.friend.id}'`), await count(`posts WHERE author_id='${s.friend.id}'`)], [1, 1], 'the friend keeps theirs');
  });

  it('still refuses after an attempt that failed, and the next attempt finishes', async () => {
    const s = await people(), first = await erase(s, undefined, { mode: 'refused', at: nth('rpc/erase_memory_for_user') });
    assert.deepEqual([first.ok, (await h.receiptOf(s.generation)).status], [false, 'failed']);
    assert.deepEqual(await saveAll(s.token, s.chat, 'SYNTHETIC late'), [REFUSED, REFUSED, REFUSED, REFUSED]);
    assert.equal((await call(s.friend.token, 'POST', `/threads/${s.chat}/messages`, { body: 'SYNTHETIC reply' })).status, 201);
    finished(await erase(s)); await gone(s);
  });

  // Its table names the person and has no foreign key to them, so nothing would ever take a late row away.
  it('reserves no AI draft for them any more, and takes none back', async () => {
    const s = await people(), theirs = `media_generation_jobs WHERE owner_user_id='${s.user}'`, late = randomUUID();
    const draft = async () => (await call(s.token, 'POST', '/media/generation', { requestId: randomUUID(), kind: 'image', prompt: 'SYNTHETIC beach', aspectRatio: '1:1', consentVersion: GENERATION_POLICY })).said;
    // A new draft is announced over Realtime, which this database has not.
    const announce = (state: 'ENABLE' | 'DISABLE') => db.exec(`ALTER TABLE media_generation_jobs ${state} TRIGGER media_generation_changed`);
    await db.setFlag('higgsfield_generation_enabled', true); await announce('DISABLE');
    try {
      // Without the queue the answer is a fault. By then the row is saved.
      await draft(); assert.equal(await count(theirs), 1, 'who only asked still gets one'); await db.exec(`DELETE FROM ${theirs}`);
      assert.equal((await erase(s, undefined, { mode: 'refused', at: nth('rpc/erase_memory_for_user') })).ok, false);
      assert.deepEqual([await draft(), await count(theirs)], [REFUSED, 0]);
      await db.exec(`INSERT INTO media_generation_jobs(id,owner_user_id,client_request_id,request_hash,kind,model,provider_input,consent_version,estimated_cost_usd) VALUES('${late}','${s.user}','${randomUUID()}','${'0'.repeat(64)}','image','synthetic','{}','${GENERATION_POLICY}',0.01)`);
      assert.deepEqual([(await call(s.token, 'DELETE', `/media/generation/${late}`)).said, await count(`${theirs} AND NOT delete_requested`)], [REFUSED, 1]);
      await db.exec(`DELETE FROM ${theirs}`);
    } finally { await announce('ENABLE'); }
    finished(await erase(s)); await gone(s);
  });

  it('serves a call for help, a Safe Return and a report meanwhile, and afterwards none of them names the person', async () => {
    const s = await people(), words = `SYNTHETIC ${s.user}`, home = randomUUID(); let served: unknown[] = [];
    await db.exec(`INSERT INTO safe_return_sessions(id,user_id,status,timer_start_at,timer_end_at) VALUES('${home}','${s.user}','active',now()-interval '1 hour',now()+interval '1 hour')`);
    const open = [
      ['POST', `/threads/${s.chat}/coordination`, { kind: 'COORDINATION', payload: { state: 'NEED_HELP' } }], ['POST', `/me/safe-return/sessions/${home}/confirm`, {}], ['POST', '/circle/pause-all', {}],
      ['POST', '/rent-a-buddy/safety/alert', { type: 'help' }], ['POST', '/reports', { target_type: 'user', target_id: s.friend.id, reason_code: 'spam', details: words }],
    ] as const;
    finished(await erase(s, { before: 'DELETE messages', nth: 2, run: async () => {
      for (const [method, path, body] of open) { const { status, body: answer } = await call(s.token, method, path, body); served.push(status < 300 || `${path}: ${status} ${JSON.stringify(answer)}`); }
      served.push(await count(`messages WHERE sender_id='${s.user}'`));
      assert.deepEqual((await call(s.token, 'POST', `/threads/${s.chat}/coordination`, { kind: 'COORDINATION', payload: { state: 'ARRIVED' } })).said, REFUSED, 'the same address, and no call for help');
    } }));
    assert.deepEqual(served, [true, true, true, true, true, 1]);
    await gone(s);
    assert.deepEqual([await count(`messages WHERE thread_id='${s.chat}' AND sender_id IS NULL`), await count(`safe_return_sessions WHERE id='${home}'`), await count(`reports WHERE reporter_id='${s.user}'`), await count(`rent_buddy_safety_events WHERE actor_user_id='${s.user}'`)], [0, 0, 0, 0]);
  });

  it('what came in while it ran is gone afterwards, and nothing of anybody else', async () => {
    const s = await people(), words = `SYNTHETIC late ${s.user}`;
    const rows = (by: string, of: string) => `INSERT INTO messages(thread_id,sender_id,body) VALUES('${s.chat}','${by}','${words} ${of}');
      INSERT INTO hidden_gems(name,category,city,submitted_by) VALUES('${words} ${of}','other','SYNTHETIC','${by}');
      INSERT INTO notifications(user_id,actor_id,category,event_type,title,body) VALUES('${admin.id}','${by}','social','synthetic','SYNTHETIC','${words} ${of}');
      INSERT INTO compass_memories(user_id,scope,content) VALUES('${by}','long_term','${words} ${of}')`;
    // By then every step has run and the account is marked. The database lets go of the name only, or of nothing.
    finished(await erase(s, { before: 'POST user_account_states', run: () => db.exec(`${rows(s.user, 'theirs')};${rows(s.friend.id, 'friend')}`) }));
    await gone(s);
    const left = async (table: string, column: string) => (await all(`SELECT ${column} AS text FROM ${table} WHERE ${column} LIKE '${words}%'`)).map(({ text }) => text);
    for (const [table, column] of [['messages', 'body'], ['hidden_gems', 'name'], ['notifications', 'body'], ['compass_memories', 'content']] as const) assert.deepEqual(await left(table, column), [`${words} friend`], table);
  });

  it('what would keep the identity from going is let go of once more', async () => {
    const s = await people(), moment = randomUUID();
    await db.exec(`WITH trip AS (INSERT INTO trips(title,destination_city,owner_id) VALUES('SYNTHETIC','SYNTHETIC','${s.user}') RETURNING id)
      INSERT INTO shared_moments(id,owner_id,title,trip_id) SELECT '${moment}','${s.user}','SYNTHETIC',id FROM trip`);
    const late = `INSERT INTO collections(owner_id,name,is_default,position) VALUES('${s.user}','Saved',true,0);
      INSERT INTO shared_moment_contributions(moment_id,contributor_id,approved_by,caption) VALUES('${moment}','${s.user}','${s.user}','SYNTHETIC')`;
    // Right before the second look, long after the steps that take care of both.
    finished(await erase(s, { before: 'DELETE messages', nth: 2, run: () => db.exec(late) }));
    await gone(s);
  });

  for (const [what, late, left] of [
    ['a post', (s: People) => `INSERT INTO posts(author_id,content,visibility,status) VALUES('${s.user}','SYNTHETIC late ${s.user}','public','active')`, (s: People) => `posts WHERE content='SYNTHETIC late ${s.user}'`],
    ['a comment', (s: People) => `INSERT INTO posts_comments(post_id,user_id,body) VALUES('${s.thread}','${s.user}','SYNTHETIC late ${s.user}')`, (s: People) => `posts_comments WHERE body='SYNTHETIC late ${s.user}'`],
    ['a photo', (s: People) => `INSERT INTO media_assets(owner_user_id,uploader_user_id,storage_bucket,storage_path,media_type,mime_type,size_bytes,width,height,moderation_status,processing_status) VALUES('${s.user}','${s.user}','post-media','${s.user}/late.jpg','image','image/jpeg',100,10,10,'approved','ready')`, (s: People) => `media_assets WHERE storage_path='${s.user}/late.jpg'`],
    // It is announced over Realtime, which this database has not. No trigger, then.
    ['an AI draft', (s: People) => `BEGIN; SET LOCAL session_replication_role=replica; INSERT INTO media_generation_jobs(owner_user_id,client_request_id,request_hash,kind,model,provider_input,consent_version,estimated_cost_usd) VALUES('${s.user}','${randomUUID()}','${'0'.repeat(64)}','image','synthetic','{}','synthetic',0.01); COMMIT`, (s: People) => `media_generation_jobs WHERE owner_user_id='${s.user}'`],
  ] as const) it(`${what} that came in late stops the attempt before the identity, and the next one removes it`, async () => {
    const s = await people();
    const first = await erase(s, { before: 'POST user_account_states', run: async () => { if (what === 'a photo') h.objects.add(`post-media/${s.user}/late.jpg`); await db.exec(late(s)); } });
    assert.deepEqual([first.ok, first.steps.some(({ step }) => step === 'auth_delete_user'), h.authCount(s.user), (await h.receiptOf(s.generation)).status], [false, false, 0, 'failed'], 'nothing is sent that could not be sent again');
    finished(await erase(s)); await gone(s);
    assert.deepEqual([await count(left(s)), [...h.objects].filter(path => path.includes(s.user))], [0, []]);
  });

  it('does not start in the first minute after somebody asked: the account stays recoverable, and a minute later it starts', async () => {
    const s = await people(), execute = () => call(admin.token, 'POST', `/admin/deletion-requests/${s.user}/execute`, { generation: s.generation, reason: 'Synthetic reviewed deletion' });
    await db.exec(`UPDATE user_deletion_requests SET requested_at=clock_timestamp()-interval '50 seconds' WHERE user_id='${s.user}'`);
    const before = await h.content(s.user), refused = await execute();
    assert.equal(refused.status, 409); assert.match(refused.body.message, /less than a minute ago.*can still be recovered\. Try again in a minute\. This attempt erased nothing/);
    assert.deepEqual([(await h.receiptOf(s.generation)).status, await h.content(s.user), (await call(s.token, 'POST', `/threads/${s.chat}/messages`, { body: 'SYNTHETIC' })).status], ['pending', before, 201]);
    const back = await db.client.rpc('recover_deleted_account', { p_actor: s.user, p_user: s.user, p_generation: s.generation, p_reason: 'Synthetic second thought' }); assert.equal(back.data.ok, true);
    const next = String((await db.client.rpc('request_recoverable_account_deletion', { p_user: s.user })).data.generation), again = { ...s, generation: next, opts: { ...s.opts, generation: next } };
    const soon = await erase(again); assert.deepEqual([soon.ok, soon.steps[0]!.error], [false, 'asked_just_now'], 'asking again starts a new minute');
    await db.exec(`UPDATE user_deletion_requests SET requested_at=clock_timestamp()-interval '61 seconds' WHERE user_id='${s.user}'`);
    finished(await erase(again)); await gone(again);
  });

  it('two attempts at the same moment: one of them deletes, and in between nothing is saved', async () => {
    const s = await people(); const said: unknown[] = [];
    const attempt = () => { const worker = h.worker(s.user, undefined, async name => { if (name === 'DELETE stories') said.push((await call(s.token, 'POST', `/threads/${s.chat}/messages`, { body: 'SYNTHETIC' })).said); }); return executeAccountDeletion(worker.client, s.user, s.opts); };
    const outcomes = await Promise.all([attempt(), attempt()]), lost = outcomes.find(({ ok }) => !ok)!;
    assert.deepEqual([outcomes.filter(({ ok }) => ok).length, lost.steps.length, lost.steps[0]!.error, said], [1, 1, 'deletion_not_claimable', [REFUSED]]);
    await gone(s);
  });

  it('closes an account that is still active, as a request from before 4040 may have left it', async () => {
    const s = await people(); let closing: unknown[] = [];
    await db.exec(`UPDATE user_deletion_requests SET status='cancelled' WHERE user_id='${s.user}'; UPDATE profiles SET account_status='active' WHERE id='${s.user}'; UPDATE user_deletion_requests SET status='pending' WHERE user_id='${s.user}'`);
    const restore = _setClosingWaitForTest(async ms => { closing = [ms, (await h.content(s.user)).account, await count(`posts WHERE author_id='${s.user}'`) > 0, (await call(s.token, 'POST', `/threads/${s.chat}/messages`, { body: 'SYNTHETIC' })).said]; });
    try { finished(await erase(s)); } finally { restore(); }
    assert.deepEqual(closing, [34_000, 'deactivated', true, REFUSED], 'closed, waited for, and nothing erased by then'); await gone(s);
  });

  it('an account that is gone saves nothing with a sign-in this server still remembers', async () => {
    const s = await people(), signIn = `x.${Buffer.from(JSON.stringify({ sub: s.user, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.x`, note = { statement: 'SYNTHETIC I like trains' };
    db.tokens[signIn] = s.user; _markHotPathCacheableForTest(db.client);
    try {
      finished(await erase(s)); await gone(s);
      // This process ran the deletion and has forgotten the sign-in. Another server looked at it moments before the identity went.
      _resetHotPathCachesForTest(); assert.equal((await call(signIn, 'GET', '/me/account-status')).status, 404); delete db.tokens[signIn];
      assert.equal((await call(signIn, 'GET', '/me/account-status')).status, 404, 'it is still remembered, and reading goes on');
      assert.equal((await call(signIn, 'POST', '/compass/me/memories/teach', note)).status, 401);
      assert.equal(await count(`compass_memories WHERE user_id='${s.user}'`), 0, 'no foreign key would have refused it, and nobody would have found it');
    } finally { _resetHotPathCachesForTest(); }
  });

  it('a job that takes somebody who is gone for an active account leaves nothing that names them', async () => {
    const s = await people(); finished(await erase(s)); await gone(s);
    // Every table that holds their id anywhere in a row, with the number of rows.
    const named = async () => Object.fromEntries((await all(`SELECT * FROM (SELECT c.oid::regclass::text AS name, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %s t WHERE t::text LIKE %L', c.oid::regclass, '%${s.user}%'), false, true, '')))[1]::text::int AS n
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_%') found WHERE n>0`)).map(({ name, n }) => [name, n]));
    const before = await named();
    // A missing profile reads as an active account, because a new sign-up has none yet. So these ask, and hear yes.
    const account = await resolveAccountRestriction(db.client, s.user); assert.deepEqual([account.state === 'ok' && account.accountStatus, account.state === 'ok' && account.noProfile], ['active', true]);
    assert.equal(await noticeAudienceAllowed(db.client, { userId: s.user, category: 'telegraph' }, {}), true);
    const notify = (userId: string) => new NotificationService(db.client).createDetailed({ userId, eventType: 'synthetic', category: 'telegraph', title: 'SYNTHETIC', body: 'SYNTHETIC' }, 'send');
    const notice = await notify(s.user), other = await notify((await db.seedUser('write-block-notice')).id);
    assert.deepEqual([notice.row, notice.refusal, !!other.row], [null, 'insert_failed', true], 'the database refuses it, and takes the same one for somebody who is there');
    await assert.rejects(createMemory(db.client, s.user, { scope: 'long_term', content: 'SYNTHETIC likes trains', source: 'inferred' }), /Could not commit Compass memory/);
    assert.deepEqual(await named(), before);
  });

  it('opening the chat of their circle creates nothing that would stop the deletion', async () => {
    const s = await people(); let opened = 0;
    await db.exec(`INSERT INTO circle_memberships(user_id,other_id) VALUES('${s.user}','${s.friend.id}')`);
    finished(await erase(s, { before: 'DELETE messages', run: async () => { opened = (await call(s.friend.token, 'GET', `/circles/${s.user}/chat`)).status; } }));
    assert.equal(opened, 503); await gone(s);
  });
});

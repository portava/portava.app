/** The files of a leaving person that no row names (services/accountDeletion/ownFolders.ts),
 * over real PostgreSQL, real worker processes and a Storage apart from both that remembers
 * everything it was asked. The rules one by one are in accountDeletionOwnFolders.test.ts.
 *
 * How the folders answer is Storage's own function, storage.search. The last cases ask it
 * and the stand-in of all these tests the same questions, and run the removal over it.
 * Nothing here reaches a provider. */
import assert from 'node:assert/strict'; import '../helpers/withoutRulings.js';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import { DELETION_WORKER_VERSION, type DeletionOutcome } from '../../services/accountDeletion/AccountDeletionService.js';
import type { DeletionReconciliationResult } from '../../services/accountDeletion/DeletionReconciliation.js';
import { erasureHoldRefusal } from '../../services/accountDeletion/erasureHolds.js';
import { openReceipts } from '../../services/accountDeletion/openReceipts.js';
import { clearOwnFolders, FOLDERS_UNREAD, NEEDS_UNREAD, STAYING_ROWS } from '../../services/accountDeletion/ownFolders.js';
import { UNLINKED_FILE_COLUMNS } from '../helpers/accountFileColumns.js';
import { interruptionHarness, type Row } from '../helpers/accountDeletionInterruption.js';
import { openErasureProviders, type ErasureProviders } from '../helpers/erasureProviders.js';
import type { Stop } from '../helpers/erasureWorker.js';
import { erasureWorkers, type Worker } from '../helpers/erasureWorkers.js'; import { everyStep, sessionsEnded, type OpenSession } from '../helpers/endOfSuite.js';
import { enableSyntheticDeletion } from '../helpers/permanentDeletionRollout.js';
import { OBJECT_MISSING, storedKey } from '../helpers/storageAddress.js';
import { BUCKET_MISSING, listFolder } from '../helpers/storageFolders.js';
import { API_DIR, openPressedLayoverDb, PRESSED_SKIP_REASON } from './pressedLayoverDb.js';

/** A stopped case fails by name instead of holding the whole job. */
const it = (name: string, run: () => Promise<void>) => test(name, { timeout: 120_000 }, run);

describe('files of a leaving person that no row names', { skip: PRESSED_SKIP_REASON, concurrency: 4 }, () => {
  enableSyntheticDeletion();
  let db: Awaited<ReturnType<typeof openPressedLayoverDb>>, h: ReturnType<typeof interruptionHarness>, admin: string;
  let auth: pg.Pool, providers: ErasureProviders, pool: ReturnType<typeof erasureWorkers>, folder: string;
  const idle: Worker[] = [], removeIdentity = async (id: string) => Boolean((await auth.query('DELETE FROM auth.users WHERE id=$1', [id])).rowCount);

  before(async () => {
    db = await openPressedLayoverDb();
    admin = (await db.seedUser('leftover-operator')).id;
    await db.exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`);
    h = interruptionHarness(db, admin);
    folder = mkdtempSync(join(tmpdir(), 'leftover-providers-'));
    auth = new pg.Pool({ connectionString: db.databaseUrl!, max: 4, application_name: 'erasure-auth-provider' });
    providers = await openErasureProviders(join(folder, 'providers.jsonl'), removeIdentity);
    pool = erasureWorkers(db.databaseUrl!, providers.url);
    idle.push(...await Promise.all(Array.from({ length: 5 }, () => pool.start())));
  });
  after(() => everyStep(() => pool?.close(), () => providers?.close(), () => auth?.end(), () => db && sessionsEnded(sql => db.query<OpenSession>(sql), 'erasure-'),
    () => db?.close(), () => { if (folder) rmSync(folder, { recursive: true }); }));

  const take = async () => idle.pop() ?? pool.start();
  const give = (worker: Worker) => { if (worker.alive()) idle.push(worker); };
  /** One file in every place the app writes to. */
  const everywhere = (id: string, job = randomUUID()) => [
    `post-media/${id}/1700000000009.jpg`, `post-media/${id}/1700000000009.thumb.jpg`, `post-media/${id}/1700000000009.feed.jpg`, `post-media/${id}/1700000000010.mp4`, `post-media/${id}/1700000000010.mp4.poster.jpg`,
    `post-media/${id}/composer-drafts/${job}.jpg`, `post-media/${id}/capture-stamps/${job}.png`, `post-media/${id}/voice/1700000000011.m4a`, `post-media/${id}/telegraph-forwards/${job}/0`,
    `post-media/${id}/${job}/${job}.mp4.parts/00001`, `post-media/message-upload-parts/${id}/${job}.parts/00001`, `post-media/stories/${id}/1.jpg`, `post-media/memories/${id}/2026/1.jpg`,
    `profile-media/avatars/${id}/${job}.jpg`, `profile-media/covers/${id}/cover.jpg`, `generated-media-private/${id}/${job}/output.webp`,
  ];
  interface Leaver { user: string; generation: string; opts: { actorId: string; generation: string; reason: string }; request: string; unnamed: string[] }
  /** Somebody who asked to be deleted. Rows name four of their files, and nothing names the others. */
  async function leaver(unnamed = (user: string) => [...everywhere(user), `post-media/${user.toUpperCase()}/old.jpg`, `profile-media/avatars/${user.toUpperCase()}/old.jpg`]): Promise<Leaver> {
    const { user, generation, opts } = await h.requested(), files = unnamed(user);
    for (const file of [...[...h.objects].filter(path => path.includes(`/${user}/`)), ...files]) providers.put(file);
    return { user, generation, opts, unnamed: files, request: (await h.receiptOf(generation)).deletion_request_id };
  }
  /** Somebody else, with a file of the same kind in each of the same folders. */
  async function neighbour() {
    const id = (await db.seedUser('leftover-other')).id, files = everywhere(id).sort();
    for (const file of files) providers.put(file);
    return { id, untouched: () => { assert.deepEqual([providers.objectsUnder(id), providers.requests('storage.remove', id)], [files, []], 'nothing of somebody else was removed, or asked about'); } };
  }
  const spelled = (s: Leaver) => [s.user, s.user.toUpperCase()], left = (s: Leaver) => spelled(s).flatMap(providers.objectsUnder).sort(), removals = (s: Leaver) => spelled(s).flatMap(id => providers.requests('storage.remove', id));
  const kept = async (s: Leaver) => (await db.query<Row>(`SELECT bucket||'/'||path AS name FROM account_deletion_files_unconfirmed WHERE deletion_request_id='${s.request}' ORDER BY 1`)).map(row => String(row.name));
  const execute = (worker: Worker, s: Leaver, ...stops: Stop[]) => worker.run<DeletionOutcome>('execute', [s.user, s.opts], ...stops);
  async function attempt(s: Leaver, ...stops: Stop[]): Promise<DeletionOutcome> {
    const worker = await take(), outcome = (await execute(worker, s, ...stops).result)!; give(worker);
    const text = JSON.stringify([outcome.steps, outcome.warnings]); for (const secret of [s.user, '1700000000009', 'output.webp']) assert.equal(text.toLowerCase().includes(secret), false, 'the reply holds no name and no id');
    return outcome;
  }
  const stepOf = ({ steps }: DeletionOutcome) => steps.find(({ step }) => step === 'erase_unnamed_files');
  const wrong = (outcome: DeletionOutcome) => JSON.stringify(outcome.steps.filter(({ ok }) => !ok));
  /** See accountDeletionInterruption.db.test.ts: an administrator's decision, not a product path. */
  const release = async (s: Leaver) => assert.equal((await db.query<Row>(`UPDATE user_deletion_requests SET status='failed',execution_token=NULL,execution_lease_expires_at=NULL,failure_code='execution_incomplete',retry_count=retry_count+1
    WHERE recovery_generation='${s.generation}' AND status='executing' AND execution_subject_id IS NULL RETURNING 1 AS ok`)).length, 1);
  /** The rule every finished case ends on: the identity is gone, these files and names are
   * left, the totals are those of the rows, and nothing was removed twice. */
  async function assertFinished(s: Leaver, { files = [], names = [], mark = '' }: { files?: string[]; names?: string[]; mark?: string } = {}) {
    const receipt = await h.receiptOf(s.generation), applied = removals(s).filter(entry => entry.applied).map(entry => entry.target);
    assert.deepEqual([receipt.status, receipt.user_id, receipt.worker_version, await h.authPresent(s.user)], ['completed', null, `${DELETION_WORKER_VERSION}${mark}`, false]);
    assert.deepEqual([left(s), await kept(s)], [[...files].sort(), [...names].sort()]);
    assert.deepEqual([receipt.deleted_counts, receipt.tombstoned_counts], [{ posts: 1, media_assets: 1, media_events: 2 }, { posts: 1 }], 'files that no row names are in no total');
    assert.deepEqual([new Set(applied).size, providers.requests('auth.delete', s.user).length], [applied.length, 1]);
  }
  async function assertStopped(s: Leaver, outcome: DeletionOutcome, error: string | RegExp) {
    const last = outcome.steps.at(-1)!, receipt = await h.receiptOf(s.generation);
    assert.deepEqual([outcome.ok, last.step], [false, 'erase_unnamed_files'], wrong(outcome));
    if (typeof error === 'string') assert.equal(last.error, error); else assert.match(last.error!, error);
    assert.deepEqual([await h.authPresent(s.user), providers.requests('auth.delete', s.user), receipt.status, receipt.worker_version], [true, [], 'failed', DELETION_WORKER_VERSION], 'the identity is kept, and nothing is marked');
    assert.deepEqual(outcome.warnings, ['The folders with the stored files of this person were not cleared to the end — the sign-in identity was kept; retry is safe']);
    const worker = await take(), found = await worker.run<DeletionReconciliationResult>('report', [s.request, s.generation]).result; give(worker);
    assert.ok(found?.kind === 'ok'); assert.deepEqual([found.report.phase, found.report.nextAction], ['failed', 'review_and_execute']);
  }

  it('a deletion clears every folder in both spellings, and touches no file of somebody else', async () => {
    const other = await neighbour(), s = await leaver(), outcome = await attempt(s);
    assert.equal(outcome.ok, true, wrong(outcome));
    assert.deepEqual([stepOf(outcome), outcome.warnings], [{ step: 'erase_unnamed_files', ok: true, count: s.unnamed.length }, []]);
    await assertFinished(s); other.untouched();
  });
  it('a folder with more files than Storage lists at once is cleared in one attempt, with the names one direction passes over', async () => {
    const names = Array.from({ length: 1100 }, (_, at) => `1700000${String(at).padStart(6, '0')}.mp4`);
    const other = await neighbour(), s = await leaver(user => [...names, ...names.slice(995, 1005).map(name => `${name}.poster.jpg`), `1700000000500/only.jpg`].map(name => `post-media/${user}/${name}`)), outcome = await attempt(s);
    assert.deepEqual([outcome.ok, stepOf(outcome)!.count], [true, 1111], wrong(outcome));
    await assertFinished(s); other.untouched();
  });

  // ── What stays ────────────────────────────────────────────────────────────
  const envelope = (file: string) => JSON.stringify({ kind: 'MEDIA_ALBUM', envelopeVersion: '1', schema: 'media_album.v1', payload: { assets: [{ url: 'https://elsewhere.invalid/1.jpg', mediaType: 'image' }, { url: file, mediaType: 'image' }] } });
  const report = (by: string) => `WITH r AS (INSERT INTO reports(reporter_id,target_type,target_id,reason_code) VALUES('${by}','message',gen_random_uuid(),'spam') RETURNING id) INSERT INTO telegraph_report_evidence(report_id,target_type,target_id`;
  /** One row of each kind that outlasts the person, naming the file. `by`: whoever made it. */
  const ROWS: Readonly<Record<string, (file: string, by: string) => string>> = {
    'events.cover_url': (f, u) => `INSERT INTO events(title,host_id,cover_url) VALUES('SYNTHETIC','${u}','${f}')`,
    'trips.cover_url': (f, u) => `INSERT INTO trips(title,destination_city,owner_id,cover_url) VALUES('SYNTHETIC','SYNTHETIC','${u}','${f}')`,
    'circles.cover_image_url': (f, u) => `INSERT INTO circles(name,owner_id,cover_image_url) VALUES('SYNTHETIC','${u}','${f}')`,
    'discovery_places.photos': (f, u) => `INSERT INTO discovery_places(city,name,place_type,status,source,submitted_by,photos) VALUES('SYNTHETIC','SYNTHETIC','for_you','active','traveler','${u}',ARRAY['${f}'])`,
    'moderation_reports.image_url': (f, u) => `INSERT INTO moderation_reports(reporter_id,subject_type,subject_id,category,image_url) VALUES('${u}','place','SYNTHETIC','other','${f}')`,
    'moderation_reports.details': (f, u) => `INSERT INTO moderation_reports(reporter_id,subject_type,subject_id,category,details) VALUES('${u}','place','SYNTHETIC','other',E'SYNTHETIC\\n\\n[Added 2026-12-01 10:00 UTC]\\nPhoto: ${f}')`,
    'moderation_report_captures.snapshot': (f, u) => `WITH r AS (INSERT INTO moderation_reports(reporter_id,subject_type,subject_id,category) VALUES('${u}','post','SYNTHETIC','other') RETURNING id)
      INSERT INTO moderation_report_captures(report_id,capture_state,snapshot) SELECT id,'ok',jsonb_build_object('state','ok','excerpt','${envelope(f)}'::text) FROM r`,
    'telegraph_report_evidence.media_url_snapshot': (f, u) => `${report(u)},media_url_snapshot) SELECT id,'message',gen_random_uuid(),'${f}' FROM r`,
    'telegraph_report_evidence.body_snapshot': (f, u) => `${report(u)},body_snapshot) SELECT id,'message',gen_random_uuid(),'${envelope(f)}' FROM r`,
    'telegraph_report_evidence.context': (f, u) => `${report(u)},context) SELECT id,'thread',gen_random_uuid(),jsonb_build_object('window','most_recent','messages',jsonb_build_array(jsonb_build_object('body','${envelope(f)}'::text))) FROM r`,
  };
  const evidence = (key: string) => key.startsWith('telegraph_');
  let uploads = 0;
  /** One upload is three files, and a row names only the first. */
  const upload = (owner: string) => { const base = `post-media/${owner}/${1_700_000_001_000 + ++uploads}`, files = ['.jpg', '.thumb.jpg', '.feed.jpg'].map(kind => base + kind); files.forEach(providers.put); return files; };
  it('a cover and the evidence of a report keep their file with its copies, because the row stays: the reply says how many, and nothing is marked', async () => {
    assert.deepEqual(Object.keys(ROWS).sort(), STAYING_ROWS.map(({ table, column }) => `${table}.${column}`).sort());
    const other = await neighbour(), s = await leaver(), files: Record<string, string[]> = {};
    // The person made each row where that is possible. Of a message only what somebody else reported stays.
    for (const [key, insert] of Object.entries(ROWS)) { files[key] = upload(s.user); await db.exec(insert(files[key]![0]!, evidence(key) ? other.id : s.user)); }
    const outcome = await attempt(s), stays = Object.values(files).flat();
    assert.equal(outcome.ok, true, wrong(outcome));
    assert.deepEqual([stepOf(outcome)!.count, outcome.warnings], [s.unnamed.length, ['9 file(s) in the folders of this person were kept, because an event, a trip or a circle that stays has them as its cover', '3 file(s) in the folders of this person were kept, because a place that they sent in for everybody stays and shows them', '18 file(s) in the folders of this person were kept, because a report that stays has them as evidence']]);
    await assertFinished(s, { files: stays }); other.untouched();
    for (const [key, [file]] of Object.entries(files)) { const [table, column] = key.split('.'); assert.equal((await db.query<Row>(`SELECT 1 FROM ${table} WHERE ${column}::text LIKE '%${file}%'`)).length, 1, `${key} is still there and still names the file`); }
  });
  it('they stay as well when a row of the person names the same file, and what only that row names goes', async () => {
    const other = await neighbour(), s = await leaver(), [cover, album, reported, sent] = [upload(s.user), upload(s.user), upload(s.user), upload(s.user)], event = randomUUID(), chat = randomUUID();
    // The host of an event is named beside its cover, and a reported photo by its message.
    await db.exec(`INSERT INTO events(id,title,host_id,cover_url) VALUES('${event}','SYNTHETIC','${s.user}','${cover[0]}');
      INSERT INTO event_media(event_id,uploader_id,media_url,caption) VALUES('${event}','${s.user}','${cover[0]}','cover'),('${event}','${s.user}','${album[0]}',NULL);
      INSERT INTO message_threads(id,thread_type,created_by) VALUES('${chat}','direct','${other.id}');
      INSERT INTO messages(thread_id,sender_id,body,msg_type,media_type,media_url) VALUES('${chat}','${s.user}','','image','image','${reported[0]}'),('${chat}','${s.user}','','image','image','${sent[0]}')`);
    await db.exec(ROWS['telegraph_report_evidence.media_url_snapshot']!(reported[0]!, other.id));
    const outcome = await attempt(s), aside = outcome.steps.find(({ step }) => step === 'set_aside_needed_files');
    assert.equal(outcome.ok, true, wrong(outcome));
    assert.deepEqual([aside?.ok, outcome.warnings], [true, ['3 file(s) in the folders of this person were kept, because an event, a trip or a circle that stays has them as its cover', '3 file(s) in the folders of this person were kept, because a report that stays has them as evidence']]);
    assert.deepEqual(left(s), [...cover, ...reported].sort(), 'the album picture and the other photo are gone');
    assert.deepEqual(await db.query<Row>(`SELECT (SELECT cover_url FROM events WHERE id='${event}') AS cover, (SELECT count(*)::int FROM event_media WHERE event_id='${event}') AS named, (SELECT count(*)::int FROM messages WHERE thread_id='${chat}' AND media_url IS NOT NULL) AS sent`), [{ cover: cover[0], named: 0, sent: 0 }]);
    other.untouched();
  });
  it('the evidence of a report by this person goes with the report, and its files go as well', async () => {
    const s = await leaver(), keys = Object.keys(ROWS).filter(evidence), files = keys.map(key => ({ key, file: upload(s.user)[0]! }));
    for (const { key, file } of files) await db.exec(ROWS[key]!(file, s.user));
    const outcome = await attempt(s);
    assert.deepEqual([outcome.ok, stepOf(outcome)!.count, outcome.warnings], [true, s.unnamed.length + 9, []], wrong(outcome));
    await assertFinished(s);
    for (const { file } of files) assert.equal((await db.query<Row>(`SELECT 1 FROM telegraph_report_evidence e WHERE to_jsonb(e)::text LIKE '%${file}%'`)).length, 0);
  });
  it('the same when a message of theirs names the file: it is left for the last step, and goes with the report', async () => {
    const other = await neighbour(), s = await leaver(), file = upload(s.user), chat = randomUUID();
    await db.exec(`INSERT INTO message_threads(id,thread_type,created_by) VALUES('${chat}','direct','${other.id}'); INSERT INTO messages(thread_id,sender_id,body,msg_type,media_type,media_url) VALUES('${chat}','${s.user}','','image','image','${file[0]}')`);
    await db.exec(ROWS['telegraph_report_evidence.media_url_snapshot']!(file[0]!, s.user));
    const outcome = await attempt(s), aside = outcome.steps.find(({ step }) => step === 'set_aside_needed_files');
    assert.deepEqual([outcome.ok, aside?.ok, (aside?.count ?? 0) > 0, outcome.warnings], [true, true, true, []], wrong(outcome));
    await assertFinished(s); other.untouched();
  });
  // Such rows are older than the triggers that refuse them today.
  const unguarded = (sql: string) => db.exec(`BEGIN; SET LOCAL session_replication_role=replica; ${sql}; COMMIT`).catch(async error => { await db.exec('ROLLBACK'); throw error; });
  it('a file in a post or a media record of somebody else stays, its name is kept, and the receipt is marked', async () => {
    const other = await neighbour(), s = await leaver(), [shown, registered] = [upload(s.user), upload(s.user)], post = randomUUID(), path = (file: string) => file.replace('post-media/', '');
    await unguarded(`INSERT INTO posts(id,author_id,content,visibility,status) VALUES('${post}','${other.id}','SYNTHETIC','private','active');
      INSERT INTO post_media(post_id,user_id,media_type,mime_type,storage_path,processing_status,moderation_status) VALUES('${post}','${other.id}','image','image/jpeg','${path(shown[0]!)}','ready','approved');
      INSERT INTO media_assets(owner_user_id,uploader_user_id,storage_bucket,storage_path,media_type,mime_type,size_bytes,width,height,moderation_status,processing_status) VALUES('${other.id}','${other.id}','post-media','${path(registered[0]!)}','image','image/jpeg',100,10,10,'approved','ready')`);
    const outcome = await attempt(s), stays = [...shown, ...registered];
    assert.deepEqual([outcome.ok, stepOf(outcome)!.count, outcome.warnings], [true, s.unnamed.length, ['6 file(s) in the folders of this person were kept, because a media record or a post of somebody else has them — those objects may remain in storage']], wrong(outcome));
    await assertFinished(s, { files: stays, names: stays, mark: '+storage-unconfirmed' }); other.untouched();
    const open = (await openReceipts(db.client, 199))!.receipts.find(({ id }) => id === s.request)!;
    assert.deepEqual([open.marks, open.files.map(({ bucket, path }) => `${bucket}/${path}`).sort()], [['storage-unconfirmed'], [...stays].sort()], 'an administrator finds the names beside the mark');
  });

  // ── What Storage refuses, or does not say ─────────────────────────────────
  for (const mode of ['refuse', 'keep', 'reject'] as const) it(`a removal that Storage answers with "${mode}" leaves the file named and the receipt marked`, async () => {
    const other = await neighbour(), s = await leaver(), file = s.unnamed.find(name => name.startsWith('generated-media-private/'))!;
    providers.fail('storage.remove', file, mode);
    const outcome = await attempt(s);
    assert.deepEqual([outcome.ok, stepOf(outcome)!.count, outcome.warnings], [true, s.unnamed.length - 1, ['1 file(s) in the folders of this person were not confirmed removed — those objects may remain in storage']], wrong(outcome));
    await assertFinished(s, { files: [file], names: [file], mark: '+storage-unconfirmed' }); other.untouched();
  });
  it('a removal whose reply is lost is looked up, and leaves a clean receipt', async () => {
    const s = await leaver(); providers.fail('storage.remove', s.unnamed[0]!, 'lost');
    const outcome = await attempt(s); assert.deepEqual([outcome.ok, outcome.warnings], [true, []], wrong(outcome));
    await assertFinished(s);
  });
  for (const [what, stop, error] of [
    ['the first folder', { call: 'storage.list', nth: 1 }, /^own_folders_unread:/], ['a folder inside a folder', { call: 'storage.list', nth: 20 }, /^own_folders_unread:/], ['the second look', { call: 'storage.list', nth: 60 }, /^own_folders_unread:/],
    ['the copies of reported posts', { call: 'GET moderation_report_captures', nth: 2 }, NEEDS_UNREAD], ['the evidence of reported messages', { call: 'GET telegraph_report_evidence', nth: 6 }, NEEDS_UNREAD],
  ] as const) for (const at of ['before', 'after'] as const) it(`when ${what} cannot be read the identity is kept (${at === 'before' ? 'refused' : 'reply lost'}), and the next attempt finishes with a clean receipt`, async () => {
    const other = await neighbour(), s = await leaver(), first = await attempt(s, { ...stop, at, then: 'fail' });
    await assertStopped(s, first, error);
    assert.match(erasureHoldRefusal(first)!, /Start another reviewed attempt/);
    assert.deepEqual([left(s), await kept(s)], [what === 'the second look' ? [] : [...s.unnamed].sort(), []], 'nothing goes before everything was read');
    const second = await attempt(s); assert.deepEqual([second.ok, second.warnings], [true, []], wrong(second));
    await assertFinished(s); other.untouched();
  });
  // The same question is asked before the first removal by name. There the rows still lead to the files.
  for (const [what, stop] of [['a cover', { call: 'GET events' }], ['a place', { call: 'GET discovery_places' }], ['a report', { call: 'GET telegraph_report_evidence', nth: 3 }]] as const)
    for (const at of ['before', 'after'] as const) it(`when nobody can say whether ${what} needs a file, none is removed by its name and the rows stay (${at === 'before' ? 'refused' : 'reply lost'}), and the next attempt finishes with a clean receipt`, async () => {
      const other = await neighbour(), s = await leaver(), file = upload(s.user), event = randomUUID(), host = (await db.seedUser('leftover-host')).id;
      await db.exec(`INSERT INTO events(id,title,host_id) VALUES('${event}','SYNTHETIC','${host}'); INSERT INTO event_media(event_id,uploader_id,media_url) VALUES('${event}','${s.user}','${file[0]}')`);
      const named = async () => (await db.query<Row>(`SELECT 1 FROM event_media WHERE event_id='${event}'`)).length;
      const first = await attempt(s, { ...stop, at, then: 'fail' }), receipt = await h.receiptOf(s.generation);
      assert.deepEqual([first.ok, first.steps.filter(({ ok }) => !ok).map(({ step, error }) => [step, error])], [false, [['set_aside_needed_files', NEEDS_UNREAD], ['confirm_file_names', 'file_names_unread:who still needs a file']]]);
      assert.match(erasureHoldRefusal(first)!, /could be read: who still needs a file\. .*Start another reviewed attempt/);
      assert.deepEqual([await h.authPresent(s.user), receipt.status, receipt.worker_version, await named(), [...s.unnamed, ...file].filter(name => !left(s).includes(name)), await kept(s)], [true, 'failed', DELETION_WORKER_VERSION, 1, [], []]);
      const second = await attempt(s); assert.deepEqual([second.ok, second.warnings, await named()], [true, [], 0], wrong(second));
      await assertFinished(s); other.untouched();
    });
  it('names that cannot be stored keep the identity, and the next attempt finds the file again', async () => {
    const s = await leaver(), file = s.unnamed.find(name => name.startsWith('generated-media-private/'))!; providers.fail('storage.remove', file, 'keep');
    const first = await attempt(s, { call: 'POST account_deletion_files_unconfirmed', at: 'before', then: 'fail' });
    await assertStopped(s, first, /^keep the names of files in doubt/);
    assert.deepEqual([left(s), await kept(s)], [[file], []]);
    const second = await attempt(s); assert.deepEqual([second.ok, stepOf(second)!.count, second.warnings], [true, 1, []], wrong(second));
    await assertFinished(s);
  });
  it('a bucket that does not exist yet is no obstacle, and when none is shown nothing is taken for empty', async () => {
    const own = await openErasureProviders(join(folder, 'missing.jsonl'), removeIdentity), workers = erasureWorkers(db.databaseUrl!, own.url);
    try {
      const { user, generation, opts } = await h.requested(), worker = await workers.start(), files = [...[...h.objects].filter(path => path.includes(`/${user}/`)), ...everywhere(user).filter(name => !name.startsWith('generated-'))];
      files.forEach(own.put); const run = async () => (await worker.run<DeletionOutcome>('execute', [user, opts], ...stops).result)!; let stops: Stop[] = [{ call: 'storage.list', at: 'before', then: 'fail' }];
      // Get past the rows first, so that the next attempt meets the missing buckets in this step.
      assert.equal(stepOf(await run())!.ok, false); stops = [];
      for (const bucket of ['post-media', 'profile-media', 'generated-media-private']) own.missing.add(bucket);
      const none = await run(); assert.deepEqual([none.ok, stepOf(none)!.error, await h.authPresent(user)], [false, `${FOLDERS_UNREAD}:post-media, profile-media, generated-media-private`, true]);
      own.missing.delete('post-media'); own.missing.delete('profile-media');
      const some = await run(); assert.deepEqual([some.ok, own.objectsUnder(user), (await h.receiptOf(generation)).worker_version], [true, [], DELETION_WORKER_VERSION], wrong(some));
    } finally { await workers.close(); await own.close(); }
  });

  // ── Workers that die, and two at once ─────────────────────────────────────
  for (const [name, stop] of [
    ['before the first folder is read', { call: 'storage.list', nth: 1, at: 'before' }], ['with some of the folders read', { call: 'storage.list', nth: 12, at: 'after' }],
    ['before the first removal', { call: 'storage.remove', nth: 4, at: 'before' }], ['after the first removal', { call: 'storage.remove', nth: 4, at: 'after' }],
    ['between two buckets', { call: 'storage.remove', nth: 6, at: 'before' }], ['after the last removal', { call: 'storage.remove', nth: 8, at: 'after' }],
    ['before the identity is let go', { call: 'rpc/prepare_account_auth_deletion', at: 'before' }],
  ] as const) it(`a worker killed ${name} leaves the request held, and one of two competing attempts finishes`, async () => {
    const other = await neighbour(), s = await leaver(), worker = await take();
    assert.equal(await execute(worker, s, { ...stop, then: 'die' }).result, null); assert.equal(worker.alive(), false);
    const before = [left(s), removals(s).length], again = await attempt(s);
    assert.deepEqual([again.steps[0]!.error, [left(s), removals(s).length], await h.authPresent(s.user)], ['deletion_not_claimable', before, true], 'a held request does not change');
    await release(s);
    const outcomes = await Promise.all([attempt(s), attempt(s)]);
    assert.deepEqual(outcomes.map(({ ok }) => ok).sort(), [false, true], outcomes.map(wrong).join());
    await assertFinished(s); other.untouched();
  });
  it('a worker killed after a name was stored: the next attempt tries that file again, and lets go of the name', async () => {
    const s = await leaver(), file = s.unnamed.find(name => name.startsWith('generated-media-private/'))!, worker = await take(); providers.fail('storage.remove', file, 'keep');
    assert.equal(await execute(worker, s, { call: 'POST account_deletion_files_unconfirmed', at: 'after', then: 'die' }).result, null);
    assert.deepEqual([left(s), await kept(s)], [[file], [file]]);
    await release(s); const outcome = await attempt(s); assert.equal(outcome.ok, true, wrong(outcome));
    await assertFinished(s);
  });
  it('two attempts that really run side by side remove each file once, and only the one that holds the request finishes', async () => {
    const other = await neighbour(), s = await leaver(), pause = { call: 'storage.remove', at: 'before', then: 'pause' } as const, [older, newer] = [await take(), await take()];
    const first = execute(older, s, { ...pause, nth: 4 }); await first.paused; await release(s);
    // The rows are gone by now, so this is the first removal of the newer one.
    const second = execute(newer, s, { ...pause, nth: 1 }); await second.paused;
    first.resume(); second.resume();
    const outcomes = await Promise.all([first.result, second.result]); [older, newer].forEach(give);
    assert.deepEqual(outcomes.map(outcome => outcome!.ok), [false, true], outcomes.map(outcome => wrong(outcome!)).join());
    await assertFinished(s); other.untouched();
  });
  it('a worker that wakes up after another one finished stores no name, not even for a file it finds', async () => {
    const other = await neighbour(), s = await leaver(), late = `post-media/${s.user}/late.jpg`, worker = await take();
    const old = execute(worker, s, { call: 'storage.list', nth: 1, at: 'before', then: 'pause' }); await old.paused; await release(s);
    assert.equal((await attempt(s)).ok, true); await assertFinished(s); const finished = await h.receiptOf(s.generation);
    providers.put(late); providers.fail('storage.remove', late, 'keep'); old.resume();
    const outcome = (await old.result)!; give(worker);
    assert.deepEqual([outcome.ok, await kept(s), left(s), await h.receiptOf(s.generation)], [false, [], [late], finished], 'nobody would look at that name any more');
    other.untouched();
  });

  // ── Files that arrive ─────────────────────────────────────────────────────
  for (const [when, stop] of [['while the profile is emptied', { call: 'PATCH profiles', at: 'before' }], ['after the folders were read once', { call: 'storage.remove', nth: 4, at: 'before' }], ['after the files were removed', { call: 'storage.remove', nth: 8, at: 'after' }]] as const)
    it(`a file that arrives ${when} goes as well`, async () => {
      const s = await leaver(), worker = await take(), late = `post-media/${s.user}/1700000009999.jpg`, run = execute(worker, s, { ...stop, then: 'pause' });
      await run.paused; providers.put(late); run.resume();
      const outcome = (await run.result)!; give(worker);
      assert.deepEqual([outcome.ok, stepOf(outcome)!.count, outcome.warnings], [true, s.unnamed.length + 1, []], wrong(outcome));
      await assertFinished(s);
    });
  it('KNOWN LIMIT: a file that lands after the last look stays, and nothing says so (an upload address works for two hours)', async () => {
    const s = await leaver(), worker = await take(), late = `post-media/${s.user}/1700000009999.jpg`, run = execute(worker, s, { call: 'rpc/prepare_account_auth_deletion', at: 'before', then: 'pause' });
    await run.paused; providers.put(late); run.resume();
    const outcome = (await run.result)!; give(worker);
    assert.deepEqual([outcome.ok, outcome.warnings], [true, []], wrong(outcome)); await assertFinished(s, { files: [late] });
  });

  // ── The live schema, and Storage's own function ───────────────────────────
  it('every row that keeps a file outlasts the account, but for the evidence of a report by that person', async () => {
    const tables = [...new Set(STAYING_ROWS.map(({ table }) => table))];
    const gone = (await db.query<Row>(`WITH RECURSIVE gone(rel) AS (SELECT 'auth.users'::regclass::oid UNION SELECT c.conrelid FROM gone JOIN pg_constraint c ON c.confrelid=gone.rel AND c.contype='f' AND c.confdeltype='c')
      SELECT rel::regclass::text AS name FROM gone WHERE rel::regclass::text IN (${tables.map(table => `'${table}'`)})`)).map(row => row.name);
    assert.deepEqual(gone, ['telegraph_report_evidence']);
    const links = async (table: string) => (await db.query<Row>(`SELECT a.attname||' -> '||c.confrelid::regclass::text AS link FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey) WHERE c.contype='f' AND c.conrelid='public.${table}'::regclass AND c.confdeltype='c'`)).map(row => row.link);
    assert.deepEqual([await links('telegraph_report_evidence'), await links('reports')], [['report_id -> reports'], ['reporter_id -> profiles']], 'it goes with the report, and the report only with whoever made it');
  });
  it('every column that holds a file or an address in a row without a link to an account has a reason', async () => {
    const found = (await db.query<Row>(`WITH RECURSIVE gone(rel) AS (SELECT 'auth.users'::regclass::oid UNION SELECT c.conrelid FROM gone JOIN pg_constraint c ON c.confrelid=gone.rel AND c.contype='f' AND c.confdeltype='c'),
      linked AS (SELECT rel FROM gone UNION SELECT c.conrelid FROM pg_constraint c WHERE c.contype='f' AND c.confdeltype IN ('n','d') AND c.confrelid IN ('auth.users'::regclass,'public.profiles'::regclass))
      SELECT c.relname||'.'||a.attname AS key FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid AND c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') WHERE c.oid NOT IN (SELECT rel FROM linked) AND a.attnum>0 AND NOT a.attisdropped
        AND a.atttypid IN ('text'::regtype,'text[]'::regtype,'varchar'::regtype) AND a.attname ~ '(^|_)(url|uri|path|file|photo|image|avatar|thumbnail|poster|video|audio|selfie|attachment|media|cover|icon|logo|picture|artwork|banner|src)s?(_snapshot)?$'`)).map(row => String(row.key));
    assert.ok(found.length > 20, `the schema was read (${found.length})`);
    assert.deepEqual(found.filter(key => !(key in UNLINKED_FILE_COLUMNS)).sort(), [], 'a new column can name a file: if its row stays and needs the file, it belongs in STAYING_ROWS (ownFolders.ts), and otherwise it needs a reason');
    assert.deepEqual(Object.keys(UNLINKED_FILE_COLUMNS).filter(key => !found.includes(key)), [], 'a reviewed column is gone');
  });
  /** Storage's own list, with its code from the baseline, over rows that nobody else sees.
   * Nothing of it stays. */
  const ofStorage = (what: string) => { const baseline = readFileSync(join(API_DIR, 'baseline/20260819_baseline_structure.sql'), 'utf8'), from = baseline.indexOf(what); assert.ok(from >= 0, what); return baseline.slice(from, baseline.indexOf('\n\n\n--\n', from)); };
  async function overStorage(run: (search: (folder: string, options: { limit: number; offset: number; search?: string; order: string }, bucket?: string) => Promise<Array<{ name: string; id: string | null }>>, put: (bucket: string, names: Iterable<string>) => Promise<void>, sql: pg.PoolClient) => Promise<void>) {
    const connection = await auth.connect();
    try {
      await connection.query(`BEGIN; ${['CREATE FUNCTION storage.get_common_prefix(', 'CREATE FUNCTION storage.search(', 'CREATE INDEX idx_objects_bucket_id_name_lower '].map(ofStorage).join('\n')}
        INSERT INTO storage.buckets(id,name,public) SELECT name,name,false FROM unnest(ARRAY['post-media','profile-media','generated-media-private','synthetic-folders']) name ON CONFLICT DO NOTHING`);
      await run(async (folder, { limit, offset, search = '', order }, bucket = 'synthetic-folders') => {
        const prefix = `${folder}${folder && !folder.endsWith('/') ? '/' : ''}`; // as the server calls it
        return (await connection.query('SELECT name, id FROM storage.search($1,$2,$3,$4,$5,$6,$7,$8)', [prefix, bucket, limit, `${prefix}${search}`.split('/').length, offset, search, 'name', order])).rows;
      }, async (bucket, names) => { await connection.query('INSERT INTO storage.objects(bucket_id,name) SELECT $1, unnest($2::text[])', [bucket, [...names]]); await connection.query('ANALYZE storage.objects'); }, connection);
    } finally { await connection.query('ROLLBACK'); connection.release(); }
  }
  it('the folders of these tests answer exactly as storage.search does', async () => overStorage(async (search, put, sql) => {
    // The C locale folds ASCII only. Probe lower() independently of the function under test.
    const { rows: [probe] } = await sql.query<{ folded: string }>("SELECT lower('AÉ') AS folded");
    assert.ok(probe?.folded === 'aÉ' || probe?.folded === 'aé');
    const fold = probe.folded === 'aÉ'
      ? (value: string) => value.replace(/[A-Z]/g, letter => letter.toLowerCase())
      : (value: string) => value.toLowerCase();
    let state = 7; const random = (n: number) => { state = (state * 1103515245 + 12345) & 0x7fffffff; return state % n; };
    const parts = ['a', 'A', 'ab', 'a.jpg', 'a.jpg.thumb.jpg', 'a-1', 'B', 'b', 'z z', '', '..', '%2e', 'é', 'É', '1', '10', '1.mp4', '1.mp4.parts', '1.mp4.poster.jpg'], names = new Set<string>();
    for (let n = 0; n < 900; n++) names.add(`${['U', 'u', 'V'][random(3)]}/${Array.from({ length: 1 + random(3) }, () => parts[random(parts.length)]).join('/')}`);
    for (let n = 0; n < 1300; n++) { const name = `L/${String(n).padStart(5, '0')}`; names.add(name); names.add(`${name}.poster.jpg`); if (n % 400 === 3) names.add(`${name}-x/only`); }
    await put('synthetic-folders', names); let compared = 0;
    for (const folder of ['', 'U', 'u/', 'U/a', 'u/A/', 'U//', 'U/..', 'L', 'V/é', 'V/É/', 'nothing']) for (const order of ['asc', 'desc']) for (const [limit, offset, start] of [[100, 0, ''], [7, 5, ''], [7, 205, ''], [100, 700, ''], [1000, 0, ''], [1000, 1000, ''], [500, 2500, ''], [2000, 0, ''], [3, 1, '1.mp4']] as const) {
      const alike = (list: Array<{ name: string; id: string | null }>) => list.map(({ name, id }) => `${fold(name)}${id === null ? '/' : ''}`); // Storage may return either spelling of a folded folder
      const real = await search(folder, { limit, offset, search: start, order });
      assert.deepEqual(alike(listFolder(names, folder, { limit, offset, search: start, sortBy: { column: 'name', order } }, undefined, fold)), alike(real), JSON.stringify({ folder, order, limit, offset, start })); compared += real.length;
    }
    assert.ok(compared > 5000, `enough was compared (${compared})`);
    // Each of the two gaps is among those pages: a name that continues the last one of a round, and a folder with one file on the way down.
    const pages = async (order: string, limit: number) => { const seen = new Set<string>(); for (let offset = 0; ;) { const page = await search('L', { limit, offset, order }); if (page.length === 0) return seen; for (const { name } of page) seen.add(name); offset += page.length; } };
    assert.deepEqual([2604 - (await pages('asc', 100)).size, 2604 - (await pages('desc', 100)).size].map(missing => missing > 0), [true, true]);
  }));
  it('the removal over Storage\'s own list finds what one direction passes over, and nothing of somebody else', async () => overStorage(async (search, put, sql) => {
    const [person, other] = [randomUUID(), randomUUID()], rounds = Array.from({ length: 1200 }, (_, at) => String(1_700_000_000_000 + at));
    // The first name makes the thousandth one a video, whose poster follows. The folders come later, because each begins a new round.
    const loose = ['0.jpg', ...rounds.flatMap(name => [`${name}.mp4`, `${name}.mp4.poster.jpg`])], single = rounds.filter((_, at) => at % 100 === 50 && at > 700), own = [...loose, ...single.map(name => `${name}/only.jpg`), 'voice/1.m4a', 'Voice/2.m4a'].map(name => `${person}/${name}`), beside = [`${other}/1700000000000.mp4`, `${person}-x/1.jpg`];
    await put('post-media', [...own, `${person.toUpperCase()}/capitals.jpg`, `message-upload-parts/${person}/1.parts/00000`, ...beside]); await put('profile-media', [`avatars/${person}/1.jpg`, `avatars/${other}/1.jpg`]);
    for (const [order, direction] of [['asc', 'upwards'], ['desc', 'downwards']] as const) {
      const seen = new Set<string>(); for (let offset = 0; ;) { const page = await search(`${person}/`, { limit: 1000, offset, order }, 'post-media'); if (page.length === 0) break; for (const { name } of page) seen.add(name.toLowerCase()); offset += page.length; }
      assert.ok(seen.size < loose.length + single.length + 2, `${direction} the list passes over names, so one direction is not enough (${seen.size})`);
    }
    const looks: string[][] = [[]], client: any = { from: (table: string) => db.client.from(table), storage: {
      getBucket: async (id: string) => (await sql.query('SELECT id FROM storage.buckets WHERE id=$1', [id])).rowCount ? { data: { id }, error: null } : { data: null, error: BUCKET_MISSING },
      from: (bucket: string) => ({
        list: async (folder: string, options: any) => { if (looks.at(-1)!.length > 0) looks.push([]); return { data: await search(folder, { limit: options.limit, offset: options.offset, order: options.sortBy.order }, bucket), error: null }; },
        info: async (path: string) => (await sql.query('SELECT 1 FROM storage.objects WHERE bucket_id=$1 AND name=$2', [bucket, storedKey(path)])).rowCount ? { data: {}, error: null } : { data: null, error: OBJECT_MISSING },
        remove: async (paths: string[]) => { looks.at(-1)!.push(...paths); return { data: (await sql.query('DELETE FROM storage.objects WHERE bucket_id=$1 AND name=ANY($2) RETURNING name', [bucket, paths])).rows, error: null }; },
      }) } };
    const result = await clearOwnFolders(client, person), rest = (await sql.query(`SELECT bucket_id||'/'||name AS name FROM storage.objects WHERE name LIKE '%'||$1||'%' OR name ILIKE '%'||$2||'%' ORDER BY 1`, [other, person])).rows.map(row => row.name);
    assert.deepEqual([result.removed, result.left, rest], [own.length + 3, [], [...beside.map(name => `post-media/${name}`), `profile-media/avatars/${other}/1.jpg`].sort()]);
    const first = new Set(looks[0]); assert.deepEqual(own.filter(name => !first.has(name) && !/voice/i.test(name)), [], 'both directions together found all of them at the first look');
  }));
});

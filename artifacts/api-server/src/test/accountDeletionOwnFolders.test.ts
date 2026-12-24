/** The files of a leaving person that no row names (services/accountDeletion/ownFolders.ts):
 * which folders are read, what stays, and when the deletion has to stop. The folders
 * answer like Storage's own function does, see helpers/storageFolders.ts. Real deletions
 * over PostgreSQL are in db/accountDeletionLeftoverFiles.db.test.ts. */
import { PERMANENT_DELETION_TEST_OPTIONS } from './helpers/accountDeletionAuthorizationFixture.js'; import './helpers/withoutRulings.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { logger } from '../lib/logger.js';
import { ownerFromPath } from '../lib/mediaAccess.js';
import { executeAccountDeletion, type DeletionOutcome } from '../services/accountDeletion/AccountDeletionService.js';
import { erasureHoldRefusal } from '../services/accountDeletion/erasureHolds.js';
import { clearOwnFolders, FILES_STUCK, FOLDERS_UNREAD, MEDIA_RECORD_MADE, MORE_FILES, NEEDS_UNREAD, ownFoldersRefusal, PERSON_FOLDERS, STAYING_ROWS, whatStayed, type OwnFolders } from '../services/accountDeletion/ownFolders.js';
import { readReceiptStamp } from '../services/accountDeletion/receiptEvidence.js';
import { REVIEWED_FILE_COLUMNS } from './helpers/accountFileColumns.js';
import { accountId, accountMediaFixture, assetId, otherId, source, type Row } from './helpers/accountMediaDeletionFixture.js';
import { awaitLoggerTransportReady } from './helpers/loggerTransportReady.js';
import { BUCKET_MISSING } from './helpers/storageFolders.js';
import { OTHER_CALLS, SOURCE, STORAGE_WRITERS, storageWrites, writesIn } from './helpers/storageWriters.js';

before(async () => { await awaitLoggerTransportReady(); });
const fetchBefore = globalThis.fetch;
globalThis.fetch = async () => { throw new Error('Synthetic test forbids network'); };
after(() => { globalThis.fetch = fetchBefore; });

/** With letters, so that it can be written in capitals. */
const person = 'abcdefab-cdef-4abc-8def-abcdefabcdef', PERSON = person.toUpperCase(), stranger = 'fedcbafe-dcba-4fed-8cba-fedcbafedcba', job = '99999999-9999-4999-8999-999999999999';
const outage = { status: 500, message: 'Synthetic outage' };

interface Call { name: 'getBucket' | 'list' | 'info' | 'remove'; bucket: string; folder?: string; options?: any; paths?: string[] }
/** Rows and stored files, and a client that shows every call to Storage. `answer` can give
 * a reply of its own, or change the world while the call is under way. */
function world({ files = [], rows = {}, answer = () => undefined }: { files?: string[]; rows?: Record<string, Row[]>; answer?: (call: Call) => unknown } = {}) {
  const fixture = accountMediaFixture(rows), calls: Call[] = [], storage = fixture.client.storage as any;
  for (const file of files) fixture.objects.add(file);
  const ask = async (call: Call, send: () => Promise<unknown>) => { calls.push(call); return await answer(call) ?? send(); };
  const client: any = { ...fixture.client, storage: { getBucket: (bucket: string) => ask({ name: 'getBucket', bucket }, () => storage.getBucket(bucket)), from: (bucket: string) => {
    const real = storage.from(bucket);
    return { ...real, list: (folder: string, options: any) => ask({ name: 'list', bucket, folder, options }, () => real.list(folder, options)),
      info: (path: string) => ask({ name: 'info', bucket, paths: [path] }, () => real.info(path)), remove: (paths: string[]) => ask({ name: 'remove', bucket, paths }, () => real.remove(paths)) };
  } } };
  return { fixture, client, calls, left: () => [...fixture.objects].sort(), rows: fixture.rows };
}
const counts = ({ removed, cover, place, report, others, doubt }: OwnFolders) => ({ removed, cover, place, report, others, doubt });
const only = (values: Partial<ReturnType<typeof counts>>) => ({ removed: 0, cover: 0, place: 0, report: 0, others: 0, doubt: 0, ...values });

describe('the folders of a person', () => {
  /** One file in every place the app writes to, by whose id is in the name. */
  const everywhere = (id: string) => [
    `post-media/${id}/1700000000001.jpg`, `post-media/${id}/1700000000001.thumb.jpg`, `post-media/${id}/1700000000002.mp4`, `post-media/${id}/1700000000002.mp4.poster.jpg`,
    `post-media/${id}/composer-drafts/${job}.jpg`, `post-media/${id}/capture-stamps/${job}.png`, `post-media/${id}/voice/1700000000003.m4a`, `post-media/${id}/telegraph-forwards/${job}/0`,
    `post-media/${id}/${job}/${assetId}.mp4`, `post-media/${id}/${job}/${assetId}.mp4.parts/00001`, `post-media/message-upload-parts/${id}/${job}.parts/00001`,
    `post-media/stories/${id}/1.jpg`, `post-media/memories/${id}/2026/12/1.jpg`, `post-media/avatars/${id}/1.jpg`, `post-media/covers/${id}/1.jpg`,
    `profile-media/avatars/${id}/${job}.jpg`, `profile-media/covers/${id}/cover.jpg`, `profile-media/${id}/1.jpg`, `profile-media/stories/${id}/1.jpg`,
    `generated-media-private/${id}/${job}/output.webp`,
  ];
  /** Files that lie beside those, and of which none is this person's by its folder. */
  const beside = [...everywhere(stranger), `post-media/${person}-copy/1.jpg`, `post-media/x${person}/1.jpg`, `post-media/groups/${person}/1.jpg`, `post-media/${person}.jpg`, `post-media/stories/${person}.jpg`,
    `post-media/_recovered/${assetId}/original.jpg`, `post-media/_retained/${assetId}/${job}/original`, `post-media/manual-captions/${assetId}/v1.json`, `post-media/generated-visuals/event/${job}/1/hero.webp`,
    `stamp-artwork/catalog/${job}/1.png`, `some-other-bucket/${person}/1.jpg`];

  for (const [spelling, files] of [['as usual', everywhere(person)], ['in capital letters', everywhere(PERSON)], ['both ways', [...everywhere(person), ...everywhere(PERSON)]]] as const) for (const given of [person, PERSON])
    it(`every one is cleared with the id written ${spelling}, and nothing beside it goes (asked for ${given === person ? 'as usual' : 'in capitals'})`, async () => {
      const { client, left } = world({ files: [...files, ...beside] });
      const result = await clearOwnFolders(client, given);
      assert.deepEqual([counts(result), result.left, result.gone], [only({ removed: files.length }), [], []]);
      assert.deepEqual(left(), [...beside].sort());
      assert.deepEqual(counts(await clearOwnFolders(client, given)), only({}), 'nothing is left for a second run');
      assert.deepEqual(left(), [...beside].sort());
    });
  it('anything but the id of an account is refused before a folder is read', async () => {
    for (const id of ['', 'stories', '_recovered', '..', `${person}/..`, `${person}-copy`, `stories/${person}`, '%', undefined, null]) {
      const { client, calls, left } = world({ files: beside });
      await assert.rejects(clearOwnFolders(client, id as string), /not the id of an account/); assert.deepEqual([calls, left()], [[], [...beside].sort()], String(id));
    }
  });
  it('each folder that media access calls a person\'s own is among them, in every bucket it looks at', () => {
    const known = ['', 'stories/', 'memories/', 'avatars/', 'covers/', 'message-upload-parts/', 'voice/', 'groups/'].filter(before => ownerFromPath(`${before}${person}/1.jpg`) === person);
    assert.deepEqual(known, ['', 'stories/', 'memories/', 'avatars/', 'covers/']);
    for (const bucket of ['post-media', 'profile-media']) assert.deepEqual(known.filter(before => !PERSON_FOLDERS[bucket]!.includes(before)), [], bucket);
  });
  it('every place in the source that writes a file is listed with its folder, and each folder of a person is read', () => {
    const found = [...new Set(storageWrites())].sort(), listed = [...new Set([...STORAGE_WRITERS.map(({ call }) => call), ...Object.keys(OTHER_CALLS)])].sort();
    assert.ok(found.length > 25, `the source was read (${found.length})`);
    assert.deepEqual(found.filter(call => !listed.includes(call)), [], 'a new place writes into Storage: list it in helpers/storageWriters.ts, and its folder in ownFolders.ts if it holds files of people');
    assert.deepEqual(listed.filter(call => !found.includes(call)), [], 'a listed place is gone or writes something else now');
    assert.deepEqual(STORAGE_WRITERS.filter(({ built: [file, text] }) => !readFileSync(SOURCE + file, 'utf8').includes(text)).map(({ call, built }) => [call, built]), [], 'a name is built differently now, so look at its folder again');
    for (const { call, bucket, folder, nobody } of STORAGE_WRITERS) {
      const before = folder.includes('<id>') ? folder.slice(0, folder.indexOf('<id>')) : null;
      assert.equal(before === null, Boolean(nobody), `${call}: a folder without a person needs a reason, and one with a person has none`);
      if (before !== null) assert.ok(PERSON_FOLDERS[bucket]?.includes(before), `${call}: ${bucket}/${folder} is not read`);
    }
  });
  it('a new place would be noticed, however it is written', () => {
    for (const [text, call] of [
      ["await sc.storage.from('x').upload(name, body)", 'upload(name)'], ["const bucket = pick(); bucket.upload(`${id}/x`, body)", 'upload(`${id}/x`)'],
      ["bucket.uploadToSignedUrl(path, token, body)", 'uploadToSignedUrl(path)'], ["await b\n  .createSignedUploadUrl(\n path)", 'createSignedUploadUrl(path)'],
      ["store.move(a, b)", 'move(a)'], ["store.copy(a, b)", 'copy(a)'], ["sc.storage.from('x').update(path, body)", 'update(path)'], ["bucket.update(path, body)", 'update(path)'],
      ["fetch(`${origin}/storage/v1/object/x/${path}`, { method: 'POST', body })", 'fetch(`${origin}/storage/v1/object/x/${path}`)'], ["fetch(`${origin}/storage/v1/upload/resumable`, { method: \"POST\" })", 'fetch(`${origin}/storage/v1/upload/resumable`)'],
    ] as const) assert.deepEqual(writesIn('new.ts', text), [`new.ts ${call}`], text);
    for (const text of ["sc.from('posts').update({ a: 1 })", 'cipher.update(data)', "fetch(`${origin}/storage/v1/object/list/x`, { method: 'POST' })", "bucket.remove(['x'])", "bucket.list('x')"]) assert.deepEqual(writesIn('new.ts', text), [], text);
  });
});

describe('files that have to stay', () => {
  const FORMS: ReadonlyArray<readonly [name: string, write: (bucket: string, path: string) => string]> = [
    ['as it is stored', (bucket, path) => `${bucket}/${path}`], ['with a slash in front', (bucket, path) => `/${bucket}/${path}`],
    ['the public address', (bucket, path) => `https://project.supabase.co/storage/v1/object/public/${bucket}/${path}`],
    ['a signed address', (bucket, path) => `https://project.supabase.co/storage/v1/object/sign/${bucket}/${path}?token=synthetic`],
    ['the address of a resized picture', (bucket, path) => `https://project.supabase.co/storage/v1/render/image/sign/${bucket}/${path}?width=400&token=synthetic`],
    ['the address of the relay', (bucket, path) => `https://app.invalid/api/media/file/${bucket}/${path}?v=2`], ['the short address of the relay', (bucket, path) => `/api/media/file/${bucket}/${path}`],
    ['escaped inside another address', (bucket, path) => `https://app.invalid/show?file=${encodeURIComponent(`${bucket}/${path}`)}`], ['in an address in an address in an address', (bucket, path) => `https://app.invalid/a?u=${encodeURIComponent(`https://app.invalid/b?u=${encodeURIComponent(`https://app.invalid/c?u=${encodeURIComponent(`${bucket}/${path}`)}`)}`)}`], ['without its bucket', (_bucket, path) => path],
    ['an address nobody here knows', (_bucket, path) => `https://cdn.invalid/stories/${path}`], ['in the middle of a sentence', (bucket, path) => `100% fake, see (${bucket}/${path}), thanks`],
  ];
  const envelope = (url: string) => JSON.stringify({ kind: 'MEDIA_ALBUM', payload: { assets: [{ url: 'post-media/x/1.jpg', mediaType: 'image' }, { url, mediaType: 'image' }] } });
  /** One row of each kind that names the file, the way the app writes it. */
  const ROWS: Readonly<Record<string, (text: string) => Row>> = {
    'events.cover_url': text => ({ id: '1', cover_url: text }), 'trips.cover_url': text => ({ id: '1', cover_url: text }), 'circles.cover_image_url': text => ({ id: '1', cover_image_url: text }),
    'discovery_places.photos': text => ({ id: '1', submitted_by: person, photos: ['https://elsewhere.invalid/1.jpg', text] }),
    'moderation_reports.image_url': text => ({ id: '1', image_url: text, details: null }), 'moderation_reports.details': text => ({ id: '1', image_url: null, details: `Look at this\n\n[Added 2026-12-01 10:00 UTC]\nPhoto: ${text}` }),
    'moderation_report_captures.snapshot': text => ({ report_id: '1', snapshot: { state: 'ok', excerpt: envelope(text), accountableUserId: person } }),
    'telegraph_report_evidence.media_url_snapshot': text => ({ id: '1', report_id: 'theirs', media_url_snapshot: text }), 'telegraph_report_evidence.body_snapshot': text => ({ id: '1', report_id: 'theirs', body_snapshot: envelope(text) }),
    'telegraph_report_evidence.context': text => ({ id: '1', report_id: 'theirs', context: { window: 'most_recent', messages: [{ id: 'm', authorId: person, body: envelope(text), msgType: 'media_album' }] } }),
  };
  const upload = [`post-media/${person}/1700000000001.jpg`, `post-media/${person}/1700000000001.thumb.jpg`, `post-media/${person}/1700000000001.feed.jpg`];
  const goes = [`post-media/${person}/1700000000002.jpg`, `post-media/${person}/17000000000011.jpg`, `post-media/${person}/170000000000.jpg`, `post-media/${person}/voice/1700000000001.m4a`, `profile-media/${person}/1700000000002.jpg`];
  const others = [`post-media/${stranger}/1700000000001.jpg`, `post-media/${stranger}/1700000000002.jpg`];

  it('the list is every reviewed column that says so, and the cases below run on each', () => {
    const listed = STAYING_ROWS.map(({ table, column }) => `${table}.${column}`);
    const reviewed = Object.entries(REVIEWED_FILE_COLUMNS).filter(([, reason]) => /\bstays\b|evidence for a report/.test(reason)).map(([key]) => key);
    assert.deepEqual(reviewed.sort(), ['circles.cover_image_url', 'discovery_places.photos', 'events.cover_url', 'moderation_reports.image_url', 'telegraph_report_evidence.context', 'telegraph_report_evidence.media_url_snapshot', 'trips.cover_url']);
    assert.deepEqual(reviewed.filter(key => !listed.includes(key)), [], 'a column whose file stays is not searched');
    assert.deepEqual(Object.keys(ROWS).sort(), [...listed].sort());
  });
  for (const { table, column, because } of STAYING_ROWS) for (const [form, write] of FORMS)
    it(`${table}.${column} keeps the file it names, ${form}, with its smaller copies and nothing else`, async () => {
      for (const id of [person, PERSON]) {
        const own = (files: string[]) => files.map(file => file.replace(person, id)), { client, left } = world({ files: [...own(upload), ...own(goes), ...others], rows: { [table]: [ROWS[`${table}.${column}`]!(write('post-media', `${id}/1700000000001.jpg`))] } });
        const result = await clearOwnFolders(client, person);
        assert.deepEqual([counts(result), result.left], [only({ removed: goes.length, [because]: upload.length }), []]);
        assert.deepEqual(left(), [...own(upload), ...others].sort());
      }
    });
  it('a row that names a copy keeps the original as well, and the parts it was sent in go', async () => {
    const slot = `${person}/${job}/${assetId}.mp4`, files = [`post-media/${slot}`, `post-media/${slot}.poster.jpg`, `post-media/${slot}.captions.vtt`], parts = [`post-media/${slot}.parts/00000`];
    const { client, left } = world({ files: [...files, ...parts, ...others], rows: { events: [{ id: '1', cover_url: `post-media/${slot}.poster.jpg` }] } });
    assert.deepEqual([counts(await clearOwnFolders(client, person)), left()], [only({ removed: 1, cover: 3 }), [...files, ...others].sort()]);
  });
  it('the same name in another folder or another bucket is another file', async () => {
    const files = ['post-media/', 'post-media/stories/', 'post-media/covers/', 'profile-media/', 'profile-media/avatars/', 'profile-media/covers/', 'generated-media-private/'].map(before => `${before}${person}/1700000000001.jpg`);
    for (const named of files) for (const text of [named, `https://project.supabase.co/storage/v1/object/public/${named}`, encodeURIComponent(named)]) {
      const { client, left } = world({ files, rows: { circles: [{ id: '1', cover_image_url: text }] } });
      assert.deepEqual([counts(await clearOwnFolders(client, person)), left()], [only({ removed: files.length - 1, cover: 1 }), [named]], text);
    }
  });
  it('a profile picture and a generated picture stay as a cover too, and the rest of their folders goes', async () => {
    const kept = [`profile-media/covers/${person}/cover.jpg`, `generated-media-private/${person}/${job}/output.webp`], gone = [`profile-media/covers/${person}/cover.png`, `generated-media-private/${person}/${assetId}/output.webp`];
    const { client, left } = world({ files: [...kept, ...gone], rows: { trips: [{ id: '1', cover_url: kept[0]! }], circles: [{ id: '1', cover_image_url: kept[1]! }] } });
    assert.deepEqual([counts(await clearOwnFolders(client, person)), left()], [only({ removed: 2, cover: 2 }), [...kept].sort()]);
  });
  it('the row can be the last of many', async () => {
    const rows = Array.from({ length: 1001 }, (_, at) => ({ id: String(at).padStart(5, '0'), cover_url: `post-media/${person}/${at === 1000 ? '1700000000001' : `gone-${at}`}.jpg` }));
    const { client, left } = world({ files: [...upload, ...goes], rows: { events: rows } });
    assert.deepEqual([counts(await clearOwnFolders(client, person)), left()], [only({ removed: goes.length, cover: upload.length }), [...upload].sort()]);
  });
  it('what a report by this person holds goes with it, and what somebody else reported stays', async () => {
    const evidence = (report: string, at: number) => ({ id: report, report_id: report, media_url_snapshot: `post-media/${person}/${at}.jpg`, body_snapshot: envelope(`post-media/${person}/${at}.jpg`), context: null });
    const { client, left } = world({ files: [`post-media/${person}/1.jpg`, `post-media/${person}/2.jpg`, ...others],
      rows: { reports: [{ id: 'own', reporter_id: person }, { id: 'theirs', reporter_id: stranger }], telegraph_report_evidence: [evidence('own', 1), evidence('theirs', 2)] } });
    assert.deepEqual([counts(await clearOwnFolders(client, person)), left()], [only({ removed: 1, report: 1 }), [`post-media/${person}/2.jpg`, ...others].sort()]);
  });
  for (const table of ['reports', ...new Set(STAYING_ROWS.map(({ table }) => table)), 'media_assets', 'post_media']) for (const [how, reply] of [['refuses', { data: null, error: outage }], ['gives no rows', { data: null, error: null }], ['breaks off', null]] as const)
    it(`nothing is removed when ${table} ${how}`, async () => {
      const files = [...upload, ...goes, ...others], { client, fixture, calls, left } = world({ files });
      fixture.state.before = operation => { if (operation.table !== table) return undefined; if (!reply) throw new Error('Synthetic break'); return reply; };
      await assert.rejects(clearOwnFolders(client, person), { message: NEEDS_UNREAD });
      assert.deepEqual([left(), calls.filter(({ name }) => name === 'remove')], [[...files].sort(), []]);
    });
  it('a second page of rows that cannot be read stops it as well', async () => {
    const rows = Array.from({ length: 500 }, (_, at) => ({ id: String(at).padStart(5, '0'), cover_url: `post-media/${person}/gone-${at}.jpg` }));
    const { client, fixture, left } = world({ files: goes, rows: { events: rows } }); let reads = 0;
    fixture.state.before = operation => operation.table === 'events' && ++reads === 2 ? { data: null, error: outage } : undefined;
    await assert.rejects(clearOwnFolders(client, person), { message: NEEDS_UNREAD });
    assert.deepEqual([reads, left()], [2, [...goes].sort()]);
  });
});

describe('files that somebody else has', () => {
  const files = [`post-media/${person}/1700000000001.jpg`, `post-media/${person}/1700000000001.thumb.jpg`, `post-media/${person}/1700000000001.feed.jpg`], beside = `post-media/${person}/1700000000002.jpg`;
  const asset = (owner: string, values: Row = {}): Row => ({ ...source(owner, owner), thumbnail_path: null, ...values });
  const post = (user_id: string, values: Row = {}): Row => ({ id: '1', user_id, storage_bucket: 'post-media', storage_path: null, thumbnail_storage_path: null, feed_storage_path: null, ...values });
  for (const [who, rows] of [
    ['a media record names the original', { media_assets: [asset(stranger, { storage_path: `${person}/1700000000001.jpg` })] }],
    ['a media record names the small copy', { media_assets: [asset(stranger, { storage_path: `${stranger}/1.jpg`, thumbnail_path: `${person}/1700000000001.thumb.jpg` })] }],
    ['a post names the original', { post_media: [post(stranger, { storage_path: `${person}/1700000000001.jpg` })] }],
    ['a post names the small copy', { post_media: [post(stranger, { thumbnail_storage_path: `${person}/1700000000001.thumb.jpg` })] }],
    ['a post names the middle copy', { post_media: [post(stranger, { feed_storage_path: `${person}/1700000000001.feed.jpg` })] }],
    ['a post names it with a query behind it', { post_media: [post(stranger, { storage_path: `${person}/1700000000001.jpg?v=2` })] }],
    ['a post names it with a slash in front', { post_media: [post(stranger, { storage_path: `/${person}/1700000000001.jpg` })] }],
    ['a post has the id in capitals', { post_media: [post(stranger, { storage_path: `${PERSON}/1700000000001.jpg` })] }],
    ['a post has only its address', { post_media: [post(stranger, { public_url: `https://project.supabase.co/storage/v1/object/public/post-media/${person}/1700000000001.jpg` })] }],
    ['a post has only the address of the small copy', { post_media: [post(stranger, { thumbnail_url: `/api/media/file/post-media/${person}/1700000000001.thumb.jpg` })] }],
    ['a media record names it with a query behind it', { media_assets: [asset(stranger, { storage_path: `${person}/1700000000001.jpg?v=2` })] }],
  ] as const) it(`${who}: the whole upload stays, is named and marks the receipt`, async () => {
    const { client, fixture, left } = world({ rows: rows as unknown as Record<string, Row[]> }); fixture.objects.clear(); for (const file of [...files, beside]) fixture.objects.add(file);
    const result = await clearOwnFolders(client, person);
    assert.deepEqual([counts(result), left()], [only({ removed: 1, others: 3 }), [...files].sort()]);
    assert.deepEqual(result.left.map(({ bucket, path }) => `${bucket}/${path}`).sort(), [...files].sort());
    assert.match(whatStayed(result).join(), /^3 file\(s\).*somebody else has them — those objects may remain in storage$/);
  });
  it('a post that has the name as it stood in an address keeps the file too', async () => {
    const odd = `post-media/${person}/my photo, 1.jpg`;
    for (const path of ['my%20photo,%201.jpg', 'my%20photo%2C%201.jpg', 'my photo, 1.jpg']) {
      const { client, left } = world({ files: [odd, beside], rows: { post_media: [post(stranger, { storage_path: `${person}/${path}` })] } });
      assert.deepEqual([counts(await clearOwnFolders(client, person)), left()], [only({ removed: 1, others: 1 }), [odd]], path);
    }
  });
  it('their own posts and a record in another bucket keep nothing', async () => {
    const { client, left } = world({ files: [...files, beside], rows: { post_media: [post(person, { storage_path: `${person}/1700000000001.jpg` }), post(stranger, { storage_bucket: 'profile-media', storage_path: `${person}/1700000000001.jpg` })] } });
    assert.deepEqual([counts(await clearOwnFolders(client, person)), left()], [only({ removed: 4 }), []]);
  });
  it('a media record of their own that was made meanwhile stops it, because only the deletion of that record may take its files', async () => {
    const { client, fixture, calls } = world({ rows: { media_assets: [asset(person, { storage_path: `${person}/1700000000001.jpg` })] }, files: [...files, beside] });
    await assert.rejects(clearOwnFolders(client, person), { message: MEDIA_RECORD_MADE });
    assert.deepEqual([calls.some(({ name }) => name === 'remove'), files.every(file => fixture.objects.has(file))], [false, true]);
  });
});

describe('what Storage answers', () => {
  const files = [`post-media/${person}/1.jpg`, `profile-media/avatars/${person}/1.jpg`, `post-media/${stranger}/1.jpg`];
  it('a bucket that does not exist is fine as long as another one is shown', async () => {
    const { client, calls, left } = world({ files, answer: ({ name, bucket }) => name === 'getBucket' && bucket === 'generated-media-private' ? { data: null, error: BUCKET_MISSING } : undefined });
    assert.deepEqual([counts(await clearOwnFolders(client, person)), left()], [only({ removed: 2 }), [`post-media/${stranger}/1.jpg`]]);
    assert.equal(calls.some(({ name, bucket }) => name === 'list' && bucket === 'generated-media-private'), false, 'its empty answer is not asked for');
  });
  for (const [how, answer] of [
    ['no bucket is shown', () => ({ data: null, error: BUCKET_MISSING })],
    ['a bucket is refused', (bucket: string) => bucket === 'profile-media' ? { data: null, error: { status: 403, statusCode: '403', message: 'Unauthorized' } } : undefined],
    ['some proxy answers 404', (bucket: string) => bucket === 'profile-media' ? { data: null, error: { status: 404, message: 'Not found' } } : undefined],
    ['another bucket is described', (bucket: string) => bucket === 'profile-media' ? { data: { id: 'post-media' }, error: null } : undefined],
    ['nothing is said', (bucket: string) => bucket === 'generated-media-private' ? { data: null, error: null } : undefined],
    ['the connection breaks', () => { throw new Error('Synthetic break'); }],
  ] as const) it(`nothing is listed or removed when ${how}`, async () => {
    const { client, calls, left } = world({ files, answer: ({ name, bucket }) => name === 'getBucket' ? answer(bucket) : undefined });
    await assert.rejects(clearOwnFolders(client, person), new RegExp(`^Error: ${FOLDERS_UNREAD}:[a-z-]+`));
    assert.deepEqual([left(), calls.filter(({ name }) => name !== 'getBucket')], [[...files].sort(), []]);
  });
  const many = Array.from({ length: 1500 }, (_, at) => `post-media/${person}/voice/${at}.m4a`);
  for (const [how, reply] of [['refuses', { data: null, error: outage }], ['gives no list', { data: null, error: null }], ['gives a name with a folder in it', { data: [{ name: 'a/b', id: 'x' }], error: null }], ['gives no name', { data: [{ id: 'x' }], error: null }],
    ['does not say whether it is a folder', { data: [{ name: 'a' }], error: null }], ['breaks off', null]] as const) for (const page of [1, 2, 3])
    it(`nothing is removed when page ${page} of a folder ${how}`, async () => {
      let asked = 0;
      const { client, calls, left } = world({ files: [...many, ...files], answer: ({ name, folder }) => { if (name !== 'list' || folder !== `${person}/voice/` || ++asked !== page) return undefined; if (!reply) throw new Error('Synthetic break'); return reply; } });
      await assert.rejects(clearOwnFolders(client, person), { message: `${FOLDERS_UNREAD}:post-media` });
      assert.deepEqual([left().length, calls.some(({ name }) => name === 'remove')], [many.length + files.length, false]);
    });
  it('a client that cannot list folders, or cannot show a bucket, stops it', async () => {
    for (const lacking of ['list', 'getBucket'] as const) {
      const { client, left } = world({ files }), storage = client.storage;
      const without = { ...client, storage: lacking === 'getBucket' ? { from: storage.from } : { ...storage, from: (bucket: string) => { const { list: _, ...rest } = storage.from(bucket); return rest; } } };
      await assert.rejects(clearOwnFolders(without, person), new RegExp(FOLDERS_UNREAD)); assert.deepEqual(left(), [...files].sort());
    }
  });
  it('a folder is read to its end before anything goes, with the names one direction passes over', async () => {
    // After 1000 names Storage passes over a poster that follows its video, and downwards over a folder with one file.
    const long = [...Array.from({ length: 2300 }, (_, at) => `post-media/${person}/${1700000000000 + at}.mp4`), ...Array.from({ length: 1150 }, (_, at) => `post-media/${person}/${1700000000000 + at * 2}.mp4.poster.jpg`),
      ...Array.from({ length: 40 }, (_, at) => `post-media/${person}/${1700000000000 + at * 50}/only.jpg`)];
    const { client, calls, left } = world({ files: [...long, `post-media/${stranger}/1.jpg`] }), result = await clearOwnFolders(client, person);
    assert.deepEqual([counts(result), left()], [only({ removed: long.length }), [`post-media/${stranger}/1.jpg`]]);
    const first = calls.findIndex(({ name }) => name === 'remove'), lists = calls.slice(0, first).filter(({ name, bucket, folder }) => name === 'list' && bucket === 'post-media' && folder === `${person}/`);
    assert.deepEqual([...new Set(lists.map(({ options }) => options.sortBy.order))], ['asc', 'desc']);
    assert.equal(calls.slice(0, first).filter(({ name }) => name === 'list').length > 80, true, 'the folders inside were read too');
    assert.equal(new Set(calls.slice(first, calls.findIndex(({ name }, at) => at > first && name === 'list')).flatMap(({ paths }) => paths ?? [])).size, long.length, 'one look found all of them');
  });
  for (const id of [person, PERSON]) it(`more names than one look takes (${id === person ? 'as usual' : 'in capitals'}): the attempt stops, and the next ones finish`, async () => {
    const lots = Array.from({ length: 95 }, (_, at) => `post-media/${id}/${at % 5}/${at}.jpg`), { client, left } = world({ files: [...lots, `post-media/${stranger}/1.jpg`] }), before = [left().length];
    for (let attempt = 0; attempt < 9; attempt++) {
      const result = await clearOwnFolders(client, person, [], 40).catch(error => String(error.message)); before.push(left().length);
      if (typeof result !== 'string') break;
      assert.equal(result, MORE_FILES);
    }
    assert.ok(before.length > 3 && before.every((count, at) => at === 0 || count < before[at - 1]! || at === before.length - 1), String(before));
    assert.deepEqual(left(), [`post-media/${stranger}/1.jpg`]);
    assert.match(ownFoldersRefusal(MORE_FILES), /nothing went wrong\. Continue: start the next attempt/);
  });
  it('more names than one look takes, and none of them may go: it says that another attempt changes nothing', async () => {
    const lots = Array.from({ length: 30 }, (_, at) => `post-media/${person}/${at}.jpg`), rows = { events: lots.map((cover_url, at) => ({ id: String(at), cover_url })) };
    const { client, left } = world({ files: lots, rows });
    await assert.rejects(clearOwnFolders(client, person, [], 20), { message: FILES_STUCK });
    assert.deepEqual([left().length, /stops in the same place/.test(ownFoldersRefusal(FILES_STUCK))], [30, true]);
    assert.deepEqual(counts(await clearOwnFolders(client, person, [], 30)), only({ cover: 30 }), 'exactly as many are fine');
  });
  for (const [how, answer] of [
    ['gives a folder inside every folder', () => ({ data: [{ name: 'again', id: null }], error: null })],
    ['gives new folders on every page', ({ options }: Call) => ({ data: Array.from({ length: 150 }, (_, at) => ({ name: `${options.offset + at}`, id: null })), error: null })],
    ['begins every page again', ({ options, folder }: Call) => folder === `${person}/` ? { data: Array.from({ length: options.limit }, (_, at) => ({ name: `${at}`, id: `${at}` })), error: null } : undefined],
  ] as const) it(`a Storage that ${how} is not followed for ever`, async () => {
    const { client, calls } = world({ answer: call => { if (calls.length > 11_000) throw new Error('Synthetic break'); return call.name === 'list' ? answer(call) : undefined; } });
    await assert.rejects(clearOwnFolders(client, person), new RegExp(`${FILES_STUCK}|${FOLDERS_UNREAD}`));
    assert.deepEqual([calls.length < 11_000, calls.some(({ name }) => name === 'remove')], [true, false], `asked ${calls.length} times`);
  });
  it('a file that arrives between two pages neither stops it nor stays', async () => {
    let pages = 0; const arrives = `post-media/${person}/voice/00000-new.m4a`;
    const { client, fixture, left } = world({ files: many, answer: ({ name, folder }) => { if (name === 'list' && folder === `${person}/voice/` && ++pages === 3) fixture.objects.add(arrives); return undefined; } });
    assert.deepEqual([counts(await clearOwnFolders(client, person)), left()], [only({ removed: many.length + 1 }), []]);
  });
  it('a name that leads out of the folder is asked for nowhere, and is named', async () => {
    const names = [`../${stranger}/1.jpg`, `${job}/../../${stranger}/1.jpg`, 'voice/./1.m4a', `%2e%2e/${stranger}/1.jpg`], bad = names.map(name => `post-media/${person}/${name}`), theirs = `post-media/${stranger}/1.jpg`;
    const { client, calls, left } = world({ files: [...bad, theirs, `post-media/${person}/1.jpg`] }), result = await clearOwnFolders(client, person);
    assert.deepEqual([counts(result), left()], [only({ removed: 1, doubt: bad.length }), [...bad, theirs].sort()]);
    assert.deepEqual(result.left.map(({ path }) => `post-media/${path}`).sort(), [...bad].sort());
    assert.deepEqual(calls.flatMap(({ paths }) => paths ?? []), [`${person}/1.jpg`]);
  });
});

describe('looking again', () => {
  const own = (at: number | string) => `post-media/${person}/${at}.jpg`, theirs = `post-media/${stranger}/1.jpg`;
  it('a file that arrives during the removal is found, and one that keeps arriving is named in the end', async () => {
    for (const [arrivals, removed, doubt] of [[1, 2, 0], [2, 3, 0], [99, 3, 1]] as const) {
      let sent = 0;
      const { client, fixture, left } = world({ files: [own(0), theirs], answer: ({ name, paths }) => { if (name === 'remove' && paths![0]!.startsWith(person) && ++sent <= arrivals) fixture.objects.add(own(sent)); return undefined; } }), result = await clearOwnFolders(client, person);
      assert.deepEqual([counts(result), result.left.map(({ bucket, path }) => `${bucket}/${path}`)], [only({ removed, doubt }), doubt ? [own(3)] : []], `${arrivals} arrive`);
      assert.deepEqual(left(), [...(doubt ? [own(3)] : []), theirs].sort());
    }
  });
  it('a file that Storage calls removed and still shows is named in the end', async () => {
    const { client, left } = world({ files: [own(1), theirs], answer: ({ name, paths }) => name === 'remove' ? { data: paths!.map(path => ({ name: path })), error: null } : undefined }), result = await clearOwnFolders(client, person);
    assert.deepEqual([result.doubt, result.left, left()], [1, [{ bucket: 'post-media', path: `${person}/1.jpg` }], [own(1), theirs].sort()]);
  });
  for (const [how, reply] of [['refused', { data: null, error: outage }], ['passed over', { data: [], error: null }]] as const) it(`a removal that is ${how} leaves the file named, and the rest goes`, async () => {
    const { client, calls, left } = world({ files: [own(1), `profile-media/avatars/${person}/1.jpg`, theirs], answer: ({ name, bucket }) => name === 'remove' && bucket === 'post-media' ? reply : undefined }), result = await clearOwnFolders(client, person);
    assert.deepEqual([counts(result), result.left, left()], [only({ removed: 1, doubt: 1 }), [{ bucket: 'post-media', path: `${person}/1.jpg` }], [own(1), theirs].sort()]);
    assert.equal(calls.filter(({ name, bucket }) => name === 'remove' && bucket === 'post-media').length, 1);
    assert.match(whatStayed(result).join(), /^1 file\(s\).*not confirmed removed — those objects may remain in storage$/);
  });
  it('names from an earlier attempt are tried again, and only those that are gone are let go', async () => {
    const name = (file: string) => ({ bucket: file.slice(0, file.indexOf('/')), path: file.slice(file.indexOf('/') + 1) }), restored = `post-media/_recovered/${assetId}/original.jpg`;
    const { client, fixture, left } = world({ files: [own('back'), own('refused'), own('theirs'), theirs, restored], rows: { post_media: [{ id: '1', user_id: stranger, storage_bucket: 'post-media', storage_path: own('theirs').slice(11) }] },
      answer: ({ name, bucket, paths }) => name === 'remove' ? { data: paths!.filter(path => !path.includes('refused') && fixture.objects.delete(`${bucket}/${path}`)).map(path => ({ name: path })), error: null } : undefined });
    const earlier = [own('back'), own('gone'), own('refused'), own('theirs'), theirs, restored].map(name), result = await clearOwnFolders(client, person, earlier);
    assert.deepEqual([result.gone, result.left.map(({ path }) => path).sort()], [[own('back'), own('gone')].map(name), [own('refused'), own('theirs')].map(file => name(file).path).sort()]);
    assert.ok(left().includes(theirs) && left().includes(restored));
  });
  it('an earlier name that no folder shows is asked for by itself, and goes from the list only if the file is gone', async () => {
    const name = (file: string) => ({ bucket: 'post-media', path: file.slice(11) }), hidden = [own('refused'), own('theirs'), own('back')];
    const { client, fixture, left } = world({ files: hidden, rows: { post_media: [{ id: '1', user_id: stranger, storage_bucket: 'post-media', storage_path: own('theirs').slice(11) }] },
      answer: call => call.name === 'list' ? { data: [], error: null } : call.name === 'remove' ? { data: call.paths!.filter(path => !path.includes('refused') && fixture.objects.delete(`post-media/${path}`)).map(path => ({ name: path })), error: null } : undefined });
    const result = await clearOwnFolders(client, person, [...hidden, own('gone')].map(name));
    assert.deepEqual([result.gone, result.left, left()], [[own('back'), own('gone')].map(name), [name(own('refused'))], [own('refused'), own('theirs')].sort()]);
    assert.deepEqual(counts(result), only({ removed: 1, doubt: 1 }), 'a name that somebody else has stays on the list, and the attempt that put it there has counted it');
  });
  it('two attempts at the same time count each file once and take nothing else', async () => {
    const files = Array.from({ length: 250 }, (_, at) => own(at)), { client, left } = world({ files: [...files, theirs] });
    const results = await Promise.all([clearOwnFolders(client, person), clearOwnFolders(client, person), clearOwnFolders(client, person)]);
    assert.deepEqual([results.reduce((sum, { removed }) => sum + removed, 0), left()], [files.length, [theirs]]);
    for (const result of results) assert.deepEqual(result.left, []);
  });
});

describe('the step in a permanent deletion', () => {
  const unnamed = [`post-media/${accountId}/1700000000009.jpg`, `post-media/${accountId}/voice/1700000000009.m4a`, `profile-media/avatars/${accountId}/old.jpg`, `generated-media-private/${accountId}/${job}/output.webp`];
  const theirs = [`post-media/${otherId}/1700000000009.jpg`, `profile-media/avatars/${otherId}/old.jpg`];
  const execute = (client: any, options = {}) => executeAccountDeletion(client, accountId, { ...PERMANENT_DELETION_TEST_OPTIONS, ...options });
  const stepOf = ({ steps }: DeletionOutcome) => steps.find(({ step }) => step === 'erase_unnamed_files');
  const names = (rows: Record<string, Row[]>) => (rows.account_deletion_files_unconfirmed ?? []).map(({ bucket, path }) => `${bucket}/${path}`).sort();
  const receipt = (rows: Record<string, Row[]>) => rows.user_deletion_requests![0]!;
  const quiet = (outcome: DeletionOutcome) => { const text = JSON.stringify([outcome.steps, outcome.warnings, erasureHoldRefusal(outcome)]); for (const secret of [accountId, otherId, '1700000000009', 'output.webp']) assert.equal(text.includes(secret), false, 'the reply holds no name and no id'); };

  it('is the last one before the identity, removes what no row names, and leaves a clean receipt', async () => {
    const { client, left, rows } = world({ files: [...unnamed, ...theirs] }), outcome = await execute(client), order = outcome.steps.map(({ step }) => step);
    assert.deepEqual([outcome.ok, stepOf(outcome), outcome.warnings, left()], [true, { step: 'erase_unnamed_files', ok: true, count: unnamed.length }, [], [...theirs].sort()]);
    assert.equal(order.indexOf('prepare_auth_deletion'), order.indexOf('erase_unnamed_files') + 1);
    assert.deepEqual([readReceiptStamp(receipt(rows).worker_version).caveats, names(rows)], [[], []]); quiet(outcome);
  });
  it('does not run where the account stays', async () => {
    const { client, calls, left } = world({ files: [...unnamed, ...theirs] }), outcome = await execute(client, { contentOnly: true });
    assert.deepEqual([stepOf(outcome), left()], [undefined, [...unnamed, ...theirs].sort()]);
    assert.equal(calls.some(({ name, folder }) => name === 'list' && folder === `${accountId}/`), false);
  });
  it('says how many files a cover and a report keep, without a mark and without a stored name', async () => {
    const { client, left, rows } = world({ files: [...unnamed, ...theirs], rows: { events: [{ id: '1', host_id: null, cover_url: unnamed[0]! }], moderation_reports: [{ id: '2', image_url: unnamed[2]!, details: null }] } }), outcome = await execute(client);
    assert.deepEqual([outcome.ok, stepOf(outcome)!.count, left()], [true, 2, [unnamed[0]!, unnamed[2]!, ...theirs].sort()]);
    assert.deepEqual(outcome.warnings, ['1 file(s) in the folders of this person were kept, because an event, a trip or a circle that stays has them as its cover', '1 file(s) in the folders of this person were kept, because a report that stays has them as evidence']);
    assert.deepEqual([readReceiptStamp(receipt(rows).worker_version).caveats, names(rows)], [[], []]); quiet(outcome);
  });
  it('stores the name of what may be left before the identity goes, and the mark goes with the identity', async () => {
    const { client, fixture, left, rows } = world({ files: [...unnamed, ...theirs], rows: { post_media: [{ id: '1', user_id: otherId, storage_bucket: 'post-media', storage_path: unnamed[0]!.slice(11) }] },
      answer: ({ name, bucket }) => name === 'remove' && bucket === 'profile-media' ? { data: null, error: outage } : undefined });
    const seen: unknown[] = []; fixture.state.before = operation => { if (operation.table === 'prepare_account_auth_deletion') seen.push([names(rows), readReceiptStamp(operation.values!.p_worker).caveats]); return undefined; };
    const outcome = await execute(client), kept = [unnamed[0]!, unnamed[2]!].sort();
    assert.deepEqual([outcome.ok, stepOf(outcome)!.count, left()], [true, 2, [...kept, ...theirs].sort()]);
    assert.deepEqual(seen, [[kept, ['storage-unconfirmed']]]);
    assert.deepEqual(outcome.warnings, ['1 file(s) in the folders of this person were kept, because a media record or a post of somebody else has them — those objects may remain in storage', '1 file(s) in the folders of this person were not confirmed removed — those objects may remain in storage']);
    assert.deepEqual([names(rows), readReceiptStamp(receipt(rows).worker_version).caveats], [kept, ['storage-unconfirmed']]); quiet(outcome);
  });
  const refuse = (name: Call['name'], bucket?: string) => (call: Call) => call.name === name && (!bucket || call.bucket === bucket) ? { data: null, error: outage } : undefined;
  for (const [how, code, arrange, text] of [
    ['a folder that cannot be read', `${FOLDERS_UNREAD}:profile-media`, { answer: refuse('list', 'profile-media') }, /^Not every folder with stored files of this person could be read to its end/],
    ['a bucket that is not shown', `${FOLDERS_UNREAD}:post-media`, { answer: refuse('getBucket', 'post-media') }, /^Not every folder with stored files of this person could be read to its end/],
    ['a search that cannot be read', NEEDS_UNREAD, { table: 'circles' }, /^Whether somebody still needs one of the stored files of this person could not be read/],
    ['names that cannot be stored', /keep the names of files in doubt/, { table: 'account_deletion_files_unconfirmed', action: 'upsert', answer: refuse('remove') }, /^Some stored files of this person may be left, and their names could not be read or stored/],
  ] as const) it(`${how} keeps the identity without a mark, and the next attempt finishes`, async () => {
    let broken = true;
    const { answer, table, action } = arrange as { answer?: (call: Call) => unknown; table?: string; action?: string }, { client, fixture, left, rows } = world({ files: [...unnamed, ...theirs], answer: call => broken ? answer?.(call) : undefined });
    fixture.state.before = operation => broken && table && operation.table === table && (!action || operation.action === action) ? { data: null, error: outage } : undefined;
    const first = await execute(client), last = first.steps.filter(({ step }) => step !== 'finalize_execution_claim').at(-1)!;
    assert.deepEqual([first.ok, last.step, last.ok, fixture.authDeleted, receipt(rows).status], [false, 'erase_unnamed_files', false, [], 'failed']);
    if (typeof code === 'string') assert.equal(last.error, code); else assert.match(last.error!, code);
    assert.match(erasureHoldRefusal(first)!, text); quiet(first);
    assert.deepEqual([first.warnings, readReceiptStamp(receipt(rows).worker_version).caveats, names(rows)], [['The folders with the stored files of this person were not cleared to the end — the sign-in identity was kept; retry is safe'], [], []]);
    for (const file of theirs) assert.ok(left().includes(file));
    broken = false; const second = await execute(client);
    assert.deepEqual([second.ok, second.warnings, left(), readReceiptStamp(receipt(rows).worker_version).caveats, fixture.authDeleted], [true, [], [...theirs].sort(), [], [accountId]]);
  });
  it('a client whose Storage has no list stops a permanent deletion', async () => {
    const { client, fixture, left } = world({ files: [...unnamed, ...theirs] }), { from, getBucket } = client.storage;
    const outcome = await execute({ ...client, storage: { getBucket, from: (bucket: string) => { const { list: _, ...rest } = from(bucket); return rest; } } });
    assert.deepEqual([outcome.ok, stepOf(outcome)!.error, fixture.authDeleted, left()], [false, `${FOLDERS_UNREAD}:post-media`, [], [...unnamed, ...theirs].sort()]);
  });
  it('a media record that is made while the folders are read stops it before the identity', async () => {
    const { client, fixture, rows } = world({ files: [...unnamed, ...theirs], answer: ({ name }) => { if (name === 'remove' && !rows.media_assets!.length) rows.media_assets!.push({ ...source(), storage_path: `${accountId}/late.mp4`, thumbnail_path: null }); return undefined; } });
    const outcome = await execute(client);
    assert.deepEqual([outcome.ok, stepOf(outcome)!.error, fixture.authDeleted], [false, MEDIA_RECORD_MADE, []]);
    assert.match(erasureHoldRefusal(outcome)!, /^A media record of this person was made while this attempt ran/);
  });
  it('the log says what could not be read, without a name or an id', async context => {
    const lines: unknown[][] = []; context.mock.method(logger, 'warn', (...line: unknown[]) => { lines.push(line); });
    const { client } = world({ files: unnamed, answer: refuse('list', 'post-media') }); await execute(client);
    const own = lines.filter(([, text]) => /clear the folders of a person/.test(String(text)));
    assert.ok(own.length > 0); assert.deepEqual(own[0]![0], { what: 'post-media', answer: 500 }); assert.equal(JSON.stringify(own).includes(accountId), false);
  });
});

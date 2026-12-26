/** No file that a child safety incident holds is removed, moved or replaced by the service client (lib/media/heldFilesGuard.ts).
 * Behind the client is a stand-in that writes down what really reaches the storage. */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { guardHeldFiles } from '../lib/media/heldFilesGuard.js';

const INCIDENT = '11111111-1111-4111-8111-111111111111', HELD = 'someone/held.jpg', FREE = 'someone/free.jpg', PLACE = `_retained/child-safety/${INCIDENT}/0`;
let sent: string[], asked: string[][], answer: (paths: string[]) => { data: unknown; error: any } | Promise<never>, clock: number, bucket: any, closed: () => { data: unknown; error: any }, lists: number;
beforeEach(() => {
  sent = []; asked = []; lists = 0; clock = 1_000; closed = () => ({ data: [], error: null }); answer = paths => ({ data: paths.includes(HELD), error: null });
  const api = () => Object.fromEntries(['remove', 'update', 'move', 'copy', 'upload', 'list', 'info', 'download', 'createSignedUrl'].map(name => [name, async (...args: any[]) => { sent.push(`${name} ${JSON.stringify(args[0])}`); return { data: 'sent', error: null }; }]).concat([['createSignedUrls', async (paths: string[]) => { sent.push(`createSignedUrls ${JSON.stringify(paths)}`); return { data: paths.map(path => ({ path, error: null, signedUrl: `signed:${path}` })), error: null }; }]] as any));
  const client = guardHeldFiles({ storage: { from: api }, rpc: async (name: string, args: any) => { if (name === 'child_safety_closed_files') { lists++; return closed(); } assert.equal(name, 'child_safety_paths_held'); assert.equal(args.p_bucket, 'post-media'); asked.push(args.p_paths); return answer(args.p_paths); } } as any, () => clock);
  bucket = client.storage.from('post-media');
});
const DESTROYS: Record<string, () => Promise<any>> = {
  'removing it': () => bucket.remove([HELD]), 'removing it together with others': () => bucket.remove([FREE, HELD]), 'replacing it': () => bucket.update(HELD, 'x'), 'an upload over it': () => bucket.upload(HELD, 'x', { upsert: true }),
  'moving it away': () => bucket.move(HELD, FREE), 'moving another one onto it': () => bucket.move(FREE, HELD), 'copying another one onto it': () => bucket.copy(FREE, HELD, { upsert: true }), 'making a second copy of it': () => bucket.copy(HELD, 'someone/second.jpg'),
};
describe('a held file', () => {
  for (const [what, run] of Object.entries(DESTROYS)) it(`stays: ${what} never reaches the storage`, async () => { const done = await run(); assert.equal(done.data, null); assert.match(done.error.message, /held until a safety check/); assert.deepEqual(sent, []); });
  it('stays also when nobody can say whether it is held', async () => {
    const broken: Array<typeof answer> = [() => ({ data: null, error: { code: '57014' } }), () => ({ data: null, error: null }), () => ({ data: 'false', error: null }), () => { throw new Error('no connection'); }, () => Promise.reject(new Error('no connection'))];
    for (const each of broken) { answer = each; const done = await bucket.remove([FREE]); assert.match(done.error.message, /could not be checked/); } assert.deepEqual(sent, []);
  });
  it('goes only into the restricted place of an incident, and back from there', async () => {
    await bucket.move(HELD, PLACE); await bucket.move(PLACE, HELD); assert.deepEqual(asked, []); assert.equal(sent.length, 2); sent = [];
    answer = () => ({ data: true, error: null }); for (const to of ['_retained/child-safety/other/0', `x/${PLACE}`, `${PLACE}/x`]) assert.ok((await bucket.move(HELD, to)).error, to); assert.ok((await bucket.move(PLACE, PLACE)).error); assert.ok((await bucket.remove([PLACE])).error, 'and is not removed there'); assert.deepEqual(sent, []);
  });
});
describe('a closed file', () => {
  const shut = (...paths: string[]) => { closed = () => ({ data: paths.map(path => ['post-media', path]), error: null }); };
  it('is neither signed nor read, alone or in a list, and the others keep their place', async () => {
    shut(HELD); for (const name of ['createSignedUrl', 'download']) { assert.match((await bucket[name](HELD, 60)).error.message, /closed/); assert.equal((await bucket[name](FREE, 60)).data, 'sent'); }
    const list = await bucket.createSignedUrls(['a/1.jpg', HELD, 'a/2.jpg'], 60); assert.deepEqual(list.data.map((each: any) => [each.path, each.signedUrl]), [['a/1.jpg', 'signed:a/1.jpg'], [HELD, null], ['a/2.jpg', 'signed:a/2.jpg']]);
    assert.deepEqual((await bucket.createSignedUrls([HELD], 60)).data.map((each: any) => each.signedUrl), [null]); assert.ok(!sent.some(each => each.includes(HELD))); assert.equal(lists, 1, 'one question for all of them');
  });
  it('is not read as a stream either, and an open one is asked for once', async () => {
    const reads: string[] = [], source = () => ({ download: (path: string) => ({ then: (done: any) => { reads.push(`whole ${path}`); return Promise.resolve({ data: 'whole', error: null }).then(done); }, asStream: async () => { reads.push(`stream ${path}`); return { data: 'stream', error: null }; } }) });
    const own = guardHeldFiles({ storage: { from: source }, rpc: async () => ({ data: [['post-media', HELD]], error: null }) } as any).storage.from('post-media') as any;
    assert.match((await own.download(HELD).asStream()).error.message, /closed/); assert.match((await own.download(HELD)).error.message, /closed/); assert.deepEqual(reads, []);
    assert.equal((await own.download(FREE).asStream()).data, 'stream'); assert.equal((await own.download(FREE)).data, 'whole'); assert.deepEqual(reads, [`stream ${FREE}`, `whole ${FREE}`]);
  });
  it('is known ten seconds later at the latest, and stays closed when the list cannot be read', async () => {
    assert.equal((await bucket.createSignedUrl(HELD, 60)).data, 'sent'); shut(HELD); clock += 9_000; assert.equal((await bucket.createSignedUrl(HELD, 60)).data, 'sent'); clock += 1_001; assert.ok((await bucket.createSignedUrl(HELD, 60)).error);
    for (const broken of [() => ({ data: null, error: { code: '57014' } }), () => ({ data: 'x', error: null }), () => { throw new Error('no connection'); }]) { closed = broken as typeof closed; clock += 10_001; assert.ok((await bucket.createSignedUrl(HELD, 60)).error); assert.equal((await bucket.createSignedUrl(FREE, 60)).data, 'sent'); }
    shut(); clock += 10_001; assert.equal((await bucket.createSignedUrl(HELD, 60)).data, 'sent', 'and opens when it is let go');
  });
  it('is not signed before the list was read for the first time, and then as usual', async () => {
    closed = () => ({ data: null, error: { code: '57014' } }); assert.ok((await bucket.createSignedUrl(FREE, 60)).error); assert.deepEqual(sent, []); closed = () => ({ data: [], error: null }); clock += 10_001; assert.equal((await bucket.createSignedUrl(FREE, 60)).data, 'sent');
  });
  it('costs one question in five minutes on a database that does not know the list', async () => { closed = () => ({ data: null, error: { code: 'PGRST202' } }); for (let tries = 0; tries < 5; tries++) { clock += 50_000; assert.equal((await bucket.createSignedUrl(HELD, 60)).data, 'sent'); } assert.equal(lists, 1); });
});
describe('every other file', () => {
  it('is removed, moved and replaced as before, after one question', async () => {
    for (const run of [() => bucket.remove([FREE]), () => bucket.update(FREE, 'x'), () => bucket.upload(FREE, 'x', { upsert: true }), () => bucket.move(FREE, 'someone/other.jpg')]) assert.deepEqual(await run(), { data: 'sent', error: null }); assert.deepEqual([sent.length, asked.length], [4, 4]);
  });
  it('is read, listed and uploaded for the first time without a question', async () => { for (const name of ['list', 'info', 'createSignedUrl', 'upload']) await bucket[name](HELD, 'x'); assert.deepEqual([sent.length, asked.length], [4, 0]); assert.equal((await bucket.remove([])).error, null); });
  it('is removed as before on a database that does not know the question, which is asked again after five minutes', async () => {
    answer = () => ({ data: null, error: { code: 'PGRST202' } }); for (let tries = 0; tries < 3; tries++) assert.equal((await bucket.remove([HELD])).error, null); assert.equal(asked.length, 1);
    answer = paths => ({ data: paths.includes(HELD), error: null }); clock += 5 * 60_000 + 1; assert.ok((await bucket.remove([HELD])).error); assert.equal(sent.length, 3);
  });
});

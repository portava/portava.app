/**
 * Video playback (owner-reported 2026-10-24) — `getPostById` carries the post's own declared
 * media fields, which the detail screen falls back to when `media` is empty.
 *
 * mapPost dropped `media_type`, `has_video` and (until it reached the screen) the thumbnail, so a
 * post served with `media: []` and a `.mov` in `media_urls` had nothing left that said "video".
 * Drives the real getPostById against a fetch stub with e4bbf335's production shape.
 */
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
jest.mock('../../lib/supabase.ts', () => require('./observedAuthStub.ts'));
import { _setTestSupabase, _resetTestSupabase } from '../apiToken.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken, emitObservedAuthEvent, observedOwnerSession } from './observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession, invalidateDiscoveryCaches } from '../discoveryViewerScope.ts';

beforeEach(() => {
  setDiscoveryViewerFromSession('a');
  seedObservedOwnerSession('a','login');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  const session = { access_token:observedOwnerAccessToken('a','login'), expires_at:Math.floor(Date.now()/1000)+3600 };
  _setTestSupabase({ auth:{getSession:async () => ({data:{session}})} } as any);
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  _resetTestSupabase();
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

import { capturePostShare, getPostById } from '../posts.ts';

const MOV = 'post-media/d47c09d6-0000-4000-8000-00000000a001/1792727980484.mov';
const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });

function serve(body: Record<string, unknown>) {
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => body }) as any) as any;
}

test("e4bbf335's shape: mediaType, hasVideo and the thumbnail reach the PostRow", async () => {
  serve({ id: 'e4bbf335', author_id: 'a', content: 'x', media_urls: [MOV], media: [], media_type: 'video/quicktime', has_video: false, media_thumbnail_url: null, visibility: 'public', status: 'active' });
  const r = await getPostById('e4bbf335');
  expect(r.ok).toBe(true);
  expect(r.data?.mediaType).toBe('video/quicktime');
  expect(r.data?.hasVideo).toBe(false);
  expect(r.data?.mediaThumbnailUrl).toBeNull();
  expect(r.data?.mediaUrls).toEqual([MOV]);
});

test('has_video true and a recorded thumbnail are carried', async () => {
  serve({ id: 'p2', author_id: 'a', media_urls: [], media: [], media_type: null, has_video: true, media_thumbnail_url: `${MOV}.poster.jpg`, visibility: 'public', status: 'active' });
  const r = await getPostById('p2');
  expect(r.data?.hasVideo).toBe(true);
  expect(r.data?.mediaType).toBeNull();
  expect(r.data?.mediaThumbnailUrl).toBe(`${MOV}.poster.jpg`);
});

// The detail client must use the same observed login as comment writes.
function waitForBody() {
  let finish!: (value: unknown) => void;
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const result = new Promise<unknown>(resolve => { finish = resolve; });
  global.fetch = jest.fn(async () => ({ ok:true, status:200, json: () => { start(); return result; } })) as unknown as typeof fetch;
  return { started, finish };
}

it.each(['another account', 'a new login', 'a scope withdrawal'])('discards post details decoded after %s', async change => {
  const body = waitForBody();
  const pending = getPostById('p2');
  await body.started;
  if (change === 'a scope withdrawal') invalidateDiscoveryCaches();
  else emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(change === 'a new login' ? 'a' : 'b', 'replacement'));
  body.finish({id:'p2',author_id:'other',content:'private text',status:'active'});
  const result = await pending;
  expect(result.ok).toBe(false);
  expect(result.data).toBeNull();
  expect(JSON.stringify(result)).not.toContain('private text');
});

it('refuses a mismatched post or author and does not reuse the HTTP cache', async () => {
  for (const data of [
    {id:'p3', author_id:'other'},
    {id:'p2', author_id:'other',author:{id:'a'}},
    {id:'p2', author_id:'other',status:'deleted'},
  ]) {
    serve(data);
    expect((await getPostById('p2')).data).toBeNull();
    expect(fetch).toHaveBeenCalledWith('https://api.test/api/posts/p2',expect.objectContaining({cache:'no-store',redirect:'error'}));
  }
});

it('does not dispatch when the login changes while getting a token', async () => {
  let provide!: (value: unknown) => void;
  const token = new Promise(resolve => { provide = resolve; });
  _setTestSupabase({auth:{getSession: () => token}} as any);
  serve({id:'p2', author_id:'other'});
  const pending = getPostById('p2');
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('b','new-login'));
  provide({data:{session:{access_token:observedOwnerAccessToken('b','new-login'),expires_at:Math.floor(Date.now()/1000)+3600}}});
  expect((await pending).data).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it('checks the exact source and distinguishes permission to send a link from permission to repost', async () => {
  const check = capturePostShare('p2')!;
  serve({id:'p2',canShare:true,canRepost:false});
  expect(await check.check(false)).toBe(true);
  expect(fetch).toHaveBeenCalledWith('https://api.test/api/posts/p2?check=share',expect.objectContaining({cache:'no-store'}));
  expect(await check.check(true)).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const data of [
    {id:'p3',canShare:true,canRepost:true},
    {id:'p2',canShare:true},
    {id:'p2',canShare:false,canRepost:true},
  ]) {
    serve(data);
    expect(await check.check(false)).toBe(false);
  }
  serve({id:'p2',canShare:true,canRepost:true});
  expect(await check.check(true)).toBe(true);
});

it('does not accept permission decoded after withdrawal and does not check on a replacement login', async () => {
  const check = capturePostShare('p2')!;
  const body = waitForBody();
  const pending = check.check(false);
  await body.started;
  invalidateDiscoveryCaches();
  body.finish({id:'p2',canShare:true,canRepost:true});
  expect(await pending).toBe(false);
  expect(check.isCurrent()).toBe(false);
  expect(await check.check(false)).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
});

import { getMentionPlace } from '../tagging.ts';
import { createPost } from '../posts.ts';
test('sends selected mention positions and preserves partial link acknowledgement', async () => {
  serve({ id: 'p9', content: '@Harbor 1', media_urls: [], entityMentionsSaved: false });
  const entityMentions = [{ type: 'event' as const, id: '33333333-3333-4333-8333-000000000001', startChar: 0, endChar: 9 }];
  const result = await createPost({ content: '@Harbor 1', entityMentions });
  expect(result.ok).toBe(true);
  const posted = jest.mocked(global.fetch).mock.calls.find(([url]) => String(url).endsWith('/api/posts'));
  expect(JSON.parse(String(posted?.[1]?.body)).entityMentions).toEqual(entityMentions);
  expect(result.data?.entityMentionsSaved).toBe(false);
});

test('only opens the requested place and ignores unreviewed response fields and expired reads', async () => {
  const id = 'd47c09d6-0000-4000-8000-00000000a001';
  const c = new AbortController();
  serve({ id: id.slice(0, -1) + '2', name: 'Wrong' });
  expect(await getMentionPlace(id, c.signal)).toBeNull();
  serve({ id, name: 'Community 2', city: 'Lisbon', placeType: 'cafe', lat: 1, lng: 2 });
  expect(await getMentionPlace(id, c.signal)).toMatchObject({ id, name: 'Community 2', address: 'Lisbon', lat: null, lng: null });
  expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining('/api/tags/places/' + id), expect.objectContaining({ signal: c.signal }));
  c.abort();
  expect(await getMentionPlace(id, c.signal)).toBeNull();
});

/**
 * The offline media library gives up a person when the viewer does.
 *
 * Trip-crew media, place perspectives, gems and map covers are kept on the
 * device for one to fourteen days so the media lenses open with no network. The
 * only ways out of that store were an explicit refusal for one item or an
 * account change; a block, mute or unfollow left it whole, and the next time the
 * device was offline the person's name and photos came back from it.
 *
 * Real here: the lens screens, the offline layer, the cache, the mappers and the
 * block, mute and unfollow services. Synthetic: storage, files and fetch. A
 * "relaunch" is a new cache over the same storage and files with the in-memory
 * viewer scope forgotten; it is not a device restart.
 */
import React from 'react';
import { act, render } from '@testing-library/react-native';

jest.mock('../../../lib/supabase.ts', () => require('../../__tests__/observedAuthStub.ts'));

import { MediaPeopleScreen } from '../../../features/media/screens/MediaPeopleScreen.tsx';
import { _clearTestFreshToken, _setTestFreshToken } from '../../../features/media/services/mediaProjection.ts';
import { blockUser } from '../../blocks.ts';
import { muteUser } from '../../mutes.ts';
import { unfollowUser } from '../../follows.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../apiToken.ts';
import { observedOwnerAccessToken } from '../../__tests__/observedOwnerSessionFixture.ts';
import {
  _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession,
} from '../../discoveryViewerScope.ts';
import { _setMediaCache, MediaCache, type CacheEnv } from '../mediaCache.ts';
import { gemsOffline, mediaMapOffline, peopleOffline, placeViewOffline } from '../mediaOffline.ts';

const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PLACE_C = '11111111-1111-4111-8111-111111111111';
const PLACE_D = '22222222-2222-4222-8222-222222222222';
const PLACE_X = '33333333-3333-4333-8333-333333333333';

const media = (id: string, by: string | null) => ({
  id, mediaType: 'image', url: `post-media/${by ?? 'unknown'}/${id}.jpg`, thumbnailUrl: null,
  capturedAt: '2026-12-18T00:00:00Z', freshness: 'recent',
  contributor: by ? { id: by, name: by === C ? 'Casey Crew' : 'Dana Crew' } : null,
});
const person = (id: string, item: string) => ({
  contributor: { id, name: id === C ? 'Casey Crew' : 'Dana Crew' },
  relation: 'trip_crew', perspectiveCount: 1, freshness: 'recent', media: [media(item, id)],
});
const place = (id: string, name: string, items: unknown[]) => ({
  place: { id, name }, perspectives: { perspectiveCount: items.length, groups: [{ key: 'street', label: 'Street', media: items }] },
});

let online: boolean;
let account: string;
let replies: Record<string, () => Promise<{ status: number; body: unknown }> | { status: number; body: unknown }>;
const store = new Map<string, string>();
const files = new Map<string, number>();
let download: (url: string) => Promise<number | null>;
const env: CacheEnv = {
  storage: {
    getItem: async (k) => store.get(k) ?? null,
    setItem: async (k, v) => { store.set(k, v); },
    removeItem: async (k) => { store.delete(k); },
  },
  files: {
    dirFor: (a) => `file:///offline/${a}/`,
    download: async (url, to) => { const bytes = await download(url); if (bytes) files.set(to, bytes); return bytes; },
    remove: async (uri) => { files.delete(uri); },
  },
  accountId: async () => account,
  now: () => Date.now(),
  sign: async (refs) => Object.fromEntries(refs.map((r) => [r, `https://signed.test/${r}`])),
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const settle = () => act(async () => { for (let i = 0; i < 120; i += 1) await Promise.resolve(); });
const onDevice = (text: string) => [...store.entries()].filter(([, v]) => v.includes(text)).map(([k]) => k);

async function signIn(userId: string) {
  account = userId;
  const token = observedOwnerAccessToken(userId, 's');
  _setTestFreshToken(token);
  _setTestSupabase({ auth: {
    getSession: async () => ({ data: { session: { access_token: token, expires_at: 4102444800 } } }),
    refreshSession: async () => ({ data: { session: null }, error: null }),
  } } as any);
  await act(async () => { setDiscoveryViewerFromSession(userId); });
}
async function relaunchOffline(userId = 'viewer-a') {
  await act(async () => { _resetDiscoveryViewerScopeForTests(); });
  _setMediaCache(new MediaCache(env));
  await signIn(userId);
  online = false;
}

const realFetch = globalThis.fetch;
beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  store.clear(); files.clear(); online = true; download = async () => 1000;
  replies = {
    '/api/media/people': () => ({ status: 200, body: { people: [person(C, 'c-1'), person(D, 'd-1')] } }),
    [`/api/media/places/${PLACE_C}`]: () => ({ status: 200, body: place(PLACE_C, 'Corner Cafe', [media('c-1', C)]) }),
    [`/api/media/places/${PLACE_D}`]: () => ({ status: 200, body: place(PLACE_D, 'Dock', [media('d-1', D)]) }),
    [`/api/media/places/${PLACE_X}`]: () => ({ status: 200, body: place(PLACE_X, 'Crossing', [media('x-1', null)]) }),
    '/api/media/gems': () => ({ status: 200, body: { city: 'Da Nang', total: 1, determined: true, undetermined: [],
      gems: [{ gemId: 'g-1', name: 'Quiet cove', state: 'still_hidden', confidence: { score: 1, band: 'high' }, imageUrl: null }] } }),
    '/api/media/map': () => ({ status: 200, body: { clusters: [{ placeId: PLACE_C, placeName: 'Corner Cafe', perspectiveCount: 1,
      coverMedia: [{ id: 'c-1', mediaType: 'image', url: `post-media/${C}/c-1.jpg` }] }] } }),
  };
  globalThis.fetch = jest.fn(async (input: unknown) => {
    if (!online) throw new TypeError('Network request failed');
    const path = new URL(String(input)).pathname;
    const r = path.startsWith('/api/users/') ? { status: 200, body: { blocked: true, userId: C, following: false } }
      : await (replies[path]?.() ?? { status: 404, body: {} });
    return { ok: r.status < 400, status: r.status, json: async () => r.body, text: async () => JSON.stringify(r.body), headers: { get: () => null } };
  }) as any;
  _setMediaCache(new MediaCache(env));
  await act(async () => { _resetDiscoveryViewerScopeForTests(); });
  await signIn('viewer-a');
});
afterEach(() => { globalThis.fetch = realFetch; _setMediaCache(null); _clearTestFreshToken(); _resetTestSupabase(); });

async function warmEverything() {
  await act(async () => {
    expect((await peopleOffline()).ok).toBe(true);
    for (const id of [PLACE_C, PLACE_D, PLACE_X]) expect((await placeViewOffline(id)).ok).toBe(true);
    expect((await gemsOffline({ city: 'Da Nang' })).ok).toBe(true);
    expect((await mediaMapOffline({ city: 'Da Nang' })).ok).toBe(true);
  });
  await settle();
  expect(onDevice(C).length).toBeGreaterThan(1);
}

describe('offline after a relaunch', () => {
  it('with no revocation received, the People lens still opens on its labelled copy (positive control)', async () => {
    await warmEverything();
    await relaunchOffline();
    const view = await render(<MediaPeopleScreen />); await settle();
    expect(view.getByText('Casey Crew')).toBeTruthy();
    expect(view.getByText(/Cached ·/)).toBeTruthy();
  });

  it.each([
    ['block', () => blockUser(C)], ['mute', () => muteUser(C)], ['unfollow', () => unfollowUser(C)],
  ] as const)('after a %s, the person\'s name, media and files do not come back', async (_name, change) => {
    await warmEverything();
    expect([...files.keys()].length).toBeGreaterThan(0);
    await act(async () => { expect((await change()).ok).toBe(true); }); await settle();
    expect(onDevice(C)).toEqual([]);

    await relaunchOffline();
    const view = await render(<MediaPeopleScreen />); await settle();
    expect(view.queryByText('Casey Crew')).toBeNull();
    expect((await placeViewOffline(PLACE_C)).ok).toBe(false);
  });

  it('copies that cannot say whose they are go too; copies that name only others stay', async () => {
    await warmEverything();
    await act(async () => { await blockUser(C); }); await settle();
    await relaunchOffline();
    // A gem row and a map cover are served without an author, as is this view's photo.
    expect((await gemsOffline({ city: 'Da Nang' })).ok).toBe(false);
    expect((await mediaMapOffline({ city: 'Da Nang' })).ok).toBe(false);
    expect((await placeViewOffline(PLACE_X)).ok).toBe(false);
    const kept = await placeViewOffline(PLACE_D);
    expect(kept).toMatchObject({ ok: true, data: { placeName: 'Dock' }, offline: { label: expect.stringContaining('Cached') } });
    expect([...files.keys()]).toHaveLength(1);
  });

  it('one account\'s block leaves another account\'s library alone', async () => {
    await warmEverything();
    await signIn('viewer-b');
    await act(async () => { await placeViewOffline(PLACE_C); }); await settle();
    await signIn('viewer-a');
    await act(async () => { await blockUser(C); }); await settle();
    expect(onDevice(C).every((k) => k.includes('viewer-b'))).toBe(true);
    await relaunchOffline('viewer-b');
    expect((await placeViewOffline(PLACE_C)).ok).toBe(true);
  });

  it('A → B → A: B opens on nothing of A\'s, and A keeps their own copy', async () => {
    await warmEverything();
    await relaunchOffline('viewer-b');
    const b = await render(<MediaPeopleScreen />); await settle();
    expect(b.queryByText('Casey Crew')).toBeNull();
    await b.unmount();
    await relaunchOffline('viewer-a');
    const a = await render(<MediaPeopleScreen />); await settle();
    expect(a.getByText('Casey Crew')).toBeTruthy();
  });

  it('restored access stores a new copy', async () => {
    await warmEverything();
    await act(async () => { await blockUser(C); }); await settle();
    await act(async () => { await placeViewOffline(PLACE_C); }); await settle();
    await relaunchOffline();
    expect((await placeViewOffline(PLACE_C)).ok).toBe(true);
  });
});

describe('the same item in two views with different access', () => {
  it('a refusal in one view removes that copy only', async () => {
    const both = [media('shared-1', D)];
    replies[`/api/media/places/${PLACE_C}`] = () => ({ status: 200, body: place(PLACE_C, 'Members room', both) });
    replies[`/api/media/places/${PLACE_D}`] = () => ({ status: 200, body: place(PLACE_D, 'Dock', both) });
    await act(async () => { await placeViewOffline(PLACE_C); await placeViewOffline(PLACE_D); }); await settle();
    replies[`/api/media/places/${PLACE_C}`] = () => ({ status: 404, body: { error: 'not_found' } });
    await act(async () => { await placeViewOffline(PLACE_C); }); await settle();
    await relaunchOffline();
    expect((await placeViewOffline(PLACE_C)).ok).toBe(false);
    const open = await placeViewOffline(PLACE_D);
    expect(open.ok && open.data?.heroMedia?.map((m) => m.id)).toEqual(['shared-1']);
  });
});

describe('a mounted lens', () => {
  it('drops the person at once, and a failed refresh does not bring them back', async () => {
    const view = await render(<MediaPeopleScreen />); await settle();
    expect(view.getByText('Casey Crew')).toBeTruthy();
    const next = deferred<{ status: number; body: unknown }>();
    replies['/api/media/people'] = () => next.promise;
    await act(async () => { await blockUser(C); }); await settle();
    expect(view.queryByText('Casey Crew')).toBeNull();
    await act(async () => { next.resolve({ status: 503, body: {} }); }); await settle();
    expect(view.queryByText('Casey Crew')).toBeNull();
  });

  it('asks again after the change and shows who is still allowed', async () => {
    const view = await render(<MediaPeopleScreen />); await settle();
    replies['/api/media/people'] = () => ({ status: 200, body: { people: [person(D, 'd-1')] } });
    await act(async () => { await blockUser(C); }); await settle();
    expect(view.queryByText('Casey Crew')).toBeNull();
    expect(view.getByText('Dana Crew')).toBeTruthy();
  });

  it('a page that left before the block is neither painted nor stored', async () => {
    const old = deferred<{ status: number; body: unknown }>();
    replies['/api/media/people'] = () => old.promise;
    const view = await render(<MediaPeopleScreen />); await settle();
    replies['/api/media/people'] = () => ({ status: 200, body: { people: [person(D, 'd-1')] } });
    await act(async () => { await blockUser(C); }); await settle();
    await act(async () => { old.resolve({ status: 200, body: { people: [person(C, 'c-1')] } }); }); await settle();
    expect(view.queryByText('Casey Crew')).toBeNull();
    expect(view.getByText('Dana Crew')).toBeTruthy();
    expect(onDevice(C)).toEqual([]);
  });

  it('an image still downloading when the block lands leaves no file', async () => {
    const image = deferred<number | null>();
    download = () => image.promise;
    await act(async () => { void placeViewOffline(PLACE_C); }); await settle();
    await act(async () => { await blockUser(C); }); await settle();
    await act(async () => { image.resolve(1000); }); await settle();
    expect([...files.keys()]).toEqual([]);
    expect(onDevice(C)).toEqual([]);
  });
});

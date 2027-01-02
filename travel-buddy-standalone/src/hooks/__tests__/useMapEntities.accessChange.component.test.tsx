/**
 * useMapEntities — a map object does not come back after the device was told
 * the viewer may no longer see it.
 *
 * A host's event and a person's hidden gem are in the projection only while the
 * viewer may see that person. The hook copies them to AsyncStorage so the map
 * can open offline. Nothing removed that copy on a block, and a reply already
 * on its way was still painted and stored.
 *
 * Real here: the hook, the map store over AsyncStorage, and the block, mute and
 * unfollow services (over a synthetic fetch). Held here: the projection reply.
 * A "relaunch" is a new mount over the same storage with the in-memory viewer
 * scope forgotten; it is not a device restart. Synthetic accounts only.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import React from 'react';
import { act, render } from '@testing-library/react-native';

jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
// NOTE: exhaustive by design — the hook uses only these two exports.
jest.mock('../../services/mapProjection.ts', () => ({
  fetchMapProjection: jest.fn(),
  bboxFromCenter: () => ({ west: 0, south: 0, east: 1, north: 1 }),
}));
// The rollback transports. NOTE: exhaustive by design — one export used from each.
jest.mock('../../services/rentABuddy.ts', () => ({ searchBuddies: jest.fn() }));
// NOTE: exhaustive by design — the hook uses only `listMyTrips`.
jest.mock('../../services/trips.ts', () => ({ listMyTrips: jest.fn() }));
// NOTE: exhaustive by design — the hook uses only `listVisibleCircleLocations`.
jest.mock('../../services/map.ts', () => ({ listVisibleCircleLocations: jest.fn() }));
// NOTE: exhaustive by design — the hook uses only `listEvents`.
jest.mock('../../services/events.ts', () => ({ listEvents: jest.fn(async () => ({ ok: false })) }));
// NOTE: exhaustive by design — the hook uses only `listGems`.
jest.mock('../../services/hiddenGems.ts', () => ({ listGems: jest.fn(async () => { throw new Error('offline'); }) }));
const mockSession: { userId: string | null } = { userId: 'viewer-a' };
// NOTE: exhaustive by design — the hook uses only `useSession().userId`.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: mockSession.userId }) }));

import { useMapEntities } from '../useMapEntities.ts';
import { mapCache, MAP_CACHE_INDEX_KEY } from '../../features/map/cache/mapCache.ts';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { placeObject } from '../../__fixtures__/mapEntities.ts';
import { blockUser } from '../../services/blocks.ts';
import { muteUser } from '../../services/mutes.ts';
import { unfollowUser } from '../../services/follows.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../services/apiToken.ts';
import {
  _resetDiscoveryViewerScopeForTests, invalidateDiscoveryCaches, setDiscoveryViewerFromSession,
} from '../../services/discoveryViewerScope.ts';
import { observedOwnerAccessToken } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import type { MapObject } from '../../types/mapObjects.ts';

const { fetchMapProjection } = jest.requireMock('../../services/mapProjection.ts') as { fetchMapProjection: jest.Mock };
const HOST = 'host-c';
const LAYERS: any[] = ['events', 'gems'];
const VIEW = { enabledLayers: LAYERS, city: 'Da Nang', lat: 16.0544, lng: 108.2022, zoom: 12, radiusKm: 50 };
const HOSTED = placeObject({ id: 'event:hosted-by-c', kind: 'event', title: "C's rooftop night", payload: { visibility: 'public' } as any });
const OTHER = placeObject({ id: 'event:hosted-by-d', kind: 'event', title: "D's walk", payload: { visibility: 'public' } as any });

const answer = (objects: MapObject[], sources = ['events', 'gems']) =>
  ({ ok: true, data: { enabled: true, objects, sources, liveEnrichment: null } });
/** No signal: the request is out and nothing answers, so only the stored copy can paint. */
const goOffline = () => { fetchMapProjection.mockReset(); fetchMapProjection.mockImplementation(() => new Promise(() => {})); };
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const settle = () => act(async () => { for (let i = 0; i < 60; i += 1) await Promise.resolve(); });

let view_: typeof VIEW = VIEW;
const painted: string[][] = [];
let latest: ReturnType<typeof useMapEntities>;
function Objects() {
  latest = useMapEntities(view_);
  painted.push(latest.objects.map((o) => o.id));
  return null;
}
/** app/map/index.tsx mounts the hook under a provider keyed by this same epoch. */
function Screen() { return <Objects key={useInputAccountEpoch()} />; }
async function mount() {
  const view = await render(<Screen />);
  return { unmount: view.unmount, result: { get current() { return latest; } } };
}
const ids = (view: { result: { current: { objects: MapObject[] } } }) => view.result.current.objects.map((o) => o.id);
const stored = async (text: string) => {
  const rows = await AsyncStorage.multiGet(await AsyncStorage.getAllKeys());
  return rows.filter(([, v]) => v?.includes(text)).map(([k]) => k);
};
async function signIn(userId: string) {
  mockSession.userId = userId;
  _setTestSupabase({ auth: {
    getSession: async () => ({ data: { session: { access_token: observedOwnerAccessToken(userId, 's'), expires_at: 4102444800 } } }),
    refreshSession: async () => ({ data: { session: null }, error: null }),
  } } as any);
  await act(async () => { setDiscoveryViewerFromSession(userId); });
}
async function relaunch(userId: string) {
  await act(async () => { _resetDiscoveryViewerScopeForTests(); });
  painted.length = 0;
  await signIn(userId);
}

const realFetch = globalThis.fetch;
beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  await AsyncStorage.clear();
  fetchMapProjection.mockReset();
  globalThis.fetch = jest.fn(async () => ({
    ok: true, status: 200, json: async () => ({ blocked: true, userId: HOST, following: false }),
  })) as any;
  await act(async () => { _resetDiscoveryViewerScopeForTests(); });
  await signIn('viewer-a');
  painted.length = 0;
  view_ = VIEW;
});
afterEach(() => { globalThis.fetch = realFetch; _resetTestSupabase(); });

/** Online map with the host's event on it, stored on the device, then left. */
async function seenOnceOnline() {
  fetchMapProjection.mockResolvedValueOnce(answer([HOSTED, OTHER]));
  const view = await mount(); await settle();
  expect(ids(view)).toEqual(expect.arrayContaining([HOSTED.id, OTHER.id]));
  expect(await stored(HOSTED.id)).toHaveLength(1);
  return view;
}

describe('offline relaunch', () => {
  it('with no revocation received, still opens on the stored copy, labelled (positive control)', async () => {
    await (await seenOnceOnline()).unmount();
    await relaunch('viewer-a');
    goOffline();
    const view = await mount(); await settle();
    expect(ids(view)).toContain(HOSTED.id);
    expect(view.result.current.staleness).not.toBeNull();
  });

  it.each([
    ['block', () => blockUser(HOST)],
    ['mute', () => muteUser(HOST)],
    ['unfollow', () => unfollowUser(HOST)],
  ] as const)('after a %s made away from the map, the stored copy is gone', async (_name, act_) => {
    await (await seenOnceOnline()).unmount();
    await act(async () => { expect((await act_()).ok).toBe(true); }); await settle();
    expect(await stored(HOSTED.id)).toEqual([]);
    await relaunch('viewer-a');
    goOffline();
    const view = await mount(); await settle();
    expect(painted.flat()).not.toContain(HOSTED.id);
    expect(ids(view)).toEqual([]);
  });

  it('a block that the server refused removes nothing', async () => {
    await (await seenOnceOnline()).unmount();
    globalThis.fetch = jest.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })) as any;
    await act(async () => { expect((await blockUser(HOST)).ok).toBe(false); }); await settle();
    expect(await stored(HOSTED.id)).toHaveLength(1);
  });

  it('a block by A leaves B\'s copy and A\'s other cache classes in place', async () => {
    await (await seenOnceOnline()).unmount();
    await act(async () => { await mapCache.write('trip', 'trip-1', [OTHER]); });
    await signIn('viewer-b');
    fetchMapProjection.mockResolvedValueOnce(answer([HOSTED]));
    const b = await mount(); await settle(); await b.unmount();
    const bKeys = (await stored(HOSTED.id)).filter((k) => k.includes('viewer-b'));
    expect(bKeys).toHaveLength(1);

    await signIn('viewer-a');
    await act(async () => { await blockUser(HOST); }); await settle();
    expect(await stored(HOSTED.id)).toEqual(bKeys);
    expect(await mapCache.read('trip', 'trip-1')).not.toBeNull();
  });

  it('A → B → A offline: each account opens only on its own copy', async () => {
    await (await seenOnceOnline()).unmount();
    await signIn('viewer-b'); painted.length = 0;
    goOffline();
    const b = await mount(); await settle(); await b.unmount();
    expect(painted.flat()).toEqual([]);
    await relaunch('viewer-a');
    const a = await mount(); await settle();
    expect(ids(a)).toContain(HOSTED.id);
  });
});

describe('a complete answer that no longer has the item', () => {
  it('replaces the stored copy even when nothing is left to store', async () => {
    fetchMapProjection.mockResolvedValueOnce(answer([HOSTED]));
    const seen = await mount(); await settle(); await seen.unmount();
    expect(await stored(HOSTED.id)).toHaveLength(1);

    fetchMapProjection.mockResolvedValueOnce(answer([]));
    const online = await mount(); await settle();
    expect(ids(online)).toEqual([]);
    await online.unmount();

    await relaunch('viewer-a');
    goOffline();
    const view = await mount(); await settle();
    expect(painted.flat()).not.toContain(HOSTED.id);
    expect(ids(view)).toEqual([]);
  });

  it('an answer that could not read the layers is not that (positive control)', async () => {
    await (await seenOnceOnline()).unmount();
    fetchMapProjection.mockResolvedValueOnce(answer([], []));
    const seen = await mount(); await settle(); await seen.unmount();
    expect(await stored(HOSTED.id)).toHaveLength(1);
  });
});

describe('mounted map', () => {
  it('drops the blocked host\'s pin at once, and asks again', async () => {
    const view = await seenOnceOnline();
    const next = deferred<unknown>();
    fetchMapProjection.mockImplementationOnce(() => next.promise);
    await act(async () => { await blockUser(HOST); }); await settle();
    expect(ids(view)).not.toContain(HOSTED.id);
    expect(view.result.current.entities.map((e) => e.id)).not.toContain(HOSTED.id);
    await act(async () => { next.resolve(answer([OTHER])); }); await settle();
    expect(ids(view)).toEqual([OTHER.id]);
    // The new answer is stored, so the map still opens offline.
    expect(await stored(OTHER.id)).toHaveLength(1);
    expect(await stored(HOSTED.id)).toEqual([]);
  });

  it('a reply that left before the block is neither painted nor stored', async () => {
    const old = deferred<unknown>(); const fresh = deferred<unknown>();
    fetchMapProjection.mockImplementationOnce(() => old.promise).mockImplementationOnce(() => fresh.promise);
    const view = await mount(); await settle();
    await act(async () => { await blockUser(HOST); }); await settle();
    await act(async () => { old.resolve(answer([HOSTED, OTHER])); }); await settle();
    expect(painted.flat()).not.toContain(HOSTED.id);
    expect(await stored(HOSTED.id)).toEqual([]);
    await act(async () => { fresh.resolve(answer([OTHER])); }); await settle();
    expect(ids(view)).toEqual([OTHER.id]);
  });

  it('a stored copy still being read when the block lands is not painted', async () => {
    await (await seenOnceOnline()).unmount();
    await relaunch('viewer-a');
    goOffline();
    const real = mapCache.read.bind(mapCache);
    const held = deferred<void>();
    const spy = jest.spyOn(mapCache, 'read').mockImplementationOnce(async (...args) => {
      const copy = await real(...args); await held.promise; return copy;
    });
    const view = await mount(); await settle();
    await act(async () => { await blockUser(HOST); }); await settle();
    await act(async () => { held.resolve(); }); await settle();
    spy.mockRestore();
    expect(painted.flat()).not.toContain(HOSTED.id);
    expect(ids(view)).toEqual([]);
  });

  it('restored access paints and stores the item again', async () => {
    fetchMapProjection.mockResolvedValueOnce(answer([OTHER]));
    const view = await mount(); await settle();
    fetchMapProjection.mockResolvedValueOnce(answer([HOSTED, OTHER]));
    await act(async () => { invalidateDiscoveryCaches(); }); await settle();
    expect(ids(view)).toContain(HOSTED.id);
    expect(await stored(HOSTED.id)).toHaveLength(1);
  });

  it('learning who is signed in does not cost the offline copy (positive control)', async () => {
    await (await seenOnceOnline()).unmount();
    await act(async () => { _resetDiscoveryViewerScopeForTests(); });
    painted.length = 0;
    goOffline();
    const view = await mount();
    await signIn('viewer-a'); await settle();
    expect(ids(view)).toContain(HOSTED.id);
    expect(await stored(HOSTED.id)).toHaveLength(1);
  });
});

describe('when nothing answers', () => {
  const noAnswer = () => { fetchMapProjection.mockReset(); fetchMapProjection.mockResolvedValue({ ok: false, error: 'network' }); };
  // Without the screen's key, so only the hook itself stands between the two.
  async function shownUnkeyed() {
    fetchMapProjection.mockResolvedValueOnce(answer([HOSTED]));
    const view = await render(<Objects />); await settle();
    expect(latest.objects.map((o) => o.id)).toEqual([HOSTED.id]);
    noAnswer();
    return view;
  }

  it('the same viewer keeps what the map showed (positive control)', async () => {
    await shownUnkeyed();
    await act(async () => { latest.refresh(); }); await settle();
    expect(latest.objects.map((o) => o.id)).toEqual([HOSTED.id]);
    expect(latest.error).not.toBeNull();
  });

  it('another account is not left with the previous one\'s objects', async () => {
    const view = await shownUnkeyed();
    await signIn('viewer-b');
    await view.rerender(<Objects />); await settle();
    expect(latest.objects).toEqual([]);
    expect(latest.entities).toEqual([]);
  });

  it('a block is not undone by a refresh that failed', async () => {
    await shownUnkeyed();
    await act(async () => { invalidateDiscoveryCaches(); latest.refresh(); }); await settle();
    expect(latest.objects).toEqual([]);
  });
});

describe('an item withdrawn from one saved area', () => {
  const AREA_B = { ...VIEW, lat: 16.1 };
  const areaCopies = async () => (await stored(HOSTED.id)).filter((k) => k.includes(':place_intel:'));
  async function openArea(area: typeof VIEW, reply?: unknown) {
    view_ = area;
    if (reply) fetchMapProjection.mockResolvedValueOnce(reply);
    const view = await mount(); await settle(); await view.unmount(); await settle();
  }
  async function bothAreasSaved() {
    await openArea(VIEW, answer([HOSTED]));
    await openArea(AREA_B, answer([HOSTED, OTHER]));
    expect(await areaCopies()).toHaveLength(2);
  }
  const offlineInB = async () => {
    await relaunch('viewer-a'); goOffline(); view_ = AREA_B;
    const view = await mount(); await settle();
    return ids(view);
  };

  it.each([['nothing left', []], ['something else there', [OTHER]]])(
    'leaves the other saved areas too (%s)', async (_name, left) => {
      await bothAreasSaved();
      await openArea(VIEW, answer(left as MapObject[]));
      expect(await areaCopies()).toEqual([]);
      expect(await offlineInB()).toEqual([OTHER.id]);
      expect(painted.flat()).not.toContain(HOSTED.id);
    });

  const covered = { bbox: { west: 108, east: 108.4, south: 15.7, north: 16.45 }, zoom: 12 };
  const outside = placeObject({ ...OTHER, geometry: { type: 'Point', coordinates: [108.2, 16.49] } });

  async function expireOriginalArea() {
    await openArea(VIEW, answer([HOSTED]));
    const [key] = await areaCopies();
    const original = JSON.parse((await AsyncStorage.getItem(key!))!);
    await openArea(AREA_B, answer([HOSTED, outside]));
    await AsyncStorage.setItem(key!, JSON.stringify({ ...original, cachedAt: Date.now() - 3_600_001 }));
    expect(await mapCache.read('place_intel', original.scope)).toBeNull();
    expect(await areaCopies()).toHaveLength(1);
  }

  it('retires a changed point on a partial page without treating omitted items as gone', async () => {
    const exact = placeObject({ id: 'hidden_gem:one', kind: 'hidden_gem', title: 'Lookout',
      geometry: { type: 'Point', coordinates: [108.201, 16.051] }, privacyClass: 'place_level' });
    const coarse = placeObject({ ...exact, privacyClass: 'approximate',
      geometry: { type: 'Point', coordinates: [108.2, 16.05] } });
    await openArea(VIEW, answer([exact, OTHER]));
    await openArea(AREA_B, answer([exact, OTHER]));
    expect((await stored(exact.id)).filter(k => k.includes(':place_intel:'))).toHaveLength(2);
    await openArea(VIEW, { ok: true, data: { ...answer([coarse]).data, viewport: covered, nextCursor: 'more' } });
    expect(await offlineInB()).toEqual([OTHER.id]);
    expect(painted.flat()).not.toContain(exact.id);
  });

  it('a complete viewport still removes a withdrawn overlapping event after its own copy expired', async () => {
    await expireOriginalArea();
    await openArea(VIEW, { ok: true, data: { ...answer([]).data, viewport: covered, nextCursor: null } });
    expect(await offlineInB()).toEqual([outside.id]);
  });

  it.each([
    ['incomplete page', ['events', 'gems'], 'more'],
    ['missing event source', ['gems'], null],
  ] as const)('keeps the other area after expiry on an %s', async (_reason, sources, cursor) => {
    await expireOriginalArea();
    await openArea(VIEW, { ok: true, data: { ...answer([], [...sources]).data, viewport: covered, nextCursor: cursor } });
    expect(await offlineInB()).toEqual(expect.arrayContaining([HOSTED.id, outside.id]));
  });

  it('updates the byte budget when another area loses an item', async () => {
    await bothAreasSaved();
    await openArea(VIEW, answer([]));
    const [key] = (await stored(OTHER.id)).filter(k => k.includes(':place_intel:'));
    const index = JSON.parse((await AsyncStorage.getItem(MAP_CACHE_INDEX_KEY))!);
    const bytes = index.rows.find((r: { key: string }) => r.key === key).bytes;
    expect(bytes).toBe((await AsyncStorage.getItem(key!))!.length);
  });

  it('keeps the age of the area it was taken out of', async () => {
    await bothAreasSaved();
    const [before] = (await AsyncStorage.multiGet(await stored(OTHER.id))).filter(([k]) => k.includes(':place_intel:'));
    await openArea(VIEW, answer([]));
    expect(JSON.parse((await AsyncStorage.getItem(before![0]))!).cachedAt).toBe(JSON.parse(before![1]!).cachedAt);
  });

  it.each([
    ['the layer could not be read', answer([], ['gems'])],
    ['the answer was cut short', { ok: true, data: { ...answer([]).data, nextCursor: 'more' } }],
    ['nothing answered', { ok: false, error: 'network' }],
  ])('removes nothing when %s (control)', async (_name, reply) => {
    await bothAreasSaved();
    await openArea(VIEW, reply);
    expect(await offlineInB()).toContain(HOSTED.id);
  });

  it('does not touch another account\'s saved areas', async () => {
    await signIn('viewer-b');
    await openArea(AREA_B, answer([HOSTED]));
    await signIn('viewer-a');
    await openArea(VIEW, answer([HOSTED]));
    await openArea(AREA_B, answer([HOSTED, OTHER]));
    await openArea(VIEW, answer([]));
    const left = await areaCopies();
    expect(left).toHaveLength(1);
    expect(left[0]).toContain('viewer-b');
  });
});

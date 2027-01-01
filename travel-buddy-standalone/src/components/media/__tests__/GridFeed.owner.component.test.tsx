import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { GridFeed } from '../GridFeed.tsx';
import { MediaStoreProvider, useMediaStore } from '../../../stores/mediaStore.ts';
import { clearViewerContext, getViewerContext } from '../../../lib/viewerContext.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession, _resetDiscoveryViewerScopeForTests } from '../../../services/discoveryViewerScope.ts';
import {
  disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, observedOwnerSession, seedObservedOwnerSession,
} from '../../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: Synthetic session events drive the existing app owner observer.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners,
    onAuthStateChange(listener: unknown) {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
let mockToken: string | null;
jest.mock('../../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => mockToken,
}));
// NOTE: Hold the layout constant and isolate the real Grid reader and press callback from image downloads.
jest.mock('../../../hooks/useBottomInset.ts', () => ({ useLayoverAwareBottomInset: () => 24 }));
const mockTileActions = new Map<string, () => void>();
jest.mock('../GridTile.tsx', () => {
  const { Pressable } = require('react-native');
  return { GridTile: ({ item, index, onPress }: any) => {
    const press = () => onPress(item, index);
    mockTileActions.set(item.id, press);
    return <Pressable testID={item.id} onPress={press} />;
  } };
});
jest.mock('../GridFilterBar.tsx', () => {
  const { Pressable } = require('react-native');
  return { GridFilterBar: ({ onFilterChange }: any) => (
    <Pressable testID="nearby" onPress={() => onFilterChange('nearby', { lat: 40, lng: -74 })} />
  ) };
});

const originalFetch = global.fetch;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
type PageOptions = { empty?: boolean; status?: number; session?: string; failedSources?: string[] };
type Read = { url: string; signal?: AbortSignal | null; finish: (id: string, cursor?: string, options?: PageOptions) => void };
const reads: Read[] = [];
let saved = () => 0;
function Position() {
  const { getModeState } = useMediaStore();
  saved = () => getModeState('grid').scrollOffset;
  return null;
}
const grid = () => render(<MediaStoreProvider><Position /><GridFeed /></MediaStoreProvider>);
async function reply(index: number, id: string, cursor?: string) {
  await act(async () => { reads[index]!.finish(id, cursor); });
}
beforeEach(() => {
  reads.length = 0;
  mockTileActions.clear();
  saved = () => 0;
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.lab.test';
  setDiscoveryViewerFromSession('alice');
  mockToken = seedObservedOwnerSession('alice', 'a1').access_token;
  jest.spyOn(router, 'push').mockImplementation(() => {});
  global.fetch = jest.fn((input: string, init?: RequestInit) => new Promise<Response>(resolve => {
    const url = String(input);
    reads.push({ url, signal: init?.signal, finish: (id, nextCursor, options = {}) => resolve({
      url, status: options.status ?? 200, ok: !options.status, headers: new Headers(), redirected: false,
      json: async () => ({
        failedSources: options.failedSources,
        sessionId: options.session ?? new URL(url).searchParams.get('sessionId'), nextCursor: nextCursor ?? null,
        items: options.empty ? [] : [id, id + '-sibling'].map(name => ({ id: name, mediaType: 'image', posterUrl: 'post-media/' + name,
          locationLabel: 'Private ' + name, width: 200, height: 300 })),
      }),
    } as Response) });
  })) as unknown as typeof fetch;
});
afterEach(() => {
  jest.restoreAllMocks();
  global.fetch = originalFetch;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  clearViewerContext();
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
});

it.each(['account', 'same-user session', 'withdrawal', 'logout'])('retires the Grid and pending full-screen list on %s', async change => {
  await grid();
  expect(reads).toHaveLength(1);
  await reply(0, 'alice-only');
  await fireEvent.scroll(screen.getByTestId('masonry-grid-scroll'), { nativeEvent: { contentOffset: { y: 400 } } });
  expect(saved()).toBe(400);
  const tile = screen.getByTestId('alice-only');
  const stalePress = mockTileActions.get('alice-only')!;
  await fireEvent.press(tile);
  expect(getViewerContext().items).toHaveLength(2);
  await act(async () => {
    if (change === 'withdrawal') invalidateDiscoveryCaches();
    else if (change === 'logout') {
      mockToken = null;
      emitObservedAuthEvent('SIGNED_OUT', null);
      setDiscoveryViewerFromSession(null);
    } else {
      const user = change === 'account' ? 'bob' : 'alice';
      mockToken = observedOwnerAccessToken(user, 'b1');
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(user, 'b1'));
      setDiscoveryViewerFromSession(user);
    }
  });
  expect(screen.queryByTestId('alice-only')).toBeNull();
  expect(getViewerContext().items).toHaveLength(0);
  expect(saved()).toBe(0);
  await act(async () => { stalePress(); });
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(reads).toHaveLength(change === 'logout' ? 1 : 2);
  if (change !== 'logout') {
    await reply(1, 'current');
    expect(screen.getByTestId('current')).toBeTruthy();
  }
});

it('aborts an obsolete nearby page and drops coordinates and old callbacks on withdrawal', async () => {
  await grid();
  await reply(0, 'initial');
  const press = mockTileActions.get('initial')!;
  await fireEvent.press(screen.getByTestId('nearby'));
  expect(reads[1]!.url).toContain('lat=40');
  await act(async () => { press(); });
  expect(router.push).not.toHaveBeenCalled();
  await act(async () => { invalidateDiscoveryCaches(); });
  expect(reads[1]!.signal?.aborted).toBe(true);
  expect(reads[2]!.url).not.toContain('lat=');
  await reply(2, 'allowed');
  await reply(1, 'old-nearby');
  expect(screen.queryByTestId('old-nearby')).toBeNull();
  expect(screen.getByTestId('allowed')).toBeTruthy();
});

it('keeps a same-session refresh and rejects the wrong account before sending coordinates', async () => {
  await grid();
  await reply(0, 'still-here');
  await act(async () => { emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession('alice', 'a1')); });
  expect(reads).toHaveLength(1);
  expect(screen.getByTestId('still-here')).toBeTruthy();
  mockToken = observedOwnerAccessToken('bob', 'b1');
  await fireEvent.press(screen.getByTestId('nearby'));
  expect(reads).toHaveLength(1);
});

it('keeps a visible tile press stable across pagination and hands off the latest committed rows', async () => {
  await grid();
  await reply(0, 'first', 'cursor-2');
  const tap = mockTileActions.get('first')!;
  const bottom = { nativeEvent: { contentOffset: { y: 360 }, contentSize: { height: 1100 }, layoutMeasurement: { height: 620 } } };
  await fireEvent.scroll(screen.getByTestId('masonry-grid-scroll'), bottom);
  await fireEvent.scroll(screen.getByTestId('masonry-grid-scroll'), bottom);
  expect(reads).toHaveLength(2);
  expect(reads[1]!.url).toContain('cursor=cursor-2');
  await reply(1, 'second');
  await act(async () => { tap(); });
  expect(getViewerContext().items.map(item => item.id)).toEqual(['first', 'first-sibling', 'second', 'second-sibling']);
});

it('aborts a page when leaving Grid even before a reply is available', async () => {
  const view = await grid();
  await view.unmount();
  expect(reads[0]!.signal?.aborted).toBe(true);
  await reply(0, 'retired');
  expect(getViewerContext().items).toHaveLength(0);
});

const more = () => screen.getByRole('button', { name: 'Show more posts' });
const retry = () => screen.getByRole('button', { name: 'Try again' });
const scrollEnd = () => fireEvent.scroll(screen.getByTestId('masonry-grid-scroll'), {
  nativeEvent: { contentOffset: { y: 360 }, contentSize: { height: 1100 }, layoutMeasurement: { height: 620 } },
});
const query = (i: number) => new URL(reads[i]!.url).searchParams;
async function page(i: number, options: PageOptions, next?: string) {
  await act(async () => { reads[i]!.finish('candidate', next, options); });
}

it('continues filtered windows on demand within the same nearby scope through a failed cursor read', async () => {
  await grid();
  await fireEvent.press(screen.getByTestId('nearby'));
  await page(1, { empty: true }, 'opaque+/=');
  expect(screen.queryByRole('header', { name: 'Nothing nearby' })).toBeNull();
  expect(reads).toHaveLength(2);
  await fireEvent.press(more());
  expect(query(2).get('cursor')).toBe('opaque+/=');
  expect(query(2).get('sessionId')).toBe(query(1).get('sessionId'));
  expect(query(2).get('lat')).toBe('40');
  expect(query(2).get('lng')).toBe('-74');
  await page(2, { status: 503 });
  await fireEvent.press(retry());
  expect(reads[3]!.url).toBe(reads[2]!.url);
  await page(3, { empty: true }, 'page-three');
  expect(reads).toHaveLength(4);
  await fireEvent.press(more());
  expect(query(4).get('cursor')).toBe('page-three');
  await reply(4, 'visible');
  expect(screen.getByTestId('visible')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Show more posts' })).toBeNull();
});

it('keeps a short first page reachable and shows the real empty state only after exhaustion', async () => {
  await grid();
  await reply(0, 'tiny', 'following-page');
  await fireEvent.press(more());
  await page(1, { empty: true });
  expect(screen.getByTestId('tiny')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Show more posts' })).toBeNull();
  await fireEvent.press(screen.getByTestId('nearby'));
  await page(2, { empty: true }, 'nearby-page');
  await fireEvent.press(more());
  await page(3, { empty: true });
  expect(screen.getByRole('header', { name: 'Nothing nearby' })).toBeTruthy();
  expect(reads).toHaveLength(4);
});

it('pauses automatic paging after a failure, a filtered window or overlapping rows', async () => {
  await grid();
  await reply(0, 'first', 'two');
  await scrollEnd();
  await page(1, { status: 503 });
  await scrollEnd();
  expect(reads).toHaveLength(2);
  expect(screen.getByTestId('first')).toBeTruthy();
  await fireEvent.press(retry());
  expect(reads[2]!.url).toBe(reads[1]!.url);
  await page(2, { empty: true }, 'three');
  await scrollEnd();
  expect(reads).toHaveLength(3);
  await fireEvent.press(more());
  await reply(3, 'first', 'four');
  await scrollEnd();
  expect(reads).toHaveLength(4);
  await fireEvent.press(more());
  await reply(4, 'second');
  await fireEvent.press(screen.getByTestId('first'));
  expect(getViewerContext().items.map(item => item.id)).toEqual(['first', 'first-sibling', 'second', 'second-sibling']);
});

it.each(['blocks', 'post_hides', 'user_mutes'])('withholds a Grid page when %s could not be checked', async source => {
  await grid();
  await page(0, { failedSources: [source], empty: source === 'blocks' });
  expect(screen.queryByRole('header', { name: 'Nothing here yet' })).toBeNull();
  expect(screen.queryByTestId('candidate')).toBeNull();
  await fireEvent.press(retry());
  expect(query(1).get('sessionId')).not.toBe(query(0).get('sessionId'));
  await reply(1, 'checked');
  expect(screen.getByTestId('checked')).toBeTruthy();
});

it.each([{ status: 403 }, { failedSources: ['profiles'] }, { session: 'wrong' }])(
  'drops previously visible posts on an untrusted continuation %j', async options => {
    await grid();
    await reply(0, 'prior', 'next');
    const press = mockTileActions.get('prior')!;
    await fireEvent.press(screen.getByTestId('prior'));
    expect(getViewerContext().items).toHaveLength(2);
    await scrollEnd();
    await page(1, options);
    expect(screen.queryByTestId('prior')).toBeNull();
    expect(screen.queryByTestId('candidate')).toBeNull();
    await act(async () => { press(); });
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(getViewerContext().items).toHaveLength(0);
    await fireEvent.press(retry());
    expect(query(2).has('cursor')).toBe(false);
  },
);

it.each(['cycle', 'expired'])('offers a fresh page for an invalid cursor (%s)', async kind => {
  await grid();
  await reply(0, 'first', 'two');
  await scrollEnd();
  await reply(1, 'second', 'three');
  await scrollEnd();
  await page(2, kind === 'cycle' ? { empty: true } : { status: 400 }, 'two');
  await scrollEnd();
  expect(reads).toHaveLength(3);
  expect(screen.getByTestId('first')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Refresh posts' }));
  expect(query(3).has('cursor')).toBe(false);
  expect(query(3).get('sessionId')).not.toBe(query(0).get('sessionId'));
  await reply(3, 'new');
  expect(screen.queryByTestId('first')).toBeNull();
  expect(screen.getByTestId('new')).toBeTruthy();
});

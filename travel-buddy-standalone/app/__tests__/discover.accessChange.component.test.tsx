/**
 * Find Travelers stays mounted under a profile opened from it. A person blocked
 * there must not still be listed, with a working Follow button, on the way back,
 * and an answer asked for before the change must not put them back.
 *
 * Real: the screen, follows and blocks services. Synthetic: fetch and accounts.
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

// ── expo-router ───────────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — only `router` is read by this screen; the
// real module needs a navigator context.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({}),
  usePathname: () => '/discover',
}));

// NOTE: intentionally exhaustive — requireActual pulls native modules unavailable in jest-expo.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// The signed-in session, following whichever synthetic account is active.
let mockViewer = 'viewer-a';
// NOTE: exhaustive by design; the real module constructs a Supabase client whose
// refresh timer outlives the test environment.
jest.mock('../../src/lib/supabase', () => {
  const { observedOwnerAccessToken } = require('../../src/services/__tests__/observedOwnerSessionFixture.ts');
  const session = async () => ({ data: { session: { access_token: observedOwnerAccessToken(mockViewer, 's'), expires_at: 4102444800 } }, error: null });
  return {
    isSupabaseConfigured: true, authedClient: () => null,
    supabase: { auth: { getSession: session, refreshSession: session } },
  };
});

// NOTE: intentionally exhaustive — AppHeader renders native navigation chrome.
jest.mock('../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));

jest.mock('../../src/components/ui/KeyboardSafeView', () => {
  const R = require('react');
  const RN = require('react-native');
  return {
    KeyboardSafeScrollView: ({ children }: { children: React.ReactNode }) => R.createElement(RN.View, null, children),
  };
});

// NOTE: intentionally exhaustive — ProfileSkeleton uses Reanimated internals.
jest.mock('../../src/components/loading/ProfileSkeleton', () => ({ ProfileSkeleton: () => null }));

// NOTE: intentionally exhaustive — the real handler calls Reanimated internals.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => () => {},
  NavBarFiller: () => null,
}));

// NOTE: intentionally exhaustive — reads native inset measurements.
jest.mock('../../src/hooks/useBottomInset', () => ({ PlainBottomFiller: () => null }));

// NOTE: intentionally exhaustive — expo-image loads native modules.
jest.mock('../../src/components/ui/DisplayMediaImage', () => ({ AvatarImage: () => null }));

import DiscoverScreen from '../discover';
import { blockUser } from '../../src/services/blocks';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope';

const user = (id: string, username: string, isFollowing = false) => ({
  id, displayName: null, username, avatarUrl: null, followerCount: 0, isFollowing,
  isPrivate: false, friendRequestPending: false, reason: null, verified: false, isOfficial: false,
});
let people: ReturnType<typeof user>[];
let offline: boolean;
let hold: { search?: boolean; suggestions?: boolean };
let held: (() => void)[];
let ui: Awaited<ReturnType<typeof render>>;
const realFetch = globalThis.fetch;
const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
  mockViewer = 'viewer-a';
  people = [user('user-c', 'casey'), user('user-d', 'dana', true)]; offline = false; hold = {}; held = [];
  await act(async () => { _resetDiscoveryViewerScopeForTests(); setDiscoveryViewerFromSession('viewer-a'); });
  globalThis.fetch = jest.fn(async (url: string) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/block')) { people = people.filter((p) => p.id !== 'user-c'); return reply({ blocked: true, userId: 'user-c' }); }
    if (path.endsWith('/follow')) return reply({ following: false });
    if (offline) throw new TypeError('Network request failed');
    const body = { users: people };
    if ((path.endsWith('/search') && hold.search) || (path.endsWith('/suggestions') && hold.suggestions)) {
      await new Promise<void>((r) => { held.push(r); });
    }
    return reply(body);
  }) as any;
});
afterEach(() => { globalThis.fetch = realFetch; });

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 400)); });
const release = async () => { await act(async () => { held.splice(0).forEach((r) => r()); }); await settle(); };
const type = (q: string) => act(async () => { fireEvent.changeText(ui.getByPlaceholderText('Search by name or @username'), q); });
const block = async () => { await act(async () => { expect((await blockUser('user-c')).ok).toBe(true); }); await settle(); };
const listed = () => ['@casey', '@dana'].filter((h) => ui.queryByText(h));

it.each([['suggestions', ''], ['search results', 'a']])('a blocked person leaves the %s; the others stay', async (_name, query) => {
  ui = await render(<DiscoverScreen />); await settle();
  if (query) { await type(query); await settle(); }
  expect(listed()).toEqual(['@casey', '@dana']);
  await block();
  expect(listed()).toEqual(['@dana']);
  if (query) expect(ui.getByDisplayValue(query)).toBeTruthy();
});

it('offline right after the block, the old list is gone rather than shown again', async () => {
  ui = await render(<DiscoverScreen />); await settle();
  await type('a'); await settle();
  offline = true;
  await block();
  expect(listed()).toEqual([]);
  expect(ui.getByText(/couldn.t search travelers/i)).toBeTruthy();
});

it.each([['suggestions', ''], ['search', 'a']] as const)('a %s answer asked for before the block cannot list them after it', async (which, query) => {
  hold = { [which]: true } as typeof hold;
  ui = await render(<DiscoverScreen />); await settle();
  if (query) { await type(query); await settle(); }
  expect(held.length).toBeGreaterThan(0);
  hold = {};
  const before = held.splice(0);
  await block();
  await act(async () => { before.forEach((r) => r()); }); await settle();
  expect(listed()).toEqual(['@dana']);
});

it('another account starts with an empty search box and its own people', async () => {
  ui = await render(<DiscoverScreen />); await settle();
  await type('a'); await settle();
  people = [user('user-e', 'eli')];
  await act(async () => { mockViewer = 'viewer-b'; setDiscoveryViewerFromSession('viewer-b'); }); await settle();
  expect(listed()).toEqual([]);
  expect(ui.getByPlaceholderText('Search by name or @username').props.value).toBe('');
  expect(ui.getByText('@eli')).toBeTruthy();
});

it('unfollowing from the list itself keeps the list and the query (positive control)', async () => {
  ui = await render(<DiscoverScreen />); await settle();
  await type('a'); await settle();
  const searches = () => (globalThis.fetch as jest.Mock).mock.calls.filter(([u]) => String(u).includes('/search')).length;
  const before = searches();
  await act(async () => { fireEvent.press(ui.getByText('Following')); }); await settle();
  expect((globalThis.fetch as jest.Mock).mock.calls.some(([u]) => String(u).endsWith('/user-d/follow'))).toBe(true);
  expect(listed()).toEqual(['@casey', '@dana']);
  expect(searches()).toBe(before);
});

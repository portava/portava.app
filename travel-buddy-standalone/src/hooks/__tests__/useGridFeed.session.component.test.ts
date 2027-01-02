// NOTE: Synthetic sign-in events and browser responses. Exercise the real
// request owner, hook, ID generator, response checks and cursor handling.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners,
    onAuthStateChange(listener: unknown) {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
import { act, renderHook } from '@testing-library/react-native';
import { useGridFeed } from '../useGridFeed.ts';
import { _setTestSupabase, _resetTestSupabase } from '../../services/apiToken.ts';
import {
  seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken,
} from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';

const api = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalFetch = globalThis.fetch;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const other = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const requests: URLSearchParams[] = [];
const send = jest.fn();

beforeEach(() => {
  setDiscoveryViewerFromSession('grid-owner');
  seedObservedOwnerSession('grid-owner', 'auth-a');
  _setTestSupabase({ auth: { getSession: async () => ({ data: { session: {
    access_token: observedOwnerAccessToken('grid-owner', 'auth-a'),
    expires_at: Date.now() / 1000 + 3600,
  } } }) } } as any);
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  globalThis.fetch = send;
  requests.length = 0;
  send.mockReset().mockImplementation(async (url: string) => {
    const query = new URL(url).searchParams;
    requests.push(query);
    const id = query.get('sessionId') ?? '';
    // The route replaces a non-UUID, so a permissive echo would mask a bad request.
    return { ok: true, status: 200, json: async () => ({
      items: [], sessionId: uuid.test(id) ? id : other,
      nextCursor: query.has('cursor') ? null : 'page2',
    }) };
  });
});

afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  _resetTestSupabase();
  globalThis.fetch = originalFetch;
  if (api === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = api;
});

it('keeps a UUID across Grid pages and replaces it on refresh and filter changes', async () => {
  const h = await renderHook(() => useGridFeed());
  await act(async () => { await h.result.current.loadFeed(); });
  const first = requests[0]!.get('sessionId');
  expect(first).toMatch(uuid);
  expect(h.result.current.error).toBeNull();
  expect(h.result.current.continuePage).toBeDefined();
  await act(async () => { await h.result.current.continuePage!(); });
  expect(requests[1]!.get('sessionId')).toBe(first);
  expect(requests[1]!.get('cursor')).toBe('page2');
  await act(async () => { await h.result.current.loadFeed(); });
  const refreshed = requests[2]!.get('sessionId');
  expect(refreshed).toMatch(uuid);
  expect(refreshed).not.toBe(first);
  await act(async () => { h.result.current.setFilter('photos'); });
  const photos = requests[3]!.get('sessionId');
  expect(requests[3]!.get('filter')).toBe('photos');
  expect(photos).toMatch(uuid);
  expect(photos).not.toBe(refreshed);
  expect(h.result.current.error).toBeNull();
});

it('still rejects another session and never follows its cursor', async () => {
  send.mockImplementationOnce(async () => ({
    status: 200, ok: true, json: async () => ({ items: [], sessionId: other, nextCursor: 'wrong' }),
  }));
  const h = await renderHook(() => useGridFeed());
  await act(async () => { await h.result.current.loadFeed(); });
  expect(h.result.current.error).toBeTruthy();
  expect(h.result.current.continuePage).toBeUndefined();
  expect(h.result.current.items).toHaveLength(0);
});

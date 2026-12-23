/**
 * Mutual connections that cannot be read are not "No mutual connections".
 *
 * The REAL getMutualFollows runs over stubbed Supabase tables, so each of its
 * reads can fail on its own.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — useFocusEffect runs the load on mount, and again on a new visit.
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return {
    useFocusEffect: (cb: () => void) => { R.useEffect(cb, [cb, mockVisit]); },
    useLocalSearchParams: () => ({ userId: '00000000-0000-4000-8000-0000000000bb' }),
    router: { back: jest.fn(), push: jest.fn() },
  };
});

/** Which read fails: 'user', a table read by its number, 'throw', or null. */
let mockFails: string | null = null;
let mockEmpty = false;
let mockReads = 0;
/** Another number: the page was left and opened again. */
let mockVisit = 1;
/** Set: the signed-in user is answered only when this promise is. */
let mockWait: Promise<void> | null = null;
// NOTE: intentionally exhaustive — a local stand-in for the reads getMutualFollows makes.
jest.mock('../../../src/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getUser: async () => {
        const failed = mockFails === 'user';
        await mockWait;
        return failed
          ? { data: { user: null }, error: { message: 'offline' } }
          : { data: { user: { id: '00000000-0000-4000-8000-0000000000aa' } }, error: null };
      },
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    from: (table: string) => {
      if (mockFails === 'throw') throw new Error('offline');
      mockReads += 1;
      const failed = mockFails === String(mockReads);
      const data = table === 'profiles'
        ? [{ id: '00000000-0000-4000-8000-000000000001', handle: 'mira', name: null, display_name: 'Mira', avatar_url: null, verified: false }]
        : [{ following_id: '00000000-0000-4000-8000-000000000001', follower_id: '00000000-0000-4000-8000-000000000001' }];
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'order', 'limit']) q[m] = () => q;
      q.then = (done: (v: unknown) => unknown) => Promise
        .resolve(failed ? { data: null, error: { message: 'offline' } } : { data: mockEmpty ? [] : data, error: null }).then(done);
      return q;
    },
  },
}));
// NOTE: intentionally exhaustive — the name read only needs a token.
jest.mock('../../../src/services/apiToken', () => ({ freshToken: async () => 'token' }));
// NOTE: intentionally exhaustive — only the signed-in id is read.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: '00000000-0000-4000-8000-0000000000aa' }),
}));
// NOTE: intentionally exhaustive — AppHeader chrome is not under test.
jest.mock('../../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
// NOTE: intentionally exhaustive — the nav-bar collapse needs Reanimated internals.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => jest.fn(), NavBarFiller: () => null }));

import MutualConnectionsScreen from '../[userId]';
import { getMutualFollows } from '../../../src/services/follows.ts';

const FAILED = 'Your mutual connections could not be loaded.';
const realFetch = globalThis.fetch;
beforeEach(() => {
  mockFails = null; mockEmpty = false; mockReads = 0; mockWait = null; mockVisit = 1;
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ users: [] }) })) as unknown as typeof fetch;
});
afterAll(() => { globalThis.fetch = realFetch; });

it.each(['user', '1', '2', '3', 'throw'])('a failed read (%s) is told, and a retry shows the people', async (which) => {
  mockFails = which;
  await render(<MutualConnectionsScreen />);
  await screen.findByText(FAILED);
  expect(screen.queryByText('No mutual connections')).toBeNull();

  mockFails = null; mockReads = 0;
  await fireEvent.press(screen.getByText('Try again'));
  await screen.findByText('@mira');
  await waitFor(() => expect(screen.queryByText(FAILED)).toBeNull());
});

it('CONTROL: a list that was read and is empty says that there are none', async () => {
  mockEmpty = true;
  await render(<MutualConnectionsScreen />);
  await screen.findByText('No mutual connections');
  expect(screen.queryByText(FAILED)).toBeNull();
  expect(await getMutualFollows('00000000-0000-4000-8000-0000000000bb')).toEqual([]);
});

it('a late answer of the visit before does not replace what the page shows now', async () => {
  let answer: () => void = () => {};
  mockFails = 'user';
  mockWait = new Promise((r) => { answer = r; });
  const view = await render(<MutualConnectionsScreen />);

  mockFails = null; mockWait = null; mockVisit = 2;
  await view.rerender(<MutualConnectionsScreen />);
  await screen.findByText('@mira');

  await act(async () => { answer(); await new Promise((r) => setTimeout(r, 0)); });
  expect(screen.getByText('@mira')).toBeTruthy();
  expect(screen.queryByText(FAILED)).toBeNull();
});

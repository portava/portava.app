/**
 * Mutual Connections — what pressing a row opens.
 *
 * The list is fed by the REAL getMutualFollows projection over stubbed Supabase
 * tables, so the missing handles below are the ones that projection produces.
 *
 * Every "opens nothing" press shares its test with a press that must navigate,
 * so a press the renderer dropped cannot pass as an inert row.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react-native';

const mockPush = jest.fn();
let mockFocus: () => void = () => {};
// NOTE: intentionally exhaustive — useFocusEffect runs the load on mount and
// keeps it so a test can refocus the list; router records pushes.
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return {
    useFocusEffect: (cb: () => void) => { mockFocus = cb; R.useEffect(cb, []); },
    useLocalSearchParams: () => ({ userId: '00000000-0000-4000-8000-0000000000bb' }),
    router: { back: jest.fn(), push: (...a: unknown[]) => mockPush(...a) },
  };
});

const ME = '00000000-0000-4000-8000-0000000000aa';
let mockProfiles: Record<string, unknown>[] = [];
const mockFrom = jest.fn();
// NOTE: intentionally exhaustive — a local stand-in for the three table reads
// getMutualFollows makes; nothing reaches a network.
jest.mock('../../../src/lib/supabase', () => {
  const answer = (data: unknown) => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'order', 'limit']) q[m] = () => q;
    q.then = (done: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(done);
    return q;
  };
  return {
    isSupabaseConfigured: true,
    supabase: {
      auth: {
        getUser: async () => ({ data: { user: { id: '00000000-0000-4000-8000-0000000000aa' } } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      },
      from: (table: string) => {
        mockFrom(table);
        return answer(table === 'profiles'
          ? mockProfiles
          : mockProfiles.map((p) => ({ following_id: p.id, follower_id: p.id })));
      },
    },
  };
});

// NOTE: intentionally exhaustive — the name read only needs a token.
jest.mock('../../../src/services/apiToken', () => ({ freshToken: async () => 'token' }));
// NOTE: intentionally exhaustive — only the signed-in id is read; the real
// context starts a Supabase session.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: '00000000-0000-4000-8000-0000000000aa' }),
}));
// NOTE: intentionally exhaustive — AppHeader chrome is not under test.
jest.mock('../../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
// NOTE: intentionally exhaustive — the nav-bar collapse needs Reanimated internals.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => jest.fn(),
  NavBarFiller: () => null,
}));

import MutualConnectionsScreen from '../[userId]';

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const row = (n: number, handle: string | null | undefined, display_name: string | null) =>
  ({ id: id(n), handle, name: null, display_name, avatar_url: null, verified: false });
const MIRA = row(1, 'mira', 'Mira');
const OREN = row(2, 'oren', 'Oren');

// Names come from GET /api/me/following; everyone here opted in to showing theirs.
process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
const realFetch = globalThis.fetch;
beforeEach(() => {
  mockPush.mockReset(); mockFrom.mockReset();
  globalThis.fetch = (async () => ({
    ok: true, status: 200, json: async () => ({ users: mockProfiles.map((p) => ({ id: p.id, name: p.display_name })) }),
  })) as unknown as typeof fetch;
});
afterAll(() => { globalThis.fetch = realFetch; });

const button = (name: RegExp) => screen.queryByRole('button', { name });

describe('Mutual Connections — profile destinations', () => {
  it('a named row opens that profile once', async () => {
    mockProfiles = [MIRA, OREN];
    await render(<MutualConnectionsScreen />);
    await screen.findByText('@mira');
    await fireEvent.press(screen.getByText('Mira'));
    expect(mockPush.mock.calls).toEqual([['/u/mira']]);
    expect(button(/Mira/)).toBeTruthy();
  });

  it.each([
    ['null', null, 'Nia', 'Nia'],
    ['absent', undefined, 'Nia', 'Nia'],
    ['whitespace-only', '   ', 'Nia', 'Nia'],
    ['whitespace-only, unnamed', '   ', null, 'Unknown'],
  ])('a %s handle is readable and inert beside valid rows', async (_kind, handle, name, shown) => {
    mockProfiles = [MIRA, row(3, handle, name), OREN];
    await render(<MutualConnectionsScreen />);
    await screen.findByText('@mira');
    await fireEvent.press(screen.getByText(shown));
    expect(mockPush).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Mira'));
    await fireEvent.press(screen.getByText('Oren'));
    expect(mockPush.mock.calls).toEqual([['/u/mira'], ['/u/oren']]);
    expect(button(new RegExp(shown))).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(screen.getAllByText(/^@/)).toHaveLength(2);
    // The projection's own three reads, and none per row.
    expect(mockFrom.mock.calls.flat()).toEqual(['user_follows', 'user_follows', 'profiles']);
  });

  it.each([['a', 'me.handle'], ['no', null]])('my own row with %s handle opens my Passport tab', async (_has, handle) => {
    mockProfiles = [{ ...row(5, handle, 'Myself'), id: ME }, OREN];
    await render(<MutualConnectionsScreen />);
    await screen.findByText('Myself');
    await fireEvent.press(screen.getByText('Myself'));
    await fireEvent.press(screen.getByText('Oren'));
    expect(mockPush.mock.calls).toEqual([['/(tabs)/passport'], ['/u/oren']]);
    expect(button(/Myself/)).toBeTruthy();
  });

  it('after a refresh each row opens the person now in it', async () => {
    mockProfiles = [MIRA, row(3, null, 'Nia'), OREN];
    await render(<MutualConnectionsScreen />);
    await screen.findByText('@mira');
    mockProfiles = [row(4, 'zed', 'Zed'), row(3, 'nia', 'Nia'), row(2, null, 'Oren')];
    await act(async () => { mockFocus(); });
    await screen.findByText('@zed');
    expect(screen.queryByText('Mira')).toBeNull();
    for (const name of ['Zed', 'Nia', 'Oren']) await fireEvent.press(screen.getByText(name));
    expect(mockPush.mock.calls).toEqual([['/u/zed'], ['/u/nia']]);
    expect(button(/Oren/)).toBeNull();
  });

  it('no mutuals still shows the empty state', async () => {
    mockProfiles = [];
    await render(<MutualConnectionsScreen />);
    await screen.findByText('No mutual connections');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});

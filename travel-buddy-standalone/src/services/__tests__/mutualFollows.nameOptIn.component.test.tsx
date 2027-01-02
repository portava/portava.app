/**
 * Mutual follows — a real name appears only when that person opted in.
 *
 * Both consumers are mounted over the REAL getMutualFollows and getMyFollowing.
 * The Supabase stand-in returns only the columns a query names, and the API
 * stand-in answers GET /api/me/following as routes/follows.ts does: `name` is
 * null unless show_real_name is on, or when that setting could not be read.
 *
 *   N1  Mutual Connections: opted in → name; not opted in → handle only;
 *   N2  the Circle card's avatars follow the same rule;
 *   N3  an unreadable setting, or no API answer, hides names and keeps the list;
 *   N4  a hidden name is never requested from the profiles table.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, screen, waitFor, act } from '@testing-library/react-native';

process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';

let mockFocused = true;
// NOTE: intentionally exhaustive — exercise the actual focus and blur cleanups.
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return {
    useFocusEffect: (cb: () => void) => { R.useEffect(() => mockFocused ? cb() : undefined, [cb, mockFocused]); },
    useLocalSearchParams: () => ({ userId: 'target' }),
    router: { back: jest.fn(), push: jest.fn() },
  };
});

type Row = Record<string, unknown>;
const mockTables: Record<string, Row[]> = {};
const mockQueries: { table: string; columns: string }[] = [];
// NOTE: intentionally exhaustive — a local stand-in for the table reads
// getMutualFollows makes; nothing reaches a network.
jest.mock('../../lib/supabase.ts', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: 'me' } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    from: (table: string) => {
      let rows = mockTables[table] ?? [];
      let columns: string[] = [];
      const q: Record<string, unknown> = {
        select: (c: string) => { mockQueries.push({ table, columns: c }); columns = c.split(',').map((x) => x.trim()); return q; },
        eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q; },
        in: (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return q; },
        order: () => q,
        limit: () => q,
        then: (done: (v: unknown) => unknown) => Promise.resolve({
          data: rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? null]))), error: null,
        }).then(done),
      };
      return q;
    },
  },
}));
// NOTE: intentionally exhaustive — the request only needs a token.
jest.mock('../apiToken.ts', () => ({ freshToken: async () => 'token' }));
// NOTE: intentionally exhaustive — only these two fields are read; the real
// context starts a Supabase session.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ isAuthed: true, userId: 'me' }) }));
// NOTE: intentionally exhaustive — AppHeader chrome is not under test.
jest.mock('../../components/ui/AppHeader', () => ({ AppHeader: () => null }));
// NOTE: intentionally exhaustive — the nav-bar collapse needs Reanimated internals.
jest.mock('../../hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => jest.fn(), NavBarFiller: () => null }));

import MutualConnectionsScreen from '../../../app/mutual-connections/[userId].tsx';
import { CircleSection } from '../../components/profile/CircleSection.tsx';

const PEOPLE = [
  { id: 'a', handle: 'open.one', name: 'Olive Open', display_name: 'Olive Open', avatar_url: null, verified: false, optedIn: true },
  { id: 'b', handle: 'quiet.one', name: 'Secret Name', display_name: 'Secret Display', avatar_url: null, verified: false, optedIn: false },
];
const HIDDEN = /Secret/;

/** GET /api/me/following, with the name rule applied server-side. */
const users = (settingReadable = true) => PEOPLE.map((p) => (
  { id: p.id, handle: p.handle, name: settingReadable && p.optedIn ? p.name : null, avatarUrl: null, since: '2026-01-01', isOfficial: false }));
const answer = (status: number, body: unknown) => async () => ({ ok: status < 400, status, json: async () => body });

const realFetch = globalThis.fetch;
const api = jest.fn();
beforeEach(() => {
  mockFocused = true;
  mockQueries.length = 0;
  mockTables.profiles = PEOPLE;
  mockTables.user_follows = PEOPLE.flatMap((p) => [
    { follower_id: 'me', following_id: p.id }, { follower_id: p.id, following_id: 'target' },
  ]);
  api.mockReset().mockImplementation(answer(200, { users: users() }));
  globalThis.fetch = api as unknown as typeof fetch;
});
afterAll(() => { globalThis.fetch = realFetch; });

const UNANSWERED: [string, () => Promise<unknown>][] = [
  ['the opt-in could not be read', answer(200, { users: users(false) })],
  ['the API refused', answer(500, { error: 'db_error' })],
  ['the API is unreachable', async () => { throw new Error('Network request failed'); }],
  ['the API answer is malformed', answer(200, { users: [null] })],
];

describe('mutual follows — the name opt-in', () => {
  it('N1: Mutual Connections names only the person who opted in', async () => {
    await render(<MutualConnectionsScreen />);
    await screen.findByText('@quiet.one');
    expect(screen.queryByText(HIDDEN)).toBeNull();
    expect(screen.queryByLabelText(HIDDEN)).toBeNull();
    expect(screen.getAllByText('@quiet.one')).toHaveLength(1);
    expect(screen.queryByText('quiet.one')).toBeNull(); // the handle is not a name
    expect(screen.getByText('Olive Open')).toBeTruthy();
  });

  it('N2: the Circle card names only the person who opted in', async () => {
    await render(<CircleSection targetUserId="target" />);
    await screen.findByText('2 people you both know');
    expect(screen.queryByLabelText(HIDDEN)).toBeNull();
    expect(screen.getByLabelText('@quiet.one, person')).toBeTruthy();
    expect(screen.getByLabelText('Olive Open, person')).toBeTruthy();
  });

  it.each(UNANSWERED)('N3: when %s, both show handles only', async (_why, reply) => {
    api.mockImplementation(reply);
    await render(<><MutualConnectionsScreen /><CircleSection targetUserId="target" /></>);
    await screen.findByText('@quiet.one');
    await screen.findByText('2 people you both know');
    for (const name of [HIDDEN, /Olive/]) {
      expect(screen.queryByText(name)).toBeNull();
      expect(screen.queryByLabelText(name)).toBeNull();
    }
    expect(screen.getByText('@open.one')).toBeTruthy();
  });

  it.each(['list', 'circle'])('retires old %s names on blur, then refuses a late opt-in after withdrawal', async surface => {
    const page = () => surface === 'list' ? <MutualConnectionsScreen /> : <CircleSection targetUserId="target" />;
    const label = () => screen.queryByLabelText(/Olive Open/);
    const visible = async () => {
      if (surface === 'list') await screen.findByText('@open.one');
      else await screen.findByText('2 people you both know');
    };
    const tree = await render(page());
    await visible();
    expect(label()).toBeTruthy();
    mockFocused = false;
    await tree.rerender(page());
    expect(label()).toBeNull();
    let finish!: () => void;
    const delayed = new Promise<void>(resolve => { finish = resolve; });
    api.mockImplementationOnce(async () => { await delayed; return answer(200, { users: users() })(); });
    mockFocused = true;
    await tree.rerender(page());
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    mockFocused = false;
    await tree.rerender(page());
    api.mockImplementation(answer(200, { users: users(false) }));
    mockFocused = true;
    await tree.rerender(page());
    await visible();
    expect(label()).toBeNull();
    await act(async () => { finish(); await delayed; });
    expect(label()).toBeNull();
    expect(screen.queryByText('Olive Open')).toBeNull();
    expect(api).toHaveBeenCalledTimes(3);
  });

  it('N4: no name column is read directly, and the API is asked once, not per row', async () => {
    await render(<MutualConnectionsScreen />);
    await screen.findByText('@quiet.one');
    const columns = mockQueries.filter((q) => q.table === 'profiles').flatMap((q) => q.columns.split(',').map((c) => c.trim()));
    expect(columns).toContain('handle');
    expect(columns.filter((c) => /name/.test(c) || c === '*')).toEqual([]);
    expect(api.mock.calls.map(([url]) => url)).toEqual(['http://api.test/api/me/following']);
  });
});

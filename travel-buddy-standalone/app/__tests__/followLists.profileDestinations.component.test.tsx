/**
 * Followers and Following — what pressing a row opens.
 *
 *   D1  a row with a handle opens /u/<handle> once and is a button;
 *   D2  a null, absent or blank handle leaves a readable row that is not a
 *       button and opens nothing, while its neighbours still open themselves;
 *   D3  the viewer's own row opens their Passport tab, with or without a handle;
 *   D4  after a refresh the row opens whoever is in it now;
 *   D5  a withheld name stays withheld.
 *
 * Every "opens nothing" press shares its test with a press that must navigate,
 * so a press the renderer dropped cannot pass as an inert row.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react-native';

const mockParams: { userId?: string; title?: string } = {};
const mockPush = jest.fn();
let mockFocus: () => void = () => {};
// NOTE: intentionally exhaustive — useFocusEffect runs the load on mount and
// keeps it so a test can refocus the list; router records pushes.
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return {
    useFocusEffect: (cb: () => void) => { mockFocus = cb; R.useEffect(cb, []); },
    useLocalSearchParams: () => mockParams,
    router: { back: jest.fn(), push: (...a: unknown[]) => mockPush(...a) },
  };
});

const mockRead = {
  getMyFollowers: jest.fn(), getUserFollowers: jest.fn(),
  getMyFollowing: jest.fn(), getUserFollowing: jest.fn(),
};
// NOTE: intentionally exhaustive — the four reads these screens make; the real
// module does an authed fetch.
jest.mock('../../src/services/follows', () => ({
  getMyFollowers: (...a: unknown[]) => mockRead.getMyFollowers(...a),
  getUserFollowers: (...a: unknown[]) => mockRead.getUserFollowers(...a),
  getMyFollowing: (...a: unknown[]) => mockRead.getMyFollowing(...a),
  getUserFollowing: (...a: unknown[]) => mockRead.getUserFollowing(...a),
}));

const ME = '00000000-0000-4000-8000-0000000000aa';
// NOTE: intentionally exhaustive — only the signed-in id is read; the real
// context starts a Supabase session.
jest.mock('../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: '00000000-0000-4000-8000-0000000000aa' }),
}));

// NOTE: intentionally exhaustive — AppHeader chrome is not under test.
jest.mock('../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
// NOTE: intentionally exhaustive — OfficialBadge renders an SVG asset.
jest.mock('../../src/components/OfficialBadge', () => ({ OfficialBadge: () => null }));
// NOTE: intentionally exhaustive — the nav-bar collapse needs Reanimated internals.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => jest.fn(),
  NavBarFiller: () => null,
}));

import FollowersScreen from '../followers';
import FollowingScreen from '../following';

const OWNER = '00000000-0000-4000-8000-0000000000bb';
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const since = '2026-01-01T00:00:00Z';
const MIRA = { id: id(1), handle: 'mira', name: 'Mira', avatarUrl: null, since, isOfficial: false };
const OREN = { id: id(2), handle: 'oren', name: 'Oren', avatarUrl: null, since, isOfficial: false };
const ok = (...data: object[]) => ({ ok: true, data });

const LISTS = [
  ['own Followers', FollowersScreen, 'getMyFollowers', undefined],
  ["someone else's Followers", FollowersScreen, 'getUserFollowers', OWNER],
  ['own Following', FollowingScreen, 'getMyFollowing', undefined],
  ["someone else's Following", FollowingScreen, 'getUserFollowing', OWNER],
] as const;

beforeEach(() => {
  mockPush.mockReset();
  for (const read of Object.values(mockRead)) read.mockReset();
  delete mockParams.userId;
});

const button = (name: RegExp) => screen.queryByRole('button', { name });

describe.each(LISTS)('%s — profile destinations', (_label, Screen, readName, userId) => {
  const read = mockRead[readName];
  beforeEach(() => { if (userId) mockParams.userId = userId; });

  it('D1: a named row opens that profile once', async () => {
    read.mockResolvedValue(ok(MIRA, OREN));
    await render(<Screen />);
    await screen.findByText('@mira');
    await fireEvent.press(screen.getByText('Mira'));
    expect(mockPush.mock.calls).toEqual([['/u/mira']]);
    expect(button(/Mira/)).toBeTruthy();
  });

  it.each([
    ['null', { id: id(3), handle: null, name: 'Nia' }, 'Nia'],
    ['absent', { id: id(3), name: 'Nia' }, 'Nia'],
    ['whitespace-only', { id: id(3), handle: '   ', name: 'Nia' }, 'Nia'],
    ['whitespace-only, name withheld', { id: id(3), handle: '   ', name: null }, 'Unknown'],
    // rowToUser() when the profile embed is empty: JSON drops both keys.
    ['absent, with no id either', { name: null }, 'Unknown'],
  ])('D2: a %s handle is readable and inert beside valid rows', async (_kind, partial, shown) => {
    read.mockResolvedValue(ok(MIRA, { avatarUrl: null, since, isOfficial: false, ...partial }, OREN));
    await render(<Screen />);
    await screen.findByText('@mira');
    await fireEvent.press(screen.getByText(shown));
    expect(mockPush).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Mira'));
    await fireEvent.press(screen.getByText('Oren'));
    expect(mockPush.mock.calls).toEqual([['/u/mira'], ['/u/oren']]);
    expect(button(new RegExp(shown))).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(screen.getAllByText(/^@/)).toHaveLength(2);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each([['a', 'me.handle'], ['no', null]])('D3: my own row with %s handle opens my Passport tab', async (_has, handle) => {
    read.mockResolvedValue(ok({ ...MIRA, id: ME, handle, name: 'Myself' }, OREN));
    await render(<Screen />);
    await screen.findByText('Myself');
    await fireEvent.press(screen.getByText('Myself'));
    await fireEvent.press(screen.getByText('Oren'));
    expect(mockPush.mock.calls).toEqual([['/(tabs)/passport'], ['/u/oren']]);
    expect(button(/Myself/)).toBeTruthy();
  });

  it('D4: after a refresh each row opens the person now in it', async () => {
    const nia = { ...MIRA, id: id(3), handle: null, name: 'Nia' };
    read.mockResolvedValueOnce(ok(MIRA, nia, OREN))
      // Nia gained a handle, Oren lost theirs, and someone new took the first row.
      .mockResolvedValueOnce(ok({ ...MIRA, id: id(4), handle: 'zed', name: 'Zed' }, { ...nia, handle: 'nia' }, { ...OREN, handle: null }));
    await render(<Screen />);
    await screen.findByText('@mira');
    await act(async () => { mockFocus(); });
    await screen.findByText('@zed');
    expect(screen.queryByText('Mira')).toBeNull();
    for (const name of ['Zed', 'Nia', 'Oren']) await fireEvent.press(screen.getByText(name));
    expect(mockPush.mock.calls).toEqual([['/u/zed'], ['/u/nia']]);
    expect(button(/Oren/)).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('D5: a withheld name shows the handle only', async () => {
    read.mockResolvedValue(ok({ ...MIRA, name: null }));
    await render(<Screen />);
    await screen.findByText('@mira');
    expect(screen.getAllByText('@mira')).toHaveLength(1);
    expect(screen.queryByText('mira')).toBeNull(); // the handle is not a name
    await fireEvent.press(screen.getByText('@mira'));
    expect(mockPush.mock.calls).toEqual([['/u/mira']]);
  });
});

/**
 * People who do not show their real name (the default) on the lists of people.
 *
 * The server sends name null and a handle. Such a person is "@handle" once, in
 * the row, in what is spoken, in the letter of the avatar and in the question
 * before something is done to them. The rows showed "lab_ana" as if it were a
 * name with "@lab_ana" again underneath.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — useFocusEffect runs the load once on mount; router is a stub.
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return {
    useFocusEffect: (cb: () => void) => { R.useEffect(cb, []); },
    useLocalSearchParams: () => ({ userId: 'u-viewed' }),
    usePathname: () => '/',
    router: { back: jest.fn(), push: jest.fn() },
  };
});

const mockPeople = jest.fn();
const mockList = async () => ({ ok: true, data: mockPeople(), closeFriends: mockPeople() });
// NOTE: intentionally exhaustive — the reads these screens make; the real modules do an authed fetch.
jest.mock('../../src/services/follows', () => ({
  getMyFollowRequests: () => mockList(), respondToFollowRequest: jest.fn(),
  getMyFollowers: () => mockList(), getUserFollowers: () => mockList(),
  getMyFollowing: () => mockList(), getUserFollowing: () => mockList(),
  getMutualFollows: async () => mockPeople(),
  getSuggestedTravelers: () => mockList(), searchUsers: () => mockList(),
  clearSuggestionsSeen: jest.fn(), followUser: jest.fn(), unfollowUser: jest.fn(),
}));
// NOTE: intentionally exhaustive — see above.
jest.mock('../../src/services/blocks', () => ({ getBlockList: () => mockList(), unblockUser: jest.fn() }));
// NOTE: intentionally exhaustive — see above.
jest.mock('../../src/services/mutes', () => ({ getMuteList: () => mockList(), unmuteUser: jest.fn() }));
// NOTE: intentionally exhaustive — see above.
jest.mock('../../src/services/restrict', () => ({ getRestrictList: () => mockList(), unrestrictUser: jest.fn() }));
// NOTE: intentionally exhaustive — see above.
jest.mock('../../src/services/stories', () => ({
  getCloseFriends: () => mockList(), addCloseFriend: jest.fn(), removeCloseFriend: jest.fn(),
}));
// NOTE: intentionally exhaustive — only the signed-in id is read.
jest.mock('../../src/context/SessionContext', () => ({ useSession: () => ({ userId: 'u-me' }) }));
// NOTE: intentionally exhaustive — the block list without the network load.
jest.mock('../../src/context/BlockedIdsContext', () => ({ useBlockedIds: () => ({ removeBlock: jest.fn() }) }));
// NOTE: intentionally exhaustive — one account, one focus.
jest.mock('../../src/hooks/usePrivateSurfaceKey', () => {
  const R = jest.requireActual('react');
  return { usePrivateSurfaceKey: () => 'u-me', usePrivateFocusEffect: (cb: () => void) => { R.useEffect(cb, []); } };
});
// NOTE: intentionally exhaustive — AppHeader chrome is not under test.
jest.mock('../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
// NOTE: intentionally exhaustive — the nav-bar collapse needs Reanimated internals.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => jest.fn(), NavBarFiller: () => null }));
// NOTE: intentionally exhaustive — the filler reads the same insets.
jest.mock('../../src/hooks/useBottomInset', () => ({ PlainBottomFiller: () => null }));
// NOTE: intentionally exhaustive — the shimmer needs Reanimated internals.
jest.mock('../../src/components/loading/ProfileSkeleton', () => ({ ProfileSkeleton: () => null }));
// NOTE: keyboard handling is native; the content is what counts here.
jest.mock('../../src/components/ui/KeyboardSafeView', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { KeyboardSafeScrollView: ({ children }: { children: React.ReactNode }) => R.createElement(View, null, children) };
});
// NOTE: intentionally exhaustive — native insets.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

import BlockedUsers from '../blocked-users';
import CloseFriends from '../close-friends';
import Discover from '../discover';
import FollowRequests from '../follow-requests';
import Followers from '../followers';
import Following from '../following';
import MutedUsers from '../muted-users';
import MutualConnections from '../mutual-connections/[userId]';
import RestrictedUsers from '../restricted-users';
import { CloseFriendsSheet } from '../../src/components/CloseFriendsSheet.tsx';
import { SocialSafetyControlsScreen } from '../../src/components/interaction/SocialSafetyControlsScreen.tsx';

const Sheet = () => <CloseFriendsSheet visible onClose={() => {}} />;
/** One person in the shape of every list. */
const person = (name: string | null, handle: string | null) => [{
  id: 'u-1', userId: 'u-1', requestId: 'r-1', requesterId: 'u-1',
  name, displayName: name, handle, username: handle, avatarUrl: null, since: '2026-01-01T00:00:00Z',
}];

const SCREENS: Array<[string, React.ComponentType<any>, string]> = [
  ['blocked accounts', BlockedUsers, 'Unknown'],
  ['muted accounts', MutedUsers, 'Unknown'],
  ['restricted accounts', RestrictedUsers, 'Unknown'],
  ['safety and privacy', SocialSafetyControlsScreen, 'Unknown'],
  ['follow requests', FollowRequests, 'Unknown'],
  ['followers', Followers, 'Unknown'],
  ['following', Following, 'Unknown'],
  ['mutual connections', MutualConnections, 'Unknown'],
  ['find travelers', Discover, 'Traveler'],
  ['close friends', CloseFriends, 'Traveler'],
  ['the close friends sheet', Sheet, 'Traveler'],
];

let alertSpy: jest.SpyInstance;
beforeEach(() => { alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(() => alertSpy.mockRestore());

describe('a person without a shown name', () => {
  it.each(SCREENS)('%s: is the @handle, once', async (_n, Screen) => {
    mockPeople.mockReturnValue(person(null, 'lab_ana'));
    await render(<Screen />);
    expect(await screen.findAllByText('@lab_ana')).toHaveLength(1);
    expect(screen.queryByText('lab_ana')).toBeNull();
    expect(screen.queryByText('@')).toBeNull(); // the letter of an empty avatar
  });

  it.each(SCREENS)('%s: a shown name keeps the handle beside it', async (_n, Screen) => {
    mockPeople.mockReturnValue(person('Ana Reyes', 'lab_ana'));
    await render(<Screen />);
    expect(await screen.findByText('Ana Reyes')).toBeTruthy();
    expect(screen.getAllByText('@lab_ana')).toHaveLength(1);
  });

  it.each(SCREENS)('%s: without either it says what it said before', async (_n, Screen, nobody) => {
    mockPeople.mockReturnValue(person(null, null));
    await render(<Screen />);
    expect(await screen.findByText(nobody)).toBeTruthy();
    expect(screen.queryByText(/@/)).toBeNull();
  });
});

describe('what is asked and spoken uses the same words', () => {
  beforeEach(() => mockPeople.mockReturnValue(person(null, 'lab_ana')));

  it.each<[string, React.ComponentType<any>, string]>([
    ['blocked accounts', BlockedUsers, 'Unblock @lab_ana'],
    ['muted accounts', MutedUsers, 'Unmute @lab_ana'],
    ['close friends', CloseFriends, 'Remove @lab_ana'],
    ['the close friends sheet', Sheet, 'Remove @lab_ana'],
  ])('%s: the question before the change', async (_n, Screen, label) => {
    await render(<Screen />);
    const press = await screen.findByLabelText(label);
    await act(async () => { fireEvent.press(press); });
    expect(alertSpy.mock.calls[0][1]).toMatch(/(^|\s)@lab_ana/);
  });

  it('follow requests: the two buttons', async () => {
    await render(<FollowRequests />);
    expect(await screen.findByLabelText('Accept follow request from @lab_ana')).toBeTruthy();
    expect(screen.getByLabelText('Decline follow request from @lab_ana')).toBeTruthy();
  });

  it('find travelers: the card', async () => {
    await render(<Discover />);
    expect(await screen.findByLabelText('@lab_ana')).toBeTruthy();
  });
});

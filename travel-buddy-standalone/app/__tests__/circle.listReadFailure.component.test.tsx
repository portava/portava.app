/**
 * Circle — a failed Following / Followers read says so, with a retry, instead
 * of "No one in your circle yet" / "No followers yet".
 *
 *   C1  a failed Following read shows the error, and Try again reloads both lists;
 *   C2  a failed Followers read shows on the Followers tab only;
 *   C3  a real empty circle still shows the empty state;
 *   C4  an age limit that could not be read is not offered as "off": nothing can be saved over it.
 *   C5  somebody who does not show a real name is "@handle" once; a shown name keeps the handle beneath it.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
// NOTE: intentionally exhaustive — use the real observer with a synthetic signed-in owner.
jest.mock('../../src/lib/supabase.ts', () => require('../../src/services/__tests__/observedAuthStub.ts'));
import { setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../src/services/__tests__/observedOwnerSessionFixture.ts';
beforeEach(() => {
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 'picker');
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});
import { act, render, screen, fireEvent } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — no trip param; router is a stub.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({}),
}));

const mockFollowing = jest.fn();
const mockFollowers = jest.fn();
// NOTE: intentionally exhaustive — the two reads the Circle screen makes.
jest.mock('../../src/services/follows', () => ({
  getMyFollowing: (...a: unknown[]) => mockFollowing(...a),
  getMyFollowers: (...a: unknown[]) => mockFollowers(...a),
}));
// NOTE: intentionally exhaustive — invites, trips and chat are not opened here.
jest.mock('../../src/services/friends', () => ({ sendTripInvite: jest.fn() }));
// NOTE: intentionally exhaustive — no trip param, so getTrip is never called.
jest.mock('../../src/services/trips', () => ({ getTrip: jest.fn() }));
// NOTE: intentionally exhaustive — Circle Chat is not opened here.
jest.mock('../../src/services/messaging', () => ({ openCircleChat: jest.fn() }));
// NOTE: intentionally exhaustive — the age limit is read and written, nothing else.
jest.mock('../../src/services/circleAgeSettings', () => ({
  getMyCircleAgeSettings: jest.fn(() => Promise.resolve({ ok: true, data: null })),
  updateCircleAgeSettings: jest.fn(),
}));
// NOTE: intentionally exhaustive — no availability in these cases.
jest.mock('../../src/services/availability', () => ({
  getCircleAvailability: jest.fn(() => Promise.resolve({ ok: true, data: { members: [] } })),
}));
// NOTE: intentionally exhaustive — signed in, configured.
jest.mock('../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: 'me', isAuthed: true, configured: true }),
}));
// NOTE: intentionally exhaustive — no one is blocked.
jest.mock('../../src/context/BlockedIdsContext', () => ({ useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set(), isBlocked: () => false }) }));
// NOTE: intentional stub — header chrome is not under test.
jest.mock('../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stub — availability UI is not under test.
jest.mock('../../src/components/AvailabilityGrid', () => ({ AvailabilityGrid: () => null }));
// NOTE: intentional stub — availability UI is not under test.
jest.mock('../../src/components/BestDaysBanner', () => ({ BestDaysBanner: () => null }));
// NOTE: intentional stub — the meetup sheet stays closed.
jest.mock('../../src/components/MeetupCreationSheet', () => ({ MeetupCreationSheet: () => null }));
// NOTE: intentional stub — highlight rings read the API.
jest.mock('../../src/components/HighlightRing', () => ({ HighlightRing: () => null }));
// NOTE: intentional stub — the highlight viewer stays closed.
jest.mock('../../src/components/HighlightViewer', () => ({ HighlightViewer: () => null }));
// NOTE: intentionally exhaustive — no highlight rings.
jest.mock('../../src/hooks/useHighlightRingState', () => ({ useHighlightRingState: () => ({ rings: {}, seen: new Set(), markSeen: jest.fn() }) }));
// NOTE: intentional stub — the row's interactive name/avatar/menu are not under test.
jest.mock('../../src/components/interaction/UserAvatarButton', () => ({ UserAvatarButton: () => null }));
// NOTE: intentional stub — the row's interactive name/avatar/menu are not under test.
jest.mock('../../src/components/interaction/UserNameButton', () => {
  const { Text } = jest.requireActual('react-native');
  return { UserNameButton: ({ displayName, handle }: { displayName?: string; handle?: string }) => <Text>{displayName ?? handle}</Text> };
});
// NOTE: intentional stub — the row's interactive name/avatar/menu are not under test.
jest.mock('../../src/components/interaction/UserOverflowMenu', () => ({ UserOverflowMenu: () => null }));
// NOTE: intentionally exhaustive — the nav-bar collapse needs Reanimated internals.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => jest.fn(), NavBarFiller: () => null }));
// NOTE: intentionally exhaustive — a fixed inset.
jest.mock('../../src/hooks/useBottomInset', () => ({ usePlainBottomInset: () => 0 }));
// NOTE: intentional stub — the members panel reads the API.
jest.mock('../../src/components/circle/MyCircleMembersPanel', () => ({ MyCircleMembersPanel: () => null }));
// NOTE: intentional stub — the joined circles are read from the API (circle.joinedCircleChat has them).
jest.mock('../../src/components/circle/JoinedCirclesPanel', () => ({ JoinedCirclesPanel: () => null }));

import CircleScreen from '../circle';
import { getMyCircleAgeSettings, updateCircleAgeSettings } from '../../src/services/circleAgeSettings';

const FAILED = { ok: false, data: null, errorKind: 'db_error' };
const EMPTY = { ok: true, data: [] };

beforeEach(() => { mockFollowing.mockReset(); mockFollowers.mockReset(); });

describe('Circle — a failed list read is not an empty circle', () => {
  it('C1: a failed Following read is said, and Try again reloads', async () => {
    mockFollowing.mockResolvedValueOnce(FAILED).mockResolvedValueOnce(EMPTY);
    mockFollowers.mockResolvedValue(EMPTY);
    await render(<CircleScreen />);
    await screen.findByText('Your circle could not be loaded');
    expect(screen.queryByText('No one in your circle yet')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Try loading your circle again'));
    await screen.findByText('No one in your circle yet');
    expect(mockFollowing).toHaveBeenCalledTimes(2);
  });

  it('C2: a failed Followers read shows on the Followers tab only', async () => {
    mockFollowing.mockResolvedValue(EMPTY);
    mockFollowers.mockResolvedValue(FAILED);
    await render(<CircleScreen />);
    await screen.findByText('No one in your circle yet');
    expect(screen.queryByTestId('circle-list-error')).toBeNull();

    await fireEvent.press(screen.getByText('Followers'));
    await screen.findByText('Your followers could not be loaded');
    expect(screen.queryByText('No followers yet')).toBeNull();
  });

  it('C3: a real empty circle still shows the empty state', async () => {
    mockFollowing.mockResolvedValue(EMPTY);
    mockFollowers.mockResolvedValue(EMPTY);
    await render(<CircleScreen />);
    await screen.findByText('No one in your circle yet');
    expect(screen.queryByTestId('circle-list-error')).toBeNull();
  });

  it('C4: an age limit that could not be read cannot be saved over; read again, it is shown and saved', async () => {
    mockFollowing.mockResolvedValue(EMPTY);
    mockFollowers.mockResolvedValue(EMPTY);
    const stored = { ageLimitEnabled: true, minAge: 21, maxAge: null, label: 'Ages 21+', updatedAt: null };
    let fail!: () => void;
    const read = jest.mocked(getMyCircleAgeSettings)
      .mockReturnValueOnce(new Promise((resolve) => { fail = () => resolve({ ok: false, data: null, message: 'Network error' }); }))
      .mockResolvedValueOnce({ ok: true, data: stored });
    const save = jest.mocked(updateCircleAgeSettings).mockResolvedValue({ ok: true, data: stored });
    await render(<CircleScreen />);
    await fireEvent.press(await screen.findByText('Circle Age Limit'));
    expect(screen.getByLabelText('Loading your age limit')).toBeTruthy();
    expect(screen.queryByText('Save')).toBeNull();
    await act(async () => { fail(); });
    expect(await screen.findByText(/^Your age limit could not be loaded\./)).toBeTruthy();
    expect(screen.queryByText('Save')).toBeNull();
    expect(screen.queryByText('Enable age restriction')).toBeNull();

    const before = read.mock.calls.length;
    await fireEvent.press(screen.getByText('Try again'));
    expect(read).toHaveBeenCalledTimes(before + 1);
    expect((await screen.findByPlaceholderText('e.g. 18')).props.value).toBe('21');
    expect(save).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Save'));
    expect(save.mock.calls).toEqual([[{ ageLimitEnabled: true, minAge: 21, maxAge: null }]]);
  });

  it('C5: a person without a shown name is the @handle, once', async () => {
    mockFollowing.mockResolvedValue({ ok: true, data: [
      { id: 'u-1', name: null, handle: 'lab_ana', avatarUrl: null }, { id: 'u-2', name: 'Ben Ode', handle: 'ben', avatarUrl: null },
    ] });
    mockFollowers.mockResolvedValue(EMPTY);
    await render(<CircleScreen />);
    expect(await screen.findAllByText('@lab_ana')).toHaveLength(1);
    expect(screen.queryByText('lab_ana')).toBeNull();
    expect(screen.getByText('Ben Ode')).toBeTruthy();
    expect(screen.getByText('@ben')).toBeTruthy();
  });
});

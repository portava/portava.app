/**
 * Circle — a member of somebody else's circle can open its chat again (CB112). Leaving that chat is undone only by
 * opening it with the OWNER's id, and the screen only ever used the viewer's own.
 *
 *   J1  a tap opens the owner's circle, and showing the screen opens none;
 *   J2  the viewer's own button still opens their own;
 *   J3  a refusal is said, and the button can be used again;
 *   J4  a failed list says so with a retry; without joined circles nothing is shown;
 *   J5  more than one page.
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
import { render, screen, fireEvent } from '@testing-library/react-native';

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
const mockOpenChat = jest.fn();
// NOTE: intentionally exhaustive — the one call of this screen that opens a circle chat.
jest.mock('../../src/services/messaging', () => ({ openCircleChat: (...a: unknown[]) => mockOpenChat(...a) }));
const mockPage = jest.fn();
// NOTE: intentionally exhaustive — the one read of the joined-circles panel.
jest.mock('../../src/services/profileTabs', () => ({ getProfileTabPage: (...a: unknown[]) => mockPage(...a) }));
// NOTE: intentionally exhaustive — age settings are read and left closed.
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
// NOTE: intentionally exhaustive — one person is blocked.
jest.mock('../../src/context/BlockedIdsContext', () => ({ useBlockedIds: () => ({ blockedIds: new Set(['blocked']), blockerIds: new Set(), isBlocked: () => false }) }));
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
  return { UserNameButton: ({ name, handle }: { name?: string; handle?: string }) => <Text>{name ?? handle}</Text> };
});
// NOTE: intentional stub — the row's interactive name/avatar/menu are not under test.
jest.mock('../../src/components/interaction/UserOverflowMenu', () => ({ UserOverflowMenu: () => null }));
// NOTE: intentionally exhaustive — the nav-bar collapse needs Reanimated internals.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => jest.fn(), NavBarFiller: () => null }));
// NOTE: intentionally exhaustive — a fixed inset.
jest.mock('../../src/hooks/useBottomInset', () => ({ usePlainBottomInset: () => 0 }));
// NOTE: intentional stub — the members panel reads the API.
jest.mock('../../src/components/circle/MyCircleMembersPanel', () => ({ MyCircleMembersPanel: () => null }));

import { Alert } from 'react-native';
import { router } from 'expo-router';
import CircleScreen from '../circle';

const circle = (circleOwnerId: string, ownerDisplayName: string) => ({ circleOwnerId, ownerDisplayName, ownerHandle: circleOwnerId, ownerAvatarUrl: null, joinedAt: '2026-12-01T00:00:00Z' });
const page = (items: unknown[], nextCursor: string | null = null) => ({ status: 'ok', items, nextCursor });
const push = router.push as jest.Mock;
let alert: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mockPage.mockReset(); mockOpenChat.mockReset();
  mockFollowing.mockResolvedValue({ ok: true, data: [] });
  mockFollowers.mockResolvedValue({ ok: true, data: [] });
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => alert.mockRestore());

describe('Circle — the chat of a circle the viewer belongs to', () => {
  it('J1: a tap opens that owner\'s circle; showing the screen opens no chat', async () => {
    mockPage.mockResolvedValue(page([circle('mai', 'Mai'), circle('blocked', 'Nope')]));
    mockOpenChat.mockResolvedValue({ ok: true, data: { threadId: 't-mai', title: "Mai's Circle" } });
    await render(<CircleScreen />);
    const open = await screen.findByLabelText("Open the chat of Mai's circle");
    expect(mockPage.mock.calls).toEqual([['circles', 'me', null]]);
    expect(mockOpenChat).not.toHaveBeenCalled();
    expect(screen.queryByText("Nope's circle")).toBeNull();

    await fireEvent.press(open);
    expect(mockOpenChat.mock.calls).toEqual([['mai']]);
    expect(push).toHaveBeenCalledTimes(1);
    const url = new URL(push.mock.calls[0][0], 'http://app');
    expect([url.pathname, ...['threadType', 'contextId'].map((k) => url.searchParams.get(k))]).toEqual(['/messages/t-mai', 'circle', 'mai']);
  });

  it('J2: the viewer\'s own button still opens their own circle', async () => {
    mockPage.mockResolvedValue(page([circle('mai', 'Mai')]));
    mockOpenChat.mockResolvedValue({ ok: true, data: { threadId: 't-me', title: null } });
    await render(<CircleScreen />);
    await screen.findByText("Mai's circle");
    await fireEvent.press(screen.getByText('Circle Group Chat'));
    expect(mockOpenChat.mock.calls).toEqual([['me']]);
    expect(new URL(push.mock.calls[0][0], 'http://app').searchParams.get('contextId')).toBe('me');
  });

  it('J3: a refusal is said, no chat opens, and the button can be used again', async () => {
    mockPage.mockResolvedValue(page([circle('mai', 'Mai')]));
    mockOpenChat.mockResolvedValue({ ok: false, data: null, errorKind: 'db_error' });
    await render(<CircleScreen />);
    const open = await screen.findByLabelText("Open the chat of Mai's circle");
    await fireEvent.press(open);
    expect(alert).toHaveBeenCalledWith('Chat unavailable', 'Could not open this circle chat.');
    expect(push).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText("Open the chat of Mai's circle"));
    expect(mockOpenChat).toHaveBeenCalledTimes(2);
  });

  it('J4: a failed list says so with a retry; without joined circles nothing is shown', async () => {
    mockPage.mockResolvedValueOnce({ status: 'error', message: 'down' }).mockResolvedValueOnce(page([]));
    await render(<CircleScreen />);
    await screen.findByText("Couldn't load the circles you belong to.");
    await fireEvent.press(screen.getByTestId('joined-circles-retry'));
    expect(mockPage).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('joined-circles')).toBeNull();
  });

  it('J5: a second page is added to the first', async () => {
    mockPage.mockResolvedValueOnce(page([circle('mai', 'Mai')], 'c1')).mockResolvedValueOnce(page([circle('lan', 'Lan')]));
    await render(<CircleScreen />);
    await fireEvent.press(await screen.findByTestId('joined-circles-more'));
    expect(mockPage).toHaveBeenLastCalledWith('circles', 'me', 'c1');
    expect([screen.queryByText("Mai's circle"), screen.queryByText("Lan's circle")].every(Boolean)).toBe(true);
    expect(screen.queryByTestId('joined-circles-more')).toBeNull();
  });
});

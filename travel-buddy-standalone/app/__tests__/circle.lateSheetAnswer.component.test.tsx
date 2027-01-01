/** Circle: the late answer of a meetup sheet that was closed does not close the one that is open now. */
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
import { cleanup, fireEvent, render, screen } from '@testing-library/react-native';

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
// NOTE: the real module imports the Supabase client; these are all that the screen and the sheet use of it.
jest.mock('../../src/services/meetups', () => ({
  NO_ANSWER: 'no_answer', createMeetup: jest.fn(), addTimeOption: jest.fn(), getMyMeetups: jest.fn(async () => ({ ok: true, data: { meetups: [] } })),
  getFrequentInvitees: jest.fn(async () => ({ ok: true, data: { invitees: [] } })),
}));
// NOTE: the real module imports the Supabase client; these are all that the screen and the sheet use of it.
jest.mock('../../src/services/friends', () => {
  const nobody = jest.fn(async () => ({ ok: true, data: { friends: [], groupMembers: [] } }));
  return { getMyFriends: nobody, getTripInvitableUsers: nobody, getCircleInvitableUsers: nobody, sendTripInvite: jest.fn() };
});
// NOTE: exhaustive; the picker opens its own native sheet and is not part of creating.
jest.mock('../../src/components/selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));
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
// NOTE: intentionally exhaustive — one member, so that the days are shown.
jest.mock('../../src/services/availability', () => ({
  getCircleAvailability: jest.fn(() => Promise.resolve({ ok: true, data: { members: [{ userId: 'bea', weeklyDays: {}, quickStatus: null }] } })),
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
// NOTE: two presses stand in for "Plan meetup this day" on two days.
jest.mock('../../src/components/AvailabilityGrid', () => ({ AvailabilityGrid: ({ onPlanMeetup }: { onPlanMeetup: (day: string) => void }) => {
  const { Text } = jest.requireActual('react-native');
  return ['first', 'second'].map((day) => <Text key={day} onPress={() => onPlanMeetup(day)}>{`plan ${day}`}</Text>);
} }));
// NOTE: intentional stub — availability UI is not under test.
jest.mock('../../src/components/BestDaysBanner', () => ({ BestDaysBanner: () => null }));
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
import CircleScreen from '../circle';
import { lateAnswerLeavesTheOpenSheet } from '../../src/components/__tests__/lateMeetupAnswer.ts';

afterEach(cleanup);

it('the second sheet keeps its words', async () => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  for (const read of [mockFollowing, mockFollowers]) read.mockResolvedValue({ ok: true, data: [] });
  mockPage.mockResolvedValue({ status: 'ok', items: [], nextCursor: null });
  await render(<CircleScreen />);
  await fireEvent.press(await screen.findByText('Circle Availability'));
  await lateAnswerLeavesTheOpenSheet((day) => fireEvent.press(screen.getByText(`plan ${day}`)));
});

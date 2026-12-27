/**
 * A conversation row is one stop for VoiceOver, so the ring inside it cannot be
 * reached on its own. The row offers the highlights as an action of its own.
 *
 * The row itself is the real one here (verifyA11yTelegraphInbox stubs it).
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { TelegraphInboxScreen } from '../../../../components/TelegraphInboxScreen.tsx';

const mockPush = jest.fn();
let mockThreads: unknown[] = [];
let mockRing: { hasActive: boolean; allViewed: boolean; highlights: unknown[] } | null = null;
const mockRingAsked = jest.fn();

jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: (to: string) => mockPush(to), back: jest.fn() }, useFocusEffect: () => {} }));
// NOTE: intentionally exhaustive — the real hook runs reanimated at module scope.
jest.mock('../../../../hooks/useBottomInset', () => ({
  usePlainBottomInset: () => 0, PlainBottomFiller: () => null, BOTTOM_BREATHING_ROOM: 0, useStickyBarInset: () => ({ inset: 0, onBarLayout: () => {} }),
  useKeyboardVisible: () => false, useBottomInset: () => 0, useLayoverAwareBottomInset: () => 0,
}));
jest.mock('../../../../context/SessionContext', () => ({ ...jest.requireActual('../../../../context/SessionContext'), useSession: () => ({ configured: true, isAuthed: true, userId: 'me' }) }));
// NOTE: intentionally exhaustive — the three hooks are the data of the inbox, and the real ones reach the network.
jest.mock('../../../../hooks/useMessaging', () => ({
  useMyThreads: () => ({ data: mockThreads, loading: false, refreshing: false, error: null, reload: () => {}, refresh: () => {} }),
  useIncomingMessageRequests: () => ({ data: [], loading: false, reload: () => {}, accept: async () => {}, decline: async () => {} }),
  useUnreadCounts: () => ({ meetups: 0 }),
}));
jest.mock('../../../../context/BlockedIdsContext', () => ({ ...jest.requireActual('../../../../context/BlockedIdsContext'), useBlockedIds: () => ({ blockerIds: new Set() }) }));
jest.mock('../../../../services/blocks', () => ({ ...jest.requireActual('../../../../services/blocks'), getBlockList: async () => ({ ok: true, data: [] }) }));
jest.mock('../../../../hooks/useHighlightRingState', () => ({
  ...jest.requireActual('../../../../hooks/useHighlightRingState'), useHighlightRingState: (id: string | null) => { mockRingAsked(id); return id ? mockRing : null; },
}));
// NOTE: intentional stubs — the strip above the list and the viewer have suites of their own.
jest.mock('../../inbox/InboxFollowingHighlights.tsx', () => ({ InboxFollowingHighlights: () => null }));
jest.mock('../../../../components/HighlightViewer', () => ({
  HighlightViewer: ({ visible }: { visible: boolean }) => { const { Text } = require('react-native'); return visible ? <Text>viewer open</Text> : null; },
}));

const thread = (more: object) => ({
  id: 't1', threadType: 'direct', tripId: null, circleOwnerId: null, title: null, status: 'active', lastMessageAt: '2026-05-01T00:00:00Z', createdAt: '2026-04-01T00:00:00Z',
  mutedAt: null, archivedAt: null, otherMembers: [{ id: 'u2', handle: 'mira', name: 'Mira' }], unreadCount: 0,
  lastMessagePreview: { body: 'see you there', displayBody: 'see you there', senderId: 'u2', createdAt: '2026-05-01T00:00:00Z', msgType: 'text', subtype: null }, ...more,
});
async function row(text: string) {
  await render(<TelegraphInboxScreen />);
  await act(async () => {});
  let node = screen.getByText(text);
  while (!(node.props.accessible && node.props.accessibilityRole === 'button')) node = node.parent!;
  return node;
}

beforeEach(() => { mockPush.mockReset(); mockRingAsked.mockReset(); mockThreads = [thread({})]; mockRing = { hasActive: true, allViewed: false, highlights: [{ id: 'h' }] }; });

it('the highlights of the other person open from the row, and the chat still opens', async () => {
  const chat = await row('Mira');
  expect(chat.props.accessibilityActions).toEqual([{ name: 'highlights', label: 'Open new highlights' }]);
  expect(screen.queryByText('viewer open')).toBeNull();
  await fireEvent(chat, 'accessibilityAction', { nativeEvent: { actionName: 'highlights' } });
  expect(screen.getByText('viewer open')).toBeTruthy();
  expect(mockPush).not.toHaveBeenCalled();
  await fireEvent.press(chat);
  expect(mockPush).toHaveBeenCalledWith(expect.stringMatching(/^\/messages\/t1\?/));
});

it('highlights that were all seen are not called new', async () => {
  mockRing = { hasActive: true, allViewed: true, highlights: [{ id: 'h' }] };
  expect((await row('Mira')).props.accessibilityActions).toEqual([{ name: 'highlights', label: 'Open highlights' }]);
});

it('no such action without highlights, nor in the chat of a trip', async () => {
  mockRing = null;
  expect((await row('Mira')).props.accessibilityActions).toBeUndefined();
  screen.unmount();
  mockRing = { hasActive: true, allViewed: false, highlights: [{ id: 'h' }] };
  mockThreads = [thread({ threadType: 'trip', title: 'Lisbon' })];
  mockRingAsked.mockReset();
  expect((await row('Lisbon')).props.accessibilityActions).toBeUndefined();
  expect(mockRingAsked).not.toHaveBeenCalledWith('u2');
});

/**
 * The circle card inside the REAL thread screen. The whole card is one button without a label, so a screen reader reads
 * the texts in it. While the chat finds out whether this person is in the circle the card cannot be pressed, and a
 * spinner alone is not read out: the card has to say in words that it is still loading.
 */
import React from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react-native';
import TelegraphThread from '../../../app/messages/[id].tsx';
import { fetchConversationHeader } from '../../features/telegraph/sharedContext/api.ts';
import { checkCircleMembership } from '../../services/circle.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

const mockMessages: Record<string, unknown>[] = [];
const mockNoop = () => {};
const mockSession = { isAuthed: true, userId: 'viewer', sessionRevision: 1 };
const mockParams = { id: 'thread', threadType: 'trip', contextId: 'trip-1', title: 'Lisbon' };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentional SDK transport stub, as in MeetupCard.thread.component.test.tsx.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    getUser: async () => ({ data: { user: null } }),
    getSession: async () => ({ data: { session: null } }),
    listeners, onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
// NOTE: intentional provider stubs for the mounted route.
jest.mock('../../context/SessionContext', () => ({ useSession: () => mockSession }));
// NOTE: intentional provider stub; no call is made here.
jest.mock('../../context/CallContext', () => ({
  useCallState: () => ({ phase: 'idle' }), useCallActions: () => ({ startDirectCall: jest.fn() }),
}));
jest.mock('../../context/BlockedIdsContext', () => ({
  ...jest.requireActual('../../context/BlockedIdsContext'),
  useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set() }),
}));
jest.mock('../../services/circle.ts', () => ({ ...jest.requireActual('../../services/circle.ts'), checkCircleMembership: jest.fn() }));
jest.mock('../../features/telegraph/conversation/conversationProjection.ts', () => ({
  ...jest.requireActual('../../features/telegraph/conversation/conversationProjection.ts'),
  fetchConversationProjection: jest.fn(async () => null),
}));
jest.mock('../../features/telegraph/sharedContext/api.ts', () => ({
  ...jest.requireActual('../../features/telegraph/sharedContext/api.ts'), fetchConversationHeader: jest.fn(),
}));
jest.mock('../../hooks/useMessaging', () => ({
  ...jest.requireActual('../../hooks/useMessaging'),
  useThreadMessages: () => ({ messages: mockMessages, send: jest.fn(), translationRetryState: () => undefined, sending: false, reload: mockNoop, checkOlder: mockNoop, notifyTyping: mockNoop, typingUserIds: [] }),
  useLanguageSettings: () => ({}),
  useOutgoingRequestStatus: jest.fn(() => ({ pending: false })),
}));

const LOADING = 'Checking your circle…';
let answer: (member: boolean) => void = () => {};
/** The button that is the card. A disabled one is no "button" to getByRole, so it is found from its text. */
function card() {
  let n = screen.getByText(/^Circle( · .+)?$/).parent;
  while (n && n.props.accessibilityRole !== 'button') n = n.parent;
  return n!;
}

beforeEach(async () => {
  jest.useFakeTimers();
  setDiscoveryViewerFromSession('viewer');
  seedObservedOwnerSession('viewer', 'session');
  jest.mocked(checkCircleMembership).mockReset().mockReturnValue(new Promise(resolve => { answer = resolve; }));
  jest.mocked(fetchConversationHeader).mockReset().mockResolvedValue({ ok: true, data: { threadId: 'thread', threadType: 'trip', availabilityEnabled: false, participants: [] } } as never);
  mockMessages.splice(0, Infinity, { id: 'msg', senderId: 'other', threadId: 'thread', createdAt: '2026-01-05T15:00:00Z', msgType: 'circle_status_card', subtype: 'arrived', body: JSON.stringify({ subtype: 'arrived', cardSchemaVersion: 1 }) });
  await render(<TelegraphThread />);
  await act(async () => {});
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  jest.useRealTimers();
});

it('says in words that it is still loading, and has no label or state that would silence them', () => {
  expect(checkCircleMembership).toHaveBeenCalledWith('trip', 'trip-1');
  expect(within(card()).getByText('Shared a Circle update.')).toBeTruthy();
  expect(within(card()).queryByText('View Circle')).toBeNull();
  expect(within(card()).getByText(LOADING)).toBeTruthy();
  expect(card().props.accessibilityLabel).toBeUndefined();
  expect(card().props.accessibilityState?.busy).toBeFalsy(); // Android would say "busy" in place of the words
});

it.each([[true, 'View Circle', 'Arrived at the destination'], [false, 'Shared a Circle update.', 'Shared a Circle update.']])('takes the words back when the answer is %s', async (member, ...shown) => {
  await act(async () => { answer(member); });
  for (const text of shown) expect(within(card()).getByText(text)).toBeTruthy();
  expect(within(card()).queryByText(LOADING)).toBeNull();
});

/**
 * The recommendation card inside the REAL thread screen: with two of them in one
 * conversation, each action reaches the feedback call, share sheet, trip picker
 * or dismissal of the recommendation it was pressed on, and once per tap burst.
 * The card's own rules are in TelegraphRecommendationCard.actions.component.test.tsx.
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { Alert, Share } from 'react-native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import TelegraphThread from '../../../app/messages/[id].tsx';
import { sendFeedback } from '../../services/intelligence.ts';
import { saveMessage } from '../../services/messaging.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

const mockMessages: Record<string, unknown>[] = [];
const mockNoop = () => {};
const mockSession = { isAuthed: true, userId: 'viewer', sessionRevision: 1 };
const mockParams = { id: 'thread' };
const mockPicker = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentional SDK transport stub, as in threadEntry.component.test.tsx.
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
jest.mock('../../services/intelligence.ts', () => ({
  ...jest.requireActual('../../services/intelligence.ts'),
  sendFeedback: jest.fn(async () => ({ ok: true })),
}));
jest.mock('../../services/messaging.ts', () => ({
  ...jest.requireActual('../../services/messaging.ts'),
  saveMessage: jest.fn(async () => ({ ok: true, data: { ok: true, savedAt: '2026-01-05T15:00:00Z' } })),
}));
// The picker's own loading and saving are tested elsewhere; here, which place it is opened with.
jest.mock('../../components/discovery/TripWishlistPicker', () => ({
  ...jest.requireActual('../../components/discovery/TripWishlistPicker'),
  TripWishlistPicker: (props: { visible: boolean; place: unknown }) => { if (props.visible) mockPicker(props.place); return null; },
}));
jest.mock('../../features/telegraph/conversation/conversationProjection.ts', () => ({
  ...jest.requireActual('../../features/telegraph/conversation/conversationProjection.ts'),
  fetchConversationProjection: jest.fn(async () => null),
}));
jest.mock('../../features/telegraph/sharedContext/api.ts', () => ({
  ...jest.requireActual('../../features/telegraph/sharedContext/api.ts'),
  fetchConversationHeader: jest.fn(async () => ({ ok: false, error: 'offline' })),
}));
jest.mock('../../hooks/useMessaging', () => ({
  ...jest.requireActual('../../hooks/useMessaging'),
  useThreadMessages: () => ({ messages: mockMessages, send: jest.fn(), translationRetryState: () => undefined, sending: false, reload: mockNoop, checkOlder: mockNoop, notifyTyping: mockNoop, typingUserIds: [] }),
  useLanguageSettings: () => ({}),
  useOutgoingRequestStatus: jest.fn(() => ({ pending: false })),
}));

function message(id: string, rec: { id: string; title: string; category: string }) {
  return { id, senderId: 'other', threadId: 'thread', createdAt: '2026-01-05T15:00:00Z', msgType: 'ai_recommendation',
    body: JSON.stringify({ ...rec, reason: `Why ${rec.title}`, locationContext: '', estimatedTime: '', priceLevel: '$' }) };
}

let alertSpy: jest.SpyInstance;
let shareSpy: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockMessages.length = 0;
  mockMessages.push(
    message('msg-1', { id: 'rec-market', title: 'Night market', category: 'food' }),
    message('msg-2', { id: 'rec-beach', title: 'My Khe beach', category: 'beach' }),
  );
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  shareSpy = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
  setDiscoveryViewerFromSession('viewer');
  seedObservedOwnerSession('viewer', 'session');
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function thread() {
  const view = await render(<TelegraphThread />);
  await act(async () => {});
  return view;
}

it('W1 Save keeps the pressed recommendation among the saved messages, once for a double tap', async () => {
  const view = await thread();
  const save = view.getByRole('button', { name: 'Save My Khe beach' });
  expectSeparateAction(save);
  await fireEvent.press(save);
  await fireEvent.press(save);
  expect(jest.mocked(sendFeedback).mock.calls).toEqual([['rec-beach', 'beach', 'save']]);
  expect(jest.mocked(saveMessage).mock.calls).toEqual([['thread', 'msg-2']]);
  await act(async () => {});
  expect(alertSpy.mock.calls.map((call) => call.slice(0, 2))).toEqual([['Saved', 'Message saved to your collection.']]);
  alertSpy.mock.calls[0][2][1].onPress();
  expect(jest.requireMock('expo-router').router.push).toHaveBeenCalledWith('/messages/saved');
});

it('W1 a recommendation that could not be kept is not called saved', async () => {
  jest.mocked(saveMessage).mockResolvedValueOnce({ ok: false, message: 'Network request failed' } as never);
  const view = await thread();
  await fireEvent.press(view.getByRole('button', { name: 'Save My Khe beach' }));
  await act(async () => {});
  expect(alertSpy.mock.calls.map((call) => call[0])).toEqual(['There was a problem']);
});

it('W2 Not interested records and removes only the pressed recommendation', async () => {
  const view = await thread();
  const button = view.getByRole('button', { name: 'Not interested in Night market' });
  expectSeparateAction(button);
  await fireEvent.press(button);
  expect(jest.mocked(sendFeedback).mock.calls).toEqual([['rec-market', 'food', 'not_for_me']]);
  expect(view.queryByText('Night market')).toBeNull();
  expect(view.getByText('My Khe beach')).toBeTruthy();
});

it('W3 Share opens one sheet, for the pressed recommendation', async () => {
  const view = await thread();
  const titles = view.getAllByText(/^(Night market|My Khe beach)$/).map((n) => n.props.children);
  const share = view.getAllByRole('button', { name: 'Share this recommendation' })[titles.indexOf('My Khe beach')]!;
  await fireEvent.press(share);
  await fireEvent.press(share);
  expect(jest.mocked(sendFeedback).mock.calls).toEqual([['rec-beach', 'beach', 'share']]);
  expect(shareSpy.mock.calls).toEqual([[{ message: 'My Khe beach\nWhy My Khe beach' }]]);
});

it('W4 Add to Trip opens the picker with the pressed recommendation', async () => {
  const view = await thread();
  const titles = view.getAllByText(/^(Night market|My Khe beach)$/).map((n) => n.props.children);
  await fireEvent.press(view.getAllByRole('button', { name: 'Add to Trip' })[titles.indexOf('Night market')]!);
  expect(mockPicker).toHaveBeenCalled();
  for (const [place] of mockPicker.mock.calls) expect(place).toMatchObject({ id: 'rec-market', name: 'Night market', category: 'food' });
});

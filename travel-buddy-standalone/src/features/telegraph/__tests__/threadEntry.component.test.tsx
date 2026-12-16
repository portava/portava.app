import React from 'react';
import { render, fireEvent, act } from '@testing-library/react-native';
import { Alert } from 'react-native';
import TelegraphThread from '../../../../app/messages/[id].tsx';
import { fetchConversationHeader } from '../sharedContext/api.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';

import { blockUser } from '../../../services/blocks.ts';
const mockBlocked = new Set<string>();
let mockPending = false;
const mockStart = jest.fn();
const mockParams: Record<string, string> = {};
const mockSession = { userId: 'viewer', sessionRevision: 1 };
const mockMessages: never[] = [];
const mockNoop = () => {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentional SDK transport stub. Keep session changes observable to the real owner checks.
jest.mock('../../../lib/supabase.ts', () => {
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
jest.mock('../../../context/SessionContext', () => ({ useSession: () => mockSession }));
jest.mock('../../../context/CallContext', () => ({
  useCallState: () => ({ phase: 'idle' }), useCallActions: () => ({ startDirectCall: mockStart }),
}));
jest.mock('../../../context/BlockedIdsContext', () => ({
  useBlockedIds: () => ({ blockedIds: mockBlocked, blockerIds: new Set() }),
}));
jest.mock('../../../services/blocks.ts', () => ({
  ...jest.requireActual('../../../services/blocks.ts'), blockUser: jest.fn(async () => ({ ok: true })),
}));
jest.mock('../../../services/callPermissions', () => ({
  ...jest.requireActual('../../../services/callPermissions'), ensureCallMediaPermissions: async (kind: string) => kind,
}));
jest.mock('../sharedContext/api.ts', () => ({
  ...jest.requireActual('../sharedContext/api.ts'), fetchConversationHeader: jest.fn(),
}));
jest.mock('../../../hooks/useMessaging', () => ({
  ...jest.requireActual('../../../hooks/useMessaging'),
  useThreadMessages: () => ({ messages: mockMessages, reload: mockNoop, notifyTyping: mockNoop, typingUserIds: [] }),
  useLanguageSettings: () => ({}),
  useOutgoingRequestStatus: jest.fn(() => ({ pending: mockPending })),
}));

const read = jest.mocked(fetchConversationHeader);
function header(threadId = 'thread', threadType = 'direct', peer = 'other') {
  return { ok: true as const, data: {
    threadId, threadType, availabilityEnabled: false,
    participants: [{ userId: peer, availability: { enabled: false, state: null, intents: [], expiresAt: null },
      safePresence: null, identity: { name: 'Jo', handle: 'jo', avatarUrl: null } }],
  } };
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockBlocked.clear();
  mockPending = false;
  Object.keys(mockParams).forEach(k => delete mockParams[k]);
  mockParams.id = 'thread';
  mockSession.userId = 'viewer';
  mockSession.sessionRevision = 1;
  setDiscoveryViewerFromSession('viewer');
  seedObservedOwnerSession('viewer', 'session');
  read.mockReset().mockResolvedValue(header());
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('opens an ID-only direct chat with the projected name and the right call target', async () => {
  const screen = await render(<TelegraphThread />);
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Jo')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Start voice call'));
  expect(mockStart).toHaveBeenCalledWith(expect.objectContaining({
    threadId: 'thread', calleeId: 'other', callType: 'voice', contextType: 'telegraph_dm',
  }));
});

it('keeps the explicit inbox path and uses the same owner for safety actions', async () => {
  Object.assign(mockParams, { threadType: 'direct', otherUserId: 'other', title: 'Jo' });
  const screen = await render(<TelegraphThread />);
  expect(screen.getByLabelText('Start video call')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('icon-MoreVertical'));
  expect(screen.getByText('Block user')).toBeTruthy();
  expect(screen.getByText('Delete for me')).toBeTruthy();
  expect(screen.queryByText('Leave group')).toBeNull();
});

it('binds safety actions to the confirmed participant, even with conflicting link hints', async () => {
  Object.assign(mockParams, { threadType: 'direct', otherUserId: 'wrong', title: 'Wrong' });
  const screen = await render(<TelegraphThread />);
  expect(screen.queryByText('Wrong')).toBeNull();
  const prompt = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await fireEvent.press(screen.getByTestId('icon-MoreVertical'));
  await fireEvent.press(screen.getByText('Block user'));
  expect(blockUser).not.toHaveBeenCalled();
  await act(async () => { await prompt.mock.calls.at(-1)![2]![1]!.onPress!(); });
  expect(blockUser).toHaveBeenCalledTimes(1);
  expect(jest.mocked(blockUser).mock.calls[0]![0]).toBe('other');
});

it.each(['group', 'trip', 'circle'])('shows group actions for a two-person %s and no private presence', async type => {
  const value = header('thread', type);
  value.data.participants[0]!.availability = { ...value.data.participants[0]!.availability, enabled: true };
  Object.assign(value.data.participants[0]!.availability, { state: 'available_window' });
  read.mockResolvedValue(value);
  const screen = await render(<TelegraphThread />);
  expect(screen.queryByLabelText('Start voice call')).toBeNull();
  expect(screen.queryByText('Available')).toBeNull();
  await fireEvent.press(screen.getByTestId('icon-MoreVertical'));
  expect(screen.getByText('Leave group')).toBeTruthy();
  expect(screen.queryByText('Delete for me')).toBeNull();
  expect(screen.queryByText('Block user')).toBeNull();
});

it('does not downgrade a booking chat to a direct call from a link', async () => {
  Object.assign(mockParams, { threadType: 'direct', otherUserId: 'other' });
  read.mockResolvedValue(header('thread', 'rent_buddy_booking'));
  const screen = await render(<TelegraphThread />);
  expect(screen.queryByLabelText('Start voice call')).toBeNull();
  expect(screen.queryByLabelText('Start video call')).toBeNull();
});

it.each(['different thread', 'viewer as peer', 'several peers', 'unreadable', 'unknown type'])(
  'withholds link-derived controls for %s and allows a fresh read', async reason => {
    const result = header();
    if (reason === 'different thread') result.data.threadId = 'different';
    if (reason === 'viewer as peer') result.data.participants[0]!.userId = 'viewer';
    if (reason === 'several peers') result.data.participants.push({ ...result.data.participants[0]!, userId: 'third' });
    if (reason === 'unknown type') result.data.threadType = 'unknown';
    read.mockResolvedValueOnce(reason === 'unreadable' ? { ok: false, error: 'forbidden' } : result);
    Object.assign(mockParams, { threadType: 'direct', otherUserId: 'other', title: 'Old name' });
    const screen = await render(<TelegraphThread />);
    expect(screen.queryByLabelText('Start voice call')).toBeNull();
    expect(screen.queryByText('Old name')).toBeNull();
    expect(screen.queryByText('Jo')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Retry conversation details'));
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText('Start voice call')).toBeTruthy();
  });

it('does not disclose a name or take a call from a blocked participant', async () => {
  mockBlocked.add('other');
  const screen = await render(<TelegraphThread />);
  expect(screen.queryByLabelText('Start voice call')).toBeNull();
  expect(screen.queryByText('Jo')).toBeNull();
});

it('keeps a pending request from becoming callable when opened by ID', async () => {
  mockPending = true;
  const screen = await render(<TelegraphThread />);
  expect(screen.getByText(/Waiting for reply —/)).toBeTruthy();
  expect(screen.queryByLabelText('Start voice call')).toBeNull();
});

it('retires a previous peer, a delayed read and a confirmation after an account change', async () => {
  const prompt = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const screen = await render(<TelegraphThread />);
  await fireEvent.press(screen.getByTestId('icon-MoreVertical'));
  await fireEvent.press(screen.getByText('Block user'));
  const block = prompt.mock.calls.at(-1)![2]![1]!.onPress!;
  let finish!: (r: ReturnType<typeof header>) => void;
  read.mockImplementationOnce(() => new Promise(done => { finish = done; }));
  mockParams.id = 'second';
  await screen.rerender(<TelegraphThread />);
  expect(screen.queryByText('Jo')).toBeNull();
  expect(screen.queryByLabelText('Start voice call')).toBeNull();
  mockSession.userId = 'new-owner';
  mockSession.sessionRevision++;
  read.mockResolvedValue({ ok: false, error: 'forbidden' });
  await act(async () => {
    setDiscoveryViewerFromSession('new-owner');
    seedObservedOwnerSession('new-owner', 'replacement');
  });
  await screen.rerender(<TelegraphThread />);
  await act(async () => { finish(header('second')); await block(); });
  expect(blockUser).not.toHaveBeenCalled();
  expect(screen.queryByText('Jo')).toBeNull();
  expect(screen.queryByLabelText('Start voice call')).toBeNull();
});

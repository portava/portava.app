/**
 * Who sent it, in the REAL chat page, for somebody who does not show a name.
 *
 * The server sends a name only for a person who switched on "Show my real name", and the handle for everybody. The page
 * drew its sender line from the name alone, so a trip chat of three people showed messages from nobody.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import TelegraphThread from '../../../../app/messages/[id].tsx';
import { fetchConversationHeader } from '../sharedContext/api.ts';
import { checkCircleMembership } from '../../../services/circle.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';

const mockMessages: Record<string, unknown>[] = [], mockTyping: string[] = [];
const mockSend = jest.fn(async (..._args: unknown[]) => ({ ok: true })), mockNoop = () => {};
const mockSession = { isAuthed: true, userId: 'viewer', sessionRevision: 1 };
const mockParams = { id: 'thread', threadType: 'trip', contextId: 'trip-1', title: 'Lisbon' };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }) }));
jest.mock('../../../lib/supabase.ts', () => {
  const stub = require('../../../services/__tests__/observedAuthStub.ts');
  stub.supabase.auth.getUser = async () => ({ data: { user: null } });
  return stub;
});
// NOTE: intentional provider stubs for the mounted route.
jest.mock('../../../context/SessionContext', () => ({ useSession: () => mockSession }));
// NOTE: intentional provider stub; no call is made here.
jest.mock('../../../context/CallContext', () => ({ useCallState: () => ({ phase: 'idle' }), useCallActions: () => ({ startDirectCall: jest.fn() }) }));
jest.mock('../../../context/BlockedIdsContext', () => ({ ...jest.requireActual('../../../context/BlockedIdsContext'), useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set() }) }));
jest.mock('../../../services/circle.ts', () => ({ ...jest.requireActual('../../../services/circle.ts'), checkCircleMembership: jest.fn() }));
jest.mock('../conversation/conversationProjection.ts', () => ({ ...jest.requireActual('../conversation/conversationProjection.ts'), fetchConversationProjection: jest.fn(async () => ({
  conversationId: 'thread', conversationType: 'trip', capabilities: { canSendMessage: true }, reasons: {}, degraded: false, conversation: { memberCount: 3, isE2ee: false, degraded: false },
})) }));
jest.mock('../sharedContext/api.ts', () => ({ ...jest.requireActual('../sharedContext/api.ts'), fetchConversationHeader: jest.fn() }));
jest.mock('../../../hooks/useMessaging', () => ({
  ...jest.requireActual('../../../hooks/useMessaging'),
  useThreadMessages: () => ({ messages: mockMessages, send: mockSend, translationRetryState: () => undefined, sending: false, reload: mockNoop, checkOlder: mockNoop, notifyTyping: mockNoop, typingUserIds: mockTyping }),
  useLanguageSettings: () => ({}), useOutgoingRequestStatus: jest.fn(() => ({ pending: false })),
}));

/** As GET /threads/:id/messages sends it. */
const from = (senderName: string | null, senderHandle: string | null, more: Record<string, unknown> = {}) => ({
  id: 'msg', senderId: 'ben', threadId: 'thread', createdAt: '2026-01-05T15:00:00Z', msgType: 'text', body: 'See you at nine', senderName, senderHandle, ...more,
});
async function chat(message: Record<string, unknown> | Record<string, unknown>[], header: Record<string, unknown> = { threadType: 'trip', participants: [] }) {
  mockMessages.splice(0, Infinity, ...[message].flat());
  jest.mocked(fetchConversationHeader).mockResolvedValue({ ok: true, data: { threadId: 'thread', availabilityEnabled: false, ...header } } as never);
  await render(<TelegraphThread />);
  await act(async () => {});
}

beforeEach(() => {
  jest.useFakeTimers();
  mockTyping.length = 0; mockSend.mockClear(); mockParams.threadType = 'trip';
  setDiscoveryViewerFromSession('viewer');
  seedObservedOwnerSession('viewer', 'session');
  jest.mocked(checkCircleMembership).mockReset().mockResolvedValue(true as never);
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

it('a message from somebody without a shown name carries their handle', async () => {
  await chat(from(null, 'lab_ben'));
  expect(screen.getByText('@lab_ben')).toBeTruthy();
});

it('the words after a deleted message carry the name again', async () => {
  await chat([from(null, 'lab_ben', { id: 'gone', deleted: true, body: null }), from(null, 'lab_ben', { id: 'next', createdAt: '2026-01-05T15:01:00Z' })]);
  expect(screen.getByText('This message was deleted.')).toBeTruthy();
  expect(screen.getByText('@lab_ben')).toBeTruthy();
});

it('a shown name keeps the handle beside it', async () => {
  await chat(from('Ben Ito', 'lab_ben'));
  expect(screen.getByText('Ben Ito @lab_ben')).toBeTruthy();
});

it.each([['across a block', null], ['of a deleted account', `deleted_${'0a'.repeat(16)}`]])('a message %s names nobody', async (_, handle) => {
  await chat(from(null, handle));
  expect(screen.getByText('See you at nine')).toBeTruthy();
  expect(screen.queryByText(/@/)).toBeNull();
});

it('a picture and a Circle card carry the handle too', async () => {
  await chat(from(null, 'lab_ben', { msgType: 'media', body: null, mediaUrl: 'https://media.test/a.jpg', mediaType: 'image' }));
  expect(screen.getByText('@lab_ben')).toBeTruthy();
  await cleanup();
  await chat(from(null, 'lab_ben', { msgType: 'circle_status_card', subtype: 'arrived', body: JSON.stringify({ subtype: 'arrived', cardSchemaVersion: 1 }) }));
  expect(screen.getByText('@lab_ben')).toBeTruthy();
});

it('answering names the same person over the field and in the quote that is sent', async () => {
  await chat(from(null, 'lab_ben'));
  await act(async () => { fireEvent(screen.getByText('See you at nine'), 'longPress'); });
  await act(async () => { fireEvent.press(screen.getByLabelText('Reply')); });
  await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
  expect(screen.queryByText('Someone')).toBeNull();
  expect(screen.getAllByText('@lab_ben')).toHaveLength(2);
  await act(async () => { fireEvent.changeText(screen.getByPlaceholderText('Write a Telegraph…'), 'Nine it is'); });
  await act(async () => { fireEvent.press(screen.getByLabelText('Send message')); });
  expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ replyToId: 'msg', replyToSenderName: '@lab_ben' });
});

it('the person who types in a direct chat is named by the handle', async () => {
  mockTyping.push('ben'); mockParams.threadType = 'direct';
  await chat(from(null, 'lab_ben'), { threadType: 'direct', participants: [{ userId: 'ben', isSelf: false, identity: { name: null, handle: 'lab_ben', avatarUrl: null } }] });
  expect(screen.getByText('@lab_ben is typing…')).toBeTruthy();
});

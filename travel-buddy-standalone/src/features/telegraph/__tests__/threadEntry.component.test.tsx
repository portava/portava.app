import { GroupChatScreen } from '../../../components/GroupChatScreen.tsx';
import * as attachments from '../../../hooks/useMessageMediaPicker.ts';
import * as group from '../../../hooks/useGroupChat.ts';

import React from 'react';
import { expectSeparateAction } from '../../../__fixtures__/accessibilityGroup.ts';
import { render, renderHook, fireEvent, act } from '@testing-library/react-native';
import { Alert, FlatList } from 'react-native';
import { router } from 'expo-router';
import { rsvpMeetup } from '../../../services/meetups.ts';
import TelegraphThread from '../../../../app/messages/[id].tsx';
import { fetchConversationProjection } from '../conversation/conversationProjection.ts';
import { fetchConversationHeader } from '../sharedContext/api.ts'; import { useConversationHeader } from '../header/useConversationHeader.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';

import { blockUser } from '../../../services/blocks.ts';
import * as kinds from '../kinds/kindsApi.ts';
import * as messaging from '../../../services/messaging.ts';
import * as flags from '../../../context/FeatureFlagsContext.tsx';
const mockBlocked = new Set<string>();
let mockPending = false;
const mockStart = jest.fn();
const mockParams: Record<string, string> = {};
const mockSession = { isAuthed: true, userId: 'viewer', sessionRevision: 1 };
const mockMessages: Record<string, unknown>[] = [];
const mockSend = jest.fn(async () => ({ ok: true }));
let mockSending = false;
const mockReload = jest.fn();
const mockRetrySend = jest.fn();
const mockNoop = () => {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) },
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
  ...jest.requireActual('../../../context/BlockedIdsContext'),
  useBlockedIds: () => ({ blockedIds: mockBlocked, blockerIds: new Set() }),
}));
jest.mock('../../../services/meetups.ts', () => ({
  ...jest.requireActual('../../../services/meetups.ts'),
  getMeetup: jest.fn(async () => ({ ok: true, data: { title: 'Dinner', status: 'open', myRsvp: 'going' } })),
  rsvpMeetup: jest.fn(async () => ({ ok: false, message: 'Try again' })),
}));
jest.mock('../../../services/blocks.ts', () => ({
  ...jest.requireActual('../../../services/blocks.ts'), blockUser: jest.fn(async () => ({ ok: true })),
}));
jest.mock('../../../services/callPermissions', () => ({
  ...jest.requireActual('../../../services/callPermissions'), ensureCallMediaPermissions: async (kind: string) => kind,
}));
jest.mock('../conversation/conversationProjection.ts', () => ({
  ...jest.requireActual('../conversation/conversationProjection.ts'),
  fetchConversationProjection: jest.fn(async () => null),
}));
jest.mock('../sharedContext/api.ts', () => ({
  ...jest.requireActual('../sharedContext/api.ts'), fetchConversationHeader: jest.fn(),
}));
/** The server no longer has any message that is not shown. */
const mockSeek = jest.fn(async (_id: string) => 'missing');
jest.mock('../../../hooks/useMessaging', () => ({
  ...jest.requireActual('../../../hooks/useMessaging'),
  useThreadMessages: () => ({ fetched: true, seekMessage: mockSeek, messages: mockMessages, send: mockSend, translationRetryState: () => undefined, sending: mockSending, reload: mockReload, retrySend: mockRetrySend, checkOlder: mockNoop, notifyTyping: mockNoop, typingUserIds: [] }),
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
  jest.mocked(router.canGoBack).mockReset().mockReturnValue(true);
  mockBlocked.clear();
  mockMessages.length = 0;
  mockSending = false;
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

it('a place beside the name goes at its end, without a new read', async () => {
  const value = header();
  Object.assign(value.data.participants[0]!, { safePresence: { label: null, venue: 'Pier 2', checkedIn: true, stale: false, expiresAt: new Date(Date.now() + 5_000).toISOString() } });
  read.mockResolvedValue(value);
  const { result } = await renderHook(() => useConversationHeader('thread'));
  expect(result.current.other?.safePresence?.venue).toBe('Pier 2');
  await act(async () => { jest.advanceTimersByTime(5_000); });
  expect([result.current.other, result.current.response!.participants[0]].map((p) => p!.safePresence)).toEqual([null, null]);
  expect(read).toHaveBeenCalledTimes(1);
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
  expect(screen.getByText(/Waiting for reply\. Your message is in their requests\./)).toBeTruthy();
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

it('keeps the full voice player separate and opens the same message actions without a long press', async () => {
  jest.mocked(fetchConversationProjection).mockResolvedValueOnce({
    conversationId: 'thread', conversationType: 'direct', capabilities: { canSendMessage: true },
    reasons: {}, degraded: false, conversation: { memberCount: 2, isE2ee: false, degraded: false },
  });
  mockMessages.push({ id: 'm1', senderId: 'other', threadId: 'thread', createdAt: '2026-01-05T15:00:00Z',
    msgType: 'voice', body: JSON.stringify({ kind: 'VOICE', envelopeVersion: '1', payload: {
      url: 'post-media/u1/voice/1700000000000.m4a', durationSeconds: 30, waveform: [.2,.4],
    } }) });
  const view = await render(<TelegraphThread />);
  await act(async () => {});
  const play = view.getByLabelText('Play voice message');
  expectSeparateAction(play);
  expectSeparateAction(view.getByLabelText('Seek within voice message'));
  expectSeparateAction(view.getByLabelText(/Playback speed/));
  const menu = view.getByRole('button', { name: 'Message actions' });
  expectSeparateAction(menu);
  await fireEvent.press(menu);
  expectSeparateAction(view.getByRole('button', { name: 'Reply' }));
  expect(view.queryByText(/1700000000000.m4a/)).toBeNull();
  await fireEvent.press(view.getByRole('button', { name: 'Close message actions' }));
  expect(view.queryByRole('button', { name: 'Reply' })).toBeNull();
  await fireEvent(view.getByTestId('telegraph-kind-voice'), 'longPress');
  expect(view.queryByRole('button', { name: 'Copy text' })).toBeNull();
  await fireEvent.press(view.getByRole('button', { name: 'Reply' }));
  expect(view.queryByText(/1700000000000.m4a/)).toBeNull();
  expect(view.getByText('Voice message')).toBeTruthy();
  await fireEvent.changeText(view.getByPlaceholderText('Write a Telegraph…'), 'Thanks');
  await fireEvent.press(view.getByRole('button', { name: 'Send message' }));
  expect(mockSend).toHaveBeenCalledWith('Thanks', expect.objectContaining({ replyToId: 'm1', replyToBody: 'Voice message' }));
  expect(mockSend).toHaveBeenCalledTimes(1);
});

it('retains a named Send action when empty and while the request is in progress', async () => {
  const view = await render(<TelegraphThread />);
  await act(async () => {});
  const send = () => view.getByRole('button', { name: 'Send message' });
  expectSeparateAction(send());
  expect(send().props.accessibilityState).toMatchObject({ disabled: true, busy: false });
  mockSending = true;
  await view.rerender(<TelegraphThread />);
  expect(send().props.accessibilityState).toMatchObject({ disabled: true, busy: true });
});

it('withholds an old voice envelope from the quote and refuses to send with unknown encryption', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockMessages.push({ id: 'm2', senderId: 'other', threadId: 'thread', createdAt: '2026-01-05T15:00:00Z',
    msgType: 'text', body: 'See you', replyToId: 'm1', replyToBody: JSON.stringify({
      kind: 'VOICE', envelopeVersion: '1', payload: { url: 'post-media/u1/voice/private.m4a' },
    }) });
  const view = await render(<TelegraphThread />);
  await act(async () => {});
  expect(view.getByText('Voice message')).toBeTruthy();
  expect(view.queryByText(/private.m4a/)).toBeNull();
  await fireEvent.changeText(view.getByPlaceholderText('Write a Telegraph…'), 'Thanks');
  await fireEvent.press(view.getByRole('button', { name: 'Send message' }));
  expect(alert).toHaveBeenCalledWith('Chat is reconnecting', expect.any(String));
  expect(mockSend).not.toHaveBeenCalled();
});

it('keeps opening a meetup separate from choosing an RSVP and restores it on refusal', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockMessages.push({ id: 'm3', senderId: 'other', threadId: 'thread', createdAt: '2026-01-05T15:00:00Z',
    msgType: 'system', subtype: 'meetup', body: JSON.stringify({ meetupId: 'meet-1', title: 'Old dinner' }) });
  const view = await render(<TelegraphThread />);
  await act(async () => {});
  const button = (name: string) => view.getByRole('button', { name });
  for (const name of ['Dinner', 'Going', 'Maybe', "Can't", 'Message actions']) expectSeparateAction(button(name));
  expect(button('Going').props.accessibilityState.selected).toBe(true);
  await fireEvent.press(button('Maybe'));
  expect(rsvpMeetup).toHaveBeenCalledTimes(1);
  expect(rsvpMeetup).toHaveBeenCalledWith('meet-1', 'maybe');
  expect(alert).toHaveBeenCalledWith('There was a problem', 'Try again');
  expect(button('Going').props.accessibilityState.selected).toBe(true);
  expect(router.push).not.toHaveBeenCalled();
  await fireEvent.press(button('Dinner'));
  expect(router.push).toHaveBeenCalledWith('/meetup/meet-1');
});

it('exposes the real announcement acknowledgement independently of the message menu', async () => {
  mockMessages.push({ id: 'm4', senderId: 'other', threadId: 'thread', createdAt: '2026-01-05T15:00:00Z',
    msgType: 'announcement', body: JSON.stringify({ kind: 'ANNOUNCEMENT', envelopeVersion: '1',
      payload: { title: 'New pickup', body: 'At the gate', requiresAcknowledgement: true } }) });
  const view = await render(<TelegraphThread />);
  await act(async () => {});
  expectSeparateAction(view.getByRole('button', { name: 'Acknowledge announcement' }));
  expectSeparateAction(view.getByRole('button', { name: 'Message actions' }));
});

it('keeps translation and ordinary message actions independent', async () => {
  mockMessages.push({ id: 'm5', senderId: 'other', threadId: 'thread', createdAt: '2026-01-05T15:00:00Z',
    msgType: 'text', body: 'Hola', displayBody: 'Hello', originalBody: 'Hola', canShowOriginal: true, translated: true });
  const view = await render(<TelegraphThread />);
  await act(async () => {});
  const toggle = view.getByRole('button', { name: 'Show original' });
  expectSeparateAction(toggle);
  await fireEvent.press(toggle);
  expect(view.getByRole('button', { name: 'Show translation' })).toBeTruthy();
  expect(view.queryByText('Copy text')).toBeNull();
  await fireEvent.press(view.getByRole('button', { name: /Message actions/ }));
  expectSeparateAction(view.getByRole('button', { name: 'Copy text' }));
  expect(view.getByText('Hello')).toBeTruthy();
});

it('opens a current message at its grouped list position and never jumps to a deleted or missing row', async () => {
  const scroll = jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => {});
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  for (const id of ['first','second','deleted']) {
    mockMessages.push({id, senderId:'other', threadId:'thread', createdAt:'2026-01-05T15:00:00Z',
      msgType:'text', body:id, deleted:id==='deleted', reactions:[]});
  }
  const row = (id: string) => ({
    id, senderId:'other', createdAt:'2026-01-05T15:00:00Z', tab:'MEDIA' as const,
    msgType:'text', subtype:null, title:'Open '+id, previewUrl:null, links:[],
  });
  jest.spyOn(kinds,'fetchDrawer').mockResolvedValue({ok:true,data:{
    threadId:'thread', tab:null, tabs:kinds.DRAWER_TABS, counts:{} as any, indexOnly:true, scanned:3,
    truncated:false, items:['second','deleted','missing'].map(row),
  }});
  jest.spyOn(kinds,'searchThread').mockResolvedValue({ok:true,data:{
    threadId:'thread', tab:null, query:'first', scanned:3, results:[{...row('first'), snippet:'First result'}],
  }});
  const view = await render(<TelegraphThread />);
  const open = async (id:string) => {
    await fireEvent.press(view.getByTestId('telegraph-open-content-drawer'));
    await fireEvent.press(await view.findByText('Open '+id));
    expect(view.queryByTestId('telegraph-content-drawer')).toBeNull();
    await act(async () => { jest.advanceTimersByTime(400); }); // the chat moves once the sheet is away
  };
  await open('second');
  expect(scroll).toHaveBeenCalledWith(expect.objectContaining({index:2,viewPosition:0.5}));
  await open('deleted');
  await open('missing');
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Message unavailable', 'Message unavailable']);
  expect(mockSeek.mock.calls.map(([id]) => id)).toContain('missing'); // said only after the older ones were read
  await fireEvent.press(view.getByTestId('telegraph-open-content-drawer'));
  await fireEvent.changeText(view.getByTestId('telegraph-drawer-search-input'), 'first');
  await fireEvent(view.getByTestId('telegraph-drawer-search-input'), 'submitEditing');
  await fireEvent.press(await view.findByText('First result'));
  expect(view.queryByTestId('telegraph-content-drawer')).toBeNull();
  await act(async () => { jest.advanceTimersByTime(400); });
  expect(scroll).toHaveBeenLastCalledWith(expect.objectContaining({index:1,viewPosition:0.5}));
});

it.each(['direct', 'circle'] as const)('exposes separate %s conversation actions with an attachment', async kind => {
  const clearMedia = jest.fn();
  jest.spyOn(attachments, 'useMessageMediaPicker').mockReturnValue({
    media: { mediaType: 'image', uri: 'file:///test.jpg' }, clearMedia, state: 'ready',
  } as unknown as ReturnType<typeof attachments.useMessageMediaPicker>);
  if (kind === 'circle') {
    jest.spyOn(group, 'useGroupChat').mockReturnValue({
      state: 'ready', thread: { id: 'thread', memberAccess: 'accepted' }, messages: [],
      typingUserIds: [], sending: false, notifyTyping: mockNoop,
    } as unknown as ReturnType<typeof group.useGroupChat>);
  } else {
    jest.mocked(fetchConversationProjection).mockResolvedValueOnce({
      conversationId: 'thread', conversationType: 'direct', capabilities: { canSendMessage: true },
      reasons: {}, degraded: false, conversation: { memberCount: 2, isE2ee: false, degraded: false },
    });
  }
  const view = await render(kind === 'direct' ? <TelegraphThread /> : <GroupChatScreen type="circle" id="circle" />);
  const button = (name: string) => view.getByRole('button', { name });
  for (const label of ['Back', 'Translation settings', 'Remove attachment', kind === 'direct' ? 'Plan a meetup' : 'Attach media']) {
    expectSeparateAction(button(label));
  }
  await fireEvent.press(button('Remove attachment'));
  expect(clearMedia).toHaveBeenCalledTimes(1);
  await fireEvent.press(button('Back'));
  expect(router.back).toHaveBeenCalledTimes(1);
  jest.mocked(router.canGoBack).mockReturnValueOnce(false);
  await fireEvent.press(button('Back'));
  expect(router.replace).toHaveBeenCalledWith('/(tabs)/messages');
  expect(router.back).toHaveBeenCalledTimes(1);
  await fireEvent.press(button('Translation settings'));
  expect(view.getByText('Auto-translate messages')).toBeTruthy();
  await fireEvent.press(button('Close translation settings'));
  expect(view.queryByText('Auto-translate messages')).toBeNull();
  await fireEvent.press(button(kind === 'direct' ? 'Plan a meetup' : 'Attach media'));
  expect(view.getByText(kind === 'direct' ? 'New Meetup' : 'Photo Library')).toBeTruthy();
});

// ── one failed read of the encryption setting kept Send refusing until the chat was opened again ──
const PLACEHOLDER = 'Write a Telegraph…';
const settingIs = (isE2ee: boolean) => ({
  conversationId: 'thread', conversationType: 'direct', capabilities: { canSendMessage: true },
  reasons: {}, degraded: false, conversation: { memberCount: 2, isE2ee, degraded: false },
});
async function writeAndSend(view: Awaited<ReturnType<typeof render>>, words = 'Thanks') {
  await fireEvent.changeText(view.getByPlaceholderText(PLACEHOLDER), words);
  await fireEvent.press(view.getByRole('button', { name: 'Send message' }));
}

it.each([false, true])('Send asks once more, and the message goes out in the same chat (encrypted: %s)', async isE2ee => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<TelegraphThread />);
  await act(async () => {});
  expect(fetchConversationProjection).toHaveBeenCalledTimes(1); // CONTROL: it failed, and nothing is known
  jest.mocked(fetchConversationProjection).mockResolvedValueOnce(settingIs(isE2ee));
  await writeAndSend(view);
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockSend).toHaveBeenCalledWith('Thanks', expect.objectContaining({ isE2ee }));
  expect(view.getByPlaceholderText(PLACEHOLDER).props.value).toBe('');
  expect(alert).not.toHaveBeenCalled();
});

it('two failures send nothing, keep the words and say so', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<TelegraphThread />);
  await act(async () => {});
  await writeAndSend(view);
  expect(fetchConversationProjection).toHaveBeenCalledTimes(2);
  expect(mockSend).not.toHaveBeenCalled();
  expect(view.getByPlaceholderText(PLACEHOLDER).props.value).toBe('Thanks');
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith('Chat is reconnecting', expect.stringMatching(/nothing was sent.*still in the field/));
});

it("a person who cannot send here any more is told so, not to try again", async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const closed = { ...settingIs(false), capabilities: { canSendMessage: false }, conversation: { memberCount: null, isE2ee: null, degraded: false } };
  jest.mocked(fetchConversationProjection).mockResolvedValueOnce(closed as never).mockResolvedValueOnce(closed as never);
  const view = await render(<TelegraphThread />);
  await act(async () => {});
  await writeAndSend(view);
  expect(mockSend).not.toHaveBeenCalled();
  expect(view.getByPlaceholderText(PLACEHOLDER).props.value).toBe('Thanks');
  expect(alert.mock.calls).toEqual([['Message not sent', "You can't send messages in this chat, so nothing was sent. Your message is still in the field."]]);
});

it.each([
  ['another chat opened', async (view: Awaited<ReturnType<typeof render>>) => { mockParams.id = 'second'; await view.rerender(<TelegraphThread />); }, 'Message not sent'],
  ['the person left', async (view: Awaited<ReturnType<typeof render>>) => { await view.unmount(); }, 'Message not sent'],
  ['another account signed in', async () => { await act(async () => { setDiscoveryViewerFromSession('new-owner'); seedObservedOwnerSession('new-owner', 'replacement'); }); }, null],
] as const)('nothing goes out when %s during the check, and a second press asks nothing twice', async (_, change, said) => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<TelegraphThread />);
  await act(async () => {});
  let finish!: (value: ReturnType<typeof settingIs>) => void;
  jest.mocked(fetchConversationProjection).mockImplementationOnce(() => new Promise(done => { finish = done; }));
  await fireEvent.changeText(view.getByPlaceholderText(PLACEHOLDER), 'Thanks');
  // The Return key, called without waiting: fireEvent would wait for the whole send.
  const pressReturn = () => act(async () => { void view.getByPlaceholderText(PLACEHOLDER).props.onSubmitEditing(); });
  await pressReturn();
  const button = view.getByRole('button', { name: 'Send message' });
  expect(button.props.accessibilityState).toMatchObject({ disabled: true, busy: true });
  expect(view.getByPlaceholderText(PLACEHOLDER).props).toMatchObject({ value: 'Thanks', editable: false }); // the words stay as they are
  await pressReturn();
  expect(fetchConversationProjection).toHaveBeenCalledTimes(2);
  await change(view);
  await act(async () => { finish(settingIs(false)); });
  expect(mockSend).not.toHaveBeenCalled();
  if (said) expect(alert).toHaveBeenCalledWith(said, expect.stringContaining('nothing was sent'));
  else expect(alert).not.toHaveBeenCalled();
});

// ── What the field says when a send did not work ──────────────────────────────
describe.each(['direct', 'trip'] as const)('the message field of a %s chat', kind => {
  const file = { localUri: 'a.jpg', mediaType: 'image', mimeType: 'image/jpeg' };
  let picker: Record<string, unknown>;
  const chat = () => (kind === 'direct' ? <TelegraphThread /> : <GroupChatScreen type="trip" id="trip" />);
  async function open() {
    picker = { media: null, uploadResult: null, upload: jest.fn(), clearMedia: jest.fn(), state: 'idle', onItsWay: { current: null } };
    jest.spyOn(attachments, 'useMessageMediaPicker').mockImplementation(() => picker as never);
    jest.spyOn(group, 'useGroupChat').mockImplementation(() => ({
      state: 'ready', thread: { id: 'thread', memberAccess: 'accepted' }, messages: mockMessages, typingUserIds: [], sending: false,
      notifyTyping: mockNoop, send: mockSend, reload: mockReload, retrySend: mockRetrySend,
    }) as never);
    jest.mocked(fetchConversationProjection).mockResolvedValue(settingIs(false));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await render(chat());
    await act(async () => {});
    return { view, alert, field: () => view.getByPlaceholderText(PLACEHOLDER) };
  }
  afterEach(() => { jest.mocked(fetchConversationProjection).mockReset().mockResolvedValue(null); });

  it('a photo without an answer: that is said, the chat is read again, and no banner names the text before it', async () => {
    const { view, alert, field } = await open();
    const press = () => act(async () => { await field().props.onSubmitEditing(); });
    await fireEvent.changeText(field(), 'Thanks');
    await press();
    expect(mockSend).toHaveBeenCalledTimes(1); // CONTROL: a text went out before, and arrived
    const post = jest.spyOn(messaging, 'sendMediaMessage').mockResolvedValueOnce({ ok: false, data: null, errorKind: 'db_error', unconfirmed: true });
    Object.assign(picker, { media: file, uploadResult: { url: 'post-media/viewer/a.jpg', mediaType: 'image', thumbnailUrl: null, durationSeconds: null } });
    await view.rerender(chat());
    await fireEvent.changeText(field(), 'Look');
    mockReload.mockClear();
    await press();
    expect(alert.mock.calls.map(call => call.slice(0, 2))).toEqual([['Not confirmed', 'We could not confirm it. This photo may be in the chat or still arrive. Look in the chat before sending again.']]);
    expect(mockReload).toHaveBeenCalledTimes(1);
    expect(view.queryByText(/Failed to send/)).toBeNull();
    expect(field().props.value).toBe('Look');
    expect(picker.clearMedia).not.toHaveBeenCalled();
    post.mockResolvedValueOnce({ ok: true, data: { id: 'm' } as never });
    await press();
    expect(post.mock.calls[1]!.slice(0, 2)).toEqual(post.mock.calls[0]!.slice(0, 2)); // the chat and the whole message, with its id
    expect(picker.clearMedia).toHaveBeenCalledTimes(1);
    expect(field().props.value).toBe('');
  });

  it('an upload that fails after the person left the chat is told once; with the chat open the field says it', async () => {
    const { view, alert, field } = await open();
    const post = jest.spyOn(messaging, 'sendMediaMessage');
    let finish!: (value: null) => void;
    Object.assign(picker, { media: file, uploadFailure: { current: 'No connection.' }, upload: jest.fn(() => new Promise((done) => { finish = done; })) });
    await view.rerender(chat());
    const press = () => act(async () => { void field().props.onSubmitEditing(); });
    await press();
    await act(async () => { finish(null); });
    expect(alert).not.toHaveBeenCalled(); // CONTROL: the chat is open
    await press();
    await view.unmount();
    await act(async () => { finish(null); });
    expect(alert.mock.calls.map(call => call.slice(0, 2))).toEqual([['Photo not sent',
      expect.stringMatching(/^This photo was not uploaded, so nothing was sent to the chat (you left|"[^"]+")\. No connection\.$/)]]);
    expect(post).not.toHaveBeenCalled();
  });

  it('Retry of a failed text sends the stored message, and the banner goes when it has arrived', async () => {
    const { view, field } = await open();
    mockSend.mockResolvedValueOnce({ ok: false, clientId: 'c1' } as never);
    await fireEvent.changeText(field(), 'Thanks');
    const row = { id: 'c1', clientId: 'c1', senderId: 'viewer', threadId: 'thread', createdAt: '2026-01-05T15:00:00Z', msgType: 'text', body: 'Thanks', deliveryStatus: 'failed' };
    mockMessages.push(row);
    await act(async () => { await field().props.onSubmitEditing(); });
    expect(view.getByText('Failed to send: "Thanks"')).toBeTruthy();
    await fireEvent.press(view.getByText('Retry'));
    expect(mockRetrySend.mock.calls).toEqual([['c1']]);
    expect(field().props.value).toBe(''); // typed again it would be a second message
    mockMessages[0] = { ...row, id: 'm1', deliveryStatus: 'sent' };
    await view.rerender(chat());
    expect(view.queryByText(/Failed to send/)).toBeNull();
  });

  const failedRow = { id: 'c1', clientId: 'c1', senderId: 'viewer', threadId: 'thread', createdAt: '2026-01-05T15:00:00Z', msgType: 'text', body: 'Thanks', deliveryStatus: 'failed' };
  async function failed() {
    const { view, field } = await open();
    mockSend.mockResolvedValueOnce({ ok: false, clientId: 'c1' } as never);
    await fireEvent.changeText(field(), 'Thanks');
    mockMessages.push(failedRow);
    await act(async () => { await field().props.onSubmitEditing(); });
    const show = async (...rows: Record<string, unknown>[]) => { mockMessages.splice(0, mockMessages.length, ...rows); await view.rerender(chat()); };
    return { view, field, show, banner: () => view.queryByText('Failed to send: "Thanks"') };
  }

  it.each([
    ['is deleted', [{ ...failedRow, id: 'm1', deliveryStatus: 'sent', deleted: true, body: null }]],
    ['is edited', [{ ...failedRow, id: 'm1', deliveryStatus: 'sent', body: 'Thanks a lot' }]],
    ['is no longer on the loaded page', []],
  ] as const)('a text that has arrived is not told as failed again when it %s', async (_what, after) => {
    const { show, banner } = await failed();
    expect(banner()).toBeTruthy(); // CONTROL
    await show({ ...failedRow, id: 'm1', deliveryStatus: 'sent' });
    expect(banner()).toBeNull();
    await show(...after);
    expect(banner()).toBeNull();
  });

  it('the banner follows its own message, not the words: the same words that arrived before change nothing', async () => {
    const { view, show, banner } = await failed();
    const twin = { ...failedRow, id: 'm0', clientId: 'c0', deliveryStatus: 'sent' };
    await show(twin, { ...failedRow, deliveryStatus: 'sending' });
    expect(banner()).toBeNull();
    await show(twin, failedRow); // the repetition failed as well
    expect(banner()).toBeTruthy();
    await fireEvent.press(view.getAllByText('Retry').at(-1)!);
    expect(mockRetrySend.mock.calls).toEqual([['c1']]);
    // Arrived through the chat list, in a row that does not carry the id.
    await show(twin, { ...failedRow, id: 'm1', clientId: null, deliveryStatus: undefined });
    expect(banner()).toBeNull();
  });

  it('a photo removed after it had gone out: that is said, and the one chosen instead stays with its words', async () => {
    const { view, alert, field } = await open();
    let give!: (value: unknown) => void;
    jest.spyOn(messaging, 'sendMediaMessage').mockReturnValueOnce(new Promise((done) => { give = done; }) as never);
    const upload = { url: 'post-media/viewer/a.jpg', mediaType: 'image', thumbnailUrl: null, durationSeconds: null };
    Object.assign(picker, { media: file, uploadResult: upload });
    await view.rerender(chat());
    await fireEvent.changeText(field(), 'Look');
    await act(async () => { void field().props.onSubmitEditing(); });
    Object.assign(picker, { media: { ...file, localUri: 'b.jpg' }, uploadResult: null });
    await view.rerender(chat());
    await act(async () => { give({ ok: true, data: { id: 'm' } }); });
    expect(alert.mock.calls.map(call => call[0])).toEqual(['The photo was sent']);
    expect(picker.clearMedia).not.toHaveBeenCalled();
    expect(field().props.value).toBe('Look');
  });

  it('CONTROL: a text that is not in the chat comes back into the field', async () => {
    const { view, field } = await open();
    mockSend.mockResolvedValueOnce({ ok: false });
    await fireEvent.changeText(field(), 'Thanks');
    await act(async () => { await field().props.onSubmitEditing(); });
    await fireEvent.press(view.getByText('Retry'));
    expect([field().props.value, mockRetrySend.mock.calls.length]).toEqual(['Thanks', 0]);
  });
});

// ── A chat that was opened by its id alone: from an event, a saved message or a search ──
describe('what a chat is called and what it belongs to', () => {
  type Belongs = { title?: string | null; context?: { kind: 'trip' | 'circle' | 'event'; id: string | null } | null };
  /** An event chat is stored as a direct one, with everybody who is going in it. */
  function answer(threadType: string, belongs: Belongs, others = 2, threadId = 'thread') {
    const value = header(threadId, threadType);
    value.data.participants = Array.from({ length: others }, (_, n) => ({ ...value.data.participants[0]!, userId: `other-${n}` }));
    return { ok: true as const, data: { ...value.data, ...belongs } };
  }
  const BARS = ['View Trip', 'View Circle', 'View Event'];

  it.each([
    ['trip', 'trip', { title: 'Hue in spring', context: { kind: 'trip', id: 'trip-1' } }, 'View Trip', '/trip/trip-1'],
    ['circle', 'circle', { title: "Ben's Circle", context: { kind: 'circle', id: 'ben' } }, 'View Circle', '/circle'],
    ['event', 'direct', { title: 'Rooftop night', context: { kind: 'event', id: 'event-1' } }, 'View Event', '/event/event-1'],
  ] as const)('a %s chat has its name and the way back to it', async (_kind, stored, belongs, bar, path) => {
    read.mockResolvedValue(answer(stored, belongs));
    const view = await render(<TelegraphThread />);
    expect(view.getByText(belongs.title)).toBeTruthy();
    expect(view.queryByText('Chat')).toBeNull();
    expect(BARS.filter(name => view.queryByText(name))).toEqual([bar]);
    await fireEvent.press(view.getByRole('button', { name: bar }));
    expect(router.push).toHaveBeenLastCalledWith(path);
  });

  it('a group has its name and no way to anything else', async () => {
    read.mockResolvedValue(answer('group', { title: 'Climbers', context: null }));
    const view = await render(<TelegraphThread />);
    expect(view.getByText('Climbers')).toBeTruthy();
    expect(BARS.filter(name => view.queryByText(name))).toEqual([]);
  });

  it.each([
    ['opened by its id alone', {}, 'Group chat'],
    ['from the inbox, which has no name for it either', { threadType: 'group', title: '' }, 'Group chat'],
    ['from a link that names it', { threadType: 'group', title: 'Our climb' }, 'Our climb'],
    ['from a link for another kind of chat', { threadType: 'trip', title: 'Hue in spring' }, 'Group chat'],
  ])('a group without a name, %s', async (_from, link, shown) => {
    Object.assign(mockParams, link);
    read.mockResolvedValue(answer('group', { title: null, context: null }));
    const view = await render(<TelegraphThread />);
    expect(['Group chat', 'Our climb', 'Hue in spring', 'Chat'].filter(name => view.queryByText(name))).toEqual([shown]);
  });

  it.each([
    ['an event chat', 'direct', { title: 'Rooftop night', context: { kind: 'event', id: 'event-1' } }, 1],
    ['a trip chat', 'trip', { title: 'Hue in spring', context: { kind: 'trip', id: 'trip-1' } }, 1],
    ['a chat of two people', 'direct', {}, 0],
  ] as const)('%s says who wrote a message where several people write', async (_kind, stored, belongs, names) => {
    mockMessages.push({ id: 'm1', senderId: 'other-0', senderName: 'Mira', threadId: 'thread', createdAt: '2026-01-05T15:00:00Z', msgType: 'text', body: 'See you there' });
    read.mockResolvedValue(answer(stored, belongs, stored === 'direct' && !names ? 1 : 2));
    const view = await render(<TelegraphThread />);
    await act(async () => {});
    expect(view.getByText('See you there')).toBeTruthy();
    expect(view.queryAllByText(/Mira/)).toHaveLength(names);
  });

  it('an event chat can be left, and has none of the controls of a group or of a chat of two people', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const leave = jest.spyOn(messaging, 'leaveThread').mockResolvedValue({ ok: true } as never);
    jest.spyOn(flags, 'useFeatureFlags').mockReturnValue({ isEnabled: (flag: string) => flag === 'telegraph_group_controls_enabled' } as never);
    read.mockResolvedValue(answer('direct', { title: 'Rooftop night', context: { kind: 'event', id: 'event-1' } }));
    const view = await render(<TelegraphThread />);
    await fireEvent.press(view.getByTestId('icon-MoreVertical'));
    for (const other of ['Group settings and members', 'Block user', 'Delete for me']) expect(view.queryByText(other)).toBeNull();
    await fireEvent.press(view.getByText('Leave group'));
    await act(async () => { await alert.mock.calls.at(-1)![2]![1]!.onPress!(); });
    expect(leave.mock.calls.map(call => call[0])).toEqual(['thread']);
    expect(router.replace).toHaveBeenCalledWith('/messages');
  });

  it('an event chat with one other person in it is not a chat with that person', async () => {
    read.mockResolvedValue(answer('direct', { title: 'Rooftop night', context: { kind: 'event', id: 'event-1' } }, 1));
    const view = await render(<TelegraphThread />);
    expect(view.getByText('Rooftop night')).toBeTruthy();
    expect(view.queryByText('Jo')).toBeNull();
    expect(view.queryByLabelText('Start voice call')).toBeNull();
  });

  it('the answer of the server wins over the link', async () => {
    Object.assign(mockParams, { threadType: 'trip', title: 'Old trip name', contextId: 'trip-old' });
    read.mockResolvedValue(answer('trip', { title: 'Hue in spring', context: { kind: 'trip', id: 'trip-1' } }));
    const view = await render(<TelegraphThread />);
    expect(view.getByText('Hue in spring')).toBeTruthy();
    expect(view.queryByText('Old trip name')).toBeNull();
    await fireEvent.press(view.getByRole('button', { name: 'View Trip' }));
    expect(router.push).toHaveBeenLastCalledWith('/trip/trip-1');
  });

  it('a trip that is closed to the person has no name and no bar, also when the link has both', async () => {
    Object.assign(mockParams, { threadType: 'trip', title: 'Hue in spring', contextId: 'trip-1' });
    read.mockResolvedValue(answer('trip', { title: null, context: { kind: 'trip', id: null } }));
    const view = await render(<TelegraphThread />);
    expect(view.getByText('Chat')).toBeTruthy();
    expect(view.queryByText('Hue in spring')).toBeNull();
    expect(view.queryByText('View Trip')).toBeNull();
  });

  it('a removed member sees nothing of it', async () => {
    Object.assign(mockParams, { threadType: 'trip', title: 'Hue in spring', contextId: 'trip-1' });
    read.mockResolvedValue({ ok: false, error: 'forbidden' });
    const view = await render(<TelegraphThread />);
    expect(view.queryByText('Hue in spring')).toBeNull();
    expect(view.queryByText('View Trip')).toBeNull();
  });

  it('a server that does not say it leaves the link as it was', async () => {
    Object.assign(mockParams, { threadType: 'trip', title: 'Hue in spring', contextId: 'trip-1' });
    read.mockResolvedValue(answer('trip', {}));
    const view = await render(<TelegraphThread />);
    expect(view.getByText('Hue in spring')).toBeTruthy();
    expect(view.getByRole('button', { name: 'View Trip' })).toBeTruthy();
  });

  it('an answer for the account before, which arrives late, names nothing', async () => {
    let finish!: (r: ReturnType<typeof answer>) => void;
    read.mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const view = await render(<TelegraphThread />);
    mockSession.userId = 'new-owner';
    mockSession.sessionRevision++;
    read.mockResolvedValue({ ok: false, error: 'forbidden' });
    await act(async () => {
      setDiscoveryViewerFromSession('new-owner');
      seedObservedOwnerSession('new-owner', 'replacement');
    });
    await view.rerender(<TelegraphThread />);
    await act(async () => { finish(answer('trip', { title: 'Hue in spring', context: { kind: 'trip', id: 'trip-1' } })); });
    expect(view.queryByText('Hue in spring')).toBeNull();
    expect(view.queryByText('View Trip')).toBeNull();
  });
});

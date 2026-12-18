import { GroupChatScreen } from '../../../components/GroupChatScreen.tsx';
import * as attachments from '../../../hooks/useMessageMediaPicker.ts';
import * as group from '../../../hooks/useGroupChat.ts';

import React from 'react';
import { expectSeparateAction } from '../../../__fixtures__/accessibilityGroup.ts';
import { render, fireEvent, act } from '@testing-library/react-native';
import { Alert, FlatList } from 'react-native';
import { router } from 'expo-router';
import { rsvpMeetup } from '../../../services/meetups.ts';
import TelegraphThread from '../../../../app/messages/[id].tsx';
import { fetchConversationProjection } from '../conversation/conversationProjection.ts';
import { fetchConversationHeader } from '../sharedContext/api.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';

import { blockUser } from '../../../services/blocks.ts';
import * as kinds from '../kinds/kindsApi.ts';
const mockBlocked = new Set<string>();
let mockPending = false;
const mockStart = jest.fn();
const mockParams: Record<string, string> = {};
const mockSession = { isAuthed: true, userId: 'viewer', sessionRevision: 1 };
const mockMessages: Record<string, unknown>[] = [];
const mockSend = jest.fn(async () => ({ ok: true }));
let mockSending = false;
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
jest.mock('../../../hooks/useMessaging', () => ({
  ...jest.requireActual('../../../hooks/useMessaging'),
  useThreadMessages: () => ({ messages: mockMessages, send: mockSend, translationRetryState: () => undefined, sending: mockSending, reload: mockNoop, notifyTyping: mockNoop, typingUserIds: [] }),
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
  expect(alert).toHaveBeenCalledWith('Error', 'Try again');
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
  };
  await open('second');
  expect(scroll).toHaveBeenCalledWith(expect.objectContaining({index:2,viewPosition:0.5}));
  await open('deleted');
  await open('missing');
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledTimes(2);
  await fireEvent.press(view.getByTestId('telegraph-open-content-drawer'));
  await fireEvent.changeText(view.getByTestId('telegraph-drawer-search-input'), 'first');
  await fireEvent(view.getByTestId('telegraph-drawer-search-input'), 'submitEditing');
  await fireEvent.press(await view.findByText('First result'));
  expect(view.queryByTestId('telegraph-content-drawer')).toBeNull();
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
  await fireEvent.press(button('Translation settings'));
  expect(view.getByText('Auto-translate messages')).toBeTruthy();
  await fireEvent.press(button('Close translation settings'));
  expect(view.queryByText('Auto-translate messages')).toBeNull();
  await fireEvent.press(button(kind === 'direct' ? 'Plan a meetup' : 'Attach media'));
  expect(view.getByText(kind === 'direct' ? 'New Meetup' : 'Photo Library')).toBeTruthy();
});

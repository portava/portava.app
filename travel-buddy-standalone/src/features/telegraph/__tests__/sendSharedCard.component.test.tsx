/**
 * D35-2 — what becomes of a place or Compass card that was not sent.
 *
 * The outbox is the real engine over a store in memory; only the network and
 * the account are synthetic. A refusal leaves nothing behind, because the chat
 * would draw it as a failed message. A connection failure keeps the one message
 * that will be sent later, and the traveler is not asked to share it again.
 */
import React from 'react';
import { Alert, Platform } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { MessageOutbox } from '../outbox/engine.ts';
import type { OutboxEntry } from '../outbox/types.ts';

const mockOwner = { ownerId: 'me', sessionId: 's', isCurrent: () => true };
let mockEntries: OutboxEntry[] = [];
const storage = {
  read: async () => mockEntries.map((entry) => ({ ...entry })),
  put: async (entry: OutboxEntry) => { mockEntries = [...mockEntries.filter((e) => e.clientId !== entry.clientId), entry]; },
  remove: async (_owner: unknown, clientId: string) => { mockEntries = mockEntries.filter((e) => e.clientId !== clientId); },
  clearOwner: async () => { mockEntries = []; },
};
let now = 1_000_000;
const mockOutbox = new MessageOutbox<any>(storage as any, () => now);
const mockPost = jest.fn();
let mockEncrypt = async (body: string): Promise<object> => ({ ciphertext: `sealed:${body.length}` });
const mockSend = (threadId: string, body: string, { clientId, msgType, subtype, isE2ee = false }: any) => mockOutbox.submit(mockOwner,
  { clientId, threadId, display: { body, msgType, subtype, replyToId: null, isE2ee } as any }, async () => ({ ...(isE2ee ? await mockEncrypt(body) : { body }), clientId }), mockPost);
/** What the server says about the chat; null is no answer. */
let mockIsE2ee: boolean | null = false;
// NOTE: intentional stub — the capabilities route; the real module imports Supabase.
jest.mock('../conversation/conversationProjection.ts', () => ({ fetchConversationProjection: jest.fn(async () => mockIsE2ee === null ? null : { conversation: { isE2ee: mockIsE2ee } }) }));
// NOTE: intentional stub — the post may be shared; only sending it is tested.
jest.mock('../../../services/posts.ts', () => ({ capturePostShare: () => ({ check: async () => true, isCurrent: () => true }) }));
// NOTE: the native safe-area provider is unavailable in the test renderer.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stub — its own suite covers saving a post.
jest.mock('../../../components/PostSaveDestinationPanel.tsx', () => ({ PostSaveDestinationPanel: () => null }));
// NOTE: intentional stub — the real module imports Supabase; the outbox above is the real one.
jest.mock('../../../services/messaging.ts', () => ({
  sendMessage: (...args: [string, string, any]) => mockSend(...args),
  cancelPendingMessage: (clientId: string) => mockOutbox.cancel(mockOwner, clientId),
  getMyThreads: async () => ({ ok: true, data: { threads: [{ id: 'chat', title: 'Cebu crew', threadType: 'group', otherMembers: [], unreadCount: 0 }] } }),
  openDirectThread: jest.fn(),
}));
// NOTE: intentional stub — no traveler search in this test.
jest.mock('../../../services/follows.ts', () => ({ searchUsers: jest.fn() }));
// NOTE: intentional stub — only the address that is opened matters.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
// NOTE: intentional stub — no account session.
jest.mock('../../../lib/supabase.ts', () => ({ supabase: null, isSupabaseConfigured: false }));

import { router } from 'expo-router';
import { DiscoveryShareSheet } from '../../../components/DiscoveryShareSheet.tsx';
import { ShareSheet } from '../../../components/ShareSheet.tsx';
import { CHAT_NOT_CHECKED, keptBack, sendSharedCard } from '../sharing/sendSharedCard.ts';
import { newMeetupIntoChat } from '../sharing/newMeetupIntoChat.ts';
import { tellNotSent } from '../sharing/tellNotSent.ts';
import { encryptedShareText } from '../sharing/encryptedShareText.ts';
import { fetchConversationProjection } from '../conversation/conversationProjection.ts';
import { E2eeSendBlockedError } from '../../../lib/e2ee/threadCrypto.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { searchUsers } from '../../../services/follows.ts';
import { openDirectThread } from '../../../services/messaging.ts';

const REFUSED = { ok: false, data: null, errorKind: 'invalid_payload', retryable: false, reason: 'card_source_required', message: "This can't be shared in a chat yet." };
const OFFLINE = { ok: false, data: null, errorKind: 'network_unreachable', retryable: true };
const UNCHECKED = { ok: false, data: null, errorKind: 'db_error', retryable: true };
const BLOCKED = { ok: false, data: null, errorKind: 'forbidden', retryable: false };

beforeEach(() => { mockEntries = []; mockPost.mockReset(); jest.mocked(router.push).mockReset(); now = 1_000_000; mockIsE2ee = false; setDiscoveryViewerFromSession('me'); });

it('a refused card is removed from the device and the reason is said', async () => {
  mockPost.mockResolvedValue(REFUSED);
  expect(await sendSharedCard('chat', '{}', { msgType: 'system', subtype: 'compass_card' })).toEqual({ state: 'refused', title: "Couldn't share", message: REFUSED.message });
  expect(mockEntries).toEqual([]);
});

it.each([['no connection', OFFLINE], ['the source could not be checked', UNCHECKED]])(
  '%s: one message stays, and is sent once by the open chat', async (_name, failure) => {
    mockPost.mockResolvedValueOnce(failure);
    expect((await sendSharedCard('chat', '{}', { msgType: 'system', subtype: 'discovery_card' })).state).toBe('waiting');
    expect(mockEntries).toHaveLength(1);
    mockPost.mockResolvedValue({ ok: true, data: { id: 'server' } });
    now += 600_000;
    expect(await mockOutbox.replay(mockOwner, mockPost, 'chat')).toBe(1);
    expect(mockEntries).toEqual([]);
    expect(new Set(mockPost.mock.calls.map(([entry]) => entry.clientId)).size).toBe(1);
  });

it('any other refusal asks for another try and keeps its entry (control)', async () => {
  mockPost.mockResolvedValue(BLOCKED);
  expect(await sendSharedCard('chat', '{}', { msgType: 'system', subtype: 'discovery_card' })).toEqual({ state: 'failed', title: 'Could not send', message: 'Something went wrong. Please try again.' });
  expect(mockEntries).toHaveLength(1);
});

it.each([
  ['refused', REFUSED, "Couldn't share", REFUSED.message, false],
  ['waiting for the connection', OFFLINE, 'Not sent yet', expect.stringContaining("You don't need to share it again."), true],
  ['failed', BLOCKED, 'Could not send', 'Something went wrong. Please try again.', false],
])('the share sheet says when a card is %s', async (_name, result, title, message, closes) => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  mockPost.mockResolvedValue(result);
  const onClose = jest.fn();
  await render(<DiscoveryShareSheet visible onClose={onClose}
    item={{ sourceId: '00000000-0000-4000-8000-000000000001', sourceType: 'event', title: 'Walk', category: 'event', city: 'Cebu' }} />);
  await fireEvent.press(await screen.findByText('Cebu crew'));
  await fireEvent.press(screen.getByRole('button', { name: /send/i }));
  await waitFor(() => expect(alert.mock.calls[0]?.slice(0, 2)).toEqual([title, message]));
  const open = alert.mock.calls[0]![2]?.find((button) => button.text === 'Open chat');
  expect(Boolean(open)).toBe(closes);
  open?.onPress?.();
  expect(jest.mocked(router.push).mock.calls).toEqual(closes ? [['/messages/chat']] : []);
  expect(onClose).toHaveBeenCalledTimes(closes ? 1 : 0);
  alert.mockRestore();
});

it.each([
  ['no connection', OFFLINE, 'The connection was interrupted. It is saved on this device. Open the chat once you are connected and it will try again.', 'Keep this chat open and it will try again once you are connected.'],
  ['a pause of four minutes', { ok: false, data: null, errorKind: 'rate_limited', retryable: true, retryAfterSeconds: 200 }, 'You are sending too fast. It is saved on this device. Open the chat in about 4 min and it will try again.', 'Keep this chat open and it will try again in about 4 min.'],
  ['a pause of unknown length', { ok: false, data: null, errorKind: 'rate_limited', retryable: true, retryAfterSeconds: null }, 'You are sending too fast. It is saved on this device. Open the chat in a minute and it will try again.', 'Keep this chat open and it will try again in a minute.'],
  ['a server that could not answer', UNCHECKED, 'Rumazi could not send it right now. It is saved on this device. Open the chat in a little while and it will try again.', 'Keep this chat open and it will try again in a little while.'],
])('%s: the words are true for the cause and say that the chat has to be open', async (_name, failure, elsewhere, inChat) => {
  mockPost.mockResolvedValue(failure);
  const kind = { msgType: 'system', subtype: 'discovery_card' } as const;
  expect(await sendSharedCard('chat', '{}', kind)).toEqual({ state: 'waiting', title: 'Not sent yet', message: `${elsewhere} You don't need to share it again.` });
  expect(await sendSharedCard('chat', '{}', kind, { chatOpen: true })).toMatchObject({ message: expect.stringContaining(inChat) });
});

const PLACE_ID = '00000000-0000-4000-8000-000000000001';
const place = { sourceId: `db/${PLACE_ID}`, sourceType: 'place', title: 'Quiet  bay', category: 'beach', city: 'Cebu' } as const;
const sheets = {
  'a place': (onClose = jest.fn()) => <DiscoveryShareSheet visible onClose={onClose} item={place} />,
  'a post': (onClose = jest.fn(), onShareSuccess = jest.fn()) => <ShareSheet visible postId={PLACE_ID} onClose={onClose} onShareSuccess={onShareSuccess} />,
  'a link': (onClose = jest.fn(), onShareSuccess = jest.fn()) => <ShareSheet visible canonicalLink={{ url: 'https://rumazi.com/shared-moments/x', title: 'Share moment' }} onClose={onClose} onShareSuccess={onShareSuccess} />,
};
type Sheet = keyof typeof sheets;
async function pressSend(sheet: Sheet, ...props: [jest.Mock?, jest.Mock?]) {
  await render(sheets[sheet](...props));
  if (sheet !== 'a place') await fireEvent.press(screen.getByText('Send in a chat'));
  await fireEvent.press(await screen.findByText('Cebu crew'));
  // Not awaited: the press ends only when the send has ended.
  void fireEvent.press(sheet === 'a place' ? screen.getByRole('button', { name: /send/i }) : screen.getByText('Send'));
}

describe('CB80: every sheet says the same true thing', () => {
  let alert: jest.SpyInstance;
  beforeEach(() => { alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined); });
  afterEach(() => alert.mockRestore());

  it.each<[Sheet]>([['a post'], ['a link']])('%s that is stored is not to be shared again, and its chat is offered', async (sheet) => {
    mockPost.mockResolvedValue(OFFLINE);
    const onClose = jest.fn(); const shared = jest.fn();
    await pressSend(sheet, onClose, shared);
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(alert.mock.calls[0]!.slice(0, 2)).toEqual(['Not sent yet', expect.stringContaining("You don't need to share it again.")]);
    alert.mock.calls[0]![2].find((button: any) => button.text === 'Open chat').onPress();
    expect(router.push).toHaveBeenCalledWith('/messages/chat');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(shared).not.toHaveBeenCalled(); // it is counted as a share only when it was sent
    expect(mockEntries).toHaveLength(1);
  });

  it('a post the chat will never take is taken off the device with the reason', async () => {
    mockPost.mockResolvedValue(REFUSED);
    await pressSend('a post');
    await waitFor(() => expect(alert.mock.calls).toEqual([["Couldn't share", REFUSED.message]]));
    expect(mockEntries).toEqual([]);
  });

  it('a request that ended after the card was stored is called waiting, not failed', async () => {
    // As after a token that could not be renewed: the entry stays queued and goes out later.
    const isCurrent = jest.spyOn(mockOwner, 'isCurrent');
    mockPost.mockImplementation(async () => { isCurrent.mockReturnValue(false); return OFFLINE; });
    expect((await sendSharedCard('chat', '{}', { msgType: 'system', subtype: 'post_card' })).state).toBe('waiting');
    isCurrent.mockRestore();
    expect(mockEntries).toEqual([expect.objectContaining({ state: 'queued' })]);
  });

  it('"Open chat" does nothing once another person uses the phone', async () => {
    mockPost.mockResolvedValue(OFFLINE);
    await pressSend('a place');
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    await act(async () => { setDiscoveryViewerFromSession('somebody-else'); });
    alert.mock.calls[0]![2].find((button: any) => button.text === 'Open chat').onPress();
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe('CB81: the sheet is closed while the card is on its way', () => {
  let alert: jest.SpyInstance; let finish: (value: unknown) => void;
  beforeEach(() => {
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    mockPost.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  });
  afterEach(() => alert.mockRestore());
  async function closeMeanwhile(sheet: Sheet, result: unknown, meanwhile = () => {}) {
    const onClose = jest.fn();
    await pressSend(sheet, onClose);
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getAllByLabelText('Close share sheet').at(-1)!);
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => { meanwhile(); finish(result); });
    await act(async () => {});
  }

  it.each<[Sheet, string, unknown, string]>([
    ['a place', 'refused', REFUSED, "Couldn't share"], ['a place', 'waiting', OFFLINE, 'Not sent yet'], ['a place', 'failed', BLOCKED, 'Could not send'],
    ['a post', 'refused', REFUSED, "Couldn't share"], ['a post', 'waiting', OFFLINE, 'Not sent yet'], ['a post', 'failed', BLOCKED, 'Could not send'],
  ])('%s, %s: the person hears it once', async (sheet, _name, result, title) => {
    await closeMeanwhile(sheet, result);
    expect(alert.mock.calls.map(([said]) => said)).toEqual([title]);
  });

  it.each<[Sheet]>([['a place'], ['a post']])('%s: still said after a mute elsewhere, which only makes Discovery read again', async (sheet) => {
    await closeMeanwhile(sheet, REFUSED, () => invalidateDiscoveryCaches());
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it.each<[Sheet]>([['a place'], ['a post']])('%s: another account on the same phone hears nothing', async (sheet) => {
    await closeMeanwhile(sheet, REFUSED, () => setDiscoveryViewerFromSession('somebody-else'));
    expect(alert).not.toHaveBeenCalled();
  });

  it('CONTROL: one that was sent needs no word', async () => {
    await closeMeanwhile('a place', { ok: true, data: { id: 'server' } });
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('CB83: a chat that is encrypted', () => {
  let alert: jest.SpyInstance;
  beforeEach(() => { alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined); mockPost.mockResolvedValue({ ok: true, data: { id: 'server' } }); mockIsE2ee = true; });
  afterEach(() => { alert.mockRestore(); mockEncrypt = async (body) => ({ ciphertext: `sealed:${body.length}` }); });

  it('gets the place as an encrypted link, and no plain copy of anything', async () => {
    const seal = jest.fn(mockEncrypt); mockEncrypt = seal;
    await render(sheets['a place']());
    await fireEvent.changeText(screen.getByPlaceholderText('Add a note (optional)…'), 'Tonight?');
    await fireEvent.press(await screen.findByText('Cebu crew'));
    await fireEvent.press(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Sent!', expect.any(String)));
    expect(seal.mock.calls).toEqual([[`Tonight?\nQuiet bay\nhttps://rumazi.com/place/${PLACE_ID}`]]);
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost.mock.calls[0][0].payload).toEqual({ ciphertext: expect.stringMatching(/^sealed:/), clientId: expect.any(String) });
  });

  it('refuses a card it cannot send encrypted before anything leaves the phone', async () => {
    expect(await sendSharedCard('chat', '{}', { msgType: 'system', subtype: 'compass_card' }, { encryptedText: () => encryptedShareText(null, 'x') }))
      .toMatchObject({ state: 'refused', message: expect.stringContaining('Nothing was sent.') });
    expect(mockPost).not.toHaveBeenCalled(); expect(mockEntries).toEqual([]);
  });

  it('says why when this device cannot encrypt, and keeps nothing to send later', async () => {
    mockEncrypt = async () => { throw new E2eeSendBlockedError('no_group_state', 'This device cannot read this encrypted conversation yet. Your message was not sent.'); };
    await pressSend('a place');
    await waitFor(() => expect(alert.mock.calls).toEqual([['Could not send', 'This device cannot read this encrypted conversation yet. Your message was not sent.']]));
    expect(mockPost).not.toHaveBeenCalled(); expect(mockEntries).toEqual([]);
  });

  it.each<[Sheet]>([['a place'], ['a post']])('%s: nothing is sent while it is unknown whether the chat is encrypted', async (sheet) => {
    mockIsE2ee = null;
    await pressSend(sheet);
    await waitFor(() => expect(alert.mock.calls).toEqual([['Could not send', expect.stringContaining('nothing was sent')]]));
    expect(mockPost).not.toHaveBeenCalled(); expect(mockEntries).toEqual([]);
  });

  it('CONTROL: does not ask when the chat list already said it, so an offline share can still wait', async () => {
    jest.mocked(fetchConversationProjection).mockClear();
    await sendSharedCard('chat', '{}', { msgType: 'system', subtype: 'discovery_card' }, { encrypted: false });
    expect(fetchConversationProjection).not.toHaveBeenCalled();
    expect(mockPost.mock.calls[0][0].payload).toMatchObject({ body: '{}' });
  });
});

describe('CB91: a refusal that another try cannot change', () => {
  const NOT_ALLOWED = { ok: false, data: null, errorKind: 'forbidden', retryable: false, message: 'You cannot message this user' };

  it("says the server's own sentence and where the message is, and does not ask for another try", async () => {
    mockPost.mockResolvedValue(NOT_ALLOWED);
    const sent = await sendSharedCard('chat', 'hello', {});
    expect(sent).toEqual({ state: 'refused', title: 'Could not send', message: 'You cannot message this user. It stays in the chat as a message that was not sent.' });
    expect(JSON.stringify(sent)).not.toMatch(/try again/i);
    expect(mockEntries).toEqual([expect.objectContaining({ state: 'blocked' })]); // as the words say
  });

  it('also when the code of the refusal is one the app does not know', async () => {
    mockPost.mockResolvedValue({ ...NOT_ALLOWED, errorKind: 'db_error', refused: true, message: 'Your access to this trip is read only.' });
    expect(await sendSharedCard('chat', 'hello', {})).toMatchObject({ state: 'refused', message: 'Your access to this trip is read only. It stays in the chat as a message that was not sent.' });
  });

  it('somebody who may not write in the chat is not asked to try again', async () => {
    const closed = (over = {}) => ({ degraded: false, capabilities: { canSendMessage: false }, conversation: { isE2ee: null, degraded: false }, ...over });
    jest.mocked(fetchConversationProjection).mockResolvedValueOnce(closed() as never).mockResolvedValueOnce(closed() as never).mockResolvedValueOnce(closed({ degraded: true }) as never);
    const words = { state: 'refused', title: 'Could not send', message: "You can't send messages in this chat, so nothing was sent." };
    expect(await keptBack('chat')).toEqual(words); // voice, GIF, place, note, reply to a Highlight
    expect(await sendSharedCard('chat', 'https://portava.app/x', {})).toEqual(words);
    expect(await keptBack('chat')).toEqual(CHAT_NOT_CHECKED); // CONTROL: the server could not read it either
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('CONTROL: a refusal without a sentence of its own stays general', async () => {
    mockPost.mockResolvedValue({ ...NOT_ALLOWED, message: 'API 403' });
    expect(await sendSharedCard('chat', 'hello', {})).toMatchObject({ state: 'failed', message: 'Something went wrong. Please try again.' });
  });
});

describe('CB92: Discovery is read again while a share is on its way', () => {
  let alert: jest.SpyInstance; let finish: (value: unknown) => void;
  beforeEach(() => {
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    mockPost.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  });
  afterEach(() => alert.mockRestore());

  it.each<[Sheet]>([['a place'], ['a post'], ['a link']])('%s: the open sheet keeps its choice, cannot send twice, and says "Sent!" once', async (sheet) => {
    const onClose = jest.fn(); const shared = jest.fn();
    await pressSend(sheet, onClose, shared);
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    await act(async () => { invalidateDiscoveryCaches(); });
    expect(screen.getByText('Cebu crew')).toBeTruthy(); // not back at the start
    for (const button of screen.queryAllByRole('button', { name: /send/i })) void fireEvent.press(button);
    await act(async () => {});
    expect(mockPost).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ ok: true, data: { id: 'server' } }); });
    await waitFor(() => expect(alert.mock.calls.map(([said]) => said)).toEqual(['Sent!']));
    expect(onClose).toHaveBeenCalledTimes(1);
    if (sheet !== 'a place') expect(shared).toHaveBeenCalledTimes(1);
  });

  it.each<[Sheet]>([['a place'], ['a post']])('%s: after a failure the same sheet can send again', async (sheet) => {
    await pressSend(sheet);
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    await act(async () => { invalidateDiscoveryCaches(); });
    await act(async () => { finish(BLOCKED); });
    await waitFor(() => expect(alert.mock.calls.map(([said]) => said)).toEqual(['Could not send']));
    void fireEvent.press(sheet === 'a place' ? screen.getByRole('button', { name: /send/i }) : screen.getByText('Send'));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
  });

  const SEARCH = 'Search chats or find someone…';
  const bob = { id: 'bob', username: 'bob', displayName: 'Bob', avatarUrl: null };

  it.each<[Sheet]>([['a place'], ['a post']])('%s: the person who was found is still there after a failure', async (sheet) => {
    jest.mocked(searchUsers).mockResolvedValue({ ok: true, data: [bob] } as any);
    jest.mocked(openDirectThread).mockResolvedValue({ ok: true, data: { threadId: 'dm', created: false } });
    await render(sheets[sheet]());
    if (sheet !== 'a place') await fireEvent.press(screen.getByText('Send in a chat'));
    await fireEvent.changeText(screen.getByPlaceholderText(SEARCH), 'bob');
    void fireEvent.press(await screen.findByText('@bob'));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    await act(async () => { invalidateDiscoveryCaches(); });
    await act(async () => { finish(BLOCKED); });
    void fireEvent.press(await screen.findByText('@bob'));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/^No (people|results)/)).toBeNull();
  });

  it.each<[Sheet]>([['a place'], ['a post']])('%s: a search during a send does not unlock Send', async (sheet) => {
    await pressSend(sheet);
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    const field = screen.getByPlaceholderText(SEARCH);
    expect(field.props.editable).toBe(false);
    await act(async () => { field.props.onChangeText('ceb'); }); // a keystroke that was already on its way
    if (sheet !== 'a place') await fireEvent.press(screen.getByLabelText('Back'));
    await fireEvent.press(screen.getByText('Cebu crew'));
    for (const button of [...screen.queryAllByRole('button', { name: /send/i }), ...screen.queryAllByText('Send')]) void fireEvent.press(button);
    await act(async () => {});
    expect(mockPost).toHaveBeenCalledTimes(1);
    await act(async () => { finish(BLOCKED); });
    expect(screen.getByPlaceholderText(SEARCH).props.editable).toBe(true);
  });

  it.each<[Sheet]>([['a place'], ['a post']])('CONTROL: %s: a sheet the person closed stays silent, also after a mute', async (sheet) => {
    const onClose = jest.fn();
    await pressSend(sheet, onClose);
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getAllByLabelText('Close share sheet').at(-1)!);
    await act(async () => { invalidateDiscoveryCaches(); });
    await act(async () => { finish({ ok: true, data: { id: 'server' } }); });
    expect(alert).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('CB93: a card that waits in the chat that is open', () => {
  let alert: jest.SpyInstance;
  beforeEach(() => { alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined); mockPost.mockResolvedValue(OFFLINE); });
  afterEach(() => alert.mockRestore());
  const share = async (chatOpen: () => boolean) => {
    const sent = await sendSharedCard('chat', '{}', { msgType: 'system', subtype: 'compass_card' }, { chatOpen });
    if (sent.state !== 'sent') tellNotSent(sent, 'chat');
    return alert.mock.calls[0]!;
  };

  it('is told without an offer to open that chat a second time', async () => {
    const [, message, buttons] = await share(() => true);
    expect(message).toContain('Keep this chat open');
    expect(buttons).toBeUndefined();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('CONTROL: the chat was left meanwhile, so it is offered', async () => {
    const [, message, buttons] = await share(() => false);
    expect(message).toContain('Open the chat');
    buttons.find((button: any) => button.text === 'Open chat').onPress();
    expect(router.push).toHaveBeenCalledWith('/messages/chat');
  });
});

describe('a meetup planned in a chat that is encrypted, or not known not to be', () => {
  const meetup = { title: 'Dinner', locationName: 'An Thuong' };
  const CARD = JSON.stringify({ type: 'meetup_card', meetupId: 'm1', title: 'Dinner' });
  const plan = (encrypted: boolean | null) => newMeetupIntoChat('chat', CARD, meetup, { encrypted, chatOpen: () => true });
  let alert: jest.SpyInstance;
  beforeEach(() => { alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined); mockPost.mockResolvedValue({ ok: true, data: { id: 'server' } }); });
  afterEach(() => alert.mockRestore());

  it('goes there in words and encrypted, never as a card', async () => {
    await plan(true);
    expect(mockPost.mock.calls.map(([entry]) => [entry.payload.ciphertext, 'body' in entry.payload, entry.display.body])).toEqual([[expect.stringContaining('sealed:'), false, 'Meetup: Dinner\nAn Thuong']]);
    expect(alert).not.toHaveBeenCalled();
  });

  it('goes there as the card once the server says that the chat is not encrypted', async () => {
    await plan(null);
    expect(mockPost.mock.calls.map(([entry]) => entry.payload.body)).toEqual([CARD]);
  });

  it('without an answer nothing is sent, and nobody is asked to plan it again', async () => {
    mockIsE2ee = null;
    await plan(null);
    expect(mockPost).not.toHaveBeenCalled();
    expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual([['Meetup created', 'The message about it was not sent to this chat. You can find the meetup under Meetups.']]);
  });

  it('one that waits says so', async () => {
    mockPost.mockResolvedValue(OFFLINE);
    await plan(true);
    expect(alert.mock.calls[0]![0]).toBe('Not sent yet');
  });
});

it('what became of a share is told on web too, where Alert.alert is an empty function', () => {
  const os = jest.replaceProperty(Platform, 'OS', 'web');
  const real = { alert: window.alert, confirm: window.confirm };
  const says = jest.fn();
  const asks = jest.fn(() => false);
  Object.assign(window, { alert: says, confirm: asks });
  try {
    tellNotSent({ state: 'failed', title: "Couldn't share", message: 'Nothing was sent.' }, 'chat');
    expect(says.mock.calls).toEqual([["Couldn't share\nNothing was sent."]]);
    tellNotSent({ state: 'waiting', title: 'Not sent yet', message: 'It waits.' }, 'chat');
    expect(asks.mock.calls).toEqual([['Not sent yet\nIt waits.\n\nOK: Open chat\nCancel: Not now']]);
  } finally { Object.assign(window, real); os.restore(); }
});

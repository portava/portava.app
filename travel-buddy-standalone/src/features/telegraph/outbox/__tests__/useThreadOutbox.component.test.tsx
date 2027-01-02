/**
 * D35-2 — a card that waited for the connection and is then refused.
 *
 * The outbox is the real engine over a store in memory; only the network and
 * the account are synthetic. The refused card leaves the device and the chat,
 * and the person reads why, without the chat turning into an error screen.
 */
import { Alert, AppState } from 'react-native';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { MessageOutbox } from '../engine.ts';
import type { OutboxEntry } from '../types.ts';

const mockOwner = { ownerId: 'me', sessionId: 's', isCurrent: () => true, invalidate: () => undefined };
let entries: OutboxEntry[] = [];
const storage = {
  read: async () => entries.map((entry) => ({ ...entry })),
  put: async (entry: OutboxEntry) => { entries = [...entries.filter((e) => e.clientId !== entry.clientId), entry]; },
  remove: async (_owner: unknown, clientId: string) => { entries = entries.filter((e) => e.clientId !== clientId); },
  clearOwner: async () => { entries = []; },
};
const mockOutbox = new MessageOutbox<any>(storage as any);
const mockPost = jest.fn(); const mockSend = (threadId: string, body: string, { clientId, msgType, subtype }: any) => mockOutbox.submit(mockOwner, { clientId, threadId, display: { body, msgType, subtype, replyToId: null, isE2ee: false } }, async () => ({ clientId }), mockPost);
// NOTE: intentional stub — the real module opens secure storage; the engine above is the real one.
jest.mock('../runtime.ts', () => ({ get messageOutbox() { return mockOutbox; } }));
// NOTE: intentional stub — the real module imports Supabase.
jest.mock('../../../../services/messaging.ts', () => ({ postOutboxEntry: (entry: unknown) => mockPost(entry), sendMessage: (...args: [string, string, any]) => mockSend(...args), cancelPendingMessage: (clientId: string) => mockOutbox.cancel(mockOwner, clientId) }));
// NOTE: intentional stub — the chat is known to be plain; the real module imports Supabase.
jest.mock('../../conversation/conversationProjection.ts', () => ({ fetchConversationProjection: async () => ({ conversation: { isE2ee: false } }) }));
// NOTE: intentional stub — no account session.
jest.mock('../../../../services/messagingOwnerRequest.ts', () => ({ captureMessagingLogin: () => mockOwner }));

import { useThreadOutbox } from '../useThreadOutbox.ts'; import { sendSharedCard } from '../../sharing/sendSharedCard.ts'; import { recoverPendingMessages, withoutPendingMessages } from '../pendingMessages.ts';

const waiting = (clientId: string, subtype: string | null): OutboxEntry => ({
  clientId, threadId: 'chat', ownerId: 'me', sessionId: 's', createdAt: '2027-01-01T00:00:00.000Z', payload: { clientId },
  display: { body: '{}', msgType: subtype ? 'system' : 'text', subtype, replyToId: null, isE2ee: false }, attempts: 1, nextAttemptAt: 0, state: 'retryable',
});
const REFUSED = { ok: false, data: null, errorKind: 'invalid_payload', retryable: false, reason: 'card_source_required', message: "This can't be shared in a chat yet." };
let alert: jest.SpyInstance;
Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
beforeEach(() => { mockPost.mockReset(); alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined); });
afterEach(() => alert.mockRestore());

async function open() {
  const calls = { recovered: jest.fn(), replayed: jest.fn(), failed: jest.fn(), refused: jest.fn() };
  const view = await renderHook(() => useThreadOutbox('chat', 'me', calls.recovered, calls.replayed, calls.failed, calls.refused));
  return { calls, view };
}

it('leaves the device and the chat, says why once, and does not stop the messages after it', async () => {
  entries = [waiting('card', 'compass_card'), waiting('words', null)];
  mockPost.mockImplementation(async (entry: OutboxEntry) => entry.clientId === 'card' ? REFUSED : { ok: true, data: { id: 'server' } });
  const { calls, view } = await open();
  await waitFor(() => expect(calls.refused).toHaveBeenCalledWith(['card']));
  expect(alert.mock.calls).toEqual([["Couldn't share", REFUSED.message]]);
  expect(calls.replayed).toHaveBeenCalledTimes(1);
  expect(calls.failed).not.toHaveBeenCalled();
  expect(entries).toEqual([]);
  await view.unmount();
});

it('CONTROL: any other refusal keeps the message in the chat, as a failed one', async () => {
  entries = [waiting('card', 'compass_card')];
  mockPost.mockResolvedValue({ ok: false, data: null, errorKind: 'forbidden', retryable: false });
  const { calls, view } = await open();
  await waitFor(() => expect(entries[0].state).toBe('blocked'));
  await act(async () => {});
  expect(calls.refused).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
  await view.unmount();
});

const blocked = (clientId: string, failureReason?: string): OutboxEntry => ({ ...waiting(clientId, 'compass_card'), state: 'blocked', failure: 'Not in a chat.', failureReason });

it('a card that was refused before the chat was left is taken back when it opens again', async () => {
  entries = [blocked('left', 'card_source_required')];
  const { calls, view } = await open();
  await waitFor(() => expect(calls.refused).toHaveBeenCalledWith(['left']));
  expect(alert.mock.calls).toEqual([["Couldn't share", 'Not in a chat.']]);
  expect(calls.recovered).toHaveBeenCalledWith([]);
  expect(mockPost).not.toHaveBeenCalled();
  expect(entries).toEqual([]);
  await view.unmount();
});

it('leaving while the message after the card is still on its way loses nothing: the next visit takes the card back', async () => {
  entries = [waiting('stranded', 'compass_card'), waiting('words', null)];
  let finish!: (value: unknown) => void;
  let live = true;
  const isCurrent = jest.spyOn(mockOwner, 'isCurrent').mockImplementation(() => live);
  const invalidate = jest.spyOn(mockOwner, 'invalidate').mockImplementation(() => { live = false; return undefined; });
  mockPost.mockImplementation((entry: OutboxEntry) => entry.clientId === 'stranded' ? Promise.resolve(REFUSED) : new Promise((resolve) => { finish = resolve; }));
  const first = await open();
  await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
  await first.view.unmount();
  await act(async () => { finish({ ok: true, data: { id: 'server' } }); });
  expect(alert).not.toHaveBeenCalled();
  expect(entries.find((entry) => entry.clientId === 'stranded')).toMatchObject({ state: 'blocked', failureReason: 'card_source_required' });
  live = true;
  const second = await open();
  await waitFor(() => expect(second.calls.refused).toHaveBeenCalledWith(['stranded']));
  expect(alert).toHaveBeenCalledTimes(1);
  await second.view.unmount();
  isCurrent.mockRestore(); invalidate.mockRestore();
});

it('a message the server took after the chat was left is not sent again, and nothing new goes out from a chat that is closed', async () => {
  entries = [waiting('first', null), { ...waiting('second', null), createdAt: '2027-01-01T00:00:01.000Z' }];
  let finish!: (value: unknown) => void;
  let live = true;
  const isCurrent = jest.spyOn(mockOwner, 'isCurrent').mockImplementation(() => live);
  const invalidate = jest.spyOn(mockOwner, 'invalidate').mockImplementation(() => { live = false; return undefined; });
  mockPost.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValue({ ok: true, data: { id: 'server-2' } });
  const left = await open();
  await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
  await left.view.unmount();
  await act(async () => { finish({ ok: true, data: { id: 'server-1' } }); });
  expect(entries.map((entry) => entry.clientId)).toEqual(['second']);
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(left.calls.replayed).not.toHaveBeenCalled();
  live = true;
  const back = await open();
  await waitFor(() => expect(back.calls.replayed).toHaveBeenCalledTimes(1));
  expect(mockPost.mock.calls.map(([entry]) => entry.clientId)).toEqual(['first', 'second']);
  await back.view.unmount();
  isCurrent.mockRestore(); invalidate.mockRestore();
});

it('CONTROL: an entry of an older app version, blocked without a reason, still loads as a failed message', async () => {
  entries = [blocked('old')];
  const { calls, view } = await open();
  await waitFor(() => expect(calls.recovered).toHaveBeenCalledWith([expect.objectContaining({ clientId: 'old', deliveryStatus: 'failed' })]));
  expect(calls.refused).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
  expect(entries).toHaveLength(1);
  await view.unmount();
});

it('a refused card that cannot be erased yet is told once, stays out of the chat, and is erased later', async () => {
  entries = [blocked('locked', 'card_source_required')];
  const remove = jest.spyOn(storage, 'remove').mockRejectedValueOnce(new Error('locked'));
  const first = await open();
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
  await first.view.unmount();
  expect(entries).toHaveLength(1);
  const second = await open();
  await waitFor(() => expect(entries).toEqual([]));
  expect(alert).toHaveBeenCalledTimes(1);
  await second.view.unmount();
  remove.mockRestore();
});

describe('the chat looks at the outbox while the share is still being sent', () => {
  async function during(result: unknown) {
    entries = [];
    let finish!: (value: unknown) => void;
    mockPost.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const share = sendSharedCard('chat', '{}', { msgType: 'system', subtype: 'compass_card' }, { chatOpen: true });
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    let rows: any[] = [];
    const calls = { replayed: jest.fn(), failed: jest.fn() };
    const view = await renderHook(() => useThreadOutbox('chat', 'me', (held) => { rows = recoverPendingMessages(rows, held); }, calls.replayed, calls.failed, (ids) => { rows = withoutPendingMessages(rows, ids); }));
    await waitFor(() => expect(rows).toHaveLength(1));
    expect(rows[0].deliveryStatus).toBe('sending');
    let sent: any;
    await act(async () => { finish(result); sent = await share; });
    await act(async () => {});
    expect(mockPost).toHaveBeenCalledTimes(1);
    await view.unmount();
    return { sent, rows, calls };
  }

  it('refused: no row stays, and only the sender says why', async () => {
    const { sent, rows } = await during(REFUSED);
    expect(sent.state).toBe('refused');
    expect(rows).toEqual([]);
    expect(entries).toEqual([]);
    expect(alert).not.toHaveBeenCalled();
  });

  it('not sent for now: the row says so', async () => {
    const { sent, rows } = await during({ ok: false, data: null, errorKind: 'db_error', retryable: true });
    expect(sent.state).toBe('waiting');
    expect(rows.map((row) => row.deliveryStatus)).toEqual(['failed']);
  });

  it('accepted: the row stays until the chat has read the message from the server', async () => {
    const { sent, rows, calls } = await during({ ok: true, data: { id: 'server' } });
    expect(sent.state).toBe('sent');
    expect(rows).toHaveLength(1);
    expect(calls.replayed).toHaveBeenCalledTimes(1);
  });
});

it('dropping rows the device no longer holds never drops one the server confirmed', () => {
  const row = (clientId: string, deliveryStatus?: string) => ({ id: clientId, clientId, deliveryStatus }) as any;
  const rows = [row('a', 'failed'), row('b', 'sending'), row('c', 'sent'), row('d')];
  expect(withoutPendingMessages(rows, ['a', 'b', 'c', 'd']).map((m) => m.clientId)).toEqual(['c', 'd']);
});

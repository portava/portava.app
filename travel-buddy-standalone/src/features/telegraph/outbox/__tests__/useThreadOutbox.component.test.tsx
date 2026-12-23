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
const mockPost = jest.fn();
// NOTE: intentional stub — the real module opens secure storage; the engine above is the real one.
jest.mock('../runtime.ts', () => ({ get messageOutbox() { return mockOutbox; } }));
// NOTE: intentional stub — the real module imports Supabase.
jest.mock('../../../../services/messaging.ts', () => ({ postOutboxEntry: (entry: unknown) => mockPost(entry) }));
// NOTE: intentional stub — no account session.
jest.mock('../../../../services/messagingOwnerRequest.ts', () => ({ captureMessagingOwnerRequest: () => mockOwner }));

import { useThreadOutbox } from '../useThreadOutbox.ts';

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

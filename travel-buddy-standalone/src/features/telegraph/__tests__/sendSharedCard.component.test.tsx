/**
 * D35-2 — what becomes of a place or Compass card that was not sent.
 *
 * The outbox is the real engine over a store in memory; only the network and
 * the account are synthetic. A refusal leaves nothing behind, because the chat
 * would draw it as a failed message. A connection failure keeps the one message
 * that will be sent later, and the traveler is not asked to share it again.
 */
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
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
const mockSend = (threadId: string, body: string, { clientId, msgType, subtype }: any) => mockOutbox.submit(mockOwner,
  { clientId, threadId, display: { body, msgType, subtype, replyToId: null, isE2ee: false } as any }, async () => ({ body, clientId }), mockPost);
// NOTE: intentional stub — the real module imports Supabase; the outbox above is the real one.
jest.mock('../../../services/messaging.ts', () => ({
  sendMessage: (...args: [string, string, any]) => mockSend(...args),
  cancelPendingMessage: (clientId: string) => mockOutbox.cancel(mockOwner, clientId),
  getMyThreads: async () => ({ ok: true, data: { threads: [{ id: 'chat', title: 'Cebu crew', threadType: 'group', otherMembers: [], unreadCount: 0 }] } }),
  openDirectThread: jest.fn(),
}));
// NOTE: intentional stub — no traveler search in this test.
jest.mock('../../../services/follows.ts', () => ({ searchUsers: jest.fn() }));
// NOTE: intentional stub — no account session.
jest.mock('../../../lib/supabase.ts', () => ({ supabase: null, isSupabaseConfigured: false }));

import { DiscoveryShareSheet } from '../../../components/DiscoveryShareSheet.tsx';
import { sendSharedCard } from '../sharing/sendSharedCard.ts';

const REFUSED = { ok: false, data: null, errorKind: 'invalid_payload', retryable: false, reason: 'card_source_required', message: "This can't be shared in a chat yet." };
const OFFLINE = { ok: false, data: null, errorKind: 'network_unreachable', retryable: true };
const UNCHECKED = { ok: false, data: null, errorKind: 'db_error', retryable: true };
const BLOCKED = { ok: false, data: null, errorKind: 'forbidden', retryable: false };

beforeEach(() => { mockEntries = []; mockPost.mockReset(); now = 1_000_000; });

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
  await waitFor(() => expect(alert).toHaveBeenCalledWith(title, message));
  expect(onClose).toHaveBeenCalledTimes(closes ? 1 : 0);
  alert.mockRestore();
});

/**
 * D35-2 — a card the chat refuses on a send or a manual "Try again" leaves the
 * chat and the device, and the person reads why once. Both chat hooks.
 */
import { Alert } from 'react-native';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';

const mockSend = jest.fn(), mockCancel = jest.fn();
const mockPage = jest.fn();
// NOTE: intentionally exhaustive — the real module imports the Supabase and API-token stack.
jest.mock('../../services/messaging.ts', () => ({
  sendMessage: (...args: unknown[]) => mockSend(...args),
  cancelPendingMessage: (clientId: string) => mockCancel(clientId),
  getThreadMessages: () => mockPage(),
  resumeThreadMessages: async () => ({ ok: false, data: null }),
  getTripChat: async () => ({ ok: true, data: { threadId: 'chat', threadType: 'trip', title: 'Crew', tripId: 'trip' } }),
  sendTyping: jest.fn(),
}));
// NOTE: intentional stub — the stored card arrives through the same callback as in the app.
jest.mock('../../features/telegraph/outbox/useThreadOutbox.ts', () => ({ useThreadOutbox: (threadId: string | null, _owner: string, recovered: (rows: unknown[]) => void) => {
  const { useEffect } = jest.requireActual('react');
  useEffect(() => { if (threadId) recovered(mockHeld); }, [threadId]);
} }));
// NOTE: intentional stub — SessionContext boots the Supabase client.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me', sessionRevision: 1 }) }));
// NOTE: intentional stub — the realtime service opens a stream on import.
jest.mock('../../services/telegraphRealtimeService.ts', () => ({ telegraphRealtime: { subscribe: () => () => undefined, getStatus: () => 'open', onStatus: () => () => undefined } }));
const mockCache = { snapshot: null, save: jest.fn(), clear: jest.fn() };
// NOTE: intentional stub — the real hook reads AsyncStorage.
jest.mock('../useSnapshotCache.ts', () => ({ useSnapshotCache: () => mockCache }));
// NOTE: intentional stub — no account session.
jest.mock('../../lib/supabase.ts', () => ({ supabase: null, isSupabaseConfigured: false }));

import { useThreadMessages } from '../useMessaging.ts';
import { useGroupChat } from '../useGroupChat.ts';

let mockHeld: unknown[] = [];
const REFUSED = { ok: false, data: null, errorKind: 'invalid_payload', retryable: false, reason: 'card_source_required', message: 'Not in a chat.' };
const card = (clientId: string) => ({ id: clientId, clientId, threadId: 'chat', senderId: 'me', body: '{}', displayBody: '{}', createdAt: '2027-01-01T00:00:00Z', deleted: false, msgType: 'system', subtype: 'compass_card', replyToId: null, deliveryStatus: 'failed' });
let alert: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  setDiscoveryViewerFromSession('me');
  mockPage.mockResolvedValue({ ok: true, data: { threadId: 'chat', messages: [] } });
  mockCancel.mockResolvedValue(undefined);
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});
afterEach(() => { alert.mockRestore(); setDiscoveryViewerFromSession(null); });

const hooks = [
  ['the thread screen', () => useThreadMessages('chat')],
  ['the trip chat', () => useGroupChat('trip', 'trip')],
] as const;

describe.each(hooks)('%s', (name, use) => {
  it('a refused "Try again" takes the card back and says why once', async () => {
    const id = `refused-${name}`;
    mockHeld = [card(id)];
    mockSend.mockResolvedValue(REFUSED);
    const view = await renderHook(use as () => ReturnType<typeof useGroupChat>);
    await waitFor(() => expect(view.result.current.messages).toHaveLength(1));
    await act(async () => { await view.result.current.retrySend(id); });
    expect(view.result.current.messages).toEqual([]);
    expect(mockCancel.mock.calls).toEqual([[id]]);
    expect(alert.mock.calls).toEqual([["Couldn't share", 'Not in a chat.']]);
    expect(view.result.current.sending).toBe(false);
    await view.unmount();
  });

  it('CONTROL: any other refusal keeps the row as a failed one', async () => {
    const id = `kept-${name}`;
    mockHeld = [card(id)];
    mockSend.mockResolvedValue({ ok: false, data: null, errorKind: 'forbidden', retryable: false });
    const view = await renderHook(use as () => ReturnType<typeof useGroupChat>);
    await waitFor(() => expect(view.result.current.messages).toHaveLength(1));
    await act(async () => { await view.result.current.retrySend(id); });
    expect(view.result.current.messages.map((row) => row.deliveryStatus)).toEqual(['failed']);
    expect(mockCancel).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('a send names the row it made, so that the banner over the field can follow it', async () => {
    mockHeld = [];
    mockSend.mockResolvedValue({ ok: false, data: null, errorKind: 'network_unreachable', retryable: true });
    const view = await renderHook(use as () => ReturnType<typeof useGroupChat>);
    await waitFor(() => expect(view.result.current.reload).toBeTruthy());
    await act(async () => {});
    let sent: { ok: boolean; clientId?: string } | undefined;
    await act(async () => { sent = await view.result.current.send('Thanks'); });
    expect(view.result.current.messages.map((row) => [row.body, row.deliveryStatus])).toEqual([['Thanks', 'failed']]);
    expect(sent).toMatchObject({ ok: false, clientId: view.result.current.messages[0]!.clientId });
    await view.unmount();
  });
});

it('a card refused on its first send from the thread screen is taken back too', async () => {
  mockHeld = [];
  mockSend.mockResolvedValue(REFUSED);
  const view = await renderHook(() => useThreadMessages('chat'));
  await act(async () => { await view.result.current.send('{}', { msgType: 'system', subtype: 'meetup' }); });
  expect(view.result.current.messages).toEqual([]);
  expect(mockCancel).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledTimes(1);
  await view.unmount();
});

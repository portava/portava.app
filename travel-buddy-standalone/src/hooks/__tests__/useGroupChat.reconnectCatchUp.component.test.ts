/**
 * useGroupChat — WP-08 / TEL-F10: a member who was away catches up when they
 * come back, and a failed read is never shown as an empty chat.
 *
 * WHAT THIS PINS
 *   1. The realtime stream dropping and re-opening triggers ONE catch-up read
 *      of the thread, and what was said meanwhile appears.
 *   2. The app returning to the foreground triggers the same catch-up.
 *   3. The very first stream open is NOT a reconnect (the initial load covers it).
 *   4. A catch-up the server refuses as `forbidden` (the member was removed
 *      while away) flips the chat to no-access instead of leaving the old
 *      messages on screen as if nothing happened.
 *   5. A failed first message page is the ERROR state, not an empty chat —
 *      DV-83. (This restates a case in useGroupChat.threadShape that pinned the
 *      opposite; see the lane's decision TM-TEL-D5.)
 *   6. Editing goes through the canonical, history-keeping route
 *      (`editThreadMessage(threadId, messageId, body)`).
 *
 * NOTE: named `.component.test.ts` so the jest `test:component` pattern runs it.
 */

import { renderHook, act, waitFor, cleanup } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { useGroupChat } from '../useGroupChat.ts';

const mockGetTripChat = jest.fn(); const mockAccess = jest.fn();
const mockGetThreadMessages = jest.fn();
const mockEditThreadMessage = jest.fn();
const mockEditMessage = jest.fn();
const mockSendMessage = jest.fn();

// NOTE: intentionally exhaustive — the real module touches Supabase/network;
// the hook only calls the functions stubbed here.
jest.mock('../../services/messaging.ts', () => ({
  getTripChat: (...a: unknown[]) => mockGetTripChat(...a), checkThreadAccess: (tid: string) => mockAccess(tid),
  getCircleChat: jest.fn(),
  getThreadMessages: (...a: unknown[]) => mockGetThreadMessages(...a),
  sendMessage: (...a: unknown[]) => mockSendMessage(...a),
  editMessage: (...a: unknown[]) => mockEditMessage(...a),
  editThreadMessage: (...a: unknown[]) => mockEditThreadMessage(...a),
  deleteMessage: jest.fn(),
  sendTyping: jest.fn(),
}));

// NOTE: intentionally exhaustive — the hook only reads userId from useSession.
jest.mock('../../context/SessionContext.tsx', () => ({
  useSession: () => ({ userId: 'me-1' }),
}));

let mockRealtimeStatus = 'connecting';
const mockEvents = new Set<(event: any) => void>();
const statusListeners: Array<(s: string) => void> = [];
// NOTE: intentionally exhaustive — the hook subscribes to events and to status.
jest.mock('../../services/telegraphRealtimeService.ts', () => ({
  telegraphRealtime: {
    subscribe: (listener: (event: any) => void) => { mockEvents.add(listener); return () => mockEvents.delete(listener); },
    onStatus: (l: (s: string) => void) => {
      statusListeners.push(l);
      l('connecting');
      return () => {
        const i = statusListeners.indexOf(l);
        if (i >= 0) statusListeners.splice(i, 1);
      };
    },
    getStatus: () => mockRealtimeStatus,
  },
}));

const appListeners: Array<(s: AppStateStatus) => void> = [];

const MSG = (id: string, createdAt: string) => ({
  id, threadId: 't-1', senderId: 'u-2', body: `body of ${id}`, displayBody: `body of ${id}`, originalBody: `body of ${id}`, createdAt,
  deleted: false, editedAt: null, msgType: 'text', subtype: null,
}) as any;

function emitStatus(s: string) {
  mockRealtimeStatus = s;
  for (const l of [...statusListeners]) l(s);
}
function emitApp(s: AppStateStatus) {
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: s, writable: true });
  for (const l of [...appListeners]) l(s);
}

async function openChat() {
  mockGetTripChat.mockResolvedValueOnce({
    ok: true,
    data: { threadId: 't-1', threadType: 'trip', title: 'Lisbon', tripId: 'trip-9', circleOwnerId: null },
  });
  mockGetThreadMessages.mockResolvedValueOnce({
    ok: true, data: { threadId: 't-1', messages: [MSG('m-1', '2026-08-01T10:00:00Z')] },
  });
  const hook = await renderHook(() => useGroupChat('trip', 'trip-9'));
  await waitFor(() => expect(hook.result.current.state).toBe('active'));
  return hook;
}

describe('useGroupChat — catch-up on reconnect (TEL-F10)', () => {
  beforeEach(() => {
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active', writable: true });
    jest.resetAllMocks(); mockAccess.mockResolvedValue({ok:true}); mockRealtimeStatus = 'connecting'; mockEvents.clear();
    statusListeners.length = 0;
    appListeners.length = 0;
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, l: (s: AppStateStatus) => void) => {
      appListeners.push(l);
      return { remove: () => { const i = appListeners.indexOf(l); if (i >= 0) appListeners.splice(i, 1); } };
    }) as never);
  });

  afterEach(async () => {
    await act(async () => {});
    cleanup();
    jest.restoreAllMocks(); jest.useRealTimers();
  });

  it('re-reads the thread when the stream drops and comes back, and shows what was missed', async () => {
    const { result } = await openChat();
    expect(mockGetThreadMessages).toHaveBeenCalledTimes(1);

    mockGetThreadMessages.mockResolvedValueOnce({
      ok: true,
      data: { threadId: 't-1', messages: [MSG('m-2', '2026-08-01T11:00:00Z'), MSG('m-1', '2026-08-01T10:00:00Z')] },
    });
    await act(async () => { emitStatus('open'); });
    expect(mockGetThreadMessages).toHaveBeenCalledTimes(1); // first open is not a reconnect
    await act(async () => { emitStatus('polling'); });
    await act(async () => { emitStatus('open'); });

    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(['m-1', 'm-2']));
    expect(mockGetThreadMessages).toHaveBeenCalledTimes(2);
    expect(mockGetThreadMessages).toHaveBeenLastCalledWith('t-1', undefined, 'group_chat'); // T431: the group chat's capability claim
  });

  it('re-reads the thread when the app returns to the foreground', async () => {
    const { result } = await openChat();
    mockGetThreadMessages.mockResolvedValueOnce({
      ok: true,
      data: { threadId: 't-1', messages: [MSG('m-3', '2026-08-01T12:00:00Z'), MSG('m-1', '2026-08-01T10:00:00Z')] },
    });
    await act(async () => { emitApp('background'); });
    await act(async () => { emitApp('active'); });
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(['m-1', 'm-3']));
  });

  it('a catch-up refused as forbidden moves the chat to no-access (the member was removed while away)', async () => {
    const { result } = await openChat();
    mockGetThreadMessages.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'forbidden' });
    await act(async () => { emitApp('background'); });
    await act(async () => { emitApp('active'); });
    await waitFor(() => expect(result.current.state).toBe('no_access'));
    expect(result.current.messages).toEqual([]);
    expect(result.current.thread).toBeNull();
  });

  it('a denied page retires the conversation and a late acknowledgement cannot refill it', async () => {
    const {result}=await openChat();
    let finish!: (reply:unknown) => void;
    mockSendMessage.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const stale=result.current;
    let pending!:Promise<{ok:boolean}>;
    await act(async()=>{pending=stale.send('before withdrawal');});
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    mockGetThreadMessages.mockResolvedValueOnce({ok:false,errorKind:'forbidden'});
    await act(async()=>{await result.current.loadMore();});
    expect(result.current.state).toBe('no_access');
    await act(async()=>{
      finish({ok:true,data:MSG('old','2026-08-02T10:00:00Z')});
      await pending;
      expect((await stale.send('after withdrawal')).ok).toBe(false);
    });
    expect(result.current.sending).toBe(false);
    expect(result.current.messages).toEqual([]);
    expect(result.current.thread).toBeNull();
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
  });

  it('a failed first message page is the error state, not an empty chat (DV-83)', async () => {
    mockGetTripChat.mockResolvedValueOnce({
      ok: true,
      data: { threadId: 't-3', threadType: 'trip', title: 'Trip', tripId: 'trip-9', circleOwnerId: null },
    });
    mockGetThreadMessages.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'db_error' });
    const { result } = await renderHook(() => useGroupChat('trip', 'trip-9'));
    await waitFor(() => expect(result.current.state).toBe('error'));
    expect(result.current.messages).toEqual([]);
  });

  it('edits through the canonical history-keeping route, never the legacy one', async () => {
    const { result } = await openChat();
    mockEditThreadMessage.mockResolvedValueOnce({
      ok: true,
      data: { id: 'm-1', threadId: 't-1', body: 'fixed', editedAt: '2026-08-01T10:05:00Z', versionHistory: { recorded: true, version: 1 } },
    });
    await act(async () => { await result.current.edit('m-1', 'fixed'); });
    expect(mockEditThreadMessage).toHaveBeenCalledWith('t-1', 'm-1', 'fixed');
    expect(mockEditMessage).not.toHaveBeenCalled();
    expect(result.current.messages[0]).toMatchObject({ body: 'fixed', displayBody: 'fixed', originalBody: 'fixed', translated: false, editedAt: '2026-08-01T10:05:00Z' });
  });
  it('continues to read new messages while realtime remains down, only in foreground', async () => {
    jest.useFakeTimers();
    const { result } = await openChat();
    mockGetThreadMessages.mockResolvedValue({ok:true,data:{messages:[MSG('m-2','2026-08-01T11:00:00Z'),MSG('m-1','2026-08-01T10:00:00Z')]}});
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
    expect(result.current.messages.map(message => message.id)).toEqual(['m-1','m-2']);
    const calls = mockGetThreadMessages.mock.calls.length;
    await act(async () => { emitApp('background'); await jest.advanceTimersByTimeAsync(15_000); });
    expect(mockGetThreadMessages).toHaveBeenCalledTimes(calls);
    await act(async () => { emitApp('active'); emitStatus('open'); });
    const activeCalls = mockGetThreadMessages.mock.calls.length;
    await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
    expect(mockGetThreadMessages).toHaveBeenCalledTimes(activeCalls);
  });
  it('an older in-flight refresh cannot overwrite a confirmed edit or its display text', async () => {
    const { result } = await openChat();
    let release!: (value: unknown) => void;
    mockGetThreadMessages.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    await act(async () => { for (const event of mockEvents) event({type:'message.updated',threadId:'t-1'}); });
    mockEditThreadMessage.mockResolvedValueOnce({ok:true,data:{id:'m-1',threadId:'t-1',body:'corrected',editedAt:'2026-08-01T10:05:00Z'}});
    await act(async () => { await result.current.edit('m-1','corrected'); });
    await act(async () => { release({ok:true,data:{messages:[MSG('m-1','2026-08-01T10:00:00Z')]}}); });
    expect(result.current.messages[0]).toMatchObject({body:'corrected',displayBody:'corrected',originalBody:'corrected',editedAt:'2026-08-01T10:05:00Z'});
  });
  it.each(['unauthenticated', 'not_found', 'forbidden'])('retires old history on member departure and %s', async errorKind => {
    const { result } = await openChat();
    mockGetThreadMessages.mockResolvedValueOnce({ ok: false, errorKind });
    await act(async () => { for (const event of mockEvents) event({ type: 'member.left', threadId: 't-1' }); });
    expect(result.current.messages).toEqual([]);
    expect(result.current.state).toBe('no_access');
  });

  it('drops old pages and a delayed older read when the active interval changes', async () => {
    const { result } = await openChat();
    let release!: (response: unknown) => void;
    mockGetThreadMessages.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    await act(async () => { void result.current.loadMore(); });
    const fresh = MSG('new', '2026-08-10T10:00:00Z');
    mockGetThreadMessages.mockResolvedValueOnce({ ok: true, data: { historyRevision: 'new', messages: [fresh] } });
    await act(async () => { for (const event of mockEvents) event({ type: 'message.updated', threadId: 't-1' }); });
    await act(async () => { release({ ok: true, data: { messages: [MSG('earlier','2026-07-10T10:00:00Z')] } }); });
    expect(result.current.messages).toEqual([fresh]);
  });

  it('drops prior shared cards and translations when the new visible history is empty', async () => {
    const { result } = await openChat();
    mockGetThreadMessages.mockResolvedValueOnce({ ok: true, data: { threadId: 't-1', messages: [] } });
    await act(async () => { for (const event of mockEvents) event({ type: 'message.updated', threadId: 't-1' }); });
    expect(result.current.messages).toEqual([]);
  });

  it('applies withdrawn cards and changed translation confidence without a body edit', async () => {
    const { result } = await openChat();
    const initial = result.current.messages[0];
    const correction = { ...initial, translationConfidence: 'low', showOriginalAlongside: true,
      card: { kind: 'post_card', state: 'withheld', reason: 'no_source' } };
    mockGetThreadMessages.mockResolvedValueOnce({ ok: true, data: { messages: [correction] } });
    await act(async () => { for (const event of mockEvents) event({ type: 'message.updated', threadId: 't-1' }); });
    expect(result.current.messages[0]).toEqual(correction);
  });

  it('translation updates after an edit replace the pending original display', async () => {
    const { result } = await openChat();
    mockGetThreadMessages.mockResolvedValueOnce({ok:true,data:{messages:[{...MSG('m-1','2026-08-01T10:00:00Z'),displayBody:'translated correction',translationStatus:'completed'}]}});
    await act(async () => { for (const event of mockEvents) event({type:'message.translated',threadId:'t-1'}); });
    expect(result.current.messages[0].displayBody).toBe('translated correction');
  });

  it.each(['polling', 'open'])('withdraws a visible chat on the next 3s check with a %s stream and no event', async status => {
    jest.useFakeTimers();
    const { result } = await openChat();
    mockRealtimeStatus = status;
    const probe = status === 'open' ? mockAccess : mockGetThreadMessages;
    probe.mockResolvedValueOnce({ok:false,errorKind:'forbidden'});
    await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
    expect(result.current.state).toBe('no_access');
    expect(result.current.messages).toEqual([]);
    expect(result.current.thread).toBeNull();
    const calls = probe.mock.calls.length;
    await act(async () => { await jest.advanceTimersByTimeAsync(6_000); });
    expect(probe).toHaveBeenCalledTimes(calls);
    if (status === 'open') expect(mockGetThreadMessages).toHaveBeenCalledTimes(1);
  });
  it('a membership check skips the background and a transient failure keeps the chat open', async () => {
    jest.useFakeTimers();
    const { result } = await openChat();
    mockRealtimeStatus = 'open';
    mockAccess.mockResolvedValueOnce({ok:false,errorKind:'db_error'});
    await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
    expect(mockAccess).toHaveBeenCalledWith('t-1');
    expect(result.current.state).toBe('active');
    await act(async () => { emitApp('background'); await jest.advanceTimersByTimeAsync(6_000); });
    expect(mockAccess).toHaveBeenCalledTimes(1);
  });
});

/**
 * useThreadMessages / useOutgoingRequestStatus — WP-08 (lane tm-telegraph).
 *
 *   TEL-F07  A recipient SEES an edit. `message.updated` already reached this
 *            hook, but the merge only accepted brand-new ids and pending
 *            translations, so an edited body (and its `edited` marker) stayed
 *            stale on the other person's screen until they left and re-opened
 *            the thread.
 *   TEL-F10  Coming back to the foreground catches the thread up at once
 *            instead of waiting for the next poll tick.
 *   TEL-F03  The sender's pending-request status carries the request id, which
 *            is what a Cancel control needs.
 *
 * NOTE: named `.component.test.ts` so the jest `test:component` pattern runs it.
 */

import { renderHook, act, waitFor, cleanup } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
// NOTE: auth listener transport only. The production owner observer and account fences stay real.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => {
    listeners.add(listener);
    return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
  } } } };
});
beforeEach(() => { setDiscoveryViewerFromSession('me-1'); seedObservedOwnerSession('me-1','session-1'); });
afterEach(() => { disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

import { useThreadMessages, useIncomingMessageRequests, useMessagePermission, useOutgoingRequestStatus, useLanguageSettings } from '../useMessaging.ts';

// NOTE: intentionally exhaustive — the real hook touches AsyncStorage. The
// return value is ONE stable object: reload() depends on `save`, and a fresh
// function per render would re-run the initial load on every render.
const mockSnapshotCache = { snapshot: null as unknown, save: jest.fn(), clear: jest.fn() };
jest.mock('../useSnapshotCache.ts', () => ({
  useSnapshotCache: () => mockSnapshotCache,
}));

// NOTE: intentionally exhaustive — SessionContext boots the Supabase client.
jest.mock('../../context/SessionContext.tsx', () => ({
  useSession: () => ({ userId: 'me-1', sessionRevision: mockSessionRevision }),
}));

let mockSessionRevision = 1;
const mockRetryTranslation = jest.fn();
const mockGetLanguage = jest.fn();
const mockGetThreadMessages = jest.fn();
const mockPendingSend = jest.fn();
const mockResume = jest.fn();
const mockGetOutgoing = jest.fn();
const mockIncoming = jest.fn();
const mockAccept = jest.fn();
const mockDecline = jest.fn();
const mockPermission = jest.fn();
const mockSend = jest.fn();
// NOTE: intentionally exhaustive — the real module imports the Supabase and
// API-token stack; these hooks only call the functions listed.
jest.mock('../../services/messaging.ts', () => ({
  getIncomingMessageRequests: () => mockIncoming(),
  acceptMessageRequest: (id: string) => mockAccept(id),
  declineMessageRequest: (id: string) => mockDecline(id),
  getMessagePermission: (id: string) => mockPermission(id),
  sendMessageRequest: (...args: unknown[]) => mockSend(...args),
  getMyLanguageSettings: (...a: unknown[]) => mockGetLanguage(...a),
  retryTranslation: (...a: unknown[]) => mockRetryTranslation(...a),
  resumeThreadMessages: (...a: unknown[]) => mockResume(...a),
  getThreadMessages: (...a: unknown[]) => mockGetThreadMessages(...a),
  getOutgoingRequestStatus: (...a: unknown[]) => mockGetOutgoing(...a),
  sendMessage: (...args: unknown[]) => mockPendingSend(...args),
  sendTyping: jest.fn(),
  markThreadRead: jest.fn(),
}));

const realtimeListeners: Array<(e: unknown) => void> = [];
// NOTE: intentionally exhaustive — the realtime service opens a stream on import.
jest.mock('../../services/telegraphRealtimeService.ts', () => ({
  telegraphRealtime: {
    subscribe: (l: (e: unknown) => void) => {
      realtimeListeners.push(l);
      return () => {
        const index = realtimeListeners.indexOf(l);
        if (index !== -1) realtimeListeners.splice(index, 1);
      };
    },
  },
}));

const appListeners: Array<(s: AppStateStatus) => void> = [];

const M = (id: string, body: string, editedAt: string | null = null) => ({
  id, threadId: 't-1', senderId: 'u-2', body, displayBody: body, createdAt: '2026-08-01T10:00:00Z',
  editedAt, deleted: false, msgType: 'text', subtype: null, translationStatus: null,
}) as any;

beforeEach(() => {
  jest.clearAllMocks(); mockSnapshotCache.snapshot = null;
  realtimeListeners.length = 0;
  appListeners.length = 0;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, l: (s: AppStateStatus) => void) => {
    appListeners.push(l);
    return { remove: () => {} };
  }) as never);
});

afterEach(async () => {
  await act(async () => {});
  cleanup();
  jest.restoreAllMocks();
});

describe('useThreadMessages — edits reach the recipient (TEL-F07)', () => {
  it('replaces an existing message whose body was edited, carrying the edited marker', async () => {
    // The poll only runs in the foreground; the renderer's AppState starts elsewhere.
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
    mockGetThreadMessages.mockResolvedValueOnce({ ok: true, data: { threadId: 't-1', messages: [M('m-1', 'meet at 7')] } });
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    await waitFor(() => expect(result.current.messages.map((m) => m.body)).toEqual(['meet at 7']));

    mockGetThreadMessages.mockResolvedValueOnce({
      ok: true, data: { threadId: 't-1', messages: [M('m-1', 'meet at 8', '2026-08-01T10:05:00Z')] },
    });
    await act(async () => {
      for (const l of realtimeListeners) l({ type: 'message.updated', threadId: 't-1', ts: 'x' });
    });
    await waitFor(() => expect(result.current.messages[0]).toMatchObject({ body: 'meet at 8', editedAt: '2026-08-01T10:05:00Z' }));
  });
});

it('a poll after a block takes the name off the screen and out of the saved copy, with nothing edited', async () => {
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  const named = { ...M('m-1', 'hi'), senderHandle: 'ben_r', senderName: 'Ben', senderAvatarUrl: 'https://x/ben.jpg' };
  const quoting = { ...M('m-2', 'yes'), senderId: 'u-3', senderHandle: 'cleo', senderName: 'Cleo', senderAvatarUrl: null, replyToId: 'm-1', replyToBody: 'hi', replyToSenderName: 'Ben' };
  mockGetThreadMessages.mockResolvedValueOnce({ ok: true, data: { messages: [named, quoting] } });
  const { result } = await renderHook(() => useThreadMessages('t-1'));
  await waitFor(() => expect(result.current.messages).toHaveLength(2));
  const shown = (id: string) => result.current.messages.find((m) => m.id === id);
  mockSnapshotCache.save.mockClear();
  mockGetThreadMessages.mockResolvedValueOnce({ ok: true, data: { messages: [
    { ...named, senderHandle: null, senderName: null, senderAvatarUrl: null }, { ...quoting, replyToSenderName: null },
  ] } });
  await act(async () => { for (const l of realtimeListeners) l({ type: 'message.updated', threadId: 't-1', ts: 'x' }); });
  await waitFor(() => expect(shown('m-1')).toMatchObject({ body: 'hi', senderHandle: null, senderName: null, senderAvatarUrl: null }));
  expect(shown('m-2')).toMatchObject({ senderName: 'Cleo', replyToSenderName: null });
  expect(mockSnapshotCache.save).toHaveBeenCalled();
  expect(JSON.stringify(mockSnapshotCache.save.mock.calls)).not.toMatch(/Ben|ben_r|ben\.jpg/);
});

it('a late older poll cannot undo a newer edited message', async () => {
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  mockGetThreadMessages.mockResolvedValueOnce({ok:true,data:{messages:[M('m-1','before')]}});
  const { result } = await renderHook(() => useThreadMessages('t-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  let release!: (value: unknown) => void;
  mockGetThreadMessages.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  await act(async () => { for (const listener of realtimeListeners) listener({type:'message.updated',threadId:'t-1'}); });
  mockGetThreadMessages.mockResolvedValueOnce({ok:true,data:{messages:[M('m-1','after','2026-08-01T10:05:00Z')]}});
  await act(async () => { for (const listener of realtimeListeners) listener({type:'message.updated',threadId:'t-1'}); });
  await act(async () => { release({ok:true,data:{messages:[M('m-1','before')]}}); });
  expect(result.current.messages[0]).toMatchObject({body:'after',displayBody:'after',editedAt:'2026-08-01T10:05:00Z'});
});

describe('useThreadMessages — foreground return catches up now (TEL-F10)', () => {
  it('reads the thread as soon as the app comes back, not on the next poll tick', async () => {
    mockGetThreadMessages.mockResolvedValue({ ok: true, data: { threadId: 't-1', messages: [M('m-1', 'hi')] } });
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    const before = mockGetThreadMessages.mock.calls.length;

    await act(async () => { for (const l of appListeners) l('background'); });
    await act(async () => { for (const l of appListeners) l('active'); });
    await waitFor(() => expect(mockGetThreadMessages.mock.calls.length).toBeGreaterThan(before), { timeout: 1500 });
  });
});

describe('useOutgoingRequestStatus — the request id a Cancel needs (TEL-F03)', () => {
  it('exposes the pending request id the server returned', async () => {
    mockGetOutgoing.mockResolvedValueOnce({ ok: true, data: { pending: true, requestId: 'req-7' } });
    const { result } = await renderHook(() => useOutgoingRequestStatus('u-9'));
    await waitFor(() => expect(result.current.pending).toBe(true));
    expect(result.current.requestId).toBe('req-7');
  });
});

describe('thread visibility after a change in authority', () => {
  const event = async (type = 'message.updated') => act(async () => {
    for (const listener of realtimeListeners) listener({ type, threadId: 't-1' });
  });
  const page = (...messages: unknown[]) => ({ ok: true, data: { messages } });
  beforeEach(() => {
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
    mockGetThreadMessages.mockReset().mockResolvedValueOnce(page({ ...M('m', 'private'), sequence: 1 }));
  });
  it.each(['forbidden', 'not_found'])('clears history on %s and ignores earlier polls until a fresh read', async errorKind => {
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    let release!: (value: unknown) => void;
    mockGetThreadMessages.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    await event();
    mockGetThreadMessages.mockResolvedValueOnce({ ok: false, errorKind });
    await event();
    await act(async () => { release(page(M('late', 'old scope'))); });
    expect(result.current.messages).toEqual([]);
    expect(mockSnapshotCache.clear).toHaveBeenCalled();
    mockGetThreadMessages.mockResolvedValueOnce(page(M('new', 'allowed')));
    await event();
    expect(result.current.messages.map(m => m.body)).toEqual(['allowed']);
  });
  it('checks for removal during a stalled send and discards its late acknowledgement', async () => {
    jest.useFakeTimers();
    try {
      let finish!: (v: unknown) => void;
      mockPendingSend.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const { result } = await renderHook(() => useThreadMessages('t-1'));
      await act(async () => { await jest.advanceTimersByTimeAsync(0); });
      expect(result.current.messages).toHaveLength(1);
      await act(async () => { void result.current.send('sending'); });
      expect(mockPendingSend).toHaveBeenCalledTimes(1);
      mockGetThreadMessages.mockResolvedValue({ ok: false, errorKind: 'forbidden' });
      await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
      expect(result.current.messages).toEqual([]);
      expect(mockSnapshotCache.clear).toHaveBeenCalled();
      await act(async () => { finish({ ok: true, data: { message: M('late', 'sending') } }); });
      expect(result.current.messages).toEqual([]);
    } finally { jest.useRealTimers(); }
  });
  it('asks a refused thread every half minute, not every three seconds, and is quick again once let back in', async () => {
    jest.useFakeTimers();
    try {
      const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
      const { result } = await renderHook(() => useThreadMessages('t-1'));
      await wait(0);
      expect(result.current.messages).toHaveLength(1);
      mockGetThreadMessages.mockResolvedValue({ ok: false, errorKind: 'forbidden' });
      await wait(3_000);
      expect(result.current.messages).toEqual([]);
      mockGetThreadMessages.mockClear();
      await wait(29_000);
      expect(mockGetThreadMessages).not.toHaveBeenCalled();
      mockGetThreadMessages.mockResolvedValue(page(M('new', 'allowed')));
      await wait(1_000);
      expect(mockGetThreadMessages).toHaveBeenCalledTimes(1);
      expect(result.current.messages.map(m => m.body)).toEqual(['allowed']);
      await wait(3_000);
      expect(mockGetThreadMessages).toHaveBeenCalledTimes(2);
    } finally { jest.useRealTimers(); }
  });
  it('discards partial reconnect pages if membership is withdrawn mid-resume', async () => {
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    mockResume.mockResolvedValueOnce({ ok: true, data: { messages: [M('new', 'secret')], resume: { nextSequence: 2, hasMore: true } } })
      .mockResolvedValueOnce({ ok: false, errorKind: 'forbidden' });
    mockGetThreadMessages.mockResolvedValueOnce({ ok: false, errorKind: 'network_unreachable' });
    await event('stream.resumed');
    expect(mockResume).toHaveBeenCalledTimes(2);
    expect(result.current.messages).toEqual([]);
  });
  it('discards forward resume pages across a window change and requests the current page', async () => {
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    mockResume.mockResolvedValueOnce({ ok: true, data: { messages: [M('old', 'prior')], resume: { nextSequence: 2, hasMore: true } } })
      .mockResolvedValueOnce({ ok: true, data: { historyRevision: 'new', messages: [M('gap', 'partial')], resume: { nextSequence: 3, hasMore: false } } });
    const fresh = M('fresh', 'after return');
    mockGetThreadMessages.mockResolvedValueOnce({ ok: true, data: { historyRevision: 'new', messages: [fresh] } });
    await event('stream.resumed');
    expect(mockResume).toHaveBeenCalledTimes(2);
    expect(result.current.messages).toEqual([fresh]);
  });
  it('retires prior-interval translations when a nonempty current page has a different window', async () => {
    const old = { ...M('old', 'prior private text'), displayBody: 'prior translation', translationStatus: 'translated' };
    mockGetThreadMessages.mockReset().mockResolvedValueOnce({ ok: true, data: { historyRevision: 'before', messages: [old] } });
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    const fresh = M('new', 'after return');
    mockGetThreadMessages.mockResolvedValueOnce({ ok: true, data: { historyRevision: 'after', messages: [fresh] } });
    await event('member.left');
    expect(result.current.messages).toEqual([fresh]);
    expect(mockSnapshotCache.save).toHaveBeenLastCalledWith([fresh]);
  });

  it('keeps ordinary messages on network failure but drops withdrawn projections without an edit', async () => {
    const card = { ...M('card', 'old place name'), subtype: 'discovery_card', msgType: 'system', card: { state: 'live' } };
    mockGetThreadMessages.mockReset().mockResolvedValueOnce(page(card, M('text','ordinary')));
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    mockGetThreadMessages.mockResolvedValueOnce({ ok: false, errorKind: 'network_unreachable' });
    await event();
    expect(result.current.messages[0].body).toBe('ordinary');
    mockGetThreadMessages.mockResolvedValueOnce(page({ ...card, body: '', displayBody: '', card: { state: 'withheld' } }, M('text','ordinary')));
    await event();
    expect(JSON.stringify(result.current.messages)).not.toContain('old place name');
    expect(JSON.stringify(mockSnapshotCache.save.mock.calls)).not.toContain('old place name');
  });
  it('retires a cached body after a confirmed delete without writing on identical polls', async () => {
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    mockGetThreadMessages.mockResolvedValueOnce(page({ ...M('m','private'), sequence: 1 }));
    await event();
    expect(mockSnapshotCache.save).toHaveBeenCalledTimes(1);
    mockGetThreadMessages.mockResolvedValueOnce(page({ ...M('m',''), sequence: 1, deleted: true }));
    await event();
    expect(result.current.messages[0].deleted).toBe(true);
    expect(mockSnapshotCache.save).toHaveBeenLastCalledWith([expect.objectContaining({ deleted: true, body: '' })]);
  });
  it('keeps legacy live payloads out of cached history', async () => {
    mockSnapshotCache.snapshot = [{ ...M('old','raw historical note'), msgType: 'card', subtype: 'live_reference' }, M('regular','ordinary')];
    mockGetThreadMessages.mockReset().mockReturnValueOnce(new Promise(() => {}));
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    expect(JSON.stringify(result.current.messages)).not.toContain('raw historical note');
    expect(result.current.messages.some(m => m.body === 'ordinary')).toBe(true);
  });
});

describe('per-viewer translation corrections', () => {
  const failed = { ...M('m-1', 'hola'), translationStatus: 'failed' };
  const translated = { ...failed, displayBody: 'hello', translated: true, translationStatus: 'translated', translationConfidence: 'high' };
  const page = (row: typeof failed) => ({ ok: true, data: { threadId: 't-1', messages: [row] } });
  const queued = { ok: true, data: { messageId: 'm-1', status: 'retry_queued' } };
  beforeEach(() => {
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
    mockGetThreadMessages.mockResolvedValue(page(failed));
    mockSessionRevision = 1;
  });
  async function publish(row: typeof failed) {
    mockGetThreadMessages.mockResolvedValueOnce(page(row));
    await act(async () => { for (const listener of realtimeListeners) listener({ type: 'message.translated', threadId: 't-1' }); });
  }

  it('applies recovery, correction, and withdrawal without an edit or pending event', async () => {
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    for (const row of [translated, { ...translated, displayBody: 'hi', showOriginalAlongside: true }, failed]) {
      await publish(row);
      expect(result.current.messages[0]).toEqual(row);
    }
    expect(mockSnapshotCache.save).toHaveBeenLastCalledWith([failed]);
  });

  it('sends one retry and preserves a newer delivered translation after the late receipt', async () => {
    let release!: (r: typeof queued) => void;
    mockRetryTranslation.mockReturnValue(new Promise(resolve => { release = resolve; }));
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    await act(async () => { void result.current.retry('m-1'); void result.current.retry('m-1'); });
    await publish(translated);
    await act(async () => { release(queued); });
    expect(mockRetryTranslation).toHaveBeenCalledTimes(1);
    expect(result.current.messages[0]).toEqual(translated);
  });

  it('shows pending, allows retry after a transport failure and only marks queued on the matching receipt', async () => {
    let reject!: (error: Error) => void;
    mockRetryTranslation.mockReturnValueOnce(new Promise((_, failure) => { reject = failure; })).mockResolvedValueOnce(queued);
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    await act(async () => { void result.current.retry('m-1'); });
    expect(result.current.translationRetryState(result.current.messages[0])).toBe('pending');
    expect(result.current.messages[0].translationStatus).toBe('failed');
    await act(async () => { reject(new Error('connection interrupted')); });
    expect(result.current.translationRetryState(result.current.messages[0])).toBe('failed');
    await act(async () => { await result.current.retry('m-1'); });
    expect(result.current.messages[0].translationStatus).toBe('pending');
    expect(mockRetryTranslation).toHaveBeenCalledWith('m-1', 'me-1');
  });

  it('does not accept a receipt for another message', async () => {
    mockRetryTranslation.mockResolvedValue({ ...queued, data: { ...queued.data, messageId: 'other' } });
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    await act(async () => { await result.current.retry('m-1'); });
    expect(result.current.messages[0]).toEqual(failed);
  });

  it('drops the old receipt and refreshes after the same account signs in again', async () => {
    let release!: (r: typeof queued) => void;
    mockRetryTranslation.mockReturnValue(new Promise(resolve => { release = resolve; }));
    const view = await renderHook(() => useThreadMessages('t-1'));
    await act(async () => { void view.result.current.retry('m-1'); });
    mockSessionRevision++;
    mockGetThreadMessages.mockResolvedValue(page(translated));
    await view.rerender({});
    await act(async () => { release(queued); });
    expect(view.result.current.messages[0]).toEqual(translated);
  });
});

it('retires pending global translation settings after the session changes', async () => {
  let release!: (reply: unknown) => void;
  mockGetLanguage.mockReturnValueOnce(new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce({ ok: true, data: { auto_translate_messages: false } });
  const hook = await renderHook(() => useLanguageSettings());
  mockSessionRevision++;
  await hook.rerender({});
  await act(async () => { release({ ok: true, data: { auto_translate_messages: true } }); });
  expect(hook.result.current.data?.auto_translate_messages).toBe(false);
});

describe('message request authority', () => {
  const row = {requestId:'r',previewText:'private', sender:{id:'sender'}};
  const page = {ok:true,data:{requests:[row]}};
  const accepted = {ok:true,data:{requestId:'r',threadId:'thread',status:'accepted'}};
  it('discards stale outgoing reads after changing peer and withdraws an unavailable status', async () => {
    let resolve!: (value:unknown) => void;
    mockGetOutgoing.mockReturnValueOnce(new Promise(r => { resolve=r; }))
      .mockResolvedValueOnce({ok:true,data:{pending:true,requestId:'new'}});
    const hook = await renderHook(({peer}: {peer:string}) => useOutgoingRequestStatus(peer), {initialProps:{peer:'first'}});
    const old = hook.result.current.reload;
    await hook.rerender({peer:'second'});
    await act(async () => { resolve({ok:true,data:{pending:true,requestId:'old'}}); });
    expect(hook.result.current.requestId).toBe('new');
    mockGetOutgoing.mockResolvedValue({ok:false,errorKind:'forbidden'});
    await act(async () => { await old(); await hook.result.current.reload(); });
    expect(mockGetOutgoing).toHaveBeenCalledTimes(3);
    expect(hook.result.current.pending).toBeNull();
    expect(hook.result.current.requestId).toBeNull();
  });
  it('a new session cannot send using a prior permission or a prior preview',async () => {
    mockPermission.mockResolvedValueOnce({ok:true,data:{verdict:'requires_request'}}).mockResolvedValue({ok:false,errorKind:'forbidden'});
    mockSend.mockResolvedValue({ok:true,data:{requestId:'r',status:'pending'}});
    const hook = await renderHook(() => useMessagePermission('peer'));
    const old = hook.result.current.send;
    seedObservedOwnerSession('me-1','new-session');
    mockSessionRevision++;
    await hook.rerender({});
    expect((await old('private')).ok).toBe(false);
    expect(mockSend).not.toHaveBeenCalled();
    expect(hook.result.current.verdict).toBeNull();
  });
  it('keeps a late list and a competing decline from undoing an accepted request', async () => {
    let release!: (v:unknown) => void, finish!: (v:unknown) => void;
    mockIncoming.mockResolvedValueOnce(page).mockReturnValueOnce(new Promise(r=>{release=r;}));
    mockAccept.mockReturnValueOnce(new Promise(r=>{finish=r;}));
    mockDecline.mockResolvedValue({ok:true,data:{requestId:'r',status:'declined'}});
    const hook = await renderHook(() => useIncomingMessageRequests());
    await waitFor(() => expect(hook.result.current.data).toEqual([row]));
    const actions = hook.result.current;
    await act(async () => {
      const list = actions.reload();
      const commit = actions.accept('r');
      const other = await actions.decline('r');
      finish(accepted);
      expect((await commit).ok).toBe(true);
      release(page); await list;
      expect(other.ok).toBe(false);
    });
    expect(mockDecline).not.toHaveBeenCalled();
    expect(hook.result.current.data).toEqual([]);
    expect((await actions.accept('r')).ok).toBe(false);
    expect(mockAccept).toHaveBeenCalledTimes(1);
  });
  it.each([{...accepted,data:{...accepted.data,requestId:'other'}},{ok:false,errorKind:'network_unreachable'}])(
    'reconciles an uncertain acceptance without opening a thread %#', async reply => {
      mockIncoming.mockResolvedValueOnce(page).mockResolvedValue({ok:true,data:{requests:[]}});
      mockAccept.mockResolvedValue(reply);
      const hook = await renderHook(() => useIncomingMessageRequests());
      await act(async () => { expect((await hook.result.current.accept('r')).ok).toBe(false); });
      expect(mockIncoming).toHaveBeenCalledTimes(2);
      expect(hook.result.current.data).toEqual([]);
    });
  it('forgets previews and suppresses navigation after an account change during accept', async () => {
    let finish!: (v:unknown) => void;
    mockIncoming.mockResolvedValueOnce(page).mockResolvedValue({ok:false,errorKind:'forbidden'});
    mockAccept.mockReturnValue(new Promise(r => {finish=r;}));
    const hook = await renderHook(() => useIncomingMessageRequests());
    const work = hook.result.current.accept('r');
    mockSessionRevision++;
    seedObservedOwnerSession('me-1','replacement');
    await hook.rerender({});
    finish(accepted);
    expect((await work).ok).toBe(false);
    expect(hook.result.current.data).toEqual([]);
    expect(hook.result.current.error).toBeTruthy();
  });

  describe('accepted on another phone of the same person', () => {
    const elsewhere = {...row, acceptedElsewhere: true};
    const open = {ok:true,data:{requests:[row,{...row,requestId:'q'}]}};
    const tell = (payload: Record<string, unknown> = {requestId:'r',threadId:'thread',byUserId:'me-1'}) => act(async () => {
      for (const listener of [...realtimeListeners]) listener({ type: 'request.accepted', threadId: 'thread', payload });
    });
    const held = () => { let release!: (v:unknown) => void; const promise = new Promise(r => { release = r; }); return { promise, release }; };
    beforeEach(() => { mockIncoming.mockReset().mockResolvedValue(open); mockAccept.mockReset(); mockDecline.mockReset(); });
    const start = async () => {
      const hook = await renderHook(() => useIncomingMessageRequests());
      await waitFor(() => expect(hook.result.current.data).toEqual(open.data.requests));
      return hook;
    };

    it('says so on the row, without another read, and leaves the others alone', async () => {
      const hook = await start();
      await tell();
      expect(hook.result.current.data).toEqual([elsewhere, open.data.requests[1]]);
      expect(mockIncoming).toHaveBeenCalledTimes(1);
      mockIncoming.mockResolvedValue({ok:true,data:{requests:[]}});
      await act(async () => { await hook.result.current.reload(); });
      expect(hook.result.current.data).toEqual([]);
    });
    it('is not undone by a list that was asked for before', async () => {
      const hook = await start(), old = held();
      mockIncoming.mockReturnValueOnce(old.promise);
      await act(async () => { void hook.result.current.reload(); });
      await tell();
      await act(async () => { old.release(open); });
      expect(hook.result.current.data[0]).toEqual(elsewhere);
    });
    it('counts also when the first list is still on its way', async () => {
      const first = held();
      mockIncoming.mockReturnValueOnce(first.promise);
      const hook = await renderHook(() => useIncomingMessageRequests());
      await tell();
      await act(async () => { first.release(page); });
      expect(hook.result.current.data).toEqual([elsewhere]);
    });
    it('is not said to the phone that accepts, whichever comes first, its answer or the event', async () => {
      const hook = await start(), reply = held();
      mockAccept.mockReturnValueOnce(reply.promise);
      let work!: Promise<{ok:boolean}>;
      await act(async () => { work = hook.result.current.accept('r'); });
      await tell();
      expect(hook.result.current.data[0]).toEqual(row);
      await act(async () => { reply.release(accepted); expect((await work).ok).toBe(true); });
      await tell();
      expect(hook.result.current.data).toEqual([open.data.requests[1]]);
    });
    it('a request of theirs that somebody else accepted is read again, as before', async () => {
      const hook = await start();
      await tell({requestId:'mine',threadId:'thread',byUserId:'other'});
      expect(mockIncoming).toHaveBeenCalledTimes(2);
      expect(hook.result.current.data).toEqual(open.data.requests);
    });
    it('a late accept keeps its answer when the list was read again meanwhile', async () => {
      const hook = await start(), reply = held();
      mockAccept.mockReturnValueOnce(reply.promise);
      let work!: Promise<unknown>;
      await act(async () => { work = hook.result.current.accept('r'); });
      mockIncoming.mockResolvedValue({ok:true,data:{requests:[]}});
      await act(async () => { await hook.result.current.reload(); });
      const late = {ok:true,data:{...accepted.data,alreadyAccepted:true}};
      await act(async () => { reply.release(late); expect(await work).toEqual(late); });
    });
    it.each([
      ['accept', 'already_accepted', true], ['decline', 'already_accepted', true],
      ['accept', undefined, false], ['decline', undefined, false],
    ] as const)('a late %s that was refused (%s) is named only when the server named it', async (what, reason, named) => {
      const hook = await start();
      const refusal = {ok:false,data:null,errorKind:'invalid_payload',message:'Request is already accepted',...(reason ? {reason} : {})};
      (what === 'accept' ? mockAccept : mockDecline).mockResolvedValue(refusal);
      let result!: {ok:boolean;reason?:string};
      await act(async () => { result = await hook.result.current[what]('r'); });
      expect([result.ok, result.reason]).toEqual([false, named ? 'already_accepted' : undefined]);
      expect(mockIncoming).toHaveBeenCalledTimes(2);
      expect(hook.result.current.data[0]).toEqual(named ? elsewhere : row); // the server still listed it
    });
  });

  describe('taken back by its sender', () => {
    const other = {...row, requestId: 'q'};
    const open = {ok:true,data:{requests:[row, other]}};
    const gone = {ok:false,data:null,errorKind:'invalid_payload',message:'This request is no longer available',reason:'no_longer_available'};
    const emit = (type: string, payload: Record<string, unknown> = {requestId:'r'}) => act(async () => {
      for (const listener of [...realtimeListeners]) listener({ type, payload });
    });
    const held = () => { let release!: (v:unknown) => void; const promise = new Promise(r => { release = r; }); return { promise, release }; };
    beforeEach(() => { mockIncoming.mockReset().mockResolvedValue(open); mockAccept.mockReset(); mockDecline.mockReset(); });
    const start = async () => {
      const hook = await renderHook(() => useIncomingMessageRequests());
      await waitFor(() => expect(hook.result.current.data).toEqual(open.data.requests));
      return hook;
    };

    it('leaves the open list at once, without another read and without a word, and the others stay', async () => {
      const hook = await start();
      await emit('request.cancelled');
      expect(hook.result.current.data).toEqual([other]);
      expect([hook.result.current.loading, hook.result.current.error]).toEqual([false, null]);
      expect(mockIncoming).toHaveBeenCalledTimes(1);
    });
    it('does not come back with a list that was asked for before, be it the first one', async () => {
      const first = held();
      mockIncoming.mockReturnValueOnce(first.promise);
      const hook = await renderHook(() => useIncomingMessageRequests());
      await emit('request.cancelled');
      await act(async () => { first.release(open); });
      expect(hook.result.current.data).toEqual([other]);
      const second = held();
      mockIncoming.mockReturnValueOnce(second.promise);
      await act(async () => { void hook.result.current.reload(); });
      await emit('request.cancelled', {requestId:'q'});
      await act(async () => { second.release(open); });
      expect(hook.result.current.data).toEqual([]);
    });
    it.each([[{}], [{requestId: 7}], [{requestId: 'a request of their own'}]])('an event about no request in the list (%j) changes nothing', async (payload) => {
      const hook = await start();
      await emit('request.cancelled', payload);
      expect(hook.result.current.data).toEqual(open.data.requests);
      expect(mockIncoming).toHaveBeenCalledTimes(1);
    });
    it.each(['accept', 'decline'] as const)('%s after the event is "no longer available" and asks the server nothing', async (what) => {
      const hook = await start();
      await emit('request.cancelled');
      let result!: {ok:boolean;reason?:string};
      await act(async () => { result = await hook.result.current[what]('r'); });
      expect([result.ok, result.reason]).toEqual([false, 'no_longer_available']);
      expect([mockAccept, mockDecline].map((f) => f.mock.calls.length)).toEqual([0, 0]);
    });
    it.each(['accept', 'decline'] as const)('%s that the server refuses for it says so, and the row goes even if an old list still has it', async (what) => {
      const hook = await start();
      (what === 'accept' ? mockAccept : mockDecline).mockResolvedValue(gone);
      let result!: {ok:boolean;reason?:string};
      await act(async () => { result = await hook.result.current[what]('r'); });
      expect([result.ok, result.reason]).toEqual([false, 'no_longer_available']);
      expect(hook.result.current.data).toEqual([other]);
    });
    it('the event during an answer that gets lost settles it', async () => {
      const hook = await start(), reply = held();
      mockDecline.mockReturnValueOnce(reply.promise);
      let work!: Promise<{ok:boolean;reason?:string}>;
      await act(async () => { work = hook.result.current.decline('r'); });
      await emit('request.cancelled');
      await act(async () => { reply.release({ok:false,data:null,errorKind:'network_unreachable'}); });
      expect((await work).reason).toBe('no_longer_available');
    });
    it('is caught up with after the connection was gone, quietly, and a failed try keeps the list', async () => {
      const hook = await start(), again = held();
      mockIncoming.mockReturnValueOnce(again.promise);
      await emit('stream.resumed', {});
      expect(mockIncoming).toHaveBeenCalledTimes(2);
      expect([hook.result.current.loading, hook.result.current.data]).toEqual([false, open.data.requests]);
      await act(async () => { again.release({ok:true,data:{requests:[other]}}); });
      expect(hook.result.current.data).toEqual([other]);
      mockIncoming.mockResolvedValueOnce({ok:false,errorKind:'network_unreachable'});
      await emit('stream.resumed', {});
      expect([hook.result.current.data, hook.result.current.error]).toEqual([[other], null]);
    });
    it('a read from before the connection, and one that failed, are asked again when it is back', async () => {
      const old = held();
      mockIncoming.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ok:false,errorKind:'network_unreachable'}).mockResolvedValueOnce({ok:true,data:{requests:[other]}});
      const hook = await renderHook(() => useIncomingMessageRequests());
      await emit('stream.resumed', {});
      await act(async () => { old.release(open); });
      expect(hook.result.current.data).toEqual([]);
      expect(hook.result.current.error).toBeTruthy();
      await emit('stream.resumed', {});
      expect(hook.result.current.data).toEqual([other]);
    });
  });
});

describe('outgoing request after a refusal', () => {
  const emit = (type: string) => act(async () => {
    for (const listener of [...realtimeListeners]) listener({ type, payload: { requestId: 'r' } });
  });
  it('does not recheck a refused poll when the delayed stream revocation arrives, but allows deliberate retry', async () => {
    jest.useFakeTimers();
    try {
      Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
      mockGetOutgoing.mockResolvedValueOnce({ ok: true, data: { pending: true, requestId: 'r' } })
        .mockResolvedValue({ ok: false, errorKind: 'unauthenticated' });
      const { result } = await renderHook(() => useOutgoingRequestStatus('peer'));
      await act(async () => { await jest.advanceTimersByTimeAsync(7_000); });
      expect(result.current.pending).toBeNull();
      expect(result.current.error).toBeTruthy();
      expect(mockGetOutgoing).toHaveBeenCalledTimes(2);
      for (const type of ['access.revoked', 'request.cancelled']) await emit(type);
      expect(mockGetOutgoing).toHaveBeenCalledTimes(2);
      await emit('stream.resumed');
      expect(mockGetOutgoing).toHaveBeenCalledTimes(3);
      expect(result.current.pending).toBeNull();
      await act(async () => { await jest.advanceTimersByTimeAsync(14_000); });
      expect(mockGetOutgoing).toHaveBeenCalledTimes(3);
      mockGetOutgoing.mockResolvedValueOnce({ ok: true, data: { pending: false, requestId: null } });
      await act(async () => { await result.current.reload(); });
      expect(result.current.pending).toBe(false);
      expect(mockGetOutgoing).toHaveBeenCalledTimes(4);
    } finally { jest.useRealTimers(); }
  });
  it('still retries a temporary failure when the stream resumes', async () => {
    mockGetOutgoing.mockResolvedValueOnce({ ok: false, errorKind: 'db_error' })
      .mockResolvedValueOnce({ ok: true, data: { pending: true, requestId: 'r' } });
    const { result } = await renderHook(() => useOutgoingRequestStatus('peer'));
    await emit('stream.resumed');
    expect(result.current.requestId).toBe('r');
  });
});

describe('opening an older saved or searched message', () => {
  const page = (messages: unknown[], historyRevision = 'allowed') => ({
    ok: true, data: { threadId: 't-1', messages, historyRevision },
  });
  async function latest() {
    mockGetThreadMessages.mockResolvedValueOnce(page([{ ...M('new', 'latest'), sequence: 20 }]));
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    await waitFor(() => expect(result.current.messages[0]?.id).toBe('new'));
    return result;
  }
  it('uses authorized history, not the snippet, without repeating an overlapping row', async () => {
    const result = await latest();
    mockGetThreadMessages.mockResolvedValueOnce(page([{ ...M('mid', 'middle'), sequence: 19 }]))
      .mockResolvedValueOnce(page([M('mid', 'repeat'), M('old', 'authorized body')]));
    await act(async () => { expect(await result.current.seekMessage('old', () => true)).toBe('found'); });
    expect(result.current.messages.map(row => row.body)).toEqual(['authorized body', 'middle', 'latest']);
    expect(mockGetThreadMessages).toHaveBeenLastCalledWith('t-1', '2026-08-01T10:00:00Z', 'conversation', 19);
  });
  it.each([['deleted', 'missing'], ['withdrawn', 'failed'], ['other thread', 'missing'], ['left screen', 'left'], ['repeated page', 'missing']])('refuses %s: %s', async (reason, says) => {
    const result = await latest();
    let active = true;
    mockGetThreadMessages.mockImplementationOnce(async () => {
      if (reason === 'left screen') active = false;
      const hit = { ...M('old', 'never show'), deleted: reason === 'deleted', threadId: reason === 'other thread' ? 't-2' : 't-1' };
      return page([reason === 'repeated page' ? M('new', 'repeat') : hit], reason === 'withdrawn' ? 'changed' : 'allowed');
    });
    await act(async () => { expect(await result.current.seekMessage('old', () => active)).toBe(says); });
    expect(result.current.messages.map(row => row.id)).toEqual(['new']);
  });

  /** Page n holds one row, m<n>; `target` is on the page with its number. */
  const history = (end = Infinity) => {
    let n = 0;
    mockGetThreadMessages.mockImplementation(async () => { n += 1; return page(n > end ? [] : [{ ...M(`m${n}`, `row ${n}`), sequence: 1000 - n }]); });
  };
  it('stops after 12 pages, adds nothing, and goes on from there only when asked', async () => {
    const result = await latest();
    history();
    await act(async () => { expect(await result.current.seekMessage('m20', () => true)).toBe('further'); });
    expect(mockGetThreadMessages).toHaveBeenCalledTimes(13);
    expect(result.current.messages.map(row => row.id)).toEqual(['new']);
    await act(async () => { expect(await result.current.seekMessage('m20', () => true)).toBe('found'); });
    expect(mockGetThreadMessages).toHaveBeenCalledTimes(21); // no page twice
    expect(result.current.messages.map(row => row.id)).toEqual([...Array.from({ length: 20 }, (_, i) => `m${20 - i}`), 'new']);
  });
  it('says that it is not there at the beginning of the conversation', async () => {
    const result = await latest();
    history(3);
    await act(async () => { expect(await result.current.seekMessage('nobody', () => true)).toBe('missing'); });
    expect(mockGetThreadMessages).toHaveBeenCalledTimes(5);
  });
  it('goes on after a lost connection, but not into another target', async () => {
    const result = await latest();
    mockGetThreadMessages.mockResolvedValueOnce(page([{ ...M('m1', 'row 1'), sequence: 19 }])).mockResolvedValueOnce({ ok: false, errorKind: 'network' });
    await act(async () => { expect(await result.current.seekMessage('old', () => true)).toBe('failed'); });
    mockGetThreadMessages.mockResolvedValue(page([{ ...M('old', 'here'), sequence: 18 }]));
    await act(async () => { expect(await result.current.seekMessage('old', () => true)).toBe('found'); });
    expect(mockGetThreadMessages).toHaveBeenLastCalledWith('t-1', '2026-08-01T10:00:00Z', 'conversation', 19);
    expect(result.current.messages.map(row => row.id)).toEqual(['old', 'm1', 'new']);
    mockGetThreadMessages.mockResolvedValue(page([]));
    await act(async () => { expect(await result.current.seekMessage('else', () => true)).toBe('missing'); });
    expect(mockGetThreadMessages).toHaveBeenLastCalledWith('t-1', '2026-08-01T10:00:00Z', 'conversation', 18);
  });
  it('finds each of several rows of one moment by their sequence', async () => {
    const result = await latest(); // every row here has the same createdAt
    mockGetThreadMessages.mockResolvedValueOnce(page([{ ...M('b', 'b'), sequence: 19 }, { ...M('a', 'a'), sequence: 18 }]));
    await act(async () => { expect(await result.current.seekMessage('a', () => true)).toBe('found'); });
    expect(result.current.messages.map(row => row.id)).toEqual(['a', 'b', 'new']);
  });
  it('a refusal in the middle empties the conversation and reports nothing about the message', async () => {
    const result = await latest();
    mockGetThreadMessages.mockResolvedValueOnce(page([{ ...M('m1', 'row 1'), sequence: 19 }]))
      .mockResolvedValueOnce({ ok: false, errorKind: 'forbidden', status: 403 });
    await act(async () => { expect(await result.current.seekMessage('old', () => true)).toBe('left'); });
    expect(result.current.messages).toEqual([]);
    expect(result.current.error).toBe('Conversation unavailable.');
  });
  it('is not ready while only the stored copy is there', async () => {
    let answer!: (value: unknown) => void;
    mockGetThreadMessages.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    const { result } = await renderHook(() => useThreadMessages('t-1'));
    expect(result.current.fetched).toBe(false);
    await act(async () => { expect(await result.current.seekMessage('old', () => true)).toBe('left'); });
    await act(async () => { answer(page([{ ...M('new', 'latest'), sequence: 20 }])); });
    expect(result.current.fetched).toBe(true);
  });
});

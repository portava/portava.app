/**
 * A read that found no sign-in token while the login stays was never asked, so it is no refusal: an open chat, the inbox
 * and a pending request stay as they are, on the screen and in storage, and the next read with a token goes on.
 *
 * REAL here: the hooks, services/messaging.ts, the token helper, the owner observer and the connection monitor. Only the
 * auth SDK's session read, `fetch`, the realtime stream and the session provider are synthetic.
 *
 * The controls are the point of the boundary: a 401 or 403 from the server, a sign-out and a change of account must go
 * on closing everything.
 */
// NOTE: SDK transport only; the real observer and token checks run.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; } } } };
});
const mockSession = { userId: 'owner-a' as string | null, sessionRevision: 1, isAuthed: true };
// NOTE: intentionally exhaustive — the hooks read the viewer and the session revision only.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => mockSession }));
const mockStream = new Set<(event: { type: string }) => void>();
// NOTE: intentionally exhaustive — the stream is down, so the polls carry the chat.
jest.mock('../../services/telegraphRealtimeService.ts', () => ({ telegraphRealtime: {
  subscribe: (listener: (event: { type: string }) => void) => { mockStream.add(listener); return () => { mockStream.delete(listener); }; },
  onStatus: () => () => {}, getStatus: () => 'polling',
} }));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { useGroupChat } from '../useGroupChat.ts';
import { useMyThreads, useOutgoingRequestStatus, useThreadMessages } from '../useMessaging.ts';
import { getThreadMessages } from '../../services/messaging.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../services/apiToken.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import * as connection from '../../features/telegraph/connection/connectionMonitor.ts';
import { POLL_BASE_MS } from '../../features/telegraph/sharing/shareRevocationPoller.ts';
import { useShareRevocation } from '../../features/telegraph/sharing/useShareRevocation.ts';
import type { SharedCardTruth } from '../../features/telegraph/sharing/shareApi.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, observedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const UNCHECKED = 'We could not check your sign-in, so nothing was loaded. Try again.';
const token = observedOwnerAccessToken('owner-a', 'session-a');
let hasToken = true;
let refusal: number | null = null;
let request: { pending: boolean; requestId: string | null };
const fetchMock = jest.fn();

const reply = (status: number, body: unknown) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body });
const row = (id: string) => ({ id, threadId: 't1', senderId: 'u2', body: `body of ${id}`, displayBody: `body of ${id}`, createdAt: '2026-12-01T10:00:00Z', editedAt: null, deleted: false, msgType: 'text', subtype: null });
let rows = [row('m1')];
const thread = { id: 't1', threadType: 'direct', title: null, otherMembers: [], lastMessagePreview: null };

beforeEach(async () => {
  jest.useFakeTimers();
  await AsyncStorage.clear();
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(() => ({ remove: () => undefined }) as never);
  hasToken = true; refusal = null; rows = [row('m1')]; request = { pending: true, requestId: 'r1' };
  Object.assign(mockSession, { userId: 'owner-a', sessionRevision: 1 });
  setDiscoveryViewerFromSession('owner-a'); seedObservedOwnerSession('owner-a', 'session-a');
  _setTestSupabase({ auth: {
    getSession: async () => ({ data: { session: hasToken ? { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 3600 } : null } }),
    refreshSession: async () => ({ data: { session: null } }),
  } });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    if (refusal) return reply(refusal, { error: refusal === 401 ? 'unauthenticated' : 'forbidden', message: 'No.' });
    if (url.includes('/api/trips/')) return reply(200, { threadId: 't1', threadType: 'trip', title: 'Lisbon', tripId: 'trip-1' });
    if (url.includes('/messages')) return reply(200, { threadId: 't1', messages: rows });
    if (url.includes('/outgoing-request')) return reply(200, request);
    if (url.includes('/api/me/threads')) return reply(200, { threads: [thread] });
    return reply(200, {});
  });
  globalThis.fetch = fetchMock;
});
afterEach(() => {
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); _resetTestSupabase(); mockStream.clear();
  jest.useRealTimers(); jest.restoreAllMocks(); globalThis.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const stored = async (key: string) => { const raw = await AsyncStorage.getItem(`snap:v1:${key}:owner-a`); return raw === null ? null : JSON.stringify(JSON.parse(raw)); };
const ids = (list: Array<{ id: string }>) => list.map(item => item.id);
/** Another request of the app also finds no token: Discovery turns anonymous, and with it the owner of every chat read. */
const discoveryLosesToken = () => { hasToken = false; setDiscoveryViewerFromSession(null); };
/**
 * The connection is back, and the next refresh succeeds. The auth SDK tells the app before it hands out the token, so
 * Discovery has its viewer again when the read that asked for the token goes on.
 */
const tokenComesBackWhenAsked = () => _setTestSupabase({ auth: {
  getSession: async () => ({ data: { session: hasToken ? { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 3600 } : null } }),
  refreshSession: async () => { hasToken = true; setDiscoveryViewerFromSession('owner-a'); emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession('owner-a', 'session-a')); return { data: { session: { access_token: token } } }; },
} });

/** The next request to `path` waits for its answer until `release` is called; the others are answered as usual. */
const holdNext = (path: string) => {
  const usual = fetchMock.getMockImplementation()!; let release!: (answer: unknown) => void, held = 0;
  fetchMock.mockImplementation(async (url: string, init: unknown) => {
    if (held || !url.includes(path)) return usual(url, init);
    held++; return new Promise(resolve => { release = resolve; });
  });
  return { held: () => held, release: (answer: unknown) => act(async () => { release(answer); await jest.advanceTimersByTimeAsync(0); }) };
};
const PAGE = () => reply(200, { threadId: 't1', messages: rows });
const REMOVED = reply(403, { error: 'forbidden', message: 'Not an active member of this thread' });
/** What ends every answer Discovery still waits for, while the person stays signed in. */
const muteSomebody = () => { invalidateDiscoveryCaches(); };

describe('the group chat', () => {
  const open = async () => { const view = await renderHook(() => useGroupChat('trip', 'trip-1')); await pass(0); expect(view.result.current.state).toBe('active'); return view; };

  it.each([['no token', () => { hasToken = false; }], ['no token, and Discovery is anonymous', discoveryLosesToken]])('stays open with %s, and reads on once there is one', async (_name, lose) => {
    const { result } = await open();
    const note = jest.spyOn(connection, 'noteTelegraphRequest');
    lose(); fetchMock.mockClear();
    await pass(10_000);
    expect(fetchMock).not.toHaveBeenCalled(); expect(note).not.toHaveBeenCalled();
    expect(result.current.state).toBe('active'); expect(ids(result.current.messages)).toEqual(['m1']);

    await act(async () => { await result.current.loadMore(); result.current.reload(); });
    await pass(0);
    expect(result.current.state).toBe('active'); expect(ids(result.current.messages)).toEqual(['m1']);

    hasToken = true; setDiscoveryViewerFromSession('owner-a'); rows = [row('m2'), row('m1')];
    await pass(5_000);
    expect(ids(result.current.messages).sort()).toEqual(['m1', 'm2']);
  });

  it('stays open when the token comes back during the very read that missed it', async () => {
    const { result } = await open();
    discoveryLosesToken(); await pass(5_000);
    tokenComesBackWhenAsked(); rows = [row('m2'), row('m1')];
    await pass(5_000);
    expect(hasToken).toBe(true); expect(result.current.state).toBe('active'); expect(ids(result.current.messages)).toEqual(['m1']);
    await pass(5_000);
    expect(ids(result.current.messages).sort()).toEqual(['m1', 'm2']);
  });

  it('opened without a token it names the reason and offers another try, never a lost membership', async () => {
    hasToken = false;
    const { result } = await renderHook(() => useGroupChat('trip', 'trip-1')); await pass(0);
    expect(result.current).toMatchObject({ state: 'error', errorMessage: UNCHECKED });
    hasToken = true;
    await act(async () => { result.current.reload(); }); await pass(0);
    expect(result.current.state).toBe('active');
  });

  it.each([401, 403])('a %s from the server still closes it, and a missing token does not open it again', async status => {
    const { result } = await open();
    refusal = status; await pass(5_000);
    expect(result.current).toMatchObject({ state: 'no_access', thread: null, messages: [] });
    hasToken = false;
    await act(async () => { result.current.reload(); }); await pass(0);
    expect(result.current).toMatchObject({ state: 'error', thread: null, messages: [] });
  });

  it.each([
    ['the login has ended', () => { hasToken = false; emitObservedAuthEvent('SIGNED_OUT', null); }],
    ['signing out has begun and the token is still there', () => { setDiscoveryViewerFromSession(null); }],
    ['another account has signed in', () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-b', 'session-b')); }],
  ])('is still closed when %s', async (_name, end) => {
    const { result } = await open();
    end(); fetchMock.mockClear(); await pass(5_000);
    expect(result.current).toMatchObject({ state: 'no_access', thread: null, messages: [] }); expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the group chat, while a read is on its way', () => {
  const open = async () => { const view = await renderHook(() => useGroupChat('trip', 'trip-1')); await pass(0); expect(view.result.current.state).toBe('active'); return view; };

  it('stays open when somebody is muted meanwhile, and the next read goes on', async () => {
    const { result } = await open();
    const read = holdNext('/messages'); await pass(5_000); expect(read.held()).toBe(1);
    muteSomebody(); rows = [row('m2'), row('m1')]; await read.release(PAGE());
    expect(result.current.state).toBe('active'); expect(ids(result.current.messages)).toEqual(['m1']);
    await pass(5_000);
    expect(ids(result.current.messages).sort()).toEqual(['m1', 'm2']);
  });

  it('stays open when the read fails only after the token was lost and came back', async () => {
    const { result } = await open();
    const read = holdNext('/messages'); await pass(5_000); expect(read.held()).toBe(1);
    discoveryLosesToken(); hasToken = true; setDiscoveryViewerFromSession('owner-a');
    await read.release(reply(503, { error: 'db_error' }));
    expect(result.current.state).toBe('active'); expect(ids(result.current.messages)).toEqual(['m1']);
  });

  it.each([['the token is lost', discoveryLosesToken], ['somebody is muted', muteSomebody]])('is closed by the 403 to it, also when %s meanwhile', async (_name, meanwhile) => {
    const { result } = await open();
    const read = holdNext('/messages'); await pass(5_000); expect(read.held()).toBe(1);
    meanwhile(); await read.release(REMOVED);
    expect(result.current).toMatchObject({ state: 'no_access', thread: null, messages: [] });
  });

  it('stays open after a 401 to a token that ran out meanwhile', async () => {
    const { result } = await open();
    const read = holdNext('/messages'); await pass(5_000);
    discoveryLosesToken(); await read.release(reply(401, { error: 'unauthenticated' }));
    expect(result.current.state).toBe('active'); expect(ids(result.current.messages)).toEqual(['m1']);
  });

  it('is closed when signing out has begun meanwhile', async () => {
    const { result } = await open();
    const read = holdNext('/messages'); await pass(5_000);
    setDiscoveryViewerFromSession(null); await read.release(PAGE());
    expect(result.current).toMatchObject({ state: 'no_access', thread: null, messages: [] });
  });

  it('is closed when the token at hand is already somebody else\'s', async () => {
    const { result } = await open();
    const read = holdNext('/messages'); await pass(5_000);
    const session = { access_token: observedOwnerAccessToken('owner-b', 'session-b'), expires_at: Math.floor(Date.now() / 1000) + 3600 };
    _setTestSupabase({ auth: { getSession: async () => ({ data: { session } }), refreshSession: async () => ({ data: { session } }) } });
    muteSomebody(); await read.release(PAGE());
    expect(result.current).toMatchObject({ state: 'no_access', thread: null, messages: [] });
  });
});

describe('a direct chat', () => {
  const KEY = 'messages:thread:v2:t1';
  const open = async () => { const view = await renderHook(() => useThreadMessages('t1')); await pass(0); expect(ids(view.result.current.messages)).toEqual(['m1']); return view; };

  it.each([['no token', () => { hasToken = false; }], ['no token, and Discovery is anonymous', discoveryLosesToken]])('keeps its messages and its stored copy with %s, and reads on once there is one', async (_name, lose) => {
    const { result } = await open();
    const copy = await stored(KEY); expect(copy).toContain('m1');
    lose(); fetchMock.mockClear();
    await pass(9_000); await act(async () => { await result.current.reload(); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ids(result.current.messages)).toEqual(['m1']); expect(result.current.error).toBeNull(); expect(await stored(KEY)).toBe(copy);

    hasToken = true; setDiscoveryViewerFromSession('owner-a'); rows = [row('m2'), row('m1')];
    await pass(3_000);
    expect(ids(result.current.messages)).toEqual(['m1', 'm2']);
  });

  it('keeps its messages and its stored copy when the token comes back during the very read that missed it', async () => {
    const { result } = await open();
    const copy = await stored(KEY);
    discoveryLosesToken(); await pass(3_000);
    tokenComesBackWhenAsked(); await pass(3_000);
    expect(hasToken).toBe(true); expect(ids(result.current.messages)).toEqual(['m1']); expect(result.current.error).toBeNull(); expect(await stored(KEY)).toBe(copy);
  });

  it('opened without a token it shows the stored copy, and the reason only when there is none', async () => {
    const first = await open(); await first.unmount();
    hasToken = false;
    const again = await renderHook(() => useThreadMessages('t1')); await pass(0);
    expect(ids(again.result.current.messages)).toEqual(['m1']); expect(again.result.current.error).toBeNull(); await again.unmount();

    await AsyncStorage.clear();
    const { result } = await renderHook(() => useThreadMessages('t1')); await pass(0);
    expect(result.current).toMatchObject({ messages: [], error: UNCHECKED });
    hasToken = true; await pass(3_000);
    expect(ids(result.current.messages)).toEqual(['m1']); expect(result.current.error).toBeNull();
  });

  it.each([401, 403, 404])('a %s from the server still empties it and clears the stored copy', async status => {
    const { result } = await open();
    refusal = status; if (status === 404) fetchMock.mockImplementation(async () => reply(404, { error: 'not_found' }));
    await pass(3_000);
    expect(result.current).toMatchObject({ messages: [], error: 'Conversation unavailable.' }); expect(await stored(KEY)).toBeNull();
  });

  it.each([
    ['the login has ended', () => { hasToken = false; emitObservedAuthEvent('SIGNED_OUT', null); }],
    ['signing out has begun and the token is still there', () => { setDiscoveryViewerFromSession(null); }],
    ['another account has signed in', () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-b', 'session-b')); }],
  ])('is still emptied when %s', async (_name, end) => {
    const { result } = await open();
    end(); fetchMock.mockClear(); await pass(3_000);
    expect(result.current).toMatchObject({ messages: [], error: 'Conversation unavailable.' });
    expect(await stored(KEY)).toBeNull(); expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('a direct chat, while a read is on its way', () => {
  const KEY = 'messages:thread:v2:t1';
  const open = async () => { const view = await renderHook(() => useThreadMessages('t1')); await pass(0); expect(ids(view.result.current.messages)).toEqual(['m1']); return view; };

  it('keeps its messages and its stored copy when somebody is muted meanwhile', async () => {
    const { result } = await open();
    const copy = await stored(KEY); expect(copy).toContain('m1');
    const read = holdNext('/messages'); await pass(3_000); expect(read.held()).toBe(1);
    muteSomebody(); rows = [row('m2'), row('m1')]; await read.release(PAGE());
    expect(ids(result.current.messages)).toEqual(['m1']); expect(result.current.error).toBeNull(); expect(await stored(KEY)).toBe(copy);
    await pass(3_000);
    expect(ids(result.current.messages)).toEqual(['m1', 'm2']);
  });

  it.each([['the token is lost', discoveryLosesToken], ['somebody is muted', muteSomebody]])('is emptied by the 403 to it, also when %s meanwhile', async (_name, meanwhile) => {
    const { result } = await open();
    const read = holdNext('/messages'); await pass(3_000);
    meanwhile(); await read.release(REMOVED);
    expect(result.current).toMatchObject({ messages: [], error: 'Conversation unavailable.' }); expect(await stored(KEY)).toBeNull();
  });

  it.each([
    ['another account has signed in', () => { setDiscoveryViewerFromSession('owner-b'); emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-b', 'session-b')); }],
    ['the same person has signed in again', () => { emitObservedAuthEvent('SIGNED_OUT', null); emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-a', 'session-a2')); }],
  ])('a 403 to an earlier login is not handed on when %s', async (_name, change) => {
    const read = holdNext('/messages'); let answer: unknown;
    void getThreadMessages('t1').then(result => { answer = result; }); await pass(0); expect(read.held()).toBe(1);
    change(); await read.release(REMOVED);
    expect(answer).toMatchObject({ ok: false, errorKind: 'unauthenticated' }); expect(answer).not.toHaveProperty('message');
  });
});

describe('the inbox', () => {
  const open = async () => { const view = await renderHook(() => useMyThreads()); await pass(0); expect(ids(view.result.current.data)).toEqual(['t1']); return view; };

  it('keeps the list and its stored copy without a token, also when it is pulled to refresh', async () => {
    const { result } = await open();
    const copy = await stored('messages_v3'); expect(copy).toContain('t1');
    hasToken = false; await pass(7_000); await act(async () => { await result.current.refresh(); });
    expect(ids(result.current.data)).toEqual(['t1']); expect(result.current).toMatchObject({ error: null, refreshing: false });
    expect(await stored('messages_v3')).toBe(copy);
  });

  it('keeps the list and its stored copy when somebody is muted while it is read, and a 403 still clears both', async () => {
    const { result } = await open();
    const copy = await stored('messages_v3');
    let read = holdNext('/api/me/threads'); await pass(7_000); expect(read.held()).toBe(1);
    muteSomebody(); await read.release(reply(200, { threads: [] }));
    expect(ids(result.current.data)).toEqual(['t1']); expect(result.current.error).toBeNull(); expect(await stored('messages_v3')).toBe(copy);
    read = holdNext('/api/me/threads'); await pass(7_000); expect(read.held()).toBe(1);
    discoveryLosesToken(); await read.release(reply(403, { error: 'forbidden' }));
    expect(result.current).toMatchObject({ data: [], error: 'Inbox unavailable.' }); expect(await stored('messages_v3')).toBeNull();
  });

  it('says why when there is no list to show, and a refusal still clears it', async () => {
    hasToken = false;
    const { result } = await renderHook(() => useMyThreads()); await pass(0);
    expect(result.current).toMatchObject({ data: [], error: UNCHECKED });
    hasToken = true; await pass(7_000);
    expect(ids(result.current.data)).toEqual(['t1']); expect(result.current.error).toBeNull();
    refusal = 401; await pass(7_000);
    expect(result.current).toMatchObject({ data: [], error: 'Inbox unavailable.' }); expect(await stored('messages_v3')).toBeNull();
  });
});

describe('a pending message request', () => {
  const open = async () => { const view = await renderHook(() => useOutgoingRequestStatus('u2')); await pass(0); expect(view.result.current).toMatchObject({ pending: true, requestId: 'r1' }); return view; };
  const accepted = () => act(async () => { for (const listener of [...mockStream]) listener({ type: 'request.accepted' }); await jest.advanceTimersByTimeAsync(0); });

  it('stays through a poll without a token, and the acceptance is still heard', async () => {
    const { result } = await open();
    const note = jest.spyOn(connection, 'noteTelegraphRequest');
    hasToken = false; await pass(7_000);
    expect(note).not.toHaveBeenCalled(); expect(result.current).toMatchObject({ pending: true, requestId: 'r1', error: null });
    hasToken = true; request = { pending: false, requestId: null };
    await accepted();
    expect(result.current).toMatchObject({ pending: false, error: null });
  });

  it('stays through an own check without a token, says why, and the next poll goes on', async () => {
    const { result } = await open();
    hasToken = false; await act(async () => { await result.current.reload(); });
    expect(result.current).toMatchObject({ pending: true, requestId: 'r1', error: UNCHECKED });
    hasToken = true; await pass(7_000);
    expect(result.current).toMatchObject({ pending: true, requestId: 'r1', error: null });
  });

  it('is asked for again by itself when the first check found no token', async () => {
    hasToken = false;
    const { result } = await renderHook(() => useOutgoingRequestStatus('u2')); await pass(0);
    expect(result.current).toMatchObject({ pending: null, error: UNCHECKED });
    hasToken = true; request = { pending: false, requestId: null }; await pass(7_000);
    expect(result.current).toMatchObject({ pending: false, error: null });
  });

  it('stays when a mute makes the answers of Discovery stale, and can still be asked for again', async () => {
    const { result, rerender } = await open();
    await act(async () => { invalidateDiscoveryCaches(); }); await rerender(undefined);
    expect(result.current).toMatchObject({ pending: true, requestId: 'r1', error: null });
    fetchMock.mockClear(); await act(async () => { await result.current.reload(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    request = { pending: false, requestId: null }; await pass(7_000);
    expect(result.current).toMatchObject({ pending: false, error: null });
  });

  it('stays while Discovery is anonymous, and the acceptance is heard afterwards', async () => {
    const { result, rerender } = await open();
    discoveryLosesToken(); await pass(7_000); await rerender(undefined);
    expect(result.current).toMatchObject({ pending: true, requestId: 'r1' });
    hasToken = true; setDiscoveryViewerFromSession('owner-a'); request = { pending: false, requestId: null };
    await accepted();
    expect(result.current).toMatchObject({ pending: false, error: null });
  });

  it('is asked for again by itself when the chat was opened while Discovery was anonymous', async () => {
    discoveryLosesToken();
    const { result } = await renderHook(() => useOutgoingRequestStatus('u2')); await pass(0);
    expect(result.current).toMatchObject({ pending: null, error: UNCHECKED });
    hasToken = true; setDiscoveryViewerFromSession('owner-a'); await pass(7_000);
    expect(result.current).toMatchObject({ pending: true, requestId: 'r1', error: null });
  });

  it('is dropped by the next poll when signing out has begun and the token is still there', async () => {
    const { result } = await open();
    setDiscoveryViewerFromSession(null); fetchMock.mockClear(); await pass(7_000);
    expect(result.current).toMatchObject({ pending: null, requestId: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['the login has ended', () => { hasToken = false; emitObservedAuthEvent('SIGNED_OUT', null); }],
    ['another account has signed in', () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-b', 'session-b')); }],
  ])('is dropped when %s', async (_name, end) => {
    const { result, rerender } = await open();
    await act(async () => { end(); }); await rerender(undefined); fetchMock.mockClear();
    expect(result.current.pending).toBeNull();
    await accepted(); await pass(7_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is still dropped after a 401, and later events are not used', async () => {
    const { result } = await open();
    refusal = 401; await pass(7_000);
    expect(result.current).toMatchObject({ pending: null, error: 'Could not check message requests. Try again.' });
    refusal = null; fetchMock.mockClear(); await accepted(); await pass(7_000);
    expect(fetchMock).not.toHaveBeenCalled(); expect(result.current.pending).toBeNull();
  });
});

describe('a shared card in an open chat', () => {
  const ref = { objectType: 'POST' as const, objectId: 'p1', messageId: 'm1' };
  const projection = { objectType: 'POST' as const, objectId: 'p1', title: 'Live post', subtitle: null, imageUrl: null, projectionVersion: 'v1', deepLink: '/post/p1' };
  const live = { state: 'live', objectType: 'POST', objectId: 'p1', status: 'active', projection, actions: [], deepLink: '/post/p1' } as unknown as SharedCardTruth;
  const asked = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/share-projections')).length;
  beforeEach(() => { jest.spyOn(Math, 'random').mockReturnValue(0.5); }); // no jitter

  it.each([['no token', () => { hasToken = false; }], ['no token, and Discovery is anonymous', discoveryLosesToken]])('keeps what it had when a poll finds %s, and the next poll waits twice as long', async (_name, lose) => {
    const { result } = await renderHook(() => useShareRevocation('t1', ref, live));
    lose(); await pass(POLL_BASE_MS);
    expect(result.current.state).toBe('available'); expect(asked()).toBe(0);
    hasToken = true; setDiscoveryViewerFromSession('owner-a');
    await pass(2 * POLL_BASE_MS - 1); expect(asked()).toBe(0);
    await pass(1); expect(asked()).toBe(1);
  });

  it('is not withdrawn when the token comes back during the very poll that missed it', async () => {
    const { result } = await renderHook(() => useShareRevocation('t1', ref, live));
    discoveryLosesToken(); tokenComesBackWhenAsked(); await pass(POLL_BASE_MS);
    expect(hasToken).toBe(true); expect(asked()).toBe(0); expect(result.current.state).toBe('available');
  });

  it('is not known, and not withdrawn, when its first read found no token', async () => {
    hasToken = false;
    const { result } = await renderHook(() => useShareRevocation('t1', ref, null)); await pass(0);
    expect(result.current).toEqual({ state: 'unknown', reason: null, resolved: null });
  });

  it('is kept when somebody is muted while the poll is on its way', async () => {
    const { result } = await renderHook(() => useShareRevocation('t1', ref, live));
    const read = holdNext('/share-projections'); await pass(POLL_BASE_MS); expect(read.held()).toBe(1);
    muteSomebody(); await read.release(reply(200, { threadId: 't1', projections: [], unsupported: [] }));
    expect(result.current.state).toBe('available');
  });

  it.each([['the token is lost', discoveryLosesToken], ['somebody is muted', muteSomebody]])('is withdrawn by the 403 to a poll, also when %s meanwhile', async (_name, meanwhile) => {
    const { result } = await renderHook(() => useShareRevocation('t1', ref, live));
    const read = holdNext('/share-projections'); await pass(POLL_BASE_MS); expect(read.held()).toBe(1);
    meanwhile(); await read.release(REMOVED);
    expect(result.current).toMatchObject({ state: 'unavailable', reason: 'unauthorized' });
  });

  it.each([401, 403])('is still withdrawn after a %s from the server', async status => {
    const { result } = await renderHook(() => useShareRevocation('t1', ref, live));
    refusal = status; await pass(POLL_BASE_MS);
    expect(result.current).toMatchObject({ state: 'unavailable', reason: 'unauthorized' });
  });

  it('is still withdrawn when the login has ended', async () => {
    const { result } = await renderHook(() => useShareRevocation('t1', ref, live));
    hasToken = false; emitObservedAuthEvent('SIGNED_OUT', null); await pass(POLL_BASE_MS);
    expect(result.current).toMatchObject({ state: 'unavailable', reason: 'unauthorized' });
  });
});

it.each([
  ['an open invitation', { reason: 'pending_invite', message: 'Lời mời của bạn đang chờ phản hồi. Hãy chấp nhận lời mời để vào cuộc trò chuyện này.' }, 'pending_invite'],
  ['any other refusal, also one whose words speak of an invite', { message: 'You must be an accepted trip member; the invite is over.' }, 'no_access'],
])('a trip chat refused for %s: the reason decides, not the words', async (_name, body, state) => {
  fetchMock.mockImplementation(async () => reply(403, { error: 'forbidden', ...body }));
  const { result } = await renderHook(() => useGroupChat('trip', 'trip-1')); await pass(0);
  expect(result.current).toMatchObject({ state, thread: null, messages: [] });
});

/**
 * The copy of a conversation that this phone keeps for offline reading: it goes when the person has lost the
 * conversation or signed out, and it is shown while they have not.
 *
 * REAL here: the hooks, services/messaging.ts, the copy itself and AsyncStorage's own test double. Only the auth SDK's
 * session read, `fetch`, the realtime stream and the session provider are synthetic.
 */
// NOTE: SDK transport only; the real observer and token checks run.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; } } } };
});
const mockSession = { userId: 'owner-a' as string | null, sessionRevision: 1, isAuthed: true };
// NOTE: intentionally exhaustive — the hooks read the viewer and the session revision only.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => mockSession }));
const mockStream = new Set<(event: unknown) => void>();
// NOTE: intentionally exhaustive — events are handed out by the tests.
jest.mock('../../services/telegraphRealtimeService.ts', () => ({ telegraphRealtime: {
  subscribe: (listener: (event: unknown) => void) => { mockStream.add(listener); return () => { mockStream.delete(listener); }; },
  onStatus: () => () => {}, getStatus: () => 'polling',
} }));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { useMyThreads, useThreadMessages } from '../useMessaging.ts';
import * as deviceTiming from '../../lib/perf/deviceTiming.ts';
import { leaveThread } from '../../services/messaging.ts';
import { clearTelegraphOutboxForOwner } from '../../features/telegraph/outbox/runtime.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../services/apiToken.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const token = observedOwnerAccessToken('owner-a', 'session-a');
const fetchMock = jest.fn();
const reply = (status: number, body: unknown) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body });
const row = (threadId: string) => ({ id: `m-${threadId}`, threadId, senderId: 'u2', body: `text of ${threadId}`, displayBody: `text of ${threadId}`, createdAt: '2026-12-01T10:00:00Z', editedAt: null, deleted: false, msgType: 'text', subtype: null });
const summary = (id: string, more = {}) => ({ id, threadType: 'group', title: null, archivedAt: null, otherMembers: [], lastMessagePreview: null, ...more });

let offline: boolean;
let inbox: () => { status: number; body: unknown };
let refused: Set<string>;

beforeEach(async () => {
  jest.useFakeTimers();
  await AsyncStorage.clear();
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(() => ({ remove: () => undefined }) as never);
  offline = false; refused = new Set(); inbox = () => ({ status: 200, body: { threads: [summary('t1'), summary('t2')] } });
  Object.assign(mockSession, { userId: 'owner-a', sessionRevision: 1 });
  setDiscoveryViewerFromSession('owner-a'); seedObservedOwnerSession('owner-a', 'session-a');
  _setTestSupabase({ auth: {
    getSession: async () => ({ data: { session: { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 3600 } } }),
    refreshSession: async () => ({ data: { session: null } }),
  } });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    if (offline) throw new TypeError('Network request failed');
    if (url.includes('/api/me/threads')) { const answer = inbox(); return reply(answer.status, answer.body); }
    if (url.endsWith('/leave')) return reply(200, { ok: true });
    const thread = url.match(/\/api\/threads\/([^/]+)\/messages/)?.[1];
    if (thread) return refused.has(thread) ? reply(403, { error: 'forbidden', message: 'Not a member of this thread' }) : reply(200, { threadId: thread, messages: [row(thread)] });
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
const say = (event: unknown) => act(async () => { for (const listener of [...mockStream]) listener(event); await jest.advanceTimersByTimeAsync(0); });
const kept = async (thread: string, owner = 'owner-a') => (await AsyncStorage.getItem(`snap:v1:messages:thread:v2:${thread}:${owner}`)) !== null;
const texts = (view: { result: { current: { messages: Array<{ body: string | null }> } } }) => view.result.current.messages.map(message => message.body);

const openThread = async (id: string) => { const view = await renderHook(() => useThreadMessages(id)); await pass(10); return view; };
const openInbox = async () => { const view = await renderHook(() => useMyThreads()); await pass(10); return view; };
/** Opens a conversation online once, so that the phone keeps a copy. */
const readOnce = async (id: string) => { const view = await openThread(id); expect(texts(view)).toEqual([`text of ${id}`]); await view.unmount(); await pass(10); expect(await kept(id)).toBe(true); };
const readOffline = async (id: string) => { offline = true; const view = await openThread(id); await pass(300); const seen = texts(view); await view.unmount(); return seen; };
/** The next request to `path` waits for its answer until the returned function is called. */
const holdNext = (path: string) => {
  const usual = fetchMock.getMockImplementation()!; let release!: () => void, held = false;
  fetchMock.mockImplementation(async (url: string, init: unknown) => {
    if (held || !url.includes(path)) return usual(url, init);
    held = true; const answer = await usual(url, init);
    return new Promise(resolve => { release = () => resolve(answer); });
  });
  return () => act(async () => { release(); await jest.advanceTimersByTimeAsync(10); });
};

describe('a conversation the person has lost', () => {
  it('is not readable offline after a complete inbox no longer lists it; the others stay', async () => {
    await readOnce('t1'); await readOnce('t2');
    inbox = () => ({ status: 200, body: { threads: [summary('t2')] } });
    const list = await openInbox(); await list.unmount();
    expect(await kept('t1')).toBe(false); expect(await kept('t2')).toBe(true);
    expect(await readOffline('t1')).toEqual([]);
  });

  it('goes as well when it is dropped while the inbox is open', async () => {
    await readOnce('t1');
    const list = await openInbox(); expect(await kept('t1')).toBe(true);
    inbox = () => ({ status: 200, body: { threads: [] } });
    await pass(7_100);
    expect(await kept('t1')).toBe(false);
    await list.unmount();
  });

  it.each([
    ['names conversations it could not check', () => ({ status: 200, body: { threads: [summary('t2')], degraded: ['circle_chats'] } })],
    ['carries no list', () => ({ status: 200, body: {} })],
    ['is a failure', () => ({ status: 500, body: { error: 'db_error' } })],
    ['is so long that the database may have cut it', () => ({ status: 200, body: { threads: Array.from({ length: 1000 }, (_, i) => summary(`other-${i}`)) } })],
    ['lists it as archived', () => ({ status: 200, body: { threads: [summary('t1', { archivedAt: '2026-12-02T00:00:00Z' })] } })],
  ])('is not taken for lost by an inbox that %s', async (_name, answer) => {
    await readOnce('t1');
    inbox = answer;
    const list = await openInbox(); await list.unmount();
    expect(await kept('t1')).toBe(true);
  });

  it('is not taken for lost by an inbox that was asked before the conversation was opened', async () => {
    inbox = () => ({ status: 200, body: { threads: [] } });
    const release = holdNext('/api/me/threads');
    const list = await openInbox();
    await readOnce('t1');
    await release();
    expect(await kept('t1')).toBe(true);
    await list.unmount();
  });

  it("leaves another account's copy alone", async () => {
    await readOnce('t1');
    await AsyncStorage.setItem('snap:v1:messages:thread:v2:t1:owner-b', JSON.stringify({ data: [row('t1')], savedAt: 1 }));
    inbox = () => ({ status: 200, body: { threads: [] } });
    const list = await openInbox(); await list.unmount();
    expect(await kept('t1')).toBe(false); expect(await kept('t1', 'owner-b')).toBe(true);
  });

  it('goes when the server refuses the open conversation', async () => {
    await readOnce('t1');
    refused.add('t1');
    const view = await openThread('t1'); await view.unmount();
    expect(await kept('t1')).toBe(false);
  });

  it('goes when the person leaves or deletes it, also with a read still on its way', async () => {
    const view = await openThread('t1'); expect(await kept('t1')).toBe(true);
    const release = holdNext('/api/threads/t1/messages');
    await act(async () => { void view.result.current.reload(); await jest.advanceTimersByTimeAsync(0); });
    await act(async () => { expect((await leaveThread('t1')).ok).toBe(true); });
    await release();
    expect(await kept('t1')).toBe(false);
    await view.unmount();
  });

  it('stays when leaving failed', async () => {
    await readOnce('t1');
    offline = true;
    await act(async () => { expect((await leaveThread('t1')).ok).toBe(false); });
    expect(await kept('t1')).toBe(true);
  });

  it.each([['the inbox', openInbox], ['another conversation', () => openThread('t2')]])('goes when the stream says that this person left, with %s open', async (_name, open) => {
    await readOnce('t1');
    const view = await open();
    offline = true;
    await say({ type: 'member.left', threadId: 't1', payload: { userId: 'u2' }, ts: '' });
    expect(await kept('t1')).toBe(true); // somebody else left
    await say({ type: 'member.left', threadId: 't1', payload: { userId: 'owner-a' }, ts: '' });
    await pass(10);
    expect(await kept('t1')).toBe(false);
    await view.unmount();
  });

  it('is checked at once when the stream says that an access was withdrawn', async () => {
    await readOnce('t1');
    const list = await openInbox(); const view = await openThread('t2');
    inbox = () => ({ status: 200, body: { threads: [summary('t2')] } }); refused.add('t2');
    await say({ type: 'access.revoked', ts: '' }); await pass(10);
    expect(await kept('t1')).toBe(false); expect(await kept('t2')).toBe(false);
    await view.unmount(); await list.unmount();
  });
});

describe('the saved inbox after the person left or deleted a conversation', () => {
  const INBOX = 'snap:v1:messages_v3:owner-a';
  const list = (...ids: string[]) => ({ status: 200, body: { threads: ids.map(id => summary(id, { title: `title of ${id}`, lastMessagePreview: `end of ${id}` })) } });
  const saved = async (key = INBOX) => { const raw = await AsyncStorage.getItem(key); return raw === null ? null : (JSON.parse(raw).data as Array<{ id: string }>).map(thread => thread.id); };
  const leave = () => act(async () => { expect((await leaveThread('t1')).ok).toBe(true); });
  /** Opens the inbox online once, so that the phone keeps a copy. */
  const inboxOnce = async () => { const view = await openInbox(); await view.unmount(); expect(await saved()).toEqual(['t1', 't2']); };
  beforeEach(() => { inbox = () => list('t1', 't2'); });

  it('no longer names it, before any other inbox is read; the others stay, and so does the age of the copy', async () => {
    await inboxOnce();
    const { savedAt } = JSON.parse((await AsyncStorage.getItem(INBOX))!);
    await AsyncStorage.setItem('snap:v1:messages_v3:owner-b', JSON.stringify({ data: [summary('t1')], savedAt: 1 }));
    await pass(1_000);
    await leave();
    const raw = (await AsyncStorage.getItem(INBOX))!;
    expect(raw).not.toContain('of t1'); expect(await saved()).toEqual(['t2']);
    expect(JSON.parse(raw).savedAt).toBe(savedAt);
    expect(await saved('snap:v1:messages_v3:owner-b')).toEqual(['t1']);
    offline = true;
    const view = await openInbox(); expect(view.result.current.data.map(thread => thread.id)).toEqual(['t2']); await view.unmount();
  });

  it('is not given it back by an answer that was asked for before; one asked for since counts', async () => {
    const view = await openInbox();
    const release = holdNext('/api/me/threads');
    await act(async () => { void view.result.current.reload(); await jest.advanceTimersByTimeAsync(0); });
    await leave();
    await release();
    expect(await saved()).toEqual(['t2']); expect(view.result.current.data.map(thread => thread.id)).toEqual(['t2']);
    await pass(7_100); // they are in it again, and the list is the one that came too late
    expect(await saved()).toEqual(['t1', 't2']);
    await view.unmount();
  });

  it('goes at once on their other devices as well, and not when somebody else left', async () => {
    await inboxOnce();
    const view = await openThread('t2');
    offline = true;
    await say({ type: 'member.left', threadId: 't1', payload: { userId: 'u2' }, ts: '' }); await pass(10);
    expect(await saved()).toEqual(['t1', 't2']);
    await say({ type: 'member.left', threadId: 't1', payload: { userId: 'owner-a' }, ts: '' }); await pass(10);
    expect(await saved()).toEqual(['t2']);
    await view.unmount();
  });

  it('does not replace a newer inbox that is saved meanwhile', async () => {
    await inboxOnce();
    const read = AsyncStorage.getItem as jest.Mock; const usual = read.getMockImplementation()!; let go!: () => void;
    read.mockImplementationOnce(async (key: string) => { const old = await usual(key); await new Promise<void>(resolve => { go = resolve; }); return old; });
    try {
      let leaving!: ReturnType<typeof leaveThread>;
      await act(async () => { leaving = leaveThread('t1'); await jest.advanceTimersByTimeAsync(10); });
      inbox = () => list('t2', 't3');
      const view = await openInbox(); await view.unmount();
      await act(async () => { go(); await leaving; });
      expect(await saved()).toEqual(['t2', 't3']);
    } finally { read.mockImplementation(usual); }
  });

  it('is dropped as a whole when it cannot be read', async () => {
    await AsyncStorage.setItem(INBOX, '[{"id":"t1","title":"title of t1"');
    await leave();
    expect(await AsyncStorage.getItem(INBOX)).toBeNull();
  });

  it('stays when leaving failed', async () => {
    await inboxOnce();
    offline = true;
    await act(async () => { expect((await leaveThread('t1')).ok).toBe(false); });
    expect(await saved()).toEqual(['t1', 't2']);
  });
});

describe('sign-out', () => {
  it("removes every saved conversation and inbox of that account, and nobody else's", async () => {
    await readOnce('t1');
    const list = await openInbox(); await list.unmount();
    await AsyncStorage.multiSet([['snap:v1:messages:owner-a', '{}'], ['snap:v1:messages_v3:owner-b', '{}'], ['snap:v1:trips:owner-a', '{}']]);
    await clearTelegraphOutboxForOwner('owner-a');
    expect((await AsyncStorage.getAllKeys()).filter(key => key.startsWith('snap:')).sort()).toEqual(['snap:v1:messages_v3:owner-b', 'snap:v1:trips:owner-a']);
  });

  it('is not undone by an answer that was still on its way', async () => {
    const list = await openInbox(); const view = await openThread('t1');
    const inboxAnswer = holdNext('/api/me/threads');
    await act(async () => { void list.result.current.reload(); await jest.advanceTimersByTimeAsync(0); });
    const threadAnswer = holdNext('/api/threads/t1/messages');
    await act(async () => { void view.result.current.reload(); await jest.advanceTimersByTimeAsync(0); });
    await act(async () => { await clearTelegraphOutboxForOwner('owner-a'); });
    await inboxAnswer(); await threadAnswer();
    expect((await AsyncStorage.getAllKeys()).filter(key => key.startsWith('snap:'))).toEqual([]);
    await view.unmount(); await list.unmount();
  });
});

describe('a conversation the person still has', () => {
  /** Storage answers after the request has already failed. */
  const slowStorage = () => {
    const read = AsyncStorage.getItem as jest.Mock; const usual = read.getMockImplementation()!;
    read.mockImplementation(async (key: string) => { if (key.startsWith('snap:')) await new Promise(resolve => setTimeout(resolve, 200)); return usual(key); });
    return () => read.mockImplementation(usual);
  };

  it('shows its saved history offline, also when the request fails before the copy is read', async () => {
    await readOnce('t1');
    const restore = slowStorage();
    try { expect(await readOffline('t1')).toEqual(['text of t1']); } finally { restore(); }
  });

  it('times the inbox and the conversation when they are shown from the copy', async () => {
    const record = jest.spyOn(deviceTiming, 'recordScreen').mockImplementation(() => {});
    const online = await openInbox(); await online.unmount();
    await readOnce('t1'); record.mockClear();
    offline = true;
    const opened = Date.now();
    const list = await openInbox(); await list.unmount();
    await readOffline('t1');
    expect(record.mock.calls).toEqual([['Inbox', 'cold', 'saved', opened], ['Conversation', 'cold', 'saved', opened + 10]]);
  });

  it('does not show it when the server refused before the copy is read', async () => {
    await readOnce('t1');
    refused.add('t1');
    const restore = slowStorage();
    try { const view = await openThread('t1'); await pass(300); expect(texts(view)).toEqual([]); await view.unmount(); } finally { restore(); }
  });

  it('keeps a message that waits to be sent when the copy arrives after it', async () => {
    await readOnce('t1');
    const restore = slowStorage();
    try {
      offline = true;
      const view = await openThread('t1');
      await act(async () => { await view.result.current.send('still here?'); });
      await pass(300);
      expect(texts(view)).toEqual(['text of t1', 'still here?']);
      await view.unmount();
    } finally { restore(); }
  });
});

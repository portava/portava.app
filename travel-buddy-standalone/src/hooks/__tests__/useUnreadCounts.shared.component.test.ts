import { act, cleanup, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { broadcastUnreadCounts, useUnreadCounts } from '../useMessaging.ts';
import { bumpSocialVersion } from '../useSocialVersion.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { denyNotifications, resumeNotifications } from '../../services/notificationEvents.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import {
  disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken,
  observedOwnerSession, seedObservedOwnerSession,
} from '../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: intentionally exhaustive — SDK events and synthetic tokens only. Exercise the actual hook and HTTP service.
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — no context bootstrap or external subscriptions.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'first' }) }));
// NOTE: intentionally exhaustive — do not start any realtime connections.
jest.mock('../../services/telegraphRealtimeService.ts', () => ({ telegraphRealtime: { subscribe: () => () => {} } }));
jest.mock('../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../services/apiToken.ts'), freshToken: async () => mockToken,
}));

const base = 'https://badge.invalid';
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalFetch = global.fetch;
const originalState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
const listeners = new Set<(state: AppStateStatus) => void>();
const fetchMock = jest.fn();
const requests = () => fetchMock.mock.calls.filter(([url]) => url === base + '/api/me/unread-counts');
const counts = { messages: 7, notifications: 3, meetups: 2, newHighlights: 1 };
const empty = { messages: 0, notifications: 0, meetups: 0, newHighlights: 0 };
const reply = (data: unknown, status = 200) => ({ ok: status === 200, status, json: async () => data });
let mockToken: string | null;

function holdNext() {
  let release!: (data: ReturnType<typeof reply>) => void;
  fetchMock.mockReturnValueOnce(new Promise<ReturnType<typeof reply>>(done => { release = done; }));
  return (data: unknown, status = 200) => act(async () => { release(reply(data, status)); });
}
async function advance(ms: number) {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}
async function visibility(state: AppStateStatus) {
  await act(async () => {
    Object.defineProperty(AppState, 'currentState', { value: state, configurable: true });
    for (const listener of [...listeners]) listener(state);
  });
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, callback) => {
    listeners.add(callback);
    return { remove: () => { listeners.delete(callback); } };
  });
  process.env.EXPO_PUBLIC_API_BASE_URL = base;
  setDiscoveryViewerFromSession('first');
  seedObservedOwnerSession('first', 'one');
  mockToken = observedOwnerAccessToken('first', 'one');
  fetchMock.mockReset().mockResolvedValue(reply(counts));
  global.fetch = fetchMock;
});
afterEach(async () => {
  await cleanup();
  resumeNotifications();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  listeners.clear();
  jest.restoreAllMocks();
  jest.useRealTimers();
  if (originalState) Object.defineProperty(AppState, 'currentState', originalState);
  global.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

it.each([1, 2])('sends one initial, four timed and one refresh request for %i reader(s)', async n => {
  const timers = jest.getTimerCount();
  const first = await renderHook(useUnreadCounts);
  const second = n === 2 ? await renderHook(useUnreadCounts) : null;
  expect(requests()).toHaveLength(1);
  expect(first.result.current).toMatchObject(counts);
  if (second) expect(second.result.current).toMatchObject(counts);
  await advance(60_000);
  expect(requests()).toHaveLength(5);
  fetchMock.mockResolvedValue(reply({ ...counts, messages: 3, notifications: 0, degraded: ['notifications'] }));
  await act(async () => { broadcastUnreadCounts(null); });
  expect(requests()).toHaveLength(6);
  expect(first.result.current).toMatchObject({ ...counts, messages: 3 });
  if (second) {
    expect(second.result.current).toMatchObject({ ...counts, messages: 3 });
    await second.unmount();
    await advance(15_000);
    expect(requests()).toHaveLength(7);
  }
  await first.unmount();
  const calls = requests().length;
  await advance(30_000);
  expect(requests()).toHaveLength(calls);
  expect(jest.getTimerCount()).toBe(timers);
});

it('waits for visibility on initial mount and shares the first request on resume', async () => {
  await visibility('background');
  const first = await renderHook(useUnreadCounts);
  const second = await renderHook(useUnreadCounts);
  await advance(60_000);
  expect(requests()).toHaveLength(0);
  await visibility('active');
  expect(requests()).toHaveLength(1);
  for (const reader of [first, second]) expect(reader.result.current).toMatchObject(counts);
});

it('skips busy ticks and coalesces explicit refreshes without undoing a local read', async () => {
  const first = await renderHook(useUnreadCounts);
  await advance(14_000);
  const release = holdNext();
  await act(async () => { void first.result.current.refresh(); });
  const second = await renderHook(useUnreadCounts);
  await advance(2_000);
  expect(requests()).toHaveLength(2);
  const fresh = holdNext();
  await act(async () => {
    broadcastUnreadCounts({ messages: 0 });
    broadcastUnreadCounts(null);
    broadcastUnreadCounts(null);
    void second.result.current.refresh();
  });
  expect(requests()).toHaveLength(2);
  await release({ ...counts, messages: 88, notifications: 99 });
  expect(requests()).toHaveLength(3);
  for (const reader of [first, second]) expect(reader.result.current).toMatchObject({ ...counts, messages: 0 });
  await fresh({ ...counts, messages: 0, meetups: 5 });
  expect(requests()).toHaveLength(3);
  for (const reader of [first, second]) expect(reader.result.current).toMatchObject({ ...counts, messages: 0, meetups: 5 });
});

it('a patch alone outranks a pending result and keeps the next timed poll', async () => {
  const release = holdNext();
  const first = await renderHook(useUnreadCounts);
  const second = await renderHook(useUnreadCounts);
  await act(async () => { broadcastUnreadCounts({ newHighlights: 4 }); });
  await release(counts);
  for (const reader of [first, second]) expect(reader.result.current).toMatchObject({ ...empty, newHighlights: 4 });
  expect(requests()).toHaveLength(1);
  await advance(15_000);
  expect(requests()).toHaveLength(2);
  expect(second.result.current).toMatchObject(counts);
});

it('retains only the four numeric badge totals when a thread broadcasts a patch', async () => {
  const first = await renderHook(useUnreadCounts);
  const patch = { messages: 2, meetups: -1, notifications: NaN, preview: 'private text' };
  await act(async () => { broadcastUnreadCounts(patch); });
  const second = await renderHook(useUnreadCounts);
  for (const reader of [first, second]) {
    expect(reader.result.current).toEqual({ ...counts, messages: 2, refresh: expect.any(Function) });
  }
});

it('shares a resumed poll with a later mount and finishes a read after its first reader leaves', async () => {
  const first = await renderHook(useUnreadCounts);
  await visibility('inactive');
  await visibility('background');
  await advance(30_000);
  expect(first.result.current).toMatchObject(empty);
  expect(requests()).toHaveLength(1);
  await visibility('active');
  await advance(5_000);
  const second = await renderHook(useUnreadCounts);
  expect(second.result.current).toMatchObject(counts);
  expect(requests()).toHaveLength(2);
  const release = holdNext();
  await advance(10_000);
  const old = first.result.current.refresh;
  await first.unmount();
  await old();
  await release({ ...counts, messages: 12 });
  expect(requests()).toHaveLength(3);
  expect(second.result.current.messages).toBe(12);
  await advance(15_000);
  expect(requests()).toHaveLength(4);
});

it.each(['background', 'unsubscribe', 'denial'])('drops an unfinished read and queued refresh on %s', async reason => {
  const release = holdNext();
  const first = await renderHook(useUnreadCounts);
  const second = await renderHook(useUnreadCounts);
  await act(async () => { broadcastUnreadCounts(null); });
  if (reason === 'background') await visibility('background');
  if (reason === 'unsubscribe') { await first.unmount(); await second.unmount(); }
  if (reason === 'denial') await act(async () => { denyNotifications(captureMessagingOwnerRequest()!); });
  expect(requests()[0]![1].signal.aborted).toBe(true);
  await release(counts);
  await advance(30_000);
  expect(requests()).toHaveLength(1);
  if (reason !== 'unsubscribe') {
    for (const reader of [first, second]) expect(reader.result.current).toMatchObject(empty);
    await visibility('background');
    await visibility('active');
    expect(requests()).toHaveLength(2);
    for (const reader of [first, second]) expect(reader.result.current).toMatchObject(counts);
  }
});

it.each(['switch', 'session', 'logout', 'privacy', 'social'])('discards the previous snapshot and callbacks on %s', async kind => {
  const first = await renderHook(useUnreadCounts);
  const second = await renderHook(useUnreadCounts);
  const old = first.result.current.refresh;
  const release = holdNext();
  await act(async () => { void old(); });
  fetchMock.mockResolvedValue(reply({ ...empty, messages: 4, degraded: ['meetups'] }));
  await act(async () => {
    if (kind === 'privacy') return invalidateDiscoveryCaches();
    if (kind === 'social') return bumpSocialVersion();
    const user = kind === 'switch' ? 'second' : kind === 'logout' ? null : 'first';
    mockToken = user && observedOwnerAccessToken(user, 'new');
    setDiscoveryViewerFromSession(user);
    emitObservedAuthEvent(user ? 'SIGNED_IN' : 'SIGNED_OUT', user ? observedOwnerSession(user, 'new') : null);
  });
  await release(counts);
  await old();
  expect(requests()).toHaveLength(kind === 'logout' ? 2 : 3);
  if (mockToken) expect(requests().at(-1)![1].headers.Authorization).toBe('Bearer ' + mockToken);
  for (const reader of [first, second]) {
    expect(reader.result.current).toMatchObject({ ...empty, messages: kind === 'logout' ? 0 : 4 });
  }
});

it.each([401, 403])('a bare HTTP %i empties both badges and stops polling until resume', async status => {
  const first = await renderHook(useUnreadCounts);
  const second = await renderHook(useUnreadCounts);
  fetchMock.mockResolvedValueOnce(reply({}, status));
  await act(async () => { await second.result.current.refresh(); });
  await advance(30_000);
  expect(requests()).toHaveLength(2);
  for (const reader of [first, second]) expect(reader.result.current).toMatchObject(empty);
  await visibility('background');
  await visibility('active');
  expect(requests()).toHaveLength(3);
  for (const reader of [first, second]) expect(reader.result.current).toMatchObject(counts);
});

it('retains good measurements through an unchecked token, timeout and malformed values, then recovers', async () => {
  const first = await renderHook(useUnreadCounts);
  const second = await renderHook(useUnreadCounts);
  mockToken = null;
  await advance(15_000);
  expect(requests()).toHaveLength(1);
  mockToken = observedOwnerAccessToken('first', 'one');
  const release = holdNext();
  await advance(25_000);
  expect(requests()[1]![1].signal.aborted).toBe(true);
  await release(empty);
  fetchMock.mockResolvedValueOnce(reply({ messages: -1, notifications: 1.5, newHighlights: 'bad' }));
  await advance(5_000);
  for (const reader of [first, second]) expect(reader.result.current).toMatchObject(counts);
  fetchMock.mockResolvedValue(reply(empty));
  await advance(15_000);
  expect(requests()).toHaveLength(4);
  for (const reader of [first, second]) expect(reader.result.current).toMatchObject(empty);
});

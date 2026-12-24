/**
 * TG-03 W4 — a stalled withdrawal, as the SCREEN shows it, on the real service clock.
 *
 * Evidence level: PARENT RENDERING + REAL SERVICE. Unlike
 * cancelRequestBanner.component.test.tsx (whose fixtures this suite copies),
 * neither getOutgoingRequestStatus nor cancelMessageRequest is replaced: the real
 * screen, hook, control, owner observer, token helper and messaging service run.
 * Only the auth SDK's session read and `fetch` are synthetic. `fetch` models the
 * two routes from artifacts/api-server/src/routes/messaging.ts (the status read
 * at :501 and the compare-and-swap cancel at :1145); Jest's fake clock is the
 * service's deadline clock.
 */
import React from 'react';
import { render, fireEvent, act } from '@testing-library/react-native';
import { Alert, AppState, type AppStateStatus } from 'react-native';
import TelegraphThread from '../../../../app/messages/[id].tsx';
import { fetchConversationHeader } from '../sharedContext/api.ts';
import { telegraphRealtime } from '../../../services/telegraphRealtimeService.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { _setTestSupabase, _resetTestSupabase } from '../../../services/apiToken.ts';
import {
  seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken,
} from '../../../services/__tests__/observedOwnerSessionFixture.ts';

const mockSession = { isAuthed: true, userId: 'viewer' as string | null, sessionRevision: 1 };
const mockNoop = () => {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useLocalSearchParams: () => ({ id: 'thread' }),
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentional SDK transport stub. Keep session changes observable to the real owner checks.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    getUser: async () => ({ data: { user: null } }),
    getSession: async () => ({ data: { session: null } }),
    listeners, onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
// NOTE: intentional provider stubs for the mounted route.
jest.mock('../../../context/SessionContext', () => ({ useSession: () => mockSession }));
jest.mock('../../../context/CallContext', () => ({
  useCallState: () => ({ phase: 'idle' }), useCallActions: () => ({ startDirectCall: jest.fn() }),
}));
jest.mock('../conversation/conversationProjection.ts', () => ({
  ...jest.requireActual('../conversation/conversationProjection.ts'),
  fetchConversationProjection: jest.fn(async () => null),
}));
jest.mock('../sharedContext/api.ts', () => ({
  ...jest.requireActual('../sharedContext/api.ts'), fetchConversationHeader: jest.fn(),
}));
// The thread body is out of scope; the request-status hook stays REAL.
jest.mock('../../../hooks/useMessaging', () => ({
  ...jest.requireActual('../../../hooks/useMessaging'),
  useThreadMessages: () => ({ messages: [], send: jest.fn(), translationRetryState: () => undefined, sending: false, reload: mockNoop, notifyTyping: mockNoop, typingUserIds: [] }),
  useLanguageSettings: () => ({}),
}));

function hold<T = unknown>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}
const never = () => new Promise<never>(() => {});
const BASE = 'https://api.test';
const STATUS_URL = `${BASE}/api/users/other/outgoing-request`;
const CANCEL_URL = /^https:\/\/api\.test\/api\/message-requests\/([^/]+)\/cancel$/;
const token = observedOwnerAccessToken('viewer', 'session');
const tokenReply = () => ({ data: { session: { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 3600 } } });
const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body });

/** The modelled server: the one pending request between viewer and `other`, if any. */
const server = { pending: 'req-7' as string | null };
const statusBody = () => (server.pending ? { pending: true, requestId: server.pending } : { pending: false, requestId: null });
/** What reached the server: every status GET and every cancel POST, in order. */
let reads = 0;
let posts: string[] = [];
let others: string[] = [];
/** One-shot overrides for the NEXT status read or cancel: how its HTTP exchange stalls. */
let nextRead: null | (() => Promise<unknown>) = null;
let nextCancel: null | ((id: string) => Promise<unknown>) = null;
const getSession = jest.fn();
const fetchMock = jest.fn(async (input: unknown, init?: { method?: string }) => {
  const url = String(input);
  const method = init?.method ?? 'GET';
  if (url === STATUS_URL && method === 'GET') {
    reads++;
    const override = nextRead; nextRead = null;
    return override ? override() : json(200, statusBody());
  }
  const cancel = CANCEL_URL.exec(url);
  if (cancel && method === 'POST') {
    const id = decodeURIComponent(cancel[1]!);
    posts.push(id);
    const override = nextCancel; nextCancel = null;
    if (override) return override(id);
    if (server.pending !== id) return json(400, { error: 'invalid_payload', message: 'Request is already cancelled', reason: 'request_closed' });
    server.pending = null;
    return json(200, { status: 'cancelled', requestId: id });
  }
  others.push(`${method} ${url}`);
  return json(404, { error: 'not_found' });
});

const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
let alert: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  server.pending = 'req-7';
  reads = 0; posts = []; others = []; nextRead = null; nextCancel = null;
  mockSession.userId = 'viewer';
  mockSession.sessionRevision = 1;
  setDiscoveryViewerFromSession('viewer');
  seedObservedOwnerSession('viewer', 'session');
  getSession.mockReset().mockImplementation(async () => tokenReply());
  _setTestSupabase({ auth: { getSession, refreshSession: async () => ({ data: { session: null } }) } });
  process.env.EXPO_PUBLIC_API_BASE_URL = BASE;
  fetchMock.mockClear();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  jest.mocked(fetchConversationHeader).mockReset().mockResolvedValue({ ok: true, data: {
    threadId: 'thread', threadType: 'direct', availabilityEnabled: false,
    participants: [{ userId: 'other', availability: { enabled: false, state: null, intents: [], expiresAt: null },
      safePresence: null, identity: { name: 'Jo', handle: 'jo', avatarUrl: null } }],
  } } as never);
  jest.spyOn(telegraphRealtime, 'subscribe').mockImplementation(() => () => {});
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, _listener: (s: AppStateStatus) => void) =>
    ({ remove: () => {} })) as never);
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  _resetTestSupabase();
  globalThis.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

type View = Awaited<ReturnType<typeof render>>;
const WAITING = /^Waiting for reply — your message is in their requests\.$/;
const READ_FAILED = 'Could not check message requests. Try again.';
function banner(view: View) {
  const control = view.queryByTestId('telegraph-cancel-request');
  return {
    waiting: !!view.queryByText(WAITING),
    checking: !!view.queryByText('Checking request status…'),
    readFailed: !!view.queryByText(READ_FAILED),
    retry: !!view.queryByRole('button', { name: 'Retry' }),
    cancel: !control ? 'absent' : control.props.accessibilityState?.disabled ? 'pending' : 'offered',
  };
}
const NO_BANNER = { waiting: false, checking: false, readFailed: false, retry: false, cancel: 'absent' };
const WAITING_WITH_CANCEL = { waiting: true, checking: false, readFailed: false, retry: false, cancel: 'offered' };
const WAITING_PENDING = { ...WAITING_WITH_CANCEL, cancel: 'pending' };
const READ_FAILED_WITH_RETRY = { waiting: false, checking: false, readFailed: true, retry: true, cancel: 'absent' };
const titles = () => alert.mock.calls.map((c) => c[0]);
/** Moves the service clock, letting every settled promise run in between. */
async function wait(ms: number) {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}
async function confirmCancel(view: View) {
  const before = alert.mock.calls.length;
  await fireEvent.press(view.getByTestId('telegraph-cancel-request'));
  expect(alert.mock.calls.length).toBe(before + 1);
  const [title, , buttons] = alert.mock.calls[before]!;
  expect(title).toBe('Cancel request?');
  await act(async () => { (buttons as { text: string; onPress: () => void }[]).find((b) => b.text === 'Cancel request')!.onPress(); });
}

describe('a stalled withdrawal (parent rendering, real service clock)', () => {
  it('ends every stall at the deadline, reconciles by the status read, and sends one cancel POST', async () => {
    const view = await render(<TelegraphThread />);
    await wait(0);
    expect(reads).toBe(1);
    expect(banner(view)).toEqual(WAITING_WITH_CANCEL);

    // 1. The cancellation's token lookup stalls. Until the deadline the control
    //    stays pending and nothing is claimed; at the deadline the outcome is
    //    unknown, so the screen says so and rereads instead of retrying the write.
    const lookup = hold();
    getSession.mockImplementationOnce(() => lookup.promise);
    await confirmCancel(view);
    expect(banner(view)).toEqual(WAITING_PENDING);
    nextRead = never; // ...and the reread that follows stalls on its response too
    await wait(9_999);
    expect(titles()).toEqual(['Cancel request?']);
    expect(banner(view)).toEqual(WAITING_PENDING);
    expect(reads).toBe(1);
    await wait(1);
    expect(titles()).toEqual(['Cancel request?', 'Cancellation not confirmed']);
    expect(reads).toBe(2);
    expect(banner(view)).toEqual(WAITING_PENDING);

    // 2. The stalled reread ends at its own deadline: no spinner, a usable Retry.
    await wait(9_999);
    expect(banner(view)).toEqual(WAITING_PENDING);
    await wait(1);
    expect(banner(view)).toEqual(READ_FAILED_WITH_RETRY);

    // 3. The retired write's token finally arrives. It starts nothing.
    lookup.resolve(tokenReply());
    await wait(60_000);
    expect(posts).toEqual([]);
    expect(banner(view)).toEqual(READ_FAILED_WITH_RETRY);

    // 4. Recovery after the failed read: the explicit Retry shows the server's
    //    state. The original write never started, so the request is still pending.
    await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
    await wait(0);
    expect(reads).toBe(3);
    expect(banner(view)).toEqual(WAITING_WITH_CANCEL);

    // 5. A new confirmed intent. This time the server commits, then the response
    //    body never arrives. The deadline again ends in a reread, which shows the
    //    committed state.
    const lateBody = hold();
    nextCancel = async (id) => {
      server.pending = null;
      return { ...json(200, {}), json: () => lateBody.promise.then(() => ({ status: 'cancelled', requestId: id })) };
    };
    await confirmCancel(view);
    expect(posts).toEqual(['req-7']);
    await wait(9_999);
    expect(banner(view)).toEqual(WAITING_PENDING);
    await wait(1);
    expect(titles()).toEqual(['Cancel request?', 'Cancellation not confirmed', 'Cancel request?', 'Cancellation not confirmed']);
    expect(reads).toBe(4);
    expect(banner(view)).toEqual(NO_BANNER);

    // 6. The lost body arrives after the newer page was published. It changes nothing.
    await act(async () => { lateBody.resolve(undefined); });
    await wait(60_000);
    expect(reads).toBe(4);
    expect(banner(view)).toEqual(NO_BANNER);
    expect(titles()).not.toContain('Already answered');
    expect(titles()).not.toContain('Request closed');
    expect(posts).toEqual(['req-7']);
    expect(others.filter((call) => /message-request|outgoing-request/.test(call))).toEqual([]);
  });
});

/**
 * TG-03 W4 — the sender's request-status read and its cancellation must end.
 *
 * Evidence level: REAL SERVICE. `getOutgoingRequestStatus` and
 * `cancelMessageRequest` run unmodified, with the real owner observer, the real
 * token helper (apiToken.ts) and the real transport. Only the auth SDK's session
 * read and `fetch` are synthetic, and Jest's fake clock drives the deadline.
 * A stall is a promise that never settles unless the test releases it.
 */
// NOTE: SDK transport only; the real observer, token checks and HTTP implementation run.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; } } } };
});
import { cancelMessageRequest, getOutgoingRequestStatus } from '../messaging.ts';
import { _setTestSupabase, _resetTestSupabase } from '../apiToken.ts';
import * as connection from '../../features/telegraph/connection/connectionMonitor.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken, emitObservedAuthEvent, observedOwnerSession } from './observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';

const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const token = observedOwnerAccessToken('owner-a', 'session-a');
const tokenReply = () => ({ data: { session: { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 3600 } } });
const getSession = jest.fn();
const fetchMock = jest.fn();
function deferred<T>() { let resolve!: (value: T) => void; return { promise: new Promise<T>(done => { resolve = done; }), resolve: (value: T) => resolve(value) }; }
const never = () => new Promise<never>(() => {});
const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
  ok: status >= 200 && status < 300, status, headers: { get: (name: string) => headers[name.toLowerCase()] ?? null }, json: async () => body,
});
const NOT_CONFIRMED = { ok: false, data: null, errorKind: 'db_error', message: 'Request timed out. Try again.' };
const SIGNED_OUT = { ok: false, data: null, errorKind: 'unauthenticated' };

beforeEach(() => {
  jest.useFakeTimers();
  setDiscoveryViewerFromSession('owner-a'); seedObservedOwnerSession('owner-a', 'session-a');
  getSession.mockReset().mockImplementation(async () => tokenReply());
  _setTestSupabase({ auth: { getSession, refreshSession: async () => ({ data: { session: null } }) } });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  fetchMock.mockReset().mockImplementation(async () => reply(200, {})); globalThis.fetch = fetchMock;
});
afterEach(() => {
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); _resetTestSupabase();
  jest.useRealTimers(); jest.restoreAllMocks(); globalThis.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

/** Starts one call and records whether and how it settled, without awaiting it. */
function start<T>(work: Promise<T>) {
  const seen: { settled: boolean; value?: T } = { settled: false };
  void work.then(value => { seen.settled = true; seen.value = value; });
  return seen;
}

const operations: ReadonlyArray<readonly [string, () => Promise<unknown>, string, 'GET' | 'POST']> = [
  ['cancellation', () => cancelMessageRequest('req-7'), 'https://api.test/api/message-requests/req-7/cancel', 'POST'],
  ['status read', () => getOutgoingRequestStatus('other'), 'https://api.test/api/users/other/outgoing-request', 'GET'],
];

describe.each(operations)('the %s', (_label, call, url, method) => {
  it.each(['token', 'headers', 'body'] as const)('ends a stalled %s at the ten-second deadline, not before, as an unconfirmed failure', async (phase) => {
    if (phase === 'token') getSession.mockImplementation(never);
    if (phase === 'headers') fetchMock.mockImplementation(never);
    if (phase === 'body') fetchMock.mockImplementation(async () => ({ ...reply(200, {}), json: never }));
    const seen = start(call());

    await jest.advanceTimersByTimeAsync(9_999);
    expect(seen.settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(seen.settled).toBe(true);
    // Unknown outcome: never success, never a session error the caller would hide.
    expect(seen.value).toEqual(NOT_CONFIRMED);

    if (phase === 'token') expect(fetchMock).not.toHaveBeenCalled();
    else {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.lastCall![0]).toBe(url);
      expect(fetchMock.mock.lastCall![1].signal.aborted).toBe(true);
    }
  });

  it('a token that arrives after the deadline cannot start the retired request', async () => {
    const lookup = deferred<unknown>();
    getSession.mockImplementationOnce(() => lookup.promise);
    const seen = start(call());
    await jest.advanceTimersByTimeAsync(10_000);
    expect(seen.value).toEqual(NOT_CONFIRMED);

    lookup.resolve(tokenReply());
    await jest.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('an answer that arrives after the deadline is not delivered', async () => {
    const answer = deferred<unknown>();
    fetchMock.mockImplementationOnce(() => answer.promise);
    const work = call();
    await jest.advanceTimersByTimeAsync(10_000);
    answer.resolve(reply(200, method === 'POST' ? { requestId: 'req-7', status: 'cancelled' } : { pending: false, requestId: null }));
    await jest.advanceTimersByTimeAsync(0);
    expect(await work).toEqual(NOT_CONFIRMED);
  });

  it.each(['token', 'body'] as const)('a newer session during a stalled %s is reported as signed out, and nothing late is used', async (phase) => {
    const late = deferred<unknown>();
    if (phase === 'token') getSession.mockImplementationOnce(() => late.promise);
    else fetchMock.mockImplementationOnce(async () => ({ ...reply(200, {}), json: () => late.promise }));
    const seen = start(call());
    await jest.advanceTimersByTimeAsync(5_000);
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner-a', 'session-b'));
    late.resolve(phase === 'token' ? tokenReply() : { requestId: 'req-7', status: 'cancelled', pending: false });
    await jest.advanceTimersByTimeAsync(0);
    expect(seen.value).toEqual(SIGNED_OUT);
    expect(fetchMock).toHaveBeenCalledTimes(phase === 'token' ? 0 : 1);
  });

  it("records one failed request when a successful response cannot finish decoding", async () => {
    const note = jest.spyOn(connection, 'noteTelegraphRequest');
    fetchMock.mockImplementationOnce(async () => ({ ...reply(200, {}), json: never }));
    const seen = start(call());
    await jest.advanceTimersByTimeAsync(10_000);
    expect(seen.value).toEqual(NOT_CONFIRMED);
    expect(note.mock.calls).toEqual([['server']]);
  });

  it("keeps a missing session out of the connection monitor", async () => {
    const note = jest.spyOn(connection, 'noteTelegraphRequest');
    getSession.mockResolvedValueOnce({ data: { session: null } });
    // The login stays, so this is not the refusal that SIGNED_OUT stands for.
    expect(await call()).toEqual({ ok: false, data: null, errorKind: 'sign_in_unchecked',
      message: `We could not check your sign-in, so nothing was ${method === 'GET' ? 'loaded' : 'changed'}. Try again.` });
    getSession.mockImplementationOnce(async () => { emitObservedAuthEvent('SIGNED_OUT', null); return { data: { session: null } }; });
    expect(await call()).toEqual(SIGNED_OUT);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(note).not.toHaveBeenCalled();
  });

  if (method === 'GET') it("excludes session preparation from network duration", async () => {
    const note = jest.spyOn(connection, 'noteTelegraphRequest');
    getSession.mockImplementationOnce(() => new Promise(done => setTimeout(() => done(tokenReply()), 1_500)));
    fetchMock.mockImplementationOnce(() => new Promise(done => {
      setTimeout(() => done(reply(200, { pending: false, requestId: null }, { 'server-timing': 'app;dur=100' })), 250);
    }));
    const seen = start(call());
    await jest.advanceTimersByTimeAsync(1_750);
    expect(seen.settled).toBe(true);
    expect(note.mock.calls).toEqual([['ok', 150]]);
  });

  it('keeps the request identity, the answer, the error mapping and the connection outcome', async () => {
    const note = jest.spyOn(connection, 'noteTelegraphRequest');
    const answer = method === 'POST' ? { requestId: 'req-7', status: 'cancelled' } : { pending: true, requestId: 'req-7' };
    fetchMock.mockImplementationOnce(() => new Promise(done => {
      setTimeout(() => done(reply(200, answer, { 'server-timing': 'app;dur=100' })), 250);
    }));
    const seen = start(call());
    await jest.advanceTimersByTimeAsync(250);
    expect(seen.value).toEqual({ ok: true, data: answer });
    const [sentUrl, init] = fetchMock.mock.lastCall!;
    expect(sentUrl).toBe(url);
    expect(init.method ?? 'GET').toBe(method);
    expect(init.headers.Authorization).toBe(`Bearer ${token}`);
    if (method === 'POST') expect(init.headers['Content-Type']).toBe('application/json');
    // GET: the network share of an answered read (250 ms less the server's 100 ms).
    expect(note.mock.lastCall).toEqual(method === 'GET' ? ['ok', 150] : ['ok']);

    fetchMock.mockResolvedValueOnce(reply(429, { error: 'rate_limited', message: 'Slow down' }, { 'retry-after': '30' }));
    expect(await call()).toEqual({ ok: false, data: null, errorKind: 'rate_limited', retryable: true, message: 'Slow down', retryAfterSeconds: 30 });
    expect(note.mock.lastCall![0]).toBe('ok');

    fetchMock.mockResolvedValueOnce(reply(503, { error: 'degraded_unavailable', message: 'Try again shortly.' }));
    expect(await call()).toEqual({ ok: false, data: null, errorKind: 'db_error', retryable: true, message: 'Try again shortly.' });
    expect(note.mock.lastCall![0]).toBe('server');

    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    expect(await call()).toEqual({ ok: false, data: null, errorKind: 'network_unreachable' });
    expect(note.mock.lastCall).toEqual(['network']);
  });
});

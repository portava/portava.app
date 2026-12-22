/**
 * A connected observer while another session's withdrawal loses its event.
 *
 * The standalone CI job runs this separately from unit tests. docs/qualification/telegraph/pair/replay.py
 * --observer starts PostgreSQL and two API processes, then runs this file. The
 * request-status hook, its HTTP client and the stream client are the app's own
 * over loopback. Only the auth SDK, the session provider and the socket shims
 * below are stand-ins. The clock is real.
 */
import React from 'react';
import http from 'node:http';
import { render } from '@testing-library/react-native';
import { AppState, Text, type AppStateStatus } from 'react-native';
import { useOutgoingRequestStatus } from '../src/hooks/useMessaging.ts';
import { telegraphRealtime } from '../src/services/telegraphRealtimeService.ts';
import { setDiscoveryViewerFromSession } from '../src/services/discoveryViewerScope.ts';
import {
  disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession,
} from '../src/services/__tests__/observedOwnerSessionFixture.ts';

const mockViewer = 'a1a1a1a1-0000-4000-8000-000000000001';
const mockToken = observedOwnerAccessToken(mockViewer, 'observer');
// NOTE: intentional SDK transport stub; the API process verifies the token itself.
jest.mock('../src/lib/supabase.ts', () => {
  const listeners = new Set();
  const session = () => ({ data: { session: { access_token: mockToken, expires_at: 4_000_000_000, user: { id: mockViewer } } } });
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners, getSession: async () => session(), refreshSession: async () => session(),
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
// NOTE: intentional provider stub.
jest.mock('../src/context/SessionContext.tsx', () => ({
  useSession: () => ({ isAuthed: true, userId: mockViewer, sessionRevision: 1 }),
}));

/** The app insists on an https origin. These shims carry it to the observer process. */
const ORIGIN = 'https://observer.test';
let target = '';
const statusReads: number[] = [];
const sockets = new Set<http.ClientRequest>();
function send(method: string, url: string, headers: Record<string, string>, body?: string) {
  const req = http.request(url, { method, headers, agent: false });
  sockets.add(req);
  req.on('close', () => sockets.delete(req));
  req.end(body);
  return req;
}
function fetchShim(url: string, init: { method?: string; headers?: Record<string, string> } = {}) {
  if (url.endsWith('/outgoing-request')) statusReads.push(Date.now());
  return new Promise((resolve, reject) => {
    const req = send(init.method ?? 'GET', url.replace(ORIGIN, target), init.headers ?? {});
    req.on('error', () => reject(new TypeError('Network request failed')));
    req.on('response', (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({
        ok: res.statusCode! < 300, status: res.statusCode, url, redirected: false,
        headers: { get: (name: string) => res.headers[name.toLowerCase()] ?? null }, json: async () => JSON.parse(raw),
      }));
    });
  });
}
const streams: StreamXHR[] = [];
class StreamXHR {
  readyState = 0; status = 0; responseText = '';
  onreadystatechange: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  private url = ''; private headers: Record<string, string> = {}; private req: http.ClientRequest | null = null;
  open(_method: string, url: string) { this.url = url.replace(ORIGIN, target); }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  send() {
    streams.push(this);
    this.req = send('GET', this.url, this.headers);
    this.req.on('error', () => this.onerror?.());
    this.req.on('response', (res) => {
      this.status = res.statusCode!;
      res.setEncoding('utf8');
      const move = (state: number) => { this.readyState = state; this.onreadystatechange?.(); };
      move(2);
      res.on('data', (c) => { this.responseText += c; move(3); });
      res.on('end', () => move(4));
      res.on('error', () => move(4));
    });
  }
  abort() { this.req?.destroy(); }
  /** The network goes away under the app. */
  drop() { this.req?.destroy(new Error('connection lost')); }
}

async function control(action: string, body: object = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.request(`${process.env.LAB_CONTROL}/${action}`, { method: 'POST', agent: false }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => (res.statusCode === 200 ? resolve(JSON.parse(raw)) : reject(new Error(raw))));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

type Status = ReturnType<typeof useOutgoingRequestStatus>;
let seen: Status;
function Observer({ other }: { other: string }) {
  seen = useOutgoingRequestStatus(other);
  return <Text>{seen.error ? 'error' : seen.pending === null ? 'unknown' : seen.pending ? 'waiting' : 'clear'}</Text>;
}
const pause = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
/** Polls the rendered state; null when `ms` passes first. */
async function until(ready: () => boolean, ms: number): Promise<number | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (ready()) return Date.now();
    await pause(20);
  }
  return ready() ? Date.now() : null;
}
const cleared = () => seen.pending === false && !seen.loading;

const foreground = new Set<(s: AppStateStatus) => void>();
const appState = (next: AppStateStatus) => Object.defineProperty(AppState, 'currentState', { configurable: true, writable: true, value: next });
const original = { fetch: global.fetch, xhr: global.XMLHttpRequest, api: process.env.EXPO_PUBLIC_API_BASE_URL };
/** Interval in the hook plus a generous allowance for a busy machine. */
const LIMIT_MS = 9_000;
const timings: Record<string, number[]> = {};
const record = (name: string, ms: number) => { (timings[name] ??= []).push(ms); };
let view: Awaited<ReturnType<typeof render>>;

beforeEach(async () => {
  // Sockets deliver on their own schedule, so React runs as it does in the app.
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  const world = await control('reset', { token: mockToken });
  expect(world).toMatchObject({ viewer: mockViewer, store: 'postgresql' });
  target = world.origin;
  process.env.EXPO_PUBLIC_API_BASE_URL = ORIGIN;
  global.fetch = fetchShim as never;
  global.XMLHttpRequest = StreamXHR as never;
  statusReads.length = streams.length = 0;
  foreground.clear();
  appState('active');
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, listener: (s: AppStateStatus) => void) => {
    foreground.add(listener);
    return { remove: () => { foreground.delete(listener); } };
  }) as never);
  setDiscoveryViewerFromSession(mockViewer);
  seedObservedOwnerSession(mockViewer, 'observer');
  telegraphRealtime.setViewer(mockViewer);
  view = await render(<Observer other={world.other} />);
  // Connected, resumed and showing the pending request before anything happens.
  await until(() => streams[0]?.responseText.includes('stream.resumed') === true && seen.pending === true && !seen.loading, 5_000);
  expect({ resumed: streams[0]?.responseText.includes('stream.resumed'), pending: seen.pending, error: seen.error, stream: telegraphRealtime.getStatus(), http: streams[0]?.status })
    .toEqual({ resumed: true, pending: true, error: null, stream: 'open', http: 200 });
});
afterEach(async () => {
  await view.unmount();
  telegraphRealtime.setViewer(null);
  for (const socket of sockets) socket.destroy();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  jest.restoreAllMocks();
});
afterAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  global.fetch = original.fetch;
  global.XMLHttpRequest = original.xhr;
  process.env.EXPO_PUBLIC_API_BASE_URL = original.api;
  process.stdout.write(`RECOVERY_MS ${JSON.stringify(timings)}\n`);
});

describe('writer killed after the commit and before the event', () => {
  // Different phases of the interval, so the figures are not one lucky offset.
  it.each([0, 1_500, 3_000, 4_500, 6_000])('a connected observer catches up by itself, commit %i ms later', async (phase) => {
    await pause(phase);
    const crash = await control('withdraw', { crash: true });
    expect(crash).toMatchObject({ lost: true, stored: 'cancelled', notices: 0 });
    const at = await until(cleared, LIMIT_MS);
    // Same stream, no foreground, no reconnect: the observer did this alone.
    expect({ recovered: at !== null, connections: streams.length, stream: telegraphRealtime.getStatus() })
      .toEqual({ recovered: true, connections: 1, stream: 'open' });
    record('missed event', at! - crash.committedAt);
  }, 30_000);

  it('still recovers at once on returning to the foreground', async () => {
    const crash = await control('withdraw', { crash: true });
    expect(crash.notices).toBe(0);
    const from = Date.now();
    for (const listener of [...foreground]) listener('active');
    const at = await until(cleared, LIMIT_MS);
    expect(at).not.toBeNull();
    record('foreground', at! - from);
  }, 30_000);

  it('reconnects after a dropped connection and catches up', async () => {
    const crash = await control('withdraw', { crash: true });
    expect(crash.notices).toBe(0);
    const from = Date.now();
    streams[0]!.drop();
    const at = await until(cleared, LIMIT_MS);
    expect(at).not.toBeNull();
    expect(await until(() => streams.length === 2 && telegraphRealtime.getStatus() === 'open', 5_000)).not.toBeNull();
    record('reconnect', at! - from);
  }, 30_000);
});

it('applies a delivered event once when the channel repeats it', async () => {
  const sent = await control('withdraw', { crash: false });
  expect(sent).toMatchObject({ status: 200, stored: 'cancelled', notices: 1 });
  const before = statusReads.length;
  await control('deliver', { times: 3 });
  const at = await until(cleared, LIMIT_MS);
  expect(at).not.toBeNull();
  record('delivered event', at! - sent.committedAt);
  await control('deliver', { times: 2 });
  // Past a full interval: a closed request is not read again by anything.
  await pause(8_000);
  expect(statusReads.length).toBe(before + 1);
  expect(cleared()).toBe(true);
}, 30_000);

describe('access revoked', () => {
  it.each([['with the signal', true], ['when the signal is lost', false]])('stops showing the request %s', async (_label, signal) => {
    const { revokedAt } = await control('revoke', { token: mockToken, signal });
    const at = await until(() => seen.requestId === null && seen.pending === null && !!seen.error, LIMIT_MS);
    expect(at).not.toBeNull();
    record(`revoked ${_label}`, at! - revokedAt);
    // The signal allows one fresh check. A refused session is not polled after it.
    await pause(1_000);
    expect(seen).toMatchObject({ requestId: null, pending: null, error: 'Could not check message requests. Try again.' });
    const reads = statusReads.length;
    await pause(8_000);
    expect(statusReads.length).toBe(reads);
  }, 30_000);
});

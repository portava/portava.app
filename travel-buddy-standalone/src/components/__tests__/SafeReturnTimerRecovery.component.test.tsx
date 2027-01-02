/**
 * Safe Return — a timer interrupted between creation and start.
 *
 * Real SafeReturnSetupSheet / ActiveSafeReturnCard / service / owner observer.
 * `fetch` is an in-memory fixture of the Safe Return API that keeps one record
 * per traveler with the server's rules (one open timer; start is pending →
 * active and replays its receipt; cancel closes pending or active; from its exact end on a timer is
 * neither started nor, while it runs, cancelled). Replies can be lost AFTER the record
 * changed. The same scenarios run against the real API, PostgreSQL and worker
 * restarts in SafeReturnTimerRecovery.lab.component.test.tsx.
 */
import React from 'react';
import { Alert, Platform } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeReturnSetupSheet } from '../safeReturn/SafeReturnSetupSheet.tsx';
import { ActiveSafeReturnCard } from '../safeReturn/ActiveSafeReturnCard.tsx';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const MockModal = ({ children, visible = true }: { children: unknown; visible?: boolean }) =>
    (visible ? R.createElement(actual.View, null, children) : null);
  return new Proxy(actual, { get: (target: object, prop: string, receiver: unknown) => prop === 'Modal' ? MockModal : Reflect.get(target, prop, receiver) });
});
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — the phone's key store, held in memory.
jest.mock('../../lib/secureStore.ts', () => ({
  getSecure: async (key: string) => mockStored.get(key) ?? null,
  setSecure: async (key: string, value: string) => { mockStored.set(key, value); },
  deleteSecure: async (key: string) => { mockStored.delete(key); },
}));
jest.mock('../../services/apiToken.ts', () => ({ ...jest.requireActual('../../services/apiToken.ts'), freshToken: async () => mockFreshToken() }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, left: 0, bottom: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useFocusEffect: (fn: () => void) => require('react').useEffect(fn, [fn]),
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));

let mockToken = '';
let mockFreshToken: () => string | null = () => mockToken;
const mockStored = new Map<string, string>();
type Row = { id: string; user: string; status: string; timerStartAt: string | null; timerEndAt: string | null; events: string[] };
let rows: Row[] = [];
let seq = 0;
let offline = false;
const lose: string[] = [];
const held: Array<{ suffix: string; release?: () => void; arrived?: () => void }> = [];
const requests: Array<{ method: string; path: string }> = [];
const originalFetch = global.fetch;
const originalURL = process.env.EXPO_PUBLIC_API_BASE_URL;

const reply = (status: number, body: unknown) => ({ ok: status < 300, status, url: '', redirected: false, json: async () => body });
const publicRow = (r: Row) => ({ id: r.id, status: r.status, escalationLevel: 0, timerStartAt: r.timerStartAt, timerEndAt: r.timerEndAt,
  trustedCircleEnabled: false, liveShareEnabled: false, notifyHostEnabled: false, notifyTripCrewEnabled: false, planItemId: null, tripId: null, layover: null,
  triggerReason: null, emergencyNote: null, closedAt: ['cancelled', 'safe'].includes(r.status) ? new Date().toISOString() : null,
  createdAt: '2026-12-17T00:00:00.000Z', updatedAt: '2026-12-17T00:01:00.000Z' });
const ownerOf = (init: RequestInit) => {
  const auth = String((init.headers as Record<string, string>)?.Authorization ?? '');
  return JSON.parse(atob(auth.replace('Bearer ', '').split('.')[1]!)).sub as string;
};
const open = (user: string) => rows.find(r => r.user === user && ['pending', 'active', 'missed'].includes(r.status)) ?? null;
function newTimer(user: string, minutes = 30, endOffsetMs?: number): Row {
  const row: Row = { id: `timer-${++seq}`, user, status: 'pending', timerStartAt: null,
    timerEndAt: new Date(Date.now() + (endOffsetMs ?? minutes * 60_000)).toISOString(), events: ['session_created'] };
  rows.push(row);
  return row;
}

/** How far the server's clock is ahead of the phone's. */
let serverAhead = 0;
/** A layover's certified deadline can lie in the past already when its timer is set up. */
let newTimerEnds: number | undefined;
const pastEnd = (row: Row) => row.timerEndAt !== null && Date.parse(row.timerEndAt) <= Date.now() + serverAhead;

function serve(method: string, path: string, user: string): [number, unknown] {
  const id = path.split('/')[5] ?? '';
  const row = rows.find(r => r.id === id && r.user === user);
  if (method === 'GET' && path.endsWith('/sessions/active')) { const r = open(user); return [200, { session: r && publicRow(r) }]; }
  if (method === 'GET' && path.endsWith('/contacts') && path.includes('/sessions/')) return row ? [200, { ok: true, contacts: [] }] : [404, {}];
  if (method === 'GET' && path.endsWith('/trusted-contacts')) return [200, { contacts: [] }];
  if (method === 'GET' && path.endsWith('/emergency-contacts')) return [200, { contacts: [] }];
  if (method === 'POST' && path.endsWith('/safe-return/sessions')) {
    if (rows.some(r => r.user === user && ['pending', 'active'].includes(r.status))) return [409, { error: 'conflict' }];
    return [201, { ok: true, session: publicRow(newTimer(user, 30, newTimerEnds)) }];
  }
  if (method === 'POST' && path.endsWith('/start')) {
    if (row?.status === 'active') return [200, { ok: true, session: publicRow(row), replayed: true }];
    if (row?.status !== 'pending' || pastEnd(row)) return [404, { error: 'not_found' }];
    Object.assign(row, { status: 'active', timerStartAt: new Date().toISOString() }); row.events.push('session_started');
    return [200, { ok: true, session: publicRow(row) }];
  }
  if (method === 'POST' && path.endsWith('/confirm')) {
    if (!row || !['active', 'missed'].includes(row.status)) return [404, { error: 'not_found' }];
    row.status = 'safe';
    return [200, { ok: true, session: publicRow(row) }];
  }
  if (method === 'POST' && path.endsWith('/extend')) {
    if (row?.status !== 'active') return [404, { error: 'not_found' }];
    row.timerEndAt = new Date(Date.parse(row.timerEndAt!) + 15 * 60_000).toISOString();
    return [200, { ok: true, session: publicRow(row) }];
  }
  if (method === 'POST' && path.endsWith('/cancel')) {
    if (!row || !['pending', 'active'].includes(row.status) || (row.status === 'active' && pastEnd(row))) return [404, { error: 'not_found' }];
    row.status = 'cancelled'; row.events.push('session_cancelled');
    return [200, { ok: true, session: publicRow(row) }];
  }
  throw new Error(`unexpected ${method} ${path}`);
}

function signIn(id: string) {
  mockToken = observedOwnerAccessToken(id, 'session-' + id);
  setDiscoveryViewerFromSession(id);
  seedObservedOwnerSession(id, 'session-' + id);
}
beforeEach(() => {
  rows = []; seq = 0; offline = false; serverAhead = 0; newTimerEnds = undefined; lose.length = held.length = requests.length = 0;
  mockStored.clear();
  mockFreshToken = () => mockToken;
  signIn('traveler');
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://safe.test';
  global.fetch = jest.fn(async (url: RequestInfo | URL, init: RequestInit = {}) => {
    const u = new URL(String(url), 'https://safe.test'); // the legacy apiFetch reads its base URL at module load
    const method = (init.method ?? 'GET').toUpperCase();
    requests.push({ method, path: u.pathname });
    if (offline) throw new TypeError('Network request failed');
    const [status, body] = serve(method, u.pathname, ownerOf(init));
    const lost = lose.findIndex(s => method === 'POST' && u.pathname.endsWith(s));
    if (lost >= 0) { lose.splice(lost, 1); throw new TypeError('Network request failed'); }
    const hold = held.find(h => !h.release && method === 'POST' && u.pathname.endsWith(h.suffix));
    if (hold) { hold.arrived?.(); await new Promise<void>(resolve => { hold.release = resolve; }); }
    return { ...reply(status, body), url: u.href };
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  await cleanup(); jest.restoreAllMocks(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  global.fetch = originalFetch;
  if (originalURL === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = originalURL;
});

const sheet = (onStarted = jest.fn(), onClose = jest.fn()) => <SafeReturnSetupSheet visible onClose={onClose} onStarted={onStarted} />;
async function reviewReady() {
  await screen.findByText('Monitoring has not started');
  await waitFor(() => expect(screen.getByLabelText('Start monitoring').props.accessibilityState?.disabled).toBe(false));
}
const pressAlert = async (title: string, button: string) => {
  const call = (Alert.alert as jest.Mock).mock.calls.find(c => c[0] === title)!;
  await act(async () => { (call[2] as Array<{ text: string; onPress?: () => void }>).find(b => b.text === button)!.onPress!(); });
};
const posts = (suffix: string) => requests.filter(r => r.method === 'POST' && r.path.endsWith(suffix)).length;

test('reopening with a pending timer shows that monitoring has not started and starts the SAME timer only on request', async () => {
  const timer = newTimer('traveler');
  const onStarted = jest.fn();
  await render(sheet(onStarted));
  await reviewReady();
  expect(onStarted).not.toHaveBeenCalled();
  expect(posts('/start')).toBe(0);
  await fireEvent.press(screen.getByLabelText('Start monitoring'));
  await waitFor(() => expect(onStarted).toHaveBeenCalledWith(timer.id));
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ status: 'active', timerEndAt: timer.timerEndAt, events: ['session_created', 'session_started'] });
  expect(posts('/safe-return/sessions')).toBe(0);
});

test('a lost creation reply is settled by reading: the pending timer is shown, never created twice', async () => {
  lose.push('/safe-return/sessions');
  const onStarted = jest.fn();
  await render(sheet(onStarted));
  await fireEvent.press(await screen.findByText('Start Safe Return'));
  await reviewReady();
  expect(onStarted).not.toHaveBeenCalled();
  expect(rows.map(r => r.status)).toEqual(['pending']);
  expect(posts('/safe-return/sessions')).toBe(1);
  expect(posts('/start')).toBe(0);
});

test('a lost start reply recovers the existing receipt without a second start', async () => {
  lose.push('/start');
  const onStarted = jest.fn(), onClose = jest.fn();
  await render(sheet(onStarted, onClose));
  await fireEvent.press(await screen.findByText('Start Safe Return'));
  await waitFor(() => expect(onStarted).toHaveBeenCalledWith(rows[0]!.id));
  expect(onClose).toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(posts('/start')).toBe(1);
  expect(rows[0]!.events).toEqual(['session_created', 'session_started']);
});

test('a failed existing-timer read is visibly unresolved and can be checked again', async () => {
  newTimer('traveler');
  offline = true;
  await render(sheet());
  await screen.findByText(/couldn.t check whether you already have a Safe Return timer/);
  offline = false;
  await fireEvent.press(screen.getByLabelText('Check again'));
  await reviewReady();
});

test('a pending timer past its end can be cancelled but not started', async () => {
  const timer = newTimer('traveler', 0, -1000);
  const onStarted = jest.fn();
  await render(sheet(onStarted));
  const notice = await screen.findByText(/end time passed before monitoring started/);
  expect(notice.props).toMatchObject({ accessibilityRole: 'alert', accessibilityLiveRegion: 'polite' });
  expect(screen.queryByLabelText('Start monitoring')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Cancel this timer'));
  await pressAlert('Cancel this timer?', 'Cancel timer');
  await screen.findByText('Start Safe Return');
  expect(timer).toMatchObject({ status: 'cancelled', events: ['session_created', 'session_cancelled'] });
  expect(onStarted).not.toHaveBeenCalled();
});

test('a new timer whose end has passed already is not started: the sheet shows that and offers to cancel it', async () => {
  newTimerEnds = -60_000;
  const onStarted = jest.fn(), onClose = jest.fn();
  await render(sheet(onStarted, onClose));
  await fireEvent.press(await screen.findByText('Start Safe Return'));
  await screen.findByText(/^End time passed: /);
  await screen.findByText(/end time passed before monitoring started/);
  expect(screen.queryByLabelText('Start monitoring')).toBeNull();
  expect(screen.getByLabelText('Cancel this timer')).toBeTruthy();
  expect(rows.map(r => [r.status, r.events])).toEqual([['pending', ['session_created']]]);
  expect(onStarted).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(posts('/safe-return/sessions')).toBe(1);
  expect(posts('/start')).toBe(1);
});

test('an end that passes while the review is open is never started', async () => {
  const timer = newTimer('traveler', 0, 3000);
  const onStarted = jest.fn();
  await render(sheet(onStarted));
  await reviewReady();
  await act(async () => { await new Promise(r => setTimeout(r, Math.max(0, Date.parse(timer.timerEndAt!) - Date.now()) + 200)); });
  await fireEvent.press(screen.getByLabelText('Start monitoring'));
  await screen.findByText(/end time passed before monitoring started/);
  expect(screen.queryByLabelText('Start monitoring')).toBeNull();
  expect(onStarted).not.toHaveBeenCalled();
  expect(posts('/start')).toBe(0);
  expect(timer).toMatchObject({ status: 'pending', timerStartAt: null, events: ['session_created'] });
});

test('the timer card shows a pending timer as not monitoring and starts it on request', async () => {
  const timer = newTimer('traveler');
  const onUpdated = jest.fn();
  await render(<ActiveSafeReturnCard session={publicRow(timer) as never} onSessionUpdated={onUpdated} />);
  await reviewReady();
  expect(screen.queryByText('+15 min')).toBeNull();
  expect(screen.queryByText("I'm Safe")).toBeNull();
  expect(screen.queryByText(/remaining/)).toBeNull();
  await fireEvent.press(screen.getByLabelText('Start monitoring'));
  await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ id: timer.id, status: 'active', timerEndAt: timer.timerEndAt })));
});

test('a cancel reply that arrives after an account switch does not end the next account\'s timer view', async () => {
  const timer = newTimer('traveler');
  Object.assign(timer, { status: 'active', timerStartAt: new Date().toISOString() });
  const onEnded = jest.fn();
  await render(<ActiveSafeReturnCard session={publicRow(timer) as never} onSessionEnded={onEnded} />);
  await fireEvent.press(await screen.findByText('Cancel Safe Return'));
  let arrived!: () => void;
  const reached = new Promise<void>(resolve => { arrived = resolve; });
  held.push({ suffix: '/cancel', arrived });
  await pressAlert('Cancel Safe Return?', 'Cancel session');
  await reached;
  await act(async () => { signIn('next-traveler'); });
  await act(async () => { held[0]!.release!(); });
  await act(async () => { await new Promise(r => setTimeout(r, 50)); });
  expect(timer.status).toBe('cancelled');
  expect(onEnded).not.toHaveBeenCalled();
});

test('a review of a replaced timer cannot start the newer one', async () => {
  const first = newTimer('traveler');
  const onStarted = jest.fn();
  await render(sheet(onStarted));
  await reviewReady();
  first.status = 'cancelled';
  const second = newTimer('traveler', 60);
  await fireEvent.press(screen.getByLabelText('Start monitoring'));
  await screen.findByText(/changed since you reviewed it/);
  expect(onStarted).not.toHaveBeenCalled();
  expect(second).toMatchObject({ status: 'pending', events: ['session_created'] });
  expect(posts('/start')).toBe(0);
});

test('an end reached during the final contact read prevents the start request', async () => {
  const timer = newTimer('traveler', 0, 6000);
  const onStarted = jest.fn();
  await render(sheet(onStarted));
  await reviewReady();
  const transport = global.fetch;
  const clock = jest.spyOn(Date, 'now');
  global.fetch = async (url, init) => {
    const result = await transport(url, init);
    if (String(url).endsWith('/contacts')) clock.mockReturnValue(Date.parse(timer.timerEndAt!));
    return result;
  };
  await fireEvent.press(screen.getByLabelText('Start monitoring'));
  await screen.findByText(/end time passed before monitoring started/);
  expect(posts('/start')).toBe(0);
  expect(onStarted).not.toHaveBeenCalled();
  expect(timer.status).toBe('pending');
});

test('a missing session field leaves the existing timer check unresolved', async () => {
  newTimer('traveler');
  const transport = global.fetch;
  global.fetch = async (url, init) => String(url).endsWith('/sessions/active')
    ? { ...reply(200, {}), url: String(url) } as unknown as Response : transport(url, init);
  await render(sheet());
  await screen.findByText(/couldn.t check whether you already have a Safe Return timer/);
  global.fetch = transport;
  await fireEvent.press(screen.getByLabelText('Check again'));
  await reviewReady();
});

// The setup a person reviews is read from the API. One that does not name all of it (an older one, or a changed
// answer) leaves nothing to review: the timer must stay unstarted, not start on what the app happens to know.
describe('an API that does not name the whole saved setup', () => {
  const SESSION = ['timerEndAt', 'updatedAt', 'tripId', 'planItemId', 'escalationLevel', 'trustedCircleEnabled',
    'liveShareEnabled', 'notifyHostEnabled', 'notifyTripCrewEnabled'] as const;
  const CONTACT = ['id', 'contactUserId', 'canReceiveLiveLocation'] as const;
  const MISSING = [...SESSION.map(field => ['session', field] as const), ...CONTACT.map(field => ['contact', field] as const)];
  let drop: readonly [string, string] | null = null;

  /** One pending timer that would alert one contact; its answers leave out `drop`. */
  function savedTimer() {
    const timer = newTimer('traveler');
    const transport = global.fetch;
    const without = (of: string, row: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(row).filter(([field]) => drop?.[0] !== of || field !== drop[1]));
    global.fetch = async (url, init) => {
      const path = new URL(String(url), 'https://safe.test').pathname;
      const shared = { trustedCircleEnabled: true, escalationLevel: 1 };
      if (path.endsWith('/sessions/active')) return { ...reply(200, { session: without('session', { ...publicRow(timer), ...shared }) }), url: String(url) } as unknown as Response;
      if (path.endsWith('/contacts') && path.includes('/sessions/')) return { ...reply(200, { ok: true, contacts: [
        without('contact', { id: 'c1', contactUserId: 'second', contactName: 'Synthetic contact', canReceiveLiveLocation: false })] }), url: String(url) } as unknown as Response;
      return transport(url, init);
    };
    return timer;
  }
  const unstarted = (timer: Row, onStarted: jest.Mock) => {
    expect(posts('/start')).toBe(0);
    expect(onStarted).not.toHaveBeenCalled();
    expect(rows).toEqual([timer]);
    expect(timer).toMatchObject({ status: 'pending', timerStartAt: null, events: ['session_created'] });
  };
  beforeEach(() => { drop = null; });

  test('with every field named, this timer can be started', async () => {
    const timer = savedTimer(), onStarted = jest.fn();
    await render(sheet(onStarted));
    await reviewReady();
    await fireEvent.press(screen.getByLabelText('Start monitoring'));
    await waitFor(() => expect(posts('/start')).toBe(1));
    expect(timer.status).toBe('active');
  });

  test.each(MISSING)('no %s %s when the sheet opens: nothing can be started', async (of, field) => {
    const timer = savedTimer(), onStarted = jest.fn();
    drop = [of, field];
    await render(sheet(onStarted));
    if (field !== 'timerEndAt') {
      const said = await screen.findByText(of === 'contact' ? /^Couldn.t load who this timer would alert/ : /^We couldn.t check this timer/);
      expect(said.props.accessibilityLiveRegion).toBe('polite');
      expect(screen.getByLabelText('Start monitoring').props.accessibilityState.disabled).toBe(true);
      await fireEvent.press(screen.getByLabelText('Start monitoring'));
    } else {
      await screen.findByTestId('safe-return-check-unresolved');
      // Without an end the answer is no timer at all, so the form stays open beside the warning. The server refuses a second timer, and the saved one is not started for it.
      await fireEvent.press(screen.getByLabelText('Start Safe Return'));
      await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Session already active', expect.any(String)));
      expect(screen.queryByLabelText('Start monitoring')).toBeNull();
    }
    unstarted(timer, onStarted);
  });

  test.each(MISSING)('no %s %s any more when Start is pressed: nothing is started', async (of, field) => {
    const timer = savedTimer(), onStarted = jest.fn();
    await render(sheet(onStarted));
    await reviewReady();
    drop = [of, field];
    await fireEvent.press(screen.getByLabelText('Start monitoring'));
    await screen.findByText(of === 'contact' ? /^The saved setup could not be verified/ : /^We couldn.t confirm that monitoring started/);
    expect(screen.getByLabelText('Start monitoring').props.accessibilityState.disabled).toBe(true);
    unstarted(timer, onStarted);
  });
});

test('a pending cancellation cannot cancel a timer started elsewhere during the prompt', async () => {
  const timer = newTimer('traveler');
  const onStarted = jest.fn();
  await render(sheet(onStarted));
  await reviewReady();
  await fireEvent.press(screen.getByLabelText('Cancel this timer'));
  Object.assign(timer, { status: 'active', timerStartAt: new Date().toISOString() });
  const transport = global.fetch;
  global.fetch = async (url, init) => {
    if (String(url).endsWith('/cancel') && JSON.parse(String(init?.body ?? '{}')).reviewedStatus === 'pending') {
      return { ...reply(409, {}), url: String(url) } as unknown as Response;
    }
    return transport(url, init);
  };
  await pressAlert('Cancel this timer?', 'Cancel timer');
  await waitFor(() => expect(onStarted).toHaveBeenCalledWith(timer.id));
  expect(timer.status).toBe('active');
  expect(posts('/start')).toBe(0);
});

test('an old linked card cannot offer actions on a different pending timer', async () => {
  const first = newTimer('traveler');
  first.status = 'cancelled';
  newTimer('traveler');
  const end = jest.fn();
  await render(<ActiveSafeReturnCard session={{ ...publicRow(first), status: 'pending' } as never} onSessionEnded={end} />);
  await waitFor(() => expect(end).toHaveBeenCalled());
  expect(screen.queryByLabelText('Start monitoring')?.props.accessibilityState.disabled).not.toBe(false);
  expect(posts('/start')).toBe(0);
});

test('host alerts are disclosed even with trusted circle alerts off, and changed settings require another review', async () => {
  const timer = newTimer('traveler');
  const transport = global.fetch;
  let notifyHostEnabled = true;
  global.fetch = async (url, init) => String(url).endsWith('/sessions/active')
    ? { ...reply(200, { session: { ...publicRow(timer), tripId: 'trip', notifyHostEnabled } }), url: String(url) } as unknown as Response
    : transport(url, init);
  await render(sheet());
  await reviewReady();
  expect(screen.getByText(/trip host is notified/)).toBeTruthy();
  expect(screen.queryByText(/No one else is alerted/)).toBeNull();
  notifyHostEnabled = false;
  await fireEvent.press(screen.getByLabelText('Start monitoring'));
  await screen.findByText(/changed since you reviewed it/);
  expect(screen.getByText(/No one else is alerted/)).toBeTruthy();
  expect(posts('/start')).toBe(0);
});

test('resume sends only the reviewed contact identifiers and permission bits, and blocks incomplete setup', async () => {
  newTimer('traveler');
  const transport = global.fetch;
  const requestsSent: unknown[] = [];
  global.fetch = async (url, init) => {
    const contact = { id: 'c1', contactUserId: 'second', contactName: 'Synthetic contact', canReceiveLiveLocation: false };
    if (String(url).endsWith('/contacts')) {
      return { ...reply(200, { contacts: [contact] }), url: String(url) } as unknown as Response;
    }
    if (String(url).endsWith('/start')) {
      requestsSent.push(JSON.parse(String(init?.body ?? '{}')));
      return { ...reply(409, { error: 'setup_review_required' }), url: String(url) } as unknown as Response;
    }
    return transport(url, init);
  };
  const onStarted = jest.fn();
  await render(sheet(onStarted));
  await reviewReady();
  await fireEvent.press(screen.getByLabelText('Start monitoring'));
  await screen.findByText(/saved setup could not be verified/);
  expect(requestsSent).toEqual([{ reviewedSetup: expect.objectContaining({
    contacts: [{ id: 'c1', canReceiveLiveLocation: false }],
  }) }]);
  expect(JSON.stringify(requestsSent)).not.toContain('Synthetic contact');
  expect(screen.getByLabelText('Start monitoring').props.accessibilityState.disabled).toBe(true);
  expect(onStarted).not.toHaveBeenCalled();
});

test('a saved timer with an unlinked contact can be cancelled but cannot promise alerts', async () => {
  const timer = newTimer('traveler');
  const transport = global.fetch;
  global.fetch = async (url, init) => {
    if (String(url).endsWith('/sessions/active')) return {
      ...reply(200, { session: { ...publicRow(timer), trustedCircleEnabled: true, escalationLevel: 1 } }), url: String(url),
    } as unknown as Response;
    if (String(url).endsWith('/contacts')) return {
      ...reply(200, { contacts: [{ id: 'legacy', contactUserId: null, contactName: 'Old address', canReceiveLiveLocation: false }] }), url: String(url),
    } as unknown as Response;
    return transport(url, init);
  };
  await render(sheet(jest.fn()));
  expect((await screen.findByText(/cannot receive in-app alerts/)).props.accessibilityLiveRegion).toBe('polite');
  expect(screen.getByRole('button', {name: 'Start monitoring', disabled: true})).toBeTruthy();
  expect(screen.getByRole('button', {name: 'Cancel this timer', disabled: false})).toBeTruthy();
  expect(requests.some(r => r.path.endsWith('/start'))).toBe(false);
});

test('a pending timer is reviewed, started and cancelled while a failed token refresh has made Discovery anonymous', async () => {
  const timer = newTimer('traveler');
  openDiscoveryLease(null);
  const onStarted = jest.fn();
  const view = await render(sheet(onStarted));
  await reviewReady();
  expect(screen.queryByText(/Sign in again/)).toBeNull();
  await fireEvent.press(screen.getByLabelText('Start monitoring'));
  await waitFor(() => expect(onStarted).toHaveBeenCalledWith(timer.id));
  expect(posts('/start')).toBe(1);
  await view.unmount();

  timer.status = 'pending';
  await render(sheet());
  await reviewReady();
  await fireEvent.press(screen.getByLabelText('Cancel this timer'));
  await pressAlert('Cancel this timer?', 'Cancel timer');
  await screen.findByText('Start Safe Return');
  expect(posts('/cancel')).toBe(1);
  expect(timer.status).toBe('cancelled');
});

test('after a sign-out a pending timer is neither read, started nor cancelled, and the person is told', async () => {
  const timer = newTimer('traveler');
  openDiscoveryLease(null);
  disposeObservedOwnerSession();
  await render(<ActiveSafeReturnCard session={publicRow(timer) as never} />);
  await screen.findByText('Sign in again to review this timer.');
  expect(screen.getByLabelText('Start monitoring').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(screen.getByLabelText('Cancel this timer'));
  expect(Alert.alert).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledWith('Timer not cancelled', expect.stringMatching(/sign-in/));
  expect(requests).toEqual([]);
});

test('a sign-out while the cancel question is open is told, and nothing is sent', async () => {
  const timer = newTimer('traveler');
  await render(<ActiveSafeReturnCard session={publicRow(timer) as never} />);
  await reviewReady();
  await fireEvent.press(screen.getByLabelText('Cancel this timer'));
  await act(async () => { disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });
  await pressAlert('Cancel this timer?', 'Cancel timer');
  expect(Alert.alert).toHaveBeenLastCalledWith('Timer not cancelled', expect.stringMatching(/sign-in/));
  expect(posts('/cancel')).toBe(0);
  expect(timer.status).toBe('pending');
});

describe("a running timer's own actions", () => {
  const ACTIONS = [["I'm Safe", '/confirm'], ['+15 min', '/extend'], ['Cancel Safe Return', '/cancel']] as const;
  const onEnded = jest.fn(), onUpdated = jest.fn();
  beforeEach(() => { onEnded.mockClear(); onUpdated.mockClear(); });

  async function showRunning() {
    const timer = newTimer('traveler');
    Object.assign(timer, { status: 'active', timerStartAt: new Date().toISOString() });
    await render(<ActiveSafeReturnCard session={{ ...publicRow(timer), liveShareEnabled: true } as never} onSessionEnded={onEnded} onSessionUpdated={onUpdated} />);
    return timer;
  }
  async function choose(label: string) {
    await fireEvent.press(await screen.findByText(label));
    if (label === 'Cancel Safe Return') await pressAlert('Cancel Safe Return?', 'Cancel session');
  }
  const done = (path: string) => waitFor(() => expect(path === '/extend' ? onUpdated : onEnded).toHaveBeenCalledTimes(1));
  const told = () => (Alert.alert as jest.Mock).mock.calls.map(([title]) => title).filter(title => title !== 'Cancel Safe Return?');

  test.each(ACTIONS)('%s works while a failed token refresh has made Discovery anonymous', async (label, path) => {
    await showRunning();
    await act(async () => { openDiscoveryLease(null); });
    await choose(label);
    await done(path);
    expect(posts(path)).toBe(1);
    expect(told()).toEqual([]);
  });

  test.each(ACTIONS)('%s is still sent and answered when the press itself renews the token', async (label, path) => {
    await showRunning();
    await act(async () => { openDiscoveryLease(null); });
    mockFreshToken = () => {
      emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession('traveler', 'session-traveler'));
      setDiscoveryViewerFromSession('traveler');
      return mockToken;
    };
    await choose(label);
    await done(path);
    expect(posts(path)).toBe(1);
    expect(told()).toEqual([]);
  });

  // A page may read its timer anew when the Discovery viewer comes back, and put the card away meanwhile.
  test.each(ACTIONS.flatMap(([label, path]) => [[label, path, 'sent'], [label, path, 'lost']] as const))(
    '%s (%s, %s) goes out although the page puts the card away as the token is renewed', async (label, path, how) => {
      const timer = newTimer('traveler');
      Object.assign(timer, { status: 'active', timerStartAt: new Date().toISOString() });
      openDiscoveryLease(null);
      const Page = () => <ActiveSafeReturnCard key={useInputAccountEpoch()} session={publicRow(timer) as never} onSessionEnded={onEnded} onSessionUpdated={onUpdated} />;
      await render(<Page />);
      mockFreshToken = () => {
        emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession('traveler', 'session-traveler'));
        setDiscoveryViewerFromSession('traveler');
        return mockToken;
      };
      offline = how === 'lost';
      await choose(label);
      await waitFor(() => expect(posts(path)).toBe(1));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(told()).toEqual(how === 'sent' ? [] : [path === '/cancel' ? 'Not cancelled' : 'Timer update not confirmed']);
      // The page has read its timer again by now. A late answer must not replace what it shows.
      expect(onEnded).not.toHaveBeenCalled();
      expect(onUpdated).not.toHaveBeenCalled();
    });

  test.each(ACTIONS)('%s says so when no token can be had, and can be pressed again', async (label, path) => {
    await showRunning();
    await act(async () => { openDiscoveryLease(null); });
    mockFreshToken = () => null;
    await choose(label);
    await waitFor(() => expect(told()).toEqual([path === '/cancel' ? 'Not cancelled' : 'Timer update not confirmed']));
    expect(posts(path)).toBe(0);
    mockFreshToken = () => mockToken;
    (Alert.alert as jest.Mock).mockClear();
    await choose(label);
    await done(path);
    expect(posts(path)).toBe(1);
  });

  test.each(ACTIONS)('%s refuses after a sign-out', async (label, path) => {
    const timer = await showRunning();
    await act(async () => { emitObservedAuthEvent('SIGNED_OUT', null); setDiscoveryViewerFromSession(null); });
    await choose(label);
    await waitFor(() => expect(told()).toEqual(['Sign in required']));
    expect(posts(path)).toBe(0);
    expect(timer.status).toBe('active');
  });

  test('a sign-out while the cancel question is open is told, and nothing is sent', async () => {
    await showRunning();
    await fireEvent.press(await screen.findByText('Cancel Safe Return'));
    await act(async () => { emitObservedAuthEvent('SIGNED_OUT', null); setDiscoveryViewerFromSession(null); });
    await pressAlert('Cancel Safe Return?', 'Cancel session');
    expect(told()).toEqual(['Sign in required']);
    expect(posts('/cancel')).toBe(0);
  });

  // In a browser Alert.alert is an empty function: a question asked with it is never seen, and a failure never told.
  test('in a browser the cancel question is asked, and an answer that was lost is told', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    const page = window as unknown as Record<'alert' | 'confirm', unknown>;
    const before = { alert: page.alert, confirm: page.confirm };
    const alert = jest.fn(), confirm = jest.fn(() => true);
    Object.assign(page, { alert, confirm });
    try {
      await showRunning();
      offline = true;
      await fireEvent.press(await screen.findByText("I'm Safe"));
      await waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringMatching(/^Timer update not confirmed/)));
      offline = false;
      await fireEvent.press(await screen.findByText('Cancel Safe Return'));
      await waitFor(() => expect(onEnded).toHaveBeenCalledTimes(1));
      expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/^Cancel Safe Return\?/));
      expect(posts('/cancel')).toBe(1);
    } finally { Object.assign(page, before); os.restore(); }
  });

  test('a cancel question that outlived its card is told, and nothing is sent', async () => {
    await showRunning();
    await fireEvent.press(await screen.findByText('Cancel Safe Return'));
    await screen.unmount();
    await pressAlert('Cancel Safe Return?', 'Cancel session');
    expect(told()).toEqual(['Not cancelled']);
    expect(posts('/cancel')).toBe(0);
  });

  test('a second press is dropped while the first is on its way, also after the token was renewed', async () => {
    await showRunning();
    await act(async () => { openDiscoveryLease(null); });
    let arrived!: () => void;
    const reached = new Promise<void>(resolve => { arrived = resolve; });
    held.push({ suffix: '/extend', arrived });
    await fireEvent.press(await screen.findByText('+15 min'));
    await reached;
    await act(async () => { setDiscoveryViewerFromSession('traveler'); });
    await fireEvent.press(screen.getByText('+15 min'));
    await act(async () => { held[0]!.release!(); });
    await done('/extend');
    expect(posts('/extend')).toBe(1);
  });

  /** Sends `label` and leaves its answer on its way. */
  async function holdAnswer(label: string, suffix: string) {
    let arrived!: () => void;
    const reached = new Promise<void>(resolve => { arrived = resolve; });
    held.push({ suffix, arrived });
    await choose(label);
    await reached;
  }
  const release = () => act(async () => { held[0]!.release!(); });
  /** Every cancel question asked so far, oldest first. */
  const answerQuestion = (index: number) => act(async () => {
    const question = (Alert.alert as jest.Mock).mock.calls.filter(([title]) => title === 'Cancel Safe Return?')[index]!;
    (question[2] as Array<{ text: string; onPress?: () => void }>).find(b => b.text === 'Cancel session')!.onPress!();
  });
  const questions = () => (Alert.alert as jest.Mock).mock.calls.filter(([title]) => title === 'Cancel Safe Return?').length;

  test.each(['card', 'full screen'])('Cancel cannot be pressed while another action is on its way (%s)', async where => {
    const timer = newTimer('traveler');
    Object.assign(timer, { status: 'active', timerStartAt: new Date().toISOString() });
    await render(<ActiveSafeReturnCard session={publicRow(timer) as never} compact={where === 'full screen'} onSessionUpdated={onUpdated} />);
    if (where === 'full screen') await fireEvent.press(screen.getByLabelText(/^Open Safe Return/));
    await holdAnswer(where === 'card' ? '+15 min' : 'Extend 15 minutes', '/extend');
    await fireEvent.press(screen.getByText('Cancel Safe Return'));
    expect(questions()).toBe(0);
    await release();
    await done('/extend');
    expect(told()).toEqual([]);
    expect(timer.status).toBe('active');
  });

  test('a second cancel question cannot be opened while the first cancellation is on its way', async () => {
    await showRunning();
    await holdAnswer('Cancel Safe Return', '/cancel');
    await fireEvent.press(screen.getByText('Cancel Safe Return'));
    expect(questions()).toBe(1);
    await release();
    await done('/cancel');
    expect(told()).toEqual([]);
  });

  test('a second question that was already open sends nothing and never calls a cancelled timer "Not cancelled"', async () => {
    await showRunning();
    await fireEvent.press(await screen.findByText('Cancel Safe Return'));
    await fireEvent.press(screen.getByText('Cancel Safe Return'));
    expect(questions()).toBe(2);
    let arrived!: () => void;
    const reached = new Promise<void>(resolve => { arrived = resolve; });
    held.push({ suffix: '/cancel', arrived });
    await answerQuestion(0);
    await reached;
    await answerQuestion(1);
    expect(told()).toEqual(['Still waiting']);
    await release();
    await done('/cancel');
    // The page puts the card of a closed timer away.
    await screen.unmount();
    await answerQuestion(1);
    expect(told()).toEqual(['Still waiting', 'Timer already closed']);
    expect(posts('/cancel')).toBe(1);
  });

  test('the answer of a lost extension is told before a cancellation can be sent, so it never follows one that worked', async () => {
    const timer = await showRunning();
    await fireEvent.press(await screen.findByText('Cancel Safe Return'));
    lose.push('/extend');
    await choose('+15 min');
    await waitFor(() => expect(told()).toEqual(['Timer update not confirmed']));
    await answerQuestion(0);
    await done('/cancel');
    expect(timer.status).toBe('cancelled');
    expect(told()).toEqual(['Timer update not confirmed']);
  });

  test('a cancel of a timer that was missed meanwhile points to "I\'m Safe" and shows the timer as it is now', async () => {
    const timer = await showRunning();
    timer.status = 'missed';
    await choose('Cancel Safe Return');
    await waitFor(() => expect(told()).toEqual(['Not cancelled']));
    const words = (Alert.alert as jest.Mock).mock.calls.at(-1)![1] as string;
    expect(words).toMatch(/can no longer be cancelled.*Press "I'm Safe".*contacts may be alerted/);
    expect(words).not.toMatch(/try again/);
    expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ id: timer.id, status: 'missed' }));
    expect(onEnded).not.toHaveBeenCalled();
    await choose("I'm Safe");
    await done('/confirm');
    expect(timer.status).toBe('safe');
  });

  test('a cancel after the end is refused before the miss is recorded, and says that the check-in time has passed', async () => {
    const timer = await showRunning();
    timer.timerEndAt = new Date(Date.now() - 1000).toISOString();
    await choose('Cancel Safe Return');
    await waitFor(() => expect(told()).toEqual(['Not cancelled']));
    const words = (Alert.alert as jest.Mock).mock.calls.at(-1)![1] as string;
    expect(words).toMatch(/check-in time has passed.*can no longer be cancelled.*Press "I'm Safe".*contacts may be alerted/);
    expect(words).not.toMatch(/still running/);
    expect(timer.status).toBe('active');
    expect(onEnded).not.toHaveBeenCalled();
  });

  test('a cancel refused at the end, on a phone whose clock is behind, does not claim that the timer still runs', async () => {
    const timer = await showRunning();
    serverAhead = 60 * 60_000;
    await choose('Cancel Safe Return');
    await waitFor(() => expect(told()).toEqual(['Not cancelled']));
    expect((Alert.alert as jest.Mock).mock.calls.at(-1)![1]).toBe('This timer could not be cancelled. Check it before you try again.');
    expect(timer.status).toBe('active');
    expect(onEnded).not.toHaveBeenCalled();
  });

  test('a refused cancel says how a missed timer is closed when the timer cannot be read either', async () => {
    const timer = await showRunning();
    timer.status = 'missed';
    const transport = global.fetch;
    global.fetch = async (url, init) => {
      if (String(url).endsWith('/sessions/active')) throw new TypeError('Network request failed');
      return transport(url, init);
    };
    await choose('Cancel Safe Return');
    await waitFor(() => expect(told()).toEqual(['Not cancelled']));
    expect((Alert.alert as jest.Mock).mock.calls.at(-1)![1]).toMatch(/If its check-in was missed, press "I'm Safe"/);
    expect(onEnded).not.toHaveBeenCalled();
    expect(onUpdated).not.toHaveBeenCalled();
  });

  test('a cancel that was refused because Safe Return is switched off does not say that the timer is closed or missed', async () => {
    const timer = await showRunning();
    const transport = global.fetch;
    global.fetch = async (url, init) => {
      if (String(url).endsWith('/sessions/active')) return reply(200, { session: null, featureEnabled: false }) as never;
      if (String(url).endsWith('/cancel')) return reply(404, { error: 'feature_disabled' }) as never;
      return transport(url, init);
    };
    await choose('Cancel Safe Return');
    await waitFor(() => expect(told()).toEqual(['Not cancelled']));
    expect((Alert.alert as jest.Mock).mock.calls.at(-1)![1]).toMatch(/may still be running/);
    expect(onEnded).not.toHaveBeenCalled();
    expect(timer.status).toBe('active');
  });

  test('an arrival that gets no answer is told, frees every button, and still closes the timer when it is answered late', async () => {
    const timer = newTimer('traveler');
    Object.assign(timer, { status: 'active', timerStartAt: new Date().toISOString() });
    let answer!: (result: { ok: boolean }) => void;
    const arrive = jest.fn(() => new Promise<{ ok: boolean }>(resolve => { answer = resolve; }));
    await render(<ActiveSafeReturnCard session={publicRow(timer) as never} deadlineLocked onConfirmArrival={arrive} onSessionEnded={onEnded} />);
    jest.useFakeTimers();
    try {
      await fireEvent.press(screen.getByLabelText("I'm back at the airport"));
      await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
      expect(told()).toEqual([]);
      await act(async () => { await jest.advanceTimersByTimeAsync(10_000); });
      expect(told()).toEqual(['Timer update not confirmed']);
      expect(screen.getByLabelText("I'm back at the airport")).toBeEnabled();
      await fireEvent.press(screen.getByText('Cancel Safe Return'));
      expect(questions()).toBe(1);
      await act(async () => { answer({ ok: true }); });
      expect(onEnded).toHaveBeenCalledTimes(1);
      await answerQuestion(0);
      expect(told()).toEqual(['Timer update not confirmed', 'Timer already closed']);
      expect(posts('/cancel')).toBe(0);
    } finally { jest.useRealTimers(); }
  });

  test('a second arrival that fails after the late answer to the first has closed the timer brings no second warning', async () => {
    const timer = newTimer('traveler');
    Object.assign(timer, { status: 'active', timerStartAt: new Date().toISOString() });
    const answers: Array<(result: { ok: boolean }) => void> = [];
    const arrive = jest.fn(() => new Promise<{ ok: boolean }>(resolve => { answers.push(resolve); }));
    await render(<ActiveSafeReturnCard session={publicRow(timer) as never} deadlineLocked onConfirmArrival={arrive} onSessionEnded={onEnded} />);
    jest.useFakeTimers();
    try {
      await fireEvent.press(screen.getByLabelText("I'm back at the airport"));
      await act(async () => { await jest.advanceTimersByTimeAsync(25_000); });
      expect(told()).toEqual(['Timer update not confirmed']);
      await fireEvent.press(screen.getByLabelText("I'm back at the airport"));
      expect(arrive).toHaveBeenCalledTimes(2);
      await act(async () => { answers[0]!({ ok: true }); });
      expect(onEnded).toHaveBeenCalledTimes(1);
      await act(async () => { answers[1]!({ ok: false }); await jest.advanceTimersByTimeAsync(25_000); });
      expect(told()).toEqual(['Timer update not confirmed']);
    } finally { jest.useRealTimers(); }
  });

  test('a cancellation that fails after a late arrival has closed the timer does not call it "Not cancelled"', async () => {
    const timer = newTimer('traveler');
    Object.assign(timer, { status: 'active', timerStartAt: new Date().toISOString() });
    let answer!: (result: { ok: boolean }) => void;
    const arrive = () => new Promise<{ ok: boolean }>(resolve => { answer = resolve; });
    await render(<ActiveSafeReturnCard session={publicRow(timer) as never} deadlineLocked onConfirmArrival={arrive} onSessionEnded={onEnded} />);
    jest.useFakeTimers();
    try {
      await fireEvent.press(screen.getByLabelText("I'm back at the airport"));
      await act(async () => { await jest.advanceTimersByTimeAsync(25_000); });
    } finally { jest.useRealTimers(); }
    timer.status = 'safe';
    await holdAnswer('Cancel Safe Return', '/cancel');
    await act(async () => { answer({ ok: true }); });
    offline = true;
    await release();
    await waitFor(() => expect(told()).toEqual(['Timer update not confirmed', 'Timer already closed']));
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  test('a cancellation whose answer was lost is told as a closed timer, without a warning, and closes the card', async () => {
    const timer = await showRunning();
    lose.push('/cancel');
    await choose('Cancel Safe Return');
    await done('/cancel');
    expect(timer.status).toBe('cancelled');
    await waitFor(() => expect(told()).toEqual(['Timer closed']));
    expect(posts('/cancel')).toBe(1);
  });

  test('a cancel of a timer that was closed elsewhere says so and closes the card', async () => {
    const timer = await showRunning();
    timer.status = 'safe';
    await choose('Cancel Safe Return');
    await done('/cancel');
    expect(told()).toEqual(['Timer already closed']);
  });

  test.each([true, false])('a missed timer offers "I\'m Safe" and no cancellation (compact: %s)', async compact => {
    const timer = newTimer('traveler', 0, -60_000);
    timer.status = 'missed';
    await render(<ActiveSafeReturnCard session={publicRow(timer) as never} compact={compact} />);
    if (compact) await fireEvent.press(screen.getByLabelText(/^Open Safe Return/));
    expect(screen.getByLabelText("I'm Safe")).toBeTruthy();
    expect(screen.queryByText('Cancel Safe Return')).toBeNull();
  });

  test('Share Location still asks for a new sign-in while Discovery is anonymous', async () => {
    await showRunning();
    await act(async () => { openDiscoveryLease(null); });
    await fireEvent.press(await screen.findByText('Share Location'));
    expect(told()).toEqual(['Sign in required']);
    expect(requests.some(r => r.path.endsWith('/live-share/start'))).toBe(false);
  });

  // The server records a miss only a minute or more after the end. From the end on it refuses a cancellation.
  test.each([false, true])('at its end time the card says that the check-in was missed and takes the cancellation away (small banner: %s)', async compact => {
    const timer = newTimer('traveler', 0, 10_000);
    Object.assign(timer, { status: 'active', timerStartAt: new Date().toISOString() });
    jest.useFakeTimers();
    try {
      await render(<ActiveSafeReturnCard compact={compact} session={publicRow(timer) as never} />);
      if (compact) await fireEvent.press(screen.getByLabelText('Open Safe Return, Active'));
      expect(screen.getAllByText('Active')).toHaveLength(compact ? 2 : 1);
      expect(screen.getByText('Cancel Safe Return')).toBeTruthy();
      await act(async () => { await jest.advanceTimersByTimeAsync(11_000); });
      expect(screen.getAllByText('Check-in missed')).toHaveLength(compact ? 2 : 1);
      expect(screen.queryByText('Active')).toBeNull();
      expect(screen.queryByText('Cancel Safe Return')).toBeNull();
      expect(screen.queryByText(/remaining/)).toBeNull();
      expect(screen.getByText("I'm Safe")).toBeEnabled();
      if (compact) expect(screen.getByLabelText('Open Safe Return, Check-in missed')).toBeTruthy();
    } finally { jest.useRealTimers(); }
  });

  test('a timer that was extended after its end is running again', async () => {
    const timer = newTimer('traveler', 0, -1000);
    Object.assign(timer, { status: 'active', timerStartAt: new Date().toISOString() });
    const view = await render(<ActiveSafeReturnCard session={publicRow(timer) as never} />);
    expect(screen.getByText('Check-in missed')).toBeTruthy();
    timer.timerEndAt = new Date(Date.now() + 15 * 60_000).toISOString();
    await view.rerender(<ActiveSafeReturnCard session={publicRow(timer) as never} />);
    expect(screen.getByText('Active')).toBeTruthy();
    expect(screen.getByText('Cancel Safe Return')).toBeTruthy();
  });
});

describe('a layover arrival', () => {
  const slot = 'safeReturn.start.traveler';
  /** An unconfirmed share start of this timer, as the phone keeps it. */
  const keepStart = (sessionId: string) => mockStored.set(slot, JSON.stringify({ sessionId,
    starts: { contact: { requestId: '00000000-0000-4000-8000-000000000001', terms: 'digest', at: Date.now() } } }));

  test.each(['active', 'pending'])('of a timer (%s) clears its saved share start, although the layover closes the card first', async status => {
    const timer = newTimer('traveler');
    timer.status = status;
    keepStart(timer.id);
    let closeCard!: () => Promise<void>;
    const arrive = jest.fn(async () => { await closeCard(); return { ok: true }; });
    const view = await render(<ActiveSafeReturnCard session={publicRow(timer) as never} deadlineLocked onConfirmArrival={arrive} />);
    closeCard = async () => { await view.rerender(<></>); };
    if (status === 'pending') await reviewReady();
    await fireEvent.press(screen.getByLabelText("I'm back at the airport"));
    await waitFor(() => expect(mockStored.size).toBe(0));
    expect(arrive).toHaveBeenCalledTimes(1);
  });

  test.each(['refused', 'of another timer'])('%s keeps the saved share start', async why => {
    const timer = newTimer('traveler');
    timer.status = 'active';
    keepStart(why === 'refused' ? timer.id : 'timer-other');
    const arrive = jest.fn(async () => ({ ok: why !== 'refused' }));
    await render(<ActiveSafeReturnCard session={publicRow(timer) as never} deadlineLocked onConfirmArrival={arrive} />);
    await fireEvent.press(screen.getByLabelText("I'm back at the airport"));
    await waitFor(() => expect(arrive).toHaveBeenCalledTimes(1));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockStored.has(slot)).toBe(true);
  });
});

import React from 'react';
import { Alert, AppState } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import SafetyHistory from '../safety-history.tsx';
import { returnAlertsKey } from '../../src/components/layover/layoverReturnAlerts.ts';
import { OwnSafeReturnTimer } from '../../src/components/safeReturn/OwnSafeReturnTimer.tsx';
import { invalidateDiscoveryCaches, openDiscoveryLease, setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../src/services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: intentionally exhaustive — test controlled SDK events, including replacing a session for the same user.
jest.mock('../../src/lib/supabase.ts', () => require('../../src/services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — hold the UI account fixed independently of the SDK.
jest.mock('../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: mockUser, configured: true, isAuthed: !!mockUser }),
}));
jest.mock('../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../src/services/apiToken.ts'), freshToken: jest.fn(async () => mockToken),
}));
// NOTE: intentionally exhaustive — no navigation chrome or setup writes in the history read.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => () => {}, NavBarFiller: () => null }));
// NOTE: intentionally exhaustive — the native header is outside the read.
jest.mock('../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
// NOTE: intentionally exhaustive — avoid live setup and record visibility.
jest.mock('../../src/components/safeReturn/SafeReturnSetupSheet', () => ({
  SafeReturnSetupSheet: ({ visible, onClose, onStarted }: { visible: boolean; onClose: () => void; onStarted: () => void }) => {
    mockClose = onClose;
    mockStarted = onStarted;
    return visible ? <mockSheet.Text>Setup open</mockSheet.Text> : null;
  },
}));
let mockClose: () => void;
let mockStarted: () => void;
const mockPush = jest.fn();
let mockParams: { setup?: string } = {};
const mockFocused = new Set<{ blur: () => void; focus: () => void }>();
const routeFocus = (now: 'blur' | 'focus') => act(async () => { mockFocused.forEach(effect => effect[now]()); });
// NOTE: intentional stub — the navigator is not mounted; the test decides when the route loses focus.
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => mockParams,
  router: { push: (...args: unknown[]) => mockPush(...args), back: jest.fn() },
  useRouter: () => ({ push: (...args: unknown[]) => mockPush(...args), back: jest.fn() }),
  useFocusEffect: (effect: () => (() => void) | void) => require('react').useEffect(() => {
    let stop = effect();
    const entry = {
      blur: () => { if (typeof stop === 'function') stop(); stop = undefined; },
      focus: () => { stop = effect(); },
    };
    mockFocused.add(entry);
    return () => { mockFocused.delete(entry); entry.blur(); };
  }, [effect]),
}));
const mockSheet = require('react-native');
const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const original = global.fetch;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
let mockUser: string | null;
let mockToken: string;
const row = { id: 'one', status: 'missed', createdAt: '2026-12-09T14:00:00Z', escalationLevel: 1,
  events: { alertsSent: 1, missedCount: 1, liveShareStarted: 0, liveShareStopped: 0 } };
function wire(value: unknown, status = 200) { return { ok: status === 200, status, json: async () => value }; }
let response: () => unknown;
/** The person's open timer as the server keeps it, or its failure to say. */
let timer: Record<string, unknown> | null | 'fails';
/** The layover part of the server. `null` is a failed read. */
let layover: { live: string | null; product?: unknown } | null;
const sent: Array<[string, unknown]> = [];
/** What the server answers instead, by the end of the path. */
let refusals: Record<string, [number, unknown]> = {};
const historyReads = () => (global.fetch as jest.Mock).mock.calls.filter(([url]) => String(url).includes('/safe-return/history'));
const timerReads = () => (global.fetch as jest.Mock).mock.calls.filter(([url]) => String(url).endsWith('/sessions/active') && !String(url).includes('/airport/'));
async function serve(url: string, init: RequestInit = {}): Promise<unknown> {
  const path = new URL(url).pathname;
  if (path.endsWith('/safe-return/history')) return response();
  if (init.method === 'POST') sent.push([path, init.body ? JSON.parse(String(init.body)) : undefined]);
  const refused = Object.entries(refusals).find(([end]) => path.endsWith(end))?.[1];
  if (refused) return wire(refused[1], refused[0]);
  if (path === '/api/airport/sessions/active') return layover ? wire({ session: layover.live && { id: layover.live } }) : wire({}, 503);
  if (path === '/api/airport/sessions/layover-1/safe-return') return layover?.product ? wire(layover.product) : wire({}, 503);
  if (path === '/api/airport/sessions/layover-1/checkpoints') { timer = null; return wire({ ok: true, safeReturn: { ok: true, closed: true } }); }
  if (path.endsWith('/contacts')) return wire({ contacts: [] });
  if (path === '/api/me/safe-return/sessions/active') return timer === 'fails' ? wire({}, 503) : wire({ session: timer });
  const now = new Date().toISOString();
  if (path.endsWith('/confirm') && timer && timer !== 'fails') { const session = { ...timer, status: 'safe', closedAt: now }; timer = null; return wire({ ok: true, session }); }
  if (path.endsWith('/extend') && timer && timer !== 'fails') { timer = { ...timer, status: 'active', timerEndAt: new Date(Date.now() + 45 * 60_000).toISOString() }; return wire({ ok: true, session: timer }); }
  throw new Error('unexpected ' + path);
}
beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  mockUser = first;
  mockToken = observedOwnerAccessToken(first, 'one');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession(first);
  seedObservedOwnerSession(first, 'one');
  response = () => wire({ sessions: [row] });
  timer = null;
  layover = { live: null };
  sent.length = 0;
  refusals = {};
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  global.fetch = jest.fn(serve) as unknown as typeof fetch;
});
afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});
async function replace(kind: string) {
  await act(async () => {
    if (kind === 'scope') { invalidateDiscoveryCaches(); return; }
    mockUser = kind === 'logout' ? null : kind === 'switch' ? second : first;
    mockToken = mockUser ? observedOwnerAccessToken(mockUser, 'new') : '';
    setDiscoveryViewerFromSession(mockUser);
    emitObservedAuthEvent(mockUser ? 'SIGNED_IN' : 'SIGNED_OUT', mockUser ? observedOwnerSession(mockUser, 'new') : null);
  });
}

it.each(['asked for', 'not asked for'])('opens setup at once only when it was %s, even while the history is unread', async how => {
  mockParams = how === 'asked for' ? { setup: '1' } : {};
  response = () => new Promise(() => {});
  const view = await render(<SafetyHistory />);
  if (how === 'asked for') expect(screen.getByText('Setup open')).toBeTruthy();
  else expect(screen.queryByText('Setup open')).toBeNull();
  if (how !== 'asked for') return;
  await act(async () => { mockClose(); });
  await replace('scope');
  await view.rerender(<SafetyHistory />);
  expect(screen.queryByText('Setup open')).toBeNull();
});

it('closes the setup that was asked for once the route is left, and it stays closed on return', async () => {
  mockParams = { setup: '1' };
  response = () => wire({ sessions: [] });
  await render(<SafetyHistory />);
  expect(screen.getByText('Setup open')).toBeTruthy();
  await routeFocus('blur');
  expect(screen.queryByText('Setup open')).toBeNull();
  await routeFocus('focus');
  await screen.findByText('Start Safe Return');
  expect(screen.queryByText('Setup open')).toBeNull();
});

it.each(['session', 'scope', 'background'])('keeps the setup that was asked for across a %s change', async kind => {
  const handlers = new Set<(value: string) => void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, fn) => {
    handlers.add(fn as (value: string) => void);
    return { remove: () => { handlers.delete(fn as (value: string) => void); } };
  });
  mockParams = { setup: '1' };
  const view = await render(<SafetyHistory />);
  if (kind === 'background') for (const state of ['background', 'active']) await act(async () => { handlers.forEach(fn => fn(state)); });
  else { await replace(kind); await view.rerender(<SafetyHistory />); }
  expect(screen.getByText('Setup open')).toBeTruthy();
});

it('says that Safe Return is not available instead of opening setup when it is off', async () => {
  mockParams = { setup: '1' };
  response = () => wire({ sessions: [], featureEnabled: false });
  await render(<SafetyHistory />);
  await screen.findByText("Safe Return isn't available yet");
  expect(screen.queryByText('Setup open')).toBeNull();
});

it.each(['pending', 'failed'])('does not open setup after the background once Safe Return was found to be off (next read %s)', async next => {
  const handlers = new Set<(value: string) => void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, fn) => {
    handlers.add(fn as (value: string) => void);
    return { remove: () => { handlers.delete(fn as (value: string) => void); } };
  });
  mockParams = { setup: '1' };
  response = () => wire({ sessions: [], featureEnabled: false });
  await render(<SafetyHistory />);
  await screen.findByText("Safe Return isn't available yet");
  response = () => next === 'pending' ? new Promise(() => {}) : wire({}, 503);
  for (const state of ['background', 'active']) {
    await act(async () => { handlers.forEach(fn => fn(state)); });
    expect(screen.queryByText('Setup open')).toBeNull();
  }
  expect(historyReads()).toHaveLength(2);
});

it.each(['logout', 'switch', 'session', 'scope'])('retires private history and event counts on %s', async kind => {
  const view = await render(<SafetyHistory />);
  await screen.findByText('Alerts sent');
  response = () => wire({ sessions: [] });
  await replace(kind);
  await view.rerender(<SafetyHistory />);
  expect(screen.queryByText('Alerts sent')).toBeNull();
  expect(screen.queryAllByText(/Missed check.in/)).toHaveLength(0);
  if (kind === 'logout') {
    expect(screen.queryByText('No Safe Return history yet')).toBeNull();
    expect(screen.queryByText('Start Safe Return')).toBeNull();
    expect(historyReads()).toHaveLength(1);
  } else expect(screen.getByText('No Safe Return history yet')).toBeTruthy();
});

it('discards a decoded response from the previous account', async () => {
  let finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  response = () => ({ ok: true, status: 200, json: async () => { await wait; return { sessions: [row] }; } });
  const view = await render(<SafetyHistory />);
  await waitFor(() => expect(historyReads()).not.toHaveLength(0));
  response = () => wire({ sessions: [] });
  await replace('switch');
  await view.rerender(<SafetyHistory />);
  await act(async () => { finish(); });
  expect(screen.queryByText('Alerts sent')).toBeNull();
  expect(screen.getByText('No Safe Return history yet')).toBeTruthy();
});

it('closes the old setup sheet after replacing the session', async () => {
  response = () => wire({ sessions: [] });
  await render(<SafetyHistory />);
  await fireEvent.press(await screen.findByText('Start Safe Return'));
  expect(screen.getByText('Setup open')).toBeTruthy();
  await replace('session');
  expect(screen.queryByText('Setup open')).toBeNull();
});

it.each(['token', 'missing rows', 'wrong feature shape', 'bad row', 'duplicate'])('does not equate %s with empty or verified history', async kind => {
  if (kind === 'token') mockToken = observedOwnerAccessToken(second, 'two');
  if (kind === 'missing rows') response = () => wire({});
  if (kind === 'wrong feature shape') response = () => wire({ sessions: [row], featureEnabled: 'false' });
  if (kind === 'bad row') response = () => wire({ sessions: [{ ...row, status: 'private note' }] });
  if (kind === 'duplicate') response = () => wire({ sessions: [row, row] });
  await render(<SafetyHistory />);
  if (kind === 'token') expect(global.fetch).not.toHaveBeenCalled();
  expect(screen.queryByText('No Safe Return history yet')).toBeNull();
  expect(screen.getByText('Try again')).toBeTruthy();
  expect(screen.queryByText('Alerts sent')).toBeNull();
});

it('rechecks after background, preserving unknown counts and a real disabled result', async () => {
  const handlers = new Set<(value: string) => void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((event, fn) => {
    const cb = fn as (value: string) => void;
    if (event === 'change') handlers.add(cb);
    return { remove: () => { handlers.delete(cb); } };
  });
  response = () => wire({ sessions: [{ ...row, events: null }], eventsUnavailable: true });
  await render(<SafetyHistory />);
  expect(screen.getByText('The alerts of this timer could not be loaded')).toBeTruthy();
  expect(screen.queryByText('Alerts sent')).toBeNull();
  await act(async () => { handlers.forEach(fn => fn('background')); });
  expect(screen.queryAllByText(/Missed check.in/)).toHaveLength(0);
  response = () => wire({ sessions: [], featureEnabled: false });
  await act(async () => { handlers.forEach(fn => fn('active')); });
  expect(screen.getByText("Safe Return isn't available yet")).toBeTruthy();
  expect(historyReads()).toHaveLength(2);
  expect(historyReads()[0]).toEqual(['https://api.test/api/me/safe-return/history?limit=50',
    expect.objectContaining({ cache: 'no-store', credentials: 'omit', redirect: 'error' })]);
});

it('never denies a missed check-in beside the heading that says it', async () => {
  // The server stores the miss first and writes it into the record of the timer after.
  response = () => wire({ sessions: [{ ...row, status: 'missed', events: { alertsSent: 0, missedCount: 0, liveShareStarted: 0, liveShareStopped: 0 } }] });
  await render(<SafetyHistory />);
  await act(async () => { fireEvent.press(screen.getAllByText(/^Missed check.in$/).at(-1)!); });
  expect(screen.getByText('No alert or live share recorded')).toBeTruthy();
  expect(screen.queryByText(/No alert, missed check/)).toBeNull();
});

it('says who can see the history before its rows, not after the last of them', async () => {
  await render(<SafetyHistory />);
  await screen.findByText('Alerts sent');
  const inOrder = screen.getAllByText(/^Only you can see this history\.|^Alerts sent$/);
  expect(inOrder).toHaveLength(2);
  expect(inOrder[0]).toHaveTextContent(/^Only you can see this history\./);
});

it('distinguishes an ordinary refresh outage from loss of access', async () => {
  await render(<SafetyHistory />);
  await screen.findByText('Alerts sent');
  const refresh = () => act(async () => { await screen.getByTestId('safety-history-list').props.refreshControl.props.onRefresh(); });
  response = () => wire({}, 503);
  await refresh();
  expect(screen.getByText('Alerts sent')).toBeTruthy();
  // Read out when it appears: nothing else on the page says that the refresh failed.
  expect(screen.getByText(/history from before/).props.accessibilityLiveRegion).toBe('polite');
  response = () => wire({}, 403);
  await refresh();
  expect(screen.queryByText('Alerts sent')).toBeNull();
  expect(screen.getByText('Try again')).toBeTruthy();
});

it('ignores an older refresh that finishes after a newer one and caps the request size', async () => {
  await render(<SafetyHistory />);
  await screen.findByText('Alerts sent');
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  response = () => ({ ok: true, status: 200, json: async () => { await gate; return { sessions: [row] }; } });
  const refresh = screen.getByTestId('safety-history-list').props.refreshControl.props.onRefresh;
  await act(async () => { void refresh(); });
  response = () => wire({ sessions: [] });
  await act(async () => { await refresh(); });
  await act(async () => { finish(); });
  expect(screen.getByText('No Safe Return history yet')).toBeTruthy();
  expect(screen.queryByText('Alerts sent')).toBeNull();
  const service = jest.requireActual('../../src/services/safeReturn') as typeof import('../../src/services/safeReturn');
  await service.getHistory(500);
  expect(global.fetch).toHaveBeenLastCalledWith('https://api.test/api/me/safe-return/history?limit=50', expect.anything());
});

it('accepts normal token renewal but refuses an account mismatch before starting the request', async () => {
  await render(<SafetyHistory />);
  await screen.findByText('Alerts sent');
  await act(async () => { emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession(first, 'one')); });
  expect(screen.getByText('Alerts sent')).toBeTruthy();
  const service = jest.requireActual('../../src/services/safeReturn') as typeof import('../../src/services/safeReturn');
  expect((await service.getHistory(10, second)).discard).toBe(true);
  expect(historyReads()).toHaveLength(1);
});

describe("the person's own timer above the history", () => {
  const open = (over: Record<string, unknown> = {}) => ({
    id: 'timer-1', status: 'active', escalationLevel: 1, timerStartAt: '2026-12-09T14:00:00Z',
    timerEndAt: new Date(Date.now() + 30 * 60_000).toISOString(), trustedCircleEnabled: true, liveShareEnabled: false,
    notifyHostEnabled: false, notifyTripCrewEnabled: false, planItemId: null, tripId: null, triggerReason: null,
    emergencyNote: null, closedAt: null, createdAt: '2026-12-09T14:00:00Z', updatedAt: '2026-12-09T14:00:00Z', ...over,
  });
  const NOT_CHECKED = /couldn't check your current timer/i;
  const AGAIN = 'Check timer again';
  const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); });
  const show = async () => { const view = await render(<SafetyHistory />); await settle(); return view; };
  const press = async (label: string) => { await fireEvent.press(screen.getByText(label)); await settle(); };
  /** The state changes of the app itself, which the test decides. */
  function appStates() {
    const handlers = new Set<(value: string) => void>();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, fn) => {
      handlers.add(fn as (value: string) => void);
      return { remove: () => { handlers.delete(fn as (value: string) => void); } };
    });
    return async (state: string) => { await act(async () => { handlers.forEach(fn => fn(state)); }); await settle(); };
  }

  it.each([['active', 'Check in by'], ['missed', 'Check-in was due']])(
    'says when a timer (%s) ends, and "I\'m Safe" ends it once and reads both again', async (status, label) => {
      timer = open({ status, ...(status === 'missed' ? { timerEndAt: '2026-12-09T15:00:00Z' } : {}) });
      await show();
      expect(screen.getByText(new RegExp(label))).toBeTruthy();
      response = () => wire({ sessions: [{ ...row, id: 'timer-1', status: 'safe' }] });
      await press("I'm Safe");
      expect(sent).toEqual([['/api/me/safe-return/sessions/timer-1/confirm', undefined]]);
      expect(screen.queryByText("I'm Safe")).toBeNull();
      expect(screen.getAllByText('Returned safe').length).toBeGreaterThan(0);
      expect(historyReads()).toHaveLength(2);
      expect(timerReads()).toHaveLength(2);
    });

  // The server records a miss a minute or more after the end, and the page reads it later still.
  it('at the end time the heading says with the card that the check-in was missed', async () => {
    jest.useFakeTimers();
    try {
      timer = open({ timerEndAt: new Date(Date.now() + 10_000).toISOString() });
      await render(<SafetyHistory />);
      await act(async () => { await jest.advanceTimersByTimeAsync(0); });
      expect(screen.getByText(/Check in by/)).toBeTruthy();
      expect(screen.getByText('Active')).toBeTruthy();
      await act(async () => { await jest.advanceTimersByTimeAsync(11_000); });
      expect(timerReads()).toHaveLength(1);
      expect(screen.getByText('Check-in missed')).toBeTruthy();
      expect(screen.queryByText(/Check in by/)).toBeNull();
      expect(screen.getByText(/Check-in was due/)).toBeTruthy();
      expect(screen.getByText("I'm Safe")).toBeEnabled();
    } finally { jest.useRealTimers(); }
  });

  it('says whose timer it is', async () => {
    timer = open();
    await show();
    expect(screen.getByText('Your own Safe Return timer')).toBeTruthy();
  });

  it('extends a missed timer, and offers no cancellation the server would refuse', async () => {
    timer = open({ status: 'missed', timerEndAt: '2026-12-09T15:00:00Z' });
    await show();
    expect(screen.queryByText('Cancel Safe Return')).toBeNull();
    await press('+15 min');
    expect(sent).toEqual([['/api/me/safe-return/sessions/timer-1/extend', { minutes: 15 }]]);
    expect(screen.getByText(/Check in by/)).toBeTruthy();
    expect(screen.getByText('Cancel Safe Return')).toBeTruthy();
    expect(historyReads()).toHaveLength(2);
  });

  it('lets a timer that was never started be reviewed', async () => {
    timer = open({ status: 'pending' });
    await show();
    expect(screen.getByText('Monitoring has not started')).toBeTruthy();
    expect(screen.getByLabelText('Start monitoring')).toBeTruthy();
    expect(screen.queryByText("I'm Safe")).toBeNull();
  });

  it.each([
    ['is still being read', () => new Promise(() => {}), null],
    ['could not be read', () => wire({}, 503), "Couldn't load your Safe Return history"],
    ['is refused', () => wire({}, 403), "Couldn't load your Safe Return history"],
    ['is empty', () => wire({ sessions: [] }), 'No Safe Return history yet'],
  ] as const)('shows the timer while the history %s', async (_name, answer, says) => {
    timer = open();
    response = answer;
    await show();
    expect(screen.getByText("I'm Safe")).toBeTruthy();
    if (says) expect(screen.getByText(says)).toBeTruthy();
  });

  it('keeps the retry button named and unavailable while checking the timer', async () => {
    let done!: () => void;
    const pending = new Promise<void>(resolve => { done = resolve; });
    await render(<OwnSafeReturnTimer timer={{
      session: null, reading: false, failed: true, layoverFailed: false,
      update: jest.fn(), refresh: jest.fn(), recheck: () => pending,
    }} />);
    const retry = () => screen.getByRole('button', { name: AGAIN });
    expect(retry()).toHaveStyle({ minHeight: 44 });
    const checking = fireEvent.press(retry());
    await waitFor(() => expect(retry().props.accessibilityState).toMatchObject({ busy: true, disabled: true }));
    expect(retry()).toHaveStyle({ minHeight: 44 });
    await act(async () => { done(); await checking; });
    expect(retry().props.accessibilityState).toMatchObject({ busy: false, disabled: false });
  });

  it('says that the timer could not be checked, and can check it again', async () => {
    timer = 'fails';
    response = () => wire({ sessions: [] });
    await show();
    expect(screen.getByText(NOT_CHECKED)).toBeTruthy();
    timer = open();
    await press(AGAIN);
    expect(screen.queryByText(NOT_CHECKED)).toBeNull();
    expect(screen.getByText("I'm Safe")).toBeTruthy();
  });

  it('says nothing about a timer when there is none', async () => {
    await show();
    expect(screen.queryByText(NOT_CHECKED)).toBeNull();
    expect(screen.queryByText(AGAIN)).toBeNull();
    expect(screen.queryByText("I'm Safe")).toBeNull();
  });

  it('keeps the last known timer through a failed read, and reads again after the background', async () => {
    const become = appStates();
    timer = open();
    await show();
    timer = 'fails';
    await become('background');
    await become('active');
    expect(screen.getByText("I'm Safe")).toBeTruthy();
    expect(screen.getByText(AGAIN)).toBeTruthy();
    timer = open({ status: 'missed' });
    await become('background');
    await become('active');
    expect(screen.getByText('Check-in missed')).toBeTruthy();
    expect(screen.queryByText(AGAIN)).toBeNull();
  });

  // A tapped push message opens the route once more on top of this one: a new page, or this one again when it is back.
  it('reads again when the route comes back to the front', async () => {
    await show();
    expect(screen.queryByText("I'm Safe")).toBeNull();
    timer = open({ status: 'missed' });
    await routeFocus('blur');
    await routeFocus('focus');
    await settle();
    expect(screen.getByText("I'm Safe")).toBeTruthy();
  });

  it('reads again within a minute while the page stays open', async () => {
    jest.useFakeTimers();
    try {
      timer = open();
      await render(<SafetyHistory />);
      await act(async () => { await jest.advanceTimersByTimeAsync(10); });
      timer = open({ status: 'missed' });
      await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
      expect(screen.getByText('Check-in missed')).toBeTruthy();
    } finally { jest.useRealTimers(); }
  });

  it.each(['fails', 'answers'])('keeps the timer when a token refresh fails and the next read %s', async next => {
    timer = open();
    const view = await show();
    if (next === 'fails') timer = 'fails';
    await act(async () => { openDiscoveryLease(null); });
    await view.rerender(<SafetyHistory />);
    await settle();
    await press("I'm Safe");
    expect(sent.map(([path]) => path)).toEqual(['/api/me/safe-return/sessions/timer-1/confirm']);
  });

  it.each(['logout', 'switch', 'session'])('never shows the timer of an ended login (%s), nor its late answer', async kind => {
    timer = open();
    const view = await show();
    expect(screen.getByText("I'm Safe")).toBeTruthy();
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const late = wire({ session: timer });
    (global.fetch as jest.Mock).mockImplementation(async (url: string, init?: RequestInit) =>
      new URL(url).pathname === '/api/me/safe-return/sessions/active' && !finished ? (await gate, late) : serve(url, init));
    let finished = false;
    await routeFocus('blur');
    await routeFocus('focus');
    timer = 'fails';
    finished = true;
    await replace(kind);
    await view.rerender(<SafetyHistory />);
    await act(async () => { finish(); });
    await settle();
    expect(screen.queryByText("I'm Safe")).toBeNull();
    if (kind !== 'logout') expect(screen.getByText(NOT_CHECKED)).toBeTruthy();
    else expect(screen.queryByText(NOT_CHECKED)).toBeNull();
  });

  // The app publishes a new account only after it has cleared the old one's storage. The page is still the old one then.
  it('hides the timer as soon as the login changes, before the page is given the new account', async () => {
    timer = open();
    await show();
    expect(screen.getByText("I'm Safe")).toBeTruthy();
    timer = 'fails';
    await act(async () => {
      setDiscoveryViewerFromSession(second);
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(second, 'new'));
    });
    await settle();
    expect(screen.queryByText("I'm Safe")).toBeNull();
  });

  it('reads the timer as well when the setup finds or starts one', async () => {
    response = () => wire({ sessions: [] });
    await show();
    await press('Start Safe Return');
    timer = open();
    await act(async () => { mockStarted(); });
    await settle();
    expect(screen.getByText("I'm Safe")).toBeTruthy();
  });

  it('shows no timer and no failure when Safe Return is off', async () => {
    response = () => wire({ sessions: [], featureEnabled: false });
    await show();
    expect(screen.getByText("Safe Return isn't available yet")).toBeTruthy();
    expect(screen.queryByText(NOT_CHECKED)).toBeNull();
  });

  describe('beside a history, a new one', () => {
    const START = 'Start Safe Return';

    it('can be started once it is known that no timer runs, from the top of the list', async () => {
      await show();
      const inOrder = screen.getAllByText(/^Start Safe Return$|^Only you can see this history\.|^Alerts sent$/);
      expect(inOrder[0]).toHaveTextContent(START);
      expect(inOrder).toHaveLength(3);
      expect(screen.queryByText('Setup open')).toBeNull();
      await press(START);
      expect(screen.getByText('Setup open')).toBeTruthy();
      timer = open();
      await act(async () => { mockStarted(); });
      await settle();
      expect(screen.getByText("I'm Safe")).toBeTruthy();
      expect(screen.queryByText(START)).toBeNull();
      await press("I'm Safe");
      expect(screen.getByText(START)).toBeTruthy();
    });

    it.each(['pending', 'active', 'missed'])('is not offered while a timer is %s', async status => {
      timer = open({ status });
      await show();
      expect(screen.getByText('Alerts sent')).toBeTruthy();
      expect(screen.queryByText(START)).toBeNull();
    });

    it('is not offered while it is not known whether one runs', async () => {
      timer = 'fails';
      await show();
      expect(screen.getByText('Alerts sent')).toBeTruthy();
      expect(screen.getByText(NOT_CHECKED)).toBeTruthy();
      expect(screen.queryByText(START)).toBeNull();
      timer = null;
      await press(AGAIN);
      expect(screen.getByText(START)).toBeTruthy();
    });

    it('is not offered before the first answer about the timer', async () => {
      (global.fetch as jest.Mock).mockImplementation((url: string, init?: RequestInit) =>
        new URL(url).pathname === '/api/me/safe-return/sessions/active' ? new Promise(() => {}) : serve(url, init));
      await show();
      expect(screen.getByText('Checking your current timer\u2026')).toBeTruthy();
      expect(screen.getByText('Alerts sent')).toBeTruthy();
      expect(screen.queryByText(START)).toBeNull();
    });

    it('stays when only the history could not be read again', async () => {
      await show();
      response = () => wire({}, 503);
      await act(async () => { await screen.getByTestId('safety-history-list').props.refreshControl.props.onRefresh(); });
      expect(screen.getByText(/history from before/)).toBeTruthy();
      expect(screen.getByText(START)).toBeTruthy();
    });
  });

  describe('that belongs to a layover', () => {
    const product = (session: unknown, over = {}) => ({ available: true, reason: null, certifiedDeadline: null, session, ...over });

    it('offers what the layover screen offers: no extension, and an arrival instead of "I\'m Safe"', async () => {
      timer = open();
      layover = { live: 'layover-1', product: product(timer) };
      await show();
      expect(screen.queryByText('+15 min')).toBeNull();
      expect(screen.queryByText("I'm Safe")).toBeNull();
      await press('Open your layover');
      expect(mockPush).toHaveBeenCalledWith('/layover/layover-1');
      await press("I'm back at the airport");
      expect(sent).toEqual([['/api/airport/sessions/layover-1/checkpoints', { type: 'AIRPORT_REENTRY', operationId: expect.any(String) }]]);
      expect(screen.queryByText("I'm back at the airport")).toBeNull();
      expect(historyReads()).toHaveLength(2);
    });

    it('an arrival reported here also takes back the alerts that the layover page had set', async () => {
      const alerts = returnAlertsKey('layover-1');
      await AsyncStorage.setItem(alerts, JSON.stringify({ version: 1, sessionId: 'layover-1', hardReturnTime: '2026-12-09T16:00:00Z', ids: ['soon', 'now'], alerts: [] }));
      timer = open();
      layover = { live: 'layover-1', product: product(timer) };
      await show();
      expect(await AsyncStorage.getItem(alerts)).not.toBeNull();
      await press("I'm back at the airport");
      await waitFor(async () => expect(await AsyncStorage.getItem(alerts)).toBeNull());
    });

    it('goes away at once when a timer that was never started is closed by the arrival', async () => {
      timer = open({ status: 'pending' });
      layover = { live: 'layover-1', product: product(timer) };
      await show();
      await press("I'm back at the airport");
      expect(sent.map(([path]) => path)).toEqual(['/api/airport/sessions/layover-1/checkpoints']);
      expect(screen.queryByText('Monitoring has not started')).toBeNull();
      expect(historyReads()).toHaveLength(2);
    });

    it.each([
      ['no layover is running', { live: null }, true],
      ['the layover has no timer', { live: 'layover-1', product: product(null) }, true],
      ['the layover had another timer', { live: 'layover-1', product: product({ id: 'older', status: 'safe' }) }, true],
      ['layover timers are off', { live: 'layover-1', product: product(null, { available: false, reason: 'layover_safe_return_disabled' }) }, true],
      ['the layover could not be read', null, false],
      ['the timer of the layover could not be read', { live: 'layover-1' }, false],
      ['the layover does not say', { live: 'layover-1', product: product(null, { available: false, reason: 'report_landside_exit_first' }) }, false],
    ])('offers the extension only when it is known not to: %s', async (_name, answer, extends_) => {
      timer = open();
      layover = answer;
      await show();
      expect(screen.getByText("I'm Safe")).toBeTruthy();
      expect(!!screen.queryByText('+15 min')).toBe(extends_);
      if (extends_) return;
      layover = { live: null };
      await press(AGAIN);
      expect(screen.getByText('+15 min')).toBeTruthy();
    });

    const askedLayover = () => (global.fetch as jest.Mock).mock.calls.some(([url]) => String(url).endsWith('/airport/sessions/active'));
    const words = () => jest.mocked(Alert.alert).mock.calls.at(-1)?.slice(0, 2).join(': ') ?? '';

    it('lets the timer of an ended layover be closed, and offers no extension', async () => {
      timer = open({ status: 'missed', layover: { id: 'layover-1', live: false } });
      await show();
      expect(screen.queryByText('+15 min')).toBeNull();
      expect(screen.queryByText("I'm back at the airport")).toBeNull();
      expect(screen.getByText(/belongs to a layover that is over/)).toBeTruthy();
      expect(askedLayover()).toBe(false);
      await press("I'm Safe");
      expect(sent.map(([path]) => path)).toEqual(['/api/me/safe-return/sessions/timer-1/confirm']);
      expect(screen.queryByText("I'm Safe")).toBeNull();
    });

    it('believes the server that a timer has no layover, also beside one nobody has left the airport on', async () => {
      timer = open({ layover: null });
      layover = { live: 'layover-1', product: product(null, { available: false, reason: 'report_landside_exit_first' }) };
      await show();
      expect(screen.getByText('+15 min')).toBeTruthy();
      expect(screen.queryByText(/whether it belongs to a layover/)).toBeNull();
      expect(askedLayover()).toBe(false);
    });

    it('takes no running layover for no answer when the server could not read the layover of the timer', async () => {
      timer = open({ layoverUnread: true });
      await show();
      expect(screen.queryByText('+15 min')).toBeNull();
      expect(screen.getByText("I'm Safe")).toBeTruthy();
      expect(screen.getByText(/whether it belongs to a layover/)).toBeTruthy();
      timer = open({ layover: null });
      await press(AGAIN);
      expect(screen.getByText('+15 min')).toBeTruthy();
    });

    it('keeps the layover when a later reading cannot tell it, and through the answer to a start', async () => {
      timer = open({ status: 'pending', layover: { id: 'layover-1', live: true } });
      await show();
      timer = open({ status: 'active' });
      await routeFocus('blur');
      await routeFocus('focus');
      await settle();
      expect(screen.getByText('Active')).toBeTruthy();
      expect(screen.getByText("I'm back at the airport")).toBeTruthy();
      expect(screen.queryByText('+15 min')).toBeNull();
      expect(askedLayover()).toBe(false);
    });

    it('an older server that refuses the extension: the reason is told, and it is not offered again', async () => {
      timer = open({ status: 'missed' });
      await show();
      refusals = { '/extend': [403, { error: 'layover_deadline_cannot_extend' , reason: 'layover_deadline_cannot_extend' }] };
      await press('+15 min');
      expect(words()).toMatch(/^Timer not extended: .*cannot be extended.*report that you are back at the airport/);
      expect(screen.queryByText('+15 min')).toBeNull();
      expect(screen.getByText("I'm Safe")).toBeTruthy();
      timer = open({ status: 'missed' });
      await press(AGAIN);
      expect(screen.queryByText('+15 min')).toBeNull();
    });

    it('an arrival refused because the layover has ended leaves "I\'m Safe" as the way out, also when nothing can be read', async () => {
      timer = open({ status: 'missed', layover: { id: 'layover-1', live: true } });
      await show();
      timer = 'fails';
      refusals = { '/checkpoints': [409, { error: 'conflict' }] };
      await press("I'm back at the airport");
      expect(words()).toMatch(/^Timer not closed: This layover has ended.*Press "I'm Safe"/);
      timer = open({ status: 'missed' });
      await press("I'm Safe");
      expect(sent.map(([path]) => path)).toEqual(['/api/airport/sessions/layover-1/checkpoints', '/api/me/safe-return/sessions/timer-1/confirm']);
    });

    it('asks no layover about a timer of a trip', async () => {
      timer = open({ tripId: 'trip-1' });
      layover = null;
      await show();
      expect(screen.getByText('+15 min')).toBeTruthy();
      expect((global.fetch as jest.Mock).mock.calls.some(([url]) => String(url).includes('/airport/'))).toBe(false);
    });
  });
});

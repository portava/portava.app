import React from 'react';
import { AppState } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import SafetyHistory from '../safety-history.tsx';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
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
  SafeReturnSetupSheet: ({ visible, onClose }: { visible: boolean; onClose: () => void }) => {
    mockClose = onClose;
    return visible ? <mockSheet.Text>Setup open</mockSheet.Text> : null;
  },
}));
let mockClose: () => void;
let mockParams: { setup?: string } = {};
const mockFocused = new Set<{ blur: () => void; focus: () => void }>();
const routeFocus = (now: 'blur' | 'focus') => act(async () => { mockFocused.forEach(effect => effect[now]()); });
// NOTE: intentional stub — the navigator is not mounted; the test decides when the route loses focus.
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => mockParams,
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
beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  mockUser = first;
  mockToken = observedOwnerAccessToken(first, 'one');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession(first);
  seedObservedOwnerSession(first, 'one');
  response = () => wire({ sessions: [row] });
  global.fetch = jest.fn(async () => response()) as unknown as typeof fetch;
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
  expect(global.fetch).toHaveBeenCalledTimes(2);
});

it.each(['logout', 'switch', 'session', 'scope'])('retires private history and event counts on %s', async kind => {
  const view = await render(<SafetyHistory />);
  await screen.findByText('Alerts sent');
  response = () => wire({ sessions: [] });
  await replace(kind);
  await view.rerender(<SafetyHistory />);
  expect(screen.queryByText('Alerts sent')).toBeNull();
  expect(screen.queryAllByText('Missed check-in')).toHaveLength(0);
  if (kind === 'logout') {
    expect(screen.queryByText('No Safe Return history yet')).toBeNull();
    expect(screen.queryByText('Start Safe Return')).toBeNull();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  } else expect(screen.getByText('No Safe Return history yet')).toBeTruthy();
});

it('discards a decoded response from the previous account', async () => {
  let finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  response = () => ({ ok: true, status: 200, json: async () => { await wait; return { sessions: [row] }; } });
  const view = await render(<SafetyHistory />);
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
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
  expect(screen.getByText('Event counts unavailable')).toBeTruthy();
  expect(screen.queryByText('Alerts sent')).toBeNull();
  await act(async () => { handlers.forEach(fn => fn('background')); });
  expect(screen.queryAllByText('Missed check-in')).toHaveLength(0);
  response = () => wire({ sessions: [], featureEnabled: false });
  await act(async () => { handlers.forEach(fn => fn('active')); });
  expect(screen.getByText("Safe Return isn't available yet")).toBeTruthy();
  expect(global.fetch).toHaveBeenCalledTimes(2);
  expect((global.fetch as jest.Mock).mock.calls[0]).toEqual(['https://api.test/api/me/safe-return/history?limit=50',
    expect.objectContaining({ cache: 'no-store', credentials: 'omit', redirect: 'error' })]);
});

it('distinguishes an ordinary refresh outage from loss of access', async () => {
  await render(<SafetyHistory />);
  await screen.findByText('Alerts sent');
  const refresh = () => act(async () => { await screen.getByTestId('safety-history-list').props.refreshControl.props.onRefresh(); });
  response = () => wire({}, 503);
  await refresh();
  expect(screen.getByText('Alerts sent')).toBeTruthy();
  expect(screen.getByText(/history from before/)).toBeTruthy();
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
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

/**
 * Safe Return while the phone cannot get a sign-in token, as on a weak connection
 * shortly before the old one runs out. The login itself has not changed.
 *
 * Real screens, service, request path and owner observer. Only the token source,
 * the network and the key store are replaced.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ActiveSafeReturnCard } from '../safeReturn/ActiveSafeReturnCard.tsx';
import { MissedCheckinPrompt } from '../safeReturn/MissedCheckinPrompt.tsx';
import { SafeReturnSetupSheet } from '../safeReturn/SafeReturnSetupSheet.tsx';
import type { SafeReturnSession } from '../../services/safeReturn.ts';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, observedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const MockModal = ({ children, visible = true }: { children: unknown; visible?: boolean }) =>
    (visible ? R.createElement(actual.View, null, children) : null);
  return new Proxy(actual, { get: (target: object, prop: string, receiver: unknown) => prop === 'Modal' ? MockModal : Reflect.get(target, prop, receiver) });
});
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — the phone's key store, always empty here.
jest.mock('../../lib/secureStore.ts', () => ({ getSecure: async () => null, setSecure: async () => {}, deleteSecure: async () => {} }));
jest.mock('../../services/apiToken.ts', () => ({ ...jest.requireActual('../../services/apiToken.ts'), freshToken: async () => await mockTokenAsked() ?? mockTokens.shift() ?? null }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, left: 0, bottom: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (fn: () => void) => require('react').useEffect(fn, [fn]),
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));

const TOKEN = observedOwnerAccessToken('traveler', 'session-1');
/** One answer for each time the app asks for a token. An empty list means that none can be had. */
let mockTokens: (string | null)[] = [];
/** What else asking for a token does, such as renewing it. */
let mockTokenAsked: () => string | null | Promise<string | null> = () => null;
let sent: string[] = [];
const realFetch = global.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;

const timer = (status: 'active' | 'missed') => ({
  id: 'timer-1', status, escalationLevel: 1, timerStartAt: '2026-12-17T00:00:00.000Z',
  timerEndAt: new Date(Date.now() + (status === 'active' ? 30 : -5) * 60_000).toISOString(),
  trustedCircleEnabled: true, liveShareEnabled: false, notifyHostEnabled: false, notifyTripCrewEnabled: false,
  planItemId: null, tripId: null, layover: null, triggerReason: null, emergencyNote: null, closedAt: null,
  createdAt: '2026-12-17T00:00:00.000Z', updatedAt: '2026-12-17T00:01:00.000Z',
}) as unknown as SafeReturnSession;

beforeEach(() => {
  mockTokens = []; mockTokenAsked = () => null; sent = [];
  setDiscoveryViewerFromSession('traveler');
  seedObservedOwnerSession('traveler', 'session-1');
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://safe.test';
  global.fetch = jest.fn(async (url: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(url)).pathname;
    sent.push(`${init.method ?? 'GET'} ${path}`);
    const session = path.endsWith('/confirm') ? { ...timer('active'), status: 'safe', closedAt: new Date().toISOString() }
      : path.endsWith('/extend') ? { ...timer('active'), timerEndAt: new Date(Date.now() + 45 * 60_000).toISOString() } : null;
    return { ok: true, status: 200, url: String(url), redirected: false, json: async () => ({ ok: true, session, contacts: [] }) };
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  await cleanup(); jest.restoreAllMocks(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  global.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

const NOT_CONFIRMED = ['Timer update not confirmed', 'Check Safe Return before trying again. Your contacts may still be alerted.'] as const;
const press = async (label: RegExp) => { await act(async () => { fireEvent.press((screen.queryAllByLabelText(label).at(-1) ?? screen.getAllByText(label).at(-1))!); }); };

describe.each([
  ['the missed check-in prompt', 'missed', async (done: jest.Mock) => {
    await render(<MissedCheckinPrompt visible session={timer('missed')} onDismiss={jest.fn()} onSafe={done} onExtended={done} />);
  }],
  ['the running card', 'active', async (done: jest.Mock) => {
    await render(<ActiveSafeReturnCard session={timer('active')} onSessionEnded={done} onSessionUpdated={done} />);
  }],
] as const)('%s', (_name, _status, show) => {
  it.each([['safe', /I'm Safe/i, 'confirm'], ['extend', /Extend|15 min/i, 'extend']] as const)(
    'says that "%s" was not confirmed, and the next press works', async (_action, label, path) => {
      const done = jest.fn();
      await show(done);
      await press(label);
      await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(...NOT_CONFIRMED));
      expect(sent).toEqual([]);
      expect(done).not.toHaveBeenCalled();

      mockTokens = [TOKEN];
      await press(label);
      await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
      expect(sent).toEqual([`POST /api/me/safe-return/sessions/timer-1/${path}`]);
    });
});

describe('the missed check-in prompt after a failed token refresh', () => {
  const show = () => render(<MissedCheckinPrompt visible session={timer('missed')} onDismiss={jest.fn()} />);

  it('sends "I\'m Safe" while Discovery is anonymous but the person is signed in', async () => {
    openDiscoveryLease(null);
    await show();
    mockTokens = [TOKEN];
    await press(/I'm Safe/i);
    await waitFor(() => expect(sent).toEqual(['POST /api/me/safe-return/sessions/timer-1/confirm']));
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  /** The press itself renews the token, so the Discovery viewer comes back while the request is on its way. */
  const renewAtPress = () => { mockTokenAsked = () => {
    emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession('traveler', 'session-1'));
    setDiscoveryViewerFromSession('traveler');
    return TOKEN;
  }; };

  it.each([['safe', /I'm Safe/i, 'confirm'], ['extend', /Extend/i, 'extend']] as const)(
    'sends "%s" and tells the page when the press itself renews the token', async (_action, label, path) => {
      const answered = jest.fn(), dismissed = jest.fn();
      openDiscoveryLease(null);
      await render(<MissedCheckinPrompt visible session={timer('missed')} onDismiss={dismissed} onSafe={answered} onExtended={answered} />);
      renewAtPress();
      await press(label);
      await waitFor(() => expect(dismissed).toHaveBeenCalledTimes(1));
      expect(answered).toHaveBeenCalledTimes(1);
      expect(sent).toEqual([`POST /api/me/safe-return/sessions/timer-1/${path}`]);
      expect(Alert.alert).not.toHaveBeenCalled();
    });

  it.each([['safe', /I'm Safe/i], ['extend', /Extend/i]] as const)(
    'tells that "%s" was not confirmed when Discovery becomes anonymous during the press', async (_action, label) => {
      const dismissed = jest.fn();
      await render(<MissedCheckinPrompt visible session={timer('missed')} onDismiss={dismissed} />);
      mockTokenAsked = () => { openDiscoveryLease(null); return null; };
      await press(label);
      await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(...NOT_CONFIRMED));
      expect(sent).toEqual([]);
      expect(dismissed).not.toHaveBeenCalled();
    });

  it('sends "I\'m Safe" with the present token when a refresh has just failed', async () => {
    const { freshToken, _setTestSupabase, _resetTestSupabase } = jest.requireActual<typeof import('../../services/apiToken.ts')>('../../services/apiToken.ts');
    _setTestSupabase({ auth: {
      getSession: async () => ({ data: { session: { access_token: TOKEN, expires_at: Math.floor(Date.now() / 1000) + 40 } } }),
      refreshSession: async () => ({ data: { session: null } }),
    } });
    mockTokenAsked = freshToken;
    const safe = jest.fn();
    try {
      await render(<MissedCheckinPrompt visible session={timer('missed')} onDismiss={jest.fn()} onSafe={safe} />);
      await press(/I'm Safe/i);
      await waitFor(() => expect(safe).toHaveBeenCalledTimes(1));
      expect(sent).toEqual(['POST /api/me/safe-return/sessions/timer-1/confirm']);
      expect(Alert.alert).not.toHaveBeenCalled();
    } finally { _resetTestSupabase(); }
  });

  it('tells that it was not confirmed when the prompt was put away meanwhile, and leaves the page alone', async () => {
    const page = jest.fn();
    const props = { session: timer('missed'), onDismiss: page, onSafe: page, onExtended: page };
    const view = await render(<MissedCheckinPrompt visible {...props} />);
    let fail!: () => void;
    global.fetch = jest.fn(() => new Promise((_resolve, reject) => { fail = () => reject(new Error('offline')); })) as unknown as typeof fetch;
    mockTokens = [TOKEN];
    await press(/I'm Safe/i);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await view.rerender(<MissedCheckinPrompt visible={false} {...props} />);
    await act(async () => { fail(); });
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(...NOT_CONFIRMED));
    expect(page).not.toHaveBeenCalled();
  });

  it('says nothing to the next account about an answer of the one before', async () => {
    const page = jest.fn();
    await render(<MissedCheckinPrompt visible session={timer('missed')} onDismiss={page} onSafe={page} />);
    let fail!: () => void;
    global.fetch = jest.fn(() => new Promise((_resolve, reject) => { fail = () => reject(new Error('offline')); })) as unknown as typeof fetch;
    mockTokens = [TOKEN];
    await press(/I'm Safe/i);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await act(async () => { setDiscoveryViewerFromSession('next'); emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('next', 'session-2')); });
    await act(async () => { fail(); });
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(page).not.toHaveBeenCalled();
    // The question was the other person's: the next login must not answer it.
    await press(/I'm Safe/i);
    expect(Alert.alert).toHaveBeenCalledWith('Sign in required', 'Reopen Safe Return to check your timer.');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('sends nothing after a real sign-out, and says so', async () => {
    await act(async () => { emitObservedAuthEvent('SIGNED_OUT', null); });
    await show();
    mockTokens = [TOKEN];
    await press(/I'm Safe/i);
    expect(Alert.alert).toHaveBeenCalledWith('Sign in required', 'Reopen Safe Return to check your timer.');
    expect(sent).toEqual([]);
  });
});

it('the setup form still opens when the check for a timer has no token, and can check again', async () => {
  const onCheckingChange = jest.fn();
  await render(<SafeReturnSetupSheet visible onClose={jest.fn()} onStarted={jest.fn()} onCheckingChange={onCheckingChange} />);
  await waitFor(() => expect(onCheckingChange).toHaveBeenLastCalledWith(false));
  expect(await screen.findByText(/We couldn.t check/i)).toBeTruthy();
  expect(sent).toEqual([]);

  mockTokens = [null];
  await press(/Check again/i);
  mockTokens = [TOKEN];
  await press(/Check again/i);
  await waitFor(() => expect(sent).toContain('GET /api/me/safe-return/sessions/active'));
  await waitFor(() => expect(screen.queryByText(/We couldn.t check/i)).toBeNull());
});

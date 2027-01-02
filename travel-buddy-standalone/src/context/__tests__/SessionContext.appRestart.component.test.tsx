/**
 * What a start of the app finds after the app was ended: a login that was not to be remembered is gone without a
 * sign-out, a phone that is locked does not say what it keeps, and a deletion can have failed.
 *
 * The installed auth SDK, the real auth and push services and the real stores of the app run here, in front of answers
 * made in this file. Only the disk (key store and app storage) survives a start.
 */
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react-native';
import { AppState, Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SessionProvider, useSession } from '../SessionContext.tsx';
import { dropAlertsOfEndedLogin } from '../../lib/endedLoginAlerts.ts';
import { deleteSecure, getSecure, setSecure } from '../../lib/secureStore.ts';
import { REGISTRATION_KEY, savePushToken, _resetRegisteredDevice, _setTestRegistrationStore, _setTestTokenProvider } from '../../services/pushTokenService.ts';

const mockKeys = new Map<string, string>();
/** `locked`: every call fails, as while an iPhone is locked. `keeps`: a deletion does nothing and does not say so, as iOS answers. */
let mockPhone: 'open' | 'locked' | 'keeps' = 'open';
const mockAsk = () => { if (mockPhone === 'locked') throw new Error('User interaction is not allowed.'); };
// NOTE: intentionally exhaustive — the key store of the phone, shared by all starts.
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'x',
  getItemAsync: async (key: string) => { mockAsk(); return mockKeys.get(key) ?? null; },
  setItemAsync: async (key: string, value: string) => { mockAsk(); mockKeys.set(key, value); },
  deleteItemAsync: async (key: string) => { mockAsk(); if (mockPhone !== 'keeps') mockKeys.delete(key); },
}));
// NOTE: the installed mock itself, but one for all starts: it is the disk.
jest.mock('@react-native-async-storage/async-storage', () => {
  const shared = globalThis as { mockAppStorage?: unknown };
  return shared.mockAppStorage ??= jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock');
});

type Run = Pick<typeof import('../../lib/supabase.ts'), 'supabase' | 'endRequestsOf'> & Pick<typeof import('../../lib/signInPersistence.ts'), 'duringLogin'>;
let mockRun: undefined | Run;
// NOTE: intentionally exhaustive — hands out the real client of the present start.
jest.mock('../../lib/supabase.ts', () => ({
  isSupabaseConfigured: true, supabase: new Proxy({}, { get: (_none, name) => mockRun && Reflect.get(mockRun.supabase, name) }),
  endRequestsOf: (saved: string | null) => mockRun!.endRequestsOf(saved),
}));

// NOTE: intentionally isolated boundary — these reach the API or native modules and are not under test.
jest.mock('../../features/telegraph/outbox/runtime.ts', () => ({ clearTelegraphOutboxForOwner: jest.fn().mockResolvedValue(undefined) }));
// NOTE: intentionally exhaustive — the account status request is not under test.
jest.mock('../../services/profile.ts', () => ({
  TOKEN_UNAVAILABLE: 'token_unavailable', getAccountStatus: jest.fn().mockResolvedValue({ ok: true, status: { status: 'active' } }),
}));
// NOTE: intentionally exhaustive — side effects of a sign-in and sign-out that are not under test.
jest.mock('../../services/circle.ts', () => ({ pauseOnSessionEnd: jest.fn().mockResolvedValue(undefined) }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/savedPostsCache.ts', () => ({ clearForUser: jest.fn(), primeSaved: jest.fn() }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/postEngagement.ts', () => ({ fetchMySavedPostIds: jest.fn().mockResolvedValue([]) }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/compass.ts', () => ({ clearCachedFeed: jest.fn().mockResolvedValue(undefined) }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/mediaBrowserSession.ts', () => ({ clearMediaBrowserSession: jest.fn().mockResolvedValue(undefined) }));
// NOTE: intentionally exhaustive — only for whom the alerts are taken back matters here, and whether that worked.
jest.mock('../../lib/endedLoginAlerts.ts', () => ({ dropAlertsOfEndedLogin: jest.fn(async () => true) }));
const drop = dropAlertsOfEndedLogin as unknown as jest.Mock<Promise<boolean>, [string, boolean?]>;
const dropped = () => drop.mock.calls.map(([id]) => id);

const API = 'https://app-restart.invalid';
const LOGIN = 'sb-app-restart-auth-token';
const ARRIVALS = '@travel_buddy/pending_checkpoint_arrivals';
const slot = (id: string) => `safeReturn.start.${id}`;
const realFetch = global.fetch;
const realAddListener = AppState.addEventListener;
const NAMES = ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY', 'EXPO_PUBLIC_API_BASE_URL'];
const realEnv = NAMES.map(name => process.env[name]);
let online = true;
let removals: string[] = [];
let listeners = new Set<(state: string) => void>();

const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
let made = 0;
const session = (id: string) => {
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  const access_token = [encode({ alg: 'HS256', typ: 'JWT' }), encode({ sub: id, session_id: `${id}-${made += 1}`, exp: expires_at }), encode('fixture')].join('.');
  return { access_token, refresh_token: `${id}-refresh-${made}`, expires_at, expires_in: 3600, token_type: 'bearer', user: { id } };
};
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeAll(() => { NAMES.forEach((name, i) => { process.env[name] = i === 1 ? 'fixture-key' : API; }); });
afterAll(() => {
  global.fetch = realFetch;
  NAMES.forEach((name, i) => { if (realEnv[i] === undefined) delete process.env[name]; else process.env[name] = realEnv[i]; });
});

beforeEach(async () => {
  jest.useFakeTimers();
  mockKeys.clear();
  await AsyncStorage.clear();
  drop.mockReset().mockResolvedValue(true);
  mockPhone = 'open'; online = true; removals = [];
  listeners = new Set();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  // The app's own store; jest has no import() for the way the service loads it.
  _setTestRegistrationStore({ get: () => getSecure(REGISTRATION_KEY), set: (v) => setSecure(REGISTRATION_KEY, v), clear: () => deleteSecure(REGISTRATION_KEY) });
  AppState.addEventListener = ((_type: string, listener: (state: string) => void) => { listeners.add(listener); return { remove: () => listeners.delete(listener) }; }) as never;
  global.fetch = async (url, init) => {
    if (!online) throw new TypeError('Network request failed');
    const path = String(url).slice(API.length);
    if (path === '/api/me/devices') return answer(201, { ok: true, deviceId: 'phone-row', removalKey: 'its-key' });
    if (path.endsWith('/unregister')) { removals.push(`${path} ${String(init?.body)}`); return answer(200, { ok: true }); }
    if (path.startsWith('/auth/v1/user')) return answer(200, { id: JSON.parse(atob(String(new Headers(init?.headers).get('Authorization')).split('.')[1])).sub });
    return answer(200, []);
  };
});
afterEach(async () => {
  await end();
  AppState.addEventListener = realAddListener;
  _setTestTokenProvider(null); _setTestRegistrationStore(null);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const settle = (ms = 200) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
let signOut: () => Promise<void>;
/** Every account that was shown as signed in since the last start, with what the queue held at that moment. */
let shown: string[] = [];
let queueWhenShown: Promise<string | null>[] = [];
function Who() {
  const { userId, loading, signOut: leave } = useSession();
  signOut = leave;
  React.useEffect(() => { if (userId) { shown.push(userId); queueWhenShown.push(AsyncStorage.getItem(ARRIVALS)); } }, [userId]);
  return <Text>{loading ? 'loading' : userId ?? 'signed-out'}</Text>;
}

/** The app is ended without any notice, as by the phone or by a swipe. */
async function end() {
  await cleanup();
  await mockRun?.supabase.auth.stopAutoRefresh();
  mockRun = undefined;
  _resetRegisteredDevice();
}
async function start() {
  await end();
  shown = []; queueWhenShown = [];
  jest.isolateModules(() => {
    const { supabase, endRequestsOf } = jest.requireActual<typeof import('../../lib/supabase.ts')>('../../lib/supabase.ts');
    const { duringLogin } = jest.requireActual<typeof import('../../lib/signInPersistence.ts')>('../../lib/signInPersistence.ts');
    mockRun = { supabase, endRequestsOf, duringLogin };
  });
  await render(<SessionProvider><Who /></SessionProvider>);
  await settle();
}
async function signIn(id: string, remember: boolean) {
  const { access_token, refresh_token } = session(id);
  _setTestTokenProvider(async () => access_token);
  await act(async () => {
    const { error } = await mockRun!.duringLogin(remember, () => mockRun!.supabase.auth.setSession({ access_token, refresh_token }));
    expect(error).toBeNull();
  });
  await settle();
  expect(screen.getByText(id)).toBeTruthy();
}
const toFront = async () => { await act(async () => { for (const listener of [...listeners]) listener('active'); }); await settle(); };
const registration = () => JSON.parse(mockKeys.get(REGISTRATION_KEY) ?? 'null');
/** What this account leaves on the phone while it is used. */
async function use(id: string) {
  expect(await savePushToken('ExponentPushToken[phone]', { deviceId: null })).toBe(true);
  mockKeys.set(slot(id), 'pending');
  await AsyncStorage.setItem(ARRIVALS, '["stop-1"]');
}
const left = async (id: string) => [mockKeys.get(slot(id)) ?? null, await AsyncStorage.getItem(ARRIVALS)];

describe('a login that was not to be remembered', () => {
  beforeEach(async () => { await start(); await signIn('first', false); await use('first'); });

  it('has its push registration removed at the next start, once', async () => {
    expect(registration().current).toMatchObject({ deviceId: 'phone-row', owner: 'first' });
    await start();
    expect(screen.getByText('signed-out')).toBeTruthy();
    expect(removals).toEqual(['/api/devices/phone-row/unregister {"removalKey":"its-key"}']);
    expect(registration()).toBeNull();
    await start();
    await toFront();
    expect(removals).toHaveLength(1);
  });

  it('keeps the removal for later when there is no network at the next start', async () => {
    online = false;
    await start();
    expect(registration()).toMatchObject({ current: null, pending: [{ deviceId: 'phone-row', removalKey: 'its-key' }] });
  });

  it('leaves nothing on the phone after the next start', async () => {
    await start();
    expect(dropped()).toEqual(['first']);
    expect(await left('first')).toEqual([null, null]);
    await start();
    expect(dropped()).toEqual(['first']);
  });

  it('is cleared again at a later start until it worked', async () => {
    drop.mockResolvedValue(false);
    await start();
    drop.mockResolvedValue(true);
    await start();
    await start();
    expect(dropped()).toEqual(['first', 'first']);
  });

  it('is not taken for ended while the phone does not say what it keeps', async () => {
    mockPhone = 'locked';
    await start();
    expect(screen.getByText('signed-out')).toBeTruthy();
    mockPhone = 'open';
    expect([removals, dropped(), registration().current.deviceId]).toEqual([[], [], 'phone-row']);
    expect(await left('first')).toEqual(['pending', '["stop-1"]']);
    await toFront();
    expect([removals.length, dropped()]).toEqual([1, ['first']]);
    expect(await left('first')).toEqual([null, null]);
  });

  it('leaves no route check-in for whoever signs in next, also when the start could not tell', async () => {
    mockPhone = 'locked';
    await start();
    mockPhone = 'open';
    await signIn('second', false);
    expect(shown).toEqual(['second']);
    expect(await queueWhenShown[0]).toBeNull();
    expect(dropped()).toEqual(['first']);
    expect(mockKeys.has(slot('first'))).toBe(false);
  });

  it('keeps its own route check-ins when the same person signs in again there', async () => {
    mockPhone = 'locked';
    await start();
    mockPhone = 'open';
    await signIn('first', true);
    expect(await left('first')).toEqual(['pending', '["stop-1"]']);
    expect(dropped()).toEqual([]);
    expect(removals).toEqual([]);
  });
});

it('a check-in that arrives while nobody is signed in is not given to whoever signs in next', async () => {
  await start();
  await AsyncStorage.setItem(ARRIVALS, '["stop-9"]');
  await signIn('second', true);
  expect(await queueWhenShown[0]).toBeNull();
});

describe('a remembered login', () => {
  beforeEach(async () => { await start(); await signIn('first', true); await use('first'); });

  it('goes on after a start, with everything it has', async () => {
    await start();
    await toFront();
    expect(screen.getByText('first')).toBeTruthy();
    expect(await left('first')).toEqual(['pending', '["stop-1"]']);
    expect([removals, dropped(), registration().current.deviceId]).toEqual([[], [], 'phone-row']);
  });

  it('does not keep the app waiting for a renewal that is never answered, and comes back with the server', async () => {
    jest.setSystemTime(Date.now() + 2 * 3600_000); // it has run out meanwhile
    const reached = global.fetch;
    let captive = true;
    global.fetch = async (url, init) => {
      if (!String(url).includes('grant_type=refresh_token')) return reached(url, init);
      if (!captive) return answer(200, session('first'));
      return new Promise<Response>((_, end) => init?.signal?.addEventListener('abort', () => end(new Error('Aborted'))));
    };
    await start();
    expect(screen.getByText('loading')).toBeTruthy();
    await settle(45_000);
    expect(screen.getByText('signed-out')).toBeTruthy();
    expect(mockKeys.has(LOGIN)).toBe(true);
    captive = false;
    await settle(90_000);
    expect(screen.getByText('first')).toBeTruthy();
    expect(await left('first')).toEqual(['pending', '["stop-1"]']);
  });

  it('comes back when the phone can be read again', async () => {
    mockPhone = 'locked';
    await start();
    expect(screen.getByText('signed-out')).toBeTruthy();
    await toFront();
    expect(screen.getByText('signed-out')).toBeTruthy();
    mockPhone = 'open';
    await toFront();
    expect(screen.getByText('first')).toBeTruthy();
    expect(await left('first')).toEqual(['pending', '["stop-1"]']);
    expect([removals, dropped(), registration().current.deviceId]).toEqual([[], [], 'phone-row']);
  });

  it.each(['locked', 'keeps'] as const)('stays signed out although it could not be deleted (%s) and the server was not reached', async (how) => {
    online = false; mockPhone = how;
    await act(async () => { const done = signOut(); await jest.advanceTimersByTimeAsync(20_000); await done; });
    expect(mockKeys.has(LOGIN)).toBe(true);
    await start();
    expect(screen.getByText('signed-out')).toBeTruthy();
    mockPhone = 'open'; online = true;
    await toFront();
    expect(screen.getByText('signed-out')).toBeTruthy();
    expect(mockKeys.has(LOGIN)).toBe(false);
    await start();
    expect(screen.getByText('signed-out')).toBeTruthy();
    await signIn('second', true);
    await start();
    expect(screen.getByText('second')).toBeTruthy();
  });

  it('stays replaced by a login that is not to be remembered although it could not be deleted', async () => {
    mockPhone = 'locked';
    await start();
    await signIn('second', false);
    mockPhone = 'open';
    await start();
    await toFront();
    expect(screen.getByText('signed-out')).toBeTruthy();
    expect(mockKeys.has(LOGIN)).toBe(false);
  });
});

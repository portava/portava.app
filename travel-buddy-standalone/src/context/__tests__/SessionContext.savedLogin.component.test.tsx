/**
 * A login that the phone still keeps but cannot use, because the app started without network after
 * the access token had run out. The app shows the signed-out state. When that login is refused or
 * replaced later, while the app still runs, what belongs to it must go like after any other end.
 *
 * The installed auth SDK, the real auth service and key store run here against answers made in this
 * file. The correction reads where the SDK keeps a login, so only the real SDK can show that it works.
 */
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { SessionProvider, useSession } from '../SessionContext.tsx';
import { dropAlertsOfEndedLogin } from '../../lib/endedLoginAlerts.ts';

/** The real client of one run of the app: each case is its own start. */
let mockRun: undefined | (Pick<typeof import('../../lib/supabase.ts'), 'supabase'> & Pick<typeof import('../../lib/secureStore.ts'), 'SecureStoreAdapter'>);
// NOTE: intentionally exhaustive — hands out the real client that the case has started.
jest.mock('../../lib/supabase.ts', () => ({
  isSupabaseConfigured: true, supabase: new Proxy({}, { get: (_none, name) => mockRun && Reflect.get(mockRun.supabase, name) }),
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

// NOTE: intentionally exhaustive — only whether the alerts of the ended login are taken back matters here.
jest.mock('../../lib/endedLoginAlerts.ts', () => ({ dropAlertsOfEndedLogin: jest.fn(async () => undefined) }));
const dropped = () => jest.mocked(dropAlertsOfEndedLogin).mock.calls.map(([id]) => id);

const API = 'https://saved-login.invalid';
const LOGIN = 'sb-saved-login-auth-token';
const ARRIVALS = '@travel_buddy/pending_checkpoint_arrivals';
const slot = (id: string) => `safeReturn.start.${id}`;
const realFetch = global.fetch;
const realEnv = { url: process.env.EXPO_PUBLIC_SUPABASE_URL, key: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY };
let network: 'offline' | 'refused' | 'renewed' = 'offline';

const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const session = (id: string, seconds: number) => {
  const expires_at = Math.floor(Date.now() / 1000) + seconds;
  const access_token = [encode({ alg: 'HS256', typ: 'JWT' }), encode({ sub: id, session_id: `${id}-session`, exp: expires_at }), encode('fixture')].join('.');
  return { access_token, refresh_token: `${id}-refresh`, expires_at, expires_in: seconds, token_type: 'bearer', user: { id } };
};
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeAll(() => {
  process.env.EXPO_PUBLIC_SUPABASE_URL = API;
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'fixture-key';
  global.fetch = async (url) => {
    const path = String(url).slice(API.length);
    if (path.startsWith('/auth/v1/token')) {
      if (network === 'offline') throw new TypeError('Network request failed');
      return network === 'refused' ? answer(400, { error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }) : answer(200, session('first', 3600));
    }
    if (path.startsWith('/auth/v1/user')) return answer(200, { id: 'second' });
    return answer(200, []);
  };
});
afterAll(() => {
  global.fetch = realFetch;
  for (const [name, value] of [['EXPO_PUBLIC_SUPABASE_URL', realEnv.url], ['EXPO_PUBLIC_SUPABASE_ANON_KEY', realEnv.key]] as const) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

beforeEach(async () => {
  jest.useFakeTimers();
  jest.mocked(dropAlertsOfEndedLogin).mockClear();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  network = 'offline';
  await AsyncStorage.clear(); // each case is a phone of its own: who signed in here before is kept there too
  for (const id of ['first', 'second']) await SecureStore.setItemAsync(slot(id), 'pending');
  await AsyncStorage.setItem(ARRIVALS, '["stop-1"]');
});
afterEach(async () => {
  await cleanup();
  await mockRun!.supabase.auth.stopAutoRefresh();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/** The SDK repeats a failed refresh for a minute and looks again every half minute. */
const NEXT_REFRESH = 120;
const pass = (seconds: number) => act(async () => { await jest.advanceTimersByTimeAsync(seconds * 1000); });
const kept = async () => [await SecureStore.getItemAsync(slot('first')), await AsyncStorage.getItem(ARRIVALS)];

/** Starts the app with the ended access token of `first` and no network. */
async function startOffline() {
  await new Promise<void>((resolve, reject) => jest.isolateModules(() => {
    const { SecureStoreAdapter } = jest.requireActual<typeof import('../../lib/secureStore.ts')>('../../lib/secureStore.ts');
    // The client reads its login as soon as it is made.
    SecureStoreAdapter.setItem(LOGIN, JSON.stringify(session('first', -60))).then(resolve, reject);
    mockRun = { supabase: jest.requireActual<typeof import('../../lib/supabase.ts')>('../../lib/supabase.ts').supabase, SecureStoreAdapter };
  }));
  const Who = () => { const { userId, loading } = useSession(); return <Text>{loading ? 'loading' : userId ?? 'signed-out'}</Text>; };
  await render(<SessionProvider><Who /></SessionProvider>);
  // The SDK tries for almost half a minute before it gives up.
  await pass(35);
  expect(screen.getByText('signed-out')).toBeTruthy();
  expect(await mockRun!.SecureStoreAdapter.getItem(LOGIN)).toContain('"first"');
  expect(await kept()).toEqual(['pending', '["stop-1"]']);
}

it('is cleared when it is refused later while the app runs', async () => {
  await startOffline();
  network = 'refused';
  await pass(NEXT_REFRESH);
  expect(await kept()).toEqual([null, null]);
  expect(dropped()).toEqual(['first']);
  expect(await SecureStore.getItemAsync(slot('second'))).toBe('pending');
});

it('is cleared when another account signs in instead', async () => {
  await startOffline();
  const next = session('second', 3600);
  await act(async () => { await mockRun!.supabase.auth.setSession({ access_token: next.access_token, refresh_token: next.refresh_token }); });
  await pass(1);
  expect(screen.getByText('second')).toBeTruthy();
  expect(await kept()).toEqual([null, null]);
  expect(dropped()).toEqual(['first']);
  expect(await SecureStore.getItemAsync(slot('second'))).toBe('pending');
});

it('is kept when it can be renewed after all', async () => {
  await startOffline();
  network = 'renewed';
  await pass(NEXT_REFRESH);
  expect(screen.getByText('first')).toBeTruthy();
  expect(await kept()).toEqual(['pending', '["stop-1"]']);
  expect(dropped()).toEqual([]); // "head back" still rings for somebody who only had no network
});

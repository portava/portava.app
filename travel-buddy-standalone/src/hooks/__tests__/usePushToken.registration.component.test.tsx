/**
 * usePushToken, mounted (review of r8: N44, N46).
 *
 * The hook is rendered with the real pushTokenService. What it keeps goes through the real secure-store wrapper
 * (lib/secureStore.ts) under the service's own name, REGISTRATION_KEY, into a stand-in for expo-secure-store that
 * refuses a name the native module refuses (anything outside letters, digits, '.', '-', '_'). So a registration kept
 * under such a name is kept nowhere here either, as on a phone.
 *
 * Limit: jest here cannot run the service's two dynamic imports, so the wrapper is handed to the service through its
 * store seam and the token through its token seam. The name and the wrapper are the real ones; the one line that
 * joins them inside the service (registrationStore) is not run by this test.
 */
import { AppState, type AppStateStatus } from 'react-native';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react-native';
import { usePushToken } from '../usePushToken.ts';
import { REGISTRATION_KEY, _resetRegisteredDevice, _setTestRegistrationStore, _setTestTokenProvider, unregisterPushDeviceOnSignOut, finishPendingPushRemoval, requestPushRegistration } from '../../services/pushTokenService.ts';
import { getSecure, setSecure, deleteSecure } from '../../lib/secureStore.ts';

// NOTE: intentionally exhaustive — the native rule for names is the point of this stand-in.
jest.mock('expo-secure-store', () => {
  const kept = new Map<string, string>();
  const check = (key: string) => { if (!/^[A-Za-z0-9._-]+$/.test(key)) throw new Error('Invalid key provided to SecureStore. Keys must not be empty and contain only alphanumeric characters, ".", "-", and "_".'); };
  return {
    _kept: kept,
    getItemAsync: async (key: string) => { check(key); return kept.get(key) ?? null; },
    setItemAsync: async (key: string, value: string) => { check(key); kept.set(key, value); },
    deleteItemAsync: async (key: string) => { check(key); kept.delete(key); },
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WhenUnlockedThisDeviceOnly',
  };
});
// NOTE: intentionally exhaustive — no SDK context bootstrap; the test moves the session itself.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => mockSession }));
// NOTE: intentionally exhaustive — no native notification module.
jest.mock('../../lib/safeNotifications.ts', () => ({
  getPermissionsAsync: async () => ({ granted: true }),
  requestPermissionsAsync: async () => ({ granted: true }),
  getExpoPushTokenAsync: async () => ({ data: 'ExponentPushToken[phone]' }),
  iosTimeSensitiveAvailable: () => false,
}));
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const jwt = (sub: string) => `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`;
let mockToken = jwt(A);
let mockSession = { isAuthed: true, loading: false, sessionRevision: 1 };
const secure = (require('expo-secure-store') as { _kept: Map<string, string> })._kept;
const listeners = new Set<(state: AppStateStatus) => void>();
const original = global.fetch;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
let registrations: Array<{ auth: string | null }>;
let registrationAnswers: number[];
let removalsByKey: string[];

beforeEach(() => {
  secure.clear(); listeners.clear(); _resetRegisteredDevice();
  _setTestRegistrationStore({ get: () => getSecure(REGISTRATION_KEY), set: (v) => setSecure(REGISTRATION_KEY, v), clear: () => deleteSecure(REGISTRATION_KEY) });
  _setTestTokenProvider(async () => mockToken);
  mockToken = jwt(A); mockSession = { isAuthed: true, loading: false, sessionRevision: 1 };
  registrations = []; registrationAnswers = []; removalsByKey = [];
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api';
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, fn: (s: AppStateStatus) => void) => { listeners.add(fn); return { remove: () => listeners.delete(fn) }; }) as never);
  global.fetch = (async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers as HeadersInit);
    if (String(url).endsWith('/api/me/devices') && init?.method === 'POST') {
      registrations.push({ auth: headers.get('authorization') });
      const status = registrationAnswers.shift() ?? 201;
      return { ok: status === 201, status, json: async () => (status === 201 ? { ok: true, deviceId: 'row-1', removalKey: `key-${registrations.length}` } : { error: 'db_error' }) };
    }
    if (/\/api\/devices\/[^/]+\/unregister$/.test(String(url))) { removalsByKey.push(String(url)); return { ok: true, status: 200, json: async () => ({ ok: true }) }; }
    return { ok: true, status: 200, json: async () => ({}) };
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); _setTestRegistrationStore(null); _setTestTokenProvider(null); jest.restoreAllMocks(); global.fetch = original; process.env.EXPO_PUBLIC_API_BASE_URL = base; });

const toFront = () => act(async () => { for (const fn of [...listeners]) fn('active'); });
const keptNow = () => { const raw = secure.get(REGISTRATION_KEY); return raw ? JSON.parse(raw) : null; };

it('N44: the wrapper refuses the name the first version used, and the registration is kept under the current name', async () => {
  await expect(setSecure('portava:push_registration_v1', 'x')).rejects.toThrow(/Invalid key/);
  await renderHook(() => usePushToken());
  await waitFor(() => expect(keptNow()).toEqual({ current: { deviceId: 'row-1', removalKey: 'key-1', owner: A }, pending: [] }));
});

it('N46, the reproduction: the registration after signing in fails, and it is made again when the app comes back to the front', async () => {
  registrationAnswers = [500];
  await renderHook(() => usePushToken());
  await waitFor(() => expect(registrations.length).toBe(1));
  expect(keptNow()).toBeNull();
  await toFront();
  await waitFor(() => expect(registrations.length).toBe(2));
  await waitFor(() => expect(keptNow()?.current?.deviceId).toBe('row-1'));
  // Confirmed: coming to the front again asks nothing more.
  await toFront();
  await new Promise((r) => setTimeout(r, 20));
  expect(registrations.length).toBe(2);
});

it('N46: a session replaced while the person stays signed in registers again', async () => {
  const hook = await renderHook(() => usePushToken());
  await waitFor(() => expect(registrations.length).toBe(1));
  mockSession = { isAuthed: true, loading: false, sessionRevision: 2 };
  await hook.rerender({});
  await waitFor(() => expect(registrations.length).toBe(2));
});

it('a removal that failed at sign-out is finished by the mounted hook with the key, through the real store', async () => {
  const hook = await renderHook(() => usePushToken());
  await waitFor(() => expect(keptNow()?.current?.deviceId).toBe('row-1'));
  expect(await unregisterPushDeviceOnSignOut({ userId: A, unregister: async () => false })).toBe('failed');
  expect(keptNow()).toEqual({ current: null, pending: [{ deviceId: 'row-1', removalKey: 'key-1', owner: A }] });
  mockSession = { isAuthed: false, loading: false, sessionRevision: 2 };
  await hook.rerender({});
  await waitFor(() => expect(removalsByKey).toEqual(['http://api/api/devices/row-1/unregister']));
  await waitFor(() => expect(keptNow()).toBeNull());
  expect(await finishPendingPushRemoval()).toBe('none');
});

// Review N61: a sign-out removed the registration (or failed to and left it pending) and then did not sign out.
for (const removal of ['the DELETE succeeded', 'the DELETE failed'] as const) {
  it(`N61, the reproduction: a sign-out fails after its removal step (${removal}); the mounted hook registers again and nothing is left to remove`, async () => {
    await renderHook(() => usePushToken());
    await waitFor(() => expect(keptNow()?.current?.deviceId).toBe('row-1'));
    // No userId is passed, as on the account-access and password-recovery paths (review N63): the account is read from the token.
    expect(await unregisterPushDeviceOnSignOut({ unregister: async () => removal === 'the DELETE succeeded' })).toBe(removal === 'the DELETE succeeded' ? 'removed' : 'failed');
    expect(keptNow()?.current ?? null).toBeNull();
    expect(registrations.length).toBe(1);
    // The auth server refused: the session stays, and the screen says so.
    await act(async () => { requestPushRegistration(); });
    await waitFor(() => expect(registrations.length).toBe(2));
    await waitFor(() => expect(keptNow()).toEqual({ current: { deviceId: 'row-1', removalKey: 'key-2', owner: A }, pending: [] }));
    // Coming back to the front removes nothing: the row registered again is not pending.
    await toFront();
    await new Promise((r) => setTimeout(r, 20));
    expect(removalsByKey).toEqual([]);
  });
}


/**
 * SecureStoreAdapter — behaviour when the native keychain FAILS.
 *
 * THE DEFECT THIS IS WRITTEN AGAINST (2026-08-29)
 * ----------------------------------------------
 * The adapter handled exactly one failure mode — the native module being
 * absent (`if (!store) return webGet(key)`) — and assumed that if
 * `require('expo-secure-store')` resolved, the calls themselves succeeded.
 *
 * They do not. On the iOS Simulator the app was built ad-hoc with an EMPTY
 * entitlements blob (`codesign -d --entitlements` returns nothing,
 * `TeamIdentifier=not set`), so it has no keychain access group and every call
 * fails with errSecMissingEntitlement (-34018). The rejection went straight
 * into Supabase's GoTrue client:
 *
 *   _recoverAndRefresh    -> getItem -> Uncaught (in promise) at launch
 *   _autoRefreshTokenTick -> getItem -> the same error every ~30s, forever
 *
 * The signing problem is a build fix. This suite is about the code path, which
 * is reachable on a correctly signed production build too: keychain reads fail
 * with errSecInteractionNotAllowed (-25308) while the device is locked, and the
 * refresh timer runs while the phone is in a pocket. An adapter invoked from a
 * timer must never throw.
 *
 * Every assertion here checks resulting STATE — the health record — rather than
 * "the call returned". A call that resolves is not evidence the keychain write
 * happened; that confusion is what let this ship.
 */

import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// NOTE: exhaustive by design. expo-secure-store is a native module with no JS
// implementation to requireActual — there is nothing real to spread. The
// factory below is the complete surface secureStore.ts touches.
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'whenUnlockedThisDeviceOnly',
  getItemAsync: (...a: Parameters<typeof mockNative.getItemAsync>) => mockNative.getItemAsync(...a),
  setItemAsync: (...a: Parameters<typeof mockNative.setItemAsync>) => mockNative.setItemAsync(...a),
  deleteItemAsync: (...a: Parameters<typeof mockNative.deleteItemAsync>) => mockNative.deleteItemAsync(...a),
}));

/** Mutable native backing so each test picks healthy or failing behaviour. */
const mockNative = {
  store: new Map<string, string>(),
  fail: null as string | null,
  getItemAsync: jest.fn(async (key: string): Promise<string | null> => {
    if (mockNative.fail) throw new Error(mockNative.fail);
    return mockNative.store.get(key) ?? null;
  }),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    if (mockNative.fail) throw new Error(mockNative.fail);
    mockNative.store.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    if (mockNative.fail) throw new Error(mockNative.fail);
    mockNative.store.delete(key);
  }),
};

/** The real -34018 message, as expo-secure-store surfaces it. */
const ENTITLEMENT_ERROR =
  "Calling the 'getValueWithKeyAsync' function has failed\n" +
  '→ Caused by: A required entitlement isn\'t present.';

import {
  SecureStoreAdapter,
  getSecureStorePersistenceHealth,
  _resetSecureStorePersistenceHealth,
  getSecure,
  setSecure,
  deleteSecure,
} from '../secureStore.ts';

const KEY = 'sb-ajrurzioarfkagpuxfnb-auth-token';
/** A message key's name on a phone. The bare constant ('portava:…') is refused there before the keychain is asked. */
const MESSAGE_KEY = 'telegraph.crypto.v2.user-1.portava_identity_private_key';
const SESSION = '{"access_token":"redacted","refresh_token":"redacted"}';

beforeAll(() => {
  // isNative() reads Platform.OS at call time; jest-expo may run this file
  // under a non-native project, so pin it.
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
});

beforeEach(() => {
  mockNative.store.clear();
  mockNative.fail = null;
  mockNative.getItemAsync.mockClear();
  mockNative.setItemAsync.mockClear();
  mockNative.deleteItemAsync.mockClear();
  _resetSecureStorePersistenceHealth();
  // Drop the in-process fallback copy between tests.
  void SecureStoreAdapter.removeItem(KEY);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('a healthy keychain is unchanged', () => {
  it('round-trips a session and reports NOT degraded', async () => {
    await SecureStoreAdapter.setItem(KEY, SESSION);
    expect(await SecureStoreAdapter.getItem(KEY)).toBe(SESSION);

    const health = getSecureStorePersistenceHealth();
    expect(health.degraded).toBe(false);
    expect(health.failures).toEqual({ getItem: 0, setItem: 0, removeItem: 0 });
    expect(health.lastError).toBeNull();
  });

  it('actually reaches the native module — the mock is wired', async () => {
    await SecureStoreAdapter.setItem(KEY, SESSION);
    expect(mockNative.setItemAsync).toHaveBeenCalled();
  });
});

describe('getItem when the keychain rejects', () => {
  it('RESOLVES instead of rejecting — this is the unhandled promise', async () => {
    mockNative.fail = ENTITLEMENT_ERROR;
    // The pre-fix behaviour was a rejection here, which LogBox reported as
    // "Uncaught (in promise, id: 0)".
    await expect(SecureStoreAdapter.getItem(KEY)).resolves.toBeNull();
  });

  it('look tells "nothing is saved" from "cannot be read now"', async () => {
    expect(await SecureStoreAdapter.look(KEY)).toEqual({ value: null, readable: true });
    mockNative.store.set(KEY, SESSION);
    mockNative.fail = ENTITLEMENT_ERROR;
    expect(await SecureStoreAdapter.look(KEY)).toEqual({ value: null, readable: false });
    mockNative.fail = null;
    expect(await SecureStoreAdapter.look(KEY)).toEqual({ value: SESSION, readable: true });
  });

  it('records the failure as state, not just console noise', async () => {
    mockNative.fail = ENTITLEMENT_ERROR;
    await SecureStoreAdapter.getItem(KEY);

    const health = getSecureStorePersistenceHealth();
    expect(health.degraded).toBe(true);
    expect(health.failures.getItem).toBe(1);
    expect(health.lastError).toContain('required entitlement');
  });

  it('survives a refresh timer hammering it — 40 ticks, no rejection', async () => {
    // _autoRefreshTokenTick fires roughly every 30s for the life of the app.
    mockNative.fail = ENTITLEMENT_ERROR;
    const results = await Promise.allSettled(
      Array.from({ length: 40 }, () => SecureStoreAdapter.getItem(KEY)),
    );
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(getSecureStorePersistenceHealth().failures.getItem).toBe(40);
  });

  it('raises console.error EXACTLY once, however many times it fails', async () => {
    // console.error opens the full-screen red LogBox in a dev build, and this
    // failure repeats on GoTrue's ~30s refresh timer. Reporting at error level
    // more than once covered the running app with a modal every ~25 minutes on a
    // build whose keychain cannot work at all. Announcing it once is the signal;
    // announcing it forever is what trains people to dismiss LogBox reflexively.
    mockNative.fail = ENTITLEMENT_ERROR;
    for (let i = 0; i < 200; i += 1) await SecureStoreAdapter.getItem(KEY);

    expect((console.error as jest.Mock).mock.calls.length).toBe(1);
  });

  it('still reports later milestones, at warn level', async () => {
    // The repeats must not vanish — they just must not be modal. Without this
    // assertion "log once" could silently become "log once and never again",
    // and a keychain that starts failing hours in would leave no trace.
    mockNative.fail = ENTITLEMENT_ERROR;
    for (let i = 0; i < 120; i += 1) await SecureStoreAdapter.getItem(KEY);

    const warns = (console.warn as jest.Mock).mock.calls.length;
    expect(warns).toBeGreaterThan(0);
    expect(warns).toBeLessThan(10); // 120 failures, not 120 lines
  });

  it('does not flood — 200 failures produce a handful of lines in total', async () => {
    mockNative.fail = ENTITLEMENT_ERROR;
    for (let i = 0; i < 200; i += 1) await SecureStoreAdapter.getItem(KEY);
    const total =
      (console.error as jest.Mock).mock.calls.length +
      (console.warn as jest.Mock).mock.calls.length;
    // Unthrottled this would be ~2,880 identical lines a day.
    expect(total).toBeLessThan(8);
  });
});

describe('setItem when the keychain rejects', () => {
  it('resolves, but must NOT report the write as persisted', async () => {
    mockNative.fail = ENTITLEMENT_ERROR;
    await expect(SecureStoreAdapter.setItem(KEY, SESSION)).resolves.toBeUndefined();

    // The whole point: resolving is not evidence the side effect happened.
    expect(mockNative.store.has(KEY)).toBe(false);
    const health = getSecureStorePersistenceHealth();
    expect(health.degraded).toBe(true);
    expect(health.failures.setItem).toBe(1);
  });

  it('keeps the session readable within the SAME launch', async () => {
    // Otherwise GoTrue reads back null moments after a successful sign-in and
    // behaves as though the user were signed out mid-session.
    mockNative.fail = ENTITLEMENT_ERROR;
    await SecureStoreAdapter.setItem(KEY, SESSION);
    expect(await SecureStoreAdapter.getItem(KEY)).toBe(SESSION);
  });

  it('the in-process copy is explicitly NOT persistence', async () => {
    mockNative.fail = ENTITLEMENT_ERROR;
    await SecureStoreAdapter.setItem(KEY, SESSION);
    // Nothing reached the keychain, so a relaunch has nothing to recover.
    expect(mockNative.store.size).toBe(0);
    expect(getSecureStorePersistenceHealth().degraded).toBe(true);
  });
});

describe('removeItem when the keychain rejects', () => {
  it('still clears the in-process copy — sign-out must not leave a session', async () => {
    // Security-relevant: a failed delete that also skipped the local clear
    // would leave a readable session behind after the user signed out.
    await SecureStoreAdapter.setItem(KEY, SESSION);
    mockNative.fail = ENTITLEMENT_ERROR;

    await expect(SecureStoreAdapter.removeItem(KEY)).resolves.toBeUndefined();
    expect(await SecureStoreAdapter.getItem(KEY)).toBeNull();
  });

  it('records the failed erase', async () => {
    mockNative.fail = ENTITLEMENT_ERROR;
    await SecureStoreAdapter.removeItem(KEY);
    expect(getSecureStorePersistenceHealth().failures.removeItem).toBe(1);
  });
});

describe('a signed-out session that the keychain kept', () => {
  /** The app after a start: only the keychain and the app's storage survive it. */
  const restarted = () => {
    let adapter = SecureStoreAdapter;
    const storage = AsyncStorage;
    jest.isolateModules(() => {
      jest.doMock('@react-native-async-storage/async-storage', () => storage);
      adapter = (require('../secureStore.ts') as typeof import('../secureStore.ts')).SecureStoreAdapter;
    });
    return adapter;
  };
  const silentlyKept = () => { mockNative.deleteItemAsync.mockImplementationOnce(async () => {}); };
  const refused = () => { mockNative.fail = ENTITLEMENT_ERROR; };

  it.each([['refuses to delete it', refused], ['keeps it without saying so', silentlyKept]])('is not read again after a start when the keychain %s', async (_how, fault) => {
    await SecureStoreAdapter.setItem(KEY, SESSION);
    fault();
    await SecureStoreAdapter.removeItem(KEY);
    expect(mockNative.store.get(KEY)).toBe(SESSION);
    expect(getSecureStorePersistenceHealth().failures.removeItem).toBe(1);

    mockNative.fail = null;
    const next = restarted();
    expect(await next.getItem(KEY)).toBeNull();
    expect(mockNative.store.has(KEY)).toBe(false); // the deletion was tried again
  });

  it('does not end a newer session', async () => {
    await SecureStoreAdapter.setItem(KEY, SESSION);
    mockNative.fail = ENTITLEMENT_ERROR;
    await SecureStoreAdapter.removeItem(KEY);
    await SecureStoreAdapter.setItem(KEY, 'newer'); // not taken by the keychain either
    expect(await SecureStoreAdapter.getItem(KEY)).toBe('newer');
    mockNative.fail = null;
    await SecureStoreAdapter.setItem(KEY, 'newer');
    expect(await restarted().getItem(KEY)).toBe('newer');
  });

  const NEWER = '{"access_token":"another","refresh_token":"another"}';
  /** The app's storage does not take the note away: the call fails, or the app is ended before it is through. */
  const noteStays = (times = 1) => { for (let i = 0; i < times; i += 1) jest.spyOn(AsyncStorage, 'removeItem').mockRejectedValueOnce(new Error('storage unavailable')); };

  it('does not end the next session when the note about the old one could not be taken away', async () => {
    await SecureStoreAdapter.setItem(KEY, SESSION);
    noteStays();
    await SecureStoreAdapter.removeItem(KEY);
    noteStays();
    await SecureStoreAdapter.setItem(KEY, NEWER);
    const next = restarted();
    expect(await next.look(KEY)).toEqual({ value: NEWER, readable: true });
    expect(await restarted().getItem(KEY)).toBe(NEWER);
  });

  it('does not end a session that was saved over the old one just before the app was ended', async () => {
    await SecureStoreAdapter.setItem(KEY, SESSION);
    silentlyKept();
    await SecureStoreAdapter.removeItem(KEY);
    noteStays();
    await SecureStoreAdapter.setItem(KEY, NEWER);
    expect(await restarted().getItem(KEY)).toBe(NEWER);
  });

  it('does not end the next session when the phone could not say what it kept at the sign-out', async () => {
    mockNative.store.set(KEY, SESSION);
    const locked = restarted();
    refused();
    await locked.removeItem(KEY);
    mockNative.fail = null;
    noteStays();
    await locked.setItem(KEY, NEWER);
    expect(await locked.getItem(KEY)).toBe(NEWER); // and takes the note away
    expect(await restarted().getItem(KEY)).toBe(NEWER);
  });

  it('still ends the old one after a start when the phone could not say what it kept', async () => {
    mockNative.store.set(KEY, SESSION);
    const locked = restarted();
    refused();
    await locked.removeItem(KEY);
    expect(await locked.look(KEY)).toEqual({ value: null, readable: true });
    mockNative.fail = null;
    expect(await restarted().look(KEY)).toEqual({ value: null, readable: true });
    expect(mockNative.store.has(KEY)).toBe(false);
  });

  it('does not say after a start that nothing is saved while the phone is locked: it may be a newer session', async () => {
    await SecureStoreAdapter.setItem(KEY, SESSION);
    refused();
    await SecureStoreAdapter.removeItem(KEY);
    expect(await SecureStoreAdapter.look(KEY)).toEqual({ value: null, readable: true }); // here it is known
    expect(await restarted().look(KEY)).toEqual({ value: null, readable: false });
  });

  it('the note holds nothing of the session', async () => {
    await SecureStoreAdapter.setItem(KEY, SESSION);
    refused();
    await SecureStoreAdapter.removeItem(KEY);
    const noted = await AsyncStorage.getItem(`@travel_buddy/ended_login:${KEY}`);
    expect(noted).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a newer session that only this run holds is saved as soon as the keychain works again', async () => {
    await SecureStoreAdapter.setItem(KEY, SESSION);
    refused();
    await SecureStoreAdapter.removeItem(KEY);
    await SecureStoreAdapter.setItem(KEY, NEWER);
    expect(await SecureStoreAdapter.getItem(KEY)).toBe(NEWER);
    mockNative.fail = null;
    expect(await SecureStoreAdapter.getItem(KEY)).toBe(NEWER);
    expect(mockNative.store.get(KEY)).toBe(NEWER);
    expect(await SecureStoreAdapter.look(KEY)).toEqual({ value: NEWER, readable: true });
    expect(await restarted().getItem(KEY)).toBe(NEWER);
  });

  it('a refreshed session that the keychain did not take is not replaced by the older one it kept', async () => {
    await SecureStoreAdapter.setItem(KEY, SESSION);
    refused();
    await SecureStoreAdapter.setItem(KEY, NEWER);
    mockNative.fail = null;
    expect(await SecureStoreAdapter.getItem(KEY)).toBe(NEWER);
    expect(mockNative.store.get(KEY)).toBe(NEWER);
  });

  it('what this run held is forgotten once a later session is saved', async () => {
    refused();
    await SecureStoreAdapter.setItem(KEY, SESSION);
    mockNative.fail = null;
    await SecureStoreAdapter.setItem(KEY, NEWER);
    refused();
    expect(await SecureStoreAdapter.look(KEY)).toEqual({ value: null, readable: false });
    mockNative.fail = null;
    expect(await SecureStoreAdapter.getItem(KEY)).toBe(NEWER);
  });

  it('a note that cannot be read signs nobody out', async () => {
    mockNative.store.set(KEY, SESSION);
    const next = restarted();
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValue(new Error('storage unavailable'));
    expect(await next.getItem(KEY)).toBe(SESSION);
    expect(mockNative.store.get(KEY)).toBe(SESSION);
  });
});

describe('the E2EE key path is deliberately NOT softened', () => {
  it('getSecure still PROPAGATES a keychain failure', async () => {
    // Swallowing here would mean private key material silently absent, and the
    // caller deciding it must generate a new identity — orphaning every thread.
    mockNative.fail = ENTITLEMENT_ERROR;
    await expect(getSecure(MESSAGE_KEY)).rejects.toThrow(/entitlement/);
  });

  it('setSecure still PROPAGATES', async () => {
    mockNative.fail = ENTITLEMENT_ERROR;
    await expect(setSecure(MESSAGE_KEY, 'k')).rejects.toThrow(/entitlement/);
  });

  it('deleteSecure still PROPAGATES', async () => {
    mockNative.fail = ENTITLEMENT_ERROR;
    await expect(deleteSecure(MESSAGE_KEY)).rejects.toThrow(/entitlement/);
  });

  it('a key-path failure does not pollute the session health record', async () => {
    mockNative.fail = ENTITLEMENT_ERROR;
    await getSecure(MESSAGE_KEY).catch(() => {});
    expect(getSecureStorePersistenceHealth().degraded).toBe(false);
  });
});

describe('the launch sequence that produced the red screen', () => {
  it('_recoverAndRefresh then repeated ticks yield zero rejections', async () => {
    mockNative.fail = ENTITLEMENT_ERROR;
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);

    // What GoTrue actually does at launch, then on its timer.
    await SecureStoreAdapter.getItem(KEY);
    await SecureStoreAdapter.setItem(KEY, SESSION);
    for (let i = 0; i < 6; i += 1) await SecureStoreAdapter.getItem(KEY);
    await new Promise((r) => setImmediate(r));

    process.off('unhandledRejection', onUnhandled);
    expect(unhandled).toEqual([]);
  });
});

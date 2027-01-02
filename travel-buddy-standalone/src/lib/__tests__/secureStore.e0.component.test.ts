/**
 * E-0 validation: SecureStore wrapper round-trip tests.
 *
 * Validates that getSecure/setSecure/deleteSecure work correctly and that the
 * SecureStoreAdapter matches the Supabase storage interface.
 *
 * WHY THIS FILE WAS REPAIRED (2026-08-29)
 * ---------------------------------------
 * This suite had never executed. It was listed in KNOWN_BROKEN in
 * scripts/run-node-tests.mjs (so the node:test runner skipped it) and was named
 * `secureStore.e0.test.ts`, which does not match the only jest entry point,
 * `pnpm test:component` -> jest --testPathPattern='\.component\.test\.'. It ran
 * in NEITHER runner while being reported complete in
 * docs/security/e2ee-completion-report.md.
 *
 * It runs on the shared stand-in, __mocks__/expo-secure-store.ts, because that
 * one refuses the names a phone refuses. A stand-in of its own that takes every
 * name would let this file pass for names under which a phone keeps nothing.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { cryptoStorageKey } from '../e2ee/nativeSessionStore.ts';

jest.mock('expo-secure-store');
const { _reset: resetSecureStore } = SecureStore as unknown as { _reset(): void };

import {
  getSecure,
  setSecure,
  deleteSecure,
  SecureStoreAdapter,
  SECURE_KEYS,
  isNative,
} from '../secureStore.ts';

beforeAll(() => {
  // isNative() reads Platform.OS at call time. jest-expo happens to default it
  // to 'ios', but pinning it makes the wrapper tests deterministic rather than
  // dependent on which jest-expo project picks the file up.
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
});

beforeEach(() => {
  resetSecureStore();
});

describe('SecureStore wrapper', () => {
  it('returns null for a key that has not been set', async () => {
    expect(await getSecure('nonexistent')).toBeNull();
  });

  it('round-trips a string value', async () => {
    await setSecure('test_key', 'hello');
    expect(await getSecure('test_key')).toBe('hello');
  });

  it('overwrites an existing value', async () => {
    await setSecure('test_key', 'first');
    await setSecure('test_key', 'second');
    expect(await getSecure('test_key')).toBe('second');
  });

  it('deleteSecure removes the value', async () => {
    await setSecure('test_key', 'to_delete');
    await deleteSecure('test_key');
    expect(await getSecure('test_key')).toBeNull();
  });

  it('stores values independently under different keys', async () => {
    await setSecure(SECURE_KEYS.E0_MIGRATION_DONE, 'true');
    await setSecure(SECURE_KEYS.SENSING_DEVICE_SECRET, 'secret-value');
    expect(await getSecure(SECURE_KEYS.E0_MIGRATION_DONE)).toBe('true');
    expect(await getSecure(SECURE_KEYS.SENSING_DEVICE_SECRET)).toBe('secret-value');
  });

  it('actually reaches the keychain — the mock is wired, not silently bypassed', async () => {
    // Without this, every assertion above would still pass against a wrapper
    // that quietly no-ops (which is exactly what it does when isNative() is
    // false), and the suite would prove nothing. That failure mode is why this
    // file was worth repairing rather than deleting.
    await setSecure('test_key', 'written-through');
    expect(await SecureStore.getItemAsync('test_key')).toBe('written-through');
  });

  it('passes on the refusal of a name with ":", for reading, writing and deleting', async () => {
    await expect(getSecure('portava:name')).rejects.toThrow('Invalid key provided to SecureStore.');
    await expect(setSecure('portava:name', 'x')).rejects.toThrow('Invalid key provided to SecureStore.');
    await expect(deleteSecure('portava:name')).rejects.toThrow('Invalid key provided to SecureStore.');
  });
});

describe('SECURE_KEYS on a phone', () => {
  type Constant = keyof typeof SECURE_KEYS;
  const shipped = ['src', 'app'].map((folder) => join(__dirname, '../../..', folder))
    .flatMap((folder) => readdirSync(folder, { recursive: true, encoding: 'utf8' }).map((file) => join(folder, file)))
    .filter((file) => /\.tsx?$/.test(file) && !/__tests__|__mocks__|\.test\./.test(file));
  // Every constant that some screen or service hands to the store as it stands. (it.each fails if this finds none.)
  const asTheyStand = new Set<Constant>();
  for (const file of shipped) for (const m of readFileSync(file, 'utf8').matchAll(/\b(?:get|set|delete)Secure\(\s*SECURE_KEYS\.(\w+)/g)) asTheyStand.add(m[1] as Constant);

  it.each([...asTheyStand])('%s, handed to the store as it stands, is a name the store accepts', async (constant) => {
    await setSecure(SECURE_KEYS[constant], 'kept');
    expect(await getSecure(SECURE_KEYS[constant])).toBe('kept');
  });

  // People's message keys are on their phones under exactly these names. Whoever changes a constant or cryptoStorageKey()
  // so that another name comes out takes those keys away, and with them the messages they open.
  it.each<[Constant, string]>([
    ['IDENTITY_PRIVATE_KEY', 'portava_identity_private_key'], ['IDENTITY_PUBLIC_KEY', 'portava_identity_public_key'],
    ['DEVICE_ED25519_PRIVATE_KEY', 'portava_device_ed25519_private_key'], ['DEVICE_ED25519_PUBLIC_KEY', 'portava_device_ed25519_public_key'],
    ['DEVICE_X25519_PRIVATE_KEY', 'portava_device_x25519_private_key'], ['DEVICE_X25519_PUBLIC_KEY', 'portava_device_x25519_public_key'],
    ['REGISTERED_DEVICE_ID', 'portava_registered_device_id'], ['MLS_PENDING_KEY_PACKAGE', 'portava_mls_group_pending_keypackage'],
  ])('%s keeps its place in the name of a message key', async (constant, part) => {
    const name = cryptoStorageKey({ ownerId: 'user-1', sessionId: 's', isCurrent: () => true, invalidate: () => {} }, SECURE_KEYS[constant]);
    expect(name).toBe(`telegraph.crypto.v2.user-1.${part}`);
    await setSecure(name, 'kept');
    expect(await getSecure(name)).toBe('kept');
  });
});

describe('SecureStoreAdapter (Supabase storage interface)', () => {
  it('getItem returns null for unknown key', async () => {
    expect(await SecureStoreAdapter.getItem('unknown')).toBeNull();
  });

  it('setItem then getItem round-trips', async () => {
    await SecureStoreAdapter.setItem('sb-proj-auth-token', '{"access_token":"abc"}');
    expect(await SecureStoreAdapter.getItem('sb-proj-auth-token')).toBe('{"access_token":"abc"}');
  });

  it('removeItem clears the value', async () => {
    await SecureStoreAdapter.setItem('key', 'value');
    await SecureStoreAdapter.removeItem('key');
    expect(await SecureStoreAdapter.getItem('key')).toBeNull();
  });
});

describe('isNative()', () => {
  // The original single assertion set Platform.OS to 'ios' and then checked for
  // 'ios', which cannot fail. Checking every branch is what actually pins the
  // predicate — a wrong one silently turns the whole module into a no-op.
  it.each([
    ['ios', true],
    ['android', true],
    ['web', false],
    ['windows', false],
  ])('Platform.OS=%s -> %s', (os, expected) => {
    Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
    expect(isNative()).toBe(expected);
  });

  afterAll(() => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
  });
});

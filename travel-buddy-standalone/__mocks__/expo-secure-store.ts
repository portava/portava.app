/**
 * Jest mock for expo-secure-store.
 *
 * Uses an in-memory Map to simulate Keychain/Keystore storage.
 * Exposes _reset() for beforeEach cleanup in tests.
 * Refuses the names the real library refuses, in its words: a name with ":" keeps nothing on a phone.
 */

const _store = new Map<string, string>();
let _oldNames = false;

function ensureValidKey(key: string): void {
  if (_oldNames) return;
  if (typeof key !== 'string' || !/^[\w.-]+$/.test(key)) {
    throw new Error('Invalid key provided to SecureStore. Keys must not be empty and contain only alphanumeric characters, ".", "-", and "_".');
  }
}

export function _reset(): void {
  _store.clear();
  _oldNames = false;
}

/** Until the next _reset(): a store that answers under names with ":" too, for tests of code that takes over what an
 * older store may hold. No phone has such a store. */
export function _acceptOldNames(): void {
  _oldNames = true;
}

export async function getItemAsync(key: string): Promise<string | null> {
  ensureValidKey(key);
  return _store.get(key) ?? null;
}

export async function setItemAsync(key: string, value: string): Promise<void> {
  ensureValidKey(key);
  _store.set(key, value);
}

export async function deleteItemAsync(key: string): Promise<void> {
  ensureValidKey(key);
  _store.delete(key);
}

// Accessibility constants (values match real expo-secure-store)
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 'WhenUnlockedThisDeviceOnly';
export const WHEN_UNLOCKED = 'WhenUnlocked';
export const AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY = 'AfterFirstUnlockThisDeviceOnly';
export const AFTER_FIRST_UNLOCK = 'AfterFirstUnlock';
export const ALWAYS_THIS_DEVICE_ONLY = 'AlwaysThisDeviceOnly';
export const ALWAYS = 'Always';
export const WHEN_PASSCODE_SET_THIS_DEVICE_ONLY = 'WhenPasscodeSetThisDeviceOnly';

import { uuid } from 'expo-modules-core'; import { SECURE_KEYS, getSecure, setSecure } from '../../lib/secureStore.ts';
import { deviceSecretFromBytes, sha256Bytes } from '../../lib/sensing/commitment.ts';
let memorySecret: string | null = null;
let operations: Promise<unknown> = Promise.resolve();
function serial<T>(operation: () => Promise<T>): Promise<T> {
  const result = operations.then(operation, operation);
  operations = result.catch(() => undefined); return result;
}
const valid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
async function readExisting(): Promise<string | null> {
  if (memorySecret) return memorySecret;
  const stored = await getSecure(SECURE_KEYS.SENSING_DEVICE_SECRET);
  if (!valid(stored)) return null;
  memorySecret = stored; return stored;
}
// Expo's own uuid is native and strong on both phones: iOS takes it from arc4random, Android from SecureRandom, 122 random bits each, so three hashed fill the 256 of a secret. Never crypto.randomUUID: on a phone that is LiveKit's stand-in, made from Math.random.
function newSecret(): string | null {
  try { return deviceSecretFromBytes(sha256Bytes(new TextEncoder().encode(uuid.v4() + uuid.v4() + uuid.v4()))); }
  catch { return null; } // no native source in this build: no secret, so nothing is sent
}
async function persist(secret: string): Promise<boolean> {
  await setSecure(SECURE_KEYS.SENSING_DEVICE_SECRET, secret);
  // SecureStore can be unavailable/no-op on unsupported builds. Never upload
  // contributions whose erasure proof cannot survive this process.
  if (await getSecure(SECURE_KEYS.SENSING_DEVICE_SECRET) !== secret) return false;
  memorySecret = secret; return true;
}
export function readExistingSensingDeviceSecret(): Promise<string | null> { return serial(readExisting); }
export function sensingDeviceSecret(): Promise<string | null> {
  return serial(async () => {
    const existing = await readExisting(); if (existing) return existing;
    const next = newSecret(); return next && await persist(next) ? next : null;
  });
}
export function rotateSensingDeviceSecret(): Promise<boolean> {
  return serial(async () => { const next = newSecret(); return next ? persist(next) : false; });
}
export function _resetSensingDeviceSecret(): void { memorySecret = null; }

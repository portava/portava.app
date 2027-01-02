// The device secret as a phone keeps it: the real secureStore.ts over a store that refuses the names a phone refuses, and
// a globalThis.crypto like the phone's. It has no getRandomValues; its one function, randomUUID, is LiveKit's stand-in
// made from Math.random. Node has both functions, and strong ones, so without this no test sees what a phone does.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { deriveEpochSecret } from '../../../lib/sensing/commitment.ts';
import { SECURE_KEYS } from '../../../lib/secureStore.ts';
import { setDiscoveryViewerFromSession } from '../../discoveryViewerScope.ts';
import { eraseRecentSensingContributions, isSensingErasurePending } from '../sensingErasure.ts';
import { sensingDeviceSecret, readExistingSensingDeviceSecret, rotateSensingDeviceSecret, _resetSensingDeviceSecret } from '../sensingDeviceSecret.ts';

jest.mock('expo-secure-store');
const { _reset: resetSecureStore } = SecureStore as unknown as { _reset(): void };
const kept = () => SecureStore.getItemAsync(SECURE_KEYS.SENSING_DEVICE_SECRET);
const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
const nativeUuid = globalThis.expo.uuidv4;
const weakUuid = jest.fn(() => `weak-${Math.random()}`);
let weakRandom: jest.SpyInstance;
let write: jest.SpyInstance;
beforeEach(() => {
  resetSecureStore(); _resetSensingDeviceSecret(); weakUuid.mockClear();
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { randomUUID: weakUuid } });
  weakRandom = jest.spyOn(Math, 'random'); write = jest.spyOn(SecureStore, 'setItemAsync');
});
afterEach(() => { globalThis.expo.uuidv4 = nativeUuid; jest.restoreAllMocks(); if (cryptoDescriptor) Object.defineProperty(globalThis, 'crypto', cryptoDescriptor); });

it('concurrent first contributions share one durable secret', async () => {
  const values = await Promise.all([sensingDeviceSecret(), sensingDeviceSecret(), sensingDeviceSecret()]);
  expect(new Set(values).size).toBe(1); expect(values[0]).toMatch(/^[0-9a-f]{64}$/); expect(values[0]).toBe(await kept()); expect(write).toHaveBeenCalledTimes(1);
});
it('the secret is still there after a restart', async () => {
  const secret = await sensingDeviceSecret(); _resetSensingDeviceSecret();
  expect(secret).toMatch(/^[0-9a-f]{64}$/); expect(await readExistingSensingDeviceSecret()).toBe(secret);
});
it('is made from the native source only, never from Math.random or what stands in for crypto.randomUUID', async () => {
  const native = jest.fn(nativeUuid); globalThis.expo.uuidv4 = native;
  expect(await sensingDeviceSecret()).toMatch(/^[0-9a-f]{64}$/);
  expect(native).toHaveBeenCalledTimes(3); // 122 random bits each: fewer than three cannot fill the secret's 256
  expect(weakUuid).not.toHaveBeenCalled(); expect(weakRandom).not.toHaveBeenCalled();
});
it('makes no secret when the build has no native source', async () => {
  Object.assign(globalThis.expo, { uuidv4: undefined });
  expect(await sensingDeviceSecret()).toBeNull(); expect(await rotateSensingDeviceSecret()).toBe(false);
  expect(await kept()).toBeNull(); expect(weakUuid).not.toHaveBeenCalled(); expect(weakRandom).not.toHaveBeenCalled();
});
it('does not create proof material when merely checking for contributions', async () => { expect(await readExistingSensingDeviceSecret()).toBeNull(); expect(write).not.toHaveBeenCalled(); });
it('refuses contributions when storage silently drops the secret', async () => { write.mockImplementation(async () => {}); expect(await sensingDeviceSecret()).toBeNull(); });
it('rotation changes and persists the commitment root', async () => {
  const previous = await sensingDeviceSecret(); expect(await rotateSensingDeviceSecret()).toBe(true); const next = await sensingDeviceSecret(); expect(next).not.toBe(previous); expect(next).toBe(await kept());
});

it('gives out no secret on the web, which keeps none', async () => {
  const os = Platform.OS; Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  try { expect(await sensingDeviceSecret()).toBeNull(); expect(await rotateSensingDeviceSecret()).toBe(false); expect(await readExistingSensingDeviceSecret()).toBeNull(); }
  finally { Object.defineProperty(Platform, 'OS', { configurable: true, value: os }); }
  expect(write).not.toHaveBeenCalled();
});

describe('Delete recent contributions, with the real secret', () => {
  const originalFetch = global.fetch;
  const request = jest.fn(async (_url: string, _init: { body: string }) => ({ status: 204 }));
  beforeEach(() => {
    setDiscoveryViewerFromSession('erase-owner'); process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.example.test';
    request.mockClear(); global.fetch = request as unknown as typeof fetch;
  });
  afterEach(() => { global.fetch = originalFetch; setDiscoveryViewerFromSession(null); });
  // First on purpose: the pause is read from storage once per start of the app, and here it must be the stored one.
  it('someone who never contributed gets an answer, and a pause left by earlier attempts ends', async () => {
    await AsyncStorage.setItem('sensing_pending_device_erasure_v1', '{"epochs":[1]}');
    expect(await isSensingErasurePending()).toBe(true);
    expect(await eraseRecentSensingContributions()).toEqual({ ok: true, nothingStored: true });
    expect(await isSensingErasurePending()).toBe(false); expect(await AsyncStorage.getItem('sensing_pending_device_erasure_v1')).toBeNull();
    expect(request).not.toHaveBeenCalled(); expect(await kept()).toBeNull();
  });
  it('after a contribution it proves this device to the server, then starts over with a new secret', async () => {
    const secret = await sensingDeviceSecret();
    expect(await eraseRecentSensingContributions()).toEqual({ ok: true });
    const { epochs } = JSON.parse(request.mock.calls[0]![1].body) as { epochs: Array<{ rotationEpoch: number; epochSecret: string }> };
    expect(epochs[0]!.epochSecret).toBe(deriveEpochSecret(secret!, epochs[0]!.rotationEpoch));
    expect(await kept()).toMatch(/^[0-9a-f]{64}$/); expect(await kept()).not.toBe(secret); expect(await isSensingErasurePending()).toBe(false);
  });
});

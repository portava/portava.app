import * as SecureStore from 'expo-secure-store';
import { uuid } from 'expo-modules-core';
import { getRegisteredDeviceId } from '../lib/cryptoIdentity.ts';

const pending = new Map<string, Promise<string>>();
export async function rabDeviceHeaders(): Promise<Record<string, string>> {
  const device = await getRegisteredDeviceId();
  if (!device) throw new Error('registered_device_required');
  const storageKey = 'rab.approach.' + device;
  let load = pending.get(storageKey);
  if (!load) {
    load = (async () => {
      const saved = await SecureStore.getItemAsync(storageKey);
      if (saved) return saved;
      const value = (uuid.v4() + uuid.v4()).replace(/-/g, '');
      await SecureStore.setItemAsync(storageKey, value, {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
      return value;
    })();
    pending.set(storageKey, load);
  }
  try {
    return { 'x-portava-device-id': device, 'x-rab-device-key': await load };
  } finally {
    if (pending.get(storageKey) === load) pending.delete(storageKey);
  }
}

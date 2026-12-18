// Module resolution for the lab JS runtime (synchronous hooks: they cover the
// require() that tsx emits for src/ files in this CommonJS package as well as
// import()). Only platform edges are replaced: React Native, Expo FS/modules,
// AsyncStorage, the Supabase SDK session and the poster extractor. Every upload
// module (device runtime, HTTP, FS adapter, Android bridge adapter, queue,
// pipeline, resume protocol, owner snapshot, viewer scope, accountId) loads
// from src/ unmodified.
import { registerHooks } from 'node:module';
const STUBS = new URL('./stubs/', import.meta.url);
const BARE = {
  'react-native': 'react-native.ts',
  'expo-file-system/legacy': 'expo-file-system.ts',
  'expo-modules-core': 'expo-modules-core.ts',
  '@react-native-async-storage/async-storage': 'async-storage.ts',
};
const BY_PATH = [
  ['/src/lib/supabase.ts', 'supabase.ts'],
  ['/src/services/messagingOwnerRequest.ts', 'messaging-owner-request.ts'],
  ['/src/services/auth.ts', 'auth.ts'],
  ['/src/services/media/mediaProcessing.ts', 'media-processing.ts'],
];
export const redirected = [];
export function install() {
  registerHooks({
    resolve(specifier, context, next) {
      if (BARE[specifier]) { redirected.push(specifier); return next(new URL(BARE[specifier], STUBS).href, context); }
      const resolved = next(specifier, context);
      for (const [suffix, stub] of BY_PATH) if (resolved.url?.startsWith('file:') && resolved.url.endsWith(suffix)) { redirected.push(suffix); return next(new URL(stub, STUBS).href, context); }
      return resolved;
    },
  });
}

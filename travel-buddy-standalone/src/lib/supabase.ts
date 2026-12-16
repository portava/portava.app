/**
 * Supabase client. Reads URL + anon key from public env (EXPO_PUBLIC_*).
 * Set these in your app config before using any service:
 *   EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY
 *
 * Until configured, isSupabaseConfigured is false and services no-op gracefully
 * so the app keeps running on mock data.
 */
import { createClient, processLock } from '@supabase/supabase-js';
import type { Database } from '@db-types';
import { SecureStoreAdapter } from './secureStore.ts';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

export const isSupabaseConfigured = Boolean(url && anonKey);

// E-0: auth session stored in iOS Keychain / Android Keystore via SecureStoreAdapter.
// On web (Expo web preview) the adapter falls back to in-memory — auth won't
// persist across web reloads, which is acceptable (web is not a production target).
export const supabase = createClient<Database>(url || 'https://placeholder.supabase.co', anonKey || 'placeholder', {
  auth: {
    // A placeholder client has no account to restore or refresh.
    persistSession: isSupabaseConfigured,
    autoRefreshToken: isSupabaseConfigured,
    detectSessionInUrl: false,
    storage: SecureStoreAdapter,
    // auth-js 2.108.2 otherwise clears a newer session when an earlier
    // sign-out completes late. Keep passwordRecovery.sdk as an upgrade gate
    // when replacing this v2 lock on a future SDK major.
    lock: processLock,
  },
});

/**
 * Returns a client whose requests carry the user's access token in the Authorization
 * header explicitly. Use for writes where the default client isn't attaching the token
 * (observed on Expo web: valid session present, but auth.uid() null at the DB).
 */
export function authedClient(accessToken: string) {
  return createClient<Database>(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

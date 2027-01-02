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
import { sessionStorageFor } from './signInPersistence.ts'; import { READ_ANSWER_MS } from './answerWithin.ts'; import { timeoutSignal } from './timeoutSignal.ts';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

export const isSupabaseConfigured = Boolean(url && anonKey);

// Remembered sessions keep the E-0 native store or web preview storage.
// A temporary login stays available to SDK refresh only in this app process.
export const supabase = createClient<Database>(url || 'https://placeholder.supabase.co', anonKey || 'placeholder', {
  auth: {
    // A placeholder client has no account to restore or refresh.
    persistSession: isSupabaseConfigured,
    autoRefreshToken: isSupabaseConfigured,
    detectSessionInUrl: false,
    storage: sessionStorageFor(SecureStoreAdapter),
    // auth-js 2.108.2 otherwise clears a newer session when an earlier
    // sign-out completes late. Keep passwordRecovery.sdk as an upgrade gate
    // when replacing this v2 lock on a future SDK major.
    lock: processLock,
  },
  global: { fetch: (input, init) => (FOR_LOGIN.test(String(input)) ? loginFetch(input, init) : fetch(input, init)) },
});

const FOR_LOGIN = /\/auth\/v1\/(user|logout|token\?grant_type=refresh_token)/;
const running = new Map<AbortController, string>(); // the requests for a login that are under way, with its token
let ended: unknown[] = []; // both tokens of the login that was signed out last

/**
 * The client's own requests for a login hold its lock, and save or remove the login of this phone when they are answered
 * late. So they end with their login, see endRequestsOf, by a refusal: the client would repeat a refresh that merely
 * failed. A refresh ends after a while too, as one that failed: the start of the app and every request wait for it.
 */
async function loginFetch(input: Parameters<typeof fetch>[0] | URL, init?: RequestInit): Promise<Response> {
  const token = /"refresh_token":"([^"]+)"/.exec(String(init?.body))?.[1]
    ?? new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '') ?? '';
  const stop = new AbortController();
  running.set(stop, token); if (String(input).includes('grant_type=refresh_token')) timeoutSignal(READ_ANSWER_MS).addEventListener('abort', () => stop.abort());
  try {
    if (!ended.includes(token)) return await fetch(input, { ...init, signal: stop.signal });
  } catch (error) {
    if (!ended.includes(token)) throw error;
  } finally { running.delete(stop); }
  return new Response('{"msg":"Signed out on this device."}', { status: 403 });
}

/** The login saved as `saved` leaves this phone: end the client's requests for it, also those it has yet to send. */
export function endRequestsOf(saved: string | null): void {
  try {
    const session = JSON.parse(saved ?? '{}');
    ended = [session.access_token, session.refresh_token];
  } catch { return; } // the client cannot read it either, so it asked nothing for it
  running.forEach((token, stop) => { if (ended.includes(token)) stop.abort(); });
}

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

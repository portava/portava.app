/**
 * Auth service — thin wrapper over supabase-js auth. UI calls these, never
 * supabase.auth directly, so the implementation can be swapped or mocked.
 */
import { supabase, isSupabaseConfigured, endRequestsOf } from '../lib/supabase.ts';
import { duringLogin } from '../lib/signInPersistence.ts';
import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import { captureMessagingOwnerRequest, messagingOwnerToken, messagingSessionIdentity, type MessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { freshToken as freshApiToken, isCurrentSessionToken } from './apiToken.ts';
import { diagnosticError, diagnosticUserId } from '../lib/sentryPrivacy.ts';
import { getSentry } from '../lib/sentry.ts';
import { timeoutSignal } from '../lib/timeoutSignal.ts'; import { answerWithin } from '../lib/answerWithin.ts'; import { appLocale, tr } from '../i18n/index.ts';

/**
 * Report a silent ensureProfile failure to Sentry. Observability only — never
 * changes control flow, never blocks the caller. PII: userId only, per the
 * same convention as crashReporter.ts.
 */
export function reportEnsureProfileFailure(stage: string, userId: string, e: unknown): void {
  try {
    const sentry = getSentry();
    sentry?.withScope(scope => {
      if (diagnosticUserId(userId)) scope.setUser({ id: userId });
      scope.setTag('ensureProfile_stage', stage);
      const status = e instanceof Error && /^ensureProfile: API returned ([1-5]\d\d)\b/.exec(e.message);
      if (status) scope.setTag('ensureProfile_status', status[1]);
      sentry.captureException(diagnosticError(e));
    });
  } catch { /* A diagnostic outage cannot interrupt sign-in. */ }
}

/** Test seam — set to a fake token to bypass supabase.auth.getSession in ensureProfile. */
let _testSessionToken: string | null = null;
/**
 * Inject a fake session token for unit tests.
 * ONLY functional in __DEV__ builds and NODE_ENV=test — no-op in production
 * so the bypass can never be triggered by production code paths.
 */
export function _setTestSessionToken(t: string | null): void {
  if (__DEV__ || process.env.NODE_ENV === 'test') {
    _testSessionToken = t;
  }
}

export interface AuthResult {
  userId: string | null;
  error: string | null;
}

// The auth SDK can return a failure or throw it. Status zero is a
// transport failure, while a retryable server response reached the host.
function authMessage(error: { message: string }): string {
  return isAuthRetryableFetchError(error) ? networkMessage(error) : error.message;
}

function networkMessage(e: unknown): string {
  const retryable = isAuthRetryableFetchError(e);
  if (retryable && e.status) return tr('auth.theServerTemporarilyUnavailablePlease');
  const msg = e instanceof Error ? e.message : String(e);
  if (
    retryable || msg.includes('Network request failed') ||
    msg.includes('Failed to fetch') ||
    msg.includes('ERR_NAME_NOT_RESOLVED') ||
    msg.includes('ENOTFOUND')
  ) {
    return tr('auth.cannotReachServerCheckInternetConnection');
  }
  return (appLocale() === 'en' && msg) || tr('common.somethingWentWrongPleaseTryAgain'); // what the phone or the library says is English
}

/**
 * Ask the API whether new signups are currently allowed.
 *
 * The `disable_signups` / `invite_only_beta` feature flags are enforced by the
 * server (GET /api/auth/signup-status), but the app creates accounts through
 * supabase.auth.signUp, which never consults them — so without this check the
 * kill switches do nothing for the mobile client.
 *
 * FAIL-OPEN by design, matching the server handler: an unreachable API or an
 * unset API base URL must not lock legitimate users out of registration. The
 * switch is a rollout control, not a security boundary — account creation is
 * still bounded server-side.
 */
export interface SignupStatus { signupsEnabled: boolean; inviteOnly: boolean }

/**
 * The sign-up screen reads this BEFORE showing the form, so an invite-only
 * beta says so up front instead of after the person has typed a password.
 * Same contract as fetchSignupStatus below (it IS that function): never
 * rejects, fail-open on an unreachable API. It is ADVISORY: on the app's own
 * path (supabase.auth.signUp) what actually refuses is Supabase Auth's
 * disable_signup, which the beta's configuration step sets; the server route's
 * invite_required refusal covers direct API callers only.
 */
export function getSignupStatus(): Promise<SignupStatus> {
  return fetchSignupStatus();
}

async function fetchSignupStatus(): Promise<SignupStatus> {
  const allowed = { signupsEnabled: true, inviteOnly: false };
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  if (!apiBase) return allowed;

  try {
    const res = await fetch(`${apiBase}/api/auth/signup-status`, {
      headers: { accept: 'application/json' },
      signal: timeoutSignal(5000), // not AbortSignal.timeout: absent in React Native (src/lib/timeoutSignal.ts)
    });
    if (!res.ok) return allowed;
    const body = await res.json();
    return {
      signupsEnabled: body?.signupsEnabled !== false,
      inviteOnly: body?.inviteOnly === true,
    };
  } catch {
    return allowed;
  }
}

export async function signUp(email: string, password: string, meta?: { name?: string; handle?: string }): Promise<AuthResult> {
  if (!isSupabaseConfigured) return { userId: null, error: tr('auth.supabaseNotConfigured') };
  if (__DEV__) console.log('[Auth] signUp');

  // Kill switch: check before creating the account, not after.
  const status = await fetchSignupStatus();
  if (!status.signupsEnabled) {
    return { userId: null, error: tr('auth.newSignUpsTemporarilyClosedPleaseCheck') };
  }
  if (status.inviteOnly) {
    return { userId: null, error: tr('auth.portavaInviteOnlyRightNowNeedInvite') };
  }

  let data: any, error: any;
  try {
    ({ data, error } = await supabase.auth.signUp({ email, password, options: { data: meta } }));
  } catch (e) {
    return { userId: null, error: networkMessage(e) };
  }
  if (error) return { userId: null, error: authMessage(error) };
  // With email confirmation enabled, Auth can return a user ID without signing anyone in.
  const userId = data.session ? data.session.user?.id ?? null : null;
  if (userId) {
    try {
      await ensureProfile(userId, email, meta);
    } catch (e) {
      // Non-fatal: profile row creation failed (e.g. network hiccup or API
      // not configured yet). The onboarding screen calls getMyProfile on
      // mount and SessionContext has a recovery path, so we don't block sign-up.
      if (__DEV__) console.warn('[Auth] ensureProfile failed during signUp (non-fatal):', e);
      reportEnsureProfileFailure('signUp', userId, e);
    }
  }
  return { userId, error: null };
}

/**
 * Ensure a profile row exists for the signed-in user. Idempotent (on conflict do nothing).
 * Routes through the API server so the service-role key is used for the insert, bypassing
 * PostgREST RLS failures caused by the P-256 JWT key rotation.
 *
 * Throws if EXPO_PUBLIC_API_BASE_URL is not set or the session token is unavailable.
 * The direct Supabase upsert fallback has been intentionally removed — PostgREST cannot
 * verify P-256 JWTs so auth.uid() returns NULL under RLS and direct inserts fail for new users.
 */
export async function ensureProfile(
  userId: string,
  email: string,
  meta?: { name?: string; handle?: string },
  reason: 'interactive' | 'recovery' = 'interactive',
): Promise<void> {
  // When a test session token is injected, bypass the isSupabaseConfigured guard
  // (same pattern as _setTestAuthToken in profile.ts).
  if (!isSupabaseConfigured && !_testSessionToken) return;

  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  if (!apiBase) {
    throw new Error('ensureProfile: EXPO_PUBLIC_API_BASE_URL is not configured');
  }

  const owner = _testSessionToken ? null : captureMessagingOwnerRequest();
  if (owner && owner.ownerId !== userId) throw new Error('ensureProfile: session changed');

  // A provider remount can race the explicit sign-in and the first recovery.
  // Only a defensive retry can join. Always forward explicit signup/SSO details.
  const previous = profileBootstrap;
  if (reason === 'recovery' && owner && previous?.owner.isCurrent()
    && previous.owner.sessionId === owner.sessionId && previous.owner.ownerId === userId) {
    const acknowledged = await previous.result.catch(() => null);
    if (!owner.isCurrent()) throw new Error('ensureProfile: session changed');
    if (acknowledged !== null) {
      const age = Date.now() - acknowledged;
      if (age >= 0 && age < 5000) return;
    }
  }
  const result = writeProfile(owner, userId, apiBase, email, meta);
  const entry = owner ? { owner, result } : undefined;
  profileBootstrap = entry;
  try {
    await result;
  } catch (error) {
    if (profileBootstrap === entry) profileBootstrap = undefined;
    throw error;
  }
}

// One in-process acknowledgement, with no email, profile, token or response body.
let profileBootstrap: { owner: MessagingOwnerRequest; result: Promise<number | null> } | undefined;

async function writeProfile(
  owner: MessagingOwnerRequest | null,
  userId: string,
  apiBase: string,
  email: string,
  meta?: { name?: string; handle?: string },
): Promise<number | null> {
  let token: string | undefined;
  if (_testSessionToken && (__DEV__ || process.env.NODE_ENV === 'test')) {
    token = _testSessionToken;
  } else if (owner) {
    token = (await messagingOwnerToken(owner)) ?? undefined;
    if (!owner.isCurrent()) throw new Error('ensureProfile: session changed');
  } else {
    // During startup the viewer observer may not have published a scope yet.
    // Verify the current account without sharing work across unknown sessions.
    token = (await freshApiToken()) ?? undefined;
    if (token && !await isCurrentSessionToken(userId, token)) throw new Error('ensureProfile: session changed');
  }
  if (!token) {
    throw new Error('ensureProfile: no session token available');
  }

  const res = await fetch(`${apiBase}/api/profile/ensure`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ email, name: meta?.name, handle: meta?.handle }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      `ensureProfile: API returned ${res.status} — ${(body as any)?.message ?? 'unknown error'}`, // i18n-ignore: only in crash reports
    );
  }
  const receipt = await res.json().catch(() => null);
  return receipt?.ok === true ? Date.now() : null;
}

export async function signIn(email: string, password: string, rememberMe = true): Promise<AuthResult> {
  if (!isSupabaseConfigured) return { userId: null, error: tr('auth.supabaseNotConfigured') };
  if (__DEV__) console.log('[Auth] signIn');
  let data: any, error: any;
  try {
    ({ data, error } = await duringLogin(rememberMe, () => supabase.auth.signInWithPassword({ email, password })));
  } catch (e) {
    return { userId: null, error: networkMessage(e) };
  }
  if (error) return { userId: null, error: authMessage(error) };
  const userId = data.user?.id ?? null;
  if (userId) {
    try {
      await ensureProfile(userId, email, { name: data.user?.user_metadata?.name });
    } catch (e) {
      // Non-fatal: if ensureProfile fails the profile row already exists for
      // returning users, or SessionContext will recover it on sign-in.
      if (__DEV__) console.warn('[Auth] ensureProfile failed during signIn (non-fatal):', e);
      reportEnsureProfileFailure('signIn', userId, e);
    }
  }
  return { userId, error: null };
}

export async function signOut(reach?: 'everywhere'): Promise<void> {
  if (!isSupabaseConfigured) return;
  await endSession(reach === 'everywhere' ? 'global' : 'local'); // offline, supabase.auth.signOut() alone keeps the saved session
}

export async function getSessionUserId(): Promise<string | null> {
  if (!isSupabaseConfigured) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user?.id ?? null;
}

/** Subscribe to auth changes. Returns an unsubscribe function. */
export function onAuthChange(cb: (userId: string | null, sessionId?: string) => void): () => void {
  if (!isSupabaseConfigured) { cb(null); return () => {}; }
  const { data } = supabase.auth.onAuthStateChange((_event, session) => cb(session?.user?.id ?? null, messagingSessionIdentity(session)?.sessionId));
  return () => data.subscription.unsubscribe();
}

/** Send a password-reset email via Supabase Auth. */
export async function requestPasswordReset(email: string): Promise<{ error?: string }> {
  if (!isSupabaseConfigured) return { error: tr('auth.backendNotConfigured') };
  let error: any;
  try {
    ({ error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      // Deep-link the email button back into the app's update-password screen.
      // This URL must also be listed in the Supabase Auth dashboard under
      // Authentication → URL Configuration → Redirect URLs.
      redirectTo: 'travelbuddy://update-password',
    }));
  } catch (e) {
    return { error: networkMessage(e) };
  }
  if (error) return { error: authMessage(error) };
  return {};
}

/**
 * Change the authenticated user's password via Supabase Auth.
 * Requires an active session (the user must be signed in).
 */
export async function changePassword(
  newPassword: string,
  auth: Pick<typeof supabase.auth, 'updateUser'> = supabase.auth,
): Promise<{ error?: string; userId?: string }> {
  if (!isSupabaseConfigured) return { error: tr('auth.backendNotConfigured') };
  try {
    const { data, error } = await auth.updateUser({ password: newPassword });
    if (error) return { error: passwordRefusal(error) };
    if (!data?.user?.id) return { error: tr('auth.thePasswordUpdateNotConfirmed') };
    return { userId: data.user.id };
  } catch (e) {
    return { error: networkMessage(e) };
  }
}

/** Ask the API server to look up the @handle associated with an email address. */
export async function lookupUsernameByEmail(email: string): Promise<{ handle?: string; error?: string }> {
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  if (!apiBase) return { error: tr('auth.backendNotConfigured') };
  try {
    if (__DEV__) console.log('[Auth] lookupUsername POST →', `${apiBase}/api/auth/lookup-username`);
    const res = await fetch(`${apiBase}/api/auth/lookup-username`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim().toLowerCase() }),
    });
    const data = await res.json();
    if (!res.ok) return { error: data?.error ?? tr('auth.couldNotFindAccountEmail') };
    return { handle: data.handle };
  } catch (e) {
    return { error: networkMessage(e) };
  }
}

const SIGN_OUT_LIMIT_MS = 8_000;
/**
 * The client's own parts: it has no public way to forget one login, and no other, without asking the server. The test
 * signOut.sdk turns red when a later version no longer has them.
 */
type ClientParts = { storage: { getItem(key: string): Promise<string | null> }; storageKey: string; _removeSession(): Promise<void> };

/** Which login a saved session belongs to; the same before and after a token refresh. Null when nothing is saved. */
function loginIn(saved: string | null): string | null {
  if (!saved) return null;
  try {
    const session = JSON.parse(saved);
    const known = messagingSessionIdentity(session);
    return known ? `${known.ownerId}:${known.sessionId}` : `${session?.user?.id}`;
  } catch { return 'unreadable'; }
}

/**
 * End this login on the server and on this phone, and no other: not the person's other devices (but `global` ends those too), not a newer login here.
 * supabase.auth.signOut() cannot do that. It waits for the client's lock and then ends whichever login is saved; after
 * a stalled request that is the next person's. And it keeps the login when the server cannot be reached. So the server
 * is asked with the token of this login, until the limit. Not reached, it keeps its side until that session expires.
 */
async function endSession(scope: 'local' | 'global'): Promise<void> {
  const client = supabase.auth as unknown as ClientParts;
  const read = () => client.storage.getItem(client.storageKey).catch(() => null);
  let leaving = await read();
  const login = loginIn(leaving);
  await answerWithin(SIGN_OUT_LIMIT_MS, async (limit) => {
    await supabase.auth.getSession(); // renews a login that has run out
    if (limit.aborted) return; // finding none, the next line would renew whichever login is saved by then
    const token = await freshApiToken();
    const saved = await read();
    if (!token || loginIn(saved) !== login) return;
    leaving = saved;
    await supabase.auth.admin.signOut(token, scope);
  }, undefined).catch(() => {});
  endRequestsOf(leaving); // this one too, and whatever still holds the lock for this login
  const now = loginIn(await read());
  if (now && now !== login) return; // never a newer login
  await client._removeSession().catch(() => {}); // with the helper keys, and tells subscribers
}

/**
 * Why Supabase refused a new password. It says so in English only, and those words stay where the app is in English. In
 * other languages the reasons that a person can do something about have a text of ours.
 */
function passwordRefusal(error: { message: string; code?: string }): string {
  if (appLocale() === 'en' || isAuthRetryableFetchError(error)) return authMessage(error);
  if (error.code === 'same_password') return tr('auth.newPasswordMustDiffer');
  return error.code === 'weak_password' ? tr('auth.passwordTooWeak') : tr('common.somethingWentWrongPleaseTryAgain');
}

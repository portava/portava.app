import { clearPostAuthRedirect } from '../lib/postAuthRedirect.ts';
import { browserSessionStore } from '../lib/browserSessionStore.ts';
import { sweepTelegraphCache } from '../services/telegraphSuggestionCache.ts';
import { telegraphRealtime } from '../services/telegraphRealtimeService.ts';
import React, { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react';
import { AppState } from 'react-native';
import { getSessionUserId, onAuthChange, signOut as svcSignOut, ensureProfile, reportEnsureProfileFailure } from '../services/auth.ts'; import { clearRailSeenForUser } from '../features/telegraph/sharedContext/railSeenStore.ts'; import { clearThreadCursors } from '../features/telegraph/connection/sequenceCursorStore.ts'; // census-telegraph T264; T233 §71
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { getAccountStatus, TOKEN_UNAVAILABLE } from '../services/profile.ts';
import type { AccountStatus } from '../services/profile.ts';
import { pauseOnSessionEnd } from '../services/circle.ts'; import { removeEndedRegistration, unregisterPushDeviceOnSignOut } from '../services/pushTokenService.ts';
import { clearForUser as clearSavedForUser, primeSaved } from '../services/savedPostsCache.ts';
import { fetchMySavedPostIds } from '../services/postEngagement.ts';
import { clearCachedFeed } from '../services/compass.ts';
import { forgetShareStarts } from '../services/safeReturnShareReceipt.ts';
import { SECURE_KEYS, deleteSecure } from '../lib/secureStore.ts'; import { askUntilRead } from '../lib/askUntilRead.ts';
import { isAccountScopedStorageEnabled } from '../config/accountScopedStorageFlag.ts';
import { clearScopedRemindersForLogout, reconcileReminderNotifications } from '../services/reminders.ts';
import { ANONYMOUS_VIEWER, currentDiscoveryScope, setDiscoveryViewerFromSession } from '../services/discoveryViewerScope.ts';
import { clearMediaBrowserSession } from '../services/mediaBrowserSession.ts';
import { notifyMediaCredentialsChanged } from '../hooks/useMediaScopeKey.ts';
import { clearTelegraphOutboxForOwner } from '../features/telegraph/outbox/runtime.ts';
// Prefixes of the per-account scoped keys introduced for
// discoveryBookmarks, and the checkpoint-arrival queue (see each service's
// scoped*Key() helper). Telegraph's suggestion cache is per-(thread,account)
// and is swept by suffix instead, since thread ids aren't enumerable here.
// Only relevant while isAccountScopedStorageEnabled() is true — no such keys
// are ever created while the flag is off, so this sweep is a no-op then.
const SCOPED_KEY_PREFIXES = [
  'discovery_bookmarks_scoped_v1:',
  '@travel_buddy/pending_checkpoint_arrivals_scoped_v1:',
] as const;
const TELEGRAPH_SCOPED_PREFIX = 'telegraph_suggestions_scoped_v1_';

/**
 * Removes every account-scoped storage key belonging to the outgoing user, so
 * a different account signing in later on this device never inherits its
 * bookmarks, checkpoint queue, or Telegraph suggestion cache. Personal
 * reminders require confirmed notification cancellation before removal.
 * Only does anything while the flag is on (matches the pattern of
 * PRIVATE_ASYNC_KEYS below, extended to the newer per-account key shapes).
 */
async function clearScopedStorageForUser(userId: string): Promise<void> {
  if (!isAccountScopedStorageEnabled()) return;
  try {
    const AS = sessionStorageAdapter();
    const allKeys = await AS.getAllKeys();
    const toRemove = allKeys.filter((k) =>
      SCOPED_KEY_PREFIXES.some((p) => k === `${p}${userId}`) ||
      (k.startsWith(TELEGRAPH_SCOPED_PREFIX) && k.endsWith(`_${userId}`)),
    );
    if (toRemove.length > 0) await AS.multiRemove(toRemove);
  } catch {
    // Non-fatal — native module absent (e.g. web / test environment).
  }
}

function sessionStorageAdapter(): typeof import('@react-native-async-storage/async-storage').default {
  const storage = require('@react-native-async-storage/async-storage');
  return storage.default ?? storage;
}

// Legacy suggestions can contain private text even when no tray mounts.
// This session-level sweep never owns scoped keys, including during an account switch.
async function clearLegacySuggestions(): Promise<void> {
  try {
    const storage = sessionStorageAdapter();
    await sweepTelegraphCache(storage, '', null, () => false);
  } catch {
    // Storage can be unavailable. Retry at the next session boundary.
  }
}

// AsyncStorage keys that may hold private entity data and must be wiped on logout.
// Using lazy require to avoid circular-dependency issues and to preserve native-only import.
const PRIVATE_ASYNC_KEYS = [
  // Pending checkpoint arrivals — may contain precise user coordinates.
  '@travel_buddy/pending_checkpoint_arrivals',
] as const;

async function clearPrivateAsyncKeys(): Promise<void> {
  const storage = sessionStorageAdapter();
  await Promise.all(PRIVATE_ASYNC_KEYS.map(key => storage.removeItem(key)));
}

// E2EE identity/device key material that must be wiped on logout so the next
// account signing in on this device cannot inherit the previous user's crypto
// identity. (MLS per-group state uses a dynamic key prefix and cannot be
// enumerated through SecureStore; group state is re-established per identity.)
const CRYPTO_SECURE_KEYS = [
  SECURE_KEYS.IDENTITY_PRIVATE_KEY,
  SECURE_KEYS.IDENTITY_PUBLIC_KEY,
  SECURE_KEYS.DEVICE_ED25519_PRIVATE_KEY,
  SECURE_KEYS.DEVICE_ED25519_PUBLIC_KEY,
  SECURE_KEYS.DEVICE_X25519_PRIVATE_KEY,
  SECURE_KEYS.DEVICE_X25519_PUBLIC_KEY,
  SECURE_KEYS.REGISTERED_DEVICE_ID,
] as const;

// How long to wait before re-checking account status after a network-level
// failure was answered with the fail-open ("assume active") state.
const OFFLINE_STATUS_RETRY_MS = 15_000;

/**
 * Session context — single source of auth truth for the app. Wraps the auth
 * service. If Supabase isn't configured, userId stays null and the app can fall
 * back to its previous (mock) behavior.
 */
interface SessionContextValue {
  /** Changes on a replacement sign-in, including the same account. */
  sessionRevision: number;
  userId: string | null;
  isAuthed: boolean;
  loading: boolean;
  configured: boolean;
  signOut: (reach?: 'everywhere') => Promise<void>; // on this device only, unless `everywhere`
  role: string | null;
  roleLoaded: boolean;
  accountStatus: AccountStatus | null;
  accountStatusLoaded: boolean; statusRefusal?: 'unauthenticated' | 'forbidden' | null; // the last answer of the server refused this sign-in, or the account: it is banned or suspended
  deletionScheduledAt: string | null;
  reactivateUntil: string | null;
  selfRecoverableUntil: string | null;
  refreshAccountStatus: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [userId, setUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [role, setRole] = useState<string | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [accountStatus, setAccountStatus] = useState<AccountStatus | null>(null);
  const [accountStatusLoaded, setAccountStatusLoaded] = useState(false); const [statusRefusal, setStatusRefusal] = useState<'unauthenticated' | 'forbidden' | null>(null);
  const [deletionScheduledAt, setDeletionScheduledAt] = useState<string | null>(null);
  const [reactivateUntil, setReactivateUntil] = useState<string | null>(null);
  const [selfRecoverableUntil, setSelfRecoverableUntil] = useState<string | null>(null);

  // Invalidate outgoing work on the SDK event, before the replacement
  // account is published. A refresh of the same session keeps its epoch.
  const sessionEpoch = useRef(0);
  const [publishedEpoch, setPublishedEpoch] = useState(0);
  const statusRequest = useRef(0);
  // Allow offline startup only until this session has a response. A later
  // transport failure must preserve a restriction, its date or a retry wall.
  const receivedStatus = useRef(false);
  useEffect(() => {
    void clearLegacySuggestions();
    let lastSessionId: string | undefined;
    let cleanup: Promise<unknown> | undefined;
    let active = true; let lastUid: string | null | undefined; let authEpoch = 0;
    // Whose login the phone still keeps although the SDK reports no account. It can end later without being named.
    let savedUid: string | null = null;
    // While nobody is signed in: what does the phone keep? At the start, and at every return to the front, for a phone
    // that was locked gives a remembered login only later. Nothing else would read it again.
    // Only a phone that says it keeps none means that every login before has ended.
    const signedIn = () => lastUid ?? null;
    const nobodySignedIn = async (front: boolean, endedUid: string | null = null) => {
      if (endedUid) {
        // An event without an account can also be a refresh that failed. The SDK then
        // answers with an error and keeps the saved login, so nothing has ended.
        const { data, error } = await supabase.auth.getSession();
        if (error || data.session?.user.id === endedUid) return;
      }
      const saved = await savedLogin();
      if (!active || lastUid || saved === 'unreadable') return;
      if (saved === 'none') void removeEndedRegistration(signedIn).catch(() => {}); // this phone gets no more notices of theirs
      if (saved === 'none' || (saved === 'unknown' && endedUid)) return clearForNobody(signedIn, endedUid, clearPrivateAsyncKeys);
      if (saved === 'unknown') return;
      savedUid = saved.userId;
      if (front) await readLoginAgain(() => active && !lastUid);
    };
    // What an earlier login left and names no account must be gone before `uid` is published and can read it. The rest
    // of its things is never waited for.
    const enter = (uid: string, before: string | null, atStart: boolean) => {
      const begun = beginLogin(uid, before, atStart, clearPrivateAsyncKeys);
      void begun.then(others => clearEndedLogins(signedIn, before, others)).catch(() => {});
      void removeEndedRegistration(signedIn).catch(() => {});
      return begun;
    };
    const toFront = AppState.addEventListener('change', state => { if (state === 'active' && !lastUid) void nobodySignedIn(true).catch(() => {}); });
    getSessionUserId().then((uid) => {
      if (!uid) void nobodySignedIn(false).catch(() => {});
      if (!active || authEpoch !== 0) return;
      lastUid = uid;
      setDiscoveryViewerFromSession(uid);
      const publish = () => { if (active && authEpoch === 0) { cleanup = undefined; telegraphRealtime.setViewer(uid); setUserId(uid); setLoading(false); } };
      if (uid) void (cleanup = enter(uid, null, true).catch(() => {})).then(publish);
      else publish();
    });
    // The Discovery device caches follow the auth event itself, BEFORE any screen
    // re-renders: a synchronous cache read at mount must never paint the previous
    // account's page (services/discoveryViewerScope.ts).
    const unsub = onAuthChange((uid, sessionId) => {
      const epoch = ++authEpoch;
      const outgoingUserId = lastUid;
      const changed = outgoingUserId !== undefined && uid !== outgoingUserId;
      const replaced = changed || (!!sessionId && !!lastSessionId && sessionId !== lastSessionId);
      if (changed || sessionId) lastSessionId = sessionId;
      if (replaced) {
        browserSessionStore.invalidate();
        sessionEpoch.current += 1;
        receivedStatus.current = false;
        setRole(null);
        setRoleLoaded(false);
        setAccountStatus(null);
        setAccountStatusLoaded(false); setStatusRefusal(null);
        setDeletionScheduledAt(null); setReactivateUntil(null); setSelfRecoverableUntil(null);
        if (outgoingUserId) clearPostAuthRedirect();
      }
      if (changed) { telegraphRealtime.setViewer(null); clearThreadCursors(); }
      lastUid = uid;
      setDiscoveryViewerFromSession(uid);
      const before = outgoingUserId || savedUid;
      savedUid = uid ? null : before;
      if (uid && uid === outgoingUserId) notifyMediaCredentialsChanged();
      const publish = () => {
        if (!active || epoch !== authEpoch) return;
        if (uid) cleanup = undefined;
        telegraphRealtime.setViewer(uid);
        setUserId(uid);
        setPublishedEpoch(sessionEpoch.current);
        setLoading(false);
      };
      if (!uid && before) void nobodySignedIn(false, before).catch(() => {});
      if (uid && uid !== outgoingUserId) cleanup = Promise.allSettled([cleanup, enter(uid, before ?? null, outgoingUserId === undefined)]);
      if (changed) {
        // Invalidate pending writes immediately; await storage erasure before
        // mounting the replacement account. A cleanup failure cannot prevent logout.
        const outbox = outgoingUserId ? clearTelegraphOutboxForOwner(outgoingUserId) : Promise.resolve();
        cleanup = Promise.allSettled([cleanup, clearLayoverOfflineStorage(), clearLegacySuggestions(), outbox]);
      }
      // An ended login is known at once; only whoever signs in next waits for the erasure. While the old account was
      // still published without a status, the account gate drew its waiting screen in the place of every page. Pages that
      // vanish like that leave no time to close what lies above them: with the camera or the photo library open, the
      // picture of the post form stayed on the iPhone's screen for good and nothing reacted any more.
      if (cleanup && uid) void cleanup.then(publish);
      else publish();
    });
    return () => { active = false; unsub(); toFront.remove(); telegraphRealtime.setViewer(null); };
  }, []);

  useEffect(() => {
    if (!userId) {
      setRole(null);
      setRoleLoaded(true);
      return;
    }
    let active = true; let newest = 0; // the number of the newest request: a late answer to an earlier one is dropped
    const current = () => active && publishedEpoch === sessionEpoch.current;
    setRoleLoaded(false);
    const stop = askUntilRead(async signal => { const asked = ++newest; // a failed read does not say that there is no role
      const { data, error } = await supabase.from('profiles').select('role').eq('id', userId).abortSignal(signal).maybeSingle()
        .then(answer => answer, () => ({ data: null, error: true }));
      if (current() && asked === newest && !signal.aborted) { if (!error) setRole((data as any)?.role ?? null); setRoleLoaded(true); } return !error || !current();
    });
    return () => { active = false; stop(); };
  }, [userId, publishedEpoch]);

  // Tracks the current userId so async completions can detect a sign-out or
  // account switch that happened while their request was in flight.
  const userIdRef = useRef<string | null>(null);
  userIdRef.current = userId;

  // Pending background retry for the offline fail-open path below. Cleared
  // whenever a new fetch starts (any result supersedes the scheduled retry)
  // and on unmount.
  const statusRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearStatusRetry = useCallback(() => {
    if (statusRetryTimerRef.current !== null) {
      clearTimeout(statusRetryTimerRef.current);
      statusRetryTimerRef.current = null;
    }
  }, []);

  const fetchAccountStatus = useCallback(async (uid: string | null, opts?: { background?: boolean }) => {
    if (sessionEpoch.current !== publishedEpoch || userIdRef.current !== uid) return;
    const request = ++statusRequest.current;
    clearStatusRetry();
    if (!uid) {
      // NOT LOADED — "we have not asked", not "we asked and failed".
      //
      // These two states are both (accountStatus === null) and the gate tells
      // them apart ONLY by accountStatusLoaded. Setting it true here latched the
      // context into the exact shape AccountStatusGate renders as the full-page
      // "Couldn't verify your account" wall, and left it latched. While signed
      // out that is invisible — the gate returns children before it reads this
      // flag — but the moment userId became non-null again the gate rendered
      // with the stale latched pair before this effect could clear it.
      //
      // That is the second half of task 3658, and it is why the wall appeared
      // mid-session with the session still live: any auth event delivering a
      // null session (a discarded token rotation, a refresh that momentarily
      // reports no session) flips userId null → non-null through
      // onAuthStateChange, and the round trip alone was enough to raise the
      // wall. Nothing about the account was ever in question.
      setAccountStatus(null);
      setDeletionScheduledAt(null); setReactivateUntil(null); setSelfRecoverableUntil(null);
      setAccountStatusLoaded(false);
      return;
    }
    // Background retries keep the already-rendered app visible — flipping
    // accountStatusLoaded would blank the whole tree behind the gate's
    // loading screen on every offline retry tick.
    if (!opts?.background) setAccountStatusLoaded(false);
    const result = await getAccountStatus();
    // Fence: if the signed-in user changed while the request was in flight,
    // discard the result — the effect keyed on userId re-fetches for the new
    // user (or clears state on sign-out).
    if (userIdRef.current !== uid || publishedEpoch !== sessionEpoch.current || statusRequest.current !== request) return;
    if (result.ok && result.data) {
      receivedStatus.current = true; setStatusRefusal(null);
      setAccountStatus(result.data.accountStatus);
      setDeletionScheduledAt(result.data.deletionScheduledAt);
      setReactivateUntil(result.data.reactivateUntil ?? null);
      setSelfRecoverableUntil(result.data.selfRecoverableUntil ?? null);
    } else if (result.errorKind === 'network_unreachable' || result.errorKind === TOKEN_UNAVAILABLE) {
      // Fail-OPEN, and ONLY for the two kinds that mean NO SERVER VERDICT
      // EXISTS:
      //
      //   network_unreachable — the request never reached the API (offline cold
      //                         start, airplane mode, DNS failure);
      //   TOKEN_UNAVAILABLE   — freshToken() returned null, so nothing was ever
      //                         sent. See its definition in services/profile.ts:
      //                         one failed token mint is not a claim that the
      //                         user is signed out, and userId is non-null at
      //                         this call site, so the session is live.
      //
      // Only a cold start with no earlier response may assume active.
      // An offline status check cannot undo a previous server decision.
      //
      // 'unauthenticated' is deliberately NOT here. That is the server's 401 on
      // a token it received, and failing open on it would render the app for a
      // genuinely invalid, expired or revoked token. Real API responses
      // (unauthenticated / forbidden / deactivated / server errors) all still
      // fail closed below.
      if (!receivedStatus.current) {
        setAccountStatus('active');
        setDeletionScheduledAt(null); setReactivateUntil(null); setSelfRecoverableUntil(null);
      }
      statusRetryTimerRef.current = setTimeout(() => {
        statusRetryTimerRef.current = null;
        // Same generation fence: only retry while this user is still signed in.
        if (userIdRef.current === uid) {
          void fetchAccountStatusRef.current(uid, { background: true });
        }
      }, OFFLINE_STATUS_RETRY_MS);
    } else {
      receivedStatus.current = true; setStatusRefusal(result.errorKind === 'unauthenticated' || result.errorKind === 'forbidden' ? result.errorKind : null);
      // Fail-closed: a real API/server response we cannot interpret as active.
      // Keep accountStatus = null (unknown) so AccountStatusGate blocks the
      // app and shows a retry screen until the status is confirmed.
      setAccountStatus(null);
      setDeletionScheduledAt(null); setReactivateUntil(null); setSelfRecoverableUntil(null);
    }
    setAccountStatusLoaded(true);
  }, [clearStatusRetry, publishedEpoch]);

  // Self-reference for the scheduled background retry (avoids a useCallback
  // self-dependency).
  const fetchAccountStatusRef = useRef(fetchAccountStatus);
  fetchAccountStatusRef.current = fetchAccountStatus;

  useEffect(() => {
    fetchAccountStatus(userId);
    return clearStatusRetry;
  }, [userId, fetchAccountStatus, clearStatusRetry]);

  // Defensive profile recovery: when a userId becomes available, try to ensure
  // the profile row exists. This covers cases where ensureProfile failed during
  // sign-up/sign-in (e.g. a network error) and the user resumes the app.
  // Fire-and-forget — never blocks the UI or shows an error.
  const lastRecoveredUserId = useRef<string | null>(null);
  useEffect(() => {
    if (!userId || lastRecoveredUserId.current === userId) return;
    // Mark immediately to prevent concurrent calls within this session.
    // Reset to null on failure so a subsequent userId change (e.g. re-sign-in)
    // can trigger a retry.
    lastRecoveredUserId.current = userId;

    const recover = async () => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const session = sessionData.session;
        if (sessionEpoch.current !== publishedEpoch) return;
        if (!session || session.user.id !== userId) {
          lastRecoveredUserId.current = null;
          return;
        }
        const email = session.user?.email ?? '';
        const name = session.user?.user_metadata?.name ?? undefined;
        await ensureProfile(session.user.id, email, { name }, 'recovery');
      } catch (e) {
        // Transient failure — reset the guard so the next sign-in attempt
        // can trigger another recovery attempt. Still fire-and-forget: this
        // must never block the UI or show an error (see comment above).
        lastRecoveredUserId.current = null;
        reportEnsureProfileFailure('sessionRecovery', userId, e);
      }
    };

    recover();
  }, [userId, publishedEpoch]);

  const refreshAccountStatus = useCallback(async () => {
    await fetchAccountStatus(userId);
  }, [userId, fetchAccountStatus]);

  // Local alerts can survive process death and account changes. Reconcile
  // off the sign-in path, without prompting or holding up session publication.
  useEffect(() => {
    if (loading) return;
    const check = () => {
      if (publishedEpoch === sessionEpoch.current) void reconcileReminderNotifications(userId).catch(() => {});
    };
    check();
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') check(); });
    return () => foreground.remove();
  }, [userId, loading, publishedEpoch]);

  // Pre-warm the saved-posts cache as soon as we have a userId so bookmark
  // indicators are correct from the first feed paint. Fire-and-forget.
  useEffect(() => {
    if (!userId) return;
    fetchMySavedPostIds().then((postIds) => {
      if (publishedEpoch === sessionEpoch.current && postIds.length > 0) primeSaved(userId, postIds);
    }).catch(() => {});
  }, [userId, publishedEpoch]);

  // Pause Circle presence when the app goes to background / is suspended so
  // other members don't see a stale "active" badge after the user closes the
  // app.  Only fires when the user is authenticated.  Fire-and-forget — no
  // user-visible feedback on success or failure.
  useEffect(() => {
    if (!userId) return;
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'background' || nextState === 'inactive') {
        pauseOnSessionEnd().catch(() => {});
      }
    });
    return () => sub.remove();
  }, [userId]);

  const signOut = useCallback(async (reach?: 'everywhere') => {
    const stillOutgoing = () => sessionEpoch.current === publishedEpoch && userIdRef.current === userId;
    if (!stillOutgoing()) return;
    clearPostAuthRedirect();
    // Clear per-user caches before wiping the userId so we can still
    // reference the outgoing user's id inside the clear calls.
    if (userId) {
      await import('../services/rabMeetingCard').then(m=>m.forgetMeetingCard(userId)).catch(()=>{});
      // Not awaited: no pending share start of this account stays behind, and a slow key store cannot hold up sign-out.
      void forgetShareStarts(userId);
      await clearTelegraphOutboxForOwner(userId).catch(() => {
        console.warn('Telegraph local cleanup could not finish; pending messages remain account-bound.');
      });
      if (!stillOutgoing()) return;
      clearSavedForUser(userId);
      // Remove the personalised Compass feed cache so it doesn't persist
      // private recommendation data (event addresses, place details) to disk.
      void clearCachedFeed(userId).catch(() => {});
      // Remove this account's scoped bookmarks/checkpoint-queue/
      // Telegraph-cache keys (no-op while the flag is off — see helper doc).
      void clearScopedStorageForUser(userId).catch(() => {}); void clearRailSeenForUser(userId).catch(() => {}); clearThreadCursors(); // T264; §71: no conversation cursor outlives the account on this device. T264: what this account last saw in each conversation's rail
    }
    // Discovery pages and community bylines held on the device are per viewer;
    // none of the outgoing account's may be painted after this point.
    telegraphRealtime.setViewer(null);
    setDiscoveryViewerFromSession(null);
    // Wait for the same bounded, deduplicated clear triggered by the scope
    // change, so successful browser sign-out also clears media-element auth.
    await clearMediaBrowserSession();
    // Wipe other AsyncStorage keys that may hold private entity data.
    // Lazy-require keeps this from crashing on web (where AsyncStorage is
    // unavailable) — getStorage() in compass.ts does the same.
    try {
      await Promise.allSettled([clearLegacySuggestions(), clearLayoverOfflineStorage(), clearPrivateAsyncKeys()]);
    } catch {
      // Non-fatal — native module absent (e.g. web / test environment).
    }
    if (!stillOutgoing()) return;
    // Wipe E2EE key material from SecureStore so a different account signing
    // in later on this device cannot use the outgoing user's identity.
    // Sign-out must never fail on cleanup, so failures are swallowed.
    try {
      await Promise.allSettled(CRYPTO_SECURE_KEYS.map((k) => deleteSecure(k)));
    } catch {
      // Non-fatal — proceed with sign-out regardless.
    }
    if (!stillOutgoing()) return;
    await unregisterPushDeviceOnSignOut({ userId }).catch(() => 'failed');
    if (!stillOutgoing()) return;
    await svcSignOut(reach); // TM-social PLAT-F20: DELETE /me/devices/:id needs the OUTGOING token, so it runs before the session is torn down (bounded; never blocks sign-out)
    if (userId && isAccountScopedStorageEnabled() && currentDiscoveryScope().viewer === ANONYMOUS_VIEWER) {
      void clearScopedRemindersForLogout(userId).catch(() => {});
    }
    if (!stillOutgoing()) return;
    setUserId(null);
    setAccountStatus(null);
    setDeletionScheduledAt(null); setReactivateUntil(null); setSelfRecoverableUntil(null);
    setAccountStatusLoaded(false);
  }, [userId, publishedEpoch]);

  return (
    <SessionContext.Provider value={{
      sessionRevision: publishedEpoch,
      userId,
      isAuthed: Boolean(userId),
      loading,
      configured: isSupabaseConfigured,
      signOut,
      role,
      roleLoaded,
      accountStatus,
      accountStatusLoaded, statusRefusal,
      deletionScheduledAt, reactivateUntil, selfRecoverableUntil,
      refreshAccountStatus,
    }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    return {
      userId: null,
      sessionRevision: 0,
      isAuthed: false,
      loading: false,
      configured: isSupabaseConfigured,
      signOut: async () => {},
      role: null,
      roleLoaded: true,
      accountStatus: null,
      accountStatusLoaded: true,
      deletionScheduledAt: null, reactivateUntil: null, selfRecoverableUntil: null,
      refreshAccountStatus: async () => {},
    };
  }
  return ctx;
}

import { clearLayoverOfflineStorage } from '../lib/layoverOfflineStorage.ts';
import { beginLogin, clearEndedLogins, clearForNobody } from '../lib/endedLogins.ts';
import { readLoginAgain, savedLogin } from '../lib/savedLogin.ts';

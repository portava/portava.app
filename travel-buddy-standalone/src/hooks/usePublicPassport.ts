/**
 * usePublicPassport — loads a public passport by username.
 * Returns { profile, postcards, postcardsLoading, loading, reading, error, notRefreshed, isPrivate, isFriend,
 *           friendRequestPending, notFound, isBlocked, blockedTargetId }.
 *
 * Read again for the same viewer and the same person, what stands stays until the server has answered, and also when
 * nobody answers: no connection says nothing about this person. Everything the server itself says counts at once.
 *
 * Sentinel shapes from GET /api/users/:username/passport:
 *   { unavailable: true }                → notFound: true  (deleted / deactivated / banned)
 *   { blocked: true, targetId?: string } → isBlocked: true (block relationship either direction)
 *   { visibility: "private", ... }       → isPrivate: true (limited_preview for non-follower);
 *                                           is_friend / friend_request_pending attached by server
 *   { ...full profile }                  → profile set, normal render
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import type { PublicProfile, PassportPostcard } from '../types/models.ts';
import { getPublicPassport, getPublicPostcards, type PostcardsWallNotice } from '../services/profile.ts';
import { usePrivateSurfaceKey } from './usePrivateSurfaceKey.ts';
import { ANONYMOUS_VIEWER, currentDiscoveryScope } from '../services/discoveryViewerScope.ts';
import { captureOwnerWhileAnonymous, currentAccountKey } from '../services/observedOwnerSnapshot.ts';
import { useSocialVersion } from './useSocialVersion.ts';

/** Minimal safe fields returned by the private sentinel — enough for the locked header. */
export interface PrivatePreviewProfile {
  id: string;
  handle: string | null;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface PublicPassportState {
  profile: PublicProfile | null;
  postcards: PassportPostcard[]; /** The passport is here and its postcards are still being read: an empty list does not mean "none" yet. */ postcardsLoading: boolean;
  loading: boolean;
  /** True while the server is asked for the passport, also when what stands stays. */
  reading: boolean;
  error: string | null;
  /** What is here was read for this viewer, and reading it again got no answer: it may be old. */
  notRefreshed: boolean;
  isPrivate: boolean;
  /**
   * Minimal profile stub from the private sentinel — avatar, handle, display
   * name. Populated when isPrivate is true so the locked header can render.
   */
  previewProfile: PrivatePreviewProfile | null;
  /**
   * True when the server confirmed the viewer is already friends with the
   * target: a friend gets the full profile of a private account, and with it
   * this word of the server.  In this case the private wall should not be
   * shown even if isPrivate is true (defensive guard).
   */
  isFriend: boolean;
  /**
   * True when the viewer has already sent a friend request that is still
   * pending.  The private wall shows "Request sent" (disabled) instead of
   * "Send Request" when this is true.
   */
  friendRequestPending: boolean;
  /**
   * The target user's ID extracted from the private sentinel response.
   * Available even when `profile` is null (private wall case) so the UI
   * can call followUser() without waiting for the social profile load.
   */
  privateProfileId: string | null;
  notFound: boolean;
  isBlocked: boolean;
  blockedTargetId: string | null;
  /** Sentinel returned by the postcards endpoint — 'private' | 'blocked' | 'unavailable' — or 'load_failed' when the read failed; null otherwise. */
  postcardSentinel: PostcardsWallNotice | null;
  /** Re-fetches the passport (and postcards) for the current username without resetting to a blank loading state. */
  reload: () => void;
}

const EMPTY_STATE: Omit<PublicPassportState, 'reload'> = {
  profile: null, postcards: [], postcardsLoading: false, loading: true, reading: true, error: null, notRefreshed: false,
  isPrivate: false, previewProfile: null, isFriend: false, friendRequestPending: false,
  privateProfileId: null, notFound: false, isBlocked: false, blockedTargetId: null,
  postcardSentinel: null,
};

/**
 * Nobody answered: no connection, no answer in time, or no token to ask with while the login stays (fetchOwnedApi). The
 * last three come without a kind of their own.
 */
function unanswered(read: { errorKind?: string; message?: string }): boolean {
  return read.errorKind === 'network_unreachable'
    || (read.errorKind === 'db_error' && /^(?:Request timed out|This request ended|Sign in again to continue)/.test(read.message ?? ''));
}

/**
 * Whose answers may be shown. Without a connection a token cannot be renewed, and Discovery then turns anonymous although
 * the same person is still logged in. That step alone takes nothing away. Every other one does, also when it comes after
 * that one or together with it: a block, another account, a login that has ended, and the login that works again.
 */
function useViewerScope(): string {
  'use no memo'; // reads what React does not know of
  const scope = usePrivateSurfaceKey(), account = currentAccountKey();
  const { viewer, epoch } = currentDiscoveryScope(), anonymous = viewer === ANONYMOUS_VIEWER;
  const [held, setHeld] = useState({ scope, account, epoch, anonymous, stands: scope });
  if (held.scope === scope && held.account === account) return held.stands;
  const onlyNoToken = anonymous && account === held.account && epoch - held.epoch === (held.anonymous ? 0 : 1) && captureOwnerWhileAnonymous() !== null;
  const now = { scope, account, epoch, anonymous, stands: onlyNoToken ? held.stands : scope };
  setHeld(now);
  return now.stands;
}

export function usePublicPassport(username: string): PublicPassportState {
  const [state, setState] = useState<PublicPassportState>({ ...EMPTY_STATE, reload: () => {} });
  const socialVersion = useSocialVersion();
  const scope = useViewerScope();
  const target = JSON.stringify([scope, socialVersion, username]);
  const [shown, setShown] = useState<string | null>(null);
  // Bumped by reload() to re-run the fetch effect without resetting to the
  // blank loading state (pull-to-refresh keeps existing content visible).
  const [refreshKey, setRefreshKey] = useState(0);
  const isRefreshRef = useRef(false);

  const reload = useCallback(() => {
    isRefreshRef.current = true;
    setRefreshKey((k) => k + 1);
  }, []);

  useEffect(() => {
    if (!username) return;
    let alive = true;
    const isRefresh = isRefreshRef.current;
    isRefreshRef.current = false;
    const again = isRefresh && shown === target;
    if (!again) setState({ ...EMPTY_STATE, reload });
    else setState((s) => (s.profile && s.postcardSentinel === 'load_failed' ? { ...s, reading: true, postcardSentinel: null, postcardsLoading: true } : { ...s, reading: true })); // asked for again: the wall says that it is being read
    setShown(target);
    const cleared = { ...EMPTY_STATE, reload, loading: false, reading: false };

    getPublicPassport(username).then(async (res) => {
      if (!alive) return;
      if (!res.ok) {
        if (res.errorKind === 'not_found') {
          setState({ ...cleared, notFound: true });
        } else {
          const failed = { ...cleared, error: 'Failed to load passport' }, stays = again && unanswered(res);
          // Without a connection nobody said no, so an open passport stays. A wall that was still being read says itself that it did not load.
          setState((s) => (!stays || s.loading || s.error ? failed : { ...s, reading: false, ...(s.postcardsLoading ? { postcardsLoading: false, postcardSentinel: 'load_failed' as const } : { notRefreshed: true }) }));
        }
        return;
      }

      const d = res.data as any;

      // Sentinel: deleted / deactivated / banned account.
      if (d && d.unavailable === true) {
        setState({ ...cleared, notFound: true });
        return;
      }

      // Sentinel: blocked relationship (either direction).
      // isBlocked: true lets the screen show the block UI.
      // blockedTargetId is used by handleUnblock; the screen's loadSocial
      // also independently resolves the direction (iBlockedThem) via getBlockStatus.
      if (d && d.blocked === true) {
        setState({
          ...cleared,
          isBlocked: true,
          blockedTargetId: typeof d.targetId === 'string' ? d.targetId : null,
        });
        return;
      }

      // Sentinel: private profile (passport endpoint returns visibility: "private").
      // Also handles the legacy { private: true } shape for forwards-compat.
      // The server attaches is_friend / friend_request_pending so the client
      // can show the correct CTA without a second round-trip.
      if (d && (d.visibility === 'private' || d.private === true)) {
        const pid: string | null = typeof d.id === 'string' ? d.id : null;
        setState({
          ...cleared,
          isPrivate: true,
          previewProfile: pid ? {
            id: pid,
            handle: d.username ?? null,
            displayName: d.displayName ?? null,
            avatarUrl: d.avatarUrl ?? null,
          } : null,
          isFriend: d.is_friend === true,
          friendRequestPending: d.friend_request_pending === true,
          privateProfileId: pid,
        });
        return;
      }

      const profile = res.data as PublicProfile;
      if (!profile || typeof profile.id !== 'string' || !profile.id) {
        setState({ ...cleared, error: 'Failed to load passport' });
        return;
      }
      // The postcards that were read before stay until the wall has answered for itself.
      const wallStands = (s: PublicPassportState) => again && s.profile?.id === profile.id && !s.postcardsLoading && s.postcardSentinel === null;
      setState((s) => ({ ...cleared, profile, isFriend: d.viewer?.is_friend === true, ...(wallStands(s) ? { postcards: s.postcards } : { postcardsLoading: true }) }));

      const pcRes = await getPublicPostcards(username);
      if (alive) {
        setState((s) => (!pcRes.ok && unanswered(pcRes) && wallStands(s) ? { ...s, notRefreshed: true } : {
          ...s, postcardsLoading: false,
          postcards: pcRes.ok ? (pcRes.data ?? []) : [],
          postcardSentinel: pcRes.ok ? (pcRes.sentinel ?? null) : 'load_failed',
        }));
      }
    }).catch(() => {
      if (alive) setState({ ...cleared, error: 'Failed to load passport' });
    });

    return () => { alive = false; };
  }, [username, target, refreshKey, reload]);

  return shown === target ? state : { ...EMPTY_STATE, reload };
}

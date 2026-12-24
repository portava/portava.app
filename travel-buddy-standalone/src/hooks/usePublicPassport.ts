/**
 * usePublicPassport — loads a public passport by username.
 * Returns { profile, postcards, loading, error, isPrivate, isFriend,
 *           friendRequestPending, notFound, isBlocked, blockedTargetId }.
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
  postcards: PassportPostcard[];
  loading: boolean;
  error: string | null;
  isPrivate: boolean;
  /**
   * Minimal profile stub from the private sentinel — avatar, handle, display
   * name. Populated when isPrivate is true so the locked header can render.
   */
  previewProfile: PrivatePreviewProfile | null;
  /**
   * True when the server confirmed the viewer is already friends with the
   * target.  In this case the private wall should not be shown even if
   * isPrivate is true (defensive guard — server normally returns the full
   * profile for friends).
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
  profile: null, postcards: [], loading: true, error: null,
  isPrivate: false, previewProfile: null, isFriend: false, friendRequestPending: false,
  privateProfileId: null, notFound: false, isBlocked: false, blockedTargetId: null,
  postcardSentinel: null,
};

export function usePublicPassport(username: string): PublicPassportState {
  const [state, setState] = useState<PublicPassportState>({ ...EMPTY_STATE, reload: () => {} });
  const socialVersion = useSocialVersion();
  const scope = usePrivateSurfaceKey();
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
    if (!isRefresh || shown !== target) setState({ ...EMPTY_STATE, reload });
    setShown(target);
    const cleared = { ...EMPTY_STATE, reload, loading: false };

    getPublicPassport(username).then(async (res) => {
      if (!alive) return;
      if (!res.ok) {
        if (res.errorKind === 'not_found') {
          setState({ ...cleared, notFound: true });
        } else {
          const problem = res.message ?? '';
          const hint = problem.includes('redirected') ? 'Unexpected address. Please retry.'
            : problem.includes('timed out') ? 'The request timed out.'
            : problem.includes('Sign in') ? 'Please sign in again.'
            : problem.includes('ended') || problem.includes('changed') ? 'Session changed. Please retry.'
            : res.errorKind === 'network_unreachable' ? 'Check your connection.'
            : 'Failed to load passport';
          setState({ ...cleared, error: hint });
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
        setState({ ...cleared, error: 'The profile response was incomplete.' });
        return;
      }
      setState({ ...cleared, profile });

      const pcRes = await getPublicPostcards(username).catch(() => ({ ok: false as const, data: null, sentinel: null }));
      if (alive) {
        setState((s) => ({
          ...s,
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

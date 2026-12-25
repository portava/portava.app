/**
 * follows service — wraps the API server's follow endpoints.
 */
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { freshToken as freshApiToken } from './apiToken.ts';
import { noteAccessReduced } from './accessRevocation.ts'; import { currentDiscoveryScope, isCurrentDiscoveryRequest, isCurrentDiscoveryScope, viewerKeyForToken } from './discoveryViewerScope.ts'; import { tr } from '../i18n/index.ts';
import type { DiscoveryScope } from './discoveryViewerScope.ts';

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function freshToken(): Promise<string | null> {
  return freshApiToken();
}

function isNetworkError(e: unknown): boolean {
  const m = (e instanceof Error ? e.message : String(e)).toLowerCase();
  return (
    m.includes('failed to fetch') ||
    m.includes('network request failed') ||
    m.includes('err_address_unreachable') ||
    m.includes('networkerror') ||
    m.includes('load failed')
  );
}

export interface FollowResult<T> {
  ok: boolean;
  data: T | null;
  errorKind?: string;
  message?: string;
}

export interface FollowStatus {
  userId: string;
  isFollowing: boolean;
  followsYou: boolean;
  /** null: a private account shows its numbers only to its followers. */
  followersCount: number | null;
  followingCount: number | null;
}

export interface FollowUser {
  id: string;
  handle: string | null;
  name: string | null;
  avatarUrl: string | null;
  since: string;
  followsYou?: boolean;
  youFollow?: boolean;
  /** True when this user is an @Portava Official account. */
  isOfficial?: boolean;
}

/* ---------- Follow ---------- */

// Private profiles may return a connection request or a reciprocal
// friendship. Neither receipt establishes a follow.
interface FollowReceipt {
  following: boolean;
  userId?: string;
  friendRequest?: boolean;
  status?: 'outgoing_pending' | 'friends';
}

// Only a receipt naming this traveler can change what the viewer sees.
// A private connection may already have been reciprocated by the other person.
export function confirmedFollowStatus(userId: string, response: FollowResult<FollowReceipt> | null) {
  const data = response?.ok ? response.data : null;
  if (!userId || !data || data.userId !== userId) return null;
  if (data.following === true && !data.friendRequest && data.status == null) return 'following' as const;
  if (data.following === false && data.friendRequest === true &&
      (data.status === 'outgoing_pending' || data.status === 'friends')) return data.status;
  return null;
}

export async function followUser(userId: string, context?: OwnedApiContext): Promise<FollowResult<FollowReceipt>> {
  if (!isSupabaseConfigured || !apiBase()) {
    return { ok: false, data: null, errorKind: 'config_error' };
  }
  const scope = currentDiscoveryScope();
  const token = context ? null : await freshToken();
  if (!context && !isCurrentDiscoveryRequest(scope, token)) return { ok: false, data: null, errorKind: 'stale_request' };
  if (!context && !token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const path = `/api/users/${encodeURIComponent(userId)}/follow`;
    const res = context ? await fetchOwnedApi(path, { ...context, method: 'POST' }) : await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    return { ok: true, data: await res.json() };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : undefined };
  }
}

/** What to say when following a private account became a connection instead of a follow. */
export const CONNECTED_INSTEAD: Record<'outgoing_pending' | 'friends', [title: string, message: string]> = {
  outgoing_pending: [tr('profile.friendRequestSentTitle'), tr('profile.accountPrivateHaveToAccept')],
  friends: [tr('profile.youAreFriendsNow'), tr('profile.theyHadAlreadySentRequest')],
};

/* ---------- Unfollow ---------- */

export async function unfollowUser(userId: string): Promise<FollowResult<FollowReceipt>> {
  if (!isSupabaseConfigured || !apiBase()) {
    return { ok: false, data: null, errorKind: 'config_error' };
  }
  const token = await freshToken();
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const res = await fetch(`${apiBase()}/api/users/${encodeURIComponent(userId)}/follow`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    noteAccessReduced(userId); return { ok: true, data: await res.json() };  // follower-only bylines must not outlive the follow, cached or in flight
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : undefined };
  }
}

/* ---------- Follow status ---------- */

export async function getFollowStatus(userId: string, context?: OwnedApiContext): Promise<FollowResult<FollowStatus>> {
  if (!isSupabaseConfigured || !apiBase()) {
    return { ok: false, data: null, errorKind: 'config_error' };
  }
  const token = context ? null : await freshToken();
  if (!context && !token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const path = `/api/users/${encodeURIComponent(userId)}/follow-status`;
    const res = context ? await fetchOwnedApi(path, context) : await fetch(
      `${apiBase()}${path}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    return { ok: true, data: await res.json() };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : undefined };
  }
}

/* ---------- My following list ---------- */

export async function getMyFollowing(context?: OwnedApiContext): Promise<FollowResult<FollowUser[]>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind:'config_error' };
  const token = context ? null : await freshToken();
  if (!context && !token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const res = context ? await fetchOwnedApi('/api/me/following', context) : await fetch(`${apiBase()}/api/me/following`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return { ok: false, data: null, errorKind: res.status === 401 ? 'unauthenticated' : 'db_error' }; // a failed read is not an empty list
    const body = await res.json();
    return Array.isArray(body.users) ? { ok:true, data:body.users } : { ok:false, data:null, errorKind:'invalid_response' };
  } catch (e) {
    return { ok: false, data: null, errorKind: isNetworkError(e) ? 'network_unreachable' : 'db_error' };
  }
}

/* ---------- Search users ---------- */

export interface TravelerSearchResult {
  id: string;
  displayName: string | null;
  username: string | null;
  avatarUrl: string | null;
  followerCount: number;
  isFollowing: boolean;
  isPrivate: boolean;
  /** True when the viewer has already sent a follow request to this private account (status = pending). */
  friendRequestPending?: boolean;
  mutualCount?: number;
  reason?: string | null; /** What each " · " part of reason says, whatever its language. */ reasonSignals?: string[];
  /** True when this user holds a verified traveler status. */
  verified?: boolean;
  /** True when this user is an @Portava Official account. */
  isOfficial?: boolean;
  identityBadge?: { tier: 'id' | 'id_selfie' } | null;
}

export interface SearchUsersRequest {
  owner?: OwnedApiContext['owner'];
  signal: AbortSignal;
  isCurrent: () => boolean;
  scope: DiscoveryScope;
}

export async function searchUsers(query: string, limit = 20, request?: SearchUsersRequest): Promise<FollowResult<TravelerSearchResult[]>> {
  const isCurrent = () => !request || (!request.signal.aborted && request.isCurrent() && isCurrentDiscoveryScope(request.scope));
  const stale: FollowResult<TravelerSearchResult[]> = { ok: false, data: null, errorKind: 'stale_request' };
  if (!isCurrent()) return stale;
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const token = request?.owner ? null : await freshToken();
  if (!isCurrent()) return stale;
  if (!token && !request?.owner) return { ok: false, data: null, errorKind: 'unauthenticated' };
  if (request && token && request.scope.viewer !== viewerKeyForToken(token)) return stale;

  const q = encodeURIComponent(query.trim());
  if (!q) return { ok: true, data: [] };

  try {
    const res = request?.owner ? await fetchOwnedApi(`/api/users/search?q=${q}&limit=${limit}`, { ...request, isCurrent }) : await fetch(
      `${apiBase()}/api/users/search?q=${q}&limit=${limit}`,
      { headers: { Authorization: `Bearer ${token}` }, ...(request ? { signal: request.signal } : {}) },
    );
    if (!isCurrent()) return stale;
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (!isCurrent()) return stale;
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    const body = await res.json();
    if (!isCurrent()) return stale;
    if ((body as any)?.refusal) return { ok: false, data: null, errorKind: (body as any).refusal.class ?? 'refused', message: (body as any).refusal.code }; if (!Array.isArray((body as any)?.users)) return { ok: false, data: null, errorKind: 'malformed_response' }; return { ok: true, data: body.users }; // census-discovery §106 (tm-people): a refusal (the search stop) or a body with no list is a failed read, never "nobody matched"
  } catch (e) {
    if (!isCurrent()) return stale;
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : undefined };
  }
}

/* ---------- Suggested travelers (follow-back candidates) ---------- */

export async function clearSuggestionsSeen(): Promise<FollowResult<{ cleared: boolean }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const scope = currentDiscoveryScope();
  const token = await freshToken();
  if (!isCurrentDiscoveryRequest(scope, token)) return { ok: false, data: null, errorKind: 'stale_request' };
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const res = await fetch(`${apiBase()}/api/users/suggestions/seen`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error' };
    }
    return { ok: true, data: { cleared: true } };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error' };
  }
}

export async function getSuggestedTravelers(limit = 10): Promise<FollowResult<TravelerSearchResult[]>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const scope = currentDiscoveryScope();
  const token = await freshToken();
  if (!isCurrentDiscoveryRequest(scope, token)) return { ok: false, data: null, errorKind: 'stale_request' };
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const res = await fetch(
      `${apiBase()}/api/users/suggestions?limit=${limit}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    const body = await res.json();
    if (!Array.isArray((body as any)?.users)) return { ok: false, data: null, errorKind: 'malformed_response' }; return { ok: true, data: body.users }; // §106 (tm-people): a body with no list is not "no suggestions"
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : undefined };
  }
}

/* ---------- My follow requests (incoming, pending) ---------- */

export interface FollowRequest {
  /** The friend_requests row ID — required for accept/decline calls. */
  requestId: string;
  /** The requesting user's profile ID. */
  requesterId: string;
  handle: string | null;
  name: string | null;
  avatarUrl: string | null;
  requestedAt: string;
}

/**
 * Returns pending incoming follow requests for private-account owners.
 * Backed by GET /api/me/friend-requests/incoming (existing endpoint).
 */
export async function getMyFollowRequests(): Promise<FollowResult<FollowRequest[]>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: true, data: [] };
  const token = await freshToken();
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const res = await fetch(`${apiBase()}/api/me/friend-requests/incoming`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    const body = await res.json();
    // Reshape from friend-request format to FollowRequest
    const requests: FollowRequest[] = (body.requests ?? []).map((r: any) => ({
      requestId: r.requestId,
      requesterId: r.user?.id ?? '',
      handle: r.user?.handle ?? null,
      name: r.user?.name ?? null,
      avatarUrl: r.user?.avatarUrl ?? null,
      requestedAt: r.createdAt,
    }));
    return { ok: true, data: requests };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : undefined };
  }
}

/**
 * Accept or decline an incoming follow request.
 * Uses the existing POST /api/friend-requests/:requestId/accept|decline endpoints.
 */
export async function respondToFollowRequest(
  requestId: string,
  action: 'accept' | 'decline',
): Promise<FollowResult<{ status: string }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const token = await freshToken();
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const res = await fetch(
      `${apiBase()}/api/friend-requests/${encodeURIComponent(requestId)}/${action}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    return { ok: true, data: await res.json() };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : undefined };
  }
}

/* ---------- Mutual follows (people viewer follows who also follow the target) ---------- */

export interface MutualFollowUser {
  id: string;
  handle: string | null;
  /** Real name, only for a person who opted in to showing it; otherwise null. */
  displayName: string | null;
  avatarUrl: string | null;
  verified?: boolean;
}

/**
 * Returns up to 20 users that both the current viewer and the target profile follow —
 * i.e. (viewer follows them) AND (they follow targetUserId).
 * Queries Supabase directly. Returns [] when there are none (or nobody is signed
 * in) and null when that could not be read: a failed read is not an empty list.
 *
 * Names are the exception: they come from GET /api/me/following, which has
 * already applied the show_real_name opt-in. RLS lets people read only their
 * own setting, so this client cannot apply the rule itself. With no answer
 * from the API every name is withheld and the list still shows handles.
 */
export async function getMutualFollows(targetUserId: string): Promise<MutualFollowUser[] | null> {
  if (!isSupabaseConfigured) return [];
  try {
    const { data: { user }, error: e0 } = await supabase.auth.getUser();
    if (!user) return e0 ? null : [];
    const viewerUserId = user.id;
    if (viewerUserId === targetUserId) return [];

    // Step 1: IDs the viewer follows — capped at 200 to stay within PostgREST's
    // IN-clause URL-length limits. Users following more than 200 people may see
    // a partial mutual list (mutuals outside the first 200 are not shown), but
    // this is far preferable to silently returning [] for everyone above the cap.
    const { data: viewerFollowing, error: e1 } = await supabase
      .from('user_follows')
      .select('following_id')
      .eq('follower_id', viewerUserId)
      .order('created_at', { ascending: false }) // the same 200 /api/me/following names
      .limit(200);
    if (e1 || !viewerFollowing) return null;
    if (viewerFollowing.length === 0) return [];

    const viewerFollowingIds = viewerFollowing.map((r) => r.following_id as string);

    // Step 2: which of those also follow the target
    const { data: mutualRows, error: e2 } = await supabase
      .from('user_follows')
      .select('follower_id')
      .eq('following_id', targetUserId)
      .in('follower_id', viewerFollowingIds)
      .limit(20);
    if (e2 || !mutualRows) return null;
    if (mutualRows.length === 0) return [];

    const mutualIds = mutualRows.map((r) => r.follower_id as string);

    // Step 3: fetch profile info for those users, and the names they agreed to show
    const [{ data: profiles, error: e3 }, following] = await Promise.all([
      supabase.from('profiles').select('id, handle, avatar_url, verified').in('id', mutualIds),
      getMyFollowing().catch(() => null),
    ]);
    if (e3 || !profiles) return null;
    const shownNames = new Map(following?.data?.map((u) => [u?.id, u?.name]));

    return profiles.map((p: any) => ({
      id: p.id as string,
      handle: (p.handle as string | null) ?? null,
      displayName: shownNames.get(p.id) ?? null,
      avatarUrl: (p.avatar_url as string | null) ?? null,
      verified: (p.verified as boolean) ?? false,
    }));
  } catch {
    return null;
  }
}

/* ---------- My followers list ---------- */

export async function getMyFollowers(context?: OwnedApiContext): Promise<FollowResult<FollowUser[]>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind:'config_error' };
  const token = context ? null : await freshToken();
  if (!context && !token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const res = context ? await fetchOwnedApi('/api/me/followers', context) : await fetch(`${apiBase()}/api/me/followers`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return { ok: false, data: null, errorKind: res.status === 401 ? 'unauthenticated' : 'db_error' }; // a failed read is not an empty list
    const body = await res.json();
    return Array.isArray(body.users) ? { ok:true, data:body.users } : { ok:false, data:null, errorKind:'invalid_response' };
  } catch (e) {
    return { ok: false, data: null, errorKind: isNetworkError(e) ? 'network_unreachable' : 'db_error' };
  }
}

/* ---------- Any user's followers / following (public, read-only) ---------- */

export async function getUserFollowers(userId: string): Promise<FollowResult<FollowUser[]>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind:'config_error' };
  try {
    const token = await freshToken();
    const res = await fetch(`${apiBase()}/api/users/${encodeURIComponent(userId)}/followers`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) return { ok: false, data: null, errorKind: res.status === 401 ? 'unauthenticated' : 'db_error' }; // a failed read is not an empty list
    const body = await res.json();
    return Array.isArray(body.users) ? { ok:true, data:body.users } : { ok:false, data:null, errorKind:'invalid_response' };
  } catch (e) {
    return { ok: false, data: null, errorKind: isNetworkError(e) ? 'network_unreachable' : 'db_error' };
  }
}

export async function getUserFollowing(userId: string): Promise<FollowResult<FollowUser[]>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind:'config_error' };
  try {
    const token = await freshToken();
    const res = await fetch(`${apiBase()}/api/users/${encodeURIComponent(userId)}/following`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) return { ok: false, data: null, errorKind: res.status === 401 ? 'unauthenticated' : 'db_error' }; // a failed read is not an empty list
    const body = await res.json();
    return Array.isArray(body.users) ? { ok:true, data:body.users } : { ok:false, data:null, errorKind:'invalid_response' };
  } catch (e) {
    return { ok: false, data: null, errorKind: isNetworkError(e) ? 'network_unreachable' : 'db_error' };
  }
}

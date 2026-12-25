/**
 * Hashtag mobile service — fetch metadata, follow/unfollow, feed, and user preview.
 */
import { captureMessagingOwnerRequest, messagingOwnerToken } from './messagingOwnerRequest.ts';
import { freshToken as freshApiToken } from './apiToken.ts';
import { currentDiscoveryScope, isCurrentDiscoveryRequest, VIEWER_CHANGED_ERROR } from './discoveryViewerScope.ts';
import { serviceFailure, thrownFailure } from './serviceFailure.ts'; import { tr } from '../i18n/index.ts';

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function freshToken(): Promise<string | null> {
  try {
    return freshApiToken();
  } catch {
    return null;
  }
}

async function apiGet<T>(path: string): Promise<{ ok: boolean; data?: T; error?: string; status?: number }> {
  const scope = currentDiscoveryScope();
  const token = await freshToken();
  if (!isCurrentDiscoveryRequest(scope, token)) return { ok: false, error: VIEWER_CHANGED_ERROR };
  if (!token) return { ok: false, error: tr('discovery.notAuthenticated') };
  try {
    const res = await fetch(`${apiBase()}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, status: res.status, error: serviceFailure('hashtag', res, (body as any)?.message, tr('discovery.couldNotCompleteRequest')) };
    }
    const data = await res.json() as T;
    return isCurrentDiscoveryRequest(scope, token) ? { ok: true, data } : { ok: false, error: VIEWER_CHANGED_ERROR };
  } catch (err) {
    return { ok: false, error: thrownFailure('hashtag', err) };
  }
}

async function apiPost<T>(path: string): Promise<{ ok: boolean; data?: T; error?: string }> {
  const owner = captureMessagingOwnerRequest();
  const token = owner && await messagingOwnerToken(owner);
  if (!token) return { ok: false, error: tr('discovery.notAuthenticated') };
  try {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: serviceFailure('hashtag', res, (body as any)?.message, tr('discovery.couldNotCompleteRequest')) };
    }
    return { ok: true, data: (await res.json()) as T };
  } catch (err) {
    return { ok: false, error: thrownFailure('hashtag', err) };
  }
}

async function apiPostJson<T>(path: string, body: unknown): Promise<{ ok: boolean; data?: T; error?: string }> {
  const owner = captureMessagingOwnerRequest();
  const token = owner && await messagingOwnerToken(owner);
  if (!token) return { ok: false, error: tr('discovery.notAuthenticated') };
  try {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      return { ok: false, error: serviceFailure('hashtag', res, (b as any)?.message, tr('discovery.couldNotCompleteRequest')) };
    }
    return { ok: true, data: (await res.json()) as T };
  } catch (err) {
    return { ok: false, error: thrownFailure('hashtag', err) };
  }
}

async function apiDelete<T>(path: string): Promise<{ ok: boolean; data?: T; error?: string }> {
  const owner = captureMessagingOwnerRequest();
  const token = owner && await messagingOwnerToken(owner);
  if (!token) return { ok: false, error: tr('discovery.notAuthenticated') };
  try {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: serviceFailure('hashtag', res, (body as any)?.message, tr('discovery.couldNotCompleteRequest')) };
    }
    return { ok: true, data: (await res.json()) as T };
  } catch (err) {
    return { ok: false, error: thrownFailure('hashtag', err) };
  }
}

// ── Types ──────────────────────────────────────────────────────────────────────

export interface HashtagMeta {
  id: string;
  slug: string;
  name: string;
  usageCount: number;
  isFollowing: boolean;
  /** Most-active city for this hashtag in the last 30 days (null if no geo-tagged usage). */
  topCity: string | null;
  createdAt: string;
}

export type FeedTab = 'top' | 'recent' | 'events' | 'people' | 'places' | 'circles' | 'trips';
export type FeedScope = 'global' | 'city' | 'nearby';

export interface FeedPostItem {
  id: string; type: 'post'; content: string; mediaUrls: string[];
  createdAt: string; likeCount: number; commentCount: number;
  author: { id: string; handle: string; name: string; avatarUrl: string | null } | null;
  /** Saved @mention annotations — whitelist for RichText rendering. */
  tags: Array<{ type: 'user' | 'event' | 'place'; id: string; matchToken: string; startChar: number; endChar: number; isBlocked?: boolean; isDeleted?: boolean }>;
  /** Saved #hashtag annotations — whitelist for RichText rendering. */
  hashtagUsages: Array<{ slug: string; hashtagId: string; startChar: number; endChar: number; isBlocked?: boolean }>;
}
export interface FeedUserItem {
  id: string; type: 'user'; handle: string; name: string | null; avatarUrl: string | null;
}
export interface FeedPlaceItem {
  id: string; type: 'place'; name: string; city: string | null;
  placeType: string | null; imageUrl: string | null;
}
export interface FeedTripItem {
  id: string; type: 'trip'; name: string; destination: string | null; status: string;
}
export interface FeedCircleItem { id: string; type: 'circle'; name: string; }
export interface FeedEventItem {
  id: string; type: 'event'; name: string;
  location: string | null; startAt: string | null; endAt: string | null; timezone?: string | null;
}
export type FeedItem =
  | FeedPostItem | FeedUserItem | FeedPlaceItem
  | FeedTripItem | FeedCircleItem | FeedEventItem;

export interface HashtagFeedResponse {
  items: FeedItem[];
  hasMore: boolean;
  /** ISO timestamp of the oldest usage row in this page; pass as `before` for the next page. */
  nextCursor: string | null;
  tab: FeedTab;
  scope: FeedScope;
}

export interface UserPreview {
  id: string; handle: string; name: string | null;
  avatarUrl: string | null; bio: string | null;
  followersCount: number; isFollowing: boolean;
}

// ── API calls ──────────────────────────────────────────────────────────────────

type HashtagTarget = string | { slug: string; id: string };

export function savedHashtagTarget(slug: unknown, id: unknown) {
  if (typeof slug !== 'string' || !/^[a-z0-9]{2,64}$/.test(slug)) return null;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  return { slug, id };
}

function hashtagPath(target: HashtagTarget) {
  return typeof target === 'string'
    ? `/api/hashtags/${encodeURIComponent(target)}`
    : `/api/hashtags/${encodeURIComponent(target.slug)}/by-id/${encodeURIComponent(target.id)}`;
}

export async function getHashtag(target: HashtagTarget) {
  return apiGet<HashtagMeta>(hashtagPath(target));
}

export interface FollowedHashtag { id: string; slug: string; name: string; usageCount: number }

/** The hashtags I follow, the last one followed first. A tag that no longer exists comes without its row and is left out. */
export async function getFollowedHashtags(): Promise<{ ok: boolean; data?: FollowedHashtag[]; error?: string }> {
  const res = await apiGet<{ follows: Array<{ hashtag: FollowedHashtag | null }> }>('/api/me/hashtag-follows');
  if (!res.ok || !Array.isArray(res.data?.follows)) return { ok: false, error: res.error };
  return { ok: true, data: res.data.follows.flatMap((row) => (row?.hashtag?.slug ? [row.hashtag] : [])) };
}

export async function followHashtag(target: HashtagTarget) {
  return apiPost<{ ok: boolean; following: boolean }>(
    `${hashtagPath(target)}/follow`,
  );
}

export async function unfollowHashtag(target: HashtagTarget) {
  return apiDelete<{ ok: boolean; following: boolean }>(
    `${hashtagPath(target)}/follow`,
  );
}

export async function getHashtagFeed(
  target: HashtagTarget,
  tab: FeedTab,
  scope: FeedScope,
  city?: string | null,
  before?: string | null,
  limit = 20,
) {
  const qs = new URLSearchParams({ tab, scope, limit: String(limit) });
  if (city) qs.set('city', city);
  if (before) qs.set('before', before);
  return apiGet<HashtagFeedResponse>(
    `${hashtagPath(target)}/feed?${qs}`,
  );
}

export async function getUserByHandle(handle: string) {
  return apiGet<UserPreview>(`/api/users/by-handle/${encodeURIComponent(handle)}`);
}

// ── Trending hashtags ──────────────────────────────────────────────────────────

export interface TrendingHashtag {
  id: string;
  slug: string;
  name: string;
  usageCount: number;
  trendingScore: number;
}

export async function getTrendingHashtags(
  scope: 'global' | 'city' = 'city',
  city?: string | null,
) {
  const qs = new URLSearchParams({ scope });
  if (city) qs.set('city_id', city);
  return apiGet<{ trending: TrendingHashtag[]; scope: string; city: string | null }>(
    `/api/hashtags/trending?${qs}`,
  );
}

// ── Hashtag reporting ──────────────────────────────────────────────────────────

export type HashtagReportReason = 'spam' | 'misleading' | 'abusive';

export async function reportHashtag(target: HashtagTarget, reason: HashtagReportReason) {
  return apiPostJson<{ ok: boolean }>(
    `${hashtagPath(target)}/report`,
    { reason },
  );
}

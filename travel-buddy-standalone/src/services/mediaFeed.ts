/**
 * mediaFeed service — authenticated client for the Watch-mode feed API.
 *
 * All requests use EXPO_PUBLIC_API_BASE_URL + a fresh Supabase bearer token,
 * matching the pattern used by follows.ts and other service modules.
 *
 * Adapts the server's canonical MediaFeedItem shape to the UI MediaFeedItem
 * type (videoUrl / posterUrl / likeCount / likedByMe / etc.).
 */

// ── Token seam (test isolation) ───────────────────────────────────────────────
// apiToken.ts imports @supabase/supabase-js which chains to react-native; that
// prevents the file from loading under `node --import tsx/esm`. Use a lazy
// dynamic import so node:test runs never trigger that chain.

let _testToken: string | null = null;

/** Inject a static token for node:test runs. Bypasses Supabase entirely. */
export function _setTestFreshToken(token: string): void { _testToken = token; }
/** Remove the injected token. Always call in afterEach. */
export function _clearTestFreshToken(): void { _testToken = null; }

async function freshToken(): Promise<string | null> {
  if (_testToken !== null) return _testToken;
  // Lazy import so react-native is never required when a test token is set.
  const { freshToken: _freshTokenReal } = await import('./apiToken.ts');
  return _freshTokenReal();
}
import { isPrivateMediaRefOf } from './playbackUri.ts';
import type { OwnedApiContext } from './ownedApiRequest.ts';
import type {
  MediaFeedItem,
  WatchFeedPage,
  WatchFeedType,
  MediaFeedPlace,
  MediaFeedLinkedEntity,
  MediaGridItem,
  GridFeedPage,
  GridFilter,
} from '../types/media.ts'; import { tr, errorText } from '../i18n/index.ts';

// ── API base URL ──────────────────────────────────────────────────────────────

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

// Feed photos can arrive as authenticated relay links. Native image loaders
// cannot supply the session to this route. Give the existing image signer the
// same bucket/key that the upload returned, scoped to our configured API.
function feedImageRef(uri: string | null | undefined): string | null {
  const relay = '/api/media/file/';
  if (!uri || !uri.includes(relay)) return uri ?? null;
  try {
    let path: string;
    if (uri.startsWith(relay)) {
      path = uri.split(/[?#]/, 1)[0];
    } else {
      const url = new URL(uri);
      if (url.origin !== new URL(apiBase()).origin || url.username || url.password) return uri;
      path = url.pathname;
    }
    if (!path.startsWith(relay)) return uri;
    const ref = decodeURIComponent(path.slice(relay.length));
    return isPrivateMediaRefOf(ref) && !ref.includes('..') ? ref : null;
  } catch {
    return uri.startsWith(relay) ? null : uri;
  }
}

// ── Server-side types (subset we care about) ──────────────────────────────────

interface ServerMediaItem {
  id: string;
  type: 'image' | 'video';
  url: string;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  sortOrder: number;
}

interface ServerCreator {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  isPrivate: boolean;
  isVerified: boolean;
  followersCount: number | null;
  followingCount: number | null;
  bio: string | null;
}

interface ServerStats {
  viewCount: number;
  likeCount: number | null;
  saveCount: number | null;
  commentCount: number | null;
  stampItCount?: number | null;
}

interface ServerLocation {
  name: string | null;
  city: string | null;
  country: string | null;
  lat?: number | null;
  lng?: number | null;
}

interface ServerViewerState {
  hasLiked: boolean | null;
  hasSaved: boolean | null;
  isFollowingCreator: boolean | null;
  hasFollowRequestPending: boolean | null;
}

interface ServerLinkedEntity {
  type: 'event' | 'trip';
  id: string;
  title: string;
  isPrivate: boolean;
  coverImageUrl: string | null;
  ownerDisplayName: string | null;
  ownerUsername: string | null;
}

interface ServerFeedItem {
  id: string;
  sourceType: 'post' | 'memory' | 'story';
  sourceId: string;
  caption: string | null;
  tags: string[];
  createdAt: string;
  creator: ServerCreator;
  media: ServerMediaItem[];
  stats: ServerStats;
  location: ServerLocation | null;
  viewerState: ServerViewerState;
  privacy: { isPrivate: boolean };
  moderation: { status: string };
  linkedEntity: ServerLinkedEntity | null;
  /** Set when the post was GPS-verified at the tagged place at upload time. */
  locationVerified?: boolean; feedback?: MediaFeedItem['feedback'];
}

interface ServerFeedPage {
  failedSources?: string[];
  items: ServerFeedItem[];
  nextCursor: string | null;
  sessionId: string;
}

// ── Response adapter ──────────────────────────────────────────────────────────

function adaptLocation(loc: ServerLocation | null): MediaFeedPlace | null {
  if (!loc) return null;
  const name = loc.name ?? loc.city ?? loc.country;
  if (!name) return null;
  return {
    // No structured place ID from the feed API; navigation uses name-based lookup.
    name,
    city: loc.city,
    country: loc.country,
    lat: loc.lat ?? null,
    lng: loc.lng ?? null,
  };
}

function adaptLinkedEntity(ent: ServerLinkedEntity | null): MediaFeedLinkedEntity | null {
  if (!ent) return null;
  return {
    kind: ent.type, // 'event' | 'trip' — both valid LinkedEntityKind values
    id: ent.id,
    label: ent.title,
  };
}

/**
 * Maps a server-side MediaFeedItem to the UI MediaFeedItem shape.
 *
 * Video selection: first `video` media item by sortOrder.
 * Poster: video thumbnailUrl → first image url → null.
 */
export function mapServerFeedItem(raw: ServerFeedItem): MediaFeedItem {
  const sorted = [...(raw.media ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
  const firstVideo = sorted.find((m) => m.type === 'video');
  const firstImage = sorted.find((m) => m.type === 'image');

  // Items without a video URL are filtered before this point by the server,
  // but guard anyway so the UI never receives an empty string.
  const videoUrl = firstVideo?.url ?? '';
  const posterUrl = feedImageRef(firstVideo?.thumbnailUrl ?? firstImage?.url);

  return {
    id: raw.id,
    videoUrl,
    posterUrl,
    duration: firstVideo?.durationSeconds ?? null,
    creator: {
      id: raw.creator.id,
      displayName: raw.creator.displayName,
      username: raw.creator.username,
      avatarUrl: raw.creator.avatarUrl,
      isFollowing: raw.viewerState.isFollowingCreator,
      verified: raw.creator.isVerified,
    },
    caption: raw.caption ?? '',
    hashtags: raw.tags ?? [],
    place: adaptLocation(raw.location),
    linkedEntity: adaptLinkedEntity(raw.linkedEntity),
    // Audio label: not yet in the server shape; placeholder for future field.
    audioLabel: null,
    likeCount: raw.stats.likeCount,
    commentCount: raw.stats.commentCount,
    saveCount: raw.stats.saveCount,
    likedByMe: raw.viewerState.hasLiked,
    savedByMe: raw.viewerState.hasSaved,
    stampItCount: raw.stats.stampItCount === undefined ? 0 : raw.stats.stampItCount, // absent (legacy) = 0; null = unread (census-media §47), never 0
    locationVerified: raw.locationVerified ?? false,
    featuredByPortava: (raw as any).featuredByPortava ?? null, feedback: raw.feedback,
  };
}

// ── Network error helper ──────────────────────────────────────────────────────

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

// ── Public API ────────────────────────────────────────────────────────────────

export interface FeedServiceResult {
  ok: boolean;
  data: WatchFeedPage | null;
  errorKind?: GridFeedServiceResult['errorKind'];
  message?: string;
}

// Keep one cursor history per feed session. Call only after verifying the
// response owner. Empty and overlapping batches wait for explicit continuation.
export function trackMediaWindow<T extends { id: string }>(
  history: { seenIds: Set<string>; issuedCursors: Set<string> },
  items: T[], cursor: string | null,
) {
  const added = items.filter(item => {
    if (history.seenIds.has(item.id)) return false;
    history.seenIds.add(item.id);
    return true;
  });
  const repeated = !!cursor && history.issuedCursors.has(cursor);
  if (cursor) history.issuedCursors.add(cursor);
  return { added, nextCursor: repeated ? null : cursor, manual: added.length === 0,
    error: repeated ? tr('media.refreshPostsToContinue') : null };
}

// Watch also names unavailable optional counts and ranking inputs. Retain
// those nullable fields, but do not display unchecked audience or hide data.
const watchGates = new Set(['blocks', 'profiles', 'user_mutes', 'post_hides', 'post_destination_references', 'user_follows']);

function checkMediaWindow(
  body: { sessionId: string; nextCursor: string | null; failedSources?: string[] },
  sessionId: string | undefined, surface: 'watch' | 'grid',
): { ok: false; data: null; errorKind: 'eligibility' | 'cursor'; message: string } | undefined {
  const failed = body.failedSources;
  if ((sessionId && body.sessionId !== sessionId) ||
      (failed != null && (!Array.isArray(failed) || failed.some(source =>
        typeof source !== 'string' || surface === 'grid' || watchGates.has(source))))) {
    return { ok: false, data: null, errorKind: 'eligibility', message: tr('media.couldNotVerifyThesePosts') };
  }
  if (body.nextCursor != null && typeof body.nextCursor !== 'string') {
    return { ok: false, data: null, errorKind: 'cursor', message: tr('media.refreshPostsToContinue') };
  }
}

// ── Grid feed service ─────────────────────────────────────────────────────────

export interface GridFeedServiceResult {
  ok: boolean;
  data: GridFeedPage | null;
  errorKind?: 'network' | 'auth' | 'server' | 'unknown' | 'eligibility' | 'cursor';
  message?: string;
}

export interface FetchGridFeedParams {
  filter?: GridFilter;
  cursor?: string;
  sessionId?: string;
  limit?: number;
  /** Viewer latitude — passed when filter=nearby so the API can radius-filter. */
  lat?: number;
  /** Viewer longitude — passed when filter=nearby so the API can radius-filter. */
  lng?: number;
}

/**
 * Fetch one page of the Grid feed.
 *
 * The server returns lightweight MediaGridItem objects — no captions, full
 * profiles, event/trip objects, or raw coordinates. This service passes them
 * through as-is since no adaptation is required (they already match the
 * UI type shape).
 *
 * Returns a typed result; never throws.
 */
export async function fetchGridFeed(
  params: FetchGridFeedParams,
  context: import('./ownedApiRequest.ts').OwnedApiContext = {},
  send?: typeof import('./ownedApiRequest.ts').fetchOwnedApi,
): Promise<GridFeedServiceResult> {
  try {
    const qs = new URLSearchParams({
      mode: 'grid',
      filter: params.filter ?? 'all',
      sessionId: params.sessionId ?? '',
      limit: String(params.limit ?? 20),
    });
    if (params.cursor) qs.set('cursor', params.cursor);
    if (params.lat != null) qs.set('lat', String(params.lat));
    if (params.lng != null) qs.set('lng', String(params.lng));

    const path = `/api/media/feed?${qs.toString()}`;
    const res = _testToken !== null
      ? await fetch(`${apiBase()}${path}`, { headers: { Authorization: `Bearer ${_testToken}` } })
      : await (send ?? (await import('./ownedApiRequest.ts')).fetchOwnedApi)(path, context);

    if (res.status === 401 || res.status === 403) {
      return { ok: false, data: null, errorKind: 'auth', message: tr('media.unauthorized') };
    }

    if (params.cursor && (res.status === 400 || res.status === 410)) {
      return { ok: false, data: null, errorKind: 'cursor', message: tr('media.refreshPostsToContinue') };
    }

    if (!res.ok) {
      return {
        ok: false,
        data: null,
        errorKind: 'server',
        message: `HTTP ${res.status}`,
      };
    }

    const body: { items: MediaGridItem[]; nextCursor: string | null; sessionId: string; failedSources?: string[] } =
      await res.json();

    const issue = checkMediaWindow(body, params.sessionId, 'grid');
    if (issue) return issue;

    const page: GridFeedPage = {
      items: body.items.map(item => ({
        ...item,
        posterUrl: feedImageRef(item.posterUrl),
        thumbnailUrl: feedImageRef(item.thumbnailUrl),
      })),
      nextCursor: body.nextCursor,
      sessionId: body.sessionId,
    };

    return { ok: true, data: page };
  } catch (err) {
    if (isNetworkError(err)) {
      return { ok: false, data: null, errorKind: 'network', message: tr('common.networkError') };
    }
    return {
      ok: false,
      data: null,
      errorKind: 'unknown',
      message: errorText(err, tr('media.unknownError')),
    };
  }
}

// ── Single-item fetch ─────────────────────────────────────────────────────────

export interface MediaFeedItemResult {
  ok: boolean;
  data: MediaFeedItem | null;
  errorKind?: 'network' | 'auth' | 'server' | 'not_found' | 'unknown';
  message?: string;
}

/**
 * Fetch a single Watch-feed item by post ID.
 *
 * Calls GET /api/media/:id and adapts the server shape (including
 * stats.stampItCount) to the UI MediaFeedItem type.
 */
export async function fetchMediaFeedItemById(
  id: string,
): Promise<MediaFeedItemResult> {
  const token = await freshToken();
  if (!token) {
    return { ok: false, data: null, errorKind: 'auth', message: tr('media.notAuthenticated') };
  }

  try {
    const res = await fetch(`${apiBase()}/api/media/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (res.status === 401 || res.status === 403) {
      return { ok: false, data: null, errorKind: 'auth', message: tr('media.unauthorized') };
    }
    if (res.status === 404) {
      return { ok: false, data: null, errorKind: 'not_found', message: tr('media.notFound') };
    }
    if (!res.ok) {
      return { ok: false, data: null, errorKind: 'server', message: `HTTP ${res.status}` };
    }

    const body: { item?: ServerFeedItem } = await res.json();
    if (!body.item) {
      return { ok: false, data: null, errorKind: 'server', message: tr('media.malformedResponse') };
    }
    return { ok: true, data: mapServerFeedItem(body.item) };
  } catch (err) {
    if (isNetworkError(err)) {
      return { ok: false, data: null, errorKind: 'network', message: tr('common.networkError') };
    }
    return {
      ok: false,
      data: null,
      errorKind: 'unknown',
      message: errorText(err, tr('media.unknownError')),
    };
  }
}

export interface FetchFeedParams extends OwnedApiContext {
  planningCity?: string;
  planningTrip?: string;
  feedType: WatchFeedType;
  cursor?: string | null;
  sessionId?: string;
  limit?: number;
}

/**
 * Fetch one page of the Watch fullscreen feed.
 * Returns a typed result; never throws.
 */
export async function fetchWatchFeed(
  params: FetchFeedParams,
  send?: typeof import('./ownedApiRequest.ts').fetchOwnedApi,
): Promise<FeedServiceResult> {
  try {
    const qs = new URLSearchParams({
      mode: 'fullscreen',
      feedType: params.feedType,          // 'for_you' | 'following' — underscore form per API contract
      sessionId: params.sessionId ?? '',
      limit: String(params.limit ?? 20),
    });
    if (params.feedType === 'for_you' && params.planningTrip) qs.set('planningTrip',params.planningTrip);
    if (params.feedType === 'for_you' && params.planningCity) qs.set('planningCity', params.planningCity);
    if (params.cursor) qs.set('cursor', params.cursor);

    // The initiating owner survives token refresh and response decoding. The
    // existing explicit node-test token seam remains isolated from native SDKs.
    const path = `/api/media/feed?${qs.toString()}`;
    const res = _testToken !== null
      ? await fetch(`${apiBase()}${path}`, { headers: { Authorization: `Bearer ${_testToken}` } })
      : await (send ?? (await import('./ownedApiRequest.ts')).fetchOwnedApi)(path, {
        owner: params.owner, signal: params.signal, isCurrent: params.isCurrent,
      });

    if (res.status === 401 || res.status === 403) {
      return { ok: false, data: null, errorKind: 'auth', message: tr('media.unauthorized') };
    }

    if (params.cursor && (res.status === 400 || res.status === 410)) {
      return { ok: false, data: null, errorKind: 'cursor', message: tr('media.refreshVideosToContinue') };
    }

    if (!res.ok) {
      return {
        ok: false,
        data: null,
        errorKind: 'server',
        message: `HTTP ${res.status}`,
      };
    }

    const body: ServerFeedPage = await res.json();
    const issue = checkMediaWindow(body, params.sessionId, 'watch');
    if (issue) return issue;

    const page: WatchFeedPage = {
      items: (body.items ?? []).map(mapServerFeedItem),
      nextCursor: body.nextCursor,
      sessionId: body.sessionId,
    };

    return { ok: true, data: page };
  } catch (err) {
    if (isNetworkError(err)) {
      return { ok: false, data: null, errorKind: 'network', message: tr('common.networkError') };
    }
    return {
      ok: false,
      data: null,
      errorKind: 'unknown',
      message: errorText(err, tr('media.unknownError')),
    };
  }
}

import { withServiceRequest } from './serviceRequest.ts';
/**
 * Stamps service — typed wrappers for the new stamp API endpoints.
 * Re-exports shared types + functions from passportStamps.ts and
 * adds new endpoints: getRecentStamps, getMyProgress, toggleDisplayOnPassport.
 */
export {
  getMyPassportStamps as getMyStamps,
  getUserStampsByUsername,
  getMyPassportStamps,
} from './passportStamps.ts';

export type {
  PassportStampNew,
  StampDefinition,
  StampVisibility,
} from './passportStamps.ts';

/** Visibility values used by the new /api/stamps/* endpoints (v2). */
export type NewStampVisibility = 'public' | 'friends_only' | 'private';

import { captureMessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';
import type { PassportStampNew, StampDefinition } from './passportStamps.ts';
import { freshToken as freshApiToken } from './apiToken.ts'; import { tr, errorText } from '../i18n/index.ts';

type ApiResult<T> = { ok: true; data: T } | { ok: false; message: string };

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

/** Test seam — set to a non-null string to bypass Supabase auth in tests. */
let _testAuthToken: string | null = null;
export function _setTestAuthToken(t: string | null): void { _testAuthToken = t; }

async function freshToken(): Promise<string | null> {
  if (_testAuthToken !== null) return _testAuthToken;
  return freshApiToken();
}

async function apiGet<T>(path: string): Promise<ApiResult<T>> {
  return withServiceRequest<ApiResult<T>>(async (request) => {
    const token = await request.token(freshToken);
    if (!token) return { ok: false, message: tr('profile.notAuthenticated') };
    try {
      const res = await request.fetch(`${apiBase()}/api${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        return { ok: false, message: (body as any)?.message ?? `API ${res.status}` };
      }
      return { ok: true, data: await res.json() };
    } catch (e) {
      return { ok: false, message: errorText(e, tr('common.networkError')) };
    }

  }).catch((e: unknown): ApiResult<T> => { return { ok: false, message: errorText(e, tr('common.networkError')) }; });
}

function mapDefinition(d: any): StampDefinition | null {
  if (!d) return null;
  return {
    slug:        d.slug ?? '',
    name:        d.name ?? '',
    iconUrl:     d.icon_url ?? d.iconUrl ?? null,
    rarity:      d.rarity ?? 'common',
    stampType:   d.stamp_type ?? d.stampType ?? 'city',
    category:    d.category ?? null,
    description: d.description ?? null,
  };
}

function mapStamp(r: any): PassportStampNew {
  const def = mapDefinition(r.definition ?? r.stamp_definitions ?? null);
  return {
    id:                r.id,
    stampDefinitionId: r.stamp_definition_id ?? r.stampDefinitionId ?? null,
    definition:        def,
    stampType:         def?.stampType ?? r.stamp_type ?? r.stampType ?? 'city',
    country:           r.country ?? null,
    city:              r.city ?? null,
    neighborhood:      r.neighborhood ?? null,
    titleOverride:     r.title_override ?? r.titleOverride ?? null,
    placeId:           r.place_id ?? r.placeId ?? null,
    planId:            r.plan_id ?? r.planId ?? null,
    tripId:            r.trip_id ?? r.tripId ?? null,
    sourceType:        r.source_type ?? r.sourceType ?? 'system',
    verificationLevel: r.verification_level ?? r.verificationLevel ?? 'unverified',
    visibility:        r.visibility ?? 'public',
    displayOnPassport: r.display_on_passport ?? r.displayOnPassport ?? true,
    isRevoked:         r.is_revoked ?? r.isRevoked ?? false,
    earnedAt:          r.earned_at ?? r.earnedAt ?? new Date().toISOString(),
    createdAt:         r.created_at ?? r.createdAt ?? new Date().toISOString(),
    catalogId:         r.catalog_id ?? r.catalogId ?? null,
    activeArtworkUrl:  r.active_artwork_url ?? r.activeArtworkUrl ?? null,
    thumbnailUrl:      r.thumbnail_url ?? r.thumbnailUrl ?? null,
  };
}

export interface StampProgress {
  nextStamp: {
    slug: string;
    name: string;
    description: string | null;
    progressPct: number;
  } | null;
}

/**
 * GET /stamps/me — caller's own stamps, newest first.
 * Used by the StampEarnedToast to detect newly earned stamps.
 * Deliberately scoped to the signed-in user so we never surface
 * other users' stamps in the earned-toast queue.
 */
export async function getMyRecentStamps(limit = 20): Promise<ApiResult<PassportStampNew[]>> {
  const res = await apiGet<{ stamps: any[] }>(`/stamps/me?limit=${limit}`);
  if (!res.ok) return { ok: false, message: res.message };
  if (!Array.isArray(res.data?.stamps) || res.data.stamps.some((stamp) => !stamp || typeof stamp.id !== 'string')) return { ok: false, message: tr('stamps.unreadableStampsResponse') };
  return { ok: true, data: res.data.stamps.map(mapStamp) };
}

/** @deprecated Use getMyRecentStamps() — /stamps/recent returns globally public stamps. */
export async function getRecentStamps(): Promise<ApiResult<PassportStampNew[]>> {
  return getMyRecentStamps();
}

/**
 * GET /stamps/user/:userId — another user's stamps (visibility-gated).
 * Returns only public (and friends_only if caller is a friend) stamps.
 */
export async function getUserStamps(
  userId: string,
  filters?: { city?: string; country?: string },
): Promise<ApiResult<PassportStampNew[]>> {
  const params = new URLSearchParams();
  if (filters?.city)    params.set('city', filters.city);
  if (filters?.country) params.set('country', filters.country);
  const qs = params.toString() ? `?${params.toString()}` : '';
  const res = await apiGet<{ stamps: any[] }>(`/stamps/user/${encodeURIComponent(userId)}${qs}`);
  if (!res.ok) return { ok: false, message: res.message };
  if (!Array.isArray(res.data?.stamps) || res.data.stamps.some((stamp) => !stamp || typeof stamp.id !== 'string')) return { ok: false, message: tr('stamps.unreadableStampsResponse') };
  return { ok: true, data: res.data.stamps.map(mapStamp) };
}

/** GET /stamps/me/progress — next achievable stamp progress. */
export async function getMyProgress(): Promise<ApiResult<StampProgress>> {
  const res = await apiGet<{ progress: any[] }>('/stamps/me/progress');
  if (!res.ok) return { ok: false, message: res.message };

  if (!Array.isArray(res.data?.progress) || res.data.progress.some((p) => !p || !Number.isFinite(p.progress_count) || !Number.isFinite(p.progress_target) || p.progress_count < 0 || p.progress_target < 0)) return { ok: false, message: tr('stamps.unreadableStampProgress') };
  const items: any[] = res.data.progress;
  const incomplete = items
    .filter((p) => p.progress_target > 0 && p.progress_count < p.progress_target)
    .map((p) => ({
      slug:        (p.stamp_definitions?.slug ?? '') as string,
      name:        (p.stamp_definitions?.name ?? '') as string,
      description: null as string | null,
      progressPct: Math.round((p.progress_count / p.progress_target) * 100),
    }))
    .sort((a, b) => b.progressPct - a.progressPct);

  return { ok: true, data: { nextStamp: incomplete[0] ?? null } };
}

// Both entry points use the same session and receipt checks as the Passport list.
export { updateStampVisibility, toggleDisplayOnPassport } from './passportStamps.ts';

/** GET /stamps/profile/:username — public stamps for a given username. */
export async function getProfileStamps(
  username: string,
): Promise<ApiResult<PassportStampNew[]>> {
  const res = await apiGet<{ stamps: any[] }>(`/stamps/profile/${encodeURIComponent(username)}`);
  if (!res.ok) return { ok: false, message: res.message };
  if (!Array.isArray(res.data?.stamps) || res.data.stamps.some((stamp) => !stamp || typeof stamp.id !== 'string')) return { ok: false, message: tr('stamps.unreadableStampsResponse') };
  return { ok: true, data: res.data.stamps.map(mapStamp) };
}

/**
 * GET /stamps/:stampId — fetch a single stamp by its user_stamp ID.
 * Returns full details for the owner; visibility-gated for others.
 */
export async function getStampById(
  stampId: string,
  context: OwnedApiContext = {},
): Promise<ApiResult<{ stamp: PassportStampNew; isOwner: boolean }>> {
  const owner = context.owner ?? captureMessagingOwnerRequest();
  if (!owner?.isCurrent()) return { ok: false, message: tr('stamps.signViewStamp') };
  const unavailable = { ok: false as const, message: tr('stamps.couldNotVerifyStamp') };
  try {
    const res = await fetchOwnedApi(`/api/stamps/${encodeURIComponent(stampId)}`, { ...context, owner });
    if (res.status === 404) return { ok: false, message: tr('stamps.stampNotFound') };
    if (!res.ok) return unavailable;
    const raw = (await res.json())?.stamp;
    // The list mapper has legacy public defaults. An individual stamp must
    // establish the actual audience before owner controls or sharing can open.
    if (!owner.isCurrent() || context.isCurrent?.() === false || raw?.id !== stampId ||
        typeof raw.userId !== 'string' || !raw.userId.trim() ||
        !['public','friends_only','private','circle_only','trip_crew'].includes(raw.visibility) ||
        typeof raw.displayOnPassport !== 'boolean' || typeof raw.isRevoked !== 'boolean') return unavailable;
    const isOwner = owner.ownerId === raw.userId;
    if (!isOwner && (raw.isRevoked || !['friends_only','public'].includes(raw.visibility))) return unavailable;
    const stamp = mapStamp(raw);
    if (stamp.displayOnPassport !== raw.displayOnPassport || stamp.isRevoked !== raw.isRevoked) return unavailable;
    return { ok: true, data: { stamp, isOwner } };
  } catch {
    return unavailable;
  }
}

// ---------------------------------------------------------------------------
// Entity stamp / unstamp (used by StampButton)
// ---------------------------------------------------------------------------

export interface EntityStampResult {
  count: number | null;
  isStamped: boolean;
}

/** Dev-only debug logger — compiled out of production builds. */
function stampDebug(msg: string, data?: unknown): void {
  if (__DEV__) {
    console.log(`[STAMP_DEBUG] ${msg}`, data ?? '');
  }
}

/**
 * POST /stamps  { entityType, entityId }
 * Stamp a piece of content (post, place, event, gem, …).
 * Returns the updated stamp count and confirmed stamped state.
 */
export async function stampEntity(
  entityType: string,
  entityId: string,
): Promise<ApiResult<EntityStampResult>> {
  return withServiceRequest<ApiResult<EntityStampResult>>(async (request) => {
    const token = await request.token(freshToken);
    stampDebug('stampEntity() called', { entityType, entityId, hasToken: !!token, apiBase: apiBase() });
    if (!token) {
      stampDebug('stampEntity() — no auth token, aborting');
      return { ok: false, message: tr('profile.notAuthenticated') };
    }
    try {
      const res = await request.fetch(`${apiBase()}/api/stamps`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ entityType, entityId }),
      });
      stampDebug('stampEntity() response status', res.status);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        stampDebug('stampEntity() FAILED', body);
        return { ok: false, message: (body as any)?.message ?? `API ${res.status}` };
      }
      const data = await res.json().catch(() => null);
      if (!Number.isSafeInteger(data?.stampCount) || data.stampCount < 0 || data.isStamped !== true) {
        return { ok: false, message: tr('stamps.stampCouldNotConfirmedRefreshCheckStatus') };
      }
      return { ok: true, data: { count: data.countUnavailable === true ? null : data.stampCount, isStamped: true } };
    } catch (e) {
      stampDebug('stampEntity() THREW', e);
      return { ok: false, message: errorText(e, tr('common.networkError')) };
    }

  }).catch((e: unknown): ApiResult<EntityStampResult> => { return { ok: false, message: errorText(e, tr('common.networkError')) }; });
}

/**
 * DELETE /stamps/:entityType/:entityId
 * Remove a stamp from a piece of content.
 * Returns the updated stamp count and confirmed un-stamped state.
 */
export async function unstampEntity(
  entityType: string,
  entityId: string,
): Promise<ApiResult<EntityStampResult>> {
  return withServiceRequest<ApiResult<EntityStampResult>>(async (request) => {
    const token = await request.token(freshToken);
    if (!token) return { ok: false, message: tr('profile.notAuthenticated') };
    try {
      const res = await request.fetch(
        `${apiBase()}/api/stamps/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        return { ok: false, message: (body as any)?.message ?? `API ${res.status}` };
      }
      const data = await res.json().catch(() => null);
      if (!Number.isSafeInteger(data?.stampCount) || data.stampCount < 0 || data.isStamped !== false) {
        return { ok: false, message: tr('stamps.stampRemovalCouldNotConfirmedRefresh') };
      }
      return { ok: true, data: { count: data.countUnavailable === true ? null : data.stampCount, isStamped: false } };
    } catch (e) {
      return { ok: false, message: errorText(e, tr('common.networkError')) };
    }

  }).catch((e: unknown): ApiResult<EntityStampResult> => { return { ok: false, message: errorText(e, tr('common.networkError')) }; });
}

// ── Collections + catalog browse — TM-social PASS-F09 ─────────────────────────

export interface StampCollectionProgress {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  iconUrl: string | null;
  /** Stamps in the collection. */
  total: number;
  /** Of those, how many the caller has earned (unrevoked). */
  earned: number;
  complete: boolean;
}

export interface StampCatalogEntry {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  stampType: string;
  category: string | null;
  rarity: string | null;
  iconUrl: string | null;
  artworkUrl: string | null;
  city: string | null;
  country: string | null;
}

/**
 * The stamp router answers 503 `feature_not_available` while Stamp System v2
 * is off (routes/stamps.ts gate). That is a real state, not an outage, and the
 * screen says so instead of "couldn't load" — so it is carried separately.
 */
export type StampBrowseResult<T> =
  | { ok: true; data: T }
  | { ok: false; disabled: boolean; message: string };

async function stampBrowseGet<T>(path: string): Promise<StampBrowseResult<T>> {
  return withServiceRequest<StampBrowseResult<T>>(async (request) => {
    const token = await request.token(freshToken);
    if (!token) return { ok: false, disabled: false, message: tr('profile.notAuthenticated') };
    try {
      const res = await request.fetch(`${apiBase()}/api${path}`, { headers: { Authorization: `Bearer ${token}` } });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          disabled: res.status === 503 && (body as any)?.error === 'feature_not_available',
          message: (body as any)?.message ?? `API ${res.status}`,
        };
      }
      return { ok: true, data: body as T };
    } catch (e) {
      return { ok: false, disabled: false, message: errorText(e, tr('common.networkError')) };
    }

  }).catch((e: unknown): StampBrowseResult<T> => { return { ok: false, disabled: false, message: errorText(e, tr('common.networkError')) }; });
}

/** GET /stamps/me/collections — each active collection with my earned/total. */
export async function getMyStampCollections(): Promise<StampBrowseResult<StampCollectionProgress[]>> {
  const res = await stampBrowseGet<{ collections?: any[] }>('/stamps/me/collections');
  if (!res.ok) return res;
  if (!Array.isArray(res.data?.collections)) return { ok: false, disabled: false, message: 'Unexpected response' }; // i18n-ignore: the screen has a text of its own
  return {
    ok: true,
    data: res.data.collections.map((c) => ({
      id: String(c.id),
      slug: String(c.slug ?? ''),
      name: String(c.name ?? ''),
      description: c.description ?? null,
      iconUrl: c.iconUrl ?? null,
      total: Number(c.total ?? 0),
      earned: Number(c.earned ?? 0),
      complete: c.complete === true,
    })),
  };
}

/** GET /stamps/definitions — the active stamp catalog (what can be earned). */
export async function getStampCatalog(): Promise<StampBrowseResult<StampCatalogEntry[]>> {
  const res = await stampBrowseGet<{ definitions?: any[] }>('/stamps/definitions');
  if (!res.ok) return res;
  if (!Array.isArray(res.data?.definitions)) return { ok: false, disabled: false, message: 'Unexpected response' }; // i18n-ignore: the screen has a text of its own
  return {
    ok: true,
    data: res.data.definitions.map((d) => ({
      id: String(d.id),
      slug: String(d.slug ?? ''),
      name: String(d.name ?? ''),
      description: d.description ?? null,
      stampType: String(d.stamp_type ?? ''),
      category: d.category ?? null,
      rarity: d.rarity ?? null,
      iconUrl: d.icon_url ?? null,
      artworkUrl: d.universal_artwork_url ?? null,
      city: d.city ?? null,
      country: d.country ?? null,
    })),
  };
}

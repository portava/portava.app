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

import { supabase } from '../lib/supabase.ts';
import type { PassportStampNew } from './passportStamps.ts';
import { mapStamp } from './passportStampMappers.ts';
import { freshToken as freshApiToken } from './apiToken.ts';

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
    if (!token) return { ok: false, message: 'Not authenticated' };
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
      return { ok: false, message: e instanceof Error ? e.message : 'Network error' };
    }

  }).catch((e: unknown): ApiResult<T> => { return { ok: false, message: e instanceof Error ? e.message : 'Network error' }; });
}

async function apiPatch<T>(path: string, body: unknown): Promise<ApiResult<T>> {
  return withServiceRequest<ApiResult<T>>(async (request) => {
    const token = await request.token(freshToken);
    if (!token) return { ok: false, message: 'Not authenticated' };
    try {
      const res = await request.fetch(`${apiBase()}/api${path}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        return { ok: false, message: (b as any)?.message ?? `API ${res.status}` };
      }
      if (res.status === 204) return { ok: true, data: {} as T };
      return { ok: true, data: await res.json() };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : 'Network error' };
    }

  }).catch((e: unknown): ApiResult<T> => { return { ok: false, message: e instanceof Error ? e.message : 'Network error' }; });
}

export interface StampProgress {
  nextStamp: {
    slug: string;
    name: string;
    description: string | null;
    progressPct: number;
    count: number;
    target: number;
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
  if (!Array.isArray(res.data?.stamps) || res.data.stamps.some((stamp) => !stamp || typeof stamp.id !== 'string')) return { ok: false, message: 'Unreadable stamps response' };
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
  if (!Array.isArray(res.data?.stamps) || res.data.stamps.some((stamp) => !stamp || typeof stamp.id !== 'string')) return { ok: false, message: 'Unreadable stamps response' };
  return { ok: true, data: res.data.stamps.map(mapStamp) };
}

/** GET /stamps/me/progress — next achievable stamp progress. */
export async function getMyProgress(): Promise<ApiResult<StampProgress>> {
  const res = await apiGet<{ progress: any[] }>('/stamps/me/progress');
  if (!res.ok) return { ok: false, message: res.message };

  if (!Array.isArray(res.data?.progress)) return { ok: false, message: 'Unreadable stamp progress' };
  // Repeatable stamps have a counter but may have no goal. A broken row
  // cannot invalidate a different stamp's progress or create an empty card.
  const incomplete = res.data.progress
    .filter((p) => p && Number.isSafeInteger(p.progress_count) && p.progress_count >= 0 &&
      Number.isSafeInteger(p.progress_target) && p.progress_target > p.progress_count &&
      typeof p.stamp_definitions?.name === 'string' && p.stamp_definitions.name.trim() &&
      p.stamp_definitions.is_active !== false)
    .map((p) => ({
      slug: String(p.stamp_definitions.slug ?? ''),
      name: p.stamp_definitions.name.trim() as string,
      description: typeof p.stamp_definitions.description === 'string' ? p.stamp_definitions.description : null,
      progressPct: Math.min(99, Math.round((p.progress_count / p.progress_target) * 100)),
      count: p.progress_count as number,
      target: p.progress_target as number,
    }))
    .sort((a, b) => b.count / b.target - a.count / a.target ||
      (a.target - a.count) - (b.target - b.count) || a.slug.localeCompare(b.slug));

  return { ok: true, data: { nextStamp: incomplete[0] ?? null } };
}

/** PATCH /stamps/:userStampId/visibility — update stamp visibility (owner only). */
export async function updateStampVisibility(
  userStampId: string,
  visibility: NewStampVisibility,
): Promise<ApiResult<void>> {
  return apiPatch<void>(`/stamps/${userStampId}/visibility`, { visibility });
}

/** PATCH /stamps/:userStampId/display — toggle display_on_passport (owner only). */
export async function toggleDisplayOnPassport(
  userStampId: string,
  display: boolean,
): Promise<ApiResult<void>> {
  return apiPatch<void>(`/stamps/${userStampId}/display`, { displayOnPassport: display });
}

/** GET /stamps/profile/:username — public stamps for a given username. */
export async function getProfileStamps(
  username: string,
): Promise<ApiResult<PassportStampNew[]>> {
  const res = await apiGet<{ stamps: any[] }>(`/stamps/profile/${encodeURIComponent(username)}`);
  if (!res.ok) return { ok: false, message: res.message };
  if (!Array.isArray(res.data?.stamps) || res.data.stamps.some((stamp) => !stamp || typeof stamp.id !== 'string')) return { ok: false, message: 'Unreadable stamps response' };
  return { ok: true, data: res.data.stamps.map(mapStamp) };
}

/**
 * GET /stamps/:stampId — fetch a single stamp by its user_stamp ID.
 * Returns full details for the owner; visibility-gated for others.
 */
export async function getStampById(
  stampId: string,
): Promise<ApiResult<{ stamp: PassportStampNew; isOwner: boolean }>> {
  return withServiceRequest<ApiResult<{ stamp: PassportStampNew; isOwner: boolean }>>(async (request) => {
    const token = await request.token(freshToken);
    if (!token) return { ok: false, message: 'Not authenticated' };
    try {
      const res = await request.fetch(`${apiBase()}/api/stamps/${encodeURIComponent(stampId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 404) return { ok: false, message: 'Stamp not found' };
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        return { ok: false, message: (body as any)?.message ?? `API ${res.status}` };
      }
      const json = await res.json();
      const stamp = mapStamp((json as any).stamp);
      const { data: { user } } = await request.wait(() => supabase.auth.getUser());
      // formatStamp() in the API server converts user_id → userId (camelCase)
      const isOwner = user?.id != null && (json as any).stamp?.userId === user.id;
      return { ok: true, data: { stamp, isOwner } };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : 'Network error' };
    }

  }).catch((e: unknown): ApiResult<{ stamp: PassportStampNew; isOwner: boolean }> => { return { ok: false, message: e instanceof Error ? e.message : 'Network error' }; });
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
      return { ok: false, message: 'Not authenticated' };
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
        return { ok: false, message: 'Stamp could not be confirmed. Refresh to check its status.' };
      }
      return { ok: true, data: { count: data.countUnavailable === true ? null : data.stampCount, isStamped: true } };
    } catch (e) {
      stampDebug('stampEntity() THREW', e);
      return { ok: false, message: e instanceof Error ? e.message : 'Network error' };
    }

  }).catch((e: unknown): ApiResult<EntityStampResult> => { return { ok: false, message: e instanceof Error ? e.message : 'Network error' }; });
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
    if (!token) return { ok: false, message: 'Not authenticated' };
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
        return { ok: false, message: 'Stamp removal could not be confirmed. Refresh to check its status.' };
      }
      return { ok: true, data: { count: data.countUnavailable === true ? null : data.stampCount, isStamped: false } };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : 'Network error' };
    }

  }).catch((e: unknown): ApiResult<EntityStampResult> => { return { ok: false, message: e instanceof Error ? e.message : 'Network error' }; });
}

// ── Collections + catalog browse — TM-social PASS-F09 ─────────────────────────

export interface StampCollectionProgress {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  iconUrl: string | null;
  items?: { id: string; name: string; city?: string | null; country?: string | null; description: string | null; rarity: string | null; earned: boolean }[];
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
    if (!token) return { ok: false, disabled: false, message: 'Not authenticated' };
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
      return { ok: false, disabled: false, message: e instanceof Error ? e.message : 'Network error' };
    }

  }).catch((e: unknown): StampBrowseResult<T> => { return { ok: false, disabled: false, message: e instanceof Error ? e.message : 'Network error' }; });
}

/** GET /stamps/me/collections — each active collection with my earned/total. */
export async function getMyStampCollections(): Promise<StampBrowseResult<StampCollectionProgress[]>> {
  const res = await stampBrowseGet<{ collections?: any[] }>('/stamps/me/collections');
  if (!res.ok) return res;
  if (!Array.isArray(res.data?.collections)) return { ok: false, disabled: false, message: 'Unexpected response' };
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
      items: Array.isArray(c.items) ? c.items.filter((i: any) => i && typeof i.id === 'string' && typeof i.name === 'string' &&
        typeof i.earned === 'boolean' && (i.city == null || typeof i.city === 'string') &&
        (i.country == null || typeof i.country === 'string') && (i.description == null || typeof i.description === 'string') &&
        (i.rarity == null || typeof i.rarity === 'string')) : [],
    })),
  };
}

/** GET /stamps/definitions — the active stamp catalog (what can be earned). */
export async function getStampCatalog(): Promise<StampBrowseResult<StampCatalogEntry[]>> {
  const res = await stampBrowseGet<{ definitions?: any[] }>('/stamps/definitions');
  if (!res.ok) return res;
  if (!Array.isArray(res.data?.definitions)) return { ok: false, disabled: false, message: 'Unexpected response' };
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

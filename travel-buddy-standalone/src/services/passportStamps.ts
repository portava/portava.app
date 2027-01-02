/**
 * Passport Stamps & Memories service
 * Calls the API server endpoints for the new stamp/memory/map system.
 * Uses the same fetch + freshToken pattern as other mobile services.
 */
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';
import { supabase } from '../lib/supabase.ts';

export type StampVisibility = 'public' | 'circle_only' | 'friends_only' | 'trip_crew' | 'private';
export type MemoryVisibility = 'public' | 'circle_only' | 'trip_crew' | 'private';

export interface StampDefinition {
  slug: string;
  name: string;
  iconUrl: string | null;
  /** AI-generated universal artwork image URL for this stamp definition. */
  universalArtworkUrl?: string | null;
  rarity: 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';
  stampType: string;
  category: string | null;
  description: string | null;
}

export interface PassportStampNew {
  personalStyle?: import('../lib/cityStamps/personal.ts').StampStyle | null;
  styleVersion?: number;
  id: string;
  stampDefinitionId: string | null;
  definition: StampDefinition | null;
  /** Legacy/fallback stamp type slug when definition is absent */
  stampType: string;
  country: string | null;
  city: string | null;
  neighborhood: string | null;
  titleOverride: string | null;
  placeId: string | null;
  planId: string | null;
  tripId: string | null;
  sourceType: string;
  verificationLevel: string;
  visibility: StampVisibility;
  displayOnPassport: boolean;
  isRevoked: boolean;
  earnedAt: string;
  createdAt: string;
  /** Universal stamp catalog ID — null when not yet linked to a catalog entry */
  catalogId: string | null;
  /** Active artwork URL from universal_stamp_catalog — null when pending or not approved */
  activeArtworkUrl: string | null;
  /** Thumbnail (≈256px) for small render targets — null when no premium composited version */
  thumbnailUrl?: string | null;
  /** Same-version catalog rendition, valid only while full matches the definition. */
  chipArtwork?: { full: string; thumb: string };
}

export interface PassportMemory {
  id: string;
  status: 'suggested' | 'active' | 'dismissed';
  title: string | null;
  description: string | null;
  country: string | null;
  city: string | null;
  neighborhood: string | null;
  category: string | null;
  visibility: MemoryVisibility;
  verificationLevel: string;
  sourceType: string | null;
  photoUrl: string | null;
  mediaType: 'image' | 'video' | null;
  planId: string | null;
  tripId: string | null;
  suggestionReason: string | null;
  earnedAt: string;
  createdAt: string;
}

/** A named place inside one Trip's city — §26 level 5. Coarse only, never coordinates. */
export interface PassportWorldPlace {
  key: string;
  name: string;
  placeId: string | null;
  neighborhood: string | null;
  stampCount: number;
  memoryCount: number;
}

/** One Memory filed under a Trip — §26 level 6. */
export interface PassportWorldMemory {
  id: string;
  title: string | null;
  category: string | null;
  placeKey: string | null;
  earnedAt: string | null;
}

/**
 * One Trip inside a city — §26 level 4. `tripId: null` is the server's explicit
 * untripped bucket: stamps and memories in this city that belong to no Trip. It
 * is rendered, not skipped, so the levels never appear to lose a stamp.
 */
export interface PassportWorldTrip {
  tripId: string | null;
  title: string | null;
  startDate: string | null;
  endDate: string | null;
  stampCount: number;
  places: PassportWorldPlace[];
  memories: PassportWorldMemory[];
}

export interface PassportMapMarker {
  country: string;
  city: string;
  neighborhood: string | null;
  stampCount: number;
  verificationLevel: string;
  displayLabel: string;
  /**
   * §26 levels 4-6 for this city. OPTIONAL: an older server sends a marker with
   * no deeper levels at all, and the hierarchy simply stops at City as it did
   * before, rather than rendering an empty Trip section.
   */
  trips?: PassportWorldTrip[];
}

export interface PassportMapPayload {
  markers: PassportMapMarker[];
  countries: string[];
  cities: string[];
}

export interface PassportMilestone {
  level: number;
  celebratedAt: string;
}

export interface PassportStats {
  countries: number;
  cities: number;
  neighborhoods: number;
  planStamps: number;
  hostStamps: number;
  hiddenGemStamps: number;
  safeReturnStamps: number;
  totalStamps: number;
  /** Core profile counts returned alongside stamp stats to avoid a separate fetch. */
  tripCount: number;
  followersCount: number;
  followingCount: number;
  /**
   * Lifetime stamps earned: non-revoked user_stamps + content stamps received.
   * `null` with `stampsEarnedUnavailable: true` when the server could not count
   * it — show that as unknown, never as 0.
   */
  stampsEarned: number | null;
  stampsEarnedUnavailable?: true;
  passportAwards?: number | null;
  postStampsReceived?: number | null;
  /**
   * TRUE when the server's user_stamps read failed: every stamp/country/city
   * number above is a placeholder 0, not a measurement. Show it as unknown.
   */
  readFailed?: boolean;
  /** Milestone history — 100 / 1,000 / 10,000. Empty when none crossed yet. */
  milestones: PassportMilestone[];
}

export interface PassportVisibilityPrefs {
  defaultStampVisibility: StampVisibility;
  defaultMemoryVisibility: MemoryVisibility;
  showCityMap: boolean;
  showNeighborhoods: boolean;
  showPlanStamps: boolean;
  showSafeReturnStamps: boolean;
}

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

async function apiGet<T>(path: string, context?: OwnedApiContext): Promise<ApiResult<T>> {
  if (context) {
    try {
      const res = await fetchOwnedApi('/api' + path, context);
      if (res.ok) return {ok:true, data:await res.json() as T};
    } catch { /* The account or the request may have ended. */ }
    return {ok:false, message:'Could not verify this read.'};
  }
  const token = await freshToken();
  if (!token) return { ok: false, message: 'Not authenticated' };
  try {
    const res = await fetch(`${apiBase()}/api${path}`, {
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
}

async function apiPost<T>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<ApiResult<T>> {
  const token = await freshToken();
  if (!token) return { ok: false, message: 'Not authenticated' };
  try {
    const res = await fetch(`${apiBase()}/api${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers },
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
}

async function apiPatch<T>(path: string, body: object, context?: OwnedApiContext): Promise<ApiResult<T>> {
  if (context) {
    try {
      const res = await fetchOwnedApi('/api' + path, { ...context, method:'PATCH', body });
      if (res.ok) return {ok:true, data:await res.json() as T};
      if ([400,401,403,404,409,422].includes(res.status)) return {ok:false, message:'refused'};
    } catch { /* A lost reply does not tell us who can see the item. */ }
    return {ok:false, message:'unconfirmed'};
  }
  const token = await freshToken();
  if (!token) return { ok: false, message: 'Not authenticated' };
  try {
    const res = await fetch(`${apiBase()}/api${path}`, {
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
}

export { mapStamp, mapDefinition } from './passportStampMappers.ts';
import { mapStamp } from './passportStampMappers.ts';
import { freshToken as freshApiToken } from './apiToken.ts';

function mapMemory(r: any): PassportMemory {
  return {
    id: r.id,
    status: r.status ?? 'active',
    title: r.title ?? null,
    description: r.description ?? null,
    country: r.country ?? null,
    city: r.city ?? null,
    neighborhood: r.neighborhood ?? null,
    category: r.category ?? null,
    visibility: r.visibility ?? 'private',
    verificationLevel: r.verification_level ?? r.verificationLevel ?? 'unverified',
    sourceType: r.source_type ?? r.sourceType ?? null,
    photoUrl: r.photo_url ?? r.photoUrl ?? null,
    mediaType: r.media_type ?? r.mediaType ?? null,
    planId: r.plan_id ?? r.planId ?? null,
    tripId: r.trip_id ?? r.tripId ?? null,
    suggestionReason: r.suggestion_reason ?? r.suggestionReason ?? null,
    earnedAt: r.earned_at ?? r.earnedAt ?? new Date().toISOString(),
    createdAt: r.created_at ?? r.createdAt ?? new Date().toISOString(),
  };
}

// ── Stamps ─────────────────────────────────────────────────────────────────

/** ApiResult plus the server-reported total stamp count (pagination sentinel). */
export type StampsPageResult = ApiResult<PassportStampNew[]> & { total?: number };

export async function getMyPassportStamps(filters?: {
  country?: string;
  city?: string;
  type?: string;
  /** Pagination offset — pages are 100 stamps (server default). */
  offset?: number;
}, context?: OwnedApiContext): Promise<StampsPageResult> {
  const params = new URLSearchParams();
  if (filters?.country) params.set('country', filters.country);
  if (filters?.city) params.set('city', filters.city);
  if (filters?.type) params.set('type', filters.type);
  if (filters?.offset) params.set('offset', String(filters.offset));
  const qs = params.toString();
  const res = await apiGet<{ stamps: any[]; total?: number }>(`/stamps/me${qs ? `?${qs}` : ''}`, context);
  if (!res.ok) return { ok: false, message: res.message };
  // The public display mapper has legacy fallbacks. They cannot establish
  // the audience of a user's stamp after a lost update acknowledgement.
  if (context) {
    const rows = res.data?.stamps;
    const seen = new Set<string>();
    const invalid = {ok:false as const, message:'Could not verify stamp visibility.'};
    if (!Array.isArray(rows) || rows.length > 100) return invalid;
    for (const row of rows) {
      if (typeof row?.id !== 'string' || !row.id.trim() || seen.has(row.id) ||
          !['public','friends_only','private','circle_only','trip_crew'].includes(row.visibility)) return invalid;
      seen.add(row.id);
    }
  }
  const stamps = ((res.data as any)?.stamps ?? []).map(mapStamp);
  const rawTotal = (res.data as any)?.total;
  return { ok: true, data: stamps, total: typeof rawTotal === 'number' ? rawTotal : stamps.length };
}

export async function getUserStampsByUsername(
  username: string,
): Promise<ApiResult<PassportStampNew[]>> {
  const res = await apiGet<{ stamps: any[] }>(`/stamps/profile/${encodeURIComponent(username)}`);
  if (!res.ok) return { ok: false, message: res.message };
  return { ok: true, data: ((res.data as any)?.stamps ?? []).map(mapStamp) };
}

/**
 * The visibilities a stamp's owner can SET — exactly the server's enum
 * (`VISIBILITY` in artifacts/api-server/src/routes/stamps.ts). `StampVisibility`
 * above is wider because it also describes legacy rows; offering its other
 * values (`circle_only`, `trip_crew`) asked the server for something it refuses.
 */
export type SettableStampVisibility = 'public' | 'friends_only' | 'private';

/**
 * PATCH /stamps/:userStampId/visibility — the route that owns `user_stamps`.
 *
 * This used to PATCH `/me/passport/stamps/:id`, which updates the legacy
 * `passport_stamps` table. Every id this app holds comes from GET /stamps/me
 * (`user_stamps`), so the update matched no row, the server answered 404, and
 * the stamps screen ignored the failure: the traveller tapped a visibility and
 * nothing changed, with no word as to why.
 */
export async function updateStampVisibility(
  stampId: string,
  visibility: SettableStampVisibility,
  context: OwnedApiContext = {},
): Promise<ApiResult<void>> {
  const res = await apiPatch<{id:string; visibility:string}>(
    `/stamps/${encodeURIComponent(stampId)}/visibility`, {visibility}, context,
  );
  if (!res.ok) return res;
  return res.data?.id === stampId && res.data.visibility === visibility
    ? {ok:true,data:undefined} : {ok:false,message:'unconfirmed'};
}

export async function toggleDisplayOnPassport(
  stampId: string,
  displayOnPassport: boolean,
  context: OwnedApiContext = {},
): Promise<ApiResult<void>> {
  const res = await apiPatch<{id:string; displayOnPassport:boolean}>(
    `/stamps/${encodeURIComponent(stampId)}/display`, { displayOnPassport }, context,
  );
  if (!res.ok) return res;
  return res.data?.id === stampId && res.data.displayOnPassport === displayOnPassport
    ? {ok:true,data:undefined} : {ok:false,message:'unconfirmed'};
}

// ── Memories ───────────────────────────────────────────────────────────────

export async function getMyPassportMemories(): Promise<ApiResult<PassportMemory[]>> {
  const res = await apiGet<{ memories: any[] }>('/me/passport/memories');
  if (!res.ok) return { ok: false, message: res.message };
  return { ok: true, data: ((res.data as any)?.memories ?? []).map(mapMemory) };
}

export async function createPassportMemory({ requestKey, ...body }: { /** One filled-in form: saved again after a lost answer, it is still one memory. */ requestKey?: string;
  title: string;
  description?: string;
  country?: string;
  city?: string;
  neighborhood?: string;
  category?: string;
  visibility?: MemoryVisibility;
  photoUrl?: string;
  mediaType?: 'image' | 'video';
}): Promise<ApiResult<PassportMemory>> {
  const res = await apiPost<any>('/me/passport/memories', body, requestKey ? { 'Idempotency-Key': requestKey } : {});
  if (!res.ok) return { ok: false, message: res.message };
  return { ok: true, data: mapMemory((res.data as any)?.memory ?? res.data) };
}

export async function updatePassportMemory(
  memoryId: string,
  patch: {
    title?: string | null;
    description?: string | null;
    city?: string | null;
    country?: string | null;
    visibility?: MemoryVisibility;
    photoUrl?: string | null;
    mediaType?: 'image' | 'video' | null;
  },
  context?: OwnedApiContext,
): Promise<ApiResult<void>> {
  const path = `/me/passport/memories/${encodeURIComponent(memoryId)}`;
  if (patch.visibility === undefined) return apiPatch<void>(path, patch);
  const res = await apiPatch<{id:string;updated:boolean}>(path, patch, context ?? {});
  if (!res.ok) return res;
  return res.data?.id === memoryId && res.data.updated === true
    ? {ok:true,data:undefined} : {ok:false,message:'unconfirmed'};
}

// ── Suggestions ────────────────────────────────────────────────────────────

export async function getMyPassportSuggestions(): Promise<ApiResult<PassportMemory[]>> {
  const res = await apiGet<{ suggestions: any[] }>('/me/passport/suggestions');
  if (!res.ok) return { ok: false, message: res.message };
  return { ok: true, data: ((res.data as any)?.suggestions ?? []).map(mapMemory) };
}

export async function acceptPassportSuggestion(
  memoryId: string,
  patch: { title?: string; visibility?: MemoryVisibility },
): Promise<ApiResult<void>> {
  return apiPost<void>(`/me/passport/suggestions/${memoryId}/accept`, patch);
}

export async function dismissPassportSuggestion(
  memoryId: string,
): Promise<ApiResult<void>> {
  return apiPost<void>(`/me/passport/suggestions/${memoryId}/dismiss`, {});
}

// ── Map ────────────────────────────────────────────────────────────────────

export async function getPassportMap(): Promise<ApiResult<PassportMapPayload>> {
  const res = await apiGet<PassportMapPayload>('/me/passport/map');
  if (!res.ok) return { ok: false, message: res.message };
  return { ok: true, data: res.data! };
}

// ── Stats ──────────────────────────────────────────────────────────────────

export async function getPassportStats(): Promise<ApiResult<PassportStats>> {
  const res = await apiGet<PassportStats>('/me/passport/stats');
  if (!res.ok) return { ok: false, message: res.message };
  return { ok: true, data: res.data! };
}

// ── Visibility Preferences ─────────────────────────────────────────────────

export async function getPassportVisibilityPrefs(): Promise<ApiResult<PassportVisibilityPrefs>> {
  const res = await apiGet<any>('/me/passport/visibility-preferences');
  if (!res.ok) return { ok: false, message: res.message };
  const d: any = res.data;
  return {
    ok: true,
    data: {
      defaultStampVisibility: d.defaultStampVisibility ?? d.default_stamp_visibility ?? 'public',
      defaultMemoryVisibility: d.defaultMemoryVisibility ?? d.default_memory_visibility ?? 'private',
      showCityMap: d.showCityMap ?? d.show_city_map ?? true,
      showNeighborhoods: d.showNeighborhoods ?? d.show_neighborhoods ?? true,
      showPlanStamps: d.showPlanStamps ?? d.show_plan_stamps ?? true,
      showSafeReturnStamps: d.showSafeReturnStamps ?? d.show_safe_return_stamps ?? false,
    },
  };
}

export async function updatePassportVisibilityPrefs(
  patch: Partial<PassportVisibilityPrefs>,
): Promise<ApiResult<void>> {
  return apiPatch<void>('/me/passport/visibility-preferences', patch);
}

import { fetchOwnedApi, ownedApiEndpoint } from './ownedApiRequest.ts';
import { ANONYMOUS_VIEWER, currentDiscoveryScope, isCurrentDiscoveryScope } from './discoveryViewerScope.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from './messagingOwnerRequest.ts';
/**
 * Profile service — wraps the API server's profile endpoints.
 * All mutations route through the API server (service-role pattern, matching
 * createTrip / createPost). Reads also go through the API server so we can
 * do server-side joins/filtering cleanly.
 */
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import type { OwnProfile, PublicProfile, PassportPostcard, PassportStamp, PostcardMediaItem } from '../types/models.ts';
import { freshToken as freshApiToken } from './apiToken.ts'; import { appLocale, formatList, tr } from '../i18n/index.ts';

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

export interface ProfileResult<T> {
  ok: boolean;
  data: T | null;
  errorKind?: string;
  message?: string; /** The server's own reason code, when it sent one. */ reason?: string;
  /** Fields the server could not persist (schema drift partial save). */
  unsavedFields?: string[];
}

/* ---------- Own profile ---------- */
// Share only requests that are currently in flight. The full token isolates
// accounts/rotations; edits start a new generation. Completed data is not cached.
const profileReads = new Map<string, Promise<ProfileResult<OwnProfile>>>();
let profileReadGeneration = 0;
const ownProfileListeners = new Set<() => void>();

/** Notify mounted personal surfaces after a persisted edit, without sharing
 * profile data across screens or accounts. Each subscriber re-reads its session. */
export function subscribeOwnProfileChanges(listener: () => void): () => void {
  ownProfileListeners.add(listener);
  return () => { ownProfileListeners.delete(listener); };
}

function ownProfileChanged(): void {
  profileReadGeneration += 1;
  for (const listener of ownProfileListeners) {
    try { listener(); } catch { /* A UI subscriber cannot fail a completed save. */ }
  }
}

export async function getMyProfile(): Promise<ProfileResult<OwnProfile>> {
  if (!isSupabaseConfigured || !apiBase()) {
    return { ok: false, data: null, errorKind: 'config_error', message: tr('profile.backendNotConfigured') };
  }
  const limit = accountReadLimit(); const token = await limit.run(freshToken).catch(() => undefined); if (token === undefined) return { ok: false, data: null, errorKind: 'network_unreachable', message: tr('profile.networkUnavailable') };
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated', message: tr('profile.pleaseSignIn') };

  const key = `${apiBase()}:${token}:${profileReadGeneration}`;
  const pending = profileReads.get(key);
  if (pending) return pending;
  const request = (async (): Promise<ProfileResult<OwnProfile>> => {
    try {
      const res = await limit.run(() => fetch(`${apiBase()}/api/me/profile`, {
        headers: { Authorization: `Bearer ${token}` }, signal: limit.signal,
      }));
      if (!res.ok) {
        const body = await limit.run(() => res.json()).catch(() => ({}));
        return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message ?? tr('profile.apiStatus', { status: res.status }) };
      }
      return { ok: true, data: await limit.run(() => res.json()) };
    } catch (e) {
      if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable', message: tr('profile.networkUnavailable') };
      return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
    }
  })();
  profileReads.set(key, request);
  try { return await request; }
  finally { if (profileReads.get(key) === request) profileReads.delete(key); }
}

export interface UpdateProfileInput {
  displayName?: string;
  username?: string;
  bio?: string;
  homeCity?: string;
  homeCountry?: string;
  currentCity?: string;
  interests?: string[];
  passportVisibility?: 'public' | 'followers_only' | 'private';
  avatarUrl?: string;
  /** Pixel width of the uploaded avatar (from upload response). */
  avatarImageWidth?: number | null;
  /** Pixel height of the uploaded avatar (from upload response). */
  avatarImageHeight?: number | null;
  coverUrl?: string;
  /** Pixel width of the uploaded cover photo (from upload response). */
  coverImageWidth?: number | null;
  /** Pixel height of the uploaded cover photo (from upload response). */
  coverImageHeight?: number | null;
  travelStyle?: string | null;
  openToMeet?: boolean;
  spokenLanguages?: string[];
  defaultLanguage?: string | null;
  travelStyles?: string[];
  travelPace?: 'slow' | 'balanced' | 'packed' | null;
  budgetStyle?: 'budget' | 'mid-range' | 'luxury' | 'flexible' | null;
  travelGroupStyle?: string[];
  lookingFor?: string[];
  comfortLevel?: string | null;
  availabilityTags?: string[];
  planningStyle?: string | null;
  publicSocialLinks?: Record<string, string>;
  preferredLanguage?: string | null;
  dateOfBirth?: string | null;
  /** Permutation of the five passport section keys; null resets to canonical order. */
  passportSectionOrder?: string[] | null;
  /** Permutation of the five passport tab keys; null resets to canonical order. */
  passportTabOrder?: string[] | null;
  /** Hidden section keys for the owner's passport; null clears all hidden sections. */
  passportHiddenSections?: string[] | null;
  /**
   * Set to true by the onboarding flow after the user completes all steps.
   * Triggers a server-side silent auto-follow of @Portava so the new user's
   * feed is non-empty from day one.
   */
  onboardingComplete?: boolean;
}

// The section editors submit a complete layout. Missing keys cannot acknowledge
// a reset: null is the wire value for the classic order or no hidden sections.
function layoutMatches(data: OwnProfile, patch: UpdateProfileInput): boolean {
  const order = data.passportSectionOrder;
  const hidden = data.passportHiddenSections;
  const requestedOrder = patch.passportSectionOrder;
  const requestedHidden = patch.passportHiddenSections;
  return (requestedOrder === undefined || (requestedOrder === null ? order === null
    : Array.isArray(order) && order.length === requestedOrder.length && order.every((key, i) => key === requestedOrder[i])))
    && (requestedHidden === undefined || (requestedHidden === null ? hidden === null
      : Array.isArray(hidden) && hidden.length === requestedHidden.length && requestedHidden.every(key => hidden.includes(key))));
}

export async function updateMyProfile(patch: UpdateProfileInput, layoutOwnerId?: string): Promise<ProfileResult<OwnProfile>> {
  profileReadGeneration += 1;
  if (!_testAuthToken && (!isSupabaseConfigured || !apiBase())) {
    return { ok: false, data: null, errorKind: 'config_error' };
  }
  const layout = patch.passportSectionOrder !== undefined || patch.passportHiddenSections !== undefined;
  const owner = layout ? captureMessagingOwnerRequest() : null;
  if (layout && (!owner || owner.ownerId !== layoutOwnerId || !owner.isCurrent())) {
    return { ok: false, data: null, errorKind: 'unauthenticated', message: tr('profile.reopenPassportEditLayout') };
  }

  try {
    const token = owner ? null : await freshToken();
    if (!owner && !token) return { ok: false, data: null, errorKind: 'unauthenticated' };
    const res = owner
      ? await fetchOwnedApi('/api/me/profile', { owner, method: 'PATCH', body: patch })
      : await fetch(`${apiBase()}/api/me/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(patch),
      });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message ?? tr('profile.apiStatus', { status: res.status }), ...(typeof (body as any)?.reason === 'string' ? { reason: (body as any).reason } : {}) };
    }
    const data = (await res.json()) as OwnProfile & { unsavedFields?: string[]; warning?: string };
    ownProfileChanged();
    if (Array.isArray(data.unsavedFields) && data.unsavedFields.length > 0) {
      // Partial success: the server saved what it could but dropped some fields
      // (database schema drift). Surface as a failure so every save screen shows
      // the message instead of pretending everything saved.
      return {
        ok: false,
        data,
        errorKind: 'partial_save',
        message: (appLocale() === 'en' ? data.warning : null) ?? tr('profile.someFieldsCouldNotSaved', { unsavedFields: fieldNames(data.unsavedFields) }),
        unsavedFields: data.unsavedFields,
      };
    }
    if (owner && (!owner.isCurrent() || data.id !== owner.ownerId || !layoutMatches(data, patch))) {
      return { ok: false, data: null, errorKind: 'unconfirmed', message: tr('profile.couldNotConfirmSavedLayoutPleaseTry') };
    }
    return { ok: true, data };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  } finally {
    profileReadGeneration += 1;
  }
}

/* ---------- Username check ---------- */

export async function checkUsername(
  username: string,
): Promise<{ available: boolean; reason?: string; alternatives?: string[] }> {
  if (!isSupabaseConfigured || !apiBase()) return { available: false, reason: tr('profile.backendNotConfigured') };
  const token = await freshToken();
  if (!token) return { available: false, reason: tr('profile.notSignedIn') };

  try {
    const res = await fetch(
      `${apiBase()}/api/users/check-username?username=${encodeURIComponent(username.toLowerCase().trim())}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) return { available: false, reason: tr('profile.couldNotCheckUsername') };
    return await res.json();
  } catch {
    return { available: false, reason: tr('common.networkError') };
  }
}

/* ---------- Avatar upload ---------- */

export async function uploadAvatar(uri: string, mimeType = 'image/jpeg'): Promise<ProfileResult<{ url: string; path: string | null; width?: number | null; height?: number | null }>> {
  if (!isSupabaseConfigured || !apiBase()) {
    return { ok: false, data: null, errorKind: 'config_error', message: tr('profile.backendNotConfigured') };
  }
  const token = await freshToken();
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated', message: tr('profile.pleaseSignIn') };

  let blob: Blob;
  try {
    const resp = await fetch(uri);
    blob = await resp.blob();
  } catch (e) {
    return { ok: false, data: null, errorKind: 'read_failed', message: tr('profile.failedReadImageFile') };
  }

  if (blob.size > 5 * 1024 * 1024) {
    return { ok: false, data: null, errorKind: 'too_large', message: tr('profile.avatarMustUnder5Mb') };
  }

  try {
    const res = await fetch(`${apiBase()}/api/me/avatar/upload`, {
      method: 'POST',
      headers: { 'Content-Type': mimeType, Authorization: `Bearer ${token}` },
      body: blob,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: 'upload_failed', message: (body as any)?.message ?? tr('profile.uploadFailed', { status: res.status }) };
    }
    const body = await res.json();
    ownProfileChanged();
    return { ok: true, data: { url: body.url, path: body.path ?? null, width: body.width ?? null, height: body.height ?? null } };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'upload_failed', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

/* ---------- Cover photo upload ---------- */

export async function uploadCover(uri: string, mimeType = 'image/jpeg'): Promise<ProfileResult<{ url: string; path: string | null; width?: number | null; height?: number | null }>> {
  if (!isSupabaseConfigured || !apiBase()) {
    return { ok: false, data: null, errorKind: 'config_error', message: tr('profile.backendNotConfigured') };
  }
  const token = await freshToken();
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated', message: tr('profile.pleaseSignIn') };

  let blob: Blob;
  try {
    const resp = await fetch(uri);
    blob = await resp.blob();
  } catch (e) {
    return { ok: false, data: null, errorKind: 'read_failed', message: tr('profile.failedReadImageFile') };
  }

  if (blob.size > 10 * 1024 * 1024) {
    return { ok: false, data: null, errorKind: 'too_large', message: tr('profile.coverPhotoMustUnder10Mb') };
  }

  try {
    const res = await fetch(`${apiBase()}/api/me/cover/upload`, {
      method: 'POST',
      headers: { 'Content-Type': mimeType, Authorization: `Bearer ${token}` },
      body: blob,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: 'upload_failed', message: (body as any)?.message ?? tr('profile.uploadFailed', { status: res.status }) };
    }
    const body = await res.json();
    return { ok: true, data: { url: body.url, path: body.path ?? null, width: body.width ?? null, height: body.height ?? null } };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'upload_failed', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

/* ---------- Orphan cleanup — called when PATCH /me/profile fails after upload ---------- */

export async function deleteOrphanedAvatar(path: string): Promise<void> {
  if (!isSupabaseConfigured || !apiBase()) return;
  const token = await freshToken();
  if (!token) return;
  try {
    await fetch(`${apiBase()}/api/me/avatar/file`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ path }),
    });
  } catch { /* best-effort */ }
}

export async function deleteOrphanedCover(path: string): Promise<void> {
  if (!isSupabaseConfigured || !apiBase()) return;
  const token = await freshToken();
  if (!token) return;
  try {
    await fetch(`${apiBase()}/api/me/cover/file`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ path }),
    });
  } catch { /* best-effort */ }
}

/* ---------- Public profile (share card) ---------- */

export interface PublicProfileCard {
  id?: string;
  username: string | null;
  displayName: string | null;
  bio?: string | null;
  avatarUrl: string | null;
  coverUrl: string | null;
  tripCount: number;
  stampCount: number;
  visibility: string;
  private?: boolean;
  homeCity?: string | null;
  homeCountry?: string | null;
  travelStyle?: string | null;
  interests?: string[];
  verified?: boolean;
  verificationStatus?: string;
  verifiedAt?: string | null;
  passportVisibility?: string;
  createdAt?: string | null;
  /** True when this profile is an @Portava Official account. */
  isOfficial?: boolean;
}

export async function getPublicProfile(username: string): Promise<ProfileResult<PublicProfileCard>> {
  if (!isSupabaseConfigured || !apiBase()) {
    return { ok: false, data: null, errorKind: 'config_error' };
  }

  try {
    const res = await fetch(
      `${apiBase()}/api/users/${encodeURIComponent(username)}/profile`,
    );
    if (res.status === 404) return { ok: false, data: null, errorKind: 'not_found', message: tr('profile.userNotFound') };
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message ?? tr('profile.apiStatus', { status: res.status }) };
    }
    return { ok: true, data: await res.json() };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

/* ---------- Public passport ---------- */

export async function getPublicPassport(username: string): Promise<ProfileResult<PublicProfile | { private: true }>> {
  if (!apiBase()) {
    return { ok: false, data: null, errorKind: 'config_error' };
  }

  try {
    const res = await readPassportPage(`/api/users/${encodeURIComponent(username)}/passport`);
    if (res.status === 404) return { ok: false, data: null, errorKind: 'not_found', message: tr('profile.userNotFound') };
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: 'db_error', message: (body as any)?.message ?? tr('profile.apiStatus', { status: res.status }) };
    }
    return { ok: true, data: await res.json() };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

/**
 * Enrich raw API postcard objects with derived fields.
 * The API returns `media` (snake_case PostcardMediaItem[]); we derive `hasVideo`
 * and `primaryMediaType` from it so UI components can use them without re-computing.
 */
function enrichPostcard(raw: Record<string, unknown>): PassportPostcard {
  const media = (raw['media'] ?? []) as PostcardMediaItem[];
  const readyMedia = media.filter((m) => m.processing_status === 'ready');
  const primary = readyMedia[0] ?? media[0];
  return {
    ...(raw as unknown as PassportPostcard),
    media,
    hasVideo: media.some((m) => m.media_type === 'video'),
    primaryMediaType: primary?.media_type ?? (raw['mediaUrl'] ? 'image' : 'none'),
  };
}

export type PostcardsSentinel = 'private' | 'blocked' | 'unavailable';

/**
 * What a postcard wall shows instead of postcards: a server sentinel, or
 * 'load_failed' when the read itself failed (never shown as "no postcards").
 */
export type PostcardsWallNotice = PostcardsSentinel | 'load_failed';

export type PublicPostcardsResult =
  | { ok: true; data: PassportPostcard[]; sentinel?: undefined }
  | { ok: true; data: PassportPostcard[]; sentinel: PostcardsSentinel }
  | { ok: false; data: null; errorKind?: string; message?: string };

export async function getPublicPostcards(username: string): Promise<PublicPostcardsResult> {
  if (!apiBase()) return { ok: false, data: null, errorKind: 'config_error' };

  try {
    const res = await readPassportPage(`/api/users/${encodeURIComponent(username)}/passport/postcards`);
    // A failed read is not an empty wall: say so, so the screen can too.
    if (res.status === 404) return { ok: false, data: null, errorKind: 'not_found', message: tr('profile.userNotFound') };
    if (!res.ok) return { ok: false, data: null, errorKind: 'db_error', message: tr('profile.apiStatus', { status: res.status }) };
    const body = await res.json();
    // Detect sentinel shapes returned by the API.
    if (body.blocked === true)     return { ok: true, data: [], sentinel: 'blocked' };
    if (body.unavailable === true) return { ok: true, data: [], sentinel: 'unavailable' };
    if (body.private === true)     return { ok: true, data: [], sentinel: 'private' };
    const raw: Record<string, unknown>[] = body.postcards ?? [];
    return { ok: true, data: raw.map(enrichPostcard) };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

/* ---------- Own stamps ----------
 * getMyStamps (GET /api/me/passport/stamps) was removed: the passport screen
 * now has a single stamps pipeline — usePassport pages GET /api/stamps/me via
 * services/passportStamps.getMyPassportStamps and derives legacy shapes from
 * it, so the same stamps are no longer downloaded twice from two endpoints.
 */

/* ---------- Own passport postcards ---------- */

export async function getMyPassportPostcards(): Promise<ProfileResult<PassportPostcard[]>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: true, data: [] };
  const token = await freshToken();
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const res = await fetch(`${apiBase()}/api/me/passport/postcards`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return { ok: false, data: null, errorKind: 'db_error', message: tr('profile.apiStatus', { status: res.status }) }; // not "no postcards": usePassport's snapshot guard (§28.11) reads ok
    const body = await res.json();
    const raw: Record<string, unknown>[] = body.postcards ?? [];
    return { ok: true, data: raw.map(enrichPostcard) };
  } catch (e) {
    return { ok: false, data: null, errorKind: isNetworkError(e) ? 'network_unreachable' : 'db_error' };
  }
}

/* ---------- Postcard actions ---------- */

export interface PostcardPatch {
  note?: string | null;
  visibility?: 'public' | 'private' | 'trip_only';
  pin?: boolean;
}

export async function updatePostcard(id: string, patch: PostcardPatch): Promise<ProfileResult<PassportPostcard>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const token = await freshToken();
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const res = await fetch(`${apiBase()}/api/passport/postcards/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    return { ok: true, data: await res.json() };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

export async function removePostcard(id: string): Promise<ProfileResult<null>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const token = await freshToken();
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const res = await fetch(`${apiBase()}/api/passport/postcards/${id}/remove`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 204) return { ok: true, data: null };
    const body = await res.json().catch(() => ({}));
    return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

// ── Privacy settings ──────────────────────────────────────────────────────────

export interface PrivacySettings {
  profile_visibility: 'public' | 'followers_only' | 'private';
  show_profile_picture_publicly: boolean;
  show_current_city: boolean;
  show_home_country: boolean;
  show_visited_places: boolean;
  show_upcoming_trips: boolean;
  show_past_trips: boolean;
  show_posts: boolean;
  show_stamps: boolean;
  show_friends: boolean;
  show_followers: boolean;
  show_real_name: boolean;
  allow_messages_from: 'everyone' | 'friends' | 'followers' | 'nobody';
  allow_friend_requests: boolean;
  allow_follow: boolean;
  allow_tagging: boolean;
  allow_profile_discovery: boolean;
  delayed_posting_default: boolean;
  precise_location_visible: boolean;
}

export async function getPrivacySettings(): Promise<ProfileResult<PrivacySettings>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const token = await freshToken();
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const res = await fetch(`${apiBase()}/api/me/privacy`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    return { ok: true, data: await res.json() };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

export async function updatePrivacySettings(
  fields: Partial<PrivacySettings>,
): Promise<ProfileResult<PrivacySettings>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const token = await freshToken();
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated' };

  try {
    const res = await fetch(`${apiBase()}/api/me/privacy`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(fields),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    return { ok: true, data: await res.json() };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

// ── Account status ────────────────────────────────────────────────────────────

export type AccountStatus = 'active' | 'deactivated' | 'pending_deletion';

export interface AccountStatusResult {
  accountStatus: AccountStatus;
  deletionScheduledAt: string | null;
  reactivateUntil?: string | null;
  selfRecoverableUntil?: string | null;
}

/**
 * errorKind returned when the CLIENT could not mint an access token for a
 * request — `freshToken()` returned null.
 *
 * It is deliberately NOT 'unauthenticated', and the distinction is the whole of
 * task 3658. 'unauthenticated' is the SERVER's verdict on a token it actually
 * received: `requireUser` (api-server `lib/http.ts`) answers 401
 * `{ error: 'unauthenticated' }` for a missing, malformed, invalid or expired
 * bearer token. Both used to arrive here under the same name, so no caller
 * could tell them apart.
 *
 * They are not the same fact and they do not license the same response:
 *
 *   - a 401 IS a statement about the caller's credentials;
 *   - `freshToken()` returning null is a statement about ONE token mint, and
 *     says nothing at all about whether the user is signed in. The session can
 *     be entirely live while a single mint loses a refresh race, is handed
 *     auth-js's cached refresh failure during its cooldown window, or has its
 *     rotation dropped by auth-js's commit guard.
 *
 * Reporting the second as 'unauthenticated' states something that is not true,
 * and `SessionContext.fetchAccountStatus` — which fails closed on anything it
 * cannot read as a transient — then put a full-page "Couldn't verify your
 * account" wall in front of a signed-in user whose other requests were
 * succeeding at the same moment.
 *
 * NOTE the 13 other `freshToken()` call sites in this file still return
 * 'unauthenticated' for the same non-fact. They are the same latent defect and
 * are deliberately NOT changed here: each one's caller decides something
 * different on it (`PulseCreate.machine.ts:224` force-signs-out, for instance),
 * and re-deciding those without a reproduction for each is how a fix becomes a
 * new bug. Named rather than silently half-fixed.
 */
export const TOKEN_UNAVAILABLE = 'token_unavailable';

export async function getAccountStatus(): Promise<ProfileResult<AccountStatusResult>> {
  if (!isSupabaseConfigured || !apiBase()) {
    return { ok: false, data: null, errorKind: 'config_error', message: tr('profile.backendNotConfigured') };
  }
  const limit = accountReadLimit(); const token = await limit.run(freshToken).catch(() => undefined); if (token === undefined) return { ok: false, data: null, errorKind: 'network_unreachable', message: tr('profile.networkUnavailable') };
  if (!token) {
    return {
      ok: false,
      data: null,
      errorKind: TOKEN_UNAVAILABLE,
      message: tr('profile.couldNotObtainSessionToken'),
    };
  }

  try {
    const res = await limit.run(() => fetch(`${apiBase()}/api/me/account-status`, {
      headers: { Authorization: `Bearer ${token}` }, signal: limit.signal,
    }));
    if (!res.ok) {
      const body = await limit.run(() => res.json()).catch(() => ({})); // a stalled body must not turn a refusal into 'offline'
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message ?? tr('profile.apiStatus', { status: res.status }) };
    }
    return { ok: true, data: await limit.run(() => res.json()) };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable', message: tr('profile.networkUnavailable') };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

// ── Account controls ──────────────────────────────────────────────────────────

export async function deactivateAccount(owner?: MessagingOwnerRequest): Promise<ProfileResult<{ deactivated: boolean; reactivateUntil: string }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };

  try {
    const res = await fetchOwnedApi('/api/me/deactivate', {
      method: 'POST',
      owner,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    const data = await res.json();
    if (data?.deactivated !== true) return { ok: false, data: null, errorKind: 'db_error', message: tr('profile.theAccountChangeNotConfirmedPleaseCheck') };
    return { ok: true, data };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

/* ---------- Profile analytics ---------- */

export interface ProfileAnalytics {
  profileViews: { sevenDay: number; thirtyDay: number };
  followerGrowth: { sevenDay: number; thirtyDay: number };
  postImpressions7d: number;
  stampsEarned: number;
  milestones: Array<{ level: number; celebratedAt: string }>;
}

export async function getProfileAnalytics(): Promise<ProfileResult<ProfileAnalytics>> {
  if (!isSupabaseConfigured || !apiBase()) {
    return { ok: false, data: null, errorKind: 'config_error', message: tr('profile.backendNotConfigured') };
  }
  const token = await freshToken();
  if (!token) return { ok: false, data: null, errorKind: 'unauthenticated', message: tr('profile.pleaseSignIn') };

  try {
    const res = await fetch(`${apiBase()}/api/me/profile/analytics`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message ?? tr('profile.apiStatus', { status: res.status }) };
    }
    return { ok: true, data: await res.json() };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable', message: tr('profile.networkUnavailable') };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

export async function reactivateAccount(owner?: MessagingOwnerRequest): Promise<ProfileResult<{ reactivated: boolean }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };

  try {
    const res = await fetchOwnedApi('/api/me/reactivate', {
      method: 'POST',
      owner,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    const data = await res.json();
    if (data?.reactivated !== true) return { ok: false, data: null, errorKind: 'db_error', message: tr('profile.theAccountChangeNotConfirmedPleaseCheck') };
    return { ok: true, data };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

export async function requestAccountDeletion(owner?: MessagingOwnerRequest): Promise<ProfileResult<{ deletionScheduled: boolean; scheduledAt: string | null; selfRecoverableUntil: string | null }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };

  try {
    const res = await fetchOwnedApi('/api/me/delete-request', {
      method: 'POST',
      owner,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    const data = await res.json();
    if (data?.deletionScheduled !== true) return { ok: false, data: null, errorKind: 'db_error', message: tr('profile.theAccountChangeNotConfirmedPleaseCheck') };
    return { ok: true, data };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

export interface DeletionRequestState {
  pending: boolean;
  scheduledAt: string | null;
  selfRecoverableUntil: string | null;
}

/** Whether this account has a pending deletion request, and when it runs. */
export async function getAccountDeletionRequest(owner?: MessagingOwnerRequest): Promise<ProfileResult<DeletionRequestState>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };

  try {
    const res = await fetchOwnedApi('/api/me/delete-request', {
      owner,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    const body = (await res.json()) as any;
    return {
      ok: true,
      data: { pending: body?.pending === true, scheduledAt: typeof body?.scheduledAt === 'string' ? body.scheduledAt : null, selfRecoverableUntil: typeof body?.selfRecoverableUntil === 'string' ? body.selfRecoverableUntil : null },
    };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

/** Cancels a pending deletion request; the server makes the account active again. */
export async function cancelAccountDeletion(owner?: MessagingOwnerRequest): Promise<ProfileResult<{ cancelled: boolean; accountStatus: 'active' | 'deactivated' }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };

  try {
    const res = await fetchOwnedApi('/api/me/delete-request', {
      method: 'DELETE',
      owner,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, data: null, errorKind: (body as any)?.error ?? 'db_error', message: (body as any)?.message };
    }
    const data = await res.json();
    if (data?.cancelled !== true) return { ok: false, data: null, errorKind: 'db_error', message: tr('profile.theAccountChangeNotConfirmedPleaseCheck') };
    return { ok: true, data };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : tr('profile.unknownError') };
  }
}

// Public links also work without a session. An authenticated read must never
// fall back to the anonymous branch while an account switch is in progress.
async function readPassportPage(path: string) {
  const owner = captureMessagingOwnerRequest();
  if (owner) return fetchOwnedApi(path, { owner });
  const scope = currentDiscoveryScope();
  const current = () => scope.viewer === ANONYMOUS_VIEWER && isCurrentDiscoveryScope(scope);
  if (!current() || await freshToken() || !current()) throw new Error('Viewer changed'); // i18n-ignore: never shown, the reader's screen has its own words
  const response = await fetch(ownedApiEndpoint(path).href, {
    redirect: 'error', credentials: 'omit', cache: 'no-store',
  });
  if (!current()) throw new Error('Viewer changed'); // i18n-ignore: never shown
  return {
    ok: response.ok, status: response.status,
    json: async () => {
      const data = await response.json();
      if (!current()) throw new Error('Viewer changed'); // i18n-ignore: never shown
      return data;
    },
  };
}

/** Same limit as fetchOwnedApi: Android's own network timeout is unlimited. */
const ACCOUNT_READ_LIMIT_MS = 10_000;

/** One deadline shared by every step of a read (token, headers, body). */
function accountReadLimit() {
  const controller = new AbortController();
  const deadline = Date.now() + ACCOUNT_READ_LIMIT_MS;
  return {
    signal: controller.signal,
    async run<T>(step: () => Promise<T>): Promise<T> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          // isNetworkError reads this wording as network_unreachable.
          reject(new Error('Network request failed: no answer in time')); // i18n-ignore: isNetworkError reads these words
          controller.abort();
        }, Math.max(1, deadline - Date.now()));
      });
      try { return await Promise.race([expired, step()]); }
      finally { clearTimeout(timer); }
    },
  };
}

/** The server's warning and its field names are English. In another language the fields are called what the edit screens call them. */
function fieldNames(fields: string[]): string {
  if (appLocale() === 'en') return fields.join(', ');
  const names: Record<string, string> = {
    displayName: tr('profile.displayName'), spokenLanguages: tr('profile.languagesISpeak'), travelStyles: tr('profile.travelStyle'),
    travelPace: tr('profile.travelPace'), budgetStyle: tr('profile.budgetStyle'), travelGroupStyle: tr('profile.iTravelAs'),
    lookingFor: tr('profile.lookingFor'), comfortLevel: tr('profile.vibeComfortLevel'), availabilityTags: tr('profile.availability'),
    planningStyle: tr('profile.planningStyle'), coverUrl: tr('profile.coverPhoto2'), preferredLanguage: tr('profile.preferredLanguage'),
    passportHiddenSections: tr('profile.passportLayout'),
  };
  return formatList(fields.map(field => names[field] ?? field));
}

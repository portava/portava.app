/**
 * Find Your Circle — API service layer.
 *
 * All calls go through the Express API server (`/api/circle/...`).
 * Uses the same freshToken/authedFetch pattern as intelligence.ts.
 * No GPS or precise location is ever sent or received.
 */
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { captureMessagingLogin } from './messagingOwnerRequest.ts';
import { fetchOwnedApi, RequestNotSentError } from './ownedApiRequest.ts';
import { freshToken as freshApiToken } from './apiToken.ts';

export type VisibilityMode = 'status_only' | 'approximate_area' | 'venue_checkin';
export type ContextSharingDefault = 'off' | VisibilityMode;

export interface CircleSettings {
  globalEnabled: boolean;
  visibilityMode: VisibilityMode;
  tripSharingDefault: ContextSharingDefault;
  eventSharingDefault: ContextSharingDefault;
  isPaused: boolean;
  pausedUntil: string | null;
  consentVersion: string | null;
  consentedAt: string | null;
  currentConsentVersion: string;
  updatedAt: string | null;
}

export interface CircleContextSettings {
  enabled: boolean;
  visibilityModeOverride: VisibilityMode | null;
  paused: boolean;
  pausedUntil: string | null;
  updatedAt: string | null;
}

export interface CircleMember {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  status: string | null;
  statusLabel: string | null;
  visibilityMode: string;
  freshnessLabel: string;
  lastUpdatedAt: string | null;
  approximateLabel: string | null;
  venueLabel: string | null;
  /** Broad-area coordinates for map pins. Always null in V1; populated in V2. */
  publicLat: number | null;
  publicLng: number | null;
  isStale: boolean;
  canMessage: boolean;
  canViewProfile: boolean;
  safetyActionsAllowed: boolean;
  presenceAbsent: boolean;
  expiresAt?: string | null;
  /** True when the member holds verified traveler status. */
  verified?: boolean;
}

export interface CircleWatcher {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface CircleMembersPage {
  members: CircleMember[];
  totalCount: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface MeetingPoint {
  id: string;
  venueLabel: string | null;
  approximateLabel: string | null;
  description: string | null;
  /** Coordinates for directions and map pin. Always null in V1; populated in V2. */
  lat: number | null;
  lng: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CheckInResult {
  id: string | null;
  checkinType: string | null;
  createdAt: string | null;
}

type ServiceResult<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };

const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

async function freshToken(): Promise<string | null> {
  if (!isSupabaseConfigured) return null;
  return freshApiToken();
}

async function authedFetch(path: string, opts: RequestInit = {}): Promise<Response> {
  const token = await freshToken();
  return fetch(`${apiBase()}${path}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers ?? {}),
    },
  });
}

// ── Membership check ──────────────────────────────────────────────────────────

/**
 * Returns true if the current user is an accepted Circle member for the given
 * context (trip or event).  Returns false on any error — never throws.
 * Used by the Telegraph thread to gate circle_status_card rendering.
 */
export async function checkCircleMembership(
  contextType: 'trip' | 'event',
  contextId: string,
): Promise<boolean> {
  if (!isSupabaseConfigured || !apiBase()) return false;
  try {
    const res = await authedFetch(`/api/circle/contexts/${contextType}/${contextId}/is-member`);
    if (!res.ok) return false;
    const data = await res.json();
    return data.isMember === true;
  } catch {
    return false;
  }
}

// ── Global settings ───────────────────────────────────────────────────────────

export async function getCircleSettings(): Promise<ServiceResult<CircleSettings>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch('/api/circle/settings');
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

export async function patchCircleSettings(patch: {
  globalEnabled?: boolean;
  visibilityMode?: VisibilityMode;
  tripSharingDefault?: ContextSharingDefault;
  eventSharingDefault?: ContextSharingDefault;
  isPaused?: boolean;
  consentVersion?: string;
}): Promise<ServiceResult<CircleSettings>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch('/api/circle/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? data.message ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

export async function pauseAllCircleSharing(): Promise<ServiceResult<CircleSettings>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch('/api/circle/pause-all', { method: 'POST' });
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

/**
 * Called when the app transitions to "background" or "inactive" (AppState).
 * Tells the server to pause the caller's Circle presence across all active
 * contexts so other members don't see a stale "active" badge after the app
 * closes.  Errors are swallowed — this is best-effort and must never surface
 * UI to the user (they may already be gone when the call fires).
 */
export async function pauseOnSessionEnd(): Promise<void> {
  if (!isSupabaseConfigured || !apiBase()) return;
  try {
    await authedFetch('/api/circle/pause-on-session-end', { method: 'POST' });
  } catch {
    // Network errors on background transition are expected — swallow silently.
  }
}

// ── Per-context settings ──────────────────────────────────────────────────────

export async function getCircleContextSettings(
  contextType: 'trip' | 'event',
  contextId: string,
): Promise<ServiceResult<CircleContextSettings>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch(`/api/circle/contexts/${contextType}/${contextId}/settings`);
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

export async function patchCircleContextSettings(
  contextType: 'trip' | 'event',
  contextId: string,
  patch: {
    enabled?: boolean;
    visibilityModeOverride?: VisibilityMode | null;
    pausedUntil?: string | null;
  },
): Promise<ServiceResult<CircleContextSettings>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch(`/api/circle/contexts/${contextType}/${contextId}/settings`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? data.message ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

// ── Circle members ────────────────────────────────────────────────────────────

export async function getCircleMembers(
  contextType: 'trip' | 'event',
  contextId: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<ServiceResult<CircleMembersPage>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const params = new URLSearchParams();
    if (opts.limit != null) params.set('limit', String(opts.limit));
    if (opts.offset != null) params.set('offset', String(opts.offset));
    const qs = params.toString() ? `?${params}` : '';
    const res = await authedFetch(`/api/circle/contexts/${contextType}/${contextId}/members${qs}`);
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

// ── Who can see me ────────────────────────────────────────────────────────────

export async function getWhoCanSeeMe(
  contextType: 'trip' | 'event',
  contextId: string,
): Promise<ServiceResult<{ members: CircleWatcher[] }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch(`/api/circle/contexts/${contextType}/${contextId}/who-can-see-me`);
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

// ── Pause / resume per-context ────────────────────────────────────────────────

export async function pauseCircleContext(
  contextType: 'trip' | 'event',
  contextId: string,
): Promise<ServiceResult<{ paused: boolean }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch(`/api/circle/contexts/${contextType}/${contextId}/pause`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

export async function resumeCircleContext(
  contextType: 'trip' | 'event',
  contextId: string,
): Promise<ServiceResult<{ paused: boolean }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch(`/api/circle/contexts/${contextType}/${contextId}/resume`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

// ── My own presence ───────────────────────────────────────────────────────────
// The /members endpoint excludes the current user. Use this to fetch the
// viewer's own presence row for the pinned self-row at the top of Circle.

export async function getMyPresence(
  contextType: 'trip' | 'event',
  contextId: string,
): Promise<ServiceResult<CircleMember>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch(`/api/circle/contexts/${contextType}/${contextId}/my-presence`);
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

// ── Check-in ──────────────────────────────────────────────────────────────────

export async function postCheckIn(
  contextType: 'trip' | 'event',
  contextId: string,
  payload: {
    checkinType: 'arrived' | 'with_group' | 'leaving' | 'safe';
    note?: string | null;
    venueLabel?: string | null;
    approximateLabel?: string | null;
  },
): Promise<ServiceResult<CheckInResult>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch(`/api/circle/contexts/${contextType}/${contextId}/check-in`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? data.message ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

// ── Meeting point ─────────────────────────────────────────────────────────────

export async function getMeetingPoint(
  contextType: 'trip' | 'event',
  contextId: string,
): Promise<ServiceResult<{ meetingPoint: MeetingPoint | null }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch(`/api/circle/contexts/${contextType}/${contextId}/meeting-point`);
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

export async function postMeetingPoint(
  contextType: 'trip' | 'event',
  contextId: string,
  payload: {
    venueLabel?: string | null;
    approximateLabel?: string | null;
    description?: string | null;
  },
): Promise<ServiceResult<MeetingPoint>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch(`/api/circle/contexts/${contextType}/${contextId}/meeting-point`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? data.message ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

export async function patchMeetingPoint(
  contextType: 'trip' | 'event',
  contextId: string,
  payload: {
    venueLabel?: string | null;
    approximateLabel?: string | null;
    description?: string | null;
  },
): Promise<ServiceResult<MeetingPoint>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch(`/api/circle/contexts/${contextType}/${contextId}/meeting-point`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? data.message ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

// ── Compass suggestions ───────────────────────────────────────────────────────

export interface CompassCircleCard {
  cardType: 'circle_active' | 'turn_on_circle' | 'set_meeting_point';
  contextType: string;
  contextId: string;
  contextTitle: string;
  metadata: {
    activeCount?: number;
    othersActiveCount?: number;
  };
}

/**
 * Returns Circle-state suggestion cards for the caller's active Circle contexts.
 * Each card is an actionable prompt the Compass feed surfaces.
 * Returns an empty array when the caller has no contexts or the flag is off.
 */
export async function getCompassSuggestions(): Promise<ServiceResult<{ cards: CompassCircleCard[] }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch('/api/circle/compass-suggestions');
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    return { ok: false, error: data.error ?? 'unknown', status: res.status };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

// ── Need help — TM-social MAP-F08 ────────────────────────────────────────────

/**
 * POST /circle/contexts/:type/:id/need-help — raise a need-help alert in a
 * trip/event Circle.
 *
 * What the server does, and therefore what the UI may claim: it marks the
 * caller's presence `needs_help`, logs a check-in, writes an audit event and
 * sends ONE push to the context's HOST (never to every member, and never with
 * a location — routes/circle.ts). The response carries no GPS, no member list
 * and no delivery receipt, so the most the client can truthfully say is that
 * the host alert was sent. It is rate-limited (429) for spam, not for safety.
 */
/** How long the app waits for the need-help answer before it says the outcome is unknown. The server bounds its own host step at 8 s. */
export const NEED_HELP_ANSWER_LIMIT_MS = 10_000;

/**
 * `error` on a failure is what the screen words (components/circle/needHelpCopy.ts):
 *  - the server's `reason` on a 200 that was not acknowledged;
 *  - the server's own `error` on a refusal it wrote itself (400, 403, 429, 500 …);
 *  - `no_answer`: no reply inside the limit, or the request threw. The alert MAY have been stored;
 *  - `unreadable_answer`: a 502 or 504 from a gateway, or a reply with no readable body or reason.
 *    Again the alert may have been stored;
 *  - `not_configured`: the app has no server to ask, so nothing was sent.
 */
export async function postNeedHelp(
  contextType: 'trip' | 'event',
  contextId: string,
  note?: string | null,
  owner = captureMessagingLogin(),
): Promise<ServiceResult<{ acknowledged: boolean }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  type Answer = ServiceResult<{ acknowledged: boolean }>;
  if (!owner) return {ok:false, error:'sign_in_unchecked'};
  const end = Date.now() + NEED_HELP_ANSWER_LIMIT_MS;
  const path = `/api/circle/contexts/${contextType}/${encodeURIComponent(contextId)}/need-help`;
  const unsent: Answer = {ok:false, error:'sign_in_unchecked'};
  // Keep one deadline across token lookup, both sends and the response body.
  // A lost reply may follow a delivered alert and must never trigger a retry.
  for (let attempt = 0; attempt < 2; attempt++) {
    const remaining = end - Date.now();
    if (remaining <= 0 || !owner.isCurrent()) return unsent;
    try {
      const res = await fetchOwnedApi(path, {
        owner, timeoutMs:remaining, method:'POST', body:note ? {note} : {},
      });
      const data = await res.json().catch(() => null);
      if (res.status === 503 && data?.error === 'degraded_unavailable' &&
          data.reason === 'sign_in_unchecked' && data.retryable === true) {
        if (attempt || end - Date.now() <= 500) return unsent;
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }
      if (res.ok && data?.acknowledged === true) return { ok:true, data:{acknowledged:true} };
      if (res.ok) return {ok:false, error:typeof data?.reason === 'string' ? data.reason : 'unreadable_answer', status:res.status};
      const ours = res.status !== 502 && res.status !== 504 && typeof data?.error === 'string';
      return {ok:false, error:ours ? data.error : 'unreadable_answer', status:res.status};
    } catch (error) {
      return error instanceof RequestNotSentError ? unsent : {ok:false, error:'no_answer'};
    }
  }
  return unsent;
}

/**
 * Trip Crew Location — mobile service layer
 *
 * Typed fetch helpers for all trip crew location endpoints.
 * Pattern: same as safeReturn.ts / trips.ts — EXPO_PUBLIC_API_BASE_URL + supabase Bearer token.
 */
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts'; import { captureOwnerWhileAnonymous } from '../../../services/observedOwnerSnapshot.ts'; import { signedInAccount } from '../../../services/missingToken.ts'; import { viewerKeyForToken } from '../../../services/discoveryViewerScope.ts';
import { freshToken as freshApiToken } from '../../../services/apiToken.ts';
import { serviceFailure, thrownFailure } from '../../../services/serviceFailure.ts'; import { isDefiniteRefusal } from '../../../lib/refreshFailure.ts'; import { tr } from '../../../i18n/index.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

export type CrewStatusLabel =
  | 'not_shared'
  | 'city_only'
  | 'neighborhood'
  | 'nearby'
  | 'arrived'
  | 'safe_return_active'
  | 'live_sharing_active'
  | 'location_hidden';

export interface CrewMemberCard {
  /** Only the roster can confirm an eligible share recipient. */
  canReceiveLiveShare?: boolean;
  userId: string;
  name: string | null;
  handle: string | null;
  avatarUrl: string | null;
  statusLabel: CrewStatusLabel;
  areaLabel: string | null;
  planCheckInStatus: string | null;
  safeReturnActive: boolean;
  liveShareActive: boolean;
  liveShareExpiresAt: string | null;
  ghostMode: boolean;
  updatedAt: string | null;
  // ── §10.1 / §10.2, by the spec's names — what the server has carried since
  // census-trips §40.6 and this client did not read until §58 ─────────────
  /**
   * Exact coordinates. Present ONLY when the server put them there: an active
   * live-share grant to this viewer, hotel/home blur off, and a position
   * judged LIVE / RECENT on its own clock (api-server domain/trips/services/tripCrewLocation.ts).
   * Map spec §23's "permitted temporary precise" — never invented here.
   */
  exactCoords?: { lat: number; lng: number } | null;
  /** Legacy bucket on the same clock as `freshnessClass`. */
  freshness?: 'live' | 'recent' | 'stale' | null;
  /** §10.2 LIVE | RECENT | LAST_KNOWN | OFFLINE, judged on the position's own clock. */
  freshnessClass?: 'LIVE' | 'RECENT' | 'LAST_KNOWN' | 'OFFLINE';
  /** §10.1 observed_at — the instant `freshnessClass` is about. */
  observedAt?: string | null;
  observedAtSource?: 'last_known_at' | 'updated_at' | null;
  /** §10.1 source: the client's own word for how it got the fix. */
  source?: string | null;
  /** §10.1 confidence: the device's accuracy, banded by the server. */
  confidence?: 'HIGH' | 'MEDIUM' | 'LOW' | 'INSUFFICIENT';
  /** Appendix B: why presence is withheld; null when it is shown. */
  presenceReason?: 'TRIP_PRESENCE_GHOST' | 'TRIP_PRESENCE_HIDDEN' | null;
}

export interface CrewMapResponse {
  members: CrewMemberCard[];
  totalCount: number;
  featureEnabled: boolean; /** Whether somebody has arrived could not be read, so a missing arrival says nothing. */ checkInsUnreadable?: boolean;
}

export interface CrewPreferences {
  defaultVisibility: 'hidden' | 'city_only' | 'neighborhood' | 'nearby' | 'arrived_only';
  ghostModeEnabled: boolean;
  shareArrivalStatus: boolean;
  shareSafeReturnStatus: boolean;
  updatedAt: string | null;
}

export interface ActiveLiveShare {
  sessionId: string;
  userId: string;
  visibilityLevel: string;
  expiresAt: string;
  startedAt: string; /** From a newer server. */ secondsRemaining?: number;
  allowedMemberIds?: string[];
}

export type ShareDuration = '15m' | '30m' | '1h' | 'plan_end';

// ── Helpers ───────────────────────────────────────────────────────────────────

const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

async function authHeaders(): Promise<Record<string, string>> {
  const token = await freshApiToken();
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

type Owner = { readonly isCurrent: () => boolean };
/** Also while Discovery is anonymous after a failed token refresh: somebody is still signed in. */
const ownerOrLogin = (): Owner | null => captureMessagingOwnerRequest() ?? captureOwnerWhileAnonymous();
/** For what the person asked for: a Discovery change on the way does not drop it, only a change of login does. */
const loginFirst = (): Owner | null => captureOwnerWhileAnonymous() ?? captureMessagingOwnerRequest();

async function apiFetch<T>(
  path: string,
  opts: RequestInit = {}, capture: () => Owner | null = captureMessagingOwnerRequest,
): Promise<{ ok: true; data: T } | { ok: false; error: string; temporary?: boolean; /** The server's own word for a refusal, such as not_member. */ code?: string; /** What else it says beside that. */ body?: unknown; /** It was sent, and nobody heard the answer. */ unheard?: true }> {
  try {
    const owner = capture(), account = signedInAccount();
    const changed = { ok: false as const, error: tr('tripLive.checkSignedAccountTryAgain') };
    if (!owner) return changed;
    const headers = await authHeaders();
    const token = headers.Authorization?.slice('Bearer '.length);
    if (!owner.isCurrent() || opts.signal?.aborted || (account && token && viewerKeyForToken(token) !== account)) return changed; // never with another account's token
    const res = await fetch(`${apiBase()}${path}`, {
      ...opts,
      headers: { ...headers, ...(opts.headers as any) },
    });
    const json = await res.json().catch(() => ({}));
    if (!owner.isCurrent() || opts.signal?.aborted) return { ...changed, unheard: true };
    const noAnswer = res.status === 401 && !token; // a 401 to a request that had no token to send is no answer about this account
    if (!res.ok) return { ok: false, temporary: noAnswer || !isDefiniteRefusal(res.status), code: (json as any)?.error, body: json, error: serviceFailure('tripCrewLocation', res, noAnswer ? null : (json as any).message,
      noAnswer ? tr('tripLive.couldNotCheckSignTryAgain') : opts.method ? tr('tripLive.couldNotUpdateCrewLocationSettings') : tr('tripLive.couldNotLoadCrewLocations')) };
    return { ok: true, data: json as T };
  } catch (e: any) {
    return { ok: false, error: thrownFailure('tripCrewLocation', e), temporary: true };
  }
}

// ── Crew map ──────────────────────────────────────────────────────────────────

export async function getCrewMap(tripId: string, signal?: AbortSignal) {
  const result = await apiFetch<CrewMapResponse>(`/api/trips/${tripId}/crew/map`, { signal }, ownerOrLogin);
  if (!result.ok) return result;
  if (!Array.isArray(result.data?.members)) return { ok: false as const, error: tr('tripLive.couldNotVerifyCrewLocations') };
  // Older servers returned a pin for approximate shares. None of the current
  // choices authorizes displaying or retaining a point.
  return { ...result, data: { ...result.data, members: result.data.members.map(member => ({ ...member, exactCoords: null })) } };
}

// ── Preferences ───────────────────────────────────────────────────────────────

export async function getCrewPreferences(tripId: string, signal?: AbortSignal) {
  return apiFetch<CrewPreferences>(`/api/trips/${tripId}/crew/location-preferences`, { signal }, ownerOrLogin);
}

export async function updateCrewPreferences(
  tripId: string,
  patch: Partial<{
    defaultVisibility: CrewPreferences['defaultVisibility'];
    ghostModeEnabled: boolean;
    shareArrivalStatus: boolean;
    shareSafeReturnStatus: boolean;
  }>, signal?: AbortSignal,
) {
  return apiFetch<{ ok: boolean }>(`/api/trips/${tripId}/crew/location-preferences`, {
    method: 'PUT', signal,
    body: JSON.stringify(patch),
  }, loginFirst);
}

// ── Ghost mode ────────────────────────────────────────────────────────────────

export async function enableGhostMode(tripId: string, signal?: AbortSignal) {
  return apiFetch<{ ok: boolean }>(`/api/trips/${tripId}/crew/ghost-mode/enable`, {
    method: 'POST', signal,
  }, loginFirst);
}

export async function disableGhostMode(tripId: string, signal?: AbortSignal) {
  return apiFetch<{ ok: boolean }>(`/api/trips/${tripId}/crew/ghost-mode/disable`, {
    method: 'POST', signal,
  }, loginFirst);
}

// ── Live share ────────────────────────────────────────────────────────────────

export async function startLiveShare(
  tripId: string,
  opts: {
    duration: ShareDuration;
    visibilityLevel?: 'city_only' | 'neighborhood' | 'nearby';
    allowedMemberIds: string[];
  }, signal?: AbortSignal,
) {
  return apiFetch<{ ok: boolean; sessionId: string; expiresAt: string }>(
    `/api/trips/${tripId}/crew/live-share/start`,
    { method: 'POST', signal, body: JSON.stringify(opts) },
  );
}

export async function stopLiveShare(tripId: string, signal?: AbortSignal) {
  return apiFetch<{ ok: boolean }>(`/api/trips/${tripId}/crew/live-share/stop`, {
    method: 'POST', signal,
  }, loginFirst);
}

export async function getActiveLiveShares(tripId: string, signal?: AbortSignal) {
  return apiFetch<{ liveShares: ActiveLiveShare[]; /** Settings hide this person from everybody. Null: could not be checked. Absent: an older server. */ sharingPaused?: boolean | null }>(
    `/api/trips/${tripId}/crew/live-shares`, { signal }, ownerOrLogin,
  );
}

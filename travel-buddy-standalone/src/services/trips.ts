import { withServiceRequest } from './serviceRequest.ts';
/**
 * Profiles + Trips services — typed wrappers over supabase-js. Map DB rows
 * (snake_case) to the app's types (camelCase). UI calls these, never supabase
 * tables directly.
 */
import { postTripInvitation } from './tripInvitationResponse.ts';
import { captureMessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';
import { supabase, isSupabaseConfigured, authedClient } from '../lib/supabase.ts';
import type { TripStatus, TripVisibility } from '../types/models.ts';
import { MAX_INVITE_ACCEPT_ATTEMPTS, isRetriableStatus, retryDelayMs } from '../lib/inviteRetryGuard.ts';
import { isCurrentSessionToken, freshToken as freshApiToken } from './apiToken.ts'; import type { TripDestinationGeo } from '../lib/tripDestinationGeo.ts'; const TRIP_GEO_KEYS = ['destinationLat', 'destinationLng', 'destinationPlaceId', 'timezone'] as const;

const API_BASE = (() => {
  const d = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  return d.endsWith('/') ? d.slice(0, -1) : d;
})();

/** Converts server-relative /api/... cover URLs to absolute so React Native image loaders work. */
function resolveApiUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith('/')) return `${API_BASE}${url}`;
  return url;
}

// NOTE: profile reads/updates must go through services/profile.ts
// (getMyProfile / updateMyProfile), which surfaces partial saves
// (`partial_save` / unsavedFields) and typed errors — do not re-add them here.

/* ---------- Trips ---------- */
export interface TripRow {
  id: string;
  ownerId: string;
  title: string;
  destinationCity: string;
  destinationCountry: string | null;
  neighborhoods: string[];
  startDate: string | null;
  endDate: string | null;
  status: TripStatus;
  visibility: TripVisibility;
  travelStyle: string | null;
  openToMeet: boolean;
  coverUrl: string | null;
  coverMediaType: 'image' | 'video' | null;
  progress: number;
  tripType: string | null;
  timezone: string | null;
  destinationLat: number | null;
  destinationLng: number | null;
  destinationPlaceId: string | null;
  tripNotes: string | null;
  showOnProfile: boolean;
  showInDiscovery: boolean;
  allowFriendSuggestions: boolean;
  allowTripCrewInvites: boolean;
  allowJoinRequests: boolean;
  showExactDates: boolean;
  showDestinationCity: boolean;
  delayedPostingDefault: boolean;
  preciseLocationVisible: boolean;
  planEditPermission: string | null;
  /** Whether non-members can see the trip's cover image. Default false for private trips. */
  showHeaderPublicly: boolean;
}

function mapTrip(r: any): TripRow {
  return {
    id: r.id, ownerId: r.owner_id, title: r.title, destinationCity: r.destination_city,
    destinationCountry: r.destination_country, neighborhoods: r.neighborhoods ?? [],
    startDate: r.start_date, endDate: r.end_date, status: r.status, visibility: r.visibility,
    travelStyle: r.travel_style, openToMeet: r.open_to_meet, coverUrl: resolveApiUrl(r.cover_url),
    coverMediaType: (r.cover_media_type as 'image' | 'video' | null) ?? null,
    progress: r.progress ?? 0,
    tripType: r.trip_type ?? null,
    timezone: r.timezone ?? null,
    destinationLat: r.destination_lat ?? null,
    destinationLng: r.destination_lng ?? null,
    destinationPlaceId: r.destination_place_id ?? null,
    tripNotes: r.trip_notes ?? null,
    showOnProfile: r.show_on_profile ?? true,
    showInDiscovery: r.show_in_discovery ?? false,
    allowFriendSuggestions: r.allow_friend_suggestions ?? true,
    allowTripCrewInvites: r.allow_trip_crew_invites ?? true,
    allowJoinRequests: r.allow_join_requests ?? false,
    showExactDates: r.show_exact_dates ?? true,
    showDestinationCity: r.show_destination_city ?? true,
    delayedPostingDefault: r.delayed_posting_default ?? false,
    preciseLocationVisible: r.precise_location_visible ?? false,
    planEditPermission: r.plan_edit_permission ?? null,
    showHeaderPublicly: r.show_header_publicly ?? false,
  };
}

/**
 * Exactly the columns mapTrip() reads — the app never asks PostgREST for `*`
 * on trips. The owner's home zone (3768) is the owner's alone (OD-1012-PRIV-4); a
 * later column grant withholds it from client roles; a `*` read would then be
 * refused outright and getTrip() would throw on every installed build
 * (census-trips §94.4 step 1). Add a column here only together with the
 * mapTrip() line that reads it (guard:
 * artifacts/api-server/src/test/tripHomeTimezonePrivacy.test.ts section 5).
 */
const TRIP_ROW_COLUMNS = 'id, owner_id, title, destination_city, destination_country, neighborhoods, start_date, end_date, status, visibility, travel_style, open_to_meet, cover_url, cover_media_type, progress, trip_type, timezone, destination_lat, destination_lng, destination_place_id, trip_notes, show_on_profile, show_in_discovery, allow_friend_suggestions, allow_trip_crew_invites, allow_join_requests, show_exact_dates, show_destination_city, delayed_posting_default, precise_location_visible, plan_edit_permission, show_header_publicly';

// GET /api/trips/me serializes rows through toAuthorizedTripView on the
// server, which already returns camelCase fields (destinationCity,
// startDate, ...) — NOT raw snake_case DB columns. mapTrip() expects a raw
// snake_case Supabase row (used by getTrip() below, which selects directly
// from the `trips` table). Running the API's camelCase payload back through
// mapTrip() looked up r.destination_city / r.start_date, which are always
// undefined on that shape, silently blanking the destination and dates on
// every card in the Trips list while the detail screen (fed by getTrip())
// rendered the same trip correctly. Map the already-camelCase API row
// directly instead of re-using the snake_case mapper.
function mapTripApiRow(r: any): TripRow {
  return {
    id: r.id, ownerId: r.ownerId, title: r.title, destinationCity: r.destinationCity,
    destinationCountry: r.destinationCountry ?? null, neighborhoods: r.neighborhoods ?? [],
    startDate: r.startDate ?? null, endDate: r.endDate ?? null, status: r.status, visibility: r.visibility,
    travelStyle: r.travelStyle ?? null, openToMeet: Boolean(r.openToMeet), coverUrl: resolveApiUrl(r.coverUrl),
    coverMediaType: (r.coverMediaType as 'image' | 'video' | null) ?? null,
    progress: r.progress ?? 0,
    tripType: r.tripType ?? null,
    timezone: r.timezone ?? null,
    destinationLat: r.destinationLat ?? null,
    destinationLng: r.destinationLng ?? null,
    destinationPlaceId: r.destinationPlaceId ?? null,
    tripNotes: r.tripNotes ?? null,
    showOnProfile: r.showOnProfile ?? true,
    showInDiscovery: r.showInDiscovery ?? false,
    allowFriendSuggestions: r.allowFriendSuggestions ?? true,
    allowTripCrewInvites: r.allowTripCrewInvites ?? true,
    allowJoinRequests: r.allowJoinRequests ?? false,
    showExactDates: r.showExactDates ?? true,
    showDestinationCity: r.showDestinationCity ?? true,
    delayedPostingDefault: r.delayedPostingDefault ?? false,
    preciseLocationVisible: r.preciseLocationVisible ?? false,
    planEditPermission: r.planEditPermission ?? null,
    showHeaderPublicly: r.showHeaderPublicly ?? false,
  };
}

/**
 * A Trips read did not answer.
 *
 * WHY THIS EXISTS RATHER THAN ANOTHER `return []`
 * ===============================================
 * `listMyTrips`, `getPendingTripInvites` and `getInviteLinks` each used to
 * answer a failed request with an empty array. Every caller renders an empty
 * array as a FACT: "you have no trips", "no pending invites", "no invite links
 * exist for this trip". None of those is something a request that never
 * answered is entitled to say, and the invite-link one is the worst of the
 * three — a trip owner auditing who can still join their trip was shown a
 * clean, empty list when the read failed.
 *
 * Throwing puts the third state where the callers already have somewhere to
 * put it: `useMyTrips`, `TripWishlistPicker` and `TripInvitePickerSheet` all
 * already had an error branch that this fallback made unreachable.
 *
 * `listMyTrips` also throws without an access token. `freshToken()` returns
 * null both for "signed out" and for "the refresh failed" (the phone is
 * offline), see docs/architecture/blocker-ledger.md
 * (API_TOKEN_SIGNED_OUT_VS_UNREADABLE), and neither says that there are no
 * trips: the map would drop its saved copy for it. `getInviteLinks` still
 * answers empty without a token.
 */
export class TripsReadUnavailableError extends Error {
  readonly what: string;
  readonly status: number | null;
  constructor(what: string, status: number | null) {
    super(
      `${what} could not be read${status === null ? '' : ` (HTTP ${status})`} — refusing to report it as empty`,
    );
    this.name = 'TripsReadUnavailableError';
    this.what = what;
    this.status = status;
  }
}

export async function listMyTrips(context?: OwnedApiContext): Promise<TripRow[]> {
  if (!isSupabaseConfigured) return [];
  // Must go through GET /api/trips/me, which scopes by trip_members
  // (owner OR any non-"invited" role) — the same membership definition used
  // by the passport "Trips" stat (countUserTrips). A raw `trips` SELECT *
  // relying on RLS previously used a different visibility rule and could
  // return a different set/count of trips than the stat, e.g. the Trips tab
  // showing several trips while the passport stat said "1 Trips".
  // An owned read is bounded and bound to its initiating owner by
  // fetchOwnedApi; the unowned read gets one deadline and viewer fence.
  if (context) return tripsFromResponse(await fetchOwnedApi('/api/trips/me', context));
  return withServiceRequest<TripRow[]>(async (request) => {
    const token = await request.token(freshToken);
    if (!token) throw new TripsReadUnavailableError('Your trips', null);
    const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
    return tripsFromResponse(await request.fetch(`${apiBase}/api/trips/me`, {
      headers: { Authorization: `Bearer ${token}` },
    }));
  });
}

async function tripsFromResponse(res: Pick<Response, 'ok' | 'status' | 'json'>): Promise<TripRow[]> {
  if (!res.ok) throw new TripsReadUnavailableError('Your trips', res.status);
  const data = await res.json().catch(() => null);
  // A body that would not parse is the same failure one step later: `data`
  // is null, `data?.trips ?? []` is [], and the caller is told the user has
  // no trips. Only an ACTUAL array of trips may be reported as trips.
  if (!data || !Array.isArray(data.trips)) throw new TripsReadUnavailableError('Your trips', null);
  const trips = data.trips as any[];
  return trips
    .map(mapTripApiRow)
    .sort((a, b) => (a.startDate ?? '').localeCompare(b.startDate ?? ''));
}

/**
 * `null` means the read ANSWERED and found no trip this viewer may see; a read
 * that failed THROWS (census-trips §79). It used to return `null` for both,
 * and the trip screen renders `null` as "Trip not found — this trip may have
 * been deleted", so its own "Couldn't load this trip / Try again" branch was
 * unreachable. `.maybeSingle()` keeps "no row" out of `error`.
 */
export type TripRecheck = { current: () => boolean; delayed: () => void };
export async function getTrip(id: string, recheck?: TripRecheck): Promise<TripRow | null> {
  return withServiceRequest<TripRow | null>(async (request) => {
    if (!isSupabaseConfigured) return null;
    const load = () => request.wait(() => supabase.from('trips').select(TRIP_ROW_COLUMNS).eq('id', id).maybeSingle());
    let answer = await load();
    // Retry only a transient background read within the original request deadline.
    if (answer.error && recheck?.current() && [0, 502, 503, 504].includes(answer.status)
      && (!answer.error.code || ([503, 504].includes(answer.status) && /^PGRST00[0-3]$/.test(answer.error.code)))) {
      recheck.delayed();
      await request.wait(() => new Promise<void>(resolve => setTimeout(resolve, 2_000)));
      if (!recheck.current() || request.signal.aborted) throw new TripsReadUnavailableError('This trip', null);
      answer = await load();
    }
    const { data, error } = answer;
    if (error) throw new TripsReadUnavailableError('This trip', error.code === '42501' ? 403 : answer.status ?? null);
    if (!data) return null;
    return mapTrip(data);

  });
}

/**
 * Returns the current user's role in a trip, or null if they are not a member.
 * Possible values: 'owner', 'co_host', 'member', 'invited'.
 */
export async function getTripMemberRole(tripId: string): Promise<string | null> {
  return withServiceRequest<string | null>(async (request) => {
    if (!isSupabaseConfigured) return null;
    const { data: { session } } = await request.wait(() => supabase.auth.getSession());
    const userId = session?.user?.id;
    if (!userId) return null;
    const { data, error } = await request.wait(() => supabase
      .from('trip_members')
      .select('role')
      .eq('trip_id', tripId)
      .eq('user_id', userId)
      .maybeSingle());
    // Unreadable is not "not a member": callers that gate on the role (a co-host
    // managing the trip) must be able to tell an outage from a refusal (§79).
    if (error) throw new TripsReadUnavailableError('Your role on this trip', null);
    if (!data) return null;
    return (data as any).role as string;

  });
}

export interface CreateTripInput {
  title: string;
  destinationCity: string;
  destinationCountry?: string;
  startDate?: string;
  endDate?: string;
  status?: TripStatus;
  visibility?: TripVisibility;
  coverUrl?: string | null;
  coverMediaType?: 'image' | 'video' | null;
  /** Pixel width of the cover image (stored for OG preview tags). */
  coverImageWidth?: number | null;
  /** Pixel height of the cover image (stored for OG preview tags). */
  coverImageHeight?: number | null;
  tripNotes?: string | null;
  /** Whether non-members can see the trip's cover image. */
  showHeaderPublicly?: boolean;
}

/** `idempotencyKey` is the key of one tap: send it again with a second try, and the server answers with the trip it made for the first. */ export async function createTrip(input: CreateTripInput, idempotencyKey?: string): Promise<TripRow | null> {
  if (!isSupabaseConfigured) return null;

  // Get a fresh session token (refreshes only when near expiry).
  const token = await freshToken();

  if (!token) {
    throw new Error('Auth error: No authenticated session');
  }

  // Route through the API server so the insert is done server-side with the
  // service role key — this bypasses PostgREST's JWT verification entirely,
  // which is necessary because the Supabase project uses ECC P-256 signing
  // while PostgREST on this project hasn't picked up the new key yet.
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  const res = await fetch(`${apiBase}/api/trips`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`, ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: JSON.stringify({
      title: input.title,
      destinationCity: input.destinationCity,
      destinationCountry: input.destinationCountry,
      startDate: input.startDate,
      endDate: input.endDate,
      status: input.status ?? 'planning',
      visibility: input.visibility ?? 'private',
      coverUrl: input.coverUrl,
      coverMediaType: input.coverMediaType ?? null,
      coverImageWidth: input.coverImageWidth ?? null,
      coverImageHeight: input.coverImageHeight ?? null,
      tripNotes: input.tripNotes ?? null,
      showHeaderPublicly: input.showHeaderPublicly ?? false,
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(`API ${res.status}: ${err.error ?? res.statusText}`);
  }

  const data = await res.json();
  return mapTrip(data);
}

// Invalidate by identity only. Readers must re-establish visibility independently.
const savedListeners = new Set<(tripId: string) => void>();

export function onTripSaved(listener: (tripId: string) => void) {
  savedListeners.add(listener);
  return () => { savedListeners.delete(listener); };
}

// allowJoinRequests / showInDiscovery: PATCH /trips/:tripId has always taken
// them, but nothing sent them, so both stayed at their `false` defaults and a
// "Request to join" on any trip was refused ("does not accept join requests").
export async function updateTrip(id: string, patch: Partial<Omit<CreateTripInput, 'startDate' | 'endDate'> & { startDate: string | null; endDate: string | null; progress: number; allowJoinRequests: boolean; showInDiscovery: boolean } & TripDestinationGeo>,
  context?: OwnedApiContext & { viewerId: string }): Promise<TripRow | null> {
  const owner = context && (context.owner ?? captureMessagingOwnerRequest());
  if (context && (!owner || owner.ownerId !== context.viewerId || context.isCurrent?.() === false)) return null;
  const token = context ? null : await freshToken();
  if (!context && !token) return null;
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  const body: Record<string, any> = {};
  if (patch.title !== undefined) body.title = patch.title;
  if (patch.destinationCity !== undefined) body.destinationCity = patch.destinationCity;
  if (patch.destinationCountry !== undefined) body.destinationCountry = patch.destinationCountry;
  if (patch.startDate !== undefined) body.startDate = patch.startDate;
  if (patch.endDate !== undefined) body.endDate = patch.endDate;
  if (patch.status !== undefined) body.status = patch.status;
  if (patch.visibility !== undefined) body.visibility = patch.visibility;
  if (patch.coverUrl !== undefined) body.coverUrl = patch.coverUrl;
  if (patch.coverMediaType !== undefined) body.coverMediaType = patch.coverMediaType;
  if (patch.coverImageWidth !== undefined) body.coverImageWidth = patch.coverImageWidth;
  if (patch.coverImageHeight !== undefined) body.coverImageHeight = patch.coverImageHeight;
  if (patch.tripNotes !== undefined) body.tripNotes = patch.tripNotes;
  if (patch.progress !== undefined) body.progress = patch.progress;
  if (patch.showHeaderPublicly !== undefined) body.showHeaderPublicly = patch.showHeaderPublicly;
  if (patch.allowJoinRequests !== undefined) body.allowJoinRequests = patch.allowJoinRequests;
  if (patch.showInDiscovery !== undefined) body.showInDiscovery = patch.showInDiscovery; for (const k of TRIP_GEO_KEYS) if (patch[k] !== undefined) body[k] = patch[k]; // lib/tripDestinationGeo.ts
  const res = context && owner
    ? await fetchOwnedApi(`/api/trips/${encodeURIComponent(id)}`, { ...context, owner, method: 'PATCH', body })
    : await fetch(`${apiBase}/api/trips/${id}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  if (data?.id !== id || (context && (!owner?.isCurrent() || context.isCurrent?.() === false))) return null;
  const saved = mapTrip(data);
  for (const listener of savedListeners) listener(id);
  return saved;
}

export async function deleteTrip(id: string): Promise<boolean> {
  const token = await freshToken();
  if (!token) return false;
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  const res = await fetch(`${apiBase}/api/trips/${id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.ok;
}

/* ---------- Trip Invites ---------- */

export interface TripInvite {
  timezone?: string | null;
  tripId: string;
  tripTitle: string;
  destinationCity: string;
  destinationCountry: string | null;
  startDate: string | null;
  endDate: string | null;
  coverUrl: string | null;
  invitedAt: string;
  invitationRevision?: string;
  visibility: string | null;
  memberCount: number | null;
  inviter: {
    id: string;
    name: string;
    handle: string;
    avatarUrl: string | null;
  } | null;
}

/** Test seam — set to a non-null string to bypass Supabase auth in tests. */
let _testAuthToken: string | null = null;
export function _setTestAuthToken(t: string | null): void { _testAuthToken = t; }

async function freshToken(): Promise<string | null> {
  if (_testAuthToken !== null) return _testAuthToken;
  return freshApiToken();
}

export async function getPendingTripInvites(context?: OwnedApiContext): Promise<TripInvite[]> {
  if (!isSupabaseConfigured) return [];
  // fetchOwnedApi bounds token, headers and body under one deadline and binds
  // the read to the initiating owner (it replaces a per-call service budget).
  const res = await fetchOwnedApi('/api/me/trip-invites/pending', context);
  if (!res.ok) throw new TripsReadUnavailableError('Your pending trip invites', res.status);
  const data = await res.json().catch(() => null);
  if (!data || !Array.isArray(data.invites)) {
    throw new TripsReadUnavailableError('Your pending trip invites', null);
  }
  return data.invites as TripInvite[];
}

async function answerTripInvite(tripId: string, action: 'accept'|'decline', revision?: string, isCurrent?: () => boolean) {
  const res = await postTripInvitation('trips', tripId, action, revision, isCurrent);
  if (res.ok) return;
  if (res.status === 410 && res.data?.error === 'gone') {
    throw Object.assign(new Error('gone'), {code:'gone'});
  }
  throw new Error(res.data?.message ?? `HTTP ${res.status}`);
}

export async function acceptTripInvite(tripId: string, revision?: string, isCurrent?: () => boolean): Promise<void> {
  return answerTripInvite(tripId, 'accept', revision, isCurrent);
}

export async function declineTripInvite(tripId: string, revision?: string, isCurrent?: () => boolean): Promise<void> {
  return answerTripInvite(tripId, 'decline', revision, isCurrent);
}

export async function addMember(tripId: string, userId: string, role: 'member' | 'invited' = 'member'): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  // Route through the API server (service role key) to bypass PostgREST RLS.
  const token = await freshToken();
  if (!token) return false;
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  const res = await fetch(`${apiBase}/api/trips/${tripId}/members`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, role }),
  });
  return res.ok;
}

export async function removeMember(tripId: string, userId: string): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  // Route through the API server (service role key) to bypass PostgREST RLS.
  const token = await freshToken();
  if (!token) return false;
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  const res = await fetch(`${apiBase}/api/trips/${tripId}/members/${userId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.ok;
}

export interface TripInviteLink {
  id: string;
  token: string;
  maxUses: number | null;
  expiresAt: string | null;
  createdAt: string;
  /** Relative path returned by the server — build full URL with EXPO_PUBLIC_API_BASE_URL. */
  url: string;
}

/**
 * Create a single-use invite link for the given trip.
 * Requires the caller to be the trip owner (enforced by the API server).
 * Returns null on error (e.g. not authenticated, not owner, network failure).
 */
export async function createInviteLink(tripId: string): Promise<TripInviteLink | null> {
  const token = await freshToken();
  if (!token) return null;
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  const res = await fetch(`${apiBase}/api/trips/${tripId}/invite-link`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

export interface InvitePreview {
  tripId: string;
  tripTitle: string | null;
  destinationCity: string | null;
  destinationCountry: string | null;
  startDate: string | null;
  endDate: string | null;
  coverUrl: string | null;
  alreadyMember: boolean;
  linkId: string;
  expiresAt: string | null;
  /** Trip lifecycle status ('upcoming' | 'in_progress' | 'cancelled' | 'archived' | …). */
  tripStatus: string | null;
  /** True when accepted member count >= max_members (and max_members is set). */
  isFull: boolean;
}

/** Minimal trip data returned alongside a trip_inactive 410 response. */
export interface TripTombstone {
  title: string | null;
  destinationCity: string | null;
  destinationCountry: string | null;
  startDate: string | null;
  endDate: string | null;
  coverUrl: string | null;
}

export interface InvitePreviewResult {
  data: InvitePreview | null;
  gone?: boolean;
  /**
   * Populated when `gone` is true. `'trip_inactive'` means the trip itself
   * has ended or been cancelled; other values (or absence) mean the link was
   * revoked, expired, or exhausted.
   */
  goneReason?: string;
  /** Populated when `goneReason === 'trip_inactive'` — basic trip info for the tombstone UI. */
  goneTripInfo?: TripTombstone;
  error?: string;
}

/**
 * Keep a join and all its retries attached to the opened invitation.
 * SessionContext retires the viewer synchronously before React repaints.
 */
type InviteReader = { userId: string; current: () => boolean };

async function inviteToken(reader: InviteReader): Promise<string | null> {
  if (!reader.current()) return null;
  const token = await freshToken();
  if (!token || !reader.current() || !await isCurrentSessionToken(reader.userId, token)) return null;
  return reader.current() ? token : null;
}

/**
 * Fetch a non-sensitive preview of the trip for a given invite token.
 * Requires the caller to be authenticated; returns `error: 'not_authenticated'` if not.
 * Returns `gone: true` when the link is expired, revoked, or exhausted.
 * Sets `goneReason: 'trip_inactive'` when the 410 is specifically because the
 * trip itself has ended or been cancelled (vs the link being revoked/expired).
 */
export async function previewInviteLink(token: string, reader: InviteReader): Promise<InvitePreviewResult> {
  const accessToken = await inviteToken(reader);
  if (!accessToken || !reader.current()) return { data: null, error: 'not_authenticated' };
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  const res = await fetch(
    `${apiBase}/api/trips/invite-link/${encodeURIComponent(token)}/preview`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (res.status === 404) {
    const body = await res.json().catch(() => null);
    return body?.error === 'not_found' ? { data: null, gone: true, goneReason: 'missing' } : { data: null };
  }
  if (res.status === 410) {
    const body = await res.json().catch(() => null) as Record<string, unknown> | null;
    const goneReason = body?.reason === 'trip_inactive' ? 'trip_inactive' : undefined;
    const rawTrip = (body?.trip ?? null) as Record<string, unknown> | null;
    const goneTripInfo: TripTombstone | undefined =
      goneReason === 'trip_inactive' && rawTrip
        ? {
            title:              (rawTrip.title as string | null) ?? null,
            destinationCity:    (rawTrip.destinationCity as string | null) ?? null,
            destinationCountry: (rawTrip.destinationCountry as string | null) ?? null,
            startDate:          (rawTrip.startDate as string | null) ?? null,
            endDate:            (rawTrip.endDate as string | null) ?? null,
            coverUrl:           (rawTrip.coverUrl as string | null) ?? null,
          }
        : undefined;
    return { data: null, gone: true, goneReason, goneTripInfo };
  }
  if (!res.ok) return { data: null };
  return { data: await res.json().catch(() => null) };
}

export interface AcceptInviteResult {
  tripId: string | null;
  alreadyMember: boolean;
  error?: string;
  reason?: string;
}

/**
 * Accept a trip invite by token. The user is added as a member if not already.
 * Returns `alreadyMember: true` when the user was already on the trip (idempotent).
 *
 * Retries automatically on network errors and 5xx responses (up to 2 extra
 * attempts with exponential backoff) so a momentary connection drop or proxy
 * hiccup does not leave the user stranded on an error screen.  4xx responses
 * (e.g. 410 Gone, 403 Forbidden) are never retried — they represent a definitive
 * server decision.
 */
export async function acceptInviteByToken(token: string, reader: InviteReader): Promise<AcceptInviteResult> {
  const refused = { tripId: null, alreadyMember: false, error: 'not_authenticated' };
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  const url = `${apiBase}/api/trips/invite-link/${encodeURIComponent(token)}/accept`;

  let lastError: string = 'error';

  for (let attempt = 0; attempt < MAX_INVITE_ACCEPT_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      if (!reader.current()) return refused;
      await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs(attempt)));
    }
    try {
      const accessToken = await inviteToken(reader);
      if (!accessToken || !reader.current()) return refused;
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as Record<string, unknown>;
        const errCode = (body?.error as string) ?? 'error';
        if (!isRetriableStatus(res.status)) {
          return { tripId: null, alreadyMember: false, error: errCode, reason: (body?.reason as string) ?? undefined };
        }
        lastError = errCode;
        continue;
      }
      const body = await res.json().catch(() => ({})) as Record<string, unknown>;
      if (!reader.current()) return refused;
      return {
        tripId: (body.tripId as string) ?? null,
        alreadyMember: body.status === 'already_member',
      };
    } catch {
      lastError = 'network_error';
    }
  }

  return { tripId: null, alreadyMember: false, error: lastError };
}

export interface InviteLinkJoiner {
  id: string;
  name: string | null;
  handle: string | null;
  avatarUrl: string | null;
  removed?: boolean;
}

export interface InviteLinkUsage {
  id: string;
  token: string;
  useCount: number;
  maxUses: number | null;
  expiresAt: string | null;
  createdAt: string;
  revokedAt: string | null;
  isActive: boolean;
  isRevoked: boolean;
  isExpired: boolean;
  isExhausted: boolean;
  joiners: InviteLinkJoiner[];
}

/**
 * Fetch all invite links for a trip (owner only).
 * Each entry includes the list of users who joined via that link.
 */
export async function getInviteLinks(tripId: string): Promise<InviteLinkUsage[]> {
  const accessToken = await freshToken();
  if (!accessToken) return [];
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  const res = await fetch(`${apiBase}/api/trips/${tripId}/invite-links`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  // Security-relevant: this list is how a trip owner sees who can still join
  // their trip. An empty list means "no live invite links"; a failed read must
  // not be able to say that.
  if (!res.ok) throw new TripsReadUnavailableError('This trip\'s invite links', res.status);
  const body = await res.json().catch(() => null);
  if (!Array.isArray(body)) throw new TripsReadUnavailableError('This trip\'s invite links', null);
  return body as InviteLinkUsage[];
}

/**
 * Revoke an invite link so it can no longer be used.
 * Only the trip owner can revoke links.
 */
export async function revokeInviteLink(tripId: string, linkId: string): Promise<boolean> {
  const accessToken = await freshToken();
  if (!accessToken) return false;
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  const res = await fetch(`${apiBase}/api/trips/${tripId}/invite-link/${linkId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return res.ok || res.status === 204;
}

/**
 * Request access to a private trip. The server creates a pending access
 * request that the trip owner can approve or deny. `ok` means that a request
 * waits; `alreadyMember`, that none is needed; `said` is the server's own word
 * for a refusal.
 */
export async function requestTripAccess(tripId: string): Promise<{ ok: boolean; alreadyMember?: true; said?: string }> {
  const token = await freshToken();
  if (!token) return { ok: false };
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  try {
    const res = await fetch(`${apiBase}/api/trips/${tripId}/join-request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
    const body = await res.json().catch(() => null) as { status?: unknown; message?: unknown } | null;
    if (res.ok) return body?.status === 'already_member' ? { ok: false, alreadyMember: true } : { ok: true };
    return typeof body?.message === 'string' ? { ok: false, said: body.message } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** What an open trip (public, or of a mutual follow) shows somebody who is not on it. The server applies the host's switches. */
export interface VisitorTripDetails {
  closed?: boolean;
  destination: string | null;
  startDate: string | null;
  endDate: string | null;
  openToMeet: boolean;
  allowJoinRequests: boolean;
}

/**
 * What GET /api/trips/:id says about a trip this person is not on: an open trip
 * (`visitor` is set), a private one, or null when there is no such trip. An
 * answer that did not arrive throws: it is neither "private" nor "not found".
 *
 * The shape matches PrivateTripPreview from the privacy components.
 */
export async function fetchTripPrivatePreview(tripId: string): Promise<{
  isPrivate: boolean;
  id: string;
  title: string | null;
  coverImageUrl: string | null;
  ownerDisplayName: string | null;
  ownerHandle: string | null;
  ownerId: string | null;
  myJoinRequestStatus: 'pending' | null;
  visitor?: VisitorTripDetails;
} | null> {
  const token = await freshToken();
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${apiBase}/api/trips/${tripId}`, { headers });
  if (res.status === 404) return null;
  const d = res.ok ? await res.json().catch(() => null) : null;
  if (!d) throw new TripsReadUnavailableError('This trip', res.status);
  if (d?.isPrivate === true || d?.locked === true) {
    const closed = ['completed', 'cancelled', 'archived'].includes(d.status);
    const open = d.visitorView === true; // the server keeps isPrivate on an open trip for older apps
    return {
      isPrivate: !open,
      ...(open ? { visitor: {
        destination: [d.destinationCity, d.destinationCountry].filter(Boolean).join(', ') || null,
        startDate: d.startDate ?? null, endDate: d.endDate ?? null,
        ...(closed ? { closed: true } : {}),
        openToMeet: !closed && d.openToMeet === true,
        allowJoinRequests: !closed && d.allowJoinRequests === true,
      } } : {}),
      id: d.id ?? d.tripId ?? tripId,
      title: d.title ?? null,
      coverImageUrl: d.coverMediaType === 'video' ? null : d.coverImageUrl ?? d.coverUrl ?? null,
      ownerDisplayName: d.ownerDisplayName ?? d.owner?.displayName ?? null,
      ownerHandle: d.ownerHandle ?? d.owner?.handle ?? null,
      ownerId: d.ownerId ?? d.owner?.id ?? null,
      myJoinRequestStatus: d.myJoinRequestStatus ?? d.myAccessRequestStatus ?? null,
    };
  }
  return null;
}

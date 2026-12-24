/**
 * Map + location services.
 *
 * Location privacy reads/writes go through the API server
 * (GET/PATCH /api/me/location-preferences) because the `location_preferences`
 * table is managed server-side (migration 0032 renamed user_location_privacy
 * to location_preferences).
 *
 * map_pins and user_locations tables do not exist in the DB; those functions
 * have been removed pending proper migrations.
 */
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { freshToken as freshApiToken } from './apiToken.ts'; import { withServiceRequest } from './serviceRequest.ts'; import { answerWithin, CHANGE_ANSWER_MS } from '../lib/answerWithin.ts'; import { isDefiniteRefusal } from '../lib/refreshFailure.ts'; import { tr } from '../i18n/index.ts';

const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

async function authToken(): Promise<string | null> {
  return freshApiToken();
}

/* ---------- Location privacy ------------------------------------------------ */

export type LocationMode =
  | 'off'
  | 'city_only'
  | 'nearby'
  | 'live_during_activity'
  | 'trusted_circle_live';

export type LocationVisibility =
  | 'city_only'
  | 'neighborhood'
  | 'venue_tagged'
  | 'exact_hidden'
  | 'no_location';

export interface LocationPrivacy {
  locationMode: LocationMode;
  sharingPaused: boolean;
  pulseVisibility: LocationVisibility | null;
  discoveryVisibility: LocationVisibility | null;
  safeReturnEnabled: boolean;
  trustedCircleShare: boolean;
  hotelBlurEnabled: boolean;
}

/**
 * Shape used only to fill fields the server omitted from an OTHERWISE SUCCESSFUL
 * response. It is deliberately NOT returned when the read itself fails — see
 * getMyLocationPrivacy.
 */
const LOCATION_PRIVACY_FIELD_DEFAULTS: LocationPrivacy = {
  locationMode: 'city_only',
  sharingPaused: false,
  pulseVisibility: null,
  discoveryVisibility: null,
  safeReturnEnabled: true,
  trustedCircleShare: false,
  hotelBlurEnabled: true,
};

/**
 * Loads the viewer's location-privacy settings from the API.
 *
 * Returns `null` when the settings COULD NOT BE READ — not signed in, no API
 * token, a non-2xx response, or a network failure. Callers must render an
 * explicit "couldn't load" state for `null`; they must never substitute
 * defaults, because doing so tells the user their location sharing is set to
 * "City only" when it may actually be "Off", and shows Safe Return / stay-blur
 * / trusted-circle switches in positions the server never asserted.
 */
export async function getMyLocationPrivacy(): Promise<LocationPrivacy | null> {
  if (!isSupabaseConfigured) return null;
  const token = await authToken();
  if (!token) return null;

  try {
    const res = await fetch(`${apiBase()}/api/me/location-preferences`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const json = await res.json();
    return {
      locationMode:        json.locationMode        ?? LOCATION_PRIVACY_FIELD_DEFAULTS.locationMode,
      sharingPaused:       Boolean(json.sharingPaused),
      pulseVisibility:     json.pulseVisibility     ?? null,
      discoveryVisibility: json.discoveryVisibility ?? null,
      safeReturnEnabled:   json.safeReturnEnabled   !== false,
      trustedCircleShare:  Boolean(json.trustedCircleShare),
      hotelBlurEnabled:    json.hotelBlurEnabled    !== false,
    };
  } catch {
    return null;
  }
}

/** 'unsent': there was nobody to send it for. Null: nobody heard an answer. */
async function patchMyLocationPrivacy(patch: Partial<LocationPrivacy>, signal?: AbortSignal): Promise<Response | 'unsent' | null> {
  if (!isSupabaseConfigured) return 'unsent';
  const token = await authToken();
  if (!token) return 'unsent';

  try {
    return await fetch(`${apiBase()}/api/me/location-preferences`, {
      method: 'PATCH', signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(patch),
    });
  } catch {
    return null;
  }
}

/** Partially updates the viewer's location-privacy settings via the API. Null: no clear answer, so it may be stored or not. */
export async function updateMyLocationPrivacy(
  patch: Partial<LocationPrivacy>,
): Promise<boolean | null> {
  const res = await answerWithin(CHANGE_ANSWER_MS, signal => patchMyLocationPrivacy(patch, signal), null);
  return res === null ? null : res !== 'unsent' && (res.ok || (isDefiniteRefusal(res.status) ? false : null));
}

/** A trip crew share of this person that the people they chose can see now. */
export interface CrewShareInView { tripId: string; tripTitle: string | null; expiresAt: string; secondsRemaining: number }

/**
 * Turns location sharing on again. A pause only hides a trip crew share, so one that still runs is in view again with
 * it: `shares` names those, or is null when that is not known (no answer, an older server, or one that could not look).
 */
export async function showMyLocationAgain(patch: Partial<LocationPrivacy>): Promise<{ saved: boolean; shares: CrewShareInView[] | null }> {
  return answerWithin(CHANGE_ANSWER_MS, async signal => {
    const res = await patchMyLocationPrivacy(patch, signal);
    if (res === 'unsent' || (res && isDefiniteRefusal(res.status))) return { saved: false, shares: [] }; // nothing has changed
    if (!res?.ok) return { saved: false, shares: null };
    const shares = ((await res.json().catch(() => null)) as { crewSharesInView?: unknown } | null)?.crewSharesInView;
    return { saved: true, shares: Array.isArray(shares) ? shares as CrewShareInView[] : null };
  }, { saved: false, shares: null });
}

/* ---------- Nearby users --------------------------------------------------- */

export interface NearbyUser {
  id: string;
  name: string;
  avatarUrl: string | null;
}

/**
 * Profiles of other non-private users who have `current_city` matching the
 * given city string (case-insensitive). Excludes the requesting user and
 * private profiles. Returns up to 20 results; empty array on any error.
 */
export async function listNearbyUsers(city: string, excludeUserId: string): Promise<NearbyUser[]> {
  if (!isSupabaseConfigured || !city.trim()) return [];
  // Universal display-name rule: this is a direct-Supabase read, so other
  // users' opt-in flags aren't checkable here (RLS). Never select real names —
  // render @handle only.
  const { data, error } = await supabase
    .from('profiles')
    .select('id, handle, avatar_url')
    .ilike('current_city', city.trim())
    .eq('is_private', false)
    .neq('id', excludeUserId)
    .limit(20);
  if (error || !data) return [];
  return (data as any[]).map((r) => ({
    id: r.id as string,
    name: r.handle ? `@${r.handle as string}` : tr('map.traveler'),
    avatarUrl: (r.avatar_url as string | null) ?? null,
  }));
}

/* ---------- Circle member locations ---------------------------------------- */

export interface CircleMemberLocation {
  userId: string;
  name: string | null;
  avatarUrl: string | null;
  lat: number | null;
  lng: number | null;
  city: string | null;
  country: string | null;
  updatedAt: string | null;
}

/**
 * Returns location data for the caller's trusted circle members who have not
 * opted out of circle sharing (schema default = true, so a missing prefs row
 * means consented). Reads are done server-side to bypass the user_location_state
 * RLS policy which restricts each user to their own row.
 * Throws when the read did not answer, also without a login: an empty array says that
 * nobody in the circle shares, and the map would take away what it still shows. One
 * deadline covers login, answer and body, so the map never waits for it without end.
 */
export async function listVisibleCircleLocations(): Promise<CircleMemberLocation[]> {
  if (!isSupabaseConfigured) return [];
  return withServiceRequest<CircleMemberLocation[]>(async (request) => {
    const token = await request.token(authToken);
    if (!token) throw new Error('Circle locations could not be read (no login).'); // i18n-ignore: the map catches it for this layer, never shown
    const res = await request.fetch(`${apiBase()}/api/me/circle-locations`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`Circle locations could not be read (HTTP ${res.status}).`); // i18n-ignore: never shown
    const body = await res.json() as { locations?: unknown } | null;
    if (!Array.isArray(body?.locations)) throw new Error('Circle locations could not be read (no list).'); // i18n-ignore: never shown
    return body.locations as CircleMemberLocation[];
  });
}

/**
 * This person's trip crew shares that the people they chose can see now. Null: not known (no answer in time, no valid
 * login, an older server, or one that could not look). A restricted account has none: the server has ended them.
 */
export async function ownCrewSharesInView(): Promise<CrewShareInView[] | null> {
  if (!isSupabaseConfigured) return [];
  return answerWithin(5_000, async signal => {
    const token = await authToken();
    if (!token) return null;
    const res = await fetch(`${apiBase()}/api/me/location-preferences?crewShares=1`, { signal, headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 403) return [];
    const shares = res.ok ? ((await res.json()) as { crewSharesInView?: unknown } | null)?.crewSharesInView : null;
    return Array.isArray(shares) ? shares as CrewShareInView[] : null;
  }, null).catch(() => null);
}

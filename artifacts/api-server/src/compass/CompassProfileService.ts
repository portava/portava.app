/**
 * CompassProfileService
 *
 * Builds and caches a user's intelligence profile by joining:
 *   - profiles (languages, budget_style, travel_styles, etc.)
 *   - trust_profiles (overall_score, public_level)
 *   - user_preference_profiles (preferred cities from explicit_preferences_json)
 *   - user_location_state (current city/country)
 *   - location_preferences (visibility/safety preferences)
 *   - blocks (blockedUserIds, blockerUserIds, block/blocker counts)
 *   - trips + trip_members (hasActiveTrip, upcomingTripWithin48h, hasFutureTripScheduled)
 *   - rent_buddy_bookings (hasActiveBooking)
 *   - safe_return_sessions (safeReturnActive)
 *
 * Cache: 2 minutes per user. Invalidated immediately on block/report/safety changes.
 *
 * Blocked-user exclusion: blockedUserIds and blockerUserIds are populated so that
 * downstream Compass phases (scoring, feed building) can exclude those users entirely.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CompassProfile } from "./types.js";
import { getDecayedWeights } from "./CompassSearchDecayService.js"; import { readBlockDirections, readMuteExclusions } from "../lib/exclusionSet.js"; // census-telegraph T220 (+T220c: mutes); on this line so no cited line moves

import { getTrustProfileResult } from "../services/trust/TrustScoreService.js";
// census-compass CT-02 — the ONE membership seam; this file had the fourth copy.
import { resolveMemberTripIds, SELECTION_TRIP_ROLES, acceptedTripRows } from "./CompassCurrentTrip.js"; import { buildTripCompassOwnedTripsProjection, buildTripCompassTripsByIdProjection } from "../domain/trips/projections/TripCompassTripSummaryProjection.js";
const CACHE_TTL_MS = 2 * 60 * 1_000; // 2 minutes
const FUTURE_WINDOW_48H_MS = 48 * 60 * 60 * 1_000;

interface CacheEntry {
  profile: CompassProfile;
  cachedAt: number;
}

const _cache = new Map<string, CacheEntry>();
// Only the newest outstanding build may refill the cache. A reset or privacy
// change retires its ticket even when the old database read finishes later.
const builds = new Map<string, symbol>();

/** Evict a user's cached profile (call after block/report/safety changes). */
export function invalidateCompassProfile(userId: string): void {
  builds.delete(userId);
  _cache.delete(userId);
}

/** Evict all cached profiles (useful in tests). */
export function clearCompassProfileCache(): void {
  builds.clear();
  _cache.clear();
}

/** Safely parse JSON, returning null on failure. */
function safeJson(raw: unknown): any {
  if (typeof raw !== "string") return null;
  try { return JSON.parse(raw); } catch { return null; }
}

// A change on another worker need not evict our private profile cache.
// Reuse these reads during assembly so the cache key and candidates agree.
export async function readCompassAudience(db: SupabaseClient, userId: string) {
  const [blocks, mutes, location, preferences] = await Promise.all([
    readBlockDirections(db, userId), readMuteExclusions(db, userId),
    db.from("user_location_state").select("city, country, source, permission_status, manual_city, manual_country").eq("user_id", userId).maybeSingle(),
    db.from("compass_user_preferences").select("category_weights, ignored_item_ids, " + CHOICE_COLUMNS).eq("user_id", userId).maybeSingle() as unknown as PromiseLike<PreferencesRead>,
  ]);
  if (!blocks.ok) return "block_list_unavailable" as const;
  if (!mutes.ok) return "mute_list_unavailable" as const;
  if (location.error || preferences.error) return null;
  return { userId, blocks, mutes, location, preferences };
}

type Audience = Exclude<Awaited<ReturnType<typeof readCompassAudience>>, string | null>;

/** Build a CompassProfile for the given user from multiple table joins. */
async function buildProfile(
  db: SupabaseClient,
  userId: string,
  audience?: Audience,
): Promise<CompassProfile> {
  const now = new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

  // ── Trips: through the ONE membership seam (census-compass CT-02) ─────────
  // This was a fourth copy of the owner ∪ member union, and it read
  // `tripMemberRes.data as any[] ?? []` without ever touching
  // `tripMemberRes.error` — so an unreadable `trip_members` produced no member
  // trip ids, which produced `hasActiveTrip: false`, and that answer was then
  // CACHED for two minutes and served as the user's profile.
  const membership = await resolveMemberTripIds(db, userId, { roles: SELECTION_TRIP_ROLES });
  const tripStateUnread = membership.status === "unread";
  const memberTripIds: string[] = membership.status === "ok" ? membership.tripIds : [];

  // Step 2: fetch owned trips + member trips in parallel
  const [ownedTripsRes, memberTripsRes, ...otherResults] = await Promise.allSettled([
    // CT-02: owned trips and member trips come from Trips' typed trip-row
    // projection — every status, which is this profile's question — instead of
    // two raw `trips` reads. Each row's §19.1 envelope is checked below.
    buildTripCompassOwnedTripsProjection(db, userId),
    // An empty member-id list reads nothing (the projection answers it empty),
    // exactly as the `Promise.resolve` that stood here did.
    buildTripCompassTripsByIdProjection(db, userId, memberTripIds),
    // (Both run in parallel with the reads below, as the raw reads did.)
    // All other reads
    db.from("profiles")
      .select("spoken_languages, default_language, budget_style, travel_styles, travel_group_style, travel_pace")
      .eq("id", userId)
      .maybeSingle(),
    // Through the canonical seam (census-trust A17).
    getTrustProfileResult(db, userId),
    db.from("user_preference_profiles")
      .select("explicit_preferences_json, inferred_preferences_json")
      .eq("user_id", userId)
      .maybeSingle(),
    audience?.location ?? db.from("user_location_state")
      .select("city, country")
      .eq("user_id", userId)
      .maybeSingle(),
    // `location_preferences` is the table the settings route actually writes;
    // `user_location_preferences` is its writerless duplicate. See
    // services/location/LocationPermissionService.ts for the full note.
    db.from("location_preferences")
      .select("location_mode, sharing_paused, safe_return_enabled")
      .eq("user_id", userId)
      .maybeSingle(),
    // census-telegraph T220: BOTH block directions from ONE shared reader, readBlockDirections —
    // each read WHOLE by key (a range-less read was cut at db-max-rows) and EVERY failure (a
    // returned error, a thrown read, an answer that is not a row list, a row naming nobody)
    // answered `ok: false`; it never rejects. One slot: the reader keeps the two directions
    // apart itself (`outgoing` → blockedUserIds, `incoming` → blockerUserIds, below).
    audience?.blocks ?? readBlockDirections(db, userId),
    db.from("safe_return_sessions")
      .select("id")
      .eq("user_id", userId)
      .eq("status", "active")
      .limit(1),
    db.from("rent_buddy_bookings")
      .select("id")
      .eq("traveler_id", userId)
      .in("status", ["confirmed", "in_progress"])
      .limit(1),
    audience?.preferences ?? db.from("compass_user_preferences")
      .select("category_weights, ignored_item_ids, " + CHOICE_COLUMNS)
      .eq("user_id", userId)
      .maybeSingle() as unknown as PromiseLike<PreferencesRead>,
    // census-telegraph T220c: the mute list's definition of record — whole, by key; never rejects, and
    // every failure (a returned error, a thrown read, a non-list answer, a row naming nobody) is ok:false.
    audience?.mutes ?? readMuteExclusions(db, userId),
  ]);

  // Destructure the other results (indices offset by 2 for ownedTrips + memberTrips)
  const [
    profileRes,
    trustRes,
    prefProfileRes,
    locStateRes,
    locPrefRes,
    blockDirsRes,
    // (one slot since census-telegraph T220: both block directions are in blockDirsRes)
    safeReturnRes,
    bookingRes,
    compassPrefsRes,
    mutesRes,
  ] = otherResults;

  // ── Trips aggregation ──────────────────────────────────────────────────────
  const ownedTrips  = ownedTripsRes.status  === "fulfilled" ? (acceptedTripRows(ownedTripsRes.value) ?? []) : [];
  const memberTrips = memberTripsRes.status === "fulfilled" ? (acceptedTripRows(memberTripsRes.value) ?? []) : [];
  // Same rule one level down: `allSettled` makes a REJECTED promise visible and
  // says nothing about a RESOLVED `{ data: null, error }`, which is how a
  // PostgREST failure actually arrives.
  const tripsReadFailed =
    tripStateUnread ||
    ownedTripsRes.status  === "rejected" || (ownedTripsRes.status  === "fulfilled" && acceptedTripRows(ownedTripsRes.value)  === null) ||
    memberTripsRes.status === "rejected" || (memberTripsRes.status === "fulfilled" && acceptedTripRows(memberTripsRes.value) === null);
  // Deduplicate by id (a user can appear as owner in trip_members too)
  const tripMap = new Map<string, any>();
  for (const t of [...ownedTrips, ...memberTrips]) tripMap.set(t.id, t);
  const trips = Array.from(tripMap.values());

  let hasActiveTrip = false;
  let upcomingTripWithin48h = false;
  let hasFutureTripScheduled = false;

  for (const t of trips) {
    const start = t.startDate ? new Date(t.startDate).getTime() : null;
    const end   = t.endDate   ? new Date(t.endDate).getTime()   : null;
    if (start !== null && end !== null && nowMs >= start && nowMs <= end) {
      hasActiveTrip = true;
    }
    if (start !== null && start > nowMs) {
      if (start - nowMs <= FUTURE_WINDOW_48H_MS) {
        upcomingTripWithin48h = true;
      } else {
        hasFutureTripScheduled = true;
      }
    }
  }

  // ── Other data ─────────────────────────────────────────────────────────────
  const profile    = profileRes.status    === "fulfilled" ? (profileRes.value.data as any) : null;
  // `null` for BOTH "no profile" and "unreadable" was the pre-existing shape and
  // stays, because this projection has no third state to put it in — but the
  // distinction is no longer LOST silently: getTrustProfileResult logs the
  // unreadable case at the service, which the inline read never did.
  const trust      = trustRes.status === "fulfilled" && trustRes.value.state === "ok"
    ? (trustRes.value.profile as any)
    : null;
  const prefProf   = prefProfileRes.status === "fulfilled" ? (prefProfileRes.value.data as any) : null;
  const locState   = locStateRes.status   === "fulfilled" ? (locStateRes.value.data as any) : null;
  const locPref    = locPrefRes.status    === "fulfilled" ? (locPrefRes.value.data as any) : null;
  const blockDirs  = blockDirsRes.status  === "fulfilled" ? blockDirsRes.value : null; // census-telegraph T220: never rejects — null only if it somehow did
  // (blocksSent / blocksRecv are blockDirs.outgoing / blockDirs.incoming — read below, after the fail-closed check)
  const safeReturn    = safeReturnRes.status    === "fulfilled" ? ((safeReturnRes.value.data as any[]) ?? [])  : [];
  const bookings      = bookingRes.status       === "fulfilled" ? ((bookingRes.value.data as any[]) ?? [])      : [];
  const compassPrefs  = compassPrefsRes?.status === "fulfilled" ? (compassPrefsRes.value.data as any)           : null;
  const muteSet       = mutesRes?.status       === "fulfilled" ? mutesRes.value                                : null; // T220c: never rejects — null only if it somehow did

  // Fail-CLOSED on the safety-critical lists. blockDirs and muteSet (once blocksSent/blocksRecv/mutedRows)
  // feed the feed's block/mute exclusion. supabase-js RESOLVES with
  // { data:null, error } on a query error, so a `?? []` on either list turned a
  // failed load into an EMPTY exclusion list — disabling block/mute filtering
  // and surfacing a blocked user's content. If any safety-list load errored,
  // refuse to build the profile rather than serve one that can leak.
  const safetyListErrored =
    !blockDirs || !blockDirs.ok || // census-telegraph T220: every block-read failure is ok:false — a returned error, a thrown read, a non-list answer, a row naming nobody
    // (both directions are one read: either one failing is `!blockDirs.ok` — half a block list is not a block list)
    !muteSet || !muteSet.ok; // census-telegraph T220c: every mute-read failure is ok:false — a `data ?? []` here read a non-list answer as "nobody muted"
  if (safetyListErrored) {
    throw new Error("CompassProfileService: block/mute safety-list load failed — failing closed");
  }

  // ── Languages ──────────────────────────────────────────────────────────────
  const languages: string[] = [];
  if (profile?.spoken_languages) languages.push(...profile.spoken_languages);
  if (profile?.default_language && !languages.includes(profile.default_language)) {
    languages.push(profile.default_language);
  }

  // ── Preferred cities from user_preference_profiles ────────────────────────
  // explicit_preferences_json may contain { interests, foodPreferences, ... }
  // We also check inferred for city preferences if available.
  const explicitPrefs = safeJson(prefProf?.explicit_preferences_json);
  const inferredPrefs = safeJson(prefProf?.inferred_preferences_json);
  const preferredCities: string[] = [];
  if (Array.isArray(explicitPrefs?.preferredCities)) {
    preferredCities.push(...explicitPrefs.preferredCities);
  }
  if (Array.isArray(inferredPrefs?.preferredCities)) {
    for (const c of inferredPrefs.preferredCities) {
      if (!preferredCities.includes(c)) preferredCities.push(c);
    }
  }

  // ── Safety / visibility from location_preferences ────────────────────────
  // Safe Return is a safety net that is on for everybody at first, so it says nothing about taste. Whether somebody
  // is cautious is their choice on the Compass page: withChoices.

  const visPref: 'public' | 'semi_private' | 'private' =
    locPref?.sharing_paused
      ? 'private'
      : locPref?.location_mode === 'precise'
        ? 'public'
        : 'semi_private';

  // ── Block arrays for downstream exclusion ─────────────────────────────────
  const blockedUserIds: string[] = blockDirs?.ok ? [...blockDirs.outgoing] : [];
  const blockerUserIds: string[] = blockDirs?.ok ? [...blockDirs.incoming] : [];
  const mutedUserIds:   string[] = muteSet?.ok ? [...muteSet.ids] : [];

  return withChoices({
    userId,
    preferredCities,
    preferredLanguages: languages.filter(Boolean), spokenLanguages: languages.filter(Boolean),
    budgetStyle: profile?.budget_style ?? null,
    travelStyles: Array.isArray(profile?.travel_styles) ? profile.travel_styles : [], profileTravelStyles: Array.isArray(profile?.travel_styles) ? profile.travel_styles : [],
    socialStyle: profile?.travel_group_style ?? null,
    safetyPreference: 'standard',
    visibilityPreference: visPref,
    blockedUserIds,
    blockerUserIds,
    mutedUserIds,
    blockCount: blockedUserIds.length,
    blockerCount: blockerUserIds.length,
    trustScore: trust?.overall_score ?? null,
    trustLevel: trust?.public_level ?? null,
    activeUserScore: null, // Phase 4 (active user scoring) populates this
    hasActiveTrip,
    // `false` on these three is now distinguishable from "not read": see
    // `tripStateUnread` on CompassProfile, which `getCompassProfile` also
    // refuses to CACHE.
    tripStateUnread: Boolean(tripsReadFailed),
    hasActiveBooking: bookings.length > 0,
    upcomingTripWithin48h,
    hasFutureTripScheduled,
    currentCity: locState?.city ?? null,
    currentCountry: locState?.country ?? null,
    safeReturnActive: safeReturn.length > 0,
    categoryWeights: await getDecayedWeights(
      db,
      userId,
      (compassPrefs?.category_weights as Record<string, number>) ?? {},
    ),
    ignoredItemIds:  (compassPrefs?.ignored_item_ids as string[]) ?? [],
    mutedHashtags:   [],
    computedAt: nowIso,
  }, choicesOf(compassPrefsRes?.status === "fulfilled" ? compassPrefsRes.value : null));
}

/**
 * Get the Compass profile for a user, using cache when fresh.
 * Pass `forceRefresh = true` to bypass cache (e.g., after a block change).
 */
export async function getCompassProfile(
  db: SupabaseClient,
  userId: string,
  forceRefresh = false,
  audience?: Audience,
): Promise<CompassProfile> {
  if (audience && audience.userId !== userId) throw new Error("Compass audience mismatch");
  if (!forceRefresh) {
    const cached = _cache.get(userId);
    if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
      if (!audience) return withSafeReturn(cached.profile, await readSafetyAttention(db, userId)); // as below
      const blocked = [...audience.blocks.outgoing]; const safeReturn = await readSafetyAttention(db, userId); // a session that started or ended by way of another server
      const blockers = [...audience.blocks.incoming];
      return withChoices({
        ...cached.profile, ...(safeReturn.consulted ? { safeReturnActive: safeReturn.suppressed } : {}), blockedUserIds: blocked, blockerUserIds: blockers, mutedUserIds: [...audience.mutes.ids],
        blockCount: blocked.length, blockerCount: blockers.length,
        currentCity: audience.location.data?.city ?? null, currentCountry: audience.location.data?.country ?? null,
        ignoredItemIds: audience.preferences.data?.ignored_item_ids ?? [],
        mutedHashtags: [],
      }, choicesOf(audience.preferences));
    }
  }
  const ticket = Symbol();
  builds.set(userId, ticket);
  try {
    const profile = await buildProfile(db, userId, audience);
    // A transient trip read failure must never cache a false "no trips".
    if (!profile.tripStateUnread && builds.get(userId) === ticket)
      _cache.set(userId, { profile, cachedAt: Date.now() });
    return profile;
  } finally {
    if (builds.get(userId) === ticket) builds.delete(userId);
  }
}

// The choices of the Compass Preferences page, put into the profile the ranking
// reads. Below, so that no cited line above moves; ESM hoists imports.
import { CHOICE_COLUMNS, CLOSED_CHOICES, parseCompassChoices, travelStylesInUse, type CompassChoices } from "../lib/compassChoices.js"; import { readSafetyAttention, withSafeReturn } from "./CompassSafetyAttention.js";

type PreferencesRead = { data: Record<string, any> | null; error: { message: string } | null };
const choicesOf = (read: PreferencesRead | null): CompassChoices => (read && !read.error ? parseCompassChoices(read.data) : CLOSED_CHOICES);

/**
 * The profile as these choices make it. What is on the profile itself is kept
 * beside it, so this may be repeated with a newer read over a cached profile.
 */
export function withChoices(profile: CompassProfile, choices: CompassChoices): CompassProfile {
  return {
    ...profile,
    // A profile that was put together for a group carries the styles of the group.
    ...(profile.profileTravelStyles ? { travelStyles: travelStylesInUse(profile.profileTravelStyles, choices) } : {}),
    ...(profile.spokenLanguages ? { preferredLanguages: choices.preferredLanguages.length > 0 ? choices.preferredLanguages : profile.spokenLanguages } : {}),
    mutedHashtags: choices.mutedTopics, safetyPreference: choices.safety === 'standard' ? 'standard' : 'cautious',
  };
}

/**
 * PassportPrivacyGuard
 *
 * Server-side utility called by every passport service before returning data.
 * Rules:
 *   - Exact coordinates are NEVER exposed (we store city/neighborhood labels only)
 *   - Safe Return stamps default to private visibility
 *   - Hidden gems with is_sensitive=true have place details redacted
 *   - hotel_blur_enabled in location_preferences blurs hotel/private-stay location names
 *   - Visibility tiers: public > circle_only > trip_crew > private
 */

import { isTableAbsentError } from "../../lib/tableAbsence.js";

export type VisibilityTier = "public" | "circle_only" | "trip_crew" | "private";

// ── TABLE 24 owner field opt-outs (§22) ──────────────────────────────────────

/**
 * The owner's TABLE 24 opt-outs (§22) from `profile_privacy_settings`: location, stamps, coming trips.
 * Only the columns that actually exist there are read — nothing is invented.
 *
 * This lives in the guard (not in one consumer) because MORE THAN ONE passport
 * path discloses these fields: the main projection (identity.homeCountry /
 * homeBase, travelerState.city) and Shared Context (the both-in-city fact and
 * the Compass handoff city). They must read the column with IDENTICAL semantics,
 * so there is exactly one reader.
 */
export interface OwnerFieldVisibility {
  /** profile_privacy_settings.show_home_country — gates identity.homeCountry (+ homeBase). */
  showHomeCountry: boolean;
  /** profile_privacy_settings.show_current_city — gates any disclosure of the owner's current city. */
  showCurrentCity: boolean;
  /** Null distinguishes an unreadable setting from an explicit opt-out. */
  showStamps: boolean | null; /** show_upcoming_trips — gates, for others, the plans and what else tells of a trip that is not over. */ showUpcomingTrips: boolean; /** show_past_trips — the same for trips that are over. */ showPastTrips: boolean;
}

const OWNER_FIELDS_HIDDEN: OwnerFieldVisibility = { showHomeCountry: false, showCurrentCity: false, showStamps: null, showUpcomingTrips: false, showPastTrips: false };

/**
 * Load the owner's location opt-outs. The model is show-by-default, so an
 * absent settings row shows; but a READ ERROR fails CLOSED (hide), since these
 * guard the known location-after-opt-out privacy class (same posture as the
 * public-passport reader in routes/follows.ts). An owner's own view never
 * consults the result — the owner always sees their own data.
 */
export async function loadOwnerFieldVisibility(
  sc: { from: (t: string) => any },
  userId: string,
): Promise<OwnerFieldVisibility> {
  try {
    const { data, error } = await sc
      .from("profile_privacy_settings")
      .select("show_home_country, show_current_city, show_stamps, show_upcoming_trips, show_past_trips")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) return isTableAbsentError(error) ? { ...OWNER_FIELDS_HIDDEN, showStamps: true } : OWNER_FIELDS_HIDDEN;
    const row = (data as any) ?? null;
    return {
      showHomeCountry: row?.show_home_country !== false,
      showCurrentCity: row?.show_current_city !== false,
      showStamps: row?.show_stamps !== false, showUpcomingTrips: row?.show_upcoming_trips !== false, showPastTrips: row?.show_past_trips !== false,
    };
  } catch {
    return OWNER_FIELDS_HIDDEN;
  }
}

/** What the caller is allowed to see, based on their relationship to the owner. */
export type CallerContext =
  | "owner"         // viewing own passport
  | "circle"        // in owner's trusted circle
  | "trip_crew" | "circle_and_trip_crew" // on a trip together with owner; the second is in the circle as well
  | "public";       // no special relationship

/**
 * Returns true when an item with the given visibility should be shown to a
 * caller with the given context.
 */
export function isVisible(
  visibility: VisibilityTier,
  callerCtx: CallerContext,
): boolean {
  if (callerCtx === "owner") return true;
  if (visibility === "public") return true;
  if (visibility === "circle_only") return isInCircle(callerCtx);
  if (visibility === "trip_crew") return isOnTripTogether(callerCtx);
  return false; // private
}

export interface StampRow {
  id: string;
  stamp_type: string;
  country: string | null;
  city: string | null;
  neighborhood: string | null;
  place_id: string | null;
  plan_id: string | null;
  trip_id: string | null;
  source_type: string;
  verification_level: string;
  visibility: VisibilityTier;
  /**
   * Live passport_stamps column is `awarded_at`; services select it with an
   * `earned_at:awarded_at` alias so rows keep this key (see
   * PassportStampService.loadStamps / PassportMapService).
   */
  earned_at: string;
  created_at: string;
}

export interface MemoryRow {
  id: string;
  status: "suggested" | "active" | "dismissed";
  title: string | null;
  description: string | null;
  country: string | null;
  city: string | null;
  neighborhood: string | null;
  category: string | null;
  visibility: VisibilityTier;
  verification_level: string;
  source_type: string | null;
  source_id: string | null;
  photo_url: string | null;
  media_type: string | null;
  plan_id: string | null;
  trip_id: string | null;
  place_id: string | null;
  suggestion_reason: string | null;
  earned_at: string;
  created_at: string;
}

const HOTEL_SENSITIVE_TYPES = new Set(["hotel", "private_stay", "home", "accommodation"]);

/**
 * Apply privacy rules to a stamp row.
 * Returns null if the stamp should be hidden entirely (caller lacks access).
 */
export function guardStamp(
  stamp: StampRow,
  callerCtx: CallerContext,
  opts: { hotelBlurEnabled?: boolean } = {},
): StampRow | null {
  if (!isVisible(stamp.visibility, callerCtx)) return null;

  // Safe Return stamps: suppress neighborhood detail for public callers
  if (stamp.stamp_type === "safe_return" && callerCtx === "public") {
    return { ...stamp, neighborhood: null, place_id: null };
  }

  // Hotel blur
  if (opts.hotelBlurEnabled && HOTEL_SENSITIVE_TYPES.has(stamp.source_type)) {
    return { ...stamp, neighborhood: null, place_id: null };
  }

  // Never expose place_id to public callers for sensitive stamp types
  const sensitiveTypes = new Set(["hidden_gem", "safe_return"]);
  if (sensitiveTypes.has(stamp.stamp_type) && callerCtx === "public") {
    return { ...stamp, place_id: null };
  }

  // census-passport P61, lead ruling D-84: a Place stamp names the venue its
  // owner checked in at. Only the owner is told which one — public, circle and
  // trip_crew callers get the stamp without its place_id or neighborhood: no more than the city (verifier M3).
  // (Every branch above that returns early for a Place stamp already nulls place_id.)
  if (stamp.stamp_type === "place" && callerCtx !== "owner") {
    return { ...stamp, place_id: null, neighborhood: null };
  }

  return stamp;
}

/**
 * Apply privacy rules to a memory row.
 * Returns null if the memory should be hidden entirely.
 */
export function guardMemory(
  memory: MemoryRow,
  callerCtx: CallerContext,
  opts: { hotelBlurEnabled?: boolean } = {},
): MemoryRow | null {
  // Suggested memories are NEVER visible to non-owners
  if (memory.status !== "active" && callerCtx !== "owner") return null;
  if (!isVisible(memory.visibility, callerCtx)) return null;

  let result = { ...memory };

  // Hotel blur: hide neighborhood for hotel-sourced memories
  if (opts.hotelBlurEnabled && memory.source_type && HOTEL_SENSITIVE_TYPES.has(memory.source_type)) {
    result = { ...result, neighborhood: null, place_id: null };
  }

  // suggestion_reason is owner-only
  if (callerCtx !== "owner") {
    result = { ...result, suggestion_reason: null };
  }

  return result;
}

/**
 * Filter an array of stamps by visibility, applying guardStamp to each.
 */
export function filterStamps(
  stamps: StampRow[],
  callerCtx: CallerContext,
  opts: { hotelBlurEnabled?: boolean } = {},
): StampRow[] {
  return stamps
    .map((s) => guardStamp(s, callerCtx, opts))
    .filter((s): s is StampRow => s !== null);
}

/**
 * Filter an array of memories by visibility, applying guardMemory to each.
 */
export function filterMemories(
  memories: MemoryRow[],
  callerCtx: CallerContext,
  opts: { hotelBlurEnabled?: boolean } = {},
): MemoryRow[] {
  return memories
    .map((m) => guardMemory(m, callerCtx, opts))
    .filter((m): m is MemoryRow => m !== null);
}

// ── Stamp v2 filtering ────────────────────────────────────────────────────────
// The v2 stamp system uses a different visibility tier set from the v1 passport
// stamps: "public" | "friends_only" | "private" (no circle_only or trip_crew).
// This helper applies CallerContext-based visibility using the v2 tiers.

export type StampV2VisibilityTier = "public" | "friends_only" | "private";

/**
 * Returns true when a v2 stamp with the given visibility should be shown to a
 * caller with the given context.
 *
 * - "owner" sees all visibility tiers.
 * - "circle" and "trip_crew" contexts see "friends_only" (friendship is the circle proxy).
 * - "public" context sees only "public" stamps.
 */
export function isVisibleV2(
  visibility: StampV2VisibilityTier,
  callerCtx: CallerContext,
): boolean {
  if (callerCtx === "owner") return true;
  if (visibility === "public") return true;
  if (visibility === "friends_only") return isInCircle(callerCtx) || isOnTripTogether(callerCtx);
  return false; // private
}

/**
 * Filter an array of v2 stamp rows by visibility using CallerContext.
 * Metadata is intentionally NOT redacted here — callers must ensure they
 * exclude metadata from non-owner responses at the query/format layer.
 */
export function filterStampsV2<T extends { visibility: string }>(
  stamps: T[],
  callerCtx: CallerContext,
): T[] {
  return stamps.filter((s) =>
    isVisibleV2(s.visibility as StampV2VisibilityTier, callerCtx),
  );
}


// Same default as profileVisibility. An absent settings row (or a legacy
// installation without the table) uses the default. An unreadable result
// withholds other people's collections. Feeds use one lookup per page.
export async function readStampsHiddenOwners(
  sc: { from: (table: string) => any },
  ownerIds: readonly string[],
): Promise<Set<string> | null> {
  if (ownerIds.length === 0) return new Set();
  try {
    const { data, error } = await sc
      .from("profile_privacy_settings")
      .select("user_id, show_stamps")
      .in("user_id", ownerIds)
      .eq("show_stamps", false);
    if (error) return isTableAbsentError(error) ? new Set() : null;
    if (!Array.isArray(data) || data.some(row => typeof row?.user_id !== "string" || row.show_stamps !== false)) return null;
    return new Set(data.map(row => row.user_id));
  } catch {
    return null;
  }
}

export async function mayShowCollectedStamps(sc: { from: (table: string) => any }, ownerId: unknown): Promise<boolean> {
  if (typeof ownerId !== "string" || !ownerId) return false;
  const hidden = await readStampsHiddenOwners(sc, [ownerId]);
  return hidden !== null && !hidden.has(ownerId);
}

/**
 * A caller can be in the owner's circle, on a trip together with them, or both.
 * An item for the one or the other asks these two and never compares the
 * context itself, so that being both takes nothing away.
 */
export function isInCircle(callerCtx: CallerContext): boolean {
  return callerCtx === "circle" || callerCtx === "circle_and_trip_crew";
}

export function isOnTripTogether(callerCtx: CallerContext): boolean {
  return callerCtx === "trip_crew" || callerCtx === "circle_and_trip_crew";
}

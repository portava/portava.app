/**
 * GeoZoneService
 *
 * Polygon/radius lookups for geo_zones and place_profiles.
 * Used by Discovery and Pulse to scope by neighborhood.
 * Falls back gracefully if the table doesn't exist yet.
 */
import type { SupabaseClient } from "@supabase/supabase-js"; import { errorText } from "../../lib/logger.js";
import { readByIds } from "../../lib/idParts.js";
import { roundedPointSlackMeters } from "../../lib/phonePosition.js";
import { todayInTimezone, tripHasEnded } from "../../domain/trips/invariants/tripStatus.js";
import { canSeePlanItemLocation, gemsUndecided, PLAN_ITEM_PRIVACY_COLUMNS } from "../../domain/trips/policies/privateAnchorAccess.js";
import { planItemAccessFor } from "../../server/trips/privateAnchorShares.js";

export interface GeoZone {
  id: string;
  zoneType: string;
  name: string;
  city: string | null;
  countryCode: string | null;
  centerLat: number | null;
  centerLng: number | null;
  radiusMeters: number | null;
  safetyRating: string | null;
  featured: boolean;
}

export interface PlaceProfile {
  id: string;
  osmId: string | null;
  name: string;
  placeType: string;
  city: string | null;
  lat: number | null;
  lng: number | null;
  status: string;
  safetyNote: string | null;
}

// ── Haversine ─────────────────────────────────────────────────────────────────

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * A zone read that says WHETHER IT RAN.
 *
 * ── WHY THE SHAPE, NOT AN ARRAY ─────────────────────────────────────────────
 * supabase-js RESOLVES on a read failure, so `if (error || !data) return []`
 * made "geo_zones was unreadable" byte-identical to "no zone covers this
 * coordinate" / "that city has no zones". Both of those are perfectly ordinary
 * answers on a lookup surface, which is precisely what made the failure
 * invisible — there is no shape of an empty array that a caller could have
 * inspected to tell the two apart.
 *
 * `ok: false` carries the reason and cannot be spent as a zone list: a caller
 * that wants to treat an unperformed read as "no zones" has to write that down.
 * This mirrors `PrivateStayProximity` below, which is the same ruling reached
 * for the private-stay lookup in this file.
 */
export type GeoZoneRead =
  | { ok: true; zones: GeoZone[] }
  | { ok: false; reason: string };

const readFailure = (e: unknown): { ok: false; reason: string } => ({
  ok: false,
  reason: errorText(e),
});

/** Find neighborhood zones containing a given coordinate. */
export async function findZonesAt(
  db: SupabaseClient,
  lat: number,
  lng: number,
  maxResults = 5,
): Promise<GeoZoneRead> {
  try {
    const { data, error } = await db
      .from("geo_zones")
      .select("id, zone_type, name, city, country_code, center_lat, center_lng, radius_meters, safety_rating, featured")
      // `geo_zones.zone_type` is TEXT with a CHECK permitting
      // city | neighborhood | venue | airport | hotel | custom. "district" is
      // not among them, so it could never match a row — this is the silent
      // half of the class (a CHECK, not an enum, so PostgREST does not raise).
      // `neighborhood` is the label this function's own name refers to.
      .in("zone_type", ["neighborhood"])
      .limit(100);

    if (error) return readFailure(error);
    if (!Array.isArray(data)) return { ok: false, reason: "geo_zones read returned no rows array" };

    // Client-side radius check — no PostGIS required
    return {
      ok: true,
      zones: (data as any[])
        .filter((z) => {
          if (!z.center_lat || !z.center_lng || !z.radius_meters) return false;
          const km = haversineKm(lat, lng, z.center_lat, z.center_lng);
          return km * 1000 <= z.radius_meters;
        })
        .slice(0, maxResults)
        .map(mapZone),
    };
  } catch (err) {
    // Transport-level rejection only; PostgREST failures arrive via `error`.
    return readFailure(err);
  }
}

/** Find zones by city name. */
export async function findZonesByCity(
  db: SupabaseClient,
  city: string,
): Promise<GeoZoneRead> {
  try {
    const { data, error } = await db
      .from("geo_zones")
      .select("id, zone_type, name, city, country_code, center_lat, center_lng, radius_meters, safety_rating, featured")
      .ilike("city", city.trim())
      .order("featured", { ascending: false });

    if (error) return readFailure(error);
    if (!Array.isArray(data)) return { ok: false, reason: "geo_zones read returned no rows array" };
    return { ok: true, zones: (data as any[]).map(mapZone) };
  } catch (err) {
    return readFailure(err);
  }
}

/**
 * Get verified/featured place profiles for a city.
 *
 * ── D11 RULING: THE CALLER MAY ACT ON THIS EMPTINESS ────────────────────────
 * This one KEEPS its `[]`-on-failure, deliberately, and the reason is the
 * callers, not the function. Every call site
 * (DiscoveryLocationContext ×5, CompassLocationContext ×1) spends the result as
 * `verifiedPlaceIds` — an ADDITIVE ranking boost (`routes/discovery.ts`
 * scoreWithContext: `if (verifiedSet.has(p.id)) s += w.verifiedPlaces`). An
 * empty set removes a boost; it excludes nothing, certifies nothing, and puts
 * no claim on the wire. The un-boosted ordering is a legitimate ordering, so a
 * caller that ranks without the boost has not been told anything false.
 *
 * Two things keep this ruling honest rather than convenient:
 *   • `place_profiles` is a WRITERLESS legacy decoy, superseded by
 *     discovery_places (`scripts/checkWriterlessReads.ts` grades it so). It
 *     returns zero rows on every successful read, so the emptiness a failed
 *     read produces is the emptiness production already has.
 *   • If that ever changes — a writer lands, and `safe_nearby` (weights
 *     verifiedPlaces 0.8 under a safety label) starts DEPENDING on the boost —
 *     this ruling must be re-taken. A surface that leans on the signal is not
 *     the surface this ruling was made for.
 */
export async function getVerifiedPlaces(
  db: SupabaseClient,
  city: string,
  limit = 20,
): Promise<PlaceProfile[]> {
  try {
    const { data, error } = await db
      .from("place_profiles")
      .select("id, osm_id, name, place_type, city, lat, lng, status, safety_note")
      .ilike("city", city.trim())
      .in("status", ["verified", "featured"])
      .limit(limit);

    if (error || !data) return []; // ruled above: a missing boost is not a false answer
    return (data as any[]).map(mapProfile);
  } catch {
    return [];
  }
}

/**
 * Is one of these points within ~200 m of where this person stays on a trip of
 * today?
 *
 * WHERE A STAY IS KEPT: an accommodation of the plan (trip_plan_items) of one of
 * their own current trips, or of one whose crew they belong to. A trip that is
 * over, was cancelled, or begins later than tomorrow does not count, and neither
 * does an item that was removed, cancelled or skipped. An item that somebody else
 * added counts only if this person may see its place: else the answer would tell
 * them where somebody else sleeps.
 *
 * ── WHY THE THIRD ANSWER EXISTS ─────────────────────────────────────────────
 * The answer decides whether a post made from where someone SLEEPS may name the
 * venue. "We could not check" is not "we checked and they are not there", so the
 * result is a three-state union rather than a boolean. `unknown` is a distinct
 * value precisely so a caller cannot spend it as `false` by writing `?? false`
 * — the caller decides, in the open, what an unperformed check means for it,
 * and for the blur that is: BLUR ANYWAY.
 *
 * `near: false` is still a real answer: the reads succeeded and found no stay.
 */
export type PrivateStayProximity =
  | { near: true }
  | { near: false }
  | { near: "unknown"; reason: string };

/** A pair without both numbers is no point. */
export type MaybePoint = { lat?: number | null; lng?: number | null } | null | undefined;

const STAY_METERS = 200;

export async function checkNearPrivateStay(
  db: SupabaseClient,
  userId: string,
  points: readonly MaybePoint[],
  now: Date = new Date(),
): Promise<PrivateStayProximity> {
  const at = points.map(pointOf).filter((point) => point !== null);
  if (at.length === 0) return { near: false };
  try {
    const crew = await db.from("trip_members").select("trip_id, role, status, permissions").eq("user_id", userId);
    if (crew.error) return { near: "unknown", reason: errorText(crew.error) };
    if (!Array.isArray(crew.data)) return { near: "unknown", reason: "trip_members read returned no rows array" };
    const joined = (crew.data as any[]).filter((row) => row.role !== "invited" && (row.status == null || row.status === "accepted") && row.permissions?.access !== "retained_record_only").map((row) => row.trip_id as string);
    const columns = "id, status, start_date, end_date, timezone";
    const [owned, shared] = await Promise.all([
      db.from("trips").select(columns).eq("owner_id", userId),
      readByIds<any>(joined, (part) => db.from("trips").select(columns).in("id", part)),
    ]);
    const failed = owned.error ?? shared.error;
    if (failed || !Array.isArray(owned.data) || !Array.isArray(shared.data)) return { near: "unknown", reason: failed ? errorText(failed) : "trips read returned no rows array" };
    const tomorrow = new Date(now.getTime() + 86_400_000);
    const current = [...owned.data as any[], ...shared.data].filter((trip) => !tripHasEnded(trip, now) && !(trip.start_date && trip.start_date > todayInTimezone(trip.timezone, tomorrow)));

    const stays = await readByIds<any>(current.map((trip) => trip.id as string), (part) => db.from("trip_plan_items")
      .select("id, trip_id, status, removed_at, source_id, source_type, lat, lng, creator_id, location_is_private, privacy_scope" satisfies `${string}, ${typeof PLAN_ITEM_PRIVACY_COLUMNS}`)
      .in("trip_id", part).eq("category", "accommodation").is("removed_at", null));
    if (stays.error || !Array.isArray(stays.data)) return { near: "unknown", reason: stays.error ? errorText(stays.error) : "trip_plan_items read returned no rows array" };
    const beside = stays.data.filter((stay) => {
      const there = pointOf(stay);
      return there !== null && stay.status !== "cancelled" && stay.status !== "skipped" && at.some((point) =>
        haversineKm(point.lat, point.lng, there.lat, there.lng) * 1000 < STAY_METERS + roundedPointSlackMeters(point.lat, point.lng) + roundedPointSlackMeters(there.lat, there.lng));
    });
    if (beside.some((stay) => stay.creator_id === userId)) return { near: true };

    let unread: string | null = null;
    for (const tripId of new Set(beside.map((stay) => stay.trip_id as string))) {
      const access = await planItemAccessFor(db, tripId, userId), rows = beside.filter((stay) => stay.trip_id === tripId);
      if (rows.some((stay) => canSeePlanItemLocation(access, stay))) return { near: true };
      if (access.status === "unread" || access.selectionUnread || gemsUndecided(access, rows)) unread = access.reason ?? access.selectionUnread ?? "who may see this stay could not be read";
    }
    return unread === null ? { near: false } : { near: "unknown", reason: unread };
  } catch (err) {
    // Transport-level rejection only; PostgREST failures arrive via `error`.
    return { near: "unknown", reason: errorText(err) };
  }
}

/** Zero is a real coordinate; an absent one is not. */
function pointOf(row: MaybePoint): { lat: number; lng: number } | null {
  if (row?.lat == null || row.lng == null) return null;
  const lat = Number(row.lat), lng = Number(row.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

/**
 * Boolean form, for callers that have no way to represent "unknown".
 *
 * It resolves `unknown` to TRUE — the blur-applying direction — so the boolean
 * is safe by construction. Callers that can distinguish should use
 * `checkNearPrivateStay` and log the reason.
 */
export async function isNearPrivateStay(
  db: SupabaseClient,
  userId: string,
  points: readonly MaybePoint[],
): Promise<boolean> {
  const result = await checkNearPrivateStay(db, userId, points);
  return result.near !== false;
}

// ── Mappers ───────────────────────────────────────────────────────────────────

function mapZone(r: any): GeoZone {
  return {
    id:           r.id,
    zoneType:     r.zone_type,
    name:         r.name,
    city:         r.city ?? null,
    countryCode:  r.country_code ?? null,
    centerLat:    r.center_lat != null ? Number(r.center_lat) : null,
    centerLng:    r.center_lng != null ? Number(r.center_lng) : null,
    radiusMeters: r.radius_meters != null ? Number(r.radius_meters) : null,
    safetyRating: r.safety_rating ?? null,
    featured:     Boolean(r.featured),
  };
}

function mapProfile(r: any): PlaceProfile {
  return {
    id:          r.id,
    osmId:       r.osm_id ?? null,
    name:        r.name,
    placeType:   r.place_type ?? "other",
    city:        r.city ?? null,
    lat:         r.lat != null ? Number(r.lat) : null,
    lng:         r.lng != null ? Number(r.lng) : null,
    status:      r.status ?? "none",
    safetyNote:  r.safety_note ?? null,
  };
}

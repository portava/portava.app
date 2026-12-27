import { loadPersonalProtectedZones, personalPointSuppressed } from './mapPersonalProtection.js';
/**
 * mapTravelers — decides WHO appears on the Discovery live map, WHERE their
 * marker sits, and HOW PRECISELY.
 *
 * Privacy contract (mirrors discoverySearch + LocationPermissionService):
 *   - Only users whose location sharing is on: location_mode != 'off',
 *     not sharing_paused, effective discovery visibility != 'no_location'. Mode "Trusted circle" → excluded; "Live during activity" → by city, closer only while one runs.
 *     Missing prefs row = product default (city_only mode → city precision). "Show me in Nearby Travelers" off → excluded.
 *   - profiles: account_status='active', is_private=false only; nobody banned or suspended.
 *   - profile_privacy_settings.allow_profile_discovery=false → excluded.
 *   - user_privacy_settings.allow_location_sharing=false → excluded.
 *   - user_privacy_settings.age_restriction_enabled=true → excluded
 *     (viewer age unknown here — fail-closed, same as discovery search).
 *   - Blocked relationships (either direction) → excluded; a null blockedSet
 *     (block state unknown) returns [] — never leak when uncertain.
 *   - EXACT COORDINATES NEVER LEAVE THIS MODULE. Output positions are either
 *     the canonical city centroid, or grid-snapped + deterministically
 *     jittered coarse coordinates (~11 km cells for city precision fallback,
 *     ~2.2 km cells otherwise). Jitter is a pure function of user id, so a
 *     marker cannot be averaged across polls to recover the true position.
 *   - Only coarse freshness buckets ('live' < 15 min, 'recent' < 60 min) are
 *     exposed — never raw timestamps. Older locations drop off the map.
 *
 * Perf: candidate lists are cached 20 s per rounded viewport so many clients
 * polling the same city do one DB round per window. Viewer-specific filtering
 * (self + blocks, and who still wants to be shown) happens per request, AFTER the shared cache.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types"; import { withPrivateCopy } from "./locationPrivateCopy.js"; import { readManyCompassChoices } from "./compassChoices.js"; import { askOwners } from "./contentOwnerAccounts.js"; import { activityOf } from "./locationActivity.js";
import { normalizeLocationName } from "./canonicalLocations";
// Spec §21/§35: the map does not rebuild identity — it REQUESTS the Passport's
// map-presence projection. That projection is batch-only by construction (the
// per-user consumer-variant path is ~34 reads per target and this is a polling
// bulk surface); see buildMapPresenceProjections' header. It takes the profile
// rows already loaded above, so adopting it costs no extra read: it takes over
// the `nameVisibilitySet` call this file used to make itself.
import { buildMapPresenceProjections } from "../services/passport/PassportConsumerProjections.js"; import { locationModeInUse } from "./locationPreferenceWords.js";

/**
 * Compile-time schema guard: property access below type-checks against the
 * generated DB types, so a column rename (e.g. lat/lng — NOT
 * latitude/longitude) breaks the build instead of silently returning
 * zero travelers.
 */
type LocStateRow = Pick<
  Database["public"]["Tables"]["user_location_state"]["Row"],
  "user_id" | "lat" | "lng" | "city" | "country" | "last_known_at"
>;

// ── Types ─────────────────────────────────────────────────────────────────────

export type MapFreshness = "live" | "recent";
export type MapPrecision = "city" | "area";

export interface MapTravelerPayload {
  id: string;
  handle: string | null;
  displayName: string;
  avatarUrl: string | null;
  verified: boolean;
  openToMeet: boolean;
  city: string | null;
  country: string | null;
  freshness: MapFreshness;
  precision: MapPrecision;
  lat: number;
  lng: number;
}

export interface LocationPrefsRow {
  location_mode?: string | null;
  sharing_paused?: boolean | null;
  discovery_visibility?: string | null;
}

// ── Tunables ──────────────────────────────────────────────────────────────────

const FRESH_LIVE_MS = 15 * 60 * 1000;
const FRESH_MAX_MS = 60 * 60 * 1000;
/** ~11 km cells — city-precision fallback when no canonical centroid exists. */
export const CITY_GRID_DEG = 0.1;
/**
 * ~2.2 km cells — the FINEST precision the map ever shows.
 *
 * EXPORTED because lib/proximityBuckets.ts derives its narrowest bucket edge
 * from it: a proximity bucket whose edge were finer than the cell a position
 * was snapped into would let bucket membership resolve that position more
 * precisely than the coarsened coordinate it was computed from, which is the
 * leak T25 exists to prevent. Keeping the number in one place means shrinking
 * the grid cannot silently outrun the bucket ladder — the relation is asserted
 * in src/test/proximityBuckets.test.ts.
 */
export const AREA_GRID_DEG = 0.02;
const MAX_RESULTS = 100;
const SCAN_LIMIT = 250;
const CAND_TTL_MS = 20_000;

/** Mirrors MODE_DEFAULT_PULSE_VISIBILITY in LocationPermissionService — the
 *  default precision each location mode implies when no explicit
 *  discovery_visibility override is set. */
const MODE_DEFAULT_VIS: Record<string, string> = {
  off: "no_location",
  city_only: "city_only",
  nearby: "neighborhood",
  live_during_activity: "neighborhood",
  trusted_circle_live: "venue_tagged",
};

// ── Pure helpers (exported for tests) ─────────────────────────────────────────

/**
 * Values of `discovery_visibility` that PUBLISH a person to an unrestricted
 * people surface, and the precision rung each implies.
 *
 * ── WHY AN ALLOWLIST AND NOT A DENYLIST OF ONE VALUE ─────────────────────────
 * This column carries TWO vocabularies and the code only ever knew one of them.
 * `MODE_DEFAULT_VIS` above (mirroring LocationPermissionService) speaks
 * `no_location | city_only | neighborhood | venue_tagged`, while the LIVE table
 * constrains the column to `everyone | circle | trip_members | nobody`
 * (`location_preferences_discovery_visibility_check`, baseline 20260819). The
 * old rule — "hidden only when the value is exactly `no_location`" — therefore
 * could not hide anybody on a real database, because `no_location` is a value
 * the production CHECK does not admit:
 *
 *   nobody        a person who asked to be discoverable by NO ONE fell through
 *                 as an unrecognised string and was published at ~2 km.
 *   circle
 *   trip_members  audience restrictions the public traveler map has no way to
 *                 honour — it takes a viewport, not an audience — and which
 *                 were likewise published to every viewer.
 *
 * Read as a denylist the bug is invisible; read as "publish only what is an
 * affirmative, unrestricted grant" it cannot happen again, because a value
 * nobody has taught this module about is hidden rather than shown. An unknown
 * value now costs a person a pin on a map; the previous reading cost them the
 * privacy setting they had chosen.
 *
 * `everyone` is the live default and is a genuine unrestricted grant. It is not
 * a precision word, so the MODE decides how exactly: "City only" stays by city,
 * every other mode takes the ~2.2 km area grid (see coarsenPosition).
 */
const PUBLISHABLE_DISCOVERY_VIS: ReadonlySet<string> = new Set([
  // LocationPermissionService's vocabulary
  "city_only",
  "neighborhood",
  "venue_tagged",
  "exact_hidden",
  // the live column's vocabulary
  "everyone",
]);

/**
 * Effective discovery visibility for a prefs row (null row = defaults).
 * Returns null when the user must NOT appear on the map at all.
 *
 * Fail-closed on the value as well as on the switches: anything that is not an
 * affirmative, unrestricted grant returns null. See PUBLISHABLE_DISCOVERY_VIS.
 */
export function effectiveDiscoveryVisibility(
  prefs: LocationPrefsRow | null | undefined, seen: { /** a trip, event or meetup of theirs runs now (lib/locationActivity.ts) */ activityNow?: boolean; /** asked for their trusted circle, not for everybody */ byTrustedCircle?: boolean } = {},
): string | null {
  const mode = locationModeInUse(prefs?.location_mode ?? "city_only");
  if (prefs?.sharing_paused || mode === "off" || (mode === "trusted_circle_live" && !seen.byTrustedCircle)) return null; // "Trusted circle" is for the circle alone, whatever the row Discovery says
  if (mode === "city_only" && prefs?.discovery_visibility === "everyone") return "city_only"; // 'everyone' says who may look, not how exactly
  const vis = prefs?.discovery_visibility ?? MODE_DEFAULT_VIS[mode] ?? "city_only";
  return !PUBLISHABLE_DISCOVERY_VIS.has(vis) ? null : mode === "live_during_activity" && !seen.activityNow ? "city_only" : vis; // "Live during activity" outside of one: the city
}

/** FNV-1a hash → [0, 1). Deterministic per seed — stable marker positions. */
export function hash01(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 4294967296;
}

/**
 * Coarsen a raw position: snap to a grid cell sized by the user's visibility,
 * then place the marker at a deterministic per-user point INSIDE the cell
 * (15%–85% of cell width from the edge). The raw coordinate is unrecoverable;
 * the output never moves between polls unless the user changes cells.
 */
export function coarsenPosition(
  userId: string,
  lat: number,
  lng: number,
  visibility: string,
): { lat: number; lng: number; precision: MapPrecision } {
  const cityLevel = visibility === "city_only";
  const grid = cityLevel ? CITY_GRID_DEG : AREA_GRID_DEG;
  const j1 = hash01(`${userId}:lat`);
  const j2 = hash01(`${userId}:lng`);
  const outLat = (Math.floor(lat / grid) + 0.15 + 0.7 * j1) * grid;
  const outLng = (Math.floor(lng / grid) + 0.15 + 0.7 * j2) * grid;
  return {
    lat: Number(outLat.toFixed(5)),
    lng: Number(outLng.toFixed(5)),
    precision: cityLevel ? "city" : "area",
  };
}

/** Freshness bucket from a location timestamp; null = too stale for the map. */
export function freshnessBucket(updatedAtIso: string | null, now = Date.now()): MapFreshness | null {
  if (!updatedAtIso) return null;
  const age = now - new Date(updatedAtIso).getTime();
  if (!isFinite(age) || age < 0) return null;
  if (age <= FRESH_LIVE_MS) return "live";
  if (age <= FRESH_MAX_MS) return "recent";
  return null;
}

// ── Candidate cache (viewer-independent) ─────────────────────────────────────

const candCache = new Map<string, { at: number; rows: MapTravelerPayload[] }>();

function cacheKey(lat: number, lng: number, radiusKm: number): string {
  return `${Math.round(lat * 20)}:${Math.round(lng * 20)}:${radiusKm}`;
}

/** Test hook — clears the shared candidate cache. */
export function _clearMapTravelersCache(): void {
  candCache.clear();
}

// ── Candidate loading ─────────────────────────────────────────────────────────

/**
 * Candidate travelers for a viewport, or `null` when a read this function
 * depends on FAILED.
 *
 * The null is the point. Every failure path here used to `return []`, which
 * told the caller "there is nobody in this viewport" — a claim the function had
 * no basis for. Callers then published that as an answer: routes/mapProjection
 * named `travelers` in `sources`, so the client treated an outage as an
 * authoritatively empty map and did NOT fall back; routes/mapSearch recorded
 * the gap in a KNOWN GAP comment because it could not close it from outside.
 *
 * Failing CLOSED (show nobody) and failing HONESTLY (say the read failed) are
 * different properties and both are required. Returning null does both: there
 * is nothing to render, and nothing claims otherwise.
 */
async function loadCandidates(
  db: SupabaseClient,
  lat: number,
  lng: number,
  radiusKm: number,
): Promise<MapTravelerPayload[] | null> {
  const cutoff = new Date(Date.now() - FRESH_MAX_MS).toISOString();
  const dLat = radiusKm / 111.32;
  const dLng = radiusKm / (111.32 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));

  // last_known_at is written together with lat/lng on every position fix
  // (see routes/location.ts) — it is the honest "how fresh is this position"
  // signal. Rows without it are excluded (fail-closed).
  // NOTE: the bbox is a naive min/max range — viewports straddling the
  // antimeridian (±180°) will miss travelers on the far side. Accepted:
  // queries are city-scale (≤100km) and no launch market sits on the line.
  const { data: locsRaw, error: locErr } = await db
    .from("user_location_state")
    .select("user_id, lat, lng, city, country, last_known_at")
    .gte("last_known_at", cutoff)
    .not("lat", "is", null)
    .not("lng", "is", null)
    .gte("lat", lat - dLat)
    .lte("lat", lat + dLat)
    .gte("lng", lng - dLng)
    .lte("lng", lng + dLng)
    .limit(SCAN_LIMIT);
  // A failed read and an empty viewport are different answers. A null payload
  // WITHOUT an error is also a failed read, not an empty viewport: the rows
  // were never delivered, so this function has no basis for "nobody is here".
  if (locErr || !locsRaw) return null;
  if (locsRaw.length === 0) return [];
  const locs = locsRaw as LocStateRow[];

  const ids = locs.map((l) => l.user_id);
  const personalProtection = await loadPersonalProtectedZones(db, ids);
  if (personalProtection === null) return null;

  const [shown, accounts, profsQ, noDiscQ, upsQ] = await Promise.all([
    readWhoIsShown(db, ids), askOwners(db, null, ids, undefined, "map travelers"),
    db.from("profiles")
      .select("id, handle, name, display_name, avatar_url, show_profile_picture_publicly, verified, open_to_meet, is_private, account_status")
      .in("id", ids),
    db.from("profile_privacy_settings")
      .select("user_id")
      .in("user_id", ids)
      .eq("allow_profile_discovery", false),
    db.from("user_privacy_settings")
      .select("user_id, age_restriction_enabled, allow_location_sharing")
      .in("user_id", ids),
  ]);

  // Fail-closed: if ANY privacy-relevant query fails, show nobody — and say so,
  // rather than presenting the refusal as an empty neighbourhood.
  if (!shown || accounts.unreadable || profsQ.error || noDiscQ.error || upsQ.error) return null;

  const profById = new Map<string, any>(
    (profsQ.data ?? []).map((p: any) => [p.id as string, p]),
  );
  const noDiscSet = new Set<string>((noDiscQ.data ?? []).map((r: any) => r.user_id as string));
  const upsExcluded = new Set<string>(
    (upsQ.data ?? [])
      .filter((r: any) => r.age_restriction_enabled === true || r.allow_location_sharing === false)
      .map((r: any) => r.user_id as string),
  );

  // First pass: eligibility + which city centroids we need.
  const eligible: Array<{ loc: LocStateRow; prof: any; vis: string; freshness: MapFreshness }> = [];
  const cityNames = new Set<string>();
  const now = Date.now();
  for (const loc of locs) {
    const id = loc.user_id;
    if (typeof loc.lat === "number" && typeof loc.lng === "number" && personalPointSuppressed(personalProtection.get(id), { lat: loc.lat, lng: loc.lng })) continue;
    const prof = profById.get(id);
    if (!prof) continue; // unknown profile → exclude (fail-closed)
    if (prof.account_status !== "active" || !accounts.isOpen(id)) continue; // a ban or a suspension is no account_status
    if (prof.is_private === true) continue;
    if (noDiscSet.has(id) || upsExcluded.has(id)) continue;
    const vis = shown.get(id);
    if (!vis) continue;
    const freshness = freshnessBucket(loc.last_known_at ?? null, now);
    if (!freshness) continue;
    eligible.push({ loc, prof, vis, freshness });
    if (vis === "city_only" && loc.city) {
      const norm = normalizeLocationName(String(loc.city));
      if (norm) cityNames.add(norm);
    }
  }
  if (eligible.length === 0) return [];

  // City centroids from the canonical location registry (one source of truth).
  // Failure here is non-fatal — the grid fallback is at least as coarse.
  const centroidByNorm = new Map<string, { lat: number; lng: number }>();
  if (cityNames.size > 0) {
    const { data: cents } = await db
      .from("canonical_locations")
      .select("normalized_name, lat, lng")
      .in("normalized_name", Array.from(cityNames))
      .in("kind", ["city", "town", "district", "neighborhood"])
      .not("lat", "is", null)
      .not("lng", "is", null);
    for (const c of (cents ?? []) as any[]) {
      if (!centroidByNorm.has(c.normalized_name as string)) {
        centroidByNorm.set(c.normalized_name as string, { lat: c.lat as number, lng: c.lng as number });
      }
    }
  }

  // Identity (handle / displayName / avatarUrl / verified) and the two privacy
  // rules that govern it — the universal display-name gate and the avatar
  // opt-out — belong to the Passport, not here. This file keeps what is its own:
  // eligibility, blocking, freshness and position coarsening.
  const presence = await buildMapPresenceProjections(db, eligible.map((e) => e.prof as any));

  const rows: MapTravelerPayload[] = eligible.flatMap(({ loc, prof, vis, freshness }) => {
    const id = loc.user_id;
    const ident = presence.get(id);
    // A profile the Passport could not name does not exist; dropping the pin is
    // correct and is why this is a flatMap. Substituting a default here would
    // put an anonymous pin on the map for a row that is not a person.
    if (!ident) return [];
    let pos: { lat: number; lng: number; precision: MapPrecision } | null = null;
    if (vis === "city_only" && loc.city) {
      const norm = normalizeLocationName(String(loc.city));
      const cent = norm ? centroidByNorm.get(norm) : undefined;
      if (cent) pos = { lat: cent.lat, lng: cent.lng, precision: "city" };
    }
    if (!pos) pos = coarsenPosition(id, loc.lat as number, loc.lng as number, vis);
    return [{
      id: ident.id,
      handle: ident.handle,
      displayName: ident.displayName,
      avatarUrl: ident.avatarUrl,
      verified: ident.verified,
      // NOT identity — `open_to_meet` is a map-eligibility signal this file owns
      // and the Passport projection deliberately does not carry.
      openToMeet: prof.open_to_meet === true,
      city: (loc.city as string | null) ?? null,
      country: (loc.country as string | null) ?? null,
      freshness,
      precision: pos.precision,
      lat: pos.lat,
      lng: pos.lng,
    }];
  });

  // Live users first, then stable name order — the cap keeps the most relevant.
  rows.sort((a, b) =>
    a.freshness === b.freshness
      ? a.displayName.localeCompare(b.displayName)
      : a.freshness === "live" ? -1 : 1,
  );
  return rows;
}

// ── Public API ────────────────────────────────────────────────────────────────

export async function listMapTravelers(
  db: SupabaseClient,
  opts: {
    viewerId: string;
    lat: number;
    lng: number;
    radiusKm: number;
    /** null = block state unknown → the layer is REFUSED, not empty. */
    blockedSet: Set<string> | null;
  },
): Promise<MapTravelerPayload[] | null> {
  // Without the block set this function cannot honour blocking, so it cannot
  // answer at all. It previously returned [], which a caller could not tell
  // from "nobody is here".
  if (opts.blockedSet === null) return null;

  const key = cacheKey(opts.lat, opts.lng, opts.radiusKm);
  const hit = candCache.get(key);
  const usable = hit && Date.now() - hit.at < CAND_TTL_MS ? await stillShown(db, hit.rows) : false; if (usable === null) return null; // another process may have saved a change, so clearing this cache is not enough
  let rows: MapTravelerPayload[];
  if (hit && usable) {
    rows = hit.rows;
  } else {
    const loaded = await loadCandidates(db, opts.lat, opts.lng, opts.radiusKm);
    // A failed read is NOT cached. Caching it would turn one transient database
    // error into CAND_TTL_MS of "nobody is anywhere near you" for every viewer
    // sharing the viewport key.
    if (loaded === null) return null;
    rows = loaded;
    candCache.set(key, { at: Date.now(), rows });
    if (candCache.size > 80) {
      const oldest = [...candCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) candCache.delete(oldest[0]);
    }
  }

  const blocked = opts.blockedSet;
  return rows
    .filter((r) => r.id !== opts.viewerId && !blocked.has(r.id))
    .slice(0, MAX_RESULTS);
}

/**
 * Of these people, those who let others see them nearby, with the precision
 * they allow. Null when that could not be read: then nobody may be shown.
 */
export async function readWhoIsShown(db: SupabaseClient, ids: string[]): Promise<Map<string, string> | null> {
  const chosen = readManyCompassChoices(db, ids);
  const { data, error } = await withPrivateCopy(db, ids, db.from("location_preferences")
    .select("user_id, location_mode, sharing_paused, discovery_visibility")
    .in("user_id", ids), chosen);
  const choices = await chosen;
  if (error || !choices) return null;
  const prefs = new Map<string, LocationPrefsRow>((data ?? []).map((p: any) => [p.user_id as string, p as LocationPrefsRow]));
  const shown = new Map<string, string>(), inActivity = await activityOf(db, prefs.values());
  for (const id of ids) {
    const vis = choices.get(id)?.visibility.show_in_nearby ? effectiveDiscoveryVisibility(prefs.get(id), { activityNow: inActivity.has(id) }) : null;
    if (vis) shown.set(id, vis);
  }
  return shown;
}

/** Whether a cached list still says no more about anybody than they allow now. Null: unread. */
async function stillShown(db: SupabaseClient, rows: MapTravelerPayload[]): Promise<boolean | null> {
  if (rows.length === 0) return true;
  const ids = rows.map((r) => r.id);
  // The same people as in loadCandidates: whoever left it by any of these ways is off the kept list as well.
  const [shown, accounts, closed, noDiscovery, noSharing] = await Promise.all([
    readWhoIsShown(db, ids), askOwners(db, null, ids, undefined, "map travelers"),
    db.from("profiles").select("id").in("id", ids).eq("is_private", true),
    db.from("profile_privacy_settings").select("user_id").in("user_id", ids).eq("allow_profile_discovery", false),
    db.from("user_privacy_settings").select("user_id, age_restriction_enabled, allow_location_sharing").in("user_id", ids),
  ]);
  if (!shown || accounts.unreadable || closed.error || noDiscovery.error || noSharing.error) return null;
  const off = new Set<string>([
    ...(closed.data ?? []).map((r: any) => r.id), ...(noDiscovery.data ?? []).map((r: any) => r.user_id),
    ...(noSharing.data ?? []).filter((r: any) => r.age_restriction_enabled === true || r.allow_location_sharing === false).map((r: any) => r.user_id),
  ]);
  return rows.every((r) => accounts.isOpen(r.id) && !off.has(r.id) && shown.has(r.id) && (r.precision === "city" || shown.get(r.id) !== "city_only"));
}

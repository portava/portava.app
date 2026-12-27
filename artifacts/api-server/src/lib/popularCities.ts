/**
 * popularCities — ranks cities by REAL traveler activity on the platform:
 * trips created, posts tagged, events hosted, profiles currently there, and
 * discovery-place saves. Falls back to seed cities when activity is sparse
 * (fresh installs, new regions) so the picker is never empty.
 *
 * Results resolve through the canonical location registry so every popular
 * city carries a canonicalId and normalized fields.
 *
 * PUBLIC, without sign-in. Activity supplies names and a rounded point; it never
 * supplies the centre the registry stores (lib/canonicalLocations, storablePosition).
 * A town is named only when enough people let everybody see that they have to do
 * with it (`aggregateActivity`). Below that the list is the seed cities.
 */
import type { SupabaseClient } from "@supabase/supabase-js"; import { withPlaceWords } from "./postPlaceWordRead.js"; import { postTownWithheld } from "./postSchemas.js";
import {
  normalizeLocationName,
  resolveCanonicalLocation,
  haversineKm,
} from "./canonicalLocations";
import { roundToTownPrecision } from "./phonePosition";
import { logger as rootLogger } from "./logger";
import { ACCOUNT_STATE_GATE_SELECT, pickRestriction } from "./accountStateGate.js";
import { readByIds } from "./idParts.js";
import { PRIVACY_THRESHOLD_V1 } from "./intelContracts.js";
import { meetsKAnonymity } from "./kAnonymity.js";
import { registerCityCoordinates, cityTimezone } from "../compass/CompassGraphEngine.js";

const logger = rootLogger.child({ lib: "popularCities" });

// ── Seed fallback (used only to top-up sparse activity data) ─────────────────

interface SeedCity {
  name: string; country: string; countryCode: string; lat: number; lng: number;
}

export const SEED_CITIES: SeedCity[] = [
  { name: "Cebu City", country: "Philippines", countryCode: "PH", lat: 10.316, lng: 123.891 },
  { name: "Manila", country: "Philippines", countryCode: "PH", lat: 14.599, lng: 120.984 },
  { name: "Davao City", country: "Philippines", countryCode: "PH", lat: 7.207, lng: 125.395 },
  { name: "Bangkok", country: "Thailand", countryCode: "TH", lat: 13.756, lng: 100.502 },
  { name: "Bali", country: "Indonesia", countryCode: "ID", lat: -8.409, lng: 115.188 },
  { name: "Tokyo", country: "Japan", countryCode: "JP", lat: 35.689, lng: 139.691 },
  { name: "Paris", country: "France", countryCode: "FR", lat: 48.856, lng: 2.351 },
  { name: "Barcelona", country: "Spain", countryCode: "ES", lat: 41.385, lng: 2.173 },
  { name: "New York", country: "USA", countryCode: "US", lat: 40.712, lng: -74.006 },
  { name: "London", country: "UK", countryCode: "GB", lat: 51.507, lng: -0.127 },
  { name: "Singapore", country: "Singapore", countryCode: "SG", lat: 1.352, lng: 103.819 },
  { name: "Istanbul", country: "Turkey", countryCode: "TR", lat: 41.013, lng: 28.979 },
  { name: "Dubai", country: "UAE", countryCode: "AE", lat: 25.204, lng: 55.27 },
  { name: "Ho Chi Minh City", country: "Vietnam", countryCode: "VN", lat: 10.776, lng: 106.701 },
  { name: "Lisbon", country: "Portugal", countryCode: "PT", lat: 38.716, lng: -9.139 },
  { name: "Mexico City", country: "Mexico", countryCode: "MX", lat: 19.432, lng: -99.133 },
];

// ── Activity aggregation ──────────────────────────────────────────────────────

interface CityScore {
  name: string;          // best display variant seen
  country: string | null;
  score: number;
  lat: number | null;
  lng: number | null;
}

const ACTIVITY_WINDOW_DAYS = 90;
const ROW_LIMIT = 2000;

/** Letters that normalizeLocationName drops: without this, all towns written in them were one town without a name. */
const OTHER_ALPHABET = /[^\p{Script=Latin}\P{L}]/u;

/** As it is shown to everybody: the normal letters (a wide "Ｏｓａｋａ" is "Osaka"), without signs that somebody put around the name. */
const shownName = (name: string): string => name.normalize("NFKC").replace(/\s+/g, " ").replace(/^[^\p{L}\p{N}'’‘]+|[^\p{L}\p{M}\p{N}).]+$/gu, "");

function nameKey(name: string): string {
  const plain = shownName(name); return OTHER_ALPHABET.test(plain) ? plain.toLowerCase() : normalizeLocationName(plain); // "" for a name of signs only
}

/** key = normalized name | normalized country (country may be empty) */
function cityKey(city: string, country: string | null | undefined): string {
  return `${nameKey(city)}|${country ? nameKey(country) : ""}`;
}

/** One sign of life in a town, and whose it is. */
interface Mention {
  city: string | null | undefined;
  country?: string | null;
  weight: number;
  /** Whose trip, post, event or town it is. Null for a place of the catalogue. */
  person: string | null;
  /** The person's own switch that keeps this town from others. */
  hiddenBy?: "show_current_city" | "show_home_country";
  /** How many people saved the place of the catalogue. */
  savers?: number;
  lat?: number | null;
  lng?: number | null;
}

/** What one person lets everybody see. */
type Choices = Record<"show_current_city" | "show_home_country", boolean>;

/**
 * Those of these people who let everybody see their profile, and what they hide on
 * it. The rules are those of the public profile (routes/follows.ts) and of the
 * Passport, where the home town goes with the home country. Nobody whose account is
 * closed or restricted is in the answer. When either read fails nobody is.
 */
async function readOpenPeople(db: SupabaseClient, ids: ReadonlySet<string>): Promise<Map<string, Choices>> {
  const open = new Map<string, Choices>();
  if (ids.size === 0) return open;
  const [profiles, settings] = await Promise.all([
    readByIds(ids, (part) => db.from("profiles").select(`id, is_private, passport_visibility, ${ACCOUNT_STATE_GATE_SELECT}`).in("id", part)),
    readByIds(ids, (part) => db.from("profile_privacy_settings").select("user_id, profile_visibility, show_current_city, show_home_country").in("user_id", part)),
  ]);
  if (profiles.error || !Array.isArray(profiles.data) || settings.error || !Array.isArray(settings.data)) {
    logger.error({ err: profiles.error ?? settings.error }, "popular cities: the people's privacy choices could not be read — nobody is counted");
    return open;
  }
  const chosen = new Map(settings.data.map((row) => [row.user_id as string, row]));
  const now = Date.now();
  for (const p of profiles.data) {
    const choice = chosen.get(p.id);
    if (p.is_private === true || (p.passport_visibility ?? "public") !== "public" || (choice?.profile_visibility ?? "public") !== "public") continue;
    if ((p.account_status ?? "active") !== "active") continue;
    if (!Array.isArray(p.user_account_states) || pickRestriction(p.user_account_states, now).kind !== "none") continue;
    open.set(p.id, { show_current_city: choice?.show_current_city !== false, show_home_country: choice?.show_home_country !== false });
  }
  return open;
}

/**
 * Are these enough people for a list that everybody can read? The smallest group is
 * the one of the other aggregates. Somebody who saved a place can also be one of the
 * people, and one person can save two places, so the numbers are never added up.
 */
function enoughPeople(mentions: readonly Mention[]): boolean {
  const people = new Set(mentions.map((m) => m.person).filter(Boolean));
  const savers = Math.max(0, ...mentions.map((m) => m.savers ?? 0));
  return meetsKAnonymity(Math.max(people.size, savers), PRIVACY_THRESHOLD_V1.minUniqueActors);
}

function byTown(mentions: readonly Mention[]): Map<string, Mention[]> {
  const towns = new Map<string, Mention[]>();
  for (const m of mentions) {
    if (typeof m.city !== "string" || !nameKey(m.city)) continue; // names without a key are not one town: each is one person's words
    const key = cityKey(m.city, m.country);
    const town = towns.get(key);
    if (town) town.push(m); else towns.set(key, [m]);
  }
  return towns;
}

function scoreOf(mentions: readonly Mention[]): CityScore {
  const town: CityScore = { name: "", country: null, score: 0, lat: null, lng: null };
  for (const m of mentions) {
    const name = shownName(m.city!);
    town.score += m.weight;
    // Prefer the longer variant as display ("Cebu City" over "Cebu")
    if (name.length > town.name.length) town.name = name;
    town.country ??= m.country && nameKey(m.country) ? shownName(m.country) : null;
    const at = townPoint(m);
    if (town.lat == null && at) { town.lat = at.lat; town.lng = at.lng; }
  }
  return town;
}

/**
 * The point is somebody's trip destination or event, and GET /locations/popular is
 * public. It only says where the CITY is, for which about 1 km is plenty. (The town
 * list does not store it at all.)
 */
function townPoint(m: Mention): { lat: number; lng: number } | null {
  return m.lat != null && m.lng != null ? { lat: roundToTownPrecision(m.lat), lng: roundToTownPrecision(m.lng) } : null;
}

async function aggregateActivity(db: SupabaseClient): Promise<CityScore[]> {
  const since = new Date(Date.now() - ACTIVITY_WINDOW_DAYS * 24 * 3600 * 1000).toISOString();

  // This list needs no account, so only what everybody may open counts: no closed trip, no draft, no post that is
  // not out or is taken down, and no town that its trip or post does not show.
  const [posts, trips, events, profiles, discovery] = await Promise.allSettled([
    db.from("posts")
      .select("id, author_id, location_city, location_country, like_count, comment_count")
      .not("location_city", "is", null).neq("location_privacy_mode", "hidden")
      .eq("visibility", "public").eq("status", "active").eq("post_status", "published").is("deleted_at", null)
      .gte("created_at", since)
      .limit(ROW_LIMIT),
    db.from("trips")
      .select("owner_id, destination_city, destination_country, destination_lat, destination_lng")
      .not("destination_city", "is", null).eq("visibility", "public").not("show_destination_city", "is", false)
      .gte("created_at", since)
      .limit(ROW_LIMIT),
    db.from("events")
      .select("host_id, city, location_lat, location_lng")
      .not("city", "is", null).eq("visibility", "public").not("state", "in", '("draft","cancelled","archived")')
      .gte("created_at", since)
      .limit(ROW_LIMIT),
    db.from("profiles")
      .select("id, current_city, home_city, home_country")
      .eq("is_private", false).or("current_city.not.is.null,home_city.not.is.null")
      .limit(ROW_LIMIT),
    db.from("discovery_places")
      .select("city, lat, lng, saved_count")
      .not("city", "is", null).eq("status", "active")
      .gt("saved_count", 0)
      .limit(ROW_LIMIT),
  ]);

  const mentions: Mention[] = [];
  if (posts.status === "fulfilled" && !posts.value.error) {
    for (const r of await withPlaceWords<any>(db, (posts.value.data ?? []) as any[], null)) {
      const engagement = Math.min(2, 0.05 * ((r.like_count ?? 0) + (r.comment_count ?? 0)));
      if (!postTownWithheld(r)) mentions.push({ person: r.author_id, city: r.location_city, country: r.location_country, weight: 1 + engagement });
    }
  }
  if (trips.status === "fulfilled" && !trips.value.error) {
    for (const r of (trips.value.data ?? []) as any[]) {
      mentions.push({ person: r.owner_id, city: r.destination_city, country: r.destination_country, weight: 3, lat: r.destination_lat, lng: r.destination_lng });
    }
  }
  if (events.status === "fulfilled" && !events.value.error) {
    for (const r of (events.value.data ?? []) as any[]) {
      mentions.push({ person: r.host_id, city: r.city, weight: 2, lat: r.location_lat, lng: r.location_lng });
    }
  }
  if (profiles.status === "fulfilled" && !profiles.value.error) {
    for (const r of (profiles.value.data ?? []) as any[]) {
      mentions.push({ person: r.id, city: r.current_city, weight: 1, hiddenBy: "show_current_city" });
      mentions.push({ person: r.id, city: r.home_city, country: r.home_country, weight: 0.5, hiddenBy: "show_home_country" });
    }
  }
  if (discovery.status === "fulfilled" && !discovery.value.error) {
    for (const r of (discovery.value.data ?? []) as any[]) {
      const savers = r.saved_count ?? 0;
      mentions.push({ person: null, savers, city: r.city, weight: 0.5 + Math.min(3, savers * 0.2), lat: r.lat, lng: r.lng });
    }
  }

  // Teach the timezone resolver as coords flow through — brand-new cities
  // get a real coordinate-derived timezone instead of skewing rhythms to UTC.
  for (const m of mentions) {
    const at = townPoint(m);
    if (at && typeof m.city === "string" && m.city.trim()) registerCityCoordinates(m.city, at.lat, at.lng);
  }

  // Ask about people only where there could be enough of them, and count again without those who hide it.
  const candidates = [...byTown(mentions).values()].filter(enoughPeople).flat();
  const open = await readOpenPeople(db, new Set(candidates.map((m) => m.person).filter((id): id is string => !!id)));
  const told = candidates.filter((m) => {
    if (m.savers !== undefined) return true;
    const choices = m.person ? open.get(m.person) : undefined;
    return choices !== undefined && (m.hiddenBy === undefined || choices[m.hiddenBy]);
  });
  return [...byTown(told).values()].filter(enoughPeople).map(scoreOf);
}

// ── Public API ────────────────────────────────────────────────────────────────

export interface PopularCityPlace {
  id: string;
  canonicalId: string | null;
  type: "city";
  name: string;
  displayName: string;
  country: string | null;
  countryCode: string | null;
  region: string | null;
  city: string;
  district: null;
  lat: number | null;
  lng: number | null;
  /** IANA timezone when resolvable (static map, learned cache, or coords). */
  timezone: string | null;
  source: "canonical";
  /** Relative activity score — clients may show ranking hints. */
  activityScore: number;
}

const CACHE_TTL_MS = 15 * 60 * 1000;
const cache = new Map<string, { places: PopularCityPlace[]; ts: number }>();
const inFlight = new Map<string, Promise<PopularCityPlace[]>>();

function cacheKeyFor(lat: number | undefined, lng: number | undefined, limit: number): string {
  // 1-decimal bucket (~11 km) — nearby users share the ranking
  const l = lat != null && lng != null ? `${lat.toFixed(1)},${lng.toFixed(1)}` : "global";
  return `${l}:${limit}`;
}

export async function getPopularCities(
  db: SupabaseClient | null,
  opts: { lat?: number; lng?: number; limit?: number } = {},
): Promise<PopularCityPlace[]> {
  const limit = Math.min(Math.max(opts.limit ?? 12, 1), 20);
  const key = cacheKeyFor(opts.lat, opts.lng, limit);

  const hit = cache.get(key);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) return hit.places;

  const existing = inFlight.get(key);
  if (existing) return existing;

  const promise = computePopular(db, opts.lat, opts.lng, limit)
    .then((places) => {
      cache.set(key, { places, ts: Date.now() });
      return places;
    })
    .catch((err) => {
      logger.warn({ err }, "popular cities failed — serving seeds");
      return seedPlaces(limit, opts.lat, opts.lng);
    })
    .finally(() => inFlight.delete(key));

  inFlight.set(key, promise);
  return promise;
}

function seedPlaces(limit: number, lat?: number, lng?: number): PopularCityPlace[] {
  const seeds = SEED_CITIES.map((s) => toPlace(s.name, s.country, s.countryCode, s.lat, s.lng, null, 0));
  return sortByProximity(seeds, lat, lng).slice(0, limit);
}

function toPlace(
  name: string, country: string | null, countryCode: string | null,
  lat: number | null, lng: number | null, canonicalId: string | null, score: number,
): PopularCityPlace {
  return {
    id: canonicalId ? `canonical-${canonicalId}` : `popular-${nameKey(name).replace(/\s+/g, "-")}`,
    canonicalId,
    type: "city",
    name,
    displayName: country ? `${name}, ${country}` : name,
    country,
    countryCode,
    region: null,
    city: name,
    district: null,
    lat, lng,
    timezone: cityTimezone(name, { lat, lng }),
    source: "canonical",
    activityScore: Math.round(score * 10) / 10,
  };
}

function sortByProximity<T extends { lat: number | null; lng: number | null }>(
  places: T[], lat?: number, lng?: number,
): T[] {
  if (lat == null || lng == null) return places;
  return [...places].sort((a, b) => {
    const da = a.lat != null && a.lng != null ? haversineKm(lat, lng, a.lat, a.lng) : Infinity;
    const dbb = b.lat != null && b.lng != null ? haversineKm(lat, lng, b.lat, b.lng) : Infinity;
    return da - dbb;
  });
}

async function computePopular(
  db: SupabaseClient | null,
  lat: number | undefined,
  lng: number | undefined,
  limit: number,
): Promise<PopularCityPlace[]> {
  if (!db) return seedPlaces(limit, lat, lng);

  const activity = await aggregateActivity(db);

  // Score + optional proximity boost, then take a generous top slice.
  // Guard against junk city strings from free-text profile fields ("san",
  // "idk", one-letter typos): require a plausible name or a strong signal.
  const scored = activity
    .filter((c) => normalizeLocationName(c.name).length >= 4 || c.score >= 5)
    .map((c) => {
      let s = c.score;
      if (lat != null && lng != null && c.lat != null && c.lng != null) {
        const d = haversineKm(lat, lng, c.lat, c.lng);
        s *= 1 + 0.6 * Math.max(0, 1 - d / 400); // boost within ~400 km
      }
      return { ...c, score: s };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit * 2);

  // Resolve through the canonical registry.
  // Variants of one location ("New York" / "New York, USA") share a canonical
  // id — collapse them, keeping the most complete entry and summing scores.
  const resolved: PopularCityPlace[] = [];
  const byCanonical = new Map<string, PopularCityPlace>();
  for (const c of scored) {
    if (resolved.length >= limit) break;
    const res = await resolveCanonicalLocation(db, {
      id: `activity-${normalizeLocationName(c.name)}`,
      type: "city",
      name: c.name,
      displayName: c.country ? `${c.name}, ${c.country}` : c.name,
      city: c.name,
      country: c.country,
      lat: c.lat,
      lng: c.lng,
    });
    const merged = res.canonical;
    const entry = toPlace(
      merged.name ?? c.name,
      merged.country ?? c.country,
      merged.countryCode ?? null,
      merged.lat ?? c.lat,
      merged.lng ?? c.lng,
      res.canonicalId,
      c.score,
    );
    if (res.canonicalId && byCanonical.has(res.canonicalId)) {
      const prev = byCanonical.get(res.canonicalId)!;
      prev.activityScore = Math.round((prev.activityScore + entry.activityScore) * 10) / 10;
      if (!prev.country && entry.country) {
        // Later variant carries richer data — adopt its display fields.
        prev.name = entry.name;
        prev.displayName = entry.displayName;
        prev.country = entry.country;
        prev.countryCode = entry.countryCode;
        if (prev.lat == null) { prev.lat = entry.lat; prev.lng = entry.lng; }
      }
      continue;
    }
    if (res.canonicalId) byCanonical.set(res.canonicalId, entry);
    resolved.push(entry);
  }

  // Top-up with seeds the activity data didn't already produce.
  if (resolved.length < limit) {
    const have = new Set(resolved.map((p) => cityKey(p.name, p.country)));
    for (const s of SEED_CITIES) {
      if (resolved.length >= limit) break;
      if (have.has(cityKey(s.name, s.country))) continue;
      const res = await resolveCanonicalLocation(db, {
        id: `seed-${normalizeLocationName(s.name)}`,
        type: "city",
        name: s.name,
        displayName: `${s.name}, ${s.country}`,
        city: s.name,
        country: s.country,
        countryCode: s.countryCode,
        lat: s.lat,
        lng: s.lng,
      }, { curatedPosition: true });
      // Same canonical location already listed from activity ("Cebu" vs seed
      // "Cebu City") — enrich the existing entry instead of duplicating it.
      if (res.canonicalId && byCanonical.has(res.canonicalId)) {
        const prev = byCanonical.get(res.canonicalId)!;
        if (!prev.country) {
          prev.name = s.name;
          prev.displayName = `${s.name}, ${s.country}`;
          prev.country = s.country;
          prev.countryCode = s.countryCode;
          if (prev.lat == null) { prev.lat = s.lat; prev.lng = s.lng; }
        }
        have.add(cityKey(s.name, s.country));
        continue;
      }
      const entry = toPlace(s.name, s.country, s.countryCode, s.lat, s.lng, res.canonicalId, 0);
      if (res.canonicalId) byCanonical.set(res.canonicalId, entry);
      resolved.push(entry);
      have.add(cityKey(s.name, s.country));
    }
  }

  return sortByProximity(resolved, lat, lng).slice(0, limit);
}

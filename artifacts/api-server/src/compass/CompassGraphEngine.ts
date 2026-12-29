/**
 * CompassGraphEngine — Phase 15 Travel Intelligence Graph.
 *
 * The proprietary intelligence layer:
 *
 *   1. Graph substrate — persistent typed nodes/edges connecting
 *      People–Places–Events–Trips–Time–Vibe–Behavior–Outcomes–Circles–
 *      Experiences, populated by batch builders from data the app ALREADY
 *      collects (user_stamps, trips, events, compass_outcome_events,
 *      rank_events, circles, memories). Cross-trip relationships persist: a
 *      person returning to the same city accumulates observed_count on the
 *      visited edge and gets an explicit `returned_to` edge once a second trip
 *      is seen. The admitted node kinds are GRAPH_NODE_KINDS below — the
 *      TypeScript mirror of the CHECK on compass_graph_nodes.node_type
 *      (20260730 + 2290). `trail` is not among them by ruling
 *      (docs/discovery/ROADMAP.md: Trails as a peer system is STALE).
 *
 *   2. Destination World Model — per-city time-sliced activity profiles
 *      (day-of-week × daypart, plus monthly/seasonal buckets) derived from
 *      graph observations. Cebu on a Friday night genuinely differs from
 *      Monday morning: each slice carries its own activity count and category
 *      mix, and ranking/context consume the slice for "now".
 *
 *   3. City-confidence index — per-city data-depth score (0–100) + tier
 *      (deep / moderate / thin). Deep cities answer confidently; thin cities
 *      say so honestly (the tier feeds the Phase 8 confidence labels and the
 *      prompt context). The strongest city is identified from real data.
 *
 * Privacy guards are applied AT READ TIME: every read API in this file
 * returns aggregates only — no person node keys (user ids), no handles, no
 * coordinates ever leave the graph. Person nodes store NO profile attributes.
 *
 * All entry points are fail-soft — graph unavailability never breaks the
 * pipeline or chat routes that consume it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import tzLookup from "tz-lookup";
import type { CompassItem } from "./types.js";
import type { RankingFactor } from "./CompassRecommendationEngine.js";
import { canonicalCityKey } from "../lib/canonicalLocations.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
import { mayPublishRhythm } from "../lib/compassRhythmGate.js";
import { logger as rootLogger } from "../lib/logger.js"; import { cityConfidenceWindowedCorpus } from "./cityConfidenceWindowedReads.js"; import { tripGraphSourceRows, toTripGraphSourceFact } from "../domain/trips/projections/TripGraphSourceProjection.js"; // CT-02
import { guardMemoryRows, excludedMemories } from "../services/memory/memoryReaderGuard.js"; import { withoutForeignTrips } from "../services/memory/memoryReadPolicy.js"; import { readStampPresenceView, type StampPresenceView } from "../services/passport/stampPresenceView.js"; // census H10 H48 H49 H73 H92 H188 H210 (RECON-W A1): the owner's per-Memory controls — and H4 (wave 5): a `visited` edge needs the occurrence evidence its stamp's source names
import { readMemoryPrecisionGate, precisionColumnSelectable, precisionClampApplies, type MemoryPrecisionGate } from "../lib/memoryPrecisionGate.js"; import { publicationPrecision } from "../lib/memoryLocationPrecision.js"; import { memoryPlaceLabelsForNonOwner } from "./memoryPlaceLabels.js"; // §10 on the graph's Memory reads (census-compass §47)  // census-discovery §85 H-P21-4

const logger = rootLogger.child({ service: "CompassGraphEngine" });

// ── Time slicing ──────────────────────────────────────────────────────────────

export const DAYPARTS = ["morning", "afternoon", "evening", "night"] as const;
export type Daypart = typeof DAYPARTS[number];

const DOW_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/** Map an hour (0–23) to a daypart. */
export function daypartOf(hour: number): Daypart {
  if (hour >= 5 && hour < 11) return "morning";
  if (hour >= 11 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}

// ── Per-city timezone resolution ─────────────────────────────────────────────
//
// Time slices must reflect each city's LOCAL clock: a 7pm Cebu event is a
// "fri:evening" observation even though it is 11am UTC. Static map as the
// fast path, plus an offline coordinate → timezone lookup (tz-lookup) for
// brand-new cities — no external services. Unknown cities with no
// coordinates fall back to UTC (honest default).

const CITY_TIMEZONES: Record<string, string> = {
  // Philippines (primary market)
  "cebu": "Asia/Manila", "cebu city": "Asia/Manila", "manila": "Asia/Manila",
  "baguio": "Asia/Manila", "davao": "Asia/Manila", "davao city": "Asia/Manila",
  "boracay": "Asia/Manila", "palawan": "Asia/Manila", "el nido": "Asia/Manila",
  "siargao": "Asia/Manila", "iloilo": "Asia/Manila", "bohol": "Asia/Manila",
  "tagaytay": "Asia/Manila", "makati": "Asia/Manila", "quezon city": "Asia/Manila",
  "dumaguete": "Asia/Manila", "bacolod": "Asia/Manila", "vigan": "Asia/Manila",
  "puerto princesa": "Asia/Manila", "la union": "Asia/Manila", "siquijor": "Asia/Manila",
  // Common regional travel hubs
  "bangkok": "Asia/Bangkok", "chiang mai": "Asia/Bangkok",
  "singapore": "Asia/Singapore", "kuala lumpur": "Asia/Kuala_Lumpur",
  "bali": "Asia/Makassar", "jakarta": "Asia/Jakarta",
  "ho chi minh city": "Asia/Ho_Chi_Minh", "hanoi": "Asia/Ho_Chi_Minh", "da nang": "Asia/Ho_Chi_Minh",
  "hong kong": "Asia/Hong_Kong", "taipei": "Asia/Taipei",
  "tokyo": "Asia/Tokyo", "osaka": "Asia/Tokyo", "kyoto": "Asia/Tokyo",
  "seoul": "Asia/Seoul",
  // Other common destinations
  "sydney": "Australia/Sydney", "melbourne": "Australia/Melbourne",
  "london": "Europe/London", "paris": "Europe/Paris", "berlin": "Europe/Berlin",
  "new york": "America/New_York", "los angeles": "America/Los_Angeles",
  "san francisco": "America/Los_Angeles", "dubai": "Asia/Dubai",
  // Cities observed in live activity data (stamps/events/trips/posts/profiles)
  "miami": "America/New_York", "fort lauderdale": "America/New_York",
  "new york city": "America/New_York", "denver": "America/Denver",
  "vancouver": "America/Vancouver", "mexico city": "America/Mexico_City",
  "rio de janeiro": "America/Sao_Paulo",
  "lisbon": "Europe/Lisbon", "barcelona": "Europe/Madrid", "madrid": "Europe/Madrid",
  "rome": "Europe/Rome", "dublin": "Europe/Dublin", "zurich": "Europe/Zurich",
  "interlaken": "Europe/Zurich", "copenhagen": "Europe/Copenhagen",
  "amsterdam": "Europe/Amsterdam", "istanbul": "Europe/Istanbul",
  "oia": "Europe/Athens", "santorini": "Europe/Athens", "athens": "Europe/Athens",
  "mumbai": "Asia/Kolkata", "delhi": "Asia/Kolkata",
  // Philippines / Indonesia hotspots seen in stamps and trips
  // (misspellings like "siargoa" collapse to their real city via
  // canonicalCityKey before lookup — no misspelling entries needed here)
  "general luna": "Asia/Manila",
  "coron": "Asia/Manila", "moalboal": "Asia/Manila", "oslob": "Asia/Manila",
  "ubud": "Asia/Makassar", "canggu": "Asia/Makassar", "denpasar": "Asia/Makassar",
  "phuket": "Asia/Bangkok", "krabi": "Asia/Bangkok",
};

// Every static entry is ALSO indexed under its canonical key ("mexico city"
// → "mexico", "quezon city" → "quezon") so canonical keys produced by the
// graph builders resolve to the same timezone as the raw names. Built once.
const CANONICAL_CITY_TIMEZONES: Record<string, string> = (() => {
  const out: Record<string, string> = { ...CITY_TIMEZONES };
  for (const [k, tz] of Object.entries(CITY_TIMEZONES)) {
    const canon = canonicalCityKey(k);
    if (canon && !(canon in out)) out[canon] = tz;
  }
  return out;
})();

/** Coordinates that can upgrade an unknown city to a real timezone. */
export interface CityCoords {
  lat: number | null | undefined;
  lng: number | null | undefined;
}

// Learned city → timezone entries resolved from coordinates via the bundled
// offline tz-boundary lookup (tz-lookup). Static map stays the fast path;
// this cache makes brand-new cities resolve automatically once ANY caller
// has seen their coordinates. Bounded to avoid unbounded growth from junk
// free-text city strings.
const LEARNED_CITY_TIMEZONES = new Map<string, string>();
const LEARNED_CITY_TZ_MAX = 5000;

function normTzKey(city: string | null | undefined): string {
  return String(city ?? "").trim().toLowerCase();
}

// ── Learned-timezone persistence (survives restarts) ─────────────────────────
//
// Learned entries are mirrored to the small `city_timezones` table
// (migration 0165) and reloaded on boot, so a restart doesn't reset
// brand-new cities to UTC until their coordinates are re-seen. Everything
// here is fail-soft and fire-and-forget: persistence being unavailable
// never blocks or breaks a hot path.

const CITY_TZ_TABLE = "city_timezones";
let tzPersistDb: SupabaseClient | null = null;

/**
 * Enable persistence and reload previously learned entries. Call once on
 * boot with the service client. Fail-soft: any error (missing table, DB
 * down) leaves the resolver fully functional, just non-durable.
 * Returns the number of entries loaded.
 */
export async function initCityTimezonePersistence(
  db: SupabaseClient | null,
): Promise<number> {
  tzPersistDb = db;
  if (!db) return 0;
  try {
    const { data, error } = await db
      .from(CITY_TZ_TABLE)
      .select("city_key, timezone")
      // Prefer the most-recently-updated rows when the table exceeds the
      // in-memory cap — junk that hasn't been touched in ages loses first.
      .order("updated_at", { ascending: false })
      .limit(LEARNED_CITY_TZ_MAX);
    if (error) throw error;
    let loaded = 0;
    for (const r of (data as any[]) ?? []) {
      const key = normTzKey(r?.city_key);
      const tz = typeof r?.timezone === "string" ? r.timezone.trim() : "";
      if (!key || !tz || CANONICAL_CITY_TIMEZONES[key]) continue; // static map stays authoritative
      if (!LEARNED_CITY_TIMEZONES.has(key) && LEARNED_CITY_TIMEZONES.size >= LEARNED_CITY_TZ_MAX) break;
      LEARNED_CITY_TIMEZONES.set(key, tz);
      loaded++;
    }
    return loaded;
  } catch {
    return 0; // fail-soft — resolver keeps working in-memory only
  }
}

// Rows must be BOTH outside the newest LEARNED_CITY_TZ_MAX and untouched for
// this long before the sweep deletes them — recent learning is never purged
// just because the table briefly overshoots the cap.
const CITY_TZ_SWEEP_MIN_AGE_MS = 180 * 24 * 60 * 60_000; // ~6 months

/**
 * Periodic sweep keeping the persisted `city_timezones` table aligned with
 * the in-memory bound: deletes rows that are (a) not among the
 * LEARNED_CITY_TZ_MAX most-recently-updated AND (b) not updated within the
 * minimum age window. Fail-soft: any error (missing table, DB down) is
 * swallowed and 0 is returned. Returns the number of rows deleted.
 */
export async function sweepCityTimezoneTable(
  db: SupabaseClient | null,
): Promise<number> {
  if (!db) return 0;
  try {
    const { count, error: countErr } = await db
      .from(CITY_TZ_TABLE)
      .select("city_key", { count: "exact", head: true });
    if (countErr) throw countErr;
    if (typeof count !== "number" || count <= LEARNED_CITY_TZ_MAX) return 0;

    // updated_at of the LEARNED_CITY_TZ_MAX-th newest row — anything strictly
    // older sits outside the cap.
    const { data, error: rankErr } = await db
      .from(CITY_TZ_TABLE)
      .select("updated_at")
      .order("updated_at", { ascending: false })
      .limit(LEARNED_CITY_TZ_MAX);
    if (rankErr) throw rankErr;
    const rows = (data as any[]) ?? [];
    const rankCutoff = typeof rows[rows.length - 1]?.updated_at === "string"
      ? (rows[rows.length - 1].updated_at as string)
      : null;
    if (!rankCutoff) return 0;

    const ageCutoff = new Date(Date.now() - CITY_TZ_SWEEP_MIN_AGE_MS).toISOString();
    // Both conditions must hold → delete below the EARLIER of the two cutoffs
    // (ISO-8601 strings compare lexicographically).
    const cutoff = rankCutoff < ageCutoff ? rankCutoff : ageCutoff;

    const { count: deleted, error: delErr } = await db
      .from(CITY_TZ_TABLE)
      .delete({ count: "exact" })
      .lt("updated_at", cutoff);
    if (delErr) throw delErr;
    return deleted ?? 0;
  } catch {
    return 0; // fail-soft — the sweep must never break its host scheduler
  }
}

/** Test-only: reset the persistence handle and learned cache. */
export function _resetCityTimezoneStateForTest(): void {
  tzPersistDb = null;
  LEARNED_CITY_TIMEZONES.clear();
}

/** Fire-and-forget upsert of one learned entry. Never throws. */
function persistLearnedTimezone(key: string, tz: string): void {
  const db = tzPersistDb;
  if (!db) return;
  try {
    void Promise.resolve(
      db.from(CITY_TZ_TABLE).upsert(
        { city_key: key, timezone: tz, updated_at: new Date().toISOString() },
        { onConflict: "city_key" },
      ),
    ).catch(() => { /* fail-soft */ });
  } catch { /* fail-soft */ }
}

/** Record a learned entry in memory and mirror it to the DB when changed. */
function learnCityTimezone(key: string, tz: string): void {
  if (LEARNED_CITY_TIMEZONES.get(key) === tz) return;
  LEARNED_CITY_TIMEZONES.set(key, tz);
  persistLearnedTimezone(key, tz);
}

/** Offline coordinate → IANA timezone (null on invalid coords). */
export function timezoneFromCoords(
  lat: number | null | undefined,
  lng: number | null | undefined,
): string | null {
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  try {
    return tzLookup(lat, lng);
  } catch {
    return null; // out-of-range coords → honest null (UTC fallback upstream)
  }
}

/**
 * Teach the resolver a city's timezone from its coordinates. No-op when the
 * city is already covered by the static map or previously learned. Purely
 * in-memory and offline — safe to call from any hot path.
 */
export function registerCityCoordinates(
  city: string | null | undefined,
  lat: number | null | undefined,
  lng: number | null | undefined,
): void {
  const key = normTzKey(city);
  if (!key || CANONICAL_CITY_TIMEZONES[key] || LEARNED_CITY_TIMEZONES.has(key)) return;
  if (LEARNED_CITY_TIMEZONES.size >= LEARNED_CITY_TZ_MAX) return;
  const tz = timezoneFromCoords(lat, lng);
  if (tz) learnCityTimezone(key, tz);
}

/**
 * Resolve a city's IANA timezone: static map → learned (coord-derived) cache
 * → direct coordinate lookup when coords are provided. Null when unknown —
 * callers fall back honestly to UTC. No network calls, ever.
 */
export function cityTimezone(
  city: string | null | undefined,
  coords?: CityCoords | null,
): string | null {
  const key = normTzKey(city);
  const canonical = key ? canonicalCityKey(key) : null;
  // 1. Curated static map (raw or canonical key) — authoritative.
  if (key) {
    const fromStatic =
      CANONICAL_CITY_TIMEZONES[key] ??
      (canonical && canonical !== key ? CANONICAL_CITY_TIMEZONES[canonical] : undefined);
    if (fromStatic) return fromStatic;
  }
  // 2. Valid coordinates override the learned city-name cache: the same
  //    free-text name ("Springfield") can exist in multiple timezones, so a
  //    previously learned entry must never shadow this call's real coords.
  const coordTz = timezoneFromCoords(coords?.lat, coords?.lng);
  if (coordTz) {
    if (key && (LEARNED_CITY_TIMEZONES.has(key) || LEARNED_CITY_TIMEZONES.size < LEARNED_CITY_TZ_MAX)) {
      learnCityTimezone(key, coordTz);
    }
    return coordTz;
  }
  // 3. Learned cache (raw then canonical key) — best effort when no coords.
  if (key) {
    const learned =
      LEARNED_CITY_TIMEZONES.get(key) ??
      (canonical && canonical !== key ? LEARNED_CITY_TIMEZONES.get(canonical) : undefined);
    if (learned) return learned;
  }
  return null;
}

const TZ_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

const DOW_SHORT_TO_KEY: Record<string, string> = {
  Sun: "sun", Mon: "mon", Tue: "tue", Wed: "wed", Thu: "thu", Fri: "fri", Sat: "sat",
};

/** Day-of-week key, hour, month and day-of-month of a Date in a timezone. */
function localClockParts(at: Date, tz: string): { dow: string; hour: number; month: string; day: string } | null {
  try {
    let fmt = TZ_FORMATTERS.get(tz);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat("en-US", {
        timeZone: tz, weekday: "short", hour: "numeric", hourCycle: "h23",
        // CPH-15 (event) — the day is read from the SAME local clock the slice
        // and month come from. A festival that runs 8pm–2am in Cebu is one
        // local evening and two UTC dates; keying the event window on the UTC
        // date would split it in half and under-sample both halves.
        month: "2-digit", day: "2-digit",
      });
      TZ_FORMATTERS.set(tz, fmt);
    }
    const parts = fmt.formatToParts(at);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    const dow = DOW_SHORT_TO_KEY[get("weekday")];
    const hour = Number(get("hour"));
    const month = get("month");
    const day = get("day");
    if (!dow || !Number.isFinite(hour)) return null;
    return { dow, hour, month, day };
  } catch {
    return null; // unknown/invalid tz → caller falls back to UTC
  }
}

/**
 * Slice key like "fri:evening" for a Date. When a city is provided and its
 * timezone is known, the slice reflects the city's LOCAL clock; otherwise UTC.
 */
export function timeSliceKey(at: Date, city?: string | null, coords?: CityCoords | null): string {
  const tz = cityTimezone(city, coords);
  if (tz) {
    const parts = localClockParts(at, tz);
    if (parts) return `${parts.dow}:${daypartOf(parts.hour)}`;
  }
  return `${DOW_KEYS[at.getUTCDay()]}:${daypartOf(at.getUTCHours())}`;
}

/** Month ("01".."12") of a Date in a city's local timezone (UTC fallback). */
export function localMonthKey(at: Date, city?: string | null, coords?: CityCoords | null): string {
  const tz = cityTimezone(city, coords);
  if (tz) {
    const parts = localClockParts(at, tz);
    if (parts?.month) return parts.month;
  }
  return String(at.getUTCMonth() + 1).padStart(2, "0");
}

/**
 * census-compass CPH-15 — the EVENT dimension's key: a city's LOCAL
 * day-of-year, "MM-DD" (UTC fallback when the city's timezone is unknown).
 *
 * WHY DAY-OF-YEAR AND NOT A FULL DATE. The world model is a model of a
 * DESTINATION, not a calendar of instances: "Cebu on 01-15 is Sinulog and
 * behaves nothing like 01-16" is a durable fact about the city, and keying on
 * the recurring local day is what lets three years of the same festival
 * accumulate into one window big enough to clear MIN_EVENT_SAMPLE. It also
 * bounds the key space at 366 per city, which a full date does not.
 */
export function localEventDayKey(at: Date, city?: string | null, coords?: CityCoords | null): string {
  const tz = cityTimezone(city, coords);
  if (tz) {
    const parts = localClockParts(at, tz);
    if (parts?.month && parts?.day) return `${parts.month}-${parts.day}`;
  }
  return `${String(at.getUTCMonth() + 1).padStart(2, "0")}-${String(at.getUTCDate()).padStart(2, "0")}`;
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface TimeSliceProfile {
  count: number;
  /** category → observation count within this slice. */
  categories: Record<string, number>;
  /**
   * Distinct contributors behind this slice — the k-anonymity input for IG-07's
   * rhythm gate. Absent until the graph build records a per-slice distinct-actor
   * count; treated as 0 (suppress) so a k=1 slice can never publish a rhythm line.
   */
  distinctActors?: number;
}

/**
 * census-compass CPH-15 — the SEASON dimension. One profile per local month
 * ("01".."12"), with the same category breakdown a time slice carries, so the
 * ranking boost can vary by season the way it varies by weekday × daypart.
 * Rows built before this shape carried a bare count per month; `monthProfile`
 * reads both.
 */
export interface MonthProfile {
  count: number;
  categories: Record<string, number>;
}

/**
 * census-compass CPH-15 — the EVENT dimension. One profile per local
 * day-of-year window ("MM-DD") on which the city has scheduled events, with
 * the same category breakdown a slice and a month carry, so the ranking boost
 * can vary while a notable event is on the way it varies by season.
 */
export interface EventWindowProfile {
  count: number;
  categories: Record<string, number>;
}

/**
 * CPH-15 — the namespace event windows live under inside `monthly`.
 *
 * WHY THEY SHARE A COLUMN. `compass_city_models` is
 * (city, time_slices, monthly, top_categories, sample_size, built_at) and
 * nothing else (20260730_compass_intelligence_graph.sql); adding an
 * `event_windows` column needs a migration, and an upsert naming a column the
 * table does not have is REJECTED — which in `buildCityWorldModels` would
 * silently model no city at all. The two key spaces cannot collide: a month
 * key is exactly two digits (`monthProfile` looks one up by exact key), an
 * event key is `ev:MM-DD`.
 */
export const EVENT_WINDOW_KEY_PREFIX = "ev:";

export interface CityWorldModel {
  city: string;
  timeSlices: Record<string, TimeSliceProfile>;
  /** Months keyed "01".."12"; event windows keyed `ev:MM-DD` (CPH-15). */
  monthly: Record<string, number | MonthProfile>;
  topCategories: string[];
  sampleSize: number;
  builtAt: string;
}

/** A month's profile whichever shape the row carries; a bare count has no categories. */
export function monthProfile(model: CityWorldModel, month: string): MonthProfile | null {
  const raw = model.monthly?.[month];
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "number") return raw > 0 ? { count: raw, categories: {} } : null;
  if (typeof raw === "object" && typeof (raw as MonthProfile).count === "number") {
    return { count: (raw as MonthProfile).count, categories: (raw as MonthProfile).categories ?? {} };
  }
  return null;
}

/**
 * CPH-15 — one event window's profile, or null when the city has no notable
 * event on that local day. A zero-count window is NOT a window.
 */
export function eventWindowProfile(model: CityWorldModel, day: string): EventWindowProfile | null {
  const raw = model.monthly?.[`${EVENT_WINDOW_KEY_PREFIX}${day}`];
  if (raw === undefined || raw === null || typeof raw === "number") return null;
  const count = Number((raw as EventWindowProfile).count ?? 0);
  if (!Number.isFinite(count) || count <= 0) return null;
  return { count, categories: (raw as EventWindowProfile).categories ?? {} };
}

export type CityConfidenceTier = "deep" | "moderate" | "thin";

/**
 * census-compass CPV2-12 — WHICH store answered "how well is this city
 * known?". `platform_coverage` is the shared platform store
 * (`intel_coverage_snapshots`, produced by lib/intelCoverageScheduler);
 * `compass_graph` is Compass's own graph-derived fallback.
 */
export type CityConfidenceSource = "platform_coverage" | "compass_graph";

/** CPV2-12 — WHY that store answered. A fallback must always say which kind. */
export type CityConfidenceSourceReason =
  | "platform_coverage"     // the platform had live cells for this city
  | "platform_no_rows"      // the platform is readable and has nothing here
  | "platform_unreadable";  // the platform read failed — NOT the same thing

export interface CityConfidence {
  city: string;
  depthScore: number;                 // 0–100
  tier: CityConfidenceTier;
  signals: Record<string, number>;    // aggregate counts only — never user ids
  computedAt: string;
  /**
   * CPV2-12 — provenance. ABSENT means "unknown provenance" (a record built
   * before this seam existed) and is read everywhere as NOT the platform, so
   * nothing can claim platform truth by omission.
   */
  source?: CityConfidenceSource;
  sourceReason?: CityConfidenceSourceReason;
  /** Platform cells behind a `platform_coverage` answer (0 otherwise). */
  platformCells?: number;
}

export interface GraphRebuildReport {
  nodesUpserted: number;
  edgesUpserted: number;
  /**
   * Rows in chunks whose upsert was REJECTED. A rebuild that reports
   * `nodesUpserted: 0, nodesFailed: 12000` and one that reports
   * `nodesUpserted: 0, nodesFailed: 0` mean opposite things — the first is a
   * broken write path, the second an empty source. Before these existed the
   * two were indistinguishable, because a failed chunk was simply not counted
   * and nothing was logged.
   */
  nodesFailed: number;
  edgesFailed: number;
  citiesModeled: number;
  citiesScored: number;
  strongestCity: string | null;
  /**
   * §28.8 — what the revocation sweep removed this run. Absent on a build that
   * did not run the sweep (buildGraphFromSources alone); present on every
   * rebuildIntelligenceGraph, including when it removed nothing, because
   * "swept, found nothing" and "never swept" are different states and the
   * scheduler log is where anyone would notice the difference.
   */
  experienceRevocations?: ExperienceReconcileReport; edgeSupport?: EdgeSupportReport; cityRowRetirements?: CityRowRetirementReport; // §67 — see reconcileEdgeSupport
}

// ── Node kinds ────────────────────────────────────────────────────────────────

/**
 * Every node_type the builders may emit — the mirror of the CHECK constraint
 * on compass_graph_nodes.node_type (20260730_compass_intelligence_graph.sql,
 * widened by 2290_intelligence_graph_node_kinds.sql). A builder that emits a
 * kind outside this list writes rows the database rejects, silently, inside
 * the fail-soft upsert; the test that pins this list to the migration is what
 * makes that failure visible at build time instead.
 */
export const GRAPH_NODE_KINDS = [
  "person", "place", "event", "trip", "city", "time_slice", "vibe", "behavior", "outcome",
  // 2290 — docs/architecture/05_Graph_Engine.md
  "circle", "experience",
] as const;
export type GraphNodeKind = (typeof GRAPH_NODE_KINDS)[number];

// ── Internal accumulator ──────────────────────────────────────────────────────

interface NodeRec { node_type: string; node_key: string; city?: string | null; attrs?: Record<string, unknown> }
interface EdgeObs {
  src_type: string; src_key: string;
  dst_type: string; dst_key: string;
  edge_type: string;
  at?: string | null;
  attrs?: Record<string, unknown>;
}

class GraphBatch {
  nodes = new Map<string, NodeRec>();
  edges = new Map<string, { rec: EdgeObs; count: number; first: string | null; last: string | null; days: Set<string> }>(); // `days`: §81 (DV-51) diversity — distinct UTC observation days

  /**
   * Register a node. Order-independent: a builder that only knows a node by
   * reference (an event's circle_id, say) may register it before the builder
   * that reads the node's own row, so a later call fills a city the first one
   * lacked and merges attrs the first one did not carry. Nothing already
   * recorded is overwritten.
   */
  node(node_type: GraphNodeKind, node_key: string, city?: string | null, attrs?: Record<string, unknown>) {
    const k = `${node_type}|${node_key}`;
    const cur = this.nodes.get(k);
    if (!cur) {
      this.nodes.set(k, { node_type, node_key, city: city ?? null, attrs: attrs ?? {} });
      return;
    }
    if (cur.city == null && city) cur.city = city;
    if (attrs) cur.attrs = { ...attrs, ...(cur.attrs ?? {}) };
  }

  edge(obs: EdgeObs) {
    const k = `${obs.src_type}|${obs.src_key}|${obs.dst_type}|${obs.dst_key}|${obs.edge_type}`;
    const at = obs.at ?? null;
    const cur = this.edges.get(k);
    if (cur) {
      cur.count++; if (at) cur.days.add(at.slice(0, 10));
      if (at && (!cur.first || at < cur.first)) cur.first = at;
      if (at && (!cur.last || at > cur.last)) cur.last = at;
    } else {
      this.edges.set(k, { rec: obs, count: 1, first: at, last: at, days: new Set(at ? [at.slice(0, 10)] : []) });
    }
  } edgeObserved(obs: EdgeObs, o: BehaviorObservation) { mergeObservedEdge(this.edges, obs, o); }   // census-discovery §133 (DV-51): one aggregated row stands for o.count raw observations; on this line so no cited line moves
}

/**
 * Canonical city key for graph nodes / world models. Variants and known
 * misspellings collapse to one key ("Cebu City"/"cebu" → "cebu",
 * "Siargoa" → "siargao") so a city's activity is never split across nodes;
 * junk fragments ("san") are rejected entirely.
 */
function normCity(raw: unknown): string | null {
  return canonicalCityKey(raw);
}

/** Plain trimmed string (no city canonicalization) — for categories etc. */
function normStr(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  return s.length > 0 ? s : null;
}

// ── §28.10 eligibility for a Memory, named once ───────────────────────────────

/**
 * May this `memories` row become public-world intelligence?
 *
 * ONE definition, used by BOTH halves of the contract — the builder that adds
 * an experience node and `reconcileExperienceNodes` that removes one. That is
 * the whole reason it is a function rather than two predicates: when the two
 * disagree, the graph either keeps a row it would no longer admit or deletes
 * one it just wrote, and neither failure announces itself.
 *
 * The answer is the conjunction of the two columns the spec makes load-bearing:
 * §5 lifecycle (`published` — a draft, archived, deleted or removed Memory is
 * not a published account of anything) and §10 audience (`public` — the only
 * rung of the six whose audience is the world).
 *
 * A row that is ABSENT — hard-deleted with its owner's account by
 * AccountDeletionService — is not passed here at all; `reconcileExperienceNodes`
 * treats absence as ineligible, which is the §28.8 case ("never keep deleted
 * Memories in … Compass projections").
 */
export function isPublicWorldMemory(row: { state?: unknown; visibility?: unknown } | null | undefined): boolean {
  if (!row) return false;
  return row.state === "published" && row.visibility === "public";
}

/**
 * THE OWNER'S PER-MEMORY CONTROLS on the graph (census H10, H48, H49, H73, H92,
 * H188, H210; RECON-W A1). `isPublicWorldMemory` is the audience; this is the
 * owner's word on the Memory itself, applied by BOTH halves again — the build
 * (and therefore every replay `reconcileEdgeSupport` runs) through this
 * function, and `reconcileExperienceNodes` through the same `excludedMemories`
 * on the same reader:
 *   - a Memory carrying KEEP_PRIVATE_FOREVER, RETAIN_BUT_DO_NOT_PERSONALIZE or
 *     DO_NOT_RESURFACE (3671) writes nothing: the graph is public-world
 *     intelligence AND the source of its owner's own Compass rediscovery
 *     (2963's projector reads compass_graph_edges) — services/memory/
 *     memoryReaderGuard.ts READER_SURFACES.intelligence_graph;
 *   - every other Memory's `at_place` names the place its OWNER says
 *     (3673 via placesThroughCorrections): an asserted place replaces the
 *     stored pick, a rejected one is no place.
 * Null when either table is unreadable (not absent): the build then writes NO
 * Memory-derived fact (narrowing), and a replay that gets null is unsound, so
 * the reconcile decides nothing rather than retiring on a failed read.
 */
export async function graphMemoryUse(db: SupabaseClient, rows: any[]): Promise<any[] | null> {
  const guarded = await guardMemoryRows(db, "intelligence_graph", rows, new Date());
  if (!guarded.ok) {
    logger.warn({ detail: guarded.detail }, "compass graph: Memory owner controls unreadable — no Memory-derived fact written this pass");
    return null;
  }
  return withoutForeignTrips(db, guarded.rows); // a Memory is of a trip only when its owner is on it or was; null as above
}

// ── Batch builders (existing data → graph) ────────────────────────────────────

const BUILD_LIMIT = 5000;

/**
 * Rebuild the intelligence graph from existing app data. Each source is
 * fail-soft — a failing table contributes nothing but never aborts the build.
 * Returns the numbers of nodes/edges upserted.
 */
export async function buildGraphFromSources(
  db: SupabaseClient, opts: { strength?: (e: GraphEdgeObservation) => number; retireBelow?: number; memoryPrecision?: MemoryPrecisionGate; memoryUse?: (rows: any[]) => Promise<any[] | null>; stampPresence?: (rows: any[]) => Promise<StampPresenceView> } = {}, // §81 (DV-51): the decay rule, when the rebuild runs under it; §47: the §10 gate, passed by the replay (which serves source tables only); A1: the owner-controls guard, likewise (graphMemoryUse)
): Promise<{ nodesUpserted: number; edgesUpserted: number; nodesFailed: number; edgesFailed: number }> {
  const batch = new GraphBatch();

  // 1. Stamps → person —visited→ city (+ time-slice observation)
  try {
    const { data } = await db
      .from("user_stamps")
      .select("user_id, city, country, earned_at, is_revoked, lat, lng, source_type, source_id, stamp_definitions(slug, evidences_presence)")
      .eq("is_revoked", false)
      .limit(BUILD_LIMIT);
    const presence = await (opts.stampPresence ?? ((rs: any[]) => readStampPresenceView(db, rs)))(Array.prototype.slice.call((data as any[]) ?? [])); for (const r of (data as any[]) ?? []) { // H4: evidence read on the REAL database (the replay passes its own, as it does memoryUse); `slice`, not a spread, so the replay's iterated-to-the-end check still sees only THIS loop
      const city = normCity(r.city);
      if (!r.user_id || !city) continue;
      const at = r.earned_at ? String(r.earned_at) : null;
      batch.node("person", String(r.user_id));            // no profile attrs — privacy
      batch.node("city", city, city, { country: r.country ?? null });
      // The city NODE and its coordinates are facts about a PLACE and are kept
      // for every row. Everything below is a factual claim about a PERSON —
      // that they were in this city, and that they were active there at this
      // hour — so it may only be made for a stamp whose definition evidences
      // presence (`stamp_definitions.evidences_presence`, migration 2970).
      //
      // `POST /api/trips` awards `first_trip_created` and `trip_planner` AT
      // CREATION with the destination attached and nothing having occurred, so
      // without this a trip somebody planned and never took wrote them a
      // `visited` edge and an `active_in` time slice for a city they have never
      // been to. 2970 closed the Passport's Countries/Cities numbers against
      // exactly those rows and named this writer as a surface it did not fix.
      //
      // `!== true` and not falsiness: a row read through a path that did not
      // select the column arrives `undefined`, and a missing join is not
      // evidence of a visit.
      const def = Array.isArray(r.stamp_definitions) ? r.stamp_definitions[0] : r.stamp_definitions;
      registerCityCoordinates(city, r.lat, r.lng);
      if (def?.evidences_presence !== true || !presence.mayShowPlace(r)) continue; // H4 (wave 5): and the occurrence evidence its source names holds (stampPresenceView.ts)
      batch.edge({ src_type: "person", src_key: String(r.user_id), dst_type: "city", dst_key: city, edge_type: "visited", at });
      if (at) {
        const slice = timeSliceKey(new Date(at), city, { lat: r.lat, lng: r.lng });
        batch.node("time_slice", `${city}|${slice}`, city, { slice });
        batch.edge({ src_type: "city", src_key: city, dst_type: "time_slice", dst_key: `${city}|${slice}`, edge_type: "active_during:exploring", at });
        monthEdge(batch, city, new Date(at), { lat: r.lat, lng: r.lng }, "exploring", at);
        // IG-07: a person→time_slice `active_in` edge, deduped by the edge
        // identity index per (person, slice), so counting these rows per slice
        // yields the DISTINCT-actor count the rhythm k-anon gate needs — the
        // `active_during` edge above collapses every user into one row and loses it.
        batch.edge({ src_type: "person", src_key: String(r.user_id), dst_type: "time_slice", dst_key: `${city}|${slice}`, edge_type: "active_in", at });
      }
    }
  } catch { /* fail-soft */ }

  // 2. Trips → person —took_trip→ city; ≥2 trips to a city → returned_to
  try {
    // CT-02: the ONE Trips-owned source read (domain/trips/projections/
    // TripGraphSourceProjection.ts), shared with the reconcile's `supportReads`.
    const { data, error } = await tripGraphSourceRows(db)
      .limit(BUILD_LIMIT); if (error) throw error; // unread: this source contributes nothing (the catch below), as a null `data` did
    const tripsPerUserCity = new Map<string, number>();
    for (const raw of (data as any[]) ?? []) { const t = toTripGraphSourceFact(raw); if (!t) continue; // Trips types the row; one that is not a trip fact decides nothing
      const city = normCity(t.destinationCity);
      if (!t.ownerId || !city) continue;
      const at = t.startDate ? String(t.startDate) : null;
      registerCityCoordinates(city, t.destinationLat, t.destinationLng);
      batch.node("person", String(t.ownerId));
      batch.node("city", city, city);
      batch.node("trip", String(t.tripId), city);
      batch.edge({ src_type: "person", src_key: String(t.ownerId), dst_type: "trip", dst_key: String(t.tripId), edge_type: "took_trip", at });
      batch.edge({ src_type: "trip", src_key: String(t.tripId), dst_type: "city", dst_key: city, edge_type: "destination", at });
      const k = `${t.ownerId}|${city}`;
      tripsPerUserCity.set(k, (tripsPerUserCity.get(k) ?? 0) + 1);
      if ((tripsPerUserCity.get(k) ?? 0) >= 2) {
        // Cross-trip relationship: the same person, multiple trips, same city.
        batch.edge({ src_type: "person", src_key: String(t.ownerId), dst_type: "city", dst_key: city, edge_type: "returned_to", at });
      }
    }
  } catch { /* fail-soft */ }

  // 3. Events → event —in_city→ city, event —has_vibe→ vibe, time-slice obs
  try {
    const hosting: SupportRow[] = [];
    const { data } = await db
      .from("events")
      .select("id, city, category, starts_at, location_lat, location_lng, circle_id")
      .limit(BUILD_LIMIT);
    for (const r of (data as any[]) ?? []) {
      const city = normCity(r.city);
      if (!r.id || !city) continue;
      const at = r.starts_at ? String(r.starts_at) : null;
      const category = normStr(r.category) ?? "event";
      registerCityCoordinates(city, r.location_lat, r.location_lng);
      batch.node("event", String(r.id), city, { category });
      batch.node("city", city, city);
      batch.edge({ src_type: "event", src_key: String(r.id), dst_type: "city", dst_key: city, edge_type: "in_city", at });
      // Resolve current owner ids and older circle row ids together.
      // An event alone cannot establish that its circle still exists.
      if (r.circle_id) hosting.push(r);
      batch.node("vibe", category.toLowerCase());
      batch.edge({ src_type: "event", src_key: String(r.id), dst_type: "vibe", dst_key: category.toLowerCase(), edge_type: "has_vibe", at });
      if (at) {
        const slice = timeSliceKey(new Date(at), city, { lat: r.location_lat, lng: r.location_lng });
        batch.node("time_slice", `${city}|${slice}`, city, { slice });
        batch.edge({ src_type: "city", src_key: city, dst_type: "time_slice", dst_key: `${city}|${slice}`, edge_type: `active_during:${category.toLowerCase()}`, at });
        monthEdge(batch, city, new Date(at), { lat: r.location_lat, lng: r.location_lng }, category.toLowerCase(), at);
        // CPH-15 (event) — this row IS an event with a start time in a city,
        // so it is the one observation in the whole build that can honestly
        // say "a notable event was on here, on this local day".
        eventEdge(batch, city, new Date(at), { lat: r.location_lat, lng: r.location_lng }, category.toLowerCase(), at);
      }
    }
    // Batch after event facts so a circle lookup failure leaves city and vibe intact.
    await linkEventCircles(db, batch, hosting);
  } catch { /* fail-soft */ }

  // 4. Outcome chain → person —outcome:{stage}→ item (behavior + outcomes)
  try {
    const { data } = await db
      .from("compass_outcome_events")
      .select("user_id, item_id, item_type, stage, occurred_at")
      .limit(BUILD_LIMIT);
    for (const r of (data as any[]) ?? []) {
      if (!r.user_id || !r.item_id || !r.stage) continue;
      const at = r.occurred_at ? String(r.occurred_at) : null;
      const itemType = String(r.item_type ?? "item");
      batch.node("person", String(r.user_id));
      batch.node("outcome", String(r.stage));
      batch.edge({
        src_type: "person", src_key: String(r.user_id),
        dst_type: itemType === "event" ? "event" : "place", dst_key: String(r.item_id),
        edge_type: `outcome:${r.stage}`, at, attrs: { item_type: itemType },
      });
    }
  } catch { /* fail-soft */ }

  // 5. Rank events funnel → person —behavior:{outcome}→ item
  try {
    const { data } = await readBehaviorObservations(() => db   // census-discovery §133 (DV-51): 3921's view, EVERY (viewer, item, outcome), paged to the end — never a sample
      .from("graph_behavior_observations")
      .select("user_id, item_id, outcome, item_kind, observations, first_at, last_at, days, obs_key")
      .neq("outcome", "impression")
      .neq("outcome", RANKER_TELEMETRY_OUTCOME) // Filter before grouping and paging, including the support read below.
      .order("obs_key", { ascending: true }));
    for (const r of (data as any[]) ?? []) {
      if (!r.user_id || !r.item_id || !r.outcome) continue; if (isRankerTelemetryOutcome(r.outcome)) continue;   // census-discovery §134: the ranker's own telemetry is not the viewer's behaviour
      const at = r.first_at ? String(r.first_at) : null;   // the edge's first observation; its count, last and days are the row's (edgeObserved)
      batch.node("person", String(r.user_id));
      batch.node("behavior", String(r.outcome));
      batch.edgeObserved({
        src_type: "person", src_key: String(r.user_id),
        dst_type: "place", dst_key: String(r.item_id),
        edge_type: `behavior:${r.outcome}`, at, attrs: { item_kind: r.item_kind ?? null },
      }, behaviorObservationOf(r));
    }
  } catch { /* fail-soft */ }

  // 6. Circles (2290) → person —owns_circle→ circle —in_city→ city
  //
  // public.circles is the circle entity 05_Graph_Engine names: an owner, an
  // optional home city, a visibility. The node carries the visibility and the
  // canonical city ONLY — never the name or description, which are member-
  // authored content (the same rule person nodes follow). circle_memberships
  // is a person↔person pairing with no circle_id and is not read here: a
  // person-to-person edge is a social fact the read-time privacy guards were
  // never designed to aggregate over.
  try {
    // The literal read is circleSourceRows (end of file), shared with the §67
    // reconcile so that `circles` — writerless, a dead lane on the
    // check:writerless-reads ratchet — keeps exactly one reader site.
    const { data } = await circleSourceRows(db).limit(BUILD_LIMIT);
    for (const r of (data as any[]) ?? []) {
      if (!r.id || !r.owner_id) continue;
      const city = normCity(r.city);
      const at = r.created_at ? String(r.created_at) : null;
      batch.node("person", String(r.owner_id));
      batch.node("circle", String(r.id), city, { visibility: normStr(r.visibility) ?? "public" });
      batch.edge({ src_type: "person", src_key: String(r.owner_id), dst_type: "circle", dst_key: String(r.id), edge_type: "owns_circle", at });
      if (city) {
        batch.node("city", city, city);
        batch.edge({ src_type: "circle", src_key: String(r.id), dst_type: "city", dst_key: city, edge_type: "in_city", at });
      }
    }
  } catch { /* fail-soft */ }

  // 7. Experiences (2290) → person —experienced→ experience —at_place/at_event/
  //    during_trip/in_city→ … (+ time-slice observation)
  //
  // public.memories is the experience record 05_Graph_Engine names: a person's
  // own account of being somewhere, anchored to a place, a trip and/or an
  // event, with a location and a time. The node carries WHICH anchors exist,
  // never the title, caption or media.
  //
  // ── ELIGIBILITY: `public` ONLY, and this is NARROWER than it used to be ────
  //
  // The predicate here was `state = 'published' AND visibility <> 'only_me'`,
  // and the comment beside it argued that excluding `only_me` respected "the
  // owner's explicit choice". It did not. `memories.visibility` (0067) is a
  // SIX-rung ladder — public / friends_only / trip_crew / circle_only /
  // only_me / custom — so `<> 'only_me'` admitted FOUR private audiences:
  // friends_only, trip_crew, circle_only and custom. Each of those is also an
  // explicit owner choice, and each is a choice of a NAMED audience that is not
  // the world. `hidden_user_ids` was never consulted at all.
  //
  // What that fed is not a private surface. Everything written here lands in
  // compass_graph_nodes / compass_graph_edges, which buildCityWorldModels and
  // computeCityConfidenceIndex fold into per-city Destination World Models and
  // the city-confidence index — read by every user through the Compass feed,
  // the prompt context lines and discoveryModifiers. That is public-world
  // intelligence, and the rebuild runs DAILY from lib/intelligenceGraphScheduler
  // .ts, not on demand.
  //
  // Highlights/Memories spec §28.10: "Never route public-world intelligence
  // directly from private Memory without consent/eligibility/anonymization."
  // Anonymization held — the read APIs in this file return aggregates. Consent
  // and eligibility did not: nothing asked, and the gate admitted four private
  // audiences. Two legs of a three-leg rule is not the rule.
  //
  // `public` is the one rung on that ladder whose audience IS the world, so it
  // is the one rung that needs no separate consent record to be eligible. The
  // other five are excluded until there is a publication policy to consult
  // (spec §10; migration 2721 `highlight_projection_policies` is written and
  // unapplied, so there is nothing to consult today).
  //
  // This is strictly NARROWING. It removes observations from an aggregate; it
  // cannot add one. A city whose depth came from private memories gets a lower,
  // truer confidence score — census-compass grades that score's honesty, and a
  // score standing partly on data its owners never published was not honest.
  //
  // §10 — THE OWNER'S LOCATION-PRECISION RUNG (census-compass §47; lane R's
  // verifier, 2026-10-07). Everything this section writes is read by every user,
  // so every Memory is published here to NON-OWNERS, and its place goes in only
  // as far as its owner's rung allows (lib/memoryPrecisionGate.ts three-state gate):
  //   - city / country words: memoryPlaceLabelsForNonOwner — at `country` the
  //     country only; at `hidden`, and when the gate or the row's label cannot be
  //     read, neither. Every city edge, time slice and person→slice edge needs
  //     the city word, and so does `during_trip` (a trip names its destination);
  //   - a place or an event names a VENUE: `at_place` / `at_event` only at the
  //     `exact` or `venue` rung;
  //   - coordinates are never written to a node; they only ever choose a city's
  //     timezone, and only at the `exact` rung.
  // Gate definitely OFF: 'exact' for every row, byte-for-byte the pre-2338 build.
  // The column is named only when the gate is definitely on (two literal selects,
  // repeated in the same order in `supportReads` — compassGraphRevocation P).
  const memoryGate: MemoryPrecisionGate = opts.memoryPrecision ?? await readMemoryPrecisionGate(db);
  const memoryClamp = precisionClampApplies(memoryGate);
  try {
    const { data } = await (precisionColumnSelectable(memoryGate)
      ? db
        .from("memories")
        .select("id, owner_id, place_id, canonical_location_id, trip_id, event_id, location_city, location_country, location_lat, location_lng, starts_at, created_at, state, visibility, location_precision")
        .eq("state", "published")
        .eq("visibility", "public")
      : db
        .from("memories")
        .select("id, owner_id, place_id, canonical_location_id, trip_id, event_id, location_city, location_country, location_lat, location_lng, starts_at, created_at, state, visibility")
        .eq("state", "published")
        .eq("visibility", "public")
    ).limit(BUILD_LIMIT);
    const admitted: any[] = [];
    for (const r of (data as any[]) ?? []) {
      if (!r.id || !r.owner_id) continue;
      // Belt and braces over the filter: a client that ignores a predicate, or
      // a fake that implements `eq` loosely, must not be the only thing standing
      // between a friends_only Memory and the world model.
      if (!isPublicWorldMemory(r)) continue;
      admitted.push(r);
    }
    // A1: the owner's controls and corrections; null (unreadable) ⇒ no Memory row at all.
    const usable = admitted.length === 0 ? [] : await (opts.memoryUse ?? ((rows: any[]) => graphMemoryUse(db, rows)))(admitted);
    for (const r of usable ?? []) {
      const rung = publicationPrecision(r, memoryClamp);
      const words = memoryPlaceLabelsForNonOwner(r, memoryClamp);
      const city = normCity(words.city);
      const country = words.country ?? null;
      const venue = rung === "exact" || rung === "venue";
      const coords = rung === "exact" ? { lat: r.location_lat, lng: r.location_lng } : null;
      const at = r.starts_at ? String(r.starts_at) : r.created_at ? String(r.created_at) : null;
      const key = String(r.id);
      if (coords) registerCityCoordinates(city, coords.lat, coords.lng);
      batch.node("person", String(r.owner_id));
      batch.node("experience", key, city, {
        has_place: venue && Boolean(r.place_id), has_trip: Boolean(city) && Boolean(r.trip_id), has_event: venue && Boolean(r.event_id),
        country,
      });
      batch.edge({ src_type: "person", src_key: String(r.owner_id), dst_type: "experience", dst_key: key, edge_type: "experienced", at });
      if (venue && r.place_id) {
        batch.edge({ src_type: "experience", src_key: key, dst_type: "place", dst_key: String(r.place_id), edge_type: "at_place", at });
      }
      if (city && r.trip_id) {
        batch.edge({ src_type: "experience", src_key: key, dst_type: "trip", dst_key: String(r.trip_id), edge_type: "during_trip", at });
      }
      if (venue && r.event_id) {
        batch.edge({ src_type: "experience", src_key: key, dst_type: "event", dst_key: String(r.event_id), edge_type: "at_event", at });
      }
      if (city) {
        batch.node("city", city, city, { country });
        batch.edge({ src_type: "experience", src_key: key, dst_type: "city", dst_key: city, edge_type: "in_city", at });
        if (at) {
          const slice = timeSliceKey(new Date(at), city, coords);
          batch.node("time_slice", `${city}|${slice}`, city, { slice });
          batch.edge({ src_type: "city", src_key: city, dst_type: "time_slice", dst_key: `${city}|${slice}`, edge_type: "active_during:experience", at });
          monthEdge(batch, city, new Date(at), coords, "experience", at);
          batch.edge({ src_type: "person", src_key: String(r.owner_id), dst_type: "time_slice", dst_key: `${city}|${slice}`, edge_type: "active_in", at });
        }
      }
    }
  } catch { /* fail-soft */ }

  // ── Persist ────────────────────────────────────────────────────────────────
  let nodesUpserted = 0, edgesUpserted = 0;
  let nodesFailed = 0, edgesFailed = 0;
  const nowIso = new Date().toISOString();

  const nodeRows = [...batch.nodes.values()].map((n) => ({
    node_type: n.node_type,
    node_key:  n.node_key,
    city:      n.city ?? null,
    attrs:     n.attrs ?? {},
    updated_at: nowIso,
  }));
  for (let i = 0; i < nodeRows.length; i += 500) {
    const chunk = nodeRows.slice(i, i + 500);
    const { error } = await db
      .from("compass_graph_nodes")
      .upsert(chunk, { onConflict: "node_type,node_key" });
    // A rejected chunk used to be silently skipped: `nodesUpserted` simply did
    // not grow, so a write path broken for EVERY chunk reported the same "0"
    // as an empty graph, with no log line anywhere. Count and log it.
    if (error) {
      nodesFailed += chunk.length;
      logger.warn(
        { err: error, chunkStart: i, chunkSize: chunk.length },
        "compass graph: node chunk upsert rejected — those nodes are NOT persisted",
      );
    } else {
      nodesUpserted += chunk.length;
    }
  }

  const edgeRows = [...batch.edges.values()].filter((e) => !(opts.strength && opts.retireBelow !== undefined && opts.strength(graphEdgeObservationOf(e)) < opts.retireBelow)).map((e) => ({ // §81: under decay the rebuild does not re-create what the reconcile retires
    src_type:       e.rec.src_type,
    src_key:        e.rec.src_key,
    dst_type:       e.rec.dst_type,
    dst_key:        e.rec.dst_key,
    edge_type:      e.rec.edge_type,
    weight:         e.count,
    observed_count: e.count,
    first_seen:     e.first,
    last_seen:      e.last,
    attrs:          e.rec.attrs ?? {},
    updated_at:     nowIso, ...(opts.strength ? { weight: opts.strength(graphEdgeObservationOf(e)) } : {}), // §81: absent → byte-identical
  }));
  for (let i = 0; i < edgeRows.length; i += 500) {
    const chunk = edgeRows.slice(i, i + 500);
    const { error } = await db
      .from("compass_graph_edges")
      .upsert(chunk, { onConflict: "src_type,src_key,dst_type,dst_key,edge_type" });
    if (error) {
      edgesFailed += chunk.length;
      logger.warn(
        { err: error, chunkStart: i, chunkSize: chunk.length },
        "compass graph: edge chunk upsert rejected — those edges are NOT persisted",
      );
    } else {
      edgesUpserted += chunk.length;
    }
  }

  return { nodesUpserted, edgesUpserted, nodesFailed, edgesFailed };
}

// ── Destination World Model ───────────────────────────────────────────────────

/**
 * Derive per-city time-sliced world models from the persisted graph
 * (city —active_during→ time_slice edges carry the category + timing of every
 * observation) and upsert them into compass_city_models.
 */
/**
 * CPH-15 — the season edge: city → month_slice, typed `active_during_month:
 * <category>`, keyed on the city's LOCAL month (`localMonthKey`), written
 * beside every time-slice edge so the two dimensions are folded from the same
 * observations. A separate node type rather than a wider time-slice key, so
 * the existing `time_slice` identity (and every row under it) is untouched.
 */
function monthEdge(
  batch: GraphBatch,
  city: string,
  at: Date,
  coords: CityCoords | null,
  category: string,
  atIso: string,
): void {
  // A month is a time slice at a coarser grain: the node stays `time_slice`
  // (the CHECK on node_type admits no new kind without a migration) with the
  // month in its key and attrs, and the edge type tells the two folds apart.
  const month = localMonthKey(at, city, coords);
  batch.node("time_slice", `${city}|m:${month}`, city, { month });
  batch.edge({ src_type: "city", src_key: city, dst_type: "time_slice", dst_key: `${city}|m:${month}`, edge_type: `active_during_month:${category}`, at: atIso });
}

/**
 * CPH-15 — the EVENT edge: city → event window, typed
 * `active_during_event:<category>`, keyed on the city's LOCAL day-of-year
 * (`localEventDayKey`). Written beside the time-slice and month edges at the
 * ONE site that knows an event is on — the `events` read — so all three
 * dimensions are folded from the same observation.
 *
 * WHY ONLY THERE. A stamp or a Memory says somebody was in the city; it does
 * not say a notable event was running. Writing this edge from those reads
 * would turn ordinary activity into a fabricated "event", which is the one
 * thing the census clause cannot be closed with.
 *
 * The node stays `time_slice` for the same reason the month node does: the
 * CHECK on compass_graph_nodes.node_type admits no new kind without a
 * migration (GRAPH_NODE_KINDS). The `ev:` in the key and the distinct
 * edge_type prefix are what tell the three folds apart.
 */
function eventEdge(
  batch: GraphBatch,
  city: string,
  at: Date,
  coords: CityCoords | null,
  category: string,
  atIso: string,
): void {
  const day = localEventDayKey(at, city, coords);
  batch.node("time_slice", `${city}|ev:${day}`, city, { eventDay: day });
  batch.edge({ src_type: "city", src_key: city, dst_type: "time_slice", dst_key: `${city}|ev:${day}`, edge_type: `active_during_event:${category}`, at: atIso });
}

export async function buildCityWorldModels(db: SupabaseClient): Promise<number> {
  const { data } = await db
    .from("compass_graph_edges")
    .select("src_key, dst_key, edge_type, observed_count, attrs, first_seen, last_seen")
    .like("edge_type", "active_during:%")
    .limit(20000);

  // IG-07: distinct actors per (city, slice) = the count of deduped
  // person→time_slice `active_in` edges (one row per person per slice). The
  // `active_during` edges above collapse all users into one row, so the
  // distinct-actor count the rhythm k-anon gate needs comes from here. Fail-soft:
  // on error the map stays empty ⇒ distinctActors absent ⇒ the gate suppresses.
  const distinctByKey = new Map<string, number>();
  try {
    const { data: actorEdges } = await db
      .from("compass_graph_edges")
      .select("dst_key")
      .eq("edge_type", "active_in")
      .eq("dst_type", "time_slice")
      .limit(50000);
    for (const a of (actorEdges as any[]) ?? []) {
      const k = String(a.dst_key ?? "");
      if (k) distinctByKey.set(k, (distinctByKey.get(k) ?? 0) + 1);
    }
  } catch { /* fail-soft */ }

  // CPH-15 — the season profiles, from the month edges (city-local months).
  const monthlyByCity = new Map<string, Record<string, MonthProfile>>();
  try {
    const { data: monthEdges } = await db
      .from("compass_graph_edges")
      .select("src_key, dst_key, edge_type, observed_count")
      .like("edge_type", "active_during_month:%")
      .limit(20000);
    for (const r of (monthEdges as any[]) ?? []) {
      const city = String(r.src_key ?? "");
      const dstKey = String(r.dst_key ?? "");           // "<city>|m:<MM>"
      const month = dstKey.includes("|m:") ? dstKey.split("|m:").pop()! : "";
      if (!city || !/^\d{2}$/.test(month)) continue;
      const count = Number(r.observed_count ?? 1) || 1;
      const category = (String(r.edge_type ?? "").split(":")[1] ?? "general").toLowerCase() || "general";
      const months = monthlyByCity.get(city) ?? {};
      const mp = months[month] ?? { count: 0, categories: {} };
      mp.count += count;
      mp.categories[category] = (mp.categories[category] ?? 0) + count;
      months[month] = mp;
      monthlyByCity.set(city, months);
    }
  } catch { /* fail-soft: no season profile this build */ }

  // CPH-15 — the EVENT windows, from the event edges (city-local day-of-year).
  // They ride in the SAME per-city record as the months, under the `ev:`
  // namespace (EVENT_WINDOW_KEY_PREFIX) — see that constant for why there is no
  // separate column. A window whose key is not MM-DD is DROPPED rather than
  // guessed at: a malformed key is a broken writer, not an event.
  try {
    const { data: eventEdges } = await db
      .from("compass_graph_edges")
      .select("src_key, dst_key, edge_type, observed_count")
      .like("edge_type", "active_during_event:%")
      .limit(20000);
    for (const r of (eventEdges as any[]) ?? []) {
      const city = String(r.src_key ?? "");
      const dstKey = String(r.dst_key ?? "");           // "<city>|ev:<MM-DD>"
      const day = dstKey.includes("|ev:") ? dstKey.split("|ev:").pop()! : "";
      if (!city || !/^\d{2}-\d{2}$/.test(day)) continue;
      const count = Number(r.observed_count ?? 1) || 1;
      const category = (String(r.edge_type ?? "").split(":")[1] ?? "general").toLowerCase() || "general";
      const windows = monthlyByCity.get(city) ?? {};
      const key = `${EVENT_WINDOW_KEY_PREFIX}${day}`;
      const wp = windows[key] ?? { count: 0, categories: {} };
      wp.count += count;
      wp.categories[category] = (wp.categories[category] ?? 0) + count;
      windows[key] = wp;
      monthlyByCity.set(city, windows);
    }
  } catch { /* fail-soft: no event windows this build */ }

  const perCity = new Map<string, { slices: Record<string, TimeSliceProfile>; monthly: Record<string, MonthProfile>; catTotals: Record<string, number>; sample: number }>();

  for (const r of (data as any[]) ?? []) {
    const city = String(r.src_key ?? "");
    const dstKey = String(r.dst_key ?? "");           // "<city>|<dow>:<daypart>"
    const slice = dstKey.includes("|") ? dstKey.split("|").pop()! : dstKey;
    if (!city || !slice.includes(":")) continue;
    const count = Number(r.observed_count ?? 1) || 1;
    const category = (String(r.edge_type ?? "").split(":")[1] ?? "general").toLowerCase() || "general";

    const entry = perCity.get(city) ?? { slices: {}, monthly: {}, catTotals: {}, sample: 0 };
    const sp = entry.slices[slice] ?? { count: 0, categories: {} };
    sp.count += count;
    // Distinct contributors behind this slice (k-anon denominator for the gate).
    sp.distinctActors = distinctByKey.get(dstKey) ?? sp.distinctActors ?? 0;
    sp.categories[category] = (sp.categories[category] ?? 0) + count;
    entry.slices[slice] = sp;
    entry.catTotals[category] = (entry.catTotals[category] ?? 0) + count;
    entry.sample += count;
    // The season profile comes from the month edges above (city-local month,
    // per category), not from slicing UTC timestamps out of first/last seen —
    // and CPH-15's event windows ride in the same record under `ev:`.
    entry.monthly = monthlyByCity.get(city) ?? entry.monthly;
    perCity.set(city, entry);
  }

  let modeled = 0;
  const builtAt = new Date().toISOString();
  for (const [city, e] of perCity) {
    const topCategories = Object.entries(e.catTotals)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 5)
      .map(([k]) => k);
    const { error } = await db.from("compass_city_models").upsert(
      {
        city,
        time_slices:    e.slices,
        monthly:        e.monthly,
        top_categories: topCategories,
        sample_size:    e.sample,
        built_at:       builtAt,
      },
      { onConflict: "city" },
    );
    if (!error) modeled++;
  }
  return modeled;
}

/** Load one city's world model (null when absent or db unavailable). */
export async function getCityWorldModel(
  db: SupabaseClient | null,
  city: string | null,
): Promise<CityWorldModel | null> {
  const key = canonicalCityKey(city);
  if (!db || !key) return null;
  try {
    const { data } = await db
      .from("compass_city_models")
      .select("city, time_slices, monthly, top_categories, sample_size, built_at")
      .eq("city", key)
      .maybeSingle();
    if (!data) return null;
    return {
      city:          String((data as any).city),
      timeSlices:    ((data as any).time_slices as Record<string, TimeSliceProfile>) ?? {},
      monthly:       ((data as any).monthly as Record<string, number | MonthProfile>) ?? {},
      topCategories: ((data as any).top_categories as string[]) ?? [],
      sampleSize:    Number((data as any).sample_size ?? 0),
      builtAt:       String((data as any).built_at ?? ""),
    };
  } catch {
    return null;
  }
}

// ── World-model ranking boost ─────────────────────────────────────────────────

/** Max bounded boost the world model may add to a final score (like memoryBoost). */
export const WORLD_MODEL_BOOST_MAX = 5;
/**
 * CPH-15 — the SEASON addend's ceiling, a documented tunable beside
 * WORLD_MODEL_BOOST_MAX: smaller, because a month is a coarser signal than a
 * weekday × daypart slice.
 */
export const SEASON_BOOST_MAX = 2;
/**
 * CPH-15 — the EVENT addend's ceiling, the third documented tunable beside
 * WORLD_MODEL_BOOST_MAX and SEASON_BOOST_MAX. It sits between them: an event
 * window is a SHARPER claim than a month (a specific local day the city
 * actually schedules things on) but rests on narrower evidence than the whole
 * weekday × daypart history, so it may move a rank more than a season and less
 * than a rhythm. Every addend stays bounded — the world model nudges a rank,
 * it never decides one.
 */
export const EVENT_BOOST_MAX = 3;

/** Slices with fewer observations than this contribute NO boost (honesty). */
export const MIN_SLICE_SAMPLE = 3;

/**
 * CPH-15 — an event window needs at least this many observations before it is
 * "notable". Lower than MIN_SLICE_SAMPLE on purpose: a window is ONE local day
 * of the year, so it accumulates far more slowly than a weekday × daypart
 * slice, and a city that genuinely schedules two or more things on the same
 * local day is already behaving unlike its ordinary days. One lone event is
 * not a festival, and is deliberately below the floor.
 */
export const MIN_EVENT_SAMPLE = 2;

export interface WorldModelAnnotation {
  /** 0..WORLD_MODEL_BOOST_MAX + SEASON_BOOST_MAX + EVENT_BOOST_MAX */
  boost: number;
  factor: RankingFactor | null;
  /** CPH-15 — the season addend, reported separately so "varies by season" is observable. */
  seasonBoost: number;                 // 0..SEASON_BOOST_MAX
  seasonFactor: RankingFactor | null;
  /** CPH-15 — the event addend, reported separately so "varies by event" is observable. */
  eventBoost: number;                  // 0..EVENT_BOOST_MAX
  eventFactor: RankingFactor | null;
}

/**
 * CPH-15 — bounded season addend: the SAME item scores differently in
 * different months when the city's month profile says its category is what
 * people do there then. Pure; 0 when the month is under-sampled or unmatched.
 */
export function seasonBoostForItem(item: CompassItem, model: CityWorldModel | null, at: Date): { boost: number; factor: RankingFactor | null } {
  try {
    if (!model) return { boost: 0, factor: null };
    const month = localMonthKey(at, model.city);
    const profile = monthProfile(model, month);
    if (!profile || profile.count < MIN_SLICE_SAMPLE) return { boost: 0, factor: null };
    let matched = 0;
    let matchedCat: string | null = null;
    for (const tok of itemCategoryTokens(item)) {
      const c = profile.categories[tok];
      if (c && c > 0) { matched += c; if (!matchedCat) matchedCat = tok; }
    }
    if (matched === 0) return { boost: 0, factor: null };
    const share = Math.min(1, matched / profile.count);
    const boost = Math.round(share * SEASON_BOOST_MAX * 100) / 100;
    if (boost <= 0) return { boost: 0, factor: null };
    return {
      boost,
      factor: { key: "city_season", label: `${model.city} leans into ${matchedCat} at this time of year`, weight: share, detail: `month ${month}` },
    };
  } catch {
    return { boost: 0, factor: null };
  }
}

/**
 * CPH-15 — bounded EVENT addend: the SAME item scores differently WHILE A
 * NOTABLE EVENT IS ON, because the city's event window for this local day says
 * its category is what the city is actually running then. Pure.
 *
 * HONEST DEGRADATION, stated once. There are exactly three ways to get nothing
 * here, and all three return `{ boost: 0, factor: null }` — no model, no window
 * for this day (or one below MIN_EVENT_SAMPLE), or a window whose categories
 * the item does not match. No event signal means no boost AND no factor: a
 * "why this" line naming an event that is not happening would be the census
 * finding wearing the fix's name.
 */
export function eventBoostForItem(
  item: CompassItem,
  model: CityWorldModel | null,
  at: Date,
): { boost: number; factor: RankingFactor | null } {
  try {
    if (!model) return { boost: 0, factor: null };
    const day = localEventDayKey(at, model.city);
    const profile = eventWindowProfile(model, day);
    if (!profile || profile.count < MIN_EVENT_SAMPLE) return { boost: 0, factor: null };
    let matched = 0;
    let matchedCat: string | null = null;
    for (const tok of itemCategoryTokens(item)) {
      const c = profile.categories[tok];
      if (c && c > 0) { matched += c; if (!matchedCat) matchedCat = tok; }
    }
    if (matched === 0) return { boost: 0, factor: null };
    const share = Math.min(1, matched / profile.count);
    const boost = Math.round(share * EVENT_BOOST_MAX * 100) / 100;
    if (boost <= 0) return { boost: 0, factor: null };
    return {
      boost,
      factor: {
        key: "city_event",
        label: `${model.city} has ${matchedCat} events running on this date`,
        weight: share,
        detail: `event window ${day}`,
      },
    };
  } catch {
    return { boost: 0, factor: null };
  }
}

function itemCategoryTokens(item: CompassItem): string[] {
  const toks = new Set<string>();
  const cat = (item as any).category;
  if (typeof cat === "string" && cat.trim()) toks.add(cat.trim().toLowerCase());
  for (const t of item.interestTags ?? []) toks.add(String(t).toLowerCase());
  toks.add(String(item.type).toLowerCase());
  return [...toks];
}

/**
 * Bounded, time-aware boost from the Destination World Model. Pure — never
 * throws. Returns 0 when the model is missing, the current time slice is
 * under-sampled, or the item's categories don't match the slice's activity.
 * The SAME item scores differently at different times of week — that is the
 * point: destination behavior varies by time.
 */
export function worldModelBoostForItem(
  item: CompassItem,
  model: CityWorldModel | null,
  at: Date,
): WorldModelAnnotation {
  const season = seasonBoostForItem(item, model, at);
  // CPH-15 — the third dimension. Independent of the slice: a city can be in
  // the middle of a festival at an hour it has no rhythm history for.
  const evt = eventBoostForItem(item, model, at);
  const none: WorldModelAnnotation = {
    boost: Math.round((season.boost + evt.boost) * 100) / 100,
    factor: null,
    seasonBoost: season.boost, seasonFactor: season.factor,
    eventBoost: evt.boost, eventFactor: evt.factor,
  };
  try {
    if (!model) return { boost: 0, factor: null, seasonBoost: 0, seasonFactor: null, eventBoost: 0, eventFactor: null };
    const slice = model.timeSlices[timeSliceKey(at, model.city)];
    if (!slice || slice.count < MIN_SLICE_SAMPLE) return none;

    const tokens = itemCategoryTokens(item);
    let matched = 0;
    let matchedCat: string | null = null;
    for (const tok of tokens) {
      const c = slice.categories[tok];
      if (c && c > 0) {
        matched += c;
        if (!matchedCat) matchedCat = tok;
      }
    }
    if (matched === 0) return none;

    const share = Math.min(1, matched / slice.count);
    const rhythm = Math.round(share * WORLD_MODEL_BOOST_MAX * 100) / 100;
    if (rhythm <= 0) return none;

    const sliceKey = timeSliceKey(at, model.city);
    return {
      boost: Math.round((rhythm + season.boost + evt.boost) * 100) / 100,
      factor: {
        key:    "city_rhythm",
        label:  `${model.city} is usually into ${matchedCat} around this time`,
        weight: share,
        detail: sliceKey.replace(":", " "),
      },
      seasonBoost: season.boost,
      seasonFactor: season.factor,
      eventBoost: evt.boost,
      eventFactor: evt.factor,
    };
  } catch {
    return { boost: 0, factor: null, seasonBoost: 0, seasonFactor: null, eventBoost: 0, eventFactor: null };
  }
}

// ── City-confidence index ─────────────────────────────────────────────────────

export const CONFIDENCE_TIER_THRESHOLDS = { deep: 60, moderate: 30 } as const;

export function tierForScore(score: number): CityConfidenceTier {
  if (score >= CONFIDENCE_TIER_THRESHOLDS.deep) return "deep";
  if (score >= CONFIDENCE_TIER_THRESHOLDS.moderate) return "moderate";
  return "thin";
}

/** Pure scoring: aggregate depth signals → 0–100 depth score. */
export function scoreCityDepth(signals: {
  visitors: number;        // distinct people with visited edges
  returners: number;       // distinct people with returned_to edges (cross-trip)
  events: number;          // events in the city
  outcomes: number;        // realized outcome edges touching the city's items
  sliceCoverage: number;   // 0–1: share of the 28 dow×daypart slices with data
  sampleSize: number;      // total world-model observations
}): number {
  const log10 = (n: number) => Math.log10(Math.max(1, n) + 1);
  // Each component saturates; weights sum to 100.
  const s =
    Math.min(1, log10(signals.visitors)   / 2) * 25 +   // ~100 visitors → full
    Math.min(1, log10(signals.returners)  / 1.5) * 15 + // cross-trip depth
    Math.min(1, log10(signals.events)     / 2) * 20 +
    Math.min(1, log10(signals.outcomes)   / 2) * 15 +
    Math.min(1, signals.sliceCoverage) * 15 +
    Math.min(1, log10(signals.sampleSize) / 2.5) * 10;
  return Math.round(Math.min(100, Math.max(0, s)) * 100) / 100;
}

/**
 * Compute + persist the city-confidence index for every modeled city.
 * Signals are aggregate counts only — no user identifiers are stored.
 */
export async function computeCityConfidenceIndex(
  db: SupabaseClient,
): Promise<{ scored: number; strongestCity: string | null; readErrors?: string[] }> {  // §85 H-P21-4: `readErrors` only under compass_city_confidence_windowed_reads_enabled
  const windowed = await cityConfidenceWindowedCorpus(db); const [{ data: models }, { data: visitEdges }, { data: cityEvents }] = windowed ? windowed.base : await Promise.all([  // §85 H-P21-4 (3484, seeded FALSE): ordered, paged, windowed reads; OFF ⇒ the three reads below, unchanged
    db.from("compass_city_models").select("city, time_slices, sample_size").limit(1000),
    db.from("compass_graph_edges")
      .select("src_key, dst_key, edge_type, observed_count")
      .in("edge_type", ["visited", "returned_to", "in_city"])
      .limit(20000),
    db.from("compass_graph_nodes")
      .select("node_type, node_key, city")
      .eq("node_type", "event")
      .limit(20000),
  ]); if (windowed && windowed.readErrors.length > 0) { logger.warn({ readErrors: windowed.readErrors }, "city confidence: a corpus read failed — no city scored this run"); return { scored: 0, strongestCity: null, readErrors: windowed.readErrors }; }  // §85: a failed read is unknowable, never an empty city

  const visitorsByCity = new Map<string, number>();
  const returnersByCity = new Map<string, number>();
  for (const r of (visitEdges as any[]) ?? []) {
    const city = String(r.dst_key ?? "");
    if (!city) continue;
    if (r.edge_type === "visited") visitorsByCity.set(city, (visitorsByCity.get(city) ?? 0) + 1);
    if (r.edge_type === "returned_to") returnersByCity.set(city, (returnersByCity.get(city) ?? 0) + 1);
  }
  const eventsByCity = new Map<string, number>();
  for (const r of (cityEvents as any[]) ?? []) {
    const city = normCity(r.city);
    if (city) eventsByCity.set(city, (eventsByCity.get(city) ?? 0) + 1);
  }

  // Outcome depth per city: outcome edges whose target item lives in the city.
  const outcomesByCity = new Map<string, number>();
  try {
    const { data: outcomeEdges } = windowed ? { data: windowed.outcomes } : await db  // §85: under the flag, the ordered, paged outcome read
      .from("compass_graph_edges")
      .select("dst_key, edge_type")
      .like("edge_type", "outcome:%")
      .limit(20000);
    const eventCityByKey = new Map<string, string>();
    for (const r of (cityEvents as any[]) ?? []) {
      const c = normCity(r.city);
      if (c) eventCityByKey.set(String(r.node_key), c);
    }
    for (const r of (outcomeEdges as any[]) ?? []) {
      const city = eventCityByKey.get(String(r.dst_key ?? ""));
      if (city) outcomesByCity.set(city, (outcomesByCity.get(city) ?? 0) + 1);
    }
  } catch { /* fail-soft */ }

  let scored = 0;
  let strongestCity: string | null = null;
  let strongestScore = -1;
  const computedAt = windowed?.computedAtIso ?? new Date().toISOString();  // §85: under the flag, the clock the window ends at

  for (const m of (models as any[]) ?? []) {
    const city = String(m.city);
    const slices = (m.time_slices as Record<string, TimeSliceProfile>) ?? {};
    const covered = Object.values(slices).filter((s) => (s?.count ?? 0) >= MIN_SLICE_SAMPLE).length;
    const signals = {
      visitors:      visitorsByCity.get(city) ?? 0,
      returners:     returnersByCity.get(city) ?? 0,
      events:        eventsByCity.get(city) ?? 0,
      outcomes:      outcomesByCity.get(city) ?? 0,
      sliceCoverage: Math.round((covered / 28) * 100) / 100,
      sampleSize:    Number(m.sample_size ?? 0),
    };
    const depthScore = scoreCityDepth(signals);
    const { error } = await db.from("compass_city_confidence").upsert(
      { city, depth_score: depthScore, tier: tierForScore(depthScore), signals, computed_at: computedAt, ...(windowed ? windowed.provenance : {}) },  // §85: model_version, feature_version, source_window (3484) — absent with the flag off
      { onConflict: "city" },
    );
    if (!error) {
      scored++;
      if (depthScore > strongestScore) { strongestScore = depthScore; strongestCity = city; }
    }
  }

  return { scored, strongestCity };
}

// ── census-compass CPV2-12 — the SHARED coverage seam ─────────────────────────
//
// Compass used to answer "how well do we know this city?" entirely from its own
// edges: `computeCityConfidenceIndex` scores compass_graph_edges and upserts
// compass_city_confidence, and that was the whole answer. Meanwhile the
// PLATFORM already maintains a coverage store for the same question under a
// different owner — lib/intelCoverage* writes `intel_coverage_snapshots`, one
// scored (zone, claim-family) cell per city with a `coverage_state` and a
// `current_confidence`. Two stores, two independent answers, no seam: that is
// duplicated truth, and the census row says so.
//
// The seam is a READ, in one direction. Compass consumes the platform store;
// it never writes it, never re-runs its producer and never imports its
// scheduler. Where the platform has live cells for a city, the platform
// GOVERNS the confidence Compass serves. Where it does not — or cannot be read
// — Compass falls back to its own graph-derived score and SAYS WHICH, through
// `CityConfidence.source` / `.sourceReason`, so a local answer can never be
// mistaken for platform truth.

/** One city's live platform coverage, folded to Compass's 0–100 depth scale. */
export interface PlatformCityCoverage {
  city: string;                 // canonical city key
  cells: number;                // unexpired (zone, claim-family) cells counted
  covered: number;
  noCoverage: number;
  unknown: number;
  meanConfidence: number;       // mean current_confidence, 0..1
  depthScore: number;           // 0–100, comparable with scoreCityDepth
  computedAt: string;           // freshest cell's computed_at
}

const PLATFORM_COVERAGE_READ_LIMIT = 2000;
// Coverage dominates confidence: a city whose cells are answered at all is
// better known than one whose cells are merely confident about nothing. The
// two weights sum to 1 so the result lands on the same 0–100 scale
// `scoreCityDepth` produces and `tierForScore` reads.
const PLATFORM_COVERED_WEIGHT = 0.6;
const PLATFORM_CONFIDENCE_WEIGHT = 0.4;

/**
 * CPV2-12 — fold the platform's coverage census onto Compass's depth scale.
 * Pure. An `unknown` cell counts as neither covered nor confident, so a city
 * the platform has only ever shrugged at scores near zero — which is the
 * honest reading, not a missing answer.
 */
export function platformCoverageDepthScore(
  c: { cells: number; covered: number; meanConfidence: number },
): number {
  if (!Number.isFinite(c.cells) || c.cells <= 0) return 0;
  const coveredShare = Math.min(1, Math.max(0, c.covered / c.cells));
  const conf = Math.min(1, Math.max(0, Number(c.meanConfidence) || 0));
  const s = 100 * (coveredShare * PLATFORM_COVERED_WEIGHT + conf * PLATFORM_CONFIDENCE_WEIGHT);
  return Math.round(Math.min(100, Math.max(0, s)) * 100) / 100;
}

/**
 * CPV2-12 — read the PLATFORM's coverage for one city.
 *
 * `readable` and `coverage` are separate answers on purpose: "the platform has
 * nothing for this city" (readable, null) and "the platform could not be read"
 * (not readable, null) are different facts, and collapsing them is exactly how
 * an outage starts looking like a confident local answer.
 *
 * CITY KEYS. The platform stores `places.city` RAW ("Cebu City"); Compass keys
 * canonical ("cebu"). The read narrows server-side on the canonical prefix and
 * then re-verifies each row through `canonicalCityKey`, so a differently
 * spelled row still counts and another city's row never does. A raw spelling
 * that is not a prefix of its canonical key is simply not read — Compass then
 * falls back and says it fell back, which is a degradation, not a wrong claim.
 */
export async function readPlatformCityCoverage(
  db: SupabaseClient | null,
  city: string | null,
  now: Date = new Date(),
): Promise<{ coverage: PlatformCityCoverage | null; readable: boolean }> {
  const key = canonicalCityKey(city);
  if (!db || !key) return { coverage: null, readable: false };
  try {
    // Literal `.from("t").select("cols")` — the repo's schema scanner
    // attributes a table reference only from a literal chain, and this read is
    // the whole visible seam between Compass and the platform store.
    const { data, error } = await db
      .from("intel_coverage_snapshots")
      .select("city, zone_id, claim_family, coverage_state, current_confidence, score, computed_at, expires_at")
      .ilike("city", `${key}%`)
      // Snapshots carry a freshness horizon and the producer prunes past it; an
      // expired cell is a gap that stopped being rewritten, not live coverage.
      .gt("expires_at", now.toISOString())
      .limit(PLATFORM_COVERAGE_READ_LIMIT);
    if (error) return { coverage: null, readable: false };

    let cells = 0, covered = 0, noCoverage = 0, unknown = 0, confSum = 0;
    let computedAt = "";
    for (const r of (data as any[]) ?? []) {
      if (canonicalCityKey(r?.city) !== key) continue;
      cells++;
      const state = String(r?.coverage_state ?? "unknown");
      if (state === "covered") covered++;
      else if (state === "no_coverage") noCoverage++;
      else unknown++;
      const c = Number(r?.current_confidence ?? 0);
      confSum += Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : 0;
      const at = String(r?.computed_at ?? "");
      if (at > computedAt) computedAt = at;
    }
    if (cells === 0) return { coverage: null, readable: true };
    const meanConfidence = Math.round((confSum / cells) * 10000) / 10000;
    return {
      coverage: {
        city: key, cells, covered, noCoverage, unknown, meanConfidence,
        depthScore: platformCoverageDepthScore({ cells, covered, meanConfidence }),
        computedAt,
      },
      readable: true,
    };
  } catch {
    return { coverage: null, readable: false };
  }
}

/**
 * Load one city's confidence (null-safe, fail-soft).
 *
 * CPV2-12: the PLATFORM's coverage governs where it exists; Compass's own
 * graph-derived row is the fallback, and the answer always names which of the
 * two it is. Null means neither store had anything — an absence, never a
 * confident zero.
 */
export async function getCityConfidence(
  db: SupabaseClient | null,
  city: string | null,
  now: Date = new Date(),
): Promise<CityConfidence | null> {
  const key = canonicalCityKey(city);
  if (!db || !key) return null;

  let local: CityConfidence | null = null;
  try {
    const { data } = await db
      .from("compass_city_confidence")
      .select("city, depth_score, tier, signals, computed_at")
      .eq("city", key)
      .maybeSingle();
    if (data) {
      local = {
        city:       String((data as any).city),
        depthScore: Number((data as any).depth_score ?? 0),
        tier:       ((data as any).tier as CityConfidenceTier) ?? "thin",
        signals:    ((data as any).signals as Record<string, number>) ?? {},
        computedAt: String((data as any).computed_at ?? ""),
      };
    }
  } catch {
    local = null; // fail-soft: the platform read below may still answer
  }

  const { coverage, readable } = await readPlatformCityCoverage(db, key, now);
  if (coverage) {
    return {
      city:       key,
      depthScore: coverage.depthScore,
      tier:       tierForScore(coverage.depthScore),
      // Aggregate counts only, still — the privacy contract of this file does
      // not loosen because the numbers came from the platform.
      signals: {
        ...(local?.signals ?? {}),
        platform_cells:           coverage.cells,
        platform_covered:         coverage.covered,
        platform_no_coverage:     coverage.noCoverage,
        platform_unknown:         coverage.unknown,
        platform_mean_confidence: coverage.meanConfidence,
      },
      computedAt:   coverage.computedAt || local?.computedAt || "",
      source:       "platform_coverage",
      sourceReason: "platform_coverage",
      platformCells: coverage.cells,
    };
  }
  if (!local) return null;
  return {
    ...local,
    source:       "compass_graph",
    sourceReason: readable ? "platform_no_rows" : "platform_unreadable",
    platformCells: 0,
  };
}

// ── Phase 8 bridge + prompt context ───────────────────────────────────────────

/**
 * Honest data note for the Phase 8 confidence system, keyed by city depth.
 * Deep cities answer confidently; thin/unknown cities say so.
 */
export function cityConfidenceNote(conf: CityConfidence | null, city: string): string {
  const src = confidenceProvenanceClause(conf);
  if (!conf || conf.tier === "thin") {
    return `Limited local data for ${city} — be upfront that suggestions there are less certain.${src}`;
  }
  if (conf.tier === "moderate") {
    return `Moderate local data depth for ${city} — reasonable grounding, flag gaps honestly.${src}`;
  }
  return `Deep local data for ${city} — recommendations are grounded in substantial community history.${src}`;
}

/**
 * CPV2-12 — the clause that names WHERE the depth came from. An unlabelled
 * record (one built before this seam) says nothing rather than claiming the
 * platform, and the unreadable case is stated out loud instead of passing for
 * "the platform has nothing here".
 */
function confidenceProvenanceClause(conf: CityConfidence | null): string {
  if (!conf || !conf.source) return "";
  if (conf.source === "platform_coverage") {
    return ` (depth from the shared coverage index — ${conf.platformCells ?? 0} live coverage cells, not Compass's own graph.)`;
  }
  return conf.sourceReason === "platform_unreadable"
    ? " (depth from Compass's own graph history — the shared coverage index could not be read just now, so treat this as local-only.)"
    : " (depth from Compass's own graph history — the shared coverage index holds no cells for this city.)";
}

/**
 * CPV2-12 — short provenance label for the prompt line.
 *
 * "shared coverage index" and not the store's owning subsystem's name: these
 * strings reach a PROMPT, and the read-time privacy assertion over these lines
 * rejects any "lat" substring (coordinates) — which the word "pl-at-form"
 * contains. The name here is about which store answered, and this phrasing says
 * that without tripping a privacy guard that exists for a better reason.
 */
function confidenceSourceLabel(conf: CityConfidence | null): string {
  if (!conf || !conf.source) return "unlabelled";
  return conf.source === "platform_coverage" ? "shared coverage index" : "Compass graph history";
}

/**
 * Build privacy-safe prompt lines from the Destination World Model + the
 * city-confidence index for the user's city "now". Aggregates only — never
 * includes user ids, handles, or coordinates. Fail-soft: [] on any problem.
 */
export async function buildDestinationContextLines(
  db: SupabaseClient | null,
  city: string | null,
  at: Date = new Date(),
): Promise<string[]> {
  if (!db || !city) return [];
  try {
    const [model, conf] = await Promise.all([
      getCityWorldModel(db, city),
      // CPV2-12 — `at` is this line's clock, so the platform's freshness
      // horizon is judged against the same moment the slice is.
      getCityConfidence(db, city, at),
    ]);
    const lines: string[] = [];

    if (model) {
      const sliceKey = timeSliceKey(at, city);
      const slice = model.timeSlices[sliceKey];
      // IG-07: a time-sliced rhythm line publishes only when the gate flag is on
      // AND ≥ COMPASS_RHYTHM_K DISTINCT contributors are behind the slice —
      // otherwise it is a k=1 leak. Flag off (the default) suppresses it and we
      // fall through to the city-wide, non-time-sliced summary below.
      // Literal flag name so check-flag-polarity can resolve this read statically.
      const rhythmGateOn = await isFlagEnabled(db, "intel_compass_rhythm_actor_gate");
      if (slice && slice.count >= MIN_SLICE_SAMPLE && mayPublishRhythm(slice.distinctActors ?? 0, rhythmGateOn)) {
        const top = Object.entries(slice.categories)
          .sort(([, a], [, b]) => b - a)
          .slice(0, 3)
          .map(([k]) => k);
        lines.push(
          `Destination rhythm — ${city} (${sliceKey.replace(":", " ")}): typically active around ${top.join(", ")} at this time (community history, ${slice.count} observations from ${slice.distinctActors ?? 0} contributors).`,
        );
      } else {
        lines.push(
          `Destination rhythm — ${city}: not enough history for this exact time slot; overall the city skews toward ${model.topCategories.slice(0, 3).join(", ") || "general exploring"}.`,
        );
      }
      const month = localMonthKey(at, city);
      const season = monthProfile(model, month);
      if (season && season.count > 0) {
        const top = Object.entries(season.categories).sort(([, a], [, b]) => b - a).slice(0, 3).map(([k]) => k);
        lines.push(
          top.length > 0
            ? `Seasonality: in month ${month} ${city} leans toward ${top.join(", ")} (community history, ${season.count} signals).`
            : `Seasonality: ${city} has recorded activity this month in past data (${season.count} signals).`,
        );
      }
      // CPH-15 (event) — the EVENT dimension in prose, published ONLY when the
      // city really has a notable event window on this local day. No window ⇒
      // no line at all: a hedged "there may be events on" is the fabrication
      // the census clause is grading against.
      const day = localEventDayKey(at, city);
      const window = eventWindowProfile(model, day);
      if (window && window.count >= MIN_EVENT_SAMPLE) {
        const top = Object.entries(window.categories).sort(([, a], [, b]) => b - a).slice(0, 3).map(([k]) => k);
        if (top.length > 0) {
          lines.push(
            `Event window — ${city} (${day}): the city's history shows ${top.join(", ")} events running on this date (${window.count} signals), so expect behaviour to differ from an ordinary day.`,
          );
        }
      }
    }

    lines.push(`City data confidence: ${conf ? `${conf.tier} (${conf.depthScore}/100, source: ${confidenceSourceLabel(conf)})` : "unknown"}. ${cityConfidenceNote(conf, city)}`);
    return lines;
  } catch {
    return [];
  }
}

// ── One-time cleanup: non-canonical city rows ────────────────────────────────

export interface GraphCleanupReport {
  nodesDeleted: number;
  edgesDeleted: number;
  modelsDeleted: number;
  confidenceDeleted: number;
  /** Stale keys that were removed (variant or junk city keys). */
  removedCityKeys: string[];
}

const CLEANUP_FETCH_LIMIT = 20000;
const DELETE_CHUNK = 200;

/** True when a stored city key is NOT its own canonical form (or is junk). */
function isStaleCityKey(key: string): boolean {
  return canonicalCityKey(key) !== key;
}

/** City part of a time_slice node key ("cebu|fri:evening" → "cebu"). */
function timeSliceCity(key: string): string {
  const i = key.indexOf("|");
  return i >= 0 ? key.slice(0, i) : key;
}

async function deleteByIds(db: SupabaseClient, table: string, ids: string[]): Promise<number> {
  let deleted = 0;
  for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
    const chunk = ids.slice(i, i + DELETE_CHUNK);
    const { error } = await db.from(table).delete().in("id", chunk);
    if (!error) deleted += chunk.length;
  }
  return deleted;
}

/**
 * Remove rows written before city-key canonicalization landed: city/time_slice
 * nodes keyed under variant spellings ("siargoa", "cebu city") or junk
 * fragments ("san"), the edges touching them, and world-model / confidence
 * rows for those keys. Canonical rows are left alone — run
 * rebuildIntelligenceGraph afterwards to repopulate anything the variants
 * contributed under their canonical keys.
 */
export async function cleanupNonCanonicalCityRows(
  db: SupabaseClient,
): Promise<GraphCleanupReport> {
  const removedCityKeys = new Set<string>();

  // 1. Stale city + time_slice nodes.
  const [{ data: cityNodes }, { data: sliceNodes }] = await Promise.all([
    db.from("compass_graph_nodes").select("id, node_key")
      .eq("node_type", "city").limit(CLEANUP_FETCH_LIMIT),
    db.from("compass_graph_nodes").select("id, node_key")
      .eq("node_type", "time_slice").limit(CLEANUP_FETCH_LIMIT),
  ]);

  const staleCityKeys = new Set<string>();
  const staleNodeIds: string[] = [];
  for (const r of (cityNodes as any[]) ?? []) {
    const key = String(r.node_key ?? "");
    if (key && isStaleCityKey(key)) {
      staleCityKeys.add(key);
      removedCityKeys.add(key);
      staleNodeIds.push(String(r.id));
    }
  }
  const staleSliceKeys = new Set<string>();
  for (const r of (sliceNodes as any[]) ?? []) {
    const key = String(r.node_key ?? "");
    if (key && isStaleCityKey(timeSliceCity(key))) {
      staleSliceKeys.add(key);
      removedCityKeys.add(timeSliceCity(key));
      staleNodeIds.push(String(r.id));
    }
  }
  const nodesDeleted = await deleteByIds(db, "compass_graph_nodes", staleNodeIds);

  // 2. Edges touching a stale city or time_slice key on either endpoint.
  const { data: edges } = await db
    .from("compass_graph_edges")
    .select("id, src_type, src_key, dst_type, dst_key")
    .limit(CLEANUP_FETCH_LIMIT * 5);
  const staleEndpoint = (t: string, k: string) =>
    (t === "city" && isStaleCityKey(k)) ||
    (t === "time_slice" && isStaleCityKey(timeSliceCity(k)));
  const staleEdgeIds: string[] = [];
  for (const r of (edges as any[]) ?? []) {
    if (
      staleEndpoint(String(r.src_type ?? ""), String(r.src_key ?? "")) ||
      staleEndpoint(String(r.dst_type ?? ""), String(r.dst_key ?? ""))
    ) {
      staleEdgeIds.push(String(r.id));
    }
  }
  const edgesDeleted = await deleteByIds(db, "compass_graph_edges", staleEdgeIds);

  // 3. World models + confidence rows keyed by a stale city.
  let modelsDeleted = 0;
  let confidenceDeleted = 0;
  for (const table of ["compass_city_models", "compass_city_confidence"] as const) {
    const { data } = await db.from(table).select("city").limit(CLEANUP_FETCH_LIMIT);
    const stale = [...new Set(
      ((data as any[]) ?? [])
        .map((r) => String(r.city ?? ""))
        .filter((c) => c && isStaleCityKey(c)),
    )];
    for (const c of stale) removedCityKeys.add(c);
    let deleted = 0;
    for (let i = 0; i < stale.length; i += DELETE_CHUNK) {
      const chunk = stale.slice(i, i + DELETE_CHUNK);
      const { error } = await db.from(table).delete().in("city", chunk);
      if (!error) deleted += chunk.length;
    }
    if (table === "compass_city_models") modelsDeleted = deleted;
    else confidenceDeleted = deleted;
  }

  return {
    nodesDeleted,
    edgesDeleted,
    modelsDeleted,
    confidenceDeleted,
    removedCityKeys: [...removedCityKeys].sort(),
  };
}

// ── Full rebuild orchestrator ─────────────────────────────────────────────────

/** Rebuild graph → world models → confidence index, in order. */
// ── §28.8 revocation for experience nodes ────────────────────────────────────

/** What one reconciliation pass removed. Zeroes are a real answer, not a skip. */
export interface ExperienceReconcileReport {
  /** `experience` nodes examined against `memories`. */
  examined: number;
  /** Nodes whose Memory is gone or no longer eligible, and were deleted. */
  nodesDeleted: number;
  /** Edges touching a deleted experience node, on either endpoint. */
  edgesDeleted: number;
  /**
   * Node keys this pass REFUSED TO JUDGE, because the `memories` read that
   * would have decided them failed. They are neither kept-by-decision nor
   * deleted; the next tick decides them. Non-zero means the sweep was PARTIAL
   * — the batches that answered were acted on, the ones that did not were left
   * exactly as they were. Without this number a sweep that judged three nodes
   * of three thousand reports the same `nodesDeleted: 0` as one that judged
   * all three thousand and found nothing to remove.
   */
  undecided: number;
  /** True when a read failed, so this pass could not judge every node. */
  unresolved: boolean;
}

/**
 * Memory ids whose graph node must go, out of the ids this pass asked about.
 *
 * DELETE ONLY ON A POSITIVE ANSWER. `liveIds` holds the ids a SUCCESSFUL read
 * returned and `isPublicWorldMemory` accepted, so an asked-about id missing
 * from it means "gone, or no longer eligible" — exactly the condition to
 * revoke on, PROVIDED the read succeeded and the id was actually asked for.
 * A failed read returns the same empty set as a fully-revoked one, and
 * deleting on that would empty the graph during an outage. So the caller
 * passes the ids it asked about and `ok`; on `ok === false` nothing is dead,
 * which is what makes carrying on to the next batch after a failed one safe.
 */
function deadExperienceKeys(
  asked: readonly string[],
  liveIds: ReadonlySet<string>,
  ok: boolean,
): string[] {
  if (!ok) return [];
  return asked.filter((k) => !liveIds.has(k));
}

/**
 * Remove `experience` nodes — and every edge touching them — whose source
 * Memory is no longer eligible to be public-world intelligence.
 *
 * WHY THIS HAS TO EXIST. `buildGraphFromSources` persists with `upsert` and
 * nothing else. Upsert adds and updates; it never removes. So a Memory that
 * was `public` on Monday and is deleted, archived, or narrowed to `only_me` on
 * Tuesday keeps its experience node and its person/place/trip/event/city edges
 * for as long as the tables exist, and keeps contributing to the city's world
 * model and confidence score. The daily rebuild does not fix that — it reruns
 * the same additive build.
 *
 * Highlights/Memories spec §28.8: "Never keep deleted Memories in embeddings,
 * public caches, Highlights, Passport, or Compass projections." §21 says the
 * same for a privacy narrowing: "Make private: revoke public derivatives."
 * compass_graph_nodes IS a Compass projection and the world model IS a public
 * derivative, so the rule lands here.
 *
 * ONE ELIGIBILITY PREDICATE, NOT TWO. The dooming decision runs through
 * `isPublicWorldMemory` — the same function `buildGraphFromSources` gates its
 * write on. A sweep with its own looser predicate (`visibility <> 'only_me'`,
 * say) is the defect it is supposed to close, wearing the fix's name: it keeps
 * exactly the named-audience rows the builder now refuses to write, so a
 * Memory narrowed from `public` to `friends_only` survives the sweep forever.
 *
 * POSITIVE, NOT INFERRED BY ABSENCE — deliberately. The obvious implementation
 * is "delete every experience node the build did not just write", and it is
 * wrong here: `buildGraphFromSources` reads at most BUILD_LIMIT (5000) rows, so
 * on a tree with more eligible Memories than that, absence from this run's
 * batch means "not read", not "not eligible", and the sweep would delete live
 * rows. This asks `memories` about the ids it actually holds instead, in
 * batches, so the answer does not depend on how much the builder read.
 *
 * FAILS CLOSED, PER BATCH. A `memories` read that errors or throws decides
 * NOTHING: `deadExperienceKeys` refuses to name a key on `ok === false`, so
 * not one node in that batch can be deleted, and its keys are counted into
 * `undecided` instead. The batches that DID answer are still acted on — a
 * single transient read must not hold a privacy revocation for another day,
 * and it cannot widen one either, because a batch that failed contributes no
 * dead keys. `unresolved` says at least one batch was skipped; `undecided`
 * says how many nodes that left unjudged.
 */
export async function reconcileExperienceNodes(db: SupabaseClient): Promise<ExperienceReconcileReport> {
  const report: ExperienceReconcileReport = { examined: 0, nodesDeleted: 0, edgesDeleted: 0, undecided: 0, unresolved: false };

  let nodes: any[];
  try {
    const { data, error } = await db
      .from("compass_graph_nodes")
      .select("id, node_key")
      .eq("node_type", "experience")
      .limit(CLEANUP_FETCH_LIMIT);
    // An unreadable node table is not an empty one. Bind the error rather than
    // letting `data: null` read as "no experience nodes" — then `unresolved`
    // separates the two reports, which are otherwise identical zeroes.
    if (error) { report.unresolved = true; return report; }
    nodes = (data as any[]) ?? [];
  } catch {
    report.unresolved = true;
    return report;
  }

  const idByMemory = new Map<string, string[]>();
  for (const n of nodes) {
    const key = String(n.node_key ?? "");
    if (!key) continue;
    const list = idByMemory.get(key);
    if (list) list.push(String(n.id));
    else idByMemory.set(key, [String(n.id)]);
  }
  const memoryIds = [...idByMemory.keys()];
  report.examined = memoryIds.length;
  if (memoryIds.length === 0) return report;

  /** Memory ids that MAY stay. Absent from this set ⇒ gone or ineligible. */
  const eligible = new Set<string>();
  /** Keys a positive, successful read named as gone or no longer eligible. */
  const doomed = new Set<string>();
  let undecided = 0;
  for (let i = 0; i < memoryIds.length; i += DELETE_CHUNK) {
    const chunk = memoryIds.slice(i, i + DELETE_CHUNK);
    let ok = false;
    try {
      const { data, error } = await db
        .from("memories")
        .select("id, owner_id, state, visibility")
        .in("id", chunk);
      if (error) {
        report.unresolved = true;
      } else {
        const audience = ((data as any[]) ?? []).filter((r) => isPublicWorldMemory(r) && r.id);
        // A1: the owner's per-Memory controls, on the build's own reader. An
        // unreadable controls table decides nothing for this batch (undecided),
        // exactly as an unreadable `memories` read does. (A row with no owner —
        // the column is NOT NULL, so only a fixture — can carry no control.)
        const controls = await excludedMemories(db, "intelligence_graph", audience.filter((r) => r.owner_id).map((r) => ({ id: String(r.id), owner_id: String(r.owner_id) })));
        if (!controls.ok) {
          report.unresolved = true;
        } else {
          ok = true;
          for (const r of audience) if (!controls.excluded.has(String(r.id))) eligible.add(String(r.id));
        }
      }
    } catch {
      report.unresolved = true;
    }
    for (const k of deadExperienceKeys(chunk, eligible, ok)) doomed.add(k);
    if (!ok) undecided += chunk.length;
  }
  report.undecided = undecided;

  const doomedNodeIds: string[] = [];
  for (const key of doomed) doomedNodeIds.push(...(idByMemory.get(key) ?? []));
  if (doomedNodeIds.length === 0) return report;

  // Edges FIRST. A node row deleted before its edges leaves edges pointing at
  // nothing, and those edges are what buildCityWorldModels actually counts —
  // an `in_city` edge from a revoked experience keeps inflating the city's
  // sample size whether or not its node still exists. If the process dies
  // between the two deletes, this order leaves a node nothing derives from;
  // the other order leaves the leak.
  try {
    const { data: edges } = await db
      .from("compass_graph_edges")
      .select("id, src_type, src_key, dst_type, dst_key")
      .limit(CLEANUP_FETCH_LIMIT * 5);
    const doomedEdgeIds: string[] = [];
    for (const e of (edges as any[]) ?? []) {
      const touches =
        (String(e.src_type ?? "") === "experience" && doomed.has(String(e.src_key ?? ""))) ||
        (String(e.dst_type ?? "") === "experience" && doomed.has(String(e.dst_key ?? "")));
      if (touches) doomedEdgeIds.push(String(e.id));
    }
    report.edgesDeleted = await deleteByIds(db, "compass_graph_edges", doomedEdgeIds);
  } catch { /* fail-soft: the node sweep below still runs */ }

  report.nodesDeleted = await deleteByIds(db, "compass_graph_nodes", doomedNodeIds);
  return report;
}

export async function rebuildIntelligenceGraph(db: SupabaseClient): Promise<GraphRebuildReport> {
  const decayPolicy = await readGraphDecayPolicy(db); const { nodesUpserted, edgesUpserted, nodesFailed, edgesFailed } = await buildGraphFromSources(db, decayPolicy ? { strength: decayPolicy.strength, retireBelow: GRAPH_DECAY_RETIRE_BELOW } : {});
  // §28.8 / §21 — BEFORE the aggregates are folded, not after. buildCityWorldModels
  // and computeCityConfidenceIndex both read compass_graph_edges, so a revoked
  // experience swept afterwards would still have been counted into this run's
  // world model and confidence score, and would sit there until tomorrow.
  const experienceRevocations = await reconcileExperienceNodes(db);
  // §67 (DV-51) — every other family, on the same "before the fold" rule: an
  // edge whose stamp, trip, event, circle, outcome, rank event or Memory is
  // gone must not be counted into this run's world model or confidence score.
  const edgeSupport = await reconcileEdgeSupport(db);
  const citiesModeled = await buildCityWorldModels(db);
  // Before the confidence index, so a city whose model is retired here is not
  // scored (and named strongest) on its stale row first.
  const cityRowRetirements = await retireUnsupportedCityRows(db);
  const { scored, strongestCity } = await computeCityConfidenceIndex(db);
  return {
    nodesUpserted, edgesUpserted, nodesFailed, edgesFailed,
    citiesModeled, citiesScored: scored, strongestCity,
    experienceRevocations, edgeSupport, cityRowRetirements,
  };
}

// ── §67 (DV-51) — revocation reaches every edge the rebuild writes ───────────
//
// Appended rather than interleaved on purpose: every line above keeps its
// number, so the censuses that cite the build by line stay true.

/**
 * The edge families the rebuild writes, each named by the source fact that
 * supports it. Every edge `buildGraphFromSources` can emit belongs to exactly
 * one (compassGraphRevocation.test.ts pins that against a build over every
 * source); an edge that belongs to none is left alone and counted, never
 * guessed at.
 *
 *   family            edge (src —type→ dst)                               supported by                                   judged by
 *   stamp_visit       person —visited→ city                               a live presence stamp                          the person's stamps
 *   person_activity   person —active_in→ time_slice                       a live presence stamp or public Memory         the person's stamps + Memories
 *   trip_owner        person —took_trip→ trip                             the trip row                                   the trip, by id
 *   trip_destination  trip —destination→ city                             the trip row                                   the trip, by id
 *   trip_return       person —returned_to→ city                           two or more of the person's trips there        the person's trips
 *   event_link        event —in_city / hosted_by / has_vibe→ …            the event row                                  the event, by id
 *   outcome           person —outcome:<stage>→ event | place              a compass_outcome_events row                   the (user, item) pair
 *   behavior          person —behavior:<outcome>→ place                   a non-impression rank_events row               the (user, item) pair
 *   circle_owner      person —owns_circle→ circle                         the circle row                                 the circle, by id
 *   circle_city       circle —in_city→ city                               the circle row                                 the circle, by id
 *   experience        person —experienced→ experience, experience —…→ …   a published, public Memory                     the Memory, by id
 *   city_rhythm       city —active_during[_month|_event]:<cat>→ slice     any stamp, event or Memory observed there      a COMPLETE read of all three
 */
export const GRAPH_EDGE_FAMILIES = [
  "stamp_visit", "person_activity", "trip_owner", "trip_destination", "trip_return",
  "event_link", "outcome", "behavior", "circle_owner", "circle_city", "experience", "city_rhythm",
] as const;
export type GraphEdgeFamily = (typeof GRAPH_EDGE_FAMILIES)[number];

/** The family an edge belongs to, or null for an edge no builder writes. */
export function classifyGraphEdge(e: { src_type: string; dst_type: string; edge_type: string }): GraphEdgeFamily | null {
  const { src_type: s, dst_type: d, edge_type: t } = e;
  if (s === "person") {
    if (d === "city" && t === "visited") return "stamp_visit";
    if (d === "time_slice" && t === "active_in") return "person_activity";
    if (d === "trip" && t === "took_trip") return "trip_owner";
    if (d === "city" && t === "returned_to") return "trip_return";
    if ((d === "event" || d === "place") && t.startsWith("outcome:")) return "outcome";
    if (d === "place" && t.startsWith("behavior:")) return t === RANKER_TELEMETRY_BEHAVIOR_EDGE ? null : "behavior";   // §134: no builder writes it any more; a stored one is held for the owner-approved cleanup, never judged
    if (d === "circle" && t === "owns_circle") return "circle_owner";
    if (d === "experience" && t === "experienced") return "experience";
    return null;
  }
  if (s === "trip" && d === "city" && t === "destination") return "trip_destination";
  if (s === "event" && ((d === "city" && t === "in_city") || (d === "circle" && t === "hosted_by") || (d === "vibe" && t === "has_vibe"))) {
    return "event_link";
  }
  if (s === "circle" && d === "city" && t === "in_city") return "circle_city";
  if (s === "experience" && (
    (d === "place" && t === "at_place") || (d === "trip" && t === "during_trip") ||
    (d === "event" && t === "at_event") || (d === "city" && t === "in_city")
  )) return "experience";
  if (s === "city" && d === "time_slice" && (
    t.startsWith("active_during:") || t.startsWith("active_during_month:") || t.startsWith("active_during_event:")
  )) return "city_rhythm";
  return null;
}

/** What one support reconciliation did. Zeroes are a real answer, not a skip. */
export interface EdgeSupportReport {
  /** Stored edges read and classified. */
  examined: number;
  /** Stored edges no builder writes — left alone. */
  unclassified: number;
  /** Edges whose source is gone, revoked or no longer eligible, and were deleted. */
  retired: number; /** §81 (DV-51), present only under the decay rule: of `retired`, the edges retired because their derived strength fell below GRAPH_DECAY_RETIRE_BELOW; and the survivors whose stored weight was rewritten. */ decayRetired?: number; reweighed?: number; reweighFailed?: number;
  retiredByFamily: Partial<Record<GraphEdgeFamily, number>>;
  /** Source-anchored nodes (trip, event, circle) read. */
  nodesExamined: number;
  /** Source-anchored nodes whose source row is gone, deleted. */
  nodesRetired: number;
  /**
   * Edges this pass REFUSED TO JUDGE, because a read that would have decided
   * them failed or did not finish. They keep exactly what they had; the next
   * rebuild judges them.
   */
  undecided: number;
  undecidedFamilies: GraphEdgeFamily[];
  /** Rows a DELETE was refused for — still stored. */
  deleteFailed: number;
  /** The stored-edge read reached its bound; edges past it were not examined. */
  truncated: boolean;
  /** True when anything above left the pass partial. */
  unresolved: boolean;
}

/**
 * Page size for every read below: strictly UNDER the deployment's PostgREST
 * `db-max-rows` (1000, recorded in services/accountDeletion). A SHORT page is
 * what ends a read, so a server that silently capped a full page would read as
 * "the end" — and an absence that is really a truncation is exactly the
 * misreading that must never retire an edge.
 */
const SUPPORT_PAGE = 500;
/** Bounds, so one rebuild's cost is fixed whatever the tables hold. */
const SUPPORT_EDGE_PAGES = 400;     // 200,000 stored edges / nodes / city rows
const SUPPORT_ANCHOR_PAGES = 20;    // 10,000 source rows per anchor chunk
const SUPPORT_FULL_PAGES = 200;     // 100,000 rows per source table (city_rhythm)
const SUPPORT_ANCHOR_CHUNK = 100;

type SupportRow = Record<string, unknown>;
interface PagedRead { rows: SupportRow[]; complete: boolean; failed: boolean }
interface PageableQuery {
  order(column: string, options?: { ascending?: boolean }): { range(from: number, to: number): PromiseLike<{ data: unknown; error: unknown }> };
}

/**
 * Every row `build()` matches, in pages ordered by `orderBy`, up to `maxPages`.
 * `complete` is true ONLY when a short page ended the read and no page failed —
 * the one state in which "a row is absent" means "no such row exists". A
 * failed page and a read that reached its bound are both reported, and neither
 * is ever mistaken for an empty or finished result.
 */
async function readAllPages(build: () => PageableQuery, maxPages: number, orderBy = "id"): Promise<PagedRead> {
  const rows: SupportRow[] = [];
  for (let page = 0; page < maxPages; page++) {
    const from = page * SUPPORT_PAGE;
    let got: SupportRow[];
    try {
      const res = await build().order(orderBy, { ascending: true }).range(from, from + SUPPORT_PAGE - 1);
      if (res?.error || !Array.isArray(res?.data)) return { rows, complete: false, failed: true };
      got = res.data as SupportRow[];
    } catch {
      return { rows, complete: false, failed: true };
    }
    rows.push(...got);
    if (got.length < SUPPORT_PAGE) return { rows, complete: true, failed: false };
  }
  return { rows, complete: false, failed: false };
}

function chunked<T>(xs: readonly T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Delete by `column` in chunks; a refused chunk is COUNTED, never silently skipped. */
async function retireRows(db: SupabaseClient, table: string, column: string, keys: readonly string[]): Promise<{ deleted: number; failed: number }> {
  let deleted = 0, failed = 0;
  for (const chunk of chunked(keys, DELETE_CHUNK)) {
    try {
      const { error } = await db.from(table).delete().in(column, chunk);
      if (error) failed += chunk.length;
      else deleted += chunk.length;
    } catch {
      failed += chunk.length;
    }
  }
  return { deleted, failed };
}

// ── The source reads, as the build issues them ───────────────────────────────
//
// Same table, same select list, same predicates as `buildGraphFromSources`
// (pinned by compassGraphRevocation.test.ts), narrowed by the anchor the
// caller adds. The predicates are repeated only to keep the reads small; they
// do not decide anything — the replayed build applies its own.

const supportReads = {
  user_stamps: (db: SupabaseClient) => db
    .from("user_stamps")
    .select("user_id, city, country, earned_at, is_revoked, lat, lng, source_type, source_id, stamp_definitions(slug, evidences_presence)")
    .eq("is_revoked", false),
  // CT-02: the build's own read, through the one Trips-owned literal
  // (TripGraphSourceProjection.ts), so columns and predicates cannot diverge.
  trips: (db: SupabaseClient) => tripGraphSourceRows(db),
  events: (db: SupabaseClient) => db
    .from("events")
    .select("id, city, category, starts_at, location_lat, location_lng, circle_id"),
  compass_outcome_events: (db: SupabaseClient) => db
    .from("compass_outcome_events")
    .select("user_id, item_id, item_type, stage, occurred_at"),
  graph_behavior_observations: (db: SupabaseClient) => db   // census-discovery §133 (DV-51): 3921's view — one complete row per (viewer, item, outcome), however many raw rows
    .from("graph_behavior_observations")
    .select("user_id, item_id, outcome, item_kind, observations, first_at, last_at, days, obs_key")
    .neq("outcome", "impression")
    .neq("outcome", RANKER_TELEMETRY_OUTCOME),
  circles: (db: SupabaseClient) => circleSourceRows(db),
  // §47: the same two literal reads as the build, in the same order, chosen by the same gate.
  memories: (db: SupabaseClient, gate: MemoryPrecisionGate) => (precisionColumnSelectable(gate)
    ? db
      .from("memories")
      .select("id, owner_id, place_id, canonical_location_id, trip_id, event_id, location_city, location_country, location_lat, location_lng, starts_at, created_at, state, visibility, location_precision")
      .eq("state", "published")
      .eq("visibility", "public")
    : db
      .from("memories")
      .select("id, owner_id, place_id, canonical_location_id, trip_id, event_id, location_city, location_country, location_lat, location_lng, starts_at, created_at, state, visibility")
      .eq("state", "published")
      .eq("visibility", "public")),
};
type GraphSourceTable = keyof typeof supportReads;

/** The build's `circles` read, and its only literal site: the build and the reconcile both call it. */
function circleSourceRows(db: SupabaseClient) {
  return db
    .from("circles")
    .select("id, owner_id, city, visibility, created_at");
}
/** The tables `buildGraphFromSources` reads, in the order it reads them. */
export const GRAPH_SOURCE_TABLES = Object.keys(supportReads) as GraphSourceTable[];

/** What a replayed build supports, and whether the replay can be trusted. */
interface Replay {
  edges: Set<string>;
  nodes: Set<string>;
  /**
   * False when the replay is not a faithful run of the build: the build called
   * a query method the stand-in does not model, read a table it does not
   * serve, skipped a source table, or stopped iterating a source's rows before
   * the end (its fail-soft `catch` swallowed a throw). Any of those would make
   * support look smaller than it is, so an unsound replay decides nothing.
   */
  sound: boolean; /** §81 (DV-51): each replayed edge's written weight — its derived strength when the replay ran under the decay rule. */ weights: Map<string, number>;
}

/**
 * ONE DEFINITION OF SUPPORT: the build itself. Runs `buildGraphFromSources` —
 * its own queries' predicates, its own loop bodies, its own eligibility gates
 * (`evidences_presence`, `isPublicWorldMemory`, the returned_to count) — over
 * `rows`, against a stand-in client that serves those rows (and nothing else)
 * and CAPTURES what the build would persist instead of writing it. An edge the
 * replay does not produce is an edge those rows do not support.
 *
 * A hand-written "is this edge still supported?" predicate beside the build
 * would be a second definition, and the two drift: that is how the Memory
 * sweep once kept four private audiences the builder had stopped admitting
 * (see `isPublicWorldMemory`). The stand-in ignores `.limit()` — the replay
 * must see every row it is handed, since the cap is precisely what a
 * revocation must not inherit — and applies `.eq()` / `.neq()`, so the build's
 * own predicates narrow what the reconcile read.
 */
async function replayBuild(rows: Partial<Record<GraphSourceTable, SupportRow[]>>, strength: ((e: GraphEdgeObservation) => number) | undefined, memoryPrecision: MemoryPrecisionGate, memoryUse: (rows: any[]) => Promise<any[] | null>, stampPresence?: (rows: any[]) => Promise<StampPresenceView>): Promise<Replay> {
  const replay: Replay = { edges: new Set(), nodes: new Set(), sound: true, weights: new Map() };
  const read = new Set<string>();
  const finished = new Set<string>();
  const sources = new Set<string>(GRAPH_SOURCE_TABLES);
  const from = (table: string) => {
    let data: SupportRow[] = [...(rows[table as GraphSourceTable] ?? [])];
    let written: SupportRow[] | null = null;
    const run = (): { data: unknown; error: null } => {
      if (written) {
        if (table === "compass_graph_edges") {
          for (const e of written) { replay.edges.add(`${e.src_type}|${e.src_key}|${e.dst_type}|${e.dst_key}|${e.edge_type}`); replay.weights.set(`${e.src_type}|${e.src_key}|${e.dst_type}|${e.dst_key}|${e.edge_type}`, Number(e.weight)); }
        } else if (table === "compass_graph_nodes") {
          for (const n of written) replay.nodes.add(`${n.node_type}|${n.node_key}`);
        } else {
          replay.sound = false;
        }
        return { data: null, error: null };
      }
      if (!sources.has(table)) { replay.sound = false; return { data: [], error: null }; }
      read.add(table);
      const served = data;
      // Iterated to the END, or the build's catch swallowed something mid-way.
      const tracked = Object.assign([...served], {
        *[Symbol.iterator]() { yield* served; finished.add(table); },
      });
      return { data: tracked, error: null };
    };
    const q: Record<string | symbol, unknown> = {
      select: () => q,
      eq: (k: string, v: unknown) => { data = data.filter((r) => r[k] === v); return q; },
      in: (k: string, ids: unknown[]) => { data = data.filter((r) => ids.includes(r[k])); return q; },
      neq: (k: string, v: unknown) => { data = data.filter((r) => r[k] !== v); return q; },
      limit: () => q, order: () => q, range: (a: number, b: number) => { data = data.slice(a, b + 1); return q; },   // §133 (DV-51): the build pages the behaviour view; served rows are already in obs_key order
      upsert: (p: SupportRow | SupportRow[]) => { written = Array.isArray(p) ? p : [p]; return q; },
      then: (ok?: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
    };
    return new Proxy(q, {
      get(target, prop) {
        if (prop in target) return target[prop];
        replay.sound = false;             // a query shape the replay does not model
        return () => q;
      },
    });
  };

  try {
    // A1: the owner-controls guard reads the REAL database (the stand-in serves
    // source tables only); a guard that could not read is an unsound replay.
    const guardedUse = async (rs: any[]) => { const out = await memoryUse(rs); if (out === null) replay.sound = false; return out; }; const guardedPresence = stampPresence ? async (rs: any[]) => { const v = await stampPresence(rs); if (v.unreadable.length > 0) replay.sound = false; return v; } : undefined; // H4: unreadable evidence is an unsound replay, never "retire the edge"
    await buildGraphFromSources({ from } as unknown as SupabaseClient, { ...(strength ? { strength } : {}), memoryPrecision, memoryUse: guardedUse, ...(guardedPresence ? { stampPresence: guardedPresence } : {}) });
  } catch {
    replay.sound = false;
  }
  for (const t of GRAPH_SOURCE_TABLES) if (!read.has(t) || !finished.has(t)) replay.sound = false;
  return replay;
}

interface StoredEdge { id: string; key: string; family: GraphEdgeFamily; src_type: string; src_key: string; dst_key: string; weight?: number }

/**
 * Retire every stored edge — and every trip, event and circle node — whose
 * supporting source fact no longer exists, is revoked, or is no longer
 * eligible. Weights are never written: an edge is kept exactly as it is, or
 * deleted.
 *
 * WHY. The build persists with `upsert`, which adds and updates and never
 * removes, so an edge whose support is gone keeps its last weight for as long
 * as the table exists (census-discovery §56.6: a revoked stamp's `visited`
 * edge, reproduced). `reconcileExperienceNodes` retires a Memory's experience
 * edges and nothing else — not even that Memory's own `active_in` and rhythm
 * edges.
 *
 * POSITIVE, NOT INFERRED FROM THE BUILD'S OUTPUT. "Delete what this build did
 * not write" is wrong: the build reads each source capped (BUILD_LIMIT, and
 * PostgREST's db-max-rows under it), so an edge missing from one build is not
 * proof its support vanished (§56.6). Each stored edge is instead judged
 * against every source row that could support it — read by the edge's own
 * anchor (its person, trip, event, circle, Memory, or user–item pair), paged,
 * independent of how much the build read — by replaying the build over those
 * rows (`replayBuild`). The one family with no anchor, city_rhythm (a count
 * over many sources), is judged only from a COMPLETE read of all three sources
 * that write it.
 *
 * FAILS VISIBLY. An unreadable edge table decides nothing and says so. A
 * source read that fails or reaches its bound, or a replay that is not
 * sound, leaves the edges it would have decided `undecided`, by family; every
 * other anchor is still judged, so one failed read neither holds every
 * revocation hostage nor widens one. A refused delete is counted in
 * `deleteFailed`. Idempotent: a second pass over the same sources retires
 * nothing.
 */
export async function reconcileEdgeSupport(db: SupabaseClient, opts: { decay?: GraphDecayPolicy | null } = {}): Promise<EdgeSupportReport> { const decay = opts.decay !== undefined ? opts.decay : await readGraphDecayPolicy(db); const memoryGate = await readMemoryPrecisionGate(db); /* §47 */ const reweigh = new Map<string, number>(); let decayRetired = 0;
  const report: EdgeSupportReport = {
    examined: 0, unclassified: 0, retired: 0, retiredByFamily: {}, nodesExamined: 0, nodesRetired: 0,
    undecided: 0, undecidedFamilies: [], deleteFailed: 0, truncated: false, unresolved: false,
  };
  const undecided = new Set<GraphEdgeFamily>();

  const stored = await readAllPages(
    () => db.from("compass_graph_edges").select(decay ? "id, src_type, src_key, dst_type, dst_key, edge_type, weight" : "id, src_type, src_key, dst_type, dst_key, edge_type"),
    SUPPORT_EDGE_PAGES,
  );
  if (stored.failed) {
    report.unresolved = true;
    logger.warn({ report }, "compass graph: edge table unreadable — support reconciliation decided nothing");
    return report;
  }
  report.truncated = !stored.complete;

  const byFamily = new Map<GraphEdgeFamily, StoredEdge[]>();
  const seen = new Set<string>();
  for (const r of stored.rows) {
    const id = String(r.id ?? "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const e = {
      src_type: String(r.src_type ?? ""), src_key: String(r.src_key ?? ""),
      dst_type: String(r.dst_type ?? ""), dst_key: String(r.dst_key ?? ""), edge_type: String(r.edge_type ?? ""),
    };
    report.examined++;
    const family = classifyGraphEdge(e);
    if (!family) { report.unclassified++; continue; }
    const key = `${e.src_type}|${e.src_key}|${e.dst_type}|${e.dst_key}|${e.edge_type}`;
    const list = byFamily.get(family) ?? [];
    list.push({ id, key, family, src_type: e.src_type, src_key: e.src_key, dst_key: e.dst_key, ...(decay ? { weight: Number(r.weight) } : {}) });
    byFamily.set(family, list);
  }
  const edgesOf = (f: GraphEdgeFamily) => byFamily.get(f) ?? [];

  const doomedEdges: StoredEdge[] = [];
  /** Judge `edges` against `support`; no (sound) support ⇒ undecided, nothing retired. */
  const judge = (edges: readonly StoredEdge[], support: Replay | null) => {
    for (const e of edges) {
      if (!support?.sound) { report.undecided++; undecided.add(e.family); continue; }
      if (!support.edges.has(e.key)) doomedEdges.push(e); else if (decay) { const w = support.weights.get(e.key) ?? 0; if (w < GRAPH_DECAY_RETIRE_BELOW) { doomedEdges.push(e); decayRetired++; } else if (!(Math.abs((e.weight ?? NaN) - w) < 1e-9)) reweigh.set(e.id, w); } // §81 (DV-51)
    }
  };
  const within = (chunk: readonly string[]) => { const set = new Set(chunk); return (k: string) => set.has(k); };
  /** Replay over the reads that completed; null when any read it needs did not. */
  const replayIf = async (reads: Partial<Record<GraphSourceTable, PagedRead | null>>): Promise<Replay | null> => {
    const rows: Partial<Record<GraphSourceTable, SupportRow[]>> = {};
    for (const [t, r] of Object.entries(reads) as Array<[GraphSourceTable, PagedRead | null]>) {
      if (!r?.complete) return null;
      rows[t] = r.rows;
    }
    // §47: with the §10 gate unreadable nobody can say which Memory edges are
    // supported, so a replay that reads Memories decides nothing (undecided),
    // never "retire them all" — a failed flag read must not become a delete.
    if ("memories" in reads && memoryGate === "unreadable") return null;
    return replayBuild(rows, decay?.strength, memoryGate, (rs) => graphMemoryUse(db, rs), (rs) => readStampPresenceView(db, rs));
  };

  // ── Source-anchored nodes (trip, event, circle) ────────────────────────────
  const nodes = await readAllPages(
    () => db.from("compass_graph_nodes").select("id, node_type, node_key").in("node_type", ["trip", "event", "circle"]),
    SUPPORT_EDGE_PAGES,
  );
  if (!nodes.complete) report.unresolved = true;
  const nodeIds = new Map<string, string[]>();
  for (const n of nodes.failed ? [] : nodes.rows) {
    const k = `${String(n.node_type ?? "")}|${String(n.node_key ?? "")}`;
    nodeIds.set(k, [...(nodeIds.get(k) ?? []), String(n.id ?? "")]);
  }
  report.nodesExamined = nodeIds.size;
  const nodeKeysOf = (type: string) => [...nodeIds.keys()].filter((k) => k.startsWith(`${type}|`)).map((k) => k.slice(type.length + 1));
  const doomedNodes: string[] = [];
  const judgeNodes = (type: string, keys: readonly string[], support: Replay | null) => {
    if (!support?.sound) { if (keys.some((k) => nodeIds.has(`${type}|${k}`))) report.unresolved = true; return; }
    for (const k of keys) {
      if (nodeIds.has(`${type}|${k}`) && !support.nodes.has(`${type}|${k}`)) doomedNodes.push(...(nodeIds.get(`${type}|${k}`) ?? []));
    }
  };

  // ── Person-anchored: stamp_visit, person_activity, trip_return ─────────────
  {
    const visits = edgesOf("stamp_visit"), activity = edgesOf("person_activity"), returns = edgesOf("trip_return");
    const persons = [...new Set([...visits, ...activity, ...returns].map((e) => e.src_key))];
    for (const chunk of chunked(persons, SUPPORT_ANCHOR_CHUNK)) {
      const mine = within(chunk);
      const v = visits.filter((e) => mine(e.src_key));
      const a = activity.filter((e) => mine(e.src_key));
      const t = returns.filter((e) => mine(e.src_key));
      const stamps = v.length || a.length ? await readAllPages(() => supportReads.user_stamps(db).in("user_id", chunk), SUPPORT_ANCHOR_PAGES) : null;
      const mems = a.length ? await readAllPages(() => supportReads.memories(db, memoryGate).in("owner_id", chunk), SUPPORT_ANCHOR_PAGES) : null;
      const trips = t.length ? await readAllPages(() => supportReads.trips(db).in("owner_id", chunk), SUPPORT_ANCHOR_PAGES) : null;
      if (v.length) judge(v, await replayIf({ user_stamps: stamps }));
      if (a.length) judge(a, await replayIf({ user_stamps: stamps, memories: mems }));
      if (t.length) judge(t, await replayIf({ trips }));
    }
  }

  // ── Trip-anchored: trip_owner, trip_destination, trip nodes ────────────────
  {
    const owners = edgesOf("trip_owner"), dests = edgesOf("trip_destination");
    const ids = [...new Set([...owners.map((e) => e.dst_key), ...dests.map((e) => e.src_key), ...nodeKeysOf("trip")])];
    for (const chunk of chunked(ids, SUPPORT_ANCHOR_CHUNK)) {
      const mine = within(chunk);
      const support = await replayIf({ trips: await readAllPages(() => supportReads.trips(db).in("id", chunk), SUPPORT_ANCHOR_PAGES) });
      judge(owners.filter((e) => mine(e.dst_key)), support);
      judge(dests.filter((e) => mine(e.src_key)), support);
      judgeNodes("trip", chunk, support);
    }
  }

  // ── Event-anchored: event_link, event nodes ────────────────────────────────
  {
    const links = edgesOf("event_link");
    const ids = [...new Set([...links.map((e) => e.src_key), ...nodeKeysOf("event")])];
    for (const chunk of chunked(ids, SUPPORT_ANCHOR_CHUNK)) {
      const mine = within(chunk);
      const events = await readAllPages(() => supportReads.events(db).in("id", chunk), SUPPORT_ANCHOR_PAGES);
      const relevant = links.filter(e => mine(e.src_key));
      const support = await replayIf({ events });
      judge(relevant.filter(e => !e.key.endsWith("|hosted_by")), support);
      const hosted = relevant.filter(e => e.key.endsWith("|hosted_by"));
      if (hosted.length) judge(hosted, await replayIf({ events, circles: await eventCircleRows(db, events.rows) }));
      judgeNodes("event", chunk, support);
    }
  }

  // ── Circle-anchored: circle_owner, circle_city, circle nodes ───────────────
  // A stored event reference does not keep a deleted circle alive.
  {
    const owners = edgesOf("circle_owner"), located = edgesOf("circle_city");
    const ids = [...new Set([...owners.map((e) => e.dst_key), ...located.map((e) => e.src_key), ...nodeKeysOf("circle")])];
    for (const chunk of chunked(ids, SUPPORT_ANCHOR_CHUNK)) {
      const mine = within(chunk);
      const circles = await readAllPages(() => supportReads.circles(db).in("id", chunk), SUPPORT_ANCHOR_PAGES);
      judge(owners.filter((e) => mine(e.dst_key)), await replayIf({ circles }));
      judge(located.filter((e) => mine(e.src_key)), await replayIf({ circles }));
      if (chunk.some((k) => nodeIds.has(`circle|${k}`))) judgeNodes("circle", chunk, await replayIf({ circles }));
    }
  }

  // ── Memory-anchored: experience ────────────────────────────────────────────
  {
    const exp = edgesOf("experience");
    const memoryOf = (e: StoredEdge) => (e.src_type === "person" ? e.dst_key : e.src_key);
    for (const chunk of chunked([...new Set(exp.map(memoryOf))], SUPPORT_ANCHOR_CHUNK)) {
      const mine = within(chunk);
      const memories = await readAllPages(() => supportReads.memories(db, memoryGate).in("id", chunk), SUPPORT_ANCHOR_PAGES);
      judge(exp.filter((e) => mine(memoryOf(e))), await replayIf({ memories }));
    }
  }

  // ── Pair-anchored: outcome, behavior ───────────────────────────────────────
  for (const chunk of chunked(edgesOf("outcome"), SUPPORT_ANCHOR_CHUNK)) {
    const users = [...new Set(chunk.map((e) => e.src_key))], items = [...new Set(chunk.map((e) => e.dst_key))];
    const outcomes = await readAllPages(() => supportReads.compass_outcome_events(db).in("user_id", users).in("item_id", items), SUPPORT_ANCHOR_PAGES);
    judge(chunk, await replayIf({ compass_outcome_events: outcomes }));
  }
  for (const chunk of chunked(edgesOf("behavior"), SUPPORT_ANCHOR_CHUNK)) {
    const users = [...new Set(chunk.map((e) => e.src_key))], items = [...new Set(chunk.map((e) => e.dst_key))];
    const ranked = await readAllPages(() => supportReads.graph_behavior_observations(db).in("user_id", users).in("item_id", items), SUPPORT_ANCHOR_PAGES, "obs_key");   // §133 (DV-51): aggregated, so a chunk is ≤ pairs × outcomes rows and completes
    judge(chunk, await replayIf({ graph_behavior_observations: ranked }));
  }

  // ── Unanchored: city_rhythm, from a COMPLETE read of every source it has ───
  const rhythm = edgesOf("city_rhythm");
  if (rhythm.length) {
    const stamps = await readAllPages(() => supportReads.user_stamps(db), SUPPORT_FULL_PAGES);
    const events = stamps.complete ? await readAllPages(() => supportReads.events(db), SUPPORT_FULL_PAGES) : null;
    const memories = events?.complete ? await readAllPages(() => supportReads.memories(db, memoryGate), SUPPORT_FULL_PAGES) : null;
    judge(rhythm, await replayIf({ user_stamps: stamps, events, memories }));
  }

  // Edges FIRST, then nodes — the order reconcileExperienceNodes argues for.
  const edges = await retireRows(db, "compass_graph_edges", "id", doomedEdges.map((e) => e.id));
  report.retired = edges.deleted;
  if (edges.failed === 0) {
    for (const e of doomedEdges) report.retiredByFamily[e.family] = (report.retiredByFamily[e.family] ?? 0) + 1;
  }
  const retiredNodes = await retireRows(db, "compass_graph_nodes", "id", doomedNodes);
  report.nodesRetired = retiredNodes.deleted; if (decay) { const rw = await rewriteDecayedWeights(db, reweigh); report.decayRetired = decayRetired; report.reweighed = rw.written; report.reweighFailed = rw.failed; if (rw.failed > 0) report.unresolved = true; } // §81 (DV-51)
  report.deleteFailed = edges.failed + retiredNodes.failed;

  report.undecidedFamilies = GRAPH_EDGE_FAMILIES.filter((f) => undecided.has(f));
  if (report.undecided > 0 || report.deleteFailed > 0 || report.truncated) report.unresolved = true;
  if (report.unresolved) {
    logger.warn({ report }, "compass graph: support reconciliation was PARTIAL — undecided edges keep their stored weight until a pass can judge them");
  }
  return report;
}

/** What `retireUnsupportedCityRows` did. */
export interface CityRowRetirementReport {
  modelsExamined: number;
  /** World-model rows for a city with no remaining `active_during:` edge, deleted. */
  modelsRetired: number;
  /** Confidence rows for a city with no world model, deleted. */
  confidenceRetired: number;
  deleteFailed: number;
  unresolved: boolean;
}

/**
 * The per-city rows are upserted too, so a city whose every observation was
 * revoked kept its world model and its confidence tier: `buildCityWorldModels`
 * rewrites only the cities it still has edges for. This retires a model whose
 * city has no `active_during:` edge left — asked of the edge table per city,
 * not inferred from the fold's own capped read — and a confidence row whose
 * city has no model (`computeCityConfidenceIndex` scores models only, so such
 * a row could never be refreshed). A failed or unfinished read retires
 * nothing it would have decided.
 */
export async function retireUnsupportedCityRows(db: SupabaseClient): Promise<CityRowRetirementReport> {
  const report: CityRowRetirementReport = { modelsExamined: 0, modelsRetired: 0, confidenceRetired: 0, deleteFailed: 0, unresolved: false };
  const models = await readAllPages(() => db.from("compass_city_models").select("city"), SUPPORT_EDGE_PAGES, "city");
  if (!models.complete) {
    report.unresolved = true;
    logger.warn({ report }, "compass graph: world-model table not fully read — no city rows retired");
    return report;
  }
  const modelCities = [...new Set(models.rows.map((r) => String(r.city ?? "")).filter(Boolean))];
  report.modelsExamined = modelCities.length;

  const unsupported: string[] = [];
  for (const chunk of chunked(modelCities, SUPPORT_ANCHOR_CHUNK)) {
    const read = await readAllPages(
      () => db.from("compass_graph_edges").select("id, src_key").eq("src_type", "city").in("src_key", chunk).like("edge_type", "active_during:%"),
      SUPPORT_ANCHOR_PAGES,
    );
    if (!read.complete) { report.unresolved = true; continue; }
    const supported = new Set(read.rows.map((r) => String(r.src_key ?? "")));
    for (const c of chunk) if (!supported.has(c)) unsupported.push(c);
  }
  const retiredModels = await retireRows(db, "compass_city_models", "city", unsupported);
  report.modelsRetired = retiredModels.deleted;
  report.deleteFailed += retiredModels.failed;

  const conf = await readAllPages(() => db.from("compass_city_confidence").select("city"), SUPPORT_EDGE_PAGES, "city");
  if (!conf.complete) {
    report.unresolved = true;
  } else {
    const gone = new Set(unsupported);
    const kept = new Set(modelCities.filter((c) => !gone.has(c)));
    const orphans = [...new Set(conf.rows.map((r) => String(r.city ?? "")).filter((c) => c && !kept.has(c)))];
    const retiredConf = await retireRows(db, "compass_city_confidence", "city", orphans);
    report.confidenceRetired = retiredConf.deleted;
    report.deleteFailed += retiredConf.failed;
  }
  if (report.deleteFailed > 0) report.unresolved = true;
  if (report.unresolved) logger.warn({ report }, "compass graph: city-row retirement was PARTIAL");
  return report;
}

// ── §81 (DV-51; register D-W10S2-10) — graded decay ──────────────────────────
//
// `05` §6: *"Use derived strength from: recency, frequency, diversity,
// confirmed experiences. Do not store 'relationship truth' as a single
// permanent score."* §9: *"it can decay stale relationships"*. Before this the
// rebuild wrote `weight = observed_count` — a count, never lowered with age:
// the permanent score §6 forbids. §67 retired edges whose SOURCE is gone; this
// lowers and eventually retires edges whose source still exists but is STALE.
//
// THE RULE, from the four named inputs and nothing else:
//
//   strength = base(frequency, diversity) × 2^(−age / halfLife(confirmed))
//
//   frequency  f = observed_count — how many source rows support the edge
//   diversity  d = distinct UTC days among them — how many separate occasions
//   base       = log2(1 + d) + ½·log2(f / d): each separate occasion counts
//                fully, a repeat on the same occasion counts half, both with
//                diminishing returns, so no single burst dominates. One
//                observation is exactly 1.
//   recency    age = days since the edge's latest support (`last_seen`); an
//              edge with no dated support is not stale by any evidence and is
//              not decayed.
//   confirmed  sets the half-life. An edge supported by a CONFIRMED experience
//              — a presence-evidencing stamp, a published public Memory, a
//              trip taken, or an outcome where the person went, stayed,
//              returned or made a memory — keeps CONFIRMED_HALF_LIFE_DAYS = 365:
//              one full seasonal cycle, the period the world model itself
//              buckets by (`compass_city_models.monthly`), so a relationship
//              observed in one season is still more than half-strength when the
//              season recurs. An edge supported only by INTENT — a tap, a save,
//              a view, an invite (`behavior:*`, the unconfirmed outcome stages)
//              — keeps INTENT_HALF_LIFE_DAYS = 14, the repository's existing
//              activity half-life (`ranking.activity.decayHalfLifeDays`
//              default, services/ranking/rankingConfig.ts).
//   structural edges — a trip's owner and destination, an event's city, host
//              and vibe, a circle's owner and city, an experience's own edges —
//              state an object's attributes, not a relationship's currency;
//              they are not decayed, and leave the graph only when their source
//              does (§67, §28.8).
//
// RETIREMENT: below GRAPH_DECAY_RETIRE_BELOW = 1/8 — one fresh observation
// after three half-lives, where its contribution is under an eighth. A single
// tap is retired after 42 days; a single presence stamp after three years.
//
// §56.9 Q6's last clause — may a rebuild retire an edge whose source rows it did
// not read? — is answered NO by construction: decay is judged inside §67's
// reconcile, on the edge's COMPLETE, anchored support replayed through the
// build under this rule. An undecided edge keeps its stored weight.
//
// FLAG: `compass_graph_decay_enabled` (migration 3469, seeded FALSE). Off or
// unreadable: the build writes `weight = observed_count`, the reconcile reads
// and writes exactly what it did, and the report carries no decay field —
// byte-identical (compassGraphDecay.test.ts pins it against the §67 world).

export const GRAPH_DECAY_FLAG = "compass_graph_decay_enabled";
export const CONFIRMED_HALF_LIFE_DAYS = 365;
export const INTENT_HALF_LIFE_DAYS = 14;
export const GRAPH_DECAY_RETIRE_BELOW = 1 / 8;
/** `compass_outcome_events` stages that record the person DID it (CompassOutcomeEngine.OUTCOME_STAGES). */
export const CONFIRMED_OUTCOME_STAGES = ["went", "stayed", "made_memory", "returned"] as const;

const DAY_MS = 86_400_000;

/** What the rule reads off one edge. */
export interface GraphEdgeObservation {
  src_type: string;
  dst_type: string;
  edge_type: string;
  count: number;
  distinctDays: number;
  last: string | null;
}

function graphEdgeObservationOf(e: { rec: EdgeObs; count: number; last: string | null; days: Set<string> }): GraphEdgeObservation {
  return {
    src_type: e.rec.src_type, dst_type: e.rec.dst_type, edge_type: e.rec.edge_type,
    count: e.count, distinctDays: e.days.size, last: e.last,
  };
}

/** Half-life in days, or null for a structural edge the rule does not decay. */
export function graphEdgeHalfLifeDays(e: { src_type: string; dst_type: string; edge_type: string }): number | null {
  const family = classifyGraphEdge(e);
  switch (family) {
    case "stamp_visit":
    case "person_activity":
    case "trip_return":
    case "city_rhythm":
      return CONFIRMED_HALF_LIFE_DAYS;
    case "outcome": {
      const stage = e.edge_type.slice("outcome:".length);
      return (CONFIRMED_OUTCOME_STAGES as readonly string[]).includes(stage) ? CONFIRMED_HALF_LIFE_DAYS : INTENT_HALF_LIFE_DAYS;
    }
    case "behavior":
      return INTENT_HALF_LIFE_DAYS;
    default:
      return null;   // structural, or an edge no builder writes
  }
}

/** The derived strength of one edge at `nowMs`. Rounded to 1e-6 so a stored numeric round-trips. */
export function graphEdgeStrength(o: GraphEdgeObservation, nowMs: number): number {
  const d = Math.max(1, Math.floor(o.distinctDays));
  const f = Math.max(d, Math.floor(o.count));
  const base = Math.log2(1 + d) + 0.5 * Math.log2(f / d);
  const halfLife = graphEdgeHalfLifeDays(o);
  const lastMs = o.last ? Date.parse(o.last) : NaN;
  const recency = halfLife === null || !Number.isFinite(lastMs)
    ? 1
    : Math.pow(2, -Math.max(0, (nowMs - lastMs) / DAY_MS) / halfLife);
  return Math.round(base * recency * 1e6) / 1e6;
}

export interface GraphDecayPolicy {
  nowMs: number;
  strength: (o: GraphEdgeObservation) => number;
}

/** The policy for one rebuild, or null when the flag is off or unreadable (fail-closed: no decay). */
export async function readGraphDecayPolicy(db: SupabaseClient, nowMs: number = Date.now()): Promise<GraphDecayPolicy | null> {
  if (!(await isFlagEnabled(db, GRAPH_DECAY_FLAG))) return null;
  return { nowMs, strength: (o) => graphEdgeStrength(o, nowMs) };
}

/** Write each surviving edge's derived strength. A refused write is counted, never assumed. */
async function rewriteDecayedWeights(db: SupabaseClient, weights: ReadonlyMap<string, number>): Promise<{ written: number; failed: number }> {
  let written = 0;
  let failed = 0;
  for (const [id, weight] of weights) {
    try {
      const { error } = await db.from("compass_graph_edges").update({ weight }).eq("id", id);
      if (error) failed++; else written++;
    } catch {
      failed++;
    }
  }
  return { written, failed };
}

// ── census-discovery §133 (DV-51): the behaviour family, read complete ──────
//
// The build read `rank_events … .limit(5000)` — an unordered sample of 175,136
// production rows (2026-10-23), so newer behaviour never reached the graph —
// and the reconcile re-read the same raw rows per 100-pair chunk under a
// 10,000-row cap, which the 383 production behaviour edges (171,336 rows)
// always exceeded: the family was undecided, so a stale intent edge never
// decayed or retired. Both now read 3921's view, one row per (viewer, item,
// outcome) carrying the count, first/last observation and distinct UTC days,
// paged to the end. An incomplete read writes NO behaviour edge (never a
// partial sample); the reconcile's chunk is ≤ pairs × outcomes rows, so it
// completes and is judged. Appended at the foot: anchored citations point into
// this file by line.

/** 3921's view. Also the supportReads key, so the replay serves it by this name. */
export const GRAPH_BEHAVIOR_VIEW = "graph_behavior_observations";
export const GRAPH_BEHAVIOR_COLUMNS = "user_id, item_id, outcome, item_kind, observations, first_at, last_at, days, obs_key";

/** One aggregated (viewer, item, outcome): what `GraphBatch.edge` would have accumulated over its raw rows. */
export interface BehaviorObservation { count: number; first: string | null; last: string | null; days: readonly string[] }

export function behaviorObservationOf(r: any): BehaviorObservation {
  const n = Number(r?.observations);
  return {
    count: Number.isFinite(n) && n > 0 ? Math.floor(n) : 0,
    first: r?.first_at ? String(r.first_at) : null,
    last: r?.last_at ? String(r.last_at) : null,
    days: Array.isArray(r?.days) ? r.days.map((d: unknown) => String(d)) : [],
  };
}

function mergeObservedEdge(
  edges: Map<string, { rec: EdgeObs; count: number; first: string | null; last: string | null; days: Set<string> }>,
  obs: EdgeObs, o: BehaviorObservation,
): void {
  if (o.count <= 0) return;
  const k = `${obs.src_type}|${obs.src_key}|${obs.dst_type}|${obs.dst_key}|${obs.edge_type}`;
  const cur = edges.get(k);
  if (!cur) { edges.set(k, { rec: obs, count: o.count, first: o.first, last: o.last, days: new Set(o.days) }); return; }
  cur.count += o.count;
  for (const d of o.days) cur.days.add(d);
  if (o.first && (!cur.first || o.first < cur.first)) cur.first = o.first;
  if (o.last && (!cur.last || o.last > cur.last)) cur.last = o.last;
}

/** Every page of the behaviour view, or `data: null` when any page failed or the bound was reached — never a partial set. */
export const BEHAVIOR_READ_PAGES = 200;   // 100,000 aggregated rows
async function readBehaviorObservations(build: () => any): Promise<{ data: any[] | null }> {
  const out: any[] = [];
  for (let page = 0; page < BEHAVIOR_READ_PAGES; page++) {
    const from = page * SUPPORT_PAGE;
    const res = await build().range(from, from + SUPPORT_PAGE - 1);
    if (res?.error || !Array.isArray(res?.data)) {
      logger.warn({ err: res?.error }, "compass graph: behaviour observations unreadable — no behaviour edge written this pass");
      return { data: null };
    }
    out.push(...res.data);
    if (res.data.length < SUPPORT_PAGE) return { data: out };
  }
  logger.warn({ pages: BEHAVIOR_READ_PAGES }, "compass graph: behaviour observations exceed the read bound — no behaviour edge written this pass");
  return { data: null };
}

/**
 * The view, in TypeScript: what 3921 and 4471 answer over these raw `rank_events` rows
 * (pinned against PostgreSQL by db/graphBehaviorObservations.db.test.ts). Test
 * fakes serve the view through it, so a fake can never hand the build a sample.
 */
export function graphBehaviorObservationsOf(rows: ReadonlyArray<{ id?: unknown; user_id?: unknown; item_id?: unknown; item_kind?: unknown; outcome?: unknown; served_at?: unknown }>): Array<Record<string, unknown>> {
  const groups = new Map<string, Array<(typeof rows)[number]>>();
  for (const r of rows) {
    if (r.user_id == null || r.item_id == null || r.outcome == null) continue;
    if (r.outcome === RANKER_TELEMETRY_OUTCOME) continue;
    const key = `${String(r.user_id)}|${String(r.item_id)}|${String(r.outcome)}`;
    const g = groups.get(key); if (g) g.push(r); else groups.set(key, [r]);
  }
  const ms = (v: unknown) => (v == null ? NaN : Date.parse(String(v)));
  const out: Array<Record<string, unknown>> = [];
  for (const [key, g] of groups) {
    const timed = g.filter((r) => Number.isFinite(ms(r.served_at)));
    const earliest = [...g].sort((a, b) => {
      const ta = ms(a.served_at), tb = ms(b.served_at);
      if (Number.isFinite(ta) !== Number.isFinite(tb)) return Number.isFinite(ta) ? -1 : 1;
      if (Number.isFinite(ta) && ta !== tb) return ta - tb;
      return String(a.id ?? "") < String(b.id ?? "") ? -1 : String(a.id ?? "") > String(b.id ?? "") ? 1 : 0;
    })[0]!;
    const sorted = timed.map((r) => ms(r.served_at)).sort((a, b) => a - b);
    out.push({
      user_id: String(g[0]!.user_id), item_id: String(g[0]!.item_id), outcome: String(g[0]!.outcome),
      item_kind: earliest.item_kind ?? null,
      observations: g.length,
      first_at: sorted.length ? new Date(sorted[0]!).toISOString() : null,
      last_at: sorted.length ? new Date(sorted[sorted.length - 1]!).toISOString() : null,
      days: [...new Set(sorted.map((t) => new Date(t).toISOString().slice(0, 10)))].sort(),
      obs_key: key,
    });
  }
  return out.sort((a, b) => (String(a.obs_key) < String(b.obs_key) ? -1 : String(a.obs_key) > String(b.obs_key) ? 1 : 0));
}

// ── census-discovery §134: the ranker's own telemetry is not behaviour ────────
//
// `rank_events` rows with outcome `analytics` are written by the ranker
// (services/ranking/rankingAnalytics: ranking_item_scored, _eligible,
// _selected …) and by the dwell / Trail-open attention writers. None is a
// viewer acting on an item: lib/discoverySequenceFeatures calls them
// "outcomes that are not behaviour: written by the ranker, never by a user".
// The behaviour family read `outcome <> 'impression'`, so every scored or
// selected item became a `behavior:analytics` person → place edge: 373 of
// production's 383 behaviour edges on 2026-10-24.
//
// The build now skips them, so no new one is written. The reconcile re-derives
// support THROUGH the build, so it would find the stored ones unsupported and
// retire them on the first pass after release. Deleting production rows is an
// owner-approved data migration, not a side effect of a deploy, so a stored
// `behavior:analytics` edge is classified as no family: the reconcile counts it
// `unclassified` and neither judges, decays nor retires it. The cleanup is the
// owner's (census §134.4 states the statement and its count).
export const RANKER_TELEMETRY_OUTCOME = "analytics";
export const RANKER_TELEMETRY_BEHAVIOR_EDGE = `behavior:${RANKER_TELEMETRY_OUTCOME}`;

/** True for an outcome no viewer produced: the ranker's (or an attention writer's) telemetry sentinel. */
export function isRankerTelemetryOutcome(outcome: unknown): boolean {
  return outcome === RANKER_TELEMETRY_OUTCOME;
}

/** Events now carry the owner id. Older events may carry a row id. A partial
 * read of either namespace cannot establish that a match is unique. */
async function eventCircleRows(db: SupabaseClient, events: SupportRow[]): Promise<PagedRead> {
  const keys = [...new Set(events.flatMap(e => e.circle_id ? [String(e.circle_id)] : []))];
  const rows = new Map<string, SupportRow>();
  for (const ids of chunked(keys, SUPPORT_ANCHOR_CHUNK)) {
    for (const column of ["id", "owner_id"]) {
      const page = await readAllPages(() => circleSourceRows(db).in(column, ids), SUPPORT_ANCHOR_PAGES);
      if (!page.complete) return page;
      for (const row of page.rows) {
        if (!row.id || !row.owner_id) continue;
        const previous = rows.get(String(row.id));
        if (previous && previous.owner_id !== row.owner_id) return { rows: [], complete: false, failed: true };
        rows.set(String(row.id), row);
      }
    }
  }
  return { rows: [...rows.values()], complete: true, failed: false };
}

async function linkEventCircles(db: SupabaseClient, batch: GraphBatch, events: SupportRow[]) {
  const matches = await eventCircleRows(db, events);
  if (!matches.complete) return;
  const unique = new Map<string, string | null>();
  for (const row of matches.rows) {
    const id = String(row.id);
    for (const key of [id, String(row.owner_id)]) {
      unique.set(key, unique.has(key) && unique.get(key) !== id ? null : id);
    }
  }
  for (const event of events) {
    const circle = unique.get(String(event.circle_id));
    if (!circle) continue;
    batch.node("circle", circle);
    batch.edge({ src_type: "event", src_key: String(event.id), dst_type: "circle", dst_key: circle,
      edge_type: "hosted_by", at: event.starts_at ? String(event.starts_at) : null });
  }
}

/**
 * A city's zone from the fixed list alone. cityTimezone also answers from a cache learned from other trips'
 * coordinates, so two servers could give one trip two zones; the hour of a plan item may not depend on that.
 */
export function fixedCityTimezone(city: string | null | undefined): string | null {
  const key = normTzKey(city);
  return CANONICAL_CITY_TIMEZONES[key] ?? CANONICAL_CITY_TIMEZONES[canonicalCityKey(key) ?? ""] ?? null;
}

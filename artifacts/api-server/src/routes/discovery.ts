import { discoveryOpenNow, refreshDiscoveryHours } from '../lib/discoveryOpeningHours.js';
/**
 * GET /api/discovery
 *
 * Destination-scoped place discovery backed by Nominatim + Overpass (OSM).
 * No auth required — returns only public place data.
 *
 * Query params:
 *   destination  string  (required) city / area name e.g. "Paris"
 *   category     string  for_you | places | food | nightlife | activities |
 *                        events | beaches | transport   (default: for_you)
 *   radiusKm     number  search radius 1–100 km  (default: 10)
 *   page         number  1-based page (default: 1); PAGE_SIZE=20.  cursor  string  base64url offset — GET /discovery/feed's spelling, decoded by decodeOffset — selecting the same window without the page arithmetic. Additive: `page` is untouched when it is absent, and it takes precedence when both are sent.  RESPONSE (`11` §5 Outputs): `cursor` — base64url offset of the NEXT window, or null at the end of the set; the key is always present, and its value feeds straight back into the `cursor` input above.
 *
 * Response: { places: DiscoveryPlace[], destination: string, total: number }
 *
 *   walk         optional start or prior pageWalk. Use alongside page or cursor.
 *                409 discovery_walk_changed means restart from the first page.
 * Caches results per (destination, category, radiusKm) for 2 hours.
 * Graceful degradation: any network/parse error returns an empty list.
 */

import { randomUUID } from "node:crypto";
import { discoveryPage, discoverySlice } from "../lib/discoveryPageWalk.js";
import { Router } from "express";
import { provenanceStamp } from "../lib/placeProvenance.js";
import { z } from "zod";
import { getServiceClient } from "../lib/supabase"; import { refuseIfTrustRestricted } from "../lib/discoveryTrustGate.js";
import { osmNeighborhood } from "../lib/osmPlaceShape";
import { sendError, requireUser, getGatedUser, rethrowAccountGateRefusal } from "../lib/http";
import { nameVisibilitySet } from "../lib/publicIdentity";
import { buildDiscoveryContext } from "../services/location/DiscoveryLocationContext";
import { loadPreferences } from "../services/location/LocationPermissionService";
import { toCanonicalCategory } from "../lib/placeCategories";
import type { DiscoveryContext, DiscoveryContextMode } from "../services/location/DiscoveryLocationContext";
import { resolveGateAge, type GateAge } from "../lib/gateAge.js";
import { discoveryPlaceToCompassItem } from "../compass/CompassDiscoveryAdapter";
import { getCompassProfile } from "../compass/CompassProfileService";
import { buildCompassContext, defaultSignals } from "../compass/CompassContextEngine";
import { rankItemsForDiscovery } from "../compass/CompassFeedBuilder";
import { fetchUserTimezone, localHourFor, nowUtcInstant } from "../lib/localTime";
import { isEnabled } from "../compass/flags";
import type { RankCandidate, ScoredCandidate } from "../lib/portavaRank";
import { logImpression } from "../lib/rankLog";
import { logDiscoveryServe, DiscoveryServePoint } from "../lib/discoveryServeLog.js";  /* DC-22 — the id the serve log mints is also handed to the client; see newServeExposure at the foot of this file. */  import { stampServedRecommendations, mintServeExposure, exposureForResponse, serveClockOf } from "../lib/discoveryRecommendationRecord.js";  // §48 (P3) — the shared served-recommendation contract
// D11 / `11` §9 — "A failure must not masquerade as success." One vocabulary for
// every Discovery refusal; lib/discoveryRefusal.ts documents why the status stays
// 200 and the named refusal rides inside the existing envelope instead.
import {
  discoveryRefusal,
  sendDiscoveryRefusal,
  logServeUnlessRefused, classifyRefusal, upstreamCall, UpstreamUnavailableError,
} from "../lib/discoveryRefusal.js";  import { discoveryLayoverGate, serveUnderLayoverGate, type DiscoveryLayoverSummary } from "../lib/discoveryLayoverMode.js";  import type { DiscoveryRefusal } from "../lib/discoveryRefusal.js";  // A14 / census-layover §25 L269 — Discovery's Layover mode. Declared on this line, not its own, because docs/ anchors routes/discovery.ts up to :3477 and check:doc-citations re-reads every one of them.
import { resolveDiscoveryEngineMode } from "../lib/discoveryEngineMode.js";
// The PDE ranking pipeline (D5=B, ranking half). portavaRank, the
// DiscoveryRankingService re-rank and the assembly analytics all moved behind
// this module; the route no longer imports them directly, which is what keeps
// "one ranking pipeline in the tree" checkable rather than aspirational.
import { loadPdeViewer, rankForViewer } from "../lib/discoveryPde.js";
import { loadDismissedPlaceIds, withoutDismissed } from "../lib/discoveryDismissed.js"; import { familyOf, rowSpot, withoutSentAway, type Spot } from "../lib/discoverySentAway.js"; import { DISMISSAL_SOURCES, lastingDismissals as everythingSentAway, type LastingDismissals } from "../lib/lastingDismissals.js";
import { logDiscoveryShadowServe } from "../lib/discoveryShadow.js";
import { isInDiscoveryCohort } from "../lib/discoveryCohort.js"; import { recordRankObligation } from "../lib/discoveryStopConditions.js";
import { fetchBlockedSet, submitterIsVisible } from "../lib/blocks.js";
import { pruneAndBound } from "../lib/boundedMapCache.js";
import { createInflightDedup } from "../lib/inflightDedup.js";
import {
  readPlacesFromDb,
  writePlacesToDb,
  readGeocodeFromDb,
  writeGeocodeToDb,
  invalidateDiscoveryCacheForOsmId,
} from "../lib/discoveryPersistentCache";
import {
  fetchEventPostsForDiscovery,
  type DiscoveryEventPost,
} from "../lib/eventPostsDiscovery";
// New-to-Me (§7) + the Discovery memory-consumer (§13): map the served id space
// to the discovery_places.id space place memory keys on, then annotate the served
// page. Additive + fail-safe + flag-gated (memory_projection) — see placeIdBridge.
import { annotateNewToMe, recordDiscoveryAlreadyKnown } from "../lib/placeIdBridge.js";
// Sensing §8 DiscoveryCandidate projection (census-discovery A03/A25). Attached
// to the OUTGOING slice only, behind discovery_candidate_projection_enabled
// (2361, seeded OFF): with the flag off withDiscoveryCandidates returns the very
// array it was handed, so the served JSON is byte-identical.
import { withDiscoveryCandidates } from "../lib/discoveryCandidate.js";
// `06` §5 cache metadata / `01` §7 "Cache B problem" — the five fields a cached
// final order must not be stored without. Built once when the Compass ranker
// returns, stored beside the page, and replayed verbatim on a hit.
import {
  buildRankProvenance,
  candidateSourceMap,
  DISCOVERY_MODEL_VERSION,
  DISCOVERY_FEATURE_VERSION,
  type DiscoveryRankProvenance,
} from "../lib/discoveryRankProvenance.js";
// `04` §5's eighth field. The provenance carries the ranker's own signal keys;
// the exposure record wants `01` §11's vocabulary, and this is the only bridge
// between them — see lib/discoveryReasonCodes.
import { reasonCodesByIdFromProvenance } from "../lib/discoveryReasonCodes.js";
// Sensing §8 live ranking (census-sensing S68/S66/S70/S72). Re-orders the HEAD
// WINDOW of an already-ranked feed on the live claims lib/liveClaimRead serves,
// behind discovery_live_rank_enabled (2850, seeded OFF): with the flag off
// withDiscoveryLiveRank returns the very array it was handed, same reference,
// having read no claim — so the served order and JSON are byte-identical.
import { parseIntentMode, withDiscoveryLiveRank, withDiscoveryLiveSafety } from "../lib/discoveryLiveRankRead.js";
import {
  blockFingerprint, authorizedContextKey, eligibleDbIdSet, withMutedAuthors, withCurrentRows,  // census-discovery §47 — the author policy (mutes, standing) and cache-B row revocation
  cacheBEntryUsable, inactiveSubmitterIds, submitterInGoodStanding, inactiveSubmittersFromEmbed, isAdultOnlyVenue,
  rankVersionKey, discoverySearchCentre,
  CACHE_B_TTL_MS,
} from "../lib/discoveryCacheEligibility.js";
import { logger } from "../lib/logger.js";
import { readDiscoveryProvider } from '../lib/discoveryProviderDeadline.js';

const router = Router();

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const OVERPASS_URL  = "https://overpass-api.de/api/interpreter";
const CACHE_TTL_MS     = 2 * 60 * 60 * 1_000; // 2 hours
const MAX_FETCH        = 60;
const PAGE_SIZE        = 20;

// ── Types ─────────────────────────────────────────────────────────────────────

/** Shape used internally and returned in all API responses. */
export interface DiscoveryPlace extends Partial<VoteRatingAgg> {
  id: string;
  /**
   * Bare public.places uuid when this row came from the canonical table — the id
   * the client needs to open the full place page (/place/<uuid>) with the living
   * surface and Quick Signal capture. Absent for discovery_places/OSM rows.
   */
  canonicalPlaceId?: string | null;
  name: string;
  category: string;
  type: string | null;
  description: string | null;
  distanceKm: number | null;
  /** OSM venue latitude — public data, safe to expose */
  lat: number | null;
  /** OSM venue longitude — public data, safe to expose */
  lng: number | null;
  tags: string[];
  address: string | null;
  /** Neighbourhood label. From OSM `addr:neighbourhood` / `addr:suburb` for OSM
   *  places; the client renders it ahead of `address` on the card. */
  neighborhood?: string | null;
  /**
   * Wikidata entity id (`Q…`) when OSM carries one. Tier 1 CARRIES this; it does
   * not consume it. It is the join key a later Tier 2 step would use to reach
   * free licensed structured data, and it is worthless if discarded here.
   */
  wikidataId?: string | null;
  /**
   * Raw OSM `image` tag, validated as an absolute http(s) URL and nothing more.
   *
   * DELIBERATELY NOT PROMOTED to `headerImageUrl` in Tier 1 step 1. The client's
   * `useFsqPhoto` returns early when a header image is already present, so
   * promoting this value here would silently REPLACE the working FSQ → Google →
   * artwork chain with an unvalidated third-party URL — and a dead URL renders
   * as "this place has no photo", which is indistinguishable from never having
   * resolved one. Precedence and invalidation are ruled to be settled together
   * in the photo-persistence step; this field is what lets that step consider
   * OSM at all.
   */
  osmImageUrl?: string | null;
  website: string | null;
  phone: string | null;
  openingHours: string | null;
  rating: number | null;
  isOpenNow: boolean | null;
  /** Number of times this place has been saved; populated for DB-backed places. */
  savedCount?: number;
  /** Data-source attribution text. Set for FSQ-sourced places; absent for OSM
   *  places so the client falls back to the OSM copyright footer. */
  attribution?: string | null;
  /** Primary cover image URL (from discovery_places.image_url). Null = no image. */
  headerImageUrl?: string | null;
  /**
   * How the header image was sourced. Drives the resolver priority ladder and
   * the "AI-generated representation" disclosure label in the UI.
   *   'ai_generated'  — image was produced by the AI visuals pipeline
   *   'provider'      — FSQ / OSM / other third-party photo
   *   'user_upload'   — uploaded directly by the place owner or a traveler
   *   'official'      — official venue photography
   *   'portava_media' — Portava curated media library
   */
  headerImageSource?: string | null;
  /** Nine-value accuracy source classification (from the accuracy pipeline). */
  imageSourceType?: string | null;
  /** Accuracy assessment state: 'verified_real' | 'illustrative_only' | 'unverified' | etc. */
  accuracyStatus?: string | null;
  /** When true the UI must render a disclaimer alongside this image. */
  disclaimerRequired?: boolean | null;
  /** Disclaimer copy to display when disclaimerRequired is true. */
  disclaimerText?: string | null;
  /**
   * Personalized novelty (§7 New-to-Me). Present ONLY when the `memory_projection`
   * flag is on and the annotation succeeded; absent otherwise (fail-safe). true =
   * the viewer has no active memory of this place and has not marked it
   * already_known / not_interested. Additive: it never affects serve order.
   */
  newToMe?: boolean;
}

/** Public shape returned in all API responses. */
export type PublicDiscoveryPlace = DiscoveryPlace;

function toPublic(p: DiscoveryPlace): PublicDiscoveryPlace {
  return p;
}

// ── Accuracy-pipeline helpers ─────────────────────────────────────────────────
// Derives disclaimer presence/text from `image_accuracy_status` so every route
// that returns a DiscoveryPlace emits the same client-facing accuracy fields.

function placeMustShowDisclaimer(accuracyStatus: string | null | undefined): boolean {
  return accuracyStatus === 'illustrative_only' || accuracyStatus === 'rejected';
}

function placeDisclaimerText(accuracyStatus: string | null | undefined): string | null {
  if (accuracyStatus === 'illustrative_only') {
    return 'Illustrative image — this does not show the actual location.';
  }
  if (accuracyStatus === 'rejected') {
    return 'This image may not show the actual location.';
  }
  return null;
}

interface CacheEntry {
  places: DiscoveryPlace[];
  cachedAt: number;
}

// ── In-memory cache ───────────────────────────────────────────────────────────

const cache = new Map<string, CacheEntry>();

/**
 * Ceilings for the three in-process Maps below.
 *
 * Each of these Maps checked its TTL only on READ, so an entry nobody asked for
 * again was never freed and the process retained it until restart. These bounds,
 * applied through pruneAndBound on every write, are what actually reclaims it.
 *
 * The numbers are deliberately generous — they are a backstop against unbounded
 * growth, not a tuning knob. Hitting one means the process is holding far more
 * distinct keys than the TTLs suggest it should, which is worth noticing rather
 * than silently absorbing.
 *
 *  - CACHE_A: keyed (destination, category, radius). Realistically a few hundred
 *    live combinations; 500 leaves room without letting the key space run away.
 *  - COMPASS_CANDIDATE: keyed per USER x destination. This is the one that grows
 *    with adoption rather than with content, so it gets the explicit bound even
 *    though its 10-minute TTL is the shortest of the three.
 *  - GEOCODE: keyed by city string, 24 h TTL. Bounded in principle by the number
 *    of distinct destinations ever typed, which is not a small number once users
 *    can free-text a city.
 */
const CACHE_A_MAX_ENTRIES            = 500;
const COMPASS_CANDIDATE_MAX_ENTRIES  = 1_000;
const GEOCODE_MAX_ENTRIES            = 2_000;

// ── Compass candidate cache ───────────────────────────────────────────────────
// Per-user, per-city short-lived cache for the Compass scored candidate list.
// Skips the full scoring pipeline (profile fetch + Compass context build +
// rankItemsForDiscovery) on repeated For You requests within the TTL window
// — e.g. the user swipes away to another tab and back within a few minutes.
// 10-minute TTL matches the Compass feed TTL used elsewhere.
// The TTL now lives beside the rest of the acceptance rule (DSV2-06); this
// alias keeps the local call sites reading as they did.
const COMPASS_CANDIDATE_CACHE_TTL_MS = CACHE_B_TTL_MS;

/** The model/feature shape a cache-B page must have been ranked under to be replayed. */
const CURRENT_RANK_VERSION = rankVersionKey(DISCOVERY_MODEL_VERSION, DISCOVERY_FEATURE_VERSION);
// `blockKey` binds the stored FINAL ORDER to the block set it was ranked under.
// The hit path below runs only applyFilters, which applies no block rule and
// re-reads nothing, so without this a block taken inside the TTL would not reach
// the viewer's own results (lib/discoveryCacheEligibility.ts states the rule).
// `provenanceById` is the `06` §5 half: model/feature version, candidate source,
// recommendation reasons, the raw feature vector and the RANKING TIMESTAMP for
// the rank that produced `places`. Replay the original rankedAt timestamp
// with the order. Cache write time is separate from ranking time.
// A hit must retain the candidate source and model version with that order.
const _compassCandidateCache = new Map<string, {
  places: DiscoveryPlace[];
  at: number;
  blockKey: string;
  /** `06` §5 — the model/feature shape this page was ranked under (DSV2-06). */
  rankVersion: string;
  provenanceById: Map<string, DiscoveryRankProvenance>;
}>();

// A city label can refer to multiple centres. Version both paths so an old
// city-only L2 row cannot be mistaken for a server-geocoded result.
type SearchCentre = { lat: number; lng: number } | null;
const centreKey = (centre: SearchCentre) => centre ? `at(${centre.lat},${centre.lng})` : 'geocoded';
function compassCandidateCacheKey(userId: string, destination: string, radiusKm: number, sortBy: string | null, centre: SearchCentre): string {
  return `${userId}:${destination.toLowerCase().trim()}:r${radiusKm}:s${sortBy ?? "default"}:${centreKey(centre)}`;
}

function cacheKey(dest: string, cat: string, radius: number, centre: SearchCentre) {
  return `${dest.toLowerCase().trim()}:${cat}:${radius}:${centreKey(centre)}`;
}

function isFresh(e: CacheEntry) {
  return Date.now() - e.cachedAt < (overpassReadFailed(e.places) ? PLACE_BACKUP_TTL_MS : CACHE_TTL_MS);  // rows of the backup are kept for a short time only (foot of file)
}

/**
 * Write to cache A and reclaim. Every `cache.set` goes through here so no call
 * site can add an unbounded entry by forgetting the prune.
 */
function setCacheA(key: string, entry: CacheEntry): void {
  cache.set(key, entry);
  pruneAndBound(cache, {
    max: CACHE_A_MAX_ENTRIES,
    ttlMs: CACHE_TTL_MS,
    timestampOf: (e) => e.cachedAt,
  });
}

// ── Geocode deduplication cache ────────────────────────────────────────────────
// Caches Nominatim results for 24 h and deduplicates concurrent in-flight
// requests so that N parallel category-count calls for the same city only call
// Nominatim once — preserving the 1 req/s fair-use policy.
const GEOCODE_CACHE_TTL = 24 * 60 * 60 * 1_000;
const _geocodeMemory  = new Map<string, { r: { lat: number; lng: number; display: string } | null; at: number }>();
const _geocodePending = new Map<string, Promise<{ lat: number; lng: number; display: string } | null>>();

/**
 * Patch the savedCount for a single OSM place across all live cache entries.
 *
 * Called by the wishlist router immediately after `trackOsmPlaceSave` /
 * `trackOsmPlaceUnsave` increments or decrements `saved_count` in the DB, so
 * the popular sort reflects the change on the next request instead of serving
 * a stale count for up to the 2-hour TTL.
 *
 * The cache key encodes destination + category + radius, none of which are
 * available in the wishlist path, so we scan all entries and patch every place
 * whose `id` (the OSM element string, e.g. "node/12345678") matches.
 * In practice at most one entry per category bucket will match.
 */
export function patchOsmSavedCount(osmId: string, newCount: number): void {
  for (const entry of cache.values()) {
    for (const place of entry.places) {
      if (place.id === osmId) {
        place.savedCount = newCount;
        break;
      }
    }
  }
  // Evict L2 (Postgres discovery_cache) rows that contain this OSM place so
  // that stale enriched counts are not served after the L1 TTL expires.
  // Fire-and-forget — a cache miss is always preferable to a stale count.
  void invalidateDiscoveryCacheForOsmId(osmId);
}

// ── Fetch helpers ─────────────────────────────────────────────────────────────

async function geocode(location: string): Promise<{ lat: number; lng: number; display: string } | null> {
  const url = `${NOMINATIM_URL}?q=${encodeURIComponent(location)}&format=json&limit=1`;
  const data = await upstreamCall('nominatim', () => readDiscoveryProvider(url, {
    headers: { 'User-Agent': 'TravelBuddy/1.0 (travel-buddy-app; discovery)' },
  }, async response => {
    if (!response.ok) throw new UpstreamUnavailableError('nominatim', `nominatim_http_${response.status}`);
    return await response.json() as Array<{ lat: string; lon: string; display_name: string }>;
  }));
  const r = data?.[0];
  if (!r) return null; // THE ONLY null: Nominatim answered and knows no such place — a fact, and cacheable. See GEOCODE OUTAGES at the foot of this file.
  return { lat: parseFloat(r.lat), lng: parseFloat(r.lon), display: r.display_name };
}

/**
 * Geocode with a 24-hour two-level cache (L1: in-process Map, L2: Postgres)
 * and in-flight deduplication.
 *
 * When N category-count requests arrive in parallel for the same city this
 * ensures only ONE Nominatim call is made — the rest await the same promise.
 * L2 (Postgres) allows a fresh instance to skip Nominatim on cold start for
 * any city that has been queried within the last 24 hours.
 */
function geocodeCached(location: string): Promise<{ lat: number; lng: number; display: string } | null> {
  const key = location.toLowerCase().trim();

  // L1: in-process memory (zero network round-trip)
  const mem = _geocodeMemory.get(key);
  if (mem && Date.now() - mem.at < GEOCODE_CACHE_TTL) return Promise.resolve(mem.r);

  // Dedup: return the same promise to every concurrent caller.
  const existing = _geocodePending.get(key);
  if (existing) return existing;

  const p = (async () => {
    // L2: Postgres geocode cache (survives restarts; strict TTL enforced in DB)
    const dbResult = await readGeocodeFromDb(key);
    if (dbResult) {
      _geocodeMemory.set(key, { r: dbResult, at: Date.now() });
      pruneAndBound(_geocodeMemory, { max: GEOCODE_MAX_ENTRIES, ttlMs: GEOCODE_CACHE_TTL, timestampOf: (e) => e.at });
      return dbResult;
    }
    // Miss: call Nominatim and persist to both levels.
    const r = await geocode(location);
    _geocodeMemory.set(key, { r, at: Date.now() });
    pruneAndBound(_geocodeMemory, { max: GEOCODE_MAX_ENTRIES, ttlMs: GEOCODE_CACHE_TTL, timestampOf: (e) => e.at });
    if (r) void writeGeocodeToDb(key, r);
    return r;
  })().finally(() => {
    _geocodePending.delete(key);
  });

  _geocodePending.set(key, p);
  return p;
}

// ── Category → Overpass filter ────────────────────────────────────────────────

/**
 * Exported for the Tier 1 coverage report, so the measurement queries EXACTLY
 * what production queries. A coverage number taken over a different filter is a
 * number about a different population, and would be worse than none.
 */
export function overpassFilter(cat: string, radius: number, lat: number, lng: number): string {
  const r = radius;
  const c = `${lat},${lng}`;

  switch (cat) {
    case "places":
      return `(
  node["tourism"~"^(attraction|museum|viewpoint|gallery|castle|ruins|artwork|monument|historic)$"](around:${r},${c});
  way["tourism"~"^(attraction|museum|viewpoint|gallery|castle|ruins|artwork|monument|historic)$"](around:${r},${c});
  node["historic"~"^(castle|monument|memorial|ruins|building|church|fort|palace)$"](around:${r},${c});
  way["historic"~"^(castle|monument|memorial|ruins|building|church|fort|palace)$"](around:${r},${c});
);`;

    case "food":
      return `(
  node["amenity"~"^(restaurant|cafe|fast_food|bistro|food_court|bakery|ice_cream)$"](around:${r},${c});
  way["amenity"~"^(restaurant|cafe|fast_food|bistro|food_court|bakery|ice_cream)$"](around:${r},${c});
);`;

    case "nightlife":
      return `(
  node["amenity"~"^(bar|pub|nightclub|casino|biergarten|cocktail_bar)$"](around:${r},${c});
  way["amenity"~"^(bar|pub|nightclub|casino|biergarten|cocktail_bar)$"](around:${r},${c});
);`;

    case "activities":
      return `(
  node["leisure"~"^(park|sports_centre|fitness_centre|swimming_pool|golf_course|marina|water_park|miniature_golf|bowling_alley|stadium)$"](around:${r},${c});
  way["leisure"~"^(park|sports_centre|fitness_centre|swimming_pool|golf_course|marina|water_park|miniature_golf|bowling_alley|stadium)$"](around:${r},${c});
  node["tourism"~"^(theme_park|zoo|aquarium)$"](around:${r},${c});
  way["tourism"~"^(theme_park|zoo|aquarium)$"](around:${r},${c});
);`;

    case "events":
      return `(
  node["amenity"~"^(marketplace|community_centre|events_venue|theatre|cinema|arts_centre)$"](around:${r},${c});
  way["amenity"~"^(marketplace|community_centre|events_venue|theatre|cinema|arts_centre)$"](around:${r},${c});
  node["tourism"="gallery"](around:${r},${c});
  way["tourism"="gallery"](around:${r},${c});
);`;

    case "beaches":
      return `(
  node["natural"="beach"](around:${r},${c});
  way["natural"="beach"](around:${r},${c});
  relation["natural"="beach"](around:${r},${c});
  node["leisure"="beach_resort"](around:${r},${c});
  way["leisure"="beach_resort"](around:${r},${c});
);`;

    case "transport":
      return `(
  node["amenity"~"^(bus_station|ferry_terminal|taxi|car_rental|bicycle_rental)$"](around:${r},${c});
  node["railway"~"^(station|halt|tram_stop|subway_entrance)$"](around:${r},${c});
  node["aeroway"~"^(aerodrome|terminal)$"](around:${r},${c});
  way["aeroway"~"^(aerodrome|terminal)$"](around:${r},${c});
);`;

    case "for_you":
    default:
      return `(
  node["tourism"~"^(attraction|museum|viewpoint|gallery)$"](around:${r},${c});
  way["tourism"~"^(attraction|museum|viewpoint|gallery)$"](around:${r},${c});
  node["amenity"~"^(restaurant|cafe)$"](around:${r},${c});
  node["natural"="beach"](around:${r},${c});
  way["natural"="beach"](around:${r},${c});
  node["leisure"~"^(park|sports_centre)$"](around:${r},${c});
  way["leisure"~"^(park|sports_centre)$"](around:${r},${c});
);`;
  }
}

// ── Haversine ─────────────────────────────────────────────────────────────────

// census-discovery §94 (routed hunk R-X3-2, from §95): haversineKm is imported from lib/discoveryPlaceAggregates.ts (foot of this file),
// the one implementation generated rows use too; the private copy that stood here is deleted. The blank lines keep every cited line below.










// ── Tag extraction ────────────────────────────────────────────────────────────

function friendlyType(tags: Record<string, string>): string | null {
  if (tags.tourism)  return tags.tourism.replace(/_/g, " ");
  if (tags.amenity)  return tags.amenity.replace(/_/g, " ");
  if (tags.leisure)  return tags.leisure.replace(/_/g, " ");
  if (tags.natural)  return tags.natural.replace(/_/g, " ");
  if (tags.historic) return tags.historic.replace(/_/g, " ");
  if (tags.railway)  return "rail station";
  if (tags.aeroway)  return "airport";
  return null;
}

function extractTags(tags: Record<string, string>): string[] {
  const out: string[] = [];
  if (tags.cuisine)    out.push(tags.cuisine.split(/[;,]/)[0]!.trim().replace(/_/g, " "));
  if (tags.tourism)    out.push(tags.tourism.replace(/_/g, " "));
  if (tags.amenity)    out.push(tags.amenity.replace(/_/g, " "));
  if (tags.leisure)    out.push(tags.leisure.replace(/_/g, " "));
  if (tags.natural)    out.push(tags.natural);
  if (tags.historic)   out.push(tags.historic.replace(/_/g, " "));
  if (tags.sport)      out.push(tags.sport.split(";")[0]!.trim());
  return [...new Set(out)].filter(Boolean).slice(0, 3);
}

// ── Tier 1 OSM attribute mapping ──────────────────────────────────────────────
//
// Overpass returns the FULL tag set and this route historically kept seven tags
// and dropped the rest on the floor. These helpers stop discarding the six the
// owner's Tier 1 ruling names: outdoor_seating, wheelchair, internet_access,
// addr:neighbourhood, wikidata and image.
//
// ONE INVARIANT GOVERNS ALL OF THEM, and it is the workstream's own:
// ABSENCE OF EVIDENCE MUST NOT BECOME EVIDENCE OF ABSENCE. An untagged place is
// not a place without wifi — OSM tagging is sparse and voluntary. So every
// helper below renders something only for an AFFIRMATIVE tag value, and emits
// nothing at all when the tag is missing, empty, or negative. No card ever says
// "no outdoor seating" on the strength of a tag nobody wrote.

/** OSM boolean-ish values that affirm a feature. `no`/`none` never affirm. */
function osmAffirms(raw: string | undefined): boolean {
  if (!raw) return false;
  const v = raw.trim().toLowerCase();
  return v === "yes" || v === "designated" || v === "only";
}

/**
 * Human-readable attribute chips for the card's existing tag row.
 *
 * Deliberately limited to the SIX TAGS THE RULING NAMES. Overpass carries far
 * more that the enumeration costed as Tier 1 (takeaway, delivery, payment:*,
 * kids_area…), and they remain free to add — but widening the set is a decision
 * the ruling did not make, so this does not make it either.
 */
function extractAttributeTags(tags: Record<string, string>): string[] {
  const out: string[] = [];

  if (osmAffirms(tags["outdoor_seating"])) out.push("outdoor seating");

  // `wheelchair` is three-valued and the middle value is real information:
  // `limited` means *partially* accessible, and flattening it to "accessible"
  // would overstate it to exactly the users who cannot afford the overstatement.
  const wheelchair = tags["wheelchair"]?.trim().toLowerCase();
  if (wheelchair === "yes" || wheelchair === "designated") out.push("wheelchair accessible");
  else if (wheelchair === "limited") out.push("partial wheelchair access");

  // `internet_access` names the TECHNOLOGY, not a yes/no: wlan/wifi mean wifi,
  // `terminal` means a machine on site, and `no` means no.
  const net = tags["internet_access"]?.trim().toLowerCase();
  if (net === "wlan" || net === "wifi" || net === "yes") out.push("wifi");
  else if (net === "terminal") out.push("internet terminal");

  return out;
}

/** Wikidata entity ids are `Q` followed by digits. Anything else is not one. */
function extractWikidataId(tags: Record<string, string>): string | null {
  const raw = tags["wikidata"]?.trim();
  return raw && /^Q[1-9]\d*$/.test(raw) ? raw : null;
}

/**
 * The OSM `image` tag, kept only when it is an absolute http(s) URL.
 *
 * This tag is NOT reliably a photo. A large share of real values are Wikimedia
 * Commons *page* URLs (`.../wiki/File:X.jpg`) which render as a broken image,
 * and others are `File:X.jpg` bare filenames with no host at all. Resolving
 * those is a Wikimedia call, which is Tier 2. Tier 1 carries the raw value and
 * makes no claim that it is displayable.
 */
function extractOsmImageUrl(tags: Record<string, string>): string | null {
  const raw = tags["image"]?.trim();
  if (!raw) return null;
  return /^https?:\/\/\S+$/i.test(raw) ? raw : null;
}

function parseRating(tags: Record<string, string>): number | null {
  const raw = tags["stars"] ?? tags["rating"] ?? null;
  if (!raw) return null;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
}


function buildAddress(tags: Record<string, string>): string | null {
  const parts: string[] = [];
  if (tags["addr:housenumber"] && tags["addr:street"]) {
    parts.push(`${tags["addr:housenumber"]} ${tags["addr:street"]}`);
  } else if (tags["addr:street"]) {
    parts.push(tags["addr:street"]);
  }
  if (tags["addr:city"]) parts.push(tags["addr:city"]);
  return parts.length ? parts.join(", ") : null;
}

// ── Overpass query ────────────────────────────────────────────────────────────

export type OsmElement = {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
};

async function queryOverpass(
  lat: number,
  lng: number,
  radiusM: number,
  category: string,
): Promise<DiscoveryPlace[]> {
  const filter = overpassFilter(category, radiusM, lat, lng);
  const query  = `[out:json][timeout:20];\n${filter}\nout body center qt ${MAX_FETCH};`;

  // GET avoids Content-Type 406 issues with undici (Node built-in fetch).
  const url = `${OVERPASS_URL}?data=${encodeURIComponent(query)}`;
  let data: { elements: OsmElement[] };
  try {
    data = await readDiscoveryProvider(url, {
      headers: { "User-Agent": "TravelBuddy/1.0 (travel-buddy-app; discovery)" },
    }, async response => {
      if (!response.ok) throw new Error(`Overpass returned ${response.status}`);
      return await response.json() as { elements: OsmElement[] };
    });
  } catch {
    return overpassFailed();  // census-discovery §94.10: [] as before, MARKED — the read did not happen
  }

  if (overpassAnswerFailed(data)) return overpassFailed(); if (!data?.elements?.length) return [];  // census-discovery §126 (DV-83): a 200 whose body says the query did not finish is a failed read, empty or truncated

  return data.elements
    .filter((el) => el.tags?.name && el.tags.name.trim())
    .map((el) => mapOsmElementToPlace(el, category, lat, lng))
    .sort((a, b) => (a.distanceKm ?? 999) - (b.distanceKm ?? 999))
    .slice(0, MAX_FETCH);
}

/**
 * In-flight deduplication for Overpass, mirroring `geocodeCached`'s treatment of
 * Nominatim.
 *
 * WHY (2026-08-28)
 * ----------------
 * `queryOverpass` had FOUR call sites and no dedup, so N concurrent requests for
 * the same (centre, radius, category) each made their own HTTP call to
 * overpass-api.de. `GET /discovery/counts` alone fans out over COUNTABLE_CATS,
 * so two simultaneous counts requests for one city issued fourteen Overpass
 * calls where seven would do.
 *
 * That matters here specifically because the dependency is rate-limited AND this
 * deployment has already been throttled by it: the comment on
 * loadCuratedAndCanonicalPlaces records that "when the deployment's egress IP is
 * rate-limited by overpass-api.de the feed silently served {places: [], total: 0}".
 * queryOverpass returns [] on a non-ok response, so being throttled does not
 * raise — it empties the feed. Concurrency is exactly what turns a cold cache
 * into that state, and concurrency is what launch adds.
 *
 * This is NOT a result cache. The entry is removed as soon as the promise
 * settles, so it never serves a stale list; Cache A remains the only thing that
 * decides how long a result may be reused. Deleting on rejection too means the
 * next caller retries rather than inheriting a failure forever.
 *
 * Concurrent callers share one array by reference, which is the same contract
 * Cache A already documents for its stored entries.
 */
const _overpassInflight = createInflightDedup<DiscoveryPlace[]>();

function queryOverpassDeduped(
  lat: number,
  lng: number,
  radiusM: number,
  category: string,
): Promise<DiscoveryPlace[]> {
  // Exact coordinates, not rounded: they come from the shared geocode cache, so
  // the same destination yields byte-identical values. Rounding would merge
  // queries the caller asked to keep separate.
  const key = `${lat}:${lng}:${radiusM}:${category}`;
  return _overpassInflight.run(key, () => queryOverpass(lat, lng, radiusM, category));
}

/** Category chips first, then attribute chips, capped so the card's tag row
 *  cannot be flooded. Category identity is what the chip row was for, so it
 *  keeps its places; attributes fill what is left. */
const MAX_CATEGORY_CHIPS  = 3;
const MAX_TOTAL_CHIPS     = 6;

/**
 * OSM element → `DiscoveryPlace`.
 *
 * Exported for test on purpose. This is the ONLY OSM→place mapping in the
 * route, it is the function Tier 1 modifies, and until now it was reachable
 * only through a live Overpass HTTP call — which means it had no unit coverage
 * at all and every claim about "what an OSM place carries" was read by eye.
 */
export function mapOsmElementToPlace(
  el: OsmElement,
  category: string,
  originLat: number,
  originLng: number,
): DiscoveryPlace {
  const elLat = el.lat ?? el.center?.lat ?? null;
  const elLng = el.lon ?? el.center?.lon ?? null;
  const tags  = el.tags ?? {};

  const chips = [
    ...extractTags(tags).slice(0, MAX_CATEGORY_CHIPS),
    ...extractAttributeTags(tags),
  ];

  return {
    id:          `${el.type}/${el.id}`,
    name:        tags.name!,
    category,
    type:        friendlyType(tags),
    description: tags.description ?? tags["note"] ?? null,
    distanceKm:  elLat != null && elLng != null
      ? Math.round(haversineKm(originLat, originLng, elLat, elLng) * 10) / 10
      : null,
    lat:         elLat,
    lng:         elLng,
    tags:         [...new Set(chips)].slice(0, MAX_TOTAL_CHIPS),
    address:      buildAddress(tags),
    neighborhood: osmNeighborhood(tags),
    wikidataId:   extractWikidataId(tags),
    osmImageUrl:  extractOsmImageUrl(tags),
    website:      tags.website ?? tags.url ?? null,
    phone:        tags.phone ?? tags["contact:phone"] ?? null,
    openingHours: tags.opening_hours ?? null,
    rating:       parseRating(tags),
    isOpenNow:    discoveryOpenNow(tags.opening_hours ?? null, elLat, elLng),
  };
}

// ── Category mapper (DB → Discovery tab) ──────────────────────────────────────
//
// Wraps the authoritative placeCategories.ts module.
// Prefer primary_category from the DB; fall back to the canonical mapper
// only for rows that pre-date migration 0083 (no primary_category yet).

/** Internal dedup keys (e.g. "osm:node/4089438971" from seed-discovery-places.ts)
 * are never valid display text — filter them the same way isInternalTag does
 * in the mobile client's PlaceDetailSheet. */
function isInternalTag(tag: string | null | undefined): boolean {
  return typeof tag === "string" && /^osm[:/]/i.test(tag);
}

/** Title-cases a snake_case/camelCase category into a display label
 * (e.g. "hidden_gem" → "Hidden Gem"). Used as the Traveler Pick chip
 * fallback when the stored `tag` is an internal dedup key, not real text. */
function humanizeCategory(category: string | null | undefined): string {
  if (!category) return "Place";
  const s = category
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(" ")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
  return s || "Place";
}

function mapDbCategory(rawCategory: string, rawPlaceType?: string): string {
  return toCanonicalCategory(rawCategory, rawPlaceType);
}

// ── DB places query ────────────────────────────────────────────────────────────
//
// Queries discovery_places by city name (case-insensitive). Results are merged
// with OSM results and deduplicated by normalised place name so that traveler-
// submitted places surface even when Overpass returns nothing for a destination.

/**
 * Source values that identify seeded demo/QA fixture rows in `discovery_places`.
 * Exported so tests can assert against the canonical set without duplicating it.
 *
 * NULL source is intentionally absent — it indicates a legacy community submission
 * that pre-dates the source column and must remain visible in Discovery.
 *
 * Good sources (pass through): 'curated', 'traveler', 'osm', 'fsq*', null/undefined.
 * Excluded sources: anything in this set.
 */
export const DEMO_DISCOVERY_SOURCES = new Set(["seed_script", "demo", "qa_fixture"]);

/** Test-only: override the DB query so tests can inject seeded rows without a live DB. */
let _testDbOverride: ((dest: string, cat: string, lat: number | null, lng: number | null) => Promise<DiscoveryPlace[]>) | null = null;
export function _setTestDbPlacesOverride(fn: typeof _testDbOverride): void {
  _testDbOverride = fn;
}

/**
 * Test hook: inject a fake cache entry so unit tests can verify that
 * `patchOsmSavedCount` updates the right place without requiring a real
 * Overpass round-trip.  Objects are stored by reference so in-place
 * mutations by `patchOsmSavedCount` are observable on the original objects.
 */
export function _injectTestCacheEntry(key: string, places: DiscoveryPlace[]): void {
  setCacheA(key, { places, cachedAt: Date.now() });
}

/** Test hook: remove a cache entry previously injected by _injectTestCacheEntry. */
export function _clearTestCacheEntry(key: string): void {
  cache.delete(key);
}

/**
 * Test hooks: READ the L1 cache. Without a read probe the eviction tests could
 * only assert `doesNotThrow` around the evict calls — which a no-op eviction
 * passes — so they proved nothing about the moderation-relevant invalidation.
 * These let a test assert the target was evicted AND a sibling survived.
 */
export function _hasTestCacheEntry(key: string): boolean {
  return cache.has(key);
}
export function _testCacheKeys(): string[] {
  return [...cache.keys()];
}

/** Test hook: expose enrichOsmSavedCounts for unit testing without going through the route. */
export const _testEnrichOsmSavedCounts = enrichOsmSavedCounts;

/** Test hooks: READ / CLEAR cache B. The blockKey is exposed because the thing
 * worth asserting is WHICH block set a stored page was ranked under, not merely
 * that an entry exists — that is what separates a real invalidation from luck. */
export function _testCompassCacheEntry(key: string): {
  ids: string[];
  at: number;
  blockKey: string;
  rankVersion: string;
  provenanceById: ReadonlyMap<string, DiscoveryRankProvenance>;
} | null {
  const e = _compassCandidateCache.get(key);
  return e
    ? {
        ids: e.places.map((p) => p.id), at: e.at, blockKey: e.blockKey,
        rankVersion: e.rankVersion, provenanceById: e.provenanceById,
      }
    : null;
}

/**
 * Test hook: stand in for "this page was ranked before the ranker changed".
 * A deploy is the only real producer of a version mismatch, and a test cannot
 * deploy; poking the stored version is the smallest faithful stand-in.
 */
export function _testPokeCompassCacheRankVersion(key: string, rankVersion: string): void {
  const e = _compassCandidateCache.get(key);
  if (e) _compassCandidateCache.set(key, { ...e, rankVersion });
}
export function _clearTestCompassCache(): void { _compassCandidateCache.clear(); }
export const _testCompassCandidateCacheKey = compassCandidateCacheKey;

/**
 * Evict all L1 in-memory cache entries that contain an OSM place with the
 * given osmId (stored directly as place.id, e.g. "node/12345678").  Called
 * after a vote or review write so the next feed request re-enriches vote
 * counts from the live DB rather than serving the stale cached values for
 * up to the 2-hour TTL.
 *
 * Analogous to patchOsmSavedCount but used for vote/review enrichment where
 * a simple in-place patch is not safe (counts require a DB re-fetch).
 */
export function evictOsmPlaceFromL1Cache(osmId: string): void {
  for (const [key, entry] of cache) {
    if (entry.places.some((p) => p.id === osmId)) {
      cache.delete(key);
    }
  }
}

/**
 * Evict all L1 in-memory cache entries that contain a DB place with the given
 * entityId (stored as id "db/<entityId>").  Called by admin moderation actions
 * (approve/reject/downgrade/replace/report-resolve) so that a request served
 * within the L1 TTL after the action gets fresh data rather than a stale image.
 *
 * Mirrors the L2 invalidation in discoveryPersistentCache.ts.
 */
export function evictCacheEntriesForEntity(entityId: string): void {
  const targetId = `db/${entityId}`;
  for (const [key, entry] of cache) {
    if (entry.places.some((p) => p.id === targetId)) {
      cache.delete(key);
    }
  }
}

/**
 * Author-side visibility for one community row.
 *
 * A `discovery_places` row can carry a `submitted_by` — a real person, whose
 * blurb, photo and rating ride along with the venue. Blocking that person hides
 * their submission, which is what every other surface already does with this
 * same column: CompassItemHydrator hands it to the ranker as `authorId` and
 * CompassFeedBuilder turns it into `authorIsBlockedByViewer`;
 * CompassFallbackFeedBuilder filters on it directly; mapSearch and mediaFeed do
 * the same for `hidden_gems`. Discovery was the one surface that showed a
 * blocked person's submission back to the viewer who blocked them.
 *
 * Enforced HERE, as a candidate pre-filter, rather than through the ranker's
 * eligibility gate — deliberately, and the way the surfaces above do it. The
 * blocked row never becomes a candidate, so every eligibility input in
 * lib/discoveryPde.ts stays a constant and its per-candidate analytics opt-out
 * stays honest. Wiring the gate instead would put ~180 rank_events inserts per
 * ranked request back; see the guard tests in test/discoveryPde.test.ts.
 *
 * `blockedIds === null` means the block list could not be READ. A row with no
 * submitter is a venue fact and stays; a row with one is withheld, per the
 * fail-closed contract in lib/blocks.ts — never leak while block state is
 * uncertain. Either way only the community subset is affected: canonical
 * `places` rows and OSM rows have no author at all.
 *
 * THE RULE ITSELF now lives in lib/blocks.ts, beside fetchBlockedSet, because
 * this route is NOT the only reader of `discovery_places`: routes/
 * discoverySearch.ts queries the same table for serve points 8 and 9
 * (`/discovery/search`, `/discovery/suggest`) and, while the rule lived here,
 * silently skipped it. Re-exported so existing importers and the source guards
 * in test/discoveryBlockedSubmitter.test.ts keep working unchanged.
 */
export { submitterIsVisible };

/**
 * @param blockedIds bidirectional block set for the viewer, or null when it
 *        could not be read (fail-closed — see submitterIsVisible). Pass an
 *        EMPTY set for an unauthenticated caller: no viewer, no block
 *        relationship, nothing to filter.
 *
 * This is the single funnel through which a discovery_places row reaches any
 * discovery serve point, which is why the block filter lives here rather than
 * at one of them — no serve point can forget it. It is also cache-safe: the L1
 * and L2 caches store OSM rows only (`setCacheA(key, { places: enrichedOsm })`),
 * and community rows are re-queried per request, so one viewer's block list can
 * never be cached into another viewer's feed.
 */
/**
 * D11 — the RETURN TYPE is the fix, not the logging.
 *
 * `null` means "discovery_places could not be read". `[]` means "there are no
 * community places here". Before D11 both were `[]`, so every caller — the feed,
 * the counts fan-out, the category surface — received the same value for "the
 * table is down" as for "this city is new", and every one of them then answered
 * a user with an empty collection and a 200. That is the masquerade the owner
 * ruled on, at its source: the two answers were made identical HERE, and no
 * amount of care at the serve point could tell them apart again.
 *
 * Same discipline as `loadProtectedZones` / `loadFlowZones`
 * (routes/mapProjection.ts:193-217, :262-271): null for unreadable, [] for
 * empty, and the caller decides what to do about it.
 */
async function queryDbPlaces(
  destination: string,
  category: string,
  centerLat: number | null,
  centerLng: number | null,
  blockedIds: Set<string> | null,
  exactId?: string,
): Promise<DiscoveryPlace[] | null> {
  if (_testDbOverride) return _testDbOverride(destination, category, centerLat, centerLng);

  const sc = getServiceClient();
  if (!sc) return [];

  // Normalise: "Miami, FL" → "Miami"; strip trailing country/state qualifiers
  const cityBase = sanitizeCityFilter(destination.split(",")[0]?.trim() ?? destination);

  try {
    const query = sc
      .from("discovery_places")
      // submitted_by is read for the block filter below and for nothing else. It
      // is deliberately NOT mapped onto DiscoveryPlace: toPublic is the identity
      // function, so any field placed on that object is serialised straight to
      // the client, and a submitter's user id is not the client's business.
      .select("id, city, name, place_type, category, primary_category, secondary_categories, neighborhood, blurb, image_url, header_image_source, image_source_type, image_accuracy_status, rating, saved_count, lat, lng, tag, verified, created_at, source, submitted_by")
      .eq("status", "active")
      // Exclude seeded demo/QA fixtures — they never carry real OSM enrichment
      // (outdoor_seating, wheelchair, wikidata, image tags etc.) and would mislead
      // any reviewer checking whether Tier 1 Place Intelligence is working.
      // Known demo-source values: 'seed_script' (seed-demo-profile.ts, seed-demo-social.ts)
      // and 'demo' (any future demo-data pipeline).  Curated ('curated'), OSM-saved
      // ('osm'), FSQ ('fsq*'), and traveler-submitted ('traveler') rows are unaffected.
      //
      // NULL-safe: use OR so rows with no source value are included (legacy community
      // submissions pre-date the source column and must not be accidentally excluded).
      // SQL NOT IN silently drops NULLs, so we must name the NULL case explicitly.
      .or("source.is.null,source.not.in.(seed_script,demo,qa_fixture)");
    // The category filter below runs after retrieval. Keep up to 200 city
    // candidates for the final 60 results. An exact selection needs one row.
    const { data, error } = await (exactId
      ? query.eq("id", exactId).limit(1)
      : query.or(`city.ilike.${cityBase},city.ilike.${cityBase}%`).order("saved_count", { ascending: false }).limit(200));

    // This comment used to end "The refusal stands; it now says so" — and it said
    // so only to the SERVER LOG. The direction it defends is still right: the
    // discovery feed merges this half with OSM/Foursquare results, so an
    // unreadable community table must not fail the whole request. But the caller
    // was told nothing, and `[]` here is what made "the table is down"
    // indistinguishable from "this city has no community places" at every serve
    // point downstream.
    //
    // D11 keeps the non-fatal direction and removes the silence: `null` travels
    // to the caller, which serves what it has and NAMES the half it could not
    // read. The log line stays — an operator should still see it without having
    // to read a response body.
    if (error) {
      logger.warn(
        { err: error, code: "discovery_places_read_failed", city: cityBase, category },
        "discovery: discovery_places read failed — this request serves external results only",
      );
      return null;
    }
    if (!data) return []; const inactiveSubmitters = await inactiveSubmitterIds(sc, (data as any[]).map((r: any) => r.submitted_by)); if (inactiveSubmitters === null) { logger.warn({ code: "submitter_standing_unreadable", city: cityBase, category }, "discovery: submitter standing unreadable — this request serves external results only"); return null; }  // census-discovery §47: a submitter whose account is not `active` is not distributed (lib/mediaEligibility.ts step 3's rule). UNREADABLE standing is reported exactly as an unreadable table (D11 `null`), because `profiles` down is already an outage for every signed-in request (lib/http.ts) and a partial answer that SAYS so beats authored rows silently missing.

    const dbPlaces = (data as any[])
      .filter((row: any) => {
        // Blocked submitters, both directions. Applied in TS rather than as a
        // SQL predicate for the same reason the category filter below is: the
        // set is per-viewer, and folding it into the query would make the
        // statement (and its plan) viewer-specific for a table this small.
        if (!submitterIsVisible(row.submitted_by, blockedIds) || !submitterInGoodStanding(row.submitted_by, inactiveSubmitters)) return false;
        // In-memory safety net alongside the DB predicate: exclude demo/QA fixture
        // rows even if the DB filter was not applied (e.g. a test override, a schema
        // change, or a future query refactor).  null source passes — it is a legitimate
        // legacy row, not a demo row.
        if (DEMO_DISCOVERY_SOURCES.has(row.source as string)) return false;
        if (category === "for_you") return true;
        // Prefer primary_category (post-migration 0083); fall back to the
        // canonical mapper so pre-migration rows still filter correctly.
        const effectiveCategory: string = (row.primary_category as string | null)
          ?? mapDbCategory((row.category ?? "") as string, (row.place_type ?? "") as string);
        if (effectiveCategory === category) return true;
        // Also include places where the requested category appears in secondary_categories,
        // so multi-category venues (e.g. a beach bar: primary=beaches, secondary=[food])
        // show up in all applicable tabs.
        const secondary: string[] = Array.isArray(row.secondary_categories)
          ? (row.secondary_categories as string[])
          : [];
        return secondary.includes(category);
      })
      .slice(0, 60) // cap AFTER the category filter (see the widened .limit above)
      .map((row: any): DiscoveryPlace => {
        const lat = row.lat != null ? parseFloat(String(row.lat)) : null;
        const lng = row.lng != null ? parseFloat(String(row.lng)) : null;
        const effectiveCategory: string = (row.primary_category as string | null)
          ?? mapDbCategory((row.category ?? "") as string, (row.place_type ?? "") as string);
        return {
          id: `db/${row.id as string}`,
          ...(exactId && typeof row.city === 'string' ? {city:row.city} : {}),
          name: row.name as string,
          // Use canonical category so the frontend always gets a valid tab value
          category: effectiveCategory,
          type: (row.place_type ?? null) as string | null,
          description: (row.blurb ?? null) as string | null,
          distanceKm:
            centerLat != null && centerLng != null && lat != null && lng != null
              ? Math.round(haversineKm(centerLat, centerLng, lat, lng) * 10) / 10
              : null,
          lat,
          lng,
          tags: [row.category, row.tag].filter(Boolean) as string[],
          address: (row.neighborhood ?? null) as string | null, neighborhood: (row.neighborhood ?? null) as string | null, // DV-54: the same column also reaches the ranker as a geography key — see the note at the end of lib/discoveryPde.ts. `address` is unchanged; the client still reads it.
          website: null,
          phone: null,
          openingHours: null,
          rating: row.rating != null ? parseFloat(String(row.rating)) : null,
          isOpenNow: null,
          savedCount: (row.saved_count as number) ?? 0,
          headerImageUrl: (row.image_url ?? null) as string | null,
          headerImageSource: (row.header_image_source ?? null) as string | null,
          imageSourceType: (row.image_source_type ?? null) as string | null,
          accuracyStatus: (row.image_accuracy_status ?? null) as string | null,
          disclaimerRequired: placeMustShowDisclaimer(row.image_accuracy_status as string | null),
          disclaimerText: placeDisclaimerText(row.image_accuracy_status as string | null),
          attribution: (row.source as string | null)?.startsWith("fsq")
            ? "Place data © Foursquare (CC BY 4.0)"
            : null,
        };
      });

    // Enrich DB places with vote counts and review aggregates (best-effort, cached alongside places)
    const rawIds = dbPlaces.map((p) => p.id.slice(3)); // strip 'db/' prefix
    const agg = await batchFetchVoteAndRatingAggregates(sc, rawIds, "place");
    if (agg.size === 0) return dbPlaces;
    return dbPlaces.map((p) => {
      const a = agg.get(p.id.slice(3));
      return a ? { ...p, worthItCount: a.worthItCount, avgRating: a.avgRating, reviewCount: a.reviewCount } : p;
    });
  } catch {
    // Same reasoning as the `error` branch above: a throw is a failed read, and
    // a failed read is not an empty city.
    return null;
  }
}

/**
 * Canonical-places query — the fix for "No places found" in every non-demo city.
 *
 * The Discover feed's two sources were discovery_places (184 rows across 8 demo
 * cities) and live Overpass. public.places — the canonical table the FSQ backfill
 * populates (Da Nang alone: ~2.6k active rows) — was never read, so any city
 * outside the demo eight depended 100% on Overpass, and when the deployment's
 * egress IP is rate-limited by overpass-api.de the feed silently served
 * `{places: [], total: 0}`. This surfaces the canonical rows as a third source.
 *
 * Rows map through toCanonicalCategory (total — unknown values land in 'places'),
 * carry the same `db/<id>` prefix as discovery_places rows (the detail sheet is
 * self-contained, so no client change is required), and dedup by normalised name
 * happens in the caller so richer discovery_places/OSM rows win on collision.
 */
/**
 * The coarse primary_category vocabulary public.places actually uses. The
 * discovery tabs are finer, so we map a requested tab to the SET of place-vocab
 * values that toCanonicalCategory sends to it — computed, not hardcoded, so it
 * can never drift from the mapper. Empty set => no canonical rows for that tab.
 */
const PLACE_PRIMARY_VOCAB = ["food", "nightlife", "accommodation", "shopping", "culture", "other"] as const;
function primaryCategoriesFor(discoveryCategory: string): string[] {
  return PLACE_PRIMARY_VOCAB.filter((pc) => toCanonicalCategory(pc, null) === discoveryCategory);
}

/**
 * Strip the PostgREST .or() structural metacharacters from a user-supplied city
 * before interpolation. Parens/commas/asterisks could otherwise terminate the
 * or() group and inject filter conditions. Normal city names never contain them
 * (commas are already stripped by the split on ','). Fixes a filter-injection
 * surface shared with queryDbPlaces.
 */
function sanitizeCityFilter(city: string): string {
  return city.replace(/[(),*]/g, "").trim();
}

import { canonicalDisplayType, readSpecificPlaceTypes } from "../lib/discoveryPlaceType.js";

async function queryCanonicalPlaces(
  destination: string,
  category: string,
  centerLat: number | null,
  centerLng: number | null,
): Promise<DiscoveryPlace[] | null> {
  const sc = getServiceClient();
  if (!sc) return [];

  const cityBase = sanitizeCityFilter(destination.split(",")[0]?.trim() ?? destination);
  if (!cityBase) return [];

  // Push the category filter into SQL so the LIMIT applies to the RIGHT category.
  // A 400-row UNORDERED pre-filter still starved rare categories in large cities
  // (e.g. ~150 culture rows among 12k could be absent from an arbitrary 400).
  const wantPrimary = category === "for_you" ? null : primaryCategoriesFor(category);
  if (wantPrimary && wantPrimary.length === 0) return []; // no place-vocab maps to this tab

  try {
    let q = sc
      .from("places")
      .select("id, name, city, primary_category, latitude, longitude, neighborhood, address, image_source_type, image_accuracy_status")
      .or(`city.ilike.${cityBase},city.ilike.${cityBase}%`)
      .eq("status", "active")
      .is("merged_into_place_id", null);
    if (wantPrimary) q = q.in("primary_category", wantPrimary);
    // Deterministic order so pagination/results are stable across requests.
    const { data, error } = await q.order("normalized_name", { ascending: true }).limit(400);

    // Same call as queryDbPlaces above, on the canonical `places` table, and now
    // with the same RETURN TYPE for the same reason: `null` = "the registry could
    // not be read", `[]` = "this city has no canonical rows". Still NON-FATAL —
    // the merge serves what it has — but no longer SILENT, which is all of D11.
    if (error) {
      logger.warn(
        { err: error, code: "canonical_places_read_failed", city: cityBase, category },
        "discovery: places read failed — this request serves external results only",
      );
      return null;
    }
    if (!data) return [];

    const rows = (data as any[])
      .filter((row: any) => {
        if (category === "for_you") return true;
        return toCanonicalCategory(row.primary_category as string, null) === category;
      })
      .slice(0, 60);
    const specificTypes = await readSpecificPlaceTypes(sc, rows);
    return rows.map((row: any): DiscoveryPlace => {
        const lat = row.latitude != null ? parseFloat(String(row.latitude)) : null;
        const lng = row.longitude != null ? parseFloat(String(row.longitude)) : null;
        return {
          id: `db/${row.id as string}`,
          canonicalPlaceId: row.id as string,
          name: row.name as string,
          category: toCanonicalCategory(row.primary_category as string, null),
          type: canonicalDisplayType(row.primary_category, specificTypes.get(row.id)),
          description: null,
          distanceKm:
            centerLat != null && centerLng != null && lat != null && lng != null
              ? Math.round(haversineKm(centerLat, centerLng, lat, lng) * 10) / 10
              : null,
          lat,
          lng,
          tags: [canonicalDisplayType(row.primary_category, specificTypes.get(row.id))].filter(Boolean) as string[],
          address: (row.neighborhood ?? row.address ?? null) as string | null, neighborhood: (row.neighborhood ?? null) as string | null, // DV-54, same as queryDbPlaces: the geography key is the `neighborhood` column, never the street `address` fallback.
          website: null,
          phone: null,
          openingHours: null,
          rating: null,
          isOpenNow: null,
          savedCount: 0,
          headerImageUrl: null,
          headerImageSource: null,
          imageSourceType: (row.image_source_type ?? null) as string | null,
          accuracyStatus: (row.image_accuracy_status ?? null) as string | null,
          disclaimerRequired: placeMustShowDisclaimer(row.image_accuracy_status as string | null),
          disclaimerText: placeDisclaimerText(row.image_accuracy_status as string | null),
          attribution: null,
        };
      });
  } catch {
    return null;   // a throw is a failed read; see the `error` branch above.
  }
}

/**
 * The DB place set for the discovery feed: curated discovery_places PLUS
 * canonical public.places, deduped by normalised name (curated wins — it carries
 * images/ratings/save counts the canonical table lacks). Used by BOTH the
 * cache-miss path and the warm-cache serve path — previously only the miss path
 * merged canonical rows, so every cache HIT silently dropped them and a warm
 * Da Nang feed fell back to OSM-only. Returns what it read AND what it could not.
 */
async function loadCuratedAndCanonicalPlaces(
  destination: string,
  category: string,
  centerLat: number | null,
  centerLng: number | null,
  blockedIds: Set<string> | null,
): Promise<CuratedAndCanonicalPlaces> {
  const [curated, canonical] = await Promise.all([
    // Only the curated half takes the block set: canonical `places` rows carry
    // no author column, so there is nobody to have blocked.
    queryDbPlaces(destination, category, centerLat, centerLng, blockedIds),
    queryCanonicalPlaces(destination, category, centerLat, centerLng),
  ]);
  // D11 — THE RESIDUAL, CLOSED FOR BOTH HALVES. `queryDbPlaces` AND
  // `queryCanonicalPlaces` each distinguish "unreadable" (null) from "empty"
  // ([]); this absorbed BOTH — curated in a `curated ?? []`, canonical before it
  // was expressible at all. The merge is untouched; new is the report beside it,
  // which `sendDiscoveryPlacesEnvelope` (foot of file) turns into failedSources.
  const curatedRows   = curated   ?? [];
  const canonicalRows = canonical ?? [];
  const curatedNames = new Set(curatedRows.map((p) => p.name.toLowerCase().trim()));
  return {
    places: [...curatedRows, ...canonicalRows.filter((p) => !curatedNames.has(p.name.toLowerCase().trim()))],
    // `=== null`, never falsiness: `[]` is a real and trustworthy answer, and an
    // empty city never acquires a refusal. MERGE ORDER. Controls pin both ways.
    failedSources: [...(curated   === null ? [DISCOVERY_CURATED_SOURCE]   : []),
                    ...(canonical === null ? [DISCOVERY_CANONICAL_SOURCE] : [])],
  };
}

// ── OSM saved-count enrichment ────────────────────────────────────────────────
//
// OSM places returned by Overpass have no saved_count because they live only
// in the in-memory cache, not in discovery_places.  When a user saves an OSM
// place via POST /api/wishlist the wishlist handler upserts a row in
// discovery_places (source="osm", osm_id=<type>/<id>).  This function does a
// single batch lookup to attach those real save counts to the Overpass results
// before they are stored in the cache.  Failures are swallowed — a missing
// savedCount just means the popular sort falls back to rating as the tie-breaker.

async function enrichOsmSavedCounts(places: DiscoveryPlace[]): Promise<DiscoveryPlace[]> {
  if (places.length === 0) return places;
  const sc = getServiceClient();
  if (!sc) return places;

  try {
    const osmIds = places.map((p) => p.id);
    // Fetch id (UUID) alongside saved_count so we can look up vote aggregates.
    // Drop the saved_count > 0 filter — a place with 0 saves may still have votes.
    const { data } = await sc
      .from("discovery_places")
      .select("id, osm_id, saved_count")
      .in("osm_id", osmIds);

    if (!data || data.length === 0) return places;

    const rows = data as Array<{ id: string; osm_id: string; saved_count: number }>;

    const countMap = new Map(rows.map((r) => [r.osm_id, r.saved_count]));
    // Map osm_id → discovery_places UUID so we can query place_votes / reviews
    const uuidMap = new Map(rows.map((r) => [r.osm_id, r.id]));

    // Batch-fetch vote + review aggregates keyed by the DB UUID
    const uuids = rows.map((r) => r.id);
    const agg = await batchFetchVoteAndRatingAggregates(sc, uuids, "place");

    return places.map((p) => {
      const count = countMap.get(p.id);
      const uuid = uuidMap.get(p.id);
      const voteAgg = uuid ? agg.get(uuid) : undefined;
      return {
        ...p,
        ...(count != null ? { savedCount: count } : {}),
        ...(voteAgg
          ? { worthItCount: voteAgg.worthItCount, avgRating: voteAgg.avgRating, reviewCount: voteAgg.reviewCount }
          : {}),
      };
    });
  } catch {
    return places;
  }
}

// ── Vote + review aggregate batch enrichment ──────────────────────────────────
//
// Batch-fetches worth-it vote counts and published-review aggregates for a
// list of entity IDs.  entityType is 'place' for community/DB discovery places
// and 'gem' for hidden gems.  Both lookups run in parallel; any failure is
// swallowed so tiles degrade gracefully (no counts rather than an error).

// census-discovery §94 (routed hunk R-X3-2, from §95): batchFetchVoteAndRatingAggregates is imported from lib/discoveryPlaceAggregates.ts
// (foot of this file), the one implementation generated rows use too. The blank lines keep every cited line below.

















































// ── Merge + deduplicate ────────────────────────────────────────────────────────
//
// OSM places take precedence. DB places whose normalised name already appears
// in the OSM result are dropped to avoid showing the same venue twice.

/**
 * Dedup key: normalised name PLUS a coarse (~1km) location bucket. Keying on
 * name alone collapsed distinct BRANCHES of a chain (e.g. two "Highlands Coffee"
 * a few km apart) into one. Including a rounded lat/lng keeps branches while a
 * same-name place at the SAME spot (an OSM/DB duplicate of one venue) still
 * dedups. Places with no coordinates fall back to name-only.
 */
function dedupKey(p: DiscoveryPlace): string {
  const name = p.name.toLowerCase().trim();
  if (p.lat == null || p.lng == null) return name;
  return `${name}@${p.lat.toFixed(2)},${p.lng.toFixed(2)}`;
}

function mergeAndDedup(osmPlaces: DiscoveryPlace[], dbPlaces: DiscoveryPlace[]): DiscoveryPlace[] {
  const seen = new Set(osmPlaces.map(dedupKey));
  const uniqueDb = dbPlaces.filter((p) => !seen.has(dedupKey(p)));
  // DB places are interleaved near the top — they are curated so should rank well
  const merged: DiscoveryPlace[] = [];
  let dbIdx = 0;
  for (let i = 0; i < osmPlaces.length; i++) {
    merged.push(osmPlaces[i]!);
    // Interleave one DB place every 4 OSM places so traveler picks surface early
    if ((i + 1) % 4 === 0 && dbIdx < uniqueDb.length) {
      merged.push(uniqueDb[dbIdx++]!);
    }
  }
  // Append any remaining DB places after OSM results
  while (dbIdx < uniqueDb.length) {
    merged.push(uniqueDb[dbIdx++]!);
  }
  return merged;
}

// ── Composite ranking ─────────────────────────────────────────────────────────
//
// When a DiscoveryContext is present (authenticated caller), re-sort places
// using a weighted composite score so that:
//   - Verified/trusted places (from GeoZoneService) are boosted
//   - Distance weight is dialled per mode (near_me → high, in_city → low)
//   - Trip/vibe context elevates relevant categories
//   - Safety-score weight lifts well-tagged places for safe_nearby mode
//
// PRIVACY: no exact coords are used in scoring. Distance is expressed in km
// from the OSM element centre (already computed by queryOverpass).

const MAX_DISTANCE_KM = 20; // distance normalisation ceiling

function scoreWithContext(places: DiscoveryPlace[], ctx: DiscoveryContext): DiscoveryPlace[] {
  const w = ctx.weights;
  const verifiedSet = new Set(ctx.verifiedPlaceIds);

  function score(p: DiscoveryPlace): number {
    let s = 0;

    // Distance factor (inverted — closer = higher score)
    if (w.distance > 0 && p.distanceKm != null) {
      const distFactor = Math.max(0, 1 - p.distanceKm / MAX_DISTANCE_KM);
      s += w.distance * distFactor;
    }

    // Verified places boost — from GeoZoneService (curated, trust-reviewed)
    if (w.verifiedPlaces > 0 && verifiedSet.has(p.id)) {
      s += w.verifiedPlaces;
    }

    // Rating signal — boosts well-reviewed places slightly (consistent across modes)
    if (p.rating != null && p.rating > 0) {
      s += 0.15 * (p.rating / 5);
    }

    // City match — all results are already in the city, constant contribution
    s += w.cityMatch * 0.4;

    // Trip match boost — adds lift when going_soon context is active
    if (w.tripMatch > 0) {
      s += w.tripMatch * 0.3;
    }

    // Safety signal — prefer places with structured opening hours (proxy for legitimacy)
    if (w.safetyScore > 0 && p.openingHours) {
      s += w.safetyScore * 0.2;
    }

    // Vibe match — currently a constant lift per mode (trip / vibe data not local)
    if (w.vibeMatch > 0) {
      s += w.vibeMatch * 0.2;
    }

    return s;
  }

  return [...places].sort((a, b) => score(b) - score(a));
}

// ── Route ─────────────────────────────────────────────────────────────────────

const VALID_CATEGORIES = ["for_you", "places", "food", "nightlife", "activities", "events", "beaches", "transport"];
const VALID_CONTEXT_MODES = ["near_me", "in_city", "going_soon", "around_crew", "safe_nearby"];

// OSM venue types considered adult-only (require 18+). Used to filter results
// for callers whose effective age resolves to under 18.
const ADULT_OSM_VENUE_TYPES = new Set([
  "nightclub", "casino", "stripclub", "adult_gaming_centre",
  "brothel", "swingerclub", "bar", "pub",
]);

/**
 * The wire name for what the age seam actually answered.
 *
 * Three values, and the third is the whole point: `not_verified_adult` says a
 * provider result contradicts the birthday on file, `unavailable` says the
 * check could not run, and neither is `callerDobMissing` — which for years was
 * the only thing this response could say and was wrong in both cases.
 */
function describeCallerAgeState(state: GateAge["state"] | null): string | null {
  if (state === null) return null;
  if (state === "verified_minor") return "not_verified_adult";
  if (state === "unreadable") return "unavailable";
  return "ok";
}

/**
 * Context mode labels returned to the client. Never includes exact coords.
 */
function contextModeLabel(mode: string, city: string | null): string {
  switch (mode) {
    case "near_me":      return "Near me";
    case "in_city":      return city ? `In ${city}` : "In this city";
    case "going_soon":   return city ? `Going to ${city}` : "Going soon";
    case "around_crew":  return "Around my crew";
    case "safe_nearby":  return "Safe nearby";
    default:             return city ? `In ${city}` : "Discovery";
  }
}

router.get("/discovery", async (req, res) => {
  const t0 = Date.now(); // ← Step-1 instrumentation; used in timings throughout handler.
  const destinationParam = (req.query.destination as string | undefined)?.trim() || undefined;
  const latParam  = req.query.lat  ? parseFloat(req.query.lat  as string) : null;
  const lngParam  = req.query.lng  ? parseFloat(req.query.lng  as string) : null;
  // Scope this search to a coarse cell before either cache or provider
  // sees the request. Never persist the changing position of the phone.
  // Nearest ordering uses the separate viewer position when available.
  const clientCoords = discoverySearchCentre(latParam, lngParam);

  // User's actual GPS position — used ONLY to recompute distanceKm for nearest sort.
  // Never used as the Overpass query centre or for geocoding; that always uses the
  // destination coordinates so cache keys and result sets stay destination-scoped.
  const userLatParam = req.query.userLat ? parseFloat(req.query.userLat as string) : null;
  const userLngParam = req.query.userLng ? parseFloat(req.query.userLng as string) : null;
  const userCoords =
    userLatParam != null && !isNaN(userLatParam) && userLngParam != null && !isNaN(userLngParam)
      ? { lat: userLatParam, lng: userLngParam }
      : null;

  // Optional auth — enrich with DiscoveryLocationContext when present.
  // When authenticated + no destination param, we use discoveryCtx.targetCity as
  // the effective destination so context-driven modes (near_me/going_soon) work
  // without requiring the client to geocode first.
  let discoveryCtx: DiscoveryContext | null = null;
  let callerUserId: string | null = null; let callerUnresolved = false;  // as `viewerUnresolved` of the feed (census-discovery §98): a token was presented and could not be checked, so nobody's blocks and dismissals were asked

  const authHeader = req.headers.authorization;
  const _authSc = getServiceClient();
  if (authHeader?.startsWith("Bearer ") && _authSc) {
    try {
      const token = authHeader.slice(7).trim();
      const sc = _authSc;
      const { data: authData, error: authErr } = await getGatedUser(sc, token, { log: req.log }); callerUnresolved = !authData?.user && authErr != null && authServiceUnreachable(authErr);  // the account-state gate (lib/accountStateGate.ts), not a bare auth lookup, which served a banned or suspended token the signed-in context
      if (authData?.user) {
        callerUserId = authData.user.id;
        const rawMode = (req.query.context as string | undefined) ?? "";
        const mode: DiscoveryContextMode = VALID_CONTEXT_MODES.includes(rawMode)
          ? (rawMode as DiscoveryContextMode)
          : "in_city";

        const [prefs, locState] = await Promise.all([
          loadPreferences(sc, authData.user.id),
          sc.from("user_location_state")
            .select("city, country, lat, lng")
            .eq("user_id", authData.user.id)
            .maybeSingle(),
        ]);

        const currentCity    = (locState.data as any)?.city ?? null;
        const currentCountry = (locState.data as any)?.country ?? null;

        discoveryCtx = await buildDiscoveryContext({
          db: sc, userId: authData.user.id, prefs, mode,
          currentCity, currentCountry,
        });
      }
    } catch (gateErr) { rethrowAccountGateRefusal(gateErr); if (callerUserId === null) callerUnresolved = true; /* a ban, a suspension or an unreadable account state is REFUSED (403 / 503), never degraded to an anonymous request; anything else: degrade — non-fatal */ }
  }

  // Resolve effective destination: explicit query param takes priority; fall back
  // to DiscoveryContext.targetCity so context-driven modes work without client geocoding.
  const destination = destinationParam ?? discoveryCtx?.targetCity ?? undefined;
  if (!destination) {
    res.status(400).json({ error: "invalid_payload", message: "destination is required" });
    return;
  }

  // Context mode: near_me | in_city | going_soon | around_crew | safe_nearby
  const contextMode = VALID_CONTEXT_MODES.includes(req.query.context as string)
    ? (req.query.context as string)
    : null;

  // Adjust radius based on context mode (DiscoveryContext overrides when available)
  const defaultRadius = discoveryCtx?.radiusKm ?? (
    contextMode === "near_me" ? 5
    : contextMode === "safe_nearby" ? 3
    : contextMode === "going_soon" ? 15
    : 10
  );

  const category  = VALID_CATEGORIES.includes(req.query.category as string)
    ? (req.query.category as string)
    : "for_you";
  const radiusKm  = Math.max(1, Math.min(100, parseFloat(req.query.radiusKm as string) || defaultRadius));
  const { page, offset } = resolveDiscoveryPaging(req.query.page, req.query.cursor, PAGE_SIZE), exposure = newServeExposure(callerUserId);  // DC-22 — `page` keeps its exact old meaning; `cursor` is the second, additive vocabulary. Both resolve to ONE offset, so no serve path can disagree with another about which window it served.
  const radiusM   = Math.round(radiusKm * 1000);
  const walkOffset = req.query.walk === undefined ? undefined : offset;
  if (walkOffset !== undefined) res.set("Cache-Control", "private, no-store");
  const openNow   = req.query.openNow === "1";
  const minRating = req.query.minRating ? parseFloat(req.query.minRating as string) : null;
  const sortBy    = req.query.sortBy === "rating" ? "rating"
    : req.query.sortBy === "popular" ? "popular"
    : req.query.sortBy === "nearest" ? "nearest"
    : null;

  // ── Age filter params ──────────────────────────────────────────────────────
  const VALID_AGE_FILTERS = ["any", "open_to_me", "18_plus", "21_plus", "under_30", "30_plus", "custom"] as const;
  type AgeFilterType = typeof VALID_AGE_FILTERS[number];
  const rawAgeFilter = req.query.ageFilter as string | undefined;
  const ageFilter: AgeFilterType = VALID_AGE_FILTERS.includes(rawAgeFilter as any)
    ? (rawAgeFilter as AgeFilterType)
    : "any";
  const customMinAge = req.query.customMinAge ? parseInt(req.query.customMinAge as string) : null;
  const customMaxAge = req.query.customMaxAge ? parseInt(req.query.customMaxAge as string) : null;

  // Resolve caller age when ageFilter = open_to_me — THROUGH THE SEAM
  // (lib/gateAge.ts), and only on this filter, so no other request pays for it.
  //
  // `open_to_me` is not a preference here: fifteen lines down it is what
  // decides whether ADULT_OSM_VENUE_TYPES — bars, nightclubs, casinos — are
  // filtered out of the results. A caller whose government document says they
  // are under 18 was being served that list because the typed birthday said
  // otherwise.
  //
  // `callerAdultUnconfirmed` is the fail-closed flag rather than a substituted
  // age, because there IS no age to substitute: the product knows the person is
  // not a confirmed adult and does not know what they are instead. Inventing 17
  // to make the arithmetic work would be the fabrication this change exists to
  // remove.
  let callerAge: number | null = null;
  let callerDobMissing = false;
  let callerAdultUnconfirmed = ageFilter === "open_to_me" && callerUnresolved;  // whose age it is cannot be said either
  let callerAgeState: GateAge["state"] | null = null;
  if (ageFilter === "open_to_me" && callerUserId) {
    const sc = getServiceClient();
    if (sc) {
      const gate = await resolveGateAge(sc, callerUserId);
      callerAgeState = gate.state;
      if (gate.state === "ok") {
        callerAge = gate.age;
        if (callerAge === null) callerDobMissing = true;
      } else {
        callerAdultUnconfirmed = true;
      }
    }
  }

  /** Derive effective min/max age from the chosen filter preset */
  function ageFilterBounds(): { min: number | null; max: number | null } | null {
    switch (ageFilter) {
      case "any":        return null;
      case "18_plus":    return { min: 18, max: null };
      case "21_plus":    return { min: 21, max: null };
      case "under_30":   return { min: null, max: 29 };
      case "30_plus":    return { min: 30, max: null };
      case "custom":     return { min: customMinAge, max: customMaxAge };
      case "open_to_me": return callerAge !== null ? { min: callerAge, max: callerAge } : null;
      default:           return null;
    }
  }

  // ── Viewer block list ──────────────────────────────────────────────────────
  // Resolved once, here, and threaded into every path below that can surface a
  // community row — the three cache-hit serve points via serveCachedPlaces and
  // the cache-miss pipeline feeding the Compass and ranked paths. An
  // unauthenticated caller has no block relationship, so it filters nothing; a
  // viewer whose list could not be read gets null, which submitterIsVisible
  // treats as fail-closed.
  let viewerBlockedIds: Set<string> | null = callerUnresolved ? null : new Set<string>(); const unreadSoFar = callerUnresolved ? [DISCOVERY_VIEWER_SOURCE] : [];
  if (callerUserId) {
    const blockSc = getServiceClient();
    viewerBlockedIds = blockSc ? await fetchBlockedSet(blockSc, callerUserId).then((b) => withMutedAuthors(blockSc, callerUserId!, b)) : null;  // census-discovery §47: blocks both ways PLUS the viewer's mutes — one author-exclusion set, fail-closed (null) if either read fails, and the set cache B fingerprints.
  }

  const key    = cacheKey(destination, category, radiusKm, clientCoords);
  const cached = cache.get(key);

  // ── DISCOVERY_ENGINE_MODE dispatch ─────────────────────────────────────────
  //
  // THIS IS THE BRANCH POINT, AND ITS POSITION IS THE WHOLE DESIGN.
  //
  // It sits above the Cache A check at :1113 — which returns before the Compass
  // block at :1211 — because Cache A and Cache B are in SERIES, not parallel.
  // Cache A's key is user-independent, and on a cold fetch the raw pre-ranking
  // list is written to it (:1204) while the ranked output goes only to the
  // requesting user's Cache B entry (:1263). The consequence is that for a given
  // (destination, category, radius) the ranker runs at most once per 2 h and its
  // output reaches exactly one user.
  //
  // A mode resolved BELOW :1113 could therefore only ever claim the small
  // minority of requests that miss the cache — which is precisely the failure
  // the owner directive names: comparing rankers on traffic that reaches neither.
  //
  // Stage 1 resolves the mode and records it. It does not branch on it: every
  // mode reaches the legacy path below by FALLING THROUGH this code, never by a
  // copy of it (mechanic M2). The shadow and pde branches land HERE, at this
  // point, in later stages. Nothing below this line changes in legacy mode, and
  // Stage 1's exit criterion is exactly that: byte-identical responses and an
  // unchanged serve-point distribution.
  const engineMode = await resolveDiscoveryEngineMode(getServiceClient());
  /** Apply openNow / minRating / age filters to a set of places */
  function applyFilters(raw: DiscoveryPlace[]): DiscoveryPlace[] {
    let list = raw.map((p) => refreshDiscoveryHours(isPhotonPlace(p) ? { ...p, openingHours: null } : p));  // the backup lists no hours; a page stored by an earlier release still can
    if (openNow) {
      list = list.filter((p) => {
        if (p.isOpenNow == null) return false;
        return p.isOpenNow === true;
      });
    }
    if (minRating !== null && Number.isFinite(minRating)) {
      list = list.filter((p) => {
        if (p.rating == null || !Number.isFinite(p.rating)) return false;
        return p.rating >= minRating!;
      });
    }
    // Age-based category filter: OSM venues don't store explicit age limits, so
    // we proxy by known adult-only venue types. Filter them out only when the
    // effective caller age resolves to < 18 (e.g. open_to_me for a minor, or
    // custom range capped below 18).
    const ageBounds = ageFilterBounds();
    if (callerAdultUnconfirmed) {
      // The caller asked for "places open to me" and the product cannot treat
      // them as an adult — either a document contradicts the birthday they
      // typed, or the check could not run. Either way adult-only venue types
      // come out. This is deliberately OUTSIDE the `ageBounds !== null` branch:
      // there are no bounds to compute when there is no trustworthy age, which
      // is precisely when the filter matters most.
      list = list.filter((p) => !isAdultOnlyVenue(p, ADULT_OSM_VENUE_TYPES));  // census-discovery §47: the venue TYPE, not the tab — see isAdultOnlyVenue
    }
    if (ageBounds !== null) {
      const effectiveMin = ageBounds.min ?? (ageBounds.max !== null && ageBounds.max < 18 ? ageBounds.max : null);
      if (effectiveMin !== null && effectiveMin < 18) {
        list = list.filter((p) => !isAdultOnlyVenue(p, ADULT_OSM_VENUE_TYPES));
      }
    }
    if (sortBy === "rating") {
      list = [...list].sort((a, b) => {
        const ra = a.rating ?? -1;
        const rb = b.rating ?? -1;
        return rb - ra;
      });
    }
    if (sortBy === "popular") {
      list = [...list].sort((a, b) => {
        const savedDiff = (b.savedCount ?? 0) - (a.savedCount ?? 0);
        if (savedDiff !== 0) return savedDiff;
        // For OSM places (and any place where savedCount is equal), use rating
        // as a secondary popularity proxy so higher-rated venues surface first.
        return (b.rating ?? 0) - (a.rating ?? 0);
      });
    }
    if (sortBy === "nearest") {
      list = [...list].sort((a, b) => (a.distanceKm ?? 99999) - (b.distanceKm ?? 99999));
    }
    return category === "food" && !sortBy && !req.query.intentMode && !openNow ? listedHoursFirst(list) : list;
  }

  const cityLabel = destination.split(",")[0]?.trim() ?? null;
  // discoveryCtx.label (from DiscoveryLocationContext) takes precedence over generic label
  const ctxLabel  = discoveryCtx?.label ?? (contextMode ? contextModeLabel(contextMode, cityLabel) : null);

  const ageFilterMeta = {
    ageFilter,
    // `callerDobMissing` keeps its original, narrow meaning — the read
    // succeeded and there is no date of birth on the profile. It is no longer
    // the catch-all it became, because it was being sent to users whose date of
    // birth IS on file and who were told to go add one.
    callerDobMissing: ageFilter === "open_to_me" ? callerDobMissing : false,
    callerAgeState: ageFilter === "open_to_me" ? describeCallerAgeState(callerAgeState) : null,
    bounds: ageFilterBounds(),
  };

  // ── Cache lookup helper ────────────────────────────────────────────────────
  // Shared by L1 (in-memory) and L2 (Postgres) hit paths.  OSM places are
  // served from cache; community DB places are always re-queried (they change
  // more often and are not part of the OSM cache key).
  async function serveCachedPlaces(osmPlaces: DiscoveryPlace[], cacheLevel: string, cachedAt: number | null): Promise<void> {
    const distRef = userCoords ?? clientCoords;
    // destination! — narrowed by the guard above; TypeScript can't see it through the closure.
    const { places: dbPlaces, failedSources: dbFailedSources } = await loadCuratedAndCanonicalPlaces(destination!, category, distRef?.lat ?? null, distRef?.lng ?? null, viewerBlockedIds); if (overpassReadFailed(osmPlaces)) dbFailedSources.push(DISCOVERY_OVERPASS_SOURCE);  // kept rows of the backup: Overpass is still the source that was not read
    const osmWithDist = sortBy === "nearest" && distRef
      ? osmPlaces.map((p) =>
          p.lat != null && p.lng != null
            ? { ...p, distanceKm: Math.round(haversineKm(distRef.lat, distRef.lng, p.lat, p.lng) * 10) / 10 }
            : p,
        )
      : osmPlaces;
    const forYouA = await forYouCandidatesForServe(category, callerUserId, mergeAndDedup(osmWithDist, dbPlaces), req.log); const merged = forYouA.places;  // census-discovery §79 (C32): with 3455 on, a signed-in for_you candidate set is the one Compass's gates passed — the same set the cold path ranks. Off ⇒ the merge itself, same reference.
    const filtered = applyFilters(merged);

    // ── PDE mode (ruling D5=B — "rank every request") ──────────────────────────
    // This is the beam that makes `pde` mode actually change what a cache-A serve
    // returns. Cache A stores the user-INDEPENDENT candidate set (raw Overpass +
    // curated), never a per-user order; today serve points 1/2/3 hand that raw
    // order straight to the user, so `pde` mode was a labelled no-op. When the
    // mode resolves to pde AND the authenticated caller is in the D6 cohort, we
    // rank those same cached candidates for this viewer, per request, and serve
    // that order instead. `served: true` because this IS the serve path — its
    // result is what the user receives and it writes real impressions (serve
    // point 6's pattern). Fail-safe: anonymous callers, out-of-cohort users, or a
    // ranking error fall back to the legacy cached order, unchanged.
    let servedFiltered = filtered;
    let pendingA: (() => void) | undefined;
    let pdeScoredById: Map<string, ScoredCandidate<RankCandidate>> | null = null; let pdeServedStages: PdeStages | null = null;  // census-discovery §63 (DV-52 b): the SERVED call's stages, for the graph reading its rows record
    const cacheARanked = await cacheARankedEnabled(getServiceClient(), callerUserId); const pdeCohort = (callerUserId && engineMode.mode === "pde")  // census-discovery §79 (DV-03): 3456 ranks EVERY signed-in cache-A hit, in every mode, as the cold fetch already is. Off ⇒ false, and the admission below is the cohort decision itself.
      ? withCacheARankedAdmission(isInDiscoveryCohort(engineMode.cohort, callerUserId), cacheARanked)
      : withCacheARankedAdmission(null, cacheARanked);
    if (pdeCohort?.included && callerUserId) {
      try {
        const rankSc    = getServiceClient();
        const pdeViewer = await loadPdeViewer(
          rankSc, callerUserId, destination!.split(",")[0]?.trim().toLowerCase() ?? null,
        );
        const outcome = await rankForViewer(merged, pdeViewer, { sc: rankSc, served: true, walkOffset, deferAnalytics: walkOffset === undefined ? undefined : (emit) => { pendingA = emit; }, intentMode: req.query.intentMode, category, center: distRef });  // census-discovery §91: §78 H2 (the mode, read only under 3453) and §85 R1 (the tab bounds a generated row, only under 3480)
        // Same filters as the legacy path — comparing/serving a ranked full list
        // against a differently-filtered one would attribute to ranking what
        // filtering did.
        servedFiltered = applyFilters(outcome.ranked);
        pdeScoredById  = outcome.scoredById; pdeServedStages = outcome.stages;
      } catch (err) {
        req.log.warn({ err }, "discovery: pde ranking failed — serving legacy cached order");
        servedFiltered = filtered;
        pdeScoredById  = null; pdeServedStages = null;
      }
    } recordRankObligation({ owed: pdeCohort?.included === true, ranked: pdeScoredById !== null }); // census-discovery §54 H2: cache_bypass producer, in-process only

    // Sensing §8 — the live ranking layer, over the FULL filtered list's head
    // window and BEFORE the page slice, so it decides what page 1 contains
    // rather than only shuffling what page 1 already held. Flag OFF ⇒
    // `liveRanked.places` IS `servedFiltered` (same reference, no claim read).
    const liveRanked = await withDiscoveryLiveRank(getServiceClient(), servedFiltered, {
      mode: parseIntentMode(req.query.intentMode),
    }); const liveFailA = await liveReadFailuresOf(liveRanked, servedFiltered);  // census-discovery §79 (A07): the rows whose live read this serve owed and could not make
    const dismA = await dismissGatedPlaces(callerUserId, liveRanked.places, [...unreadSoFar, ...dbFailedSources]);  // "Not interested" — serve path 1 of 4.
    const gateA = await layoverGatedPlaces(callerUserId, dismA.places, "GET /discovery"); if (!gateA.ok) { sendDiscoveryRefusal(res, emptyDiscoveryPlacesEnvelope(destination ?? null, ctxLabel ?? null), gateA.refusal); return; }
    const windowA = discoveryPage(gateA.places, callerUserId, req.query, offset, PAGE_SIZE);
    if (!windowA) { res.status(409).json({ error: "discovery_walk_changed" }); return; }
    if (pdeScoredById) pendingA?.();
    const slice    = windowA.places.map(toPublic);  // A14 — the certified action universe gates the WHOLE set before the page slice, so pagination walks the gated set and `total` counts what was served. See lib/discoveryLayoverMode.ts.
    const totalMs  = Date.now() - t0;
    req.log.info({ cacheLevel, destination, category, totalMs, pdeServed: pdeScoredById !== null }, "discovery: cache hit");
    // §7 New-to-Me annotation — additive, order-preserving, flag-gated, fail-safe.
    const annotatedSlice = await annotateNewToMe(getServiceClient(), callerUserId, slice);
    const candidateSlice = await withDiscoveryCandidates(getServiceClient(), withRecommendationIds(annotatedSlice, exposure), {
      cacheLevel, cachedAt, scoredById: pdeScoredById, rankedBy: pdeScoredById ? "pde" : "none",
      liveRankById: liveRanked.applied ? liveRanked.byId : null,
    }).then((c) => withLiveClaimsWithheld(c, liveFailA));  // §79 (A07): a failed live read fails closed — row served, its "now" claim withheld
    sendDiscoveryPlacesEnvelope(res, {
      places: candidateSlice, total: gateA.places.length, ...windowA.fields, destination, context: ctxLabel, cached: true, ageFilterMeta,
      sourceSummary: { seededDbCount: dbPlaces.length, osmCount: osmPlaces.length, userCreatedCount: 0 },
      meta: {
        cacheLevel, timings: { totalMs },
        // Present only when 2850's flag is on. `readable: false` says the live
        // gates refused the read — a different fact from "no place was live".
        ...(liveRanked.applied
          ? { liveRank: { mode: liveRanked.mode, readable: liveRanked.readable, windowSize: liveRanked.windowSize, demoted: liveRanked.demoted } }
          : {}), ...liveSafetyEntry(liveFailA, slice),
      },
    }, dismA.failedSources, offset, gateA.summary);   // D11 serve path 1 of 4 — the cache-A serve. A14 — the `layover` key is attached in the send helper, beside `cursor` and for the same reason: four paths physically cannot disagree about its name or its position.
    // Stage 0 instrumentation — serve points 1/2/3. Fire-and-forget, after the
    // response. These three paths ran no ranker; before this they wrote nothing
    // at all, which is why the 'discovery' surface had no rows.
    if (callerUserId) {
      const servePoint =
        cacheLevel === "L1"       ? DiscoveryServePoint.CACHE_A_L1 :
        cacheLevel === "L2_fresh" ? DiscoveryServePoint.CACHE_A_L2_FRESH :
                                    DiscoveryServePoint.CACHE_A_L2_STALE;
      if (pdeScoredById) {
        // PDE ranked and served this cache-A request (mode=pde, in-cohort). Log
        // impressions carrying the real ranking features (serve point 6's
        // mechanism), tagged rankedInRequest + the cache-level serve point. Do
        // NOT also call logDiscoveryServe — that would write a second impression
        // row for every served item.
        const servedScored = slice
          .map((p) => pdeScoredById!.get(p.id))
          .filter((s): s is ScoredCandidate<RankCandidate> => s !== undefined);
        void logImpression(servedScored, callerUserId, "discovery", exposure.sessionId, {
          servePoint, route: "GET /discovery", rankedInRequest: true,
          destination: destination!, category, cacheLevel,
          engineMode: engineMode.mode, modeReason: engineMode.reason, ...servedGraphReadingFeatures(pdeServedStages), ...servedPipelineStageFeatures(pdeServedStages),  // §63 DV-52 (b) — the graph reading this order came from; no key at all with the modifiers off
        }, servedPageClock(exposure, slice));  // §48 DV-40/46 — the SAME exposure the response was stamped with, and the served positions
      } else {
        void logDiscoveryServe(getServiceClient(), {
          userId: callerUserId, servePoint, items: slice, sessionId: exposure.sessionId, servedAt: exposure.servedAt,  // DC-22 — the SAME exposure the response was stamped with, so an outcome reported against a served id lands on this row.
          context: {
            destination: destination!, category, cacheLevel,
            engineMode: engineMode.mode, modeReason: engineMode.reason,
          },
        });
      }

      // ── Stage 2 shadow — observe only, after the response has left ─────────
      //
      // THIS IS THE POINT THE WHOLE PACKET IS ABOUT. The user has already been
      // served, from cache, WITHOUT ANY RANKER HAVING RUN. PDE now ranks the
      // same candidates for this same viewer, and both pages are recorded.
      //
      // A divergence row from here says something no other measurement in this
      // system can say: not "two rankers disagree" but "one user's cold fetch
      // is still deciding what a different user sees, two hours later".
      //
      // Three properties, each load-bearing:
      //   - it runs after res.json(), so it cannot affect what was served;
      //   - `served: false` hands PDE a client that cannot write, so nothing
      //     downstream — DiscoveryRankingService included — can put a row in
      //     rank_events for a page nobody saw;
      //   - it is gated on mode === "shadow", so in legacy mode (today) not one
      //     line of it executes.
      // D6 cohort gate. `shadow` alone is not enough: the mode says WHAT, the
      // cohort says WHO, and without the second the first means everybody.
      // Operator ruling 2026-08-15 — shadow must not be enabled for any traffic
      // until this gate exists. Fail-closed: an absent or unreadable cohort
      // includes nobody, so a misconfiguration costs zero shadow runs rather
      // than shadowing the entire surface.
      const shadowCohort = engineMode.mode === "shadow" && pdeScoredById === null
        ? isInDiscoveryCohort(engineMode.cohort, callerUserId)
        : null;
      if (shadowCohort?.included) {
        void (async () => {
          try {
            const shadowSc  = getServiceClient();
            const shadowT0  = Date.now();
            const pdeViewer = await loadPdeViewer(
              shadowSc, callerUserId, destination!.split(",")[0]?.trim().toLowerCase() ?? null,
            );
            const shadowCands = category === "for_you" && forYouA.source === null ? await consolidatedForYouCandidates(callerUserId, merged, req.log, suppressWrites(shadowSc, () => {})) : forYouA; const outcome = await rankForViewer(shadowCands.places, pdeViewer, { sc: shadowSc, served: false, walkOffset, intentMode: req.query.intentMode });  // §79 (DC-14): for for_you the PDE side is the CONSOLIDATED pipeline — Compass's gates, then PDE — measured before 3455 is on
            // Same filters, same page window. Comparing a ranked full list
            // against a filtered page would report divergence that filtering
            // caused and ranking did not.
            const pdeLive = await withDiscoveryLiveRank(shadowSc, applyFilters(outcome.ranked), { mode: parseIntentMode(req.query.intentMode) }); const pdeGate = await layoverGatedPlaces(callerUserId, (await dismissGatedPlaces(callerUserId, pdeLive.places, [])).places, "GET /discovery"); const pdeFiltered = pdeGate.ok ? pdeGate.places : [];  // census-discovery §47 (DC-14): the PDE page passes the SAME post-rank layers the served legacy page did — live rank, "Not interested", Layover — or the row records divergence that a dismissal caused and ranking did not, and persists a place the viewer dismissed as a page PDE "would have served".
            const pdeSlice    = discoverySlice(pdeFiltered, offset, PAGE_SIZE, windowA.seen);
            await logDiscoveryShadowServe(shadowSc, {
              userId: callerUserId, servedAt: exposure.servedAt,
              destination: destination!, category, radiusKm, page, pageSize: PAGE_SIZE, sortBy,
              servePoint, cacheLevel,
              legacyIds:   slice.map((p) => p.id),
              // `12` Phase 9's diversity / place-diversity / save-rate axes are
              // computed from the PAGES, and both pages are in hand right here.
              // Passing ids alone is what made five of the six axes unanswerable.
              legacyItems: slice,
              legacyTotal: gateA.ok ? gateA.places.length : 0,  // §47: the SERVED total — the quantity pdeTotal counts — not the pre-dismissal list
              legacyMs:    totalMs,
              pdeIds:      pdeSlice.map((p) => p.id),
              pdeItems:    pdeSlice,
              pdeTotal:    pdeFiltered.length,
              pdeMs:       Date.now() - shadowT0,
              pdeStages:   { ...(outcome.stages as unknown as Record<string, unknown>), ...(shadowCands.source ? { candidateSource: shadowCands.source } : {}) },
              pdeSuppressedWrites: outcome.stages.suppressedWrites,
              engineMode:  engineMode.mode,
              modeReason:  engineMode.reason,
              cohortReason: shadowCohort.reason,
              cohortBucket: shadowCohort.bucket ?? null,
            });
          } catch (err) {
            req.log.warn({ err }, "discovery: shadow observation failed — the response was unaffected");
          }
        })();
      }
    } else { void logDiscoveryServe(getServiceClient(), { userId: "", servePoint: cacheLevel === "L1" ? DiscoveryServePoint.CACHE_A_L1 : cacheLevel === "L2_fresh" ? DiscoveryServePoint.CACHE_A_L2_FRESH : DiscoveryServePoint.CACHE_A_L2_STALE, items: slice, ...serveClockOf(exposure), context: { destination: destination!, category, cacheLevel, engineMode: engineMode.mode, modeReason: engineMode.reason } }); }  // §48 — an ANONYMOUS cache-A serve: no user-keyed row, one per-request row (lib/discoveryServeLog.ts foot)
  }

  // ── L1: in-process memory (fastest — zero network) ─────────────────────────
  if (cached && isFresh(cached)) {
    await serveCachedPlaces(cached.places, "L1", cached.cachedAt);
    return;
  }

  // ── L2: Postgres (survives restarts; stale-while-revalidate) ───────────────
  //
  // Fresh L2 entry → serve immediately (only DB places query, not Overpass).
  // Stale L2 entry → respond immediately with last-known data while a background
  //   goroutine re-fetches from Nominatim + Overpass and updates both caches.
  //   This eliminates cold-start blocking after a deploy or autoscale event.
  const dbCacheEntry = await readPlacesFromDb(key);
  if (dbCacheEntry) {
    // Populate L1 so the next in-process request skips the DB round-trip.
    setCacheA(key, { places: dbCacheEntry.entry.places as DiscoveryPlace[], cachedAt: dbCacheEntry.entry.cachedAt });

    if (!dbCacheEntry.isStale) {
      await serveCachedPlaces(dbCacheEntry.entry.places as DiscoveryPlace[], "L2_fresh", dbCacheEntry.entry.cachedAt);
      return;
    }

    // Stale: kick off background OSM revalidation, then serve stale data.
    // The background job does NOT block the response — only queryDbPlaces does.
    void (async () => {
      try {
        // Refresh the same centre that produced the stale result.
        // Name-only searches continue to resolve the city through the geocoder.
        const freshCoords = clientCoords ?? await geocodeCached(destination!);
        if (!freshCoords) return;
        const freshOsm = await queryOverpassDeduped(freshCoords.lat, freshCoords.lng, radiusM, category);
        const enriched  = freshOsm.length > 0 ? await enrichOsmSavedCounts(freshOsm) : freshOsm;
        if (enriched.length > 0) {
          setCacheA(key, { places: enriched, cachedAt: Date.now() });
          void writePlacesToDb(key, destination!, category, radiusKm, enriched, freshCoords);
        }
      } catch { /* non-fatal background revalidation */ }
    })();

    await serveCachedPlaces(dbCacheEntry.entry.places as DiscoveryPlace[], "L2_stale", dbCacheEntry.entry.cachedAt);
    return;
  }

  // ── Cache miss: full pipeline (Nominatim → Overpass → DB) ──────────────────
  try {
    const geocodeT0 = Date.now();
    const coords = clientCoords ?? await geocodeCached(destination);
    const geocodeMs = clientCoords ? 0 : Date.now() - geocodeT0;
    if (!coords) {
      res.json({ places: [], total: 0, destination, context: ctxLabel, cached: false, ageFilterMeta,
        sourceSummary: { seededDbCount: 0, osmCount: 0, userCreatedCount: 0 }, cursor: nextDiscoveryCursor(offset, PAGE_SIZE, 0) });  // DC-22 — not one of the four serve paths, but one envelope shape: an un-geocodable destination answers with `cursor: null`, not a missing key.
      return;
    }

    // Query OSM and DB in parallel for speed.
    // DB distance computation uses userCoords when available so that nearest
    // sort measures from the user's actual position. OSM always queries from
    // the destination centre — this is what gets cached and must not use user coords.
    const distRef = userCoords ?? coords;
    const osmT0 = Date.now();
    const [osmPlaces, { places: dbPlaces, failedSources: dbFailedSources }] = await Promise.all([
      discoverOsmPlaces(coords.lat, coords.lng, radiusM, category),
      loadCuratedAndCanonicalPlaces(destination, category, distRef.lat, distRef.lng, viewerBlockedIds),
    ]);
    const osmMs = Date.now() - osmT0; if (overpassReadFailed(osmPlaces)) dbFailedSources.push(DISCOVERY_OVERPASS_SOURCE);  // census-discovery §94.10 (DV-83): an Overpass read that failed is a failed source on every cold serve path (4, 5, 6), not a smaller city

    // Enrich OSM places with real save counts from discovery_places before
    // merging and caching.  A single batch SELECT by osm_id attaches savedCount
    // to any place saved by at least one user so the popular sort can order OSM
    // results by real traveler demand instead of relying solely on the OSM rating
    // field.  Enrichment runs before the cache write so subsequent cache-hit
    // requests get the counts without an extra round trip (counts are at most
    // 2 hours stale, which is acceptable for a popularity signal).
    const enrichedOsm = osmPlaces.length > 0
      ? await enrichOsmSavedCounts(osmPlaces)
      : osmPlaces;

    // When sortBy=nearest, recompute OSM place distances from the user's position
    // (OSM query ran from destination centre; cached entry will too on next request).
    const osmForMerge = sortBy === "nearest" && userCoords
      ? enrichedOsm.map((p) =>
          p.lat != null && p.lng != null
            ? { ...p, distanceKm: Math.round(haversineKm(userCoords.lat, userCoords.lng, p.lat, p.lng) * 10) / 10 }
            : p,
        )
      : enrichedOsm;

    const places = mergeAndDedup(osmForMerge, dbPlaces);

    // Only cache when we have results — avoids locking out a destination for
    // 2 hours if Overpass timed out or returned nothing transiently.
    if (enrichedOsm.length > 0) {
      setCacheA(key, { places: enrichedOsm, cachedAt: Date.now() });
      // L2 write (fire-and-forget) — persists across restarts for warm cold starts.
      if (!overpassReadFailed(enrichedOsm)) void writePlacesToDb(key, destination!, category, radiusKm, enrichedOsm, coords);  // the backup's smaller area is never stored as the city
    }

    // COMPASS_V1_RULE_BASED_ENABLED: for for_you tab, use Compass pipeline scoring
    // instead of the rule-based scoreWithContext to rank OSM places.
    const forYouM = await forYouCandidatesForServe(category, callerUserId, places, req.log); if (category === "for_you" && callerUserId) {  // §79 (C32): 3455 on ⇒ the Compass-ORDER branch below (serve points 4 and 5) gets no client, so it is not entered; the cold path below ranks forYouM.places
      const compassSc = forYouM.source === null ? getServiceClient() : null;  // §79 (C32): null ⇔ 3455 on — no Compass ordering, no Cache B
      if (compassSc) {
        try {
          const compassFlagOn = await isEnabled(compassSc, "COMPASS_V1_RULE_BASED_ENABLED");
          if (compassFlagOn) {
            // ── Candidate cache hit — skip expensive scoring pipeline ──────
            // Skip cache entirely for nearest sort — results depend on user
            // position which changes continuously, so a TTL-keyed entry would
            // return stale ordering with incorrect distances.
            const cCacheKey = compassCandidateCacheKey(callerUserId, destination, radiusKm, sortBy, clientCoords);
            const skipCache = sortBy === "nearest";
            const cBlockKey = authorizedContextKey(viewerBlockedIds, dbFailedSources);  // census-discovery §47: the author-exclusion fingerprint PLUS any source this request could not read, so a page ranked during an outage is never replayed after it.
            const cStored   = skipCache ? undefined : _compassCandidateCache.get(cCacheKey);
            // A page ranked under a DIFFERENT block set, or by a DIFFERENT
            // model/feature version, is not this request's to reuse; either
            // mismatch is a miss, so it falls through and re-ranks. The whole
            // rule — absence, freshness, authorization, version — is one pure
            // function so its precedence is testable (lib/discoveryCacheEligibility).
            const cAcceptance = cacheBEntryUsable(cStored ?? null, {
              nowMs: Date.now(),
              blockKey: cBlockKey,
              rankVersion: CURRENT_RANK_VERSION,
              ttlMs: COMPASS_CANDIDATE_CACHE_TTL_MS, eligibleDbIds: eligibleDbIdSet(dbPlaces),  // §47: a stored community/canonical row THIS request's read no longer returns (moderated, submitter no longer active, muted, merged) is revoked, and the page is re-ranked rather than replayed.
            });
            const cCacheHit = cAcceptance.usable ? cStored : undefined;
            if (cCacheHit) {
              const cFiltered = applyFilters(cCacheHit.places && withCurrentRows(cCacheHit.places, dbPlaces));  // census-discovery §47: the stored ORDER, the CURRENT row content — a moderated image or blurb is not replayed from the stored copy
              const cSafe = await withDiscoveryLiveSafety(getServiceClient(), cFiltered); const liveFailB = await liveReadFailuresOf(cSafe, cFiltered); const dismB = await dismissGatedPlaces(callerUserId, cSafe.places, dbFailedSources);  // "Not interested" — serve path 2 of 4. census-discovery §57 (A07): Sensing :129 on an order Compass owns — the demotion only, no live influence.
              const gateB = await layoverGatedPlaces(callerUserId, dismB.places, "GET /discovery"); if (!gateB.ok) { sendDiscoveryRefusal(res, emptyDiscoveryPlacesEnvelope(destination ?? null, ctxLabel ?? null), gateB.refusal); return; }
              const windowB = discoveryPage(gateB.places, callerUserId, req.query, offset, PAGE_SIZE);
              if (!windowB) { res.status(409).json({ error: "discovery_walk_changed" }); return; }
              const cSlice = windowB.places.map(toPublic);  // A14 — see serve path 1.
              req.log.info({ destination, cacheLevel: "compass_candidate_hit" }, "discovery: compass candidate cache hit");
              const cAnnotated = await annotateNewToMe(getServiceClient(), callerUserId, cSlice);
              // 06 §5: cachedAt is the entry's own write clock, which the TTL
              // check above already reads. Passing null discarded it.
              const cCandidates = await withDiscoveryCandidates(getServiceClient(), withRecommendationIds(cAnnotated, exposure), {
                cacheLevel: "compass_candidate_hit", cachedAt: cCacheHit.at, scoredById: null, rankedBy: "compass", liveRankById: cSafe.applied ? cSafe.byId : null,  // §57: demoted rows only
                // `06` §5 / DSV2-06 — the stored provenance is REPLAYED, not
                // rebuilt. `rankedAt` inside it is the moment the ranker ran;
                // re-stamping it here would report a rank that never happened.
                provenanceById: cCacheHit.provenanceById,
              }).then((c) => withLiveClaimsWithheld(c, liveFailB));  // §79 (A07): a failed live read fails closed — row served, its "now" claim withheld
              sendDiscoveryPlacesEnvelope(res, { places: cCandidates, total: gateB.places.length, ...windowB.fields, destination, context: ctxLabel, cached: true, ageFilterMeta,
                sourceSummary: { seededDbCount: dbPlaces.length, osmCount: osmPlaces.length, userCreatedCount: 0 }, ...liveSafetyMetaEntry(liveFailB, cSlice) }, dismB.failedSources, offset, gateB.summary);  // D11 serve path 2 of 4 — the Compass cache-B hit
              // Stage 0 — serve point 4. Replays a stored Compass order; no
              // ranker ran in this request, so rankedInRequest is false.
              void logDiscoveryServe(compassSc, {
                userId: callerUserId, servePoint: DiscoveryServePoint.CACHE_B_HIT, items: cSlice, sessionId: exposure.sessionId, servedAt: exposure.servedAt,
                context: {
                  destination, category, cacheLevel: "compass_candidate_hit",
                  engineMode: engineMode.mode, modeReason: engineMode.reason,
                },
                // The stored provenance is the SAME record the fresh rank wrote
                // (DV-04), so a replayed page reports the reasons the ranker
                // actually produced rather than none. `rankedInRequest` stays
                // false: the codes came from a ranker, not from this request.
                reasonCodesById: reasonCodesByIdFromProvenance(cCacheHit.provenanceById),
              });
              void observeForYouShadow({ engineMode, viewerId: callerUserId, servedAt: exposure.servedAt, destination, category, radiusKm, page, sortBy, offset, seen: windowB.seen, servePoint: DiscoveryServePoint.CACHE_B_HIT, cacheLevel: "compass_candidate_hit", legacySlice: cSlice, legacyTotal: gateB.places.length, legacyMs: Date.now() - t0, candidates: places, applyFilters, intentMode: parseIntentMode(req.query.intentMode), log: req.log }); return;  // §79 (DC-14): serve point 4 is inside the shadow comparison
            }

            const compassProfile = await getCompassProfile(compassSc, callerUserId);
            const localHour = localHourFor(nowUtcInstant(), null, await fetchUserTimezone(compassSc, callerUserId));
            const compassContext = buildCompassContext(compassProfile, defaultSignals(compassProfile, localHour));
            const compassItems   = places.map(discoveryPlaceToCompassItem);

            // Use the full feed-intelligence stack (pipeline + active-user
            // reward boosts + fair exposure) to rank ALL candidate items.
            // rankItemsForDiscovery returns a flat sorted list with no page-
            // size limit so discovery applies its own pagination below.
            const scored = await rankItemsForDiscovery(
              compassItems, compassProfile, compassContext, compassSc,
            );

            // `06` §5 candidate source — recorded from the READS that produced
            // the rows, before the merge loses the distinction. An id shape is
            // a guess; which retrieval returned the row is a fact.
            const cSourceById = candidateSourceMap(
              dbPlaces.map((p) => p.id),
              osmForMerge.map((p) => p.id),
            );
            // `06` §5 ranking timestamp — read ONCE, when the ranker returned,
            // and stamped identically on every row of this page.
            const cRankedAt = Date.now();
            const cProvenanceById = buildRankProvenance(scored, cSourceById, cRankedAt, {
              // rankItemsForDiscovery namespaces ids as `discovery:<id>`; the
              // served rows do not. Normalise so the provenance keys are the
              // ids the projection will look up.
              normalize: (id) => id.replace(/^discovery:/, ""),
            });

            // Build lookup so we can restore all original DiscoveryPlace fields
            const placeById = new Map(places.map((p) => [p.id, p]));
            const compassRanked: DiscoveryPlace[] = scored.map((r) => {
              const originalId = r.item.id.replace(/^discovery:/, "");
              return placeById.get(originalId) ?? {
                id: originalId, name: String(r.item.contentBody ?? ""),
                category: (r.item.interestTags ?? [])[0] ?? "places",
                type: null, description: null, distanceKm: null,
                lat: null, lng: null, tags: [], address: null,
                website: null, phone: null, openingHours: null,
                rating: null, isOpenNow: null,
              };
            });
            // Store scored candidates in cache before paginating so subsequent
            // requests within the TTL skip the full scoring pipeline.
            // Skip storage for nearest sort — position-dependent results must not be cached.
            if (!skipCache) {
              _compassCandidateCache.set(cCacheKey, {
                places: compassRanked, at: Date.now(), blockKey: cBlockKey,
                rankVersion: CURRENT_RANK_VERSION,
                provenanceById: cProvenanceById,
              });
              // Keyed per USER, so this is the Map that grows with adoption
              // rather than with content. Reclaim on every write.
              pruneAndBound(_compassCandidateCache, {
                max: COMPASS_CANDIDATE_MAX_ENTRIES,
                ttlMs: COMPASS_CANDIDATE_CACHE_TTL_MS,
                timestampOf: (e) => e.at,
              });
            }
            // Compass is authoritative: blocked/rejected items are excluded.
            // Only pipeline-passed items appear when the flag is enabled.
            const merged = compassRanked;
            const cFiltered  = applyFilters(merged);
            const cSafeC = await withDiscoveryLiveSafety(getServiceClient(), cFiltered); const liveFailC = await liveReadFailuresOf(cSafeC, cFiltered); const dismC = await dismissGatedPlaces(callerUserId, cSafeC.places, dbFailedSources);  // "Not interested" — serve path 3 of 4. census-discovery §57 (A07): the same demotion-only pass as serve path 2.
            const gateC = await layoverGatedPlaces(callerUserId, dismC.places, "GET /discovery"); if (!gateC.ok) { sendDiscoveryRefusal(res, emptyDiscoveryPlacesEnvelope(destination ?? null, ctxLabel ?? null), gateC.refusal); return; }
            const windowC = discoveryPage(gateC.places, callerUserId, req.query, offset, PAGE_SIZE);
            if (!windowC) { res.status(409).json({ error: "discovery_walk_changed" }); return; }
            const cSlice     = windowC.places.map(toPublic);  // A14 — see serve path 1.
            const cFreshAnnotated = await annotateNewToMe(getServiceClient(), callerUserId, cSlice);
            const cFreshCandidates = await withDiscoveryCandidates(getServiceClient(), withRecommendationIds(cFreshAnnotated, exposure), {
              cacheLevel: "compass_fresh_rank", cachedAt: Date.now(), scoredById: null, rankedBy: "compass", liveRankById: cSafeC.applied ? cSafeC.byId : null,  // §57: demoted rows only
              provenanceById: cProvenanceById,
            }).then((c) => withLiveClaimsWithheld(c, liveFailC));  // §79 (A07): a failed live read fails closed — row served, its "now" claim withheld
            sendDiscoveryPlacesEnvelope(res, { places: cFreshCandidates, total: gateC.places.length, ...windowC.fields, destination, context: ctxLabel, cached: false, ageFilterMeta,
              sourceSummary: { seededDbCount: dbPlaces.length, osmCount: osmPlaces.length, userCreatedCount: 0 }, ...liveSafetyMetaEntry(liveFailC, cSlice) }, dismC.failedSources, offset, gateC.summary);  // D11 serve path 3 of 4 — the Compass fresh rank
            // Stage 0 — serve point 5. The Compass ranker DID run here, but
            // this path has never written a rank_events row: it returns before
            // the logImpression call on the cold path below.
            void logDiscoveryServe(compassSc, {
              userId: callerUserId, servePoint: DiscoveryServePoint.COMPASS_FRESH_RANK, items: cSlice, sessionId: exposure.sessionId, servedAt: exposure.servedAt,
              context: {
                destination, category, cacheLevel: "compass_fresh_rank",
                engineMode: engineMode.mode, modeReason: engineMode.reason,
              },
              // `04` §5 reason codes. The Compass pipeline ran in THIS request,
              // so its grounded factors are the honest source for them.
              reasonCodesById: reasonCodesByIdFromProvenance(cProvenanceById),
            });
            void observeForYouShadow({ engineMode, viewerId: callerUserId, servedAt: exposure.servedAt, destination, category, radiusKm, page, sortBy, offset, seen: windowC.seen, servePoint: DiscoveryServePoint.COMPASS_FRESH_RANK, cacheLevel: "compass_fresh_rank", legacySlice: cSlice, legacyTotal: gateC.places.length, legacyMs: Date.now() - t0, candidates: places, applyFilters, intentMode: parseIntentMode(req.query.intentMode), log: req.log }); return;  // §79 (DC-14): serve point 5 is inside the shadow comparison
          }
        } catch (err) { /* DV-07 — KEEP the fall-through (a ranker failure degrades to the rule-based path, never a 500) but SAY SO: a degraded serve and a healthy one were indistinguishable from outside the process. */ req.log.warn({ err, destination, category, engineMode: engineMode.mode }, "discovery: compass rank path failed — degrading to the rule-based path"); }
      }
    }

    // ── Authenticated path: PDE ranking (ruling D5=B, ranking half) ──────────
    // The portavaRank + DiscoveryRankingService pipeline that used to live
    // inline here now lives in lib/discoveryPde.ts and is called from here. It
    // was MOVED, not copied (mechanic M2): there must be exactly one ranking
    // pipeline in the tree, or the shadow comparison this engine exists to feed
    // would be measuring drift between two implementations rather than the
    // reach of one.
    //
    // Nothing about this request changes. Same ranker, same inputs, same order,
    // same rank_events writes — served is true because this IS the serve path
    // and its result is what the user receives.
    //
    // What D5=B adds is not visible from this call site: the same function can
    // now be called over candidates that came from Cache A, on requests that
    // today end inside serveCachedPlaces having never reached a ranker at all.
    // Hoisted so it is accessible after the if/else block for per-page impression logging.
    let scoredByPlaceId = new Map<string, ScoredCandidate<RankCandidate>>(); let coldServedStages: PdeStages | null = null;  // census-discovery §63 (DV-52 b)
    let ranked: DiscoveryPlace[];
    let pendingD: (() => void) | undefined;
    if (callerUserId) { const places = forYouM.places;  // §79 (C32): the ONE ranker's input — for a 3455-on for_you request, Compass's eligible candidates; otherwise the merge itself (forYouM.places IS `places`)
      const rankSc   = getServiceClient();
      const rankCity = destination.split(",")[0]?.trim().toLowerCase() ?? null;
      const pdeViewer = await loadPdeViewer(rankSc, callerUserId, rankCity);
      const outcome   = await rankForViewer(places, pdeViewer, { sc: rankSc, served: true, walkOffset, deferAnalytics: walkOffset === undefined ? undefined : (emit) => { pendingD = emit; }, intentMode: req.query.intentMode, category, center: distRef });  // census-discovery §91: §78 H2 and §85 R1, as serve points 1/2/3
      ranked          = outcome.ranked;
      scoredByPlaceId = outcome.scoredById; coldServedStages = outcome.stages;
    } else {
      // Unauthenticated: keep existing distance/saved-count ordering
      ranked = discoveryCtx ? scoreWithContext(places, discoveryCtx) : places;
    }

    const filtered = applyFilters(ranked);
    // Sensing §8 — same live layer, same contract, on the cold path. Flag OFF ⇒
    // `coldLiveRanked.places` IS `filtered` (same reference, no claim read).
    const coldLiveRanked = await withDiscoveryLiveRank(getServiceClient(), filtered, {
      mode: parseIntentMode(req.query.intentMode),
    }); const liveFailD = await liveReadFailuresOf(coldLiveRanked, filtered);  // §79 (A07)
    const dismD = await dismissGatedPlaces(callerUserId, coldLiveRanked.places, [...unreadSoFar, ...dbFailedSources]);  // "Not interested" — serve path 4 of 4.
    const gateD = await layoverGatedPlaces(callerUserId, dismD.places, "GET /discovery"); if (!gateD.ok) { sendDiscoveryRefusal(res, emptyDiscoveryPlacesEnvelope(destination ?? null, ctxLabel ?? null), gateD.refusal); return; }
    const windowD = discoveryPage(gateD.places, callerUserId, req.query, offset, PAGE_SIZE);
    if (!windowD) { res.status(409).json({ error: "discovery_walk_changed" }); return; }
    if (coldServedStages) pendingD?.();
    const slice = windowD.places.map(toPublic);  // A14 — see serve path 1.
    // Log impressions for exactly the items that were served — after filter + page slice.
    if (callerUserId && scoredByPlaceId.size > 0) {
      const servedScored = slice
        .map((p) => scoredByPlaceId.get(p.id))
        .filter((s): s is ScoredCandidate<RankCandidate> => s !== undefined);
      // Stage 0 — serve point 6. This is the ONLY serve point that already
      // wrote a rank_events row; it keeps doing so through logImpression (which
      // carries the real ranking features) and gains only the serve-point
      // marker. It deliberately does NOT also call logDiscoveryServe — that
      // would write a second impression row for every served item.
      void logImpression(servedScored, callerUserId, "discovery", exposure.sessionId, {
        servePoint:      DiscoveryServePoint.COLD_FETCH_LEGACY_RANK,
        route:           "GET /discovery",
        rankedInRequest: true,
        destination,
        category,
        cacheLevel:      "miss",
        engineMode:      engineMode.mode,
        modeReason:      engineMode.reason, ...servedGraphReadingFeatures(coldServedStages), ...servedPipelineStageFeatures(coldServedStages),  // §63 DV-52 (b) — as serve points 1/2/3
      }, servedPageClock(exposure, slice));  // §48 DV-40/46 — the SAME exposure the response was stamped with
    } else { void logDiscoveryServe(getServiceClient(), { userId: callerUserId ?? "", servePoint: DiscoveryServePoint.COLD_FETCH_LEGACY_RANK, items: slice, ...serveClockOf(exposure), context: { destination: destination ?? "", category, cacheLevel: "miss", engineMode: engineMode.mode, modeReason: engineMode.reason, rankedInRequest: false } }); }  // §48 — anonymous ⇒ the per-request row only; signed-in with NO scores (a ranker that returned nothing) ⇒ item rows marked rankedInRequest:false, where before this line it wrote nothing and the ids on the response joined to no row
    const totalMs = Date.now() - t0;
    req.log.info(
      { destination, category, geocodeMs, osmMs, totalMs, cacheLevel: "miss",
        osmCount: osmPlaces.length, dbCount: dbPlaces.length },
      "discovery: cold fetch",
    );
    const coldAnnotated = await annotateNewToMe(getServiceClient(), callerUserId, slice);
    const coldCandidates = await withDiscoveryCandidates(getServiceClient(), withRecommendationIds(coldAnnotated, exposure), {
      // scoredByPlaceId is always a Map here; it is EMPTY when no per-user
      // ranker ran (anonymous caller, or a ranker failure). Empty ⇒ "none".
      cacheLevel: "miss", cachedAt: Date.now(),
      scoredById: scoredByPlaceId.size > 0 ? scoredByPlaceId : null,
      rankedBy:   scoredByPlaceId.size > 0 ? "pde" : "none",
      liveRankById: coldLiveRanked.applied ? coldLiveRanked.byId : null,
    }).then((c) => withLiveClaimsWithheld(c, liveFailD));  // §79 (A07): a failed live read fails closed — row served, its "now" claim withheld
    sendDiscoveryPlacesEnvelope(res, { places: coldCandidates, total: gateD.places.length, ...windowD.fields, destination, context: ctxLabel, cached: false, ageFilterMeta,
      sourceSummary: { seededDbCount: dbPlaces.length, osmCount: osmPlaces.length, userCreatedCount: 0 },
      meta: {
        cacheLevel: "miss", timings: { geocodeMs, osmMs, totalMs },
        ...(coldLiveRanked.applied
          ? { liveRank: { mode: coldLiveRanked.mode, readable: coldLiveRanked.readable, windowSize: coldLiveRanked.windowSize, demoted: coldLiveRanked.demoted } }
          : {}), ...liveSafetyEntry(liveFailD, slice),
      },
    }, dismD.failedSources, offset, gateD.summary);   // D11 serve path 4 of 4 — the cold fetch's legacy/PDE tail
  } catch (err) {
    req.log.error({ err }, "discovery route failed");
    // D11 / `11` §9. `meta.cacheLevel: "error"` was already here and was ALMOST
    // the fix — but it is a cache annotation, not a failure class, and no
    // consumer reads it as one. The named refusal is additive on top of it and
    // says the thing the envelope never said: `places: []` below is not a
    // result. Reachable on the shipping route by a Nominatim timeout or DNS
    // failure inside `geocodeCached` (routes/discovery.ts:378-421 — fetch
    // rejects, it does not return null), and by any throw out of the Compass
    // ranking or cache paths.
    sendDiscoveryRefusal(
      res,
      { places: [], total: 0, destination, context: ctxLabel ?? null, cached: false, ageFilterMeta: null,
        sourceSummary: { seededDbCount: 0, osmCount: 0, userCreatedCount: 0 },
        meta: { cacheLevel: "error", timings: { totalMs: Date.now() - t0 } },
      },
      classifyRefusal(err, "GET /discovery", "discovery_assembly_failed"),
    );
  }
});

// ── POST /api/discovery/already-known ──────────────────────────────────────────
// The EMIT side of New-to-Me: the discovery surface tells memory "I already know
// this place" about a served card. Until now the suppression signal existed
// (memory_retrieve's discovery filter consumes already_known — 2185/2196) but NO
// surface emitted it, because the served id (db/<uuid>, node/<id>) is not the
// discovery_places.id place memory keys on. This bridges the served id to that
// canonical id and reuses the existing memory_feedback write path (the same
// mechanism as POST /compass/me/memory/feedback) — no new table.
//
// Ownership is enforced by writing user_id from auth, never client input.
// Idempotent, and fail-safe: an id that maps to no discovery_places row is a 404
// rather than a silently-misfiled feedback row.
const discoveryAlreadyKnownSchema = z.object({
  placeId: z.string().min(1).max(200),
});
router.post("/discovery/already-known", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }
  const parsed = discoveryAlreadyKnownSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  try {
    const result = await recordDiscoveryAlreadyKnown(sc, auth.user.id, parsed.data.placeId);
    if (result === "not_found") {
      sendError(res, "not_found", "Place not found for feedback");
      return;
    }
    if (result === "error") {
      sendError(res, "db_error", "Could not record feedback", { exposeDetail: true });
      return;
    }
    res.status(201).json({ recorded: true });
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "discovery/already-known failed");
    sendError(res, "db_error", "Could not record feedback", { exposeDetail: true });
  }
});

// ── Unified discovery feed ─────────────────────────────────────────────────────
//
// GET /api/discovery/feed
//
// A single, cursor-paginated endpoint that merges OSM + discovery_places DB
// results and returns the unified envelope expected by the Discovery screen.
//
// Query params:
//   city / destination  string  City name (synonyms)
//   lat / lng           number  Skip geocoding when both provided
//   category            string  Single category (default: for_you)
//   categories          string  Comma-separated multi-category e.g. "food,beaches"
//   radiusKm            number  1–100 (default: 10)
//   limit               number  1–50 (default: 20)
//   cursor              string  Opaque pagination cursor (base64url-encoded offset)
//   includeEvents       0|1     Include events section (default: 1)
//   includePlaces       0|1     Include places section (default: 1)
//
// Response:
//   { places, events, posts, memories, sections, nextCursor, total,
//     destination, context, sourceSummary: { seededDbCount, osmCount, userCreatedCount } }

function encodeOffset(n: number): string {
  return Buffer.from(String(n)).toString("base64url");
}

function decodeOffset(cursor: unknown): number {  // only a cursor encodeOffset could have made; a damaged one starts again at the first page
  const raw = String(cursor).replace(/={1,2}$/, ""), offset = Number(Buffer.from(raw, "base64url").toString("utf8"));
  return Number.isSafeInteger(offset) && offset >= 0 && encodeOffset(offset) === raw ? offset : 0;
}

/**
 * GET /api/discovery/counts
 *
 * Returns result counts for all countable Discovery categories in a single HTTP
 * round-trip.  The server geocodes the destination once (using the dedup cache)
 * and fans out to all categories in parallel — using the per-category in-memory
 * cache wherever possible.
 *
 * Viewer exclusions and lasting dismissals apply here too. Context, age, a layover and
 * a person's choices still need the /api/discovery reads used by the category tabs.
 *
 * Query params:
 *   destination  string  (required)
 *   radiusKm     number  1–100 (default: 10)
 *   lat / lng    number  optional — skip Nominatim when already resolved
 */
const COUNTABLE_CATS = ["places", "food", "nightlife", "activities", "events", "beaches", "transport"] as const;

router.get("/discovery/counts", async (req, res) => {
  const destination = ((req.query.destination as string | undefined) ?? "").trim();
  if (!destination) {
    sendError(res, "invalid_payload", "destination is required");
    return;
  }

  const radiusKm     = Math.max(1, Math.min(100, parseFloat(req.query.radiusKm as string) || 10));
  const latParam     = req.query.lat  ? parseFloat(req.query.lat  as string) : null;
  const lngParam     = req.query.lng  ? parseFloat(req.query.lng  as string) : null;
  // Scope this search to a coarse cell before either cache or provider
  // sees the request. Never persist the changing position of the phone.
  // Nearest ordering uses the separate viewer position when available.
  const clientCoords = discoverySearchCentre(latParam, lngParam);

  const signed = req.headers.authorization !== undefined;
  const viewer = await countExclusions(req, res, destination);
  if (!viewer) return; const { excluded, dismissed } = viewer;

  // Only the provider rows are shared across viewers.
  const geo: GeocodeOutcome = clientCoords ? { ok: true, coords: { ...clientCoords, display: destination } } : await geocodeOutcome(destination);
  if (!geo.ok) { sendGeocodeRefusal(res, geo.err, "GET /discovery/counts", { counts: {}, destination, cached: false }); return; }
  const coords = geo.coords;
  // `null` here is a GENUINE "no such city" — plain empty answer, no refusal. See GEOCODE OUTAGES at the foot of this file.
  if (!coords) { res.json({ counts: {}, destination, cached: false }); return; }

  const radiusM = Math.round(radiusKm * 1_000);

  try {
    const results = await Promise.allSettled(
      COUNTABLE_CATS.map(async (cat) => {
        const k   = cacheKey(destination, cat, radiusKm, clientCoords);
        const hit = cache.get(k);
        // Cache A stores only provider places. Always merge current database rows,
        // including on a hit, without extending the provider entry's lifetime.
        const warm = hit && isFresh(hit) && !overpassReadFailed(hit.places) ? hit.places : undefined;  // a badge never counts the backup
        const [osmPlaces, catalog] = await Promise.all([
          warm ?? queryOverpassDeduped(coords.lat, coords.lng, radiusM, cat),
          loadCuratedAndCanonicalPlaces(destination, cat, coords.lat, coords.lng, excluded),
        ]);
        // D11 requires a complete provider and catalog read for each badge.
        // Apply the same moderation rules as the category page on every hit.
        // If visibility is unknown, omit the category and report the failure.
        if (catalog.failedSources.length) throw new Error(`catalog unreadable for ${cat}`); if (overpassReadFailed(osmPlaces)) throw new Error(`overpass unreadable for ${cat}`);  // census-discovery §94.10: the same rule for the OSM half
        const enriched = !warm && osmPlaces.length > 0
          ? await enrichOsmSavedCounts(osmPlaces)
          : osmPlaces;
        if (!warm && enriched.length > 0) setCacheA(k, { places: enriched, cachedAt: Date.now() });
        const governed = await governDiscoveryPlaces(getServiceClient(), mergeAndDedup(enriched, catalog.places), row => row.id);
        if (!governed.readable) throw new Error(`moderation unreadable for ${cat}`);
        return { cat, total: withoutSentAway(governed.rows, dismissed.sentAway, spotOf).length };
      }),
    );

    // WHY THE FAILED CATEGORIES ARE TRACKED AND NOT JUST SKIPPED.
    // `Promise.allSettled` never rejects, so the `catch` below is all but dead
    // and the real masquerade was HERE: every category could reject and this
    // route would still answer `200 { counts: {}, cached: true }` — the exact
    // body a city with nothing in it gets, plus a five-minute cache header
    // pinning the lie in every CDN between here and the user.
    const counts: Partial<Record<string, number>> = {};
    const failedCats: string[] = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") counts[r.value.cat] = r.value.total;
      else failedCats.push(COUNTABLE_CATS[i]);
    });

    if (failedCats.length === COUNTABLE_CATS.length) {
      // Nothing was counted. No Cache-Control: a failure must not be cached.
      sendDiscoveryRefusal(
        res,
        { counts: {}, destination, cached: false },
        discoveryRefusal("transient_db", "category_counts_failed", "GET /discovery/counts", "nothing", failedCats),
      );
      return;
    }

    if (failedCats.length > 0 || dismissed.unread.length > 0) {
      // Some counts are real and are served. The absent keys are NOT zeros, and
      // `failedSources` says which ones so a client can render them as unknown
      // instead of as none. An unread list of dismissals is named there too: the
      // counts then hold what the lists hold. Again no Cache-Control.
      sendDiscoveryRefusal(
        res,
        { counts, destination, cached: true },
        discoveryRefusal("transient_db", failedCats.length > 0 ? "category_counts_partial" : "dismissed_set_read_failed", "GET /discovery/counts", "partial", [...failedCats, ...dismissed.unread]),
      );
      return;
    }

    if (!signed) res.set("Cache-Control", "public, max-age=300");
    res.json({ counts, destination, cached: true });
  } catch (err) {
    req.log.error({ err }, "discovery/counts failed");
    // Kept for the synchronous throw that `allSettled` cannot absorb (a throw
    // from COUNTABLE_CATS.map itself, or from res.set). Same class and code as
    // the all-categories-failed arm above: from the caller's side they are the
    // same event — no count could be produced.
    sendDiscoveryRefusal(
      res,
      { counts: {}, destination, cached: false },
      classifyRefusal(err, "GET /discovery/counts", "category_counts_failed"),
    );
  }
});

router.get("/discovery/feed", async (req, res) => { if (req.query.ids !== undefined) { await answerEventPostsRecheck(req, res); return; }
  // One session id per feed load — mirrors the ranked feeds (routes/pulse.ts:112
  // returns `sessionId` in its envelope). It is returned to the client AND
  // handed to logDiscoveryServe, so the outcome route can narrow the impression
  // lookup to exactly this serve (rankEvents.ts:175 applies .eq("session_id")).
  // Without it a 'discovery' outcome would upgrade the most-recent impression
  // for the item across ALL discovery serve points — e.g. a stale GET /discovery
  // cache-hit row from a category tab — instead of the serve-point-7 row it came
  // from. Generated before the first response so every return path carries it.
  const feedSessionId = randomUUID();

  // ── Params ─────────────────────────────────────────────────────────────────
  const cityParam    = ((req.query.city ?? req.query.destination) as string | undefined)?.trim() || undefined;
  const latParam     = req.query.lat ? parseFloat(req.query.lat as string) : null;
  const lngParam     = req.query.lng ? parseFloat(req.query.lng as string) : null;
  const clientCoords =
    latParam != null && !isNaN(latParam) && lngParam != null && !isNaN(lngParam)
      ? { lat: latParam, lng: lngParam }
      : null;

  if (!cityParam && !clientCoords) {
    sendError(res, "invalid_payload", "city or lat+lng is required");
    return;
  }

  const rawCats = (req.query.categories as string | undefined)
    ?.split(",").map((s) => s.trim()).filter((s) => VALID_CATEGORIES.includes(s)) ?? [];
  const singleCat = VALID_CATEGORIES.includes(req.query.category as string)
    ? (req.query.category as string)
    : "for_you";
  const effectiveCats = rawCats.length > 0 ? rawCats : [singleCat];

  const radiusKm     = Math.max(1, Math.min(100, parseFloat(req.query.radiusKm as string) || 10));
  const limit        = Math.max(1, Math.min(50, parseInt(req.query.limit as string) || 20));
  const offset       = req.query.cursor ? decodeOffset(req.query.cursor as string) : 0;
  const includePlaces = req.query.includePlaces !== "0";
  const radiusM      = Math.round(radiusKm * 1000);

  // ── Resolve effective destination ──────────────────────────────────────────
  let destination = cityParam;
  let coords = clientCoords;

  if (!coords) {
    const geo = await geocodeOutcome(destination!);
    // An outage is refused and cached nowhere; a genuine miss keeps its plain empty answer. See GEOCODE OUTAGES at the foot of this file.
    if (!geo.ok) {
      sendGeocodeRefusal(res, geo.err, "GET /discovery/feed", emptyFeedEnvelope(destination ?? null, feedSessionId));
      return;
    }
    if (!geo.coords) {
      res.json(emptyFeedEnvelope(destination ?? null, feedSessionId));
      return;
    }
    coords = { lat: geo.coords.lat, lng: geo.coords.lng };
    if (!destination) destination = geo.coords.display.split(",")[0]?.trim();
  }

  // ── Viewer identity for event-post pipeline ───────────────────────────────
  // Auth header is optional on the feed; block-checking requires a viewer id.
  // When unauthenticated, pass null → fetchEventPostsForDiscovery returns [].
  let viewerId: string | null = null; let viewerUnresolved = false;  // census-discovery §98 (DV-83, §94.10): a Bearer token was presented and no viewer came back. The event-post read is then owed and cannot happen, which is a failed read, never an anonymous request's empty one
  // No event post is fetched until the viewer's block list has been READ: null
  // is "not read" (or no viewer), an empty set is "nobody is blocked".
  let blockedIds: Set<string> | null = null;
  // The same relationship plus the viewer's mutes, for community places. An
  // anonymous caller has nobody to exclude, so this starts empty; null means the
  // lookup failed, and submitterIsVisible then withholds every authored row.
  let placeBlockedIds: Set<string> | null = new Set<string>();
  try {
    const sc = getServiceClient();
    if (sc) {
      const authHeader = req.headers.authorization;
      if (authHeader?.startsWith("Bearer ")) {
        const token = authHeader.slice(7);
        const { data: userData, error: userErr } = await getGatedUser(sc, token, { log: req.log }); if (!userData?.user?.id && userErr && authServiceUnreachable(userErr)) viewerUnresolved = true;  // §98 (D-W11X2-21): a REJECTED token (Auth's coded 4xx verdict, or auth-js's named rejection) is an anonymous caller; a lookup that did not happen (throw, network, 408, 429, 5xx, a code-less 4xx, no status) leaves the viewer unresolved
        if (userData?.user?.id) {
          viewerId = userData.user.id;
          // Both directions of the block relationship, through the one helper
          // that owns that query (one round trip instead of two). It returns
          // null when the blocks table could not be read — PostgREST reports
          // that in `error` rather than throwing, so the catch below never
          // fires for it; that catch is about an UNRESOLVED VIEWER. Both
          // consumers fail CLOSED on a null:
          //  - event posts: the pipeline below runs only with a set that was
          //    read, so none is served, and the envelope names `event_posts`
          //    as a failed source, never as a city without event posts;
          //  - community places: `placeBlockedIds` is null too and
          //    submitterIsVisible withholds every authored row. Places also
          //    exclude the viewer's mutes (census-discovery §47); event posts
          //    are filtered by the block list alone.
          blockedIds = await fetchBlockedSet(sc, viewerId);
          placeBlockedIds = await withMutedAuthors(sc, viewerId, blockedIds);
          if (blockedIds === null) {
            req.log.warn(
              { userId: viewerId },
              "discovery/feed: the block list could not be read — event posts are withheld",
            );
          }
        }
      }
    } else if (req.headers.authorization?.startsWith("Bearer ")) viewerUnresolved = true;  // §98: a presented token and no service client to resolve it with
  } catch (err) { rethrowAccountGateRefusal(err);  // a banned or suspended caller, or an unreadable account state, is refused (403 / 503) by the global handler — never served as an unresolved or anonymous viewer
    // The viewer, or a block or mute read, threw instead of resolving. Their
    // restrictions are unknown, so nothing that depends on them is served.
    blockedIds = null; placeBlockedIds = null;
    if (viewerId === null && req.headers.authorization?.startsWith("Bearer ")) viewerUnresolved = true;  // §98: a thrown resolution is an unresolved viewer, not an anonymous one
    req.log.warn({ err, userId: viewerId }, "discovery/feed: viewer restrictions could not be read — event posts and authored places are withheld");
  }
  // An unresolved viewer may have blocked or muted any of the submitters.
  if (viewerUnresolved) placeBlockedIds = null;

  // ── Fetch places across all requested categories ───────────────────────────
  try { const eventPostsReadStatus = { readFailed: viewerUnresolved || (viewerId !== null && blockedIds === null) };  // census-discovery §94 (DV-83, hunk §80.7): whether the event-post read FAILED (§98: or was owed to a viewer who could not be resolved) — carried onto the envelope below, never served as a quiet city
    // TODO: denormalize is_event_post flag at write time to avoid per-request join
    const [categoryResults, eventPosts] = await Promise.all([
      Promise.all(
        effectiveCats.map(async (cat) => {
          const [rawOsmPlaces, directory] = includePlaces
            ? await Promise.all([
                discoverOsmPlaces(coords!.lat, coords!.lng, radiusM, cat),
                loadCuratedAndCanonicalPlaces(destination ?? "", cat, coords!.lat, coords!.lng, placeBlockedIds),
              ])
            : [[], { places: [], failedSources: [] }];
          const osmPlaces = await enrichOsmSavedCounts(rawOsmPlaces);
          // D11: `failedSources` names a database half that could not be read.
          // The feed still serves what was read — it is a real result and
          // withholding it would be its own lie — but the category is recorded
          // so the envelope can say those rows are missing rather than absent.
          const dbReadFailed = directory.failedSources.length > 0; const osmReadFailed = overpassReadFailed(rawOsmPlaces);  // §94.10: the OSM half can fail too
          const dbPlaces: DiscoveryPlace[] = directory.places;
          return { cat, osmPlaces, dbPlaces, dbReadFailed, osmReadFailed, merged: mergeAndDedup(osmPlaces, dbPlaces) };
        }),
      ),
      // Event-post pipeline — only runs when we have a viewer identity AND their block list;
      // [] for an unauthenticated request, and for a failed block read (which readStatus reports).
      viewerId && blockedIds
        ? fetchEventPostsForDiscovery({
            db:          getServiceClient()!,
            lat:         coords!.lat,
            lng:         coords!.lng,
            city:        destination ?? null,
            radiusKm,
            viewerId,
            blockedIds,
            seenPostIds: new Set<string>(), readStatus: eventPostsReadStatus,
          }).catch((_err) => {
            req.log.warn({ _err }, "discovery/feed: event-post fetch failed (non-fatal)");
            eventPostsReadStatus.readFailed = true; return [] as DiscoveryEventPost[];  // §94: a thrown fetch is a failed read, not an empty one
          }).then((posts) => keepRecommendations(getServiceClient(), viewerId, posts, (post) => recommendedPost({ author_id: post.authorId, content: post.content }))).then((posts) => posts.map((post) => ({ ...post, feedback: feedbackOf(null, post.content) })))
        : Promise.resolve([] as DiscoveryEventPost[]),
    ]);

    // Flatten, dedup across categories by id
    const seen = new Set<string>();
    const allPlaces: DiscoveryPlace[] = [];
    let totalOsm = 0;
    let totalDb  = 0;
    const failedCats: string[] = [];
    for (const { cat, osmPlaces, dbPlaces, dbReadFailed, osmReadFailed, merged } of categoryResults) { if (osmReadFailed && !failedCats.includes(DISCOVERY_OVERPASS_SOURCE)) failedCats.push(DISCOVERY_OVERPASS_SOURCE);  // §94.10 (DV-83)
      totalOsm += osmPlaces.length;
      totalDb  += dbPlaces.length;
      if (dbReadFailed) failedCats.push(cat);
      for (const p of merged) {
        if (!seen.has(p.id)) { seen.add(p.id); allPlaces.push(p); }
      }
    }
    const eligible = await dismissGatedPlaces(viewerId, allPlaces, []); failedCats.push(...eligible.failedSources);  // the category list's rules, once, on the merged set and before pagination: moderation (canonical and alias ids), dismissals, the person's choices
    const gateF = await layoverGatedPlaces(viewerId, eligible.places, "GET /discovery/feed"); if (!gateF.ok) { sendDiscoveryRefusal(res, emptyFeedEnvelope(destination ?? null, feedSessionId), gateF.refusal); return; } const total     = gateF.places.length;  // A14 — the feed serves the SAME merged discovery_places + OSM rows as GET /discovery, to the same traveller; see layoverGatedPlaces for what is NOT gated here and why.
    const slice     = gateF.places.slice(offset, offset + limit).map(toPublic);
    const nextOff   = offset + limit;
    const nextCursor = nextOff < total ? encodeOffset(nextOff) : null;

    // §7 New-to-Me annotation — additive, order-preserving, flag-gated, fail-safe.
    const feedAnnotated = await annotateNewToMe(getServiceClient(), viewerId, slice);
    const feedEnvelope = {
      places: stampServedRecommendations(feedAnnotated, exposureForResponse(res, viewerId, feedSessionId)),  // §48 DV-40 — positions 0..n-1, exactly as the serve log writes them
      events:   [],
      posts:    stampServedRecommendations(eventPosts as Array<DiscoveryEventPost & { id: string }>, exposureForResponse(res, viewerId, feedSessionId), feedAnnotated.length),  // …and the posts continue the same list
      memories: [],
      sections: [],
      nextCursor,
      total,
      destination: destination ?? null,
      context: null,
      sourceSummary: {
        seededDbCount:    totalDb,
        osmCount:         totalOsm,
        userCreatedCount: eventPosts.length,
      },
      sessionId: feedSessionId, ...(gateF.summary ? { layover: gateF.summary } : {}),
    };
    if (eventPostsReadStatus.readFailed) failedCats.push("event_posts"); if (failedCats.length > 0) {  // §94 (DV-83): the event posts are a source of this feed too
      // "nothing" only when the failure is the whole answer. If OSM or the event
      // posts produced anything, those items really were served and really are
      // exposure, so the refusal is "partial" and the serve below still logs
      // them — under-counting a real serve corrupts the denominator in the other
      // direction just as surely.
      const coverage = feedAnnotated.length === 0 && eventPosts.length === 0 ? "nothing" : "partial";
      sendDiscoveryRefusal(
        res, feedEnvelope,
        discoveryRefusal(failedCats.some((c) => c !== "event_posts") ? "transient_db" : viewerUnresolved ? "upstream_unavailable" : "transient_db", failedCats.some((c) => c !== "event_posts") ? "feed_places_read_failed" : viewerUnresolved ? "feed_viewer_unresolved" : "feed_event_posts_read_failed", "GET /discovery/feed", coverage, failedCats),  // §94 (D-W11X2-1): an event-post-only failure has its own code, so an alert on the places code is not raised by the posts
      );
    } else {
      res.json(feedEnvelope);
    }
    // Stage 0b — serve point 7. This route ranks nothing and caches nothing;
    // it is instrumented because the baseline must describe everything users
    // receive (D4=C), not only what the flag governs (D4=A). Both the places
    // page and the event posts are served, so both are logged. The sessionId is
    // the same one returned in the envelope above, so an outcome the client
    // reports against it upgrades exactly these rows.
    if (viewerId) {
      // D11, second half of the ruling: a REFUSED response must not enter the
      // exposure denominator. `logServeUnlessRefused` is the guard that is about
      // that invariant — see lib/discoveryRefusal.ts.
      logServeUnlessRefused(res, getServiceClient(), {
        userId: viewerId,
        servePoint: DiscoveryServePoint.FEED,
        route: "GET /discovery/feed",
        ...serveClockOf(exposureForResponse(res, viewerId, feedSessionId)),  // §48 — the response's own clock and session (feedSessionId)
        items: [
          ...slice.map((p) => ({ id: p.id })),
          ...eventPosts.map((p: DiscoveryEventPost) => ({ id: String((p as any).id), kind: "post" as const })),
        ],
        context: { destination: destination ?? "", categories: effectiveCats.join(","), offset },
      });
    } else { logServeUnlessRefused(res, getServiceClient(), { userId: "", servePoint: DiscoveryServePoint.FEED, route: "GET /discovery/feed", ...serveClockOf(exposureForResponse(res, null, feedSessionId)), items: slice.map((p) => ({ id: p.id })), context: { destination: destination ?? "", categories: effectiveCats.join(","), offset } }); }  // §48 — an ANONYMOUS feed serve: the per-request row only (no event posts are fetched without a viewer)
  } catch (err) {
    req.log.error({ err }, "discovery/feed failed");
    sendDiscoveryRefusal(
      res,
      {
        places: [], events: [], posts: [], memories: [], sections: [],
        nextCursor: null, total: 0, destination: destination ?? null, context: null,
        sourceSummary: { seededDbCount: 0, osmCount: 0, userCreatedCount: 0 },
        sessionId: feedSessionId,
      },
      classifyRefusal(err, "GET /discovery/feed", "feed_assembly_failed"),
    );
  }
});

// ── Community discovery route ──────────────────────────────────────────────────
//
// GET /api/discovery/community?city=Cebu[&type=hidden_gem|traveler_pick|all][&limit=20]
//
// Queries the `discovery_places` table and joins `profiles` to resolve
// submitted_by → { id, name, avatarUrl } so HighlightRing can fire on real UUIDs.
// No auth required — all community places are publicly readable.

export interface CommunityDiscoveryItem {
  id: string;
  city: string;
  name: string;
  placeType: "hidden_gem" | "traveler_pick";
  category: string;
  neighborhood: string | null;
  blurb: string | null;
  imageUrl: string | null;
  submittedBy: {
    id: string;
    /**
     * LEGACY byline. Carries the real name when the viewer may see it, else the
     * literal `@username` — a redaction SHAPE no other surface uses (the rule
     * everywhere else is a null name + a separate handle; see displayName).
     * Kept verbatim because travel-buddy-standalone renders it raw
     * (`components/DiscoveryWall.tsx` "By {submittedBy.name}") and this route
     * is live: changing this field changes what a user sees. Retire it once the
     * client resolves the byline through displayIdentity(displayName, handle).
     */
    name: string | null;  // census-discovery §94 (C19): null only under discovery_community_byline_canonical_enabled (3490), where it is the canonical displayName
    /**
     * CANONICAL byline, .agents/memory/display-name-privacy.md shape: the real
     * name iff the submitter is the viewer or opted in via
     * profile_privacy_settings.show_real_name; otherwise null. Never a handle.
     * The handle travels separately in `handle`.
     */
    displayName: string | null;
    avatarUrl: string | null;
    handle: string | null;
  } | null;
  savedCount: number;
  tag: string | null;
  note: string | null;
  rating: number | null;
  source: string;
  status: string;
  verified: boolean;
  createdAt: string;
  lat: number | null;
  lng: number | null;
  /** Community "Worth It" vote count — populated by the listing API. */
  worthItCount?: number | null;
  /** Average community review rating — populated by the listing API. */
  avgRating?: number | null;
  /** Number of community reviews — populated by the listing API. */
  reviewCount?: number | null;
}

const VALID_PLACE_TYPES = new Set(["hidden_gem", "traveler_pick", "all"]);

router.get("/discovery/community", async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.vary("Authorization");
  const city = (req.query.city as string | undefined)?.trim();
  if (!city) {
    sendError(res, "invalid_payload", "city is required");
    return;
  }

  if (!getServiceClient()) {
    res.json({ items: [], city, total: 0 });
    return;
  }

  // Accept place_type (canonical) or type (backward-compatible alias)
  const rawType  = (req.query.place_type ?? req.query.type) as string | undefined;
  const typeFilter = VALID_PLACE_TYPES.has(rawType ?? "") ? rawType! : "all";
  const limit    = Math.max(1, Math.min(100, parseInt(req.query.limit as string) || 20));
  const sortBy   = (req.query.sortBy as string | undefined) === "rating" ? "rating"
    : (req.query.sortBy as string | undefined) === "popular" ? "popular"
    : null;

  // Age filter params for community discovery
  const VALID_AGE_FILTERS_COMM = ["any", "open_to_me", "18_plus", "21_plus", "under_30", "30_plus", "custom"] as const;
  const rawAgeFilter = req.query.ageFilter as string | undefined;
  const ageFilterComm = VALID_AGE_FILTERS_COMM.includes(rawAgeFilter as any)
    ? (rawAgeFilter as typeof VALID_AGE_FILTERS_COMM[number])
    : "any";
  const customMinAge = req.query.customMinAge ? parseInt(req.query.customMinAge as string) : null;
  const customMaxAge = req.query.customMaxAge ? parseInt(req.query.customMaxAge as string) : null;

  // ── Viewer identity, resolved at most once ─────────────────────────────────
  // Three things here need to know who is asking: the open_to_me age filter
  // (immediately below), the blocked-submitter filter (after the query), and
  // the saved-state lookup (further down — the one place this route already
  // spent an auth.getUser). Routing all three through this resolver is what
  // lets the block filter cost no extra round trip; an open_to_me request used
  // to spend TWO and now spends one. A caller with no Bearer header never
  // triggers the call at all, so anonymous requests are untouched.
  //
  // The PROMISE is memoised, not the value, so concurrent callers share the one
  // in-flight lookup rather than racing to start a second.
  let communityViewerId: string | null = null, communityViewerUnresolved = false;  // the second: as `viewerUnresolved` of the feed (census-discovery §98)
  let commViewerPromise: Promise<string | null> | null = null;
  function resolveCommunityViewer(): Promise<string | null> {
    if (!commViewerPromise) {
      commViewerPromise = (async () => {
        const authHeader = req.headers.authorization;
        if (!authHeader?.startsWith("Bearer ")) return null;
        const authSc = getServiceClient();
        if (!authSc) return null;
        try {
          const { data: authData, error: authErr } = await getGatedUser(authSc, authHeader.slice(7).trim(), { log: req.log });
          communityViewerId = (authData?.user?.id as string | undefined) ?? null; communityViewerUnresolved = communityViewerId === null && authErr != null && authServiceUnreachable(authErr);
        } catch (gateErr) { rethrowAccountGateRefusal(gateErr); communityViewerUnresolved = true; /* degrade gracefully — an unresolved viewer is not an error here; a restricted account or an unreadable account state is, and is refused */ }
        return communityViewerId;
      })();
    }
    return commViewerPromise;
  } if (req.headers.authorization?.startsWith("Bearer ")) await resolveCommunityViewer(); if (req.query.ids !== undefined) { await answerCommunityRecheck(req, res, city, communityViewerId); return; }  // a PRESENTED token meets the account-state gate before anything is served: the lookup is lazy, and a banned or suspended caller whose request never needed a viewer id would otherwise have been served. Memoised, so this is the one Auth round trip the request was already going to make; a request with no token still makes none.

  // Optional auth — needed only for open_to_me to resolve caller DOB
  let commCallerAge: number | null = null;
  let commCallerDobMissing = false;
  let commCallerAdultUnconfirmed = false;
  let commCallerAgeState: GateAge["state"] | null = null;
  if (ageFilterComm === "open_to_me") {
    const ageSc    = getServiceClient();
    const viewerId = await resolveCommunityViewer();
    if (ageSc && viewerId) {
      // Through the seam, same as the OSM route above.
      const gate = await resolveGateAge(ageSc, viewerId);
      commCallerAgeState = gate.state;
      if (gate.state === "ok") commCallerAge = gate.age;
      else commCallerAdultUnconfirmed = true;
    } else if (communityViewerUnresolved) commCallerAdultUnconfirmed = true;
    if (commCallerAge === null && !commCallerAdultUnconfirmed) commCallerDobMissing = true;
  }

  function communityAgeBounds(): { min: number | null; max: number | null } | null {
    switch (ageFilterComm) {
      case "any":        return null;
      case "18_plus":    return { min: 18, max: null };
      case "21_plus":    return { min: 21, max: null };
      case "under_30":   return { min: null, max: 29 };
      case "30_plus":    return { min: 30, max: null };
      case "custom":     return (customMinAge !== null || customMaxAge !== null)
                           ? { min: customMinAge, max: customMaxAge }
                           : null;
      case "open_to_me": return commCallerAge !== null
                           ? { min: commCallerAge, max: commCallerAge }
                           : null;
      default:           return null;
    }
  }

  try {
    const sc = getServiceClient()!;

    let query = sc
      .from("discovery_places")
      .select(`
        id,
        city,
        name,
        place_type,
        category,
        neighborhood,
        blurb,
        image_url,
        submitted_by,
        saved_count,
        tag,
        note,
        rating,
        source,
        status,
        verified,
        created_at,
        lat,
        lng,
        profiles:submitted_by!left ( id, name, avatar_url, username, account_status, is_private, show_profile_picture_publicly, user_account_states!user_account_states_user_id_fkey(state, expires_at) )
      `)
      .ilike("city", city.trim())
      .eq("status", "active")
      .order(sortBy === "rating" ? "rating" : sortBy === "popular" ? "saved_count" : "created_at", { ascending: false, nullsFirst: false });

    // Secondary tiebreaker: when primary scores are tied or all NULL (e.g. a city
    // with no saves yet on popular sort), fall back to newest-first so the ordering
    // is deterministic and never silently reverts to arbitrary DB natural order.
    if (sortBy === "popular" || sortBy === "rating") {
      query = query.order("created_at", { ascending: false });
    }

    query = query.limit(limit);

    if (typeFilter !== "all") {
      query = query.eq("place_type", typeFilter);
    }

    // Age filtering: show only places accessible to the effective caller age.
    // Interpretation: a place is accessible to someone of age X when
    //   min_age IS NULL OR min_age <= X  (place doesn't require more than X years)
    //   max_age IS NULL OR max_age >= X  (place doesn't cap at below X years)
    const ageBoundsComm = communityAgeBounds();
    if (commCallerAdultUnconfirmed) {
      // Not a confirmed adult, and no age to stand in for one. The only honest
      // answer to "places open to me" is the places that are open to everyone:
      // those with no minimum age at all. No number is invented to get there.
      query = query.is("min_age", null);
    }
    if (ageBoundsComm) {
      if (ageBoundsComm.min !== null) {
        query = query.or(`min_age.is.null,min_age.lte.${ageBoundsComm.min}`);
      }
      if (ageBoundsComm.max !== null) {
        query = query.or(`max_age.is.null,max_age.gte.${ageBoundsComm.max}`);
      }
    }

    const { data, error } = await query;

    if (error) {
      req.log.error({ err: error }, "discovery/community query failed");
      // D11 / `11` §9. This is serve point 10's single read: if it fails there is
      // no community half at all, so the empty body below is the failure and not
      // a city without curated places.
      sendDiscoveryRefusal(
        res,
        { items: [], city, total: 0 },
        discoveryRefusal("transient_db", "community_places_read_failed", "GET /discovery/community"),
      );
      return;
    }

    // ── Blocked submitters ───────────────────────────────────────────────────
    // The most exposed of the community surfaces: this query joins profiles and
    // returns the submitter's name, avatar and handle, so an unfiltered row puts
    // a blocked person's BYLINE in front of the viewer who blocked them, not
    // just their pick. Same rule and the same helper as the feed surfaces — see
    // submitterIsVisible, including what a null set means.
    //
    // Applied here, before nameVisibilitySet and before items are built, so a
    // blocked submitter's display name is never resolved and `total` counts what
    // the viewer actually received. Skipped entirely when the query came back
    // empty, so a request that would not have resolved a viewer still doesn't.
    const rawRows = (data ?? []) as any[];
    let rows = rawRows, dismissalsUnread: string[] = [];
    if (rawRows.length > 0) {
      const viewerId = await resolveCommunityViewer();
      const blocked  = viewerId ? await withMutedAuthors(sc, viewerId, await fetchBlockedSet(sc, viewerId)) : communityViewerUnresolved ? null : new Set<string>(); const inactive = inactiveSubmittersFromEmbed(rawRows);  // census-discovery §47: mutes join blocks (fail-closed), and a submitter whose account is not `active`, or is suspended or banned, loses both the pick and the byline — the standing is read from the byline embed above, no second round trip.
      rows = rawRows.filter((row: any) => submitterIsVisible(row.submitted_by, blocked) && submitterInGoodStanding(row.submitted_by, inactive)); rows = await keepRecommendations(sc, viewerId, rows, (row) => ({ kind: "place", authorId: row.submitted_by, title: row.name, labels: [row.category, row.place_type, isInternalTag(row.tag) ? null : row.tag] })); const shown = await withoutHeldOrDismissed(viewerId, rows); if (!shown.holdsRead) { sendDiscoveryRefusal(res, { items: [], city, total: 0 }, discoveryRefusal("transient_db", "community_place_holds_unreadable", "GET /discovery/community", "nothing", ["canonical_place_governance"])); return; } ({ rows, dismissalsUnread } = shown); if (communityViewerUnresolved) dismissalsUnread = [DISCOVERY_VIEWER_SOURCE];  // as on the place page (dismissGatedPlaces): a held place is never served; a dismissal that could not be read is said on the answer below
    }

    // Universal display-name rule: submitter names show @handle unless opted in.
    const allowedSubmitterNames = await nameVisibilitySet(
      getServiceClient(),
      rows.map((r: any) => r.submitted_by).filter(Boolean),
    );

    // SELF-EXEMPTION, applied before the opt-in check.
    // .agents/memory/display-name-privacy.md: "The viewer must always see their
    // own name (self-exemption before the opt-in check)." Without this a user
    // who has not opted in, looking at a place THEY submitted, sees their own
    // byline rendered as `@username` — the redaction rule turned on its author.
    // Not a leak (it withholds rather than reveals), but it is the same rule
    // behaving differently here than in discoverySearch.ts:539, compass.ts and
    // safeReturn.ts, all of which exempt the viewer.
    // resolveCommunityViewer() is memoised (commViewerPromise), so this costs no
    // extra auth round trip when the block filter above already resolved it.
    // Guarded on rows.length to preserve the property documented above: a
    // request whose query came back empty still resolves no viewer.
    const selfSubmitterId = rows.length > 0 ? await resolveCommunityViewer() : null; const followedSubmitters = await readBylineFollowEdges(sc, selfSubmitterId, rows.map(bylineProfileOf));  // census-discovery §53 — the avatar gate's follower term; read only when a private or opted-out byline needs it

    const bylineCanonical = rows.length > 0 && (await isFlagEnabled(sc, "discovery_community_byline_canonical_enabled")); const items: CommunityDiscoveryItem[] = rows.map((row: any) => {  // census-discovery §94 (C19, W11A-B2): the canonical byline, read once per request and only when a byline will be built
      const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
      return {
        id:           row.id,
        city:         row.city,
        name:         row.name,
        placeType:    (row.place_type ?? "hidden_gem") as "hidden_gem" | "traveler_pick",
        category:     row.category ?? "hidden_gem",
        neighborhood: row.neighborhood ?? null,
        blurb:        row.blurb ?? null,
        imageUrl:     row.image_url ?? null,
        submittedBy:  profile
          ? (() => {
              // One decision, two presentations. `nameAllowed` is the whole
              // privacy rule (self-exemption first, then opt-in); the two
              // fields below differ only in the SHAPE they give a withheld
              // name, never in whether it is withheld.
              const nameAllowed = (profile.id as string) === selfSubmitterId
                || allowedSubmitterNames.has(profile.id as string);
              return {
                id:          profile.id as string,
                name:        (nameAllowed
                  ? (profile.name ?? "Traveler")
                  : (profile.username ? `@${profile.username}` : "Traveler")) as string, ...(bylineCanonical ? { name: nameAllowed ? ((profile.name ?? null) as string | null) : null } : {}),  // §94 (C19): ON ⇒ the real name iff nameAllowed, else null — never a handle; OFF ⇒ the legacy shape above, byte for byte
                displayName: nameAllowed ? ((profile.name ?? null) as string | null) : null,
                avatarUrl:   communityBylineAvatar(profile, selfSubmitterId, followedSubmitters),  // §53 — lib/mediaFeedItem.ts's avatar gate: own / follower / public-and-not-opted-out
                handle:      (profile.username ?? null) as string | null,
              };
            })()
          : null,
        savedCount: (row.saved_count as number) ?? 0,
        // `tag` doubles as an internal OSM dedup key on seeded rows
        // (e.g. "osm:node/4089438971" — see scripts/seed-discovery-places.ts)
        // and must never reach the client as a display label. Fall back to a
        // humanized category so seeded Traveler Picks still show a real chip.
        tag:       isInternalTag(row.tag) ? humanizeCategory(row.category) : (row.tag ?? null),
        note:      row.note ?? null,
        rating:    row.rating != null ? parseFloat(row.rating) : null,
        source:    row.source ?? "traveler",
        status:    row.status ?? "provisional",
        verified:  Boolean(row.verified),
        createdAt: row.created_at as string,
        lat:       row.lat != null ? parseFloat(row.lat) : null,
        lng:       row.lng != null ? parseFloat(row.lng) : null,
      };
    });
    const layoverGate = items.length > 0 ? await discoveryLayoverGate(sc, await resolveCommunityViewer(), items, "GET /discovery/community") : null;  if (layoverGate && !layoverGate.ok) { sendDiscoveryRefusal(res, { items: [], city, total: 0 }, layoverGate.refusal); return; }  const servedItems = layoverGate ? serveUnderLayoverGate(layoverGate, items) : items;  // A14 — only the certified action universe may be shown; a FAILED read refuses instead of shipping a shorter list. See lib/discoveryLayoverMode.ts.
    // Batch-fetch saved state and vote/review aggregates in parallel (both non-fatal)
    const placeIds = servedItems.map((i) => i.id);
    const savedPlaceIds = new Set<string>();
    // Identity comes from resolveCommunityViewer above — this block used to own
    // the route's single auth.getUser, and the serve log below reads the same
    // memoised value. Keeping the resolution in one place is what stops the
    // blocked-submitter filter from adding a second round trip here.
    const [, voteAgg] = await Promise.all([
      (async () => {
        try {
          const commSc   = getServiceClient();
          const viewerId = placeIds.length > 0 ? await resolveCommunityViewer() : null;
          if (viewerId && commSc) {
            const { data: userCols } = await commSc
              .from("collections")
              .select("id")
              .eq("owner_id", viewerId);
            const colIds = ((userCols ?? []) as any[]).map((c) => c.id as string);
            if (colIds.length > 0) {
              const { data: savedItems } = await commSc
                .from("collection_items")
                .select("entity_id")
                .eq("entity_type", "place")
                .in("collection_id", colIds)
                .in("entity_id", placeIds);
              for (const s of (savedItems ?? []) as any[]) savedPlaceIds.add((s as any).entity_id as string);
            }
          }
        } catch { /* non-fatal */ }
      })(),
      batchFetchVoteAndRatingAggregates(getServiceClient(), placeIds, "place"),
    ]);

    res.json({
      items: stampServedRecommendations(servedItems, exposureForResponse(res, communityViewerId)).map((i) => {  // §48 DV-40 — every served item carries its exposure id, anonymous included
        const a = voteAgg.get(i.id);
        return {
          ...i,
          isSaved: savedPlaceIds.has(i.id),
          ...(a ? { worthItCount: a.worthItCount, avgRating: a.avgRating, reviewCount: a.reviewCount } : {}),
        };
      }),
      city,
      total: servedItems.length,
      ageFilterMeta: {
        ageFilter:         ageFilterComm,
        callerDobMissing:  ageFilterComm === "open_to_me" ? commCallerDobMissing : false,
        callerAgeState:    ageFilterComm === "open_to_me" ? describeCallerAgeState(commCallerAgeState) : null,
        bounds:            communityAgeBounds(),
      }, ...(layoverGate?.summary ? { layover: layoverGate.summary } : {}), ...(dismissalsUnread.length === 0 ? {} : { refusal: discoveryRefusal(communityViewerUnresolved ? "upstream_unavailable" : "transient_db", communityViewerUnresolved ? "community_viewer_unresolved" : "community_dismissals_unreadable", "GET /discovery/community", "partial", dismissalsUnread) }),
    });

    // Serve point 10 — ruling D4=C: the baseline must describe everything users
    // receive, not only what the flag will govern. This route returned items and
    // recorded nothing, so it was a hole in exactly that baseline.
    //
    // AFTER res.json and deliberately un-awaited: logDiscoveryServe is
    // fire-and-forget, never throws, and is itself gated on
    // discovery_serve_log_enabled, so this adds no latency and cannot fail the
    // request. It no-ops for anonymous callers, because rank_events.user_id is
    // NOT NULL — a limit of the table, not of this call site.
    logServeUnlessRefused(res, getServiceClient(), {
      userId:     communityViewerId ?? "",
      servePoint: DiscoveryServePoint.COMMUNITY,
      items:      servedItems.map((i) => ({ id: i.id })),
      route:      "/discovery/community", ...serveClockOf(exposureForResponse(res, communityViewerId)),  // §48 — the SAME exposure the response was stamped with; an anonymous caller now writes the per-request row
      context:    { city, ageFilter: ageFilterComm },
    });
  } catch (err) {
    req.log.error({ err }, "discovery/community route failed");
    sendDiscoveryRefusal(
      res,
      { items: [], city, total: 0 },
      discoveryRefusal("transient_db", "community_assembly_failed", "GET /discovery/community"),
    );
  }
});

/**
 * POST /api/discovery/community  — submit a new community place (hidden gem or traveler pick).
 * Requires auth. Inserts via service role client to bypass RLS (P-256 JWT key rotation).
 */
router.post("/discovery/community", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return; if (await refuseIfTrustRestricted(res, getServiceClient(), auth.user.id, "messaging")) return; // census-discovery §84 / TRV2-08: messaging (lane C reading)

  const sc = getServiceClient();
  if (!sc) {
    res.status(503).json({ ok: false, reason: "server_not_configured" });
    return;
  }

  const {
    city,
    name,
    place_type,
    category,
    neighborhood,
    blurb,
    tag,
    note,
    rating,
    lat,
    lng,
    photos,
  } = req.body as Record<string, unknown>;

  if (!city || typeof city !== "string" || city.trim().length === 0) {
    sendError(res, "invalid_payload", "city is required");
    return;
  }
  if (!name || typeof name !== "string" || name.trim().length === 0) {
    sendError(res, "invalid_payload", "name is required");
    return;
  }
  const VALID_PLACE_TYPES_POST = new Set(["hidden_gem", "traveler_pick"]);
  if (!place_type || !VALID_PLACE_TYPES_POST.has(place_type as string)) {
    sendError(res, "invalid_payload", "place_type must be hidden_gem or traveler_pick");
    return;
  }

  const ratingNum = rating != null ? parseFloat(String(rating)) : null;
  if (ratingNum !== null && (isNaN(ratingNum) || ratingNum < 0 || ratingNum > 5)) {
    sendError(res, "invalid_payload", "rating must be between 0 and 5");
    return;
  }

  const latNum = lat != null ? parseFloat(String(lat)) : null;
  const lngNum = lng != null ? parseFloat(String(lng)) : null;
  if (latNum !== null && (isNaN(latNum) || latNum < -90 || latNum > 90)) {
    sendError(res, "invalid_payload", "lat must be between -90 and 90");
    return;
  }
  if (lngNum !== null && (isNaN(lngNum) || lngNum < -180 || lngNum > 180)) {
    sendError(res, "invalid_payload", "lng must be between -180 and 180");
    return;
  }

  const cityTrim = (city as string).trim();
  const nameTrim = (name as string).trim(); if (Array.isArray(photos) && photos.some((photo) => typeof photo === "string" && namesAnotherPersonsFile(photo, auth.user.id))) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; }

  // ── Duplicate check ──────────────────────────────────────────────────────────
  // Reject if an active place with the same city + name already exists (case-insensitive).
  const { data: existingPlace, error: dupeCheckErr } = await sc
    .from("discovery_places")
    .select("id")
    .ilike("city", cityTrim)
    .ilike("name", nameTrim)
    .eq("status", "active")
    .limit(1)
    .maybeSingle();

  if (dupeCheckErr) {
    sendError(res, "db_error", dupeCheckErr.message);
    return;
  }

  if (existingPlace) {
    res.status(409).json({
      ok: false,
      error: "duplicate_place",
      message: "A place with that name already exists in this city",
    });
    return;
  }

  // Auto-geocode the place name + city when the caller didn't supply coordinates.
  // A 4-second timeout prevents this from blocking the response when Nominatim is slow.
  // If geocoding fails or times out, we insert with null coords — the place still appears
  // in the list view; it just won't be pinned on the map.
  let finalLat = latNum;
  let finalLng = lngNum;
  let geocoded = false;
  if (finalLat === null || finalLng === null) {
    try {
      const neighborhoodStr = typeof neighborhood === "string" && neighborhood.trim()
        ? `${neighborhood.trim()}, `
        : "";
      const geoQuery = `${(name as string).trim()}, ${neighborhoodStr}${(city as string).trim()}`;
      const geoResult = await Promise.race([
        geocode(geoQuery),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 4_000)),
      ]);
      if (geoResult) {
        finalLat = geoResult.lat;
        finalLng = geoResult.lng;
        geocoded = true;
      }
    } catch {
      /* non-fatal — insert without coordinates */
    }
  }

  try {
    // Validate and sanitise the optional photos array (max 3 CDN URL strings).
    const photosArr: string[] | null = Array.isArray(photos)
      ? (photos as unknown[])
          .filter((p): p is string => typeof p === "string" && p.length > 0)
          .slice(0, 3)
      : null;

    const { data, error } = await sc
      .from("discovery_places")
      .insert({
        city:         cityTrim,
        name:         nameTrim,
        place_type:   place_type as string,
        category:     typeof category === "string" ? category.trim() : null,
        neighborhood: typeof neighborhood === "string" ? neighborhood.trim() || null : null,
        blurb:        typeof blurb === "string" ? blurb.trim() || null : null,
        tag:          typeof tag === "string" && !isInternalTag(tag.trim()) ? tag.trim() || null : null,  // `osm:<type>/<n>` is a key of the seed and no word of a traveler: it would speak for another place
        note:         typeof note === "string" ? note.trim() || null : null,
        rating:       ratingNum,
        lat:          finalLat,
        lng:          finalLng,
        submitted_by: auth.user.id,
        source:       "traveler",

        // Written as an explicit key rather than `...(await provenanceStamp(…))`.
        // The spread made this payload statically unresolvable, so
        // check:write-path-columns could not verify ANY column here against the
        // live schema — the site was a blind spot, and the check fails on new
        // blind spots by design. provenanceStamp can only ever contribute
        // source_id ({ source_id } or {}), and source_id is nullable with no
        // default, so writing NULL is equivalent to omitting the key.
        source_id:  (await provenanceStamp(sc, "traveler")).source_id ?? null,
        status:       "active",
        verified:     false,
        photos:       photosArr && photosArr.length > 0 ? photosArr : null,
      })
      .select("id, name, city, place_type, status, created_at")
      .single();

    if (error) {
      req.log.error({ err: error }, "discovery/community POST insert failed");
      res.status(500).json({ ok: false, reason: "insert_failed" });
      return;
    }

    res.status(201).json({ ok: true, place: data, geocoded });
  } catch (err) {
    req.log.error({ err }, "discovery/community POST unexpected error");
    res.status(500).json({ ok: false, reason: "unexpected_error" });
  }
});

/**
 * POST /api/discovery/community/:placeId/save  — save a community discovery place.
 * Increments saved_count on discovery_places and upserts a row in
 * discovery_place_saves so the user's saved set persists across sessions.
 * Requires the 0029 and 0062 tables and migration 4355 for transactional saves.
 * Gracefully returns ok:false if either table does not exist yet.
 */
router.post("/discovery/community/:placeId/save", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { placeId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(placeId)) {
    sendError(res, "invalid_payload", "Invalid place id");
    return;
  }
  const sc = getServiceClient();
  if (!sc) { res.json({ ok: false, reason: "server_not_configured" }); return; }
  try {
    // 4355 checks the active place, author and current exclusions at the
    // write. The save receipt and popularity increment commit together.
    const { data, error } = await sc.rpc("discovery_save_community_place", {
      actor: user.id, item: placeId,
    });
    if (error?.code === "PT409") {
      sendError(res, "not_found", "Place not found"); return;
    }
    if (error || data !== true) {
      res.json({ ok: false, reason: "unavailable" }); return;
    }
    res.json({ ok: true, placeId });
  } catch {
    res.json({ ok: false, reason: "unavailable" });
  }
});

/**
 * GET /api/discovery/community/saved-ids
 * Returns the list of community place IDs saved by the current user.
 * Used by the mobile app to pre-populate the filled-bookmark state across sessions.
 * Returns { ids: string[] } — empty array on any error (fail-open).
 * Requires migration 0062_discovery_place_saves.sql.
 */
router.get("/discovery/community/saved-ids", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { res.json({ ids: [] }); return; }
  try {
    const { data, error } = await sc
      .from("discovery_place_saves")
      .select("place_id")
      .eq("user_id", user.id);
    // D11 / `11` §9. `{ ids: [] }` is what a user who has saved nothing gets, and
    // it was also what a user got when the save table could not be read. The
    // mobile client uses this list to pre-fill the bookmark state, so the two
    // answers differ by exactly "every bookmark you own silently disappears".
    if (error) {
      sendDiscoveryRefusal(
        res,
        { ids: [] },
        discoveryRefusal("transient_db", "saved_ids_read_failed", "GET /discovery/community/saved-ids"),
      );
      return;
    }
    res.json({ ids: (data ?? []).map((r: { place_id: string }) => r.place_id) });
  } catch {
    sendDiscoveryRefusal(
      res,
      { ids: [] },
      discoveryRefusal("transient_db", "saved_ids_read_failed", "GET /discovery/community/saved-ids"),
    );
  }
});

// ── Place reports ──────────────────────────────────────────────────────────────

const PLACE_REPORT_REASONS = [
  "spam", "offensive", "inaccurate", "unsafe", "duplicate", "other",
] as const;

const placeReportSchema = z.object({
  reason: z.enum(PLACE_REPORT_REASONS),
  notes:  z.string().max(500).optional(),
});

/**
 * POST /api/discovery/community/:placeId/report
 * Submit a moderation report for a community discovery place.
 * One report per (place, reporter) pair — subsequent calls from the same user
 * update the existing row (upsert).
 */
router.post("/discovery/community/:placeId/report", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { placeId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(placeId)) {
    sendError(res, "invalid_payload", "Invalid place id");
    return;
  }

  const parsed = placeReportSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { res.status(503).json({ ok: false, reason: "server_not_configured" }); return; }

  // Verify the place exists and is active
  const { data: place, error: placeErr } = await sc
    .from("discovery_places")
    .select("id")
    .eq("id", placeId)
    .maybeSingle();

  if (placeErr || !place) {
    sendError(res, "not_found", "Place not found");
    return;
  }

  const { error } = await sc
    .from("discovery_place_reports")
    .upsert(
      {
        place_id:    placeId,
        reporter_id: user.id,
        reason:      parsed.data.reason,
        notes:       parsed.data.notes ?? null,
        created_at:  new Date().toISOString(),
      },
      { onConflict: "place_id,reporter_id" },
    );

  if (error) {
    sendError(res, "db_error", error.message);
    return;
  }

  res.json({ ok: true });
});

// ── Wikidata enrichment ───────────────────────────────────────────────────────
//
// Proxies a single Wikidata entity fetch and caches the result so repeated
// opens of the same place sheet don't hammer the public API.
//
// TTL: 24 h (Wikidata structured data changes infrequently).

const WIKIDATA_CACHE_TTL_MS = 24 * 60 * 60 * 1_000;

interface WikidataCacheEntry {
  data: WikidataEnrichment;
  cachedAt: number;
}

const _wikidataCache = new Map<string, WikidataCacheEntry>();

export interface WikidataEnrichment {
  /** English short description from Wikidata (e.g. "palace in Versailles, France"). */
  description: string | null;
  /** Full URL of the English Wikipedia article, when the entity has an enwiki sitelink. */
  wikipediaUrl: string | null;
  /** Wikimedia Commons image URL via Special:FilePath, when the entity has a P18 claim. */
  commonsImageUrl: string | null;
}

/**
 * GET /api/discovery/wikidata/:wikidataId
 *
 * Returns structured enrichment for a single Wikidata entity (Qnnn).
 * No auth required — all data is public.
 *
 * Response: WikidataEnrichment
 */
router.get("/discovery/wikidata/:wikidataId", async (req, res) => {
  const { wikidataId } = req.params;

  // Validate: must be Q followed by one or more digits.
  if (!/^Q[1-9]\d*$/.test(wikidataId)) {
    sendError(res, "invalid_payload", "wikidataId must be a valid Wikidata entity id (Q…)");
    return;
  }

  // L1: in-process memory cache.
  const cached = _wikidataCache.get(wikidataId);
  if (cached && Date.now() - cached.cachedAt < WIKIDATA_CACHE_TTL_MS) {
    res.json(cached.data);
    return;
  }

  // Fetch from Wikidata API.
  // props=descriptions|sitelinks/urls|claims gives us exactly what we need.
  const url = new URL("https://www.wikidata.org/w/api.php");
  url.searchParams.set("action", "wbgetentities");
  url.searchParams.set("ids", wikidataId);
  url.searchParams.set("format", "json");
  url.searchParams.set("languages", "en");
  url.searchParams.set("props", "descriptions|sitelinks/urls|claims");

  let raw: { ok: boolean; status: number; body: unknown; invalidJson: boolean };
  try {
    raw = await readDiscoveryProvider(url.toString(), {
      headers: { "User-Agent": "TravelBuddy/1.0 (travel-buddy-app; discovery)" },
    }, async response => {
      if (!response.ok) return { ok: false, status: response.status, body: null, invalidJson: false };
      try { return { ok: true, status: response.status, body: await response.json(), invalidJson: false }; }
      catch { return { ok: true, status: response.status, body: null, invalidJson: true }; }
    });
  } catch {
    sendError(res, "upstream_error", "Wikidata fetch failed");
    return;
  }

  if (!raw.ok) {
    sendError(res, "upstream_error", `Wikidata returned ${raw.status}`);
    return;
  }

  if (raw.invalidJson) {
    sendError(res, "upstream_error", "Wikidata response was not valid JSON");
    return;
  }

  const entities = (raw.body as Record<string, unknown>)?.entities as Record<string, unknown> | undefined;
  const item = entities?.[wikidataId] as Record<string, unknown> | undefined;

  if (!item || (item as { missing?: string }).missing !== undefined) {
    // Entity doesn't exist on Wikidata — return empty enrichment and cache it.
    const empty: WikidataEnrichment = { description: null, wikipediaUrl: null, commonsImageUrl: null };
    _wikidataCache.set(wikidataId, { data: empty, cachedAt: Date.now() });
    res.json(empty);
    return;
  }

  // Extract English description.
  const descriptions = item.descriptions as Record<string, { value: string }> | undefined;
  const description: string | null = descriptions?.en?.value ?? null;

  // Extract English Wikipedia URL from sitelinks.
  const sitelinks = item.sitelinks as Record<string, { url?: string; title?: string }> | undefined;
  const enwiki = sitelinks?.enwiki;
  let wikipediaUrl: string | null = null;
  if (enwiki?.url) {
    wikipediaUrl = enwiki.url;
  } else if (enwiki?.title) {
    wikipediaUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(enwiki.title)}`;
  }

  // Extract Commons image from P18 claim (image property).
  let commonsImageUrl: string | null = null;
  const claims = item.claims as Record<string, unknown[]> | undefined;
  const p18 = claims?.P18;
  if (Array.isArray(p18) && p18.length > 0) {
    const snak = (p18[0] as Record<string, unknown>)?.mainsnak as Record<string, unknown> | undefined;
    const dv = snak?.datavalue as Record<string, unknown> | undefined;
    const filename = dv?.value as string | undefined;
    if (filename && typeof filename === "string" && filename.trim()) {
      commonsImageUrl = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(filename.trim())}`;
    }
  }

  const enrichment: WikidataEnrichment = { description, wikipediaUrl, commonsImageUrl };
  _wikidataCache.set(wikidataId, { data: enrichment, cachedAt: Date.now() });
  res.json(enrichment);
});

// ─────────────────────────────────────────────────────────────────────────────
// GEOCODE OUTAGES — the seventh refusal class at its call sites.
//
// OWNER RULING, 2026-09-14, verbatim:
//   "Add upstream_unavailable for upstream dependency failures. Do not cache
//    rate limits or outages as 'this location does not exist.'"
//
// WHAT WAS WRONG
// ==============
// `geocode()` answered a Nominatim 429/503 with `return null`, which is also
// what it answers when Nominatim is healthy and simply has no such place. Two
// different facts, one value. `geocodeCached` then stored that null for TWENTY-
// FOUR HOURS in L1 (`_geocodeMemory`) and, for a truthy result, in L2
// (`discovery_geocode_cache`). Downstream, three routes read the null and
// answered `200 { counts: {} }` / `200 { places: [] }` — the body a genuinely
// empty city gets, with `/discovery/counts` adding `Cache-Control: max-age=300`
// so every CDN in the path kept a copy.
//
// Net effect of one rate-limit response: the city stopped existing, for
// everyone, for a day, from cache, with nothing in the response saying so.
//
// THE FIX IS A TYPE DISTINCTION, NOT A FLAG
// =========================================
// `geocode()` now THROWS `UpstreamUnavailableError` for an outage and still
// returns `null` — and ONLY null — for a genuine miss.
//
// The throw does the caching half by itself and that is the point of choosing a
// throw over a sentinel: in `geocodeCached` the two `_geocodeMemory.set` calls
// and the `writeGeocodeToDb` call all sit AFTER the `await geocode(...)`, so a
// rejection skips every one of them structurally. There is no "do not cache
// this" flag anyone can forget to pass, and `_geocodePending.delete` still runs
// in the `.finally`, so the next caller retries instead of joining a dead
// promise. `geocodeCached` therefore needed no edit at all — which is the
// strongest form this fix could take: the invariant holds because of the shape
// of the code rather than because of a rule written next to it.
//
// A genuine miss is UNCHANGED and still caches. It is a fact about the world,
// it is what the 24-hour cache is for, and Nominatim's 1 req/s fair-use policy
// is the reason not to re-ask a settled question. Marking it as a refusal would
// be the same lie inverted, and it has its own control in the test file.
//
// WHERE THE CLASS IS EMITTED
// ==========================
//   GET /discovery/counts  — `sendGeocodeRefusal` below, reached from the
//                            coords resolution (the `geo.ok` branch).
//   GET /discovery/feed    — same, from the destination resolution.
//   GET /discovery         — its existing catch, via `classifyRefusal`: the
//                            geocode call is inside that try, so the route
//                            already refused; it refused with the WRONG CLASS.
//
// The fourth `geocodeCached` caller is the background L2 revalidation inside
// GET /discovery, whose own `catch` already swallows failures by design — it
// serves nothing and holds no response, so there is nobody to refuse to. The
// fifth is `geocode()` direct in POST /discovery/community, which races a 4s
// timeout and inserts the place without coordinates on failure; that is a write
// path, it already degrades honestly, and no empty collection is served.
//
// RESIDUAL, STATED RATHER THAN HIDDEN
// ===================================
// Overpass is the OTHER upstream on these routes and it has the SAME defect:
// `queryOverpass` returns `[]` on a non-ok response (see the comment on
// `queryOverpassDeduped`, which records that a real egress-IP throttle "silently
// served {places: [], total: 0}"). It is NOT fixed here. Making it throw changes
// the contract of four call sites including the per-category `allSettled` fan-out
// in `/discovery/counts`, where an Overpass outage would currently surface as
// `transient_db` on every category — i.e. the same wrong-class defect, one
// dependency over. It is a separate change with a separate blast radius and is
// reported as this lane's outstanding residual rather than half-done here.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The result of asking the geocoder, with the two failure modes kept apart.
 *
 * `ok: true, coords: null` is "the geocoder answered: no such place".
 * `ok: false`              is "we could not ask".
 * Collapsing those two back into one nullable is the whole defect, so the type
 * is written so that a caller must name which one it is handling.
 */
type GeocodeOutcome =
  | { readonly ok: true;  readonly coords: { lat: number; lng: number; display: string } | null }
  | { readonly ok: false; readonly err: unknown };

/** `geocodeCached`, with an outage turned into a value the caller must branch on. */
async function geocodeOutcome(location: string): Promise<GeocodeOutcome> {
  try {
    return { ok: true, coords: await geocodeCached(location) };
  } catch (err) {
    return { ok: false, err };
  }
}

/**
 * Send the empty envelope WITH the refusal that says why it is empty.
 *
 * Deliberately routed through `classifyRefusal` rather than hard-coding
 * `upstream_unavailable`: an error that reaches here without being an
 * `UpstreamUnavailableError` is a genuine internal fault, and it must keep
 * saying `transient_db` rather than borrow a class that would send an operator
 * to look at somebody else's service.
 */
function sendGeocodeRefusal<T extends object>(
  // `Response` is the fetch Response in this module (see fetchWithTimeout), so
  // the express one is taken from the function this forwards to rather than by
  // adding a second, shadowing import of the same name.
  res: Parameters<typeof sendDiscoveryRefusal>[0],
  err: unknown,
  route: string,
  envelope: T,
): void {
  logger.warn({ route, err }, "discovery: geocoder unavailable — refusing rather than answering 'no such city'");
  sendDiscoveryRefusal(res, envelope, classifyRefusal(err, route, "geocode_failed"));
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /discovery's curated half — the last D11 residual, and its emitter.
//
// WHY THIS BLOCK IS HERE AND NOT BESIDE `loadCuratedAndCanonicalPlaces`, WHICH
// IS WHERE A READER WILL LOOK FOR IT FIRST.
// This file is cited 78 times by ANCHORED census citations of the form
// `routes/discovery.ts:<line>#<symbol>`, which `npm run check:doc-citations`
// re-reads and fails the moment the named symbol is no longer on the named
// line. The highest such citation is at :3477. Inserting this block at its
// natural home — around :1290 — would have moved 61 of those anchors, 48 of
// them in `docs/architecture/`, which this lane does not own. So the CHANGE at
// :1272-1310 is exactly line-neutral and the new declarations live below the
// last anchor. It is also, as it happens, the right neighbourhood: this is
// where the file already keeps `sendGeocodeRefusal`, the other helper whose
// whole job is sending a refusal in a 200 envelope.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The name `GET /discovery` gives the curated retrieval on `refusal.failedSources`.
 *
 * A SOURCE, not a category. `GET /discovery/search` names the buckets of its
 * fan-out (routes/discoverySearch.ts `FAN_SOURCES` — "places", "hidden_gems", …)
 * because the reader of a refusal has to know WHICH PART of the answer is not
 * usable, and on this route the unusable part is one retrieval, not one tab.
 * It is the same string `queryDbPlaces` already logs as its failure `code`, so
 * the server log and the wire agree about what broke.
 */
const DISCOVERY_CURATED_SOURCE = "discovery_places";

/**
 * The name `GET /discovery` gives the CANONICAL retrieval on `failedSources`.
 *
 * `public.places` — the registry the FSQ backfill populates, and the source that
 * carries essentially every row in every city outside the eight demo cities
 * `discovery_places` covers. §30.5's third open item was that this half "cannot
 * report failure at all — it returns `[]` for unreadable and empty alike, so
 * `failedSources` can only ever name the curated half", and named it as the next
 * instance of the class §30.1 closed. It is the table name, for the same reason
 * `DISCOVERY_CURATED_SOURCE` is: the wire and the server log agree about what
 * broke, and `queryCanonicalPlaces` already logs `canonical_places_read_failed`.
 */
const DISCOVERY_CANONICAL_SOURCE = "places";

/*
 * The names of the viewer's dismissals on `failedSources` are DISMISSAL_SOURCES (lib/lastingDismissals.ts).
 *
 * NOT retrievals like the two above — no place ever came from them. Each names a
 * FILTER that could not be applied, and it is on the same wire key because the
 * question a client asks of `failedSources` is the same in both cases: which
 * part of this answer is not what it should be. The DIRECTION of the error
 * differs, and that is worth stating rather than leaving to be discovered: a
 * failed retrieval means the page may be MISSING places; a failed dismissal read
 * means the page may CONTAIN places the viewer asked to be rid of. Both are
 * "this page is not right", and neither is a reason to serve nothing.
 *
 * `rank_events` is the table, on the same principle as the other two: the server
 * log and the wire agree about what broke. So is `compass_user_preferences`, and
 * `dismissed_place_links` stands for several tables that hold the links.
 */

/**
 * The refusal `code` for a given set of failed retrievals.
 *
 * ONE frozen code would have made a canonical-only failure indistinguishable on
 * the wire from a curated-only one — the same collapse this whole block exists
 * to undo, one level up: `failedSources` would name the difference while `code`
 * denied it, and a consumer keying on `code` (the cheaper thing to do) would
 * read them as the same event.
 *
 * The curated-only string is UNCHANGED. Four serve-path cases and one control in
 * `src/test/discoveryCuratedSourceRefusal.test.ts` assert it, and D11's contract
 * as shipped says `discovery_places_read_failed` for that case; broadening it to
 * cover both halves would silently re-label every refusal already in flight.
 */
function discoveryPlaceSourcesCode(failedSources: readonly string[]): string { const withOverpass = overpassSourcesCode(failedSources); if (withOverpass) return withOverpass;  // census-discovery §94.10: Overpass reports too
  const curated   = failedSources.includes(DISCOVERY_CURATED_SOURCE);
  const canonical = failedSources.includes(DISCOVERY_CANONICAL_SOURCE);
  if (curated && canonical) return "discovery_place_sources_read_failed";
  if (canonical) return "canonical_places_read_failed";
  // The dismissal list failing ALONE. Previously unreachable — this function is
  // only called with a non-empty `failedSources`, and the only two members were
  // the two retrievals — so nothing that works today changes. Without this
  // branch a dismissal-only failure would fall through to
  // `discovery_places_read_failed` and tell a client the curated retrieval
  // broke, which is a false statement about a healthy read.
  if (!curated && failedSources.includes(DISCOVERY_VIEWER_SOURCE)) return "discovery_viewer_unresolved"; if (!curated && DISMISSAL_SOURCES.some((source) => failedSources.includes(source))) {
    return "dismissed_set_read_failed";
  }
  return "discovery_places_read_failed";
}

/**
 * What `loadCuratedAndCanonicalPlaces` produced, and what it could not read.
 *
 * The second field is the reason the type exists. A bare `DiscoveryPlace[]`
 * cannot express "these rows, and one source that never answered", so returning
 * one made a half-failed read arithmetically identical to a small city — at the
 * single funnel every `GET /discovery` serve path draws from.
 */
interface CuratedAndCanonicalPlaces {
  /** The merged, deduped rows. Exactly what the previous return value was. */
  places: DiscoveryPlace[];
  /**
   * Retrievals whose read FAILED, in `refusal.failedSources` spelling. EMPTY on
   * the healthy path AND on a genuinely empty city — an empty result is not a
   * refused one, and a `failedSources` that is always populated names nothing.
   *
   * BOTH DB halves can appear here, in merge order. The curated half could from
   * the start; the canonical half could not, because `queryCanonicalPlaces`
   * answered `[]` for an unreadable table and an empty one alike — §30.5's third
   * open item, and the reason an earlier revision of this comment said a
   * canonical failure "is not representable and is deliberately NOT guessed at".
   * It is representable now and is read, not guessed: `null` from the reader,
   * never falsiness. A source that ANSWERED is still never named, including a
   * tab whose vocabulary maps to no canonical rows, where the registry is not
   * consulted at all — naming a healthy source is the same untruth inverted.
   */
  failedSources: string[];
}

/**
 * Send one of `GET /discovery`'s four serve-path envelopes, naming the curated
 * source when this request could not read it.
 *
 * THE FOUR PATHS: the cache-A serve (`serveCachedPlaces`, L1/L2_fresh/L2_stale),
 * the Compass cache-B hit, the Compass fresh rank, and the cold fetch's
 * legacy/PDE tail. Each is marked at its call site. There is no fifth, so the
 * choice here is one helper or four copies of the same decision — and four
 * copies is how three of them stay right and the fourth quietly stops refusing.
 *
 * WHY THE COVERAGE IS "partial" UNLESS EVERY RETRIEVAL FAILED. This route reads three
 * retrievals: Overpass, the canonical `places` registry, and curated
 * `discovery_places`. The two DB halves can now BOTH report that they failed —
 * `places` could not until §30.5's third open item was closed — and since §94.10
 * Overpass can too; only when all three failed and nothing was served is it "nothing".
 * That is `GET /discovery/search`'s rule verbatim — "partial as long
 * as ANY source answered, even when this page happens to be empty". It is also
 * what keeps the second half of D11 intact: `sendDiscoveryRefusal` marks a
 * response refused, suppressing its serve log, only at coverage "nothing", and
 * these four paths really did serve their items. Calling a served page "nothing"
 * would UNDER-count the exposure denominator, which is the corruption the ruling
 * names, inverted.
 *
 * ADDITIVE. With `failedSources` empty — which includes a genuinely empty city —
 * this is `res.json(envelope)` and nothing else. Not one key of a successful
 * response moves, and the `refusal` key an existing client has never seen is
 * simply ignored by it.
 */
function sendDiscoveryPlacesEnvelope<T extends { total: number }>(
  // `Response` is the fetch Response in this module (see fetchWithTimeout), so
  // the express one is taken from the function this forwards to — the same
  // spelling `sendGeocodeRefusal` above uses, for the same reason.
  res: Parameters<typeof sendDiscoveryRefusal>[0],
  envelope: T,
  failedSources: readonly string[],
  // DC-22 leg 2 — the window this response served, so the envelope can name the
  // NEXT one. Required rather than optional: a fifth serve path that forgot it
  // must fail to compile, not quietly answer with a cursor stuck at page 1.
  offset: number,
  // A14 — the Layover-mode summary, or null when the mode is not active. See
  // the note beside `cursor` below for why it is attached HERE and not in the
  // four envelope literals.
  layover: DiscoveryLayoverSummary | null,
): void {
  // `cursor` is attached HERE, above the success/refusal branch, and that
  // position is the whole design:
  //
  //   - ONE place. The four paths physically cannot disagree about the key's
  //     name, its value, or where it sits in the key order — which is the same
  //     reason this helper exists at all.
  //   - BEFORE the branch. `sendDiscoveryRefusal` ships `{ ...envelope, refusal }`,
  //     so a refused body is the successful body plus exactly one key. Adding
  //     the cursor only on the healthy branch would have broken that invariant:
  //     a client could tell the two apart by a second, undesigned signal, and a
  //     walk crossing a transient PARTIAL failure would lose its place in a set
  //     it was still being served rows from.
  //
  // `layover` is attached in the same place and for all three of the same
  // reasons. It is ADDITIVE and present only when the mode is ACTIVE, so an
  // ordinary serve — every serve on this tree while the flag is off — is
  // byte-identical to what it was, which is what lets
  // `src/test/discoveryCuratedSourceRefusal.test.ts` CONTROL 2 keep pinning the
  // exact key set and the exact order without being touched.
  const body = {
    ...envelope,
    cursor: nextDiscoveryCursor(offset, PAGE_SIZE, envelope.total),
    ...(layover ? { layover } : {}),
  };
  if (failedSources.length === 0) {
    res.json(body);
    return;
  }
  sendDiscoveryRefusal(
    res,
    body,
    discoveryRefusal(
      onlyOverpassFailed(failedSources) || failedSources.every((source) => source === DISCOVERY_VIEWER_SOURCE) ? "upstream_unavailable" : "transient_db", discoveryPlaceSourcesCode(failedSources), "GET /discovery", everyRetrievalFailed(failedSources) && envelope.total === 0 ? "nothing" : "partial", failedSources,  // §94.10: with Overpass reportable, every retrieval CAN now fail; only then, with nothing served, is the answer "nothing"
    ),
  );
}

/**
 * A14 / census-layover §25 L269 — the Layover gate for the two `DiscoveryPlace`
 * surfaces, in ONE place.
 *
 * `GET /discovery` has four serve paths and `GET /discovery/feed` a fifth, and
 * the rule §25 L269 states is one rule. So this is the only place any of them
 * calls the gate, for the same reason `sendDiscoveryPlacesEnvelope` is the only
 * place any of them serialises: five hand-written copies of "refuse, then
 * filter" is five chances for one of them to drift into serving the ungated
 * list, and the drift would be invisible from outside.
 *
 * WHY IT GATES THE WHOLE SET AND NOT THE PAGE. Each caller hands over the full
 * ranked list and slices the RESULT. Gating the page instead would make
 * `total`, the `cursor` arithmetic and the set actually being walked three
 * different things, so a traveller paging through would be shown a set that
 * shrinks unpredictably per page. The cost is one travel-time port call per
 * candidate rather than per page; on this deployment the port is
 * `noRoutedProvider`, which answers without leaving the process, and it is paid
 * only by a signed-in traveller with a live layover and the flag on.
 *
 * WHY IT CANNOT THROW. Serve paths 2 and 3 sit inside a `try` whose `catch`
 * DELIBERATELY falls through to the cold path (DV-07). A throw out of the gate
 * there would degrade to a path that then served the UNGATED list — the gate
 * failing open by way of someone else's error handler. So every failure becomes
 * a refusal instead, which is the same answer the gate gives for a failed read.
 *
 * WHAT IS NOT GATED, SAID OUT LOUD. `GET /discovery/feed` also serves `posts`
 * (`lib/eventPostsDiscovery.ts`), and those are left alone. They are not places:
 * their ids are `posts.id`, they carry no `discovery_places` row, and
 * `layover_plan_stops.place_id` therefore has nothing it could ever hold for
 * one — so gating them would mean inventing a subject, not applying a rule.
 * `events` and `memories` are `[]` on every response this route sends.
 */
async function layoverGatedPlaces<T extends { id: string; lat?: number | null; lng?: number | null }>(
  userId: string | null,
  places: T[],
  route: string,
): Promise<
  | { ok: false; refusal: DiscoveryRefusal }
  | { ok: true; places: T[]; summary: DiscoveryLayoverSummary | null }
> {
  // Nothing to withhold from an empty page, and nothing to refuse about it
  // either. Mirrors what GET /discovery/community does with `items.length > 0`.
  if (places.length === 0) return { ok: true, places, summary: null };
  try {
    const gate = await discoveryLayoverGate(getServiceClient(), userId, places, route);
    if (!gate.ok) return { ok: false, refusal: gate.refusal };
    return { ok: true, places: serveUnderLayoverGate(gate, places), summary: gate.summary };
  } catch (err) {
    // See the header: a throw must not reach DV-07's catch, because that arm
    // degrades to a path which would serve the ungated list. `transient_db` and
    // `coverage: "nothing"` are the same answer a failed read gets — this IS a
    // failed read, arriving by a different door.
    logger.warn({ err, route }, "discovery: layover gate threw — refusing rather than serving ungated");
    return {
      ok: false,
      refusal: discoveryRefusal(
        "transient_db", "layover_gate_failed", route, "nothing", ["layover_sessions"],
      ),
    };
  }
}

/**
 * "Not interested", applied — the viewer's dismissals removed from a page, in
 * ONE place, for the same reason `layoverGatedPlaces` and
 * `sendDiscoveryPlacesEnvelope` are each one place.
 *
 * `GET /discovery` has four serve paths. A dismissal that is honoured on the
 * cold path and forgotten on a cache hit is worse than one that is never
 * honoured at all: the place disappears, the person believes the control works,
 * and then it comes back on a request that differs only in which cache answered
 * — behaviour they cannot predict, reproduce or report. So all four call this,
 * and a fifth that forgot would be visible as a missing call rather than as an
 * intermittent bug.
 *
 * WHY IT GATES THE WHOLE SET AND NOT THE PAGE — the same reason the Layover gate
 * does, quoted there: each caller hands over the full ranked list and slices the
 * RESULT, so filtering the page instead would make `total`, the cursor
 * arithmetic and the set being walked three different things.
 *
 * WHY IT CANNOT REFUSE. Unlike the Layover gate, a failure here is NOT a reason
 * to serve nothing. The Layover gate withholds places a traveller must not be
 * shown, so failing open there would breach the rule it exists to enforce. This
 * gate applies a personal preference: failing open shows places the viewer did
 * not want, which is a bad page, while failing closed shows an EMPTY Discovery
 * tab because a preference list was briefly unreadable, which is a broken app.
 * The failure is carried out on `failedSources` instead, so the response says
 * the page may contain dismissed places rather than pretending it cannot.
 *
 * Canonical moderation is checked first for every caller, including anonymous
 * and cached responses. An unreadable moderation decision withholds database
 * place IDs and is reported separately; only personal dismissal is fail-soft.
 */
async function dismissGatedPlaces<T extends DiscoveryPlace>(
  userId: string | null,
  places: T[],
  failedSources: readonly string[],
): Promise<{ places: T[]; failedSources: string[] }> {
  const governed = await governDiscoveryPlaces(getServiceClient(), places, row => row.id);
  places = governed.rows;
  if (!governed.readable) failedSources = [...failedSources, 'canonical_place_governance'];
  // Nothing to remove from an empty page, and no reason to spend a read on it.
  if (!userId || places.length === 0) return { places, failedSources: [...failedSources] };
  const dismissed = await lastingDismissals(userId); places = await keepChosenPlaces(userId, places);
  return {
    places: withoutSentAway(places, dismissed.sentAway, spotOf),
    // Appended, never replacing: a retrieval that failed AND a dismissal read
    // that failed are two facts, and the envelope names both. There are two
    // dismissal lists, Discovery's own and the one of Compass, and each has its
    // own name there.
    failedSources: [...failedSources, ...dismissed.unread],
  };
}

import { governDiscoveryPlaces } from '../lib/discoveryPlaceGovernance.js'; import { feedbackOf, keepRecommendations, placeSubmitters, recommendedPost } from '../lib/recommendationChoices.js';

/**
 * The `GET /discovery` empty body, for the arm that refuses before any page
 * exists. Same shape as the assembly-error arm at the foot of the handler, so a
 * Layover refusal and an assembly refusal differ in their `refusal` and in
 * nothing else.
 */
function emptyDiscoveryPlacesEnvelope(destination: string | null, context: string | null) {
  return {
    places: [], total: 0, destination, context, cached: false, ageFilterMeta: null,
    sourceSummary: { seededDbCount: 0, osmCount: 0, userCreatedCount: 0 },
  };
}

/**
 * The `cursor` `11` §5 lists under **Outputs** — the token for the NEXT window.
 *
 * `null` once this window reaches the end of the set; the KEY is always present.
 * Absence would make the envelope's key list depend on which window was asked
 * for, and `src/test/discoveryCuratedSourceRefusal.test.ts` CONTROL 2 pins that
 * list exactly. `null` is the terminator a client tests for; a missing key is
 * a shape change.
 *
 * Same rule and same alphabet as `GET /discovery/feed`'s `nextCursor`
 * (`nextOff < total ? encodeOffset(nextOff) : null`), so both Discovery routes
 * mint cursors `decodeOffset` reads — and this route's OUTPUT round-trips
 * straight back into its own `cursor` INPUT with no arithmetic in between.
 */
function nextDiscoveryCursor(offset: number, pageSize: number, total: number): string | null {
  const next = offset + pageSize;
  return next < total ? encodeOffset(next) : null;
}

/**
 * The GET /discovery/feed empty body, in one place.
 *
 * Extracted because the refusal arm and the genuine-miss arm must ship the SAME
 * envelope — identical but for the `refusal` key. Two hand-written copies is how
 * they drift, and a drift here would hand the client a second way to tell the
 * two apart that nobody designed.
 */
function emptyFeedEnvelope(destination: string | null, sessionId: string) {
  return {
    places: [], events: [], posts: [], memories: [], sections: [],
    nextCursor: null, total: 0, destination, context: null,
    sourceSummary: { seededDbCount: 0, osmCount: 0, userCreatedCount: 0 },
    sessionId,
  };
}

/* ───────────────────────────────────────────────────────────────────────────
 * DC-22 — the two things `GET /discovery` computed and never told the client.
 *
 * Declared HERE, at the foot of the file, and not beside the handler that uses
 * them. That is not stylistic: docs/ carries anchored `routes/discovery.ts:NNN`
 * citations up to :3477 which `check:doc-citations` re-reads, so a declaration
 * inserted above that line silently repoints every citation below it. Function
 * declarations hoist, so the call sites above read exactly as if these were
 * local — and the citations stay true.
 *
 * The two answers travel together because they are the same kind of fact: both
 * describe THE SERVE rather than any place in it, and both fall out of the two
 * numbers a serve is made of — which window was served, and when.
 * ─────────────────────────────────────────────────────────────────────────── */

/**
 * The identity of one serve, minted ONCE per request.
 *
 * `04` §5's recommendation id binds an EXPOSURE — (viewer, session, instant,
 * surface, position, item) — and not an item, because the same place served to
 * the same viewer twice is two exposures and a denominator that collapses them
 * under-counts by exactly the repeats. `lib/discoveryRecommendationId.ts` makes
 * that argument in full.
 *
 * Which is why this is minted here and then handed BOTH ways — onto the
 * response through `withRecommendationIds`, and into `logDiscoveryServe` as its
 * `sessionId` + `servedAt`. The writer would otherwise read its own clock and
 * mint its own session id, and the client would be holding an id that joins to
 * no row in `rank_events`: two ids for one exposure, which is worse than none,
 * because it looks joinable.
 */
interface ServeExposure {
  /**
   * NULL for an anonymous caller. The serve log writes no `rank_events` row
   * without a `user_id`. Until census-discovery §48 that meant an anonymous
   * item got NO id, because one would have named an exposure record that did
   * not exist. It exists now: every serve, anonymous included, writes one
   * `public.recommendations` row (3376) from which each item's id is re-derived
   * under the anonymous viewer key — so `withRecommendationIds` stamps every
   * item, as `04` §5 requires, and an anonymous id can still never be credited
   * with an outcome (lib/discoveryRecommendationRecord.ts, ANONYMOUS SERVES).
   */
  userId:    string | null;
  /** One session id for the whole serve — the same "single open" semantics the serve log documents. */
  sessionId: string;
  /** ISO-8601. The instant the serve is stamped with, and the one written to `rank_events.served_at`. */
  servedAt:  string;
}

/** Mint the exposure identity for this request. Called once, before any serve path runs. */
function newServeExposure(userId: string | null): ServeExposure {
  return mintServeExposure(userId);   // §48 — the contract's minting, so every Discovery route mints alike
}

/**
 * §48 — what `logImpression` needs to stamp the SAME ids the response carries:
 * the exposure's clock, and the served page's ids in order, so each scored row
 * takes its SERVED position rather than its index in the scored subset.
 */
function servedPageClock(exposure: ServeExposure, page: ReadonlyArray<{ id: string }>): { servedAt: string; servedIds: string[] } {
  return { servedAt: exposure.servedAt, servedIds: page.map((p) => p.id) };
}

/**
 * Stamp each served item with the recommendation id of ITS exposure.
 *
 * `position` is the item's index in the page as served, which is the same index
 * `logDiscoveryServe` writes to `rank_events.position` — the four serve paths
 * all log the very array they serve, in order, so the two agree by construction
 * rather than by coincidence.
 *
 * CALLED ON THE `annotate*` ARRAY, one step BEFORE `withDiscoveryCandidates`,
 * and not on the array the envelope names. That ordering is deliberate twice
 * over: the projection spreads its input (`{ ...p, candidate }`) so the id
 * survives untouched, and `src/test/discoveryCandidate.test.ts`'s source guard
 * reads every `places: <name>` site and demands `<name>` be assigned directly
 * from `await withDiscoveryCandidates(`. Wrapping at the envelope would have
 * made that guard unreadable-by-construction — the guard would have had to be
 * loosened to accept a wrapper, which is a worse trade than calling this one
 * line earlier.
 *
 * Additive: one new key on each place. A client that has never heard of it is
 * unaffected, exactly as with the `refusal` key.
 */
function withRecommendationIds<T extends { id: string }>(
  items: readonly T[],
  exposure: ServeExposure,
): Array<T & { recommendationId?: string }> {
  // §48 — anonymous serves included. For a signed-in viewer the id is
  // byte-identical to `recommendationIdFor` over the same coordinates (the
  // contract delegates to it), so every id already handed out is unchanged.
  return stampServedRecommendations(items, exposure);
}

/**
 * Resolve the served window from `page` OR `cursor`, into ONE offset.
 *
 * ADDITIVE, and the shape of this function is the guarantee. With no `cursor`
 * in the query the `page` arithmetic is character-for-character what it always
 * was — `Math.max(1, parseInt(...) || 1)`, then `(page - 1) * pageSize` — so
 * every existing client selects exactly the items it selected before.
 *
 * `cursor` wins when present and is read through `decodeOffset`, the helper
 * `GET /discovery/feed` already uses, so the two Discovery routes speak one
 * cursor vocabulary instead of two. It is honoured as a true OFFSET rather than
 * rounded to a page boundary: rounding would silently drop or repeat items for
 * a client that paged from anywhere but a multiple of `pageSize`.
 *
 * `page` is still returned because the shadow observation records which page it
 * compared; a cursor-driven request reports the page its offset falls in.
 */
function resolveDiscoveryPaging(
  rawPage: unknown, rawCursor: unknown, pageSize: number,
): { page: number; offset: number } {
  const page = Math.max(1, parseInt(rawPage as string) || 1);
  if (typeof rawCursor !== "string" || rawCursor.length === 0) {
    return { page, offset: (page - 1) * pageSize };
  }
  const offset = decodeOffset(rawCursor);
  return { page: Math.floor(offset / pageSize) + 1, offset };
}

/* THE `cursor` KEY ON THIS ROUTE'S ENVELOPE — what it is called, and why.
 *
 * `11` §5 "Recommendation API" lists `cursor` under BOTH Inputs
 * ("pagination/cursor") and **Outputs**. An earlier pass shipped only the input
 * half and recorded the reason here: `src/test/discoveryCuratedSourceRefusal.test.ts`
 * CONTROL 2 pins this envelope's exact key list on all four serve paths, and
 * emitting a key breaks that pin. That was a compromise against the spec rather
 * than a reading of it — the pin exists to catch ACCIDENTAL shape drift, and an
 * argued, spec-mandated key is not drift. CONTROL 2 has been updated to include
 * `cursor`, with the reasoning written at the assertion, and it is still an
 * exact set-and-order `deepEqual`: no future accident gets through it either.
 *
 * NAME: `cursor`, which is the word `11` §5 uses. `GET /discovery/feed` in this
 * same file emits `nextCursor` for the identical value, so the two routes do
 * differ by a word — but on THIS route the input is already spelled `cursor`,
 * so one word covers both directions and `?cursor=<body.cursor>` is the whole
 * walk. `src/test/discoveryServeExposureCursor.test.ts` C4 also pins, from
 * DC-22 leg 1's side, that no `nextCursor` key appears here.
 *
 * SEMANTICS: the base64url offset of the NEXT window (`encodeOffset`, the same
 * alphabet `decodeOffset` reads), or `null` once the served window reaches the
 * end of the set. The KEY IS ALWAYS PRESENT — `null` terminates a walk, and a
 * key that came and went would make the pinned key list depend on which window
 * was requested. Minted once, in `sendDiscoveryPlacesEnvelope`, so the four
 * serve paths cannot disagree; attached above the refusal branch, so a PARTIAL
 * refusal still tells a paging client where it is.
 *
 * `page` is untouched. With no `cursor` in the query the arithmetic above is
 * character-for-character what it always was, and a `page` client that ignores
 * the new key reads exactly the body it read before plus one field.
 */

export default router;

// census-discovery §53 — the /community byline's avatar gate (lib/mediaFeedItem.ts's
// semantics). Imported at the end so this file's anchored citations do not move;
// ES imports are hoisted, so the position is a reading matter only.
import { communityBylineAvatar, readBylineFollowEdges, bylineProfileOf } from "../lib/discoveryPeoplePrivacy.js";

// census-discovery §63 (DV-52 b, §62.7 hunk H3) — what a SERVED row records about
// the graph reading its ranking consumed. Declared at the end, with its type
// import, so this file's anchored citations do not move (the import above is
// hoisted the same way).
import type { PdeStages } from "../lib/discoveryPde.js";

/**
 * The six `features` keys a served Discovery impression carries when the ranking
 * modifiers ran — the city-confidence reading `lib/discoveryModifiers.ts`
 * turned into a momentum scale and an exploration budget, copied from
 * `stages.graphReading` (lib/discoveryPde.ts, §62). `compass_city_confidence` is
 * overwritten on every daily rebuild, so this is the only place a past serve's
 * graph input survives.
 *
 * PROVENANCE ONLY. Spread into the logImpression context AFTER the page is sent;
 * nothing reads it back, so no order, weight, term or threshold can move (the
 * 2026-08-15 ranker hold; test/discoveryServedGraphReading.test.ts pins it
 * against a golden captured before this change).
 *
 * ABSENT with the modifiers off (2289, seeded FALSE): `graphReading` is then not
 * assigned, and this returns no key at all, so a flags-off row is byte-for-byte
 * the row it was. With them on, all six keys are written, and a field the
 * reading lacks is JSON null — "no record was read" — never a confident zero.
 * logImpression's parameter type admits no null, but its storage screen keeps
 * one and `features` is jsonb; the cast below says exactly that.
 *
 * Classified `derived_ranking_signal` in DISCOVERY_FEATURE_KEY_CLASSES
 * (lib/discoveryRecommendationRecord.ts); without that, DV-39's screen refuses
 * them by name.
 */
export function servedGraphReadingFeatures(
  stages: Pick<PdeStages, "graphReading"> | null | undefined,
): Record<string, string | number | boolean> {
  const g = stages?.graphReading;
  if (!g) return {};
  const reading: Record<string, string | number | boolean | null | object> = {  // §91: `object` for graphProvenance only — a jsonb record, as its row-level twin graphReadingProvenance is
    graphDepth:           g.depthScore,
    graphTier:            g.tier,
    graphSource:          g.source,
    graphComputedAt:      g.computedAt,
    momentumScale:        g.momentumScale,
    explorationBudgetPct: g.explorationBudgetPct, ...(g.provenance ? { graphProvenance: g.provenance } : {}),  // §85 R1 (DC-17), integrated §91: the reading's own record, only under 3484 — absent, not null, with it off
  };
  return reading as unknown as Record<string, string | number | boolean>;
}

// ═════════════════════════════════════════════════════════════════════════════
// census-discovery §79 (lane W10-R4) — ONE ranking pipeline for GET /discovery.
//
// Declared at the foot, and every call above is line-neutral, because docs/
// anchors this file's lines (see the note on the import at the top) and
// check:doc-citations re-reads each anchor. ES imports are hoisted, so the
// position of the imports below is a reading matter only.
//
//   C32 / DC-24 — `discovery_for_you_pde_enabled` (3455). ON: a signed-in
//     for_you request never reaches `rankItemsForDiscovery` or Cache B. Its
//     candidates are the ones Compass's GATES pass (compassEligibleForDiscovery),
//     and its order is `rankForViewer`'s, on the cold path and — with 3456 or
//     `pde` mode — on a Cache A hit. OFF: serve points 4 and 5 are unchanged.
//   DV-03 — `discovery_cache_a_ranked_enabled` (3456): see serveCachedPlaces.
//   A07 — a Live-claim read that failed fails CLOSED on all four serve paths:
//     the row is served, its "now" claim is not, and the envelope says so.
//   DC-14 — the Compass serve points, and the Cache A shadow's for_you side,
//     are compared against the consolidated pipeline.
// ═════════════════════════════════════════════════════════════════════════════
import { forYouPdeEnabled, cacheARankedEnabled } from "../lib/discoveryOnePipeline.js";
import { compassEligibleForDiscovery } from "../compass/CompassFeedBuilder";
import { liveClaimReadFailures, withLiveClaimsWithheld, liveSafetyDegradation, type DiscoveryLiveRank } from "../lib/discoveryLiveRank.js";
import { liveRankEnabled } from "../lib/discoveryLiveRankRead.js";
import { suppressWrites } from "../lib/discoveryPde.js";

/** Where a for_you candidate set came from. `null` ⇒ 3455 is off (or the request is not a signed-in for_you): the merge, untouched. */
type ForYouCandidateSource = "compass_eligible" | "compass_off" | "compass_failed";
interface ForYouCandidates { places: DiscoveryPlace[]; source: ForYouCandidateSource | null }
interface WarnLog { warn: (obj: unknown, msg?: string) => void }

/**
 * The consolidated pipeline's CANDIDATE step for a viewer's for_you page:
 * the candidates Compass's pipeline gates pass, in their incoming order (Compass
 * orders nothing here). Compass off ⇒ every candidate, as the Compass-off
 * for_you path has always ranked. A Compass failure degrades to every
 * candidate and says so — the same degradation the Compass-order path takes
 * today (DV-07), so switching 3455 on changes the orderer and nothing about
 * what a failure serves. `sc` may be a write-suppressed client (the shadow).
 */
async function consolidatedForYouCandidates(
  viewerId: string, places: DiscoveryPlace[], log: WarnLog, sc: ReturnType<typeof getServiceClient> = getServiceClient(),
): Promise<ForYouCandidates> {
  if (!sc || places.length === 0) return { places, source: "compass_off" };
  try {
    if (!(await isEnabled(sc, "COMPASS_V1_RULE_BASED_ENABLED"))) return { places, source: "compass_off" };
    const profile   = await getCompassProfile(sc, viewerId);
    const localHour = localHourFor(nowUtcInstant(), null, await fetchUserTimezone(sc, viewerId));
    const context   = buildCompassContext(profile, defaultSignals(profile, localHour));
    const gate      = await compassEligibleForDiscovery(places.map(discoveryPlaceToCompassItem), profile, context, sc);
    return { places: places.filter((p) => gate.eligibleIds.has(discoveryPlaceToCompassItem(p).id)), source: "compass_eligible" };
  } catch (err) {
    log.warn({ err }, "discovery: compass eligibility failed — the for_you candidates are unfiltered by Compass (the DV-07 degradation)");
    return { places, source: "compass_failed" };
  }
}

/** 3455 at a serve point: off (or not a signed-in for_you) ⇒ `{ places, source: null }` with the SAME array. */
async function forYouCandidatesForServe(
  category: string, viewerId: string | null, places: DiscoveryPlace[], log: WarnLog,
): Promise<ForYouCandidates> {
  if (!viewerId || !(await forYouPdeEnabled(getServiceClient(), category, viewerId))) return { places, source: null };
  return consolidatedForYouCandidates(viewerId, places, log);
}

/**
 * A07 — which rows' live read this serve owed and could not make. Reads the
 * flag only when the layer did not run (it is cached, and the layer has just
 * read it), so a flag-off serve costs nothing new and returns the empty set.
 */
async function liveReadFailuresOf(
  outcome: { applied: boolean; byId: ReadonlyMap<string, DiscoveryLiveRank>; gradedById?: ReadonlyMap<string, DiscoveryLiveRank> },
  rows: readonly DiscoveryPlace[],
): Promise<Set<string>> {
  const flagOn = outcome.applied || (rows.length > 0 && await liveRankEnabled(getServiceClient()));
  return liveClaimReadFailures(rows, { flagOn, applied: outcome.applied, byId: outcome.gradedById ?? outcome.byId });
}

/** The `meta.liveSafety` entry — present only when a read failed, so every healthy and every flag-off serve is unchanged. */
function liveSafetyEntry(failed: ReadonlySet<string>, slice: readonly { id: string }[]): { liveSafety?: { readable: false; claimsWithheld: number } } {
  const d = liveSafetyDegradation(failed, slice.map((p) => p.id));
  return d ? { liveSafety: d } : {};
}

/** The Compass envelopes carry no `meta`; a failure adds `meta.liveSafety` and nothing else. */
function liveSafetyMetaEntry(failed: ReadonlySet<string>, slice: readonly { id: string }[]): { meta?: { liveSafety: { readable: false; claimsWithheld: number } } } {
  const e = liveSafetyEntry(failed, slice);
  return e.liveSafety ? { meta: { liveSafety: e.liveSafety } } : {};
}

interface ForYouShadowArgs {
  servedAt: string;
  engineMode: Awaited<ReturnType<typeof resolveDiscoveryEngineMode>>;
  viewerId: string;
  destination: string;
  category: string;
  radiusKm: number;
  page: number;
  sortBy: string | null;
  offset: number;
  seen?: ReadonlySet<string>;
  servePoint: number;
  cacheLevel: string;
  legacySlice: DiscoveryPlace[];
  legacyTotal: number;
  legacyMs: number;
  candidates: DiscoveryPlace[];
  applyFilters: (list: DiscoveryPlace[]) => DiscoveryPlace[];
  intentMode: ReturnType<typeof parseIntentMode>;
  log: WarnLog;
}

/**
 * DC-14 — the Stage 2 shadow for GET /discovery's two COMPASS serve points.
 *
 * Before this, the shadow ran only at the Cache A serve points, so the one
 * ordering that is not PDE's — Compass's for_you order — was never compared
 * with anything. Here the page Compass served is the legacy side, and the page
 * the CONSOLIDATED pipeline would serve (Compass's gates, then `rankForViewer`,
 * then the same post-rank layers the served page passed) is the PDE side.
 *
 * The same three properties as the Cache A shadow: it runs after the response
 * has left; everything it calls gets a client that cannot write, Compass's
 * eligibility run included, so the only row it can produce is its own
 * `discovery_shadow_serves` insert; and it is gated on `shadow` mode AND the
 * D6 cohort, so in legacy mode not one line of it executes.
 */
async function observeForYouShadow(a: ForYouShadowArgs): Promise<void> {
  if (a.engineMode.mode !== "shadow") return;
  const cohort = isInDiscoveryCohort(a.engineMode.cohort, a.viewerId);
  if (!cohort.included) return;
  try {
    const sc = getServiceClient();
    const t0 = Date.now();
    const cands   = await consolidatedForYouCandidates(a.viewerId, a.candidates, a.log, suppressWrites(sc, () => {}));
    const viewer  = await loadPdeViewer(sc, a.viewerId, a.destination.split(",")[0]?.trim().toLowerCase() ?? null);
    const outcome = await rankForViewer(cands.places, viewer, { sc, served: false, walkOffset: a.seen ? a.offset : undefined, intentMode: a.intentMode });  // §91: §78 H2 — the mode the served Compass page was live-ranked in
    const live    = await withDiscoveryLiveRank(sc, a.applyFilters(outcome.ranked), { mode: a.intentMode });
    const gate    = await layoverGatedPlaces(a.viewerId, (await dismissGatedPlaces(a.viewerId, live.places, [])).places, "GET /discovery");
    const pdeFiltered = gate.ok ? gate.places : [];
    const pdeSlice    = discoverySlice(pdeFiltered, a.offset, PAGE_SIZE, a.seen);
    await logDiscoveryShadowServe(sc, {
      userId: a.viewerId, servedAt: a.servedAt,
      destination: a.destination, category: a.category, radiusKm: a.radiusKm, page: a.page, pageSize: PAGE_SIZE, sortBy: a.sortBy,
      servePoint: a.servePoint, cacheLevel: a.cacheLevel,
      legacyIds: a.legacySlice.map((p) => p.id), legacyItems: a.legacySlice, legacyTotal: a.legacyTotal, legacyMs: a.legacyMs,
      pdeIds: pdeSlice.map((p) => p.id), pdeItems: pdeSlice, pdeTotal: pdeFiltered.length, pdeMs: Date.now() - t0,
      pdeStages: { ...(outcome.stages as unknown as Record<string, unknown>), candidateSource: cands.source },
      pdeSuppressedWrites: outcome.stages.suppressedWrites,
      engineMode: a.engineMode.mode, modeReason: a.engineMode.reason,
      cohortReason: cohort.reason, cohortBucket: cohort.bucket ?? null,
    });
  } catch (err) {
    a.log.warn({ err }, "discovery: for_you shadow observation failed — the response was unaffected");
  }
}


/**
 * §79 (DV-03) — 3456 admits a signed-in viewer to the cache-A rank the same way
 * the `pde` cohort does, in every engine mode. Off ⇒ the cohort decision itself
 * (same object, or null), so the branch below is exactly what it was.
 */
function withCacheARankedAdmission<D extends { included: boolean }>(
  decision: D | null, cacheARanked: boolean,
): D | { included: true; reason: "cache_a_ranked_enabled" } | null {
  if (!cacheARanked || decision?.included) return decision;
  return { included: true, reason: "cache_a_ranked_enabled" };
}

// census-discovery §94 (lane W11-X2): the one literal flag read C19 needs (check:flag-polarity reads call sites). At the foot so no cited line moves.
import { isFlagEnabled } from "../lib/featureFlags.js";

// census-discovery §94 (routed hunk R-X3-2): the two per-row aggregate helpers, ONE implementation shared with generated rows (lib/discoveryCandidates/materialize.ts). At the foot so no cited line moves.
import { haversineKm, batchFetchVoteAndRatingAggregates, type VoteRatingAgg } from "../lib/discoveryPlaceAggregates.js";

// census-discovery §94.10 (lane W11-X2, round 2; DV-83). Whether a failed
// identity lookup is a FAILURE (the lookup did not happen: retry later) or an
// ANSWER (this token names nobody). supabase-js reports a transport failure as
// `AuthRetryableFetchError` with status 0 (the network) or 502/503/504, and the
// auth server's refusal as `AuthApiError` with its HTTP status. A missing
// status, 0, a 5xx, a 408 timeout or a 429 rate limit is a lookup that did not
// happen; any other 4xx is a definitive "this token names nobody", which is the
// anonymous case, exactly as a request with no header. Decided on the status
// alone: every retryable error carries one of the failure statuses. A
// declaration, so it hoists above its use.
function isTransientAuthError(err: unknown): boolean {
  // census-discovery §98 (D-W11X2-21): superseded. The feed and every caller use
  // ONE rule, authServiceUnreachable at the foot, which keeps this rule's
  // fail-closed reading of a status-less error and adds Auth's own verdict codes.
  return authServiceUnreachable(err);
}

// ── census-discovery §94.10 (lane W11-X2, round 2; DV-83): Overpass reports a failed read ──
//
// `queryOverpass` answered `[]` for a transport failure, a non-OK status (the
// rate limit this deployment has hit) and an unparseable body, exactly as for a
// city with nothing tagged. So GET /discovery's OSM half could not fail on the
// wire: `sendDiscoveryPlacesEnvelope` said so in as many words ("Overpass cannot
// [report]"), and a consumer could not branch on a failure it was never sent.
// The value is unchanged — every caller still gets an empty array — but the
// failure is MARKED (a WeakSet on the array, the idiom lib/discoveryRefusal.ts
// and lib/liveClaimRead.ts use), so the serve paths can name it.

/** The name GET /discovery (and the feed) give the Overpass retrieval on `failedSources`. */
const DISCOVERY_OVERPASS_SOURCE = "overpass";
const _failedOverpassReads = new WeakSet<object>();

/** An empty Overpass answer that says the read FAILED. Fresh per call. */
function overpassFailed(): DiscoveryPlace[] {
  const out: DiscoveryPlace[] = [];
  _failedOverpassReads.add(out);
  return out;
}

/** True when Overpass was not read for this answer: it is empty for that reason, or the backup gave the rows (foot of file). */
function overpassReadFailed(result: readonly unknown[]): boolean {
  return _failedOverpassReads.has(result) || (result as readonly DiscoveryPlace[]).some(isPhotonPlace);
}

const PLACE_RETRIEVALS = [DISCOVERY_OVERPASS_SOURCE, DISCOVERY_CURATED_SOURCE, DISCOVERY_CANONICAL_SOURCE];

/** Overpass failed and no DB retrieval did (the dismissal filter is not a retrieval). */
function onlyOverpassFailed(failedSources: readonly string[]): boolean {
  return failedSources.includes(DISCOVERY_OVERPASS_SOURCE)
    && !failedSources.includes(DISCOVERY_CURATED_SOURCE) && !failedSources.includes(DISCOVERY_CANONICAL_SOURCE);
}

/** All three place retrievals failed: nothing on the page can be a result. */
function everyRetrievalFailed(failedSources: readonly string[]): boolean {
  return PLACE_RETRIEVALS.every((s) => failedSources.includes(s));
}

/**
 * The code when Overpass is among the failures, or null to let the DB-only rules
 * decide. Overpass alone is `overpass_unavailable` (the seventh class, an
 * upstream this deployment calls and does not operate); Overpass with a DB half
 * is the combined `discovery_place_sources_read_failed`.
 */
function overpassSourcesCode(failedSources: readonly string[]): string | null {
  if (!failedSources.includes(DISCOVERY_OVERPASS_SOURCE)) return null;
  return onlyOverpassFailed(failedSources) ? "overpass_unavailable" : "discovery_place_sources_read_failed";
}

/**
 * census-discovery §98 (DV-83, §94.10): did Supabase Auth fail to ANSWER
 * `getUser(token)`, as opposed to rejecting the token?
 *
 * auth-js reports an unreachable or failing auth service as
 * `AuthRetryableFetchError` (status 0 for a network failure, or 5xx/52x) or
 * `AuthUnknownError` (a response it could not read), and a server failure it
 * did read as an error with a 5xx status. A 429 (rate limited) or 408 (timed
 * out) is the service declining to evaluate the token, which says nothing
 * about the token; `lib/discoveryRefusal.ts` rules a rate limit an outage for
 * the same reason.
 *
 * A rejected credential is Supabase Auth's VERDICT on the token, and a verdict
 * names itself: auth-js sends `X-Supabase-Api-Version` and reads the error
 * code Auth answers with (`bad_jwt`, `session_not_found`, `user_not_found`,
 * ...), so a real rejection is a 4xx whose error carries a `code`. A 4xx with
 * no code came from in front of Auth, e.g. the API gateway refusing this
 * server's own key ("Invalid API key"), and the token was never evaluated.
 * auth-js's own client-side rejections are known by name:
 * `AuthSessionMissingError` (a revoked session) and `AuthInvalidJwtError`.
 *
 * Only a failure to answer leaves the viewer UNRESOLVED; a rejection is an
 * answer, and the caller is anonymous. An error with no status and no known
 * name is NOT a verdict: nothing says the token was evaluated, so it leaves the
 * viewer unresolved (D-W11X2-21, keeping §94.10's fail-closed reading).
 */
function authServiceUnreachable(error: unknown): boolean {
  const e = error as { name?: unknown; status?: unknown; code?: unknown } | null | undefined;
  if (!e) return false;
  if (e.name === "AuthRetryableFetchError" || e.name === "AuthUnknownError") return true;
  if (e.name === "AuthSessionMissingError" || e.name === "AuthInvalidJwtError") return false;
  if (typeof e.status !== "number") return true;  // no status, no known name: not a verdict (D-W11X2-21)
  if (e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500) return true;
  return e.status >= 400 && !(typeof e.code === "string" && e.code !== "");
}

// ── census-discovery §126 (wave W, DV-83, §98.1 finding 1): Overpass's in-body failure ──
//
// Overpass answers a query it could not FINISH with HTTP 200. The query sets
// `[timeout:20]`; past that, or past the server's memory limit, the body still
// parses, carries the elements written so far (none, or a truncated set in
// quadtile order, not distance order), and says so in `remark`:
//   "runtime error: Query timed out in \"query\" at line 3 after 21 seconds."
//   "runtime error: Query run out of memory using about 2048 MB of RAM."
// Every message Overpass puts in `remark` comes from its error-output channel
// and is prefixed with its kind: `runtime|static|parse|encoding error:` (the
// query failed, or did not run to the end) or `… remark:` (informational; the
// answer is whole). So:
//   - a remark naming an error is a failed read, whatever the elements hold: a
//     truncated set is not "the city, smaller", and it is not served;
//   - a `… remark:` without the word "error" is informational and changes nothing;
//   - a remark in neither form, a non-string remark, or a 200 JSON body with no
//     `elements` array is not a recognisable Overpass answer: failed (fail-closed).
// The value stays the marked empty array `overpassFailed()` returns, so every
// path §94.10 wired (the cold serve paths, the feed, the counts) names it, and
// nothing caches it: Cache A and L2 write only OSM rows that exist.
// Ported from PR #530's round 3 (70288a574), where it was §99 / D-W11X2-18.

/** True when an HTTP-200 Overpass JSON body does not carry a finished answer (the one rule: lib/overpassAnswer.ts). */
function overpassAnswerFailed(data: unknown): boolean {
  return overpassBodyUnfinished(data);  // wave W (census-trips §93 / census-telegraph §83): the same rule, now shared with the other Overpass clients
}

// The one reading of an Overpass body. At the foot so no cited line moves; ESM hoists imports.
import { overpassBodyUnfinished } from "../lib/overpassAnswer.js";

// ── census-discovery §132 (DC-11, DV-55): a SERVED run says which §85 stages ran ──
//
// DC-11 and DV-55 grade stages that only shadow rows recorded
// (`discovery_shadow_serves.pde_stages`). With `DISCOVERY_ENGINE_MODE` at
// `pde`, no shadow row is written, so a served page could never show its
// integrity, outcome-learning or cold-start stage. This copies a summary of
// the served call's §85 stages onto each served impression, next to the graph
// reading (`servedGraphReadingFeatures`).
//
// WHEN IT RUNS, AND WHY IT IS GUARDED. It runs while the impression rows are
// built: on serve point 6 that is inside the serve's try block, BEFORE
// `sendDiscoveryPlacesEnvelope`, whose catch would answer the refusal; on serve
// point 1 it is in the impression logging after the page is sent. So a throw
// here once refused a page or dropped its impressions (verifier, #783). The
// whole body is now inside a try: a throw stores no key and changes nothing.
//
// ONLY WHAT A CENSUS CRITERION NEEDS (data minimisation, #783). The row is
// readable by its own viewer (`users_read_own_rank_events`), so it carries no
// platform-wide count: integrity and outcome learning store their STATUS only
// (DC-11 asks whether the stage ran), exploration its status and how many
// reserved slots it placed on THIS page (DC-11), cold start this viewer's own
// state and seed counts (DV-55). Candidate generation is already graded PASS
// and is not stored. Each field is picked by name, so a report that grows a
// field cannot leak it. With every §85 flag off, `stages` has none of these
// keys and this returns no key at all. Classified `record_metadata`
// (lib/discoveryRecommendationRecord.ts).
export function servedPipelineStageFeatures(
  stages: PdeStages | null | undefined,
): Record<string, string | number | boolean> {
  try {
    if (!stages) return {};
    if (_pipelineStageRecorderProbe) _pipelineStageRecorderProbe(stages);
    const s: Record<string, unknown> = {};
    const c = stages.coldStart;
    if (c) s.coldStart = { cold: c.cold, applied: c.applied, seeded: { onboarding: c.seeded.onboarding, tripContext: c.seeded.tripContext }, local: c.local, degraded: [...c.degraded] };
    const l = stages.outcomeLearning;
    if (l) s.outcomeLearning = { status: l.status };
    const e = stages.explorationInventory;
    if (e) s.explorationInventory = { status: e.status, placed: e.placed };
    const i = stages.integrity;
    if (i) s.integrity = { status: i.status };
    return (Object.keys(s).length > 0 ? { pdeStages: s } : {}) as unknown as Record<string, string | number | boolean>;
  } catch {
    // resolves-not-throws-ok: the summary is provenance; a failure stores no key and never fails the serve.
    return {};
  }
}

let _pipelineStageRecorderProbe: ((stages: PdeStages) => void) | null = null;
/** Test seam (#783 verifier): see each stage report the summary is built from, or make it throw; pass null to restore. */
export function _setPipelineStageRecorderProbeForTest(probe: ((stages: PdeStages) => void) | null): void { _pipelineStageRecorderProbe = probe; }

/** A Compass place key identifies a community row. A city search or a
 * canonical place with a coincidentally matching UUID cannot stand in for it. */
export async function readCompassPlace(userId: string, id: string, excluded: Set<string>) {
  const rows = await queryDbPlaces("", "for_you", null, null, excluded, id);
  if (!rows) return undefined;
  const governed = await governDiscoveryPlaces(getServiceClient(), rows, place => place.id), dismissed = await loadDismissedPlaceIds(getServiceClient(), userId);
  if (!governed.readable || dismissed.degraded) return undefined; // only the place itself: Compass asks its own list, and a twin that was sent away is another card
  const row = withoutDismissed(governed.rows, dismissed.ids).find(place => place.id === "db/" + id);
  return row ? toPublic(row) : null;
}

async function countExclusions(
  req: import("express").Request, res: import("express").Response, destination: string,
): Promise<{ excluded: Set<string>; dismissed: LastingDismissals } | null> {
  res.vary("Authorization");
  if (req.headers.authorization === undefined) return { excluded: new Set(), dismissed: await lastingDismissals(null) };
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res);
  if (!auth) return null;
  const { client, user } = auth;
  const excluded = await withMutedAuthors(client, user.id, await fetchBlockedSet(client, user.id));
  if (excluded === null) {
    sendDiscoveryRefusal(res, { counts: {}, destination, cached: false },
      discoveryRefusal("transient_db", "category_counts_failed", "GET /discovery/counts", "nothing", [...COUNTABLE_CATS]));
    return null;
  }
  return { excluded, dismissed: await lastingDismissals(user.id) };
}

/** The places that the person's Compass choices leave in a list of suggestions. Every serve path of Discovery asks this, cached or not. */
function keepChosenPlaces<T extends { id: string }>(userId: string | null, places: T[]): Promise<T[]> {
  const sc = getServiceClient();
  return keepRecommendations(sc, userId, places, (place) => {
    const { name, category, type, tags } = place as Partial<DiscoveryPlace>;
    return { kind: "place", title: name, labels: [category, type, (tags ?? []).filter((tag) => !isInternalTag(tag))] };
  }, { authorsOf: (some) => placeSubmitters(sc!, some) });
}
import { namesAnotherPersonsFile, OTHER_PERSONS_FILE_REFUSAL } from "../lib/mediaPathOwnership.js";

import { recheckedIds } from "../lib/recheckedIds.js";

/**
 * `?ids=` on GET /discovery/community: which of the community cards on the screen may stay. The phone asks this every few
 * seconds, so it answers ids only and records no exposure. The rules are those of the list itself, without the layover
 * window: it narrows by the minute, and each look at it is charged for routing. A rule that cannot be read is a failure
 * here and never "withdrawn"; so is a sign-in that could not be checked, because then nobody's rules were asked.
 */
async function answerCommunityRecheck(
  req: import("express").Request, res: import("express").Response, city: string, viewerId: string | null,
): Promise<void> {
  const asked = recheckedIds.safeParse(req.query.ids);
  if (!asked.success) { sendError(res, "invalid_payload", "ids must be up to 40 place ids"); return; }
  if (!viewerId && req.headers.authorization?.startsWith("Bearer ")) { sendError(res, "degraded_unavailable"); return; }
  const sc = getServiceClient()!;
  try {
    const { data, error } = await sc.from("discovery_places")
      .select("id, name, category, place_type, tag, submitted_by, profiles:submitted_by!left ( account_status, user_account_states!user_account_states_user_id_fkey(state, expires_at) )")
      .in("id", asked.data).eq("status", "active");
    const excluded = viewerId ? await withMutedAuthors(sc, viewerId, await fetchBlockedSet(sc, viewerId)) : new Set<string>();
    const choices = viewerId ? await readCompassChoices(sc, viewerId) : { ok: true as const, choices: DEFAULT_CHOICES };
    if (error || !Array.isArray(data) || !excluded || !choices.ok) { sendError(res, "degraded_unavailable"); return; }
    const inactive = inactiveSubmittersFromEmbed(data as any[]);
    const open = (data as any[]).filter((row) => submitterIsVisible(row.submitted_by, excluded) && submitterInGoodStanding(row.submitted_by, inactive));
    const kept = await keepRecommendations(sc, viewerId, open, (row) => ({ kind: "place", authorId: row.submitted_by, title: row.name, labels: [row.category, row.place_type, isInternalTag(row.tag) ? null : row.tag] }), { choices: choices.choices, mustRead: true });
    const shown = await withoutHeldOrDismissed(viewerId, kept, false);
    if (!shown.holdsRead || shown.dismissalsUnread.length > 0) { sendError(res, "degraded_unavailable"); return; }
    res.json({ city, still: shown.rows.map((row) => row.id as string) });
  } catch (err) {
    req.log.warn({ err }, "discovery/community: the cards on the screen could not be checked");
    sendError(res, "degraded_unavailable");
  }
}
import { DEFAULT_CHOICES, readCompassChoices } from "../lib/compassChoices.js";

/**
 * Community rows without the places that a moderator withheld and those the person sent away, on a card of Discovery or in
 * Compass: the rules of dismissGatedPlaces for rows that carry the bare id. Rows whose hold could not be read are left out
 * (`holdsRead` is false then); `dismissalsUnread` names the lists of dismissals that could not be read. `whole`: a list, and not
 * some cards of one. Among some cards "the nearest of this name" can be another one than in the list, so only ids decide.
 */
async function withoutHeldOrDismissed<T extends { id: string; name?: unknown; lat?: unknown; lng?: unknown; place_type?: string | null; category?: string | null }>(
  viewerId: string | null, rows: T[], whole = true,
): Promise<{ rows: T[]; holdsRead: boolean; dismissalsUnread: string[] }> {
  if (rows.length === 0) return { rows, holdsRead: true, dismissalsUnread: [] };
  const [governed, dismissed] = await Promise.all([governDiscoveryPlaces(getServiceClient(), rows, (row) => row.id), lastingDismissals(viewerId)]);
  return { rows: withoutSentAway(governed.rows, dismissed.sentAway, (row) => rowSpot(whole ? "pick" : null, row)), holdsRead: governed.readable, dismissalsUnread: dismissed.unread };
}

/** `?ids=` on GET /discovery/feed (lib/recheckedIds.ts), for its event posts. It takes no position and no city. */
async function answerEventPostsRecheck(req: import("express").Request, res: import("express").Response): Promise<void> {
  res.setHeader("Cache-Control", "private, no-store");
  res.vary("Authorization");
  const asked = recheckedIds.safeParse(req.query.ids);
  if (!asked.success) { sendError(res, "invalid_payload", "ids must be up to 40 post ids"); return; }
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient(), viewerId = auth.user.id;
  if (!sc) { sendError(res, "degraded_unavailable"); return; }
  try {
    const [blocked, choices] = await Promise.all([fetchBlockedSet(sc, viewerId), readCompassChoices(sc, viewerId)]);
    const open = blocked && choices.ok ? await eventPostsStillOpen(sc, viewerId, blocked, asked.data) : null;
    if (!open || !choices.ok) { sendError(res, "degraded_unavailable"); return; }
    const kept = await keepRecommendations(sc, viewerId, open, (post) => recommendedPost({ author_id: post.authorId, content: post.content }), { choices: choices.choices, mustRead: true });
    res.json({ still: kept.map((post) => post.id), under: Object.fromEntries(kept.map((post) => [post.id, post.under])) });
  } catch (err) {
    req.log.warn({ err }, "discovery/feed: the event posts on the screen could not be checked");
    sendError(res, "degraded_unavailable");
  }
}
import { eventPostsStillOpen } from "../lib/eventPostsDiscovery.js";

/** The name on `failedSources` for somebody whose sign-in could not be checked. Their blocks, mutes and dismissals were not asked, so no pick that somebody gave is served. */
const DISCOVERY_VIEWER_SOURCE = "viewer";

/** Everything this person sent away for good, in Discovery or in Compass (lib/lastingDismissals.ts). Nobody signed in: nothing, and nothing is read. */
async function lastingDismissals(userId: string | null): Promise<LastingDismissals> {
  return everythingSentAway(getServiceClient(), userId);
}

/** A row of a list, as the filter of dismissals sees it: whose row it is, and where. */
function spotOf({ id, canonicalPlaceId, name, lat, lng, type, category }: DiscoveryPlace): Spot {
  return { id, kind: canonicalPlaceId ? "registry" : id.startsWith("db/") ? "pick" : /^(?:node|way|relation)\/\d+$/.test(id) ? "map" : null, name, lat, lng, family: familyOf(type, category) };
}

// ── Places while Overpass does not answer ──
//
// A page of places and the feed then ask the backup: map data of the same
// source, OpenStreetMap, from a daily index or from a dated copy in this
// build. The rows have the same ids as the ones of Overpass and enter at the
// same point, so moderation, dismissals, blocks and live claims treat them
// alike. Each row names its source and date in `attribution`.
//
// The backup reads a small area around the centre. So "overpass" stays among
// the sources that were not read, and the envelope says "partial". The rows
// are kept in this process for ten minutes and never in the database, where
// they would stand in for the whole city. A count is not taken over them.
//
// Only a deployment that says it is production or beta asks the backup. Every
// other process, a test run among them, makes the one Overpass request it
// always made.
import { isPhotonPlace, photonAttribution, warmPlaceCatalog } from "../lib/discoveryPhoton.js";
import { regionalPlaces } from "../lib/discoveryCatalog.js";

const PLACE_BACKUP_TTL_MS = 10 * 60 * 1_000;
const _backupInflight = createInflightDedup<DiscoveryPlace[]>();

async function discoverOsmPlaces(lat: number, lng: number, radiusM: number, category: string): Promise<DiscoveryPlace[]> {
  const primary = await queryOverpassDeduped(lat, lng, radiusM, category);
  if (!["production", "beta"].includes(process.env.PORTAVA_DEPLOYMENT_ENV ?? "")) return primary;
  if (!overpassReadFailed(primary)) {
    void warmPlaceCatalog(lat, lng);
    return primary;
  }
  const found = await _backupInflight.run(`${lat}:${lng}:${radiusM}:${category}`, async () =>
    (await regionalPlaces(lat, lng, radiusM, category))
      .map((el) => ({ ...mapOsmElementToPlace(el, category, lat, lng), attribution: photonAttribution(el) }))
      .sort((a, b) => (a.distanceKm ?? 999) - (b.distanceKm ?? 999)));
  return found.length > 0 ? found : primary;
}

/**
 * Food places of the map: those with listed hours come before those without, on
 * the spots that places of the map had already. Every other row, a pick or one
 * of the registry, has no hours here and stays where the ranking put it.
 */
function listedHoursFirst(places: DiscoveryPlace[]): DiscoveryPlace[] {
  const ofTheMap = (p: DiscoveryPlace) => spotOf(p).kind === "map";
  const next = places.filter(ofTheMap).sort((a, b) => Number(!!b.openingHours) - Number(!!a.openingHours)).values();
  return places.map((p) => (ofTheMap(p) ? next.next().value! : p));
}

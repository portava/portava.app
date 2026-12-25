import { filterMapPlaceGovernance } from '../lib/mapPlaceGovernance.js';
import { readCanonicalPlaceVisibility } from '../lib/places/placeGovernance.js';
/**
 * GET /api/map/projection — the Map Intelligence Gateway (Map spec §19).
 *
 *   flag: map_projection_enabled (OFF by default; fail-soft)
 *
 * ONE call that returns the viewport's MapObjects, already ranked by the §31
 * priority ladder, instead of the five independent per-layer fetches the client
 * merges today. Spec §19's pipeline, in order:
 *
 *   Canonical Systems → Map Projection Service → Map Objects → Map Ranking
 *   → Privacy / Eligibility → Viewport Aggregation → Mobile Renderer
 *
 * PRIVACY POSTURE — identical to /api/map/search, deliberately
 * =============================================================
 * This route NEVER re-decides who or what is visible. It calls each entity
 * type's existing privacy-complete source and lib/mapProjection only shapes the
 * already-safe rows:
 *
 *   travelers → listMapTravelers        (opt-in + coarsening + block filter)
 *   gems      → findNearbyGems + applyGemPrivacyBatch
 *   events    → loadNearbyEvents        (same gates as GET /api/events/nearby,
 *                                        incl. show_exact_location redaction)
 *   circle    → readCircleLocations     (kill switch + membership + blocks +
 *                                        affirmative consent + master switch +
 *                                        SERVER-SIDE coarsening)
 *   trips     → readTripStopLayer       (accepted-membership scope, then EITHER
 *                                        the §19.4 trip_map_projections read
 *                                        model or the canonical `trips` +
 *                                        toAuthorizedTripView path, chosen by
 *                                        the capability contract — see
 *                                        lib/mapProjectionTripRead and the
 *                                        `trips` report / X-Map-Trip-Source)
 *
 * The block set is resolved ONCE, fail-closed: if it cannot be read, nobody is
 * returned. That single set is handed to every people-bearing source —
 * listMapTravelers and readCircleLocations both take it — so this request can
 * never end up with two different answers to "who is blocked". Objects are
 * passed through `servableOnly` before serialization, so anything at privacy
 * rung 'none' or without renderable geometry is dropped at the boundary
 * whatever produced it.
 *
 * WHY THE CIRCLE LAYER IS THE ONE THAT MATTERED
 * =============================================
 * Its coordinates are people. `readCircleLocations` coarsens every position
 * with `coarsenPosition` BEFORE returning it, so the coarse coordinate is what
 * this route shapes and serializes — the precise one never reaches the
 * projection, let alone the wire. The client's post-fetch ±0.01° jitter
 * (coarsenForFriend) sits on top of that and is cosmetic; a client-side
 * coarsening step could never have protected anything, because the value it
 * "protects" has already been delivered to the device.
 *
 * SCOPE — all six layers now arrive through the gateway
 * =====================================================
 * Buddies were the last hold-out, and for a real reason: their visibility rules
 * (the rent_buddy_enabled flag, then status/admin_status), their public column
 * allow-list (BUDDY_PUBLIC_COLUMNS) and their private-field strip
 * (stripBuddyPrivateFields → mapBuddyPublicProfile) were module-private to
 * routes/rentABuddy.ts, interleaved with marketplace ranking, pagination and an
 * outbound Nominatim geocode. Restating "which buddy fields are public" here
 * would have created exactly the second implementation this route exists to
 * remove. So the privacy-complete part was EXTRACTED into lib/buddyMapRead —
 * one BUDDY_PUBLIC_COLUMNS, one stripBuddyPrivateFields, shared by the
 * marketplace and this route — while ranking, pagination and the geocode stayed
 * behind in the marketplace, where they belong.
 *
 *   buddies   → readBuddyMapPins       (feature flag + status/admin_status +
 *                                       blocks + meetup-base-only, no geocode)
 *
 * `sources` names what actually arrived through the gateway, so nobody has to
 * guess which path a layer took.
 *
 * §10 CROWD FLOW — THE LAYER NOTHING COULD ASK FOR
 * ================================================
 * §10 was fully built and completely unreachable: `produceZoneTransitions` and
 * `deriveCrowdFlow` had no caller in src/routes, so no client could ever be
 * served a flow however many gates it cleared. This route is that surface.
 *
 *   flows     → produceZoneTransitions  (per-family consent, freshness, zone
 *                                        granularity enforced by type)
 *               → deriveCrowdFlow       (§10's four gates: privacy/k, freshness,
 *                                        multiple signal families, density)
 *
 * IT IS A `crowd_flow` KIND IN THIS GATEWAY, NOT AN ENDPOINT OF ITS OWN. §19
 * says the client must not reconstruct Portava's intelligence rules, and a
 * bespoke /api/map/crowd-flow would have skipped §31 ranking, the §24
 * protection gate, viewport aggregation and privacy-class stamping — the exact
 * bypass src/test/gatewayBypassGuard.test.ts exists to catch, which is why
 * `produceZoneTransitions` is now registered there with this file as its only
 * approved caller.
 *
 * THE ZONE MODEL IS THIS ROUTE'S JOB, AND ONLY THIS ROUTE'S. The producer takes
 * `resolveZoneId`, `resolveZoneForPoint` and `zoneCentroids` from its caller and
 * REFUSES rather than approximating an endpoint to a coordinate when they are
 * missing. `loadFlowZones` + `loadViewportPlaces` + lib/mapProjection's
 * `buildFlowZoneModel` supply them from curated `geo_zones` geography; every
 * endpoint that resolves to no zone is dropped. NO GATE CONSTANT IS TOUCHED
 * HERE — MIN_SIGNAL_FAMILIES, the k floor, maxGroupShare and the freshness
 * bound all stay where they are and say what they said.
 *
 * WHAT IT SERVES TODAY: NOTHING, AND THAT IS THE CORRECT ANSWER.
 * `map_crowd_flow_enabled` is seeded FALSE and both contribution-consent tables
 * are empty, so `crowdFlow.refusal` reads `flag_off` and no flow object exists.
 * An empty flow layer for that reason is indistinguishable from an empty flow
 * layer caused by broken wiring — which is why `crowdFlow` reports refusals and
 * counts, and why src/test/mapCrowdFlowLayer.test.ts drives a synthetic cohort
 * that CLEARS every gate through this route and asserts the object arrives.
 */
import { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
import { checkRateLimit } from "../lib/rateLimit.js";
import { fetchBlockedSet } from "../lib/blocks.js";
import { listMapTravelers } from "../lib/mapTravelers.js";
import { readCircleLocations } from "../lib/circleLocationsRead.js";
import { readBuddyMapPins } from "../lib/buddyMapRead.js";
import { readTripStopLayer, type TripLayerReport } from "../lib/mapProjectionTripRead.js";
// Map §20 / census-discovery D10 — Discovery's owner reader, and the Map's own fold.
import { DISCOVERY_CANDIDATE_PROJECTION_FLAG, readDiscoveryCandidatesForViewer } from "../lib/discoveryCandidate.js";
import { foldDiscoveryCandidates, refusedDiscoveryCandidates, selectDiscoveryCandidateRows, type DiscoveryCandidateReport } from "../lib/mapDiscoveryCandidates.js";
import { findNearbyGems } from "../services/hiddenGems/HiddenGemDiscoveryService.js";
import { applyGemPrivacyBatch } from "../services/hiddenGems/HiddenGemPrivacyGuard.js"; import { gemViewerFor } from "../services/hiddenGems/gemViewer.js";
import { readLiveClaims, toLiveClaimEnvelope } from "../lib/liveClaimRead.js";
import { visibleGemDistanceKm } from "../lib/mapSearch.js"; import { loadNearbyEvents } from "./mapSearch.js"; import { mapSuggestionsFor, type MapSuggestions } from "../lib/mapSuggestions.js";
import { aggregateForViewport, bboxContains, deriveCrowdFlow, type BBox } from "../lib/mapAggregation.js";
import { applyProtection, classifyAgainstProtected, type ProtectedZone } from "../lib/protectedLocations.js";
import { recordProtectionPass } from "../lib/mapProtectionTelemetry.js";
import { clearProtectedZoneCache, loadActiveProtectedZones } from "../lib/protectedZoneStore.js";
import { CROWD_FLOW_FLAG, produceZoneTransitions } from "../lib/crowdFlowProducer.js";
import { readMeetingPoints } from "../lib/mapProducers/meetingPointProducer.js";
import { readMemoryPins } from "../lib/mapProducers/memoryProducer.js";
import { readSafetyNotices } from "../lib/mapProducers/safetyNoticeProducer.js";
import { readSavedPlacePins } from "../lib/mapProducers/savedPlaceProducer.js";
import { deriveEventCauseHypotheses, EVENT_CAUSE_ENDED_MINUTES } from "../lib/mapProducers/eventContextProducer.js"; import { eventIsOver } from "../lib/eventListWindow.js";
import { loadViewportPlaceRows, projectPlace } from "../lib/mapProjectPlace.js";
import {
  WORLD_INTELLIGENCE_FLAG,
  WORLD_INTELLIGENCE_KINDS,
  bandCarriesWorldIntelligence,
  type WorldIntelligenceRefusal,
} from "../lib/mapProducers/worldIntelligence.js";
import { deriveWorldPulse, type WorldPulseReport } from "../lib/mapProducers/worldPulseProducer.js";
import { attachWorldMoments, type WorldMomentReport } from "../lib/mapProducers/worldMomentProducer.js";
import {
  parseDisplayIntent,
  parseDisplayMode,
  resolveDisplay,
  type DisplayReport,
} from "../lib/mapDisplayResolver.js";
import { readTravelerFlowEdges, type TravelerFlowReport } from "../lib/mapProducers/travelerFlowProducer.js";
import { readCityModels, type CityModelReport } from "../lib/mapProducers/cityModelProducer.js";
import { readPersonalCityPins, type PersonalCityReport } from "../lib/mapProducers/personalCityProducer.js";

/**
 * Compile-time pin for the flag literal used at the crowd-flow call site.
 * The literal exists so check:flag-polarity can resolve it; this makes renaming
 * the constant a TYPE ERROR rather than a silently-diverging second spelling.
 */
const CROWD_FLOW_FLAG_PIN: "map_crowd_flow_enabled" = CROWD_FLOW_FLAG;
void CROWD_FLOW_FLAG_PIN;
/** The same pin for §36 Phase 7's flag (migration 2295). */
const WORLD_INTELLIGENCE_FLAG_PIN: "map_world_intelligence_enabled" = WORLD_INTELLIGENCE_FLAG;
void WORLD_INTELLIGENCE_FLAG_PIN;
import { type MapObject, type MapObjectKind } from "../lib/mapObjects.js"; import { mapObjectsForReader } from "../lib/mapTexts.js"; import { requestLocale } from "../i18n/index.js";
import {
  FLOW_ZONE_TYPES,
  bboxToCenterRadius,
  buildFlowZoneModel,
  countAdjacentActiveEvents,
  enrichWithLiveClaims,
  filterKinds,
  indexPlaceZones, attachFlowEndpoints,
  paginate,
  parseBbox,
  parseCityGeographies,
  parseFlowZones,
  parseKinds,
  projectBuddy,
  projectCircleMember,
  projectEvent,
  projectGem,
  projectTraveler,
  projectTrip,
  rankObjects,
  servableOnly,
  withholdCoarsenableAggregates,
  type CityGeographyParseResult,
  type FlowZone,
} from "../lib/mapProjection.js";

const router = Router();

/**
 * §24 protected zones.
 *
 * FAIL-CLOSED IS SUBTLE HERE, so it is spelled out: `applyProtection([], ...)`
 * with an empty zone list is an IDENTITY PASS — it means "no protection policy
 * exists", not "the policy could not be read". Returning [] on a read failure
 * would therefore silently disable the gate exactly when the database is
 * unhealthy. So a failed read returns null, and the caller answers
 * `enabled: false` with a named refusal instead of serving unprotected objects.
 *
 * WHY `enabled: false` AND NOT `enabled: true, objects: []` — THE BLANK MAP.
 * The client (travel-buddy-standalone/src/hooks/useMapEntities.ts) treats an
 * `enabled: true` answer as OWNING every layer and never re-fetches, while
 * `enabled: false` means "the gateway is not serving — keep the legacy
 * per-layer path". This branch used to answer `enabled: true, objects: []`,
 * which is a fail-closed answer to the wrong question: it told the client
 * "there is nothing here" when the truth was "I cannot tell whether it is safe
 * to show you anything". Measured 2026-09-07, `protected_zones` does not exist
 * in production (migration 2217 unapplied), so the first flip of
 * `map_projection_enabled` there would have blanked the map for every user —
 * the legacy path they were on a second earlier would be declined as a
 * re-fetch. Answering `enabled: false` keeps them on exactly the path that
 * serves them today, which exposes nothing this gateway would not, and the
 * `refusal` names the cause so an operator can see the flip did not take.
 * 2217 still has to precede a flip for the gateway to SERVE; it no longer has
 * to precede it for the map to survive.
 *
 * Cached briefly: the table is tiny and effectively static, and a per-request
 * read on a polled endpoint would be pure waste. 30s mirrors the flag cache.
 */
// THE LOADER MOVED TO lib/protectedZoneStore, AND THAT IS THE POINT.
//
// Discovery needs the same zones for the same reason — lib/discoveryCandidate
// cannot publish a cohort bucket without them — and the cheap move was to copy
// this function there. Two readers of one privacy policy drift apart, and the
// one that drifts LOOSE is the one nobody notices. So there is one reader, one
// cache and one parse; both fail-closed rules (an unreadable policy is not an
// absent one; a malformed ring stays in the list because unparseable geometry
// is SUPPRESS) live in that module's header and are unchanged.
//
// The two names below are kept so this file's existing call sites and the test
// hook that clears the cache do not have to move with it.
const loadProtectedZones = loadActiveProtectedZones;

export function _clearProtectedZoneCache(): void { clearProtectedZoneCache(); }

/**
 * §10 flow zones (`geo_zones`).
 *
 * Same fail-closed shape as `loadProtectedZones` and for the same reason: null
 * means "could not be read", [] means "there are none", and the caller must not
 * confuse them — a crowd flow anchored on a zone model we failed to read would
 * be a flow anchored on nothing.
 *
 * Cached briefly: curated geography changes on a human timescale, and this
 * endpoint is polled on every camera settle. `nowMs` is passed IN rather than
 * read here, so the whole handler still has exactly one clock read.
 */
const FLOW_ZONE_CACHE_TTL_MS = 30_000;
const MAX_FLOW_ZONE_ROWS = 2_000;
let _flowZoneCache: { zones: FlowZone[]; at: number } | null = null;

export function _clearFlowZoneCache(): void { _flowZoneCache = null; }

async function loadFlowZones(sc: any, nowMs: number): Promise<FlowZone[] | null> {
  if (_flowZoneCache && nowMs - _flowZoneCache.at < FLOW_ZONE_CACHE_TTL_MS) {
    return _flowZoneCache.zones;
  }
  const { data, error } = await sc
    .from("geo_zones")
    .select("id, name, zone_type, center_lat, center_lng, radius_meters, polygon_geojson")
    .in("zone_type", FLOW_ZONE_TYPES as string[])
    .limit(MAX_FLOW_ZONE_ROWS);
  if (error || !Array.isArray(data)) return null;
  const zones = parseFlowZones(data as any[]);
  _flowZoneCache = { zones, at: nowMs };
  return zones;
}

/**
 * §36 Phase 7's CITY model (`geo_zones` where zone_type = 'city').
 *
 * A SECOND, NARROWER read rather than a filter over `loadFlowZones`, and the
 * difference is not tidiness. `loadFlowZones` is scoped to the viewport and
 * carries `neighborhood` rows too; Phase 7 needs city rows ONLY (a
 * neighbourhood-to-neighbourhood "intercity" edge would be a within-city
 * trajectory), and it needs the row's display NAME, which `FlowZone`
 * deliberately discards. `parseCityGeographies` does the label + join-key work
 * and reuses §10's own geometry validation for everything else.
 *
 * Fail-closed the same way: null means "could not be read", [] means "there are
 * none", and the caller must not confuse them.
 */
const CITY_ZONE_CACHE_TTL_MS = 30_000;
const MAX_CITY_ZONE_ROWS = 2_000;
let _cityZoneCache: { parsed: CityGeographyParseResult; at: number } | null = null;

export function _clearCityZoneCache(): void { _cityZoneCache = null; }

async function loadCityZones(sc: any, nowMs: number): Promise<CityGeographyParseResult | null> {
  if (_cityZoneCache && nowMs - _cityZoneCache.at < CITY_ZONE_CACHE_TTL_MS) {
    return _cityZoneCache.parsed;
  }
  const { data, error } = await sc
    .from("geo_zones")
    .select("id, name, zone_type, center_lat, center_lng, radius_meters, polygon_geojson")
    .eq("zone_type", "city")
    .limit(MAX_CITY_ZONE_ROWS);
  if (error || !Array.isArray(data)) return null;
  const parsed = parseCityGeographies(data as any[]);
  _cityZoneCache = { parsed, at: nowMs };
  return parsed;
}

/**
 * Places inside the viewport, for the ORIGIN half of a next-stop contribution.
 *
 * A contributor answers the trail prompt while standing at a PLACE
 * (`intel_observations.subject_id`), and lib/crowdFlowProducer asks the caller
 * to turn that place id into a zone. This read is what makes that answerable:
 * public place geography, viewport-scoped like every other layer here, and it
 * NEVER touches a person — `places` holds no user column that this select could
 * reach. The rows are consumed by `indexPlaceZones`, which keeps ids only.
 *
 * Bounded and read-failure-safe: null means the index could not be built, which
 * costs origins and therefore flows — the fail-closed direction.
 */
const MAX_INDEXED_PLACES = 1_000;

async function loadViewportPlaces(sc: any, bbox: BBox): Promise<any[] | null> {
  const { data, error } = await sc
    .from("places")
    .select("id, latitude, longitude")
    .eq("status", "active")
    .is("merged_into_place_id", null)
    .gte("latitude", bbox.south)
    .lte("latitude", bbox.north)
    .gte("longitude", bbox.west)
    .lte("longitude", bbox.east)
    .limit(MAX_INDEXED_PLACES);
  if (error || !Array.isArray(data)) return null;
  const visibility = await readCanonicalPlaceVisibility(sc, data.map((row: any) => String(row.id)));
  return visibility.ok ? data.filter((row: any) => visibility.visibleIds.has(String(row.id))) : null;
}

/**
 * The zone model is scoped to the viewport, grown by one viewport on each side
 * so that an edge whose MIDPOINT the client can see still has both of its
 * endpoints in the model. Zones outside it resolve to nothing, so a hop that
 * leaves the neighbourhood of the request is dropped rather than half-resolved.
 */
function expandBbox(b: BBox): BBox {
  const dLat = Math.max(0, b.north - b.south);
  const dLng = Math.max(0, b.east - b.west);
  return {
    west: b.west - dLng,
    south: Math.max(-90, b.south - dLat),
    east: b.east + dLng,
    north: Math.min(90, b.north + dLat),
  };
}

/**
 * What the crowd flow layer did, in counts.
 *
 * `refusal` and `familyRefusals` are the machine-readable answer to the
 * question this layer would otherwise be unable to answer: an empty flow layer
 * because §10's gates said no looks EXACTLY like an empty flow layer because
 * the wiring is broken, and only one of those is fine.
 *
 * `withheld` is a TOTAL, deliberately without the per-gate breakdown that would
 * be so much more useful to a developer. A breakdown would describe the shape
 * of the cohorts that did NOT clear the floor — "two edges were held back
 * because one party dominated" is a statement about a specific group of people
 * in the viewport the client chose. The bare count follows the same rule (and
 * the same reasoning) as `aggregation.suppressedForKAnonymity` and
 * `protection`: enough to prove something was withheld, not enough to describe
 * it. The per-gate reasons exist on the server, where lib/mapAggregation
 * returns them.
 */
interface CrowdFlowReport {
  refusal: string | null;
  familyRefusals: Record<string, string | null>;
  zoneModel: {
    zones: number;
    ambiguousNames: number;
    indexedPlaces: number;
    placeIndexFailed: boolean;
  };
  transitions: number;
  published: number;
  withheld: number;
  withheldForProtection: number;
  /**
   * §10 "inferred cause": what lib/mapProducers/eventContextProducer proposed
   * from the events adjacent to the flow zones, and how many published flows
   * actually carry an `inferred` half. Counts only. `eventsReadFailed` is the
   * difference between "no adjacent event" and "we could not look" — a null
   * inferred half for the second reason must not read as the first.
   */
  inferredCause: {
    events: number;
    eventsReadFailed: boolean;
    hypotheses: number;
    attached: number;
  };
}

/**
 * What each of the four M5 producer layers did, in counts, mirroring
 * `crowdFlow`: a null entry means the kind was not requested; a `refusal`
 * names why a producer declined to read (flag off, gates closed, read failure)
 * so an empty layer is never ambiguous between "nothing here" and "we could
 * not tell". `collected` is the count BEFORE the §24 gate and aggregation —
 * the objects that were handed to the pipeline, not the objects served.
 */
type ProducerLayerReport = { refusal: string | null; collected: number };
interface ProducerReports {
  meeting_point: ProducerLayerReport | null;
  memory: ProducerLayerReport | null;
  safety_notice: ProducerLayerReport | null;
  saved_place: ProducerLayerReport | null;
}

/**
 * §36 Phase 7 World Intelligence, in counts and refusals — the same discipline
 * `CrowdFlowReport` established, for the same reason: an empty world layer
 * because the gates said no looks EXACTLY like an empty world layer because the
 * wiring is broken.
 *
 * Per-producer entries are null when that kind was not requested. `refusal` is
 * the layer-wide answer: `flag_off` (migration 2295's seed), `band_not_eligible`
 * (the camera is below the city band, where none of these kinds exists) or
 * `no_city_model` (no curated `geo_zones` city geography covers this viewport).
 *
 * Every count here is a COUNT. Naming which city withheld which time band, or
 * which pair withheld an edge, would describe the shape of the cohorts that did
 * not clear the floor — the rule `aggregation.suppressedForKAnonymity` and
 * `protection` already follow.
 */
interface WorldIntelligenceReport {
  refusal: WorldIntelligenceRefusal | null;
  cityModelGeography: { cities: number; ambiguousKeys: number; unusable: number } | null;
  worldPulse: WorldPulseReport | null;
  travelerFlow: TravelerFlowReport | null;
  cityModels: CityModelReport | null;
  personalCities: PersonalCityReport | null;
  /** Phase 7 objects §24 withheld rather than coarsened, and then suppressed. */
  withheldForProtection: number;
  /**
   * Sensing §7 world moments over the surviving pulses. Null when
   * `map_world_moments_enabled` is off; otherwise counts, even when no pulse
   * was offered, so "off" and "nothing changed" are different facts.
   */
  worldMoments: WorldMomentReport | null;
}

router.get(
  "/map/projection",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { user } = auth;

    const sc = getServiceClient();
    if (!sc) {
      sendError(res, "server_not_configured");
      return;
    }

    // ONE clock read for the whole handler. Mixing Date.now() with a no-arg
    // new Date() in one function is a split clock: two reads that can straddle
    // a tick, so `generatedAt` could precede the freshness the same response
    // reports. src/test/splitClockGuard.test.ts enforces this.
    const nowMs = Date.now();
    const generatedAt = new Date(nowMs).toISOString();

    // Fail-soft: an unknown or disabled flag yields an explicitly empty,
    // explicitly disabled envelope — the client keeps its legacy per-layer path
    // rather than rendering a blank map.
    if (!(await isFlagEnabled(sc, "map_projection_enabled"))) {
      res.json({
        enabled: false,
        objects: [],
        viewport: null,
        total: 0,
        nextCursor: null,
        sources: [],
        aggregation: null,
        protection: null,
        liveEnrichment: null,
        crowdFlow: null,
        producers: null,
        places: null, discoveryCandidates: null,
        trips: null,
        worldIntelligence: null,
        display: null,
        generatedAt,
      });
      return;
    }

    // The map re-queries on camera settle, so this is polled. Bounded, but
    // generous enough for normal panning.
    const rl = checkRateLimit("map_projection", user.id, 60, 60_000);
    if (!rl.allowed) {
      res.setHeader("Retry-After", Math.ceil(rl.retryAfterMs / 1000).toString());
      sendError(res, "rate_limited", "Too many requests. Please wait.");
      return;
    }

    const bbox = parseBbox(req.query.bbox);
    if (!bbox) {
      sendError(
        res,
        "invalid_payload",
        "bbox=w,s,e,n is required, must be in range, and must not be inverted or cross the antimeridian",
      );
      return;
    }
    const { lat, lng, radiusKm } = bboxToCenterRadius(bbox);

    const zoomRaw = Number(req.query.zoom);
    const zoom = Number.isFinite(zoomRaw) ? Math.min(22, Math.max(0, zoomRaw)) : 12;

    const kinds = parseKinds(req.query.kinds);
    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, limitRaw)) : 100;
    const cursor = req.query.cursor ? String(req.query.cursor) : null;
    // §30 mode and §13 intent, for the display resolver. Lenient: an unknown
    // value is null, and null means LIVE / no intent. Ignored unless the
    // resolver flag is on.
    const displayMode = parseDisplayMode(req.query.mode);
    const displayIntent = parseDisplayIntent(req.query.intent);

    // ── Sensing §7 capability flags (migration 2350), ALL SEEDED OFF ──────────
    // Three switches for three behaviours, each read fail-closed through
    // isFlagEnabled so an unreadable flag leaves the behaviour off. LITERALS,
    // so check:flag-polarity can resolve every read. With all three off this
    // handler serves exactly what it served before they existed:
    //   map_experience_state_enabled  applyLiveClaims folds a §5.3 ExperienceState
    //                                 and stamps truthClass/coverage (SX-02, SX-07)
    //   map_world_moments_enabled     world_pulse cells gain a world-change
    //                                 moment (SX-03)
    //   map_display_resolver_enabled  the clutter budget + safety precedence
    //                                 pass runs before paging (SX-08, SX-09)
    const [experienceStateOn, worldMomentsOn, displayResolverOn] = await Promise.all([
      isFlagEnabled(sc, "map_experience_state_enabled"),
      isFlagEnabled(sc, "map_world_moments_enabled"),
      isFlagEnabled(sc, "map_display_resolver_enabled"),
    ]);

    // ONE shared, fail-closed block set for every source. If it cannot be read,
    // nobody is returned — matching /api/map/search.
    //
    // `enabled: false` WITH A REFUSAL, not `enabled: true, objects: []`. This
    // is the same reasoning spelled out above loadProtectedZones, applied to
    // the other input that can fail: the client (useMapEntities.ts) treats an
    // `enabled: true` answer as OWNING every layer and never re-fetches, so an
    // empty `true` does not fail closed — it BLANKS THE MAP, declining the
    // legacy per-layer path the user was on a second earlier. An unreadable
    // `blocks` is a far more ordinary event than an unapplied migration (a
    // connection blip, an RLS change, a grant change), so this branch is the
    // more likely of the two to be taken in production.
    //
    // `fetchBlockedSet` returns null for a READ FAILURE specifically so this
    // caller can tell it apart from "this user blocks nobody"; answering with
    // an empty served payload threw that distinction away at the last step.
    const blockedSet = await fetchBlockedSet(sc, user.id);
    if (blockedSet === null) {
      res.json({
        enabled: false,
        refusal: "block_set_unreadable",
        objects: [],
        viewport: { bbox, zoom },
        total: 0,
        nextCursor: null,
        sources: [],
        aggregation: null,
        protection: null,
        liveEnrichment: null,
        crowdFlow: null,
        producers: null,
        places: null, discoveryCandidates: null,
        trips: null,
        worldIntelligence: null,
        display: null,
        generatedAt,
      });
      return;
    }

    const collected: (MapObject | null)[] = [];
    const sources: string[] = [];

    const wantKind = (k: MapObjectKind) => !kinds || kinds.includes(k); /* The person's hidden categories, muted topics, budget and avoid lists, for the layers that suggest. Read once, and only for those. A layer whose choices could not be read is served by the closed ones and is not claimed in `sources`: the app says that it is incomplete. */ let chosen: Promise<MapSuggestions> | null = null; const suggestions = () => (chosen ??= mapSuggestionsFor(sc, user.id, req.query)); const whole = async () => (await suggestions()).readable;

    const tasks: Promise<void>[] = [];

    if (wantKind("social_zone")) {
      tasks.push(
        (async () => {
          // `.catch(() => [])` + an unconditional push claimed a source this
          // route may never have read. `sources` is how the client tells "no
          // travelers here" from "the travelers layer could not be read" — it
          // is what drives `unreadLayers` in useMapEntities — so a failed read
          // reported as a successful empty one is the exact defect every other
          // layer in this route was already fixed for.
          const travelers = await listMapTravelers(sc, {
            viewerId: user.id,
            lat,
            lng,
            radiusKm,
            blockedSet,
          }).catch(() => null);
          if (travelers === null) return;
          for (const t of travelers) collected.push(projectTraveler(t));
          sources.push("travelers");
        })(),
      );
    }

    if (wantKind("hidden_gem")) {
      tasks.push(
        (async () => {
          // BOTH reads must succeed before this layer may be claimed. The
          // privacy batch failing is the more dangerous of the two: it used to
          // yield [] and still push "gems", so a viewer whose gem privacy could
          // not be resolved was told, authoritatively, that there are no gems
          // here — and the client then did not fall back.
          const viewer = await gemViewerFor(sc, user.id); if (!viewer) return; const only = await suggestions(); const near = await findNearbyGems(sc, lat, lng, radiusKm, { limit: only.narrows ? 300 : 100, viewer, blockedIds: blockedSet }).catch(() => null); const ranked = near && (await only.gems(near)).slice(0, 100); // the viewer's circles, read for this answer: unreadable leaves the layer unclaimed too
          if (ranked === null) return;
          const notBlocked = ranked.filter(
            (r: any) => !r.gem?.submitted_by || !blockedSet.has(r.gem.submitted_by),
          );
          const safe = await applyGemPrivacyBatch(
            notBlocked.map((r: any) => r.gem),
            sc,
            viewer,
          ).catch(() => null);
          if (safe === null) return;
          safe.forEach((g: any) =>
            collected.push(projectGem(g, visibleGemDistanceKm(g, lat, lng))),
          );
          if (await whole()) sources.push("gems");
        })(),
      );
    }

    // ONE event read per request, shared by the `event` layer and the §10
    // inferred-cause producer. Both go through `loadNearbyEvents` — the SAME
    // privacy-complete source (visibility, friendship, eligibility, the shared
    // block set, show_exact_location redaction) — so a cause hypothesis can
    // only ever name an event the viewer could see as a pin anyway. `null`
    // means the read failed; the event layer keeps its historical "empty on
    // failure" behaviour, the cause producer reports it.
    let eventsOnce: Promise<any[] | null> | null = null;
    const loadEventsOnce = (): Promise<any[] | null> => {
      if (!eventsOnce) {
        eventsOnce = suggestions().then((only) => loadNearbyEvents(sc, user.id, lat, lng, radiusKm, blockedSet, { notOverAt: nowMs - EVENT_CAUSE_ENDED_MINUTES * 60_000, ...(only.narrows ? { keep: only.events } : {}) })).catch(() => null); // the causes also name what has just ended
      }
      return eventsOnce;
    };

    if (wantKind("event")) {
      tasks.push(
        (async () => {
          // The read is SHARED with the §10 inferred-cause producer, so it
          // stays a single `loadEventsOnce()` and keeps returning null on
          // failure. What changes is only the claim: null means the read
          // failed, so the layer is not named in `sources` and the client
          // keeps its own events layer visible instead of being told the
          // viewport is empty.
          const events = await loadEventsOnce();
          if (events === null) return;
          for (const ev of events) if (!eventIsOver(ev, nowMs)) collected.push(projectEvent(ev, nowMs));
          if (await whole()) sources.push("events");
        })(),
      );
    }

    // ── M5 producers — the four kinds §18 declared and nothing produced ──────
    //
    // Each read is the ONE privacy-complete reader for its kind (registered in
    // src/test/gatewayBypassGuard.test.ts with this file as its only approved
    // caller). This route hands each one the viewer's SESSION id and the
    // viewport, and decides nothing about who may see what: that decision is
    // the producer's, and the object then goes through the same servable →
    // enrich → §24 gate → aggregate → rank pipeline as every other layer.
    const producers: ProducerReports = {
      meeting_point: null,
      memory: null,
      safety_notice: null,
      saved_place: null,
    };

    if (wantKind("meeting_point")) {
      tasks.push(
        (async () => {
          // Participants only: scoped to the trips the viewer belongs to, and
          // expiring at the meeting time (lib/mapProducers/meetingPointProducer).
          const read = await readMeetingPoints(sc, user.id, { bbox, now: nowMs, locale: requestLocale(req) }).catch(() => null);
          if (!read) { producers.meeting_point = { refusal: "read_threw", collected: 0 }; return; }
          if (!read.ok) { producers.meeting_point = { refusal: read.reason, collected: 0 }; return; }
          for (const p of read.points) collected.push(p);
          producers.meeting_point = { refusal: null, collected: read.points.length };
          sources.push("meeting_points");
        })(),
      );
    }

    if (wantKind("memory")) {
      tasks.push(
        (async () => {
          // Owner only, coarse: `user.id` is the SESSION identity — the memory
          // read takes it as the owner and returns that owner's private memory,
          // so it must never come from a query parameter (the 2182 lesson).
          const read = await readMemoryPins(sc, user.id, { bbox, locale: requestLocale(req) }).catch(() => null);
          if (!read) { producers.memory = { refusal: "read_threw", collected: 0 }; return; }
          if (!read.ok) { producers.memory = { refusal: read.reason, collected: 0 }; return; }
          for (const p of read.pins) collected.push(p);
          producers.memory = { refusal: null, collected: read.pins.length };
          sources.push("memories");
        })(),
      );
    }

    if (wantKind("safety_notice")) {
      tasks.push(
        (async () => {
          // §5 / §24: the specialist-reviewed safety claim, at the top of the
          // §31 ladder and exempt from the §24 gate (lib/protectedLocations
          // PROTECTION_EXEMPT_KINDS) — which is exactly why the producer emits
          // no presence payload.
          const read = await readSafetyNotices(sc, { bbox, now: nowMs, locale: requestLocale(req) }).catch(() => null);
          if (!read) { producers.safety_notice = { refusal: "read_threw", collected: 0 }; return; }
          if (!read.ok) { producers.safety_notice = { refusal: read.reason, collected: 0 }; return; }
          for (const n of read.notices) collected.push(n);
          producers.safety_notice = { refusal: null, collected: read.notices.length };
          sources.push("safety");
        })(),
      );
    }

    if (wantKind("saved_place")) {
      tasks.push(
        (async () => {
          // §16 Saved layer: the viewer's own wishlist on public venue geography.
          const read = await readSavedPlacePins(sc, user.id, { bbox, locale: requestLocale(req) }).catch(() => null);
          if (!read) { producers.saved_place = { refusal: "read_threw", collected: 0 }; return; }
          if (!read.ok) { producers.saved_place = { refusal: read.reason, collected: 0 }; return; }
          for (const p of read.pins) collected.push(p);
          producers.saved_place = { refusal: null, collected: read.pins.length };
          sources.push("saved");
        })(),
      );
    }

    if (wantKind("crew_member")) {
      tasks.push(
        (async () => {
          // The SAME fail-closed block set every other people-bearing source
          // got. Passing it in also means this request cannot see two different
          // answers to "who is blocked" between the traveler and circle layers.
          const read = await readCircleLocations(sc, user.id, { blockedSet }).catch(() => null);
          // A read failure is NOT an empty circle: leaving the layer out of
          // `sources` is how the client learns the difference between "nobody
          // is sharing" and "we could not tell".
          if (!read || !read.ok) return;
          for (const m of read.locations) collected.push(projectCircleMember(m));
          sources.push("circle");
        })(),
      );
    }

    if (wantKind("buddy_zone")) {
      tasks.push(
        (async () => {
          // The SAME fail-closed block set every other people-bearing source
          // got. A buddy is a person, so this layer cannot be allowed to
          // disagree with the traveler and circle layers about who is blocked.
          const read = await readBuddyMapPins(sc, user.id, {
            lat,
            lng,
            radiusKm,
            blockedSet,
          }).catch(() => null);
          // A read failure is NOT an empty marketplace: leaving the layer out
          // of `sources` is how the client learns the difference between "no
          // buddies here" and "we could not tell".
          if (!read || !read.ok) return;
          for (const b of await (await suggestions()).buddies(read.pins)) collected.push(projectBuddy(b));
          if (await whole()) sources.push("buddies");
        })(),
      );
    }

    // ── trip_stop: the FIRST reader of the §19.4 trip projection ────────────
    //
    // lib/mapProjectionTripRead picks the branch through the capability
    // contract (FLAG_ENABLED && SCHEMA_CAPABILITY_READY, fail-closed) and
    // returns the SAME `TripViewLike` shape from either, so `projectTrip`
    // below is the one and only place a trip becomes a MapObject and the two
    // branches cannot drift. `tripLayer.report.path` says which one ran.
    //
    // `trips === null` means the layer was not READ — a scope failure, a
    // canonical failure, or a projection that answered an error. It is left
    // out of `sources`, exactly as before, so an unread layer is never served
    // as an empty one.
    const tripLayer: { report: TripLayerReport | null } = { report: null };
    if (wantKind("trip_stop")) {
      tasks.push(
        (async () => {
          const layer = await readTripStopLayer(sc, user.id).catch(() => null);
          if (!layer) return;
          tripLayer.report = layer.report;
          if (layer.trips === null) return;
          for (const t of layer.trips) collected.push(projectTrip(t));
          sources.push("trips");
        })(),
      );
    }

    // Canonical places (lib/mapProjectPlace). A public venue has no
    // privacy-complete reader to route through — `places` holds no user column
    // — so the viewport read IS the source; §24, §31 and enrichment all happen
    // in the shared pipeline below, exactly as for every other kind. A read
    // failure leaves the layer out of `sources` (not an empty layer), and a
    // capped read is REPORTED via `places.truncated` rather than served as the
    // whole viewport.
    const placesReport: { report: { rows: number; projected: number; truncated: boolean } | null } = {
      report: null,
    };
    if (wantKind("place")) {
      tasks.push(
        (async () => {
          const read = await loadViewportPlaceRows(sc, bbox).catch(() => null);
          if (read === null) return;
          let projected = 0;
          for (const row of await (await suggestions()).places(read.rows)) {
            const obj = projectPlace(row);
            if (obj) projected += 1;
            collected.push(obj);
          }
          placesReport.report = { rows: read.rows.length, projected, truncated: read.truncated };
          if (await whole()) sources.push("places");
        })(),
      );
    }

    // §10 Crowd Flow. The producer and the consumer both already existed and
    // nothing could ask for them: `deriveCrowdFlow` and `produceZoneTransitions`
    // had no caller in src/routes at all, so a fully-gated, fully-tested map
    // surface could never reach a client. This is that surface, and it is HERE
    // rather than at an endpoint of its own on purpose — a bespoke
    // /api/map/crowd-flow would skip §31 ranking, the §24 protection gate,
    // viewport aggregation and privacy-class stamping, which is precisely the
    // regression src/test/gatewayBypassGuard.test.ts exists to catch.
    //
    // (Held in a box rather than a bare `let` because the report is filled in
    // by the task closure below, which control-flow analysis cannot see.)
    const crowdFlow: { report: CrowdFlowReport | null } = { report: null };
    if (wantKind("crowd_flow")) {
      tasks.push(
        (async () => {
          const report: CrowdFlowReport = {
            refusal: null,
            familyRefusals: {},
            zoneModel: { zones: 0, ambiguousNames: 0, indexedPlaces: 0, placeIndexFailed: false },
            transitions: 0,
            published: 0,
            withheld: 0,
            withheldForProtection: 0,
            inferredCause: { events: 0, eventsReadFailed: false, hypotheses: 0, attached: 0 },
          };
          crowdFlow.report = report;

          // The flag is checked HERE as well as inside readCrowdFlowSignals so
          // that a disabled layer costs nothing: no zone read, no place read,
          // and no cohort assembled for an outcome that cannot be published.
          // A LITERAL, not CROWD_FLOW_FLAG: check:flag-polarity resolves flag
          // arguments statically, and a constant defeats it — it then cannot
          // tell whether this flag is a privacy stop, which is exactly the
          // question worth answering for this layer. CROWD_FLOW_FLAG is still
          // imported and pinned by CROWD_FLOW_FLAG_PIN below, so the literal
          // and the constant cannot drift apart silently.
          if (!(await isFlagEnabled(sc, "map_crowd_flow_enabled"))) {
            report.refusal = "flag_off";
            return;
          }

          const allZones = await loadFlowZones(sc, nowMs).catch(() => null);
          if (allZones === null) {
            // Unreadable geography is NOT absent geography — see loadFlowZones.
            report.refusal = "zone_read_failed";
            return;
          }
          const near = expandBbox(bbox);
          const zones = allZones.filter((z) => bboxContains(near, z.centroid.lat, z.centroid.lng));
          if (zones.length === 0) {
            // Without a zone model the producer refuses rather than falling
            // back to a coordinate, which is the behaviour we want; say so
            // rather than reporting an empty layer.
            report.refusal = "no_zone_model";
            return;
          }

          const placeRows = await loadViewportPlaces(sc, bbox).catch(() => null);
          const model = buildFlowZoneModel(zones, indexPlaceZones(placeRows, zones));
          report.zoneModel = {
            zones: model.centroids.size,
            ambiguousNames: model.ambiguousNames,
            indexedPlaces: model.indexedPlaces,
            // A failed place read costs the next-stop family its ORIGINS, which
            // silently shrinks the layer. "0 places indexed because the read
            // failed" and "0 places indexed because there are none here" are
            // different facts and are reported as different facts.
            placeIndexFailed: placeRows === null,
          };

          // §10 "inferred cause". The hypotheses are proposed from the events
          // adjacent to the flow zones in space and time — the `event_context`
          // family, which lib/crowdFlowProducer admits ONLY through this door
          // (a MovementSignal carrying it is rejected at intake). A hypothesis
          // can explain a flow the observed families published; it cannot
          // create one, strengthen one, or set a flow state — `dispersing` and
          // `unusual` stay explicitly-flagged facts (the recorded ruling in
          // lib/crowdFlowProducer.ts), and nothing here proposes them.
          const events = await loadEventsOnce();
          const causes = deriveEventCauseHypotheses(events ?? [], zones, { now: nowMs, locale: requestLocale(req) });
          report.inferredCause.events = causes.considered;
          report.inferredCause.eventsReadFailed = events === null;
          report.inferredCause.hypotheses = causes.hypotheses.length;

          // read → derive → attach cause. Every gate below is the producer's
          // and lib/mapAggregation's; this route supplies the zone model, the
          // clock and the cause hypotheses, and decides nothing about who may
          // be counted.
          const produced = await produceZoneTransitions(sc, {
            now: nowMs,
            zoneCentroids: model.centroids,
            resolveZoneId: model.resolveZoneId,
            resolveZoneForPoint: model.resolveZoneForPoint,
            causeHypotheses: causes.hypotheses,
          }).catch(() => null);
          if (!produced) {
            report.refusal = "produce_failed";
            return;
          }
          report.refusal = produced.refusal;
          report.familyRefusals = { ...produced.familyRefusals };
          report.transitions = produced.transitions.length;

          const flow = deriveCrowdFlow(produced.transitions, { now: nowMs });
          report.published = flow.flows.length;
          report.withheld = flow.rejected.length;
          for (const f of await nameFlowEndpoints(sc, bbox, zones, flow.flows)) { // census-media MD162 (D-26d): endpoints named AFTER every flow gate
            if ((f.payload as { inferred?: unknown } | undefined)?.inferred != null) {
              report.inferredCause.attached += 1;
            }
            collected.push(f);
          }

          // A refusal means we never looked, so the layer must not appear in
          // `sources` claiming an empty answer it did not obtain.
          if (produced.refusal === null) sources.push("crowd_flow");
        })(),
      );
    }

    await Promise.all(tasks);

    // §19 order: shape → drop the unservable → rank → (aggregate) → page.
    const governance = await filterMapPlaceGovernance(sc, servableOnly(collected));
    let objects = governance.objects;

    // §9 / Table 7 event-adjacency source. Captured from the servable set BEFORE
    // filterKinds so an "Active event nearby" line still appears on a place when
    // the client has toggled the Events layer OFF — the event still explains the
    // place's busyness even when its own marker is not drawn. These are the same
    // event objects this request already loaded and shaped; nothing new is read.
    const activeEvents = objects.filter((o) => o.kind === "event");

    objects = filterKinds(objects, kinds);

    // Attach already-computed live claims. Bounded and REPORTED — a capped
    // enrichment must never read as "no live intelligence here".
    const enrichment = await enrichWithLiveClaims(
      objects,
      async (subjectId) => {
        // NO CAST. The previous `as unknown as LiveClaimLike[]` here is what let
        // the two shapes drift: the envelope's `sourceCountBucket` is nullable
        // (withheld for sponsored / official / imported — §37), LiveClaimLike
        // re-declared it as always-present, and the double cast told the compiler
        // to stop caring. A sponsored claim then rendered as "A few recent
        // traveler reports". Structural assignability is the check now; if the
        // envelope ever diverges again this line, and the pin in lib/mapProjection,
        // both go red.
        const claims = await readLiveClaims(sc, subjectId);
        return claims.map(toLiveClaimEnvelope);
      },
      {
        now: nowMs,
        // §9 contextual evidence. Only event-adjacency is sourced here: it is
        // derivable, for free, from the events already in hand. Qualified-media
        // is DELIBERATELY not sourced — the media→observation evidence table is
        // write-only (authenticated holds no read grant, no read path selects
        // from it, and routes/mapObservations records that a read path may not
        // be added without a moderation ruling). `applyLiveClaims` accepts and
        // renders qualified-media the moment a lawful source is ruled in; until
        // then this route leaves it absent rather than opening that read path.
        evidence: (obj) => {
          const count = countAdjacentActiveEvents(obj, activeEvents, nowMs);
          return count > 0 ? { eventNearby: { count } } : null;
        },
        // Sensing §7 (SX-02 / SX-07). Off ⇒ applyLiveClaims is unchanged.
        experienceState: experienceStateOn,
      },
    );
    objects = enrichment.objects;

    // §24 — the last gate before anything is counted or serialized. It runs
    // AFTER enrichment (which could otherwise re-attach live signals to an
    // object that is about to be coarsened) and BEFORE aggregation (so a
    // protected object never contributes to a cell's cohort). Everything
    // downstream only coarsens or reorders, so nothing can re-sharpen this.
    const zones = await loadProtectedZones(sc);
    if (zones === null) {
      // See loadProtectedZones: an unreadable policy is NOT an absent policy,
      // and `enabled: false` (not an empty `true`) is what keeps the map drawn.
      res.json({
        enabled: false,
        refusal: "protection_unreadable",
        objects: [],
        viewport: { bbox, zoom },
        total: 0,
        nextCursor: null,
        sources: [],
        aggregation: null,
        protection: null,
        liveEnrichment: null,
        crowdFlow: null,
        producers: null,
        places: null, discoveryCandidates: null,
        trips: null,
        worldIntelligence: null,
        display: null,
        generatedAt,
      });
      return;
    }
    // §24, one step ahead of the gate, for the kinds coarsening cannot help:
    // inside a protected zone a flow is WITHHELD rather than coarsened, because
    // a coarsened flow would keep — in `payload.observed` — exactly the cohort
    // size and observation time that coarsening exists to strip. See
    // lib/mapProjection.withholdCoarsenableAggregates; the policy itself is
    // protectedLocations.COARSEN_UNSAFE_KINDS, which the gate escalates on too.
    // This only ever removes objects, and `applyProtection` below is still the
    // gate — the pre-filter is here so the crowd-flow producer can report its
    // own withheld count.
    const flowGate = withholdCoarsenableAggregates(objects, zones);
    objects = flowGate.objects;
    if (crowdFlow.report) {
      // crowd_flow ONLY — the helper covers every COARSEN_UNSAFE kind, and this
      // producer's counter must report its own removals, not someone else's.
      const flowsWithheld = flowGate.withheldByKind.crowd_flow ?? 0;
      crowdFlow.report.withheldForProtection = flowsWithheld;
      crowdFlow.report.published = Math.max(0, crowdFlow.report.published - flowsWithheld);
    }

    const protection = applyProtection(objects, zones);
    objects = protection.objects;
    // The per-reason counts are SERVER TELEMETRY, never the response: with one
    // circle member, `suppressed: 1` told the viewer their friend was inside a
    // protected zone (lib/mapProtectionTelemetry.ts).
    recordProtectionPass(req.log, "map_projection", protection.report);

    // §31 viewport aggregation. At wide zoom many objects collapse into
    // activity zones; below the k-anonymity floor a cell is SUPPRESSED rather
    // than drawn as a small zone that would reveal a lone person's position.
    // Every collapse and suppression is reported — a silently shrunk result is
    // indistinguishable from an empty city.
    const aggregation = aggregateForViewport(objects, { bbox, zoom });
    let finalObjects = aggregation.objects;

    // ── §36 Phase 7 World Intelligence ──────────────────────────────────────
    //
    // IT RUNS HERE, AFTER AGGREGATION, AND THAT POSITION IS THE DESIGN.
    // World Pulse summarizes the §31 aggregation's OWN OUTPUT — the
    // `activity_zone` objects `summarizeCell` just emitted, each of which
    // already cleared the cohort floor — and the city model's `topZones` reads
    // the same objects. Producing them earlier would mean summarizing raw
    // contributors, which is the one thing §36 Phase 7's brief forbids ("built
    // from ALREADY-AGGREGATED sources ... never from individual presence").
    //
    // Running after aggregation does NOT mean running after §24. Everything
    // Phase 7 produces goes through the same two gates every other kind went
    // through, in the same order, against the same `zones` list:
    // withhold-rather-than-coarsen for the aggregate kinds, then
    // `applyProtection`. It is then ranked with everything else, so a Phase 7
    // object cannot outrank a safety notice.
    //
    // The four kinds are also NEVER_AGGREGATED_KINDS, so re-running the
    // aggregation over them would be a no-op — they are appended rather than
    // re-binned, which keeps `aggregation`'s own counts describing exactly the
    // objects it was given.
    const worldIntelligence: { report: WorldIntelligenceReport | null } = { report: null };
    const wantsWorldIntelligence = WORLD_INTELLIGENCE_KINDS.some((k) => wantKind(k));
    if (wantsWorldIntelligence) {
      const report: WorldIntelligenceReport = {
        refusal: null,
        cityModelGeography: null,
        worldPulse: null,
        travelerFlow: null,
        cityModels: null,
        personalCities: null,
        withheldForProtection: 0,
        worldMoments: null,
      };
      worldIntelligence.report = report;

      // The flag is checked HERE as well as inside each producer so a disabled
      // capability costs ONE read rather than five: no city-zone read, no plan
      // read, no city-model read, no stamp read — the `isFlagEnabled` read
      // itself still happens, and is the whole cost of an off layer.
      // A LITERAL, not the constant, so check:flag-polarity can resolve
      // it — WORLD_INTELLIGENCE_FLAG_PIN below stops the two drifting apart.
      if (!(await isFlagEnabled(sc, "map_world_intelligence_enabled"))) {
        report.refusal = "flag_off";
      } else if (!bandCarriesWorldIntelligence(aggregation.band)) {
        // §17: none of these kinds exists below the city band. Say so rather
        // than reporting an empty layer that looks like a broken one.
        report.refusal = "band_not_eligible";
      } else {
        const cityParse = await loadCityZones(sc, nowMs).catch(() => null);
        if (cityParse === null) {
          // Unreadable geography is NOT absent geography — see loadCityZones.
          report.refusal = "read_failed";
        } else {
          report.cityModelGeography = {
            cities: cityParse.cities.length,
            ambiguousKeys: cityParse.ambiguousKeys,
            unusable: cityParse.unusable,
          };
          // The city model is grown by one viewport on each side, exactly as
          // §10's flow zones are, so a city→city edge whose MIDPOINT is on
          // screen still has both endpoints in the model.
          const near = expandBbox(bbox);
          const viewportCities = cityParse.cities.filter((c) =>
            bboxContains(near, c.centroid.lat, c.centroid.lng),
          );

          const produced: MapObject[] = [];

          if (wantKind("world_pulse")) {
            // PURE, and its only input is the aggregation output above.
            const pulse = deriveWorldPulse(aggregation.objects, { bbox, zoom });
            report.worldPulse = pulse.report;
            for (const p of pulse.pulses) produced.push(p);
            sources.push("world_pulse");
          }

          if (wantKind("traveler_flow")) {
            const flow = await readTravelerFlowEdges(sc, {
              now: nowMs,
              // The city model, injected. The producer REFUSES rather than
              // approximating an endpoint to a coordinate without it.
              resolveCityForPoint: (pt) => {
                for (const c of viewportCities) {
                  try {
                    if (c.contains(pt.lat, pt.lng)) return c.id;
                  } catch { /* an unusable shape covers nothing */ }
                }
                return null;
              },
              cityCentroids: new Map(viewportCities.map((c) => [c.id, c.centroid])),
              cityLabels: new Map(viewportCities.map((c) => [c.id, c.label])),
            }).catch(() => null);
            if (!flow) {
              report.travelerFlow = {
                refusal: "read_failed", published: 0, publishableButUnusable: 0,
              };
            } else {
              report.travelerFlow = flow.report;
              for (const e of flow.edges) produced.push(e);
              // A refusal means we never looked, so the layer must not appear
              // in `sources` claiming an empty answer it did not obtain.
              if (flow.report.refusal === null) sources.push("traveler_flow");
            }
          }

          if (wantKind("city_model")) {
            const read = await readCityModels(sc, {
              bbox,
              cities: viewportCities,
              // This request's own already-k-gated activity zones. Their
              // cohorts are re-published as BUCKETS by the producer, never as
              // the counts these objects carry.
              activityZones: aggregation.objects.filter((o) => o.kind === "activity_zone"),
            }).catch(() => null);
            if (!read) {
              // A THROWN read is "we could not look", and a zero-count report
              // with no refusal would render as "there is nothing here" — the
              // one confusion this whole report exists to prevent. The refusal
              // is set exactly as the traveler-flow arm above sets its own.
              if (report.refusal === null) report.refusal = "read_failed";
              report.cityModels = {
                cities: viewportCities.length, capped: false, modelsRead: 0,
                published: 0, slicesWithheld: 0, slicesPublished: 0,
              };
            } else if (!read.ok) {
              if (report.refusal === null) report.refusal = read.reason;
            } else {
              report.cityModels = read.report;
              for (const m of read.models) produced.push(m);
              sources.push("city_models");
            }
          }

          if (wantKind("personal_city")) {
            // `user.id` is the SESSION identity — the personal city read takes
            // it as the owner and returns that owner's own history, so it must
            // never come from a query parameter (the 2182 lesson).
            const read = await readPersonalCityPins(sc, user.id, {
              bbox,
              cities: viewportCities,
            }).catch(() => null);
            if (!read) {
              // Thrown. Same rule as every other arm: "we could not look" must
              // never be served as "nothing here".
              if (report.refusal === null) report.refusal = "read_failed";
            } else if (!read.ok) {
              // The producer's OWN refusal — read_failed, no_viewer,
              // no_city_model — carried through rather than swallowed. Before
              // this, `personalCities: null` was the only trace, and it is also
              // what "the layer was not requested" looks like.
              if (report.refusal === null) report.refusal = read.reason;
            } else {
              report.personalCities = read.report;
              for (const p of read.pins) produced.push(p);
              sources.push("personal_cities");
            }
          }

          // The SAME §24 gate, in the SAME order, against the SAME zone list.
          const servableProduced = servableOnly(produced);
          const wiGate = withholdCoarsenableAggregates(servableProduced, zones);
          const wiProtection = applyProtection(wiGate.objects, zones);
          // servableOnly again AFTER protection: coarsening can drop an object
          // to a rung that must not be serialized (a `policy_defined` row may
          // ask for COARSEN with a floor of `none`), and that decision is made
          // downstream of the gate.
          //
          // IT IS A BACKSTOP, NOT THE ONLY GUARD, AND THAT IS DELIBERATE.
          // `applyProtection` already re-checks `isServable` on its own coarsen
          // path, so removing EITHER of the two leaves the wire correct and
          // removing BOTH publishes a `privacyClass: 'none'` object. Neither is
          // therefore individually mutation-provable, and neither is dead: the
          // test "an object coarsened onto the `none` rung never reaches the
          // wire" pins the composite invariant the pair exists to hold, and it
          // goes red the moment both are gone. Do not delete one because a
          // coverage tool called it redundant.
          const wiSurvived = servableOnly(wiProtection.objects);
          // A COUNT of what §24 removed — withheld plus suppressed plus dropped
          // for an unusable coarsened rung, as one number. Which zone removed
          // which object is exactly what `ProtectionReport` refuses to say.
          report.withheldForProtection = servableProduced.length - wiSurvived.length;

          // ── EVERY `published` COUNT IS RECONCILED AGAINST THE WIRE ─────────
          // Each producer counted what IT published, before §24 ran. Left
          // alone, a Phase 7 report says `published: 1` next to an empty
          // objects array — the same defect as #393's "kept count included
          // suppressed objects", and the crowd-flow arm above already subtracts
          // its own removals (see `crowdFlow.report.published`). This closes
          // the inconsistency for all four Phase 7 producers at once, keyed by
          // kind so no producer's counter can absorb another's removal.
          //
          // `produced`, NOT `servableProduced`, is the baseline: an object the
          // pre-gate `servableOnly` dropped never reached the wire either, and
          // a count that survived it would be just as wrong.
          const countOfKind = (objs: readonly MapObject[], kind: string): number =>
            objs.reduce((n, o) => n + (o.kind === kind ? 1 : 0), 0);
          for (const [kind, layer] of [
            ["world_pulse", report.worldPulse],
            ["traveler_flow", report.travelerFlow],
            ["city_model", report.cityModels],
            ["personal_city", report.personalCities],
          ] as const) {
            if (!layer) continue;
            const removed = countOfKind(produced, kind) - countOfKind(wiSurvived, kind);
            if (removed > 0) layer.published = Math.max(0, layer.published - removed);
          }

          // ── Sensing §7 world moments (SX-03) ────────────────────────────
          // AFTER §24, over the SURVIVING pulses, with a context of objects
          // that have themselves survived §24 (the aggregation output and the
          // Phase 7 edges). A moment therefore only ever re-describes what is
          // already on the wire; it cannot resurrect a withheld cell or read
          // an object the gate removed. Off ⇒ pulses are untouched and the
          // report stays null.
          let wiFinal: MapObject[] = wiSurvived;
          if (worldMomentsOn) {
            const pulses = wiSurvived.filter((o) => o.kind === "world_pulse");
            const context = [
              ...finalObjects,
              ...wiSurvived.filter((o) => o.kind === "traveler_flow"),
            ];
            const moments = attachWorldMoments(pulses, context, { zoom });
            report.worldMoments = moments.report;
            const promoted = new Map(moments.pulses.map((p) => [p.id, p as MapObject]));
            wiFinal = wiSurvived.map((o) =>
              o.kind === "world_pulse" ? (promoted.get(o.id) ?? o) : o,
            );
          }

          finalObjects = [...finalObjects, ...wiFinal];
        }
      }
    }

    const ranked = rankObjects(finalObjects, { lat, lng });

    // ── Sensing §7 display resolver (SX-08 / SX-09) ─────────────────────────
    // Between ranking and paging, so it sees `distanceKm` and the §31 order,
    // and so what it drops is never paged back in. Off ⇒ the ranked list is
    // paged exactly as before and `display` is null.
    let servable: MapObject[] = ranked;
    let display: DisplayReport | null = null;
    if (displayResolverOn) {
      const resolved = resolveDisplay(ranked, {
        band: aggregation.band,
        mode: displayMode,
        intent: displayIntent,
        limit,
      });
      servable = resolved.objects;
      display = resolved.report;
    }

    const { page, nextCursor } = paginate(servable, cursor, limit);

    // ── Map §20 candidate relevance — census-discovery A25 / decision D10 ────
    //
    // §20 gives Discovery ownership of "Candidate relevance" and says the Map
    // CONSUMES the owner's projection instead of re-deriving place data.
    // Discovery's half — lib/discoveryCandidate.readDiscoveryCandidatesForViewer
    // — was built and had no caller anywhere but its own test, which is why the
    // census graded A25 "a reader nobody reads" and filed the call site here.
    // This is that call, and it is IN THIS FILE on purpose: D10 names the
    // gateway, and a reader consumed only through a Map helper would leave the
    // gateway's own source still not naming it.
    //
    // WHY IT RUNS HERE, LAST. The reader produces no objects; it ANNOTATES
    // place objects that have already been through servable → enrich → §24 →
    // aggregation → §31 ranking → display → paging. Running it over the page
    // means it can neither resurrect an object a gate removed nor add one, and
    // it ranks only what the viewer is actually being shown. Which objects may
    // be asked about — `place` kind, still at PLACE_PRIVACY_CLASS, still
    // carrying the Discovery served id — is lib/mapDiscoveryCandidates's rule;
    // a §24-COARSENED place is excluded there, because hanging a projection
    // carrying truthClass + confidence + freshness off it would restate inside
    // `payload` exactly the fields coarsenForZone just deleted at the top.
    //
    // THE GATE IS DISCOVERY'S OWN, NOT A SECOND ONE. This projection is
    // Discovery's to publish, and `discovery_candidate_projection_enabled`
    // (migration 2361, seeded FALSE, fail-closed through isFlagEnabled) is the
    // switch that says whether it may be served at all. Minting a Map-side flag
    // for the same behaviour would let this gateway serve a projection while
    // its owner's gate was shut — routing around the gate rather than
    // respecting it. So the Map adds no switch of its own: this layer is dark
    // until Discovery's row is flipped, and dark twice over while
    // `map_projection_enabled` is off.
    //
    // NEVER FATAL, AND NEVER SILENT. A throwing reader is caught and reported
    // as `read_threw` with `coverage: "nothing"`, and the page is served
    // unchanged — an empty candidate set caused by a failure must not be
    // byte-identical to one the reader produced on purpose (`11` §9, via
    // lib/discoveryRefusal, whose `coverage` vocabulary this report reuses).
    let discoveryCandidates: DiscoveryCandidateReport | null = null;
    let served: MapObject[] = page;
    if (wantKind("place")) {
      const selection = selectDiscoveryCandidateRows(page);
      let candidateFlagOn = false;
      try {
        // LITERAL, like every other flag read in this handler, so
        // check:flag-polarity can resolve which flag is read and confirm it is
        // a capability rather than a stop. DISCOVERY_CANDIDATE_FLAG_PIN at the
        // foot of this file makes a rename in Discovery's module a TYPE ERROR
        // here rather than a silently-diverging second spelling.
        candidateFlagOn = await isFlagEnabled(sc, "discovery_candidate_projection_enabled");
      } catch {
        candidateFlagOn = false;
      }
      if (!candidateFlagOn) {
        discoveryCandidates = refusedDiscoveryCandidates("flag_off", selection);
      } else if (selection.rows.length === 0) {
        // Nothing eligible is not a refusal: the layer looked and there was
        // nothing to ask about, so `refusal` and `coverage` are both null and
        // the counts (`servedPlaces` vs `eligible: 0`) say why.
        discoveryCandidates = foldDiscoveryCandidates(page, selection, {
          candidates: [], rankedBy: "none", suppressedWrites: 0,
        }).report;
      } else {
        // `served: false` inside the reader hands the ranker a client that
        // cannot write: a Map read must never leave a rank_events impression
        // for a Discovery page the user never saw. The count comes back in the
        // report as the proof of it.
        let outcome = null;
        try {
          outcome = await readDiscoveryCandidatesForViewer(
            sc,
            selection.rows,
            user.id,
            selection.city, { locale: requestLocale(req) },
          );
        } catch {
          outcome = null;
        }
        const folded = foldDiscoveryCandidates(page, selection, outcome);
        served = folded.objects;
        discoveryCandidates = folded.report;
      }
    }

    const finalGovernance = await filterMapPlaceGovernance(sc, served);
    served = finalGovernance.objects;
    // WHICH BRANCH RAN, as a header as well as a body field: an operator
    // watching the edge must be able to see the trip layer flip from the
    // canonical `trips` read to the §19.4 projection without parsing a body.
    // "absent" = the layer was not requested; "unread" = it was requested and
    // could not be read (and is therefore absent from `sources` too).
    res.setHeader(
      "X-Map-Trip-Source",
      tripLayer.report === null
        ? "absent"
        : tripLayer.report.refusal !== null
          ? `${tripLayer.report.path}:unread`
          : tripLayer.report.path,
    );

    res.json({
      enabled: true,
      objects: mapObjectsForReader(requestLocale(req), served),
      placeGovernance: { readable: governance.readable && finalGovernance.readable }, ...(chosen && !(await whole()) ? { suggestionChoices: { readable: false } } : {}),
      viewport: { bbox, zoom, center: { lat, lng }, radiusKm },
      total: servable.length,
      nextCursor,
      sources,
      aggregation: {
        band: aggregation.band,
        cellSizeDegrees: aggregation.cellSizeDegrees,
        aggregated: aggregation.aggregated,
        individual: aggregation.individual,
        dropped: aggregation.dropped,
        suppressedForKAnonymity: aggregation.suppressedForKAnonymity,
        zones: aggregation.zones,
      },
      liveEnrichment: {
        considered: enrichment.considered,
        enriched: enrichment.enriched,
        skipped: enrichment.skipped,
      },
      // Null when the layer was not requested. Otherwise counts + refusals, so
      // "no flows" is never ambiguous between "the gates said no" and "nothing
      // asked". See CrowdFlowReport.
      crowdFlow: crowdFlow.report,
      // Per-producer refusals + pre-gate counts for the four M5 kinds. See
      // ProducerReports: null per entry when that kind was not requested.
      producers,
      // Null when the layer was not requested or could not be read (then it is
      // also absent from `sources`). Otherwise the row count and whether the
      // bounded read was a SAMPLE of the viewport — see lib/mapProjectPlace.
      places: placesReport.report,
      // Map §20 candidate relevance, from Discovery's own reader. Null when the
      // `place` kind was not requested. Otherwise counts + a named refusal +
      // lib/discoveryRefusal's `coverage`, so a page carrying no `candidate` is
      // never ambiguous between "Discovery's gate is shut", "the read failed"
      // and "the reader ran and had nothing to add". See lib/mapDiscoveryCandidates.
      discoveryCandidates,
      // Null when the trip_stop layer was not requested. Otherwise WHICH
      // BRANCH RAN (`path`), the capability verdict that chose it, the named
      // refusal when the layer could not be read, and the fold counters — so
      // an empty trip layer is never ambiguous between "no trips", "the
      // projection is not ready", "the projection is broken" and "nothing
      // asked". See TripLayerReport.
      trips: tripLayer.report,
      // Null when no Phase 7 kind was requested. Otherwise counts + refusals,
      // so "no world intelligence" is never ambiguous between "the gates said
      // no", "the flag is off" and "nothing asked". See WorldIntelligenceReport.
      worldIntelligence: worldIntelligence.report,
      // Null when `map_display_resolver_enabled` is off. Otherwise the budget
      // that was applied and what it dropped, by kind — a thinned viewport is
      // never indistinguishable from an empty one. See DisplayReport.
      display,
      generatedAt,
    });
  }),
);

export default router;

/**
 * Compile-time pin for the flag literal read at the Map §20 candidate-relevance
 * call site, exactly as CROWD_FLOW_FLAG_PIN and WORLD_INTELLIGENCE_FLAG_PIN pin
 * theirs: the literal exists so check:flag-polarity can resolve the read, and
 * renaming the constant becomes a TYPE ERROR rather than a silently-diverging
 * second spelling of a flag Discovery owns.
 *
 * IT LIVES DOWN HERE, below `export default router`, and that is not style.
 * This file is cited from docs/ with ANCHORED citations (`path:line#symbol`)
 * that check:doc-citations re-reads at the cited line; the last of them sits at
 * the display-resolver call inside the handler. A declaration inserted above it
 * would move every anchor below the insertion point and break citations this
 * lane may not edit. So the whole layer was added line-neutrally above that
 * line and everything new is declared after it.
 */
const DISCOVERY_CANDIDATE_FLAG_PIN: "discovery_candidate_projection_enabled" =
  DISCOVERY_CANDIDATE_PROJECTION_FLAG;
void DISCOVERY_CANDIDATE_FLAG_PIN;

// ── census-media MD162, lead ruling D-26d: naming a published flow's ends ────
// Declared below `export default router` for the reason given above: nothing
// inserted here moves an anchored citation in the handler.
import { gemCeilingAtPlace, loadGemPlaceContext } from "../lib/mediaLocationVisibility.js";

/**
 * Attach `payload.endpoints` to flows deriveCrowdFlow has ALREADY published, so
 * the k floor and MIN_SIGNAL_FAMILIES have already been met, inside a task that
 * only runs with `map_crowd_flow_enabled` on. D-26d: "only public places that
 * the place-disclosure choke point already discloses". A place is named only if
 * ALL of these hold, in this order:
 *   1. projectPlace serves it — the Map place layer's own choke point (active,
 *      unmerged, a coordinate, servable);
 *   2. the §24 gate ALLOWS it outright — coarsened is not allowed, because an id
 *      is exact whatever the geometry says;
 *   3. no restrictive Hidden Gem constrains it (gemCeilingAtPlace, by where
 *      the place is) — the rule Media's disclosure choke point applies;
 *   4. its zone holds at least MIN_FLOW_ENDPOINT_PLACES such places, so a list
 *      can never single out the place a cohort stood at (attachFlowEndpoints).
 * A failed place, protected-zone or gem read names NO place for any endpoint
 * (placesStatus "unread") — an unread constraint is never an absent one. Zone
 * names are curated `geo_zones` geography and are always attached.
 */
async function nameFlowEndpoints(
  sc: any,
  bbox: BBox,
  zones: readonly FlowZone[],
  flows: readonly MapObject[],
): Promise<MapObject[]> {
  if (flows.length === 0) return [];
  const [read, protectedZones] = await Promise.all([
    loadViewportPlaceRows(sc, bbox).catch(() => null),
    loadProtectedZones(sc).catch(() => null),
  ]);
  if (read === null || protectedZones === null) return attachFlowEndpoints(flows, zones, null, null);

  const currentPlaces = await readCanonicalPlaceVisibility(sc, read.rows.map(row => String(row.id)));
  if (!currentPlaces.ok) return attachFlowEndpoints(flows, zones, null, null);
  const disclosed = read.rows.filter((row) => {
    if (!currentPlaces.visibleIds.has(String(row.id))) return false;
    const obj = projectPlace(row);
    return obj !== null && classifyAgainstProtected(obj, protectedZones).action === "allow";
  });

  let gems: Awaited<ReturnType<typeof loadGemPlaceContext>>;
  try {
    gems = await loadGemPlaceContext(sc, disclosed.map((r) => (
      { placeId: String(r.id), lat: Number(r.latitude), lng: Number(r.longitude) }
    )));
  } catch {
    return attachFlowEndpoints(flows, zones, null, null);
  }
  const withheld = new Set<string>();
  for (const r of disclosed) {
    if (gemCeilingAtPlace(gems, { placeId: r.id, lat: Number(r.latitude), lng: Number(r.longitude) }) !== null) {
      withheld.add(r.id);
    }
  }
  return attachFlowEndpoints(flows, zones, indexPlaceZones(disclosed, zones), withheld, {
    viewport: bbox,
    truncated: read.truncated,
  });
}

import { retainedAccessOf } from "../lib/tripRetainedRecordGuard.js";
import {watchSlate,discoveryPage,type WatchScope} from "../services/roam/WatchPage.js";
import { orderLiveForYou } from "../services/roam/LiveForYou.js";
/**
 * mediaFeed — Watch mode (fullscreen vertical media) feed routes.
 *
 *   GET  /api/media/feed           — paginated feed (for_you | following)
 *   GET  /api/media/:id            — single item hydration
 *   POST /api/media/:id/view       — impression / view tracking
 *
 * All routes require auth. Feed routes are gated by feature flags:
 *   MEDIA_RANKING_ENABLED       — gates view tracking
 *   MEDIA_FOR_YOU_ENABLED       — gates for_you feed
 *   MEDIA_FOLLOWING_ENABLED     — gates following feed
 *
 * Eligibility (mediaEligibility.ts) runs before scoring. Scoring uses
 * portavaRank with CandidateKind 'post'. Creator caps via
 * MediaFeedRankingService (which handles creator caps internally). Pagination via opaque stable cursors
 * (mediaCursor.ts).
 */
import { createHash,randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod"; import { isExcluded, readBlockExclusions, readMuteExclusions, readPairExclusion } from "../lib/exclusionSet.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireUser, sendError, isLiveTripMember } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js"; import { removeFromOwnCollections } from "../lib/collectionUnfile.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
import {
  filterEligibleMediaCandidates,
  loadViewerTripIds,
  type MediaCandidate,
  type ViewerCtx,
} from "../lib/mediaEligibility.js"; import { isPostPublished } from "../lib/postVisibility.js";
import { filterMediaByCurrentPlace } from "../lib/media/mediaPlaceGovernance.js";
import { resolveGateAge, ageForFailClosedFilter } from "../lib/gateAge.js";
import { excludePrivateAuthorPosts } from "../lib/privacyFilter.js";
import {
  hydrateMediaFeedItem,
  hydrateMediaGridItem,
  stripPrivateEventFields,
  stripPrivateTripFields,
  hydrateGemFeedItem,
  type MediaFeedItem,
  type MediaFeedLinkedEntity,
  type MediaFeedLocation,
  type MediaGridItem,
} from "../lib/mediaFeedItem.js";
import {
  findNearbyGems,
} from "../services/hiddenGems/HiddenGemDiscoveryService.js";
import {
  reportGem,
} from "../services/hiddenGems/HiddenGemModerationService.js";
import {
  classifyMediaReportReason,
  reportSeverityFor,
} from "../lib/reportReasons.js";
import { reportRateLimit } from "../lib/rateLimit.js";
import { hidePostForViewer } from "../lib/postHide.js";
import { nameVisibilitySet } from "../lib/publicIdentity.js"; import { eventsStillOpenTo } from "../compass/CompassEventAccess.js"; import { openTrips } from "../domain/trips/policies/tripView.js";
import {
  loadGemPlaceContext,
  gemCeilingAtPlace,
  resolveMediaPlaceDisclosure, // was resolveMediaLocationWithGemProtection: the place-disclosure resolver runs that same gem step AND the owner mode (census-media §36)
  type GemPlaceContext,
} from "../lib/mediaLocationVisibility.js"; import { postLocationDisclosureExpiresAt, AFTER_LOCATION_DISCLOSURE_TIER } from "../lib/postLocationDisclosureLifetime.js"; // census-media MD79 (lead rulings D-26f/D-26g)
import {
  encodeCursor,
  decodeCursor,
  applyCursorFilter,
} from "../lib/mediaCursor.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { POST_STAMP_TYPES, countPostStampers, countPostStamps, loadGemStampStates, loadPostStampStates } from "../lib/postStamps.js"; import { verifyPostStampAccess } from "./contentStamps.js"; import { stampEntity, unstampEntity } from "../services/stamps/ContentStampService.js";
import { linkOutcomeSignal } from "../compass/CompassOutcomeEngine.js"; import { loadBoostLiftWithheld } from "../compass/CompassFeedBuilder.js"; import { withPostLiftSwitchedOff } from "../lib/chosenVisibility.js"; // lead ruling D-24c: the ONE restriction reader Compass and Media share
import {
  rankMediaFeed, mediaBoostLiftAuthors, // D-24c: no boost lift under a messaging restriction
  loadMediaRankingFlags,
  loadMediaSignals,
  loadCreatorSignals,
  loadBucketMap,
  buildPlaceAffinities,
  storeRankingSnapshots,
  type MediaFeedItem as RankingMediaFeedItem,
  type MediaSessionState, type MediaRankedItem,
} from "../services/ranking/MediaFeedRankingService.js"; import { isWatchStage24RankingEnabled, orderWatchCandidatesByStage24 } from "../services/media/WatchStage24Ranking.js";
import { recordMediaEvent } from "../lib/mediaAnalytics.js";
import { filterCurrentPostAuthors } from "../lib/postAuthorAudience.js"; import { readPostAccess } from "../lib/postReadAccess.js"; import { syncPostPlace } from "../lib/places/postPlace.js"; import { postRowForViewer } from "../lib/postPlaceDisclosure.js"; import { withPlaceWords } from "../lib/postPlaceWordRead.js"; import { placeModeOf } from "../lib/postPlaceWord.js";
import { writeMediaViewReceipt } from "../lib/mediaViewReceipt.js";
import { gemIdentityFilter, gemVisibleTo, mayDiscloseGemIdentity, mayOpenGem, resolveGemCoords, type GemCoordContext } from "../services/hiddenGems/HiddenGemPrivacyGuard.js"; import { inRadiusBox, radiusBox } from "../services/hiddenGems/radiusBox.js"; import { withdrawGem } from "../services/hiddenGems/gemWithdrawal.js"; import { FailedSources, readWhole, readWholeColumn, afterKey, countRowsPerId, exactCount, known } from "../lib/feedReads.js"; import { loadGemPageReads } from "../lib/mediaFeedReads.js"; import { recountPostCounter, recountGemSaves } from "../lib/postCounters.js"; // census-media §47

const router = Router();

// ── Constants ─────────────────────────────────────────────────────────────────

/** Max items fetchable per page. */
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;

/** Minimum watch duration (ms) to count as a qualified view. */
const QUALIFIED_VIEW_MIN_MS = 3_000;
/** Minimum completion fraction to count as a completion view. */
const COMPLETION_VIEW_MIN_MS = 10_000;

/**
 * Grid-mode post columns — strictly lightweight.
 * No captions (content), no reaction counts, no linked event/trip fields.
 * Includes only the fields needed to render a static poster tile.
 * location_lat / location_lng are included for the nearby radius filter;
 * they are never forwarded to the client (hydrateMediaGridItem omits them).
 */
const GRID_POST_COLUMNS =
  "id, author_id, trip_id, post_reference_id, publish_at, deleted_at, tombstoned_at, age_restriction_enabled, age_min, age_max, geo_restriction, location_name, location_city, location_country, location_verified, canonical_place_id, location_lat, location_lng, created_at, category, content, status, post_status, visibility, location_privacy_mode, published_at"; // the OWNER's §34 choice — the grid label honours it (census-media §36); published_at: the MD79 place window (read, never served)

/**
 * Grid-mode post_media columns — includes relay fields so posterUrl and
 * videoUrl can be resolved through the private relay when storage_path is
 * present (relay-bucket assets have no accessible public_url).
 */
const GRID_MEDIA_COLUMNS =
  "id, media_type, public_url, thumbnail_url, thumbnail_storage_path, " +
  "duration_seconds, width, height, sort_order, processing_status, moderation_status, " +
  "storage_path, storage_bucket";

/**
 * Columns projected from posts for the Watch-mode feed.
 *
 * NOTE: posts has no `event_id` column in the live schema — a post can only
 * link to a trip (trip_id). Event linkage for posts does not exist yet (the
 * `event_id` column referenced in earlier versions of this file never
 * existed live and made every /media/feed request 500). Do not add it back
 * without first confirming the column exists via the live schema.
 */
// Include location_privacy_mode for §36 and published_at for the MD79 window.
const FEED_POST_COLUMNS =
  "id, author_id, trip_id, post_reference_id, publish_at, deleted_at, tombstoned_at, age_restriction_enabled, age_min, age_max, geo_restriction, content, original_language, visibility, status, post_status, created_at, category, location_name, location_city, location_country, location_source, location_verified, location_privacy_mode, published_at, location_lat, location_lng, save_count, like_count, comment_count, canonical_place_id, post_buckets";

const POST_MEDIA_COLUMNS =
  "id, media_type, public_url, thumbnail_url, thumbnail_storage_path, duration_seconds, " +
  "width, height, sort_order, processing_status, moderation_status, storage_path, storage_bucket";

const PROFILE_COLUMNS =
  "id, username, full_name, avatar_url, show_profile_picture_publicly, is_private, verified, bio, account_status, is_official";

// ── Media location visibility + Hidden-Gem protection (Media v2 §33 / P1b) ─────

/**
 * Batch context for coarsening a page of media locations. `determined=false`
 * means the restrictive-gem lookup FAILED (threw) and every item must be
 * coarsened defensively (fail-closed), never treated as "no gem here".
 */
interface FeedGemContext extends GemPlaceContext {
  // gems and places are what the decision needs: neither is ever served
  determined: boolean;
}

/**
 * Load the restrictive Hidden Gems that could constrain any row on this page, as
 * one batch, by where the rows and their canonical places are. Fail-closed: a
 * lookup error yields determined=false so callers coarsen every item.
 */
async function loadFeedGemContext(
  sc: SupabaseClient,
  rows: any[],
  log?: { warn?: (o: unknown, m?: string) => void },
): Promise<FeedGemContext> {
  try {
    const near = await loadGemPlaceContext(sc, rows.map((r) => (
      // the city's name is not used: its author writes that
      { placeId: (r as any).canonical_place_id ?? null, lat: (r as any).location_lat ?? null, lng: (r as any).location_lng ?? null }
    )));
    return { ...near, determined: true };
  } catch (err) {
    log?.warn?.({ err }, "mediaFeed: Hidden-Gem location protection lookup failed; coarsening");
    return { gems: [], determined: false };
  }
}

/**
 * Coarsen one media row's location for the viewer, applying the independent §33
 * LocationVisibility tier AND Hidden-Gem protection (stricter of the two). A
 * legacy post with no stored location_visibility keeps its place-level LABEL
 * (name/city/country, never coordinates); the gem cross-check still tightens it.
 * The feed never emits coordinates, so emitCoarseCoords stays false.
 */
function protectedMediaLocation(
  row: any,
  ctx: FeedGemContext,
  viewerUserId: string,
) {
  const placeId = (row as any).canonical_place_id ?? null;
  const lat = (row as any).location_lat ?? null;
  const lng = (row as any).location_lng ?? null;
  const ceiling = ctx.determined
    ? gemCeilingAtPlace(ctx, { placeId, lat, lng })
    : null;
  return resolveMediaPlaceDisclosure( // census-media §36: the Watch feed, grid and single read now fold in the owner's location_privacy_mode, as every World read already did
    {
      name: (row as any).location_name ?? null,
      city: (row as any).location_city ?? null,
      country: (row as any).location_country ?? null,
      lat,
      lng,
    },
    {
      // Legacy posts have no independent tier column → default 'place' (keep the
      // current place-level label). A real media_assets tier flows through here
      // unchanged once the canonical read path is enabled.
      locationVisibility: (row as any).location_visibility ?? "place", locationPrivacyMode: placeModeOf(row), postStatus: (row as any).post_status ?? null, locationDisclosureExpiresAt: postLocationDisclosureExpiresAt(row), afterLocationDisclosureExpiry: AFTER_LOCATION_DISCLOSURE_TIER, // MD79: a released "Publish after I leave" post shows its place 24 h, then the city; the instant is never served (it would date the author's exit)
      isOwner: (row as any).author_id === viewerUserId,
      coarsenSeed: (row as any).id ?? null,
      emitCoarseCoords: false,
      gem: { ceiling, determined: ctx.determined },
    },
  );
}

/** Feed label object (name/city/country) after gem-protected coarsening, or null. */
function protectedFeedLocation(
  row: any,
  ctx: FeedGemContext,
  viewerUserId: string,
): MediaFeedLocation | null {
  const d = protectedMediaLocation(row, ctx, viewerUserId);
  if (d.name == null && d.city == null && d.country == null) return null;
  return { name: d.name, city: d.city, country: d.country };
}

/** Grid label (single string) after gem-protected coarsening, or null. */
function protectedGridLabel(
  row: any,
  ctx: FeedGemContext,
  viewerUserId: string,
): string | null {
  const d = protectedMediaLocation(row, ctx, viewerUserId);
  return d.name ?? d.city ?? d.country ?? null;
}

// ── Linked entity resolution ──────────────────────────────────────────────────

/**
 * Columns fetched from the events table for linked-entity resolution.
 * Sensitive fields (address, coordinates, exact dates, attendees, invite codes)
 * are intentionally NOT included — the strip helpers operate only on these safe
 * columns and produce the MediaFeedLinkedEntity shape.
 */
const EVENT_LINKED_COLUMNS =
  "id, title, visibility, host_id, cover_url, show_header_publicly, state, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max, " +
  "profiles!host_id(username, full_name)";

/**
 * Columns fetched from the trips table for linked-entity resolution.
 */
const TRIP_LINKED_COLUMNS =
  "id, title, visibility, owner_id, cover_url, show_header_publicly, status, end_date, timezone, " +
  "profiles!owner_id(username, full_name)";

/**
 * Batch-resolve linked entities (events and trips) for a page of posts.
 *
 * For each post that has an event_id or trip_id:
 *   1. Fetches the entity row (safe columns only).
 *   2. Asks what its own page asks (eventsStillOpenTo, openTrips): closed there, not named here.
 *   3. If the viewer is not a member, applies the strip helper: the cover only when it is shown publicly.
 *   4. The host's or organizer's name only when that person shows it.
 *
 * Returns a Map<postId, MediaFeedLinkedEntity> (absent key = no linked entity).
 * Non-fatal: any DB error for an individual entity returns null (no entity).
 */
async function resolveLinkedEntities(
  page: Array<{ id: string; event_id?: string | null; trip_id?: string | null }>,
  viewerUserId: string,
  sc: any, failed?: FailedSources, // census-media §47: each unread read below is named here — an unread linked entity is not "no linked entity"
): Promise<Map<string, MediaFeedLinkedEntity>> {
  const result = new Map<string, MediaFeedLinkedEntity>();

  // Collect unique event_ids and trip_ids, mapping them back to post ids.
  const eventIdToPostIds = new Map<string, string[]>();
  const tripIdToPostIds = new Map<string, string[]>();
  for (const post of page) {
    if (post.event_id) {
      const list = eventIdToPostIds.get(post.event_id) ?? [];
      list.push(post.id);
      eventIdToPostIds.set(post.event_id, list);
    }
    if (post.trip_id) {
      const list = tripIdToPostIds.get(post.trip_id) ?? [];
      list.push(post.id);
      tripIdToPostIds.set(post.trip_id, list);
    }
  }

  const eventIds = [...eventIdToPostIds.keys()];
  const tripIds = [...tripIdToPostIds.keys()];

  if (eventIds.length === 0 && tripIds.length === 0) return result;

  // ── Batch fetch events, trips, and viewer membership in parallel ───────────
  const [
    eventRows,
    tripRows,
    viewerEventRsvpIds,
    viewerTripMemberIds,
  ] = await Promise.all([
    // Fetch events
    (async (): Promise<any[]> => {
      if (eventIds.length === 0) return [];
      try {
        const { data, error } = await sc
          .from("events")
          .select(EVENT_LINKED_COLUMNS)
          .in("id", eventIds);
        if (error) failed?.note("events", error); return (data as any[]) ?? [];
      } catch (err) { failed?.note("events", err); return []; }
    })(),
    // Fetch trips
    (async (): Promise<any[]> => {
      if (tripIds.length === 0) return [];
      try {
        const { data, error } = await sc
          .from("trips")
          .select(TRIP_LINKED_COLUMNS)
          .in("id", tripIds);
        if (error) failed?.note("trips", error); return (data as any[]) ?? [];
      } catch (err) { failed?.note("trips", err); return []; }
    })(),
    // Viewer's event RSVPs (going/maybe/interested qualify as membership)
    (async (): Promise<Set<string>> => {
      if (eventIds.length === 0) return new Set();
      try {
        const { data, error } = await sc
          .from("event_rsvps")
          .select("event_id")
          .eq("user_id", viewerUserId)
          .in("event_id", eventIds)
          .in("status", ["going", "maybe", "interested"]);
        const s = new Set<string>(); if (error) failed?.note("event_rsvps", error); // §47: unread membership strips the entity (fail-closed), and is named
        for (const r of (data as any[]) ?? []) s.add(r.event_id as string);
        return s;
      } catch (err) { failed?.note("event_rsvps", err); return new Set(); }
    })(),
    // Viewer's trip memberships — role must be accepted AND status must be
    // 'accepted' (or null for legacy rows that pre-date the status column).
    // This mirrors the accepted-membership logic in circleAccessGuard.ts.
    (async (): Promise<Set<string>> => {
      if (tripIds.length === 0) return new Set();
      try {
        const { data, error } = await sc
          .from("trip_members")
          .select("trip_id, status, permissions")
          .eq("user_id", viewerUserId)
          .in("trip_id", tripIds)
          .in("role", ["owner", "co_host", "member", "viewer"]);
        const s = new Set<string>(); if (error) failed?.note("trip_members", error); // §47: unread membership strips the entity (fail-closed), and is named
        for (const r of (data as any[]) ?? []) {
          // Accept null status (legacy rows) or explicitly 'accepted'.
          // All other statuses (invited, declined, removed, left) are outsiders.
          const status = (r as any).status as string | null | undefined;
          if ((status == null || status === "accepted") && retainedAccessOf(r) !== "retained_record_only") {
            s.add((r as any).trip_id as string);
          }
        }
        return s;
      } catch (err) { failed?.note("trip_members", err); return new Set(); }
    })(),
  ]);

  const [openEvents, openedTrips, named] = await Promise.all([eventsStillOpenTo(sc, eventRows, viewerUserId), openTrips(sc, viewerUserId, tripRows), nameVisibilitySet(sc, [...eventRows.map((e) => e.host_id), ...tripRows.map((t) => t.owner_id)])]); if (!openEvents) failed?.note("events", new Error("who may open the linked events could not be read"));
  for (const ev of openEvents ?? []) {
    const postIds = eventIdToPostIds.get(ev.id as string) ?? [];
    if (postIds.length === 0) continue;

    const hostProfile = Array.isArray(ev.profiles) ? ev.profiles[0] : ev.profiles;
    const entityBase = {
      ...ev,
      host_display_name: ev.host_id === viewerUserId || named.has(ev.host_id) ? hostProfile?.full_name ?? null : null,
      host_username: hostProfile?.username ?? null,
    };

    const isPublic = (ev.visibility as string) !== "private";
    const viewerIsHost = (ev.host_id as string) === viewerUserId;
    const viewerIsMember = viewerIsHost || viewerEventRsvpIds.has(ev.id as string);

    let entity: MediaFeedLinkedEntity;
    if (viewerIsMember) {
      // Expose all safe header fields
      entity = {
        type: "event",
        id: ev.id as string,
        title: ev.title as string,
        isPrivate: !isPublic,
        coverImageUrl: (ev.cover_url as string | null) ?? null,
        ownerDisplayName: (entityBase.host_display_name as string | null) ?? null,
        ownerUsername: (entityBase.host_username as string | null) ?? null,
      };
    } else {
      // Open to the viewer, who is not a member — strip sensitive fields
      entity = { ...stripPrivateEventFields(entityBase, {
        viewerIsHost: false,
        showHeaderPublicly: ev.show_header_publicly !== false,
      }), isPrivate: !isPublic };
    }

    for (const postId of postIds) result.set(postId, entity);
  }

  // ── Resolve trips ──────────────────────────────────────────────────────────
  for (const trip of tripRows) {
    const postIds = openedTrips.has(trip.id as string) ? tripIdToPostIds.get(trip.id as string) ?? [] : [];
    if (postIds.length === 0) continue;

    const ownerProfile = Array.isArray(trip.profiles) ? trip.profiles[0] : trip.profiles;
    const entityBase = {
      ...trip,
      owner_display_name: trip.owner_id === viewerUserId || named.has(trip.owner_id) ? ownerProfile?.full_name ?? null : null,
      owner_username: ownerProfile?.username ?? null,
    };

    const isPublic = (trip.visibility as string) !== "private";
    const viewerIsOwner = (trip.owner_id as string) === viewerUserId;
    const viewerIsMember = viewerIsOwner || viewerTripMemberIds.has(trip.id as string);

    let entity: MediaFeedLinkedEntity;
    if (viewerIsMember) {
      entity = {
        type: "trip",
        id: trip.id as string,
        title: trip.title as string,
        isPrivate: !isPublic,
        coverImageUrl: (trip.cover_url as string | null) ?? null,
        ownerDisplayName: (entityBase.owner_display_name as string | null) ?? null,
        ownerUsername: (entityBase.owner_username as string | null) ?? null,
      };
    } else {
      entity = { ...stripPrivateTripFields(entityBase, {
        viewerIsOwner: false,
        showHeaderPublicly: trip.show_header_publicly !== false,
      }), isPrivate: !isPublic };
    }

    for (const postId of postIds) result.set(postId, entity);
  }

  return result;
}

// ── Query schemas ─────────────────────────────────────────────────────────────

const feedQuerySchema = z.object({
  mode: z.literal("fullscreen"),
  planningTrip: z.string().uuid().optional(),
  planningCity: z.string().trim().min(1).max(120).optional(),
  feedType: z.enum(["for_you", "following"]).optional().default("for_you"),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT),
  sessionId: z.string().optional(),
});

export type GridFilter = "all" | "videos" | "photos" | "following" | "saved" | "nearby";

const gridQuerySchema = z.object({
  mode: z.literal("grid"),
  filter: z.enum(["all", "videos", "photos", "following", "saved", "nearby"]).optional().default("all"),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT),
  sessionId: z.string().optional(),
  /** Viewer latitude — required for filter=nearby to produce a real radius filter. */
  lat: z.coerce.number().min(-90).max(90).optional(),
  /** Viewer longitude — required for filter=nearby to produce a real radius filter. */
  lng: z.coerce.number().min(-180).max(180).optional(),
});

const gemsQuerySchema = z.object({
  mode: z.literal("hidden_gems"),
  areaMode: z.enum(["near_me", "this_city", "my_trip", "all"]).optional().default("all"),
  category: z.string().optional(),
  /** City name for areaMode=this_city. */
  city: z.string().optional(),
  /** Trip ID for areaMode=my_trip. */
  tripId: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT),
  sessionId: z.string().optional(),
});

/** Source types excluded from the Gems feed (no verified real-place grounding). */
const GEMS_EXCLUDED_SOURCE_TYPES = new Set(["ai_generated_generic"]);

/** Columns selected for gem submitter profiles. */
const GEM_PROFILE_COLUMNS =
  "id, username, full_name, avatar_url, show_profile_picture_publicly, is_private, verified, bio, account_status, is_official";

/**
 * Columns selected for the gems feed query (statically resolvable single-line
 * literal so check:write-path-columns can verify every column against the live
 * schema without needing an allowlist entry).
 */
// eslint-disable-next-line max-len
// The legacy Gems column is text. PostgreSQL accepts both hyphenated and
// compact UUIDs on admission, while the place owner returns canonical UUIDs.
async function currentGemRows<T extends { canonical_place_id?: unknown }>(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  rows: T[],
) {
  const linked = rows.flatMap(row => {
    if (typeof row.canonical_place_id !== "string") return [];
    const key = row.canonical_place_id.toLowerCase();
    if (UUID_RE.test(key)) return [{ ...row, canonical_place_id: key }];
    const compact = key.match(/^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/);
    return compact ? [{ ...row, canonical_place_id: compact.slice(1).join("-") }] : [];
  });
  return filterMediaByCurrentPlace(sc, linked);
}

const GEM_FEED_COLUMNS = "id, visibility, name, category, city, country, neighborhood, description, latitude, longitude, approx_latitude, approx_longitude, vibe_tags, price_range, safety_notes, best_time_to_go, local_etiquette, layover_safe, minimum_layover_minutes, sensitivity_level, verification_level, status, moderation_status, submitted_by, guide_verified_by, save_count, visit_count, report_count, image_url, canonical_place_id, source_type, created_at, updated_at";

/**
 * Strict shape checks for the gems-feed keyset cursor. Its two fields are
 * interpolated into a PostgREST `.or()` filter string, whose grammar treats
 * `, ( )` as structure — so only a canonical ISO-8601 timestamp and a UUID
 * are ever allowed through (same fail-closed stance as lib/mediaCursor.ts).
 */
const GEM_CURSOR_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?$/;

/** km radius used for near_me bounding-box pre-filter. */
const NEAR_ME_RADIUS_KM = 25;

const viewBodySchema = z.object({
  type: z.enum(["impression", "qualified_view", "completion", "rewatch"]),
  watchedMs: z.number().int().min(0).max(86_400_000).optional(),
  sessionId: z.string().uuid().optional(),
  eventId: z.string().uuid().optional(),
}).strict();

// ── GET /api/media/feed?mode=grid ─────────────────────────────────────────────

/**
 * Grid mode feed handler.
 *
 * Returns lightweight MediaGridItem objects — no captions, comments, full
 * profiles, event/trip objects, or raw coordinates.
 *
 * Supported filter values:
 *   all       — all eligible public posts (images + videos)
 *   videos    — video posts only (has_video = true)
 *   photos    — image-only posts (has_video = false)
 *   following — posts from creators the viewer follows
 *   saved     — viewer's saved posts
 *   nearby    — eligible media at a disclosable public place within 50 km
 *
 * No ranking is applied — items are returned in reverse-chronological order.
 * Cursor pagination is stable (same contract as Watch mode).
 */
async function batchMap<T>(
  ids: string[],
  load: (batch: string[]) => Promise<Map<string, T>>,
) {
  const result = new Map<string, T>();
  for (let start = 0; start < ids.length; start += 64) {
    for (const [id, value] of await load(ids.slice(start, start + 64)))
      result.set(id, value);
  }
  return result;
}

const gridSelect = `${GRID_POST_COLUMNS}, post_media(${GRID_MEDIA_COLUMNS})`;
const feedSelect = `${FEED_POST_COLUMNS}, post_media(${POST_MEDIA_COLUMNS}), profiles!author_id(${PROFILE_COLUMNS})`;
async function readCatalogPage(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  scope: WatchScope,
  frozen: Awaited<ReturnType<typeof watchSlate>>,
  limit: number,
  viewer: ViewerCtx,
  filter: GridFilter,
  lat?: number,
  lng?: number,
) {
  const watch = scope.surface === "watch";
  async function candidateIds(wanted: string[] | null) {
    const { data, error } = await sc.rpc("roam_discovery_ids", {
      actor: viewer.viewerUserId,
      facet: filter,
      video_only: watch,
      latitude: lat ?? null,
      longitude: lng ?? null,
      wanted,
    });
    if (error || !Array.isArray(data))
      throw Error("Discovery catalog unavailable.");
    return data as string[];
  }
  return discoveryPage(
    sc,
    viewer.viewerUserId,
    scope,
    frozen,
    limit,
    () => candidateIds(null),
    async (ids) => {
      // Recheck graph membership, format and place on each continuation.
      const current = await candidateIds(ids);
      if (!current.length) return [];
      const { data, error } = watch
        ? await sc.from("posts").select(feedSelect).in("id", current)
        : await sc.from("posts").select(gridSelect).in("id", current);
      if (error || !Array.isArray(data))
        throw Error("Discovery posts unavailable.");
      const gated = await filterEligibleMediaCandidates(
        await withPlaceWords(sc, data as unknown as MediaCandidate[], viewer.viewerUserId),
        filter === "following"
          ? { ...viewer, followedPublicPostIds: new Set(current) }
          : viewer,
        sc,
      );
      if (gated.blockFetchFailed || gated.softFailedSources?.length)
        throw Error("Discovery eligibility unavailable.");
      let rows = await excludePrivateAuthorPosts(
        gated.eligible,
        viewer.viewerUserId,
        sc,
        watch ? { profilesKey: "profiles" } : {},
      );
      if (filter === "nearby") {
        const ctx = await loadFeedGemContext(sc, rows);
        rows = rows.filter(
          (row) =>
            ctx.determined &&
            protectedMediaLocation(row, ctx, viewer.viewerUserId)
              .mayDisclosePlaceId,
        );
      }
      return rows.map((row) => postRowForViewer(row, viewer.viewerUserId));
    },
  );
}

async function handleGridFeed(req: any, res: any): Promise<void> {
  const nowMs = Date.now();

  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  // Feature flag gate
  if (!(await isFlagEnabled(sc, "MEDIA_VIEW_MODE_GRID_ENABLED"))) {
    sendError(res, "feature_disabled", "Grid feed is not available");
    return;
  }

  const parsed = gridQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid query");
    return;
  }
  const { filter, limit, sessionId: clientSessionId, lat: queryLat, lng: queryLng } = parsed.data;
  const cursorToken = parsed.data.cursor;
  const sessionId = clientSessionId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientSessionId)
    ? clientSessionId.toLowerCase() : randomUUID();

  if (filter === "nearby" && (queryLat == null || queryLng == null)) {
    sendError(res, "invalid_payload", "Choose a location for Nearby.");
    return;
  }
  const useFrozenGrid = await isFlagEnabled(sc, "roam_v2_for_you_enabled");
  const scope: WatchScope = {
    surface: "grid",
    session: sessionId,
    filter,
    nearby:
      filter === "nearby"
        ? createHash("sha256")
            .update(JSON.stringify([sessionId, queryLat, queryLng]))
            .digest("hex")
        : null,
  };
  const frozen =
    useFrozenGrid && cursorToken
      ? await watchSlate(sc, user.id, scope, cursorToken, null)
      : null;
  const cursor =
    !useFrozenGrid && cursorToken ? decodeCursor(cursorToken) : null;
  if (cursorToken && !(useFrozenGrid ? frozen : cursor)) {
    sendError(res, "invalid_payload", "Invalid cursor");
    return;
  }
  // ── Pre-fetch viewer context for filter-specific queries ────────────────────
  const followedCreatorIds = new Set<string>();
  const savedPostIds = new Set<string>();
  // census-media §47: who you follow and what you saved are read WHOLE, by key —
  // never the first 1,000 rows — and an unread list is a retryable 503, never the
  // empty page that says "you follow no one" / "you saved nothing". Both used to
  // sit in `try { … } catch { /* non-fatal */ }`, which a resolved error never
  // reaches: supabase-js RESOLVES `{ data: null, error }`.
  const gridFailed = new FailedSources(req.log, "media grid");
  const [gridFollows, gridSaves] = await Promise.all([
    filter === "following"
      ? readWholeColumn(sc, "user_follows", "following_id", (q: any) => q.eq("follower_id", user.id))
      : null,
    filter === "saved" && !useFrozenGrid
      ? readWholeColumn(sc, "post_saves", "post_id", (q: any) => q.eq("user_id", user.id))
      : null,
  ]);
  for (const id of known(gridFollows ?? { ok: true, value: [] }, gridFailed, "user_follows") ?? []) followedCreatorIds.add(id);
  for (const id of known(gridSaves ?? { ok: true, value: [] }, gridFailed, "post_saves") ?? []) savedPostIds.add(id);
  if (gridFailed.any) {
    sendError(res, "degraded_unavailable", "Could not load this view. Please try again.");
    return;
  }
  // The whole list then rides in the `.in(...)` filter of the candidate query
  // below. A viewer with very many follows or saves can meet the gateway's URL
  // length limit there; that fails the query LOUDLY (db_error) rather than
  // cutting the list, and is recorded as a finding in census-media §47.
  // (An unread list never reaches the empty-result branches below.)

  // Following filter with zero followed creators → empty result
  if (!useFrozenGrid && filter === "following" && followedCreatorIds.size === 0) {
    res.json({ items: [], nextCursor: null, sessionId });
    return;
  }

  // Saved filter with no saved posts → empty result
  if (!useFrozenGrid && filter === "saved" && savedPostIds.size === 0) {
    res.json({ items: [], nextCursor: null, sessionId });
    return;
  }

  const choices = filter === "following" || filter === "saved" ? undefined : await choicesForRecommendations(sc, user.id); // these two are the viewer's own lists
  const candidateLimit = Math.min(limit * 5, 200);

  let page: MediaCandidate[];
  let nextCursor: string | null;
  if (useFrozenGrid) {
    try {
      const [age, profile] = await Promise.all([
        resolveGateAge(sc, user.id), sc.from("profiles").select("location_country").eq("id",user.id).maybeSingle(),
      ]);
      const viewer: ViewerCtx = { viewerAge:ageForFailClosedFilter(age), viewerCountry:profile.data?.location_country ?? null, viewerUserId: user.id, followedCreatorIds,
        feedType: filter === "following" ? "following" : "for_you",
        viewerTripIds: filter === "following" ? await loadViewerTripIds(sc, user.id) : undefined, choices };
      ({ page, nextCursor } = await readCatalogPage(sc, scope, frozen, limit, viewer, filter, queryLat, queryLng));
    } catch (err) {
      req.log.warn({ err }, "Grid catalog unavailable");
      sendError(res, "degraded_unavailable", "Could not load this view. Please try again.");
      return;
    }
  } else {
    let query = sc
      .from("posts")
      .select(gridSelect)
      .eq("status", "active")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(candidateLimit);


    // Apply filter-specific constraints
    switch (filter) {
      case "videos":
        query = query.eq("visibility", "public").eq("has_video", true);
        break;
      case "photos":
        query = query.eq("visibility", "public").eq("has_video", false);
        break;
      case "following":
        // Include private posts from followed creators
        query = query.in("author_id", [...followedCreatorIds]);
        break;
      case "saved":
        query = query.in("id", [...savedPostIds]);
        break;
      case "all":
      default:
        query = query.eq("visibility", "public");
        break;
      case "nearby":
        query = query.eq("visibility", "public");
        break;
    }

    if (cursor) {
      query = applyCursorFilter(query, cursor);
    }

    const { data: rawCandidates, error: fetchError } = await query;
    if (fetchError) {
      req.log.error({ err: fetchError }, "media/feed?mode=grid candidates query failed");
      sendError(res, "db_error", fetchError.message);
      return;
    }

    const fetchedGrid = (await withPlaceWords(sc, (rawCandidates as MediaCandidate[]) ?? [], user.id)).map((row) => postRowForViewer(row, user.id)); // a hidden place: no place from here on
    let candidates = fetchedGrid;

    if (filter === "nearby" && candidates.length) {
      const placeIds = [...new Set(candidates.flatMap(row => row.canonical_place_id ? [row.canonical_place_id] : []))];
      // Limit only after matching these candidates. A top-N radius result would
      // drop a valid post in a city with many closer places.
      const nearby = placeIds.length ? await sc.rpc("places_within_radius", {
        p_lat: queryLat, p_lng: queryLng, p_radius_m: 50_000, p_limit: null,
      }).in("id", placeIds) : { data: [], error: null };
      if (nearby.error || !Array.isArray(nearby.data)) {
        sendError(res, "degraded_unavailable", "Could not check nearby places.");
        return;
      }
      const ids = new Set(nearby.data.map((place: { id: string }) => place.id));
      const ctx = await loadFeedGemContext(sc, candidates);
      candidates = candidates.filter(row => row.post_status === "published" && row.canonical_place_id &&
        ids.has(row.canonical_place_id) && ctx.determined && protectedMediaLocation(row,ctx,user.id).mayDisclosePlaceId);
    }

    // ── Eligibility filter ──────────────────────────────────────────────────────
    // Trip membership is needed only to admit trip_only items, which only the
    // following feed can reach — for_you admits public content exclusively, so
    // the query is skipped there entirely. Loaded ONCE per request, never per row.
    const gridViewerTripIds = filter === "following"
      ? await loadViewerTripIds(sc, user.id)
      : undefined;

    const { eligible, blockFetchFailed, failedSource: gridGateSource, softFailedSources: gridSoftFailed } = await filterEligibleMediaCandidates(
      candidates,
      {
        viewerUserId: user.id,
        feedType: filter === "following" ? "following" : "for_you",
        followedCreatorIds,
        viewerTripIds: gridViewerTripIds, choices,
      },
      sc,
    ); for (const src of gridSoftFailed ?? []) gridFailed.note(src); // census-media §47: a mute or hide gate that was OFF is named

    if (blockFetchFailed) {
      req.log.warn({ userId: user.id }, "media/feed?mode=grid: block-state unknown — returning empty feed");
      res.json({ items: [], nextCursor: null, sessionId, failedSources: [gridGateSource ?? "blocks"] }); // census-media §47: fail-closed AND said — an empty grid over an unread gate is not "nothing here"
      return;
    }

    // ── Private-account guard ─────────────────────────────────────────────────
    // Grid candidates don't join profiles, so this requires a profiles query.
    const eligibleGrid = await excludePrivateAuthorPosts(eligible, user.id, sc);

    // ── Apply limit + compute next cursor (no ranking — chronological order) ────
    // The cursor must anchor to the last SERVED item, not the last fetched
    // candidate: eligibility/privacy filtering can drop most of the candidate
    // window, and advancing past unserved-but-eligible posts skips them forever.
    // Chronological order is stable, so resuming from the last served item is
    // exact. (Fullscreen/ranked mode intentionally keeps the fetch-window cursor
    // — a documented trade-off there because ranking reorders the page.)
    page = eligibleGrid.slice(0, limit);
    const lastServed = page[page.length - 1];
    const lastFetched = fetchedGrid[fetchedGrid.length - 1];
    // More content may exist when eligible items overflow this page, or when the
    // candidate window was full (the DB may hold more rows past it).
    const mayHaveMore =
      eligibleGrid.length > limit || fetchedGrid.length === candidateLimit;
    // If nothing on this page survived filtering but the window was full, fall
    // back to the last fetched candidate so pagination still makes progress
    // (nothing was served, so nothing can be skipped).
    const cursorAnchor = lastServed ?? lastFetched;
    nextCursor = cursorAnchor && mayHaveMore
        ? encodeCursor({
            created_at: cursorAnchor.created_at,
            id: cursorAnchor.id,
          })
        : null;
  }
  // ── Hidden-Gem location protection (fail-closed) ────────────────────────────
  const gridGemCtx = await loadFeedGemContext(sc, page, req.log); const gridStampsOf = await loadPostStampStates(sc, page.map((c) => c.id), user.id, gridFailed);

  // ── Hydrate into lightweight grid items ─────────────────────────────────────
  const items: MediaGridItem[] = page.map((c) => {
    const postMedia = Array.isArray(c.post_media) ? c.post_media : [];
    return hydrateMediaGridItem(
      c,
      postMedia,
      process.env.API_BASE_URL ?? "",
      protectedGridLabel(c, gridGemCtx, user.id), gridStampsOf(c.id),
    );
  });

  // ── Analytics (fire-and-forget) ─────────────────────────────────────────────
  recordMediaEvent("feed_served", {
    viewer_id:  user.id,
    filter,
    mode:       "grid",
    surface:    "grid_feed",
    session_id: sessionId,
  }, sc);

  res.json({ items, nextCursor, sessionId, ...gridFailed.body() });
}

// ── GET /api/media/feed?mode=hidden_gems ─────────────────────────────────────

router.get("/media/gems-feed", asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control","private, no-store");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  // Feature flag gate
  if (!(await isFlagEnabled(sc, "MEDIA_VIEW_MODE_HIDDEN_GEMS_ENABLED"))) {
    sendError(res, "feature_disabled", "Gems mode is not available");
    return;
  }

  const parsed = gemsQuerySchema.safeParse({ mode: "hidden_gems", ...req.query });
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid query");
    return;
  }
  const { areaMode, category, city: cityParam, tripId, limit, sessionId: clientSessionId } = parsed.data;
  const sessionId = clientSessionId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientSessionId)
    ? clientSessionId.toLowerCase() : randomUUID();

  // ── Near Me: requires nearby flag ─────────────────────────────────────────
  if (areaMode === "near_me" && !(await isFlagEnabled(sc, "MEDIA_HIDDEN_GEMS_NEARBY_ENABLED"))) {
    sendError(res, "feature_disabled", "Near Me mode is not available");
    return;
  }

  // ── Resolve area filter ────────────────────────────────────────────────────
  let resolvedCity: string | undefined;
  let userLat: number | undefined;
  let userLng: number | undefined;

  if (areaMode === "near_me") {
    // Viewer's location from client-supplied headers (set after permission grant).
    // Never stored or forwarded to other clients.
    const latHeader = req.headers["x-user-lat"];
    const lngHeader = req.headers["x-user-lng"];
    const parsedLat = latHeader ? parseFloat(String(latHeader)) : NaN;
    const parsedLng = lngHeader ? parseFloat(String(lngHeader)) : NaN;
    if (!isFinite(parsedLat) || !isFinite(parsedLng) || Math.abs(parsedLat)>90 || Math.abs(parsedLng)>180) {
      sendError(res, "invalid_payload", "Near Me requires X-User-Lat and X-User-Lng headers");
      return;
    }
    userLat = parsedLat;
    userLng = parsedLng;
  } else if (areaMode === "this_city") {
    resolvedCity = cityParam;
  } else if (areaMode === "my_trip") {
    if (!tripId || !UUID_RE.test(tripId)) {
      sendError(res, "invalid_payload", "my_trip areaMode requires tripId");
      return;
    }
    // Load trip destination city — requires membership
    const { data: tripRow, error: tripErr } = await sc
      .from("trips")
      .select("id, destination_city, owner_id")
      .eq("id", tripId)
      .maybeSingle(); if (tripErr) { req.log.error({ err: tripErr }, "gems feed: trip read failed"); sendError(res, "db_error", tripErr.message); return; } // census-media §47: an unread trip is not "Trip not found"
    if (!tripRow) {
      sendError(res, "not_found", "Trip not found");
      return;
    }
    // Verify caller is a trip member
    const { data: memberRow, error: memberErr } = await sc
      .from("trip_members")
      .select("user_id, role, permissions")
      .eq("trip_id", tripId)
      .eq("user_id", user.id).eq("status","accepted")
      .maybeSingle(); if (memberErr) { req.log.error({ err: memberErr }, "gems feed: trip membership read failed"); sendError(res, "db_error", memberErr.message); return; } // §47: unread is not "Not a trip member"
    if ((!memberRow || memberRow.role === "invited" || retainedAccessOf(memberRow) === "retained_record_only")
      && (tripRow as any).owner_id !== user.id) {
      sendError(res, "forbidden", "Not a trip member");
      return;
    }
    resolvedCity = (tripRow as any).destination_city?.split(",")[0]?.trim();
  }
  if ((areaMode === "this_city" || areaMode === "my_trip") && !resolvedCity?.trim()) {
    sendError(res,"invalid_payload","Choose a city for this Gems view."); return;
  }
  let page: any[];
  let nextCursor: string | null;
  const gemsFailed = new FailedSources(req.log, "gems feed");
  if (await isFlagEnabled(sc,"roam_v2_for_you_enabled")) {
    const scope: WatchScope = {surface:"gems",query:createHash("sha256").update(JSON.stringify([
      areaMode,category,resolvedCity?.trim().toLowerCase(),tripId,userLat,userLng,
    ])).digest("hex")};
    const token=parsed.data.cursor;
    const frozen=token ? await watchSlate(sc,user.id,scope,token,null) : null;
    if (token && !frozen) {sendError(res,"invalid_payload","Invalid Gems cursor. Refresh this view.");return;}
    async function membership(wanted:string[]|null) {
      const {data,error}=await sc!.rpc("roam_gem_ids",{actor:user.id,city_key:resolvedCity ?? null,category_key:category ?? null,
        lat:userLat ?? null,lng:userLng ?? null,wanted});
      if (error || !Array.isArray(data)) throw Error("Gem eligibility unavailable.");
      return data as string[];
    }
    try {
      ({page,nextCursor}=await discoveryPage(sc,user.id,scope,frozen,limit,()=>membership(null),async ids=>{
        const current = await membership(ids);
        if (!current.length) return [];
        const {data,error}=await sc.from("hidden_gems").select(GEM_FEED_COLUMNS).in("id",current);
        if (error || !Array.isArray(data)) throw Error("Gem catalog unavailable.");
        const open=await gemsOfOpenSubmitters(sc,user.id,data,req.log); if (!open) throw Error("Gem submitters unavailable."); return currentGemRows(sc,await keepRecommendations<(typeof data)[number]>(sc,user.id,open.filter(row=>mayDiscloseGemIdentity(row,user.id)),recommendedGem));
      }));
    } catch (err) {req.log.warn({err},"Gems catalog unavailable");sendError(res,"degraded_unavailable","Could not load this view.");return;}
  } else {

  if (parsed.data.cursor?.startsWith("rw1.")) {
    sendError(res, "invalid_payload", "This Gems page has expired. Refresh the view.");
    return;
  }

  // ── DB-level keyset cursor: (created_at DESC, id DESC) ───────────────────
  // Cursor encodes JSON { ts: ISO string, id: UUID }. Both values are
  // interpolated into a PostgREST .or() expression below, so they MUST be
  // strictly validated (mirrors lib/mediaCursor.ts decodeCursor): a tampered
  // cursor containing or-grammar metacharacters could otherwise inject
  // arbitrary filters. Malformed → ignore the cursor and serve from the top.
  let cursorTs: string | null = null;
  let cursorId: string | null = null;
  if (parsed.data.cursor) {
    try {
      const rawC = Buffer.from(parsed.data.cursor, "base64url").toString("utf8");
      const c = JSON.parse(rawC) as { ts: string; id: string };
      const tsValid =
        typeof c.ts === "string" &&
        GEM_CURSOR_TS_RE.test(c.ts) &&
        !Number.isNaN(new Date(c.ts).getTime());
      const idValid = typeof c.id === "string" && UUID_RE.test(c.id);
      if (tsValid && idValid) {
        cursorTs = c.ts;
        cursorId = c.id;
      }
    } catch { /* invalid cursor — serve from top */ }
  }

  // ── Build DB query with all filters, ordering, and cursor pushed to DB ────
  // Eligibility gates applied at query time so the result set is correctly
  // bounded — no in-memory truncation that would silently skip items.
  //
  // source_type filter uses OR so that rows where source_type IS NULL are
  // included (NULL != 'ai_generated_generic' is NULL in SQL, not TRUE).
  let q = (sc as any)
    .from("hidden_gems")
    .select(GEM_FEED_COLUMNS)
    .eq("status", "active").or(gemIdentityFilter(user.id)) // in the query too: a gem left out only below used up the page and moved nextCursor, so the box answered for its exact point
    .not("canonical_place_id", "is", null)
    .or("source_type.is.null,source_type.neq.ai_generated_generic")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1); // +1 to detect whether a next page exists

  // Area filter
  if (areaMode === "near_me" && userLat != null && userLng != null) {
    // Bounding-box pre-filter; keeps the result set local without disclosing
    // the viewer's exact coordinates.  Ordering remains (created_at DESC, id DESC)
    // across all modes for cursor consistency.
    //
    // The box is the one the nearby gems use (services/hiddenGems/radiusBox.ts):
    // across the date line it asks for both sides, and near a pole for every
    // longitude. A plain "between two longitudes" lost the gems on the other side
    // of 180 degrees. No distance is measured afterwards here: the box is the
    // whole answer, as it always was.
    //
    const box = radiusBox(userLat, userLng, NEAR_ME_RADIUS_KM);
    q = q.or(
      `and(${inRadiusBox(box, "latitude", "longitude")}),` +
      `and(${inRadiusBox(box, "approx_latitude", "approx_longitude")})`,
    );
  } else if (resolvedCity) {
    q = q.ilike("city", resolvedCity);
  }

  if (category) q = q.eq("category", category);

  // Keyset cursor predicate — applied last so the DB index scan skips
  // everything at or before the previous page's last item.
  if (cursorTs && cursorId) {
    q = q.or(`created_at.lt.${cursorTs},and(created_at.eq.${cursorTs},id.lt.${cursorId})`);
  }

  const { data: rawRows, error: gemsError } = await q;
  if (gemsError) {
    req.log.error({ err: gemsError }, "gems feed: DB query failed");
    sendError(res, "db_error", gemsError.message);
    return;
  }

  const allRowsRaw = (rawRows ?? []) as any[];

  // Bidirectional block filter (fail-closed). Every other media surface hides a
  // blocked user's content in BOTH directions via filterEligibleMediaCandidates;
  // the gems feed did not, so a blocked user's gems and identity/photo stayed
  // visible to (and from) the party who blocked them. Load the block relation for
  // the submitters on this page; if it cannot be read, serve nothing rather than
  // risk exposing blocked content.
  const submitterIdsForBlocks = [
    ...new Set(allRowsRaw.map((g: any) => g.submitted_by as string).filter(Boolean)),
  ];
  let allRows = allRowsRaw;  // census-media §47: every read this feed could not make is named in failedSources
  if (submitterIdsForBlocks.length > 0) {
    try {
      // census-telegraph T220: the shared reader — the same two `.in()` reads
      // over this page's submitters, chunked; every failure is `ok: false`,
      // and it is thrown into the catch below exactly as the error was.
      const read = await readBlockExclusions(sc, user.id, { among: submitterIdsForBlocks });
      if (!read.ok) throw new Error(read.reason);
      const blocked = read.ids;
      // (every counter-party of a block row between the viewer and these
      // submitters, either way — what the two loops that stood here collected)
      allRows = allRowsRaw.filter((g: any) => !g.submitted_by || !blocked.has(g.submitted_by as string));
    } catch (err) {
      gemsFailed.note("blocks", err); req.log.warn({ userId: user.id }, "gems feed: block-state unknown — returning empty feed"); // §47: fail-closed AND said
      allRows = [];
    }
  }
  const openGems = await gemsOfOpenSubmitters(sc, user.id, allRows, req.log); if (!openGems) gemsFailed.note("profiles", new Error("the accounts of the submitters could not be read")); allRows = await keepRecommendations(sc, user.id, (await gemsForThisReader(sc, user.id, openGems ?? [], gemsFailed)).filter(row => mayDiscloseGemIdentity(row,user.id)), recommendedGem);
  try {
    allRows = await currentGemRows(sc, allRows);
  } catch (err) {
    req.log.warn({ err }, "Gems place visibility unavailable");
    sendError(res, "degraded_unavailable", "Could not load this view.");
    return;
  }
  const hasMore = allRowsRaw.length > limit;
  page = hasMore ? allRows.slice(0, limit) : allRows;
  const lastGem = page[page.length - 1] ?? allRowsRaw[allRowsRaw.length-1];
  nextCursor = lastGem && hasMore
    ? Buffer.from(JSON.stringify({ ts: lastGem.created_at, id: lastGem.id }), "utf8").toString("base64url")
    : null;

  }
  // ── Hydration: load submitter profiles ────────────────────────────────────
  const submitterIds: string[] = [
    ...new Set(page.map((g: any) => g.submitted_by as string).filter(Boolean)),
  ];
  const profileMap = new Map<string, any>();
  if (submitterIds.length > 0) {
    try {
      const { data: profiles, error: profilesErr } = await sc
        .from("profiles")
        .select(GEM_PROFILE_COLUMNS)
        .in("id", submitterIds); if (profilesErr) gemsFailed.note("profiles", profilesErr); // census-media §47: an unread submitter is named, not shown as nobody
      for (const p of (profiles as any[]) ?? []) profileMap.set(p.id as string, p);
    } catch (err) { gemsFailed.note("profiles", err); /* non-fatal: profiles stay empty — and that is said */ }
  }

  // Batch: saved gems, follows, display-name privacy
  const gemIds: string[] = page.map((g: any) => g.id as string);
  // census-media §47 — the DV-83 verifiers' "isSaved over a failed enrichment
  // read". These were two `try { … } catch { /* non-fatal */ }` reads, which a
  // resolved error never reaches, so an unreadable hidden_gem_saves made every
  // gem read hasSaved:false and an unreadable user_follows made every submitter
  // read as not followed. lib/mediaFeedReads.loadGemPageReads reads the
  // viewer's saves and follows, and the LIVE save count per gem (the cached
  // hidden_gems.save_count is not moved by POST /media/:id/save, which is how
  // this feed saves). A read that fails is null on every item and is named in
  // failedSources; the privacy gates in hydrateGemFeedItem still read an
  // unknown follow as "not following" — they fail closed on it.
  const [gemReads, allowedRealNameIds, gemStampsOf] = await Promise.all([
    loadGemPageReads(sc, user.id, gemIds, submitterIds, gemsFailed),
    // ↑ census-media §47. What each field of a Gems item means after this read:
    //   viewerState.hasSaved            true / false, or null — hidden_gem_saves unread
    //   viewerState.isFollowingCreator  true / false, or null — user_follows unread
    //   stats.saveCount                 the live count, or null — hidden_gem_saves unread
    //   creator.relationshipStatus      "unknown" when the follow graph was unread
    // and the response carries `failedSources` naming each unread table, so a
    // client can say "couldn't check" instead of drawing an empty bookmark or a
    // Follow button over a read that did not happen. Nothing is withheld that was
    // served before: the reads only stop an unknown being served as a "no".
    // The live count is one HEAD count per gem on the page (hidden_gem_saves has
    // no single key to page rows by), at most eight at a time.
    // nameVisibilitySet fails closed to @handle, which is privacy-safe and makes
    // no claim, so it is left as it was.
    // (Display-name privacy, below, is unchanged.)
    // ─────────────────────────────────────────────────────────────────────────
    nameVisibilitySet(sc, submitterIds), loadGemStampStates(sc, gemIds, user.id, gemsFailed), // stats.likeCount, viewerState.hasLiked: null when unread
  ]);

  // Resolve safe, privacy-filtered coordinates per gem (exact/approximate/hidden
  // per sensitivity_level) — same choke point used by hiddenGems.ts, so Gems-feed
  // Navigate gets real coordinates without bypassing the disclosure policy.
  const coordsByGemId = new Map<string, { lat: number | null; lng: number | null }>();
  await Promise.all(page.map(async (gem: any) => {
    const coords = await resolveGemCoords(
      gem as GemCoordContext,
      sc,
      user.id,
      gem.submitted_by ?? null,
    );
    coordsByGemId.set(gem.id as string, { lat: coords.lat, lng: coords.lng });
  }));

  const items: MediaFeedItem[] = page.map((gem: any) =>
    hydrateGemFeedItem({
      gem,
      viewerUserId: user.id,
      allowedRealNameIds,
      savedGemIds: gemReads.saved, followStateUnknown: gemReads.following === null, saveCount: gemReads.saveCounts ? (gemReads.saveCounts.get(gem.id as string) ?? 0) : null, stamps: gemStampsOf(gem.id as string), // census-media §47
      followedCreatorIds: gemReads.following ?? new Set<string>(),
      submitterProfile: profileMap.get(gem.submitted_by) ?? null,
      resolvedCoords: coordsByGemId.get(gem.id as string) ?? null,
    }),
  );

  res.json({ items, nextCursor, sessionId, ...gemsFailed.body() });
}));

// ── POST /api/media/:id/report ─────────────────────────────────────────────────
//
// THREE INTENTS ARRIVE HERE AND THEY MUST NOT SHARE A DESTINATION.
//
// This endpoint used to accept `z.string().max(100).default("spam")` and send
// whatever arrived to a moderation pipeline. It described itself as "the same
// pipeline as reports.ts" and was not: no reason vocabulary, no severity, no
// rate limit, and `alreadyReported` hard-coded false on the post branch.
//
// What made that more than untidy is what the shipped client sends. The Media
// options sheet (components/media/MediaMoreMenu.tsx) renders, for a NON-OWNER,
// "Not interested" and "Hide" as its first two rows — above "Report" — on both
// reachable surfaces, WatchFeed (the default mode) and GemsFeed. They call:
//
//     Not interested → hideMedia(id)                   → reason 'not_interested'
//     Hide           → reportMedia(id,'hide_from_feed')→ reason 'hide_from_feed'
//
// So on a post, a viewer saying "not for me" filed a permanent `reports` row —
// evidence-preserved, never deleted — against another user's content. On a gem
// it inserted `hidden_gem_reports` and incremented `hidden_gems.report_count`,
// the very signal HiddenGemModerationService.resolveGemReport documents as
// needing protection from weaponisation. And it hid nothing — while a WORKING
// hide existed a few hundred lines away: `POST /api/posts/:postId/hide`
// (routes/posts.ts) writes `post_hides`, three readers honour it (the following
// feed and the global feed in routes/posts.ts, and routes/pulse.ts), the client
// calls it from the Pulse feed card, and src/test/postHide.test.ts covers it.
// Media did not lack a hide; Media pointed its own two hide gestures at the
// moderation queue instead of at the feature. The write below now goes through
// lib/postHide, the one writer both routes share.
//
// The split, fail-closed at the end:
//   PREFERENCE ('not_interested' | 'hide_from_feed')
//        → post: upsert post_hides. Never a report.
//        → gem : no per-viewer gem hide store exists in production
//                (the only gem tables are reports/saves/verifications/visits),
//                so this reports `hidden: false` and files NOTHING. Doing
//                nothing is strictly better than filing an accusation.
//   ABUSE (the eight REPORT_REASON_CODES)
//        → post: rate limit, real severity, honest alreadyReported, `reports`.
//        → gem : reportGem, as before.
//   GEM_PLACE_MISMATCH ('media_does_not_match_place')
//        → gem : reportGem.  post: refused — a post has no place to mismatch.
//   UNKNOWN → refused. The old `.default("spam")` turned "we do not understand
//             this field" into "file a spam report"; that is the fail-open.

router.post("/media/:id/report", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  const { id } = req.params;
  if (!id || !UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid media id"); return; }

  // `reason` is REQUIRED. It used to default to "spam", so a body that omitted
  // it filed a spam report about content nobody had complained about.
  const reasonSchema = z.object({
    reason: z.string().min(1).max(100),
    notes: z.string().max(500).optional(),
    sourceType: z.enum(["post", "gem"]).optional(),
  });
  const parsed = reasonSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const reason = parsed.data.reason.trim();
  const intent = classifyMediaReportReason(reason);
  if (intent === "unknown") {
    sendError(res, "invalid_payload", `Unsupported reason: ${reason}`);
    return;
  }

  // Preferences on a typed item cannot fall through to a different source.
  // Legacy callers keep Gem-first resolution. Moderation has its own dispatch.
  const source = intent === "preference" ? parsed.data.sourceType : undefined;
  const { data: storedGem, error: gemError } = source === "post"
    ? { data: null, error: null }
    : await sc.from("hidden_gems").select("id, status, visibility, moderation_status, submitted_by").eq("id", id).maybeSingle();
  const gemRow = mayOpenGem(storedGem as any, user.id) ? storedGem : null; if (intent === "preference" && gemError) { // a gem this caller may not see is absent, as at GET /hidden-gems/:id. Blocks are not asked: who was blocked may still report
    sendError(res, "degraded_unavailable", "Could not check this item. Please try again.");
    return;
  }
  if (source === "gem" && !gemRow) {
    sendError(res, "not_found", "Media item not found");
    return;
  }

  if (gemRow) {
    if (intent === "preference") {
      // NOT a report. See the header: there is no per-viewer gem hide store, so
      // the honest answer is that nothing was persisted — the client already
      // drops the item from the session list. What must NOT happen is the old
      // behaviour, where "not interested" became a moderation report and moved
      // hidden_gems.report_count.
      res.json({ ok: true, alreadyReported: false, hidden: false, store: "none" });
      return;
    }
    // ── Hidden gem: use existing reportGem pipeline ─────────────────────────
    try {
      const result = await reportGem(sc, id, user.id, reason, parsed.data.notes);
      res.json({ ok: result.ok, alreadyReported: result.alreadyReported });
    } catch (err: any) {
      req.log.error({ err }, "media/:id/report (gem) failed");
      sendError(res, "db_error", err.message);
    }
    return;
  }

  const { data: postRow, error: postError } = await sc
    .from("posts")
    .select("id, status")
    .eq("id", id)
    .maybeSingle();

  if (intent === "preference" && postError) {
    sendError(res, "degraded_unavailable", "Could not check this post. Please try again.");
    return;
  }
  if (!postRow) { if (gemError || postError) sendError(res, "degraded_unavailable", "Could not check this item. Please try again."); else sendError(res, "not_found", "Media item not found"); return; }

  if (intent === "gem_place_mismatch") {
    sendError(res, "invalid_payload", `Unsupported reason: ${reason}`);
    return;
  }

  if (intent === "preference") {
    // ── Viewer preference: the viewer's own hide list, not the queue ────────
    // The SAME writer POST /posts/:postId/hide uses, deliberately: this is the
    // pre-existing hide feature Media had been bypassing, not a new one, and
    // two copies of an idempotent upsert drift on the conflict target — which
    // is the idempotency contract. lib/postHide.ts argues it in full.
    const hidden = await hidePostForViewer(sc, user.id, id);
    if (!hidden.ok) {
      req.log.error({ err: hidden.message }, "media/:id/report (hide) failed");
      sendError(res, "db_error", hidden.message);
      return;
    }
    res.json({ ok: true, alreadyReported: false, hidden: true, store: "post_hides" });
    return;
  }

  // ── Post: the real report pipeline ────────────────────────────────────────
  // Same three obligations POST /api/reports carries, which this branch used to
  // skip: a rate limit, a computed severity, and a truthful alreadyReported.
  const rl = reportRateLimit(user.id);
  if (!rl.allowed) {
    res.setHeader("Retry-After", String(Math.ceil(rl.retryAfterMs / 1000)));
    sendError(res, "rate_limited", "Too many reports. Please try again later.");
    return;
  }

  const { data: existingReport, error: existingErr } = await sc
    .from("reports")
    .select("id")
    .eq("reporter_id", user.id)
    .eq("target_type", "post")
    .eq("target_id", id)
    .limit(1)
    .maybeSingle();
  if (existingErr) {
    // Fail-closed on the duplicate check, exactly as reportGem does: a failed
    // read is indistinguishable from "not reported yet", and letting it through
    // lets one reporter file the same accusation repeatedly.
    req.log.error({ err: existingErr }, "media/:id/report duplicate lookup failed");
    sendError(res, "db_error", existingErr.message);
    return;
  }
  if (existingReport) {
    res.json({ ok: true, alreadyReported: true });
    return;
  }

  const { error } = await sc
    .from("reports")
    .insert({
      reporter_id: user.id,
      target_type: "post",
      target_id: id,
      reason_code: reason,
      reason_detail: parsed.data.notes ?? null,
      severity: reportSeverityFor(reason),
    });

  if (error) {
    req.log.error({ err: error }, "media/:id/report (post) failed");
    sendError(res, "db_error", error.message);
    return;
  }

  res.json({ ok: true, alreadyReported: false });
}));

// ── GET /api/media/feed ───────────────────────────────────────────────────────

router.get("/media/feed", asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control","private, no-store");
  // Route to the grid handler when mode=grid
  if (req.query.mode === "grid") {
    return handleGridFeed(req, res);
  }

  // Single clock read — all timestamp derivations in this handler use nowMs.
  const nowMs = Date.now();

  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  const parsed = feedQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid query");
    return;
  }
  const { feedType, limit, sessionId: clientSessionId } = parsed.data;
  const cursorToken = parsed.data.cursor;
  const sessionId = clientSessionId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientSessionId)
    ? clientSessionId.toLowerCase() : randomUUID();

  // ── Feature flag gates ─────────────────────────────────────────────────────
  const flagName = feedType === "following" ? "MEDIA_FOLLOWING_ENABLED" : "MEDIA_FOR_YOU_ENABLED";
  if (!(await isFlagEnabled(sc, flagName))) {
    sendError(res, "feature_disabled", `${feedType} feed is not available`);
    return;
  }

  // ── Decode cursor ──────────────────────────────────────────────────────────
  const watchStage24 = await isWatchStage24RankingEnabled(sc);
  const useFrozenWatch = await isFlagEnabled(sc, "roam_v2_for_you_enabled");
  const useRoamOrder =
    feedType === "for_you" && !watchStage24 && useFrozenWatch;
  const city = parsed.data.planningCity?.trim().toLowerCase() ?? null,
    trip = parsed.data.planningTrip ?? null;
  const choice =
    useRoamOrder && city
      ? await sc.rpc("roam_watch_trip_choice", {
          actor: user.id,
          watch_session: sessionId,
          op: "read",
          chosen_city: city,
          chosen_trip: trip,
        })
      : null;
  if (
    useRoamOrder &&
    (trip || city) &&
    (!choice?.data?.selection || choice.error)
  ) {
    sendError(res, "invalid_payload", "Review the Watch planning choice again");
    return;
  }
  const scope: WatchScope = {
    surface: "watch",
    feedType,
    stage24: watchStage24,
    session: sessionId,
    city,
    trip,
    selection: choice?.data?.selection?.selectedAt ?? null,
  };
  const frozen =
    useFrozenWatch && cursorToken
      ? await watchSlate(sc, user.id, scope, cursorToken, null)
      : null;
  const cursor =
    !useFrozenWatch && cursorToken ? decodeCursor(cursorToken) : null;
  if (cursorToken && !(useFrozenWatch ? frozen : cursor)) {
    sendError(res, "invalid_payload", "Invalid cursor");
    return;
  }
  // ── Resolve viewer context ─────────────────────────────────────────────────
  // Fetch followed creator IDs (for following feed), viewer country, and viewer
  // date-of-birth in parallel. Country and age are used for SQL-level pre-filters
  // that prevent restricted posts from leaving the DB on cache misses.
  const followedCreatorIds = new Set<string>(); const watchFailed = new FailedSources(req.log, "watch feed"); // census-media §47: every read this feed could not make is named in failedSources
  let viewerCountry: string | null = null;
  let viewerAge: number | null = null;

  await Promise.all([
    // Followed creator IDs — only needed for the following feed
    (async () => {
      if (feedType !== "following") return;
      try { // census-media §47: the WHOLE follow graph, read by key (never the first 1,000 rows);
        // an unread graph is NAMED and answered with a 503 below, never with the
        // empty "you're all caught up" page a resolved error used to produce.
        const followRead = await readWholeColumn(sc, "user_follows", "following_id", (q: any) => q.eq("follower_id", user.id));
        if (!followRead.ok) watchFailed.note("user_follows", followRead.error);
        else for (const id of followRead.value) followedCreatorIds.add(id);
      } catch (err) { watchFailed.note("user_follows", err); }
    })(),
    // Viewer's location country and date-of-birth — used for SQL-level
    // geo/age-restriction pre-filters. Best-effort: if unavailable the in-memory
    // gate in filterEligibleMediaCandidates handles both restrictions fail-closed.
    (async () => {
      try {
        const { data: viewerProfile, error: viewerProfileErr } = await sc
          .from("profiles")
          // `date_of_birth` is no longer selected here: the age answer comes
          // from the seam below, and a column selected for an age decision that
          // is made elsewhere is the next author's trap.
          .select("location_country")
          .eq("id", user.id)
          .maybeSingle(); if (viewerProfileErr) watchFailed.note("profiles", viewerProfileErr); // census-media §47: the viewer's country could not be read — named
        viewerCountry = (viewerProfile as any)?.location_country ?? null;
      } catch (err) { watchFailed.note("profiles", err); }
    })(),
    // THROUGH THE SEAM (lib/gateAge.ts), and deliberately as a SIBLING of the
    // country read inside the existing Promise.all rather than inside it: the
    // viewer is resolved ONCE per request, so this is +1 read per REQUEST and
    // exactly zero reads per feed item. `lib/mediaEligibility.ts:447` already
    // treats a null age as "withhold every age-restricted item", so the
    // contradiction and the outage both land on the answer that path is built
    // for, and no statement is made to the viewer about either.
    (async () => {
      try {
        viewerAge = ageForFailClosedFilter(await resolveGateAge(sc, user.id));
      } catch { /* non-fatal — null already means withhold */ }
    })(),
  ]);

  if (watchFailed.has("user_follows")) { sendError(res, "degraded_unavailable", "Could not load who you follow. Please try again."); return; } if (!useFrozenWatch && feedType === "following" && followedCreatorIds.size === 0) { // census-media §47: an unread follow graph is not "caught up"
    res.json({ items: [], nextCursor: null, sessionId });
    return;
  }

  // ── Fetch candidates ───────────────────────────────────────────────────────
  // Keep the supplied Roam slate stable for the lifetime of a cursor.
  const candidateLimit = Math.min(limit * 5, 200); const choices = feedType === "for_you" ? await choicesForRecommendations(sc, user.id) : undefined;

  // NOTE: These select strings compose constants and are intentionally
  // not static literals — they are listed in UNRESOLVED_ALLOWLIST in
  // checkWritePathColumns.ts. All columns are verified against the live schema.
  let page: MediaCandidate[];
  let nextCursor: string | null;
  const stage24Features = new Map<string, Record<string, number>>();
  let rankedResults: MediaRankedItem<RankingMediaFeedItem>[] = [];
  let storeRanking = false;
  if (useFrozenWatch && (feedType === "following" || frozen)) {
    try {
      const viewer: ViewerCtx = { viewerUserId: user.id, followedCreatorIds, feedType, viewerCountry, viewerAge, choices,
        viewerTripIds: feedType === "following" ? await loadViewerTripIds(sc, user.id) : undefined };
      ({ page, nextCursor } = await readCatalogPage(sc, scope, frozen, limit, viewer, feedType === "following" ? "following" : "videos"));
    } catch (err) {
      req.log.warn({ err }, "Watch catalog unavailable");
      sendError(res, "degraded_unavailable", "Could not load this view. Please try again.");
      return;
    }
  } else {
  const watchViewerTripIds = feedType === "following" ? await loadViewerTripIds(sc, user.id) : undefined;
  let eligible: MediaCandidate[];
  let candidates: MediaCandidate[];
  if (useFrozenWatch) {
    try {
      const catalog = await readCatalogPage(sc, scope, null, Infinity, {
        viewerUserId: user.id, followedCreatorIds, feedType, viewerCountry, viewerAge, choices,
      }, "videos");
      candidates = eligible = catalog.page;
    } catch (err) {
      req.log.warn({ err }, "Watch catalog unavailable");
      sendError(res, "degraded_unavailable", "Could not load this view. Please try again.");
      return;
    }
  } else {
    let query = sc
      .from("posts")
      .select(feedSelect)
      .eq("status", "active")
      // Watch feed is video-only: never surface image-only posts to a video renderer.
      .eq("has_video", true)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(candidateLimit);

    // Visibility constraint
    if (feedType === "for_you") {
      query = query.eq("visibility", "public");
    } else if (feedType === "following") {
      // Following feed: public OR private posts from followed creators
      query = query.in("author_id", [...followedCreatorIds]);
    }

    // Note: geo_restriction and age_restriction_* columns are not present in the
    // live schema yet — filterEligibleMediaCandidates skips those gates when the
    // fields are absent (fail-open for now).


    // Apply cursor filter for stable pagination
    if (cursor) {
      query = applyCursorFilter(query, cursor);
    }

    const { data: rawCandidates, error: fetchError } = await query;
    if (fetchError) {
      req.log.error({ err: fetchError }, "media/feed candidates query failed");
      sendError(res, "db_error", fetchError.message);
      return;
    }

    candidates = (await withPlaceWords(sc, (rawCandidates as MediaCandidate[]) ?? [], user.id)).map((row) => postRowForViewer(row, user.id)); // a hidden place: no place from here on, so its town does not decide its rank either

    // ── Eligibility filter ─────────────────────────────────────────────────────
    // See the grid path above: trip membership gates trip_only items, which only
    // the following feed can reach, so for_you skips the query. Once per request.
    const { eligible: admitted, blockFetchFailed, failedSource: watchGateSource, softFailedSources: watchSoftFailed } = await filterEligibleMediaCandidates(
      candidates,
      { viewerUserId: user.id, feedType, followedCreatorIds, viewerCountry, viewerAge, viewerTripIds: watchViewerTripIds, choices },
      sc,
    ); for (const src of watchSoftFailed ?? []) watchFailed.note(src); // census-media §47: a mute or hide gate that was OFF is named

    if (blockFetchFailed) {
      req.log.warn({ userId: user.id }, "media/feed: block-state unknown — returning empty feed");
      res.json({ items: [], nextCursor: null, sessionId, failedSources: [watchGateSource ?? "blocks"] }); // census-media §47: fail-closed AND said — not "nothing to watch"
      return;
    }

    eligible = admitted;
  }

  // ── Mutes (load separately for ranking context) ────────────────────────────
  // Note: mutes are already applied in filterEligibleMediaCandidates.
  // Load the viewer's interest tags for ranking.
  let interestTags = new Set<string>();
  try {
    const { data: prefRow, error: prefErr } = await sc
      .from("compass_user_preferences")
      .select("interests")
      .eq("user_id", user.id)
      .maybeSingle(); if (prefErr) watchFailed.note("compass_user_preferences", prefErr); // census-media §47: ranked without the interest term, and that is said
    const interests: string[] = (prefRow as any)?.interests ?? [];
    interestTags = new Set(interests.map((t: string) => t.toLowerCase()));
  } catch (err) { watchFailed.note("compass_user_preferences", err); }

  // ── Seen IDs (for fatigue penalty) ────────────────────────────────────────
  // Only observed impressions count as seen. A serve, completion or qualified
  // view is not a second exposure and must not multiply fatigue.
  const seenIds = new Set<string>();
  try {
    const { data: seenRows, error: seenErr } = await sc
      .from("rank_events")
      .select("item_id")
      .eq("user_id", user.id)
      .eq("surface", "watch_feed")
      .eq("event_type", "watch_impression")
      .gte("served_at", new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString())
      .limit(500); if (seenErr) watchFailed.note("rank_events", seenErr); // census-media §47: ranked without the seen penalty, and that is said
    for (const r of (seenRows as any[]) ?? []) seenIds.add(r.item_id as string);
  } catch (err) { watchFailed.note("rank_events", err); }

  // ── Load media ranking flags + signals ────────────────────────────────────
  const [mediaFlags, mediaSignalsMap, creatorSignalsMap, placeAffinities] = await Promise.all([
    loadMediaRankingFlags(sc),
    batchMap(eligible.map(c => c.id), ids => loadMediaSignals(sc, ids)),
    batchMap([...new Set(eligible.map(c => c.author_id).filter(Boolean))], ids => loadCreatorSignals(sc, ids)),
    // Build place-affinity map so scoreCandidate can fire the ×1.15 boost for
    // places the viewer has visited ≥ PLACE_ENGAGEMENT_BOOST_THRESHOLD times.
    buildPlaceAffinities(sc, user.id, nowMs),
  ]);

  // ── Load featured-by-Portava status for ranking boost ────────────────────
  // Non-fatal: if the table doesn't exist or query fails, all items get null.
  const featuredMap = new Map<string, { featuredAt: string; category: string }>();
  if (mediaFlags.featuredBoostEnabled && eligible.length > 0) {
    try {
      const sevenDaysAgo = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();
      for (let start = 0; start < eligible.length; start += 64) {
      const { data: featuredRows, error: featuredErr } = await sc
        .from("portava_featured")
        .select("post_id, category, featured_at")
        .eq("status", "live")
        .in("post_id", eligible.slice(start, start + 64).map(c => c.id))
        .gte("featured_at", sevenDaysAgo); if (featuredErr) watchFailed.note("portava_featured", featuredErr); // census-media §47: the boost is skipped, and that is said
      for (const r of (featuredRows as any[]) ?? []) {
        featuredMap.set(r.post_id as string, { featuredAt: r.featured_at as string, category: r.category as string });
      }
      }
    } catch (err) { watchFailed.note("portava_featured", err); /* non-fatal: ranking boost skipped */ }
  }

  // ── Pre-load bucket counts for novelty ranking (no per-post DB lookups) ─────
  const uniquePlaceIds = [...new Set(
    eligible.map((c) => (c as any).canonical_place_id as string | null).filter(Boolean) as string[],
  )];
  const bucketCountsMap = await batchMap(uniquePlaceIds, ids => loadBucketMap(sc, ids));

  // ── Batch stamp counts for ranking likeCount signal ──────────────────────
  // posts.like_count is no longer updated by the unified stamp write path;
  // derive likeCount from content_stamps (lib/postStamps.ts) instead so
  // ranking signals stay in sync with the actual stamp table.
  // census-media §47: EXACT — the rows read whole, by key. One unbounded read
  // here was cut at 1,000 rows across up to 200 candidates, so busy posts were
  // under-ranked in silence; and a post with no stamp row fell back to the stale
  // posts.like_count. Now: an exact count per candidate (0 when it has none) or,
  // when content_stamps cannot be read, NO like term at all (null) — never the
  // cached counter — with content_stamps named in failedSources.
  const rankingAuthors = new Map(eligible.map(c => [c.id, c.author_id])); const rankingStampCounts = await batchMap(eligible.map(c => c.id), async ids => // without the author's own stamp: nobody lifts their own post
    known(await countPostStampers(sc, ids, rankingAuthors), watchFailed, "content_stamps") ?? new Map<string,number>());

  // ── Build ranking candidates (merge DB signals into candidate shape) ────────
  const rankCandidates: RankingMediaFeedItem[] = eligible.map((c) => {
    const mediaSig   = mediaSignalsMap.get(c.id) ?? {};
    const creatorSig = creatorSignalsMap.get(c.author_id) ?? {};
    const featuredEntry = featuredMap.get(c.id);
    const rawBuckets = (c as any).post_buckets;
    return {
      id:       c.id,
      kind:     "post" as const,
      createdAt: c.created_at,
      authorId: c.author_id,
      city:     (c as any).location_city ?? null,
      category: (c as any).category ?? null,
      tags:     Array.isArray(c.tags) ? c.tags.map((t: string) => t.toLowerCase()) : [],
      likeCount:  rankingStampCounts.get(c.id) ?? null, // census-media §47: exact, or no term — never posts.like_count
      joinCount:  0,
      featuredAt: featuredEntry?.featuredAt ?? null,
      featuredByPortava: featuredEntry?.category ?? null,
      // Novelty / coverage bucket signals
      canonicalPlaceId: (c as any).canonical_place_id ?? null,
      // placeId drives the ×1.15 place-affinity boost in portavaRank.scoreCandidate;
      // use the same canonical_place_id so affinity signals route to the same key.
      placeId: (c as any).canonical_place_id ?? null,
      postBuckets: Array.isArray(rawBuckets) ? rawBuckets : null,
      ...mediaSig,
      ...creatorSig,
    };
  });

  // ── Session creator impressions (for per-session fatigue) ─────────────────
  // Load how many times this viewer has seen each creator already in this
  // session so the fatigue layer can deprioritise over-represented creators.
  // Only executed when the fatigue flag is on and a sessionId exists.
  const creatorImpressions = new Map<string, number>();
  if (sessionId && mediaFlags.creatorFatigueEnabled) {
    try {
      // census-media §47: WHOLE, by key (a long session past 1,000 rows was cut); an unread one is named, and the page is ranked without session fatigue.
      const sessionRead = await readWhole<any>((after, size) => afterKey(
        sc
          .from("rank_events")
          .select("id, item_id", { count: "exact" })
          .eq("user_id", user.id)
          .eq("session_id", sessionId)
          .eq("surface", "watch_feed").eq("event_type", "watch_impression").order("id", { ascending: true }).limit(size), "id", after), (r) => String(r.id));
      if (!sessionRead.ok) watchFailed.note("rank_events", sessionRead.error);
      const sessionRows = sessionRead.ok ? sessionRead.value : [];
      // Map item_id → author_id using the already-loaded eligible candidates.
      const itemToAuthor = new Map<string, string>(
        eligible.map((c) => [c.id, c.author_id]).filter(([, aid]) => Boolean(aid)) as [string, string][],
      );
      for (const r of (sessionRows as any[]) ?? []) {
        const authorId = itemToAuthor.get(r.item_id as string);
        if (authorId) {
          creatorImpressions.set(authorId, (creatorImpressions.get(authorId) ?? 0) + 1);
        }
      }
    } catch (err) { watchFailed.note("rank_events", err); }
  }
  const mediaSession: MediaSessionState = { creatorImpressions };

  // ── Rank via MediaFeedRankingService ───────────────────────────────────────
  storeRanking = mediaFlags.rankingEnabled && !watchStage24;
  rankedResults = watchStage24 ? [] : rankMediaFeed({ // census-media §34 (F2): ON = the §24 stage orders the page below; OFF (the seed) = exactly today
    candidates: rankCandidates,
    viewer: {
      userId:       user.id,
      followedIds:  followedCreatorIds,
      interestTags,
      seenIds,
      placeAffinities,
    },
    mode:         feedType === "for_you" ? "for_you" : "following",
    sessionState: mediaSession,
    flags:        mediaFlags,
    bucketCounts: bucketCountsMap, boostWithheldAuthors: await loadBoostLiftWithheld(sc, mediaBoostLiftAuthors(rankCandidates, mediaFlags, undefined, nowMs)).then((held) => withPostLiftSwitchedOff(sc, held, rankCandidates.map((one) => one.authorId))), // lead ruling D-24c: a messaging-restricted author (or one whose state cannot be read) gets no boost lift
  });

  // Map ranked IDs back to candidate rows
  const candidateById = new Map(eligible.map((c) => [c.id, c]));
  const capped = watchStage24 ? await orderWatchCandidatesByStage24(sc, { viewerId: user.id, viewerCountry, followedCreatorIds, viewerTripIds: watchViewerTripIds }, eligible, nowMs, stage24Features) : rankedResults
    .map((r) => candidateById.get(r.item.id))
    .filter((c): c is MediaCandidate => c !== undefined);

  // ── Private-account guard ─────────────────────────────────────────────────
  // Applied after ranking so scoring is unaffected. PROFILE_COLUMNS already
  // includes is_private; read from the joined profiles data to skip an extra
  // round-trip.
  const cappedSafe = useFrozenWatch ? capped : await excludePrivateAuthorPosts(capped, user.id, sc, { profilesKey: "profiles" });

  // ── Apply limit + compute next cursor ─────────────────────────────────────
  // IMPORTANT: The cursor must advance past ALL candidates fetched in this
  // round (DB order), NOT the last item served (ranking order). Ranking
  // re-orders candidates within the fetched window, so using the last *served*
  // item's DB position as the cursor would cause page 2 to re-fetch (and
  // potentially re-serve) items that were fetched but ranked lower this round.
  //
  // Correct contract: nextCursor points to the DB position of the last
  // candidate fetched. The next page query starts after that position,
  // ensuring zero overlap with any item fetched in this round.
  const ranked =
    useRoamOrder
      ? await orderLiveForYou(
          sc,
          user.id,
          cappedSafe,
          nowMs,
          sessionId,
          city,
          trip,
        )
      : cappedSafe, ordered = choices ? liftLanguages(ranked, (row) => row["original_language"], choices) : ranked;
  const snapshot =
    (useFrozenWatch && ordered.length > limit
      ? await watchSlate(
          sc,
          user.id,
          scope,
          null,
          ordered.map((c) => c.id),
        )
      : null);
  const segment = snapshot
    ? await readCatalogPage(sc,scope,snapshot,limit,{viewerUserId:user.id,followedCreatorIds,feedType,viewerCountry,viewerAge,choices},"videos")
    : null;
  page = segment?.page ?? ordered.slice(0, limit);
  // Use the last RAW CANDIDATE (by DB order) as the cursor anchor so the
  // next page begins after all candidates evaluated this round.
  const lastFetched = candidates[candidates.length - 1];
  nextCursor = useFrozenWatch
    ? (segment?.nextCursor ?? null)
    : lastFetched && candidates.length >= candidateLimit
      ? encodeCursor({ created_at: lastFetched.created_at, id: lastFetched.id })
      : null;
  }
  // ── Hydration ──────────────────────────────────────────────────────────────
  // Batch-fetch viewer state for all page items
  const pageIds = page.map((c) => c.id);
  const authorIds = page.map((c) => c.author_id);

  // Batch: saved posts, liked posts, follow state, follow requests, display-name privacy
  const [savedSet, likedSet, pendingFollowSet, allowedRealNameIds] =
    await Promise.all([
      (async () => {
        const s = new Set<string>();
        if (pageIds.length === 0) return s;
        try {
          const { data, error } = await sc
            .from("post_saves")
            .select("post_id")
            .eq("user_id", user.id)
            .in("post_id", pageIds);
          if (error) { watchFailed.note("post_saves", error); return null; } for (const r of (data as any[]) ?? []) s.add(r.post_id as string); // census-media §47: unread is null ("could not check"), never "not saved"
        } catch (err) { watchFailed.note("post_saves", err); return null; }
        return s;
      })(),
      (async () => {
        // Read stamp state from content_stamps (unified write path since Task 3047).
        const s = new Set<string>();
        if (pageIds.length === 0) return s;
        try {
          const { data, error } = await sc
            .from("content_stamps")
            .select("entity_id")
            .eq("user_id", user.id)
            .in("entity_type", POST_STAMP_TYPES)
            .in("entity_id", pageIds);
          if (error) { watchFailed.note("content_stamps", error); return null; } for (const r of (data as any[]) ?? []) s.add(r.entity_id as string); // census-media §47: unread is null, never "not stamped"
        } catch (err) { watchFailed.note("content_stamps", err); return null; }
        return s;
      })(),
      (async () => {
        const s = new Set<string>();
        if (authorIds.length === 0) return s;
        try {
          const { data, error } = await sc
            .from("friend_requests")
            .select("recipient_id")
            .eq("requester_id", user.id)
            .eq("status", "pending")
            .in("recipient_id", authorIds);
          if (error) { watchFailed.note("friend_requests", error); return null; } for (const r of (data as any[]) ?? []) s.add(r.recipient_id as string); // census-media §47: unread is null, never "no request"
        } catch (err) { watchFailed.note("friend_requests", err); return null; }
        return s;
      })(),
      nameVisibilitySet(sc, authorIds),
    ]);

  const supabaseUrl = process.env.SUPABASE_URL ?? "";
  // API base URL for relay URLs (relative when empty — works in all environments).
  const apiBaseUrl = process.env.API_BASE_URL ?? "";

  // ── Stamp-it, like, save and comment counts ───────────────────────────────
  // census-media §47. Each is EXACT and LIVE, or it is null:
  //   stampItCount  media_stamp_reactions per post
  //   likeCount     people who stamped the post, here or on its page (lib/postStamps.ts)
  //   saveCount     post_saves per post — NOT the cached posts.save_count, which
  //                 POST /media/:id/save (this tab's own save) never maintained
  //   commentCount  non-deleted posts_comments per post — NOT the cached comment_count
  // The two old reads fetched one row per stamp / reaction with no bound, so
  // PostgREST cut a busy page at 1,000 rows and the counts were undercounted in
  // silence; they sat in `try { … } catch { /* non-fatal */ }`, which a resolved
  // error never reaches, so an outage read as 0. countRowsPerId reads the rows
  // whole, by key; a count it cannot read is null on every item and its table is
  // named in failedSources. (PostgREST has no per-row GROUP BY for the JS client,
  // which is why the rows are read rather than counted server-side.)
  const [stampItRead, likeRead, saveCountRead, commentCountRead] = await Promise.all([
    countRowsPerId(sc, "media_stamp_reactions", "post_id", pageIds),
    countPostStampers(sc, pageIds),
    countRowsPerId(sc, "post_saves", "post_id", pageIds),
    countRowsPerId(sc, "posts_comments", "post_id", pageIds, (q: any) => q.is("deleted_at", null)),
  ]);
  const stampCountMap = known(stampItRead, watchFailed, "media_stamp_reactions");
  const mediaLikeCountMap = known(likeRead, watchFailed, "content_stamps");
  const liveSaveCountMap = known(saveCountRead, watchFailed, "post_saves");
  const liveCommentCountMap = known(commentCountRead, watchFailed, "posts_comments");
  const countOf = (m: Map<string, number> | null, id: string) => (m ? (m.get(id) ?? 0) : null);

  // ── Linked entity resolution ───────────────────────────────────────────────
  const linkedEntityMap = await resolveLinkedEntities(page, user.id, sc, watchFailed); // census-media §47: an unread linked entity is named

  // Re-fetch featured map for the final page (may differ from ranking-time map)
  // so the hydrated items carry featuredByPortava for client-side badge display.
  const pageFeaturedMap = new Map<string, string>();
  if (pageIds.length > 0) {
    try {
      const { data: pfRows, error: pfErr } = await sc
        .from("portava_featured")
        .select("post_id, category")
        .eq("status", "live")
        .in("post_id", pageIds); if (pfErr) watchFailed.note("portava_featured", pfErr); // census-media §47: an omitted badge over an unread table is named
      for (const r of (pfRows as any[]) ?? []) {
        pageFeaturedMap.set(r.post_id as string, r.category as string);
      }
    } catch (err) { watchFailed.note("portava_featured", err); /* non-fatal: badge omitted — and said */ }
  }

  // ── Hidden-Gem location protection (fail-closed) ────────────────────────────
  const feedGemCtx = await loadFeedGemContext(sc, page, req.log);

  const items: MediaFeedItem[] = page.map((c) => {
    const postMedia = Array.isArray(c.post_media) ? c.post_media : [];
    const featuredCategory = pageFeaturedMap.get(c.id) ?? null;
    return hydrateMediaFeedItem({
      // census-media §47: exact, live counts read above, or null (unread) — never 0 for a failure, never a cached column.
      row: {
        ...c,
        stamp_it_count: countOf(stampCountMap, c.id),
        stamp_like_count: countOf(mediaLikeCountMap, c.id),
        save_count: countOf(liveSaveCountMap, c.id),
        comment_count: countOf(liveCommentCountMap, c.id),
        featured_by_portava: featuredCategory,
      },
      sourceType: "post",
      viewerUserId: user.id,
      allowedRealNameIds,
      savedPostIds: savedSet, // null when post_saves could not be read
      likedPostIds: likedSet, // null when content_stamps could not be read
      followedCreatorIds,
      pendingFollowRequestIds: pendingFollowSet, // null when friend_requests could not be read
      postMedia,
      useSignedUrls: true,
      supabaseUrl,
      apiBaseUrl,
      linkedEntity: linkedEntityMap.get(c.id) ?? null,
      resolvedLocation: protectedFeedLocation(c, feedGemCtx, user.id), ...(feedType === "for_you" && c.author_id !== user.id ? { feedback: feedbackOf(c.category, c.content) } : {}), // Following and one's own are never left out, so nothing is offered there
    });
  });

  // ── Persist served items (not observed views) ──────────────────────────────────────
  await (async () => {
    try {
      if (items.length === 0) return;
      const servedAt = new Date(nowMs).toISOString();
      // Build a lookup of ranking features by item id for impression logging
      const rankedById = new Map(rankedResults.map((r) => [r.item.id, r]));
      const impressionRows = items.map((item, idx) => {
        const rankedItem = rankedById.get(item.id);
        return {
          user_id:    user.id,
          item_id:    item.id,
          item_kind:  "post",
          position:   idx,
          features:   rankedItem?.features ?? stage24Features.get(item.id) ?? {},
          outcome:    "impression",
          served_at:  servedAt,
          surface:    "watch_feed",
          session_id: sessionId,
        };
      });
      // Inspect the returned error. A PostgREST rejection RESOLVES with
      // { error } rather than throwing, so the surrounding catch never sees it
      // and a rejected batch of watch-feed impressions would vanish silently —
      // the same defect fixed in rankLog and rankingAnalytics.
      const { error: impressionErr } = await sc.from("rank_events").insert(impressionRows);
      if (impressionErr) {
        watchFailed.note("rank_events", impressionErr);
        req.log.warn(
          { err: impressionErr, surface: "watch_feed", count: impressionRows.length },
          "media/feed: rank_events impression insert rejected",
        );
      }

      // Store ranking snapshots for "Why This?" (fire-and-forget with warning on failure)
      if (storeRanking) {
        const pageRanked = page.map((c) => rankedById.get(c.id)).filter(
          (r): r is NonNullable<typeof r> => r !== undefined,
        );
        storeRankingSnapshots(sc, user.id, sessionId, "watch_feed", pageRanked)
          .catch((e) => req.log.warn({ err: e }, "media/feed: ranking snapshot write failed"));
      }
    } catch (err) {
      watchFailed.note("rank_events", err);
      // Never breaks the feed. This covers THROWN failures only; a PostgREST
      // rejection resolves with { error } and is handled at the insert above.
      req.log.warn({ err }, "media/feed: impression logging threw");
    }
  })();

  // ── Analytics (fire-and-forget) ────────────────────────────────────────────
  recordMediaEvent("feed_served", {
    viewer_id:  user.id,
    feed_type:  feedType,
    mode:       "watch",
    surface:    "watch_feed",
    session_id: sessionId,
  }, sc);

  res.json({ items, nextCursor, sessionId, ...watchFailed.body() });
}));

// ── GET /api/media/:id ────────────────────────────────────────────────────────

router.get("/media/:id", asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control","private, no-store");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  const { id } = req.params;
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    sendError(res, "invalid_payload", "Invalid media id");
    return;
  }

  const { data: found, error } = await sc
    .from("posts")
    .select(`${FEED_POST_COLUMNS}, post_media(${POST_MEDIA_COLUMNS}), profiles!author_id(${PROFILE_COLUMNS})`)
    .eq("id", id)
    .maybeSingle();

  if (error) {
    req.log.error({ err: error }, "media/:id query failed");
    sendError(res, "db_error", error.message);
    return;
  }
  if (!found) {
    sendError(res, "not_found", "Media item not found");
    return;
  }

  const [row] = await withPlaceWords<any>(sc, [found], user.id), authorId = (row as any).author_id as string | undefined; const singleFailed = new FailedSources(req.log, "media item"); // census-media §47: every read below that fails is named in failedSources

  // ── Resolve relationship BEFORE eligibility ────────────────────────────────
  // Eligibility for private-profile posts depends on whether the viewer follows
  // the author. Load follow state first so we can pass the correct feedType and
  // followedCreatorIds into the eligibility filter.
  const [viewerFollowsAuthor, savedSet, likedSet, pendingFollowSet, allowedRealNameIds] =
    await Promise.all([
      // Does viewer follow author?
      (async (): Promise<boolean | null> => {
        if (!authorId) return false;
        try {
          const { data, error } = await sc
            .from("user_follows")
            .select("following_id")
            .eq("follower_id", user.id)
            .eq("following_id", authorId)
            .maybeSingle();
          if (error) { singleFailed.note("user_follows", error); return null; } return Boolean(data); // census-media §47: unread is null, never "not following"
        } catch (err) { singleFailed.note("user_follows", err); return null; }
      })(),
      (async () => {
        const s = new Set<string>();
        try {
          const { data, error } = await sc.from("post_saves").select("post_id").eq("user_id", user.id).eq("post_id", id); if (error) { singleFailed.note("post_saves", error); return null; } // §47: null, never "not saved"
          if ((data as any[])?.length) s.add(id);
        } catch (err) { singleFailed.note("post_saves", err); return null; }
        return s;
      })(),
      (async () => {
        // Read stamp state from content_stamps (unified write path since Task 3047).
        const s = new Set<string>();
        try {
          const { data, error } = await sc.from("content_stamps").select("entity_id").eq("user_id", user.id).in("entity_type", POST_STAMP_TYPES).eq("entity_id", id); if (error) { singleFailed.note("content_stamps", error); return null; } // §47
          if ((data as any[])?.length) s.add(id);
        } catch (err) { singleFailed.note("content_stamps", err); return null; }
        return s;
      })(),
      (async () => {
        const s = new Set<string>();
        try {
          if (authorId) {
            const { data, error } = await sc.from("friend_requests").select("recipient_id").eq("requester_id", user.id).eq("recipient_id", authorId).eq("status", "pending"); if (error) { singleFailed.note("friend_requests", error); return null; } // §47
            if ((data as any[])?.length) s.add(authorId);
          }
        } catch (err) { singleFailed.note("friend_requests", err); return null; }
        return s;
      })(),
      nameVisibilitySet(sc, authorId ? [authorId] : []),
    ]);

  const followedIds = viewerFollowsAuthor && authorId
    ? new Set<string>([authorId])
    : new Set<string>();

  // Eligibility: honour actual relationship context.
  // A post by a private-profile author that the viewer follows must pass
  // "following" eligibility (not "for_you" which requires public visibility).
  const candidate = row as MediaCandidate;
  const opens = await readPostAccess(sc, user.id, row as any); // the question of the post's own page: the crew of a trip need not follow the author, and nobody opens the post of a suspended account
  if (opens === "closed") { sendError(res, "not_found", "Media item not found"); return; } if (opens === "unreadable") { sendError(res, "degraded_unavailable", "Could not check whether you can see this item. Please try again."); return; }
  const singleItemFeedType = viewerFollowsAuthor || authorId === user.id || (row as any).visibility === "trip_only" ? "following" : "for_you"; // one's own item opens whatever its audience, and nobody follows themselves
  // The visibility gate fails closed on a trip_only item when viewerTripIds is absent. It does not ask for one's own item, so a failing trip read must not close that.
  const singleItemViewerTripIds = singleItemFeedType === "following" && authorId !== user.id
    ? await loadViewerTripIds(sc, user.id).catch((err) => { req.log.warn({ err, id }, "media item: the viewer's trips could not be read"); return null; })
    : undefined;
  if (singleItemViewerTripIds === null) { sendError(res, "degraded_unavailable", "Could not check whether you can see this item. Please try again."); return; }
  const { eligible, blockFetchFailed } = await filterEligibleMediaCandidates(
    [candidate],
    {
      viewerUserId: user.id,
      feedType: singleItemFeedType,
      followedCreatorIds: singleItemFeedType === "following" && authorId ? new Set<string>([authorId]) : followedIds,
      viewerTripIds: singleItemViewerTripIds,
    },
    sc,
  );

  if (blockFetchFailed || (eligible.length === 0 && viewerFollowsAuthor === null)) { sendError(res, "degraded_unavailable", "Could not check whether you can see this item. Please try again."); return; } if (eligible.length === 0) { // census-media §47: an unread gate or follow is not "not found"
    sendError(res, "not_found", "Media item not found");
    return;
  }

  // ── Private-account guard ─────────────────────────────────────────────────
  // filterEligibleMediaCandidates does NOT know about `profiles.is_private` —
  // it gates blocks, mutes, suspension, status, post_status, publish_at,
  // visibility and moderation, and nothing else. The private-account rule lives
  // in lib/privacyFilter.excludePrivateAuthorPosts, and BOTH sibling readers of
  // this same row shape apply it: the grid feed (mode=grid) and the Watch feed
  // (GET /media/feed). This reader did not, so a private account's
  // visibility='public' post — its media, caption and coarse location — was
  // served in full to any authenticated non-follower who had the id (a share
  // link, a stamp, a notification deep link). The joined `profiles` row already
  // carries is_private, so this costs no extra round trip.
  const singleItemSafe = await excludePrivateAuthorPosts(
    [row as any],
    user.id,
    sc,
    { profilesKey: "profiles" },
  );
  if (singleItemSafe.length === 0 && viewerFollowsAuthor === null) { sendError(res, "degraded_unavailable", "Could not check whether you can see this item. Please try again."); return; } if (singleItemSafe.length === 0) { // §47
    sendError(res, "not_found", "Media item not found");
    return;
  }

  const postMedia = Array.isArray((row as any).post_media) ? (row as any).post_media : [];

  // Fetch stamp-it count and like count (content_stamps) for this single item
  // census-media §47: four EXACT HEAD counts (the row reads they replace were cut at 1,000 rows), LIVE (save/comment were the cached columns), each null and named when unread.
  const [stampItN, likeN, saveN, commentN] = await Promise.all([
    exactCount(sc.from("media_stamp_reactions").select("post_id", { count: "exact", head: true }).eq("post_id", id)),
    countPostStamps(sc, [id]),
    exactCount(sc.from("post_saves").select("post_id", { count: "exact", head: true }).eq("post_id", id)),
    exactCount(sc.from("posts_comments").select("post_id", { count: "exact", head: true }).eq("post_id", id).is("deleted_at", null)),
  ]);
  const singleStampCount = known(stampItN, singleFailed, "media_stamp_reactions"); const singleLikeCount = known(likeN, singleFailed, "content_stamps");
  const singleSaveCount = known(saveN, singleFailed, "post_saves"); const singleCommentCount = known(commentN, singleFailed, "posts_comments");
  // (A count of 0 here is measured; null is "could not be read".)

  // Resolve linked entity (event or trip) for the single item
  const singleLinkedEntityMap = await resolveLinkedEntities([row as any], user.id, sc, singleFailed);

  // Hidden-Gem location protection for the single item (fail-closed).
  const singleGemCtx = await loadFeedGemContext(sc, [row as any], req.log);

  const item = hydrateMediaFeedItem({
    row: { ...(row as any), stamp_it_count: singleStampCount, stamp_like_count: singleLikeCount, save_count: singleSaveCount, comment_count: singleCommentCount },
    sourceType: "post",
    viewerUserId: user.id,
    allowedRealNameIds,
    savedPostIds: savedSet,
    likedPostIds: likedSet,
    followedCreatorIds: followedIds, followStateUnknown: viewerFollowsAuthor === null, // census-media §47
    pendingFollowRequestIds: pendingFollowSet,
    postMedia,
    useSignedUrls: true,
    supabaseUrl: process.env.SUPABASE_URL ?? "",
    apiBaseUrl: process.env.API_BASE_URL ?? "",
    linkedEntity: singleLinkedEntityMap.get((row as any).id) ?? null,
    resolvedLocation: protectedFeedLocation(row as any, singleGemCtx, user.id),
  });

  res.json({ item, ...singleFailed.body() });
}));

// ── POST /api/media/:id/view ──────────────────────────────────────────────────

router.post("/media/:id/view", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  // Feature flag gate
  if (!(await isFlagEnabled(sc, "MEDIA_RANKING_ENABLED"))) {
    // Silently accept but don't count (graceful degradation)
    res.json({ counted: false });
    return;
  }

  const { id } = req.params;
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    sendError(res, "invalid_payload", "Invalid media id");
    return;
  }

  const parsed = viewBodySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const { type, watchedMs, sessionId, eventId } = parsed.data;

  // Reject off-screen / preload signals by checking minimum thresholds
  if (type === "qualified_view" && (watchedMs == null || watchedMs < QUALIFIED_VIEW_MIN_MS)) {
    res.json({ counted: false });
    return;
  }
  if (type === "completion" && (watchedMs == null || watchedMs < COMPLETION_VIEW_MIN_MS)) {
    res.json({ counted: false });
    return;
  }

  // Self-view rejection: verify the post exists and check authorship
  const { data: postRow, error: postErr } = await sc
    .from("posts")
    .select("id, author_id, status, visibility, post_status, trip_id")
    .eq("id", id)
    .maybeSingle();

  if (postErr || !postRow) { if (postErr) { req.log.error({ err: postErr }, "media/view: post read failed"); sendError(res, "db_error", postErr.message); return; } // census-media §47: an unread post is not "not found"
    sendError(res, "not_found", "Media item not found");
    return;
  }

  // Reject self-refresh
  if ((postRow as any).author_id === user.id) {
    res.json({ counted: false });
    return;
  }

  // Basic post eligibility
  const status = (postRow as any).status;
  const postStatus = (postRow as any).post_status;
  if (status !== "active" || (postStatus && postStatus !== "published")) {
    res.json({ counted: false });
    return;
  }

  // A supplied id is not proof of audience. Check current blocks, post
  // audience and current author restrictions before recording an observation.
  try {
    const pair = await readPairExclusion(sc, user.id, postRow.author_id);
    if (!pair.ok) throw new Error("access unavailable");
    if (isExcluded(pair, postRow.author_id)) {
      sendError(res, "not_found", "Media item not found"); return;
    }
    const visibleAuthors = await filterCurrentPostAuthors(sc, user.id, [postRow], { throwOnUnavailable: true });
    if (!visibleAuthors.length) { sendError(res, "not_found", "Media item not found"); return; }
    const visibility = postRow.visibility;
    let allowed = visibility === "public";
    if (visibility === "followers_only") {
      const follow = await sc.from("user_follows").select("following_id")
        .eq("follower_id", user.id).eq("following_id", postRow.author_id).maybeSingle();
      if (follow.error) throw new Error("access unavailable");
      allowed = !!follow.data;
    } else if (visibility === "trip_only") {
      allowed = !!postRow.trip_id && await isLiveTripMember(sc, postRow.trip_id, user.id);
    }
    // private is owner-only; self views were already rejected above. Unknown
    // visibility never grants access. Following does not grant private access.
    if (!allowed) { sendError(res, "not_found", "Media item not found"); return; }
  } catch {
    sendError(res, "degraded_unavailable", "Could not check access to this item. Please try again."); return;
  }

  // Old clients without a stable event identity cannot be safely retried. They
  // remain non-fatal but explicitly uncounted; no guessed session or clock key.
  if (!sessionId || !eventId) {
    res.json({ counted: false, stored: false, reason: "view_identity_required" }); return;
  }
  const receipt = await writeMediaViewReceipt(sc, {
    viewerId: user.id, itemId: id, type, watchedMs, sessionId, eventId,
  });
  if (receipt.status === "failed") {
    sendError(res, "degraded_unavailable", "Could not save this view. Please try again."); return;
  }
  if (receipt.status === "conflict") {
    sendError(res, "conflict", "This view identity was already used for a different event."); return;
  }
  if (receipt.status === "unserved") {
    res.json({ counted: false, stored: false, reason: "view_session_unbound" }); return;
  }
  const counted = receipt.status === "inserted";

  // ── Analytics (fire-and-forget) ────────────────────────────────────────────
  if (counted) {
    recordMediaEvent(
      type === "rewatch" ? "rewatch" :
      type === "completion" ? "completion" :
      type === "qualified_view" ? "qualified_view" : "impression",
      {
        media_id:    id,
        post_id:     id,
        viewer_id:   user.id,
        session_id:  sessionId ?? undefined,
        watched_ms:  watchedMs ?? undefined,
        mode:        "watch",
        surface:     "watch_feed",
        is_rewatch:  type === "rewatch",
      },
      sc,
    );
  }

  res.json({ counted, stored: true, duplicate: !counted });
}));

// ── UUID validation helper ─────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve the media kind AND enforce access control:
 *   - The item must be active (status = 'active').
 *   - Neither party may have blocked the other.
 *   - A post opens for whom its own page (GET /posts/:postId) opens.
 *
 * Returns the resolved kind, or null when the item is not found / not accessible.
 */
async function verifyMediaAccess(
  sc: any,
  id: string,
  viewerUserId: string,
): Promise<{ kind: "post"; authorId: string } | { kind: "gem"; submittedBy: string | null } | null | "unreadable"> { // census-media §47: "unreadable" = a read this check needs failed — the caller answers 503, never "not found"
  // ── Try posts first (most common path) ────────────────────────────────────
  const { data: postRow, error: postReadErr } = await sc
    .from("posts")
    .select("id, author_id, status, visibility, trip_id, post_status")
    .eq("id", id)
    .maybeSingle(); if (postReadErr) return "unreadable"; if (postRow && (postRow as any).author_id !== viewerUserId && !isPostPublished(postRow as any)) return null; // not out: its author only, as GET /posts/:postId

  if (postRow && (postRow as any).status === "active") {
    const authorId: string = (postRow as any).author_id;
    const visibility: string = (postRow as any).visibility ?? "public";
    const tripId: string | null = (postRow as any).trip_id ?? null;

    // Block check (both directions) — use count to stay cardinality-safe; treat any error as blocked (fail-closed).
    // census-telegraph T220: the shared pair read (`.limit(1)`, so a mutual
    // block's two rows are as safe as the count was); a returned error, a thrown
    // read and a non-list answer are all `ok: false`.
    const pair = await readPairExclusion(sc, viewerUserId, authorId);
    if (!pair.ok) return "unreadable"; if (isExcluded(pair, authorId)) return null; // §47: still refused when unread — as "could not check", not "not found"

    // Visibility check, as on the post's own page (lib/postVisibility.ts): a private
    // post is its author's alone, one for followers needs a follow. It used to be a
    // follow for "private" and nothing for "followers_only", so a follower read the
    // comments of a private post, and everybody those of a post for followers.
    if (visibility === "private" && authorId !== viewerUserId) return null;
    if (visibility === "followers_only" && authorId !== viewerUserId) {
      const { data: followRow, error: followErr } = await sc
        .from("user_follows")
        .select("follower_id")
        .eq("follower_id", viewerUserId)
        .eq("following_id", authorId)
        .maybeSingle();
      if (followErr) return "unreadable"; if (!followRow) return null;
    }

    // trip_only posts require accepted trip membership (viewer or author)
    if (visibility === "trip_only" && authorId !== viewerUserId) {
      if (!tripId || !(await isLiveTripMember(sc, tripId, viewerUserId))) return null;
    }

    // Private-ACCOUNT gate. The check above is about the POST's own visibility;
    // this is about the AUTHOR'S account. A private account's posts are for
    // approved followers whatever the post says — the platform rule in
    // lib/privacyFilter, which both media feeds apply and this resolver did not.
    // Without it, a stranger holding the id could read a private account's
    // comments and register likes/saves/shares/reactions against its media.
    // Uses the SHARED helper of the post's page rather than a second hand-rolled
    // lookup, so there is one implementation of the rule. It also refuses the posts
    // of an account that is closed or suspended. One profiles read, and none for
    // one's own item.
    if (authorId !== viewerUserId) {
      try {
        if ((await filterCurrentPostAuthors(sc, viewerUserId, [{ author_id: authorId }], { throwOnUnavailable: true })).length === 0) return null;
      } catch { return "unreadable"; }
    }

    return { kind: "post", authorId };
  }

  // ── Try hidden_gems ───────────────────────────────────────────────────────
  const { data: gemRow, error: gemReadErr } = await sc
    .from("hidden_gems")
    .select("id, submitted_by, status, visibility, moderation_status")
    .eq("id", id)
    .maybeSingle(); if (gemReadErr) return "unreadable";

  if (gemRow && (gemRow as any).status === "active" && gemVisibleTo(gemRow as any, viewerUserId)) {
    const submittedBy: string | null = (gemRow as any).submitted_by as string | null;

    // Block check for gems (only when submitted_by is set) — fail-closed on error.
    if (submittedBy && submittedBy !== viewerUserId) {
      // census-telegraph T220: the shared pair read, as for posts above; every
      // failure is `ok: false` and answers "unreadable" (→ 503), a block in
      // either direction answers null (→ not found).
      const pair = await readPairExclusion(sc, viewerUserId, submittedBy);
      if (!pair.ok) return "unreadable"; if (isExcluded(pair, submittedBy)) return null;
    }

    return { kind: "gem", submittedBy };
  }

  return null;
}

// ── POST /api/media/:id/like ──────────────────────────────────────────────────

// Compat wrapper — proxies to content_stamps until mobile clients are migrated.
// New code should use POST /stamps { entityType: 'media', entityId }.
// Preserves verifyMediaAccess (existence + block) and Compass outcome signal parity.
router.post("/media/:id/like", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid media id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  const mediaAccess = await verifyMediaAccess(sc, id, user.id);
  if (mediaAccess === "unreadable") { sendError(res, "degraded_unavailable", "Could not check access to this item. Please try again."); return; } if (!mediaAccess) { sendError(res, "not_found", "Media item not found"); return; } // census-media §47
  // One's own post: as on its own page, which answers for itself (owner decision, 2027-01-02: one stamp, so one rule).
  if (mediaAccess.kind === "post" && mediaAccess.authorId === user.id) {
    const ok = await verifyPostStampAccess(sc, client, user.id, id, res);
    if (!ok) return;
  }
  const { stampCount } = await stampEntity(sc, user.id, mediaAccess.kind === "post" ? "post" : "media", id);
  void linkOutcomeSignal(sc, user.id, id, "liked", "route:media_like");
  // §44 "Stamp" — the telemetry signal, which had no producer anywhere in the
  // tree. `like` has been in the batch allow-list (routes/mediaAnalyticsBatch)
  // and in the client's MediaEventType union since 2039; nothing ever emitted
  // it. The only client consumer of useMediaAnalytics is MediaActionRail, whose
  // recorder only ever fires the eight §45 north-star names, and this handler
  // recorded nothing — so the §44 Stamp funnel read zero by construction, the
  // same shape §9.1 found for hideRate/notInterestedCount. Emitted server-side,
  // beside the share event that already does this, because the STAMP is what
  // this route does: a client emitter would be a second source of truth for an
  // event the server is already the only witness to.
  // Fire-and-forget and MEDIA_ANALYTICS_ENABLED-gated inside recordMediaEvent.
  recordMediaEvent("like", {
    media_id:  id,
    post_id:   id,
    viewer_id: user.id,
    mode:      mediaAccess.kind === "post" ? "watch" : "gems",
    surface:   mediaAccess.kind === "post" ? "watch_feed" : "gems_feed",
  }, sc);
  res.json({ ok: true, stampCount });
}));

// ── POST /api/media/:id/react ─────────────────────────────────────────────────
// Records a "stamp_it" reaction from the Watch feed long-press gesture.
// Uses a dedicated media_stamp_reactions table so it never conflicts with the
// single-reaction-per-user constraint on post_reactions (the ❤️ like row).
// Idempotent: a second stamp_it from the same viewer is silently ignored.
// Only works for posts (not gems — gems have no posts.id FK target).

router.post("/media/:id/react", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid media id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const mediaAccess = await verifyMediaAccess(sc, id, user.id);
  if (mediaAccess === "unreadable") { sendError(res, "degraded_unavailable", "Could not check access to this item. Please try again."); return; } if (!mediaAccess) { sendError(res, "not_found", "Media item not found"); return; } // census-media §47

  if (mediaAccess.kind === "post") {
    const { error } = await sc
      .from("media_stamp_reactions")
      .upsert(
        { post_id: id, user_id: user.id },
        { onConflict: "post_id,user_id", ignoreDuplicates: true },
      );
    if (error) {
      req.log.error({ err: error }, "media_stamp_reactions upsert failed");
      sendError(res, "db_error", error.message);
      return;
    }
  }
  // Gems: no target table — acknowledge silently so the client never retries.

  res.json({ stamped: true, mediaId: id });
}));

// ── DELETE /api/media/:id/like ────────────────────────────────────────────────

// Compat wrapper — proxies to content_stamps until mobile clients are migrated.
// New code should use DELETE /stamps/media/:entityId.
// Asks verifyMediaAccess only for the count: one's own like can be taken back from any item.
router.delete("/media/:id/like", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid media id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  const mediaAccess = await verifyMediaAccess(sc, id, user.id);
  if (mediaAccess === "unreadable") { sendError(res, "degraded_unavailable", "Could not check access to this item. Please try again."); return; } if (!mediaAccess) { await unstampEntity(sc, user.id, "media", id); res.json({ ok: true }); return; } // census-media §47. One's own like goes also from an item that has closed since, without the count: nothing is told about that item
  const { stampCount } = await unstampEntity(sc, user.id, "media", id);
  res.json({ ok: true, stampCount });
}));

// ── POST /api/media/:id/save ──────────────────────────────────────────────────

router.post("/media/:id/save", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid media id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const mediaAccess = await verifyMediaAccess(sc, id, user.id);
  if (mediaAccess === "unreadable") { sendError(res, "degraded_unavailable", "Could not check access to this item. Please try again."); return; } if (!mediaAccess) { sendError(res, "not_found", "Media item not found"); return; } // census-media §47

  if (mediaAccess.kind === "post") {
    const { error } = await sc
      .from("post_saves")
      .upsert(
        { user_id: user.id, post_id: id },
        { onConflict: "user_id,post_id", ignoreDuplicates: true },
      );
    if (error) { req.log.error({ err: error }, "post_saves upsert failed"); sendError(res, "db_error", error.message); return; }
  } else {
    const { error } = await sc
      .from("hidden_gem_saves")
      .upsert(
        { user_id: user.id, gem_id: id },
        { onConflict: "user_id,gem_id", ignoreDuplicates: true },
      );
    if (error) { req.log.error({ err: error }, "hidden_gem_saves upsert failed"); sendError(res, "db_error", error.message); return; }
  }

  // §44 "Save" / §26 "People saved this place" — same gap as `like` above: the
  // event name was allow-listed and never produced. Emitted only AFTER the
  // upsert succeeded, so the count measures saves that happened rather than
  // taps that were attempted.
  recordMediaEvent("save", {
    media_id:  id,
    post_id:   id,
    viewer_id: user.id,
    mode:      mediaAccess.kind === "post" ? "watch" : "gems",
    surface:   mediaAccess.kind === "post" ? "watch_feed" : "gems_feed",
  }, sc);

  const savedCount = mediaAccess.kind === "post" ? await recountPostCounter(sc, id, "save", req.log) : await recountGemSaves(sc, id, req.log); res.json({ saved: true, mediaId: id, saveCount: savedCount.count, ...savedCount.failed.body() }); // census-media §47: the cached save_count now follows this write (it never did); the count is exact, or null and named
}));

// ── DELETE /api/media/:id/save ────────────────────────────────────────────────

router.delete("/media/:id/save", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid media id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const mediaAccess = await verifyMediaAccess(sc, id, user.id);
  if (mediaAccess === "unreadable") { sendError(res, "degraded_unavailable", "Could not check access to this item. Please try again."); return; } if (!mediaAccess) { if (await takeBackOwnSave(sc, user.id, id, req.log)) res.json({ saved: false, mediaId: id }); else sendError(res, "db_error", "The save could not be removed. Please try again."); return; } // census-media §47. One's own save goes also from an item that has closed since, without the count: nothing is told about that item

  if (mediaAccess.kind === "post") {
    const unfiled = await removeFromOwnCollections(sc, user.id, "post", id); if (!unfiled.ok) { req.log.error({ err: unfiled.error }, "collection unfile failed"); sendError(res, "db_error", unfiled.error); return; } const { error } = await sc // a saved post leaves its collections too (lib/collectionUnfile.ts)
      .from("post_saves")
      .delete()
      .eq("user_id", user.id)
      .eq("post_id", id);
    if (error) { req.log.error({ err: error }, "post_saves delete failed"); sendError(res, "db_error", error.message); return; }
  } else {
    const { error } = await sc
      .from("hidden_gem_saves")
      .delete()
      .eq("user_id", user.id)
      .eq("gem_id", id);
    if (error) { req.log.error({ err: error }, "hidden_gem_saves delete failed"); sendError(res, "db_error", error.message); return; }
  }

  const unsavedCount = mediaAccess.kind === "post" ? await recountPostCounter(sc, id, "save", req.log) : await recountGemSaves(sc, id, req.log); res.json({ saved: false, mediaId: id, saveCount: unsavedCount.count, ...unsavedCount.failed.body() }); // census-media §47: as the save above
}));

// ── POST /api/media/:id/share ─────────────────────────────────────────────────

router.post("/media/:id/share", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid media id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  // Gate: MEDIA_SHARES_ENABLED — seeded by 2038_media_admin_flags.sql:47
  // ("Enable share/export interactions on media items"), false.
  //
  // This read said "MEDIA_SHARING_ENABLED" until 2300. No such row has ever
  // existed in any migration or in either live database, so isFlagEnabled
  // resolved nothing and returned its fail-closed false on every request: this
  // endpoint answered `feature_disabled` unconditionally and no operator action
  // could change that. The row the author meant is MEDIA_SHARES_ENABLED, seeded
  // false alongside MEDIA_LIKES_ENABLED / MEDIA_SAVES_ENABLED /
  // MEDIA_COMMENTS_ENABLED by the same INSERT. Correcting the literal is
  // behaviour-neutral today (the row is false, so the gate still closes) and
  // makes the gate flippable, which it was not before.
  if (!(await isFlagEnabled(sc, "MEDIA_SHARES_ENABLED"))) {
    sendError(res, "feature_disabled", "Media sharing is not available");
    return;
  }

  const shareSchema = z.object({
    target: z.enum(["native", "copy_link", "telegraph"]).default("native"),
  });
  const parsed = shareSchema.safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload"); return; }

  const mediaAccess = await verifyMediaAccess(sc, id, user.id);
  if (mediaAccess === "unreadable") { sendError(res, "degraded_unavailable", "Could not check access to this item. Please try again."); return; } if (!mediaAccess) { sendError(res, "not_found", "Media item not found"); return; } // census-media §47

  // Record share event (fire-and-forget on write failure — never block the share)
  void recordMediaEvent("share", {
    media_id: id,
    post_id: id,
    viewer_id: user.id,
    mode: mediaAccess.kind === "post" ? "watch" : "gems",
    surface: mediaAccess.kind === "post" ? "watch_feed" : "gems_feed",
  }, sc);

  const shareUrl = `/share/media/${id}`;
  res.json({ ok: true, mediaId: id, shareUrl, target: parsed.data.target });
}));

// ── GET /api/media/:id/comments ───────────────────────────────────────────────
// Delegates to the posts_comments table by re-using the post ID.
// Only post-backed media items have comments; gems return an empty list.

router.get("/media/:id/comments", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid media id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  // Gate: MEDIA_COMMENTS_ENABLED
  if (!(await isFlagEnabled(sc, "MEDIA_COMMENTS_ENABLED"))) {
    sendError(res, "feature_disabled", "Comments are not available");
    return;
  }

  const mediaAccess = await verifyMediaAccess(sc, id, user.id);
  if (mediaAccess === "unreadable") { sendError(res, "degraded_unavailable", "Could not check access to this item. Please try again."); return; } if (!mediaAccess) { sendError(res, "not_found", "Media item not found"); return; } // census-media §47

  // Gems don't have structured comments yet — return empty
  if (mediaAccess.kind === "gem") {
    res.json({ comments: [], total: 0 });
    return;
  }

  const limit = Math.min(Number(req.query.limit ?? 20), 100);
  const offset = Number(req.query.offset ?? 0);

  const { data, error, count } = await sc
    .from("posts_comments")
    .select(
      "id, post_id, user_id, body, created_at, updated_at",
      { count: "exact" },
    )
    .eq("post_id", id)
    .is("parent_comment_id", null)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { req.log.error({ err: error }, "media comments query failed"); sendError(res, "db_error", error.message); return; }

  const rows = (data as any[]) ?? [];
  res.json({ comments: rows, total: count ?? 0 });
}));

// ── PATCH /api/media/:id (owner: change visibility) ──────────────────────────

router.patch("/media/:id", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid media id"); return; }

  // `posts.visibility` is the enum `post_visibility`, whose ONLY labels are
  // public | trip_only | private | followers_only (baseline structure line 361).
  // This schema used to accept "friends", which is not one of them: the client's
  // "Friends only" row in MediaMoreMenu sent it, PostgREST cast it to the enum,
  // and every such request died 22P02 → db_error. The capability never worked
  // once. It is removed here rather than mapped, because choosing which real
  // label "friends" means (followers_only? trip_only?) is a product decision,
  // not a repair.
  //
  // trip_only is deliberately NOT settable here: it carries a cross-field rule
  // (the post must HAVE a trip — lib/postSchemas.ts + PATCH /posts/:id enforce
  // it) that this endpoint does not implement. Owners set it through the post
  // editor, which does.
  const bodySchema = z.object({
    visibility: z.enum(["public", "private"]),
  });
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const { data: postRow, error: patchReadErr } = await sc
    .from("posts")
    .select("id, author_id")
    .eq("id", id)
    .eq("status", "active")
    .maybeSingle();
  if (patchReadErr) { req.log.error({ err: patchReadErr }, "media visibility patch: post read failed"); sendError(res, "db_error", patchReadErr.message); return; } // census-media §47: an unread post is not "not found"
  if (!postRow) { sendError(res, "not_found", "Media item not found"); return; }
  if ((postRow as any).author_id !== user.id) { sendError(res, "forbidden", "Only the owner can change visibility"); return; }

  const { error } = await sc
    .from("posts")
    .update({ visibility: parsed.data.visibility })
    .eq("id", id);

  if (error) { req.log.error({ err: error }, "media visibility patch failed"); sendError(res, "db_error", error.message); return; }
  await syncPostPlace(sc, id); // who may see the post changed, so its place joins the shared list or leaves it (lib/places/postPlace)
  res.json({ ok: true, mediaId: id, visibility: parsed.data.visibility });
}));

// ── DELETE /api/media/:id (owner: delete) ─────────────────────────────────────

router.delete("/media/:id", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid media id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  // Try posts first
  const { data: postRow, error: deleteReadErr } = await sc
    .from("posts")
    .select("id, author_id, status")
    .eq("id", id)
    .maybeSingle(); if (deleteReadErr) { req.log.error({ err: deleteReadErr }, "media delete: post read failed"); sendError(res, "degraded_unavailable", "We could not read this item, so nothing was removed. Please try again shortly."); return; } // census-media §47: an unread post is not "not found"

  if (postRow) {
    if ((postRow as any).author_id !== user.id) { sendError(res, "not_found", "Media item not found"); return; } // census-media §28.13: a stranger gets what a missing id gets (was: sendError(res, "forbidden", "Only the owner can delete this post"); return; })
    const { error } = await sc.from("posts").update({ status: "deleted", deleted_at: new Date().toISOString(), updated_by: user.id }).eq("id", id);
    if (error) { req.log.error({ err: error }, "post delete failed"); sendError(res, "db_error", error.message); return; } await syncPostPlace(sc, id); // the place only this post had added goes with it
    res.json({ ok: true, mediaId: id, deleted: true });
    return;
  }

  // Try hidden_gems. The row is kept and marked: hidden_gem_status has no label for
  // a removed gem (services/hiddenGems/gemWithdrawal.ts). Pressing it again is a success.
  const removal = await withdrawGem(sc, id, user.id);
  if (removal === "unreadable") { sendError(res, "degraded_unavailable", "We could not read this gem, so nothing was removed. Please try again shortly."); return; } // §47
  // census-media §28.13: somebody else's gem gets what a missing id gets (was: "forbidden", "Only the owner can delete this item")
  if (removal === "absent") { sendError(res, "not_found", "Media item not found"); return; }
  if (removal === "not_stored") { sendError(res, "db_error"); return; }

  res.json({ ok: true, mediaId: id, deleted: true });
}));

export default router;

// Declared below so that no cited line above moves; ESM hoists imports.
import { choicesForRecommendations, feedbackOf, keepRecommendations, liftLanguages, recommendedGem } from "../lib/recommendationChoices.js";

/** Remove one's own save of an item that does not open any more. It may have been a post or a gem, so both are asked. */
async function takeBackOwnSave(sc: any, userId: string, id: string, log: Parameters<typeof recountPostCounter>[3]): Promise<boolean> {
  const unfiled = await removeFromOwnCollections(sc, userId, "post", id);
  if (!unfiled.ok) { log?.error?.({ err: unfiled.error }, "collection unfile failed"); return false; }
  const { error: postErr } = await sc.from("post_saves").delete().eq("user_id", userId).eq("post_id", id);
  if (postErr) { log?.error?.({ err: postErr }, "post_saves delete failed"); return false; }
  const { error: gemErr } = await sc.from("hidden_gem_saves").delete().eq("user_id", userId).eq("gem_id", id);
  if (gemErr) { log?.error?.({ err: gemErr }, "hidden_gem_saves delete failed"); return false; }
  await recountPostCounter(sc, id, "save", log); // the stored count follows; it is not answered
  return true;
}

/**
 * The gems of a page whose submitter is not suspended, banned or otherwise closed.
 * The catalog function asks only the account status, where neither of the two stands.
 * One's own stay, and so do gems nobody is named on. `null`: the accounts could not be read.
 */
async function gemsOfOpenSubmitters<T extends { submitted_by?: unknown }>(
  sc: NonNullable<ReturnType<typeof getServiceClient>>, viewerId: string, rows: T[], log: Parameters<typeof askOwners>[3],
): Promise<T[] | null> {
  const accounts = await askOwners(sc, viewerId, rows.flatMap((g) => typeof g.submitted_by === "string" ? [g.submitted_by] : []), log, "gems feed");
  return accounts.unreadable ? null : rows.filter((g) => typeof g.submitted_by !== "string" || accounts.isOpen(g.submitted_by));
}
import { askOwners } from "../lib/contentOwnerAccounts.js";

/**
 * For the older gems list: nothing of somebody the reader muted, and of a private account
 * only what somebody they follow added. The catalog function asks both by itself. What a
 * read that failed would have decided is left out, and the read is named in the answer.
 */
async function gemsForThisReader<T extends { submitted_by?: unknown }>(
  sc: NonNullable<ReturnType<typeof getServiceClient>>, readerId: string, rows: T[], failed: FailedSources,
): Promise<T[]> {
  const others = [...new Set(rows.flatMap((g) => typeof g.submitted_by === "string" && g.submitted_by !== readerId ? [g.submitted_by] : []))];
  if (others.length === 0) return rows;
  const closed = new Set<string>();
  const mutes = await readMuteExclusions(sc, readerId);
  if (!mutes.ok) failed.note("user_mutes", mutes.reason);
  for (const by of others) if (!mutes.ok || mutes.ids.has(by)) closed.add(by);

  const { data: hidden, error: privacyError } = await sc.from("profiles").select("id").in("id", others).eq("is_private", true);
  if (privacyError) { failed.note("profiles", privacyError); for (const by of others) closed.add(by); }
  const privateIds = ((hidden ?? []) as Array<{ id: string }>).map((p) => p.id);
  if (privateIds.length > 0) {
    const { data: followed, error: followsError } = await sc.from("user_follows").select("following_id").eq("follower_id", readerId).in("following_id", privateIds);
    if (followsError) failed.note("user_follows", followsError);
    const follows = new Set(((followed ?? []) as Array<{ following_id: string }>).map((f) => f.following_id));
    for (const by of privateIds) if (!follows.has(by)) closed.add(by);
  }
  return rows.filter((g) => typeof g.submitted_by !== "string" || !closed.has(g.submitted_by));
}

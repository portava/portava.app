import { tripHasEnded } from "../domain/trips/invariants/tripStatus.js";
import { readCanonicalPlaceVisibility } from '../lib/places/placeGovernance.js';
/**
 * wall — the Portava Wall API (spec §26/§27).
 *
 *   GET    /wall?mode=for_you|following&cursor=&session_intent=   — the feed
 *   GET    /wall/live?limit=4                                     — live strip
 *   POST   /wall/session-intent   { text }                       — set intent
 *   DELETE /wall/session-intent                                  — clear intent
 *   POST   /wall/impression       { objectId, objectType, ... }  — impression
 *   POST   /wall/action           { objectId, objectType, action }— action
 *   POST   /wall/revalidate       { objectIds }                  — cache revalidation
 *
 * This route is THIN. It authenticates, gates on the Wall feature flags, gathers
 * canonical candidates, and delegates every decision to a Wall service:
 *
 *   WallProjectionService  — eligibility/block/visibility gate + projection (§23/§24)
 *   WallRankingService     — For You ordering + stable cursor (§14/§28)
 *   FollowingFeedService   — strict reverse-chronology (§5/TABLE 1)
 *   LiveForYouService      — bounded personalized live strip (§4)
 *   WallSessionIntentService — temporary typed intent via Global Input Intel (§17)
 *
 * GRACEFUL DEGRADATION IS LOAD-BEARING (spec §34 / TABLE 5 / non-negotiable test
 * §40): every intelligence subsystem call is wrapped so that if ranking, live,
 * compass, place resolution or RAB is unavailable, a SAFE social feed still
 * returns. The one thing that never degrades to "make something up" is a live
 * label — a failed live read yields an empty strip, never a fabricated state.
 *
 * The whole surface is dark until `wall_enabled` is pressed (migration 2270);
 * with the flag off every route short-circuits before any canonical read.
 */
import { Router } from "express";
import { createHash } from "node:crypto";
import { orderLiveForYou } from "../services/roam/LiveForYou.js";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireUser, sendError } from "../lib/http.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
import { discoveryPage, watchSlate, type WatchScope } from "../services/roam/WatchPage.js";
import { ageForFailClosedFilter, resolveGateAge } from "../lib/gateAge.js";
import { resolveViewer as resolveMediaViewer, type ViewerResolved } from "../services/media/MediaProjectionService.js";
import { isWallRabEnabled } from "../services/wall/wallRabGate.js";
import { isPostPublished } from "../lib/postVisibility.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { checkRateLimit } from "../lib/rateLimit.js";
import { logger as rootLogger } from "../lib/logger.js";
import { RankingEvent } from "../services/ranking/rankingAnalytics.js";
import {
  projectObjects,
  attachContextThreads,
  type WallCandidate,
  type ProjectViewerContext,
} from "../services/wall/WallProjectionService.js";
import {
  loadPostcardCandidates,
  loadVideoMediaCandidates,
  loadSharedMomentCandidates,
  loadContextualOpportunityCandidates,
  loadQuickMediaRow,
  MAX_QUICK_MEDIA_ITEMS,
  mergeLoadedCandidates,
  type LoadedWallCandidates,
} from "../services/wall/WallCandidateLoaders.js";
import {
  applyFeedDiversity,
  DEFAULT_FEED_DIVERSITY_POLICY,
} from "../services/wall/WallDiversityService.js";
import { liveStripSignalKey } from "../services/wall/ContextThreadService.js";
import {
  explainDiscovery,
  type DiscoveryViewerSignals,
} from "../services/wall/WallDiscoveryInsertionService.js";
import {
  rankForYou, WALL_RANK_VERSION,
  decodeForYouCursor,
  encodeForYouCursor,
  type WallRankSignals,
  type WallRankViewer,
} from "../services/wall/WallRankingService.js";
import {
  buildFollowing,
  decodeFollowingCursor,
  encodeFollowingCursor,
} from "../services/wall/FollowingFeedService.js";
import {
  buildLiveForYou,
  buildGemLiveCandidates,
  buildSocialPresenceLiveCandidates,
  buildBuddyLiveCandidates,
  buildEventStateLiveCandidates,
  buildTripSignalLiveCandidates,
  MAX_LIVE_FOR_YOU,
  type LiveForYouCandidate,
} from "../services/wall/LiveForYouService.js"; import { mayDiscloseGemIdentity } from "../services/hiddenGems/HiddenGemPrivacyGuard.js"; // one line: this file is cited by line
import {
  parseIntent,
  getStoredIntent,
  setStoredIntent,
  clearStoredIntent,
} from "../services/wall/WallSessionIntentService.js";
import type {
  LiveForYouItem,
  PublicActorRef,
  PublicPlaceRef,
  StructuredIntent,
  WallLane,
  WallObjectType,
  WallProjection,
  WallResponse,
} from "../lib/wallProjection.js";

const router = Router();
const logger = rootLogger.child({ route: "wall" });

/**
 * §37 mutation rate limits. Exported so the 429 tests derive their fixture from
 * the gate's own constant instead of hard-coding a number that can silently
 * drift away from the route (a test pinned to a stale literal passes while the
 * limit it claims to prove no longer exists).
 *
 * Generous by design: the ceilings stop impression flooding and self-engagement
 * manipulation without touching a real scrolling session.
 */
export const WALL_RATE_LIMITS = {
  sessionIntent: { id: "wall_session_intent", limit: 30, windowMs: 60_000 },
  impression: { id: "wall_impression", limit: 600, windowMs: 60_000 },
  action: { id: "wall_action", limit: 300, windowMs: 60_000 },
  revalidate: { id: "wall_revalidate", limit: 60, windowMs: 60_000 },
} as const;

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 40;
/** How many candidates we fetch before gating/ranking. Bounded to keep the
 *  first server page fast (spec TABLE 4: < 500 ms backend). */
const CANDIDATE_FETCH = 150;

// `post_status` is the delayed-publish state machine (lib/postVisibility
// isPostPublished). It was never selected here, so the spine's only gate was
// `status = 'active'` — and POST /posts inserts a delayed-geotag post as
// status='active' + post_status='pending_*'. The Wall served those pending
// posts to every follower while the author was still at the place (§23/§37).
const POST_COLUMNS =
  "id, author_id, trip_id, content, post_reference_id, visibility, status, post_status, created_at, published_at, original_language, " +
  "canonical_place_id, has_video, media_count, category, location_city, location_country, " +
  "like_count, comment_count, save_count, location_privacy_mode"; // census-media §43: the owner's mode, read with the row so a withheld place can be marked (lib/postPlaceDisclosure)

/**
 * Turn a PostgREST `{ data, error }` envelope into a throw.
 *
 * supabase-js RESOLVES a rejected query rather than throwing it, so a read
 * written as `const { data } = await q` discards the error, skips the very
 * `catch` that exists to handle it, logs NOTHING, and yields `[]`. On the Wall
 * that `[]` is not merely a quiet feed: `loadCandidates` derives
 * `followingReachedEnd` from `rows.length < CANDIDATE_FETCH`, so a permission
 * error / dropped column / RLS change satisfies `0 < 150` and the response
 * asserts `caughtUp: true`. Routing the error through here makes the existing
 * catch blocks real and keeps that inference honest.
 */
function rowsOrThrow(res: { data?: unknown; error?: unknown } | null | undefined): any[] {
  if (res?.error) throw res.error;
  return (res?.data as any[]) ?? [];
}

// ── Local analytics (reuses the existing rank_events store; no Wall table) ────

/**
 * Record a Wall analytics row into the existing rank_events store, fire-and-
 * forget. Uses surface='wall' (a free-text provenance value, distinct from the
 * ranker's SurfaceName enum) and outcome='analytics' so it never collides with
 * the impression-finding query. Never throws; never blocks the response
 * (spec §37: rate-limited mutation endpoints; §32: no raw private content).
 */
function recordWallEvent(
  sc: SupabaseClient | null,
  eventType: string,
  itemId: string,
  contentType: string,
  viewerId: string,
  sessionId: string | null,
): void {
  if (!sc) return;
  try {
    void sc
      .from("rank_events")
      .insert({
        event_type: eventType,
        item_id: itemId,
        content_type: contentType,
        surface: "wall",
        user_id: viewerId,
        session_id: sessionId,
        served_at: new Date().toISOString(),
        outcome: "analytics",
      })
      .then(
        (res: { error?: unknown } | null) => {
          if (res?.error) logger.warn({ err: res.error, eventType }, "wall: rank_events insert rejected");
        },
        (err: unknown) => logger.warn({ err }, "wall: rank_events insert threw"),
      );
  } catch (err) {
    logger.warn({ err }, "wall: recordWallEvent failed");
  }
}

// ── Viewer context ────────────────────────────────────────────────────────────

export interface WallViewerContext {
  followedCreatorIds: Set<string>;
  /**
   * Whether `followedCreatorIds` is an ANSWER or merely an absence.
   *
   * supabase-js resolves on a database error, so an unreadable `user_follows`
   * yields exactly the same empty set as a viewer who follows nobody. The two
   * are not interchangeable: Following treats an empty follow set as the true
   * end of the feed and reports `caughtUp`, which is a positive claim about
   * people the server could not look up. `false` here means "unknown", and the
   * `caughtUp` claim is withheld.
   */
  followGraphKnown: boolean;
  viewerTripIds: Set<string>;
  currentCity: string | null;
  currentCountry: string | null;
  // ── Discovery-explanation signals (spec §13). All lowercased where they are
  //    matched case-insensitively against candidate place cities / categories.
  /** Authors that people the viewer follows also follow (second-degree proof). */
  mutualFollowedAuthorIds: Set<string>;
  /** Lowercased destination cities of the viewer's upcoming/active trips. */
  upcomingTripCities: Set<string>;
  /** Lowercased preferred / home cities. */
  preferredCities: Set<string>;
  /** Lowercased interest tokens (categories the viewer cares about). */
  interests: Set<string>;
}

// Exported as a TEST SEAM only (see src/test/wallViewerLocationRead.test.ts).
// The Wall's viewer signals are read here and consumed only inside this module;
// without a seam the `profiles` select list can only be asserted through a full
// HTTP round-trip, which is how a nonexistent column in it went unnoticed.
export async function loadViewerContext(sc: any, viewerId: string): Promise<WallViewerContext> {
  const ctx: WallViewerContext = {
    followedCreatorIds: new Set<string>(),
    // Optimistic default, downgraded by the read below. Starting at `false`
    // would make every caller that skips loadViewerContext look degraded.
    followGraphKnown: true,
    viewerTripIds: new Set<string>(),
    currentCity: null,
    currentCountry: null,
    mutualFollowedAuthorIds: new Set<string>(),
    upcomingTripCities: new Set<string>(),
    preferredCities: new Set<string>(),
    interests: new Set<string>(),
  };
  // The four reads below are independent and are issued TOGETHER — one round trip, not four (PERF-003, wallViewerContextOverlap.test.ts) — and every one of them BINDS `error`:
  // supabase-js resolves on a database error, so a `try/catch` alone is dead
  // code for the failure that matters and an unreadable table arrives as an
  // empty result. Where an empty result is a merely poorer ranking that is
  // fine and is said so per read; where it is a CLAIM (the follow graph, in
  // Following) the failure is recorded instead of being absorbed (spec §34).
  const followGraphRead = (async () => { try {
    // census-wall §19: the WHOLE graph, keyset-paged — a range-less read stopped at PostgREST's
    // 1,000-row db-max-rows and said nothing. `error` is also set when the graph outgrows
    const { data, error } = await readWholeFollowGraph(sc, viewerId); // the bounded read
    // (FOLLOW_GRAPH_MAX_ROWS); `data` then still carries every follow that WAS read.
    if (error) {
      // NOT "degrades ranking quality, never the feed". In Following an empty
      // followedCreatorIds is taken as the true end of the feed and becomes
      // `caughtUp: true` — "nothing new from the people you follow", asserted
      // about a relationship we just failed to read. Mark it unknown.
      ctx.followGraphKnown = false;
      logger.warn(
        { err: error, viewerId, code: "wall_follow_graph_unknown" },
        "wall: follow graph read failed — Following will not claim caughtUp",
      );
    } if (Array.isArray(data)) { // a partial graph (over the bound, or a later page failed) still serves what was read
      for (const r of (data as any[]) ?? []) ctx.followedCreatorIds.add(String(r.following_id));
    }
  } catch (err) {
    ctx.followGraphKnown = false;
    logger.warn({ err, viewerId, code: "wall_follow_graph_unknown" }, "wall: follow graph read threw");
  } })();
  const tripMembershipRead = (async () => { try {
    const { data, error } = await sc
      .from("trip_members")
      .select("trip_id, status, role")
      .eq("user_id", viewerId);
    // Fail-closed and harmless: an empty viewerTripIds WITHHOLDS trip-only
    // posts. The viewer sees less than they are entitled to, never more, and
    // no claim is attached to the absence — but it is logged so a permanently
    // trip-blind Wall is visible rather than looking like a quiet viewer.
    if (error) {
      logger.warn(
        { err: error, viewerId }, "wall: trip membership read failed — trip-only posts withheld this request",
      );
    }
    for (const r of (data as any[]) ?? []) {
      const status = (r as any).status;
      if (status == null || status === "accepted") ctx.viewerTripIds.add(String((r as any).trip_id));
    }
  } catch (err) {
    logger.warn({ err, viewerId }, "wall: trip membership read threw — trip-only posts withheld this request");
  } })();
  const locationRead = (async () => { try {
    // `current_country` DOES NOT EXIST on profiles — it is a column of
    // compass_user_profiles (migration 0051). Selecting it here failed the
    // WHOLE read with PGRST100, and the catch below swallowed that, so
    // BOTH fields were null on every request since this shipped: the Wall has
    // never known the viewer's city either.
    //
    // profiles carries current_city, country, location_country, home_country —
    // but no "current country". Rather than substitute one of those and assert
    // a fact the schema does not record, the country stays null and says so.
    // If the Wall needs it, the honest source is compass_user_profiles, which
    // is a different read with its own privacy posture.
    const { data, error } = await sc
      .from("profiles")
      .select("current_city, home_city, interests")
      .eq("id", viewerId)
      .maybeSingle();
    // A missing row is normal and silent. A rejected query is not — that is how
    // this was invisible for the life of the feature.
    if (error) {
      logger.warn(
        { err: error, code: (error as any)?.code, viewerId },
        "wall: viewer location read failed; the Wall will not know the viewer's city",
      );
    }
    ctx.currentCity = (data as any)?.current_city ?? null;
    // Both sides of this merge wanted more from this read. main added home_city
    // and interests; this branch had removed current_country because it DOES
    // NOT EXIST on profiles (it belongs to compass_user_profiles, migration
    // 0051). Verified again against the live schema during this merge:
    // current_city, home_city and interests are all real; current_country is
    // not.
    //
    // Keeping main's version verbatim would have kept the whole read failing
    // with PGRST100 — and made it worse, because four fields would then be
    // null instead of two. So main's INTENT is kept in full and only the
    // column that breaks the query is dropped.
    ctx.currentCountry = null;
    for (const c of [(data as any)?.current_city, (data as any)?.home_city]) {
      if (c) ctx.preferredCities.add(String(c).trim().toLowerCase());
    }
    for (const i of ((data as any)?.interests as unknown[] | undefined) ?? []) {
      if (typeof i === "string" && i.trim()) ctx.interests.add(i.trim().toLowerCase());
    }
  } catch (err) {
    logger.warn({ err }, "wall: viewer location read threw");
  } })();
  // Upcoming/active trip destination cities — a real-world discovery signal
  // (spec §13). Reads only the viewer's OWN trips, so nothing else leaks.
  const upcomingTripsRead = (async () => { try {
    const { data, error } = await sc
      .from("trips")
      .select("destination_city, status, end_date, timezone")
      .eq("owner_id", viewerId)
      .in("status", ["planning", "upcoming", "active"])
      .limit(50);
    // Ranking signal only: an empty set means destination content is not
    // boosted. Nothing is withheld and nothing is claimed, so the empty answer
    // is genuinely harmless here — it is logged, not escalated.
    if (error) logger.warn({ err: error, viewerId }, "wall: upcoming trips read failed — no destination boost");
    for (const r of (data as any[]) ?? []) {
      if (tripHasEnded(r)) continue;
      const c = (r as any).destination_city;
      if (c) ctx.upcomingTripCities.add(String(c).trim().toLowerCase());
    }
  } catch (err) {
    logger.warn({ err }, "wall: upcoming trips read failed");
  } })(); await Promise.all([followGraphRead, tripMembershipRead, locationRead, upcomingTripsRead]); // each fills fields no other touches; the read below needs the WHOLE follow set, so it waits
  // Second-degree follows: authors that people the viewer follows also follow.
  // Powers the "followed by people you follow" discovery explanation (spec §13).
  try {
    const seeds = [...ctx.followedCreatorIds].slice(0, 200);
    if (seeds.length > 0) {
      const { data, error } = await sc
        .from("user_follows")
        .select("following_id")
        .in("follower_id", seeds)
        .limit(1000);
      // Explanation signal only ("followed by people you follow"). An empty set
      // costs a discovery EXPLANATION, never an item and never a claim — so
      // unlike the primary read above this one does not touch followGraphKnown.
      if (error) {
        logger.warn({ err: error, viewerId }, "wall: second-degree follow read failed — no mutual-follow explanations");
      }
      for (const r of (data as any[]) ?? []) {
        const id = String((r as any).following_id);
        // Not the viewer, and not someone they already follow (that is not
        // "discovery" — it would already be in the primary set).
        if (id === viewerId || ctx.followedCreatorIds.has(id)) continue;
        ctx.mutualFollowedAuthorIds.add(id);
      }
    }
  } catch (err) {
    logger.warn({ err }, "wall: second-degree follow read failed");
  }
  return ctx;
}

// ── Viewer engagement read-back (spec §2 save · §7/§32 hide · §41 the loop) ──

/**
 * How far back a viewer's "not interested" signal keeps an object off their
 * Wall. Long enough that the control means something, bounded so a single tap
 * is not a permanent, unrevisitable verdict.
 */
export const SUPPRESSION_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
/** Object types whose `canonicalObjectId` IS a `posts` row id (spec §2 save). */
const SAVEABLE_OBJECT_TYPES: ReadonlySet<WallObjectType> = new Set<WallObjectType>([
  "social_post",
  "video",
  "postcard",
  "social_update",
  "discovery",
]);
/** Cap on suppressed ids held in memory for one request. */
const MAX_SUPPRESSIONS = 500;

/**
 * The objects this viewer told the Wall they were not interested in.
 *
 * THIS IS THE RETURN LEG OF THE WALL LOOP (spec §41). Every other hop —
 * open → live → feed → object → engage → context → handoff → real-world action —
 * already exists; what did not was anything reading an outcome BACK so that it
 * changes what the Wall later shows. `POST /wall/action { action: "hide" }`
 * already writes `rank_events` (surface='wall', event_type=ranking_item_hidden);
 * nothing had ever read it, so a "not interested" survived only in React state
 * and came back on the next launch.
 *
 * It reads the DEPLOYED store. The Wall's own telemetry table
 * (`wall_telemetry_events`, migration 2308) is not applied in production, so a
 * loop closed through it would be closed on paper only; `rank_events` is the
 * table the Wall already writes and it exists.
 *
 * This is a VISIBILITY filter, not a ranking term (the ranker is untouched):
 * the object is removed for this viewer, which is why it holds identically in
 * Following, where relevance reordering is forbidden (TABLE 1). Fail-soft — an
 * unreadable engagement store costs the viewer a preference, never the feed.
 */
export async function loadViewerSuppressions(
  sc: any,
  viewerId: string,
  opts: { now?: Date } = {},
): Promise<Set<string>> {
  const out = new Set<string>();
  if (!sc || !viewerId) return out;
  const since = new Date((opts.now ?? new Date()).getTime() - SUPPRESSION_WINDOW_MS).toISOString();
  try {
    const { data, error } = await sc
      .from("rank_events")
      .select("item_id")
      .eq("user_id", viewerId)
      .eq("surface", "wall")
      .eq("event_type", RankingEvent.ITEM_HIDDEN)
      .gte("served_at", since)
      .order("served_at", { ascending: false }).limit(MAX_SUPPRESSIONS); // census-wall §19: capped ⇒ the NEWEST hides
    if (error) {
      logger.warn({ err: error }, "wall: suppression read failed — nothing suppressed this request");
      return out;
    }
    for (const r of (data as any[]) ?? []) {
      const id = (r as any)?.item_id;
      if (id) out.add(String(id));
    }
  } catch (err) {
    logger.warn({ err }, "wall: suppression read threw — nothing suppressed this request");
  }
  return out;
}

/**
 * The subset of `objectIds` the viewer has SAVED in the canonical save store
 * (`post_saves` — the table routes/mediaFeed's POST/DELETE /posts/:id/save
 * writes). The Wall reports the state; it never owns it and never writes it.
 *
 * Without this the Wall's bookmark was a `React.useState` boolean that persisted
 * nothing and reset on remount, so `save` — one of §2's eight named real-world
 * actions — was an animation. Fail-soft: an unreadable save store yields an
 * empty set, i.e. "Save" rather than a false "Saved" (the canonical endpoint is
 * idempotent, so offering Save on an already-saved object is harmless; claiming
 * Saved for something that is not would be a lie).
 */
export async function loadViewerSaves(
  sc: any,
  viewerId: string,
  objectIds: string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  const ids = [...new Set(objectIds)].filter((id) => !!id).slice(0, 500);
  if (!sc || !viewerId || ids.length === 0) return out;
  try {
    const { data, error } = await sc
      .from("post_saves")
      .select("post_id")
      .eq("user_id", viewerId)
      .in("post_id", ids);
    if (error) {
      logger.warn({ err: error }, "wall: post_saves read failed — save state unknown");
      return out;
    }
    for (const r of (data as any[]) ?? []) {
      const id = (r as any)?.post_id;
      if (id) out.add(String(id));
    }
  } catch (err) {
    logger.warn({ err }, "wall: post_saves read threw — save state unknown");
  }
  return out;
}

/**
 * Build the For You rank viewer (spec §13/§14) from the loaded viewer context.
 *
 * loadViewerContext already resolves the viewer's interests and preferred/home
 * cities, but the rank viewer used to be built inline WITHOUT them, so
 * WallRankingService.toViewerContext fed the ranker empty travelStyles /
 * preferredCities — InterestFit and DestinationFit then collapsed to their
 * neutral floor on every request. The viewer's interest tokens ARE the ranker's
 * travelStyles (interest slugs) and the preferred/home cities ARE its
 * preferredCities; both are already lowercased in loadViewerContext. Exported as
 * a pure seam so the mapping is directly testable without an HTTP round-trip.
 */
export function buildForYouRankViewer(viewer: WallViewerContext, viewerId: string): WallRankViewer {
  return {
    viewerId,
    currentCity: viewer.currentCity,
    currentCountry: viewer.currentCountry,
    followedCreatorIds: viewer.followedCreatorIds,
    travelStyles: [...viewer.interests],
    preferredCities: [...viewer.preferredCities],
  };
}

// ── Candidate loading ──────────────────────────────────────────────────────────

interface LoadedCandidates {
  candidates: WallCandidate[];
  signals: Map<string, WallRankSignals>;
  /** canonicalObjectId → place ref (for live-strip candidate derivation). */
  placeByObject: Map<string, PublicPlaceRef>;
  /**
   * Following mode only: true when the followed-post fetch reached the TRUE end
   * of eligible content (returned fewer than CANDIDATE_FETCH rows). Undefined for
   * For You. buildFollowing requires this before reporting `caughtUp`, so a full
   * (capped) fetch never masquerades as "you're all caught up" (§27).
   */
  followingReachedEnd?: boolean;
  /**
   * True when the Post spine's own read FAILED. Distinct from an empty spine:
   * §34 still returns a (degraded) 200, but the response must SAY so rather
   * than let an outage render as a quiet feed — and `followingReachedEnd` must
   * never be inferred from a fetch that did not happen.
   */
  spineFailed?: boolean;
}

function classifyObjectType(row: any, isOutsideGraph: boolean, discoveryEnabled: boolean): WallObjectType {
  if (isOutsideGraph && discoveryEnabled) return "discovery";
  if (row.has_video === true) return "video";
  if ((row.media_count ?? 0) > 0) return "social_post";
  return "social_update";
}

/**
 * Exported as a TEST SEAM only (see src/test/wallFailureVsEmpty.test.ts), for
 * the same reason `loadViewerContext` above is: `followingReachedEnd` is a
 * claim this function alone is entitled to make, and the route applies a
 * SECOND, broader guard downstream (`degradedLanes.length > 0 ⇒ caughtUp
 * false`). Through HTTP the two are indistinguishable — the downstream guard
 * masks a regression here — so the honesty of THIS function's own answer has to
 * be pinned at this seam or it is not pinned at all.
 */
export async function loadCandidates(
  sc: any,
  mode: "for_you" | "following",
  viewer: WallViewerContext,
  opts: { snapshotAtIso?: string; discoveryEnabled: boolean; followingCursorPublishedAt?: string; wanted?: string[]; viewerId?: string }, // viewerId: verifier F6 — absent ⇒ every row is read as another author's (fail closed)
): Promise<LoadedCandidates> {
  const empty: LoadedCandidates = { candidates: [], signals: new Map(), placeByObject: new Map() };
  const followed = [...viewer.followedCreatorIds];

  // Following: only followed authors. With no follows there is nothing to show.
  // That is the true end ONLY when the follow graph was actually READ: an
  // unreadable `user_follows` produces the identical empty set, and treating it
  // as the end turns a database failure into "you're all caught up" — a claim
  // about people the server never managed to look up. Unknown => the page is
  // still empty (honest degradation) but `followingReachedEnd` is explicitly
  // false, so buildFollowing reports caughtUp: false.
  if (!opts.wanted && mode === "following" && followed.length === 0) {
    // EXPLICIT false when unknown, never omission: buildFollowing reads
    // `opts.reachedEnd ?? true`, so leaving it undefined means "the caller
    // fetched the whole set" and lands right back on caughtUp: true. Absence is
    // the permissive value here.
    return { ...empty, followingReachedEnd: viewer.followGraphKnown };
  }

  let rows: any[] = [];
  let followingReachedEnd: boolean | undefined; let spineRead: Promise<void> = Promise.resolve(); // PERF-006: the followed posts, while they are being read
  try {
    // Primary set: followed authors (+ self is implicitly followable but the
    // author's own posts belong on their profile; the Wall's Following is other
    // people). For You starts from the same followed set.
    if (opts.wanted) {
      const scoped = opts.wanted.length ? rowsOrThrow(await sc.from("posts").select(POST_COLUMNS)
        .eq("status","active").eq("post_status","published").in("id",opts.wanted)) : [];
      rows = scoped.map(r => ({ ...r, __outside:mode === "for_you" && !viewer.followedCreatorIds.has(String(r.author_id)) }));
      followingReachedEnd = true;
    } else if (followed.length > 0) {
      const spineChunk = (authors: string[]) => { let q = sc
        .from("posts")
        .select(POST_COLUMNS)
        .eq("status", "active")
        // Delayed-publish gate — the same DB predicate the Following / global
        // feeds apply (routes/posts.ts). Re-checked in memory below.
        .eq("post_status", "published")
        .in("author_id", authors)
        .order("created_at", { ascending: false })
        .limit(CANDIDATE_FETCH);
      if (opts.snapshotAtIso) q = q.lte("created_at", opts.snapshotAtIso);
      // Following pagination: slide the fetch window down to the cursor so older
      // followed posts past the first CANDIDATE_FETCH are actually reachable (the
      // window is inclusive; buildFollowing re-applies the precise after-cursor
      // filter). Without this the fetch was frozen at the newest 150 and the tail
      // was unreachable — and falsely reported as "caught up".
      if (mode === "following" && opts.followingCursorPublishedAt) {
        q = q.lte("created_at", opts.followingCursorPublishedAt);
      } return q; }; // census-wall §19: one query per ≤SPINE_AUTHOR_CHUNK followed authors, merged at the tail
      spineRead = readFollowedSpine(followed, spineChunk).then((spine) => { // not awaited here: the outside posts below ask nothing of it
      // True end iff no chunk came back full, the merge cut nothing, and no followed author went unread.
      if (mode === "following") followingReachedEnd = spine.reachedEnd;
      rows = spine.rows.map((r) => ({ ...r, __outside: false })); }); spineRead.catch(() => {}); // a failure is thrown where it is awaited
    }

    // For You may reach outside the follow graph (discovery), but only when the
    // discovery-insertions phase flag is on (spec §13 / Phase 4).
    if (!opts.wanted && mode === "for_you" && opts.discoveryEnabled) {
      let q = sc
        .from("posts")
        .select(POST_COLUMNS)
        .eq("status", "active")
        .eq("post_status", "published")
        .eq("visibility", "public")
        .order("created_at", { ascending: false })
        .limit(CANDIDATE_FETCH);
      if (opts.snapshotAtIso) q = q.lte("created_at", opts.snapshotAtIso);
      const [outside] = await Promise.all([q, spineRead]); const outsideRows = rowsOrThrow(outside); // `rows` now holds the followed posts, so they stay first
      const followedSet = viewer.followedCreatorIds;
      for (const r of outsideRows) {
        if (followedSet.has(String(r.author_id))) continue; // already in primary set
        rows.push({ ...r, __outside: true });
      }
    } await spineRead;
  } catch (err) {
    logger.warn({ err }, "wall: candidate posts read failed — returning empty candidate set");
    // NOT `followingReachedEnd: undefined`: buildFollowing reads `reachedEnd ??
    // true`, so leaving it unset would restore the exact lie this fixes.
    return { ...empty, followingReachedEnd: false, spineFailed: true };
  }

  if (rows.length === 0) return { ...empty, followingReachedEnd };

  // In-memory re-check of the delayed-publish gate (same predicate as the query
  // filter above): a row fed past the DB filter must still never be served.
  rows = rows.filter((r) => isPostPublished(r));

  // Dedupe by post id (a post could appear in both queries).
  const byId = new Map<string, any>();
  for (const r of rows) if (!byId.has(String(r.id))) byId.set(String(r.id), r);
  const uniqueRows = [...byId.values()];

  // Batch-load author profiles (actor + eligibility) and places (refs).
  const authorIds = [...new Set(uniqueRows.map((r) => String(r.author_id)))];
  const placeIds = [
    ...new Set(uniqueRows.map((r) => r.canonical_place_id).filter((x): x is string => !!x)),
  ];

  const profileById = new Map<string, any>();
  let profileReadFailed = false;
  const placeById = new Map<string, PublicPlaceRef>();
  const authorsRead = (async () => { try { // PERF-006: these three and the gem positions need only the ids above, so they are read together and awaited together below
    if (authorIds.length > 0) {
      const rows = rowsOrThrow(
        await sc
          .from("profiles")
          .select("id, display_name, username, avatar_url, account_status")
          .in("id", authorIds.slice(0, 500)),
      );
      for (const p of rows) profileById.set(String(p.id), p);
    }
  } catch (err) {
    profileReadFailed = true;
    logger.warn({ err }, "wall: author profile batch read failed");
  } })();
  const placesRead = (async () => { try {
    if (placeIds.length > 0) {
      const rows = rowsOrThrow(
        await sc.from("places").select("id, name, city, country_code").in("id", placeIds.slice(0, 500)),
      );
      for (const pl of rows) {
        placeById.set(String(pl.id), {
          placeId: String(pl.id),
          name: String(pl.name ?? "Place"),
          city: pl.city ?? null,
          country: pl.country_code ?? null,
          // Coordinates deliberately omitted from the Wall place ref (spec §23):
          // the feed never needs a venue coordinate, and omitting it removes any
          // risk of a coarse/protected place leaking one.
        });
      }
    }
  } catch (err) {
    logger.warn({ err }, "wall: place batch read failed");
  } })();

  // Permitted-gem lookup for discovery explanations (spec §13/§20): a place is a
  // "permitted Hidden Gem" only when the gem is public in sensitivity and visibility.
  // The reason stands beside the exact place, so every other gem is NEVER a reason.
  const permittedGemPlaceIds = new Set<string>();
  const permittedGemsRead = (async () => { if (opts.discoveryEnabled && placeIds.length > 0) {
    try {
      const rows = rowsOrThrow(
        await sc
          .from("hidden_gems")
          .select("canonical_place_id, sensitivity_level, visibility, status")
          .in("canonical_place_id", placeIds.slice(0, 500))
          .eq("status", "active").eq("visibility", "public").eq("sensitivity_level", "public"), // "Only me" / "My circle" is no reason to show a place to others
      );
      for (const g of rows) {
        const pid = g.canonical_place_id ? String(g.canonical_place_id) : null;
        // Asked again on the row, where a missing value counts as not public.
        if (pid && mayDiscloseGemIdentity(g, null)) permittedGemPlaceIds.add(pid);
      }
    } catch (err) {
      logger.warn({ err }, "wall: hidden gem batch read failed");
    }
  } })();

  const discoveryViewer: DiscoveryViewerSignals = {
    mutualFollowedAuthorIds: viewer.mutualFollowedAuthorIds,
    tripCities: viewer.upcomingTripCities,
    currentCity: viewer.currentCity,
    preferredCities: viewer.preferredCities,
    interests: viewer.interests,
  };

  const candidates: WallCandidate[] = [];
  const signals = new Map<string, WallRankSignals>();
  const placeByObject = new Map<string, PublicPlaceRef>(); const [nearGem] = await Promise.all([gemPlaceTest(sc, placeIds), authorsRead, placesRead, permittedGemsRead]); // one batch for the page; nothing below runs until all four have answered

  for (const r of uniqueRows) {
    const id = String(r.id);
    const authorId = String(r.author_id);
    const prof = profileById.get(authorId);
    if (typeof prof?.account_status !== 'string' || !prof.account_status) { profileReadFailed = true; continue; }
    const isOutside = r.__outside === true;
    const objectType = classifyObjectType(r, isOutside, opts.discoveryEnabled);
    const placeRef = r.canonical_place_id ? placeById.get(String(r.canonical_place_id)) ?? null : null;

    // Discovery insertions MUST be socially explained (spec §13) — an outside-
    // graph object with no social explanation is NOT a naked directory listing;
    // it is simply dropped. Followed-graph objects are never subject to this.
    let discoveryReason: string | null = null;
    if (objectType === "discovery") {
      const explanation = explainDiscovery(
        {
          authorId,
          placeCity: placeRef?.city ?? r.location_city ?? null,
          placeCountry: placeRef?.country ?? r.location_country ?? null,
          category: r.category ?? null,
          likeCount: Number(r.like_count ?? 0),
          saveCount: Number(r.save_count ?? 0),
          commentCount: Number(r.comment_count ?? 0),
          createdAt: String(r.created_at ?? r.published_at ?? ""),
          isPermittedHiddenGem: placeRef ? permittedGemPlaceIds.has(placeRef.placeId) : false,
        },
        discoveryViewer,
      );
      if (!explanation) continue; // drop unexplained outside-graph object
      discoveryReason = explanation.reason;
    }

    const actor: PublicActorRef | undefined = prof
      ? {
          userId: authorId,
          displayName: String(prof.display_name ?? prof.username ?? "Traveler"),
          handle: prof.username ?? null,
          avatarUrl: prof.avatar_url ?? null,
        }
      : undefined;

    candidates.push({
      objectType,
      canonicalObjectId: id,
      authorId,
      visibility: r.visibility ?? null,
      tripId: r.trip_id ?? null,
      publishedAt: wallPublishedAtForViewer(r, opts.viewerId), // verifier F6: a "Publish after I leave" post's release instant dates its author's exit, so others see (and page by) its creation instant
      text: r.content ?? null,
      postReferenceId: r.post_reference_id ?? null,
      place: withPostPlaceMark(placeRef, r, nearGem(placeRef?.placeId)), // census-media §43: the same ref, marked (never serialised) when mapPublicPost withholds this post's place, or it is near a hidden gem; wallItemsForViewer strips it for a non-owner at the response
      actor,
      authorAccountStatus: prof.account_status,
      isDeleted: false,
      discoveryReason,
    });

    signals.set(id, {
      category: r.category ?? null,
      city: r.location_city ?? null,
      country: r.location_country ?? null,
      saveCount: Number(r.save_count ?? 0), originalLanguage: r.original_language ?? null,
      isFirstImpression: true,
    });
    if (placeRef) placeByObject.set(id, withPostPlaceMark(placeRef, r, nearGem(placeRef.placeId))!); // census-media §43: marked as above, so the Live strip can tell a withheld post's place from a disclosed one
  }

  return { candidates, signals, placeByObject, followingReachedEnd: profileReadFailed ? false : followingReachedEnd,
    ...(profileReadFailed ? { spineFailed: true } : {}) };
}

// ── Intent steering (temporary; never changes saved preferences, spec §17) ───

/**
 * Softly bias the candidate set toward the session intent. A `city` filter keeps
 * matching-city candidates; keywords keep candidates whose text matches. If a
 * filter would empty the feed it is NOT applied — steering must never turn the
 * Wall into a zero-result page (spec §1: enjoyable as pure social media).
 */
function applyIntentSteer(candidates: WallCandidate[], intent: StructuredIntent | undefined): WallCandidate[] {
  if (!intent) return candidates;
  let out = candidates;
  const cityFilter = intent.filters.find((f) => f.kind === "city");
  if (cityFilter?.label) {
    const want = cityFilter.label.toLowerCase();
    const matched = out.filter((c) => (c.place?.city ?? "").toLowerCase().includes(want));
    if (matched.length > 0) out = matched;
  }
  if (intent.keywords.length > 0) {
    const kws = intent.keywords.map((k) => k.toLowerCase());
    const matched = out.filter((c) => {
      const t = (c.text ?? "").toLowerCase();
      return kws.some((k) => t.includes(k));
    });
    if (matched.length > 0) out = matched;
  }
  return out;
}

// ── Live strip assembly (shared by GET /wall and GET /wall/live) ─────────────

/**
 * Build the strip, or nothing at all when `wall_live_for_you_enabled` is off.
 *
 * `candidates` is a THUNK, not an array, and that is the whole point. The strip's
 * candidate set is the most expensive thing on the first page — the event
 * producer alone runs a block read, a places read and up to two spatial event
 * probes whose per-row privacy pass costs a friendship read plus
 * checkEventEligibility per candidate row, and the trip producer adds three more
 * reads. Passing an already-awaited array meant an OFF flag still paid for every
 * one of them and then threw the result away, which is exactly the TABLE 4 cost
 * this is supposed to bound. Deferring the assembly behind the flag check makes
 * the flag structurally disable the WORK, not just the output, for every caller
 * — there is no shape of this function in which the reads happen first.
 */
async function buildLiveStrip(
  sc: any,
  liveEnabled: boolean,
  candidates: () => Promise<LiveForYouCandidate[]>,
  opts: { limit: number; dedupeSubjectIds?: Set<string> },
): Promise<{ items: LiveForYouItem[]; failed: boolean }> {
  // A flag that is OFF is not a failure: the strip is absent by policy, and
  // saying "degraded" there would cry outage on the current, intended state.
  if (!liveEnabled) return { items: [], failed: false };
  try {
    const items = await buildLiveForYou(sc, await candidates(), {
      limit: opts.limit,
      dedupeSubjectIds: opts.dedupeSubjectIds,
    });
    return { items, failed: false };
  } catch (err) {
    logger.warn({ err }, "wall: live strip build failed — degrading to empty");
    return { items: [], failed: true };
  }
}

/**
 * Assemble the FULL multi-kind Live For You candidate set for a bounded set of
 * viewer-relevant places (spec §4 / TABLE 0). place_state comes from the intel
 * projection inside buildLiveForYou (a bare candidate ⇒ the envelope read); ALL
 * FIVE other TABLE 0 kinds come from their own canonical readers here so
 * LiveForYouService.actionFor's per-kind mapping binds:
 *   • trip_signal     — buildTripSignalLiveCandidates (trip-scoped; the viewer's
 *                       own accepted trips, anchored on a saved stop)
 *   • event_state     — buildEventStateLiveCandidates (loadNearbyEvents, the
 *                       privacy-complete events reader the Map gateway uses)
 *   • hidden_gem      — buildGemLiveCandidates (public gems only, fresh state)
 *   • social_presence — buildSocialPresenceLiveCandidates (k-anonymity floor)
 *   • buddy           — buildBuddyLiveCandidates (behind the RAB flag, city-area)
 * Each producer is fail-soft; a resolved candidate wins the per-subject slot over
 * a bare place_state one inside buildLiveForYou.
 *
 * ORDER IS PRIORITY. buildLiveForYou assembles in candidate order and stops at
 * the ≤4 bound, so the most decision-relevant, time-bound kinds come first: the
 * viewer's OWN trip milestone, then an event that is on at the place, then who
 * was there, then the gem, then buddy availability, then the speculative
 * place-state read.
 */
async function assembleLiveCandidates(
  sc: any,
  viewer: WallViewerContext,
  viewerId: string,
  placeRefs: PublicPlaceRef[],
  rabEnabled: boolean, asked: AskedFor,
): Promise<LiveForYouCandidate[]> {
  const placeState: LiveForYouCandidate[] = placeRefs.map((p) => ({
    subjectId: p.placeId,
    liveObjectType: "place_state" as const,
    subject: p,
  }));
  const [gems, social, buddies, events, tripSignals] = await Promise.all([
    buildGemLiveCandidates(sc, placeRefs, { asked }).catch((err) => {
      logger.warn({ err }, "wall: gem live producer failed");
      return [] as LiveForYouCandidate[];
    }),
    buildSocialPresenceLiveCandidates(sc, viewerId, viewer.followedCreatorIds, placeRefs).catch((err) => {
      logger.warn({ err }, "wall: social presence live producer failed");
      return [] as LiveForYouCandidate[];
    }),
    buildBuddyLiveCandidates(sc, placeRefs, { rabEnabled, asked }).catch((err) => {
      logger.warn({ err }, "wall: buddy live producer failed");
      return [] as LiveForYouCandidate[];
    }),
    buildEventStateLiveCandidates(sc, viewerId, placeRefs, { asked }).catch((err) => {
      logger.warn({ err }, "wall: event state live producer failed");
      return [] as LiveForYouCandidate[];
    }),
    buildTripSignalLiveCandidates(sc, viewerId, viewer.viewerTripIds, placeRefs).catch((err) => {
      logger.warn({ err }, "wall: trip signal live producer failed");
      return [] as LiveForYouCandidate[];
    }),
  ]);
  // Resolved kinds first so, on a per-subject collision, the concrete fact wins
  // the slot over a speculative place_state intel read (buildLiveForYou prefers a
  // resolved candidate anyway; this ordering makes the intent explicit).
  return [...tripSignals, ...events, ...social, ...gems, ...buddies, ...placeState];
}

// ── Schemas ────────────────────────────────────────────────────────────────

const wallQuerySchema = z.object({
  mode: z.enum(["for_you", "following"]).optional().default("for_you"),
  cursor: z.string().max(4096).optional(),
  session_intent: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional(),
});

const sessionIntentSchema = z.object({ text: z.string().min(1).max(120) });

const impressionSchema = z.object({
  objectId: z.string().min(1).max(200),
  objectType: z.string().min(1).max(40),
  session: z.string().max(200).optional(),
});

const actionSchema = z.object({
  objectId: z.string().min(1).max(200),
  objectType: z.string().min(1).max(40),
  action: z.enum(["open", "tap", "save", "hide", "report", "follow", "share"]),
  session: z.string().max(200).optional(),
});

// ── GET /wall ────────────────────────────────────────────────────────────────

router.get(
  "/wall",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client: sc, user } = auth;

    if (!(await isFlagEnabled(sc, "wall_enabled"))) {
      sendError(res, "feature_disabled", "The Wall is not enabled");
      return;
    }

    res.setHeader("Cache-Control","private, no-store");
    const parsed = wallQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendError(res, "invalid_payload", "Invalid Wall query");
      return;
    }
    const { mode, cursor, session_intent } = parsed.data;
    const evaluatedAt = Date.now();
    const limit = parsed.data.limit ?? DEFAULT_LIMIT;

    const [inputIntelEnabled, discoveryEnabled, liveEnabled, compassHandoffEnabled, rabEnabled] =
      await Promise.all([
        isFlagEnabled(sc, "wall_input_intelligence_enabled"),
        isFlagEnabled(sc, "wall_discovery_insertions_enabled"),
        isFlagEnabled(sc, "wall_live_for_you_enabled"),
        isFlagEnabled(sc, "wall_compass_handoff_enabled"),
        // BOTH the Wall flag and the RAB master — see isWallRabEnabled.
        isWallRabEnabled(sc),
      ]);

    const useRoamCatalog = await isFlagEnabled(sc, "roam_v2_for_you_enabled");
    if (!useRoamCatalog && cursor?.startsWith("rw1.")) {
      sendError(res, "invalid_payload", "This Home page has expired. Refresh the feed.");
      return;
    }

    const [viewer, asked] = await Promise.all([loadViewerContext(sc, user.id), askedBy(sc, user.id)]), choices = mode === "for_you" ? asked.choices : DEFAULT_CHOICES; // the Following list is the viewer's own; what is said around it is not

    // ── Session intent (spec §17). A per-request `session_intent` query param is
    //    a TEMPORARY steer (parsed fresh, not persisted); otherwise the stored
    //    intent applies. Both are ignored unless the phase flag is on.
    //
    //    FOR YOU ONLY (spec §5 / TABLE 1). Following is the strict-chronology
    //    trust anchor: "No relevance reordering. Apply only safety/visibility
    //    filters." An intent steer is a relevance filter, so it must never touch
    //    Following — resolving it here would also echo an active `sessionIntent`
    //    in the Following response and let a steer that dropped the tail make
    //    `caughtUp` claim "all caught up" over a filtered subset. So the intent is
    //    resolved (and later steered + echoed) ONLY in For You.
    let sessionIntent: StructuredIntent | undefined;
    if (inputIntelEnabled && mode === "for_you") {
      try {
        if (session_intent && session_intent.trim()) {
          sessionIntent = await parseIntent(sc, user.id, session_intent, {
            city: viewer.currentCity,
          });
        } else {
          sessionIntent = (await getStoredIntent(sc, user.id)) ?? undefined;
        }
      } catch (err) {
        logger.warn({ err }, "wall: session intent resolution failed");
        sessionIntent = undefined;
      }
    }

    // ── For You cursor carries the rank session snapshot so pages don't drift.
    const forYouCursor = mode === "for_you" && cursor ? decodeForYouCursor(cursor) : null;
    const followingCursor = mode === "following" && cursor ? decodeFollowingCursor(cursor) : null;

    const assemble = async (
      wanted?: string[],
      includeOpportunities = true,
      scan?: { mediaViewer: ViewerResolved; suppressions: Set<string> },
    ) => {
      const loaded = await loadCandidates(sc, mode, viewer, {
        wanted,
        snapshotAtIso: forYouCursor?.snapshotAt,
        discoveryEnabled,
        // Following pagination slides its fetch window down to the cursor so the
        // tail past CANDIDATE_FETCH is reachable (and `caughtUp` stays honest).
        followingCursorPublishedAt: followingCursor?.publishedAt,
        viewerId: user.id,
      });

      // ── Supplementary object types (spec §6): Postcards (§10), video/media (§11)
      //    and Shared Moments (§12). Each loader is independent and fail-soft
      //    (spec §34): it degrades to an empty set on any failure, so it costs the
      //    feed one object TYPE, never the feed. They fetch OTHER canonical rows
      //    (or the same posts with real media) and are merged + deduped into the
      //    Post spine, which is left untouched. Every merged candidate still runs
      //    through the SAME eligibility → block → visibility gate below.
      const loaderViewer = {
        viewerId: user.id,
        followedCreatorIds: viewer.followedCreatorIds,
      };
      // Give the supplementary loaders the SAME created-at horizon as the Post spine
      // (loadCandidates, above) so their pages line up with it (§28). For You freezes
      // to the rank-session snapshot (nothing published mid-session enters the set);
      // Following slides the window down to the cursor's publishedAt so postcards /
      // moments OLDER than the newest LOADER_FETCH stay reachable on later pages and
      // keep their distinct identity (rather than reappearing as plain posts via the
      // spine). Exactly one of the two is set, per mode.
      const loaderOpts =
        mode === "for_you"
          ? { snapshotAtIso: forYouCursor?.snapshotAt, wanted }
          : {
              followingCursorPublishedAt: followingCursor?.publishedAt,
              wanted,
            };
      // RAB contextual opportunities (§19) are For You only: Following is the
      // strict-chronology trust anchor of followed PEOPLE's content (TABLE 1) and
      // an availability signal is not a post. The loader re-reads BOTH flags
      // itself (fail-closed); the route's `rabEnabled` short-circuits the call.
      const opportunityViewer = {
        ...loaderViewer,
        currentCity: viewer.currentCity,
        upcomingTripCities: viewer.upcomingTripCities,
        interests: viewer.interests,
      };
      const emptyLoad = (): LoadedWallCandidates => ({
        candidates: [],
        signals: new Map(),
        placeByObject: new Map(),
      });
      // A loader that THREW is as failed as one that returned `failed: true`; both
      // must reach `degraded` or the §34 empty set is again indistinguishable from
      // a genuinely quiet lane.
      const failedLoad = (): LoadedWallCandidates => ({
        ...emptyLoad(),
        failed: true,
      });
      const [postcardsLoaded, mediaLoaded, momentsLoaded, opportunitiesLoaded] =
        await Promise.all([
          loadPostcardCandidates(sc, mode, loaderViewer, loaderOpts).catch(
            (err) => {
              logger.warn(
                { err },
                "wall: postcard loader threw — no postcards",
              );
              return failedLoad();
            },
          ),
          loadVideoMediaCandidates(sc, user.id, loaderOpts, scan?.mediaViewer).catch((err) => {
            logger.warn(
              { err },
              "wall: video/media loader threw — no media objects",
            );
            return failedLoad();
          }),
          loadSharedMomentCandidates(sc, user.id, loaderOpts).catch((err) => {
            logger.warn(
              { err },
              "wall: shared moment loader threw — no moments",
            );
            return failedLoad();
          }),
          mode === "for_you" && rabEnabled && includeOpportunities
            ? loadContextualOpportunityCandidates(
                sc,
                opportunityViewer,
                loaderOpts,
              ).catch((err) => {
                logger.warn(
                  { err },
                  "wall: RAB opportunity loader threw — no buddy opportunities",
                );
                return failedLoad();
              })
            : Promise.resolve(emptyLoad()),
        ]);
      const merged = mergeLoadedCandidates(
        loaded,
        postcardsLoaded,
        mediaLoaded,
        momentsLoaded,
        opportunitiesLoaded,
      );

      // ── §34 degradation ledger. A lane lands here ONLY when its canonical read
      //    FAILED; a lane that answered with no rows contributes nothing, so an
      //    absent `degraded` is a positive statement that the feed is honestly
      //    empty rather than broken.
      const degradedLanes: WallLane[] = [];
      if (!viewer.followGraphKnown) degradedLanes.push("follow_graph");
      if (loaded.spineFailed) degradedLanes.push("spine");
      if (postcardsLoaded.failed) degradedLanes.push("postcards");
      if (mediaLoaded.failed) degradedLanes.push("media");
      if (momentsLoaded.failed) degradedLanes.push("moments");
      if (opportunitiesLoaded.failed) degradedLanes.push("opportunities");

      // Steer For You only (spec §5). `sessionIntent` is already undefined outside
      // For You (resolved above only in that mode); the explicit mode guard keeps
      // the invariant local and obvious: Following candidates are never filtered by
      // a relevance steer.
      const steered =
        mode === "for_you"
          ? applyIntentSteer(await chosenForWall(user.id, merged, choices), sessionIntent)
          : merged.candidates;

      // ── Viewer engagement read-back (spec §2 save · §7/§32 hide · §41).
      //    Both are fail-soft and both are read from DEPLOYED stores. `saved` makes
      //    the bookmark server truth; `suppressed` is the loop's return leg — an
      //    object the viewer said they were not interested in is dropped for them
      //    by the visibility gate below, not merely demoted.
      const [savedObjectIds, suppressedObjectIds] = await Promise.all([
        // Only post-like candidates have a `post_saves` row; a shared moment and a
        // Buddy profile live in other id spaces, so sending their ids would be a
        // guaranteed miss on every request.
        loadViewerSaves(
          sc,
          user.id,
          steered
            .filter((c) => SAVEABLE_OBJECT_TYPES.has(c.objectType))
            .map((c) => c.canonicalObjectId),
        ),
        scan?.suppressions ?? loadViewerSuppressions(sc, user.id),
      ]);

      // ── Gate + project (eligibility/block/visibility BEFORE ordering, §23/§24).
      const projectViewer: ProjectViewerContext = {
        viewerId: user.id, asked,
        viewerTripIds: viewer.viewerTripIds,
        followedCreatorIds: viewer.followedCreatorIds,
        currentCity: viewer.currentCity,
        compassHandoffEnabled,
        savedObjectIds,
        suppressedObjectIds,
      };
      let projections: WallProjection[] = [];
      try {
        projections = await projectObjects(sc, steered, projectViewer);
      } catch (err) {
        logger.warn(
          { err },
          "wall: projection failed — empty social feed (safe)",
        );
        projections = [];
        degradedLanes.push("projection");
      }

      return { loaded, merged, projections, projectViewer, degradedLanes };
    };

    let rendered: Awaited<ReturnType<typeof assemble>> | undefined;
    let catalogPage:
      | {
          ids: string[];
          nextCursor: string | null;
          resumeCursor?: string;
          session?: string;
          ranks?: Map<string, number>;
        }
      | undefined;
    if (useRoamCatalog) {
      const ranked = mode === "for_you";
      const scope: WatchScope = ranked
        ? {
            surface: "home_for_you",
            city: viewer.currentCity ?? null,
            discovery: discoveryEnabled,
            opportunities: rabEnabled,
            intent: createHash("sha256")
              .update(
                JSON.stringify([
                  sessionIntent?.filters,
                  sessionIntent?.keywords,
                ]),
              )
              .digest("hex"),
          }
        : { surface: "home_following", city: viewer.currentCity ?? null };
      try {
        let frozen = cursor
          ? await watchSlate(sc, user.id, scope, cursor, null)
          : null;
        if (cursor && !frozen) {
          sendError(
            res,
            "invalid_payload",
            "This Home page has expired. Refresh the feed.",
          );
          return;
        }
        const age = ageForFailClosedFilter(await resolveGateAge(sc, user.id));
        const profile = await sc
          .from("profiles")
          .select("location_country")
          .eq("id", user.id)
          .maybeSingle();
        if (profile.error) throw Error("Viewer context unavailable.");
        const membership = async (
          wanted: string[] | null,
        ): Promise<string[]> => {
          const { data, error } = await sc.rpc("roam_home_ids", {
            actor: user.id,
            wanted,
            country: profile.data?.location_country ?? null,
            age_years: age,
            ranked,
            include_public: ranked && discoveryEnabled,
          });
          if (error || !Array.isArray(data))
            throw Error("Home catalog unavailable.");
          return data;
        };
        const read = async (batch: string[]) => {
          const allowed = await membership(batch);
          const result = await assemble(
            allowed,
            ranked && rabEnabled && allowed.length < batch.length,
          );
          if (result.degradedLanes.length)
            throw Error(
              "Home source unavailable: " + result.degradedLanes.join(","),
            );
          return result.projections
            .filter((p) => batch.includes(p.canonicalObjectId))
            .map((p) => ({ id: p.canonicalObjectId }));
        };
        if (ranked && !frozen) {
          const ids = await membership(null);
          const projections: WallProjection[] = [];
          const signals = new Map<string, WallRankSignals>();
          const collect = (assembled: Awaited<ReturnType<typeof assemble>>) => {
            if (assembled.degradedLanes.length)
              throw Error(
                "Home source unavailable: " + assembled.degradedLanes.join(","),
              );
            projections.push(...assembled.projections);
            for (const [key, value] of assembled.merged.signals)
              signals.set(key, value);
          };
          if (ids.length) {
            // Resolve this viewer once for the catalog scan. Page reads below
            // resolve current access again, including on the first response.
            const [mediaViewer, suppressions] = await Promise.all([
              resolveMediaViewer(sc, user.id, { needFollows: true }),
              loadViewerSuppressions(sc, user.id),
            ]);
            for (let i = 0; i < ids.length; i += 48) {
              collect(await assemble(ids.slice(i, i + 48), false, { mediaViewer, suppressions }));
            }
          }
          if (rabEnabled) collect(await assemble([], true));
          const baseline = await rankForYou(
            sc,
            projections,
            buildForYouRankViewer(viewer, user.id),
            { limit, signals, fullSlate: true },
          );
          // Apply the Wall's insertion budget before the Roam ordering. When
          // every social post has current facts, its native order and grouping
          // must survive the final response.
          const mixed = applyFeedDiversity(baseline.items, DEFAULT_FEED_DIVERSITY_POLICY).items;
          const social = mixed
            .filter((p) => SAVEABLE_OBJECT_TYPES.has(p.objectType))
            .map((p) => ({ id: p.canonicalObjectId, projection: p }));
          const ordered = await orderLiveForYou(
            sc,
            user.id,
            social,
            evaluatedAt,
          );
          let index = 0;
          const combined = mixed.flatMap((p) =>
            SAVEABLE_OBJECT_TYPES.has(p.objectType)
              ? (ordered[index++]?.projection ?? [])
              : p,
          ), lifted = liftLanguages(combined, (p) => signals.get(p.canonicalObjectId)?.originalLanguage, choices);
          frozen = await watchSlate(
            sc,
            user.id,
            scope,
            null,
            lifted.map((p) => p.canonicalObjectId),
          );
          if (!frozen) throw Error("Home snapshot unavailable.");
        }
        const result = await discoveryPage(
          sc,
          user.id,
          scope,
          frozen,
          limit,
          () => membership(null),
          read,
        );
        const pageIds = result.page.map((p) => p.id);
        const current = await membership(pageIds);
        rendered = await assemble(
          current,
          ranked && rabEnabled && current.length < pageIds.length,
        );
        if (rendered.degradedLanes.length)
          throw Error("Home page sources unavailable.");
        catalogPage = {
          ids: pageIds,
          nextCursor: result.nextCursor,
          resumeCursor: result.resumeCursor,
          session: ranked ? frozen?.slate.id : undefined,
          ranks:
            ranked && frozen
              ? new Map(frozen.slate.ids.map((id, index) => [id, index]))
              : undefined,
        };
      } catch (err) {
        logger.warn({ err }, "Home catalog unavailable");
        sendError(
          res,
          "degraded_unavailable",
          "Could not load Home. Please try again.",
        );
        return;
      }
    }
    const { loaded, merged, projections, projectViewer, degradedLanes } =
      rendered ?? (await assemble());
    // ── Order per mode.
    let items: WallProjection[] = [];
    let nextCursor: string | undefined;
    let caughtUp: boolean | undefined;

    if (catalogPage) {
      const available = new Map(projections.map(item => [item.canonicalObjectId,item]));
      items = catalogPage.ids.flatMap(id => available.get(id) ?? []);
      nextCursor = catalogPage.nextCursor ?? undefined;
      if (mode === "following") caughtUp = !nextCursor && !degradedLanes.length;
      if (catalogPage.session && catalogPage.ranks) {
        const {session,ranks} = catalogPage;
        items = items.map(p=>({...p,ranking:{session,version:WALL_RANK_VERSION,rank:ranks.get(p.canonicalObjectId)!}}));
      }
    } else if (mode === "following") {
      const built = buildFollowing(projections, {
        limit,
        cursor: followingCursor,
        // Only claim "caught up" when the followed-post fetch actually reached the
        // end — never merely because a capped 150-row window was exhausted (§27).
        reachedEnd: loaded.followingReachedEnd,
      });
      items = built.items;
      caughtUp = built.caughtUp;
      nextCursor = built.nextCursor ? encodeFollowingCursor(built.nextCursor) : undefined;
      // A lane that could have carried followed content and did not answer means
      // the end of that content was never established. `loaded.spineFailed`
      // already forces reachedEnd=false, but the projection gate and the
      // supplementary lanes sit downstream of it, so the claim is withdrawn here
      // too rather than relying on one upstream flag to cover all of them.
      if (degradedLanes.length > 0) caughtUp = false;
    } else {
      const rankViewer = buildForYouRankViewer(viewer, user.id);
      const built = await rankForYou(sc, projections, rankViewer, {
        limit,
        cursor: forYouCursor,
        signals: merged.signals,
      });
      items = built.items;
      nextCursor = built.nextCursor ? encodeForYouCursor(built.nextCursor) : undefined;

      // ── Feed Diversity Controller (For You only, spec §15). Reorders to
      //    prevent one-creator floods / five-videos-in-a-row, and prunes
      //    over-budget discovery insertions so For You never becomes a disguised
      //    Discovery page. Following is a strict-chronology trust anchor and is
      //    deliberately NOT reordered.
      //    The §15 ANNOTATION cap is not applied here and must not be: at this
      //    point no object carries a context thread yet (attachContextThreads
      //    runs below), so an annotation pass here is a no-op by construction.
      //    attachContextThreads owns it — it is handed
      //    maxContextThreadsInWindow and declines to build the excess thread.
      const diversified = applyFeedDiversity(items, DEFAULT_FEED_DIVERSITY_POLICY);
      items = liftLanguages(diversified.items, (p) => merged.signals.get(p.canonicalObjectId)?.originalLanguage, choices);
    }

    // ── Live For You strip: bounded, multi-kind, from the feed's places (§4).
    //    The §4 "do not repeat a live signal that already appears in the strip"
    //    rule is enforced on the FEED side — attachContextThreads (below) dedups
    //    context threads against the strip, by subject for `live_place` and by
    //    (subject, kind) for every other place-anchored kind. The
    //    strip itself is therefore built from the feed's relevant places WITHOUT
    //    self-deduping against them (self-dedup would empty it, since every
    //    candidate subject is by construction a feed place).
    const feedPlaceRefs: PublicPlaceRef[] = [];
    const seenFeedPlaces = new Set<string>();
    for (const it of items) {
      const placeRef = it.place ?? merged.placeByObject.get(it.canonicalObjectId);
      if (placeRef && !seenFeedPlaces.has(placeRef.placeId)) {
        seenFeedPlaces.add(placeRef.placeId);
        feedPlaceRefs.push(placeRef);
      }
    }
    //    The candidate assembly is deferred behind the strip's own flag (see
    //    buildLiveStrip): with wall_live_for_you_enabled OFF the first page pays
    //    for none of the producer reads.
    const liveStrip = await buildLiveStrip(
      sc,
      liveEnabled,
      () => assembleLiveCandidates(sc, viewer, user.id, feedPlaceRefs, rabEnabled, asked),
      { limit: MAX_LIVE_FOR_YOU },
    );
    const liveForYou = liveStrip.items;
    if (liveStrip.failed) degradedLanes.push("live");

    // ── Context Threads (spec §8/§9): attach an OPTIONAL compact bridge beneath
    //    an object ONLY where the §9 gate says it earns its place. Behind
    //    wall_context_threads_enabled (checked once in attachContextThreads).
    //    Dedups against the Live For You strip (§4/§15) and caps annotations per
    //    window (§15 maxContextThreadsInWindow). Runs in both modes.
    const liveStripSubjectIds = new Set<string>(liveForYou.map((i) => i.subjectId));
    // §4 needs the strip's (subject, KIND) pairs, not just its subjects: a
    // `hidden_gem` thread repeats a `hidden_gem` strip item, and must not be
    // suppressed by an unrelated `buddy` one. Without this set the dedup could
    // only ever fire for `live_place` — every other kind hardcoded `false`.
    const liveStripSignals = new Set<string>(
      liveForYou.map((i) => liveStripSignalKey(i.subjectId, i.liveObjectType)),
    );
    try {
      items = await attachContextThreads(sc, items, projectViewer, {
        maxContextThreadsInWindow: DEFAULT_FEED_DIVERSITY_POLICY.maxContextThreadsInWindow,
        liveStripSubjectIds,
        liveStripSignals,
        rabEnabled,
      });
    } catch (err) {
      logger.warn({ err }, "wall: context thread attach failed — items unannotated");
    } items = withFeedback(items, mode, merged.signals, user.id);

    const body: WallResponse = {
      mode,
      sessionIntent,
      liveForYou: wallLiveStripForViewer(liveForYou, items.map((it) => it.place ?? merged.placeByObject.get(it.canonicalObjectId)), user.id), // census-media §43: built as before, then a strip item about a place ONLY withheld posts on this page point at is dropped
      items: wallItemsForViewer(items, user.id), // census-media §43: ranked, diversified and threaded as before; only then does a non-owner lose a withheld post's place, its place actions and its place-anchored thread
      nextCursor,
      resumeCursor:catalogPage?.resumeCursor,
      caughtUp,
      // Omitted entirely when nothing failed — see WallResponse.degraded.
      degraded: degradedLanes.length > 0 ? degradedLanes : undefined,
      generatedAt: new Date(evaluatedAt).toISOString(),
    };
    res.status(200).json(body);
  }),
);

// ── GET /wall/live ───────────────────────────────────────────────────────────

router.get(
  "/wall/live",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client: sc, user } = auth;

    if (!(await isFlagEnabled(sc, "wall_enabled"))) {
      sendError(res, "feature_disabled", "The Wall is not enabled");
      return;
    }
    const liveEnabled = await isFlagEnabled(sc, "wall_live_for_you_enabled");

    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(Math.trunc(limitRaw), MAX_LIVE_FOR_YOU))
      : MAX_LIVE_FOR_YOU;

    // Live-strip candidates are the places from the viewer's recent followed
    // content — a viewer-relevant, bounded set, NOT a city-wide scan (spec §4).
    // The strip is multi-kind (§4/TABLE 0): place_state from the intel projection
    // plus trip_signal / event_state / social_presence / hidden_gem / buddy from
    // their own canonical readers (assembleLiveCandidates).
    //
    // ALL of it sits inside the thunk buildLiveStrip only calls when the flag is
    // ON. The strip IS this route's entire response, so with the flag off the
    // route must cost nothing beyond the flag reads themselves — not the viewer
    // context, not the followed-content window, not the producers.
    const liveRefs: PublicPlaceRef[] = []; const liveStrip = await buildLiveStrip( // census-media §43: liveRefs collects every ref the strip is built from, marks included
      sc,
      liveEnabled,
      async () => {
        const viewer = await loadViewerContext(sc, user.id);
        // BOTH the Wall flag and the RAB master — see isWallRabEnabled.
        const rabEnabled = await isWallRabEnabled(sc);
        const loaded = await loadCandidates(sc, "following", viewer, { discoveryEnabled: false, viewerId: user.id });
        // The strip's subjects ARE the viewer's recent followed places. If the
        // graph or the spine that yields them could not be read, the strip has
        // no subject set — "no live signals" would be an answer to a question
        // that was never asked. Surfacing it as a failure is what lets the
        // route report `degraded` instead of a confident empty strip.
        if (!viewer.followGraphKnown || loaded.spineFailed) {
          throw new Error("wall/live: the strip's place source could not be read");
        }
        const seen = new Set<string>();
        const placeRefs: PublicPlaceRef[] = [];
        for (const [, placeRef] of loaded.placeByObject) { liveRefs.push(placeRef);
          if (seen.has(placeRef.placeId)) continue;
          seen.add(placeRef.placeId);
          placeRefs.push(placeRef);
        }
        return assembleLiveCandidates(sc, viewer, user.id, placeRefs, rabEnabled, await askedBy(sc, user.id));
      },
      { limit },
    );
    // On THIS route the strip is the entire answer, and "nothing is live right
    // now" is its most ordinary honest result — so a failed build that returns
    // the same empty array is the worst possible place for the two to be
    // indistinguishable. `degraded` is omitted when nothing failed (§34).
    res.status(200).json({
      liveForYou: wallLiveStripForViewer(liveStrip.items, liveRefs, user.id), // census-media §43: as on GET /wall
      degraded: liveStrip.failed ? (["live"] satisfies WallLane[]) : undefined,
      generatedAt: new Date().toISOString(),
    });
  }),
);

// ── POST /wall/session-intent ────────────────────────────────────────────────

router.post(
  "/wall/session-intent",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client: sc, user } = auth;

    if (!(await isFlagEnabled(sc, "wall_enabled"))) {
      sendError(res, "feature_disabled", "The Wall is not enabled");
      return;
    }
    if (!(await isFlagEnabled(sc, "wall_input_intelligence_enabled"))) {
      sendError(res, "feature_disabled", "Wall input intelligence is not enabled");
      return;
    }

    const parsed = sessionIntentSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload", "Session intent text is required");
      return;
    }

    const { id, limit: rlLimit, windowMs } = WALL_RATE_LIMITS.sessionIntent;
    const rl = checkRateLimit(id, user.id, rlLimit, windowMs);
    if (!rl.allowed) {
      res.setHeader("Retry-After", Math.ceil(rl.retryAfterMs / 1000).toString());
      sendError(res, "rate_limited", "Too many intent updates. Please wait.");
      return;
    }

    const viewer = await loadViewerContext(sc, user.id);
    const intent = await parseIntent(sc, user.id, parsed.data.text, { city: viewer.currentCity });
    await setStoredIntent(sc, user.id, intent, parsed.data.text);
    res.status(200).json({ sessionIntent: intent, intentResolution: intent.resolution }); // W71: see IntentResolution
  }),
);

// ── DELETE /wall/session-intent ──────────────────────────────────────────────

router.delete(
  "/wall/session-intent",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client: sc, user } = auth;

    if (!(await isFlagEnabled(sc, "wall_enabled"))) {
      sendError(res, "feature_disabled", "The Wall is not enabled");
      return;
    }
    await clearStoredIntent(sc, user.id);
    res.status(200).json({ cleared: true });
  }),
);

// ── POST /wall/impression ────────────────────────────────────────────────────

router.post(
  "/wall/impression",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client: sc, user } = auth;

    if (!(await isFlagEnabled(sc, "wall_enabled"))) {
      sendError(res, "feature_disabled", "The Wall is not enabled");
      return;
    }

    const parsed = impressionSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload", "objectId and objectType are required");
      return;
    }
    // Rate-limit mutation endpoints (spec §37): a generous window that stops
    // impression flooding / self-engagement manipulation without hurting real use.
    const { id, limit: rlLimit, windowMs } = WALL_RATE_LIMITS.impression;
    const rl = checkRateLimit(id, user.id, rlLimit, windowMs);
    if (!rl.allowed) {
      res.setHeader("Retry-After", Math.ceil(rl.retryAfterMs / 1000).toString());
      sendError(res, "rate_limited", "Too many impressions. Please slow down.");
      return;
    }

    recordWallEvent(
      sc,
      RankingEvent.ITEM_IMPRESSION,
      parsed.data.objectId,
      parsed.data.objectType,
      user.id,
      parsed.data.session ?? null,
    );
    res.status(202).json({ ok: true });
  }),
);

// ── POST /wall/action ────────────────────────────────────────────────────────

const ACTION_EVENT: Record<string, string> = {
  open: RankingEvent.ITEM_OPENED,
  tap: RankingEvent.ITEM_OPENED,
  save: RankingEvent.ITEM_SAVED,
  hide: RankingEvent.ITEM_HIDDEN,
  report: RankingEvent.ITEM_REPORTED,
  follow: RankingEvent.ITEM_OPENED,
  share: RankingEvent.ITEM_OPENED,
};

router.post(
  "/wall/action",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client: sc, user } = auth;

    if (!(await isFlagEnabled(sc, "wall_enabled"))) {
      sendError(res, "feature_disabled", "The Wall is not enabled");
      return;
    }

    const parsed = actionSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload", "objectId, objectType and a valid action are required");
      return;
    }
    const { id, limit: rlLimit, windowMs } = WALL_RATE_LIMITS.action;
    const rl = checkRateLimit(id, user.id, rlLimit, windowMs);
    if (!rl.allowed) {
      res.setHeader("Retry-After", Math.ceil(rl.retryAfterMs / 1000).toString());
      sendError(res, "rate_limited", "Too many actions. Please slow down.");
      return;
    }

    const eventType = ACTION_EVENT[parsed.data.action] ?? RankingEvent.ITEM_OPENED;
    recordWallEvent(sc, eventType, parsed.data.objectId, parsed.data.objectType, user.id, parsed.data.session ?? null);
    res.status(202).json({ ok: true });
  }),
);

// ── GET /wall/quick-media ────────────────────────────────────────────────────

/**
 * Stories / Quick Media data source (spec §18): the followed people's
 * short-lived media (media_assets within 24 h), visibility- and block-filtered
 * by the canonical post policy. Items carry stored storage references; the
 * client signs private-bucket bytes through its existing hydration path.
 *
 * Fails soft to an empty row (§34) — a broken source must never block the feed.
 */
router.get(
  "/wall/quick-media",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client: sc, user } = auth;

    if (!(await isFlagEnabled(sc, "wall_enabled"))) {
      sendError(res, "feature_disabled", "The Wall is not enabled");
      return;
    }

    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(Math.trunc(limitRaw), MAX_QUICK_MEDIA_ITEMS))
      : MAX_QUICK_MEDIA_ITEMS;

    let row: Awaited<ReturnType<typeof loadQuickMediaRow>> = { items: [], failed: false };
    try {
      row = await loadQuickMediaRow(sc, user.id, { limit });
    } catch (err) {
      logger.warn({ err }, "wall: quick media load threw — degrading to an empty row");
      row = { items: [], failed: true };
    }
    // §34 still returns the empty row; it just no longer PRETENDS the row is
    // empty because nobody posted. An absent `degraded` is the positive claim.
    res.status(200).json({
      items: row.items,
      degraded: row.failed ? (["quick_media"] satisfies WallLane[]) : undefined,
      generatedAt: new Date().toISOString(),
    });
  }),
);

// ── POST /wall/revalidate ────────────────────────────────────────────────────

/**
 * Columns the revalidation gate needs. Deliberately its own list rather than a
 * reuse of POST_COLUMNS: this read wants the tombstone (`deleted_at`) and none
 * of the ranking counters, and it must not drift when the feed spine's select
 * list changes for ranking reasons.
 */
const REVALIDATE_COLUMNS =
  "id, author_id, trip_id, visibility, status, post_status, deleted_at, created_at, published_at, location_privacy_mode, canonical_place_id"; // location_privacy_mode: verifier F6, so publishedAt below can tell a "Publish after I leave" post

/** Hard cap on ids one revalidation call may carry (the client caches 12). */
export const MAX_REVALIDATE_IDS = 50;

const revalidateSchema = z.object({
  objectIds: z.array(z.string().min(1).max(200)).min(1).max(MAX_REVALIDATE_IDS),
});

/**
 * Revalidate cached Wall projections against the CANONICAL gate (spec §37:
 * "Moderation takedowns propagate to cached Wall projections"; §31: "revalidate
 * eligibility").
 *
 * WHY THIS EXISTS. The client persists the first page for up to 24 h
 * (features/wall/services/wallPrefetch) and paints it when a live fetch fails.
 * Server-side propagation was already real — `passesEligibility` drops a
 * taken-down object on every request — but the offline cache was the one path
 * on which a taken-down object could still paint, because nothing ever
 * re-checked it. This is that re-check.
 *
 * IT RETURNS WHAT IS STILL ELIGIBLE, NOT WHAT WAS REVOKED. An allowlist is
 * fail-closed by construction: an id the server cannot positively re-admit — a
 * deleted row, a taken-down row, an author who deactivated, a block that now
 * exists, a visibility tier the viewer has fallen out of, an object type this
 * gate cannot resolve, or simply an unreadable database — is absent from the
 * answer, and the client drops it. A revoked-list would have had to enumerate
 * every reason a thing can vanish, and would have failed OPEN on the one it
 * forgot.
 *
 * IT RE-RUNS THE REAL GATE, not a copy of it. The ids are loaded back out of
 * `posts`, rebuilt as candidates and pushed through `projectObjects` — the same
 * eligibility → block → visibility path the feed uses (§37: "Server-side
 * eligibility is authoritative; never rely on client hiding"). There is no
 * second moderation predicate to drift.
 *
 * The client cannot reach this while genuinely offline, and nothing can
 * propagate to a device with no network. What it guarantees is that the cache is
 * corrected at the FIRST moment the device can reach the server, and that the
 * correction is persisted — so a takedown that lands during an offline stretch
 * is honoured before the cache is painted again.
 */
router.post(
  "/wall/revalidate",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client: sc, user } = auth;

    if (!(await isFlagEnabled(sc, "wall_enabled"))) {
      sendError(res, "feature_disabled", "The Wall is not enabled");
      return;
    }

    const parsed = revalidateSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload", "objectIds must be a non-empty array of ids");
      return;
    }
    const { id, limit: rlLimit, windowMs } = WALL_RATE_LIMITS.revalidate;
    const rl = checkRateLimit(id, user.id, rlLimit, windowMs);
    if (!rl.allowed) {
      res.setHeader("Retry-After", Math.ceil(rl.retryAfterMs / 1000).toString());
      sendError(res, "rate_limited", "Too many revalidation requests. Please slow down.");
      return;
    }

    const requested = [...new Set(parsed.data.objectIds)];
    const generatedAt = new Date().toISOString();

    let rows: any[] = [];
    try {
      const { data, error } = await sc
        .from("posts")
        .select(REVALIDATE_COLUMNS)
        .in("id", requested);
      // Fail CLOSED. An unreadable posts table is not "everything is still
      // fine" — it is "nothing can be confirmed", and the cache is dropped.
      if (error) {
        logger.warn({ err: error }, "wall: revalidate read failed — nothing re-admitted");
        res.status(200).json({ eligibleObjectIds: [], generatedAt });
        return;
      }
      rows = (data as any[]) ?? [];
    } catch (err) {
      logger.warn({ err }, "wall: revalidate read threw — nothing re-admitted");
      res.status(200).json({ eligibleObjectIds: [], generatedAt });
      return;
    }

    // The moderation/tombstone predicate the feed spine applies, restated over
    // the SAME columns (status='active' + post_status='published' + no
    // tombstone). Everything downstream of it — author account status, blocks,
    // visibility tiers — is projectObjects' job, below.
    const placeVisibility = await readCanonicalPlaceVisibility(sc, rows.flatMap(row => row?.canonical_place_id ? [String(row.canonical_place_id)] : []));
    if (!placeVisibility.ok) { res.json({ eligibleObjectIds: [], generatedAt }); return; }
    const live = rows.filter(
      (r) =>
        r &&
        String(r.status ?? "") === "active" &&
        String(r.post_status ?? "") === "published" &&
        r.deleted_at == null &&
        isPostPublished(r) && (!r.canonical_place_id || placeVisibility.visibleIds.has(String(r.canonical_place_id))),
    );
    if (live.length === 0) {
      res.status(200).json({ eligibleObjectIds: [], generatedAt });
      return;
    }

    // Author account status — the eligibility allowlist (§23). `passesEligibility`
    // reads an ABSENT status as 'active', so a FAILED read here must not leave the
    // statuses absent: that re-admitted a deactivated author's object on an outage
    // (census-wall §19). An unreadable status confirms nothing — fail closed.
    const authorIds = [...new Set(live.map((r) => String(r.author_id)))];
    const accountStatus = new Map<string, string>();
    try {
      const { data, error } = await sc
        .from("profiles")
        .select("id, account_status")
        .in("id", authorIds.slice(0, 500));
      if (error) throw error; // supabase-js RESOLVES on error; the catch below is only reachable this way
      for (const p of (data as any[]) ?? []) { if (p?.id) accountStatus.set(String(p.id), String(p.account_status ?? "")); }
    } catch (err) {
      logger.warn({ err }, "wall: revalidate author-status read failed — nothing re-admitted");
      res.status(200).json({ eligibleObjectIds: [], generatedAt }); return;
    }

    const candidates: WallCandidate[] = live.map((r) => ({
      // The type only has to be POST-LIKE for the gate to route the row through
      // decidePostReadable; which social presentation the client had cached is
      // irrelevant to whether the viewer may still see the object.
      objectType: "social_post",
      canonicalObjectId: String(r.id),
      authorId: String(r.author_id),
      visibility: r.visibility ?? null,
      tripId: r.trip_id ?? null,
      publishedAt: r.published_at == null && r.created_at == null ? generatedAt : wallPublishedAtForViewer(r, user.id), // verifier F6
      authorAccountStatus: accountStatus.get(String(r.author_id)) ?? null,
      isDeleted: false,
    }));

    const viewer = await loadViewerContext(sc, user.id);
    let survivors: WallProjection[] = [];
    try {
      survivors = await projectObjects(sc, candidates, {
        viewerId: user.id,
        viewerTripIds: viewer.viewerTripIds,
        followedCreatorIds: viewer.followedCreatorIds,
        // A hidden object stays hidden through a revalidation too — otherwise
        // the cache would keep resurrecting something the viewer dismissed.
        suppressedObjectIds: await loadViewerSuppressions(sc, user.id),
      });
    } catch (err) {
      logger.warn({ err }, "wall: revalidate projection failed — nothing re-admitted");
      survivors = [];
    }

    const eligible = new Set(survivors.map((p) => p.canonicalObjectId));
    res.status(200).json({
      eligibleObjectIds: requested.filter((objectId) => eligible.has(objectId)),
      generatedAt,
    });
  }),
);

export default router;

// ── census-media §43: a post's location mode, at the Wall's response ──────────
// Appended at the tail so no cited line above moves; ESM hoists imports and
// function declarations, and the constant below is read only at request time.
import { gemPlaceTest, withPostPlaceMark, postPlaceMarkedWithheldFrom } from "../lib/postPlaceDisclosure.js"; import { wallPublishedAtForViewer } from "../lib/postLocationDisclosureLifetime.js";

/**
 * The reason explainDiscovery gives when the ONLY thing that explains an
 * outside-graph post is that its place is a disclosure-permitted Hidden Gem.
 * Derived from explainDiscovery itself (a candidate that matches no earlier
 * rung), so it cannot drift from the string the ladder writes.
 */
const WALL_GEM_DISCOVERY_REASON: string | null =
  explainDiscovery({ authorId: "", isPermittedHiddenGem: true }, {})?.reason ?? null;

/**
 * The Wall page as a viewer may receive it. Every item is handed back as the
 * very same object, EXCEPT one whose place ref carries the withheld mark
 * (loadCandidates / loadPostcardCandidates set it from the owner's
 * location_privacy_mode) when the viewer is not its author. That item:
 *   - loses `place` (the ref's id, venue name and city);
 *   - loses every action that targets that place (See place, Ask Compass);
 *   - loses its context thread — every thread kind is anchored on the item's
 *     place (ContextThreadService.gatherContextThread), so a thread on a
 *     withheld place describes it;
 *   - is DROPPED when it is a discovery insertion whose only explanation was
 *     its place being a Hidden Gem: that reason describes the withheld place,
 *     and §13 does not show an unexplained outside-graph object.
 * Runs after ranking, diversity, the Live strip and context threads, so every
 * other item is exactly what it was, in the same order.
 */
export function wallItemsForViewer(items: WallProjection[], viewerId: string): WallProjection[] {
  const out: WallProjection[] = [];
  for (const item of items) {
    const place = item.place;
    if (!place || !postPlaceMarkedWithheldFrom(place, viewerId)) { out.push(item); continue; }
    if (item.objectType === "discovery" && WALL_GEM_DISCOVERY_REASON !== null && (item as { discoveryReason?: string }).discoveryReason === WALL_GEM_DISCOVERY_REASON) continue;
    const { contextThread: _thread, ...rest } = item as WallProjection & { contextThread?: unknown };
    out.push({
      ...rest,
      place: undefined,
      actions: (item.actions ?? []).filter((a) => !(a.targetType === "place" && a.targetId === place.placeId)),
    } as WallProjection);
  }
  return out;
}

/**
 * The Live For You strip as a viewer may receive it. The strip is BUILT exactly
 * as before, from every place the page points at; then an item is dropped when
 * its subject is a place that only withheld posts (of authors other than the
 * viewer) point at. A place that any disclosed post on the page also points at
 * was already disclosed by that post, so its strip items stay. Nothing is
 * added: the strip is the old strip minus entries.
 */
export function wallLiveStripForViewer(
  strip: LiveForYouItem[],
  refs: Iterable<PublicPlaceRef | null | undefined>,
  viewerId: string,
): LiveForYouItem[] {
  const disclosed = new Set<string>();
  const withheld = new Set<string>();
  for (const ref of refs) {
    if (!ref || !ref.placeId) continue;
    (postPlaceMarkedWithheldFrom(ref, viewerId) ? withheld : disclosed).add(ref.placeId);
  }
  if (withheld.size === 0) return strip;
  return strip.filter((i) => !(withheld.has(i.subjectId) && !disclosed.has(i.subjectId)));
}

// ── census-wall §19: the whole follow graph, and a spine over all of it ───────
// Appended at the tail so no cited line above moves (the §43 convention above).

/**
 * PostgREST's `db-max-rows` (Supabase ships 1,000). A range-less read is cut
 * here without any signal in the response, which is how the follow graph was
 * silently truncated. Pages are never asked to be larger than this.
 */
import { readWholeFollowGraph } from "../services/wall/wallFollowGraph.js";
export { FOLLOW_GRAPH_MAX_ROWS } from "../services/wall/wallFollowGraph.js";

/** Followed authors per spine query: keeps each `author_id=in.(…)` filter bounded. */
export const SPINE_AUTHOR_CHUNK = 500;
/**
 * The most followed authors the spine reads in one request — SPINE_MAX_AUTHORS /
 * SPINE_AUTHOR_CHUNK concurrent queries, so the page's serialized depth does not
 * grow with the graph. Past it, Following never claims the end.
 */
export const SPINE_MAX_AUTHORS = 2000;

/**
 * The followed spine over EVERY followed author, not the first 500. Each chunk
 * is the caller's own query (`chunkQuery`), so every chunk carries identical
 * filters; the chunks run concurrently and are merged newest-first. Because
 * each chunk returns its newest CANDIDATE_FETCH, the newest CANDIDATE_FETCH of
 * the union are always inside the merge. Any chunk failing throws — a spine
 * with a chunk missing is a failed spine, not a shorter one.
 *
 * `reachedEnd` — the only basis for Following's `caughtUp` — holds only when
 * no chunk came back full, the merge cut nothing, and no author was left out.
 * With one chunk this is exactly the previous `rows.length < CANDIDATE_FETCH`.
 */
async function readFollowedSpine(
  followed: string[],
  chunkQuery: (authors: string[]) => PromiseLike<unknown>,
): Promise<{ rows: any[]; reachedEnd: boolean }> {
  const authors = followed.slice(0, SPINE_MAX_AUTHORS);
  const chunks: string[][] = [];
  for (let i = 0; i < authors.length; i += SPINE_AUTHOR_CHUNK) chunks.push(authors.slice(i, i + SPINE_AUTHOR_CHUNK));
  const pages = await Promise.all(
    chunks.map(async (c) => rowsOrThrow((await chunkQuery(c)) as { data?: unknown; error?: unknown })),
  );
  const everyAuthorRead = followed.length <= SPINE_MAX_AUTHORS;
  if (pages.length === 1) {
    return { rows: pages[0], reachedEnd: everyAuthorRead && pages[0].length < CANDIDATE_FETCH };
  }
  const at = (r: any) => {
    const t = Date.parse(String(r?.created_at ?? ""));
    return Number.isFinite(t) ? t : 0;
  };
  const merged = pages.flat().sort((a, b) => at(b) - at(a) || (String(b.id) < String(a.id) ? -1 : String(b.id) > String(a.id) ? 1 : 0));
  return {
    rows: merged.slice(0, CANDIDATE_FETCH),
    reachedEnd:
      everyAuthorRead && pages.every((p) => p.length < CANDIDATE_FETCH) && merged.length <= CANDIDATE_FETCH,
  };
}

// Declared below so that no cited line above moves; ESM hoists imports.
import { getServiceClient } from "../lib/supabase.js";
import { DEFAULT_CHOICES, type CompassChoices } from "../lib/compassChoices.js";
import { choicesForRecommendations, feedbackOf, keepRecommendations, liftLanguages, type AskedFor } from "../lib/recommendationChoices.js";

/** The viewer's Compass choices, and the client that may read who the authors are. */
async function askedBy(sc: any, viewerId: string): Promise<AskedFor> {
  const db = getServiceClient() ?? sc;
  return { db, viewerId, choices: await choicesForRecommendations(db, viewerId) };
}

/** For You without what the viewer's Compass choices leave out. A moment they are part of is theirs. The Following list is not asked. */
function chosenForWall(viewerId: string, loaded: Pick<LoadedWallCandidates, "candidates" | "signals">, choices: CompassChoices): Promise<WallCandidate[]> {
  return keepRecommendations(getServiceClient(), viewerId, loaded.candidates, (one) => ({
    kind: one.objectType === "contextual_opportunity" ? "buddy" : "post", authorId: one.authorId,
    labels: [loaded.signals.get(one.canonicalObjectId)?.category], text: one.text, theirs: one.objectType === "shared_moment",
  }), { choices });
}

/** What the viewer can hide from each post of For You. Following is never filtered, a moment and a Buddy are people, and one's own stays. */
function withFeedback(items: WallProjection[], mode: string, signals: LoadedWallCandidates["signals"], viewerId: string): WallProjection[] {
  if (mode !== "for_you") return items;
  return items.map((one) => (one.actor?.userId === viewerId || !SAVEABLE_OBJECT_TYPES.has(one.objectType) ? one
    : { ...one, feedback: feedbackOf(signals.get(one.canonicalObjectId)?.category, one.text) }));
}

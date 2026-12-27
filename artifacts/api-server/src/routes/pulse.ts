import { isAcceptedStatus } from "../domain/trips/invariants/tripMembership.js";
import { AWAITING_BUDDY_STATUSES } from "../lib/rentBuddyBookingStatus.js";
import { tripHasEnded, tripExpiryInstant } from "../domain/trips/invariants/tripStatus.js";
import { randomUUID } from 'node:crypto';
import { governDiscoveryPlaces } from '../lib/discoveryPlaceGovernance.js'; import { placesOfOpenAuthors } from '../lib/discoveryCacheEligibility.js';
import { enrichPostSpans } from './postEntityMentions.js';
import { rankCandidates } from '../lib/portavaRank';
import { logImpression, buildLivePulseServeRows, logLivePulseServe, selectServedImpressions } from '../lib/rankLog';
import { isFlagEnabled } from '../lib/featureFlags';
import { readLayoverSafeReturnLink } from '../services/airport/LayoverSafeReturnService.js';
import {
  enforceCreatorCapsGeneric,
  emitCreatorCapAnalytics,
} from '../services/ranking/CreatorCapEnforcer.js';
import { getCreatorCaps } from '../services/ranking/rankingConfig.js';
import { buildPlaceAffinities } from '../services/ranking/MediaFeedRankingService.js';
import { getCompassProfile } from "../compass/CompassProfileService";
import { rankItems as drsRankItems } from '../services/ranking/DiscoveryRankingService.js';
import type { RankingInput, RankingViewerContext } from '../services/ranking/DiscoveryRankingService.js';
import { emitFeedSlotAnalytics } from '../services/ranking/FeedSlotAllocator.js';
import { buildCompassContext, defaultSignals } from "../compass/CompassContextEngine";
import { deriveIntentMode } from "../compass/CompassIntentModeEngine";
import { fetchUserTimezone, localHourFor, nowUtcInstant } from "../lib/localTime";
import { excludePrivateAuthorPosts } from '../lib/privacyFilter';
import { resolveMediaForPosts } from "../lib/postMediaResolve.js";
import { readCountryScope } from "../lib/destinationScope.js"; import { toCountryCode } from "../lib/countryCodes.js";
import { isPostPublished } from "../lib/postVisibility.js"; import { postPlaceWithheld } from "../lib/postSchemas.js"; // census-media §42: mapPublicPost's decision on the owner's location mode (pulsePostsForViewer, at the foot of this file)

/**
 * Pulse feed routes
 *
 * GET /api/pulse  — location-scoped Pulse feed
 *   Auth required. Returns posts + their pulse_geo_tags context.
 *   Exact GPS coordinates are never returned; only safe public labels.
 *
 * Tabs / filters:
 *   tab=city        — any post with city/neighborhood/venue-tagged visibility
 *   tab=nearby      — city_only or better + requester has nearby sharing
 *   tab=neighborhood — neighborhood or venue_tagged only
 *   tab=trip        — trip-attached posts only
 *   tab=crew        — posts from followed users only
 *   tab=all (default) — all non-hidden posts
 */
import { Router } from "express";
import { z } from "zod";
import { requireUser, sendError } from "../lib/http"; import { retainedAccessOf } from "../lib/tripRetainedRecordGuard";
import { nameVisibilitySet, presentedName } from "../lib/publicIdentity";
import { getServiceClient } from "../lib/supabase"; import { whoIsSeenThere } from "../lib/circleAccessGuard.js"; import { readBlockDirections } from "../lib/exclusionSet.js"; import { onlySuggestable } from "../lib/chosenVisibility.js"; // census-telegraph T220; on this line so no cited line moves
import { stampOverlayCol } from "../lib/postMediaOverlay";
import { getDisplayTrustScores } from "../services/trust/TrustScoreService.js";
import {
  gemIdentityFilter, mayDiscloseGemIdentity,
  resolveGemCoords,
} from "../services/hiddenGems/HiddenGemPrivacyGuard.js";

import { publishSession, readSessionEditor } from "../lib/masterRanking/publish.js";
const router = Router();
router.get("/pulse/event-menu/session", readSessionEditor("pulse"));
router.post("/pulse/event-menu/session", publishSession("pulse"));

const VALID_TABS = ["all", "city", "nearby", "neighborhood", "trip", "crew", "airport"] as const;
type PulseTab = typeof VALID_TABS[number];

// Visibility levels that each tab considers visible
const TAB_VISIBILITY: Record<PulseTab, string[] | null> = {
  all:          null,                                                       // no filter
  city:         ["city_only", "neighborhood", "venue_tagged"],
  nearby:       ["city_only", "neighborhood", "venue_tagged"],               // not exact_hidden: "no specific area", and this list says that it is near
  neighborhood: ["neighborhood", "venue_tagged"],
  trip:         null,                                                       // trip_id IS NOT NULL filter instead
  crew:         null,                                                       // followed-users filter instead
  airport:      null,                                                       // airport city filter from query param
};

export const pulseQuerySchema = z.object({
  tab:    z.enum(VALID_TABS).optional().default("all"),
  limit:  z.coerce.number().int().min(1).max(50).optional().default(20),
  before: z.string().datetime({ offset: true }).optional(), // the cursor is the last post's createdAt, which Postgres answers as +00:00: without offset: true every "load more" was a 400 and page 2 never loaded
  // airport tab: filter by airport city
  airportCity: z.string().max(100).optional(),
  // location context — used to fill in place recommendation cards when posts are thin
  city: z.string().max(200).optional(),
  lat:  z.coerce.number().optional(),
  lng:  z.coerce.number().optional(),
  // Destination-guide scope (opt-in). Absent, the feed is exactly what it was.
  // `scope=destination` makes `city` and/or `countryCode` REQUIRED FILTERS on
  // the posts themselves (they are otherwise only a hint for the place cards).
  scope: z.enum(["destination"]).optional(),
  countryCode: z.string().max(8).optional(),
});

/** Geo-tag visibilities that disclose a post's city to a non-owner (same set as tab=city). */
const DESTINATION_VISIBILITY = ["city_only", "neighborhood", "venue_tagged"];
const likeEscape = (v: string) => v.replace(/[\\%_]/g, (c) => "\\" + c);

// Safe columns — exact GPS is never projected.
// `post_status` is the delayed-publish state machine (lib/postVisibility
// isPostPublished). It was not selected here at all, so Pulse had no way to
// tell a published post from one still waiting for its author to leave.
const POST_SAFE_COLUMNS =
  "id, author_id, trip_id, content, post_reference_id, media_urls, visibility, status, post_status, created_at, updated_at, " +
  "location_name, location_city, location_country, location_source, canonical_place_id, location_privacy_mode, published_at, category, original_language"; // published_at: census-media MD79 — a released "Publish after I leave" post shows its place 24 h, then the city (read, never served); location_privacy_mode: census-media §42 — without it every row reads as `none` to mapPublicPost

const GEO_TAG_COLUMNS =
  "location_visibility, city, district, country, country_code, venue_name, hotel_blur_applied";

const POST_MEDIA_COLUMNS =
  "id, media_type, public_url, thumbnail_url, duration_seconds, width, height, sort_order, processing_status, moderation_status";

/** Filter and shape the post_media array for public consumption.
 *  Excludes failed/pending and rejected/flagged items; sorts by sort_order.
 *  Returns snake_case keys to match post_media column names. */
function filterPublicMedia(raw: any): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m: any) => m.processing_status === 'ready' && m.moderation_status !== 'rejected' && m.moderation_status !== 'flagged')
    .sort((a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((m: any) => ({
      id:                m.id,
      media_type:        m.media_type,
      url:               m.public_url,
      thumbnail_url:     m.thumbnail_url ?? null,
      duration_seconds:  m.duration_seconds ?? null,
      width:             m.width ?? null,
      height:            m.height ?? null,
      sort_order:        m.sort_order ?? 0,
      processing_status: m.processing_status,
      stamp_overlay:     m.stamp_overlay ?? null,
    }));
}

/* ---------------------------------------------------------------------------
 * GET /api/pulse
 * -------------------------------------------------------------------------*/
router.get("/pulse", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const sessionId = randomUUID();

  const parsed = pulseQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid query");
    return;
  }
  const { tab, limit, before, airportCity, city: cityParam, lat: latParam, lng: lngParam } = parsed.data;
  const destinationScope = parsed.data.scope === "destination";
  const scopeCountry = readCountryScope(parsed.data.countryCode);
  const scopeCity = destinationScope ? (cityParam?.split(",")[0]?.trim() || null) : null;
  if (!scopeCountry.ok || (parsed.data.countryCode && !destinationScope) || (destinationScope && !scopeCity && !scopeCountry.code)) {
    // A scope that cannot be honoured is refused: serving the general feed in its place is the widening this exists to prevent.
    sendError(res, "invalid_payload", "scope=destination needs a city and/or an ISO 3166-1 alpha-2 countryCode");
    return;
  }
  const scopeCode = scopeCountry.ok ? scopeCountry.code : null;

  // For crew tab we need the followed-user IDs first
  let crewIds: string[] | null = null;
  if (tab === "crew") {
    const { data: followRows, error: followErr } = await client
      .from("user_follows")
      .select("following_id")
      .eq("follower_id", user.id); if (followErr) { req.log.error({ err: followErr }, "pulse: the followed people could not be read"); sendError(res, "db_error", followErr.message); return; }
    crewIds = (followRows as any[] ?? []).map((r: any) => r.following_id);
    if (crewIds.length === 0) {
      res.json({ posts: [], total: 0, tab });
      return;
    }
  }

  // Build base query: posts joined with pulse_geo_tags
  // We use the service client to bypass RLS for the join read, but only project safe columns
  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  // Fetch caller's hidden post IDs before the main query so the DB-level LIMIT
  // applies to visible posts only — avoiding premature hasMore=false for pages
  // that happen to contain hidden entries.
  const hiddenPostIds: string[] = [];
  try {
    const { data: hiddenRows } = await sc
      .from("post_hides")
      .select("post_id")
      .eq("user_id", user.id);
    for (const r of hiddenRows ?? []) hiddenPostIds.push((r as any).post_id);
  } catch { /* best-effort: feed continues even if the hide table is unreachable */ }

  const suggests = tab !== "crew", choices = await choicesForRecommendations(sc, user.id), overlay = await stampOverlayCol(sc), hidden = leaveOut(hiddenPostIds, crewIds?.length); const matching = (authors?: string[]) => { let query: any = sc // what the people they follow post is the person's own list; every other tab is a suggestion
    .from("posts")
    .select(`${POST_SAFE_COLUMNS}, post_media(${POST_MEDIA_COLUMNS}${overlay}), pulse_geo_tags${destinationScope ? "!inner" : ""}(${GEO_TAG_COLUMNS}), profiles!author_id(id, username, display_name, name, full_name, avatar_url, verified, is_official)`)
    .eq("status", "active")
    .eq("visibility", "public")
    // Delayed-publish gate (§23/§37) — same canonical predicate as the Wall,
    // the global feed and the Following feed. `status='active'` is exactly what
    // POST /posts writes for a delayed-geotag post; without this, Pulse served
    // the post the moment it was created.
    .eq("post_status", "published");
    // The order and the length of a page are added by `browse` below: for the
    // crew to every part of the people, and to the parts together (lib/idParts.ts).

  if (before) {
    query = query.lt("created_at", before);
  }
  // Destination scope: the AUTHORITATIVE geo tag, applied in the query so it
  // precedes the page limit. Only tags disclosing at least city precision count.
  if (destinationScope) {
    query = query.in("pulse_geo_tags.location_visibility", DESTINATION_VISIBILITY);
    if (scopeCode) query = query.eq("pulse_geo_tags.country_code", scopeCode);
    if (scopeCity) query = query.ilike("pulse_geo_tags.city", likeEscape(scopeCity));
  }
  if (hidden.first) {
    query = query.not("id", "in", hidden.first);
  }

  // Tab-specific filters
  if (tab === "trip") {
    query = query.not("trip_id", "is", null);
  } else if (tab === "crew" && authors) {
    query = query.in("author_id", authors);
  } else if (tab === "airport" && airportCity) {
    query = query.ilike("location_city", `%${airportCity}%`);
  }
  return query; }; const browse = (from?: number, to?: number) => { const page = newestFirst(limit, from, to); return crewIds ? readFirstByIds(crewIds, matching, page) : pageOf(matching(), page); }; // An app takes a short page as the end: for somebody with choices, or with more hidden posts than one address holds, older windows are read until it is full, and some more for the checks below.
  const { data, error } = await (hidden.rest.size === 0 && (!suggests || removesNothing(choices)) ? browse() : readUntilEnough<any>(browse, async (some) => { const shown = some.filter((post) => !hidden.rest.has(post.id)); return suggests ? keepRecommendations(sc, user.id, shown, recommendedPost, { choices }) : shown; }, { enough: limit * 2, window: limit * 3, most: crewIds ? ROWS_PER_READ - limit * 3 : ROWS_PER_READ + hidden.rest.size }));
  if (error) {
    req.log.error({ err: error }, "pulse feed query failed");
    sendError(res, "db_error", error.message);
    return;
  }

  // Apply visibility tab filter client-side (pulse_geo_tags may be null for older posts)
  const visibilityFilter = TAB_VISIBILITY[tab];
  // In-memory re-check of the delayed-publish gate (same predicate as the query
  // filter above): a row fed past the DB filter must still never be served.
  let rows = (await withPulseWords(sc, ((data as any[]) ?? []).filter((r) => isPostPublished(r)), user.id)).flatMap((r) => pulseRowForViewer(r, user.id, destinationScope || (tab === "airport" && !!airportCity))); // a place that is hidden: no town from here on, and not listed by one
  if (destinationScope) {
    // Re-check the scope in memory (a row fed past the query must still never be
    // served) and drop a post whose own label CONFLICTS with its tag: the
    // corrected/authoritative tag wins, a contradicting label is not served.
    rows = rows.filter((r) => {
      const g = Array.isArray(r.pulse_geo_tags) ? r.pulse_geo_tags[0] : r.pulse_geo_tags;
      if (!g || !DESTINATION_VISIBILITY.includes(g.location_visibility)) return false;
      if (scopeCode && String(g.country_code ?? "").toUpperCase() !== scopeCode) return false;
      if (scopeCity && String(g.city ?? "").trim().toLowerCase() !== scopeCity.toLowerCase()) return false;
      const labelCode = r.location_country ? toCountryCode(r.location_country) : null;
      const tagCode = String(g.country_code ?? "").toUpperCase();
      return !(labelCode && tagCode && labelCode !== tagCode);
    });
  }
  if (visibilityFilter !== null && tab !== "trip" && tab !== "crew") {
    rows = rows.filter((row) => {
      const geoTag = Array.isArray(row.pulse_geo_tags)
        ? row.pulse_geo_tags[0]
        : row.pulse_geo_tags;
      if (!geoTag) return tab === "all" || tab === "city"; // no tag → include for broad tabs
      return visibilityFilter.includes(geoTag.location_visibility);
    });
  }

  // ── Pre-shape: blocked-author filter ─────────────────────────────────────
  // Runs on raw rows (before camelCase shaping) so it can access the snake_case
  // DB column names (author_id).
  //
  // Fail-closed: if block state cannot be determined, return an empty feed
  // rather than risk surfacing content from blocked users. blockedSet is hoisted
  // to outer scope so the expanded candidate pool (events, plans, buddies fetched
  // later) can apply the same filter.
  let blockFetchFailed = false;
  const blockedSet = new Set<string>();
  try {
    // census-telegraph T220: both directions through the shared reader, readBlockDirections —
    // each read WHOLE by key (a range-less read was cut at db-max-rows) — and every failure (a
    // returned error, a thrown read, an answer that is not a row list, a row naming nobody) `!ok`.
    const blocks = await readBlockDirections(sc, user.id);
    if (!blocks.ok) {
      blockFetchFailed = true;
    } else {
      for (const id of blocks.ids) blockedSet.add(id);
      // (blocks.ids is both directions: everyone the viewer blocked and everyone who blocked them)
    }
  } catch {
    blockFetchFailed = true;
  }

  if (blockFetchFailed) {
    req.log.warn({ userId: user.id }, "pulse: block-state unknown — returning empty feed (fail-closed)");
    res.json({ posts: [], total: 0, tab });
    return;
  }

  if (blockedSet.size > 0) {
    rows = rows.filter((row) => !blockedSet.has(row.author_id as string));
  }

  // Private-account guard: exclude posts from private accounts the viewer
  // doesn't follow. Must run after the block filter.
  rows = await excludePrivateAuthorPosts(rows, user.id, sc);

  // The delayed-posting LOCATION-SCRUB guard that used to sit here is gone, and
  // the publish gate above replaces it. Two reasons:
  //
  //  1. It was INERT. It tested `location_source` — the Postgres enum
  //     `location_source`, whose only labels are 'gps' | 'manual' | 'none'
  //     (baseline 20260819_baseline_structure.sql; database.types.ts) — against
  //     'delayed_pending' and 'pending_location_exit', which are labels of a
  //     DIFFERENT enum (`delayed_post_status`) belonging to a DIFFERENT column
  //     (`post_status`). Neither string can ever appear in `location_source`, so
  //     the condition was false on every row and the scrub never ran once. It
  //     also nulled `venue_name`, which POST_SAFE_COLUMNS does not even select.
  //  2. It was the wrong remedy anyway. Scrubbing location still served the
  //     post BODY of a post its author had asked to keep hidden until they had
  //     left the place. The canonical readers (Wall, global feed, Following
  //     feed, GET /posts/:postId) do not serve a pending post at all, and Pulse
  //     now does the same at the query and in memory above — which subsumes
  //     scrubbing, because a row that is never returned discloses nothing.

  // Post-level moderation guard: exclude posts whose media was entirely
  // rejected or failed.  A post that *had* media but has zero ready items
  // after filtering must not appear in the feed.  Text-only posts (no
  // post_media rows at all) are always allowed through.
  rows = rows.filter((row: any) => {
    const rawMedia = Array.isArray(row.post_media) ? row.post_media : [];
    if (rawMedia.length === 0) return true; // text-only post — always allow
    const ready = rawMedia.filter(
      (m: any) => m.processing_status === 'ready' &&
                  m.moderation_status !== 'rejected' &&
                  m.moderation_status !== 'flagged',
    );
    return ready.length > 0;
  });

  rows = rows.slice(0, limit); // Enrich posts with positioned @mention + #hashtag spans
  const spansMap = await enrichPostSpans(
    sc, req,
    rows,
    user.id,
  );

  // Batch-fetch which posts the viewer has bookmarked so we can include savedByMe
  // in the response without a per-post query.
  const postIds = rows.map((r: any) => r.id as string);
  const savedSet = new Set<string>();
  if (postIds.length > 0) {
    try {
      const { data: saveRows } = await sc
        .from("post_saves")
        .select("post_id")
        .eq("user_id", user.id)
        .in("post_id", postIds);
      for (const r of (saveRows as any[]) ?? []) savedSet.add(r.post_id as string);
    } catch { /* non-fatal — savedByMe defaults to false */ }
  }

  // Batch-fetch featured-by-Portava status so the badge renders without a
  // per-post query.  Non-fatal: if portava_featured is unreachable every post
  // gets null (badge hidden) — feed is still fully functional.
  const featuredPulseMap = new Map<string, string>();
  if (postIds.length > 0) {
    try {
      const { data: featuredRows } = await sc
        .from("portava_featured")
        .select("post_id, category")
        .eq("status", "live")
        .in("post_id", postIds);
      for (const r of (featuredRows as any[]) ?? []) {
        featuredPulseMap.set(r.post_id as string, r.category as string);
      }
    } catch { /* non-fatal: featured badge omitted */ }
  }

  // Universal display-name rule: authors show @handle unless they opted in.
  const allowedAuthorNames = await nameVisibilitySet(sc, rows.map((r: any) => r.author_id));

  // post_media is canonical for storage-backed media; posts.media_urls holds
  // external references only (ruled 2026-08-12). One query per page, then a
  // pure merge — see lib/postMediaResolve.ts.
  const mediaByPost = await resolveMediaForPosts(sc, rows as any[]); const pulseFailed = new FailedSources(req.log, "pulse feed"); const engagementByPost = await loadPostEngagement(sc, rows.map((r: any) => r.id as string), user.id, pulseFailed); // the Pulse card read likeCount/commentCount/likedByMe and none were sent, so every post showed 0 likes, 0 comments and an unliked heart

  // Shape responses — NEVER include exact coords. census-media §42: the owner's location mode is applied to the SERVED page at res.json below, after ranking, so the set and order of posts are exactly what they were
  const posts = rows.map((row: any) => {
    const geoTag = Array.isArray(row.pulse_geo_tags)
      ? row.pulse_geo_tags[0]
      : row.pulse_geo_tags;
    const profile = Array.isArray(row.profiles)
      ? row.profiles[0]
      : row.profiles;
    const spans = spansMap[row.id] ?? { tags: [], hashtagUsages: [] };
    return {
      id:          row.id,
      authorId:    row.author_id,
      tripId:      row.trip_id ?? null,
      content:     row.content,
      postReferenceId: row.post_reference_id ?? null,
      mediaUrls:   mediaByPost.get(row.id) ?? row.media_urls ?? [],
      visibility:  row.visibility,
      createdAt:   row.created_at,
      updatedAt:   updatedAtForViewer(row, user.id) ?? undefined, // verifier N2: never the release instant of a "Publish after I leave" post to a non-author
      // location labels — safe, no coords
      locationName:    row.location_name ?? null,
      locationCity:    geoTag?.city ?? row.location_city ?? null,
      locationCountry: geoTag?.country ?? row.location_country ?? null,
      locationDistrict: geoTag?.district ?? null,
      venueName:       geoTag?.venue_name ?? null,
      locationVisibility: servedWord(row, geoTag, user.id),
      hotelBlurApplied:   geoTag?.hotel_blur_applied ?? false,
      // author (safe public profile)
      author: profile ? {
        id:        profile.id,
        username:  profile.username,
        name:      (row.author_id === user.id || allowedAuthorNames.has(row.author_id as string))
          ? (presentedName(profile, true) ?? profile.username)
          : profile.username,
        avatarUrl:  profile.avatar_url ?? null,
        verified:   (profile.verified as boolean) ?? false,
        isOfficial: (profile.is_official as boolean) ?? false,
      } : null,
      // Structured media items (photo + video); legacy mediaUrls preserved for backward compat
      media: postMediaForViewer(filterPublicMedia(row.post_media), row, user.id),
      // Rich-text span whitelists
      spanTags:         spans.tags,
      spanHashtags:     spans.hashtagUsages,
      // Bookmark state for the authenticated viewer
      savedByMe: savedSet.has(row.id as string), ...pulseEngagementOf(engagementByPost, row.id as string), // the same exact counts as the global feed (lib/postCounters); null = could not be read, named in failedSources
      // Featured-by-Portava badge category — null when post has not been featured
      featuredByPortava: featuredPulseMap.get(row.id as string) ?? null,
      // Canonical place ID — used by the place-affinity boost in scoreCandidate
      // (placeId on the ranking candidate); carried from DB via POST_SAFE_COLUMNS.
      canonical_place_id: (row.canonical_place_id as string | null) ?? null,
    };
  });

  // ── Compass ranking pass ────────────────────────────────────────────────────
  // Block filtering and delayed-location guarding already happened in the
  // pre-shape section above (operating on raw rows).  This pass applies
  // Compass-specific scoring signals to re-rank the already-filtered posts.
  //
  // Signals:
  //   a. Followed-user recency boost
  //   b. Hashtag interest boost (from compass_user_preferences)
  //   c. Viewer's current Compass city boost
  let orderedPosts = posts;
  let rankedCandidates: Array<{ kind: string; item: unknown }> = [];
  let prompts: Array<{ type: string; id: string; title: string; body: string; action: string }> = [];

  /**
   * The scored candidates the ranker produced, hoisted so the impression logger
   * below can be reached AFTER the response body is final. Empty when the
   * Compass ranking block did not run (flag off) or threw — in which case
   * nothing was ranked and nothing is logged, exactly as before.
   */
  let rankedScored: ReturnType<typeof rankCandidates> = [];

  try {
    const compassEnabled = await sc
      .from("feature_flags")
      .select("enabled")
      .eq("flag", "COMPASS_ENABLED")
      .maybeSingle();

    if ((compassEnabled.data as any)?.enabled) {
      // ── Compass profile for ranking signals ───────────────────────
      const compassProfile = await getCompassProfile(sc, user.id);
      const localHour = localHourFor(nowUtcInstant(), null, await fetchUserTimezone(sc, user.id));
      const compassContext = buildCompassContext(compassProfile, defaultSignals(compassProfile, localHour));
      const intentMode     = deriveIntentMode(compassContext);
      const primaryMode    = intentMode.primary;

      // Load viewer's followed user IDs (for recency boost)
      let followedIds = new Set<string>();
      try {
        const { data: followRows } = await sc
          .from("user_follows")
          .select("following_id")
          .eq("follower_id", user.id);
        for (const row of (followRows as any[]) ?? []) {
          followedIds.add(row.following_id as string);
        }
      } catch { /* non-fatal */ }

      // Load viewer's interest hashtags (for hashtag boost)
      let interestTags: Set<string> = new Set();
      try {
        const { data: prefRow } = await sc
          .from("compass_user_preferences")
          .select("interests")
          .eq("user_id", user.id)
          .maybeSingle();
        const interests: string[] = (prefRow as any)?.interests ?? [];
        interestTags = new Set(interests.map((t: string) => t.toLowerCase()));
      } catch { /* non-fatal */ }

      const viewerCity = (compassProfile.currentCity ?? "").toLowerCase();

      // ── Fetch events, plans, and buddy candidates for the ranking pool ──────
      const nowMs = Date.now();
      const in24hIso = new Date(nowMs + 24 * 60 * 60 * 1_000).toISOString();
      const nowIso = new Date(nowMs).toISOString();

      // ── Parallel candidate fetches (events + plans + buddies) ───────────────
      // Queries are built first (with optional city scoping) then raced with
      // Promise.allSettled so a rejected source drops only its own results —
      // post candidates and the overall feed are never affected.

      // Events: state=open, starts within 24 h, public.
      let evQ = sc
        .from("events")
        .select("id, host_id, title, category, starts_at, city, max_attendees, going_count, tags")
        .eq("state", "open")
        .eq("visibility", "public")
        .gte("starts_at", nowIso)
        .lte("starts_at", in24hIso)
        .limit(20 * 4); // more than are used, as for the Buddies: who is left out below must not leave a hole
      if (viewerCity) evQ = evQ.ilike("city", `%${viewerCity}%`);

      // Plans: trips with open join slots starting today or tomorrow.
      // show_in_discovery must be true — owners who opted out of discovery
      // should not surface in this ranking pool for other users.
      const tomorrowEnd = new Date(nowMs + 48 * 60 * 60 * 1_000).toISOString().slice(0, 10);
      const todayStart = nowIso.slice(0, 10);
      let planQ = sc
        .from("trips")
        .select("id, owner_id, title, destination_city, start_date, end_date, timezone, status, visibility, max_members, trip_members(count)")
        .in("status", ["planning", "upcoming"])
        .gte("start_date", todayStart)
        .lte("start_date", tomorrowEnd)
        .eq("visibility", "public")
        .eq("show_in_discovery", true).eq("trip_members.status", "accepted")
        .limit(20);
      if (viewerCity) planQ = planQ.ilike("destination_city", `%${viewerCity}%`);

      // Buddies: approved, city-scoped, excluding viewer.
      let bQ = sc
        .from("rent_buddy_profiles")
        // trust_score lives on rent_buddy_profiles as trust_score_override
        // (profiles.trust_score is the base score; the override wins for buddies).
        // Approved buddies are gated by admin_status = 'active'.
        .select("id, user_id, city, trust_score_override")
        .eq("status", "active").eq("admin_status", "active").eq("risk_hold", false)
        .neq("user_id", user.id)
        .limit(10 * 4);
      if (viewerCity) bQ = bQ.ilike("city", `%${viewerCity}%`);

      // Race all three — a rejected promise contributes an empty array.
      const [evResult, planResult, buddyResult] = await Promise.allSettled([evQ, planQ, bQ]);

      const rawEvents: any[] = [];
      if (evResult.status === "fulfilled") {
        for (const ev of await onlySuggestable(sc, user.id, ((evResult.value as any).data as any[]) ?? [], (e) => ({ type: "event", personId: e.host_id }))) {
          if (!ev.host_id || blockedSet.has(ev.host_id as string)) continue; // without a host an event is offered to nobody new
          if (rawEvents.length < 20) rawEvents.push(ev);
        }
      }

      const rawPlans: any[] = [];
      if (planResult.status === "fulfilled") {
        for (const plan of ((planResult.value as any).data as any[]) ?? []) {
          if (tripHasEnded(plan, new Date(nowMs))) continue;
          if (blockedSet.size > 0 && blockedSet.has(plan.owner_id as string)) continue;
          // member_count is not a trips column — derive it from the embedded
          // trip_members aggregate (select "trip_members(count)").
          const memberCount = ((plan.trip_members as any[])?.[0]?.count as number | null) ?? 0;
          plan.member_count = memberCount;
          const maxMembers = plan.max_members as number | null;
          if (maxMembers === null || memberCount < maxMembers) rawPlans.push(plan);
        }
      }

      const rawBuddies: any[] = [];
      if (buddyResult.status === "fulfilled") {
        for (const b of await onlySuggestable(sc, user.id, ((buddyResult.value as any).data as any[]) ?? [], (one) => ({ type: "buddy", personId: one.user_id }))) {
          if (blockedSet.size > 0 && blockedSet.has(b.user_id as string)) continue;
          if (rawBuddies.length < 10) rawBuddies.push(b);
        }
      }

      // Batch-fetch author trust scores for posts + event hosts
      const authorIdsForTrust = new Set<string>();
      for (const p of posts) {
        if ((p as any).authorId) authorIdsForTrust.add((p as any).authorId as string);
      }
      for (const ev of rawEvents) {
        if (ev.host_id) authorIdsForTrust.add(ev.host_id as string);
      }
      const trustMap = new Map<string, number>();
      if (authorIdsForTrust.size > 0) {
        // Through the canonical seam (census-trust A17): TrustScoreService owns
        // every read of trust_profiles, and it binds the error. The inline read
        // this replaces did not — `const { data: trustRows } = await …` on a
        // client that RESOLVES on failure, so an unreadable table produced an
        // empty map and every author silently ranked as trustless.
        const read = await getDisplayTrustScores(sc, [...authorIdsForTrust]);
        if (read.state === "ok") {
          for (const [id, score] of read.scores) trustMap.set(id, score);
        } else {
          // Ranking input, not an authorization gate, so the feed still serves —
          // but it serves WITHOUT the trust term rather than with a fabricated
          // one, and it says so in the log instead of looking like a feed where
          // nobody has any trust.
          req.log?.warn?.(
            { reason: read.reason, authors: authorIdsForTrust.size },
            "pulse ranking: trust scores unavailable — ranking without the trust term rather than treating every author as trustless",
          );
        }
      }

      // ── Official-publisher boost setup ───────────────────────────────────
      // Resolve the @portava account ID and the feature flag once here so the
      // candidate mapper and cap enforcer can both use them without extra queries.
      let publisherBoostEnabled = false;
      let portavaAuthorId: string | null = null;
      try {
        const [flagVal, portavaRow] = await Promise.all([
          isFlagEnabled(sc, "PORTAVA_PUBLISHER_BOOST_ENABLED"),
          sc.from("profiles").select("id").eq("username", "portava").maybeSingle(),
        ]);
        publisherBoostEnabled = flagVal;
        portavaAuthorId = (portavaRow.data as any)?.id ?? null;
      } catch { /* non-fatal — no boost applied when lookup fails */ }

      // ── Unified ranking (portavaRank — spec §42) ─────────────────────────
      // The previous inline scorer (linear recency + follow/hashtag/city
      // boosts) is preserved as features inside the shared scoring core,
      // which adds exponential recency, author-repetition diversity, and
      // deterministic exploration slots so new voices surface. Pulse,
      // Discover, Compass, and Events all rank through this one module.
      //
      // Candidates: posts + events + plans + buddies — all ranked together.
      const postCandidates = posts.map((p: any) => ({
        id: p.id as string,
        kind: "post" as const,
        createdAt: p.createdAt as string | null,
        city: (p.locationCity as string | null) ?? null,
        neighborhood: (p.locationName as string | null) ?? null,
        authorId: (p.authorId as string | null) ?? null,
        authorTrustScore: trustMap.get(p.authorId as string) ?? null,
        // Official-publisher signal: true when the post is from @Portava and the
        // publisher boost feature flag is on.
        isOfficialPublisher: publisherBoostEnabled && portavaAuthorId !== null
          ? (p.authorId as string | null) === portavaAuthorId
          : null,
        tags: Array.isArray(p.spanHashtags)
          ? (p.spanHashtags as Array<{ slug?: string }>)
              .map((h) => (h.slug ?? "").toLowerCase())
              .filter(Boolean)
          : [],
        // placeId drives the ×1.15 place-affinity boost in portavaRank.scoreCandidate.
        // canonical_place_id is now included in POST_SAFE_COLUMNS.
        placeId: (p.canonical_place_id as string | null) ?? null,
        __post: p,
      }));

      const eventCandidates = rawEvents.map((ev: any) => ({
        id: ev.id as string,
        kind: "event" as const,
        startsAt: (ev.starts_at as string | null) ?? null,
        city: ev.city ? (ev.city as string).toLowerCase() : null,
        authorId: (ev.host_id as string | null) ?? null,
        authorTrustScore: trustMap.get(ev.host_id as string) ?? null,
        hasCapacity: ev.max_attendees == null || (ev.going_count ?? 0) < ev.max_attendees,
        category: (ev.category as string | null) ?? null,
        tags: Array.isArray(ev.tags)
          ? (ev.tags as string[]).map((t) => t.toLowerCase())
          : [],
        __event: {
          id: ev.id,
          title: ev.title,
          category: ev.category,
          startsAt: ev.starts_at,
          city: ev.city,
          hasCapacity: ev.max_attendees == null || (ev.going_count ?? 0) < ev.max_attendees,
          goingCount: ev.going_count ?? 0,
          maxAttendees: ev.max_attendees ?? null,
        },
      }));

      const planCandidates = rawPlans.map((plan: any) => ({
        id: plan.id as string,
        kind: "plan" as const,
        startsAt: plan.start_date ? `${plan.start_date as string}T00:00:00Z` : null,
        city: plan.destination_city ? (plan.destination_city as string).toLowerCase() : null,
        authorId: (plan.owner_id as string | null) ?? null,
        hasCapacity: true, // only open-slot trips enter
        __plan: {
          id: plan.id,
          title: plan.title,
          city: plan.destination_city,
          startDate: plan.start_date,
          memberCount: plan.member_count ?? 0,
          maxMembers: plan.max_members ?? null,
        },
      }));

      const buddyCandidates = rawBuddies.map((b: any) => ({
        id: b.user_id as string,
        kind: "buddy" as const,
        authorId: (b.user_id as string | null) ?? null,
        authorTrustScore: b.trust_score_override != null ? (b.trust_score_override as number) : null,
        city: b.city ? (b.city as string).toLowerCase() : null,
        __buddy: {
          id: b.id,
          userId: b.user_id,
          city: b.city,
        },
      }));

      const allCandidates = [
        ...postCandidates,
        ...eventCandidates,
        ...planCandidates,
        ...buddyCandidates,
      ];

      // Build place-affinity map from the viewer's recent place_view events so
      // scoreCandidate can apply the ×1.15 boost for familiar destinations.
      // Fire-and-forget pattern: non-fatal, falls back to no boost on error.
      const placeAffinities = await buildPlaceAffinities(sc, user.id, nowMs);

      let ranked = rankCandidates(
        allCandidates,
        {
          userId: user.id,
          city: viewerCity,
          followedIds,
          interestTags,
          placeAffinities,
        },
        { publisherBoost: publisherBoostEnabled, ...(await surfaceObjectiveOptions(sc, "pulse")) },  // census-discovery §78 H3 (DV-09), integrated §91: `{}` with discovery_surface_objectives_enabled off, so the options are key for key what they were
      );
      // NOT logged here. `ranked` is the CANDIDATE POOL — posts + events +
      // plans + buddies, ~60 rows — and at this point it has not been re-ordered
      // by DRS, has not been through the creator-frequency caps, and has not had
      // the intent-mode overlays applied. Logging it wrote ~60 impressions for a
      // response that serves ~20 posts and strips every other kind
      // ("perf-trim: rankedCandidates stripped", below), which inflated
      // content_distribution_stats.eligible_impressions — the exposure
      // DENOMINATOR — by roughly an order of magnitude, and with it every rate
      // computed from it. The impressions are written from the SERVED page,
      // after res.json(); see the logImpression call at the end of this handler.

      // ── DiscoveryRankingService re-ranking pass ────────────────────────────
      // Wraps (does not replace) portavaRank: applies activity boosts, new-
      // contributor boost, fatigue penalties, and underexposure signals on top
      // of the existing score.  In shadow mode (ACTIVITY_DISCOVERY_BOOST_ENABLED
      // = false), DRS computes scores for offline evaluation but preserves the
      // existing portavaRank order so no user-visible change occurs.
      try {
        const drsInputs: RankingInput[] = ranked.map((sc) => {
          const c = sc.candidate as any;
          return {
            itemId:          (c.id ?? "") as string,
            itemType:        (c.kind ?? "post") as string,
            creatorId:       (c.authorId ?? null) as string | null,
            createdAt:       (c.createdAt ?? null) as string | null,
            city:            (c.city ?? null) as string | null,
            country:         null,
            tags:            Array.isArray(c.tags) ? (c.tags as string[]) : [],
            category:        (c.category ?? null) as string | null,
            languageCode:    null,
            hasMedia:        c.kind === "post",
            completeness:    0.7,
            positiveReviewRate: null,
            flagCount:       0,
            saveCount:       0,
            shareCount:      0,
            commentCount:    0,
            impressionCount: 1,
            uniqueViewerCount: 1,
            lat: null, lng: null,
            distanceKm:      (c.distanceKm ?? null) as number | null,
            isDeleted: false, isExpired: false, isSuspended: false,
            isModerated: false, isPrivate: false,
            isAgeRestricted: false, minAgeRequired: null,
            isGeoRestricted: false, geoRestrictionCountries: null,
            authorIsBlockedByViewer: blockedSet.has((c.authorId ?? "") as string),
            authorBlocksViewer: false,
            authorIsMutedByViewer: false,
            viewerHasReportedItem: false,
            viewerHasHiddenItem: false,
            viewerHasHiddenCreator: false,
            repeatCount: null, expiresAt: null, accountAgeDays: null,
            isUnfamiliarCategory: false, isFirstImpression: false,
          };
        });
        const drsViewer: RankingViewerContext = {
          viewerId:          user.id,
          travelStyles:      [...interestTags],
          preferredLanguages: [],
          preferredCities:   viewerCity ? [viewerCity] : [],
          currentCity:       viewerCity || null,
          currentCountry:    null,
          lat: null, lng: null, viewerAge: null,
          followedCreatorIds: followedIds,
          mutedCreatorIds:   new Set(),
          blockedCreatorIds: blockedSet,
          seenItemIds:       new Set(),
          sessionId,
          lastActiveAt:      null,
        };
        const drsResults = await drsRankItems(drsInputs, "pulse", drsViewer, sc);
        // Re-order `ranked` according to DRS output position.
        // Shadow mode: DRS preserves input order → no change.
        // Active mode: DRS sorts by finalScore → new ordering applied.
        if (drsResults.length > 0) {
          const drsOrder = new Map(drsResults.map((r, idx) => [r.itemId, idx]));
          ranked.sort((a, b) => {
            const aIdx = drsOrder.get((a.candidate as any).id as string) ?? ranked.length;
            const bIdx = drsOrder.get((b.candidate as any).id as string) ?? ranked.length;
            return aIdx - bIdx;
          });
        }

        // ── Assembly-phase analytics (fire-and-forget) ───────────────────────
        // Emits rank_events rows for diversity analytics; never affects feed order.
        try {
          const eligibleDrs  = drsResults.filter((r) => r.eligibilityPassed);
          const itemTypeMap  = new Map(drsInputs.map((i) => [i.itemId, i.itemType]));
          const creatorIdMap = new Map(drsInputs.map((i) => [i.itemId, i.creatorId]));
          const capEnforced  = emitCreatorCapAnalytics(
            eligibleDrs, itemTypeMap, creatorIdMap, "pulse", user.id, sessionId, sc,
          );
          emitFeedSlotAnalytics(capEnforced, drsInputs, "pulse", user.id, sessionId, sc);
        } catch { /* non-fatal — analytics must never affect the feed response */ }

        // ── Creator-frequency caps (DISCOVERY_DIVERSITY_ENABLED) ─────────────
        // Applied after DRS reordering so no single followed creator can flood
        // the top of the feed. For the crew (following) tab this is the ONLY
        // diversity control applied — no slot allocation.
        const diversityOn = await isFlagEnabled(sc, "DISCOVERY_DIVERSITY_ENABLED").catch(() => false);
        if (diversityOn && ranked.length > 0) {
          const caps = await getCreatorCaps(sc).catch(() => ({ maxPerPage: 3, maxConsecutive: 2 }));
          // Official-publisher items are exempt from per-creator frequency caps
          // when the publisher boost is enabled — @Portava posts are never
          // fully suppressed by the diversity limiter.
          ranked = enforceCreatorCapsGeneric(
            ranked,
            (x) => ((x.candidate as any).authorId as string | null | undefined) ?? null,
            caps,
            publisherBoostEnabled
              ? (x) => (x.candidate as any).isOfficialPublisher === true
              : undefined,
          );
        }
      } catch { /* non-fatal — portavaRank order is preserved on any DRS error */ }

      // ── Extract results preserving backward compatibility ──────────────
      // `posts` stays post-only so existing mobile pagination/cursors work.
      // `rankedCandidates` is a new field carrying all kinds with discriminators
      // for clients that support the expanded feed.
      orderedPosts = ranked
        .filter((x) => !!(x.candidate as any).__post)
        .map((x) => (x.candidate as any).__post);

      // Hoisted for the impression logger at the end of the handler, which
      // resolves the SERVED posts back to their scored candidates.
      rankedScored = ranked;

      rankedCandidates = ranked
        .map((x) => {
          const c = x.candidate as any;
          if (c.__post)   return { kind: 'post'  as const, item: c.__post };
          if (c.__event)  return { kind: 'event' as const, item: c.__event };
          if (c.__plan)   return { kind: 'plan'  as const, item: c.__plan };
          if (c.__buddy)  return { kind: 'buddy' as const, item: c.__buddy };
          return null;
        })
        .filter(Boolean) as Array<{ kind: string; item: unknown }>;

      // ── Intent-mode overlays (applied after ranking) ─────────────────────
      if (compassContext.contextState === "safety_mode" || primaryMode === "safety_mode") {
        prompts = [
          {
            type:   "safe_return_prompt",
            id:     `safe_return_prompt_${Date.now()}`,
            title:  "Are you safe?",
            body:   "Let your travel crew know you've arrived safely.",
            action: "safe_return",
          },
        ];
        // After prompts: location-rich posts first within the ranked set
        const withLocation    = orderedPosts.filter((p: any) => p.venueName || (p.locationCity && p.locationCountry));
        const withoutLocation = orderedPosts.filter((p: any) => !(p.venueName || (p.locationCity && p.locationCountry)));
        orderedPosts = [...withLocation, ...withoutLocation];
      } else if (compassContext.contextState === "night_mode" || primaryMode === "night_mode") {
        // Night Mode: filter to last 8 hours — fresh night content only
        const cutoff = new Date(Date.now() - 8 * 60 * 60 * 1_000).toISOString();
        const recent = orderedPosts.filter((p: any) => p.createdAt >= cutoff);
        orderedPosts = recent.length >= 3 ? recent : orderedPosts;
      }
    }
  } catch { /* Compass ranking is non-fatal — return unmodified posts on any error */ }

  if (suggests) { const languages = new Map(rows.map((r: any) => [r.id, r.original_language])); orderedPosts = liftLanguages(orderedPosts, (p: any) => languages.get(p.id), choices); } // Place recommendation cards — appended when live post count is below threshold.
  // Queries discovery_places for the requested city so the Pulse Wall shows nearby
  // places even when the social feed is thin. Non-fatal: always fails-open to [].
  const PLACE_CARD_THRESHOLD = 5;
  let placeCards: unknown[] = [];
  try {
    if (orderedPosts.length < PLACE_CARD_THRESHOLD && cityParam) {
      const cityBase = cityParam.split(",")[0]?.trim() ?? cityParam;
      const { data: nearbyPlaces } = await sc
        .from("discovery_places")
        .select("id, name, city, category, place_type, blurb, image_url, rating, lat, lng, neighborhood, submitted_by")
        .or(`city.ilike.%${cityBase}%`)
        .eq("status", "active")
        .order("saved_count", { ascending: false })
        .limit(10);

      // Inline haversine (km) — used for proximity sort when caller supplies coords
      const haversineKm = (la1: number, lo1: number, la2: number, lo2: number): number => {
        const R = 6371;
        const dLat = ((la2 - la1) * Math.PI) / 180;
        const dLon = ((lo2 - lo1) * Math.PI) / 180;
        const a =
          Math.sin(dLat / 2) ** 2 +
          Math.cos((la1 * Math.PI) / 180) * Math.cos((la2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
        return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      };

      const governedPlaces = await governDiscoveryPlaces(sc, await keepRecommendations(sc, user.id, (nearbyPlaces ?? []) as any[], (place) => ({ kind: "place", title: place.name, labels: [place.category, place.place_type] }), { choices, authorsOf: (some) => placeSubmitters(sc, some) }), (place: any) => place.id);
      if (!governedPlaces.readable) throw new Error('Place visibility could not be checked');
      const open = await placesOfOpenAuthors(sc, user.id, governedPlaces.rows as any[], "pulse place cards", { suggested: true }); if (!open.readable) pulseFailed.note("place_cards"); const mapped = open.rows.map((p: any) => {
        const pLat = p.lat != null ? parseFloat(String(p.lat)) : null;
        const pLng = p.lng != null ? parseFloat(String(p.lng)) : null;
        const distanceKm =
          latParam != null && lngParam != null && pLat != null && pLng != null
            ? Math.round(haversineKm(latParam, lngParam, pLat, pLng) * 10) / 10
            : null;
        return {
          type: "place_card",
          id: `place_card_${p.id as string}`,
          placeId: p.id as string,
          name: p.name as string,
          city: (p.city ?? cityParam) as string,
          category: (p.category ?? p.place_type ?? null) as string | null,
          blurb: (p.blurb ?? null) as string | null,
          imageUrl: (p.image_url ?? null) as string | null,
          rating: p.rating != null ? parseFloat(String(p.rating)) : null,
          distanceKm,
          neighborhood: (p.neighborhood ?? null) as string | null,
        };
      });

      // When caller provides GPS coords, radius-filter to ≤50 km then sort by proximity.
      // This keeps place cards relevant to the user's actual location rather than just
      // any place in the city string. Falls back to saved_count order when no coords.
      const RADIUS_KM = 50;
      placeCards =
        latParam != null && lngParam != null
          ? mapped
              .filter((p: any) => p.distanceKm == null || (p.distanceKm as number) <= RADIUS_KM)
              .sort((a: any, b: any) => {
                if (a.distanceKm == null) return 1;
                if (b.distanceKm == null) return -1;
                return (a.distanceKm as number) - (b.distanceKm as number);
              })
          : mapped;
    }
  } catch { /* non-fatal — place cards degrade gracefully */ }

  // perf-trim: rankedCandidates stripped — not rendered by any client component; internal ranking state only
  res.json({ posts: pulsePostsForViewer(rows, orderedPosts, user.id), total: orderedPosts.length, tab, prompts, placeCards, sessionId, ...pulseFailed.body() }); // census-media §42: a post whose place mapPublicPost withholds reaches a non-owner as city and country only (pulsePostsForViewer, at the foot of this file)

  // ── Impressions: the SERVED page ────────────────────────────────────────────
  // Logged HERE, after res.json, because `orderedPosts` is only final here: the
  // DRS re-order, the creator-frequency caps and the intent-mode overlays all
  // run after ranking, and the response strips every non-post kind. One
  // impression row per item the viewer actually received, in the order they
  // received it — which is also what content_distribution_stats.eligible_
  // impressions counts, so the exposure denominator now equals the served page
  // size instead of the ~60-row candidate pool.
  //
  // Fire-and-forget and un-awaited: logImpression never throws, and the response
  // has already been sent.
  if (rankedScored.length > 0) {
    void logImpression(
      selectServedImpressions(rankedScored, orderedPosts.map((p: any) => p.id as string)),
      user.id,
      "pulse",
      sessionId,
    );
  }
});

/* ---------------------------------------------------------------------------
 * GET /api/pulse/live
 *
 * Aggregates real-time items from Safe Return, Events, Trips, Circles,
 * Rent-a-Buddy, Hidden Gems, and Compass picks into a single ranked,
 * deduplicated, privacy-filtered rail for the Pulse screen.
 *
 * Priority order (lower number = higher urgency):
 *   0 — Safety (active Safe Return session)
 *   1 — User-owned items starting soon (hosted events/trips)
 *   2 — Joined items starting soon
 *   3 — Pending requests (Action Needed)
 *   4 — Ongoing / Ends Soon
 *   5 — Active circles (gathering now)
 *   6 — Tonight
 *   7 — Tomorrow
 *   8 — Upcoming (≤14 days)
 *   9 — Discovery (gems, Compass picks)
 *
 * Privacy guarantees:
 *   - No exact GPS coordinates in response
 *   - Blocked users (both directions) excluded from all sources
 *   - Events: only public + friends_only visibility shown to non-hosts
 *   - Invite-only events excluded unless caller is host
 *   - Capacity check: ended/cancelled/draft events excluded
 *   - Buddy items: only approved/auto_approved profiles shown
 *   - Feature-flagged sources are skipped when flag is disabled (fail-open)
 *   - Trips: only public + friends visibility to non-members
 *
 * Query params:
 *   context     — 'nearMe'|'currentCity'|'tripCity'|'savedCity'|'specificTrip'|'myPlans'
 *   lat/lng     — optional caller location (not reflected in response)
 *   citySlug    — city name for location-scoped queries
 *   tripId      — required when context='specificTrip'
 *
 * Response: { items: LivePulseItem[], fallbackContext?: string }
 * -------------------------------------------------------------------------*/

export type LivePulseItemType =
  | 'event'
  | 'trip'
  | 'trip_request'
  | 'buddy_request'
  | 'available_buddy'
  | 'hidden_gem'
  | 'compass'
  | 'circle'
  | 'safe_return';

export type StatusLabel =
  | 'Starting Soon' | 'Ongoing' | 'Ends Soon' | 'Tonight' | 'Tomorrow'
  | 'Upcoming' | 'Action Needed' | 'My Plan';

export interface LivePulseItem {
  id: string;
  item_type: LivePulseItemType;
  item_id: string;
  status_label: StatusLabel;
  title: string;
  subtitle: string | null;
  city: string | null;
  starts_at: string | null;
  ends_at: string | null;
  people_count: number | null;
  user_relationship: 'host' | 'joined' | 'saved' | 'pending' | 'available' | null;
  timer_status?: 'pending' | 'active';
  primary_action: { label: string; type: string; layoverId?: string } | null;
  secondary_action: { label: string; type: string } | null;
  reason_labels: string[];
  expires_at: string | null;
  is_joinable: boolean; /** Of what is suggested: the category and topics its card offers to hide. */ feedback?: CardFeedback;
}

/** Compute the human-readable status label from timing data. */
export function computeStatusLabel(
  startsAt: string | null,
  endsAt: string | null,
): StatusLabel {
  const now = Date.now();
  if (!startsAt) return 'My Plan';

  const startMs = new Date(startsAt).getTime();
  const endMs   = endsAt ? new Date(endsAt).getTime() : null;

  if (endMs !== null && endMs <= now) return 'My Plan'; // ended — caller filters
  if (startMs <= now) {
    if (endMs !== null && endMs - now <= 45 * 60 * 1000) return 'Ends Soon';
    return 'Ongoing';
  }

  const minsToStart = (startMs - now) / 60_000;
  if (minsToStart <= 60) return 'Starting Soon';

  const todayEnd = new Date(now);
  todayEnd.setHours(23, 59, 59, 999);
  if (startMs <= todayEnd.getTime()) return 'Tonight';

  const tomorrowEnd = new Date(todayEnd);
  tomorrowEnd.setDate(tomorrowEnd.getDate() + 1);
  if (startMs <= tomorrowEnd.getTime()) return 'Tomorrow';

  const daysAway = (startMs - now) / 86_400_000;
  if (daysAway <= 14) return 'Upcoming';
  return 'My Plan';
}

/**
 * Assign a numeric urgency for ranking (lower = higher priority):
 *   0 — Safety (Safe Return)
 *   1 — User-owned items starting soon
 *   2 — Joined items starting soon
 *   3 — Pending requests (Action Needed)
 *   4 — Ongoing / Ends Soon
 *   5 — Circles active now
 *   6 — Tonight
 *   7 — Tomorrow
 *   8 — Upcoming
 *   9 — Discovery
 */
function urgency(item: LivePulseItem & { _urgency?: number }): number {
  if (item._urgency !== undefined) return item._urgency;
  if (item.item_type === 'safe_return') return 0;
  if (item.user_relationship === 'pending') return 3;
  if (item.item_type === 'circle') return 5;
  const sl = item.status_label;
  if (sl === 'Starting Soon' && item.user_relationship === 'host') return 1;
  if (sl === 'Starting Soon' && item.user_relationship === 'joined') return 2;
  if (sl === 'Starting Soon') return 2;
  if (sl === 'Ongoing' || sl === 'Ends Soon') return 4;
  if (sl === 'Tonight') return 6;
  if (sl === 'Tomorrow') return 7;
  if (sl === 'Upcoming') return 8;
  return 9; // discovery, My Plan, etc.
}

const livePulseQuerySchema = z.object({
  context:  z.enum(['nearMe', 'currentCity', 'tripCity', 'savedCity', 'specificTrip', 'myPlans']).optional().default('myPlans'),
  lat:      z.coerce.number().optional(),
  lng:      z.coerce.number().optional(),
  citySlug: z.string().max(200).optional(),
  tripId:   z.string().uuid().optional(),
});

// Use the Dashboard's two pre-acceptance statuses. An accepted version can
// still have requested status while the traveler reviews it. An earlier
// acceptance never answers a newer quote. Expiry can precede the sweeper.
interface BuddyRequestTiming {
  rab_quote_retired?: boolean; rab_quote_version?: number; rab_accepted_version?: number;
  expires_at?: string | null; rab_starts_at?: string | null; booking_date?: string | null;
}

// This limits the life of the card only. Never infer a booking deadline from
// the viewer's timezone. For a legacy service date without an exact instant,
// the date has certainly elapsed once even UTC−12 has crossed midnight.
function buddyCardExpiry(row: BuddyRequestTiming): string | null {
  let stop = row.rab_starts_at;
  if (stop == null && row.booking_date && /^\d{4}-\d{2}-\d{2}$/.test(row.booking_date)) {
    const lastMidnight = Date.parse(row.booking_date + "T00:00:00-12:00") + 86_400_000;
    if (Number.isFinite(lastMidnight)) stop = new Date(lastMidnight).toISOString();
  }
  if (stop == null) return row.expires_at ?? null;
  if (row.expires_at == null || Date.parse(stop) < Date.parse(row.expires_at)) return stop;
  return row.expires_at;
}

function awaitingBuddyResponse(row: BuddyRequestTiming) {
  const end = buddyCardExpiry(row);
  return !row.rab_quote_retired
    && (row.rab_quote_version == null || row.rab_accepted_version !== row.rab_quote_version)
    && (end == null || Date.parse(end) > Date.now());
}

router.get("/pulse/live", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  // Every poll gets its own receipt namespace. The client echoes the load
  // session and the issued recommendation id for visibility and conversion.
  const sessionId = randomUUID();

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  const parsed = livePulseQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid query");
    return;
  }
  let { context, citySlug, tripId } = parsed.data;
  const { lat, lng } = parsed.data;

  // Validate that specificTrip context includes a tripId
  if (context === 'specificTrip' && !tripId) {
    sendError(res, 'invalid_payload', 'tripId is required when context is specificTrip');
    return;
  }

  // ── Location-off fallback: nearMe without coordinates → tripCity → savedCity → myPlans ──
  let fallbackContext: string | undefined;
  if (context === 'nearMe' && (lat === undefined || lng === undefined)) {
    fallbackContext = 'tripCity';
    context = 'tripCity';
  }

  // ── Load feature flags in parallel ─────────────────────────────────────
  const [safeReturnEnabled, hiddenGemsEnabled, circlesEnabled] = await Promise.all([
    isFlagEnabled(sc, 'safe_return_enabled').catch(() => false),
    isFlagEnabled(sc, 'hidden_gems_enabled').catch(() => false),
    isFlagEnabled(sc, 'find_your_circle_enabled').catch(() => false),
  ]);

  // ── Load blocked user IDs (both directions) ──────────────────────────────
  // FAIL CLOSED, matching the feed endpoint at the top of this file. "No blocks"
  // and "the blocks query was rejected" both leave blockedSet empty, and every
  // rail below (events, plans, buddies, bookings, requests) filters on it — so a
  // schema/query error silently surfaced blocked users across the whole Live
  // rail. PostgREST reports such rejections in `error`, so the catch never saw
  // them. An empty rail is the correct answer when block state is unknown.
  const blockedSet = new Set<string>();
  let blockFetchFailed = false;
  try {
    // census-telegraph T220: both directions through the shared reader, readBlockDirections —
    // each read WHOLE by key (a range-less read was cut at db-max-rows) — and every failure (a
    // returned error, a thrown read, an answer that is not a row list, a row naming nobody) `!ok`.
    const blocks = await readBlockDirections(sc, user.id);
    if (!blocks.ok) {
      blockFetchFailed = true;
      req.log?.warn(
        {
          userId: user.id,
          // (one reader for both directions: its `reason` replaces outCode / inCode)
          reason: blocks.reason,
          err: blocks.reason,
        },
        "pulse/live: block-state read failed — returning an empty rail (fail-closed)",
      );
    } else {
      for (const id of blocks.ids) blockedSet.add(id);
      // (blocks.ids is both directions: everyone the viewer blocked and everyone who blocked them)
    }
  } catch (err) {
    blockFetchFailed = true;
    req.log?.warn(
      { err, userId: user.id },
      "pulse/live: block-state read rejected — returning an empty rail (fail-closed)",
    );
  }

  if (blockFetchFailed) {
    res.json({ items: [], fallbackContext: fallbackContext ?? null, sessionId });
    return;
  }

  // Internal-only fields, stripped before the response is serialised:
  //   _urgency     — sort key (see urgency()).
  //   _rankItemId  — the id this item's entity is known by in rank_events, when
  //                  that differs from the client-facing `item_id`.  The rail's
  //                  `item_id` is whatever the app needs to navigate; the ranked
  //                  writer may key the same entity differently.  Live Pulse
  //                  rows land on their own surface ('live_pulse'), so a
  //                  mismatch no longer collides with ranked rows — but one
  //                  entity must still have ONE id across surfaces or every
  //                  per-entity rollup and cross-surface comparison misses.
  //                  Only available_buddy needs this today (rail id =
  //                  rent_buddy_profiles.id, ranker id = the buddy's user_id).
  const items: (LivePulseItem & { _urgency?: number; _rankItemId?: string })[] = []; const unread = new Set<string>(), noteUnread = (table: string, err: unknown) => { if (!err) return; unread.add(table); req.log?.warn({ err, table }, "pulse/live: a source could not be read, so its cards are missing and the answer names it"); };
  const seen = new Set<string>();

  function addItem(item: LivePulseItem & { _urgency?: number; _rankItemId?: string }) {
    const key = `${item.item_type}:${item.item_id}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  }

  const nowMs = Date.now(); const chosenGems = (rows: any[] | null) => keepRecommendations(sc, user.id, rows ?? [], recommendedGem);
  const now = new Date(nowMs).toISOString();
  const openEndedSince = new Date(nowMs - EVENT_CHECKIN_ASSUMED_DURATION_MS).toISOString();
  // ── 0. Safe Return — active sessions (urgency 0, highest priority) ─────────
  if (safeReturnEnabled) {
    try {
      const { data: sessions } = await sc
        .from("safe_return_sessions")
        .select("id, status, timer_end_at, trip_id, escalation_level")
        .eq("user_id", user.id)
        .in("status", ["active", "pending"])
        .gt("timer_end_at", now)
        .order("timer_end_at", { ascending: true })
        .limit(1);

      for (const session of (sessions as any[]) ?? []) {
        const minutesLeft = session.timer_end_at
          ? Math.ceil((new Date(session.timer_end_at as string).getTime() - nowMs) / 60_000)
          : null;
        const linked = await readLayoverSafeReturnLink(sc, user.id, session.id);
        const layoverId = linked.ok ? linked.link?.layover_session_id : undefined;
        const unavailable = !linked.ok || (!!linked.link && !z.string().uuid().safeParse(layoverId).success);
        const active = session.status === 'active';
        const subtitle = unavailable ? 'Return details unavailable' : !active ? 'Timer has not started'
          : minutesLeft !== null ? `Check-in in ${minutesLeft} min` : 'Check-in required';
        addItem({
          id:                `safe_return:${session.id as string}`,
          item_type:         'safe_return',
          item_id:           session.id as string,
          status_label:      'Action Needed',
          title:             active ? 'Safe Return Active' : 'Safe Return Pending',
          subtitle,
          city:              null,
          starts_at:         null,
          ends_at:           (session.timer_end_at as string | null) ?? null,
          people_count:      null,
          user_relationship: 'joined',
          // Only the Layover dashboard can record airport reentry. It owns the certified deadline.
          timer_status:      active ? 'active' : 'pending',
          primary_action:    unavailable ? { label: 'Retry', type: 'refresh_safe_return' }
            : layoverId ? { label: 'Open Layover', type: 'open_safe_return_layover', layoverId }
            : { label: 'Check In Safe', type: 'confirm_safe_return' },
          secondary_action:  linked.ok && !linked.link && active ? { label: 'Extend Timer', type: 'extend_safe_return' } : null,
          reason_labels:     ['Safety'],
          expires_at:        (session.timer_end_at as string | null) ?? null,
          is_joinable:       false,
          _urgency:          0,
        });
      }
    } catch { /* non-fatal */ }
  }

  // ── 1. Events — hosted and RSVP'd ─────────────────────────────────────────
  try {
    const [hostedRes, rsvpRowsRes] = await Promise.all([
      sc.from("events")
        .select("id, title, starts_at, ends_at, city, state, visibility, max_attendees, going_count")
        .eq("host_id", user.id)
        .in("state", ["open", "started"])
        .or(`ends_at.gt.${now},and(ends_at.is.null,starts_at.gt.${openEndedSince})`),
      sc.from("event_rsvps")
        .select("event_id, status")
        .eq("user_id", user.id)
        .in("status", ["going", "maybe"]),
    ]); noteUnread("events", hostedRes.error); noteUnread("event_rsvps", rsvpRowsRes.error);

    // Apply city filter for hosted events when context scopes to a city
    // Note: hosted events are shown regardless of visibility — the host always sees their own events.
    for (const ev of (hostedRes.data as any[]) ?? []) {
      if (citySlug && (context === 'currentCity' || context === 'savedCity' || context === 'tripCity')) {
        const evCity = ((ev.city as string | null) ?? '').toLowerCase().replace(/\s+/g, '-');
        if (evCity !== citySlug) continue;
      }
      const sl = computeStatusLabel(ev.starts_at, ev.ends_at);
      if (sl === 'My Plan') continue;
      const maxAtt = ev.max_attendees as number | null;
      const goingCount = (ev.going_count as number | null) ?? 0;
      const atCapacity = maxAtt !== null && goingCount >= maxAtt;
      addItem({
        id:                `event:${ev.id as string}`,
        item_type:         'event',
        item_id:           ev.id as string,
        status_label:      sl,
        title:             ev.title as string,
        subtitle:          ev.city ? `Hosted · ${ev.city as string}` : 'Hosted',
        city:              (ev.city as string | null) ?? null,
        starts_at:         (ev.starts_at as string | null) ?? null,
        ends_at:           (ev.ends_at as string | null) ?? null,
        people_count:      goingCount,
        user_relationship: 'host',
        primary_action:    { label: 'Manage', type: 'navigate_event' },
        secondary_action:  null,
        reason_labels:     atCapacity ? ['Your event', 'Full'] : ['Your event'],
        expires_at:        eventCardExpiry(ev),
        is_joinable:       !atCapacity,
        // No _urgency override — let urgency() derive from status_label + user_relationship='host'
      });
    }

    const rsvpEventIds = ((rsvpRowsRes.data as any[]) ?? []).map((r: any) => r.event_id as string);
    if (rsvpEventIds.length > 0) {
      const { data: rsvpEvents, error: rsvpEventsErr } = await readByIds(rsvpEventIds, (part) => sc
        .from("events")
        .select("id, title, starts_at, ends_at, city, state, visibility, going_count, max_attendees, host_id")
        .in("id", part)
        .in("state", ["open", "started"])
        .or(`ends_at.gt.${now},and(ends_at.is.null,starts_at.gt.${openEndedSince})`)
        .or(`host_id.is.null,host_id.neq.${user.id}`)); noteUnread("events", rsvpEventsErr); // without a host it stays for its guests (NULL <> x is not true)

      for (const ev of (rsvpEvents as any[]) ?? []) {
        if (blockedSet.has(ev.host_id as string)) continue;
        // Privacy: only public + friends_only are shown for joined events
        if (ev.visibility !== 'public' && ev.visibility !== 'friends_only') continue;
        if (citySlug && (context === 'currentCity' || context === 'savedCity' || context === 'tripCity')) {
          const evCity = ((ev.city as string | null) ?? '').toLowerCase().replace(/\s+/g, '-');
          if (evCity !== citySlug) continue;
        }
        const sl = computeStatusLabel(ev.starts_at, ev.ends_at);
        if (sl === 'My Plan') continue;
        const maxAtt = ev.max_attendees as number | null;
        const goingCount = (ev.going_count as number | null) ?? 0;
        const atCapacity = maxAtt !== null && goingCount >= maxAtt;
        addItem({
          id:                `event:${ev.id as string}`,
          item_type:         'event',
          item_id:           ev.id as string,
          status_label:      sl,
          title:             ev.title as string,
          subtitle:          (ev.city as string | null) ?? null,
          city:              (ev.city as string | null) ?? null,
          starts_at:         (ev.starts_at as string | null) ?? null,
          ends_at:           (ev.ends_at as string | null) ?? null,
          people_count:      goingCount,
          user_relationship: 'joined',
          primary_action:    { label: 'View', type: 'navigate_event' },
          secondary_action:  atCapacity ? null : { label: 'Invite', type: 'share_event' },
          reason_labels:     ["You're going"],
          expires_at:        eventCardExpiry(ev),
          is_joinable:       !atCapacity,
        });
      }
    }
  } catch { /* non-fatal */ }

  // ── 2. Trips — user is a member ────────────────────────────────────────────
  let callerTripIds: string[] = [];
  const tripCityMap = new Map<string, string | null>(); // tripId → destinationCity

  try {
    const { data: memberRows, error: memberErr } = await sc
      .from("trip_members")
      .select("trip_id, role, status, permissions")
      .eq("user_id", user.id)
      .in("role", ["owner", "co_host", "member"]); noteUnread("trip_members", memberErr);

    const members = ((memberRows as any[]) ?? []).filter((r) => isAcceptedStatus(r) && retainedAccessOf(r) !== "retained_record_only"); // only trips that are not over are shown here, and a record is no place on one
    callerTripIds = members.map((r: any) => r.trip_id as string);
    const roleMap = new Map<string, string>(members.map((r: any) => [r.trip_id as string, r.role as string]));

    if (callerTripIds.length > 0) {
      // When context is specificTrip, narrow to that trip only
      const queryTripIds = context === 'specificTrip' && tripId
        ? callerTripIds.filter(id => id === tripId)
        : callerTripIds;

      if (queryTripIds.length > 0) {
        const { data: trips, error: tripsErr } = await readByIds(queryTripIds, (part) => sc
          .from("trips")
          .select("id, title, destination_city, start_date, end_date, timezone, status, visibility, owner_id")
          .in("id", part)
          .in("status", ["planning", "upcoming", "active"])); noteUnread("trips", tripsErr);

        for (const trip of (trips as any[]) ?? []) {
          if (tripHasEnded(trip)) continue;
          const city = (trip.destination_city as string | null) ?? null;
          tripCityMap.set(trip.id as string, city);

          const sl = computeStatusLabel(trip.start_date, trip.end_date);
          // City filter for currentCity / savedCity context
          if (citySlug && (context === 'currentCity' || context === 'savedCity')) {
            const tripCitySlug = (city ?? '').toLowerCase().replace(/\s+/g, '-');
            if (tripCitySlug !== citySlug) continue;
          }
          // tripCity: derive citySlug from active trip destination if not set
          if (context === 'tripCity' && !citySlug && city) {
            citySlug = city.toLowerCase().replace(/\s+/g, '-');
          }

          const role = roleMap.get(trip.id as string) ?? 'member';
          const isHost = role === 'owner' || role === 'co_host';
          addItem({
            id:                `trip:${trip.id as string}`,
            item_type:         'trip',
            item_id:           trip.id as string,
            status_label:      sl,
            title:             trip.title as string,
            subtitle:          city,
            city,
            starts_at:         (trip.start_date as string | null) ?? null,
            ends_at:           (trip.end_date as string | null) ?? null,
            people_count:      null,
            user_relationship: isHost ? 'host' : 'joined',
            primary_action:    { label: 'View plan', type: 'navigate_trip' },
            secondary_action:  trip.owner_id === user.id ? { label: 'Invite', type: 'invite_to_trip' } : null,
            reason_labels:     [isHost ? 'Your trip' : 'Trip member'],
            expires_at:        tripExpiryInstant(trip.end_date, trip.timezone),
            is_joinable:       false,
          });
        }
      }
    }
  } catch { /* non-fatal */ }

  // ── Location fallback: tripCity had no active trip → try savedCity → myPlans ─
  if (context === 'tripCity' && !citySlug) {
    try {
      const { data: profileRow } = await sc
        .from("profiles")
        .select("home_city")
        .eq("id", user.id)
        .maybeSingle();
      const homeCity = (profileRow as any)?.home_city as string | null;
      if (homeCity) {
        citySlug = homeCity.toLowerCase().replace(/\s+/g, '-');
        fallbackContext = 'savedCity';
        context = 'savedCity';
      } else {
        fallbackContext = 'myPlans';
        context = 'myPlans';
      }
    } catch {
      fallbackContext = 'myPlans';
      context = 'myPlans';
    }
  }

  // ── 3. Circles — active gatherings in user's trips/events ─────────────────
  if (circlesEnabled && callerTripIds.length > 0) {
    try {
      const fourHoursAgo = new Date(nowMs - 4 * 60 * 60 * 1000).toISOString();
      const { data: presences, error: presencesErr } = await readByIds(callerTripIds, (part) => sc
        .from("circle_presence")
        .select("context_id, user_id, updated_at")
        .eq("context_type", "trip")
        .in("context_id", part)
        .neq("user_id", user.id)
        .gt("updated_at", fourHoursAgo)); noteUnread("circle_presence", presencesErr);

      // Whoever renewed their row lately, by trip. Pausing renews it too, so who counts is decided as in the circle's own list.
      const lately = new Map<string, string[]>();
      for (const p of (presences as any[]) ?? []) {
        if (blockedSet.has(p.user_id as string)) continue;
        lately.set(p.context_id, [...(lately.get(p.context_id) ?? []), p.user_id]);
      }

      for (const [circTripId, userIds] of lately) {
        const memberCount = (await whoIsSeenThere(sc, user.id, userIds, "trip", circTripId)).length; if (memberCount === 0) continue;
        const city = tripCityMap.get(circTripId) ?? null;
        addItem({
          id:                `circle:${circTripId}`,
          item_type:         'circle',
          item_id:           circTripId,
          status_label:      'Ongoing',
          title:             'Circle Active',
          subtitle:          city ?? 'Your trip circle is gathering',
          city,
          starts_at:         null,
          ends_at:           null,
          people_count:      memberCount,
          user_relationship: 'joined',
          primary_action:    { label: 'Open Circle', type: 'navigate_circle' },
          secondary_action:  null,
          reason_labels:     [`${memberCount} member${memberCount !== 1 ? 's' : ''} present`],
          expires_at:        null,
          is_joinable:       false,
          _urgency:          5,
        });
      }
    } catch { /* non-fatal */ }
  }

  // ── 4. Buddy bookings — pending requests (both directions) ─────────────────
  try {
    const [travelerRes, buddyProfileRes] = await Promise.all([
      sc.from("rent_buddy_bookings")
        .select("id, buddy_id, booking_date, city, status, rab_quote_version, rab_accepted_version, rab_quote_retired, expires_at, rab_starts_at")
        .eq("traveler_id", user.id)
        .in("status", [...AWAITING_BUDDY_STATUSES]),
      // rent_buddy_profiles is the correct table; gate on admin_status = 'active'
      sc.from("rent_buddy_profiles")
        .select("id")
        .eq("user_id", user.id)
        .eq("admin_status", "active")
        .maybeSingle(),
    ]);

    // Booking rows name a profile, blocks name a user. Resolve only the
    // profiles on these requests. A partial lookup cannot authorize a missing
    // profile, and a large block list never becomes a URL or gets truncated.
    const outgoing = ((travelerRes.data as any[]) ?? []).filter(awaitingBuddyResponse);
    const allowed = new Set<string>();
    if (blockedSet.size) {
      const ids = [...new Set<string>(outgoing.map(bk => bk.buddy_id))];
      for (let i = 0; i < ids.length; i += 50) {
        try {
          const { data, error } = await sc.from("rent_buddy_profiles")
            .select("id, user_id").in("id", ids.slice(i, i + 50));
          if (!error && Array.isArray(data)) {
            for (const profile of data) {
              if (profile.user_id && !blockedSet.has(profile.user_id)) allowed.add(profile.id);
            }
            continue;
          }
        } catch { /* skip this batch */ }
        req.log?.warn("pulse/live: block mapping unavailable, withholding traveler requests");
      }
    }

    for (const bk of outgoing) {
      if (blockedSet.size && !allowed.has(bk.buddy_id)) continue;
      if (citySlug && context !== 'myPlans') {
        const bkCity = ((bk.city as string | null) ?? '').toLowerCase().replace(/\s+/g, '-');
        if (bkCity !== citySlug) continue;
      }
      addItem({
        id:                `buddy_request:${bk.id as string}`,
        item_type:         'buddy_request',
        item_id:           bk.id as string,
        status_label:      'Action Needed',
        title:             'Buddy Request Pending',
        subtitle:          (bk.city as string | null) ?? null,
        city:              (bk.city as string | null) ?? null,
        starts_at:         bk.rab_starts_at ?? bk.booking_date ?? null,
        ends_at:           null,
        people_count:      null,
        user_relationship: 'pending',
        primary_action:    { label: 'View Request', type: 'navigate_buddy_booking' },
        secondary_action:  { label: 'Cancel', type: 'cancel_buddy_booking' }, // both awaiting statuses are cancellable (CANCELLABLE_STATUSES)
        reason_labels:     ['Awaiting response'],
        expires_at:        buddyCardExpiry(bk),
        is_joinable:       false,
        _urgency:          3,
      });
    }

    // As a buddy — only show if caller has an approved buddy profile
    const buddyProfileRow = buddyProfileRes.data as any;
    if (buddyProfileRow?.id) {
      const { data: incomingBookings } = await sc
        .from("rent_buddy_bookings")
        .select("id, traveler_id, booking_date, city, status, rab_quote_version, rab_accepted_version, rab_quote_retired, expires_at, rab_starts_at")
        .eq("buddy_id", buddyProfileRow.id as string)
        .in("status", [...AWAITING_BUDDY_STATUSES]);

      for (const bk of (incomingBookings as any[]) ?? []) {
        if (!awaitingBuddyResponse(bk) || blockedSet.has(bk.traveler_id as string)) continue;
        addItem({
          id:                `buddy_request:${bk.id as string}`,
          item_type:         'buddy_request',
          item_id:           bk.id as string,
          status_label:      'Action Needed',
          title:             'New Booking Request',
          subtitle:          (bk.city as string | null) ?? null,
          city:              (bk.city as string | null) ?? null,
          starts_at:         bk.rab_starts_at ?? bk.booking_date ?? null,
          ends_at:           null,
          people_count:      null,
          user_relationship: 'pending',
          // "pending" is live (rebook still writes it) and the accept and decline
          // routes answer both statuses, so both get the dashboard's actions.
          primary_action:    { label: 'Respond', type: 'navigate_buddy_booking' },
          secondary_action:  { label: 'Decline', type: 'decline_buddy_booking' },
          reason_labels:     ['Action needed'],
          expires_at:        buddyCardExpiry(bk),
          is_joinable:       false,
          _urgency:          3,
        });
      }
    }
  } catch { /* non-fatal */ }

  // ── 5. Hidden Gems — top-rated active gems in the target city ─────────────
  // When context=nearMe with coordinates, apply haversine radius (50 km) instead
  // of city-name filter so gems truly near the user surface first.
  if (hiddenGemsEnabled) {
    const NEAR_ME_RADIUS_KM = 50;
    const haversineKmGems = (la1: number, lo1: number, la2: number, lo2: number): number => {
      const R = 6371;
      const dLat = (la2 - la1) * Math.PI / 180;
      const dLon = (lo2 - lo1) * Math.PI / 180;
      const a = Math.sin(dLat / 2) ** 2 +
                Math.cos(la1 * Math.PI / 180) * Math.cos(la2 * Math.PI / 180) *
                Math.sin(dLon / 2) ** 2;
      return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    };
    try {
      let gems: any[] | null = null;
      if (context === 'nearMe' && lat !== undefined && lng !== undefined) {
        // Proximity mode: fetch all active gems with coordinates, filter by radius
        // `sensitivity_level` and `submitted_by` are selected because the
        // disclosure decision is made HERE, by the gem's own guard, and not by
        // the WHERE clause: mayDiscloseGemIdentity grants the submitter a
        // bypass on their own gem, which no single equality filter expresses.
        // Reading a row the guard then drops is cheap and service-role internal;
        // emitting one is not.
        const { data, error } = await sc
          .from("hidden_gems")
          .select("id, name, city, category, save_count, latitude, longitude, approx_latitude, approx_longitude, sensitivity_level, visibility, moderation_status, status, submitted_by, vibe_tags, price_range")
          .eq("status", "active").or(gemIdentityFilter(user.id))
          .order("save_count", { ascending: false })
          .limit(100);
        if (error) {
          // supabase-js resolves on a database error, so without this the rail
          // renders "no gems near you" — a claim about a place — whenever the
          // table is unreadable. The rail still degrades to empty (it is a
          // discovery rail, not an answer the caller asked for), but the
          // failure stops being invisible.
          req.log?.warn(
            { err: error, code: "live_pulse_gem_read_failed" },
            "livePulse: nearMe gem read failed — no gems this request",
          );
        }
        // ── DISCLOSURE GATE (HiddenGemPrivacyGuard) ─────────────────────────
        // Both halves of the guard are reached from this path, in this order:
        //
        //  1. mayDiscloseGemIdentity — may this viewer be told the gem EXISTS?
        //     Naming a gem is its own disclosure; the rule is the
        //     `hidden_gems_public_read` RLS policy (migration 0043) that the
        //     service client bypasses, plus the submitter's owner bypass.
        //  2. resolveGemCoords — which coordinates may this viewer have?
        //     The distance below is haversine from a CALLER-SUPPLIED lat/lng, so
        //     it is the gem's position in another coordinate system: three
        //     requests from three points trilaterate it. It must therefore be
        //     computed only from coordinates the guard actually hands out, never
        //     from the raw row. `coordsPrecision !== "exact"` means the caller is
        //     not entitled to a distance and the gem is dropped rather than
        //     ranged approximately (a 50 km rail cannot honestly use a
        //     neighbourhood centroid).
        //
        // Step 1 runs first and is synchronous, so step 2 only ever sees gems
        // that are public-or-owned and therefore never issues a DB read of its
        // own.
        //
        // HONEST NOTE ON STEP 2: given step 1 it is currently REDUNDANT —
        // mayDiscloseGemIdentity admits only public-or-owned gems, and
        // resolveGemCoords returns "exact" for exactly those, so no row can be
        // admitted by one and refused by the other. Hand-reverting step 2 alone
        // leaves src/test/livePulseGemDisclosure.test.ts green, and that file
        // says so rather than implying a proof it does not have. It is kept as
        // defence in depth with a specific job: if the identity predicate is
        // ever widened (say to include `approximate`), the distance still
        // cannot be computed from coordinates the guard would not hand out.
        const disclosable = (await chosenGems(data)).filter((g: any) =>
          mayDiscloseGemIdentity(g, user.id) && !blockedSet.has(g.submitted_by),
        );
        const ranged: any[] = [];
        for (const g of disclosable) {
          const coords = await resolveGemCoords(g, sc, user.id, g.submitted_by ?? null, null);
          if (coords.coordsPrecision !== "exact" || coords.lat == null || coords.lng == null) continue;
          const distKm = haversineKmGems(lat, lng, coords.lat, coords.lng);
          if (distKm > NEAR_ME_RADIUS_KM) continue;
          ranged.push({ ...g, _distKm: distKm });
        }
        gems = ranged
          .sort((a: any, b: any) => (a._distKm as number) - (b._distKm as number))
          .slice(0, 3);
      } else {
        const gemCity = citySlug?.replace(/-/g, ' ');
        if (gemCity) {
          const { data, error } = await sc
            .from("hidden_gems")
            .select("id, name, city, category, save_count, sensitivity_level, visibility, moderation_status, status, submitted_by, vibe_tags, price_range")
            .eq("status", "active").or(gemIdentityFilter(user.id))
            .ilike("city", `%${gemCity}%`)
            .order("save_count", { ascending: false })
            .limit(12);
          if (error) {
            req.log?.warn(
              { err: error, code: "live_pulse_gem_read_failed" },
              "livePulse: city gem read failed — no gems this request",
            );
          }
          // Same identity gate as the nearMe rail. No distance is published
          // here, so only step 1 applies — but naming a non-public gem is
          // itself the disclosure mayDiscloseGemIdentity exists to refuse.
          // The fetch limit is raised above the display cap so the filter
          // trims disclosable gems rather than the query trimming them first.
          gems = (await chosenGems(data))
            .filter((g: any) => mayDiscloseGemIdentity(g, user.id) && !blockedSet.has(g.submitted_by))
            .slice(0, 3);
        }
      }

      for (const gem of gems ?? []) {
        const distKm = (gem._distKm as number | null) ?? null;
        addItem({
          id:                `hidden_gem:${gem.id as string}`,
          item_type:         'hidden_gem',
          item_id:           gem.id as string,
          status_label:      'My Plan',
          title:             gem.name as string,
          subtitle:          distKm !== null
            ? `${distKm < 1 ? '<1' : Math.round(distKm)} km away`
            : ((gem.category as string | null) ?? null),
          city:              (gem.city as string | null) ?? null,
          starts_at:         null,
          ends_at:           null,
          people_count:      (gem.save_count as number | null) ?? null,
          user_relationship: 'available',
          primary_action:    { label: 'Explore', type: 'navigate_gem' },
          secondary_action:  { label: 'Save', type: 'save_gem' },
          reason_labels:     distKm !== null ? ['Near You'] : ['Hidden Gem'], feedback: gemFeedback(gem),
          expires_at:        null,
          is_joinable:       false,
          _urgency:          9,
        });
      }
    } catch { /* non-fatal */ }
  }

  // ── 6. Compass picks — personalised gems from user's preferred cities ──────
  if (hiddenGemsEnabled) {
    try {
      const { data: compassProfile } = await sc
        .from("compass_user_profiles")
        .select("preferred_cities, current_city")
        .eq("user_id", user.id)
        .maybeSingle();

      const profile = compassProfile as any;
      const compassCities: string[] = [];
      if (profile?.current_city) compassCities.push(profile.current_city as string);
      if (Array.isArray(profile?.preferred_cities)) {
        for (const c of profile.preferred_cities as string[]) compassCities.push(c);
      }

      // Deduplicate against already-seen city from context
      const gemCityNorm = (citySlug ?? '').replace(/-/g, ' ').toLowerCase();
      const uniqueCompassCities = compassCities
        .filter(c => c.toLowerCase() !== gemCityNorm)
        .slice(0, 2); // top 2 extra cities only

      for (const compassCity of uniqueCompassCities) {
        const { data: picks, error: picksError } = await sc
          .from("hidden_gems")
          .select("id, name, city, category, save_count, sensitivity_level, visibility, moderation_status, status, submitted_by, vibe_tags, price_range")
          .eq("status", "active").or(gemIdentityFilter(user.id))
          .ilike("city", `%${compassCity}%`)
          .order("save_count", { ascending: false })
          .limit(8);
        if (picksError) {
          req.log?.warn(
            { err: picksError, code: "live_pulse_gem_read_failed" },
            "livePulse: compass pick gem read failed — no picks for this city",
          );
        }

        // Identity gate again: a Compass pick names the gem. Fetch limit raised
        // above the display cap so the filter, not the query, does the trimming.
        const disclosablePicks = (await chosenGems(picks))
          .filter((g: any) => mayDiscloseGemIdentity(g, user.id) && !blockedSet.has(g.submitted_by))
          .slice(0, 2);
        for (const gem of disclosablePicks) {
          addItem({
            id:                `compass:${gem.id as string}`,
            item_type:         'compass',
            item_id:           gem.id as string,
            status_label:      'My Plan',
            title:             gem.name as string,
            subtitle:          (gem.city as string | null) ?? null,
            city:              (gem.city as string | null) ?? null,
            starts_at:         null,
            ends_at:           null,
            people_count:      (gem.save_count as number | null) ?? null,
            user_relationship: 'available',
            primary_action:    { label: 'Explore', type: 'navigate_gem' },
            secondary_action:  { label: 'Save', type: 'save_gem' },
            reason_labels:     ['Compass Pick'], feedback: gemFeedback(gem),
            expires_at:        null,
            is_joinable:       false,
            _urgency:          9,
          });
        }
      }
    } catch { /* non-fatal */ }
  }

  // ── 7. Available buddies — discovery cards for approved buddies in city ─────
  // Only shown when a city is in scope; excludes the caller and blocked users.
  try {
    const buddyCitySlug = citySlug;
    if (buddyCitySlug) {
      const buddyCity = buddyCitySlug.replace(/-/g, ' ');
      const { data: availableBuddies } = await sc
        .from("rent_buddy_profiles")
        .select("id, user_id, city, bio, categories")
        .eq("status", "active").eq("admin_status", "active").eq("risk_hold", false)
        .ilike("city", `%${buddyCity}%`)
        .neq("user_id", user.id)
        .limit(12);

      for (const bp of (await onlySuggestable(sc, user.id, await keepRecommendations(sc, user.id, (availableBuddies as any[]) ?? [], (b) => ({ kind: "buddy", authorId: b.user_id, labels: [b.categories] })), (one) => ({ type: "buddy", personId: one.user_id }))).slice(0, 3)) {
        if (blockedSet.has(bp.user_id as string)) continue;
        addItem({
          id:                `available_buddy:${bp.id as string}`,
          item_type:         'available_buddy',
          item_id:           bp.id as string,
          // Telemetry id ≠ presentation id.  The card's item_id must stay the
          // rent_buddy_profiles.id because both actions navigate by profile id
          // (navigate_buddy_profile, request_buddy?buddyId=<profile-id>), but
          // the ranked writer keys buddy candidates by user_id
          // (`id: b.user_id`, see buddyCandidates above), so rank_events rows
          // for item_kind='buddy' must use user_id too.  Already selected
          // above, so no extra column and no extra round trip.  If it is ever
          // null the buddy row is dropped rather than written under the wrong
          // namespace — see buildLivePulseServeRows in lib/rankLog.
          _rankItemId:       (bp.user_id as string | null) ?? undefined,
          status_label:      'My Plan',
          title:             'Buddy Available',
          subtitle:          (bp.city as string | null) ?? null,
          city:              (bp.city as string | null) ?? null,
          starts_at:         null,
          ends_at:           null,
          people_count:      null,
          user_relationship: 'available',
          primary_action:    { label: 'View Profile', type: 'navigate_buddy_profile' },
          // 'request_buddy' navigates to /(rent-a-buddy)/request-buddy?buddyId=<profile-id>
          // (not navigate_buddy_booking which expects an existing booking ID)
          secondary_action:  { label: 'Request', type: 'request_buddy' },
          reason_labels:     ['Available in your city'],
          expires_at:        null,
          is_joinable:       true,
          _urgency:          8,
        });
      }
    }
  } catch { /* non-fatal */ }

  // ── 8. Saved events — user's bookmarked upcoming events ──────────────────
  // Shows events the user saved (event_saves) that are not already in the rail
  // via RSVP. Provides discovery context for plans the user wants to attend.
  try {
    const { data: saveRows, error: savesErr } = await sc
      .from("event_saves")
      .select("event_id")
      .eq("user_id", user.id); noteUnread("event_saves", savesErr);

    const savedEventIds = ((saveRows as any[]) ?? []).map((r: any) => r.event_id as string);
    // Skip IDs already in the deduplicated items set
    const alreadyAdded = new Set(items.map((i) => i.id));
    const newSavedIds = savedEventIds.filter((id: string) => !alreadyAdded.has(`event:${id}`));

    if (newSavedIds.length > 0) {
      const { data: savedEvents, error: savedEventsErr } = await readByIds(newSavedIds, (part) => sc
        .from("events")
        .select("id, title, starts_at, ends_at, city, state, visibility, going_count, max_attendees, host_id, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max")
        .in("id", part)
        .in("state", ["open", "started"])
        .or(`ends_at.gt.${now},and(ends_at.is.null,starts_at.gt.${openEndedSince})`)
        .in("visibility", ["public", "friends_only"])); noteUnread("events", savedEventsErr);
      const stillOpen = await eventsStillOpenTo(sc, (savedEvents as any[]) ?? [], user.id); if (!stillOpen) noteUnread("events", new Error("who may open the saved events could not be read")); // a save outlives a friendship and a ban
      for (const ev of stillOpen ?? []) {
        if (ev.host_id === null || blockedSet.has(ev.host_id as string)) continue; // saved is no answer, and without a host an event is offered to nobody new
        if (citySlug && (context === 'currentCity' || context === 'savedCity' || context === 'tripCity')) {
          const evCity = ((ev.city as string | null) ?? '').toLowerCase().replace(/\s+/g, '-');
          if (evCity !== citySlug) continue;
        }
        const sl = computeStatusLabel(ev.starts_at, ev.ends_at);
        if (sl === 'My Plan') continue;
        const maxAtt = ev.max_attendees as number | null;
        const goingCount = (ev.going_count as number | null) ?? 0;
        const atCapacity = maxAtt !== null && goingCount >= maxAtt;
        addItem({
          id:                `event:${ev.id as string}`,
          item_type:         'event',
          item_id:           ev.id as string,
          status_label:      sl,
          title:             ev.title as string,
          subtitle:          (ev.city as string | null) ?? null,
          city:              (ev.city as string | null) ?? null,
          starts_at:         (ev.starts_at as string | null) ?? null,
          ends_at:           (ev.ends_at as string | null) ?? null,
          people_count:      goingCount,
          user_relationship: 'saved',
          primary_action:    { label: 'View', type: 'navigate_event' },
          secondary_action:  { label: 'RSVP Going', type: 'rsvp_event_going' },
          reason_labels:     atCapacity ? ['Saved', 'Full'] : ['Saved'],
          expires_at:        eventCardExpiry(ev),
          is_joinable:       !atCapacity,
          // No _urgency override — let urgency() derive from status_label + user_relationship='saved'
        });
      }
    }
  } catch { /* non-fatal */ }

  // ── 9. Trip join requests — pending requests to join host's trips ─────────
  // Surfaces Action Needed items for trips the user owns with pending requests.
  try {
    const { data: ownedTrips, error: ownedErr } = await sc
      .from("trips")
      .select("id, destination_city, status, end_date, timezone")
      .eq("owner_id", user.id); noteUnread("trips", ownedErr);

    const ownedTripIds = ((ownedTrips as any[]) ?? []).filter(t => !tripHasEnded(t)).map((t: any) => t.id as string);
    if (ownedTripIds.length > 0) {
      const { data: pendingRequests, error: pendingErr } = await readByIds(ownedTripIds, (part) => sc
        .from("trip_join_requests")
        .select("id, trip_id, user_id, created_at")
        .in("trip_id", part)
        .eq("status", "pending")); noteUnread("trip_join_requests", pendingErr);

      // Group by trip_id — one rail item per trip with pending count
      const byTrip = new Map<string, { count: number; dest: string | null; earliest: string }>();
      for (const req of (pendingRequests as any[]) ?? []) {
        if (blockedSet.has(req.user_id as string)) continue;
        const tid = req.trip_id as string;
        const dest = ((ownedTrips as any[]) ?? []).find((t: any) => t.id === tid)?.destination_city as string | null ?? null;
        const existing = byTrip.get(tid);
        const ts = req.created_at as string;
        if (!existing) {
          byTrip.set(tid, { count: 1, dest, earliest: ts });
        } else {
          existing.count += 1;
          if (ts < existing.earliest) existing.earliest = ts;
        }
      }

      for (const [tripId, { count, dest, earliest }] of byTrip) {
        addItem({
          id:                `trip_request:${tripId}`,
          item_type:         'trip_request',
          item_id:           tripId,
          status_label:      'Action Needed',
          title:             dest ? `Join request for ${dest}` : 'Trip join request',
          subtitle:          count === 1 ? '1 request pending' : `${count} requests pending`,
          city:              dest ?? null,
          starts_at:         earliest,
          ends_at:           null,
          people_count:      count,
          user_relationship: 'pending',
          primary_action:    { label: 'Review', type: 'navigate_trip' },
          secondary_action:  null,
          reason_labels:     ['Action Needed'],
          expires_at:        null,
          is_joinable:       false,
          _urgency:          3,
        });
      }
    }
  } catch { /* non-fatal */ }

  // Undated cards follow dated peers at the same urgency. Canonical IDs break
  // ties so different database row orders produce the same serve positions.
  const startOrder = (value: string | null) => {
    const ms = value == null ? NaN : Date.parse(value);
    return Number.isFinite(ms) ? ms : Infinity;
  };
  items.sort((a, b) => {
    const ua = urgency(a);
    const ub = urgency(b);
    if (ua !== ub) return ua - ub;
    const aStart = startOrder(a.starts_at);
    const bStart = startOrder(b.starts_at);
    if (aStart !== bStart) return aStart - bStart;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  // A save refreshes the rail. Read the current viewer's bookmarks once
  // for the disclosed gems only, including Compass picks. An unknown state
  // keeps the idempotent Save action and never reports a successful save.
  const gemCards = items.filter(item => item.secondary_action?.type === 'save_gem');
  if (gemCards.length) {
    try {
      const ids = [...new Set(gemCards.map(item => item.item_id))];
      const { data, error } = await sc.from("hidden_gem_saves")
        .select("gem_id").eq("user_id", user.id).in("gem_id", ids);
      if (!error && Array.isArray(data)) {
        const saved = new Set(data.map(row => row.gem_id));
        for (const item of gemCards) {
          if (saved.has(item.item_id)) item.user_relationship = 'saved';
        }
      }
    } catch { /* a failed read leaves Save available */ }
  }

  // Prepare one ordered batch. A serve is a candidate for a later viewport
  // observation. Never send a private account override or identify excluded cards.
  const receipts = new Map<LivePulseItem, string>();
  const rows = buildLivePulseServeRows(items, user.id, sessionId, now, receipts);
  const responseItems = items.map(item => {
    const { _urgency, _rankItemId, ...card } = item;
    const recommendationId = receipts.get(item);
    return recommendationId ? { ...card, recommendationId } : card;
  });

  // A failed asynchronous insert cannot earn credit. The existing client
  // observer remeasures after a missed acknowledgement.
  void logLivePulseServe(rows, (err) => {
    // Optional chaining: pinoHttp is mounted app-wide in production, but tests
    // mount this router on a bare express app where req.log is undefined.
    req.log?.warn({ err, userId: user.id }, "pulse/live: rank_events serve insert failed (non-fatal)");
  });

  res.json({ items: responseItems, fallbackContext: fallbackContext ?? null, sessionId, ...(unread.size > 0 ? { failedSources: [...unread] } : {}) });
});

export default router;

// ── census-media §42: the owner's location mode on the Pulse feed ────────────
// Appended at the tail so no cited line above moves; function declarations hoist.
/**
 * The served GET /api/pulse page, with each post's place as THIS viewer may be
 * told it.
 *
 * ONE rule, not a new one: lib/postSchemas.postPlaceWithheld, which is
 * mapPublicPost's own decision (the Wall's redactor). The author always sees
 * their own post in full. For anyone else, a post mapPublicPost passes (mode
 * `none`, an absent mode, a RELEASED delayed post) is served exactly as before;
 * a post it redacts (city_only, hidden, trusted_circle_only, neighborhood_only,
 * an unreleased delayed post, a mode it does not know) keeps its city and
 * country, which every one of those modes permits, and loses what is finer:
 *   - locationName        posts.location_name, the venue the author tagged.
 *                         POST /posts stores it whatever the mode, and the
 *                         Pulse card renders it as its location chip.
 *   - venueName           pulse_geo_tags.venue_name, POST /posts' copy of the
 *                         same venue (writePulseGeoTag is handed locationName).
 *   - locationDistrict    a neighbourhood label. The one writer of
 *                         pulse_geo_tags never supplies it, so it is null today;
 *                         withheld for every redacted mode, neighborhood_only
 *                         included: Pulse shows the city there, less, never
 *                         more (census-media §36.4.1).
 *   - canonical_place_id  a place-level id resolves to the venue as precisely as
 *                         its name (resolveMediaPlaceDisclosure withholds it
 *                         below the `place` tier).
 *
 * Applied to the SERVED page, after ranking, not while shaping: the ranker, the
 * creator caps and the intent overlays read the shaped posts, so redacting
 * earlier would change which posts are served and in what order. Here the page
 * is the same posts in the same order, and a withheld post differs only by
 * those four fields set to null. The ranking still reads the place it withholds;
 * census-media §42 records that side channel. The word of the author's settings
 * (lib/postPlaceWord) is applied here too: "neighborhood" alone keeps the district.
 */
export function pulsePostsForViewer<T extends { id?: unknown }>(rows: readonly any[], served: readonly T[], viewerId: string): T[] {
  const limits = new Map<string, VisibilityWord>();
  for (const r of rows) if (r?.author_id !== viewerId && postPlaceWithheld(r)) {
    const word = placeWordOf(r), byMode = postPlaceWithheld({ ...r, [PLACE_WORD]: undefined });
    limits.set(String(r.id), word && !byMode ? word : narrowerWord(word ?? "city_only", "city_only"));
  }
  return served.map((p) => postPlaceForViewer(p, limits.get(String(p.id)), false));
}

// census-discovery §78 H3 (DV-09), integrated by lane W10-I (§91): Pulse ranks on its own `01` §9 objective when the flag is on.
import { surfaceObjectiveOptions } from "../lib/discoveryRankDesigns.js";

// census-media §50.14 (verifier N2). Declared at the tail so no cited line moves.
import { updatedAtForViewer } from "../lib/postLocationDisclosureLifetime.js";

// Pulse post engagement (likeCount / commentCount / likedByMe), read by the
// client's pulsePostToFeedItem. Declared at the tail so no cited line moves.
import { loadPostEngagement, UNKNOWN_POST_ENGAGEMENT, type PostEngagement } from "../lib/postCounters.js";
import { FailedSources } from "../lib/feedReads.js";

/** The three engagement fields one Pulse post carries; an id missing from the map reads as unknown (null), never 0/false. */
function pulseEngagementOf(byPost: ReadonlyMap<string, PostEngagement>, postId: string): { likeCount: number | null; commentCount: number | null; likedByMe: boolean | null } {
  const eng = byPost.get(postId) ?? UNKNOWN_POST_ENGAGEMENT;
  return { likeCount: eng.likeCount, commentCount: eng.commentCount, likedByMe: eng.likedByMe };
}

import { choicesForRecommendations, keepRecommendations, liftLanguages, placeSubmitters, readUntilEnough, recommendedGem, recommendedPost, removesNothing, type CardFeedback } from "../lib/recommendationChoices.js"; const gemFeedback = (gem: any): CardFeedback => ({ category: gem.category ?? null, hashtags: gem.vibe_tags ?? [] });

// Events with no end time. Declared at the tail so no cited line moves.
import { EVENT_CHECKIN_ASSUMED_DURATION_MS } from "./events.js"; import { eventsStillOpenTo } from "../compass/CompassEventAccess.js";

/** When the card leaves the rail: the recorded end, else the assumed one. `ends_at` itself stays null. */
export function eventCardExpiry(ev: { starts_at?: string | null; ends_at?: string | null }): string | null {
  if (ev.ends_at) return ev.ends_at;
  const startMs = ev.starts_at ? Date.parse(ev.starts_at) : NaN;
  return Number.isNaN(startMs) ? null : new Date(startMs + EVENT_CHECKIN_ASSUMED_DURATION_MS).toISOString();
}

// ── Mode `hidden`: town and country too (owner decision 2026-12-26) ───────────
import { postMediaForViewer, postRowForViewer, postTownWithheldFrom } from "../lib/postPlaceDisclosure.js";

/**
 * One feed row as Pulse may use it for this viewer: itself; or, when its author
 * hid the place, a row without one; or none, on a list that was chosen by town.
 * The geo tag is a copy of the town, so it goes too. `no_location` is what the
 * card reads as "show no place", where a missing tag would read as a city.
 */
function pulseRowForViewer(row: any, viewerId: string, listedByTown: boolean): any[] {
  if (!postTownWithheldFrom(row, viewerId)) return [row];
  return listedByTown ? [] : [{ ...postRowForViewer(row, viewerId), pulse_geo_tags: { location_visibility: placeWordOf(row) ?? "no_location", inForce: true } }];
}

import { narrowerWord, PLACE_WORD, placeWordOf, postPlaceForViewer } from "../lib/postPlaceWord.js";
import { readPlaceWords, withPlaceWords } from "../lib/postPlaceWordRead.js"; import type { VisibilityWord } from "../lib/locationPreferenceWords.js";

/**
 * The rows with the word of their author's settings: as a limit on what others
 * wrote, and in the geo tag of every post, also the viewer's own, for the tabs
 * that ask for it and for the card. The viewer's own posts stay whole.
 */
async function withPulseWords(sc: any, rows: any[], viewerId: string): Promise<any[]> {
  const [marked, mine] = await Promise.all([withPlaceWords<any>(sc, rows, viewerId), readPlaceWords(sc, rows.filter((row) => row.author_id === viewerId))]);
  return marked.map((row) => {
    const word = placeWordOf(row) ?? mine.get(String(row.id));
    return word ? { ...row, pulse_geo_tags: { ...[row.pulse_geo_tags].flat()[0], location_visibility: word, inForce: true } } : row;
  });
}

/**
 * The word a card goes by. Without a limit from the settings the composer has
 * decided, and a place that it shows is a tagged venue: an app that keeps to the
 * word would otherwise take it away again for the default that was stored.
 */
function servedWord(row: any, geoTag: any, viewerId: string): string {
  const stored = geoTag?.location_visibility ?? "city_only";
  const shown = !geoTag?.inForce && Boolean(row.location_name ?? geoTag?.venue_name) && (row.author_id === viewerId || !postPlaceWithheld(row));
  return shown && stored !== "no_location" ? "venue_tagged" : stored;
}

import { leaveOut, newestFirst, pageOf, readByIds, readFirstByIds, ROWS_PER_READ } from "../lib/idParts.js";

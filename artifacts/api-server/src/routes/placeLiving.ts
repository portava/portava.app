import { readCanonicalPlaceGroup, readCanonicalPlaceVisibility, readCanonicalPlaceRow } from "../lib/places/placeGovernance.js";
/**
 * placeLiving — Living Destination Page API.
 *
 *   GET  /api/places/:id/living
 *        Returns the full living-page payload (cached, SWR).
 *
 *   GET  /api/places/:id/living/timeline?slice=today|week|month|year|dry_season|rainy_season
 *        Returns the time-sliced post feed for a place.
 *
 * Auth: public, auth optional — authenticated callers may receive personalised
 * fields in future; for now the payload is identical either way.
 *
 * Cache strategy:
 *   • place_living_cache is served when < 1 h old (hot place) or < 24 h old
 *     (sparse place, total posts < 5).
 *   • On miss or stale: all sub-calls are made in parallel; any individual
 *     failure sets that field to null (no 500s).
 *   • A background revalidation job is enqueued on every cache miss.
 */

import { Router } from "express"; import { errorText } from "../lib/logger.js";
import { forgetReleasedScopes, liveReleaseEndedSince, readLiveCrowdLevel, readLiveClaimEnvelopes, liveLabelsServable } from "../lib/liveClaimRead.js";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { optionalUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { toCanonicalPlace } from "../lib/places/placeResolve.js";
import { getWeatherContext } from "../lib/weatherCache.js";
import { getBestOf, enqueueLivingCacheInvalidation } from "../lib/places/placeCollections.js";
import { generateAiSummary } from "../lib/places/placeAiSummary.js";
import { isLivePlacesCapabilityEnabled } from "../lib/featureFlags.js";
import { isEligiblePlaceDayPost } from "../lib/places/placeDays.js";

import { projectLivingDedup } from '../lib/places/placeLivingDedup.js';
import { projectLivingCommunity, readLivingCommunityPosts } from '../lib/places/placeLivingCommunity.js';

const router = Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Cache TTLs ─────────────────────────────────────────────────────────────────
const HOT_CACHE_TTL_MS    = 1  * 60 * 60 * 1_000; //  1 hour
const SPARSE_CACHE_TTL_MS = 24 * 60 * 60 * 1_000; // 24 hours
const SPARSE_POST_THRESHOLD = 5;

// ── Timeline slice schema ──────────────────────────────────────────────────────
const VALID_SLICES = ["today", "week", "month", "year", "dry_season", "rainy_season"] as const;
type TimelineSlice = (typeof VALID_SLICES)[number];

// Tropical dry-season months (November–April = months 11,12,1,2,3,4)
const DRY_SEASON_MONTHS  = new Set([11, 12, 1, 2, 3, 4]);
const RAINY_SEASON_MONTHS = new Set([5, 6, 7, 8, 9, 10]);

// ── Helpers ────────────────────────────────────────────────────────────────────

function isoNow(): string { return new Date().toISOString(); }

function buildDirectionsUrl(lat: number, lng: number, name: string): {
  appleMaps: string;
  googleMaps: string;
  waze: string;
} {
  const label = encodeURIComponent(name);
  return {
    appleMaps:  `https://maps.apple.com/?daddr=${lat},${lng}&q=${label}`,
    googleMaps: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`,
    waze:       `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`,
  };
}

/** Safely call a sub-task; returns null on any error. */
async function safe<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

/**
 * Strip the Live-intel portion of a cached living payload — `crowdLevel`,
 * `liveClaims`, and the timeline's `crowdLevel` — leaving every other field intact.
 *
 * WHY THIS EXISTS. readLiveClaims bakes the Live label into the payload at COMPUTE
 * time, and place_living_cache then serves that payload stale-while-revalidate for
 * up to the 24h sparse TTL. The kill switch and the Live flags are consulted only
 * at compute time, so without re-checking them at serve time a Live label written
 * before the switch was thrown would keep serving for up to ~24h. The caller gates
 * this on liveLabelsServable (the same global gate readLiveClaims uses), so the
 * suppressed values match exactly what an un-gated read would now produce:
 * crowdLevel null, liveClaims []. The cache row itself is NOT rewritten — the
 * background revalidation recomputes a correctly-gated payload — this only cleans
 * what is handed to this one response.
 */
function suppressStaleLiveIntel(payload: any): any {
  if (!payload || typeof payload !== "object") return payload;
  const out: any = { ...payload, crowdLevel: null, liveClaims: [] };
  if (out.timeline && typeof out.timeline === "object") {
    out.timeline = { ...out.timeline, crowdLevel: null };
  }
  return out;
}

/** The stored card without the reports that have ended since: a report lives minutes, a card up to a day. `crowdLevel` is the best crowd report that is left. */
function withoutEndedReports(payload: any, nowMs: number): any {
  const stored: any[] = Array.isArray(payload.liveClaims) ? payload.liveClaims : [];
  const liveClaims = stored.filter((c) => Date.parse(String(c?.validUntil)) > nowMs);
  if (payload.crowdLevel == null && liveClaims.length === stored.length) return payload;
  const crowd = liveClaims.find((c) => c.claimType === "crowd.level"), level = !crowd || crowd.conflictState === "material" ? null : crowd.value?.level ?? crowd.value;
  const crowdLevel = payload.crowdLevel != null && typeof level === "string" ? level : null;
  return { ...payload, crowdLevel, liveClaims, ...(payload.timeline && typeof payload.timeline === "object" ? { timeline: { ...payload.timeline, crowdLevel } } : {}) };
}

// ── Shared place + refs loader ─────────────────────────────────────────────────

async function loadPlaceGroup(
  sc: any,
  placeId: string,
): Promise<{ place: any; survivorId: string; refs: any[] } | null> {
  const result=await readCanonicalPlaceGroup(sc,placeId);
  if(!result.ok) { if(result.reason==='not_found') return null; throw Object.assign(new Error('Canonical place group unavailable'),{status:503}); }
  return {place:result.place,survivorId:result.place.id,refs:result.refs};
}

// ── Assembler ──────────────────────────────────────────────────────────────────

async function assembleLivingPayload(sc: any, placeId: string): Promise<any> {
  // Load place group (required — 404 if missing)
  const group = await loadPlaceGroup(sc, placeId);
  if (!group) return null;

  // Use the survivor/canonical ID for all place-scoped queries so that
  // requests against merged place IDs see the correct post/aggregation data.
  const { survivorId } = group;
  const canonical = toCanonicalPlace(group.place, group.refs);
  const coords = canonical.coordinates;

  // Fire all sub-calls in parallel; any failure → null field
  const [
    weather,
    bestOf,
    bucketRows,
    dedupGroups,
    topContributorRows,
    postSample,
    ratingRows,
  ] = await Promise.all([
    // Weather: use city name (or coords if available)
    safe(() =>
      getWeatherContext(
        canonical.city ?? canonical.name,
        undefined,
        undefined,
      ),
    ),

    // Best-of collections (keyed to survivor)
    safe(() => getBestOf(survivorId, sc)),

    // Coverage buckets (all buckets for this place)
    safe(async () => {
      const { data, error } = await sc
        .from("place_coverage_buckets")
        .select("bucket, post_count")
        .eq("canonical_place_id", survivorId)
        .order("post_count", { ascending: false });
      if (error) return null;
      return (data as any[]) ?? [];
    }),

    // Near-duplicate groups (top 5 by member_count)
    safe(async () => {
      const { data, error } = await sc
        .from("media_dedup_groups")
        .select("id, member_count, sample_media_ids")
        .eq("canonical_place_id", survivorId)
        .order("member_count", { ascending: false })
        .limit(5);
      if (error) return null;
      return (data as any[]) ?? [];
    }),

    // Top contributor (keyed to survivor)
    safe(async () => {
      const { data, error } = await sc
        .from("place_top_contributors")
        .select("user_id, contribution_count")
        .eq("place_id", survivorId)
        .order("contribution_count", { ascending: false })
        .limit(1);
      if (error || !data || (data as any[]).length === 0) return null;
      return (data as any[])[0] ?? null;
    }),

    // Post sample for AI summary + bucket content + today timeline
    // Includes post_buckets so bucket cards can be populated from the post data.
    safe(async () => {
      const { data, error } = await sc
        .from("posts")
        // `status` is projected even though it is also an .eq() predicate:
        // isEligiblePlaceDayPost reads post.status, and PostgREST returns ONLY
        // the projected columns, so omitting it here would leave p.status
        // undefined and the filter below would reject every post — emptying the
        // living page rather than securing it.
        .select("id, content, media_urls, media_type, media_thumbnail_url, author_id, created_at, like_count, save_count, share_count, post_buckets, visibility, status, post_status, publish_at, location_privacy_mode") // census-media §43: the owner's mode, so the listings below can mark a post whose place mapPublicPost withholds
        .eq("canonical_place_id", survivorId)
        .eq("status", "active")
        // The living page is an ANONYMOUS surface (optionalUser, mounted bare)
        // served through the service-role client, which bypasses RLS. Without a
        // visibility predicate it returned private and trip_only captions, and
        // not-yet-published delayed posts, to any caller at all.
        .eq("visibility", "public")
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) return null;
      // Second gate, same predicate the Place Day feed uses — covers
      // post_status and publish_at, which no SQL predicate above enforces.
      return await withPlaceWords<any>(sc, ((data as any[]) ?? []).filter((p: any) => isEligiblePlaceDayPost(p)), null); // built once for everybody: livingPostMark below remembers the author
    }),

    // WorthIt rating: aggregate from post engagement signals (best-effort)
    safe(async () => {
      const { data, error } = await sc
        .from("posts")
        .select("id, author_id, like_count, location_privacy_mode, post_status")
        .eq("canonical_place_id", survivorId)
        .eq("status", "active").eq("post_status", "published")
        // Aggregate only over posts this anonymous surface may actually count.
        // Private and trip_only engagement must not move a public rating.
        .eq("visibility", "public");
      if (error) return null; // and only over posts that show this place: a count tells of the others too
      return (await withPlaceWords<any>(sc, (data as any[]) ?? [], null, { orThrow: true })).filter((p: any) => !postPlaceWithheld(p));
    }),
  ]);

  const allPosts = postSample ?? [];
  const totalPostCount = allPosts.length; // approximate — real count would need COUNT(*)

  // ── sparseMode ────────────────────────────────────────────────────────────────
  const sparseMode = totalPostCount < SPARSE_POST_THRESHOLD;

  // ── hero ──────────────────────────────────────────────────────────────────────
  const heroVideoUrl  = bestOf?.videos?.[0]?.mediaUrl ?? null;
  const heroImageUrl  = bestOf?.photos?.[0]?.mediaUrl ?? canonical.headerImageUrl ?? null;
  const hero = { imageUrl: heroImageUrl, videoUrl: heroVideoUrl };

  // ── rating ────────────────────────────────────────────────────────────────────
  let rating: any = null;
  if (ratingRows && ratingRows.length > 0) {
    const totalVotes = ratingRows.length;
    const totalLikes = ratingRows.reduce((s: number, r: any) => s + (r.like_count ?? 0), 0);
    const avgScore   = totalVotes > 0 ? Math.round((totalLikes / totalVotes) * 10) / 10 : null;
    rating = { score: avgScore, voteCount: totalVotes, rawLikes: totalLikes };
  }

  // ── bestTime + crowdLevel ─────────────────────────────────────────────────────
  // These were two dead reads: `places` has no best_time or crowd_level column
  // (both live on hidden_gems), and the `as any` casts hid the type error, so
  // each always evaluated to null while looking like a real read. crowdLevel now
  // comes from the live-claim projection; with the flag off or no claim present
  // it returns exactly the null it always did.
  // Read live state under the RESOLVED survivor id, like every other read in this
  // function (and the /timeline endpoint) — the projection writes snapshots for the
  // canonical subject, so a request against a merged place id must resolve first or
  // it silently shows no live label while /timeline shows one.
  forgetReleasedScopes(); const crowdLevel = await readLiveCrowdLevel(sc, survivorId); // this payload is stored for up to a day
  // Forward-compatible richer read: the full set of live claims as decision-
  // exposure envelopes (value + band + source class + observed/valid-until +
  // live state + provenance id), deterministically ordered best/current first.
  // Additive and backward-compatible — `crowdLevel` above is unchanged, and this
  // is [] whenever the flag is off or nothing qualifies. The place card prefers
  // this array and falls back to the bare `crowdLevel` when it is empty.
  const liveClaims = await readLiveClaimEnvelopes(sc, survivorId);
  // bestTime has no claim type in the IG-01 registry, so it stays honestly null
  // rather than reading a column that does not exist.
  const bestTime: string | null = null;

  // ── directionsUrl ─────────────────────────────────────────────────────────────
  const directionsUrl = coords
    ? buildDirectionsUrl(coords.lat, coords.lng, canonical.name)
    : null;

  // ── officialInfo ──────────────────────────────────────────────────────────────
  const officialInfo = {
    hours:        canonical.openingHours,
    isOpenNow:    canonical.isOpenNow,
    address:      canonical.formattedAddress ?? canonical.address,
    phone:        canonical.phone,
    website:      canonical.website,
    priceLevel:   canonical.priceLevel,
    rating:       canonical.rating,
    reviewCount:  canonical.reviewCount,
    bookingUrl:   canonical.bookingUrl,
    attribution:  canonical.attribution,
  };

  // ── AI summary ────────────────────────────────────────────────────────────────
  const aiSummaryPosts = allPosts.filter((p: any) => !postPlaceWithheld(p)).slice(0, 10).map((p: any) => ({ // census-media §43: the place's shared summary is never written from a caption whose author withheld this place
    id:      p.id as string,
    caption: p.content as string | null,
  }));
  const aiSummary = await safe(() =>
    generateAiSummary(
      survivorId,
      canonical.name,
      aiSummaryPosts,
      { address: canonical.formattedAddress, description: canonical.description, category: canonical.category },
      sc,
    ),
  );

  // ── buckets ───────────────────────────────────────────────────────────────────
  const bucketMap = new Map<string, number>(
    (bucketRows ?? []).map((r: any) => [r.bucket as string, r.post_count as number]),
  );

  // Build bucket content: top-10 posts per bucket that match the bucket type
  const buckets = Array.from(bucketMap.entries())
    .filter(([, count]) => count >= 1)
    .map(([bucket, postCount]) => {
      // Sample posts that match this bucket (by post_buckets array field)
      const bucketPosts = allPosts
        .filter((p: any) => Array.isArray(p.post_buckets) && p.post_buckets.includes(bucket))
        .slice(0, 10)
        .map((p: any) => ({
          id:           p.id, ...livingPostMark(p), // census-media §43: marked in the cached payload; livingPayloadForViewer drops the entry for a non-owner
          mediaUrl:     Array.isArray(p.media_urls) ? p.media_urls[0] ?? null : null,
          thumbnailUrl: p.media_thumbnail_url ?? null,
          caption:      p.content ?? null,
        }));

      return {
        bucket,
        posts:     bucketPosts,
        postCount,
        isThin:    postCount < 5,
      };
    });

  // ── thinBuckets ───────────────────────────────────────────────────────────────
  const thinBuckets = Array.from(bucketMap.entries())
    .filter(([, count]) => count === 0)
    .map(([bucket]) => bucket);

  // ── timeline (today default) ──────────────────────────────────────────────────
  const now = new Date();
  const cutoff24h = new Date(now.getTime() - 24 * 60 * 60 * 1_000).toISOString();
  const timelinePosts = allPosts
    .filter((p: any) => (p.created_at as string) >= cutoff24h)
    .slice(0, 50)
    .map((p: any) => ({
      id:           p.id, ...livingPostMark(p), // census-media §43: as the bucket entries above
      mediaUrl:     Array.isArray(p.media_urls) ? p.media_urls[0] ?? null : null,
      thumbnailUrl: p.media_thumbnail_url ?? null,
      caption:      p.content ?? null,
      authorId:     p.author_id ?? null,
      createdAt:    p.created_at ?? null,
      like_count:   typeof p.like_count === 'number' ? p.like_count : 0,
    }));

  const timeline = {
    slice:       "today" as TimelineSlice,
    posts:       timelinePosts,
    crowdLevel,
    weatherBrief: weather?.briefSummary ?? null,
  };

  // ── bestOf ────────────────────────────────────────────────────────────────────
  const bestOfOut = bestOf
    ? {
        videos:      bestOf.videos.slice(0, 25),
        photos:      bestOf.photos.slice(0, 25),
        viewpoints:  bestOf.viewpoints.slice(0, 5),
        foodNearby:  bestOf.foodNearby.slice(0, 10),
        experiences: bestOf.experiences.slice(0, 10),
      }
    : null;

  // ── dedupGroups ───────────────────────────────────────────────────────────────
  const dedupGroupsOut = (dedupGroups ?? []).map((g: any) => ({
    groupId:    g.id,
    memberCount: g.member_count ?? 0,
    sampleUrls: [], // resolved from current post_media at response time, never IDs as URLs
  }));

  // ── topContributor ────────────────────────────────────────────────────────────
  let topContributor: any = null;
  if (topContributorRows) {
    // Fetch display info for the top contributor
    // safe(), not `.catch()` on the builder. A PostgREST query builder is a
    // thenable — it implements `then` to satisfy PromiseLike — and does not
    // necessarily expose `.catch`. Because `sc` is typed `any` here, TypeScript
    // never checked that call, so a missing `.catch` surfaces only at runtime,
    // as a TypeError thrown on the one path that reaches it: a living-page
    // cache miss for a place that HAS a top contributor. Every one of the seven
    // sibling sub-calls in this file already uses safe() (lines 132-200); this
    // was the only one that hand-rolled its own error handling.
    const profile = await safe(async () => {
      const { data } = await sc
        .from("profiles")
        .select("id, display_name, avatar_url, username")
        .eq("id", (topContributorRows as any).user_id)
        .maybeSingle();
      return data;
    });
    topContributor = {
      userId:            (topContributorRows as any).user_id,
      displayName:       (profile as any)?.display_name ?? (profile as any)?.username ?? null, handle: (profile as any)?.username ?? null, // which of the two is served: projectLivingCommunity, for each answer
      avatarUrl:         (profile as any)?.avatar_url ?? null,
      contributionCount: (topContributorRows as any).contribution_count ?? 0,
    };
  }

  return {
    placeId: survivorId,
    _officialHeroImageUrl: canonical.headerImageUrl ?? null,
    governanceVersion:group.place.governance_version,
    sparseMode,
    hero,
    rating,
    bestTime,
    crowdLevel,
    liveClaims,
    weather:      weather ? { forecasts: weather.forecasts, briefSummary: weather.briefSummary } : null,
    directionsUrl,
    officialInfo,
    aiSummary,
    buckets,
    timeline,
    bestOf:       bestOfOut,
    dedupGroups:  dedupGroupsOut,
    topContributor,
    thinBuckets,
    generatedAt:  isoNow(), [LIVING_MODE_AWARE_KEY]: true, // census-media §43: a cached payload without this key predates the marks, so it is rebuilt rather than served
  };
}

// ── GET /api/places/:id/living ─────────────────────────────────────────────────
router.get("/places/:id/living", asyncHandler(async (req, res) => {
  // Auth optional — auth not required for living page reads
  const livingViewer = await optionalUser(req); // census-media §43: the viewer, for the owner bypass on the listings

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!(await isLivePlacesCapabilityEnabled(sc, "live_places_enabled"))) {
    req.log?.info?.({ capability: "live_places_enabled" }, "live-places capability denied");
    sendError(res, "feature_disabled", "Live Places is unavailable");
    return;
  }

  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid place id"); return; }

  const currentPlace=await readCanonicalPlaceRow(sc,id);
  if(!currentPlace.ok){sendError(res,currentPlace.reason==='not_found'?'not_found':'degraded_unavailable','Place unavailable');return;}
  res.setHeader('Cache-Control','no-store');
  // 1. Check cache.
  // Genuinely best-effort — a cache miss is always a legal answer, and the
  // recompute + upsert below is idempotent on place_id, so proceeding is safe.
  // But supabase-js RESOLVES on a DB error, so an unreadable
  // place_living_cache was indistinguishable from a real miss: every request
  // for every place silently fell through to a full assembleLivingPayload
  // rebuild with no signal anywhere that the cache had stopped working. Log it
  // so the stampede has a visible cause.
  const { data: cached, error: cachedErr } = await sc
    .from("place_living_cache")
    .select("payload, cached_at, sparse")
    .eq("place_id", id)
    .maybeSingle();

  if (cachedErr) {
    req.log?.warn({ err: cachedErr, place_id: id }, "placeLiving: cache read failed — serving as a cache miss and rebuilding");
  }

  const nowMs = Date.now();

  if (cached && Number.isSafeInteger(currentPlace.place.governance_version) && (cached as any).payload?.governanceVersion === currentPlace.place.governance_version && livingPayloadModeAware((cached as any).payload)) { // census-media §43: a payload cached before the marks existed cannot say which entries to withhold, so it is treated as a miss and rebuilt
    const ageMs = nowMs - new Date((cached as any).cached_at).getTime();
    const isSparse = (cached as any).sparse as boolean;
    const ttl = isSparse ? SPARSE_CACHE_TTL_MS : HOT_CACHE_TTL_MS;

    // The Live label (crowdLevel / liveClaims / timeline.crowdLevel) was baked into
    // this cached payload at compute time and is served below for up to the 24h
    // sparse TTL. The kill switch and Live flags are only consulted at compute
    // time, so re-check the shared serve-time gate here and strip the stale Live
    // portion the moment Live is no longer servable — a thrown kill switch must not
    // keep serving a Live label for hours. Everything else in the cache is served
    // untouched.
    const payload = (await liveLabelsServable(sc)) && !(await releaseEndedAfter(sc, cached)) // nor may a scope that was withdrawn after the card was built
      ? withoutEndedReports((cached as any).payload, nowMs) // nor a report that has ended
      : suppressStaleLiveIntel((cached as any).payload);

    if (ageMs < ttl) {
      res.setHeader("X-Cache", "HIT");
      res.json(await projectLivingDedup(sc, await projectLivingCommunity(sc, livingPayloadForViewer(payload, livingViewer?.user.id), livingViewer?.user.id), livingViewer?.user.id));
      return;
    }
    // Stale — serve stale immediately, enqueue background revalidation
    res.setHeader("X-Cache", "STALE");
    res.json(await projectLivingDedup(sc, await projectLivingCommunity(sc, livingPayloadForViewer(payload, livingViewer?.user.id), livingViewer?.user.id), livingViewer?.user.id));
    // Best-effort background revalidation (don't await)
    void (async () => {
      try {
        const revalMs = Date.now(); // before the build: a withdrawal during it counts as later than the card
        const payload = await assembleLivingPayload(sc, id);
        if (!payload) return;
        await sc.from("place_living_cache").upsert(
          {
            place_id:  id,
            payload,
            cached_at: new Date(revalMs).toISOString(),
            sparse:    payload.sparseMode,
          },
          { onConflict: "place_id" },
        );
        await enqueueLivingCacheInvalidation(id, sc);
      } catch (err) {
        req.log?.warn({ err, place_id: id }, "placeLiving: background revalidation failed");
      }
    })();
    return;
  }

  // 2. Cache miss: build fresh payload
  const payload = await assembleLivingPayload(sc, id);
  if (!payload) { sendError(res, "not_found", "Place not found"); return; }

  // Write to cache (best-effort)
  void sc
    .from("place_living_cache")
    .upsert(
      {
        place_id:  id,
        payload,
        cached_at: new Date(nowMs).toISOString(),
        sparse:    payload.sparseMode,
      },
      { onConflict: "place_id" },
    )
    .then(({ error }: any) => {
      if (error) console.warn("placeLiving: cache write failed:", errorText(error));
    });

  // Enqueue for precompute worker (best-effort)
  void enqueueLivingCacheInvalidation(id, sc);

  res.setHeader("X-Cache", "MISS");
  res.json(await projectLivingDedup(sc, await projectLivingCommunity(sc, livingPayloadForViewer(payload, livingViewer?.user.id), livingViewer?.user.id), livingViewer?.user.id));
}));

// ── GET /api/places/:id/living/timeline ───────────────────────────────────────
router.get("/places/:id/living/timeline", asyncHandler(async (req, res) => {
  const timelineViewer = await optionalUser(req); // census-media §43: the viewer, for the owner bypass below

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!(await isLivePlacesCapabilityEnabled(sc, "live_places_enabled"))) {
    req.log?.info?.({ capability: "live_places_enabled" }, "live-places capability denied");
    sendError(res, "feature_disabled", "Live Places is unavailable");
    return;
  }

  const { id } = req.params;
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid place id"); return; }

  const sliceRaw = (req.query.slice as string | undefined) ?? "today";
  if (!VALID_SLICES.includes(sliceRaw as TimelineSlice)) {
    sendError(res, "invalid_payload", `slice must be one of: ${VALID_SLICES.join(", ")}`);
    return;
  }
  const slice = sliceRaw as TimelineSlice;

  // Resolve merged place IDs to the survivor/canonical ID — same logic as the
  // living assembler — so timeline slices are consistent with the main payload.
  const group = await loadPlaceGroup(sc, id);
  if (!group) { sendError(res, "not_found", "Place not found"); return; }
  const { survivorId } = group;

  const now = new Date();
  let query = sc
    .from("posts")
    // `status` projected deliberately — isEligiblePlaceDayPost reads it, and
    // PostgREST returns only projected columns, so omitting it would make the
    // filter below reject every row and empty the timeline.
    .select("id, content, media_urls, media_type, media_thumbnail_url, author_id, created_at, like_count, post_buckets, visibility, status, post_status, publish_at, location_privacy_mode, published_at") // census-media MD79: published_at gives this per-request timeline the released place window (the cached living payload above deliberately does not read it); census-media §43: the owner's mode, read below
    .eq("canonical_place_id", survivorId)
    .eq("status", "active")
    // Anonymous surface: public content only. See the assembler query above.
    .eq("visibility", "public")
    .order("created_at", { ascending: false });

  if (slice === "today") {
    const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1_000).toISOString();
    query = query.gte("created_at", cutoff).limit(50);
  } else if (slice === "week") {
    const cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1_000).toISOString();
    query = query.gte("created_at", cutoff).limit(50);
  } else if (slice === "month") {
    const d = new Date(now);
    d.setMonth(d.getMonth() - 1);
    query = query.gte("created_at", d.toISOString()).limit(50);
  } else if (slice === "year") {
    const d = new Date(now);
    d.setFullYear(d.getFullYear() - 1);
    query = query.gte("created_at", d.toISOString()).limit(50);
  } else if (slice === "dry_season" || slice === "rainy_season") {
    // Filter by EXTRACT(MONTH) — Supabase doesn't support SQL functions in the
    // JS client query builder, so we fetch all and filter in-memory.
    query = query.limit(500);
  }

  const { data, error } = await query;
  if (error) { sendError(res, "db_error", error.message); return; }

  // Second gate, deliberately redundant with the SQL predicates above: it also
  // covers post_status and publish_at, so a delayed post whose geofence has not
  // cleared cannot surface on an anonymous page just because it is public.
  let posts: any[] = ((data as any[]) ?? []).filter((p: any) => isEligiblePlaceDayPost(p));

  // Season filtering (in-memory)
  if (slice === "dry_season" || slice === "rainy_season") {
    const months = slice === "dry_season" ? DRY_SEASON_MONTHS : RAINY_SEASON_MONTHS;
    posts = posts
      .filter((p: any) => {
        const m = new Date(p.created_at as string).getMonth() + 1; // 1-based
        return months.has(m);
      })
      .slice(0, 50);
  }

  const formattedPosts = (await withPlaceWords<any>(sc, posts, timelineViewer?.user.id)).filter((p: any) => !postPlaceWithheldFrom(p, timelineViewer?.user.id)).map((p: any) => ({ // census-media §43: after every slice and cut, a post whose owner withheld this place is not listed at it, except to its author
    id:           p.id,
    mediaUrl:     Array.isArray(p.media_urls) ? p.media_urls[0] ?? null : null,
    thumbnailUrl: p.media_thumbnail_url ?? null,
    caption:      p.content ?? null,
    authorId:     p.author_id ?? null,
    createdAt:    p.created_at ?? null,
    mediaType:    p.media_type ?? null,
    buckets:      p.post_buckets ?? [],
    like_count:   typeof p.like_count === 'number' ? p.like_count : 0,
  }));

  // Inject current crowdLevel + weather brief in response.
  // Was a hardcoded null waiting on a worker that never existed; now reads the
  // same projection as the other surface, so there is one source, not two.
  const crowdLevel = await readLiveCrowdLevel(sc, (group.place as any)?.id ?? null);
  const weatherBrief = await safe(async () => {
    const wx = await getWeatherContext(
      (group.place as any).city ?? (group.place as any).name,
    );
    return wx?.briefSummary ?? null;
  });

  let currentPosts: Map<string, any>;
  try { currentPosts = await readLivingCommunityPosts(sc, formattedPosts.map(p => p.id), survivorId, timelineViewer?.user.id); }
  catch { sendError(res, 'degraded_unavailable', 'Community posts are temporarily unavailable. Please try again.'); return; }
  const freshPosts = formattedPosts.flatMap(p => { const row = currentPosts.get(p.id); if (!row) return []; const { _updatedAt, ...clean } = row; return [clean]; });
  res.json({
    placeId:     survivorId,
    slice,
    posts:       freshPosts,
    total:       freshPosts.length,
    crowdLevel,
    weatherBrief,
  });
}));

export default router;

// ── census-media §43: a post's location mode, on the living page ─────────────
// Appended at the tail so no cited line above moves; ESM hoists imports and
// function declarations, and the constants are read only at request time.
import { postPlaceWithheld } from "../lib/postSchemas.js";
import { postPlaceWithheldFrom } from "../lib/postPlaceDisclosure.js"; import { withPlaceWords } from "../lib/postPlaceWordRead.js";

/**
 * The living payload is assembled ONCE per place and cached in
 * place_living_cache for every caller, anonymous ones included, so it cannot
 * be shaped for one viewer when it is built. Instead each timeline and bucket
 * entry for a post whose place mapPublicPost withholds carries its author's id
 * under this key in the CACHED payload, and livingPayloadForViewer — at every
 * `res.json` — drops the entry for anyone but that author and deletes the key
 * from every entry it keeps. The key never reaches a response.
 */
const LIVING_WITHHELD_KEY = "_placeWithheldAuthorId";
/** Set on every payload built with the marks. One without it is rebuilt, not served. */
const LIVING_MODE_AWARE_KEY = "_placeModeAware";

/** The mark for one listing entry: `{}` unless the rule withholds the post's place. */
function livingPostMark(p: any): Record<string, string> {
  return postPlaceWithheld(p) ? { [LIVING_WITHHELD_KEY]: p?.author_id == null ? "" : String(p.author_id) } : {};
}

/** Was this cached payload built with the marks? */
function livingPayloadModeAware(payload: any): boolean {
  return payload != null && typeof payload === "object" && payload[LIVING_MODE_AWARE_KEY] === true;
}

/**
 * The living payload as one viewer may receive it: every marked entry the
 * viewer did not author is dropped from `timeline.posts` and each bucket's
 * `posts`, and the two internal keys are removed. Nothing else is touched, and
 * nothing is added: the lists are the built lists minus entries.
 */
export function livingPayloadForViewer(payload: any, viewerId: string | null | undefined): any {
  if (payload == null || typeof payload !== "object") return payload;
  const ownerOf = (e: any): boolean =>
    typeof viewerId === "string" && viewerId.length > 0 && e[LIVING_WITHHELD_KEY] === viewerId;
  const listFor = (list: any[]): any[] =>
    list
      .filter((e) => !(e && typeof e === "object" && LIVING_WITHHELD_KEY in e) || ownerOf(e))
      .map((e) => {
        if (!(e && typeof e === "object" && LIVING_WITHHELD_KEY in e)) return e;
        const { [LIVING_WITHHELD_KEY]: _author, ...rest } = e;
        return rest;
      });
  const { [LIVING_MODE_AWARE_KEY]: _aware, ...out } = payload;
  if (out.timeline && typeof out.timeline === "object" && Array.isArray(out.timeline.posts)) {
    out.timeline = { ...out.timeline, posts: listFor(out.timeline.posts) };
  }
  if (Array.isArray(out.buckets)) {
    out.buckets = out.buckets.map((b: any) =>
      b && typeof b === "object" && Array.isArray(b.posts) ? { ...b, posts: listFor(b.posts) } : b,
    );
  }
  return out;
}

/** Whether a live scope that this stored card may rest on was withdrawn, or lapsed, after the card was built or while it was. */
function releaseEndedAfter(sc: any, cached: any): Promise<boolean> {
  const claims: any[] = Array.isArray(cached.payload.liveClaims) ? cached.payload.liveClaims : [];
  const types = new Set([...(cached.payload.crowdLevel == null ? [] : ["crowd.level"]), ...claims.map((c) => String(c?.claimType))]);
  return types.size === 0 ? Promise.resolve(false) : liveReleaseEndedSince(sc, [...types], Date.parse(cached.cached_at));
}

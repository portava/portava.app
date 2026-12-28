/**
 * Reviews router — cross-domain post-attendance reviews
 *
 * POST   /api/reviews                      — create review (eligibility enforced)
 * GET    /api/trips/:id/reviews            — list reviews for a trip
 * GET    /api/users/:id/reviews            — aggregate + recent reviews where user hosted
 * DELETE /api/reviews/:id                  — admin remove or author retract
 * POST   /api/reviews/:id/report           — report a review (routes to reports system)
 *
 * NOTE: Event reviews use a dedicated flow in events.ts (event_reviews table):
 *   POST /api/events/:id/reviews  — write
 *   GET  /api/events/:id/reviews  — read
 *   DELETE /api/events/:id/reviews — delete (own)
 * This router covers trips and places. A Buddy booking is reviewed on the booking: see BUDDY_REVIEW_ELSEWHERE.
 */

import { Router, type Response } from "express";
import { isCanonicalPlaceAdmissionError, readPlaceInteraction, readPlaceInteractionVisibility } from "../lib/discoveryPlaceGovernance.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { z } from "zod";
import { requireUser, optionalUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isUuid } from "../lib/followDecisions.js";
import { recordTrustEvent } from "../services/trust/TrustEventService.js";
import { nameVisibilitySet } from "../lib/publicIdentity.js"; import { fetchBlockedSet } from "../lib/blocks.js"; import { mayOpenGem } from "../services/hiddenGems/HiddenGemPrivacyGuard.js"; import { gemIdAsStored } from "../services/hiddenGems/gemDoor.js";
import { invalidateDiscoveryCacheForOsmId } from "../lib/discoveryPersistentCache.js"; import { storedMediaRef } from "../lib/storedMediaRef.js"; import { namesAnotherPersonsFile, OTHER_PERSONS_FILE_REFUSAL } from "../lib/mediaPathOwnership.js"; import { ownReviewPhotos, reviewPhotoAddresses } from "../lib/reviewPhotos.js";
import { evictOsmPlaceFromL1Cache } from "./discovery.js";

import { isAdmin, requireAdmin } from "../lib/requireAdmin.js"; import { refusedOwnGeneralReview } from "../lib/adminOwnCases.js";
import { checkRateLimit } from "../lib/rateLimit.js"; import { tripStatusAtRead } from "../domain/trips/invariants/tripStatus.js"; import { isPendingTripInvite } from "../domain/trips/invariants/tripMembership.js"; import { canViewTrip } from "../domain/trips/policies/tripPolicy.js"; import { openTrips } from "../domain/trips/policies/tripView.js"; import { eventsStillOpenTo } from "../compass/CompassEventAccess.js"; import { passportAudience } from "../services/passport/PassportAudience.js";

const router = Router();

// ── Discovery cache invalidation helper ───────────────────────────────────────
//
// When a vote or place review is written/removed, the discovery feed tile for
// the affected OSM place will show a stale worthItCount / avgRating until the
// 2-hour L2 TTL expires.  Look up the osm_id for a discovery_places UUID and
// fire-and-forget invalidateDiscoveryCacheForOsmId so the next feed request
// re-enriches from the live DB.  Only OSM places (source="osm") have an
// osm_id; canonical / community places are not cached in discovery_cache.
//
async function maybeInvalidateDiscoveryVoteCacheForPlace(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  placeId: string,
): Promise<void> {
  try {
    const { data } = await sc
      .from("discovery_places")
      .select("osm_id")
      .eq("id", placeId)
      .eq("source", "osm")
      .maybeSingle();
    const osmId = (data as any)?.osm_id as string | null | undefined;
    if (osmId) {
      // Evict the L1 in-memory cache so the next feed request re-enriches
      // vote/review counts from the live DB immediately — not after the 2-hour TTL.
      evictOsmPlaceFromL1Cache(osmId);
      // Evict the L2 Postgres discovery_cache so requests on other processes
      // (or after a server restart) also skip stale entries.
      void invalidateDiscoveryCacheForOsmId(osmId);
    }
  } catch {
    // Fire-and-forget: cache invalidation failures must never break the caller.
  }
}

/**
 * Checks whether the caller is eligible to review the given entity:
 *  - entity_type=trip:              active completed trip member (trip_members)
 *  - entity_type=rent_buddy_booking: nobody, it is reviewed on the booking
 *  - entity_type=place:             any authenticated user (open rating)
 *
 * Note: event eligibility is handled by POST /api/events/:id/reviews in events.ts.
 */
async function requireVisiblePlace(sc: any, id: string, viewerId: string | null, res: Response, nothing?: object): Promise<boolean> { // nothing: what a read answers for an id nobody knows
  const visible = await readPlaceInteraction(sc, id, viewerId);
  if (visible === true) return true; if (visible === "closed_gem" && nothing) { res.json(nothing); return false; }
  sendError(res, visible === null ? 'degraded_unavailable' : 'not_found', visible === null ? 'Place availability could not be checked' : 'Place not found');
  return false;
}

async function checkEligibility(
  sc: any,
  userId: string,
  entityType: string,
  entityId: string,
): Promise<boolean | null> { // null: it could not be read
  switch (entityType) {
    case "place": {
      // Any authenticated user may rate a seeded/community place.
      // Check discovery_places first; fall back to canonical places table
      // (used by /place/[id] screens) then hidden_gems (gem detail pages
      // pass entityType="place" to reuse the same reviews table).
      const { data: discoveryRow } = await sc
        .from("discovery_places")
        .select("id")
        .eq("id", entityId)
        .eq("status", "active")
        .maybeSingle();
      if (discoveryRow) return true;

      const { data: canonicalRow } = await sc
        .from("places")
        .select("id")
        .eq("id", entityId)
        .maybeSingle();
      if (canonicalRow) return true;

      const { data: gemRow, error: gemErr } = await sc
        .from("hidden_gems")
        .select("id, submitted_by, visibility, moderation_status, status")
        .eq("id", entityId)
        .maybeSingle(); if (gemErr) return null; // blocks: requireVisiblePlace has asked them
      return mayOpenGem(gemRow as any, userId);
    }
    case "trip": {
      const { data: membership, error: memberErr } = await sc
        .from("trip_members")
        .select("user_id, role, status")
        .eq("trip_id", entityId).eq("status", "accepted")
        .eq("user_id", userId)
        .maybeSingle();
      if (!memberErr && (!membership || isPendingTripInvite(membership as any))) return false;
      const { data: tripRow, error: tripErr } = await sc
        .from("trips")
        .select("status, end_date, timezone")
        .eq("id", entityId)
        .maybeSingle();
      if (memberErr || tripErr || !tripRow) return null; // not "you were not there"
      return tripStatusAtRead(tripRow as any) === "completed"; // over, as the app is told: stored 'completed', or past the last day in the trip's zone; never cancelled or archived
    }
    default:
      return false;
  }
}

// ── GET /api/reviews/my-review ────────────────────────────────────────────────
// Returns whether the current user has already reviewed a given entity,
// plus the full review payload so the composer can pre-fill for editing.
// Query params: entityType (trip|rent_buddy_booking), entityId (uuid)

router.get("/reviews/my-review", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const { entityType, entityId } = req.query as Record<string, string>;
  if (!entityType || !entityId || !isUuid(entityId)) {
    sendError(res, "invalid_payload", "entityType and entityId (uuid) are required");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  if (entityType === 'place' && !await requireVisiblePlace(sc, entityId, auth.user.id, res, { exists: false, reviewId: null })) return;

  const { data, error } = await sc
    .from("reviews")
    .select("id, rating, body, tags, visibility, photos")
    .eq("entity_type", entityType)
    .eq("entity_id", entityId)
    .eq("reviewer_id", auth.user.id)
    .not("state", "in", '("removed","hidden")')
    .maybeSingle();

  if (error) {
    req.log.error({ err: error }, "get my-review");
    sendError(res, "db_error", error.message);
    return;
  }

  if (!data) {
    res.json({ exists: false, reviewId: null });
    return;
  }

  res.json({
    exists:    true,
    reviewId:  (data as any).id,
    rating:    (data as any).rating,
    body:      (data as any).body ?? null,
    tags:      (data as any).tags ?? [], photos: ownReviewPhotos((data as any).photos, auth.user.id), // as stored, so that an edit can send back what stays
    anonymous: (data as any).visibility === "anonymous",
  });
}));

// ── POST /api/reviews ─────────────────────────────────────────────────────────

/**
 * A Buddy booking is reviewed with POST /rent-a-buddy/bookings/:bookingId/review. There the service must have taken place
 * and been verified, a moderator decides, and stars, trust, stamp and notice wait for the release of the review.
 *
 * A review stored here had none of that. It asked only for the status "completed", was published at once and credited its
 * writer, also while Rent a Buddy was switched off. So none is made here any more, whoever asks.
 *
 * Those that exist stay as they are: they can be read, changed by their writer, reported, moderated and removed.
 */
const BUDDY_REVIEW_ELSEWHERE = "A Buddy booking is reviewed on its own page. Open the booking to leave your review.";
const CreateReviewSchema = z.object({
  entityType:  z.enum(["trip", "rent_buddy_booking", "place"]),
  entityId:    z.string().uuid(),
  rating:      z.number().int().min(1).max(5),
  body:        z.string().max(2000).optional(),
  tags:        z.array(z.string().max(64)).max(10).optional().default([]),
  anonymous:   z.boolean().optional().default(false),
  photos:      z.array(storedMediaRef).max(3).optional().default([]), // what POST /media/upload answers is a bare post-media/<path>: z.url() refused it, and the whole review with it
});

router.post("/reviews", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const parsed = CreateReviewSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues.map((i) => i.message).join("; "));
    return;
  }

  const { entityType, entityId, rating, body, tags, anonymous, photos } = parsed.data; if (entityType === "rent_buddy_booking") { sendError(res, "review_on_booking", BUDDY_REVIEW_ELSEWHERE); return; } if (photos.some((photo) => namesAnotherPersonsFile(photo, auth.user.id))) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  if (entityType === 'place' && !await requireVisiblePlace(sc, entityId, auth.user.id, res)) return;

  const eligible = await checkEligibility(sc, auth.user.id, entityType, entityId);
  if (eligible === null) { sendError(res, "degraded_unavailable", "We could not check this right now. Please try again."); return; } if (!eligible) {
    sendError(res, "review_not_eligible", "You must have confirmed attendance to leave a review");
    return;
  }

  const { data: review, error } = await sc
    .from("reviews")
    .insert({
      reviewer_id:  auth.user.id,
      entity_type:  entityType,
      entity_id:    entityId,
      rating,
      body:         body ?? null,
      tags:         tags ?? [],
      photos:       photos ?? [],
      visibility:   anonymous ? "anonymous" : "public",
      state:        "published",
      updated_at:   new Date().toISOString(),
    })
    .select("id, rating, body, tags, photos, visibility, state, created_at")
    .single();

  if (error) {
    if (isCanonicalPlaceAdmissionError(error)) {
      sendError(res, 'not_found', 'Place not found');
    } else if (error.code === "23505") {
      sendError(res, "duplicate_review", "You have already reviewed this");
    } else {
      req.log.error({ err: error }, "create review");
      sendError(res, "db_error", error.message);
    }
    return;
  }

  // Controlled trust signal: small positive delta for verified-attendance review submission
  await recordTrustEvent(sc, {
    userId:     auth.user.id,
    eventType:  "review_submitted",
    category:   "community_value",
    delta:      2,
    severity:   "minor",
    sourceType: "review",
    sourceId:   (review as any).id,
  }).catch(() => {});

  // Invalidate discovery cache so the new review's avgRating is visible immediately.
  if (entityType === "place") {
    void maybeInvalidateDiscoveryVoteCacheForPlace(sc, entityId);
  }

  res.status(201).json({
    id:         (review as any).id,
    rating:     (review as any).rating,
    body:       (review as any).body ?? null,
    tags:       (review as any).tags,
    photos:     (review as any).photos ?? [],
    anonymous,
    createdAt:  (review as any).created_at,
  });
}));

// ── GET /api/trips/:id/reviews ────────────────────────────────────────────────

router.get("/trips/:id/reviews", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  if (!(await canViewTrip(sc, { userId: auth.user.id }, id)).allowed) { sendError(res, "not_found", "Trip not found"); return; } // reviews hang on the trip's page: closed there, closed here
  const page  = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;

  const { data: reviews, error } = await sc
    .from("reviews")
    .select("id, rating, body, tags, photos, visibility, created_at, reviewer_id") // census-trust wave 5: no `profiles!reviewer_id(...)` embed — reviews.reviewer_id keys auth.users, not profiles (PGRST200); see readReviewerProfiles
    .eq("entity_type", "trip")
    .eq("entity_id", id)
    .eq("state", "published")
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { req.log.error({ err: error }, "get trip reviews"); sendError(res, "db_error", error.message); return; }

  const rows = await dropBlockedReviewers(sc, auth.user.id, (reviews as any[]) ?? []); if (!rows) { sendError(res, "degraded_unavailable", "Your block list could not be read"); return; } // TM-social (TRUST-F13): no review by someone in a block relation with the viewer
  const reviewers = await readReviewerProfiles(sc, rows); if (!reviewers) { req.log.error("get trip reviews: reviewer profiles unreadable"); sendError(res, "degraded_unavailable", REVIEWER_PROFILES_UNREADABLE); return; } const shown = withReviewerProfiles(rows, reviewers); // census-trust wave 5: step two, one batched profiles read
  // Aggregate across all reviews for this trip (not just the current page)
  const { data: allForCount, error: countErr } = await sc
    .from("reviews")
    .select("rating")
    .eq("entity_type", "trip")
    .eq("entity_id", id)
    .eq("state", "published");

  if (countErr) { req.log.error({ err: countErr }, "trip reviews aggregate"); sendError(res, "db_error", countErr.message); return; } const allRows = (allForCount as any[]) ?? [];
  const totalCount = allRows.length;
  const avgRating = totalCount > 0
    ? Math.round((allRows.reduce((s: number, r: any) => s + r.rating, 0) / totalCount) * 10) / 10
    : null;

  // Universal display-name rule: reviewer real names default to hidden (@handle)
  // unless the reviewer opted in. Anonymous reviews carry no reviewer at all.
  const reviewerIds = shown
    .filter((r: any) => r.visibility !== "anonymous")
    .map((r: any) => r.reviewer_id as string);
  const allowedNames = await nameVisibilitySet(sc, reviewerIds); const badges = await readVerifiedBadges(sc, reviewerIds); // census-trust TV-2c (flag seeded OFF → none)

  res.json({
    reviews: shown.map((r: any) => ({
      id:         r.id,
      rating:     r.rating,
      body:       r.body ?? null,
      tags:       r.tags ?? [], photos: reviewPhotoAddresses(r, auth.user.id),
      anonymous:  r.visibility === "anonymous",
      createdAt:  r.created_at,
      reviewer:   r.visibility === "anonymous" ? null : {
        id:              r.reviewer_id,
        handle:          r.profiles?.handle ?? null,
        displayName:     (r.reviewer_id === auth.user.id || allowedNames.has(r.reviewer_id))
          ? (r.profiles?.display_name ?? null)
          : null,
        avatarUrl:       r.profiles?.avatar_url ?? null,
        verificationLevel: r.profiles?.verification_level ?? null, ...identityBadgeField(badges, r.reviewer_id),
      },
    })),
    avgRating,
    total: totalCount,
    page,
    limit,
  });
}));

// ── GET /api/places/:id/reviews ────────────────────────────────────────────────
// Public read — auth is optional; unauthenticated callers still see published reviews.

router.get("/places/:id/reviews", asyncHandler(async (req, res) => {
  // optionalUser: if a Bearer token is present it is verified; missing token is fine.
  const viewer = await optionalUser(req);
  const viewerId = viewer?.user.id ?? null;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid place id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const page  = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  if (!await requireVisiblePlace(sc, id, viewerId, res, { reviews: [], avgRating: null, total: 0, page, limit })) return;
  const offset = (page - 1) * limit;

  const { data: reviews, error } = await sc
    .from("reviews")
    .select("id, rating, body, tags, photos, visibility, created_at, reviewer_id") // census-trust wave 5: no `profiles!reviewer_id(...)` embed — reviews.reviewer_id keys auth.users, not profiles (PGRST200); see readReviewerProfiles
    .eq("entity_type", "place")
    .eq("entity_id", id)
    .eq("state", "published")
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { req.log.error({ err: error }, "get place reviews"); sendError(res, "db_error", error.message); return; }

  const rows = await dropBlockedReviewers(sc, viewerId, (reviews as any[]) ?? []); if (!rows) { sendError(res, "degraded_unavailable", "Your block list could not be read"); return; } // TM-social (TRUST-F13): no review by someone in a block relation with the viewer
  const reviewers = await readReviewerProfiles(sc, rows); if (!reviewers) { req.log.error("get place reviews: reviewer profiles unreadable"); sendError(res, "degraded_unavailable", REVIEWER_PROFILES_UNREADABLE); return; } const shown = withReviewerProfiles(rows, reviewers); // census-trust wave 5: step two, one batched profiles read
  const { data: allForCount, error: countErr } = await sc
    .from("reviews")
    .select("rating")
    .eq("entity_type", "place")
    .eq("entity_id", id)
    .eq("state", "published");

  if (countErr) { req.log.error({ err: countErr }, "place reviews aggregate"); sendError(res, "db_error", countErr.message); return; } const allRows = (allForCount as any[]) ?? [];
  const totalCount = allRows.length;
  const avgRating = totalCount > 0
    ? Math.round((allRows.reduce((s: number, r: any) => s + r.rating, 0) / totalCount) * 10) / 10
    : null;

  // Universal display-name rule: reviewer real names default to hidden (@handle)
  // unless the reviewer opted in. Viewer may be unauthenticated (viewerId null).
  const reviewerIds = shown
    .filter((r: any) => r.visibility !== "anonymous")
    .map((r: any) => r.reviewer_id as string);
  const allowedNames = await nameVisibilitySet(sc, reviewerIds); const badges = await readVerifiedBadges(sc, reviewerIds); // census-trust TV-2c (flag seeded OFF → none)

  res.json({
    reviews: shown.map((r: any) => ({
      id:         r.id,
      rating:     r.rating,
      body:       r.body ?? null,
      tags:       r.tags ?? [], photos: reviewPhotoAddresses(r, viewerId),
      anonymous:  r.visibility === "anonymous",
      createdAt:  r.created_at,
      reviewer:   r.visibility === "anonymous" ? null : {
        id:              r.reviewer_id,
        handle:          r.profiles?.handle ?? null,
        displayName:     ((viewerId && r.reviewer_id === viewerId) || allowedNames.has(r.reviewer_id))
          ? (r.profiles?.display_name ?? null)
          : null,
        avatarUrl:       r.profiles?.avatar_url ?? null,
        verificationLevel: r.profiles?.verification_level ?? null, ...identityBadgeField(badges, r.reviewer_id),
      },
    })),
    avgRating,
    total: totalCount,
    page,
    limit,
  });
}));

// ── GET /api/users/:id/reviews ────────────────────────────────────────────────
// Aggregate hosting rating + recent public reviews where this user is the host

router.get("/users/:id/reviews", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid user id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const limit = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "10")));

  if (await passportAudience(sc, id, auth.user.id) !== "open") { sendError(res, "forbidden", "User not available"); return; } // a private or closed account, as its passport answers
  const blockedSet = await fetchBlockedSet(sc, auth.user.id); if (!blockedSet) { sendError(res, "degraded_unavailable", "Your block list could not be read"); return; } if (blockedSet.has(id)) { sendError(res, "forbidden", "User not available"); return; } const { data: hostedTrips, error: hostedTripsErr } = await sc
    .from("trips")
    .select("id, owner_id, visibility, status, end_date, timezone")
    .eq("owner_id", id);

  if (hostedTripsErr) { sendError(res, "db_error", hostedTripsErr.message); return; } const tripIds = ((hostedTrips as any[]) ?? []).map((t: any) => t.id as string);

  // Events hosted by this user
  const { data: hostedEvents, error: hostedEventsErr } = await sc
    .from("events")
    .select("id, host_id, state, visibility, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max")
    .eq("host_id", id);

  if (hostedEventsErr) { sendError(res, "db_error", hostedEventsErr.message); return; } const eventIds = ((hostedEvents as any[]) ?? []).map((e: any) => e.id as string);

  if (tripIds.length === 0 && eventIds.length === 0) {
    res.json({ avgRating: null, reviewCount: 0, reviews: [] });
    return;
  }

  // ── Trip reviews (from unified `reviews` table) ───────────────────────────
  const tripOrParts: string[] = [];
  if (tripIds.length > 0) tripOrParts.push(`and(entity_type.eq.trip,entity_id.in.(${tripIds.join(",")}))`);

  const [tripReviewsRes, eventReviewsRes] = await Promise.all([
    // All trip reviews for aggregate
    tripIds.length > 0
      ? sc.from("reviews").select("id, rating, body, tags, photos, visibility, entity_type, entity_id, created_at, reviewer_id") // census-trust wave 5: no profiles embed (reviews.reviewer_id keys auth.users); the page's reviewers are read below
          .or(tripOrParts.join(","))
          .eq("state", "published")
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: [], error: null }),

    // All event reviews from legacy event_reviews table
    eventIds.length > 0
      ? sc.from("event_reviews").select("id, rating, body, anonymous, event_id, reviewer_id, created_at") // event_reviews → profiles IS keyed; its reviewers join the same batch below so one standing rule covers the merged list
          .in("event_id", eventIds)
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (tripReviewsRes.error || eventReviewsRes.error) { // TM-social: a failed event_reviews read is not a trips-only total
    req.log.error({ err: tripReviewsRes.error ?? eventReviewsRes.error }, "get user host reviews");
    sendError(res, "db_error", ((tripReviewsRes.error ?? eventReviewsRes.error) as { message: string }).message); return;
  }

  const tripRows = ((tripReviewsRes.data as any[]) ?? []).filter((r: any) => !blockedSet.has(r.reviewer_id));
  const eventRows = ((eventReviewsRes.data as any[]) ?? []).filter((r: any) => !blockedSet.has(r.reviewer_id));

  // Combined aggregate across all hosted reviews (trips + events)
  const allRatings = [
    ...tripRows.map((r: any) => r.rating),
    ...eventRows.map((r: any) => r.rating),
  ];
  const reviewCount = allRatings.length;
  const avgRating = reviewCount > 0
    ? Math.round((allRatings.reduce((s, v) => s + v, 0) / reviewCount) * 10) / 10
    : null;

  // Universal display-name rule: reviewer real names default to hidden (@handle)
  // unless the reviewer opted in. Anonymous reviews carry no reviewer at all.
  const reviewerIds = [
    ...tripRows.filter((r: any) => r.visibility !== "anonymous").map((r: any) => r.reviewer_id as string),
    ...eventRows.filter((r: any) => !(r.anonymous ?? false)).map((r: any) => r.reviewer_id as string),
  ];
  const allowedNames = await nameVisibilitySet(sc, reviewerIds); const badges = await readVerifiedBadges(sc, reviewerIds); // census-trust TV-2c (flag seeded OFF → none)
  const displayNameFor = (r: any) =>
    (r.reviewer_id === auth.user.id || allowedNames.has(r.reviewer_id))
      ? (r.profiles?.display_name ?? null)
      : null;

  // Merge + sort by date, return most recent `limit` items. The page is cut from the RAW rows first (census-trust wave 5),
  // so the reviewer read is ONE batch of at most `limit` ids, and a withheld reviewer shortens the page as on trips/places.
  const told = await reviewsOfOpenPages(sc, auth.user.id, hostedTrips as any[], hostedEvents as any[], tripRows, eventRows); if (!told) { sendError(res, "degraded_unavailable", "Which of the events are open to you could not be read"); return; } const page = told
    .sort((a, b) => new Date(b.r.created_at).getTime() - new Date(a.r.created_at).getTime()).slice(0, limit);
  const reviewers = await readReviewerProfiles(sc, page.map((p) => p.r)); if (!reviewers) { req.log.error("get user host reviews: reviewer profiles unreadable"); sendError(res, "degraded_unavailable", REVIEWER_PROFILES_UNREADABLE); return; }
  const merged = page.filter((p) => reviewers.has(p.r.reviewer_id)).map(({ kind, r: row }) => { const r: any = { ...row, profiles: reviewers.get(row.reviewer_id) }; return kind === "trip" ? {
      id:         r.id,
      rating:     r.rating,
      body:       r.body ?? null,
      tags:       r.tags ?? [], photos: reviewPhotoAddresses(r, auth.user.id),
      entityType: r.entity_type as string,
      entityId:   r.entity_id as string,
      anonymous:  r.visibility === "anonymous",
      createdAt:  r.created_at as string,
      reviewer:   r.visibility === "anonymous" ? null : {
        id:              r.reviewer_id,
        handle:          r.profiles?.handle ?? null,
        displayName:     displayNameFor(r),
        avatarUrl:       r.profiles?.avatar_url ?? null,
        verificationLevel: r.profiles?.verification_level ?? null, ...identityBadgeField(badges, r.reviewer_id),
      },
    } : {
      id:         r.id,
      rating:     r.rating,
      body:       r.body ?? null,
      tags:       [] as string[], photos: [] as string[], // event_reviews has none
      entityType: "event",
      entityId:   r.event_id as string,
      anonymous:  r.anonymous ?? false,
      createdAt:  r.created_at as string,
      reviewer:   r.anonymous ? null : {
        id:              r.reviewer_id,
        handle:          r.profiles?.handle ?? null,
        displayName:     displayNameFor(r),
        avatarUrl:       r.profiles?.avatar_url ?? null,
        verificationLevel: r.profiles?.verification_level ?? null, ...identityBadgeField(badges, r.reviewer_id),
      },
    };
  });

  res.json({
    avgRating,
    reviewCount,
    reviews: merged,
  });
}));

// ── PATCH /api/reviews/:id ────────────────────────────────────────────────────
// Author updates their own review (rating, body, tags, anonymous)

const UpdateReviewSchema = z.object({
  rating:    z.number().int().min(1).max(5).optional(),
  body:      z.string().max(2000).optional().nullable(),
  tags:      z.array(z.string().max(64)).max(10).optional(),
  anonymous: z.boolean().optional(),
  photos:    z.array(storedMediaRef).max(3).optional(),
});

router.patch("/reviews/:id", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid review id"); return; }

  const parsed = UpdateReviewSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues.map((i) => i.message).join("; "));
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Verify the review exists and belongs to the caller.
  // Also fetch entity fields so we can invalidate the discovery cache if needed.
  const { data: existing, error: fetchError } = await sc
    .from("reviews")
    .select("id, reviewer_id, state, entity_type, entity_id, photos")
    .eq("id", id)
    .maybeSingle();

  if (fetchError || !existing) { sendError(res, "not_found", "Review not found"); return; }
  if ((existing as any).reviewer_id !== auth.user.id) {
    res.status(403).json({ error: "forbidden", message: "Not your review" });
    return;
  }
  if ((existing as any).state === "removed" || (existing as any).state === "hidden") {
    sendError(res, "not_found", "Review not found");
    return;
  }

  if (existing.entity_type === 'place' && !await requireVisiblePlace(sc, existing.entity_id, auth.user.id, res)) return;

  const { rating, body, tags, anonymous, photos } = parsed.data; const there = new Set<string>((existing as any).photos ?? []); if (photos?.some((photo) => !there.has(photo) && namesAnotherPersonsFile(photo, auth.user.id))) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; } // what the review already shows is not a new claim

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (rating    !== undefined) patch.rating     = rating;
  if (body      !== undefined) patch.body        = body ?? null;
  if (tags      !== undefined) patch.tags        = tags;
  if (anonymous !== undefined) patch.visibility  = anonymous ? "anonymous" : "public";
  if (photos    !== undefined) patch.photos      = photos;

  const { data: updated, error } = await sc
    .from("reviews")
    .update(patch)
    .eq("id", id)
    .select("id, rating, body, tags, photos, visibility, updated_at")
    .single();

  if (isCanonicalPlaceAdmissionError(error)) { sendError(res, 'not_found', 'Place not found'); return; }
  if (error) { req.log.error({ err: error }, "patch review"); sendError(res, "db_error", error.message); return; }

  // Invalidate discovery cache so the edited review's avgRating is not served stale.
  if ((existing as any).entity_type === "place" && (existing as any).entity_id) {
    void maybeInvalidateDiscoveryVoteCacheForPlace(sc, (existing as any).entity_id as string);
  }

  res.json({
    id:        (updated as any).id,
    rating:    (updated as any).rating,
    body:      (updated as any).body ?? null,
    tags:      (updated as any).tags ?? [],
    photos:    (updated as any).photos ?? [],
    anonymous: (updated as any).visibility === "anonymous",
    updatedAt: (updated as any).updated_at,
  });
}));

// ── DELETE /api/reviews/:id ───────────────────────────────────────────────────
// Admin removes or author retracts their own review

router.delete("/reviews/:id", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid review id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Fetch review to check ownership — also select entity fields for cache invalidation.
  const { data: review, error: fetchError } = await sc
    .from("reviews")
    .select("id, reviewer_id, state, entity_type, entity_id")
    .eq("id", id)
    .maybeSingle();

  if (fetchError || !review) { sendError(res, "not_found", "Review not found"); return; }

  // Check admin role
  // The role and the state of the account, read together by the shared
  // predicate (lib/requireAdmin.ts): a deleted, deactivated or pending-deletion
  // administrator may only hide a review of their own, and so may one whose
  // account cannot be read (for the review of somebody else that is a 503).
  // Nothing is remembered: both are read for every request.

  const isAuthor = (review as any).reviewer_id === auth.user.id;
  const callerIsAdmin = await isAdmin(auth.client, auth.user.id).catch((err) => { if (isAuthor) return false; throw err; });

  if (!callerIsAdmin && !isAuthor) {
    res.status(403).json({ error: "forbidden", message: "Not your review" });
    return;
  }

  // Owner, 2026-12-22: no decision of an administrator about a booking of their own. Withdrawing one's own review is none.
  if (!isAuthor && await refusedOwnGeneralReview(req, res, sc, auth.user.id, id)) return;

  let newState = callerIsAdmin ? "removed" : "hidden"; // an author does not lift the removal by an administrator

  let removing = sc.from("reviews")
    .update({ state: newState, updated_at: new Date().toISOString() }).eq("id", id);
  if (!callerIsAdmin) removing = removing.neq("state", "removed");
  const { data: changed, error } = await removing.select("id"); if (!error && !changed?.length) newState = "removed";

  if (error) { req.log.error({ err: error }, "delete review"); sendError(res, "db_error", error.message); return; }

  // Invalidate discovery cache so the removed review's avgRating is no longer served stale.
  if ((review as any).entity_type === "place" && (review as any).entity_id) {
    void maybeInvalidateDiscoveryVoteCacheForPlace(sc, (review as any).entity_id as string);
  }

  res.json({ ok: true, state: newState });
}));

// ── GET /api/places/:id/votes ─────────────────────────────────────────────────
// Returns Worth-It / Skip-It tally for a place or gem.
// Auth is optional — unauthed callers see counts but no myVote.
// Query param: entityType = 'place' (default) | 'gem'

router.get("/places/:id/votes", asyncHandler(async (req, res) => {
  const viewer = await optionalUser(req);
  const viewerId = viewer?.user.id ?? null;

  const id = gemIdAsStored(req.params.id ?? ""); // place_votes keeps the id as text
  if (!id || id.length > 200) {
    sendError(res, "invalid_payload", "Invalid entity id");
    return;
  }

  const entityType = req.query.entityType === "gem" ? "gem" : "place";

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  if (!await requireVisiblePlace(sc, id, viewerId, res, { worthItCount: 0, skipItCount: 0, myVote: null })) return;

  const { data: rows, error } = await sc
    .from("place_votes")
    .select("vote, user_id")
    .eq("entity_type", entityType)
    .eq("entity_id", id);

  if (error) {
    // Table may not exist yet in some envs — degrade gracefully
    if ((error as any).code === "42P01") {
      res.json({ worthItCount: 0, skipItCount: 0, myVote: null });
      return;
    }
    req.log.error({ err: error }, "get place votes");
    sendError(res, "db_error", error.message);
    return;
  }

  const voteRows = (rows as any[]) ?? [];
  const worthItCount = voteRows.filter((r: any) => r.vote === "worth_it").length;
  const skipItCount  = voteRows.filter((r: any) => r.vote === "skip_it").length;
  const myVote = viewerId
    ? (voteRows.find((r: any) => r.user_id === viewerId)?.vote ?? null)
    : null;

  res.json({ worthItCount, skipItCount, myVote: myVote as string | null });
}));

// ── POST /api/places/:id/votes ────────────────────────────────────────────────
// Cast or retract a Worth-It / Skip-It vote.
// Body: { vote: 'worth_it' | 'skip_it' | null, entityType?: 'place' | 'gem' }
// Passing vote=null retracts the current vote.
// Returns updated tallies.

router.post("/places/:id/votes", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const id = gemIdAsStored(req.params.id ?? ""); // place_votes keeps the id as text
  if (!id || id.length > 200) {
    sendError(res, "invalid_payload", "Invalid entity id");
    return;
  }

  const voteRaw = req.body?.vote as string | null | undefined;
  const entityTypeRaw = req.body?.entityType;
  const entityType = entityTypeRaw === "gem" ? "gem" : "place";

  if (voteRaw !== null && voteRaw !== undefined && !["worth_it", "skip_it"].includes(voteRaw)) {
    sendError(res, "invalid_payload", "vote must be 'worth_it', 'skip_it', or null");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  if (voteRaw != null && !await requireVisiblePlace(sc, id, auth.user.id, res)) return;

  // Validate entity exists before writing — prevents orphaned votes for arbitrary IDs.
  // Retract (vote=null) is allowed without the existence check since
  // deleting a non-existent row is a no-op.
  if (voteRaw !== null && voteRaw !== undefined) {
    if (entityType === "gem") {
      const { data: gemRow, error: gemErr } = await sc
        .from("hidden_gems")
        .select("id, submitted_by, visibility, moderation_status, status")
        .eq("id", id)
        .maybeSingle(); if (gemErr) { sendError(res, "degraded_unavailable", "Place availability could not be checked"); return; } // blocks: requireVisiblePlace has asked them
      if (!mayOpenGem(gemRow as any, auth.user.id)) {
        sendError(res, "not_found", "Gem not found");
        return;
      }
    } else {
      // Accept IDs from discovery_places (active) OR canonical places table.
      const { data: discoveryRow } = await sc
        .from("discovery_places")
        .select("id")
        .eq("id", id)
        .eq("status", "active")
        .maybeSingle();
      if (!discoveryRow) {
        const { data: canonicalRow } = await sc
          .from("places")
          .select("id")
          .eq("id", id)
          .maybeSingle();
        if (!canonicalRow) {
          sendError(res, "not_found", "Place not found");
          return;
        }
      }
    }
  }

  if (voteRaw === null || voteRaw === undefined) {
    // Retract vote
    const { error } = await sc
      .from("place_votes")
      .delete()
      .eq("user_id", auth.user.id)
      .eq("entity_type", entityType)
      .eq("entity_id", id);
    if (error && (error as any).code !== "42P01") {
      req.log.error({ err: error }, "retract place vote");
      sendError(res, "db_error", error.message);
      return;
    }
  } else {
    // Upsert vote
    const { error } = await sc
      .from("place_votes")
      .upsert(
        {
          user_id:     auth.user.id,
          entity_type: entityType,
          entity_id:   id,
          vote:        voteRaw,
          created_at:  new Date().toISOString(),
        },
        { onConflict: "user_id,entity_type,entity_id" },
      );
    if (error && (error as any).code !== "42P01") {
      if (isCanonicalPlaceAdmissionError(error)) { sendError(res, 'not_found', 'Place not found'); return; }
      req.log.error({ err: error }, "upsert place vote");
      sendError(res, "db_error", error.message);
      return;
    }
  }

  // Invalidate the discovery feed cache for OSM places so the next tile
  // request reflects the new vote count rather than waiting for the 2-hour TTL.
  if (entityType === "place") {
    void maybeInvalidateDiscoveryVoteCacheForPlace(sc, id);
  }

  // Re-fetch tallies
  // Retraction remains available after a hold or a read outage. The response
  // must not disclose the held entity's aggregate activity after that erase.
  if (await readPlaceInteractionVisibility(sc, id, auth.user.id) !== true) {
    res.json({ worthItCount: 0, skipItCount: 0, myVote: null }); return;
  }
  const { data: rows } = await sc
    .from("place_votes")
    .select("vote, user_id")
    .eq("entity_type", entityType)
    .eq("entity_id", id);

  const voteRows = (rows as any[]) ?? [];
  const worthItCount = voteRows.filter((r: any) => r.vote === "worth_it").length;
  const skipItCount  = voteRows.filter((r: any) => r.vote === "skip_it").length;
  const myVote = voteRows.find((r: any) => r.user_id === auth.user.id)?.vote ?? null;

  res.json({ worthItCount, skipItCount, myVote: myVote as string | null });
}));

// ── POST /api/reviews/:id/report ──────────────────────────────────────────────
// Routes to the unified reports system with target_type=review

router.post("/reviews/:id/report", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid review id"); return; }

  const { reason, notes } = req.body ?? {};
  if (!reason) { sendError(res, "invalid_payload", "reason is required"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Verify review exists and has not been actioned (removed or hidden)
  const { data: review } = await sc
    .from("reviews")
    .select("id, reviewer_id, state")
    .eq("id", id)
    .maybeSingle();

  if (!review) { sendError(res, "not_found", "Review not found"); return; }
  if ((review as any).state === "removed" || (review as any).state === "hidden") {
    sendError(res, "not_found", "Review not found");
    return;
  }
  if ((review as any).reviewer_id === auth.user.id) {
    sendError(res, "invalid_payload", "Cannot report your own review");
    return;
  }

  const { error } = await sc
    .from("reports")
    .insert({
      reporter_id:  auth.user.id,
      target_type:  "review",
      target_id:    id,
      reason_code:  reason,
      notes:        notes ?? null,
      severity:     "low",
      status:       "open", // the intake word (lib/moderationCounts.ts); 'pending' kept review reports out of the admin client's lists and out of dismiss
    });

  if (error) {
    if (error.code === "23505") {
      sendError(res, "duplicate_report", "You have already reported this review");
    } else {
      req.log.error({ err: error }, "report review");
      sendError(res, "db_error", error.message);
    }
    return;
  }

  res.status(201).json({ ok: true });
}));

const reportedRemovalId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).transform(value => value.toLowerCase());
const reportedRemovalToken = z.string().regex(/^[0-9a-f]{64}$/);
const reportedRemovalReason = z.string().trim().refine(value => Array.from(value).length > 0 && Array.from(value).length <= 1000);
const reportedRemovalBody = z.object({
  report_id: reportedRemovalId,
  reason: reportedRemovalReason,
  expected_review_token: reportedRemovalToken,
  expected_report_token: reportedRemovalToken,
}).strict();
const reportedRemovalContext = z.object({
  contractVersion: z.literal(1), reviewId: reportedRemovalId, reportId: reportedRemovalId,
  reportStatus: z.enum(["open", "reviewing"]), reviewToken: reportedRemovalToken, reportToken: reportedRemovalToken,
  review: z.object({ rating: z.number().int().min(1).max(5), body: z.string().nullable(), state: z.enum(["published", "hidden"]),
    entityType: z.enum(["trip", "rent_buddy_booking", "place"]), entityId: reportedRemovalId }),
});
const reportedRemovalReceipt = z.object({
  ok: z.literal(true), contractVersion: z.literal(1), operationId: reportedRemovalId, reviewId: reportedRemovalId,
  reportId: reportedRemovalId, auditId: reportedRemovalId, stateAtCommit: z.literal("removed"), replayed: z.boolean(),
  committedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/).refine(value => Number.isFinite(Date.parse(value))),
  reviewedEntityType: z.enum(["trip", "rent_buddy_booking", "place"]), reviewedEntityId: reportedRemovalId,
});

function reportedRemovalError(res: Parameters<typeof sendError>[0], code?: string): void {
  if (code === "PT400") sendError(res, "invalid_payload", "Invalid removal intent");
  else if (code === "PT403") sendError(res, "forbidden", "Admin role required");
  else if (code === "PT404") sendError(res, "not_found", "Review or report unavailable");
  else if (code === "PT409") sendError(res, "conflict", "Review context or operation intent changed; refresh before confirming again");
  else sendError(res, "degraded_unavailable", "Audited review removal unavailable; a sent operation may have committed. Retry the same operation to recover its result.");
}

router.get("/reviews/:id/reported-removal-context", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const reviewId = reportedRemovalId.safeParse(req.params.id);
  const reportId = reportedRemovalId.safeParse(req.query.report_id);
  if (!reviewId.success || !reportId.success) { sendError(res, "invalid_payload", "Valid review and report IDs required"); return; }
  if (!checkRateLimit("reported-review-context", admin.userId, 60, 60_000).allowed) {
    sendError(res, "rate_limited", "Too many review context requests"); return;
  }
  const service = getServiceClient();
  if (!service) { reportedRemovalError(res); return; }
  try {
    const { data, error } = await service.rpc("get_reported_review_removal_context", {
      p_admin_id: admin.userId, p_review_id: reviewId.data, p_report_id: reportId.data,
    }).abortSignal(AbortSignal.timeout(6000));
    if (error) { reportedRemovalError(res, error.code); return; }
    const context = reportedRemovalContext.safeParse(data);
    if (!context.success || context.data.reviewId !== reviewId.data || context.data.reportId !== reportId.data) {
      reportedRemovalError(res); return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json(context.data);
  } catch { reportedRemovalError(res); }
}));

router.post("/reviews/:id/reported-removal", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const reviewId = reportedRemovalId.safeParse(req.params.id);
  const operationId = reportedRemovalId.safeParse(req.headers["idempotency-key"]);
  const input = reportedRemovalBody.safeParse(req.body);
  const rawHeaders = z.array(z.string()).optional().safeParse(req.rawHeaders);
  const ambiguousKey = !rawHeaders.success || (rawHeaders.data !== undefined
    && rawHeaders.data.filter((value, index) => index % 2 === 0 && value.toLowerCase() === "idempotency-key").length !== 1);
  if (!reviewId.success || !operationId.success || !input.success || ambiguousKey) { sendError(res, "invalid_payload", "Valid removal intent and one Idempotency-Key required"); return; }
  if (!checkRateLimit("reported-review-removal", admin.userId, 60, 60_000).allowed) {
    sendError(res, "rate_limited", "Too many review removal requests"); return;
  }
  const service = getServiceClient();
  if (!service) { reportedRemovalError(res); return; }
  if (await refusedOwnGeneralReview(req, res, service, admin.userId, reviewId.data)) return;
  try {
    const { data, error } = await service.rpc("remove_reported_review", {
      p_admin_id: admin.userId, p_review_id: reviewId.data, p_report_id: input.data.report_id,
      p_operation_id: operationId.data, p_reason: input.data.reason,
      p_expected_review_token: input.data.expected_review_token, p_expected_report_token: input.data.expected_report_token,
    }).abortSignal(AbortSignal.timeout(6000));
    if (error) { reportedRemovalError(res, error.code); return; }
    const receipt = reportedRemovalReceipt.safeParse(data);
    if (!receipt.success || receipt.data.reviewId !== reviewId.data || receipt.data.reportId !== input.data.report_id || receipt.data.operationId !== operationId.data) {
      reportedRemovalError(res); return;
    }
    const { reviewedEntityType, reviewedEntityId, ...result } = receipt.data;
    if (reviewedEntityType === "place") void maybeInvalidateDiscoveryVoteCacheForPlace(service, reviewedEntityId);
    res.setHeader("Cache-Control", "no-store");
    res.json(result);
  } catch { reportedRemovalError(res); }
}));

export default router;

/**
 * TM-social (TRUST-F13): a reviews LIST never shows the words of someone the
 * viewer is in a block relation with, in either direction — anonymous reviews
 * included, because the server knows the author even when the reader does not.
 * An unauthenticated reader has no block relation, so their list is unchanged.
 *
 * `null` means the block list could not be READ (fetchBlockedSet binds its
 * error); the caller answers 503 rather than serving the unfiltered list.
 * The aggregate (avgRating / total) is left over every published review: a
 * count is not content, and recomputing it per viewer would make the same
 * place carry a different rating for each reader.
 */
async function dropBlockedReviewers(sc: any, viewerId: string | null, rows: any[]): Promise<any[] | null> {
  if (!viewerId) return rows;
  const blocked = await fetchBlockedSet(sc, viewerId);
  if (blocked === null) return null;
  return rows.filter((r: any) => !blocked.has(r.reviewer_id as string));
}
import { readVerifiedBadges, identityBadgeField } from "../services/identityVerification/verifiedBadges.js"; // census-trust TV-2c

/**
 * census-trust (wave 5, 2026-10-17) — the reviewer reference, read in two steps.
 *
 * WHAT WAS BROKEN. The trip, place and host lists embedded
 * `profiles!reviewer_id(...)` from `reviews`. The only foreign key on
 * public.reviews is `reviews_reviewer_id_fkey`: reviews.reviewer_id →
 * auth.users(id) (read from the production catalog 2026-10-17; migration 0067
 * and the 2026-08-19 baseline agree). PostgREST had no relationship from
 * `reviews` to `profiles` to follow, answered PGRST200, and all three lists
 * answered `db_error` on every call.
 *
 * NOW, no migration. The reviews are read on their own; then ONE batched read
 * of public.profiles by id finds the reviewers of the rows being served, and
 * they are joined here. profiles.id IS the auth user id (`profiles_id_fkey` →
 * auth.users(id)), so `reviewer_id` is the profile key. `profiles` is attached
 * to each row under the embed's old key, so every render below it is unchanged.
 *
 * THE FIELDS. Exactly the embed's four: handle, display_name, avatar_url,
 * verification_level. `account_status` is read to decide standing and is never
 * returned.
 *
 * STANDING. A review whose reviewer is not `active` (deactivated,
 * pending_deletion, deleted) is withheld from the LIST, anonymous reviews
 * included, because the server knows the author even when the reader does not.
 * That is the allowlist the other rosters of people apply (engagement likes,
 * follows search and suggestions, the discovery community byline, census-discovery
 * §47). A reviewer with NO profile row is standing-unknown and withheld too. A
 * NULL status reads as active (lib/http.ts's convention; the column is NOT
 * NULL). The aggregate is not recomputed: it stays over every published review,
 * as §27 decided for blocks (a count is not content).
 *
 * FAILURE. `null` when the read fails. The caller answers 503
 * `degraded_unavailable`, as it does for an unreadable block list. Serving the
 * rows anyway would show reviewers with no handle as if they had none, or show
 * a hidden account's review because its standing was never read.
 */
const REVIEWER_PROFILE_COLUMNS = "id, handle, display_name, avatar_url, verification_level, account_status";
const REVIEWER_PROFILES_UNREADABLE = "Reviewer profiles could not be read";

interface ReviewerProfile {
  handle: string | null;
  display_name: string | null;
  avatar_url: string | null;
  verification_level: string | null;
}

async function readReviewerProfiles(
  sc: any,
  rows: ReadonlyArray<{ reviewer_id?: unknown }>,
): Promise<Map<string, ReviewerProfile> | null> {
  const ids = [...new Set(rows.map((r) => r.reviewer_id).filter((v): v is string => typeof v === "string" && v !== ""))];
  if (ids.length === 0) return new Map();
  try {
    const { data, error } = await sc.from("profiles").select(REVIEWER_PROFILE_COLUMNS).in("id", ids);
    if (error || !Array.isArray(data)) return null;
    const out = new Map<string, ReviewerProfile>();
    for (const p of data as Array<Record<string, unknown>>) {
      if (typeof p?.id !== "string") continue;
      if ((p.account_status ?? "active") !== "active") continue;
      out.set(p.id, {
        handle: (p.handle as string | null | undefined) ?? null,
        display_name: (p.display_name as string | null | undefined) ?? null,
        avatar_url: (p.avatar_url as string | null | undefined) ?? null,
        verification_level: (p.verification_level as string | null | undefined) ?? null,
      });
    }
    return out;
  } catch {
    return null;
  }
}

/** The rows whose reviewer is in good standing, each carrying its profile under the embed's old key. */
function withReviewerProfiles(rows: any[], reviewers: Map<string, ReviewerProfile>): any[] {
  return rows
    .filter((r: any) => reviewers.has(r.reviewer_id as string))
    .map((r: any) => ({ ...r, profiles: reviewers.get(r.reviewer_id as string) }));
}

/**
 * Of the reviews of a host, those of trips and events whose page opens for this reader. The average and the number count
 * every review; only the words are told of what is open. Null when it could not be read which events are.
 */
async function reviewsOfOpenPages(sc: any, viewerId: string, trips: any[], events: any[], tripRows: any[], eventRows: any[]): Promise<Array<{ kind: "trip" | "event"; r: any }> | null> {
  const reviewed = new Set<string>([...tripRows.map((r) => r.entity_id), ...eventRows.map((r) => r.event_id)]);
  const [openedTrips, openedEvents] = await Promise.all([
    openTrips(sc, viewerId, trips.filter((t) => reviewed.has(t.id))),
    eventsStillOpenTo(sc, events.filter((e) => reviewed.has(e.id)), viewerId),
  ]);
  if (!openedEvents) return null;
  const eventIds = new Set(openedEvents.map((e: any) => e.id));
  return [
    ...tripRows.filter((r) => openedTrips.has(r.entity_id)).map((r) => ({ kind: "trip" as const, r })),
    ...eventRows.filter((r) => eventIds.has(r.event_id)).map((r) => ({ kind: "event" as const, r })),
  ];
}

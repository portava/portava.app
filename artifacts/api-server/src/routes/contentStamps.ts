/**
 * Content Stamps — unified stamp API replacing per-entity like endpoints.
 *
 *   POST   /api/stamps                          — stamp an entity
 *   DELETE /api/stamps/:entityType/:entityId    — remove a stamp; GET /api/stamps/state/:entityType/:entityId reads the state
 *
 * All endpoints require authentication and return { stampCount, isStamped }.
 * Stamps fire a "liked" outcome signal into the Compass personalization
 * pipeline (same weight as the strongest prior positive signal).
 *
 * Access control for POST /stamps (post entity type):
 *   1. Post must exist and be status=active.
 *   2. No block between caller and post author in either direction.
 *   3. private visibility → 403; otherwise whom the post's own page opens for.
 *
 * DELETE /stamps allows idempotent removal regardless of current entity
 * visibility — same contract as the deprecated unlike endpoints.
 */

import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError, isAcceptedTripMember, isLiveTripMember } from "../lib/http.js"; import { retainedAccessOf } from "../lib/tripRetainedRecordGuard.js"; import { withoutBlockedMembers } from "../lib/circleMembers.js";
import { getServiceClient } from "../lib/supabase.js"; import { isBlockedBetween } from "../lib/blockGuard.js"; import { readEventViewAccess } from "../lib/eventViewAccess.js"; import { gemRefusal, GEM_DOOR_COLUMNS } from "../services/hiddenGems/gemDoor.js";
import { linkOutcomeSignal } from "../compass/CompassOutcomeEngine.js"; import { acceptedCrewOfTrip } from "../services/memory/memoryReadPolicy.js"; import { isPostPublished } from "../lib/postVisibility.js"; import { readPostAccess, type AskedPost } from "../lib/postReadAccess.js";
import {
  getStampState, hasStamp, stampEntity,
  unstampEntity,
  STAMPABLE_TYPES,
  type StampableEntityType,
} from "../services/stamps/ContentStampService.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const stampBodySchema = z.object({
  entityType: z.enum(STAMPABLE_TYPES as unknown as [string, ...string[]]),
  entityId: z.string().regex(UUID_RE, "entityId must be a valid UUID"),
});

const router = Router();

// ── Per-entity access guard ────────────────────────────────────────────────────

/**
 * Verify the caller is allowed to stamp a post entity.
 * Sends an error response and returns false on any violation.
 *
 * Checks (in order):
 *  1. Post exists and is active.
 *  2. No block between caller and post author (either direction).
 *  3. Visibility: private → 403; trip_only → accepted member only.
 */
export async function verifyPostStampAccess(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  userClient: any,
  userId: string,
  postId: string,
  res: any,
): Promise<boolean> {
  // 1. Existence + active status
  const { data: post, error: postErr } = await sc
    .from("posts")
    .select("id, author_id, visibility, trip_id, post_status")
    .eq("id", postId)
    .eq("status", "active")
    .maybeSingle();
  if (postErr) { sendError(res, "db_error", postErr.message); return false; }
  if (!post || ((post as any).author_id !== userId && !isPostPublished(post as any))) { sendError(res, "not_found", "Post not found"); return false; }

  const p = post as {
    id: string;
    author_id: string;
    visibility: string;
    trip_id: string | null;
  };

  // 2. Block check (both directions). Skip when the viewer is the author
  //    (self-stamp is allowed; there is nothing to block against).
  if (p.author_id !== userId) {
    // census-telegraph T220: the shared two-party gate — both directions in
    // one `.limit(1)` read. TRUE for a block, and equally for a returned
    // error, a thrown read (which used to escape as a 500) and a non-list
    // answer (a head count that came back null with no error used to read
    // as "no block"). Error and block were already the same answer here, so
    // the response below is unchanged.
    const blocked = await isBlockedBetween(sc, userId, p.author_id);
    if (blocked) {
      sendError(res, "blocked_user", "Cannot stamp this post");
      return false;
    }
  }

  // 3. Visibility
  if (p.visibility === "private") {
    sendError(res, "forbidden", "Cannot stamp a private post");
    return false;
  }
  if (p.visibility === "trip_only") {
    if (!p.trip_id || !(await isLiveTripMember(userClient, p.trip_id, userId))) {
      sendError(res, "forbidden", "Only accepted trip members can stamp this post");
      return false;
    }
  }

  return opensAsThePost(sc, userId, post as AskedPost, "Post not found", res);
}

/**
 * Verify the caller is allowed to stamp a media entity.
 * Mirrors the verifyMediaAccess guard in mediaFeed.ts — existence + block +
 * visibility. Returns the type it is kept under, 'post' or for a gem 'media'; on any violation answers and returns null.
 */
async function verifyMediaStampAccess(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  userClient: any, userId: string,
  mediaId: string,
  res: any,
): Promise<"post" | "media" | null> {
  // ── Try posts first (most media items are Watch-feed posts) ─────────────────
  const { data: postRow } = await sc
    .from("posts")
    .select("id, author_id, status, visibility, trip_id, post_status")
    .eq("id", mediaId)
    .maybeSingle(); if (postRow && (postRow as any).author_id !== userId && !isPostPublished(postRow as any)) { sendError(res, "not_found", "Media item not found"); return null; }

  if (postRow && (postRow as any).status === "active") {
    const authorId: string = (postRow as any).author_id;

    // One's own post: as on its own page. It was refused here and allowed there
    // (owner decision, 2027-01-02: one stamp, so one rule).
    if (authorId === userId) {
      return (await verifyPostStampAccess(sc, userClient, userId, mediaId, res)) ? "post" : null;
    }

    // Block check (both directions) — fail-closed on error.
    // census-telegraph T220: the shared two-party gate — both directions in
    // one `.limit(1)` read. TRUE for a block, and equally for a returned
    // error, a thrown read (which used to escape as a 500) and a non-list
    // answer (a head count that came back null with no error used to read
    // as "no block"). Error and block were already the same answer here, so
    // the response below is unchanged.
    const blocked = await isBlockedBetween(sc, userId, authorId);
    if (blocked) {
      sendError(res, "not_found", "Media item not found");
      return null;
    }

    // Everything else as on the post's own page: a private post is its author's
    // alone (a follower could stamp it here), one for followers needs a follow (it
    // needed nothing), one for a trip a current place on it, and a private, closed
    // or suspended account closes its posts.
    return (await opensAsThePost(sc, userId, postRow as AskedPost, "Media item not found", res)) ? "post" : null;
  }

  // ── Fallback: hidden gems ────────────────────────────────────────────────────
  //
  // The rule of the gem routes, as at the gem door below: the row and the block
  // list are each either read or said to be unreadable. Before, a failed read of
  // the gem answered "not found", and so did a block list that could not be read
  // (census-telegraph T220 had made that one fail closed; it still does, as 503).
  return (await gemStampAllowed(sc, userId, mediaId, "Media item not found", res)) ? "media" : null;
}

/**
 * May this person stamp this gem? Active or their own, public or their own, and no
 * block in either direction (services/hiddenGems/gemDoor.ts). Taking a stamp back
 * does not come through here and stays possible.
 */
async function gemStampAllowed(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  viewerId: string,
  gemId: string,
  absent: string,
  res: any,
): Promise<boolean> {
  const { data, error } = await sc
    .from("hidden_gems")
    .select(GEM_DOOR_COLUMNS)
    .eq("id", gemId)
    .maybeSingle();
  const refusal = error ? "unreadable" : data ? await gemRefusal(sc, data, viewerId) : "absent";
  if (!refusal) return true;
  if (refusal === "absent") {
    sendError(res, "not_found", absent);
  } else {
    sendError(res, "degraded_unavailable", "We could not check this gem right now. Please try again shortly.");
  }
  return false;
}

/**
 * A post is stamped by whom its own page opens for (lib/postReadAccess.ts).
 * Answers and returns false otherwise.
 */
async function opensAsThePost(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  userId: string,
  post: AskedPost,
  absent: string,
  res: any,
): Promise<boolean> {
  const read = await readPostAccess(sc, userId, post);
  if (read === "unreadable") {
    sendError(res, "degraded_unavailable", "We could not check this post right now. Please try again shortly.");
  } else if (read === "closed") {
    sendError(res, "not_found", absent);
  }
  return read === "open";
}

/** Shared block check — returns true if no block exists in either direction. */
async function noBlock(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  viewerId: string,
  ownerId: string,
): Promise<boolean> {
  // census-telegraph T220: the shared two-party gate. It answers TRUE (blocked)
  // for a block in either direction and for every failure — a returned error,
  // a thrown read, a non-list answer — so "no block" is only ever a read that
  // succeeded and found no row, exactly what `!error && count === 0` meant
  // (and a head count that came back null with no error no longer reads as
  // "no block"). Callers answer not_found on false, as before.
  //
  return !(await isBlockedBetween(sc, viewerId, ownerId));
}

/** gem → hidden_gems.submitted_by */
async function verifyGemStampAccess(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  viewerId: string, entityId: string, res: any,
): Promise<boolean> {
  return gemStampAllowed(sc, viewerId, entityId, "Gem not found", res);
}

/**
 * event — mirrors the full canViewEvent access model from events.ts so that a
 * user who can view an event can also stamp it (and no-one else can).
 *
 * Visibility model (from events.ts / canViewEvent):
 *  - "public"       → anyone; event must not be draft/cancelled/archived
 *  - "friends_only" → viewer is host, has a co_host/moderator role, has a
 *                     user_friendships row with the host, OR has any RSVP/role
 *  - "circle"       → viewer must be in circle_memberships for the event's circle_id
 *  - "trip"         → viewer must be a trip_members row with accepted/null status +
 *                     an accepted role, not a restored record only (isTripEventMember semantics)
 *  - "invite_only" / unknown → viewer must have an RSVP or role row
 *
 * Block check always applies. Host always passes.
 */
async function verifyEventStampAccess(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  viewerId: string, entityId: string, res: any,
): Promise<boolean> {
  const { data, error } = await sc
    .from("events")
    .select("id, host_id, state, visibility, circle_id, trip_id")
    .eq("id", entityId)
    .maybeSingle();
  if (error) { sendError(res, "db_error", error.message); return false; }
  if (!data) { sendError(res, "not_found", "Event not found"); return false; }

  const ev = data as {
    id: string; host_id: string | null; state: string | null; visibility: string | null;
    circle_id: string | null; trip_id: string | null;
  };

  const hostId = ev.host_id ?? null;
  const vis    = ev.visibility ?? "public";

  // Block check applies for all visibility levels (both directions).
  if (hostId && hostId !== viewerId && !(await noBlock(sc, viewerId, hostId))) {
    sendError(res, "not_found", "Event not found"); return false;
  }

  // Host always has access.
  if (hostId === viewerId) return true; if (hostId === null) { const access = await readEventViewAccess(sc, ev as any, viewerId); if (access !== "allowed") sendError(res, access === "denied" ? "not_found" : "degraded_unavailable", access === "denied" ? "Event not found" : "We could not check this event right now. Please try again shortly."); return access === "allowed"; } // without a host it is open to whoever is part of it

  // Staff (co_host / moderator) always have access — mirrors canViewEvent.
  const { data: staffRole } = await sc
    .from("event_roles").select("role")
    .eq("event_id", entityId).eq("user_id", viewerId).maybeSingle();
  if (staffRole && ["co_host", "moderator"].includes((staffRole as any).role)) return true;

  if (vis === "public") {
    // Non-active states cannot be stamped.
    const blockedStates = ["draft", "cancelled", "archived"];
    if (ev.state && blockedStates.includes(ev.state)) {
      sendError(res, "not_found", "Event not found"); return false;
    }
    return true;
  }

  if (vis === "friends_only") {
    // Viewer must have a user_friendships row with the host (either direction).
    const { data: friendship } = await sc
      .from("user_friendships").select("user_a")
      .or(`and(user_a.eq.${viewerId},user_b.eq.${hostId ?? ""}),and(user_b.eq.${viewerId},user_a.eq.${hostId ?? ""})`)
      .maybeSingle();
    if (friendship) return true;
    // Existing attendees / role holders also qualify.
    const [rsvp, role] = await Promise.all([
      sc.from("event_rsvps").select("status").eq("event_id", entityId).eq("user_id", viewerId).maybeSingle(),
      sc.from("event_roles").select("role").eq("event_id", entityId).eq("user_id", viewerId).maybeSingle(),
    ]);
    if ((rsvp as any).data || (role as any).data) return true;
    sendError(res, "not_found", "Event not found"); return false;
  }

  if (vis === "circle") {
    if (!ev.circle_id) { sendError(res, "not_found", "Event not found"); return false; }
    const { data: member, error: memberErr } = await withoutBlockedMembers<any>(sc, { ownerId: ev.circle_id, memberId: viewerId }, sc
      .from("circle_memberships").select("other_id")
      .eq("user_id", ev.circle_id).eq("other_id", viewerId).maybeSingle());
    if (memberErr) { sendError(res, "degraded_unavailable", "We could not check this event's circle right now. Please try again shortly."); return false; } if (member) return true;
    sendError(res, "not_found", "Event not found"); return false;
  }

  if (vis === "trip") {
    // Mirror isTripEventMember: role must be in accepted list; null status = accepted (legacy).
    if (!ev.trip_id) { sendError(res, "not_found", "Event not found"); return false; }
    const { data: member } = await sc
      .from("trip_members").select("role, status, permissions")
      .eq("trip_id", ev.trip_id).eq("user_id", viewerId).maybeSingle();
    if (member) {
      const m = member as { role: string; status?: string | null; permissions?: unknown };
      const acceptedRoles = ["owner", "co_host", "member", "viewer"];
      if (acceptedRoles.includes(m.role) && (m.status == null || m.status === "accepted") && retainedAccessOf(m) !== "retained_record_only") {
        return true;
      }
    }
    sendError(res, "not_found", "Event not found"); return false;
  }

  // invite_only / unknown: RSVP or role row is sufficient.
  const [rsvp, role] = await Promise.all([
    sc.from("event_rsvps").select("status").eq("event_id", entityId).eq("user_id", viewerId).maybeSingle(),
    sc.from("event_roles").select("role").eq("event_id", entityId).eq("user_id", viewerId).maybeSingle(),
  ]);
  if ((rsvp as any).data || (role as any).data) return true;
  sendError(res, "not_found", "Event not found"); return false;
}

/**
 * trip — checks existence, block, and visibility.
 *
 * Visibility model (from trips.ts):
 *  - "public"   → anyone allowed (+ block check with owner)
 *  - "private"  → owner or trip_members only
 *  - "buddies"  → trip_members only
 *  - "invite"   → trip_members only
 *
 * Any other / unknown value is treated as non-public → members only.
 */
async function verifyTripStampAccess(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  viewerId: string, entityId: string, res: any,
): Promise<boolean> {
  const { data, error } = await sc
    .from("trips")
    .select("id, owner_id, visibility")
    .eq("id", entityId)
    .maybeSingle();
  if (error) { sendError(res, "db_error", error.message); return false; }
  if (!data) { sendError(res, "not_found", "Trip not found"); return false; }

  const trip = data as { id: string; owner_id: string | null; visibility: string | null };
  const ownerId = trip.owner_id ?? null;
  const vis = trip.visibility ?? "private";

  if (ownerId && ownerId !== viewerId && !(await noBlock(sc, viewerId, ownerId))) {
    sendError(res, "not_found", "Trip not found"); return false;
  }

  if (vis === "public") return true;

  // Owner always has access.
  if (ownerId && ownerId === viewerId) return true;

  // Non-public trips require trip membership. Legacy rows have null status which
  // is treated as accepted (requireTripMember). An invitation nobody answered is
  // stored as accepted too, with the role `invited`, and is no place on the trip.
  if (await isAcceptedTripMember(sc, entityId, viewerId)) return true;

  sendError(res, "not_found", "Trip not found"); return false;
}

/**
 * profile — checks existence, block, and privacy flag.
 *
 * Privacy model:
 *  - is_private = false → public; anyone with no block can stamp
 *  - is_private = true  → viewer must follow the profile owner
 */
async function verifyProfileStampAccess(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  viewerId: string, entityId: string, res: any,
): Promise<boolean> {
  const { data, error } = await sc
    .from("profiles").select("id, is_private")
    .eq("id", entityId).maybeSingle();
  if (error) { sendError(res, "db_error", error.message); return false; }
  if (!data) { sendError(res, "not_found", "Profile not found"); return false; }

  const isPrivate = Boolean((data as any).is_private);

  // Self-stamp allowed even on private profiles.
  if (entityId === viewerId) return true;

  // Block check (both directions).
  if (!(await noBlock(sc, viewerId, entityId))) {
    sendError(res, "not_found", "Profile not found"); return false;
  }

  if (isPrivate) {
    // Viewer must follow the profile owner.
    const { data: follow } = await sc
      .from("user_follows").select("follower_id")
      .eq("follower_id", viewerId).eq("following_id", entityId).maybeSingle();
    if (!follow) { sendError(res, "not_found", "Profile not found"); return false; }
  }

  return true;
}

/**
 * buddy_profile — callers pass the buddy's user UUID as entityId (not the
 * rent_buddy_profiles.id surrogate key).  Look up by user_id to match.
 * Block check uses the same entityId since it IS the owner's user UUID.
 */
async function verifyBuddyProfileStampAccess(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  viewerId: string, entityId: string, res: any,
): Promise<boolean> {
  const { data, error } = await sc.from("rent_buddy_profiles").select("user_id").eq("user_id", entityId).maybeSingle();
  if (error) { sendError(res, "db_error", error.message); return false; }
  if (!data) { sendError(res, "not_found", "Buddy profile not found"); return false; }
  // entityId IS the owner's user UUID — skip block check for self-stamps,
  // otherwise verify no block in either direction.
  if (entityId !== viewerId && !(await noBlock(sc, viewerId, entityId))) {
    sendError(res, "not_found", "Buddy profile not found"); return false;
  }
  return true;
}

/**
 * memory — enforces the full visibility model from memories.ts canViewMemory:
 *
 *  - owner always allowed
 *  - state must be "published"
 *  - "only_me"    → deny for non-owner
 *  - "public"     → allow (+ block check)
 *  - "friends_only" → mutual follow required
 *  - "trip_crew"  → viewer and owner on the crew of its trip (acceptedCrewOfTrip)
 *  - "circle_only" → circle membership required
 *  - "custom"     → must be in allowed_user_ids, not in hidden_user_ids
 */
async function verifyMemoryStampAccess(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  viewerId: string, entityId: string, res: any,
): Promise<boolean> {
  const { data, error } = await sc
    .from("memories")
    .select("id, owner_id, state, visibility, trip_id, allowed_user_ids, hidden_user_ids")
    .eq("id", entityId)
    .maybeSingle();
  if (error) { sendError(res, "db_error", error.message); return false; }
  if (!data) { sendError(res, "not_found", "Memory not found"); return false; }

  const mem = data as {
    id: string; owner_id: string | null; state: string | null;
    visibility: string | null; trip_id: string | null;
    allowed_user_ids: string[] | null; hidden_user_ids: string[] | null;
  };

  // Owner can always stamp their own memory.
  if (mem.owner_id === viewerId) return true;

  // Must be published.
  if (mem.state !== "published") {
    sendError(res, "not_found", "Memory not found"); return false;
  }

  // Block check (both directions) for non-owner viewers.
  const ownerId = mem.owner_id ?? "";
  if (ownerId && !(await noBlock(sc, viewerId, ownerId))) {
    sendError(res, "not_found", "Memory not found"); return false;
  }
  if ((await refusedOwners(sc, viewerId, [ownerId], undefined, "memory stamp")).size > 0) { sendError(res, "not_found", "Memory not found"); return false; } // the owner's account
  const vis = mem.visibility ?? "only_me";

  if (vis === "only_me") { sendError(res, "not_found", "Memory not found"); return false; }
  if (vis === "public")  return true;

  if (vis === "custom") {
    const allowed: string[] = mem.allowed_user_ids ?? [];
    const hidden: string[] = mem.hidden_user_ids ?? [];
    if (hidden.includes(viewerId)) { sendError(res, "not_found", "Memory not found"); return false; }
    if (allowed.includes(viewerId)) return true;
    sendError(res, "not_found", "Memory not found"); return false;
  }

  if (vis === "friends_only") {
    // Both must follow each other (mutual friendship).
    const [{ data: fwd }, { data: rev }] = await Promise.all([
      sc.from("user_follows").select("following_id")
        .eq("follower_id", ownerId).eq("following_id", viewerId).maybeSingle(),
      sc.from("user_follows").select("follower_id")
        .eq("follower_id", viewerId).eq("following_id", ownerId).maybeSingle(),
    ]);
    if (!fwd || !rev) { sendError(res, "not_found", "Memory not found"); return false; }
    return true;
  }

  if (vis === "trip_crew") {
    if (!mem.trip_id) { sendError(res, "not_found", "Memory not found"); return false; }
    // The crew the page of the memory asks: the viewer and the owner are both on it,
    // and the record of an ended trip is no crew. Unreadable: not found, as there.
    const crew = await acceptedCrewOfTrip(sc, mem.trip_id);
    if (!crew.ok || !crew.ids.has(viewerId) || !crew.ids.has(ownerId)) { sendError(res, "not_found", "Memory not found"); return false; }
    return true;
  }

  if (vis === "circle_only") {
    const { data: circle } = await sc
      .from("circle_memberships").select("other_id")
      .eq("user_id", ownerId).eq("other_id", viewerId).maybeSingle();
    if (!circle) { sendError(res, "not_found", "Memory not found"); return false; }
    return true;
  }

  // Unknown visibility → deny.
  sendError(res, "not_found", "Memory not found"); return false;
}

// ── POST /api/stamps ──────────────────────────────────────────────────────────
// Stamp an entity. Idempotent — re-stamping the same entity is a silent 200.

router.post(
  "/stamps",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { user, client } = auth;

    const sc = getServiceClient();
    if (!sc) {
      sendError(res, "server_not_configured", "Service client unavailable");
      return;
    }

    const parsed = stampBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(
        res,
        "invalid_payload",
        parsed.error.issues[0]?.message ?? "Invalid payload",
      );
      return;
    }
    const { entityType, entityId } = parsed.data as {
      entityType: StampableEntityType;
      entityId: string;
    };

    const keptAs = await stampTypeFor(sc, client, user.id, entityType, entityId, res);
    if (!keptAs) return;

    try {
      // Check whether this person already has a stamp on the entity BEFORE the upsert so we know whether to fire the Compass signal.
      //
      // We must not fire linkOutcomeSignal for pre-existing rows:
      //   • migrated_from IS NOT NULL → row was bulk-inserted from a legacy like
      //     table (posts_likes / media_likes / post_reactions) during the
      //     2049_content_stamps migration.  The old /posts/:id/like endpoint
      //     already fired the "liked" outcome signal; re-firing here would
      //     double-count the signal in the intelligence graph and inflate
      //     affinity scores for early-adopter content.
      //   • migrated_from IS NULL but row exists → the stamp was recorded
      //     previously via this endpoint; the signal was already fired then.
      //
      // Only a genuinely new stamp (no prior row) should produce a signal.
      // A post's stamp from Watch and from its own page is one stamp, so one signal.
      const priorStamp = await hasStamp(sc, user.id, keptAs, entityId);

      const result = await stampEntity(sc, user.id, keptAs, entityId);

      // Fire the outcome signal only for new stamps — not re-stamps or
      // migrated legacy-like rows.
      if (!priorStamp) {
        void linkOutcomeSignal(sc, user.id, entityId, "liked", "route:content_stamp");
      }

      res.status(200).json(result);
    } catch (err: any) {
      req.log.error({ err }, "content_stamp insert failed");
      sendError(res, "db_error", err?.message ?? "Failed to stamp");
    }
  }),
);

// ── DELETE /api/stamps/:entityType/:entityId ──────────────────────────────────
// Remove a stamp. Idempotent — removing a non-existent stamp is a silent 200.
// No entity-existence check: the original unlike endpoints allowed removal
// even when the entity was no longer accessible.

router.delete(
  "/stamps/:entityType/:entityId",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { user } = auth;

    const sc = getServiceClient();
    if (!sc) {
      sendError(res, "server_not_configured", "Service client unavailable");
      return;
    }

    const { entityType, entityId } = req.params;

    if (!(STAMPABLE_TYPES as readonly string[]).includes(entityType)) {
      sendError(res, "invalid_payload", `Unknown entity type: ${entityType}`);
      return;
    }
    if (!UUID_RE.test(entityId)) {
      sendError(res, "invalid_payload", "entityId must be a valid UUID");
      return;
    }

    try {
      const result = await unstampEntity(
        sc,
        user.id,
        entityType as StampableEntityType,
        entityId,
      );
      res.status(200).json(result);
    } catch (err: any) {
      req.log.error({ err }, "content_stamp delete failed");
      sendError(res, "db_error", err?.message ?? "Failed to remove stamp");
    }
  }),
);

// ── GET /api/stamps/state/:entityType/:entityId ───────────────────────────────
// The count and the caller's own stamp, as POST and DELETE answer them: for a
// page whose own answer carries neither, and to learn what became of a stamp
// whose answer was lost. Under /state because /stamps/profile/:username and its
// like are the passport's. What cannot be read is said, never 0 or "not stamped".

router.get(
  "/stamps/state/:entityType/:entityId",
  asyncHandler(async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { user, client } = auth;

    const sc = getServiceClient();
    if (!sc) {
      sendError(res, "server_not_configured", "Service client unavailable");
      return;
    }

    const parsed = stampBodySchema.safeParse(req.params);
    if (!parsed.success) {
      sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid stamp address");
      return;
    }
    const entityId = parsed.data.entityId;
    const keptAs = await stampTypeFor(sc, client, user.id, parsed.data.entityType as StampableEntityType, entityId, res);
    if (!keptAs) return;

    const { ownUnavailable, ...state } = await getStampState(sc, user.id, keptAs, entityId);
    if (ownUnavailable) {
      sendError(res, "degraded_unavailable", "We could not check your stamp right now. Please try again shortly.");
      return;
    }
    res.status(200).json(state);
  }),
);

/**
 * May this person stamp this entity, and under which type is the stamp kept? A
 * media item that is a post answers 'post': it has one stamp per person, in
 * Watch and on its own page (lib/postStamps.ts). Answers and returns null when
 * they may not. Reading the state asks the same, so a count tells nobody about
 * an item that is closed to them.
 */
async function stampTypeFor(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  client: any, userId: string,
  entityType: StampableEntityType, entityId: string, res: any,
): Promise<StampableEntityType | null> {
  // Per-entity access control. Each supported type has a guard proportional
  // to its privacy model. Types with no user owner (place, hotel, restaurant,
  // destination, guide) are public-readable — no block check needed.
  if (entityType === "post") {
    const ok = await verifyPostStampAccess(sc, client, userId, entityId, res);
    if (!ok) return null;
  } else if (entityType === "media") {
    return verifyMediaStampAccess(sc, client, userId, entityId, res);
  } else if (entityType === "gem") {
    const ok = await verifyGemStampAccess(sc, userId, entityId, res);
    if (!ok) return null;
  } else if (entityType === "event") {
    const ok = await verifyEventStampAccess(sc, userId, entityId, res);
    if (!ok) return null;
  } else if (entityType === "trip") {
    const ok = await verifyTripStampAccess(sc, userId, entityId, res);
    if (!ok) return null;
  } else if (entityType === "profile") {
    const ok = await verifyProfileStampAccess(sc, userId, entityId, res);
    if (!ok) return null;
  } else if (entityType === "buddy_profile") {
    const ok = await verifyBuddyProfileStampAccess(sc, userId, entityId, res);
    if (!ok) return null;
  } else if (entityType === "memory") {
    const ok = await verifyMemoryStampAccess(sc, userId, entityId, res);
    if (!ok) return null;
  } else if (
    entityType === "place" ||
    entityType === "guide" ||
    entityType === "hotel" ||
    entityType === "restaurant" ||
    entityType === "destination"
  ) {
    // Public/canonical entities — no user-owner block check needed.
    // Existence is validated implicitly: a stampEntity upsert on a
    // non-existent UUID still succeeds (no FK on entity_id) and is
    // harmless (orphaned stamps are invisible in feed/profile queries).
  } else {
    // Exhaustive guard: STAMPABLE_TYPES drives the zod schema so this
    // branch can only be reached if a type is added to the enum but not
    // wired here — fail closed to surface the gap quickly in tests.
    sendError(res, "invalid_payload", `Stamping ${entityType} entities is not yet supported via this endpoint`);
    return null;
  }
  return entityType;
}

export default router;

import { refusedOwners } from "../lib/contentOwnerAccounts.js";

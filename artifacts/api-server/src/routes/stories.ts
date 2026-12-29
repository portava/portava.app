/**
 * Stories routes
 *
 * POST   /stories                       — create story (auto-sets expires_at = +24h); a retry returns the original (4410). POST /stories/publication/cancel settles an unconfirmed one
 * GET    /stories/feed                  — active stories from followed/crew/circle (grouped by owner)
 * GET    /stories/:id                   — get story (privacy + block + expiry gated); records view
 * DELETE /stories/:id                   — owner soft-delete
 * POST   /stories/:id/react             — upsert an emoji reaction
 * POST   /stories/:id/reply             — send a private reply
 * GET    /stories/:id/viewers           — owner-only viewer list
 * POST   /stories/:id/save-to-highlight — owner-only; saves story as a Highlight
 *        (only when the Story's audience maps faithfully onto a Highlight
 *        visibility — otherwise 409 not_promotable and the Story is untouched)
 */

import { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { z } from "zod";
import { requireUser, sendError, isAcceptedMembership as isAcceptedMembershipRow } from "../lib/http.js"; import { dispatchMemoryCommand } from "../services/memory/MemoryDomainService.js"; import { readMemoryCommandEnvelope, sendMemoryCommandRejection } from "../lib/memoryCommandBus.js"; // census H155/H156: save-to-highlight crosses the §17 boundary (one line, so no cited line moves)
import { getServiceClient } from "../lib/supabase.js";
import { nameVisibilitySet } from "../lib/publicIdentity.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
import { appStorageUrlInfo } from "../lib/mediaUrl.js"; import { withoutPlaceWhileThere } from "../lib/delayedPosting.js";
import { ownerFromPath } from "../lib/mediaAccess.js"; import { answerPublication, cancelStoryPublication, pickColumns } from "../services/stories/storyPublication.js";
import { excludesStoryViewer, resolveHighlightVisibilityForStory, PROMOTABLE_STORY_VISIBILITIES } from "../lib/storyHighlightVisibility.js";
import { isBlockedBetween } from "../lib/blockGuard.js";
import { readBlockExclusions, isExcluded, sendExclusionsUnavailable } from "../lib/exclusionSet.js";

const router = Router();
const UUID_RE = /^[0-9a-f-]{36}$/i;
function isUuid(s: string) { return UUID_RE.test(s); }

// ── Visibility types ──────────────────────────────────────────────────────────

const STORY_VISIBILITY = ["public", "friends_only", "close_friends", "trip_crew", "circle_only", "custom"] as const;
type StoryVisibility = (typeof STORY_VISIBILITY)[number];

const STORY_STATES = ["active", "expired", "saved", "deleted", "removed"] as const;

// ── Helpers ───────────────────────────────────────────────────────────────────

async function storiesEnabled(sc: any): Promise<boolean> {
  return isFlagEnabled(sc, "stories_enabled").catch(() => true);
}

/* ============================================================================
 * Trip crew — the API's definition, not a local approximation.
 *
 * checkStoryAccess's trip_crew branch and /stories/feed both computed "shares a
 * trip" as
 *
 *     trip_members WHERE role IN ('owner','member')     -- and nothing else
 *
 * That is not what this API means by a trip member. lib/http.ts
 * requireTripMember — the definition of record — accepts a viewer when a
 * trip_members row exists with
 *     role IN ('owner','co_host','member','viewer')
 *     AND (status IS NULL OR status = 'accepted')
 * and, when NO row exists, when trips.owner_id is the viewer. trip_members
 * encodes "pending" in TWO columns — the legacy role='invited' and the current
 * status='invited' — so a predicate reading only one of them is defective in
 * both directions at once:
 *
 *   FAIL-OPEN   role='member', status='invited' (a PENDING invitee) and
 *               role='member', status='removed' (REMOVED from the trip) both
 *               passed, so someone who never joined a trip, or was thrown off
 *               it, read the trip_crew Stories of everyone on it.
 *   FAIL-CLOSED co_host and viewer are accepted crew everywhere else and were
 *               omitted; a trip owner holding no trip_members row was omitted.
 *
 * This is the same defect migration 2530 repaired in the RLS policy behind
 * highlights (highlights_select_active), and the same one routes/highlights.ts
 * fixed app-side in sharesAcceptedTrip. Stories carried it untouched. The rule
 * uses the same membership predicate as the Trips owner in lib/http.ts.
 *
 * FAIL CLOSED. supabase-js RESOLVES on a database error, so an unchecked
 * `.data` reads as an empty result. Every read below checks `.error` and
 * returns { ok: false }; callers withhold rather than serve on the strength of
 * a lookup that did not happen.
 * ============================================================================ */
type CrewRead = { ok: true; ids: Set<string> } | { ok: false; error: unknown };

/**
 * The accepted crew of `tripId` — accepted trip_members rows, plus the
 * trips.owner_id fallback when the owner holds no row (requireTripMember's own
 * rule: the row wins when one exists, so an owner whose row says
 * status='removed' is NOT crew).
 */
async function acceptedCrewOfTrip(sc: any, tripId: string): Promise<CrewRead> {
  const crews = await acceptedCrews(sc, [tripId]);
  return crews.ok ? { ok: true, ids: crews.byTrip.get(tripId) ?? new Set() } : crews;
}

/** The trips `userId` is accepted crew of, owner fallback included. */
async function acceptedTripsOfUser(sc: any, userId: string): Promise<CrewRead> {
  const [rows, owned] = await Promise.all([
    sc.from("trip_members").select("trip_id, role, status").eq("user_id", userId),
    sc.from("trips").select("id").eq("owner_id", userId),
  ]);
  if (rows.error) return { ok: false, error: rows.error };
  if (owned.error) return { ok: false, error: owned.error };
  const rowTrips = new Set<string>();
  const ids = new Set<string>();
  for (const r of (rows.data ?? []) as any[]) {
    rowTrips.add(r.trip_id as string);
    if (isAcceptedMembershipRow(r)) ids.add(r.trip_id as string);
  }
  for (const t of (owned.data ?? []) as any[]) {
    if (!rowTrips.has(t.id as string)) ids.add(t.id as string);
  }
  return { ok: true, ids };
}

/**
 * A single gate read: it either produced a verdict, or it could not be
 * performed. The second case is NOT "denied" — see checkStoryAccess.
 */
type GateRead = { ok: true; allowed: boolean } | { ok: false; error: unknown };

/**
 * Returns true if viewerId is on owner's close_friends list.
 *
 * `Boolean(data)` read a resolved DB error as "not a close friend": the deny
 * was right, but nothing anywhere could tell that answer apart from a real one,
 * which is the entry this file carries on the unchecked-reads ledger.
 */
async function isCloseFriend(sc: any, ownerId: string, viewerId: string): Promise<GateRead> {
  const { data, error } = await sc
    .from("close_friends")
    .select("friend_user_id")
    .eq("owner_id", ownerId)
    .eq("friend_user_id", viewerId)
    .maybeSingle();
  if (error) return { ok: false, error };
  return { ok: true, allowed: Boolean(data) };
}

/**
 * Returns true if viewerId is blocked by ownerId or vice-versa.
 *
 * FAIL-CLOSED, shape 1 (lib/exclusionSet.ts): this gates ONE interaction — may
 * this viewer read/view/react to this ONE story — so an unreadable `blocks`
 * table denies that story and nothing else. checkStoryAccess turns the true
 * into "not_found", which is exactly what a real block produces.
 *
 * `Boolean(r1.data || r2.data)` read a resolved DB error as "not blocked" on
 * BOTH halves at once, which is the fail-open shape the unchecked-reads ledger
 * recorded for this pair of reads.
 */
async function isBlocked(sc: any, a: string, b: string): Promise<boolean> {
  return isBlockedBetween(sc, a, b);
}

/**
 * The verdict on ONE story for ONE viewer.
 *
 * `denied` and `undecidable` both withhold the story, and both send the same
 * 404 — a 503 here would tell an unauthorized caller that the id names a live
 * story, which a 404 does not, and a single ephemeral story is not worth that
 * disclosure. They are still different facts, so they are different values and
 * the route LOGS the second. This is the same convention routes/highlights.ts
 * settled on for its own single-highlight gate: identical response, one log
 * line apart.
 *
 * (The LISTING surfaces do not have that tension and do not use this: an
 * unreadable gate there would state "this person has no stories", so
 * /stories/feed refuses with degraded_unavailable instead. See there.)
 */
type StoryAccess =
  | { allowed: true }
  | { allowed: false; reason: "denied" }
  | { allowed: false; reason: "undecidable"; error: unknown };

const ALLOW: StoryAccess = { allowed: true };
const DENY: StoryAccess = { allowed: false, reason: "denied" };
const undecidable = (error: unknown): StoryAccess => ({ allowed: false, reason: "undecidable", error });

/**
 * Resolves whether viewerId can read a story row.
 * Callers must have already confirmed state = 'active' and expiry not passed.
 *
 * Every gate read below binds and inspects `.error`. supabase-js RESOLVES on a
 * database error, so the old `Boolean(data)` / `(fwd.data && back.data)` forms
 * turned an unreadable follow graph, circle or crew into a confident "not
 * permitted" that nothing could distinguish from the real thing — the six
 * entries this file carries on the unchecked-reads ledger.
 */
export async function checkStoryAccess(sc: any, story: any, viewerId: string): Promise<StoryAccess> {
  if (viewerId === story.owner_id) return ALLOW;

  if (excludesStoryViewer(story, viewerId) || await isBlocked(sc, story.owner_id, viewerId)) return DENY;
  const closed = (await refusedOwners(sc, viewerId, [story.owner_id], undefined, "story")).get(story.owner_id); if (closed) return closed === "owner_unreadable" ? undecidable({ code: closed, message: "the account of the owner could not be read" }) : DENY; // the owner's account
  const vis: StoryVisibility = story.visibility;

  // A legacy close-friends flag can narrow an audience, never widen it.
  if (vis === "close_friends" || story.close_friends_only) {
    const r = await isCloseFriend(sc, story.owner_id, viewerId);
    if (!r.ok) return undecidable(r.error);
    if (!r.allowed) return DENY;
    if (vis === "close_friends") return ALLOW;
  }
  if (vis === "public") return ALLOW;

  if (vis === "friends_only") {
    const [fwd, back] = await Promise.all([
      sc.from("user_follows").select("following_id").eq("follower_id", story.owner_id).eq("following_id", viewerId).maybeSingle(),
      sc.from("user_follows").select("following_id").eq("follower_id", viewerId).eq("following_id", story.owner_id).maybeSingle(),
    ]);
    if (fwd.error || back.error) return undecidable(fwd.error ?? back.error);
    return (fwd.data && back.data) ? ALLOW : DENY;
  }

  if (vis === "circle_only") {
    const { data, error } = await sc
      .from("circle_memberships")
      .select("other_id")
      .eq("user_id", story.owner_id)
      .eq("other_id", viewerId)
      .maybeSingle();
    if (error) return undecidable(error);
    return data ? ALLOW : DENY;
  }

  if (vis === "trip_crew") {
    if (!story.trip_id) return DENY;
    // requireTripMember's rule, applied to BOTH people on the trip — see the
    // header above acceptedCrewOfTrip. The two self-joins this replaces read
    // `role IN ('owner','member')` and ignored `status` entirely, so a pending
    // invitee and a removed member were both admitted, and a co_host, a viewer
    // and a trip owner holding no row were all denied.
    const crew = await acceptedCrewOfTrip(sc, story.trip_id);
    if (!crew.ok) return undecidable(crew.error);
    return (crew.ids.has(viewerId) && crew.ids.has(story.owner_id)) ? ALLOW : DENY;
  }

  if (vis === "custom") {
    return Array.isArray(story.allowed_user_ids) && story.allowed_user_ids.includes(viewerId) ? ALLOW : DENY;
  }

  return DENY;
}

/**
 * The four single-story routes answer a withheld story identically; only the
 * log differs. One helper so a new route cannot forget the log line.
 */
function denyStory(req: any, res: any, access: StoryAccess, storyId: string): void {
  if (!access.allowed && access.reason === "undecidable") {
    req.log.error(
      { err: (access as any).error, storyId },
      "stories: visibility gate lookup failed — withholding story (reported as not_found)",
    );
  }
  sendError(res, "not_found", "Story not found");
}

// Columns returned for a story (no sensitive internal data)
export const STORY_COLS = "id, owner_id, media_url, media_type, caption, visibility, close_friends_only, trip_id, event_id, place_id, expires_at, saved_to_highlight_id, state, hide_viewer_list, created_at, allowed_user_ids, hidden_user_ids";

// ── POST /stories — create ────────────────────────────────────────────────────

// The full audience is needed for authorization, but only the author can
// inspect their allow and hide lists. Never include them on a viewer card.
function storyForReader(row: Record<string, any>, viewer: string) {
  if (row.owner_id === viewer) return row;
  const { allowed_user_ids: _allowed, hidden_user_ids: _hidden, ...visible } = row;
  return visible;
}

const createStorySchema = z.object({
  mediaUrl:       z.string().min(1, "mediaUrl is required"),
  mediaType:      z.string().min(1),
  caption:        z.string().max(1000).nullable().optional(),
  visibility:     z.enum(STORY_VISIBILITY).default("public"),
  allowedUserIds: z.array(z.string().uuid()).optional().default([]),
  hiddenUserIds:  z.array(z.string().uuid()).optional().default([]),
  closeFriendsOnly: z.boolean().optional().default(false),
  tripId:         z.string().uuid().nullable().optional(),
  eventId:        z.string().uuid().nullable().optional(),
  placeId:        z.string().max(200).nullable().optional(), showPlaceNow: z.boolean().optional(), // lib/delayedPosting
  hideViewerList: z.boolean().optional().default(false), operationId: z.string().uuid().optional(), // one share across retries; app versions before 4410 send none
});

router.post("/stories", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!(await storiesEnabled(sc))) { sendError(res, "feature_disabled", "Stories are not enabled"); return; }

  const parsed = createStorySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const d = await withoutPlaceWhileThere(sc, user.id, parsed.data);

  /**
   * mediaUrl must be OUR storage, and must be an object THIS user uploaded.
   *
   * The first half is the guard routes/events.ts:5347 and routes/messaging.ts:2016
   * already carry — same helper, same error string. This create path is the
   * sibling that never got it: createStorySchema types mediaUrl as
   * z.string().min(1) and the insert below wrote it through untouched, so any
   * client string became a story's media (external host, tracker, SSRF-on-render).
   *
   * The second half is new, and is what the first half alone does not buy.
   * appStorageUrlInfo proves the bytes are ours; it says nothing about WHOSE.
   * lib/mediaAccess.ts branch 3d resolves story media by looking the story up
   * BY media_url and returning `story.visibility === "public"`, so a public
   * story aimed at another user's object key published that user's bytes on the
   * pointing story's own say-so. Both ends are closed: this stops the row being
   * written, 3d stops an already-written row being served.
   *
   * This cannot reject a legitimate story. Stories upload through
   * POST /api/media/upload (routes/posts.ts:75), which builds
   * `${user.id}/${Date.now()}.${ext}` under post-media (posts.ts:172-173) and
   * returns it as the bare key `post-media/<uid>/<ts>.<ext>` (posts.ts:216) —
   * a uid-first path that ownerFromPath already reads, in a bucket
   * appStorageUrlInfo already allows. No client builds a story path, so there
   * is no client convention to drift from.
   */
  const mediaRef = appStorageUrlInfo(d.mediaUrl);
  if (!mediaRef) {
    sendError(res, "invalid_payload", "mediaUrl must be an uploaded app media URL (use /api/media/upload first)");
    return;
  }
  if (ownerFromPath(mediaRef.path) !== user.id) {
    sendError(res, "invalid_payload", "mediaUrl must be media you uploaded");
    return;
  }

  if (d.visibility === "trip_crew" && !d.tripId) {
    sendError(res, "invalid_payload", "Choose a trip before sharing with its crew.");
    return;
  }
  if (d.tripId) {
    const crew = await acceptedCrewOfTrip(sc, d.tripId);
    if (!crew.ok) { sendError(res, "degraded_unavailable", "Trip membership could not be verified."); return; }
    if (!crew.ids.has(user.id)) { sendError(res, "forbidden", "You must be a member of this trip."); return; }
  }

  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  const row = {
      owner_id:           user.id,
      media_url:          d.mediaUrl,
      media_type:         d.mediaType,
      caption:            d.caption ?? null,
      visibility:         d.visibility,
      allowed_user_ids:   d.allowedUserIds,
      hidden_user_ids:    d.hiddenUserIds,
      close_friends_only: d.closeFriendsOnly,
      trip_id:            d.tripId ?? null,
      event_id:           d.eventId ?? null,
      place_id:           d.placeId ?? null,
      hide_viewer_list:   d.hideViewerList,
      expires_at:         expiresAt,
      state:              "active",
  };
  // Install 4399 and then 4410 before this API. An unverified 4410 blocks all clients.
  // Only a missing RPC after readiness passes permits the old insert for an app without an operation ID.
  if (await answerPublication(res, sc, user.id, d.operationId ?? null, mediaRef, row, STORY_COLS)) return;
  const { data, error } = await client.from("stories").insert(row).select(STORY_COLS).single();

  if (error) {
    req.log.error({ err: error }, "Failed to create story");
    sendError(res, "db_error", error.message);
    return;
  }

  res.status(201).json({ ...(data as any), viewCount: 0 });
}));

// ── GET /stories/feed — active stories feed ───────────────────────────────────

router.get("/stories/feed", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!(await storiesEnabled(sc))) { sendError(res, "feature_disabled", "Stories are not enabled"); return; }

  const limit = Math.min(Number(req.query.limit ?? 50), 100);
  const now = new Date().toISOString();

  // Get blocks in both directions.
  //
  // FAIL-CLOSED, shape 3 (lib/exclusionSet.ts): every story in this feed
  // belongs to somebody other than the viewer, so the block set scopes the
  // entire response and there is no narrower part left to serve. `users: []`
  // would be a false statement — the client renders "no stories" and the viewer
  // believes it — so this refuses with `degraded_unavailable` (503, retryable),
  // the code for "the check could not be performed", and the client retries.
  //
  // `(blockedByMe.data ?? [])` turned a resolved DB error into an empty block
  // set and the feed served stories from blocked owners.
  const blockedIds = await readBlockExclusions(sc, user.id);
  if (!blockedIds.ok) {
    sendExclusionsUnavailable(req, res, blockedIds, "stories/feed");
    return;
  }

  // Resolve viewer context: follows (both directions), trips, circle memberships,
  // close-friends membership.
  //
  // "YOU HAVE NO STORIES" IS A CLAIM ABOUT OTHER PEOPLE'S LIVES, AND IT MUST BE
  // TRUE. Every one of these four reads decides WHO can appear in this feed at
  // all: candidateOwners below is built from the follow graph, the trip crew and
  // the circle, and if it comes out empty the handler returns `{ users: [] }`
  // and the client renders "no stories". supabase-js RESOLVES on a database
  // error, so `(followRows.data ?? [])` on an unreadable user_follows produced
  // exactly that empty set — a whole feed silently reported as "nobody you
  // follow has posted", from four lookups that never happened. The fifth
  // (close_friends) does not choose candidates but decides the close_friends
  // rung, so an error there silently hides a subset instead of all of it.
  //
  // FAIL-CLOSED, shape 3 (lib/exclusionSet.ts), exactly as the block read
  // directly above already does in this same handler: the failure scopes the
  // whole response and there is no narrower part left to serve honestly, so it
  // refuses with degraded_unavailable (503, retryable) rather than stating
  // something false and letting the client believe it.
  const [followRows, followerRows, tripMembership, circleMemberRows, closeFriendOfRows] = await Promise.all([
    sc.from("user_follows").select("following_id").eq("follower_id", user.id),
    sc.from("user_follows").select("follower_id").eq("following_id", user.id),
    // requireTripMember's rule, not `role IN ('owner','member')` — see the
    // header above acceptedCrewOfTrip. The old predicate put the viewer's
    // PENDING and REMOVED trips into this list.
    acceptedTripsOfUser(sc, user.id),
    sc.from("circle_memberships").select("user_id").eq("other_id", user.id),
    sc.from("close_friends").select("owner_id").eq("friend_user_id", user.id),
  ]);

  const contextErr =
    followRows.error ?? followerRows.error ??
    (tripMembership.ok ? null : (tripMembership as { error: unknown }).error) ??
    circleMemberRows.error ?? closeFriendOfRows.error;
  if (contextErr) {
    req.log.error({ err: contextErr, viewerId: user.id },
      "stories/feed: viewer context unreadable — refusing rather than reporting an empty feed");
    sendError(res, "degraded_unavailable", "We could not load your stories feed. Please try again.");
    return;
  }

  const followingIds = new Set<string>((followRows.data ?? []).map((r: any) => r.following_id as string));
  // followerIds: users who follow the viewer back (needed for mutual-follow / friends_only check)
  const followerIds = new Set<string>((followerRows.data ?? []).map((r: any) => r.follower_id as string));
  const viewerTripIds = [...(tripMembership as { ids: Set<string> }).ids];
  const circleOwnerIds = new Set<string>((circleMemberRows.data ?? []).map((r: any) => r.user_id as string));
  const closeFriendOfOwnerIds = new Set<string>((closeFriendOfRows.data ?? []).map((r: any) => r.owner_id as string));

  // Get trip member IDs for shared trips (for trip_crew visibility).
  // Accepted crew only, owner fallback included, and an unreadable crew refuses
  // for the same reason as the context reads above.
  const crews = await acceptedCrews(sc, viewerTripIds);
  if (!crews.ok) {
    req.log.error({ err: crews.error, viewerId: user.id }, "stories/feed: trip crew unreadable");
    sendError(res, "degraded_unavailable", "We could not load your stories feed. Please try again.");
    return;
  }
  // The union only finds candidate authors. Each story still needs its own trip.
  const tripCrewIds = new Set<string>();
  for (const ids of crews.byTrip.values()) {
    if (ids.has(user.id)) for (const uid of ids) if (uid !== user.id) tripCrewIds.add(uid);
  }

  // Fetch active stories from relevant users — over-fetch then filter
  const candidateOwners = [...new Set([...followingIds, ...tripCrewIds, ...circleOwnerIds])];
  if (candidateOwners.length === 0) {
    res.status(200).json({ users: [] });
    return;
  }

  const { data: storyRows, error } = await readFirstByIds(candidateOwners, (part) => sc
    .from("stories")
    .select(STORY_COLS)
    .in("owner_id", part)
    .eq("state", "active")
    .gt("expires_at", now),
    // The newest of all of them, however many reads it takes to name them.
    { order: [{ column: "created_at", ascending: false }], limit: limit * 5 });

  if (error) {
    req.log.error({ err: error }, "Failed to load story feed");
    sendError(res, "db_error", error.message);
    return;
  }

  // Filter by blocks + visibility
  const admitted = (storyRows ?? []).filter((s: any) => {
    if (isExcluded(blockedIds, s.owner_id as string)) return false;
    if (s.owner_id === user.id) return true;
    if (excludesStoryViewer(s, user.id)) return false;
    const vis: StoryVisibility = s.visibility;
    if ((vis === "close_friends" || s.close_friends_only) && !closeFriendOfOwnerIds.has(s.owner_id)) return false;
    if (vis === "public" || vis === "close_friends") return true;
    // friends_only = mutual follow: viewer follows owner AND owner follows viewer back
    if (vis === "friends_only") return followingIds.has(s.owner_id as string) && followerIds.has(s.owner_id as string);
    if (vis === "circle_only") return circleOwnerIds.has(s.owner_id as string);
    if (vis === "trip_crew") {
      const crew = crews.byTrip.get(s.trip_id);
      return !!crew && crew.has(user.id) && crew.has(s.owner_id);
    }
    if (vis === "custom") {
      return Array.isArray(s.allowed_user_ids) && s.allowed_user_ids.includes(user.id);
    }
    return false;
  }); const owners = await askOwners(sc, user.id, admitted.map((s: any) => s.owner_id as string), req.log, "stories/feed"); // each owner's account, in one read
  if (owners.unreadable) { sendError(res, "degraded_unavailable", "We could not load your stories feed. Please try again."); return; } const visible = admitted.filter((s: any) => owners.isOpen(s.owner_id));
  // Group by owner
  const ownerMap = new Map<string, any[]>();
  for (const s of visible) {
    const key = s.owner_id as string;
    if (!ownerMap.has(key)) ownerMap.set(key, []);
    ownerMap.get(key)!.push(s);
  }

  if (ownerMap.size === 0) { res.status(200).json({ users: [] }); return; }

  const ownerIds = [...ownerMap.keys()];

  // Fetch view states + author profiles
  const allStoryIds = visible.map((s: any) => s.id as string);
  const [viewedRows, profileRows] = await Promise.all([
    readByIds(allStoryIds, (part) => sc.from("story_views").select("story_id").eq("viewer_id", user.id).in("story_id", part)),
    readByIds(ownerIds, (part) => sc.from("profiles").select("id, handle, name, avatar_url, verified").in("id", part)),
  ]); if (profileRows.error) { req.log.error({ err: profileRows.error, viewerId: user.id }, "stories/feed: authors unreadable"); sendError(res, "degraded_unavailable", "We could not load your stories feed. Please try again."); return; } const failed = new FailedSources(req.log, "stories/feed"); if (viewedRows.error) failed.note("story_views", viewedRows.error); // then "seen" is not known, and the answer names what is missing

  const viewedSet = new Set<string>((viewedRows.data ?? []).map((r: any) => r.story_id as string));
  const allowedNames = await nameVisibilitySet(sc, ownerIds);
  const profileMap: Record<string, any> = {};
  for (const p of profileRows.data ?? []) {
    const nameAllowed = (p as any).id === user.id || allowedNames.has((p as any).id as string);
    profileMap[(p as any).id] = { id: (p as any).id, handle: (p as any).handle, name: nameAllowed ? (p as any).name : null, avatarUrl: (p as any).avatar_url ?? null, verified: (p as any).verified ?? false };
  }

  const users = ownerIds.slice(0, limit).map((ownerId) => {
    const stories = (ownerMap.get(ownerId) ?? []).map((s: any) => ({
      ...storyForReader(s, user.id),
      viewedByMe: viewedRows.error ? null : viewedSet.has(s.id),
    }));
    return {
      userId: ownerId,
      ...profileMap[ownerId],
      stories,
      hasUnviewed: stories.some((s: any) => !s.viewedByMe),
    };
  });

  res.status(200).json({ users, ...failed.body() });
}));

// ── GET /stories/:id — get single story ──────────────────────────────────────

router.get("/stories/:id", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid story id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // An unreadable `stories` table is not a missing story. supabase-js RESOLVES
  // on a DB error, so `const { data: story }` bound null and every one of these
  // handlers answered a table outage with "Story not found" — a statement about
  // the owner's content made from a lookup that never happened. §28.11.
  //
  // Who may open it is decided once, in readStoryFor (foot of file): a report of
  // a story is taken on the same answer, so the two cannot come apart.
  const view = await readStoryFor(sc, user.id, id);

  if (!view.ok && view.reason === "unreadable") {
    req.log.error({ err: view.error, storyId: id }, "stories: story read failed");
    sendError(res, "db_error", view.error.message);
    return;
  }
  if (!view.ok && view.reason === "refused") {
    denyStory(req, res, view.access, id);
    return;
  }
  // Missing, not active any more, or its time is over: one answer.
  if (!view.ok) { sendError(res, "not_found", "Story not found"); return; }
  const { story } = view;

  // A missing receipt must not mark this story seen. A failed view write
  // still leaves the already-authorized content readable.
  let viewedByMe = false;
  if (user.id !== (story as any).owner_id) {
    try {
      const result = await sc.from("story_views")
        .upsert({ story_id: id, viewer_id: user.id, viewed_at: new Date().toISOString() }, { onConflict: "story_id,viewer_id" });
      viewedByMe = result?.error === null;
    } catch { viewedByMe = false; }
    if (!viewedByMe) req.log.warn("story view write unconfirmed");
  }

  // Get view count for owner
  let viewCount = 0;
  if (user.id === (story as any).owner_id) {
    const { count } = await sc.from("story_views").select("story_id", { count: "exact", head: true }).eq("story_id", id);
    viewCount = count ?? 0;
  }

  res.status(200).json({ ...storyForReader(story, user.id), viewCount, viewedByMe });
}));

// ── DELETE /stories/:id — soft-delete ────────────────────────────────────────

router.delete("/stories/:id", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid story id"); return; }

  const { data: story, error: storyErr } = await client
    .from("stories")
    .select("id, owner_id, state")
    .eq("id", id)
    .maybeSingle();

  if (storyErr) {
    req.log.error({ err: storyErr, storyId: id }, "stories: delete pre-read failed");
    sendError(res, "db_error", storyErr.message);
    return;
  }
  if (!story) { sendError(res, "not_found", "Story not found"); return; }
  if ((story as any).owner_id !== user.id) { sendError(res, "forbidden", "Only the owner can delete this story"); return; } if ((story as any).state === "removed") { sendError(res, "forbidden", "This story was removed and can no longer be changed", { exposeDetail: true }); return; } // a moderator's decision: as `deleted` it could be restored and posted again

  // `.select("id")` is what makes this a real answer.
  //
  // An UPDATE with no .select() returns `data: null` and tells you NOTHING
  // about how many rows it touched, so `error === null` is not "it worked" —
  // it is "the statement ran". This one runs under the caller's own RLS
  // context, so a policy that no longer admits the row matches zero rows,
  // errors NOTHING, and this handler answered 204 "deleted" for a story that
  // is still live and still visible to everyone who could see it. A person
  // taking a Story down is entitled to know whether it came down.
  const { data: deleted, error } = await client
    .from("stories")
    .update({ state: "deleted" })
    .eq("id", id)
    .eq("owner_id", user.id).in("state", ["active", "expired", "saved", "deleted"]) // not `removed`, also when that happens in between
    .select("id");

  if (error) { req.log.error({ err: error }, "Failed to delete story"); sendError(res, "db_error", error.message); return; }
  if (!deleted || (deleted as any[]).length === 0) {
    req.log.error({ storyId: id, ownerId: user.id }, "stories: delete matched zero rows — story NOT deleted");
    sendError(res, "db_error", "The story could not be deleted. Please try again.", { exposeDetail: true });
    return;
  }

  res.status(204).send();
}));

// ── POST /stories/:id/react — upsert emoji reaction ──────────────────────────

const reactSchema = z.object({
  emoji: z.string().min(1).max(10),
});

router.post("/stories/:id/react", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid story id"); return; }

  const parsed = reactSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: story, error: storyErr } = await sc.from("stories").select("id, owner_id, state, expires_at, visibility, close_friends_only, allowed_user_ids, hidden_user_ids, trip_id").eq("id", id).maybeSingle();
  if (storyErr) {
    req.log.error({ err: storyErr, storyId: id }, "stories: story read failed");
    sendError(res, "db_error", storyErr.message);
    return;
  }
  if (!story || (story as any).state !== "active" || new Date((story as any).expires_at) <= new Date()) {
    sendError(res, "not_found", "Story not found"); return;
  }

  const access = await checkStoryAccess(sc, story, user.id);
  if (!access.allowed) { denyStory(req, res, access, id); return; }

  const { error } = await client
    .from("story_reactions")
    .upsert({ story_id: id, user_id: user.id, emoji: parsed.data.emoji }, { onConflict: "story_id,user_id" });

  if (error) { req.log.error({ err: error }, "Failed to upsert story reaction"); sendError(res, "db_error", error.message); return; }

  res.status(200).json({ ok: true });
}));

// ── POST /stories/:id/reply — private reply ───────────────────────────────────

const replySchema = z.object({
  message: z.string().min(1).max(1000),
});

router.post("/stories/:id/reply", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid story id"); return; }

  const parsed = replySchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: story, error: storyErr } = await sc.from("stories").select("id, owner_id, state, expires_at, visibility, close_friends_only, allowed_user_ids, hidden_user_ids, trip_id").eq("id", id).maybeSingle();
  if (storyErr) {
    req.log.error({ err: storyErr, storyId: id }, "stories: story read failed");
    sendError(res, "db_error", storyErr.message);
    return;
  }
  if (!story || (story as any).state !== "active" || new Date((story as any).expires_at) <= new Date()) {
    sendError(res, "not_found", "Story not found"); return;
  }

  const access = await checkStoryAccess(sc, story, user.id);
  if (!access.allowed) { denyStory(req, res, access, id); return; }

  const { data, error } = await client
    .from("story_replies")
    .insert({ story_id: id, user_id: user.id, message: "Private reply" }) // CB123: never the words. The chat has them, perhaps encrypted, and nothing reads them here.
    .select("id, story_id, user_id, created_at")
    .single();

  if (error) { req.log.error({ err: error }, "Failed to insert story reply"); sendError(res, "db_error", error.message); return; }

  res.status(201).json({ ...data, message: parsed.data.message }); // installed apps go on to the chat only when their own text comes back
}));

// ── GET /stories/:id/viewers — owner-only viewer list ────────────────────────

router.get("/stories/:id/viewers", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid story id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: story, error: storyErr } = await sc
    .from("stories")
    .select("id, owner_id, hide_viewer_list, state")
    .eq("id", id)
    .maybeSingle();

  if (storyErr) {
    req.log.error({ err: storyErr, storyId: id }, "stories: viewers pre-read failed");
    sendError(res, "db_error", storyErr.message);
    return;
  }
  if (!story) { sendError(res, "not_found", "Story not found"); return; }
  if ((story as any).owner_id !== user.id) { sendError(res, "forbidden", "Only the owner can view the viewer list"); return; }
  if ((story as any).hide_viewer_list) { res.status(200).json({ viewers: [], hidden: true }); return; }

  const { data: viewRows, error } = await client
    .from("story_views")
    .select("viewer_id, viewed_at")
    .eq("story_id", id)
    .order("viewed_at", { ascending: false })
    .limit(200);

  if (error) { req.log.error({ err: error }, "Failed to load story viewers"); sendError(res, "db_error", error.message); return; }

  if (!viewRows || viewRows.length === 0) { res.status(200).json({ viewers: [], hidden: false }); return; }

  // Get blocks (exclude blocked viewers from list).
  //
  // FAIL-CLOSED, shape 3 (lib/exclusionSet.ts): this response is nothing but a
  // roster of people, so the block set scopes all of it. `viewers: []` is not
  // the safe answer here, it is a wrong one — the owner reads it as "nobody has
  // seen this" — so it refuses with `degraded_unavailable` (503, retryable),
  // matching the db_error path this handler already has for an unreadable
  // story_views but distinguishing "could not check" from "read failed".
  //
  // `(blockedByMe.data ?? [])` previously made a resolved DB error an empty
  // block set and listed a blocked viewer to the story owner.
  const viewerCandidateIds = (viewRows ?? []).map((r: any) => r.viewer_id as string);
  const blockedIds = await readBlockExclusions(sc, user.id, { among: viewerCandidateIds });
  if (!blockedIds.ok) {
    sendExclusionsUnavailable(req, res, blockedIds, "stories/viewers");
    return;
  }

  const viewerIds = viewerCandidateIds.filter((v) => !isExcluded(blockedIds, v));

  if (viewerIds.length === 0) { res.status(200).json({ viewers: [], hidden: false }); return; }

  // An unreadable `profiles` is not an empty viewer list. The map below is
  // keyed off it and the final `.filter((v) => v.handle)` drops every entry
  // with no profile, so a profiles failure rendered "viewers: []" — the owner
  // reads that as "nobody has seen this". It is the same shape as the block
  // refusal directly above, and it gets the same answer.
  const { data: profiles, error: profilesErr } = await sc
    .from("profiles")
    .select("id, handle, name, avatar_url, verified")
    .in("id", viewerIds);
  if (profilesErr) {
    req.log.error({ err: profilesErr, storyId: id }, "stories: viewer profiles unreadable — refusing rather than reporting an empty viewer list");
    sendError(res, "degraded_unavailable", "We could not load who has seen this story. Please try again.");
    return;
  }

  const allowedNames = await nameVisibilitySet(sc, viewerIds);
  const profileMap: Record<string, any> = {};
  for (const p of profiles ?? []) {
    const nameAllowed = (p as any).id === user.id || allowedNames.has((p as any).id as string);
    profileMap[(p as any).id] = { handle: (p as any).handle, name: nameAllowed ? (p as any).name : null, avatarUrl: (p as any).avatar_url ?? null, verified: (p as any).verified ?? false };
  }

  const viewers = viewerIds.map((vid) => ({
    userId: vid,
    ...profileMap[vid],
    viewedAt: (viewRows ?? []).find((r: any) => r.viewer_id === vid)?.viewed_at ?? null,
  })).filter((v) => v.handle);

  res.status(200).json({ viewers, hidden: false });
}));

// ── POST /stories/:id/save-to-highlight — owner-only ─────────────────────────

router.post("/stories/:id/save-to-highlight", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid story id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  const attempt = async (): Promise<boolean> => { // It has answered, or it says false: nothing of it is left, and the story has to be looked at again.
  const { data: story, error: storyErr } = await sc
    .from("stories")
    .select("id, owner_id, media_url, media_type, caption, state, expires_at, saved_to_highlight_id, visibility, close_friends_only, hidden_user_ids, allowed_user_ids, trip_id")
    .eq("id", id)
    .maybeSingle();

  if (storyErr) {
    req.log.error({ err: storyErr, storyId: id }, "stories: save-to-highlight pre-read failed");
    sendError(res, "db_error", storyErr.message);
    return true;
  }
  if (!story || (story as any).state === "deleted" || (story as any).state === "removed") { sendError(res, "not_found", "Story not found"); return true; } // a deleted or moderator-removed Story never becomes a Highlight
  if ((story as any).owner_id !== user.id) { sendError(res, "forbidden", "Only the owner can save this story"); return true; }
  const link: string | null = (story as any).saved_to_highlight_id ?? null, made = await savedBefore(req, res, sc, story as any); if (!made) return true; // it is saved, or cannot be

  // The Highlight's audience must never be WIDER than the Story's. This used to
  // hard-code `visibility: "public"`, so a close-friends Story became a public
  // Highlight. Only the rungs a Highlight can represent faithfully are promoted
  // (see lib/storyHighlightVisibility for the audit of each rung); every other
  // Story is REFUSED here, before anything is written, and left exactly as it
  // was — no state change, no highlight row, no saved_to_highlight_id. 409 with
  // a stable `state`/`reason` the client can render, pending the owner's
  // decision on how Highlights should carry the restricted audiences.
  const decision = resolveHighlightVisibilityForStory(story as any);
  if (!decision.ok) {
    req.log.info(
      { storyId: id, storyVisibility: decision.storyVisibility, reason: decision.reason },
      "save-to-highlight refused: no faithful Highlight visibility for this Story's audience",
    );
    res.status(409).json({
      error: "conflict",
      message: decision.message,
      state: decision.state,
      reason: decision.reason,
      storyVisibility: decision.storyVisibility,
      highlightVisibility: null,
      promotableStoryVisibilities: PROMOTABLE_STORY_VISIBILITIES,
    });
    return true;
  }

  // Create a highlight from this story (24h highlight — saved stories get a 24h highlight window from now)
  //
  // §17 (census H155/H156): through CREATE_HIGHLIGHT (EXT, migration 3677), so
  // the kernel writes highlight.created + highlight.published in the creating
  // transaction. Kernel OFF (the seed): the direct insert, moved verbatim.
  const envelope = readMemoryCommandEnvelope(req); // judged only on the kernel path (verifier F2)
  const created = await dispatchMemoryCommand<{ id: string; linked?: boolean }>({
    sc: client,
    commandType: "CREATE_HIGHLIGHT",
    memoryId: null,
    highlightId: null,
    actorUserId: user.id,
    idempotencyKey: made.key, // the same tap has one key until the highlight it made is over; the app sends one that never changes
    kernelEnvelopeError: envelope.ok ? null : envelope.message,
    legacyUnaudited: true,
    payload: {
      media_url: (story as any).media_url,
      media_type: (story as any).media_type,
      caption: (story as any).caption ?? null,
      visibility: decision.visibility,
      expires_in_hours: 24,
      filter_id: "original",
      filter_intensity: 100, source_story_id: id, // 4475 makes it and links the story in one step
    },
    fromKernelResult: (r: any) => ({ id: String(r?.id ?? ""), linked: r?.linked === true }),
    legacy: async () => {
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

      const { data: inserted, error: hErr } = await client
        .from("highlights")
        .insert({
          owner_id:    user.id,
          media_url:   (story as any).media_url,
          media_type:  (story as any).media_type,
          caption:     (story as any).caption ?? null,
          visibility:  decision.visibility,
          expires_at:  expiresAt,
          filter_id:   "original",
          filter_intensity: 100,
        })
        .select("id")
        .single();

      if (hErr) {
        req.log.error({ err: hErr }, "Failed to create highlight from story");
        return { ok: false, http: { code: "db_error", message: hErr.message } };
      }
      return { ok: true, body: { id: String((inserted as any).id) } };
    },
  });
  if (!created.ok) {
    if ("rejection" in created && created.rejection.reason === "HIGHLIGHT_STORY_CHANGED") return false; if ("rejection" in created) { sendMemoryCommandRejection(res, created.rejection, req.log); return true; }
    sendError(res, created.http.code as any, created.http.message);
    return true;
  }
  const highlight = { id: created.body.id }; if (created.duplicate) { if (!(await isShown(sc, user.id, highlight.id))) return false; } /* a tap whose highlight is over by now */ else if (created.body.linked) { res.status(201).json({ highlightId: highlight.id, linked: true }); return true; }

  // Link story → highlight.
  //
  // This write was issued and then thrown away entirely: no `error`, no
  // `.select()`, no branch. It is the write that makes save-to-highlight
  // IDEMPOTENT — the `saved_to_highlight_id` short-circuit at the top of this
  // handler is the only thing standing between a user tapping "save" twice and
  // two Highlights of the same Story — so losing it silently is not cosmetic.
  // An UPDATE without .select() returns `data: null`, so `error === null` did
  // not even mean a row was touched; under the caller's RLS an update matching
  // zero rows errors nothing at all.
  //
  // The highlight already exists at this point and IS the thing the caller
  // asked for, so this does not fail the request. It reports the link state
  // honestly instead: `linked: false` says the Story is not marked saved and a
  // second call will mint a second Highlight, which a client can surface and an
  // operator can see in the log.
  const linking = client
    .from("stories")
    .update({ saved_to_highlight_id: (highlight as any).id, state: "saved" })
    .eq("id", id)
    .eq("owner_id", user.id).in("state", ["active", "expired", "saved"]); // not one that was taken down or deleted in between
  const { data: linkedRows, error: linkErr } = await (link === null ? linking.is("saved_to_highlight_id", null) : linking.eq("saved_to_highlight_id", link)).select("id"); // nor one that another tap saved

  const kept = !linkErr && Array.isArray(linkedRows) && linkedRows.length > 0 ? { linked: true } : await settleUnlinked(req, res, sc, { id, link }, { ...highlight, ownerId: user.id, own: !created.duplicate }); if ("done" in kept) return kept.done; const linked = kept.linked;
  if (!linked) {
    req.log.error(
      { err: linkErr, storyId: id, highlightId: (highlight as any).id, rows: (linkedRows as any[] | null)?.length ?? null },
      "stories: save-to-highlight link update did not take — story not marked saved, a repeat call will duplicate the highlight",
    );
  }

  res.status(201).json({ highlightId: (highlight as any).id, linked }); return true; }; for (let look = 0; look < 4; look += 1) if (await attempt()) return; sendError(res, "degraded_unavailable", COULD_NOT_SAVE);
}));

// ── Expiry sweeper (called by health/cleanup cron) ────────────────────────────

/**
 * Sets state='expired' for all active stories past their expires_at.
 * Stories with saved_to_highlight_id keep state='saved' and are excluded.
 * Called from the health/cleanup endpoint — exported for direct use in tests.
 */
export async function sweepExpiredStories(sc: any): Promise<number> {
  const now = new Date().toISOString();
  const { data, error } = await sc
    .from("stories")
    .update({ state: "expired" })
    .eq("state", "active")
    .lt("expires_at", now)
    .is("saved_to_highlight_id", null)
    .select("id, media_url");
  if (error) throw error;
  const rows: any[] = data ?? [];

  // Expiry no longer deletes the bytes. An expired story stays in the owner's
  // private archive; expiry ends the AUDIENCE's access, not the owner's.
  //
  // The deletion that used to live here was doing two jobs. The stated one was
  // privacy-by-absence, and that job is now done properly: `post-media` is a
  // private bucket, and lib/mediaAccess.ts's story branch serves an expired
  // story to nobody but its owner.
  //
  // The UNSTATED job was the load-bearing one. A signed URL is a bearer token
  // that keeps working for its whole TTL, so an audience member who fetched a
  // link shortly before expiry held a working link well past it — and deleting
  // the object is what actually broke that link. Removing the deletion without
  // replacing that guarantee would have let issued access outlive the boundary
  // it claims to enforce. It is replaced, at the token: routes/mediaFile.ts
  // clamps a story link's lifetime to the story's own `expires_at`, via
  // mediaAccessDeadline() in lib/mediaAccess.ts.
  //
  // What still deletes story bytes: an explicit delete, and account deletion —
  // which collects story media by owner_id with NO state filter, so expired and
  // archived stories are covered there and never became unreachable garbage.
  //
  // This is NOT a retention promise. Nothing here undertakes to keep a story
  // for any period; a retention policy is a separate decision.
  return rows.length;
}

// ── GET /me/stories — the owner's own live stories (testing-mode WP-06, PLAT-F33) ──
//
// `GET /stories/feed` never includes the viewer's own stories and
// `GET /stories/archive` lists only expired and saved ones, so an owner could
// not open the story they had just posted — and "save your story to a
// highlight" (owner-only, above) could not be reached. This is the owner's
// read: it takes no user id, so it is only ever the caller's own, and applies
// no audience filter because the owner is every story's audience. Live means
// state `active` and not yet expired, the feed's own definition. An unreadable
// table is a 503, never an empty list.
router.get("/me/stories", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  if (!(await storiesEnabled(sc))) { sendError(res, "feature_disabled", "Stories are not enabled"); return; }

  res.set("Cache-Control", "private, no-store");
  const upload = req.get("X-Story-Upload");
  if (upload !== undefined && !/^(?:capture-stamps\/)?[A-Za-z0-9_-]{1,128}\.[A-Za-z0-9]{1,10}$/.test(upload)) {
    sendError(res, "invalid_payload", "Invalid story upload reference.");
    return;
  }
  // Confirmation narrows the same owner read before the ordinary list limit.
  // Two matching rows prove ambiguity. Never accept an owner from the client.
  let query = sc.from("stories").select(STORY_COLS)
    .eq("owner_id", user.id).eq("state", "active")
    .gt("expires_at", new Date().toISOString());
  if (upload) query = query.eq("media_url", `post-media/${user.id}/${upload}`);
  const { data: rows, error } = await query.order("created_at", { ascending: true }).limit(upload ? 2 : 100);
  if (error) {
    req.log.error({ err: error, ownerId: user.id }, "stories/me: own stories unreadable — refusing rather than reporting none");
    sendError(res, "degraded_unavailable", "We could not load your stories. Please try again.");
    return;
  }

  if (upload) {
    res.status(200).json({ author: { userId: user.id, handle: null, name: null, avatarUrl: null }, stories: rows ?? [] });
    return;
  }

  const { data: me, error: meErr } = await sc
    .from("profiles").select("id, handle, name, avatar_url, verified").eq("id", user.id).maybeSingle();
  if (meErr) req.log.warn({ err: meErr, userId: user.id }, "stories/me: own profile unreadable — serving the stories without a display name");

  res.status(200).json({
    author: {
      userId: user.id,
      handle: (me as any)?.handle ?? null,
      name: (me as any)?.name ?? null,
      avatarUrl: (me as any)?.avatar_url ?? null,
      verified: (me as any)?.verified ?? false,
    },
    stories: rows ?? [],
  });
}));

// ── POST /stories/publication/cancel ──────────────────────────────────────────
//
// "Forget" in the composer. The answer is final either way: the story was shared, or
// this operation and its upload can never publish. It stays open while Stories are
// switched off, because someone may still need to settle an earlier share.
const cancelPublicationSchema = z.object({
  operationId: z.string().uuid(),
  mediaUrl:    z.string().min(1).nullable().optional(),
});

router.post("/stories/publication/cancel", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  const parsed = cancelPublicationSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload"); return; }
  const { operationId, mediaUrl } = parsed.data;
  const ref = mediaUrl ? appStorageUrlInfo(mediaUrl) : null;
  if (mediaUrl && (!ref || ownerFromPath(ref.path) !== auth.user.id)) {
    sendError(res, "invalid_payload", "mediaUrl must be media you uploaded");
    return;
  }
  const result = await cancelStoryPublication(sc, auth.user.id, operationId, ref);
  if (result.outcome === "unavailable") { sendError(res, "degraded_unavailable", "This share could not be checked. Please try again later."); return; }
  if (result.outcome === "rate_limited") { sendError(res, "rate_limited", "Too many requests. Please try again later."); return; }
  res.set("Cache-Control", "private, no-store");
  res.status(200).json(result.outcome === "published"
    ? { outcome: "shared", story: result.story && pickColumns(result.story, STORY_COLS) }
    : { outcome: "cancelled" });
}));

export default router;

/** Keep each crew separate and use the same rule for one story, publishing
 * and the feed. A partial read cannot prove that an owner has no explicit
 * membership row. An explicit removal always wins over owner fallback. */
async function acceptedCrews(sc: any, tripIds: string[]): Promise<
  { ok: true; byTrip: Map<string, Set<string>> } | { ok: false; error: unknown }
> {
  const byTrip = new Map<string, Set<string>>();
  for (let i = 0; i < tripIds.length; i += 32) {
    const ids = tripIds.slice(i, i + 32);
    const [members, trips] = await Promise.all([
      sc.from("trip_members").select("trip_id, user_id, role, status, permissions", { count: "exact" }).in("trip_id", ids),
      sc.from("trips").select("id, owner_id", { count: "exact" }).in("id", ids),
    ]);
    for (const result of [members, trips]) {
      if (result.error || !Array.isArray(result.data) || result.count !== result.data.length) {
        return { ok: false, error: result.error ?? new Error("Incomplete trip roster") };
      }
    }
    const owners = new Map<string, string>();
    for (const trip of trips.data) {
      if (!ids.includes(trip.id)) continue;
      byTrip.set(trip.id, new Set());
      if (trip.owner_id) owners.set(trip.id, trip.owner_id);
    }
    for (const row of members.data) {
      if (row.user_id === owners.get(row.trip_id)) owners.delete(row.trip_id);
      if (isAcceptedMembershipRow(row) && row.permissions?.access !== "retained_record_only") byTrip.get(row.trip_id)?.add(row.user_id); // the record of an ended trip is no crew (isLiveTripMember)
    }
    for (const [id, owner] of owners) byTrip.get(id)!.add(owner);
  }
  return { ok: true, byTrip };
}

import { askOwners, refusedOwners } from "../lib/contentOwnerAccounts.js";

/** What GET /stories/:id decides before it shows a story. */
export type StoryView =
  | { ok: true; story: any }
  | { ok: false; reason: "unreadable"; error: any }
  /** No such row, not active any more, or its time is over. */
  | { ok: false; reason: "missing" }
  | { ok: false; reason: "refused"; access: StoryAccess };

/** One story for one viewer. lib/reportTargetAccess.ts asks it too: whoever may open a story may report it, and nobody else. */
export async function readStoryFor(sc: any, viewerId: string, id: string): Promise<StoryView> {
  const { data: story, error } = await sc.from("stories").select(STORY_COLS).eq("id", id).maybeSingle();
  if (error) return { ok: false, reason: "unreadable", error };
  if (!story || story.state !== "active" || new Date(story.expires_at) <= new Date()) return { ok: false, reason: "missing" };
  const access = await checkStoryAccess(sc, story, viewerId);
  return access.allowed ? { ok: true, story } : { ok: false, reason: "refused", access };
}

import { readByIds, readFirstByIds } from "../lib/idParts.js";
import { FailedSources } from "../lib/feedReads.js";
import { memoryKernelClient } from "../lib/memoryCommandBus.js";

/**
 * What was made of this story before: the highlights that are shown. `takenDown` when a moderator removed one: a removal is
 * not undone by saving the story again.
 */
async function highlightsOf(sc: any, story: { owner_id: string; media_url: string; saved_to_highlight_id?: string | null }): Promise<{ ok: true; live: string[]; takenDown: boolean } | { ok: false; error: unknown }> {
  const { data, error } = await sc.from("highlights").select("id, deleted_at, expires_at").eq("owner_id", story.owner_id).eq("media_url", story.media_url).order("created_at", { ascending: false }).limit(100);
  if (error || !Array.isArray(data)) return { ok: false, error: error ?? "no list" };
  const link = story.saved_to_highlight_id;
  if (link && !data.some((h: any) => h.id === link)) { // the one it leads to counts too, wherever its file is by now
    const linked = await sc.from("highlights").select("id, deleted_at, expires_at").eq("id", link).eq("owner_id", story.owner_id).maybeSingle();
    if (linked.error) return { ok: false, error: linked.error };
    if (linked.data) data.push(linked.data);
  }
  const live = data.filter(isLive).map((h: any) => String(h.id));
  const deleted = new Map<string, number>(data.filter((h: any) => h.deleted_at).map((h: any) => [String(h.id), Date.parse(h.deleted_at)]));
  if (deleted.size === 0) return { ok: true, live, takenDown: false };
  // As in takenDownContent.ts: the record of a removal has the time of the deletion it made. Any other deletion is the owner's.
  const removals = await sc.from("moderation_actions").select("metadata, created_at").eq("target_user_id", story.owner_id).eq("action_type", "content_removed").order("created_at", { ascending: false }).limit(1000);
  if (removals.error || !Array.isArray(removals.data)) return { ok: false, error: removals.error ?? "no list" };
  const takenDown = removals.data.some((a: any) => a.metadata?.target_type === "highlight" && deleted.get(String(a.metadata.target_id)) === Date.parse(a.created_at));
  return { ok: true, live, takenDown };
}

const isLive = (h: any): boolean => !h.deleted_at && (!h.expires_at || Date.parse(h.expires_at) > Date.now());
const A_MINUTE = 60_000; // two clocks: the server gives a story its time, the database a highlight
/** Whether this highlight is shown, and will be for as long as `until`. Null when it cannot be read. */
async function isShown(sc: any, ownerId: string, id: string, until?: string): Promise<boolean | null> {
  const { data, error } = await sc.from("highlights").select("id, deleted_at, expires_at").eq("id", id).eq("owner_id", ownerId).maybeSingle();
  return error ? null : Boolean(data) && isLive(data) && !(until && data.expires_at && Date.parse(data.expires_at) < Date.parse(until) - A_MINUTE);
}

/**
 * The key of a save. The highlight that was made last of this very story keeps its key for as long as it is shown. Once it is
 * over, or would be over before the story, which was posted again since, the next one is named after it. Null when the record
 * of the kernel cannot be read; without the kernel no key is kept.
 */
async function saveKey(sc: any, story: { id: string; owner_id: string; expires_at: string }): Promise<string | null> {
  const first = `story-highlight:${story.id}`;
  if (!(await memoryKernelClient(sc))) return first;
  const { data, error } = await sc.from("memory_command_receipts").select("idempotency_key, highlight_id").eq("actor_user_id", story.owner_id).eq("command_type", "CREATE_HIGHLIGHT").like("idempotency_key", `${first}%`).order("created_at", { ascending: false }).limit(1);
  if (error || !Array.isArray(data)) return null;
  if (data.length === 0) return first;
  const shown = await isShown(sc, story.owner_id, data[0].highlight_id, story.expires_at);
  return shown === null ? null : shown ? data[0].idempotency_key : `${first}:${data[0].highlight_id}`;
}

const COULD_NOT_SAVE = "This story could not be saved. Please try again.";

/** Null when it has answered: the story is saved already, or it cannot be saved. */
async function savedBefore(req: any, res: any, sc: any, story: { id: string; owner_id: string; media_url: string; expires_at: string; saved_to_highlight_id?: string | null }): Promise<{ key: string } | null> {
  const made = await highlightsOf(sc, story), link = story.saved_to_highlight_id;
  if (!made.ok) {
    req.log.error({ err: made.error, storyId: story.id }, "stories: the highlights of this story are unreadable — nothing is written");
    sendError(res, "degraded_unavailable", COULD_NOT_SAVE);
  } else if (link && made.live.includes(link)) res.status(200).json({ highlightId: link }); // one that is over or deleted does not hold the story
  else if (made.takenDown) sendError(res, "conflict", "This story can't be saved as a highlight.");
  else {
    const key = await saveKey(sc, story);
    if (key) return { key };
    req.log.error({ storyId: story.id }, "stories: the record of earlier saves is unreadable — nothing is written");
    sendError(res, "degraded_unavailable", COULD_NOT_SAVE);
  }
  return null;
}

/**
 * The highlight is there and the story was not marked. It stands for the story as it was read: of one that is gone by now it
 * is taken back, and of one that was saved or posted again meanwhile as well; then (done: false) the story is looked at again.
 */
async function settleUnlinked(req: any, res: any, sc: any, story: { id: string; link: string | null }, highlight: { id: string; ownerId: string; own: boolean }): Promise<{ linked: boolean } | { done: boolean }> {
  const { data: now, error } = await sc.from("stories").select("state, saved_to_highlight_id").eq("id", story.id).maybeSingle();
  const gone = !error && (!now || now.state === "deleted" || now.state === "removed");
  if (!error && !gone && now.saved_to_highlight_id === highlight.id) return { linked: true };
  if (!error && !gone && (now.saved_to_highlight_id ?? null) === story.link) return { linked: false };
  if (highlight.own) {
    const { error: backErr } = await sc.from("highlights").update({ deleted_at: new Date(Date.now()).toISOString() }).eq("id", highlight.id).eq("owner_id", highlight.ownerId).is("deleted_at", null);
    if (backErr) req.log.error({ err: backErr, storyId: story.id, highlightId: highlight.id }, "stories: a highlight of a story that changed could not be taken back — it is still shown");
  }
  if (error) sendError(res, "degraded_unavailable", COULD_NOT_SAVE); else if (gone) sendError(res, "not_found", "Story not found");
  return { done: Boolean(error || gone) };
}

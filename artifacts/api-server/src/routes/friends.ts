import { Router, type Request, type Response } from "express";
import { requireUser, sendError } from "../lib/http";
import {
  decideSendRequest,
  decideAcceptRequest,
  decideDeclineRequest,
  decideCancelRequest,
  normalizedFriendshipPair,
  isUuid, inLowerCase,
} from "../lib/friendDecisions";
import { getServiceClient } from "../lib/supabase"; import { decideFriendRequest, refuseFriendAnswer, refuseUndecided, sameAnswerAgain, answeredMeanwhile } from "../lib/friendRequestAnswer.js";
import { notifyCircleInvited, notifyFriendAccepted, notifyFriendRequested } from "../services/notifications/socialActivityNotifier.js";
import { announceDeparture, closeCircleChatSeat, syncCircleChatSoon } from "../lib/chatSync"; import { withoutBlockedMembers } from "../lib/circleMembers.js"; import { identityWithheldAcrossBlocks } from "../services/telegraph/identityAcrossBlocks.js";
import { acceptCircleInvite, circleInvitationsPaused, closeCircleInvite, sendCircleRefusal } from "../lib/circleStanding.js";
import { resolveInteractionPermissions } from "../services/interactionPermissions";
import { nameVisibilitySet, sanitizeIdentity } from "../lib/publicIdentity";
import { linkOutcomeSignal } from "../compass/CompassOutcomeEngine";
import { readBlockExclusions, isExcluded, sendExclusionsUnavailable } from "../lib/exclusionSet.js";

// NOTE (Section A table-name audit, 2026-07-20): the product spec is
// follow-only (no friends system) and the original plan called for removing
// these routes. However, the live database DOES contain the
// `user_friendships` and `friend_requests` tables (verified against the
// production schema), so these routes are functional — only the
// `friend_connections` table referenced elsewhere was an orphan (repointed in
// passportStamps.ts). Decision recorded: KEEP the friends system for now.
// TODO: friends system not in spec — if it is dropped, unregister this router
// in routes/index.ts and remove user_friendships/friend_requests references
// across the codebase.
const router = Router(); for (const id of ["userId", "friendId", "requestId"]) router.param(id, inLowerCase);

const PROFILE_PUBLIC = "id, handle, name, avatar_url";

async function getRequest(sc: any, requestId: string) {
  return sc
    .from("friend_requests")
    .select("id, requester_id, recipient_id, status")
    .eq("id", requestId)
    .maybeSingle();
}

/* ===========================================================================
 * POST /users/:userId/friend-request  — send (or ensure pending) request
 * ===========================================================================
 * Privacy guarantee: writes ONLY to friend_requests + user_friendships.
 * Never touches circle_memberships, trip_members, live_location, or visibility.
 */
router.post("/users/:userId/friend-request", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const recipientId = req.params.userId;

  if (!isUuid(recipientId)) { sendError(res, "invalid_payload", "Invalid user id"); return; }

  const decision = decideSendRequest(user.id, recipientId);
  if (!decision.ok) { sendError(res, "invalid_payload", decision.reason); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: profile, error: profileErr } = await sc.from("profiles").select("id").eq("id", recipientId).maybeSingle();
  if (profileErr) { req.log.error({ err: profileErr, recipientId }, "friend request: profile unreadable"); sendError(res, "degraded_unavailable", "We could not look up this person right now. Please try again shortly."); return; } if (!profile) { sendError(res, "not_found", "User not found"); return; }

  // Permission engine — fail-closed block + restriction gate before any DB write
  let mayAsk = false;
  try {
    const perms = await resolveInteractionPermissions(sc, user.id, recipientId);
    mayAsk = perms.canAddFriend || perms.canAcceptFriendRequest;
    // Mutual-pending case: the target already sent us a pending request.
    // canAddFriend is false then (hasIncomingFriendReq), but sending a request
    // back should auto-accept — canAcceptFriendRequest covers exactly that case
    // (incoming pending + viewer not suspended; blocked users hit the ALL_FALSE
    // early return so both flags are false).
    // A request that is waiting already (canCancelFriendRequest) is confirmed below.
    if (!mayAsk && !perms.canCancelFriendRequest) {
      const isBlocked = perms.reasonCodes.includes("blocked");
      sendError(res, isBlocked ? "forbidden" : "invalid_payload",
        isBlocked ? "Cannot send a friend request to this user" : "Friend request not allowed");
      return;
    }
  } catch (err) {
    req.log.error({ err }, "permission engine failed for friend request");
    sendError(res, "db_error", "Permission check failed", { exposeDetail: true });
    return;
  }

  // Check for an existing request in this direction.
  // supabase-js resolves on a DB error, so an unreadable friend_requests hands
  // back the same `null` "never asked before" does. Reading that as "no prior
  // request" walks past BOTH short-circuits and the reactivate branch and
  // INSERTs a brand-new pending row — which means the recipient of a request
  // they already declined receives a fresh one, with the declined state
  // bypassed rather than re-activated. That notification cannot be recalled,
  // so an unreadable table refuses the send.
  const { data: existing, error: existingErr } = await sc
    .from("friend_requests")
    .select("id, status, updated_at")
    .eq("requester_id", user.id)
    .eq("recipient_id", recipientId)
    .maybeSingle();

  if (existingErr) {
    req.log.error({ err: existingErr, recipientId }, "friend request: outgoing-request check unavailable");
    sendError(res, "degraded_unavailable", "We could not check your existing friend requests right now. Please try again shortly.");
    return;
  }

  // Asked already, and the answer to that may have been lost: it is waiting, and
  // nothing is sent twice. Anything else that may not be asked is refused.
  if (!mayAsk) {
    if (existing?.status === "pending") {
      res.status(200).json({ requestId: existing.id, status: "outgoing_pending", idempotent: true });
    } else {
      sendError(res, "invalid_payload", "Friend request not allowed");
    }
    return;
  }

  // One decision about the two of them (lib/friendRequestAnswer.ts, migration
  // 4469). `existing` goes along as it was read: a request that was answered
  // or withdrawn since then keeps that answer. What it does:
  //   - they asked us, or both ask at the same moment: friends;
  //   - our request is waiting: nothing, it is confirmed;
  //   - it was declined or withdrawn, or the friendship it led to has ended:
  //     it is asked again;
  //   - there was none: it is created, once, however often it was tapped.
  const { decision: decided, error: decideErr } = await decideFriendRequest(
    sc,
    user.id,
    recipientId,
    "ask",
    { seen: existing },
  );
  if (decideErr) {
    refuseUndecided(req, res, decideErr,
      { action: "ask", recipientId });
    return;
  }

  const requestId = decided.request;
  switch (decided.result) {
    case "friends":
      if (!decided.changed) {
        res.status(200).json({ requestId, status: "friends" });
        return;
      }
      void notifyFriendAccepted(sc, {
        actorId: user.id,
        requesterId: recipientId,
        requestId: requestId!, at: decided.at,
      });
      res.status(200).json({ requestId, status: "friends", autoAccepted: true });
      return;

    case "pending":
      if (!decided.changed) {
        res.status(200).json({ requestId, status: "outgoing_pending", idempotent: true });
        return;
      }
      if (decided.how === "created") {
        res.status(201).json({ requestId, status: "outgoing_pending" });
      } else {
        res.status(200).json({ requestId, status: "outgoing_pending", reactivated: true });
      }
      // The recipient hears about it (socialActivityNotifier.ts), but not again
      // after they declined, or about a request that was withdrawn and re-sent.
      if (decided.how !== "again") {
        void notifyFriendRequested(sc, { actorId: user.id, recipientId, requestId: requestId!, at: decided.at });
      }
      return;

    case "answered":
      sendError(res, "invalid_payload", `Request is already ${decided.status}`);
      return;

    case "blocked":
      sendError(res, "forbidden", "Cannot send a friend request to this user");
      return;

    // The pause after a decline or a block began meanwhile.
    default:
      sendError(res, "invalid_payload", "Friend request not allowed");
      return;
  }
});

/* ===========================================================================
 * POST /friend-requests/:requestId/accept
 * ===========================================================================
 * Only the recipient may call this. Creates the user_friendships row.
 * DOES NOT create circle_memberships or trip_members.
 */
router.post("/friend-requests/:requestId/accept", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { requestId } = req.params;
  if (!isUuid(requestId)) { sendError(res, "invalid_payload", "Invalid request id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: fr, error: frErr } = await getRequest(sc, requestId);
  if (frErr) { requestUnreadable(req, res, frErr); return; } if (!fr) { sendError(res, "not_found", "Friend request not found"); return; }
  if (fr.status !== "pending") { const again = await sameAnswerAgain(sc, fr, user.id, "accept"); if (again) { res.status(200).json({ status: "friends", requestId }); return; } sendError(res, "invalid_payload", `Request is already ${fr.status}`); return; }

  const decision = decideAcceptRequest(user.id, fr.recipient_id);
  if (!decision.ok) { sendError(res, "forbidden", decision.reason); return; }

  // Permission engine — suspended recipient cannot accept requests
  try {
    const perms = await resolveInteractionPermissions(sc, user.id, fr.requester_id);
    if (!perms.canAcceptFriendRequest) {
      const again = await answeredMeanwhile(sc, fr, user.id, "accept"); if (again) { res.status(200).json({ status: "friends", requestId }); return; }
      sendError(res, "forbidden", "Cannot accept this friend request");
      return;
    }
  } catch (err) {
    req.log.error({ err }, "permission engine failed for friend request accept");
    sendError(res, "db_error", "Permission check failed", { exposeDetail: true });
    return;
  }

  // The request and the friendship are stored together, or neither is: after an
  // error the request is still open, and the same tap works again.
  //
  // A block, a withdrawal or a second tap that arrives at the same moment waits
  // for this one or goes before it (migration 4469). Whoever comes second is
  // told what is stored, and nothing is written for them:
  //   - a request that was withdrawn makes nobody friends;
  //   - no friendship is made across a block, and a block that comes in right
  //     after this one takes the friendship away again, in its own transaction;
  //   - two taps make one friendship and tell the other person once.
  // Two open requests, one from each side, are both answered by this.
  const { decision: decided, error: acceptErr } = await decideFriendRequest(
    sc,
    user.id,
    fr.requester_id,
    "accept",
    { requestId },
  );
  if (acceptErr) {
    refuseUndecided(req, res, acceptErr,
      { action: "accept", requestId });
    return;
  }
  if (decided.result !== "friends") {
    const again = decided.result === "answered" ? await answeredMeanwhile(sc, fr, user.id, "accept", decided.status) : null; // the same tap twice at once
    if (again) { res.status(200).json({ status: "friends", requestId }); return; }
    refuseFriendAnswer(res, decided, "accept");
    return;
  }

  if (decided.changed) void notifyFriendAccepted(sc, { actorId: user.id, requesterId: fr.requester_id, requestId, at: decided.at });
  res.status(200).json({ status: "friends", requestId });
});

/* ===========================================================================
 * POST /friend-requests/:requestId/decline
 * ===========================================================================
 */
router.post("/friend-requests/:requestId/decline", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { requestId } = req.params;
  if (!isUuid(requestId)) { sendError(res, "invalid_payload", "Invalid request id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: fr, error: frErr } = await getRequest(sc, requestId);
  if (frErr) { requestUnreadable(req, res, frErr); return; } if (!fr) { sendError(res, "not_found", "Friend request not found"); return; }
  if (fr.status !== "pending") { const again = await sameAnswerAgain(sc, fr, user.id, "decline"); if (again) { res.status(200).json({ status: "declined", requestId, cooldownApplied: again.paused }); return; } sendError(res, "invalid_payload", `Request is already ${fr.status}`); return; }

  const decision = decideDeclineRequest(user.id, fr.recipient_id);
  if (!decision.ok) { sendError(res, "forbidden", decision.reason); return; }

  // Permission engine — suspended recipient cannot decline requests
  try {
    const perms = await resolveInteractionPermissions(sc, user.id, fr.requester_id);
    if (!perms.canDeclineFriendRequest) {
      const again = await answeredMeanwhile(sc, fr, user.id, "decline"); if (again) { res.status(200).json({ status: "declined", requestId, cooldownApplied: again.paused }); return; }
      sendError(res, "forbidden", "Cannot decline this friend request");
      return;
    }
  } catch (err) {
    req.log.error({ err }, "permission engine failed for friend request decline");
    sendError(res, "db_error", "Permission check failed", { exposeDetail: true });
    return;
  }

  // Anti-retaliation cooldown: requester cannot re-send for 24 hours after a decline.
  // It is stored with the decline (migration 4469), and asking looks at it under
  // the same lock: a second tap that was on its way while this decline was
  // stored does not open the request again.
  //
  // A failed cooldown must not fail the decline, which is the protection that
  // matters. The decline stands, and the failure is stated: here, in the log,
  // and as `cooldownApplied`.
  const { decision: decided, error: declineErr } = await decideFriendRequest(
    sc,
    user.id,
    fr.requester_id,
    "decline",
    { requestId },
  );
  if (declineErr) {
    refuseUndecided(req, res, declineErr,
      { action: "decline", requestId });
    return;
  }
  if (decided.result !== "declined") {
    const again = decided.result === "answered" ? await answeredMeanwhile(sc, fr, user.id, "decline", decided.status) : null; // the same tap twice at once
    if (again) { res.status(200).json({ status: "declined", requestId, cooldownApplied: again.paused }); return; }
    refuseFriendAnswer(res, decided, "decline");
    return;
  }
  if (!decided.paused) {
    req.log.error(
      { requestId, requesterId: fr.requester_id },
      "friend request declined, but the 24h anti-retaliation cooldown was NOT written -- the requester can re-send immediately",
    );
  }

  res.status(200).json({ status: "declined", requestId, cooldownApplied: decided.paused === true });
});

/* ===========================================================================
 * POST /friend-requests/:requestId/cancel
 * ===========================================================================
 */
router.post("/friend-requests/:requestId/cancel", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { requestId } = req.params;
  if (!isUuid(requestId)) { sendError(res, "invalid_payload", "Invalid request id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: fr, error: frErr } = await getRequest(sc, requestId);
  if (frErr) { requestUnreadable(req, res, frErr); return; } if (!fr) { sendError(res, "not_found", "Friend request not found"); return; }
  if (fr.status !== "pending") { const again = await sameAnswerAgain(sc, fr, user.id, "cancel"); if (again) { res.status(200).json({ status: "cancelled", requestId }); return; } sendError(res, "invalid_payload", `Request is already ${fr.status}`); return; }

  const decision = decideCancelRequest(user.id, fr.requester_id);
  if (!decision.ok) { sendError(res, "forbidden", decision.reason); return; }

  // Permission engine — suspended requester cannot cancel (edge case safety)
  try {
    const perms = await resolveInteractionPermissions(sc, user.id, fr.recipient_id);
    if (!perms.canCancelFriendRequest) {
      const again = await answeredMeanwhile(sc, fr, user.id, "cancel"); if (again) { res.status(200).json({ status: "cancelled", requestId }); return; }
      sendError(res, "forbidden", "Cannot cancel this friend request");
      return;
    }
  } catch (err) {
    req.log.error({ err }, "permission engine failed for friend request cancel");
    sendError(res, "db_error", "Permission check failed", { exposeDetail: true });
    return;
  }

  const { decision: decided, error: cancelErr } = await decideFriendRequest(
    sc,
    user.id,
    fr.recipient_id,
    "cancel",
    { requestId },
  );
  if (cancelErr) {
    refuseUndecided(req, res, cancelErr,
      { action: "cancel", requestId });
    return;
  }
  if (decided.result !== "cancelled") {
    const again = decided.result === "answered" ? await answeredMeanwhile(sc, fr, user.id, "cancel", decided.status) : null; // the same tap twice at once
    if (again) { res.status(200).json({ status: "cancelled", requestId }); return; }
    refuseFriendAnswer(res, decided, "cancel");
    return;
  }

  res.status(200).json({ status: "cancelled", requestId });
});

/* ===========================================================================
 * GET /me/friend-requests/incoming
 * ===========================================================================
 */
router.get("/me/friend-requests/incoming", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data, error } = await sc
    .from("friend_requests")
    .select("id, status, created_at, requester_id")
    .eq("recipient_id", user.id)
    .eq("status", "pending")
    .order("created_at", { ascending: false });

  if (error) { req.log.error({ err: error }, "incoming requests query failed"); sendError(res, "db_error", error.message); return; }

  const requesterIds = [...new Set((data ?? []).map((r: any) => r.requester_id))];
  let profileMap: Record<string, any> = {};
  if (requesterIds.length > 0) {
    const { data: profiles, error: profilesErr } = await readByIds(requesterIds, (part) => sc.from("profiles").select(PROFILE_PUBLIC).in("id", part)); if (profilesErr) { req.log.error({ err: profilesErr }, "incoming requests: profiles unreadable"); sendError(res, "degraded_unavailable", "Friend requests are temporarily unavailable"); return; } // a request from nobody cannot be answered
    const allowedNames = await nameVisibilitySet(sc, requesterIds);
    for (const p of profiles ?? []) profileMap[p.id] = sanitizeIdentity(p as any, allowedNames, user.id);
  }

  const requests = (data ?? []).map((r: any) => {
    const p = profileMap[r.requester_id];
    return {
      requestId: r.id,
      status: r.status,
      createdAt: r.created_at,
      user: p ? { id: p.id, handle: p.handle, name: p.name, avatarUrl: p.avatar_url ?? null } : null,
    };
  });

  res.status(200).json({ requests });
});

/* ===========================================================================
 * GET /me/friend-requests/outgoing
 * ===========================================================================
 */
router.get("/me/friend-requests/outgoing", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data, error } = await sc
    .from("friend_requests")
    .select("id, status, created_at, recipient_id")
    .eq("requester_id", user.id)
    .eq("status", "pending")
    .order("created_at", { ascending: false });

  if (error) { req.log.error({ err: error }, "outgoing requests query failed"); sendError(res, "db_error", error.message); return; }

  const recipientIds = [...new Set((data ?? []).map((r: any) => r.recipient_id))];
  let profileMap: Record<string, any> = {};
  if (recipientIds.length > 0) {
    const { data: profiles, error: profilesErr } = await readByIds(recipientIds, (part) => sc.from("profiles").select(PROFILE_PUBLIC).in("id", part)); if (profilesErr) { req.log.error({ err: profilesErr }, "outgoing requests: profiles unreadable"); sendError(res, "degraded_unavailable", "Friend requests are temporarily unavailable"); return; }
    const allowedNames = await nameVisibilitySet(sc, recipientIds);
    for (const p of profiles ?? []) profileMap[p.id] = sanitizeIdentity(p as any, allowedNames, user.id);
  }

  const requests = (data ?? []).map((r: any) => {
    const p = profileMap[r.recipient_id];
    return {
      requestId: r.id,
      status: r.status,
      createdAt: r.created_at,
      user: p ? { id: p.id, handle: p.handle, name: p.name, avatarUrl: p.avatar_url ?? null } : null,
    };
  });

  res.status(200).json({ requests });
});

/* ===========================================================================
 * GET /me/friends
 * ===========================================================================
 */
router.get("/me/friends", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // A friendship pair is stored once under a sorted (user_a, user_b) key, so the
  // caller's friends live in BOTH halves and both must be read. Neither read
  // bound its `.error`, and supabase-js resolves on a database error — so one
  // failed half silently deleted every friend on that side of the sort order,
  // and two failed halves answered `{ friends: [] }`: "you have no friends", a
  // complete and confident roster produced by two failures. A half-empty roster
  // is the worse of the two, because nothing in the payload marks it partial.
  // Both are refused with a RETRYABLE 503 rather than served as fact.
  const [aRes, bRes] = await Promise.all([
    sc.from("user_friendships").select("user_b, created_at").eq("user_a", user.id),
    sc.from("user_friendships").select("user_a, created_at").eq("user_b", user.id),
  ]);
  const friendsErr = (aRes as any).error ?? (bRes as any).error;
  if (friendsErr) {
    req.log.error({ err: friendsErr }, "me/friends: user_friendships read failed — refusing to serve a partial roster");
    sendError(res, "degraded_unavailable", "Friend list is temporarily unavailable");
    return;
  }
  const asA = (aRes as any).data as any[] | null;
  const asB = (bRes as any).data as any[] | null;

  const entries = [
    ...(asA ?? []).map((r: any) => ({ friendId: r.user_b, since: r.created_at })),
    ...(asB ?? []).map((r: any) => ({ friendId: r.user_a, since: r.created_at })),
  ];

  const friendIds = entries.map((e) => e.friendId);
  let profileMap: Record<string, any> = {};
  if (friendIds.length > 0) {
    const { data: profiles, error: profilesErr } = await readByIds(friendIds, (part) => sc.from("profiles").select(PROFILE_PUBLIC).in("id", part)); if (profilesErr) { req.log.error({ err: profilesErr }, "me/friends: profiles unreadable"); sendError(res, "degraded_unavailable", "Friend list is temporarily unavailable"); return; } // a friend without a profile is left out below
    const allowedNames = await nameVisibilitySet(sc, friendIds);
    for (const p of profiles ?? []) profileMap[p.id] = sanitizeIdentity(p as any, allowedNames, user.id);
  }

  const friends = entries
    .map((e) => {
      const p = profileMap[e.friendId];
      return p ? { id: p.id, handle: p.handle, name: p.name, avatarUrl: p.avatar_url ?? null, since: e.since } : null;
    })
    .filter(Boolean);

  res.status(200).json({ friends });
});

/* ===========================================================================
 * GET /circles/:circleOwnerId/members  — list circle members (for invite picker)
 * ===========================================================================
 * Returns profiles of all circle members, excluding the caller.
 * Caller must be the owner or a member of this circle. Two members across a block see no handle, name or photo of each other.
 */
router.get("/circles/:circleOwnerId/members", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { circleOwnerId } = req.params;
  if (!isUuid(circleOwnerId)) { sendError(res, "invalid_payload", "Invalid circle owner id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const isOwner = user.id === circleOwnerId;
  if (!isOwner) {
    const { data: mem, error: memErr } = await withoutBlockedMembers<any>(sc, { ownerId: circleOwnerId, memberId: user.id }, sc
      .from("circle_memberships")
      .select("other_id")
      .eq("user_id", circleOwnerId)
      .eq("other_id", user.id)
      .maybeSingle());
    if (memErr) { circleUnreadable(req, res, memErr); return; } if (!mem) { sendError(res, "forbidden", "Not a circle member"); return; }
  }

  const { data: memberships, error: memErr } = await withoutBlockedMembers<any>(sc, { ownerId: circleOwnerId }, sc
    .from("circle_memberships")
    .select("other_id")
    .eq("user_id", circleOwnerId));

  if (memErr) { circleUnreadable(req, res, memErr); return; }

  const memberIds = (memberships ?? [])
    .map((m: any) => m.other_id as string)
    .concat(!isOwner ? [circleOwnerId] : [])
    .filter((id: string) => id !== user.id);

  if (memberIds.length === 0) { res.status(200).json({ members: [] }); return; }

  const { data: profiles, error: profErr } = await readByIds(memberIds, (part) => sc
    .from("profiles")
    .select("id, handle, name, avatar_url")
    .in("id", part));

  if (profErr) { sendError(res, "db_error", profErr.message); return; }

  const allowedNames = await nameVisibilitySet(sc, memberIds); const across = isOwner ? null : await identityWithheldAcrossBlocks(sc, user.id, memberIds);
  if (across?.unreadable) req.log.warn({ circleOwnerId }, "circles/members: blocks unreadable — nobody else is named"); // the owner's list is without who is across a block already
  res.status(200).json({
    members: (profiles ?? []).map((p: any) => {
      const s = across?.withhold(p.id) ? { id: p.id, handle: "", name: "", avatar_url: null } : sanitizeIdentity(p as any, allowedNames, user.id);
      return {
        id: s.id as string,
        handle: s.handle as string,
        name: s.name as string,
        avatarUrl: (s.avatar_url as string | null) ?? null,
      };
    }),
  });
});

/* ===========================================================================
 * GET /circles/:circleOwnerId/invitable-users  — grouped invite picker data
 * ===========================================================================
 * Returns circle members (groupMembers) + caller's friends not in the circle
 * (otherFollowers). Caller must be the circle owner or a circle member.
 */
router.get("/circles/:circleOwnerId/invitable-users", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { circleOwnerId } = req.params;
  if (!isUuid(circleOwnerId)) { sendError(res, "invalid_payload", "Invalid circle owner id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const isOwner = user.id === circleOwnerId;
  if (!isOwner) {
    const { data: mem, error: memErr } = await withoutBlockedMembers<any>(sc, { ownerId: circleOwnerId, memberId: user.id }, sc
      .from("circle_memberships").select("other_id")
      .eq("user_id", circleOwnerId).eq("other_id", user.id).maybeSingle());
    if (memErr) { circleUnreadable(req, res, memErr); return; } if (!mem) { sendError(res, "forbidden", "Not a circle member"); return; }
  }

  const [{ data: memberships, error: membersErr }, { data: friendsAsA, error: friendsAErr }, { data: friendsAsB, error: friendsBErr }, blockedSet] = await Promise.all([
    withoutBlockedMembers<any>(sc, { ownerId: circleOwnerId }, sc.from("circle_memberships").select("other_id").eq("user_id", circleOwnerId)),
    sc.from("user_friendships").select("user_b").eq("user_a", user.id),
    sc.from("user_friendships").select("user_a").eq("user_b", user.id),
    readBlockExclusions(sc, user.id),
  ]);
  //
  // FAIL-CLOSED, shape 3 (lib/exclusionSet.ts): both halves of this response —
  // groupMembers and otherFollowers — are rosters of people, and the block set
  // scopes every id in both. There is no sub-part left to serve honestly, and
  // an empty picker is a false statement ("you have nobody to invite") that the
  // caller would act on. It refuses with `degraded_unavailable` (503,
  // retryable), the code this codebase already uses for "the check could not be
  // PERFORMED", not db_error (500).
  //
  // `blockResult.data ?? []` previously turned a resolved DB error into an
  // empty block set, so the invite picker offered people the caller blocked.
  if (!blockedSet.ok) {
    sendExclusionsUnavailable(req, res, blockedSet, "circles/invitable-users");
    return;
  } if (membersErr || friendsAErr || friendsBErr) { circleUnreadable(req, res, membersErr ?? friendsAErr ?? friendsBErr); return; }

  const groupMemberIds = (memberships ?? [])
    .map((m: any) => m.other_id as string)
    .concat(!isOwner ? [circleOwnerId] : [])
    .filter((id: string) => id !== user.id && !isExcluded(blockedSet, id));

  const groupMemberSet = new Set(groupMemberIds);
  const otherFollowerIds = [
    ...(friendsAsA ?? []).map((r: any) => r.user_b as string),
    ...(friendsAsB ?? []).map((r: any) => r.user_a as string),
  ].filter((id) => id !== user.id && !groupMemberSet.has(id) && !isExcluded(blockedSet, id));

  const allIds = [...groupMemberIds, ...otherFollowerIds];
  const profileMap: Record<string, any> = {};
  if (allIds.length > 0) {
    const { data: profiles, error: profilesErr } = await readByIds(allIds, (part) => sc.from("profiles").select(PROFILE_PUBLIC).in("id", part)); if (profilesErr) { circleUnreadable(req, res, profilesErr); return; } // toUser leaves out who has none
    const allowedNames = await nameVisibilitySet(sc, allIds);
    for (const p of profiles ?? []) profileMap[(p as any).id] = sanitizeIdentity(p as any, allowedNames, user.id);
  }

  const toUser = (id: string) => {
    const p = profileMap[id];
    if (!p) return null;
    return { id: p.id as string, handle: p.handle as string, name: p.name as string, avatarUrl: (p.avatar_url as string | null) ?? null };
  };

  res.status(200).json({
    groupMembers:   groupMemberIds.map(toUser).filter(Boolean),
    otherFollowers: [...new Set(otherFollowerIds)].map(toUser).filter(Boolean),
  });
});

/* ===========================================================================
 * GET /users/:userId/friend-status
 * ===========================================================================
 * Returns: none | outgoing_pending | incoming_pending | friends | self
 * requestId is included when status is *_pending (needed for accept/decline/cancel).
 */
router.get("/users/:userId/friend-status", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const targetId = req.params.userId;

  if (!isUuid(targetId)) { sendError(res, "invalid_payload", "Invalid user id"); return; }

  if (user.id === targetId) {
    res.status(200).json({ userId: targetId, status: "self" });
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // THREE CASCADING READS THAT ONLY EVER FALL ONE WAY. supabase-js RESOLVES on
  // a database error, so each `const { data }` below reads an unreadable table
  // as "no such row" and drops through to the next check — and when all three
  // fail, the handler ends at `status: "none"`: a positive, confident statement
  // that these two people have NO relationship, produced entirely by three
  // failures. Two real people who are friends are told they are strangers, and
  // an existing pending request is hidden along with the requestId the client
  // needs to accept, decline or cancel it — so the caller is denied an action
  // they are entitled to, with no way to tell why.
  //
  // `none` is the terminal, most-permissive verdict of this ladder, so an error
  // must never reach it. Each read is observed and refuses with a RETRYABLE 503
  // (the code this codebase uses for "the check could not be PERFORMED") rather
  // than being laundered into a relationship claim.
  const [ua, ub] = normalizedFriendshipPair(user.id, targetId);
  const { data: friendship, error: friendshipErr } = await sc
    .from("user_friendships").select("user_a").eq("user_a", ua).eq("user_b", ub).maybeSingle();

  if (friendshipErr) {
    req.log.error({ err: friendshipErr }, "friend-status: user_friendships read failed — refusing to report 'none'");
    sendError(res, "degraded_unavailable", "Friend status is temporarily unavailable");
    return;
  }

  if (friendship) {
    res.status(200).json({ userId: targetId, status: "friends" });
    return;
  }

  // Outgoing pending?
  const { data: outgoing, error: outgoingErr } = await sc
    .from("friend_requests").select("id")
    .eq("requester_id", user.id).eq("recipient_id", targetId).eq("status", "pending").maybeSingle();

  if (outgoingErr) {
    req.log.error({ err: outgoingErr }, "friend-status: outgoing friend_requests read failed — refusing to report 'none'");
    sendError(res, "degraded_unavailable", "Friend status is temporarily unavailable");
    return;
  }

  if (outgoing) {
    res.status(200).json({ userId: targetId, status: "outgoing_pending", requestId: (outgoing as any).id });
    return;
  }

  // Incoming pending?
  const { data: incomingReq, error: incomingErr } = await sc
    .from("friend_requests").select("id")
    .eq("requester_id", targetId).eq("recipient_id", user.id).eq("status", "pending").maybeSingle();

  if (incomingErr) {
    req.log.error({ err: incomingErr }, "friend-status: incoming friend_requests read failed — refusing to report 'none'");
    sendError(res, "degraded_unavailable", "Friend status is temporarily unavailable");
    return;
  }

  if (incomingReq) {
    res.status(200).json({ userId: targetId, status: "incoming_pending", requestId: (incomingReq as any).id });
    return;
  }

  res.status(200).json({ userId: targetId, status: "none" });
});

/* ===========================================================================
 * POST /circle-invites  — invite someone to your trusted circle
 * ===========================================================================
 * Friendship makes inviting easier — but acceptance is the ONLY mechanism
 * that writes a circle_memberships row. This endpoint never does that.
 */
router.post("/circle-invites", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const recipientId = String(req.body?.recipientId ?? "").toLowerCase();
  if (!isUuid(recipientId)) { sendError(res, "invalid_payload", "recipientId must be a valid UUID"); return; }
  if (recipientId === user.id) { sendError(res, "invalid_payload", "You cannot invite yourself to your circle"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Nobody is invited across a block, in either direction (the same rule as for friend requests and trips).
  const blocked = await readBlockExclusions(sc, user.id, { among: [recipientId] });
  if (!blocked.ok) { sendExclusionsUnavailable(req, res, blocked, "circle-invites"); return; }
  if (isExcluded(blocked, recipientId)) { sendError(res, "forbidden", CANNOT_INVITE_NOW); return; }

  // An unreadable circle_invites resolves as `{ data: null }`, which is also
  // "never invited". Reading it that way skips the pending/accepted
  // short-circuits AND the reactivate branch, and INSERTs a fresh invite — so
  // someone who declined an invitation into this user's trusted circle is
  // re-invited, with their decline neither seen nor reactivated. A circle grants
  // standing privileges (circle-visibility events and posts), and the invite
  // notification cannot be recalled, so an unreadable table refuses.
  const { data: existing, error: existingErr } = await sc
    .from("circle_invites").select("id, status, responded_at")
    .eq("owner_id", user.id).eq("recipient_id", recipientId).maybeSingle();

  if (existingErr) {
    req.log.error({ err: existingErr, recipientId }, "circle invite: existing-invite check unavailable");
    sendError(res, "degraded_unavailable", "We could not check your existing circle invites right now. Please try again shortly.");
    return;
  }

  if (existing) {
    const s = (existing as any).status;
    if (s === "pending") { res.status(200).json({ inviteId: (existing as any).id, status: "pending", idempotent: true }); return; }
    if (s === "accepted") {
      const { data: member, error: memberErr } = await sc.from("circle_memberships").select("other_id")
        .eq("user_id", user.id).eq("other_id", recipientId).maybeSingle();
      if (memberErr) {
        req.log.error({ err: memberErr, recipientId }, "circle invite: membership check unavailable");
        sendError(res, "degraded_unavailable", "We could not check your existing circle invites right now. Please try again shortly.");
        return;
      }
      if (member) { res.status(200).json({ inviteId: (existing as any).id, status: "accepted" }); return; }
      // Accepted, but not in the circle: an acceptance that failed halfway (CB119). Only a new invitation leads out of it.
    }
    if (await refusedByPause(req, res, sc, user.id, recipientId, existing)) return;
    // A WRITE WITH NO `.error` CHECK REPORTS SUCCESS BLIND. supabase-js resolves
    // a failed UPDATE as `{ error }`, and this one was awaited into nothing --
    // so a reactivation that never happened answered 200 `reactivated: true`,
    // leaving the invite in its declined/cancelled state while both the inviter
    // and the client believed a pending invitation existed.
    const { data: reopened, error: reactivateErr } = await sc // only from the status that was read: a decline or an acceptance made since then stands
      .from("circle_invites").update({ status: "pending", responded_at: null }).eq("id", (existing as any).id).eq("status", s).select("id");
    if (reactivateErr) {
      req.log.error({ err: reactivateErr, inviteId: (existing as any).id }, "circle invite reactivation update failed");
      sendError(res, "db_error", reactivateErr.message);
      return;
    } if (Array.isArray(reopened) && reopened.length === 0) { await answerInviteMeanwhile(res, sc, user.id, recipientId); return; }
    void notifyCircleInvited(sc, { actorId: user.id, recipientId, inviteId: (existing as any).id });
    res.status(200).json({ inviteId: (existing as any).id, status: "pending", reactivated: true });
    return;
  }

  if (await refusedByPause(req, res, sc, user.id, recipientId)) return; const { data: invite, error } = await sc
    .from("circle_invites")
    .insert({ owner_id: user.id, recipient_id: recipientId })
    .select("id").single();

  if (error?.code === "23505") { // the same invitation arrived twice at once: the other one is stored and told
    // Told as when an earlier invitation is opened again twice at once.
    await answerInviteMeanwhile(res, sc, user.id, recipientId);
    return;
  }
  if (error) { req.log.error({ err: error }, "circle_invites insert failed"); sendError(res, "db_error", error.message); return; }
  // Phase 14 — inviting a recommended traveler to your circle is a realized
  // outcome; link it back to the originating Compass recommendation.
  void linkOutcomeSignal(sc, user.id, recipientId, "invited", "route:circle_invite");

  void notifyCircleInvited(sc, { actorId: user.id, recipientId, inviteId: (invite as any).id });
  res.status(201).json({ inviteId: (invite as any).id, status: "pending" });
});

/* ===========================================================================
 * POST /circle-invites/:inviteId/accept
 * ===========================================================================
 * Accepting is the only way to a circle_memberships row: here and in
 * POST /me/requests/circle_invite/:id/accept, both through acceptCircleInvite.
 * Friendship alone never does this.
 */
router.post("/circle-invites/:inviteId/accept", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { inviteId } = req.params;
  if (!isUuid(inviteId)) { sendError(res, "invalid_payload", "Invalid invite id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // An unreadable `circle_invites` resolves as `{ data: null }`, which this
  // handler read as "no such invite" and answered 404 -- telling the recipient
  // their invitation does not exist because the database blinked. The direction
  // is safe (nothing is joined), the CLAIM is not.
  const { data: inv, error: invErr } = await sc
    .from("circle_invites").select("id, owner_id, recipient_id, status")
    .eq("id", inviteId).maybeSingle();

  if (invErr) {
    req.log.error({ err: invErr, inviteId }, "circle invite accept: invite read failed — refusing to report 'not found'");
    sendError(res, "degraded_unavailable", "We could not look up that circle invite right now. Please try again shortly.");
    return;
  }
  if (!inv) { sendError(res, "not_found", "Circle invite not found"); return; }
  if ((inv as any).recipient_id !== user.id) { sendError(res, "forbidden", "Only the recipient can accept this invite"); return; }

  // The blocks between the two, the circle's age limit, then both writes: one function for this route and for
  // POST /me/requests/circle_invite/:id/accept (lib/circleStanding.ts). This route once skipped the age limit, which
  // then held only for whoever used the other one.
  //
  // Both writes are checked: an "accepted" without a membership row was a dead end that no retry could leave.
  // An invitation that is already accepted is looked at again instead of refused: an acceptance that lost the
  // database after its writes answered "try again", and its repetition has to end in the circle and in its chat.
  // An invitation that was cancelled or declined is refused as before, and an unfinished acceptance ends with it.
  // If something cannot be read or written on the way, the answer may be repeated until all of it is done.
  const refused = await acceptCircleInvite(sc, sc, inv, req.log);
  if (refused) {
    req.log.error({ err: "err" in refused ? refused.err : undefined, inviteId, code: refused.code }, "circle invite accept: not accepted");
    sendCircleRefusal(res, refused);
    return;
  }

  // Not awaited: the circle's chat. This newer acceptance also opens a row that a removal had closed.
  void syncCircleChatSoon((inv as any).owner_id, sc, req.log);

  res.status(200).json({ status: "accepted", ownerId: (inv as any).owner_id });
});

/* ===========================================================================
 * POST /circle-invites/:inviteId/decline
 * ===========================================================================
 */
router.post("/circle-invites/:inviteId/decline", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { inviteId } = req.params;
  if (!isUuid(inviteId)) { sendError(res, "invalid_payload", "Invalid invite id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: inv, error: invErr } = await sc
    .from("circle_invites").select("id, owner_id, recipient_id, status")
    .eq("id", inviteId).maybeSingle();

  if (invErr) {
    req.log.error({ err: invErr, inviteId }, "circle invite decline: invite read failed — refusing to report 'not found'");
    sendError(res, "degraded_unavailable", "We could not look up that circle invite right now. Please try again shortly.");
    return;
  }
  if (!inv) { sendError(res, "not_found", "Circle invite not found"); return; }
  if ((inv as any).recipient_id !== user.id) { sendError(res, "forbidden", "Only the recipient can decline this invite"); return; }

  // DECLINING IS A REFUSAL OF ENTRY, AND THIS ONE WAS REPORTED BLIND. The update
  // was awaited into nothing: a failed write left the invite PENDING -- still in
  // the recipient's inbox, still acceptable, still counting as an outstanding
  // invitation to that user's trusted circle -- while the response said
  // `{ status: "declined" }`. Refusing to join is exactly the answer that must
  // not be assumed, so a failed write is now reported instead of asserted, and
  // what an unfinished acceptance left in the circle ends too (lib/circleStanding.ts).
  const refused = await closeCircleInvite(sc, inv, "declined", req.log);
  if (refused) {
    req.log.error({ err: refused.err, inviteId, code: refused.code }, "circle invite decline: not declined");
    sendCircleRefusal(res, refused);
    return;
  }

  res.status(200).json({ status: "declined" });
});

/* ===========================================================================
 * DELETE /circles/:circleOwnerId/members/:memberId
 * Only the circle owner may remove an accepted member.
 * Sets left_at on the member's chat thread row; if that fails, nobody is removed.
 * ===========================================================================
 */
router.delete("/circles/:circleOwnerId/members/:memberId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;

  const { circleOwnerId, memberId } = req.params;
  if (!isUuid(circleOwnerId)) { sendError(res, "invalid_payload", "Invalid circleOwnerId"); return; }
  if (!isUuid(memberId)) { sendError(res, "invalid_payload", "Invalid memberId"); return; }

  if (user.id !== circleOwnerId) {
    sendError(res, "forbidden", "Only the circle owner may remove members"); return;
  }
  if (memberId === circleOwnerId) {
    sendError(res, "invalid_payload", "Cannot remove yourself from your own circle"); return;
  }

  const { data: membership, error: membershipErr } = await sc
    .from("circle_memberships")
    .select("other_id")
    .eq("user_id", circleOwnerId)
    .eq("other_id", memberId)
    .maybeSingle();

  // An unreadable circle_memberships resolved as `{ data: null }` and was
  // reported as "Membership not found" -- an owner trying to eject someone from
  // their trusted circle was told that person is not in it. Nothing destructive
  // followed, but the claim is false and the owner stops trying.
  if (membershipErr) {
    req.log.error(
      { err: membershipErr, circleOwnerId, memberId },
      "circle member removal: membership read failed — refusing to report 'not a member'",
    );
    sendError(res, "degraded_unavailable", "We could not check that membership right now. Please try again shortly.");
    return;
  }
  if (!membership) {
    // A second tap, or a lost reply: the removal ended the invitation, and that is what is left of it.
    const { data: ended, error: endedErr } = await sc.from("circle_invites").select("status").eq("owner_id", circleOwnerId).eq("recipient_id", memberId).maybeSingle();
    if (endedErr) { circleUnreadable(req, res, endedErr); return; } if ((ended as any)?.status === "cancelled") { res.status(200).json({ status: "removed", memberId }); return; }
    sendError(res, "not_found", "Membership not found"); return;
  }

  // The invitation ends with the membership. An accepted one is the member's consent (lib/circleConsent.ts), and a
  // pending one belongs to an acceptance that stopped halfway: with it the person could put themselves back. It is
  // ended FIRST: if the delete below fails, the owner can try again, and an acceptance at this same moment finds its
  // invitation cancelled and takes its membership back (enterCircle). POST /circle-invites opens a cancelled one again.
  const { error: inviteErr } = await sc
    .from("circle_invites")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("owner_id", circleOwnerId)
    .eq("recipient_id", memberId)
    .in("status", ["pending", "accepted"]);
  if (inviteErr) {
    req.log.error({ err: inviteErr, circleOwnerId, memberId }, "circle member removal: the invitation could not be ended — nothing removed");
    sendError(res, "db_error", inviteErr.message);
    return;
  }
  const seat = await closeCircleChatSeat(sc, circleOwnerId, memberId); if (!seat.ok) { req.log.error({ err: seat.error, circleOwnerId, memberId }, "circle member removal: the chat could not be closed — the membership was kept"); sendError(res, "degraded_unavailable", "We could not close the circle chat for this person, so they are still in your circle. Please try again."); return; } // also before the delete: afterwards the owner could not try again
  // ── THE REMOVAL ITSELF WAS ASSERTED, NOT OBSERVED ─────────────────────────
  // This delete was awaited into nothing. supabase-js resolves a failed DELETE
  // as `{ error }`, so the row could survive and the response still said
  // `{ status: "removed" }` with a 200. The person the owner just ejected from
  // their trusted circle keeps a circle_memberships row -- which is what
  // lib/privacyResolver.ts, routes/events.ts, routes/groupChat.ts,
  // routes/meetups.ts and compass all read to grant circle-visibility access to
  // posts, events, meetups and group chat. A revocation that did not happen,
  // reported as done, is the worst lie this route can tell, and the unfriend
  // handler directly below already checks its delete: the file disagreed with
  // itself.
  //
  // `.select("other_id")` is added so `error === null` is not the only evidence:
  // PostgREST answers a zero-row DELETE with the same 204 as a successful one,
  // and the membership was READ as present two statements ago, so zero rows
  // deleted here means something removed it in between (a concurrent removal --
  // benign, same end state) OR the filters did not match. The returned rows make
  // that observable instead of assumed; the end state ("not a member") is true
  // in both zero-row cases, so only a real error refuses.
  const { error: deleteErr } = await sc
    .from("circle_memberships")
    .delete()
    .eq("user_id", circleOwnerId)
    .eq("other_id", memberId)
    .select("other_id");

  if (deleteErr) {
    req.log.error(
      { err: deleteErr, circleOwnerId, memberId },
      "circle member removal FAILED — the member still has circle access and must not be told otherwise",
    );
    sendError(res, "db_error", deleteErr.message); if (seat.closedIn) void announceDeparture(sc, seat.closedIn, memberId); // they are out of the chat all the same, and the next try does not close it again
    return;
  }

  // Once more, now that the membership is gone: a sync that ran between the two
  // may have opened the chat again. The removal itself is done, so a failure here
  // is logged and does not unsay it. A sync that is still running reads the circle
  // again after its own writes (settleCircleSeats in lib/chatSync.ts).
  const again = await closeCircleChatSeat(sc, circleOwnerId, memberId);
  if (!again.ok) {
    req.log.error(
      { err: again.error, circleOwnerId, memberId },
      "circle chat: could not confirm that it stayed closed after the removal — the removed member may retain chat access",
    );
  }

  res.status(200).json({ status: "removed", memberId }); const closedIn = seat.closedIn ?? (again.ok ? again.closedIn : undefined); if (closedIn) void announceDeparture(sc, closedIn, memberId); // not before the membership is gone: a phone that opens the circle's chat again until then is let in
});


/* ===========================================================================
 * DELETE /me/friends/:friendId  — remove a friendship (unfriend)
 * ===========================================================================
 * Either party may remove the friendship.  Deletes the normalized row from
 * user_friendships; its request closes with it (friend_pair_parted, 4469), so both can ask again.  When there is none (any more), what was asked for is so: the same answer.
 */
router.delete("/me/friends/:friendId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;

  const { friendId } = req.params;
  if (!isUuid(friendId)) { sendError(res, "invalid_payload", "Invalid friendId"); return; }
  if (friendId === user.id) { sendError(res, "invalid_payload", "Cannot unfriend yourself"); return; }

  const [a, b] = normalizedFriendshipPair(user.id, friendId);

  const { error } = await sc
    .from("user_friendships")
    .delete()
    .eq("user_a", a)
    .eq("user_b", b);

  if (error) { sendError(res, "db_error", "Failed to remove friendship", { exposeDetail: true }); return; }

  res.status(200).json({ status: "removed", friendId });
});

export default router;

/** The circle, or the block that decides who is in it, could not be read: try again, never "you are not in it". */
function circleUnreadable(req: Request, res: Response, err: unknown): void {
  req.log.error({ err }, "circle unreadable");
  sendError(res, "degraded_unavailable", "We could not load this circle right now. Please try again shortly.");
}

/** A friend request could not be read: try again, never "there is no such request". */
function requestUnreadable(req: Request, res: Response, err: unknown): void {
  req.log.error({ err, requestId: req.params.requestId }, "friend request unreadable");
  sendError(res, "degraded_unavailable", "We could not look up that friend request right now. Please try again shortly.");
}

/** Nothing was written: the same invitation came twice at once, and the other one is stored and told. While it waits, that is the answer. */
async function answerInviteMeanwhile(res: Response, sc: any, ownerId: string, recipientId: string): Promise<void> {
  const { data, error } = await sc.from("circle_invites").select("id, status").eq("owner_id", ownerId).eq("recipient_id", recipientId).maybeSingle();
  if (!error && data?.status === "pending") { res.status(200).json({ inviteId: data.id, status: "pending", idempotent: true }); return; }
  sendError(res, "degraded_unavailable", "We could not check your existing circle invites right now. Please try again shortly.");
}

/** The same words across a block and in the pause after a declined invitation. Alone they do not say which; with what GET /users/:id/interaction-context says about a block, the owner can tell. */
const CANNOT_INVITE_NOW = "You cannot invite this person to your circle right now.";

/** Asked before an invitation is opened. After a decline there is a pause (lib/circleStanding.ts); true when the answer is sent. */
async function refusedByPause(req: Request, res: Response, sc: Parameters<typeof circleInvitationsPaused>[0], ownerId: string, recipientId: string, invitation?: Parameters<typeof circleInvitationsPaused>[3]): Promise<boolean> {
  const paused = await circleInvitationsPaused(sc, ownerId, recipientId, invitation);
  if (paused === false) return false;
  if (paused === true) { sendError(res, "forbidden", CANNOT_INVITE_NOW); return true; }
  req.log.error({ err: paused.unreadable, recipientId }, "circle invite: the pause after a decline is unreadable — nothing sent");
  sendError(res, "degraded_unavailable", "We could not check whether you can invite this person right now. Please try again shortly.");
  return true;
}

import { readByIds } from "../lib/idParts.js";

import { invitationRevision, replayInvitation, reviewedInvitation, respondLegacyInvitation, declineHost, closeOwnJoinRequest } from "../domain/trips/commands/tripInviteResponse.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readBlockExclusions, isExcluded } from "../lib/exclusionSet.js";
import { isPendingTripInvite } from "../domain/trips/invariants/tripMembership.js"; import { invitesStillAdmitting } from "../lib/meetupTripAccess.js";
/**
 * Unified Request Inbox
 *
 * GET  /me/requests       — all-status list (friend, circle, trip) split incoming/outgoing
 * GET  /me/requests/count — incoming-only pending count for the nav badge
 *
 * POST /me/requests/friend_request/:id/accept|decline|cancel
 * POST /me/requests/circle_invite/:id/accept|decline
 * POST /me/requests/trip_invite/:tripId/accept|decline
 * POST /me/requests/trip_invite/:tripId/cancel   (body: { inviteeId })
 *
 * All writes use auth.client (service-role, JWT-verified) so they work in tests
 * via the _setTestClient slot in http.ts.
 */
import { readTripAcceptanceHost } from "../lib/tripTrustGate.js";
import { isTripOwner, canInviteParticipant } from "../domain/trips/policies/tripPolicy.js";
import { tripHasEnded } from "../domain/trips/invariants/tripStatus.js";
import { Router, type Request, type Response } from "express";
import { requireUser, sendError } from "../lib/http";
import { notifyFriendAccepted, notifyTripInviteAccepted } from "../services/notifications/socialActivityNotifier.js";
import { isUuid } from "../lib/friendDecisions"; import { decideFriendRequest, refuseFriendAnswer, refuseUndecided, sameAnswerAgain, answeredMeanwhile } from "../lib/friendRequestAnswer.js";
import { getServiceClient } from "../lib/supabase"; import { syncCircleChatSoon } from "../lib/chatSync.js";
import {
  // One function for both accept routes and one for the cancel and both declines
  // (the others are in routes/friends.ts). The age limit of a circle, which was
  // asked for here only, is part of the first: lib/circleAge.ts.
  acceptCircleInvite,
  closeCircleInvite,
  sendCircleRefusal,
} from "../lib/circleStanding.js";
import { resolveInteractionPermissions } from "../services/interactionPermissions.js";
import { nameVisibilitySet, sanitizeIdentity } from "../lib/publicIdentity";
import { syncTripChatMembers } from "../lib/chatSync.js";
import {
  isTripKernelEnabled,
  readCommandEnvelope,
  executeTripCommand,
  sendKernelRejection,
  setTripVersionHeader,
} from "../domain/trips/commands/tripKernel.js";
import { randomUUID } from "node:crypto";
import { apiShutdown } from "../lib/apiShutdown.js";
const router = Router();

/**
 * Trip Kernel gate (Trips spec §4; domain/trips/commands/tripKernel.ts; migrations 2420/2450).
 * `sc` is auth.client — the service-role client — which is what the kernel
 * function requires. Returns it when `trip_kernel_enabled` is TRUE, else null;
 * null uses the legacy invitation transaction without a kernel event. The flag read
 * is fail-closed. Same shape as routes/trips.ts.
 */
async function tripKernel(sc: any): Promise<any | null> {
  return (await isTripKernelEnabled(sc)) ? sc : null;
}

const PROFILE_PUBLIC = "id, handle, name, avatar_url";

interface Actor {
  id: string;
  handle: string | null;
  name: string | null;
  avatarUrl: string | null;
}

interface InboxItem {
  id: string;
  type: "friend_request" | "circle_invite" | "trip_invite";
  direction: "incoming" | "outgoing";
  status: string;
  actor: Actor | null;
  targetName: string | null;
  createdAt: string;
  invitationRevision?: string;
}

function profileToActor(p: any): Actor | null {
  if (!p) return null;
  return { id: p.id, handle: p.handle ?? null, name: p.name ?? null, avatarUrl: p.avatar_url ?? null };
}

async function batchProfiles(sc: any, ids: string[], viewerId: string): Promise<Record<string, any>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (uniq.length === 0) return {};
  const { data } = await sc.from("profiles").select(PROFILE_PUBLIC).in("id", uniq);
  const allowedNames = await nameVisibilitySet(sc, uniq);
  const map: Record<string, any> = {};
  for (const p of (data ?? [])) map[p.id] = sanitizeIdentity(p as any, allowedNames, viewerId);
  return map;
}

interface PendingTrip { trip_id: string; created_at: string; status?: string | null }
interface OutgoingTrip extends PendingTrip { user_id: string }

/** Read the current trip after collecting candidates. Membership rows do not
 * establish who owns an older or transferred trip. Only fetch profiles for
 * visible pairs. The badge uses the same rules without loading profiles. */
async function visibleTripRequests(sc: SupabaseClient, viewer: string,
    incoming: PendingTrip[], outgoing: OutgoingTrip[] = []) {
  const ids = [...new Set([...incoming, ...outgoing].map(r => r.trip_id))];
  const active = new Map<string, {owner_id:string; title:string|null}>();
  for (let offset = 0; offset < ids.length; offset += 100) {
    const {data, error} = await sc.from("trips").select("id, owner_id, title, status, end_date, timezone")
      .in("id", ids.slice(offset, offset + 100));
    if (error || !data) return null;
    for (const trip of data) {
      if (trip.owner_id && !tripHasEnded(trip)) active.set(trip.id, trip);
    }
  }
  const received = incoming.flatMap(row => {
    const trip = active.get(row.trip_id);
    return trip && !isTripOwner(trip,{userId:viewer}) ? [{...row, trip}] : [];
  });
  const sent = outgoing.flatMap(row => {
    const trip = active.get(row.trip_id);
    return trip && isTripOwner(trip,{userId:viewer}) && row.user_id !== viewer ? [{...row, trip}] : [];
  });
  const among = [...new Set([...received.map(r => r.trip.owner_id), ...sent.map(r => r.user_id)])];
  const blocks = await readBlockExclusions(sc, viewer, {among});
  if (!blocks.ok) return null;
  return {
    received: received.filter(row => !isExcluded(blocks,row.trip.owner_id)),
    sent: sent.filter(row => !isExcluded(blocks,row.user_id)),
  };
}

/** The circle invitations without a block, in either direction, between the viewer and the other person. Null when unread. */
async function circleInvitesAcrossNoBlock<T>(sc: SupabaseClient, viewer: string, invites: T[], other: (invite: T) => string): Promise<T[] | null> {
  const blocks = await readBlockExclusions(sc, viewer, {among: [...new Set(invites.map(other))]});
  return blocks.ok ? invites.filter(invite => !isExcluded(blocks,other(invite))) : null;
}

/* =============================================================================
 * GET /me/requests
 * =============================================================================
 * Returns social request items of every status (pending, accepted, declined, cancelled, invited) for history and
 * status chips, except a circle invitation the viewer sent and the other person declined.
 * Items are sorted globally newest-first.
 * =============================================================================
 */
router.get("/me/requests", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;

  // ── 1. Fan out all reads ────────────────────────────────────────────────────
  const [
    { data: frIn, error: frInErr },
    { data: frOut, error: frOutErr },
    { data: ciIn, error: ciInErr },
    { data: ciOut, error: ciOutErr },
    { data: tripHistory, error: tripHistoryErr },
    { data: ownedTrips, error: ownedTripsErr },
  ] = await Promise.all([
    sc.from("friend_requests").select("id, status, created_at, requester_id")
      .eq("recipient_id", user.id).order("created_at", { ascending: false }),
    sc.from("friend_requests").select("id, status, created_at, recipient_id")
      .eq("requester_id", user.id).order("created_at", { ascending: false }),
    sc.from("circle_invites").select("id, status, created_at, owner_id")
      .eq("recipient_id", user.id).order("created_at", { ascending: false }),
    sc.from("circle_invites").select("id, status, created_at, recipient_id")
      .eq("owner_id", user.id).order("created_at", { ascending: false }),
    // Incoming trip invites (user is invitee)
    sc.from("trip_members").select("trip_id, created_at, role, status")
      .eq("user_id", user.id).eq("role", "invited").order("created_at", { ascending: false }),
    // Trips user owns (for outgoing trip invites)
    sc.from("trips").select("id").eq("owner_id", user.id),
  ]);
  if (frInErr || frOutErr || ciInErr || ciOutErr || tripHistoryErr || ownedTripsErr
      || !frIn || !frOut || !ciIn || !ciOut || !tripHistory || !ownedTrips) {
    sendError(res,"degraded_unavailable","Could not load requests. Please try again."); return;
  }

  // ── 2. Outgoing trip invites (people I invited to my trips) ────────────────
  const ownedTripIds = ownedTrips.map(row => row.id);
  const outgoing: OutgoingTrip[] = [];
  for (let offset = 0; offset < ownedTripIds.length; offset += 100) {
    const { data: invitees, error } = await sc.from("trip_members")
      .select("trip_id, user_id, created_at, role, status")
      .in("trip_id", ownedTripIds.slice(offset, offset + 100))
      .eq("role", "invited")
      .order("created_at", { ascending: false });
    if (error || !invitees) { sendError(res,"degraded_unavailable","Could not load outgoing invitations."); return; }
    outgoing.push(...invitees.filter(isPendingTripInvite));
  }

  // ── 3. Recheck trip authority and visibility before enrichment ────────────
  const visible = await visibleTripRequests(sc,user.id,tripHistory.filter(isPendingTripInvite),outgoing);
  if (!visible) { sendError(res,"degraded_unavailable","Could not check trip invitations."); return; }

  const [circleIn, circleOut] = await Promise.all([
    circleInvitesAcrossNoBlock(sc,user.id,ciIn,r => r.owner_id),
    circleInvitesAcrossNoBlock(sc,user.id,ciOut.filter(r => r.status !== "declined"),r => r.recipient_id), // left out as across a block, so this list does not name a decline
  ]);
  if (!circleIn || !circleOut) { sendError(res,"degraded_unavailable","Could not check circle invitations."); return; }

  // ── 4. Batch-fetch all actor profiles ─────────────────────────────────────
  const actorIds = [
    ...(frIn ?? []).map((r: any) => r.requester_id),
    ...(frOut ?? []).map((r: any) => r.recipient_id),
    ...circleIn.map(r => r.owner_id),
    ...circleOut.map(r => r.recipient_id),
    ...visible.received.map(r => r.trip.owner_id),           // trip owners (for incoming)
    ...visible.sent.map(r => r.user_id), // invitees (for outgoing)
  ];
  const profileMap = await batchProfiles(sc, actorIds, user.id);

  // ── 5. Assemble items ──────────────────────────────────────────────────────
  const items: InboxItem[] = [];

  for (const r of (frIn ?? [])) {
    items.push({
      id: r.id, type: "friend_request", direction: "incoming", status: r.status,
      actor: profileToActor(profileMap[r.requester_id]), targetName: null, createdAt: r.created_at,
    });
  }
  for (const r of circleIn) {
    items.push({
      id: r.id, type: "circle_invite", direction: "incoming", status: r.status,
      actor: profileToActor(profileMap[r.owner_id]), targetName: null, createdAt: r.created_at,
    });
  }
  for (const r of visible.received) {
    items.push({
      id: r.trip_id, type: "trip_invite", direction: "incoming", status: "invited",
      invitationRevision: invitationRevision(r.trip_id,user.id,r.trip.owner_id,r),
      actor: profileToActor(profileMap[r.trip.owner_id]),
      targetName: r.trip.title ?? null, createdAt: r.created_at,
    });
  }
  for (const r of (frOut ?? [])) {
    items.push({
      id: r.id, type: "friend_request", direction: "outgoing", status: r.status,
      actor: profileToActor(profileMap[r.recipient_id]), targetName: null, createdAt: r.created_at,
    });
  }
  for (const r of circleOut) {
    items.push({
      id: r.id, type: "circle_invite", direction: "outgoing", status: r.status,
      actor: profileToActor(profileMap[r.recipient_id]), targetName: null, createdAt: r.created_at,
    });
  }
  for (const r of visible.sent) {
    // Compound ID: tripId|inviteeId — the owner needs this for cancel
    items.push({
      id: `${r.trip_id}|${r.user_id}`, type: "trip_invite", direction: "outgoing", status: "invited",
      invitationRevision: invitationRevision(r.trip_id,r.user_id,r.trip.owner_id,r),
      actor: profileToActor(profileMap[r.user_id]),
      targetName: r.trip.title ?? null, createdAt: r.created_at,
    });
  }

  // ── 6. Sort globally newest-first ─────────────────────────────────────────
  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  res.status(200).json({ items });
});

/* =============================================================================
 * GET /me/requests/count  — incoming pending count for nav badge
 * =============================================================================
 */
router.get("/me/requests/count", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;

  const [{ data: frRows, error: frRowsErr }, { data: ciRows, error: ciRowsErr }, { data: tiRows, error: tiRowsErr }, { data: miRows, error: miRowsErr }] = await Promise.all([
    sc.from("friend_requests").select("id").eq("recipient_id", user.id).eq("status", "pending"),
    sc.from("circle_invites").select("id, owner_id").eq("recipient_id", user.id).eq("status", "pending"),
    sc.from("trip_members").select("trip_id, created_at, role, status").eq("user_id", user.id).eq("role", "invited"),
    sc.from("meetup_invites").select("meetup_id").eq("user_id", user.id).eq("status", "pending"),
  ]);

  if (frRowsErr || ciRowsErr || tiRowsErr || miRowsErr || !frRows || !ciRows || !tiRows || !miRows) {
    sendError(res,"degraded_unavailable","Could not count requests."); return;
  }
  const [visible, meetupInvites, circleInvites] = await Promise.all([visibleTripRequests(sc,user.id,tiRows.filter(isPendingTripInvite)), invitesStillAdmitting(sc, miRows, user.id),
    circleInvitesAcrossNoBlock(sc,user.id,ciRows,r => r.owner_id)]);
  if (!circleInvites) { sendError(res,"degraded_unavailable","Could not check circle invitations."); return; }
  if (!visible || !meetupInvites) { sendError(res,"degraded_unavailable",visible ? "Could not check meetup invitations." : "Could not check trip invitations."); return; }
  const count = frRows.length + circleInvites.length + visible.received.length + meetupInvites.length;
  res.status(200).json({ count });
});

/* =============================================================================
 * POST /me/requests/friend_request/:id/accept
 * Only the recipient may accept.  Creates user_friendships row.
 * =============================================================================
 */
router.post("/me/requests/friend_request/:id/accept", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;
  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid request id"); return; }

  const { data: fr, error: frErr } = await sc.from("friend_requests")
    .select("id, requester_id, recipient_id, status").eq("id", id).maybeSingle();
  if (frErr) { requestUnreadable(req, res, frErr); return; } if (!fr) { sendError(res, "not_found", "Friend request not found"); return; }
  if (fr.status !== "pending") { const again = await sameAnswerAgain(getServiceClient(), fr, user.id, "accept"); if (again) { res.status(200).json({ status: "friends", requestId: id }); return; } sendError(res, "invalid_payload", `Request is already ${fr.status}`); return; }
  if (fr.recipient_id !== user.id) { sendError(res, "forbidden", "Only the recipient may accept this request"); return; }

  // Permission engine — suspended recipient cannot accept; requester may have blocked recipient
  const permSc = getServiceClient();
  if (!permSc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  try {
    const perms = await resolveInteractionPermissions(permSc, user.id, fr.requester_id);
    if (!perms.canAcceptFriendRequest) {
      const again = await answeredMeanwhile(permSc, fr, user.id, "accept"); if (again) { res.status(200).json({ status: "friends", requestId: id }); return; }
      sendError(res, "forbidden", "Cannot accept this friend request");
      return;
    }
  } catch (err) {
    req.log.error({ err }, "permission engine failed for friend request accept");
    sendError(res, "db_error", "Permission check failed", { exposeDetail: true });
    return;
  }

  // The request and the friendship are stored together, or neither is: after an
  // error the request is still open and the same tap works again. A block, a
  // withdrawal or a second tap at the same moment waits for this one or goes
  // before it, and whoever comes second is told what is stored (migration 4469,
  // the same decision as POST /friend-requests/:requestId/accept).
  const { decision, error: acceptErr } = await decideFriendRequest(permSc, user.id, fr.requester_id, "accept", { requestId: fr.id });
  if (acceptErr) {
    refuseUndecided(req, res, acceptErr,
      { action: "accept", requestId: id });
    return;
  }
  if (decision.result !== "friends") {
    const again = decision.result === "answered" ? await answeredMeanwhile(permSc, fr, user.id, "accept", decision.status) : null; // the same tap twice at once
    if (again) { res.status(200).json({ status: "friends", requestId: id }); return; }
    refuseFriendAnswer(res, decision, "accept");
    return;
  }

  if (decision.changed) void notifyFriendAccepted(permSc, { actorId: user.id, requesterId: fr.requester_id, requestId: fr.id, at: decision.at });
  res.status(200).json({ status: "friends", requestId: id });
});

/* =============================================================================
 * POST /me/requests/friend_request/:id/decline
 * Only the recipient may decline.
 * =============================================================================
 */
router.post("/me/requests/friend_request/:id/decline", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;
  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid request id"); return; }

  const { data: fr, error: frErr } = await sc.from("friend_requests")
    .select("id, requester_id, recipient_id, status").eq("id", id).maybeSingle();
  if (frErr) { requestUnreadable(req, res, frErr); return; } if (!fr) { sendError(res, "not_found", "Friend request not found"); return; }
  if (fr.status !== "pending") { const again = await sameAnswerAgain(getServiceClient(), fr, user.id, "decline"); if (again) { res.status(200).json({ status: "declined", requestId: id }); return; } sendError(res, "invalid_payload", `Request is already ${fr.status}`); return; }
  if (fr.recipient_id !== user.id) { sendError(res, "forbidden", "Only the recipient may decline this request"); return; }

  // Permission engine — suspended recipient cannot decline
  const permScD = getServiceClient();
  if (!permScD) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  try {
    const perms = await resolveInteractionPermissions(permScD, user.id, fr.requester_id);
    if (!perms.canDeclineFriendRequest) {
      const again = await answeredMeanwhile(permScD, fr, user.id, "decline"); if (again) { res.status(200).json({ status: "declined", requestId: id }); return; }
      sendError(res, "forbidden", "Cannot decline this friend request");
      return;
    }
  } catch (err) {
    req.log.error({ err }, "permission engine failed for friend request decline");
    sendError(res, "db_error", "Permission check failed", { exposeDetail: true });
    return;
  }

  // Anti-retaliation cooldown: requester cannot re-send for 24 hours after a
  // decline. It is stored with it (migration 4469); without it the decline stands.
  const { decision, error: declineErr } = await decideFriendRequest(permScD, user.id, fr.requester_id, "decline", { requestId: fr.id });
  if (declineErr) {
    refuseUndecided(req, res, declineErr,
      { action: "decline", requestId: id });
    return;
  }
  if (decision.result !== "declined") {
    const again = decision.result === "answered" ? await answeredMeanwhile(permScD, fr, user.id, "decline", decision.status) : null; // the same tap twice at once
    if (again) { res.status(200).json({ status: "declined", requestId: id }); return; }
    refuseFriendAnswer(res, decision, "decline");
    return;
  }
  if (!decision.paused) {
    req.log.error({ requestId: id }, "friend request declined, but the 24h anti-retaliation cooldown was NOT written");
  }

  res.status(200).json({ status: "declined", requestId: id });
});

/* =============================================================================
 * POST /me/requests/friend_request/:id/cancel
 * Only the requester may cancel.
 * =============================================================================
 */
router.post("/me/requests/friend_request/:id/cancel", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;
  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid request id"); return; }

  const { data: fr, error: frErr } = await sc.from("friend_requests")
    .select("id, requester_id, recipient_id, status").eq("id", id).maybeSingle();
  if (frErr) { requestUnreadable(req, res, frErr); return; } if (!fr) { sendError(res, "not_found", "Friend request not found"); return; }
  if (fr.status !== "pending") { const again = await sameAnswerAgain(getServiceClient(), fr, user.id, "cancel"); if (again) { res.status(200).json({ status: "cancelled", requestId: id }); return; } sendError(res, "invalid_payload", `Request is already ${fr.status}`); return; }
  if (fr.requester_id !== user.id) { sendError(res, "forbidden", "Only the requester may cancel this request"); return; }

  // Permission engine — verify requester still owns an outgoing request (canCancelFriendRequest)
  const permScC = getServiceClient();
  if (!permScC) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  try {
    const perms = await resolveInteractionPermissions(permScC, user.id, fr.recipient_id);
    if (!perms.canCancelFriendRequest) {
      const again = await answeredMeanwhile(permScC, fr, user.id, "cancel"); if (again) { res.status(200).json({ status: "cancelled", requestId: id }); return; }
      sendError(res, "forbidden", "Cannot cancel this friend request");
      return;
    }
  } catch (err) {
    req.log.error({ err }, "permission engine failed for friend request cancel");
    sendError(res, "db_error", "Permission check failed", { exposeDetail: true });
    return;
  }

  // Withdrawn only while nobody has answered it. An accept that was stored first
  // stands: the two are friends then, and the answer says that the request is
  // already accepted (migration 4469).
  const { decision, error: cancelErr } = await decideFriendRequest(permScC, user.id, fr.recipient_id, "cancel", { requestId: fr.id });
  if (cancelErr) {
    refuseUndecided(req, res, cancelErr,
      { action: "cancel", requestId: id });
    return;
  }
  if (decision.result !== "cancelled") {
    const again = decision.result === "answered" ? await answeredMeanwhile(permScC, fr, user.id, "cancel", decision.status) : null; // the same tap twice at once
    if (again) { res.status(200).json({ status: "cancelled", requestId: id }); return; }
    refuseFriendAnswer(res, decision, "cancel");
    return;
  }
  res.status(200).json({ status: "cancelled", requestId: id });
});

/* =============================================================================
 * POST /me/requests/circle_invite/:id/accept
 * Only the recipient may accept.  Creates circle_memberships row (lib/circleStanding.ts,
 * the same writes as POST /circle-invites/:inviteId/accept).
 * =============================================================================
 */
router.post("/me/requests/circle_invite/:id/accept", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;
  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid invite id"); return; }

  const { data: inv, error: invErr } = await sc.from("circle_invites")
    .select("id, owner_id, recipient_id, status").eq("id", id).maybeSingle();
  if (invErr) {
    req.log.error({ err: invErr, inviteId: id }, "circle invite accept: invite read failed — refusing to report 'not found'");
    sendError(res, "degraded_unavailable", "We could not look up that circle invite right now. Please try again shortly.");
    return;
  }
  if (!inv) { sendError(res, "not_found", "Circle invite not found"); return; }
  if (inv.recipient_id !== user.id) { sendError(res, "forbidden", "Only the recipient may accept this invite"); return; }

  const serviceClient = getServiceClient();
  const refused = await acceptCircleInvite(sc, serviceClient, inv, req.log);
  if (refused) {
    req.log.error({ err: "err" in refused ? refused.err : undefined, inviteId: id, code: refused.code }, "circle invite accept: not accepted");
    sendCircleRefusal(res, refused);
    return;
  }
  void syncCircleChatSoon(inv.owner_id, serviceClient ?? sc, req.log);
  res.status(200).json({ status: "accepted", ownerId: inv.owner_id });
});

/* =============================================================================
 * POST /me/requests/circle_invite/:id/cancel
 * Only the owner (sender) may cancel a pending invite.
 * =============================================================================
 */
router.post("/me/requests/circle_invite/:id/cancel", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;
  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid invite id"); return; }

  const { data: inv, error: invErr } = await sc.from("circle_invites")
    .select("id, owner_id, recipient_id, status").eq("id", id).maybeSingle();
  if (invErr) {
    req.log.error({ err: invErr, inviteId: id }, "circle invite cancel: invite read failed — refusing to report 'not found'");
    sendError(res, "degraded_unavailable", "We could not look up that circle invite right now. Please try again shortly.");
    return;
  }
  if (!inv) { sendError(res, "not_found", "Circle invite not found"); return; }
  if (inv.owner_id !== user.id) { sendError(res, "forbidden", "Only the invite owner may cancel this invite"); return; }

  const refused = await closeCircleInvite(sc, inv, "cancelled", req.log);
  if (refused) {
    req.log.error({ err: refused.err, inviteId: id, code: refused.code }, "circle invite cancel: not cancelled");
    sendCircleRefusal(res, refused);
    return;
  }
  res.status(200).json({ status: "cancelled" });
});

/* =============================================================================
 * POST /me/requests/circle_invite/:id/decline
 * Only the recipient may decline.
 * =============================================================================
 */
router.post("/me/requests/circle_invite/:id/decline", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;
  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid invite id"); return; }

  const { data: inv, error: invErr } = await sc.from("circle_invites")
    .select("id, owner_id, recipient_id, status").eq("id", id).maybeSingle();
  if (invErr) {
    req.log.error({ err: invErr, inviteId: id }, "circle invite decline: invite read failed — refusing to report 'not found'");
    sendError(res, "degraded_unavailable", "We could not look up that circle invite right now. Please try again shortly.");
    return;
  }
  if (!inv) { sendError(res, "not_found", "Circle invite not found"); return; }
  if (inv.recipient_id !== user.id) { sendError(res, "forbidden", "Only the recipient may decline this invite"); return; }

  const refused = await closeCircleInvite(sc, inv, "declined", req.log);
  if (refused) {
    req.log.error({ err: refused.err, inviteId: id, code: refused.code }, "circle invite decline: not declined");
    sendCircleRefusal(res, refused);
    return;
  }

  // closeCircleInvite has also written the pause: the owner cannot invite this person again for 48 hours
  // (POST /circle-invites in routes/friends.ts asks for it).
  res.status(200).json({ status: "declined" });
});

/* =============================================================================
 * POST /me/requests/trip_invite/:tripId/accept
 * Only the invitee may accept (role 'invited' → 'member').
 * =============================================================================
 */
router.post("/me/requests/trip_invite/:tripId/accept", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;
  const { tripId } = req.params;
  if (!isUuid(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }

  const { data: tm, error: tmErr } = await sc.from("trip_members")
    .select("trip_id, user_id, role, status, created_at").eq("trip_id", tripId).eq("user_id", user.id).maybeSingle();
  if (tmErr) { sendError(res, "degraded_unavailable", "Could not verify this invitation"); return; }
  const answer = { status: "member", tripId };
  if ((!tm || !isPendingTripInvite(tm)) &&
      await replayInvitation(req,res,sc,tripId,user.id,user.id,"accept",answer)) return;
  if (!tm || (tm.role === "invited" && !isPendingTripInvite(tm))) { sendError(res, "not_found", "Trip invite not found"); return; }
  if (tm.role !== "invited") { sendError(res, "invalid_payload", `Trip membership is already '${tm.role}'`); return; }

  const host = await readTripAcceptanceHost(res, sc, tripId, user.id);
  if (!host) return;

  // Trip Kernel path (ACCEPT_INVITE, contract v2). The invitee is the actor;
  // the kernel requires exactly an 'invited' row for them. The legacy RPC
  // verifies the same invitation is still pending.
  const review = reviewedInvitation(req,res,tripId,user.id,tm,host);
  if (!review) return;
  const kernelAccept = await tripKernel(sc);
  if (kernelAccept) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernelAccept, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "ACCEPT_INVITE",
      payload: { invitation: review.invitation },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    if (Number.isSafeInteger(r.version) && r.version > 0) setTripVersionHeader(res, r.version);
    // Both screens can read the pending row before either answer commits.
    // A duplicate must not close a newer request or notify the host twice.
    if (r.duplicate) { res.status(200).json(answer); return; }
    await closeOwnJoinRequest(sc, tripId, user.id);
  } else {
    const result = await respondLegacyInvitation(sc, res, "accept", tripId, user.id, user.id, review);
    if (!result) return;
    if (result.duplicate) { res.status(200).json(answer); return; }
  }
  // As acceptance from Trips does. Opening the chat repeats this, so a failure here loses nothing.
  void apiShutdown.track(syncTripChatMembers(tripId, sc).catch((e) => req.log.error({ err: e }, "syncTripChatMembers failed")));
  void apiShutdown.track(notifyTripInviteAccepted(getServiceClient(), { actorId: user.id, hostId: host, tripId }));
  res.status(200).json(answer);
});

/* =============================================================================
 * POST /me/requests/trip_invite/:tripId/decline
 * Only the invitee may decline (removes the trip_members row).
 * =============================================================================
 */
router.post("/me/requests/trip_invite/:tripId/decline", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;
  const { tripId } = req.params;
  if (!isUuid(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }

  const { data: tm, error: tmErr } = await sc.from("trip_members")
    .select("trip_id, user_id, role, status, created_at").eq("trip_id", tripId).eq("user_id", user.id).maybeSingle();
  if (tmErr) { sendError(res, "degraded_unavailable", "Could not verify this invitation"); return; }
  const answer = { status: "declined", tripId };
  if ((!tm || !isPendingTripInvite(tm)) &&
      await replayInvitation(req,res,sc,tripId,user.id,user.id,"decline",answer)) return;
  if (!tm || (tm.role === "invited" && !isPendingTripInvite(tm))) { sendError(res, "not_found", "Trip invite not found"); return; }
  if (tm.role !== "invited") { sendError(res, "invalid_payload", `Trip membership is already '${tm.role}'`); return; }

  // Trip Kernel path (DECLINE_INVITE, contract v2). Deletes the row exactly as
  // legacy does; the event is the durable record. The legacy RPC commits the same waiting period.
  const host = await declineHost(sc, res, tripId);
  if (!host) return;
  const review = reviewedInvitation(req,res,tripId,user.id,tm,host);
  if (!review) return;
  const kernelDecline = await tripKernel(sc);
  if (kernelDecline) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernelDecline, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "DECLINE_INVITE",
      payload: { invitation: review.invitation },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    if (Number.isSafeInteger(r.version) && r.version > 0) setTripVersionHeader(res, r.version);
  } else {
    const result = await respondLegacyInvitation(sc, res, "decline", tripId, user.id, user.id, review);
    if (!result) return;
  }
  res.status(200).json(answer);
});

/* =============================================================================
 * POST /me/requests/trip_invite/:tripId/cancel
 * Body: { inviteeId: string }
 * Only the trip owner may cancel a pending invite.
 * =============================================================================
 */
router.post("/me/requests/trip_invite/:tripId/cancel", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;
  const { tripId } = req.params;
  const { inviteeId } = req.body ?? {};

  if (!isUuid(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  if (!inviteeId || !isUuid(inviteeId)) { sendError(res, "invalid_payload", "inviteeId must be a valid UUID"); return; }

  // Verify current user is the trip owner
  const { data: ownerRow, error: ownerErr } = await sc.from("trips")
    .select("id, owner_id").eq("id", tripId).maybeSingle();
  if (ownerErr) { sendError(res,"degraded_unavailable","Could not verify the organizer."); return; }
  if (!ownerRow || !(await canInviteParticipant(sc, {userId:user.id}, tripId, {trip:ownerRow})).allowed) {
    sendError(res, "forbidden", "Only the trip owner may cancel invites"); return;
  }

  const { data: inviteRow, error: inviteErr } = await sc.from("trip_members")
    .select("role, status, created_at").eq("trip_id", tripId).eq("user_id", inviteeId).maybeSingle();
  if (inviteErr) { sendError(res, "degraded_unavailable", "Could not verify this invitation"); return; }
  const answer = { status: "cancelled", tripId, inviteeId };
  if ((!inviteRow || !isPendingTripInvite(inviteRow)) &&
      await replayInvitation(req,res,sc,tripId,user.id,inviteeId,"cancel",answer)) return;
  if (!inviteRow || (inviteRow.role === "invited" && !isPendingTripInvite(inviteRow))) { sendError(res, "not_found", "Invite not found"); return; }
  if (inviteRow.role !== "invited") { sendError(res, "invalid_payload", `Membership is already '${inviteRow.role}'`); return; }

  // The kernel records role_at_removal, distinguishing cancellation from
  // removal. The legacy delete must still match the pending invitation.
  const review = reviewedInvitation(req,res,tripId,inviteeId,inviteRow,user.id);
  if (!review) return;
  const kernelCancel = await tripKernel(sc);
  if (kernelCancel) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernelCancel, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "REMOVE_PARTICIPANT",
      payload: { user_id: inviteeId, invitation: review.invitation },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    if (Number.isSafeInteger(r.version) && r.version > 0) setTripVersionHeader(res, r.version);
  } else {
    const result = await respondLegacyInvitation(sc, res, "cancel", tripId, user.id, inviteeId, review);
    if (!result) return;
  }
  res.status(200).json(answer);
});

export default router;

/** A friend request could not be read: try again, never "there is no such request". */
function requestUnreadable(req: Request, res: Response, err: unknown): void {
  req.log.error({ err, requestId: req.params.id }, "friend request unreadable");
  sendError(res, "degraded_unavailable", "We could not look up that friend request right now. Please try again shortly.");
}

/**
 * Meetup routes
 *
 * POST   /api/meetups                            — create meetup
 * GET    /api/meetups/:meetupId                  — get meetup + invite counts
 * PATCH  /api/meetups/:meetupId                  — update (creator only; "creator" here and below: refuseUnlessManager)
 * DELETE /api/meetups/:meetupId                  — cancel (creator only)
 * POST   /api/meetups/:meetupId/invites          — invite users (creator only)
 * POST   /api/meetups/:meetupId/rsvp             — RSVP Going/Maybe/Declined
 * POST   /api/meetups/:meetupId/time-options     — add time slot (creator only)
 * POST   /api/meetups/:meetupId/time-options/:optionId/vote — vote yes/maybe/no
 * POST   /api/meetups/:meetupId/confirm-time     — confirm winning time (creator only)
 * POST   /api/meetups/:meetupId/add-to-trip-plan — add as trip plan item (idempotent)
 *
 * HARD RULES:
 *  - No lat/lng on meetups — text location_name only
 *  - creator_id always set from JWT
 *  - Visibility enforcement on every GET
 */
import { createHash } from "node:crypto"; import { Router, type Request, type Response } from "express"; import { errorText } from "../lib/logger.js";
import { z } from "zod";
import { requireUser, isAcceptedTripMember, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js"; import { refuseRetainedTripWrite } from "../lib/tripRetainedRecordGuard.js"; import { refuseTripActionIfRestricted } from "../lib/tripTrustGate.js";
import { isKillSwitchEngaged, killSwitchStateUnknown, KILL_SWITCH_UNKNOWN_MESSAGE } from '../lib/featureFlags.js';
import { enrichSpans } from "../lib/enrichSpans.js";
import { notifyMeetupInvited } from "../services/notifications/socialActivityNotifier.js";
import { notifyPlanTimeConfirmed } from "../services/notifications/planNotifications.js"; // census-telegraph T397: the confirm-time notification goes through the ledger (it was a sendPushWithRetry outside it)
import {
  getAgeEligibilityReason,
  formatAgeLimitLabel,
  validateAgeRange,
} from "../lib/ageEligibility.js";
import {
  resolveGateAge,
  resolveGateAges,
  AGE_NOT_VERIFIED_ADULT_MESSAGE,
  AGE_CHECK_UNAVAILABLE_MESSAGE,
} from "../lib/gateAge.js";
import { nameVisibilitySet, nameVisibleFor } from "../lib/publicIdentity.js"; import { affectedRows } from "../lib/affectedRows.js";
import { truncateDisplayName } from "../lib/displayName.js"; import { identityWithheldAcrossBlocks } from "../services/telegraph/identityAcrossBlocks.js"; import { circleMeetupsClosedTo, meetupEntry, peopleOfCircleMeetup, readMeetupTripPeople, type MeetupTripPeople } from "../lib/meetupTripAccess.js"; import { withoutBlockedMembers } from "../lib/circleMembers.js"; import { withoutBlockedSeats } from "../lib/circleSeat.js"; import { isExcluded, readBlockExclusions, sendExclusionsUnavailable } from "../lib/exclusionSet.js";

const router = Router();
const UUID = /^[0-9a-f-]{36}$/i;

// ── Frequent-invitee cache (per user, 1 h TTL) ────────────────────────────────
const FREQ_TTL_MS = 60 * 60 * 1_000;
interface FreqCacheEntry { ranked: InviteeCount[]; cachedAt: number; } interface InviteeCount { id: string; count: number; } // everybody, before blocks
interface FrequentInvitee { id: string; handle: string; name: string; avatarUrl: string | null; count: number; }
const freqCache = new Map<string, FreqCacheEntry>();
function freqCacheFresh(e: FreqCacheEntry) { return Date.now() - e.cachedAt < FREQ_TTL_MS; }

// ── Visibility helper ─────────────────────────────────────────────────────────

type MeetupAccess = { ok: true; meetup: any; people: MeetupTripPeople } | { ok: false; unread?: true };

const MEETUP_UNREADABLE = "We could not open this meetup right now. Please try again shortly.";
const MEETUP_NEEDS_TRIP = "Choose the trip this meetup is for, so the people on it can see it."; const MEETUP_ANSWER_NOT_SAVED = "We could not save your answer right now. Please try again shortly.";
const MEETUP_LIST_UNREADABLE = "We could not load your meetups right now. Please try again shortly."; const CIRCLE_UNREADABLE = "We could not check this circle right now, so the meetup was not created. Please try again shortly.";

/** A read that failed says "try again"; only a finding says "not found". */
function refuseMeetupAccess(res: Response, access: { unread?: true }): void {
  if (access.unread) sendError(res, "degraded_unavailable", MEETUP_UNREADABLE);
  else sendError(res, "not_found", "Meetup not found or access denied");
}

/**
 * May this person use this meetup, and who is on its trip? The rule itself is
 * lib/meetupTripAccess.ts's meetupEntry, which the card in a chat asks too. The
 * whole roster, or the members of a circle, is read here: every caller also counts answers with it.
 */
async function canAccessMeetup(
  client: any,
  meetupId: string,
  userId: string,
): Promise<MeetupAccess> {
  const { data: meetup, error: meetupErr } = await client
    .from("meetups")
    .select("*")
    .eq("id", meetupId)
    .maybeSingle();

  if (meetupErr) return { ok: false, unread: true }; if (!meetup) return { ok: false };
  const people = await peopleOfCircleMeetup(client, meetup, await readMeetupTripPeople(client, [(meetup as any).trip_id])); if (!people.readable) return { ok: false, unread: true };
  const entry = await meetupEntry(client, meetup, userId, people); // one rule for this route, the RSVP, the vote and the chat card
  return entry === "open" ? { ok: true, meetup, people } : entry === "unread" ? { ok: false, unread: true } : { ok: false };
}

/** Trips per read below: their ids travel in the address. */
const LED_TRIPS_PER_READ = 50;

/**
 * The meetups of the trips this person organizes that somebody else created.
 * The caller keeps those the organizer manages: nobody may have invited them, so
 * without this the list never showed a meetup they are now responsible for.
 * `narrow` puts the list's own filter and order on the read, so a read the server
 * cuts short keeps the newest, as the list itself does. Null when unreadable.
 */
async function meetupsOnTripsLedBy(
  client: any,
  userId: string,
  narrow: (query: any) => any,
): Promise<any[] | null> {
  const { data: trips, error: tripsErr } = await client.from("trips").select("id").eq("owner_id", userId);
  if (tripsErr || !Array.isArray(trips)) return null;
  if (trips.length === 0) return [];
  const tripIds = trips.map((t: any) => t.id as string);
  const parts: string[][] = [];
  for (let i = 0; i < tripIds.length; i += LED_TRIPS_PER_READ) parts.push(tripIds.slice(i, i + LED_TRIPS_PER_READ));
  const reads = await Promise.all(parts.map((part) =>
    narrow(client.from("meetups").select("*").in("trip_id", part).or(`creator_id.is.null,creator_id.neq.${userId}`)))); // a deleted account leaves the creator NULL, which `neq` alone drops
  if (reads.some((r: any) => r.error || !Array.isArray(r.data))) return null;
  return reads.flatMap((r: any) => r.data);
}

// ── POST /api/meetups ─────────────────────────────────────────────────────────

const CreateMeetupSchema = z.object({
  title:        z.string().min(1).max(200), clientId: z.string().regex(UUID).optional(), // one per attempt of the app: the same one again answers the same meetup (onceId)
  description:  z.string().max(1000).optional(),
  locationName: z.string().max(300).optional(),
  approximateDate: z.string().optional(), // YYYY-MM-DD
  timeBlock:    z.enum(["morning","afternoon","evening","late"]).optional(),
  startsAt:     z.string().optional(),    // ISO datetime when exact time is set
  tripId:       z.string().regex(UUID).optional(),
  circleOwnerId: z.string().regex(UUID).optional(),
  visibility:   z.enum(["invitees","trip","circle","friends"]).default("invitees"),
  inviteeIds:   z.array(z.string().regex(UUID)).optional(),
  ageLimitEnabled: z.boolean().optional(),
  minAge:       z.number().int().nullable().optional(),
  maxAge:       z.number().int().nullable().optional(),
});

router.post("/meetups", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  // Emergency stop: disable_new_event_creation — fail-CLOSED on DB error
  const flagSc = getServiceClient();
  // An ABSENT service client is the same unknown as an unreadable
  // feature_flags, and until this line it was not treated as one: the stop
  // was skipped and the write went through with a 2xx. degraded_unavailable
  // rather than feature_disabled, because nobody engaged a stop.
  if (killSwitchStateUnknown(flagSc)) {
    sendError(res, 'degraded_unavailable', KILL_SWITCH_UNKNOWN_MESSAGE);
    return;
  }
  if (await isKillSwitchEngaged(flagSc!, 'disable_new_event_creation')) {
    sendError(res, 'feature_disabled', 'New event creation is temporarily disabled');
    return;
  }

  const parsed = CreateMeetupSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }
  const b = parsed.data;
  if (b.visibility === "trip" && !b.tripId) { sendError(res, "invalid_payload", MEETUP_NEEDS_TRIP); return; } // only its creator could ever open it
  // Gate on trip/circle membership when scope provided
  if (b.tripId) {
    const ok = await isAcceptedTripMember(client, b.tripId, user.id);
    if (!ok) { sendError(res, "not_member", "Must be accepted trip member to create a trip meetup"); return; } if (await refuseRetainedTripWrite(res, getServiceClient() ?? client, b.tripId, user.id)) return; if (await refuseTripActionIfRestricted(res, getServiceClient(), b.tripId, user.id, "change_shared_plan")) return; // census-trips §86: a retained-record-only member of the meetup's trip changes nothing; lead ruling D-24 / D-24a (census-telegraph F5): a plan on a GROUP trip changes its shared plan — refused under hosting, a solo trip is not, unreadable → try again
  }
  if (b.circleOwnerId) {
    const isOwner = user.id === b.circleOwnerId;
    if (!isOwner) {
      const { data: mem, error: memErr } = await withoutBlockedMembers<any>(client, { ownerId: b.circleOwnerId, memberId: user.id }, client
        .from("circle_memberships")
        .select("other_id")
        .eq("user_id", b.circleOwnerId)
        .eq("other_id", user.id)
        .maybeSingle());
      if (memErr) { req.log.error({ err: memErr }, "create meetup: circle membership unreadable"); sendError(res, "degraded_unavailable", CIRCLE_UNREADABLE); return; } if (!mem) { sendError(res, "forbidden", "Must be circle member to create a circle meetup"); return; }
    }
  }

  // Validate age limit range when provided
  if (b.ageLimitEnabled) {
    const rangeErr = validateAgeRange(b.minAge, b.maxAge);
    if (rangeErr) { sendError(res, "invalid_payload", rangeErr); return; }
    if ((b.minAge == null) && (b.maxAge == null)) {
      sendError(res, "invalid_payload", "At least one of minAge or maxAge must be set when ageLimitEnabled is true");
      return;
    }
  }

  const ownId = b.clientId ? onceId("meetup", user.id, b.clientId, b.tripId, b.circleOwnerId) : null; const { data: created, error } = await client
    .from("meetups")
    .insert({
      creator_id:        user.id, ...(ownId ? { id: ownId } : {}),
      title:             b.title,
      description:       b.description ?? null,
      location_name:     b.locationName ?? null,
      approximate_date:  b.approximateDate ?? null,
      time_block:        b.startsAt ? null : (b.timeBlock ?? null),
      starts_at:         b.startsAt ?? null,
      trip_id:           b.tripId ?? null,
      circle_owner_id:   b.circleOwnerId ?? null,
      visibility:        b.visibility,
      status:            "active",
      age_limit_enabled: b.ageLimitEnabled ?? false,
      min_age:           b.ageLimitEnabled ? (b.minAge ?? null) : null,
      max_age:           b.ageLimitEnabled ? (b.maxAge ?? null) : null,
    })
    .select("*")
    .single();

  const first = error?.code === "23505" && ownId ? await client.from("meetups").select("*").eq("id", ownId).eq("creator_id", user.id).maybeSingle() : null; const meetup = created ?? first?.data; const again = !!first?.data; const closed = again && (meetup as any).status === "cancelled"; // a repetition finishes what the first request may have left undone, except on a meetup cancelled since
  if (!meetup) { req.log.error({ err: first?.error ?? error }, "create meetup"); sendError(res, "db_error", error?.message ?? "create meetup"); return; }
  const meetupId = (meetup as any).id;

  // Bulk-invite: same scope eligibility AND (census-trust §31) the same AGE pre-check as /invites —
  // this path skipped it, inviting age-ineligible users (a verified minor included) into an 18+
  // meetup; an invite row is what canAccessMeetup admits on. A failed read invites nobody, and says so.
  const inviteErrors: string[] = [];
  const ageIneligible: string[] = [];
  let ineligible: string[] = [];
  if (!closed && b.inviteeIds && b.inviteeIds.length > 0) {
    const scope = await splitByInviteScope(client, meetup as any, user.id, b.inviteeIds.filter((id) => id !== user.id));
    if (!scope) inviteErrors.push(INVITE_SCOPE_UNREADABLE);
    ineligible = scope?.ineligible ?? [];
    let candidateIds = scope?.eligible ?? [];
    // The age seam, batched, exactly as /invites applies it (partitionInviteesByAge).
    if (b.ageLimitEnabled && candidateIds.length > 0) {
      const aged = await partitionInviteesByAge(getServiceClient(), meetup, candidateIds);
      if (aged === null) inviteErrors.push(INVITE_SCOPE_UNREADABLE);
      ageIneligible.push(...(aged?.ageIneligible ?? []));
      candidateIds = aged?.eligible ?? [];
    }
    const inviteRows = candidateIds.map((uid) => ({ meetup_id: meetupId, user_id: uid }));
    if (inviteRows.length > 0) {
      const { error: iErr } = await (ownId // the first request may be writing the same rows at this moment
        ? client.from("meetup_invites").upsert(inviteRows, { onConflict: "meetup_id,user_id", ignoreDuplicates: true })
        : client.from("meetup_invites").insert(inviteRows));
      if (iErr) inviteErrors.push(iErr.message);
      else {
        void notifyMeetupInvited(getServiceClient(), { actorId: user.id, recipientIds: inviteRows.map((r) => r.user_id), meetupId, title: (meetup as any).title });
      }
    }
  }

  // Post the card to the trip's or circle's chat, also when nobody could be invited: nothing posts it later.
  if ((b.tripId || b.circleOwnerId) && !closed) {
    await postMeetupSystemMessage(client, meetupId, (meetup as any).title, b.tripId ?? null, b.circleOwnerId ?? null, user.id, {
      locationName: b.locationName ?? null,
      approximateDate: b.approximateDate ?? null,
      timeBlock: b.timeBlock ?? null,
    }, ownId ? onceId("meetup-card", ownId) : null);
  }

  // Audit log: age limit set on creation (fire-and-forget)
  if (b.ageLimitEnabled && !again) {
    const auditSc = getServiceClient();
    if (auditSc) {
      void (async () => {
        const { error: auditError } = await auditSc.from("age_limit_audit_log").insert({
          actor_user_id: user.id,
          target_type:   "meetup",
          target_id:     meetupId,
          action:        "age_limit_set",
          new_min_age:   b.minAge ?? null,
          new_max_age:   b.maxAge ?? null,
        });
        if (auditError) req.log.warn({ err: auditError }, "age limit audit insert failed (best-effort)");
      })();
    }
  }

  res.status(again ? 200 : 201).json({ ...(meetup as any), inviteErrors, ineligible, ageIneligible, ...(again ? { replayed: true } : {}) });
});

// ── GET /api/meetups/:meetupId ────────────────────────────────────────────────

router.get("/meetups/:meetupId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { meetupId } = req.params;
  if (!UUID.test(meetupId)) { sendError(res, "invalid_payload", "Invalid meetupId"); return; }

  const access = await canAccessMeetup(client, meetupId, user.id);
  if (!access.ok) { refuseMeetupAccess(res, access); return; }

  const meetup = access.meetup!;

  // Fetch invite counts (of the people who still have the meetup)
  const { data: invites, error: invitesErr } = await client
    .from("meetup_invites")
    .select("user_id, status")
    .eq("meetup_id", meetupId);

  const counts = { going: 0, maybe: 0, declined: 0, pending: 0 };
  const goingIds: string[] = []; if (invitesErr) { sendError(res, "degraded_unavailable", MEETUP_UNREADABLE); return; }
  for (const inv of invites ?? []) {
    const s = (inv as any).status; if (!access.people.admits(meetup.trip_id, (inv as any).user_id)) continue;
    if (s === "going") { counts.going++; if (goingIds.length < 4) goingIds.push((inv as any).user_id as string); }
    else if (s === "maybe") counts.maybe++;
    else if (s === "declined") counts.declined++;
    else counts.pending++;
  }

  // Fetch time options + vote counts
  const { data: options, error: optionsErr } = await client
    .from("meetup_time_options")
    .select("*")
    .eq("meetup_id", meetupId)
    .order("proposed_date", { ascending: true }); if (optionsErr) { sendError(res, "degraded_unavailable", MEETUP_UNREADABLE); return; }

  const optionIds = (options ?? []).map((o: any) => o.id as string);
  let voteMap: Record<string, { yes: number; maybe: number; no: number; myVote: string | null }> = {};
  if (optionIds.length > 0) {
    const { data: votes, error: votesErr } = await client
      .from("meetup_time_votes")
      .select("option_id, user_id, vote")
      .in("option_id", optionIds); if (votesErr) { sendError(res, "degraded_unavailable", MEETUP_UNREADABLE); return; }

    for (const opt of options ?? []) {
      voteMap[(opt as any).id] = { yes: 0, maybe: 0, no: 0, myVote: null };
    }
    for (const v of votes ?? []) {
      const bucket = access.people.admits(meetup.trip_id, (v as any).user_id) ? voteMap[(v as any).option_id] : undefined;
      if (bucket) {
        const vote = (v as any).vote as string;
        if (vote === "yes") bucket.yes++;
        else if (vote === "maybe") bucket.maybe++;
        else if (vote === "no") bucket.no++;
        if ((v as any).user_id === user.id) bucket.myVote = vote;
      }
    }
  }

  // Own RSVP
  const { data: myInvite, error: myInviteErr } = await client
    .from("meetup_invites")
    .select("status")
    .eq("meetup_id", meetupId)
    .eq("user_id", user.id)
    .maybeSingle(); if (myInviteErr) { sendError(res, "degraded_unavailable", MEETUP_UNREADABLE); return; }

  const isCreator = meetup.creator_id === user.id;

  // Fetch creator profile + going attendee profiles in parallel
  let creator: { id: string; handle: string | null; displayName: string | null; avatarUrl: string | null } | null = null;
  let goingAttendees: Array<{ id: string; handle: string | null; displayName: string | null; avatarUrl: string | null }> = [];
  const sc = getServiceClient();
  if (sc) {
    const [creatorResult, goingResult] = await Promise.all([
      sc.from("profiles").select("id, handle, name, avatar_url").eq("id", meetup.creator_id).maybeSingle(),
      goingIds.length > 0
        ? sc.from("profiles").select("id, handle, name, avatar_url").in("id", goingIds)
        : Promise.resolve({ data: [] }),
    ]);
    // Universal display-name rule: names default to hidden (@handle) unless the
    // subject opted in. Viewer always sees their own name.
    const allowedNames = await nameVisibilitySet(sc, [meetup.creator_id, ...goingIds]); const across = await identityWithheldAcrossBlocks(sc, user.id, [meetup.creator_id, ...goingIds]); const named = (p: any) => across.withhold(p.id) ? { id: p.id } : p; // across a block the person stays, without handle, name and photo
    if (creatorResult.data) {
      const cp = named(creatorResult.data);
      const cpAllowed = cp.id === user.id || allowedNames.has(cp.id);
      creator = { id: cp.id, handle: (cp.handle as string | null) ?? null, displayName: cpAllowed ? (cp.name ?? null) : null, avatarUrl: cp.avatar_url ?? null };
    }
    goingAttendees = ((goingResult as any).data ?? []).map(named).map((p: any) => ({
      id:          p.id as string,
      handle:      (p.handle as string | null) ?? null,
      displayName: (p.id === user.id || allowedNames.has(p.id)) ? ((p.name as string | null) ?? null) : null,
      avatarUrl:   (p.avatar_url as string | null) ?? null,
    }));
  }

  // Enrich meetup description with positioned @mention + #hashtag spans
  const descContent = meetup.description ?? '';
  const descSpans = (sc && descContent)
    ? (await enrichSpans(sc, 'meetup', [{ id: meetup.id, content: descContent }], user.id))[meetup.id]
    : { tags: [], hashtagUsages: [] };

  res.json({
    id:              meetup.id,
    creatorId:       meetup.creator_id,
    title:           meetup.title,
    description:     meetup.description ?? null,
    descriptionTags:     descSpans?.tags ?? [],
    descriptionHashtags: descSpans?.hashtagUsages ?? [],
    locationName:    meetup.location_name ?? null,
    approximateDate: meetup.approximate_date ?? null,
    timeBlock:       meetup.time_block ?? null,
    startsAt:        meetup.starts_at ?? null,
    endsAt:          meetup.ends_at ?? null,
    status:          meetup.status,
    tripId:          meetup.trip_id ?? null,
    circleOwnerId:   meetup.circle_owner_id ?? null,
    visibility:      meetup.visibility,
    chatThreadId:    meetup.chat_thread_id ?? null,
    chatMessageId:   meetup.chat_message_id ?? null,
    createdAt:       meetup.created_at,
    updatedAt:       meetup.updated_at,
    ageLimitEnabled: meetup.age_limit_enabled ?? false,
    minAge:          meetup.min_age ?? null,
    maxAge:          meetup.max_age ?? null,
    ageLimitLabel:   formatAgeLimitLabel(meetup.age_limit_enabled ?? false, meetup.min_age, meetup.max_age),
    counts,
    myRsvp:          (myInvite as any)?.status ?? null,
    isCreator, canManage: access.people.manages(meetup, user.id), canCancel: access.people.cancels(meetup, user.id),
    creator,
    goingAttendees,
    totalGoing:      counts.going,
    timeOptions:     (options ?? []).map((o: any) => ({
      id:            o.id,
      proposedDate:  o.proposed_date,
      proposedTime:  o.proposed_time ?? null,
      timeBlock:     o.time_block ?? null,
      label:         o.label ?? null,
      confirmed:     o.confirmed ?? false,
      votes:         voteMap[o.id] ?? { yes: 0, maybe: 0, no: 0, myVote: null },
    })),
  });
});

// ── PATCH /api/meetups/:meetupId ─────────────────────────────────────────────

const UpdateMeetupSchema = z.object({
  title:           z.string().min(1).max(200).optional(),
  description:     z.string().max(1000).nullable().optional(),
  locationName:    z.string().max(300).nullable().optional(),
  approximateDate: z.string().nullable().optional(),
  timeBlock:       z.enum(["morning","afternoon","evening","late"]).nullable().optional(),
  startsAt:        z.string().nullable().optional(),
  status:          z.enum(["draft","active","confirmed","cancelled"]).optional(),
  ageLimitEnabled: z.boolean().optional(),
  minAge:          z.number().int().nullable().optional(),
  maxAge:          z.number().int().nullable().optional(),
});

router.patch("/meetups/:meetupId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { meetupId } = req.params;
  if (!UUID.test(meetupId)) { sendError(res, "invalid_payload", "Invalid meetupId"); return; }

  const { data: meetup, error: meetupErr } = await client.from("meetups").select("creator_id, trip_id").eq("id", meetupId).maybeSingle();
  if (meetupErr) { sendError(res, "degraded_unavailable", MEETUP_UNREADABLE); return; } if (!meetup) { sendError(res, "not_found", "Meetup not found"); return; }
  if (await refuseUnlessManager(res, client, meetup, user.id, "Only the creator can edit this meetup")) return; if (await refuseRetainedTripWrite(res, getServiceClient() ?? client, (meetup as any).trip_id, user.id)) return; // census-trips §86: a retained-record-only member of the meetup's trip changes nothing

  const parsed = UpdateMeetupSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }
  const b = parsed.data;

  // Validate age limit range when provided
  if (b.ageLimitEnabled) {
    const rangeErr = validateAgeRange(b.minAge, b.maxAge);
    if (rangeErr) { sendError(res, "invalid_payload", rangeErr); return; }
    if ((b.minAge == null) && (b.maxAge == null)) {
      sendError(res, "invalid_payload", "At least one of minAge or maxAge must be set when ageLimitEnabled is true");
      return;
    }
  }

  const patch: Record<string, any> = { updated_at: new Date().toISOString() };
  if (b.title           !== undefined) patch.title            = b.title;
  if (b.description     !== undefined) patch.description      = b.description;
  if (b.locationName    !== undefined) patch.location_name    = b.locationName;
  if (b.approximateDate !== undefined) patch.approximate_date = b.approximateDate;
  if (b.timeBlock       !== undefined) patch.time_block       = b.timeBlock;
  if (b.startsAt        !== undefined) patch.starts_at        = b.startsAt;
  if (b.status          !== undefined) patch.status           = b.status;
  if (b.ageLimitEnabled !== undefined) {
    patch.age_limit_enabled = b.ageLimitEnabled;
    patch.min_age = b.ageLimitEnabled ? (b.minAge ?? null) : null;
    patch.max_age = b.ageLimitEnabled ? (b.maxAge ?? null) : null;
  }

  let saving = client.from("meetups").update(patch).eq("id", meetupId); if (b.status !== undefined && b.status !== "cancelled") saving = saving.neq("status", "cancelled"); // cancelled is the end: its invitations are gone
  const { data: updated, error } = await saving.select("*").maybeSingle();

  if (error) { req.log.error({ err: error }, "update meetup"); sendError(res, "db_error", error.message); return; } if (!updated) { await answerMeetupMeanwhile(res, client, meetupId); return; }

  // Audit log: age limit updated (fire-and-forget)
  if (b.ageLimitEnabled !== undefined) {
    const auditSc = getServiceClient();
    if (auditSc) {
      void (async () => {
        const { error: auditError } = await auditSc.from("age_limit_audit_log").insert({
          actor_user_id: user.id,
          target_type:   "meetup",
          target_id:     meetupId,
          action:        b.ageLimitEnabled ? "age_limit_updated" : "age_limit_removed",
          new_min_age:   b.ageLimitEnabled ? (b.minAge ?? null) : null,
          new_max_age:   b.ageLimitEnabled ? (b.maxAge ?? null) : null,
        });
        if (auditError) req.log.warn({ err: auditError }, "age limit audit insert failed (best-effort)");
      })();
    }
  }

  res.json(toCamelMeetup(updated));
});

// ── DELETE /api/meetups/:meetupId ────────────────────────────────────────────

router.delete("/meetups/:meetupId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { meetupId } = req.params;
  if (!UUID.test(meetupId)) { sendError(res, "invalid_payload", "Invalid meetupId"); return; }

  const { data: meetup, error: meetupErr } = await client
    .from("meetups")
    .select("creator_id, title, trip_id, circle_owner_id")
    .eq("id", meetupId)
    .maybeSingle();
  if (meetupErr) { sendError(res, "degraded_unavailable", MEETUP_UNREADABLE); return; } if (!meetup) { sendError(res, "not_found", "Meetup not found"); return; }
  if (await refuseUnlessManager(res, client, meetup, user.id, "Only the creator can cancel this meetup", "cancels")) return; if ((meetup as any).creator_id !== user.id && await refuseRetainedTripWrite(res, getServiceClient() ?? client, (meetup as any).trip_id, user.id)) return; // a retained-record-only member may still cancel a meetup of their own

  const now = new Date().toISOString();
  const { data: cancelledNow, error: cancelErr } = await client.from("meetups").update({ status: "cancelled", updated_at: now }).eq("id", meetupId).neq("status", "cancelled").select("id");
  if (cancelErr) { req.log.error({ err: cancelErr }, "cancel meetup"); sendError(res, "db_error", cancelErr.message); return; }

  // Post a system message to the linked chat thread (best-effort), once: not for a meetup that was cancelled before.
  // It goes out before the invitations are written: when that fails, the next try finds the meetup cancelled already.
  if (affectedRows(cancelledNow) > 0) postCancelSystemMessage(
    client,
    meetupId,
    (meetup as any).title as string,
    (meetup as any).trip_id as string | null,
    (meetup as any).circle_owner_id as string | null,
    user.id,
  ).catch(() => {});
  const { error: inviteCancelErr } = await client.from("meetup_invites").update({ status: "cancelled", updated_at: now }).eq("meetup_id", meetupId).eq("status", "pending");
  if (inviteCancelErr) { req.log.error({ err: inviteCancelErr }, "cancel meetup invites"); sendError(res, "db_error", inviteCancelErr.message); return; }
  res.status(200).json({ status: "cancelled", meetupId });
});

// ── POST /api/meetups/:meetupId/invites ──────────────────────────────────────

const InviteSchema = z.object({
  userIds: z.array(z.string().regex(UUID)).min(1).max(50),
});

router.post("/meetups/:meetupId/invites", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { meetupId } = req.params;
  if (!UUID.test(meetupId)) { sendError(res, "invalid_payload", "Invalid meetupId"); return; }

  const { data: meetup, error: meetupErr } = await client
    .from("meetups")
    .select("creator_id, title, status, trip_id, circle_owner_id, visibility, age_limit_enabled, min_age, max_age")
    .eq("id", meetupId)
    .maybeSingle();
  if (meetupErr) { sendError(res, "degraded_unavailable", MEETUP_UNREADABLE); return; } if (!meetup) { sendError(res, "not_found", "Meetup not found"); return; }
  if (await refuseUnlessManager(res, client, meetup, user.id, "Only the creator can invite users")) return; if (await refuseRetainedTripWrite(res, getServiceClient() ?? client, (meetup as any).trip_id, user.id)) return; // census-trips §86: a retained-record-only member of the meetup's trip changes nothing
  if ((meetup as any).status === "cancelled") { sendError(res, "invalid_payload", "Cannot invite to a cancelled meetup"); return; }

  const parsed = InviteSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }

  const askedIds = parsed.data.userIds.filter((id) => id !== user.id);
  if (askedIds.length === 0) { res.json({ invited: [], skipped: [], ineligible: [] }); return; }

  const scope = await splitByInviteScope(client, meetup as any, user.id, askedIds);
  if (!scope) { sendError(res, "degraded_unavailable", INVITE_SCOPE_UNREADABLE); return; }
  const { eligible: candidateIds, ineligible } = scope;

  if (candidateIds.length === 0 && ineligible.length > 0) {
    sendError(res, "forbidden", "None of the provided users are eligible to be invited (scope restriction)");
    return;
  }

  // Check for existing invites
  const { data: existing, error: existingErr } = await client
    .from("meetup_invites").select("user_id").eq("meetup_id", meetupId).in("user_id", candidateIds); if (existingErr) { sendError(res, "degraded_unavailable", INVITE_SCOPE_UNREADABLE); return; }
  const alreadyInvited = new Set((existing ?? []).map((r: any) => r.user_id as string));
  let toInvite = candidateIds.filter((id) => !alreadyInvited.has(id));

  // ── Age pre-check: filter out age-ineligible invitees when meetup has age limit ──
  let ageIneligible: string[] = [];
  if ((meetup as any).age_limit_enabled && toInvite.length > 0) {
    const aged = await partitionInviteesByAge(getServiceClient(), meetup, toInvite);
    if (!aged) { sendError(res, "degraded_unavailable", INVITE_SCOPE_UNREADABLE); return; }
    ({ eligible: toInvite, ageIneligible } = aged);
  }

  if (toInvite.length > 0) {
    const { error: inviteInsertErr } = await client.from("meetup_invites").insert(toInvite.map((uid) => ({ meetup_id: meetupId, user_id: uid })));
    if (inviteInsertErr) { req.log.error({ err: inviteInsertErr }, "insert meetup invites"); sendError(res, "db_error", inviteInsertErr.message); return; }
    void notifyMeetupInvited(getServiceClient(), { actorId: user.id, recipientIds: toInvite, meetupId, title: (meetup as any).title });
  }

  res.json({ invited: toInvite, skipped: [...alreadyInvited], ineligible, ageIneligible });
});

// ── POST /api/meetups/:meetupId/rsvp ─────────────────────────────────────────

const RsvpSchema = z.object({
  status: z.enum(["going","maybe","declined"]),
});

router.post("/meetups/:meetupId/rsvp", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { meetupId } = req.params;
  if (!UUID.test(meetupId)) { sendError(res, "invalid_payload", "Invalid meetupId"); return; }

  const access = await canAccessMeetup(client, meetupId, user.id);
  if (!access.ok) { refuseMeetupAccess(res, access); return; }
  const meetupRow = access.meetup as any;
  if (meetupRow.status === "cancelled") { sendError(res, "invalid_payload", "Cannot RSVP to a cancelled meetup"); return; } if (await refuseRetainedTripWrite(res, getServiceClient() ?? client, meetupRow.trip_id, user.id)) return; // census-trips §86: a retained-record-only member of the meetup's trip changes nothing

  // Age eligibility check — only enforced when the invitee is trying to RSVP going/maybe
  const parsed = RsvpSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }

  if (meetupRow.age_limit_enabled && parsed.data.status !== "declined") {
    // FAIL CLOSED. This block used to be `if (sc) { … }` with no else: when
    // getServiceClient() answered null the age gate was SKIPPED ENTIRELY and the
    // RSVP was written. A safety gate that cannot run has not found the caller
    // eligible — it has not run. Every other route in this file refuses when the
    // service client is missing; this one admitted.
    const sc = getServiceClient();
    if (!sc) {
      sendError(res, "degraded_unavailable", "Age check is temporarily unavailable for this meetup");
      return;
    }
    {
      // `.error` is checked for the same reason: supabase-js RESOLVES on a
      // database error, so an unreadable `profiles` produced `data: null` — the
      // exact shape "this user has no date of birth" has. It happened to deny
      // (a null DOB is `dob_missing`), but it denied with a FABRICATED verdict
      // about the caller's own profile, telling them to add a date of birth they
      // may well already have. A check that could not run says so, and says it
      // retryably.
      // THROUGH THE SEAM (lib/gateAge.ts). The `profiles` read and the
      // `identity_verifications` read are issued together, so this gate costs
      // the same one round trip it always did.
      //
      // The seam keeps the distinction this block already fought for and adds
      // one: `unreadable` covers a failed read of EITHER table and is refused
      // retryably without a word about the caller's record, and
      // `verified_minor` refuses with the age requirement rather than with the
      // missing-date-of-birth message — because the date of birth is present,
      // and contradicted.
      const gateAge = await resolveGateAge(sc, user.id);
      if (gateAge.state === "unreadable") {
        req.log?.warn?.({ meetupId }, "age gate: age could not be resolved — RSVP refused, not admitted");
        sendError(res, "degraded_unavailable", AGE_CHECK_UNAVAILABLE_MESSAGE);
        return;
      }
      const eligibility = gateAge.state === "verified_minor"
        ? { eligible: false, reason: "not_verified_adult", publicMessage: AGE_NOT_VERIFIED_ADULT_MESSAGE }
        : getAgeEligibilityReason(gateAge.dateOfBirth, true, meetupRow.min_age, meetupRow.max_age);
      if (!eligibility.eligible) {
        // Write audit log (best-effort)
        void (async () => {
          const { error: auditError } = await sc.from("age_limit_audit_log").insert({
            actor_user_id: user.id,
            target_type:   "meetup",
            target_id:     meetupId,
            action:        "rsvp_blocked",
            reason:        eligibility.reason,
          });
          if (auditError) req.log.warn({ err: auditError }, "age limit audit insert failed (best-effort)");
        })();
        res.status(403).json({
          error: "age_not_eligible",
          reason: eligibility.reason,
          message: eligibility.publicMessage,
        });
        return;
      }
    }
  }

  // The others' answers are read BEFORE this one is stored: afterwards, a failed read could only be told as "nobody", or as an answer that was not saved.
  const { data: invites, error: invitesErr } = await client
    .from("meetup_invites").select("user_id, status").eq("meetup_id", meetupId); if (invitesErr) { sendError(res, "degraded_unavailable", MEETUP_ANSWER_NOT_SAVED); return; }

  const now = new Date().toISOString();
  const { data, error } = await client
    .from("meetup_invites")
    .upsert({ meetup_id: meetupId, user_id: user.id, status: parsed.data.status, updated_at: now }, { onConflict: "meetup_id,user_id" })
    .select("*")
    .single();
  if (error?.code === "P4480") { sendError(res, "invalid_payload", "Cannot RSVP to a cancelled meetup"); return; } if (error) { req.log.error({ err: error }, "rsvp meetup"); sendError(res, "db_error", error.message); return; }

  const counts = { going: 0, maybe: 0, declined: 0, pending: 0 }; counts[parsed.data.status]++;
  for (const inv of invites ?? []) {
    const s = (inv as any).status; if ((inv as any).user_id === user.id || !access.people.admits(meetupRow.trip_id, (inv as any).user_id)) continue;
    if (s === "going") counts.going++;
    else if (s === "maybe") counts.maybe++;
    else if (s === "declined") counts.declined++;
    else counts.pending++;
  }

  res.json({ status: (data as any).status, meetupId, counts });
});

// ── POST /api/meetups/:meetupId/time-options ─────────────────────────────────

const TimeOptionSchema = z.object({
  proposedDate:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD"),
  proposedTime:  z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, "Must be HH:MM or HH:MM:SS").optional(),
  timeBlock:     z.enum(["morning","afternoon","evening","late"]).optional(),
  label:         z.string().max(200).optional(),
});

router.post("/meetups/:meetupId/time-options", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { meetupId } = req.params;
  if (!UUID.test(meetupId)) { sendError(res, "invalid_payload", "Invalid meetupId"); return; }

  const { data: meetup, error: meetupErr } = await client.from("meetups").select("creator_id, status, trip_id").eq("id", meetupId).maybeSingle();
  if (meetupErr) { sendError(res, "degraded_unavailable", MEETUP_UNREADABLE); return; } if (!meetup) { sendError(res, "not_found", "Meetup not found"); return; }
  if (await refuseUnlessManager(res, client, meetup, user.id, "Only the creator can add time options")) return; if (await refuseRetainedTripWrite(res, getServiceClient() ?? client, (meetup as any).trip_id, user.id)) return; // census-trips §86: a retained-record-only member of the meetup's trip changes nothing
  if ((meetup as any).status === "cancelled") { sendError(res, "invalid_payload", "Cannot add options to cancelled meetup"); return; }

  const parsed = TimeOptionSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }
  const b = parsed.data;

  // Enforce server-side max of 5 time options per meetup
  const { count: existingCount, error: countErr } = await client
    .from("meetup_time_options")
    .select("*", { count: "exact", head: true })
    .eq("meetup_id", meetupId); if (countErr) { sendError(res, "degraded_unavailable", MEETUP_UNREADABLE); return; }
  if ((existingCount ?? 0) >= 5) {
    sendError(res, "invalid_payload", "Maximum 5 time options allowed per meetup");
    return;
  }

  const { data: option, error } = await client
    .from("meetup_time_options")
    .insert({
      meetup_id:     meetupId,
      proposed_date: b.proposedDate,
      proposed_time: b.proposedTime ?? null,
      time_block:    b.proposedTime ? null : (b.timeBlock ?? null),
      label:         b.label ?? null,
    })
    .select("*")
    .single();

  if (error) { req.log.error({ err: error }, "add time option"); sendError(res, "db_error", error.message); return; }

  res.status(201).json({
    id:           (option as any).id,
    meetupId,
    proposedDate: (option as any).proposed_date,
    proposedTime: (option as any).proposed_time ?? null,
    timeBlock:    (option as any).time_block ?? null,
    label:        (option as any).label ?? null,
    confirmed:    false,
    votes:        { yes: 0, maybe: 0, no: 0, myVote: null },
  });
});

// ── POST /api/meetups/:meetupId/time-options/:optionId/vote ──────────────────

const VoteSchema = z.object({
  vote: z.enum(["yes","maybe","no"]),
});

router.post("/meetups/:meetupId/time-options/:optionId/vote", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { meetupId, optionId } = req.params;
  if (!UUID.test(meetupId) || !UUID.test(optionId)) { sendError(res, "invalid_payload", "Invalid ID"); return; }

  const access = await canAccessMeetup(client, meetupId, user.id);
  if (!access.ok) { refuseMeetupAccess(res, access); return; } if (await refuseRetainedTripWrite(res, getServiceClient() ?? client, (access.meetup as any)?.trip_id, user.id)) return; // census-trips §86: a retained-record-only member of the meetup's trip changes nothing

  const { data: option, error: optionErr } = await client
    .from("meetup_time_options").select("id, meetup_id").eq("id", optionId).eq("meetup_id", meetupId).maybeSingle(); if (optionErr) { sendError(res, "degraded_unavailable", MEETUP_UNREADABLE); return; }
  if (!option) { sendError(res, "not_found", "Time option not found"); return; }

  const parsed = VoteSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }

  // Read first, as in the RSVP above.
  const { data: votes, error: votesErr } = await client
    .from("meetup_time_votes").select("user_id, vote").eq("option_id", optionId); if (votesErr) { sendError(res, "degraded_unavailable", MEETUP_ANSWER_NOT_SAVED); return; }
  const { error } = await client
    .from("meetup_time_votes")
    .upsert({ option_id: optionId, user_id: user.id, vote: parsed.data.vote, voted_at: new Date().toISOString() }, { onConflict: "option_id,user_id" });

  if (error) { req.log.error({ err: error }, "vote time option"); sendError(res, "db_error", error.message); return; }

  const counts = { yes: 0, maybe: 0, no: 0, myVote: parsed.data.vote };
  counts[parsed.data.vote]++;
  for (const v of votes ?? []) {
    const vt = (v as any).vote; if ((v as any).user_id === user.id || !access.people.admits((access.meetup as any).trip_id, (v as any).user_id)) continue;
    if (vt === "yes") counts.yes++;
    else if (vt === "maybe") counts.maybe++;
    else counts.no++;
  }

  res.json({ optionId, votes: counts });
});

// ── POST /api/meetups/:meetupId/confirm-time ─────────────────────────────────

const ConfirmTimeSchema = z.object({
  optionId: z.string().regex(UUID),
});

router.post("/meetups/:meetupId/confirm-time", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { meetupId } = req.params;
  if (!UUID.test(meetupId)) { sendError(res, "invalid_payload", "Invalid meetupId"); return; }

  const { data: meetup, error: meetupErr } = await client.from("meetups").select("creator_id, status, title, trip_id, circle_owner_id, location_name, starts_at, updated_at").eq("id", meetupId).maybeSingle();
  if (meetupErr) { sendError(res, "degraded_unavailable", MEETUP_UNREADABLE); return; } if (!meetup) { sendError(res, "not_found", "Meetup not found"); return; }
  if (await refuseUnlessManager(res, client, meetup, user.id, "Only the creator can confirm the time")) return; if (await refuseRetainedTripWrite(res, getServiceClient() ?? client, (meetup as any).trip_id, user.id)) return; // census-trips §86: a retained-record-only member of the meetup's trip changes nothing
  if ((meetup as any).status === "cancelled") { sendError(res, "invalid_payload", "Meetup is cancelled"); return; }

  const parsed = ConfirmTimeSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }

  const { data: option, error: optionErr } = await client
    .from("meetup_time_options").select("*").eq("id", parsed.data.optionId).eq("meetup_id", meetupId).maybeSingle(); if (optionErr) { sendError(res, "degraded_unavailable", MEETUP_UNREADABLE); return; }
  if (!option) { sendError(res, "not_found", "Time option not found in this meetup"); return; }

  // Build starts_at: exact proposed_time takes priority over time_block
  const date = (option as any).proposed_date as string;
  const proposedTime = (option as any).proposed_time as string | null;
  const block = (option as any).time_block as string | null;
  let startsAt: string;
  if (proposedTime) {
    // proposedTime is HH:MM:SS from Postgres TIME column; normalise to HH:MM:00
    const [h = "00", m = "00"] = proposedTime.split(":");
    startsAt = `${date}T${h.padStart(2, "0")}:${m.padStart(2, "0")}:00`;
  } else {
    const blockHour: Record<string, number> = { morning: 9, afternoon: 13, evening: 18, late: 22 };
    const hour = block ? (blockHour[block] ?? 18) : 18;
    startsAt = `${date}T${String(hour).padStart(2, "0")}:00:00`;
  }

  // One step in the database (4470): it locks the meetup and looks again, so a
  // cancellation or another confirmation that came in between is not written
  // over. Only what this request itself confirmed is announced below.
  const { outcome, meetup: updated, error } = await confirmMeetupTime(
    client,
    meetupId,
    meetup as any, option as any,
    startsAt,
  );

  if (error) { req.log.error({ err: error }, "confirm time"); sendError(res, "db_error", error.message); return; }
  if (outcome === "already") { res.json({ startsAt, status: "confirmed", meetupId, meetup: toCamelMeetup(updated) }); return; }
  if (outcome === "option_not_found") { sendError(res, "not_found", "Time option not found in this meetup"); return; }
  if (outcome !== "confirmed") { await answerMeetupMeanwhile(res, client, meetupId); return; }

  // Notify invitees via the trip/circle chat thread (best-effort)
  await postConfirmTimeSystemMessage(
    client,
    meetupId,
    (meetup as any).title as string,
    (meetup as any).trip_id as string | null,
    (meetup as any).circle_owner_id as string | null,
    user.id,
    startsAt,
    (meetup as any).location_name as string | null,
  ).catch(() => {});

  // Notify all Going/Maybe RSVPs (excluding the confirmer). Best-effort:
  // a notification failure must never fail the confirm-time response.
  notifyMeetupTimeConfirmed(
    meetupId,
    (meetup as any).title as string,
    user.id,
    startsAt, (updated as any)?.starts_at, meetup as any, // T397: the STORED start is the causal id's version
  ).catch((err) => req.log.warn({ err }, "confirm-time notification dispatch"));

  res.json({ startsAt, status: "confirmed", meetupId, meetup: toCamelMeetup(updated) });
});

// NOTE: POST /meetups/:meetupId/add-to-trip-plan lives in plan.ts (mounted
// earlier) — the duplicate handler that used to live here was shadowed and has
// been removed; its trip-scope guard was ported into plan.ts.

// ── Helpers ───────────────────────────────────────────────────────────────────

function toCamelMeetup(m: any) {
  return {
    id:              m.id,
    creatorId:       m.creator_id,
    title:           m.title,
    description:     m.description ?? null,
    locationName:    m.location_name ?? null,
    approximateDate: m.approximate_date ?? null,
    timeBlock:       m.time_block ?? null,
    startsAt:        m.starts_at ?? null,
    endsAt:          m.ends_at ?? null,
    status:          m.status,
    tripId:          m.trip_id ?? null,
    circleOwnerId:   m.circle_owner_id ?? null,
    visibility:      m.visibility,
    chatThreadId:    m.chat_thread_id ?? null,
    chatMessageId:   m.chat_message_id ?? null,
    createdAt:       m.created_at,
    updatedAt:       m.updated_at,
    ageLimitEnabled: m.age_limit_enabled ?? false,
    minAge:          m.min_age ?? null,
    maxAge:          m.max_age ?? null,
    ageLimitLabel:   formatAgeLimitLabel(m.age_limit_enabled ?? false, m.min_age, m.max_age),
  };
}

// Notify every Going/Maybe RSVP (excluding the confirmer) that the meetup
// time was locked in. Best-effort: errors are logged by the caller; the push is
// NotificationRouter's (planNotifications.ts), which reads the tokens itself.
async function notifyMeetupTimeConfirmed(
  meetupId: string,
  meetupTitle: string,
  confirmerId: string,
  startsAt: string, storedStartsAt: unknown, meetup: { trip_id: string | null; circle_owner_id: string | null; creator_id: string | null },
): Promise<void> {
  const sc = getServiceClient(), tripId = meetup.trip_id;
  if (!sc) return;

  // RSVPs to notify: Going + Maybe, excluding the confirmer themselves and anyone the meetup is no longer open to (its trip or its circle left, a block with the circle's owner).
  const [{ data: invites, error: invitesErr }, people] = await Promise.all([sc
    .from("meetup_invites")
    .select("user_id, status")
    .eq("meetup_id", meetupId)
    .in("status", ["going", "maybe"]), readMeetupTripPeople(sc, [tripId]).then((on) => peopleOfCircleMeetup(sc, meetup, on))]);
  if (invitesErr || !people.readable) throw invitesErr ?? new Error("who the meetup is open to is unreadable: nobody notified"); // the caller logs it
  const recipientIds = Array.from(
    new Set(
      (invites ?? [])
        .map((r: any) => r.user_id as string)
        .filter((id) => id && id !== confirmerId && people.admits(tripId, id)),
    ),
  );
  if (recipientIds.length === 0) return;

  const [{ data: confirmerProfile }] = await Promise.all([
    // (no token read here: the router reads each recipient's devices — T397)
    sc.from("profiles").select("name, handle").eq("id", confirmerId).maybeSingle(),
  ]);

  // Universal display-name rule: only interpolate the confirmer's real name
  // when they opted in; otherwise fall back to their @handle.
  const confirmerNameAllowed = await nameVisibleFor(sc, confirmerId);
  const confirmerHandle = (confirmerProfile as any)?.handle;
  const confirmerName = truncateDisplayName(
    (confirmerNameAllowed ? (confirmerProfile as any)?.name : null) ??
    (confirmerHandle ? `@${confirmerHandle}` : null) ??
    "The organizer");

  const when = formatMeetupWhen(startsAt); const across = await identityWithheldAcrossBlocks(sc, confirmerId, recipientIds); // somebody across a block still hears of the time, not who set it

  // census-telegraph T397 — through the notification ledger, carrying the
  // change's causal id (PLAN:<id>@confirmed:<start>), so Compass Sense's report
  // of this same confirmation ("Your meetup is confirmed") is refused as a
  // duplicate. The push is the router's now: tokens, the RSVP's preferences and
  // quiet hours, the delivery log, the tap target /meetup/:id. Same words.
  await notifyPlanTimeConfirmed(sc, {
    meetupId, actorId: confirmerId, actorLabel: confirmerName, unnamedFor: across.withhold, recipientIds,
    meetupTitle, when, storedStartsAt,
  });
  // (was: sendPushWithRetry to the RSVPs holding a token — no row, no dedupe)
}

// Format a meetup starts_at (local naive ISO like "2026-06-25T18:00:00") into a
// short human-readable "Thu, Jun 25 · 6:00 PM" label for the push body.
function formatMeetupWhen(startsAt: string): string {
  const d = new Date(startsAt);
  if (Number.isNaN(d.getTime())) return startsAt;
  const datePart = d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const timePart = d.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
  return `${datePart} · ${timePart}`;
}

async function postCancelSystemMessage(
  client: any,
  meetupId: string,
  title: string,
  tripId: string | null,
  circleOwnerId: string | null,
  creatorId: string,
): Promise<void> {
  let threadId: string | null = null;
  if (tripId) {
    const { data: thread } = await client
      .from("message_threads").select("id").eq("trip_id", tripId).eq("thread_type", "trip").maybeSingle();
    threadId = (thread as any)?.id ?? null;
  } else if (circleOwnerId) {
    const chat = await client
      .from("message_threads").select("id").eq("circle_owner_id", circleOwnerId).eq("thread_type", "circle").maybeSingle();
    threadId = await circleChatOpenTo(client, chat, creatorId);
  }
  if (!threadId) return;

  const { data: profile } = await client
    .from("profiles").select("id, name, handle").eq("id", creatorId).maybeSingle();
  // Universal display-name rule: only use the creator's real name in the message
  // text when they opted in; otherwise fall back to their @handle.
  const nameAllowed = await nameVisibleFor(client, creatorId);
  const cHandle = (profile as any)?.handle;
  const creatorName: string = truncateDisplayName((nameAllowed ? (profile as any)?.name : null) ?? (cHandle ? `@${cHandle}` : null) ?? "Someone");
  const text = `${creatorName} cancelled the meetup: ${title}`;
  const body = JSON.stringify({ type: "meetup_cancelled", meetupId, title, creatorName, text });

  const { error: msgErr } = await client.from("messages").insert({
    thread_id: threadId,
    sender_id: creatorId,
    body,
    msg_type: "system",
    subtype: "meetup_cancelled",
  });
  // Best-effort: the cancel itself already succeeded — only log delivery failure.
  if (msgErr) console.warn("meetup cancel system message insert failed (best-effort):", errorText(msgErr));
}

async function postConfirmTimeSystemMessage(
  client: any,
  meetupId: string,
  title: string,
  tripId: string | null,
  circleOwnerId: string | null,
  creatorId: string,
  startsAt: string,
  locationName: string | null = null,
): Promise<void> {
  let threadId: string | null = null;
  if (tripId) {
    const { data: thread } = await client
      .from("message_threads")
      .select("id")
      .eq("trip_id", tripId)
      .eq("thread_type", "trip")
      .maybeSingle();
    threadId = (thread as any)?.id ?? null;
  } else if (circleOwnerId) {
    const chat = await client
      .from("message_threads")
      .select("id")
      .eq("circle_owner_id", circleOwnerId)
      .eq("thread_type", "circle")
      .maybeSingle();
    threadId = await circleChatOpenTo(client, chat, creatorId);
  }
  if (!threadId) return;

  // Fetch creator's display name for the human-readable message
  const { data: profile } = await client
    .from("profiles")
    .select("id, name, handle")
    .eq("id", creatorId)
    .maybeSingle();
  // Universal display-name rule: only use the creator's real name when opted in.
  const nameAllowed = await nameVisibleFor(client, creatorId);
  const cHandle = (profile as any)?.handle;
  const creatorName: string = truncateDisplayName((nameAllowed ? (profile as any)?.name : null) ?? (cHandle ? `@${cHandle}` : null) ?? "Someone");

  const confirmedDate = new Date(startsAt).toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric",
  });
  const confirmedTime = new Date(startsAt).toLocaleTimeString("en-US", {
    hour: "numeric", minute: "2-digit",
  });

  // Build human-readable text: "Andre confirmed the meetup: Dinner — Fri, Jun 20 at 6:00 PM — Ximending"
  const parts: string[] = [`${title} — ${confirmedDate} at ${confirmedTime}`];
  if (locationName) parts.push(locationName);
  const text = `${creatorName} confirmed the meetup: ${parts.join(" — ")}`;

  const body = JSON.stringify({
    type: "meetup_confirmed",
    meetupId,
    title,
    startsAt,
    locationName: locationName ?? undefined,
    creatorName,
    text,
  });

  const { error: confirmMsgErr } = await client
    .from("messages")
    .insert({ thread_id: threadId, sender_id: creatorId, body, msg_type: "system", subtype: "meetup_confirmed" });
  // Best-effort: the confirm itself already succeeded — only log delivery failure.
  if (confirmMsgErr) console.warn("meetup confirm system message insert failed (best-effort):", errorText(confirmMsgErr));
}

async function postMeetupSystemMessage(
  client: any,
  meetupId: string,
  title: string,
  tripId: string | null,
  circleOwnerId: string | null,
  creatorId: string,
  extras: {
    locationName?: string | null;
    approximateDate?: string | null;
    timeBlock?: string | null;
  } = {}, cardId: string | null = null, // set for a create that may be repeated: one card, whichever request writes it
): Promise<void> {
  // Resolve the chat thread
  let threadId: string | null = null;
  if (tripId) {
    const { data: thread } = await client
      .from("message_threads")
      .select("id")
      .eq("trip_id", tripId)
      .eq("thread_type", "trip")
      .maybeSingle();
    threadId = (thread as any)?.id ?? null;
  } else if (circleOwnerId) {
    const chat = await client
      .from("message_threads")
      .select("id")
      .eq("circle_owner_id", circleOwnerId)
      .eq("thread_type", "circle")
      .maybeSingle();
    threadId = await circleChatOpenTo(client, chat, creatorId);
  }

  if (!threadId) return;

  // Fetch creator display name for the card
  const { data: profile } = await client
    .from("profiles")
    .select("id, name, handle")
    .eq("id", creatorId)
    .maybeSingle();
  // Universal display-name rule: only use the creator's real name when opted in;
  // otherwise fall back to their @handle.
  const nameAllowed = await nameVisibleFor(client, creatorId);
  const cHandle = (profile as any)?.handle;
  const plannedByName = (nameAllowed ? (profile as any)?.name : null) ?? (cHandle ? `@${cHandle}` : null) ?? null;

  const body = JSON.stringify({
    type: "meetup_card",
    meetupId,
    title,
    ...(extras.locationName   ? { locationName: extras.locationName }     : {}),
    ...(extras.approximateDate ? { approximateDate: extras.approximateDate } : {}),
    ...(extras.timeBlock       ? { timeBlock: extras.timeBlock }           : {}),
    ...(plannedByName          ? { plannedByName }                         : {}),
  });

  const { data: written, error: cardErr } = await client
    .from("messages")
    .insert({ thread_id: threadId, sender_id: creatorId, body, msg_type: "system", subtype: "meetup", ...(cardId ? { id: cardId } : {}) })
    .select("id")
    .single(); const msg = written ?? (cardId && cardErr?.code === "23505" ? { id: cardId } : null);
  if (cardErr && !msg) console.warn("meetup chat card was not posted:", errorText(cardErr));
  if (msg) {
    const { error: linkErr } = await client
      .from("meetups")
      .update({ chat_thread_id: threadId, chat_message_id: (msg as any).id })
      .eq("id", meetupId);
    // Best-effort backlink: the card is posted — only log a failed pointer write.
    if (linkErr) console.warn("meetup chat backlink update failed (best-effort):", errorText(linkErr));
  }
}

// ── GET /api/me/meetups ───────────────────────────────────────────────────────
// All meetups where the caller is creator or invitee.
// ?filter=upcoming  — exclude cancelled (default)
// ?filter=past      — confirmed+past or cancelled only
// ?filter=all       — no status filter

router.get("/me/meetups", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const filter = (req.query.filter as string | undefined) ?? "upcoming";

  // Step 1: find meetup_ids where user is an invitee
  const { data: inviteRows, error: invErr } = await client
    .from("meetup_invites")
    .select("meetup_id, status")
    .eq("user_id", user.id);

  if (invErr) { sendError(res, "db_error", invErr.message); return; }

  const inviteStatusMap = new Map<string, string>();
  for (const row of inviteRows ?? []) {
    inviteStatusMap.set((row as any).meetup_id as string, (row as any).status as string);
  }
  const invitedIds = Array.from(inviteStatusMap.keys());

  // Step 2: fetch all relevant meetups
  let query: any;
  if (invitedIds.length > 0) {
    query = client
      .from("meetups")
      .select("*")
      .or(`creator_id.eq.${user.id},id.in.(${invitedIds.join(",")})`);
  } else {
    query = client.from("meetups").select("*").eq("creator_id", user.id);
  }

  const today = new Date().toISOString().split("T")[0];
  const narrowed = (q: any) => {
    if (filter === "upcoming") {
      q = q.neq("status", "cancelled");
    } else if (filter === "past") {
      q = q.or(`status.eq.cancelled,and(status.eq.confirmed,approximate_date.lt.${today})`);
    }
    return q.order("created_at", { ascending: false });
  };
  // Also what the organizer took over when a creator left: nobody may have invited them to it.
  const [{ data: meetups, error: mErr }, led] = await Promise.all([narrowed(query), meetupsOnTripsLedBy(client, user.id, narrowed)]);
  if (!led) { sendError(res, "degraded_unavailable", MEETUP_LIST_UNREADABLE); return; }
  if (mErr) { req.log.error({ err: mErr }, "get me/meetups"); sendError(res, "db_error", mErr.message); return; }

  const people = await readMeetupTripPeople(client, [...(meetups ?? []), ...led].map((m: any) => m.trip_id)); if (!people.readable) { sendError(res, "degraded_unavailable", MEETUP_LIST_UNREADABLE); return; } const closed = await circleMeetupsClosedTo(client, (meetups ?? []).map((m: any) => [m, user.id] as const)); if (!closed) { sendError(res, "degraded_unavailable", MEETUP_LIST_UNREADABLE); return; } const meetupList = withTakenOver((meetups ?? []).filter((m: any) => people.admits(m.trip_id, user.id) && !closed(m, user.id)), led.filter((m) => people.manages(m, user.id)));
  if (meetupList.length === 0) { res.json({ meetups: [] }); return; }

  // Step 3: batch-fetch all invite rows for these meetups (counts + my RSVP)
  const meetupIds = meetupList.map((m: any) => m.id as string);
  const { data: allInvites, error: allInvitesErr } = await client
    .from("meetup_invites")
    .select("meetup_id, user_id, status")
    .in("meetup_id", meetupIds); if (allInvitesErr) { sendError(res, "degraded_unavailable", MEETUP_LIST_UNREADABLE); return; }
  const listed = new Map<string, any>(meetupList.map((m: any) => [m.id, m])); const gone = await circleMeetupsClosedTo(client, (allInvites ?? []).map((i: any) => [listed.get(i.meetup_id), i.user_id] as const)); if (!gone) { sendError(res, "degraded_unavailable", MEETUP_LIST_UNREADABLE); return; }
  const countMap: Record<string, { going: number; maybe: number; declined: number; pending: number }> = {};
  const myRsvpMap: Record<string, string> = {};
  for (const inv of allInvites ?? []) {
    const mid = (inv as any).meetup_id as string; if (!people.admits(listed.get(mid).trip_id, (inv as any).user_id) || gone(listed.get(mid), (inv as any).user_id)) continue;
    if (!countMap[mid]) countMap[mid] = { going: 0, maybe: 0, declined: 0, pending: 0 };
    const s = (inv as any).status as string;
    if (s === "going") countMap[mid].going++;
    else if (s === "maybe") countMap[mid].maybe++;
    else if (s === "declined") countMap[mid].declined++;
    else countMap[mid].pending++;
    if ((inv as any).user_id === user.id) myRsvpMap[mid] = s;
  }

  const result = meetupList.map((m: any) => ({
    ...toCamelMeetup(m),
    isCreator:  m.creator_id === user.id, canManage: people.manages(m, user.id),
    myRsvp:     myRsvpMap[m.id] ?? null,
    counts:     countMap[m.id] ?? { going: 0, maybe: 0, declined: 0, pending: 0 },
  }));

  res.json({ meetups: result });
});

// ── GET /api/me/meetup-invites ────────────────────────────────────────────────
// Pending meetup invites for the inbox badge + inbox list

router.get("/me/meetup-invites", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  // Fetch pending invites AND accepted invites whose meetup has since been confirmed
  const { data: invites, error: invitesErr } = await client
    .from("meetup_invites")
    .select("id, meetup_id, status, invited_at")
    .eq("user_id", user.id)
    .in("status", ["pending", "going", "maybe"])
    .order("invited_at", { ascending: false });
  if (invitesErr) { req.log.error({ err: invitesErr }, "meetup invites read failed"); sendError(res, "db_error", "Could not load your meetup invites"); return; } // an unreadable inbox is an error, never an empty one
  if (!invites || invites.length === 0) { res.json({ invites: [] }); return; }

  const meetupIds = (invites as any[]).map((i) => i.meetup_id as string);
  const { data: meetups, error: inviteMeetupsErr } = await client
    .from("meetups")
    .select("id, title, location_name, approximate_date, time_block, starts_at, creator_id, status, trip_id, circle_owner_id")
    .in("id", meetupIds)
    .neq("status", "cancelled");
  if (inviteMeetupsErr) { req.log.error({ err: inviteMeetupsErr }, "meetup invites: meetups read failed"); sendError(res, "db_error", "Could not load your meetup invites"); return; }
  const people = await readMeetupTripPeople(client, (meetups ?? []).map((m: any) => m.trip_id), [user.id]); if (!people.readable) { sendError(res, "degraded_unavailable", MEETUP_LIST_UNREADABLE); return; }
  const meetupMap: Record<string, any> = {}; const closed = await circleMeetupsClosedTo(client, (meetups ?? []).map((m: any) => [m, user.id] as const)); if (!closed) { sendError(res, "degraded_unavailable", MEETUP_LIST_UNREADABLE); return; } const openMeetups = (meetups ?? []).filter((m: any) => people.admits(m.trip_id, user.id) && !closed(m, user.id));
  for (const m of openMeetups) meetupMap[m.id] = m;
  const creatorIds = [...new Set(openMeetups.map((m: any) => m.creator_id as string | null))].filter((id): id is string => Boolean(id)); // one NULL (a deleted account) in the list fails the read for every name
  const { data: profiles } = await client.from("profiles").select("id, handle, name, avatar_url").in("id", creatorIds);
  // Universal display-name rule: creator real names default to hidden (@handle).
  const allowedNames = await nameVisibilitySet(client, creatorIds); const across = await identityWithheldAcrossBlocks(client, user.id, creatorIds);
  const profileMap: Record<string, any> = {};
  for (const p of profiles ?? []) {
    const allowed = p.id === user.id || allowedNames.has(p.id);
    if (!across.withhold(p.id)) profileMap[p.id] = { ...p, name: allowed ? p.name : null };
  }

  const result = (invites as any[])
    .filter((i) => {
      const m = meetupMap[i.meetup_id];
      if (!m || m.status === "cancelled") return false;
      if (i.status === "pending") return true;
      // going / maybe → surface as confirmation notification only when meetup is confirmed
      return (i.status === "going" || i.status === "maybe") && m.status === "confirmed";
    })
    .map((i) => {
      const m = meetupMap[i.meetup_id];
      const creator = m ? profileMap[m.creator_id] : null;
      const kind: "invite" | "confirmation" = i.status === "pending" ? "invite" : "confirmation";
      return {
        inviteId:        i.id,
        meetupId:        i.meetup_id,
        status:          i.status,
        invitedAt:       i.invited_at,
        kind,
        meetup: m ? {
          id:              m.id,
          title:           m.title,
          locationName:    m.location_name ?? null,
          approximateDate: m.approximate_date ?? null,
          timeBlock:       m.time_block ?? null,
          startsAt:        m.starts_at ?? null,
          status:          m.status,
        } : null,
        creator: creator ? { id: creator.id, handle: creator.handle, name: creator.name, avatarUrl: creator.avatar_url ?? null } : null,
      };
    });

  res.json({ invites: result });
});

// ── GET /me/frequent-invitees ─────────────────────────────────────────────────
// Returns the top 3 users the caller has most often invited to their meetups.
// The ranking is cached per user for 1 hour (memory, resets on server restart).

router.get("/me/frequent-invitees", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const cached = freqCache.get(user.id);
  if (cached && freqCacheFresh(cached)) { await answerFrequentInvitees(req, res, sc, user.id, cached.ranked); return; }

  // Step 1: get all meetup IDs the caller created
  const { data: meetupRows, error: meetupErr } = await sc
    .from("meetups")
    .select("id, trip_id")
    .eq("creator_id", user.id);

  if (meetupErr) { sendError(res, "db_error", meetupErr.message); return; }
  if (!meetupRows || meetupRows.length === 0) {
    res.json({ invitees: [] });
    return;
  }

  const meetupIds = meetupRows.map((r: any) => r.id as string); const tripOf = new Map<string, string | null>(meetupRows.map((r: any) => [r.id, r.trip_id ?? null]));
  const people = await readMeetupTripPeople(sc, [...tripOf.values()]); if (!people.readable) { sendError(res, "degraded_unavailable", MEETUP_LIST_UNREADABLE); return; }
  // Step 2: get all invite rows for those meetups (excluding the caller)
  const { data: allInviteRows, error: invErr } = await sc
    .from("meetup_invites")
    .select("user_id, meetup_id")
    .in("meetup_id", meetupIds)
    .neq("user_id", user.id);

  if (invErr) { sendError(res, "db_error", invErr.message); return; } const inviteRows = (allInviteRows ?? []).filter((r: any) => [user.id, r.user_id].every((id) => people.admits(tripOf.get(r.meetup_id), id)));
  if (!inviteRows || inviteRows.length === 0) {
    freqCache.set(user.id, { ranked: [], cachedAt: Date.now() });
    res.json({ invitees: [] });
    return;
  }

  // Step 3: aggregate counts in JS, most often invited first
  const countMap = new Map<string, number>();
  for (const r of inviteRows) {
    const uid = (r as any).user_id as string;
    countMap.set(uid, (countMap.get(uid) ?? 0) + 1);
  }

  const ranked = [...countMap.entries()].sort((a, b) => b[1] - a[1]).map(([id, count]) => ({ id, count }));
  freqCache.set(user.id, { ranked, cachedAt: Date.now() });
  await answerFrequentInvitees(req, res, sc, user.id, ranked);
});

/** The top 3 without anybody across a block, either way: asked at every request, because the app selects these people itself. */
async function answerFrequentInvitees(req: Request, res: Response, sc: any, userId: string, ranked: InviteeCount[]): Promise<void> {
  const blocked = await readBlockExclusions(sc, userId, { among: ranked.map((e) => e.id) });
  if (!blocked.ok) { sendExclusionsUnavailable(req, res, blocked, "me/frequent-invitees"); return; }
  const top3 = ranked.filter((e) => !isExcluded(blocked, e.id)).slice(0, 3);
  if (top3.length === 0) { res.json({ invitees: [] }); return; }
  const { data: profiles, error: profErr } = await sc
    .from("profiles")
    .select("id, handle, name, avatar_url")
    .in("id", top3.map((e) => e.id));

  if (profErr) { sendError(res, "db_error", profErr.message); return; }

  // Universal display-name rule: invitee real names default to hidden (@handle).
  const allowedNames = await nameVisibilitySet(sc, top3.map((e) => e.id));

  const profileMap = new Map<string, any>((profiles ?? []).map((p: any) => [p.id as string, p]));

  const invitees: FrequentInvitee[] = top3
    .map(({ id, count }) => {
      const p = profileMap.get(id);
      if (!p) return null;
      return {
        id: p.id as string,
        handle: p.handle as string,
        name: (allowedNames.has(p.id) ? p.name : null) as string,
        avatarUrl: (p.avatar_url as string | null) ?? null,
        count,
      };
    })
    .filter((x): x is FrequentInvitee => x !== null);

  res.json({ invitees });
}

// ── census-trust §31 — the invite paths' shared refusals ─────────────────────

/**
 * What an invite path says when a SCOPE read (trip crew, circle, mutual
 * friends) failed. Those reads decide who MAY be invited; supabase-js resolves
 * on a database error, so an unbound one read as "nobody is in scope" — the
 * create path then invited no one and said nothing, and /invites answered 200
 * listing real crew members and friends as `ineligible`. Neither is true of
 * the people named, and the second is a statement about them.
 */
const INVITE_SCOPE_UNREADABLE =
  "We could not check who can be invited right now, so no invitation was sent. Please try again shortly.";

/**
 * The age pre-check for an age-limited meetup, shared by BOTH invite paths.
 *
 * An invite row is what `canAccessMeetup` admits on, so nobody the limit leaves
 * out may get one. Through the seam (lib/gateAge.ts), batched; a `verified_minor`
 * is ineligible whatever date of birth they typed.
 *
 * Null when the check could not run: no service client, or an age that could not
 * be read. The caller then invites nobody and says "try again"; an unread age is
 * not a finding about the person, so it is never reported as `ageIneligible`.
 */
async function partitionInviteesByAge(
  sc: ReturnType<typeof getServiceClient>,
  meetup: unknown,
  ids: readonly string[],
): Promise<{ eligible: string[]; ageIneligible: string[] } | null> {
  if (!sc) return null;
  const m = meetup as { min_age?: number | null; max_age?: number | null };
  const resolved = await resolveGateAges(sc, [...ids]);
  const eligible: string[] = [];
  const ageIneligible: string[] = [];
  for (const uid of ids) {
    const gate = resolved.get(uid);
    if (!gate || gate.state === "unreadable") return null;
    const ok = gate.state === "ok" && getAgeEligibilityReason(gate.dateOfBirth, true, m.min_age ?? null, m.max_age ?? null).eligible;
    (ok ? eligible : ageIneligible).push(uid);
  }
  return { eligible, ageIneligible };
}

/**
 * Whom the meetup's own scope lets in, for BOTH invite paths: the people on its
 * trip (MeetupTripPeople.mayBeInvited), else its circle and that circle's owner,
 * else the friends of its creator. Null when the scope could not be read.
 *
 * Nobody is invited across a block with the person who invites, in either
 * direction and whatever the scope. The pickers do not offer them, and an id sent
 * directly is `ineligible` without a reason, so the answer does not tell of the
 * block. Nor is anybody invited to a circle across a block with its owner.
 */
async function splitByInviteScope(
  client: any,
  meetup: { creator_id?: string | null; trip_id?: string | null; circle_owner_id?: string | null },
  inviterId: string, userIds: readonly string[],
): Promise<{ eligible: string[]; ineligible: string[] } | null> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return { eligible: [], ineligible: [] }; const blocked = await readBlockExclusions(client, inviterId, { among: ids }); if (!blocked.ok) return null;
  const { trip_id: tripId, circle_owner_id: circleOwnerId, creator_id: creatorId } = meetup;
  let mayBeInvited: (id: string) => boolean;
  if (tripId) {
    const people = await readMeetupTripPeople(client, [tripId], ids);
    if (!people.readable) return null;
    mayBeInvited = (id) => people.mayBeInvited(tripId, id);
  } else if (circleOwnerId) {
    const { data, error } = await withoutBlockedMembers<any>(client, { ownerId: circleOwnerId }, client
      .from("circle_memberships").select("other_id").eq("user_id", circleOwnerId).in("other_id", ids));
    if (error) return null;
    const inCircle = new Set([circleOwnerId, ...(data ?? []).map((r: any) => r.other_id as string)]);
    mayBeInvited = (id) => inCircle.has(id);
  } else {
    const { data, error } = await client
      .from("user_friendships").select("user_a, user_b")
      .or(ids.flatMap((id) => [`and(user_a.eq.${creatorId},user_b.eq.${id})`, `and(user_b.eq.${creatorId},user_a.eq.${id})`]).join(","));
    if (error) return null;
    const friends = new Set((data ?? []).flatMap((f: any) => [f.user_a as string, f.user_b as string]));
    mayBeInvited = (id) => friends.has(id);
  }
  const eligible = ids.filter((id) => mayBeInvited(id) && !isExcluded(blocked, id)); return { eligible, ineligible: ids.filter((id) => !eligible.includes(id)) };
}

export default router;

// ── Who may see, and who may manage ──────────────────────────────────────────

/**
 * Changing a meetup is its creator's, and once the creator no longer takes part
 * in the trip it belongs to, the trip's organizer's. Someone who is not on that
 * trip gets the answer of an unknown meetup. True when it has answered.
 */
async function refuseUnlessManager(
  res: Response,
  client: any,
  meetup: { creator_id?: string | null; trip_id?: string | null },
  userId: string,
  refusal: string,
  right: "manages" | "cancels" = "manages",
): Promise<boolean> {
  const people = await readMeetupTripPeople(client, [meetup.trip_id], [userId, meetup.creator_id]);
  if (people[right](meetup, userId)) return false;
  if (!people.readable) sendError(res, "degraded_unavailable", MEETUP_UNREADABLE);
  else if (!people.admits(meetup.trip_id, userId)) sendError(res, "not_found", "Meetup not found");
  // A creator who keeps only the trip's record is told that, not that they are not the creator.
  else if (meetup.creator_id !== userId || !(await refuseRetainedTripWrite(res, getServiceClient() ?? client, meetup.trip_id, userId))) sendError(res, "forbidden", refusal);
  return true;
}

/** The list with the meetups the organizer took over in their place, newest first; one they were invited to is there already. */
function withTakenOver(listed: any[], takenOver: any[]): any[] {
  const have = new Set(listed.map((m) => m.id));
  const added = takenOver.filter((m) => !have.has(m.id));
  if (added.length === 0) return listed;
  return [...listed, ...added].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

/**
 * The circle's chat for a message in this person's name, or null: a former member, or somebody across a block with the
 * owner, writes nothing into it. An answer that could not be read posts nothing either. What they did to their meetup stands.
 */
async function circleChatOpenTo(client: any, chat: { data: { id: string } | null; error: unknown }, userId: string): Promise<string | null> {
  const threadId = chat.data?.id;
  const seat = chat.error || !threadId ? { data: null, error: chat.error } : await withoutBlockedSeats<any>(client, { threadId, userId }, client
    .from("message_thread_members").select("user_id").eq("thread_id", threadId).eq("user_id", userId).is("left_at", null).maybeSingle());
  if (seat.error) console.warn("meetup message not posted: whether its author is in the circle's chat is unreadable:", errorText(seat.error));
  return seat.data && threadId ? threadId : null;
}

/**
 * One id for one thing (as pollMessageId in telegraphChat.ts): a repetition meets
 * the primary key instead of making a second one, so no table of keys is needed.
 * The person's own id is part of it, so nobody can take or probe another's.
 */
export function onceId(...parts: (string | null | undefined)[]): string {
  const h = createHash("sha256").update(JSON.stringify(parts.map((p) => p?.toLowerCase() ?? null))).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Nothing was written: the meetup was cancelled or changed after this request had read it. */
async function answerMeetupMeanwhile(res: Response, client: any, meetupId: string): Promise<void> {
  const { data, error } = await client.from("meetups").select("status").eq("id", meetupId).maybeSingle();
  if (error) { sendError(res, "degraded_unavailable", MEETUP_UNREADABLE); return; }
  if (!data) { sendError(res, "not_found", "Meetup not found"); return; }
  sendError(res, "conflict", data.status === "cancelled" ? "This meetup was cancelled, so nothing was changed." : "This meetup was changed meanwhile, so nothing was saved. Look at it again before you decide.");
}

/**
 * Confirms one proposed time: confirm_meetup_time (4470). `already` when that very time was confirmed before.
 * Without the function the meetup is written first, and only as it was read; the times follow the one that won.
 */
async function confirmMeetupTime(client: any, meetupId: string, seen: any, option: any, startsAt: string): Promise<{ outcome: string; meetup?: any; error?: { message: string } }> {
  const { data, error } = await client.rpc("confirm_meetup_time", { p_meetup_id: meetupId, p_option_id: option.id, p_starts_at: startsAt, p_seen: seen.updated_at });
  if (!error) return data?.outcome ? data : { outcome: "", error: { message: "confirm_meetup_time gave no answer" } };
  if (error.code !== "PGRST202" && error.code !== "42883") return { outcome: "", error };

  if (option.confirmed && seen.status === "confirmed" && Date.parse(seen.starts_at) === Date.parse(`${startsAt}Z`)) {
    const now = await client.from("meetups").select("*").eq("id", meetupId).neq("status", "cancelled").maybeSingle();
    return now.error ? { outcome: "", error: now.error } : { outcome: now.data ? "already" : "cancelled", meetup: now.data };
  }
  const { data: meetup, error: notStored } = await client
    .from("meetups")
    .update({ starts_at: startsAt, status: "confirmed", updated_at: new Date().toISOString() })
    .eq("id", meetupId).eq("updated_at", seen.updated_at).neq("status", "cancelled")
    .select("*")
    .maybeSingle();
  if (notStored) return { outcome: "", error: notStored };
  if (!meetup) return { outcome: "changed" };
  const { error: clearErr } = await client.from("meetup_time_options").update({ confirmed: false }).eq("meetup_id", meetupId).eq("confirmed", true).neq("id", option.id);
  if (clearErr) return { outcome: "", error: clearErr };
  const { error: markErr } = await client.from("meetup_time_options").update({ confirmed: true }).eq("id", option.id);
  return markErr ? { outcome: "", error: markErr } : { outcome: "confirmed", meetup };
}

/**
 * D18-2 — a traveler leaves a trip themself.
 *
 *   GET  /api/trips/:tripId/leave   { member, canLeave }: whether this person is on the trip, and may leave it now
 *   POST /api/trips/:tripId/leave   leaves it
 *
 * The membership row stays, as `left`: a reviewed return invitation (4328) needs the role and permissions it holds.
 * public.trip_apply_departure does the whole departure in one transaction, inside the Trip Kernel (LEAVE_TRIP) or, with
 * the kernel off, called directly. Until it is installed GET answers canLeave false and POST changes nothing.
 *
 * The organizer hands the trip over or cancels it instead. An invited person declines. A trip that ended is history.
 * A Trail payment neither stops a departure nor is cancelled by it; the payer is told (trailPaymentNotice).
 */
import { deliverDeparture, departurePass, sameMembership } from "../server/trips/departureNotices.js";
import { Router, type Response } from "express";
import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { checkRateLimit } from "../lib/rateLimit.js";
import { logger } from "../lib/logger.js";
import { syncTripChatMembers } from "../lib/chatSync.js";
import { publishToThread } from "../lib/telegraphEvents.js";
import { endTripCallSeat } from "../lib/calls/tripCallDeparture.js";
import { nameVisibleFor } from "../lib/publicIdentity.js"; import { identityWithheldAcrossBlocks } from "../services/telegraph/identityAcrossBlocks.js";
import { truncateDisplayName } from "../lib/displayName.js";
import { invalidate as invalidateCompassCache } from "../compass/CompassCacheEngine.js";
import { clearAnchorGrantsForMember } from "../server/trips/privateAnchorShares.js";
import { revokeAccessForMember, stopLiveShare } from "../domain/trips/services/TripCrewLiveShareService.js";
import { isAcceptedStatus, isPendingTripInvite } from "../domain/trips/invariants/tripMembership.js";
import { isTripOwner } from "../domain/trips/policies/tripPolicy.js";
import { sendTripPush } from "../domain/trips/policies/tripPush.js";
import { tellOwnDeparture } from "../domain/trips/policies/trailPaymentNotice.js";
import { tripHasEnded } from "../domain/trips/invariants/tripStatus.js";
import { executeTripCommand, isTripKernelEnabled, readCommandEnvelope, sendKernelRejection, setTripVersionHeader } from "../domain/trips/commands/tripKernel.js";
import { dispatchStoredNotice } from "../services/notifications/NotificationDispatch.js";
import { NotificationService } from "../services/notifications/NotificationService.js"; import { nameOrSomeone, noticeLocale } from "../services/notifications/noticeLanguage.js"; import { tr } from "../i18n/index.js";
import { tripMemberEventId } from "../services/notifications/causalEvents.js";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const NOBODY = "00000000-0000-0000-0000-000000000000";
/** The database does not have the departure, or not all it needs. Every one of these rolled the transaction back. */
const NOT_INSTALLED = new Set(["TRIP_COMMAND_UNKNOWN_TYPE", "SCHEMA_MISSING", "SCHEMA_UNKNOWN", "PGRST202", "42883", "42P01", "42703", "42501"]);
const LEAVES = new Set(["member", "co_host", "viewer"]);

type Trip = { owner_id: string | null; status: string | null; end_date: string | null; timezone: string | null; title: string | null };
type Seat = { role: string; status: string | null; permissions: { access?: string } | null; created_at: string; updated_at: string | null; joined_at: string | null };
type Place = { trip: Trip | null; seat: Seat | null };

/** Null: it could not be read, which is never "not on this trip". */
async function readPlace(sc: SupabaseClient, tripId: string, userId: string): Promise<Place | null> {
  const [trip, seat] = await Promise.all([
    sc.from("trips").select("owner_id, status, end_date, timezone, title").eq("id", tripId).maybeSingle(),
    sc.from("trip_members").select("role, status, permissions, created_at, updated_at, joined_at").eq("trip_id", tripId).eq("user_id", userId).maybeSingle(),
  ]);
  if (trip.error || seat.error) { logger.error({ err: trip.error ?? seat.error, tripId }, "leave trip: the place could not be read"); return null; }
  return { trip: trip.data as Trip | null, seat: seat.data as Seat | null };
}

const organizes = ({ trip, seat }: Place, userId: string) => isTripOwner(trip, { userId }) || seat?.role === "owner";
const retained = (seat: Seat) => seat.permissions?.access === "retained_record_only";
const onTrip = (seat: Seat | null): seat is Seat => !!seat && seat.role !== "invited" && isAcceptedStatus(seat);

/**
 * Asks about a trip that cannot exist. The function reads one row, finds none and writes nothing.
 * Null: the database gave no answer. That is not "missing", and never a reason to say that nothing was changed.
 */
async function installed(sc: SupabaseClient): Promise<boolean | null> {
  const { data, error } = await Promise.resolve(sc.rpc("trip_apply_departure", { p_trip: NOBODY, p_person: NOBODY, p_joined: new Date(0).toISOString() }))
    .catch((err: unknown) => ({ data: null, error: err as { code?: string } }));
  if (error) return NOT_INSTALLED.has(String(error.code ?? "")) ? false : null;
  return (data as { reason?: string } | null)?.reason === "TRIP_NOT_FOUND";
}

const refusals = {
  organizer_must_stay: "You organize this trip. Hand it over to someone else, or cancel it, before you leave.",
  invitation_pending: "You haven't joined this trip yet. Decline the invitation instead.",
  trip_ended: "This trip has ended, so it stays in your past trips. You can still leave its chat.",
  membership_changed: "Your place on this trip changed. Refresh and try again.",
} as const;
const refuse = (res: Response, error: keyof typeof refusals) => { res.status(409).json({ error, message: refusals[error] }); };
const notFound = (res: Response) => sendError(res, "not_found", "Trip not found");
const unread = (res: Response) => sendError(res, "degraded_unavailable", "We could not read this trip right now, so nothing was changed. Please try again shortly.");

/** What the transaction cannot reach. Each part fails alone, can be repeated, and never undoes the departure. */
async function withdraw(sc: SupabaseClient, tripId: string, userId: string, first: boolean): Promise<void> {
  const parts: Record<string, () => Promise<unknown>> = {
    chat: async () => {
      const thread = await syncTripChatMembers(tripId, sc);
      if (!thread) throw new Error("trip chat not synchronized");
      if (first) await publishToThread(sc, thread, { type: "member.left", payload: { userId } }, { excludeUserId: userId });
    },
    // The transaction stopped the share. This ends the position kept in memory, which it cannot reach.
    own_location: async () => { const stopped = await stopLiveShare(sc, tripId, userId); if (!stopped.ok) throw new Error(stopped.error); },
    crew_locations: () => revokeAccessForMember(sc, tripId, userId),
    private_places: async () => { if (!(await clearAnchorGrantsForMember(sc, tripId, userId))) throw new Error("private-place grants not cleared"); },
    call: () => endTripCallSeat(sc, tripId, userId),
    suggestions: () => invalidateCompassCache(sc, userId, "trip_leave"),
  };
  await Promise.all(Object.entries(parts).map(([part, run]) => run().catch((err: unknown) =>
    logger.error({ err, tripId, userId, part }, "leave trip: left, but this part was not withdrawn"))));
}

/**
 * One attempt. The place is read each time: during the waits the trip can get another organizer, and the person can be
 * invited back. Null: the organizer has the notice or does not want it, or it is over. Otherwise why it is not stored.
 */
async function storeOrganizerNotice(sc: SupabaseClient, tripId: string, userId: string, joined: string): Promise<unknown> {
  const place = await readPlace(sc, tripId, userId);
  if (!place) return "the place could not be read";
  const { trip, seat } = place, organizer = trip?.owner_id;
  if (!organizer || seat?.status !== "left" || seat.joined_at === null || !sameMembership(seat.created_at, joined)) return null;
  const [person, owner, named, locale] = await Promise.all([
    sc.from("profiles").select("display_name, handle").eq("id", userId).maybeSingle(),
    sc.from("profiles").select("expo_push_token").eq("id", organizer).maybeSingle(),
    nameVisibleFor(sc, userId), noticeLocale(sc, organizer),
  ]);
  if (person.error || owner.error) return person.error ?? owner.error; const across = await identityWithheldAcrossBlocks(sc, organizer, [userId]); // across a block the organizer hears that someone left, not who
  const p = person.data as { display_name?: string; handle?: string } | null, handle = p?.handle && !across.withhold(userId) ? `@${p.handle}` : "";
  const name = truncateDisplayName(named && !across.withhold(userId) ? p?.display_name ?? handle : handle);
  const eventType = "trip.member_left", sourceId = `${tripId}:${userId}:${Date.parse(joined)}`;
  // In durable mode the inbox insert and its dispatch request commit together.
  const made = await new NotificationService(sc).createDetailed({
    userId: organizer, locale, eventType, sourceType: "trip_departure", sourceId,
    causalEventId: tripMemberEventId(tripId, userId, `left:${Date.parse(joined)}`), params: { actor: name, tripId },
  }, durableNotices() ? "send" : "store");
  const { row, refusal } = made;
  if (refusal === "privacy_blocked") return null;
  if (refusal === "duplicate") {
    // Notices that cannot be read are called a duplicate too. Only a notice that is there counts.
    const kept = await sc.from("notifications").select("id").eq("user_id", organizer).eq("event_type", eventType).eq("source_id", sourceId).limit(1);
    return kept.error ?? (kept.data?.length ? null : refusal);
  }
  if (!row) return refusal ?? "missing notification receipt";
  if (made.dispatchQueued) {
    await dispatchStoredNotice(sc, row, {});
    return null;
  }
  await sendTripPush(sc, { userId: organizer, tokens: [(owner.data as { expo_push_token?: string } | null)?.expo_push_token], locale }, {
    title: trip.title ?? tr(locale, "tripNotices.yourTripFirst"), body: tr(locale, "tripNotices.leftBody", { actor: nameOrSomeone(locale, name) }), data: { type: "trip_member_left", tripId, notificationId: row.id, actionUrl: `/trip/${tripId}` },
  }).catch((err: unknown) => logger.warn({ err, tripId }, "leave trip: the organizer's push was not sent"));
  return null;
}

// Enable only with the unnumbered departure notices layer installed. Both
// the fast path and the recovery worker use the same exclusive claim.
const durableNotices = () => process.env.TRIP_DEPARTURE_NOTICE_WORKER === "1";
export function startDepartureNotices() {
  if (!durableNotices()) return;
  const poll = departurePass(getServiceClient, storeOrganizerNotice,
    (err) => logger.warn({ err }, "departure inbox recovery will retry"));
  const timer = setInterval(() => { void poll(); }, 30_000);
  timer.unref();
  void poll();
  return () => clearInterval(timer);
}

const telling = new Set<string>();
/**
 * The organizer hears of it once for each departure. A second departure after a return is a new one. The source names the
 * departure and not only the trip: the general duplicate rule compares sources, and would drop the next person's.
 * With the durable layer off, storage retries are local to this process. When the
 * server stops during the waits the notice is lost, unless the person sends the request again within RETOLD_MS.
 */
async function tellOrganizer(sc: SupabaseClient, tripId: string, userId: string, joined: string): Promise<void> {
  if (durableNotices()) {
    await deliverDeparture(sc, storeOrganizerNotice, { trip: tripId, person: userId, membership: joined });
    return;
  }
  const departure = `${tripId}:${userId}:${joined}`;
  if (telling.has(departure)) return;
  telling.add(departure);
  try {
    let failures = 0;
    for (const wait of [...leaveEffects.retryAfterMs, null]) {
      const err = await storeOrganizerNotice(sc, tripId, userId, joined).catch((thrown: unknown) => thrown ?? "unknown");
      if (!err) return;
      if (wait === null) { logger.error({ ...why(err), tripId, userId }, "leave trip: the organizer was not told"); return; }
      // Said at once: after a restart this line is all that is left of the notice.
      if (++failures === 1) logger.warn({ ...why(err), tripId, userId }, "leave trip: the organizer is not told yet, and will not be if the server stops before a later try");
      await new Promise<void>((again) => { setTimeout(again, wait).unref(); });
    }
  } finally { telling.delete(departure); }
}

/** The waits end long before RETOLD_MS, so that a notice stored without an answer is still recognized. */
export const leaveEffects = { withdraw, tellOrganizer, tellOwnDeparture, retryAfterMs: [5_000, 30_000, 120_000, 600_000] };

/** The notice's causal id is compared for 24 hours. A repeat inside this time cannot tell the organizer twice; a later one tells nobody. */
const RETOLD_MS = 23 * 60 * 60 * 1000;

export const tripLeave = Router({ mergeParams: true });

tripLeave.use(asyncHandler(async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current"); // D32-1: ends a person's access; this path is relative, so lib/sensitiveRoutes.ts cannot name it
  if (!auth) return;
  const tripId = String(req.params.tripId);
  if (!UUID.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  res.locals.leave = { sc, tripId, userId: auth.user.id };
  next();
}));

tripLeave.get("/", asyncHandler(async (_req, res) => {
  const { sc, tripId, userId } = res.locals.leave as { sc: SupabaseClient; tripId: string; userId: string };
  const place = await readPlace(sc, tripId, userId);
  if (!place) return unread(res);
  // One answer for no trip and no place on it: this does not say whether the trip exists.
  if (!place.trip) return void res.json({ member: false, canLeave: false });
  const owner = organizes(place, userId), member = owner || onTrip(place.seat);
  const may = !owner && onTrip(place.seat) && LEAVES.has(place.seat.role) && !retained(place.seat) && !tripHasEnded(place.trip as never);
  const ready = may && await installed(sc);
  if (ready === null) return unread(res);
  res.json({ member, canLeave: ready });
}));

tripLeave.post("/", asyncHandler(async (req, res) => {
  const { sc, tripId, userId } = res.locals.leave as { sc: SupabaseClient; tripId: string; userId: string };
  const envelope = readCommandEnvelope(req);
  if (!envelope.ok) return sendError(res, "invalid_payload", envelope.message);
  const place = await readPlace(sc, tripId, userId);
  if (!place) return unread(res);
  const { trip, seat } = place;
  if (trip && organizes(place, userId)) return refuse(res, "organizer_must_stay");
  if (!trip || !seat) return notFound(res);
  if (isPendingTripInvite(seat)) return refuse(res, "invitation_pending");

  const left = async (first: boolean) => {
    await leaveEffects.withdraw(sc, tripId, userId, first);
    await leaveEffects.tellOwnDeparture(res, sc, tripId, userId);
    // `left` without joined_at is a return invitation that was declined or taken back: nobody departed.
    if (first || (seat.joined_at !== null && Date.now() - Date.parse(seat.updated_at ?? "") < RETOLD_MS)) void leaveEffects.tellOrganizer(sc, tripId, userId, seat.created_at)
      .catch((err: unknown) => logger.warn({ err, tripId }, "leave trip: the organizer was not told"));
    res.json({ status: "left", tripId, ...(first ? {} : { idempotent: true }) });
  };
  // The answer was lost, the server stopped, or another device was first. What was withdrawn is withdrawn again, and an
  // organizer who was not told yet is told. Nobody needs this often.
  if (seat.status === "left") {
    if (!checkRateLimit("trip_leave_again", `${tripId}:${userId}`, 10, 60_000).allowed) return sendError(res, "rate_limited", "You already left this trip.");
    return left(false);
  }
  if (!onTrip(seat) || !LEAVES.has(seat.role) || retained(seat)) return notFound(res);
  if (tripHasEnded(trip as never)) return refuse(res, "trip_ended");

  /** The same membership, read again. `created_at` is compared as the text the database gave: a Date would drop its microseconds. */
  const now = async () => {
    const again = await readPlace(sc, tripId, userId);
    return !again ? "unread" as const : !again.seat ? "gone" as const
      : again.seat.created_at !== seat.created_at ? "changed" as const : again.seat.status === "left" ? "left" as const : "stays" as const;
  };
  const unconfirmed = () => sendError(res, "degraded_unavailable", "We couldn't confirm that you left. Please try again.");
  const refused = async (reason: string) => {
    if (NOT_INSTALLED.has(reason)) return sendError(res, "degraded_unavailable", "Leaving a trip isn't available right now. Nothing was changed. Please try again later.");
    const state = await now();
    // This request saw the place standing, and now sees the same one ended: its own answer was lost, or another was first.
    if (state === "left") return left(true);
    if (state === "gone") return notFound(res);
    if (reason === "TRIP_PARTICIPANT_IS_OWNER") return refuse(res, "organizer_must_stay");
    if (reason === "TRIP_LIFECYCLE_ENDED") return refuse(res, "trip_ended");
    if (state === "changed" || ["TRIP_PARTICIPANT_CHANGED", "TRIP_PARTICIPANT_NOT_FOUND", "TRIP_AUTH_NOT_CREW"].includes(reason)) return refuse(res, "membership_changed");
    return unconfirmed();
  };

  if (await isTripKernelEnabled(sc)) {
    // The kernel answers a known key without looking at the command. This one stands for this departure alone: not for
    // another command sent with the client's key, and not for an earlier membership of the same person.
    const idempotencyKey = `leave:${createHash("sha256").update([userId, seat.created_at, envelope.idempotencyKey].join("|")).digest("hex")}`;
    const done = await executeTripCommand(sc, { commandId: randomUUID(), tripId, actorUserId: userId, type: "LEAVE_TRIP",
      expectedTripVersion: envelope.expectedTripVersion, idempotencyKey, payload: { created_at: seat.created_at } });
    if (!done.ok) {
      if (done.reason === "TRIP_VERSION_CONFLICT" && (await now()) !== "left") return sendKernelRejection(res, done, req.log);
      if (done.reason === "TRIP_KERNEL_UNAVAILABLE" && (await installed(sc)) === false) return refused("SCHEMA_MISSING");
      return refused(done.reason);
    }
    if (done.duplicate && (await now()) !== "left") return refuse(res, "membership_changed");
    setTripVersionHeader(res, done.version);
    return left(true);
  }
  const { data, error } = await Promise.resolve(sc.rpc("trip_apply_departure", { p_trip: tripId, p_person: userId, p_joined: seat.created_at }))
    .catch((err: unknown) => ({ data: null, error: err as { code?: string } }));
  const answer = data as { ok?: boolean; duplicate?: boolean; reason?: string } | null;
  if (!error && answer?.ok === true) return left(true);
  return refused(error ? String(error.code ?? "") : String(answer?.reason ?? ""));
}));

/** Why the organizer is not told, for the log. The logger keeps nothing of a string under `err`, so words go under `reason`. */
function why(cause: unknown): { reason: string } | { err: unknown } {
  return typeof cause === "string" ? { reason: cause } : { err: cause };
}

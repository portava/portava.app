/**
 * The shared allowance for discretionary pushes (retention upgrade R1, migration 4508).
 *
 * Every producer of recommendations and nudges has its own cap, and none sees the others. This is the one place where
 * they share a limit per person. It belongs to the delivery path: NotificationRouter.sendPush, sendPushWithRetry and the
 * push retry worker ask it directly before the provider, after every existing check (preferences, category mute, quiet
 * hours, attention gate, audience, addresses, age). It can only hold a push back. It sends nothing, and the record of
 * delivery stays notification_delivery_attempts.
 *
 * ONE UNIT is one notification to one person: all their phones and all retries together. The in-app notice is free, and
 * so is opening a screen. Email, SMS and Telegraph copies of a notification would share its key and so its unit; email and
 * SMS are not connected today.
 *
 * WHAT IS LIMITED is decided here, from the kind of the notification, and only here. A producer cannot exempt itself: its
 * priority is not read, and its category counts only for a kind this list does not know. A new kind has to be classified,
 * or src/test/notificationAllowancePolicy.test.ts fails.
 *
 * OFF (the default) is the behaviour before: no call is made. A decision that cannot be read is no decision: the
 * discretionary push goes to the retry queue, whose worker asks again, and its notice in the app, if it has one, stays.
 * Nothing else ever waits for this.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { scopedSchemaQuery } from "./capability/scopedSchemaQuery.js";
import { readFlagState } from "./featureFlags.js";
import { logger } from "./logger.js";
import { isExpoPushAddress, type PushPayload, type PushResult } from "./push.js";

export const SHARED_ALLOWANCE_FLAG = "notification_shared_allowance_enabled";
/** What metadata.mode may say (4508). The admin route refuses anything else; the database function treats it as misconfigured. */
export const ALLOWANCE_MODES = ["observe", "all", "trial"] as const;

/**
 * discretionary  Rumazi chose to interrupt: nothing of the person's is waiting, changed or at risk, nobody wrote to them,
 *                and they did not ask to be told.
 * essential      safety; a change to something they booked, planned, joined or handed in; a step that waits for them; an
 *                alert they asked for.
 * personal       another person's own message, request or reaction.
 * unclassified   not on the list. Delivered as before, and logged: holding back a notice nobody has classified could hold
 *                back a warning.
 */
export type DeliveryClass = "discretionary" | "essential" | "personal" | "unclassified";

const DISCRETIONARY: ReadonlySet<string> = new Set([
  // Recommendations and tips
  "compass.daily_brief", "compass.recommendation", "location.nearby_traveler", "hidden_gems.nearby_gem",
  "airport.traveler_nearby", "airport.lounge_tip", "pulse.new_post", "opportunity_added", "opportunity_removed", "meetup_opportunity",
  // Nudges: nothing was booked and nobody wrote to this person
  "trip_crew.availability_nudge", "screen:availability",
  // Questions after the fact (an event is asked about by two paths, one of them under the trip's name)
  "trip.review_prompt", "event.review_prompt", "review_prompt", "event_review_prompt",
  // Achievements
  "passport.stamp_earned", "passport.milestone", "passport.countries_milestone", "trust.reliability_badge", "stamp_milestone",
  "stamp.milestone_100", "stamp.milestone_1000", "stamp.milestone_10000",
]);
/**
 * compass.sense.*: Compass noticed something. Digests: a collection of discretionary notices is one itself. A kind
 * compass.live.X is compass.sense.X said during a live session (CompassLiveEngine), so it has the same class.
 */
const DISCRETIONARY_FAMILIES = ["compass.notice.", "compass.sense.", "digest."] as const;

const ESSENTIAL: ReadonlySet<string> = new Set([
  // Compass: a plan or a commitment of this person is affected, or they asked for the result. compass.layover.opportunity is
  // sent only when the layover they are on was planned again: a stop no longer fits, or the time outside changed
  "compass.layover.opportunity", "compass.live.live_next_up", "compass.live.live_ride_home",
  "compass.sense.leave_earlier", "compass.sense.weather_change", "compass.sense.circle_plan_change", "compass.warning", "compass.weather_alert", "compass.itinerary_ready",
  // Plans, trips and events they take part in
  "plan.item_added", "plan.item_updated", "plan.item_removed", "plan.approval_requested", "plan.approved", "plan.permission_changed", "plan.checkin", "plan.comment_added",
  "plan.voting_started", "plan.geofence_arrived", "plan.time_confirmed", "plan_invalidated", "commitment_at_risk",
  "trip.join_approved", "trip.join_declined", "trip.join_requested", "trip.invite_accepted", "trip.invite_declined", "trip.member_removed", "trip.member_left", "trip.upcoming_reminder",
  "trip.status_changed", "trip.plan_updated", "trip.departure_reminder", "trip.live_share_ended", "trip_invite_accepted", "trip_invite_declined", "trip_join_approved", "trip_join_declined", "trip_join_request_received",
  "trip_member_left", "trip_cancelled", "trip_share_ended", "trail_payment_pending", "trip.payment_pending", "trip.shared_payment", "trip_24h_reminder", "trip_archived", "trip_disrupted",
  "event_cancelled", "event_postponed", "event_updated", "event_update", "event_join_request", "event_request_decision", "event_waitlist_offer", "event_waitlist_offer_withdrawn", "event.waitlist_offer", "waitlist_promoted",
  "circle.sharing_enabled", "circle.sharing_paused", "circle.sharing_expired", "circle.context_active", "circle.checkin", "circle.meeting_point_updated",
  // Travel in progress
  "airport.layover_mode", "airport.flight_delay", "flight.departure_delayed", "flight.arrival_delayed", "flight.gate_changed", "flight.cancelled", "flight.diverted",
  "layover.crew.member_heading_back", "layover.buddy.traveler_heading_back", "layover.flight_changed",
  // Safety
  "safe_return.reminder", "safe_return.missed", "safe_return.trusted_circle_alert", "safe_return.cleared", "safe_return.check_in_prompt", "safe_return.location_shared",
  "circle.need_help_host_alert", "needs_help_triggered", "safety_needs_help", "telegraph.sos", "telegraph.safety_all_clear", "rent_buddy.safety_alert_open",
  // Location sharing and the place they set
  "location.arrived_destination", "location.live_share_started", "location.geofence_triggered", "location.safe_zone_entered", "location.manual_city_set",
  // Bookings. waitlist_*, rent_buddy_request: the person asked to be told, and that path has its own daily limit
  "rent_buddy.booking_requested", "rent_buddy.handoff_review", "rent_buddy.offer_accepted", "rent_buddy.offer_received", "rent_buddy.appointment_confirmed", "rent_buddy.booking_accepted", "rent_buddy.booking_declined",
  "rent_buddy.booking_cancelled_by_traveler", "rent_buddy.booking_cancelled_by_buddy", "rent_buddy.booking_completed", "rent_buddy.booking_expired", "rent_buddy.booking_pending_confirmation",
  "rent_buddy.dispute_opened", "rent_buddy.no_show_reported", "rent_buddy.change_request_raised", "rent_buddy.change_request_accepted", "rent_buddy.change_request_declined", "rent_buddy.off_app_case_open",
  "rent_buddy.application_approved", "rent_buddy.application_rejected", "rent_buddy.waitlist_match", "rent_buddy.waitlist_city_open", "rent_buddy_request",
  // Decisions about what they handed in, their standing and their account
  "pulse.post_approved", "hidden_gems.place_approved", "featured.permission_request", "featured.permission_accepted", "featured.permission_declined", "appeal.approved", "appeal.denied",
  "trust.score_changed", "trust.report_received", "trust.no_show", "trust.verified", "admin.account_notice", "admin.moderation_action", "admin.system_update", "screen:post",
]);
/** layover.return.*: the way back to their own flight. */
const ESSENTIAL_FAMILIES = ["layover.return."] as const;

const PERSONAL: ReadonlySet<string> = new Set([
  "call.incoming", "call.crew_started", "call.event_room_started",
  "telegraph.message", "telegraph.message_request", "telegraph.mention", "telegraph.reaction", "telegraph.coordination", "telegraph.location", "telegraph.announcement", "telegraph.ai_suggestion", "telegraph.thread_archived",
  "trip.crew_message", "trip.invite_received", "trip_invite_received", "event.invite_received", "event_invite", "trip_crew.circle_invite", "trip_crew.meetup_invite", "trip_crew.friend_request", "trip_crew.friend_accepted", "trip_crew.follow",
  "pulse.post_liked", "pulse.post_comment", "pulse.post_share", "pulse.user_tagged", "pulse.highlight_viewed", "pulse.highlight_replied", "passport.viewed", "passport.stamp_admired", "passport.postcard_received",
  "hidden_gems.place_saved", "hidden_gems.place_commented", "trip.memory_tagged", "shared_moment.invited", "shared_moment.join_requested", "screen:memory",
]);

/** What a notification of this kind is. `category` is read only for a kind that is not on the list. */
export function deliveryClassOf(kind: string | null | undefined, category?: string | null): DeliveryClass {
  const given = (kind ?? "").trim().toLowerCase();
  // Exact names first: compass.sense.leave_earlier is essential inside a discretionary family.
  for (const k of new Set([given, given.replace(/^compass\.live\./, "compass.sense.")])) {
    if (DISCRETIONARY.has(k)) return "discretionary";
    if (ESSENTIAL.has(k)) return "essential";
    if (PERSONAL.has(k)) return "personal";
    if (ESSENTIAL_FAMILIES.some((f) => k.startsWith(f))) return "essential";
    if (DISCRETIONARY_FAMILIES.some((f) => k.startsWith(f))) return "discretionary";
  }
  return (category ?? "").trim().toLowerCase() === "compass" ? "discretionary" : "unclassified";
}

/** The kind of a push that has no notice: the type it carries, else the screen it opens. */
export function directPushKind(payload: PushPayload | undefined, eventType?: string | null): string {
  if (eventType) return eventType;
  const data = (payload?.data ?? {}) as { type?: unknown; eventType?: unknown; screen?: unknown };
  for (const name of [data.type, data.eventType]) if (typeof name === "string" && name) return name;
  return typeof data.screen === "string" && data.screen ? `screen:${data.screen}` : "";
}

/** The same for everybody who dispatches this notice, whatever the channel or the attempt. */
export function noticeDeliveryKey(notificationId: string): string { return `notice:${notificationId}`; }

/**
 * The identity of a push without a notice: what it is about, and for whom. The two paths that ask about one event share one.
 * With nothing to name it by, every call is its own push (and its retries keep the key, which travels with them).
 */
export function directDeliveryKey(userId: string, payload: PushPayload | undefined, kind: string, deliveryId?: string | null, otherwise: string = randomUUID()): string {
  const data = (payload?.data ?? {}) as Record<string, unknown>;
  const about = [deliveryId, data.entityId, data.eventId].find((v): v is string => typeof v === "string" && v.length > 0);
  const question = kind === "review_prompt" || kind === "event_review_prompt";
  const name = question ? `review:${data.entityType === "trip" ? "trip" : "event"}` : kind;
  return `push:${name.slice(0, 80)}:${(about ?? otherwise).slice(0, 120)}:${userId}`;
}

/** A unit this dispatch holds. It travels with a queued retry, which may send under it and must settle it. */
export interface AllowanceHold { key: string; holder: string }
/** With ALLOWANCE_UNAVAILABLE comes the `hold` that was asked for: it may have been taken. Ask again under it, or give it back. */
export type AllowanceAnswer = { go: true; hold: AllowanceHold | null } | { go: false; reason: string; hold?: AllowanceHold };
export type AllowanceOutcome = "accepted" | "uncertain" | "not_delivered";

/** The decision could not be read. Nothing is sent now; the push is queued and the retry worker asks again. */
export const ALLOWANCE_UNAVAILABLE = "allowance_unavailable";
/** Why the allowance held a push back. A decision, not a lost push: no alarm follows it. */
export const ALLOWANCE_REFUSALS: readonly string[] = ["allowance_spent", "allowance_already_used", "allowance_misconfigured"];
const isMissingFunction = (error: unknown): boolean => ["PGRST202", "42883", "SCHEMA_MISSING"].includes((error as { code?: string } | null)?.code ?? "");
const AS_BEFORE: AllowanceAnswer = { go: true, hold: null };
const reportedKinds = new Set<string>();
/** What this server last read of the switch. Used only when neither the switch nor the decision can be read. */
let lastRead: { state: "on" | "off"; at: number } | null = null;
export const OFF_REMEMBERED_MS = 5 * 60_000;
export function _forgetAllowanceSwitch(): void { lastRead = null; }

/**
 * May this push be sent now? Ask directly before the provider, and give what became of it to settleAllowance when `hold` is
 * set. `hold` in the question: the unit an earlier attempt of the same push took. It is not charged twice.
 */
export async function takeAllowance(
  db: SupabaseClient, ask: { recipient: string; kind: string | null | undefined; category?: string | null; key: string; hold?: AllowanceHold | null; holder?: string },
): Promise<AllowanceAnswer> {
  const cls = deliveryClassOf(ask.kind, ask.category);
  if (cls !== "discretionary") {
    const kind = ask.kind || "(none)";
    if (cls === "unclassified" && !reportedKinds.has(kind) && reportedKinds.size < 200) { reportedKinds.add(kind); logger.warn({ kind }, "notification allowance: this kind of push is not classified; it is sent as before"); }
    return ask.hold ? { go: true, hold: ask.hold } : AS_BEFORE; // a unit taken before the kind was classified anew still has to be settled
  }
  // Off: nothing is asked. Unreadable: the database function reads the switch itself and decides, or fails.
  const state = await readFlagState(db, SHARED_ALLOWANCE_FLAG);
  if (state !== "unknown") lastRead = { state, at: Date.now() };
  if (state === "off") return ask.hold ? { go: true, hold: ask.hold } : AS_BEFORE;
  const hold = ask.hold ?? { key: ask.key, holder: ask.holder ?? randomUUID() };
  let problem: unknown;
  try {
    const { data, error } = await db.rpc("notification_allowance_reserve", { p_recipient: ask.recipient, p_delivery_key: hold.key, p_kind: (ask.kind || "compass").slice(0, 120), p_holder: hold.holder });
    const said = data as { outcome?: unknown; hold?: unknown; reason?: unknown } | null;
    if (!error && said?.outcome === "baseline") return ask.hold ? { go: true, hold: ask.hold } : AS_BEFORE;
    if (!error && said?.outcome === "granted") return { go: true, hold: said.hold === true ? hold : null };
    if (!error && said?.outcome === "refused" && typeof said.reason === "string" && ALLOWANCE_REFUSALS.includes(said.reason)) {
      if (said.reason === "allowance_misconfigured") logger.error({}, "notification allowance: ON without a valid policy or trial in its metadata; discretionary pushes are held back");
      return { go: false, reason: said.reason };
    }
    // The switch is unreadable and the database has no such function: 4508 is not installed, so nothing can be on.
    if (state === "unknown" && isMissingFunction(error)) return ask.hold ? { go: true, hold: ask.hold } : AS_BEFORE;
    problem = error ?? "unexpected answer";
  } catch (err) { problem = err; }
  // Neither can be read. Off a moment ago is still off: a fault of the database must not take a push away from a server on
  // which this was never switched on.
  if (state === "unknown" && lastRead?.state === "off" && Date.now() - lastRead.at < OFF_REMEMBERED_MS) return ask.hold ? { go: true, hold: ask.hold } : AS_BEFORE;
  logger.error({ err: problem }, "notification allowance: the decision could not be read; a discretionary push waits for it");
  return { go: false, reason: ALLOWANCE_UNAVAILABLE, hold };
}

/** Is there anything to ask for this push? Not for another class, and not while the switch is known to be off. */
export async function allowanceMayApply(db: SupabaseClient, kind: string | null | undefined, category?: string | null): Promise<boolean> {
  return deliveryClassOf(kind, category) === "discretionary" && (await readFlagState(db, SHARED_ALLOWANCE_FLAG)) !== "off";
}

/**
 * For the retry worker. The row names its unit before the unit is taken, and only while the worker still has the row: whoever
 * ends the row later can then settle it. A push that holds a unit already is not charged again. "claim_lost": another worker
 * has the row, or the write failed; nothing was asked and nothing may be sent.
 */
export async function takeForRetry(db: SupabaseClient, row: {
  id: string; claim: string; userId: string; noticeId: string | null | undefined; payload: PushPayload; kind: string; category?: string | null; held: AllowanceHold | null; now: number;
}): Promise<"claim_lost" | { answer: AllowanceAnswer; held: AllowanceHold | null }> {
  let held = row.held;
  if (await allowanceMayApply(db, row.kind, row.category)) {
    held ??= { key: row.noticeId ? noticeDeliveryKey(row.noticeId) : directDeliveryKey(row.userId, row.payload, row.kind, null, row.id), holder: row.id };
    const named = await db.from("push_retry_queue").update({ updated_at: new Date(row.now).toISOString(), payload: { ...row.payload, allowance: held } })
      .eq("id", row.id).eq("status", "processing").eq("claim_nonce", row.claim).select("id");
    if (named.error || !Array.isArray(named.data) || named.data.length === 0) {
      logger.warn({ id: row.id, err: named.error }, "push retry: claim no longer held before the allowance was asked; nothing sent");
      return "claim_lost";
    }
  }
  const answer = await takeAllowance(db, { recipient: row.userId, kind: row.kind, category: row.category, key: held?.key ?? row.id, hold: held });
  return { answer, held: answer.go ? answer.hold : held };
}

/** Longer than a reservation can wait for its locks (4508: 5 s). */
export const LATE_RESERVATION_MS = 7_000;
/**
 * Gives back a unit whose reservation was never answered, when nothing will be sent under it. The database may still be
 * working on that reservation, so "no such unit" is asked once more later. Unless the push did get into the retry queue and
 * only that answer was lost: then the worker sends under this unit and settles it. Unreadable: the unit stays charged.
 */
export async function giveBackUnanswered(db: SupabaseClient, hold: AllowanceHold | null | undefined): Promise<void> {
  if (!hold || (await settleAllowance(db, hold, "not_delivered")) === "released") return;
  setTimeout(() => void (async () => {
    try {
      const { data, error } = await db.from("push_retry_queue").select("id").eq("payload->allowance->>holder", hold.holder).limit(1);
      if (error || !Array.isArray(data)) logger.warn({ err: error }, "notification allowance: the retry queue could not be read; a unit that may not have been used stays charged until its windows pass");
      else if (data.length === 0) await settleAllowance(db, hold, "not_delivered");
    } catch (err) { logger.warn({ err }, "notification allowance: a unit that may not have been used could not be given back"); }
  })(), LATE_RESERVATION_MS).unref();
}

/**
 * Records what became of a held unit, and answers the state it is in, or null when that is not known. Never throws: a unit
 * that could not be settled stays charged until its windows pass.
 */
export async function settleAllowance(db: SupabaseClient, hold: AllowanceHold | null | undefined, outcome: AllowanceOutcome): Promise<string | null> {
  if (!hold) return null;
  let problem: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { data, error } = await scopedSchemaQuery("notificationAllowance", () => db.rpc("notification_allowance_settle", { p_delivery_key: hold.key, p_holder: hold.holder, p_outcome: outcome }));
    if (!error) return typeof data === "string" ? data : null;
    if (isMissingFunction(error)) return null; // 4508 was taken back out while this push waited: the units went with it
    problem = error;
  }
  logger.warn({ err: problem, outcome }, "notification allowance: the outcome of a push could not be recorded; its unit stays charged until its windows pass");
  return null;
}

/** What the provider's answer says about one person's addresses, when nothing of it is sent again. */
export function allowanceOutcome(addresses: readonly string[], result: PushResult): AllowanceOutcome {
  const asked = addresses.filter(isExpoPushAddress);
  const again = result.retryable ? new Set(result.retryTokens ?? asked) : new Set<string>();
  const failed = new Set([...result.errors.map((e) => e.token), ...(result.refusedTokens ?? [])]);
  const taken = result.refusedStatus !== undefined && result.sent === 0 ? [] : asked.filter((t) => !again.has(t) && !failed.has(t));
  if (taken.length > 0) return result.unconfirmed ? "uncertain" : "accepted";
  return asked.some((t) => again.has(t)) && (result.outcomeUnknown || result.acceptancePossible) ? "uncertain" : "not_delivered";
}

/** The hold stored with a queued retry, when it is one. */
export function storedHold(value: unknown): AllowanceHold | null {
  const h = value as { key?: unknown; holder?: unknown } | null | undefined;
  return h && typeof h === "object" && typeof h.key === "string" && typeof h.holder === "string" ? { key: h.key, holder: h.holder } : null;
}

const PRUNE_BATCH = 5_000;
/** The hourly clean-up (notificationMaintenanceScheduler): units older than 30 days. A database without 4508 has none. Never throws. */
export async function pruneAllowance(db: SupabaseClient): Promise<number> {
  let deleted = 0;
  try {
    for (let pass = 0; pass < 20; pass += 1) {
      const { data, error } = await db.rpc("notification_allowance_prune", { p_limit: PRUNE_BATCH });
      if (error) {
        if (!isMissingFunction(error)) logger.error({ err: error, deleted }, "notification allowance: units older than 30 days could not be deleted");
        return deleted;
      }
      deleted += typeof data === "number" ? data : 0;
      if (typeof data !== "number" || data < PRUNE_BATCH) break;
    }
  } catch (err) { logger.error({ err, deleted }, "notification allowance: units older than 30 days could not be deleted"); }
  return deleted;
}

/**
 * What a late push retry reads again before it sends, beyond the notice's own
 * state and the shared audience check. A retry can run up to an hour after the
 * first dispatch, and the facts a first dispatch read once can have changed.
 *
 * Every reader here either answers or throws `RetryCheckUnreadable`; the
 * worker then puts the row back without sending and without using an attempt.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "./logger.js"; import { withoutBlockedSeats } from "./circleSeat.js"; import { whoMayHearOfEvent } from "./eventViewAccess.js"; import { SERVER_LOCALES, SOURCE_LOCALE, tr } from "../i18n/index.js";

/** A read that failed before anything was sent. The row goes back without using up an attempt. */
export class RetryCheckUnreadable extends Error {}

export interface RetryNotice {
  id?: string;
  created_at?: string | null;
  user_id: string; actor_id?: string | null; category?: string | null; event_type?: string | null; priority?: string | null;
  source_type?: string | null; source_id?: string | null;
  dismissed_at?: string | null; expires_at?: string | null;
  metadata?: Record<string, unknown> | null;
}

/** `sourceType` of a conversation's help request (SAFETY_NOTIFICATION_SOURCE in safetyNotifications.ts; a test pins that they agree). */
export const THREAD_SAFETY_SOURCE = "thread_safety_alert";
/** `sourceType` of every Safe Return alert (createAndRoute in SafeReturnNotificationService.ts). */
export const SAFE_RETURN_SOURCE = "safe_return_session";
const SAFE_RETURN_PLACE_EVENT = "safe_return.trusted_circle_alert";

/**
 * The addresses a first dispatch would use for this person now: every device
 * row plus the legacy profile copy. A safety retry sends to these, so a phone
 * that registered a new address after the first attempt is still reached.
 */
export async function currentPushAddresses(db: SupabaseClient, userId: string): Promise<string[]> {
  const [devices, profile] = await Promise.all([
    db.from("notification_devices").select("push_token").eq("user_id", userId),
    db.from("profiles").select("expo_push_token").eq("id", userId).maybeSingle(),
  ]);
  if (devices.error || !Array.isArray(devices.data)) throw new RetryCheckUnreadable("push retry: device registry unreadable");
  const found = devices.data.map((d: { push_token?: unknown }) => d.push_token);
  // As in the router: the legacy copy only matters when the device rows gave nothing.
  if (profile.error && found.length === 0) throw new RetryCheckUnreadable("push retry: profile address unreadable");
  found.push((profile.data as { expo_push_token?: unknown } | null)?.expo_push_token);
  return [...new Set(found.filter((t): t is string => typeof t === "string" && t.length > 0))];
}

/**
 * The device rows of several people, for the pushes sent without the router (waitlist offer and withdrawal; 47-item
 * check, D33-2: they used only the profile's copy, which holds the last phone to register and is emptied when that one
 * is removed). Null when the registry cannot be read: the caller then has the profile copy only, as before.
 */
export async function deviceAddressesOf(db: SupabaseClient, userIds: string[]): Promise<Map<string, string[]> | null> {
  const out = new Map<string, string[]>();
  if (!userIds.length) return out;
  try {
    const { data, error } = await db.from("notification_devices").select("user_id, push_token").in("user_id", userIds);
    if (error || !Array.isArray(data)) return null;
    for (const d of data as Array<{ user_id?: unknown; push_token?: unknown }>) {
      if (typeof d.user_id !== "string" || typeof d.push_token !== "string" || !d.push_token) continue;
      out.set(d.user_id, [...new Set([...(out.get(d.user_id) ?? []), d.push_token])]);
    }
    return out;
  } catch { return null; }
}

/** One person's device rows plus the profile's copy the caller has read. An unreadable registry is logged and leaves that copy; a caller that checks who owns an address (the offer push) then sends nothing, because that check reads the registry too. */
export async function everyPushAddressOf(db: SupabaseClient, userId: string, profileCopy: unknown): Promise<string[]> {
  const devices = await deviceAddressesOf(db, [userId]);
  if (!devices) logger.warn({ userId }, "push: device registry unreadable, only the profile's push address is used");
  return [...new Set([...(devices?.get(userId) ?? []), profileCopy].filter((t): t is string => typeof t === "string" && t.length > 0))];
}

/** The help request itself (SAFETY_ALERT_EVENT in safetyNotifications.ts; a test pins that they agree). The ALL CLEAR is a different event. */
export const THREAD_HELP_REQUEST_EVENT = "telegraph.sos";

/**
 * A safety signal in a conversation goes to its active members, and a help
 * request never to a member who archived the conversation (the ALL CLEAR still
 * does). This is the producer's own read (`user_id, archived_at` of the rows
 * with `left_at` null, safetyNotifications.ts), asked again for one recipient,
 * so somebody who left or archived since the first attempt is not told by a
 * retry. Null when the notice is not such a signal or the recipient may still
 * be told; otherwise the reason. Unreadable throws: nothing is sent, as with
 * the block check.
 */
export async function leftTheConversation(db: SupabaseClient, notice: RetryNotice): Promise<string | null> {
  if (notice.source_type !== THREAD_SAFETY_SOURCE || !notice.source_id) return null;
  const { data, error } = await withoutBlockedSeats(db, { threadId: notice.source_id, userId: notice.user_id }, db.from("message_thread_members").select("user_id, archived_at")
    .eq("thread_id", notice.source_id).eq("user_id", notice.user_id).is("left_at", null));
  if (error || !Array.isArray(data)) throw new RetryCheckUnreadable("push retry: conversation membership unreadable");
  if (data.length === 0) return LEFT_CONVERSATION;
  const archived = (data as Array<{ archived_at?: unknown }>).some((row) => row?.archived_at != null);
  return archived && notice.event_type === THREAD_HELP_REQUEST_EVENT ? "recipient has archived the conversation" : null;
}

/**
 * A Safe Return alert names where the traveller was. A first dispatch leaves
 * the place out for a recipient the traveller has blocked, or who blocked the
 * traveller. A retry sends text that was written before; this returns the text
 * a first dispatch would write now, or null to keep what was queued. The alert
 * still goes out either way, as it does on a first dispatch.
 */
export async function safeReturnTextNow(db: SupabaseClient, notice: RetryNotice): Promise<{ title: string; body: string } | null> {
  if (notice.source_type !== SAFE_RETURN_SOURCE || notice.event_type !== SAFE_RETURN_PLACE_EVENT || !notice.source_id) return null;
  const { safeReturnAlertWithoutPlace } = await import("../services/safeReturn/SafeReturnNotificationService.js");
  return safeReturnAlertWithoutPlace(db, notice.source_id, notice.user_id);
}

/**
 * Owner decision I (2026-12-18), ON: a safety alert can stop being true while its retry
 * waits, and then the retry is ended instead of sent. This is the one place that decides it.
 *
 *  - Safe Return: the traveller has checked in (`safe`) or the session was cancelled. An alert
 *    of a session that is `missed`, `active` or `pending`, or cannot be read, is sent.
 *  - A help request in a conversation: an ALL CLEAR was posted in that conversation AFTER the
 *    help request's own message. Cannot be read: the help request is sent.
 *  - An ALL CLEAR in a conversation: a help request was posted AFTER the ALL CLEAR's own
 *    message. Delivered then, it would be the last thing on the phone and read as clearing the
 *    newer request (the product's own re-drive refuses it for that reason, safetyNotifications.ts
 *    `superseded`). Cannot be read: the ALL CLEAR waits (`RetryCheckUnreadable`), it is not
 *    sent blind; its lifetime ends the wait.
 *
 * The order is the order of the MESSAGES (`messages.created_at`), found through the notice's
 * `metadata.causal_event_id` (`MESSAGE:<id>`), not of the notices: a notice can be stored
 * seconds after a newer one when its own reads had to be repeated. The ALL CLEAR is read from
 * the conversation, so it also ends a help request for the person who posted the ALL CLEAR and
 * therefore holds no ALL CLEAR notice.
 */
export const END_SAFETY_RETRY_WHEN_NO_LONGER_TRUE = true; // owner decision I, 2026-12-18
let endWhenNoLongerTrue: boolean = END_SAFETY_RETRY_WHEN_NO_LONGER_TRUE;
/** @internal Only call from tests. Pass null to restore the setting. */
export function _setTestEndWhenNoLongerTrue(on: boolean | null): void { endWhenNoLongerTrue = on ?? END_SAFETY_RETRY_WHEN_NO_LONGER_TRUE; }

export const THREAD_ALL_CLEAR_EVENT = "telegraph.safety_all_clear";
export const CHECKED_IN_SINCE = "the traveller has checked in since";
export const ALL_CLEAR_SINCE = "ALL CLEAR was posted since";
export const HELP_REQUEST_SINCE = "a newer help request was posted in the conversation since this ALL CLEAR";
/** How many newer safety rows of a conversation are read. More than a conversation posts inside a retry's lifetime. */
const NEWER_SIGNALS_LIMIT = 50;

/** The id of the message a conversation safety notice was made for, or null. */
function messageOf(notice: RetryNotice): string | null {
  const causal = (notice.metadata as { causal_event_id?: unknown } | null | undefined)?.causal_event_id;
  return typeof causal === "string" && causal.startsWith("MESSAGE:") && causal.length > 8 ? causal.slice(8).split("@")[0]! : null;
}

/**
 * The reason to end the retry, or null to send. Throws `RetryCheckUnreadable` only for an
 * ALL CLEAR whose order against newer help requests cannot be read; everything else that is
 * unreadable means send.
 */
export async function alertNoLongerTrue(db: SupabaseClient, notice: RetryNotice): Promise<string | null> {
  if (!endWhenNoLongerTrue || !notice.source_id) return null;
  if (notice.source_type === SAFE_RETURN_SOURCE) {
    try {
      const { data, error } = await db.from("safe_return_sessions").select("status").eq("id", notice.source_id).maybeSingle();
      if (error) return null;
      return ["safe", "cancelled"].includes(String((data as { status?: unknown } | null)?.status)) ? CHECKED_IN_SINCE : null;
    } catch { return null; }
  }
  if (notice.event_type === BUDDY_ALERT_EVENT) {
    // Review of 2026-12-19 (low): one administrator takes the alert while another's push waits for
    // a retry. Ended only on a status that was read and is not `open`; anything unreadable sends.
    try {
      const { data, error } = await db.from("rent_buddy_safety_events").select("event_status").eq("id", notice.source_id).maybeSingle();
      const status = (data as { event_status?: unknown } | null)?.event_status;
      return !error && typeof status === "string" && status !== "open" ? BUDDY_ALERT_NOT_OPEN : null;
    } catch { return null; }
  }
  if (notice.source_type !== THREAD_SAFETY_SOURCE) return null;
  const allClear = notice.event_type === THREAD_ALL_CLEAR_EVENT;
  if (!allClear && notice.event_type !== THREAD_HELP_REQUEST_EVENT) return null;
  const unreadable = (what: string): null => {
    if (allClear) throw new RetryCheckUnreadable(`push retry: ${what}; an ALL CLEAR is not sent without knowing that no newer help request stands`);
    return null;
  };
  const messageId = messageOf(notice);
  if (!messageId) return unreadable("the notice does not name its message");
  let newer: unknown;
  try {
    const own = await db.from("messages").select("id, created_at").eq("id", messageId).maybeSingle();
    const postedAt = (own.data as { created_at?: unknown } | null)?.created_at;
    if (own.error || typeof postedAt !== "string") return unreadable("the notice's message could not be read");
    const later = await db.from("messages").select("id, sender_id, created_at, deleted_at, msg_type, subtype, body")
      .eq("thread_id", notice.source_id).in("msg_type", ["safety", "coordination"]).is("deleted_at", null)
      .gt("created_at", postedAt).order("created_at", { ascending: false }).limit(NEWER_SIGNALS_LIMIT);
    if (later.error || !Array.isArray(later.data)) return unreadable("the conversation's newer safety messages could not be read");
    newer = later.data;
  } catch (err) {
    if (err instanceof RetryCheckUnreadable) throw err;
    return unreadable("the conversation could not be read");
  }
  const { readSafetySignals } = await import("../services/telegraph/safetyMode.js");
  const signals = readSafetySignals((newer as Array<{ id: string }>).filter((row) => row.id !== messageId) as never);
  if (allClear) return signals.some((s) => s.raises !== null) ? HELP_REQUEST_SINCE : null;
  return signals.some((s) => s.kind === "all_clear") ? ALL_CLEAR_SINCE : null;
}

/** The `sourceType`s of a conversation notice whose `sourceId` is the conversation (messageNotifications.ts; a test pins that they agree). */
export const THREAD_MESSAGE_SOURCES: readonly string[] = ["thread", "thread_safety", "thread_location"];
export const LEFT_CONVERSATION = "recipient has left the conversation";
export const MUTED_CONVERSATION = "recipient has muted the conversation since";

/**
 * An ordinary conversation notice (a message, a shared location) goes to active members
 * whose own choice for that conversation lets it through. The producer reads both when the
 * message is posted; this asks the same reader and the same rule again for one recipient, so
 * somebody who left or muted the conversation since is not pushed by a retry. Null to send.
 * Unreadable throws, except for a notice filed under SAFETY, which the producer also sends
 * without the choice.
 */
export async function conversationNoLongerWantsIt(db: SupabaseClient, notice: RetryNotice, nowMs: number): Promise<string | null> {
  if (!notice.source_id || !THREAD_MESSAGE_SOURCES.includes(String(notice.source_type))) return null;
  const { readThreadNotificationStates } = await import("../services/telegraph/threadNotificationState.js");
  const { decideThreadNotification } = await import("../domain/telegraph/policies/threadNotificationPolicy.js");
  const filed = (notice.metadata as { cause?: unknown } | null | undefined)?.cause;
  const cause = (typeof filed === "string" ? filed : "MESSAGE") as Parameters<typeof decideThreadNotification>[0]["cause"];
  const states = await readThreadNotificationStates(db, notice.source_id, [notice.user_id]);
  if (!states.ok) {
    if (cause === "SAFETY") return null;
    throw new RetryCheckUnreadable("push retry: the recipient's choice for the conversation could not be read");
  }
  const state = states.states.get(notice.user_id) ?? await absentPartnersChoice(db, notice);
  if (!state) return LEFT_CONVERSATION;
  return decideThreadNotification({ cause, state, nowMs }).deliver ? null : MUTED_CONVERSATION;
}

/** The notice went to the other person of a booking who was out of the chat: is it still theirs, and what did they choose for the chat? Null when it is not. */
async function absentPartnersChoice(db: SupabaseClient, notice: RetryNotice) {
  const { ABSENT_PARTNER, absentBookingPartner } = await import("../services/telegraph/absentBookingPartner.js");
  if (notice.metadata?.[ABSENT_PARTNER] !== true || !notice.source_id || !notice.actor_id) return null;
  const { readThreadNotificationStates } = await import("../services/telegraph/threadNotificationState.js");
  const absent = await absentBookingPartner(db, notice.source_id, notice.actor_id);
  if (absent === null || absent !== "unreadable" && absent.userId !== notice.user_id) return null;
  const choice = absent === "unreadable" ? null : await readThreadNotificationStates(db, notice.source_id, [notice.user_id], "departed");
  if (!choice?.ok) throw new RetryCheckUnreadable("push retry: the booking of the chat, or the recipient's choice for the chat, could not be read");
  return choice.states.get(notice.user_id) ?? null;
}

export const GATE_QUIET_NOW = "the recipient has turned this push off, or it is their quiet time, at the time of the retry";
export const GATE_SENDER_BLOCKED = "recipient may no longer receive this notice";
/** The Buddy safety alert to administrators (services/notifications/buddySafetyAlertNotifier.ts); its notice's source id is the safety event's id. */
const BUDDY_ALERT_EVENT = "rent_buddy.safety_alert_open";
export const BUDDY_ALERT_NOT_OPEN = "the Buddy safety alert is no longer open";
export const GATE_REFUSES_NOW = "the safety gate of the first dispatch refuses this push at the time of the retry";

/**
 * Owner decision E: the checks of the first dispatch's gate (CompassNotificationEngine), asked
 * again before a retry: blocked sender, suspended sender and the safety filter, a category
 * blocked for everyone, quiet hours, muted categories. It is the same function with the same
 * exemptions (levels 1 and 2 are always sent), run read-only: no decision record is written and
 * the Attention Engine is not asked again (its budget counts deliveries, and this is one
 * notice's second try, not a new one). Null to send; a reason to end the retry as a decision
 * about the recipient. A state the gate could not read throws: nothing is sent blind.
 * Only for a push the router sent, because only that went through the gate the first time.
 */
export async function gateRefusesNow(
  db: SupabaseClient, userId: string, notice: RetryNotice, sent: { title?: unknown; body?: unknown; data?: unknown },
): Promise<string | null> {
  if (/\.saved_event_starting$/.test(notice.event_type ?? "")) { // a reminder names its event: is that still open to them?
    const id = /^event_start:([0-9a-f-]{36})$/i.exec(notice.source_id ?? "")?.[1]?.toLowerCase();
    const open = id ? await (await import("../compass/CompassEventAccess.js")).remindedEventsOpen(db, userId, [id]) : new Set<string>();
    if (!open) throw new RetryCheckUnreadable("push retry: whether the event of a reminder is still open could not be read");
    if (!id || !open.has(id)) return GATE_SENDER_BLOCKED;
  }
  const circle = notice.event_type?.startsWith("circle.") ? notice.metadata : null; // a notice of a circle names its trip or event: is this person still in that circle? (the call for help to a host names none)
  if (circle && (circle.context_type === "trip" || circle.context_type === "event") && typeof circle.context_id === "string") {
    const { whoIsStillInCircle } = await import("./circleAccessGuard.js");
    const still = await whoIsStillInCircle(db, circle.context_type, circle.context_id, [userId]).catch(() => null);
    if (!still) throw new RetryCheckUnreadable("push retry: whether the recipient is still in the circle could not be read");
    if (!still.has(userId)) return GATE_SENDER_BLOCKED;
  }
  const { evaluateNotification } = await import("../compass/CompassNotificationEngine.js");
  const { mapToCompassNotificationType } = await import("../services/notifications/NotificationRouter.js");
  const decision = await evaluateNotification(db, userId, {
    type: mapToCompassNotificationType({ category: notice.category ?? null, eventType: notice.event_type ?? "" } as never),
    title: String(sent.title ?? ""), body: String(sent.body ?? ""),
    category: notice.category ?? undefined,
    data: (sent.data && typeof sent.data === "object" ? sent.data : {}) as Record<string, unknown>,
  }, { readOnly: true });
  if (decision.outcome === "sent") return null;
  const why = String(decision.suppressionReason ?? "");
  if (why.includes("_unknown:") || decision.stateUnknown) throw new RetryCheckUnreadable(`push retry: the gate could not read its state (${why.split(":")[0]})`);
  if (decision.outcome === "suppressed_blocked_sender") return GATE_SENDER_BLOCKED;
  if (decision.outcome === "suppressed_safety_filter") return GATE_REFUSES_NOW;
  return GATE_QUIET_NOW;
}

export const EVENT_NO_LONGER_STANDS = "the event behind this push no longer stands";
/** `data.type` of the pushes routes/events.ts and lib/eventModerationClaim.ts send directly, with what the event must still be. */
const EVENT_PUSH_NEEDS: Readonly<Record<string, "cancelled" | "not_cancelled">> = {
  event_cancelled: "cancelled", event_updated: "not_cancelled", review_prompt: "not_cancelled", event_waitlist_offer: "not_cancelled",
}; /** Those that go to the people of an event: before a retry, is this person still one whom the event may tell? */
const TO_THE_EVENTS_PEOPLE: ReadonlySet<unknown> = new Set(["event_cancelled", "event_updated", "event_update", "event_postponed", "event_review_prompt", "review_prompt", "event_waitlist_offer", "event_invite", "event_request_decision"]);
/**
 * A push about an event that was sent without a notice (routes/events.ts) names the event in
 * its data. Before a retry the event is read again: "updated", "how was it" and "a spot opened"
 * are ended when the event is gone or cancelled, "cancelled" when the event is not cancelled
 * any more. Null to send, also for every other push. Unreadable throws.
 */
export const WAITLIST_OFFER_BODY = tr(SOURCE_LOCALE, "eventNotices.spotOpenedBody"); /** What a queued offer says when it is sent: its own words, unless it is an older row whose words no longer hold. */ export const waitlistOfferBody = (queued: unknown): string => SERVER_LOCALES.map((locale) => tr(locale, "eventNotices.spotOpenedBody")).find((body) => body === queued) ?? WAITLIST_OFFER_BODY;
const OFFER_EVENT_STATES: ReadonlySet<string> = new Set(["open", "full", "waitlist"]);
/** Whether an offer for this event can still be accepted: it takes people (open, full, waitlist) and has not started (D33-8, D33-9). */
export function offerEventStands(event: { state?: unknown; starts_at?: unknown } | null | undefined, nowMs: number): boolean {
  if (!event || typeof event.state !== "string" || !OFFER_EVENT_STATES.has(event.state)) return false;
  return event.starts_at == null || (typeof event.starts_at === "string" && Date.parse(event.starts_at) > nowMs);
}
export const OFFER_NO_LONGER_STANDS = "the waitlist offer behind this push no longer stands";
export async function eventNoLongerStands(db: SupabaseClient, sent: { type?: unknown; eventId?: unknown; entityType?: unknown; entityId?: unknown } | undefined, userId?: string, nowMs: number = Date.now()): Promise<string | null> {
  const data = sent?.type === "review_prompt" && !sent.eventId && sent.entityType === "event" ? { type: sent.type, eventId: sent.entityId } : sent; // that push names its event as an entity
  const needs = typeof data?.type === "string" && Object.hasOwn(EVENT_PUSH_NEEDS, data.type) ? EVENT_PUSH_NEEDS[data.type] : undefined;
  const toItsPeople = TO_THE_EVENTS_PEOPLE.has(data?.type);
  if (!needs && !toItsPeople || typeof data?.eventId !== "string" || !data.eventId) return null;
  const { data: row, error } = await db.from("events").select("state, starts_at").eq("id", data.eventId).maybeSingle();
  if (error) throw new RetryCheckUnreadable("push retry: the event could not be read");
  const state = (row as { state?: unknown } | null)?.state;
  if (!row) return EVENT_NO_LONGER_STANDS;
  if (needs && (state === "cancelled") !== (needs === "cancelled")) return EVENT_NO_LONGER_STANDS;
  if (toItsPeople && userId) {
    let mayHear: Set<string>;
    try { mayHear = await whoMayHearOfEvent(db, data.eventId, [userId]); } catch { throw new RetryCheckUnreadable("push retry: whether the event may still tell this person could not be read"); }
    if (!mayHear.has(userId)) return GATE_SENDER_BLOCKED;
  }
  // An offer can only be accepted while the event takes people (D33-8): postponed, finished or anything else ends it.
  if (data.type === "event_waitlist_offer" && !offerEventStands(row as { state?: unknown; starts_at?: unknown }, nowMs)) return EVENT_NO_LONGER_STANDS;
  // For a waitlist offer (47-item check, D33-3), the recipient's own offer is read too. Accepted,
  // left, withdrawn or run out ends the retry; an unreadable row keeps it queued.
  if (data.type === "event_waitlist_offer" && userId) {
    const offer = await db.from("event_waitlist").select("offer_expires_at").eq("event_id", data.eventId).eq("user_id", userId).maybeSingle();
    if (offer.error) throw new RetryCheckUnreadable("push retry: the waitlist offer could not be read");
    const until = (offer.data as { offer_expires_at?: unknown } | null)?.offer_expires_at;
    if (typeof until !== "string" || !(Date.parse(until) > nowMs)) return OFFER_NO_LONGER_STANDS;
  }
  return null;
}

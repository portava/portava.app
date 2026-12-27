/**
 * LayoverOpportunityNotifier — Layover §25's "proactive OpportunityEvents"
 * reaching Compass (census-layover L98 / L268; census-compass CL-04).
 *
 * `LayoverEventReplanner.opportunityEventFor` has produced an OpportunityEvent
 * for every material change since §11.1 step 7, and `shouldNotify` has decided
 * whether it deserves the traveller's attention — and NOTHING consumed either:
 * the replan route recorded the DecisionRecord and returned. This is the
 * consumer. A notify-worthy opportunity becomes ONE notification row through
 * NotificationService (category `compass`, so it is a WORLD CHANGE to
 * CompassNotificationEngine) and is routed through NotificationRouter, where
 * the Attention Engine (Sensing §15) decides NOTIFY / WALL / SILENT / IGNORE.
 * The producer declares what it knows: the change is about the traveller's
 * own layover (`trip_stop`), its urgency is the replanner's priority, and the
 * subject is the session, so a second material change to the same session
 * within a window is not a second interruption.
 *
 * It sends nothing itself and never throws: delivery is best-effort, the
 * DecisionRecord is the durable fact.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { NotificationService } from "../notifications/NotificationService.js";
import { NotificationRouter } from "../notifications/NotificationRouter.js";
import type { ReplanPublication } from "./LayoverReplanService.js"; import { returnEscalationRung, returnRequiredAction, returnActionIsEssential, returnWarningEventType, returnWarningSourceId, RETURN_ESCALATION_LADDER, type ReturnActionChange, type ReturnRequiredAction } from "./LayoverReturnEscalation.js"; import type { NotificationPriority } from "../notifications/NotificationTemplateService.js";

const logger = rootLogger.child({ service: "LayoverOpportunityNotifier" });

export const LAYOVER_OPPORTUNITY_EVENT_TYPE = "compass.layover.opportunity";

/** The replanner's priority, as the Attention Engine's urgency (0..1). */
export const URGENCY_OF_PRIORITY: Readonly<Record<string, number>> = Object.freeze({ important: 0.9, normal: 0.6 });

export type LayoverOpportunityOutcome =
  | { emitted: true; notificationId: string; /** OD-1012-LAY-1: set when what went out is a return WARNING, not an opportunity. */ returnWarning?: ReturnRequiredAction }
  | { emitted: false; reason: "no_opportunity" | "not_notify_worthy" | "create_failed" | "duplicate_or_refused" | /** the row could not be written — not "already sent" */ "insert_failed" };

export function layoverOpportunityPayload(sessionId: string, publication: ReplanPublication): {
  title: string; body: string; priority: "important" | "normal"; attention: Record<string, unknown>;
} | null {
  if (!publication.opportunity || !publication.notify.notify) return null;
  // The replanner says `high`; the notification vocabulary's word for it is `important`.
  const priority = publication.notify.priority === "high" ? "important" : "normal";
  const why = publication.opportunity.why.slice(0, 3).join("; ");
  return {
    title: priority === "important" ? "Your layover options changed" : "Your layover window moved",
    body: why.length > 0 ? why : publication.notify.reason,
    priority,
    attention: {
      relevance: "trip_stop",
      urgency: URGENCY_OF_PRIORITY[priority],
      subjectId: `layover:${sessionId}`,
    },
  };
}

export async function notifyLayoverOpportunity(
  db: SupabaseClient,
  userId: string,
  sessionId: string,
  publication: ReplanPublication,
): Promise<LayoverOpportunityOutcome> {
  const warning = layoverReturnWarningPayload(sessionId, publication) ?? await unsentEssentialWarning(db, userId, sessionId, publication); const back = warning !== null && await backAtTheAirport(db, sessionId, Date.now()); if (warning && (!back || warning.action === "get_help")) return emitReturnWarning(db, userId, sessionId, publication, back ? { ...warning, body: AT_RISK_AT_THE_AIRPORT } : warning); /* back by the traveler's own report: nobody has to head back, so the change itself is told below. OD-1012-LAY-1: the actionable warning REPLACES the opportunity notice for this event — one interruption, the one that says what to do */ if (!publication.opportunity) return { emitted: false, reason: "no_opportunity" };
  const payload = layoverOpportunityPayload(sessionId, publication);
  if (!payload) return { emitted: false, reason: "not_notify_worthy" };
  try {
    const row = await new NotificationService(db).create({
      userId,
      eventType: LAYOVER_OPPORTUNITY_EVENT_TYPE,
      title: payload.title,
      body: payload.body,
      category: "compass",
      priority: payload.priority,
      actionUrl: `/airport/sessions/${sessionId}`,
      sourceType: "layover_replan",
      sourceId: publication.event.dedupKey,
      metadata: {
        attention: payload.attention,
        opportunity: publication.opportunity,
        notifyReason: publication.notify.reason,
        eventType: publication.event.eventType,
      },
    });
    if (!row) return { emitted: false, reason: "create_failed" };
    void new NotificationRouter(db).route(row).catch((err) => {
      logger.warn({ err, sessionId }, "layover opportunity: routing failed (the row exists)");
    });
    return { emitted: true, notificationId: row.id };
  } catch (err) {
    logger.warn({ err, sessionId }, "layover opportunity: notification create threw");
    return { emitted: false, reason: "create_failed" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// OD-1012-LAY-1 / LAY-4 — the actionable return WARNING
// ─────────────────────────────────────────────────────────────────────────────

/** What the traveller reads, per required action. No time and no place: those come from the certified screen. */
const RETURN_WARNING_TITLE: Readonly<Record<ReturnRequiredAction, string>> = Object.freeze({
  explore: "You have more time on your layover",
  start_heading_back: "Start heading back to the airport",
  leave_now: "Head back to the airport now",
  get_help: "Your connection is at risk",
});

export interface LayoverReturnWarningPayload {
  eventType: string;
  action: ReturnRequiredAction;
  from: ReturnRequiredAction;
  title: string;
  body: string;
  /** The ladder's priority for the new rung: `important` to start back, `urgent` to leave now / get help. */
  priority: NotificationPriority;
  /** `urgent` rung: an unreadable ledger does not suppress it — it is ATTEMPTED, within a bound (essentialAttemptBudget.ts); an exact duplicate on record does. */
  essential: boolean;
  sourceType: "layover_return";
  /** Session + action: the identity two duplicates share, whatever the deadline did. */
  sourceId: string;
}

/**
 * The return warning a replan owes the traveller, or null.
 *
 * Only when step 8 says the REQUIRED ACTION escalated to one that asks the
 * traveller to move (`returnAction.escalated && actionable`). An eased action
 * and every other notify reason keep the opportunity path above: they are
 * worth knowing, and none of them is "go now".
 */
export function layoverReturnWarningPayload(sessionId: string, publication: ReplanPublication): LayoverReturnWarningPayload | null {
  const notify = publication.notify as ReplanPublication["notify"] & { returnAction?: ReturnActionChange };
  if (!notify.notify || !notify.returnAction) return null;
  const change = notify.returnAction;
  if (!change.escalated || !change.actionable) return null;
  const rung = RETURN_ESCALATION_LADDER.find((r) => r.requiredAction === change.to) ?? returnEscalationRung("CONNECTION_AT_RISK");
  return {
    eventType: returnWarningEventType(change.to),
    action: change.to,
    from: change.from,
    title: RETURN_WARNING_TITLE[change.to],
    body: rung.label,
    priority: rung.priority,
    essential: rung.priority === "urgent",
    sourceType: "layover_return",
    sourceId: returnWarningSourceId(sessionId, change.to),
  };
}

/**
 * Persist the warning (the in-app Activity Center entry exists from here on,
 * whatever the push does) and hand it to the router.
 *
 * NEVER "DELIVERED". `emitted` means the row exists and routing started; the
 * router records the push as `sent` to Expo at best, and nothing here or there
 * reads that as the traveller having seen it. The phone's own local alerts at
 * the certified RETURN_SOON / RETURN_NOW instants (travel-buddy-standalone
 * layoverReturnAlerts.ts) are not cancelled by this warning. Only the server's
 * TIMED reminder of the same instant (LayoverReturnReminders.ts) takes one back.
 */
async function emitReturnWarning(
  db: SupabaseClient,
  userId: string,
  sessionId: string,
  publication: ReplanPublication,
  w: LayoverReturnWarningPayload,
): Promise<LayoverOpportunityOutcome> {
  try { const dedupNotBefore = await returnWarningSupersededSince(db, userId, sessionId, w.sourceId); // V-L99 D1: an older same-action row is a duplicate only if nothing about this session was said after it
    const leftOut = await phonesLeftOutByTimedReminder(db, userId, sessionId, w.sourceId, dedupNotBefore); if (leftOut === "none") return { emitted: false, reason: "duplicate_or_refused" }; /* roadmap 342: the server's timed reminder has already told every phone this */ const { row, refusal } = await new NotificationService(db).createDetailed({
      userId,
      eventType: w.eventType,
      title: w.title,
      body: w.body,
      category: "airport",
      priority: w.priority,
      actionUrl: `/airport/sessions/${sessionId}`,
      sourceType: w.sourceType,
      sourceId: w.sourceId,
      essential: w.essential, dedupNotBefore: dedupNotBefore ?? undefined,
      metadata: {
        returnWarning: { action: w.action, from: w.from, essential: w.essential },
        notifyReason: publication.notify.reason,
        eventType: publication.event.eventType,
        causedByDedupKey: publication.event.dedupKey, ...(leftOut === "some" ? { layoverReminder: { onlyPhonesWithout: true } } : {}),
      },
    });
    // No row: deduplicated (this session already has this action's warning, and nothing newer superseded it), refused
    // by the privacy guard, or the INSERT failed — which is not "already sent", so it is named on its own.
    if (!row) return { emitted: false, reason: refusal === "insert_failed" ? "insert_failed" : "duplicate_or_refused" };
    void new NotificationRouter(db).route(row).catch((err) => {
      logger.warn({ err, sessionId }, "layover return warning: routing failed (the row exists)");
    });
    return { emitted: true, notificationId: row.id, returnWarning: w.action };
  } catch (err) {
    logger.warn({ err, sessionId }, "layover return warning: notification create threw");
    return { emitted: false, reason: "create_failed" };
  }
}

/**
 * OD-1012-LAY-1 (second sentence) / LAY-4a — "Do not suppress an essential
 * return warning merely because its scheduled time is unchanged."
 *
 * A replan whose required action did NOT change (so step 8 raises no warning:
 * a time-only move is not a reason to interrupt) still owes the traveller the
 * essential warning when the server holds no record of ever having issued it
 * — e.g. the earlier attempt failed to persist, or the session reached
 * `leave_now` / `get_help` without a replan that saw the change.
 *
 * "Not received" can only mean what the server can know: NO in-app warning
 * row exists for this session + action (any age). Nothing here reads a push
 * outcome as receipt. When that row exists, nothing is re-sent. When the
 * ledger cannot be read, the warning is ATTEMPTED and the attempts are bounded
 * (NotificationDeduplicationService rule 4 + essentialAttemptBudget.ts).
 *
 * Only for an essential (`urgent`) action; `start_heading_back` is never re-raised here.
 */
async function unsentEssentialWarning(
  db: SupabaseClient,
  userId: string,
  sessionId: string,
  publication: ReplanPublication,
): Promise<LayoverReturnWarningPayload | null> {
  const before = publication.diff?.returnStateBefore;
  const after = publication.diff?.returnStateAfter;
  if (before === undefined || after === undefined) return null;
  const action = returnRequiredAction(after);
  if (returnRequiredAction(before) !== action || !returnActionIsEssential(action)) return null;
  const sourceId = returnWarningSourceId(sessionId, action);
  const prior = await priorReturnWarning(db, userId, sourceId);
  if (prior === "found") return null;
  const rung = RETURN_ESCALATION_LADDER.find((r) => r.requiredAction === action) ?? returnEscalationRung("CONNECTION_AT_RISK");
  return {
    eventType: returnWarningEventType(action),
    action,
    from: action,
    title: RETURN_WARNING_TITLE[action],
    body: rung.label,
    priority: rung.priority,
    essential: true,
    sourceType: "layover_return",
    sourceId,
  };
}

/** Has this session's warning for this action EVER been written? `unreadable` is not "no". */
async function priorReturnWarning(db: SupabaseClient, userId: string, sourceId: string): Promise<"found" | "none" | "unreadable"> {
  try {
    const { data, error } = await db
      .from("notifications")
      .select("id")
      .eq("user_id", userId)
      .eq("source_type", "layover_return")
      .eq("source_id", sourceId)
      .limit(1);
    if (error) {
      logger.warn({ err: error, sourceId }, "layover return warning: ledger unreadable — the essential warning is attempted (bounded)");
      return "unreadable";
    }
    return Array.isArray(data) && data.length > 0 ? "found" : "none";
  } catch (err) {
    logger.warn({ err, sourceId }, "layover return warning: ledger read threw — the essential warning is attempted (bounded)");
    return "unreadable";
  }
}

/**
 * OD-1012-LAY-1 — verifier V-L99 D1 (2026-10-14): when is an earlier warning of
 * the SAME action a duplicate of this one?
 *
 * The identity is `<session>:<action>` with rule 4's window, which is right for
 * a replan that repeats itself. It was wrong for this sequence, measured on
 * 9e60178be: T0 "leave now" (written), T0+5 the action eased and the traveller
 * was told "your layover window moved" (a `compass` opportunity row), T0+10 the
 * action escalated to "leave now" again — and rule 4 found the T0 row inside its
 * 30 minutes and suppressed the new warning. The traveller's last instruction
 * was "you have more time"; LAY-1 calls the new one an action change.
 *
 * The answer: the newest notice ABOUT THIS SESSION (both writers set the same
 * action_url) that is not this warning's own identity — another action's
 * warning, or an opportunity notice, the eased one included. Rule 4 then counts
 * only same-identity rows written after it (`notBefore`), so a same-action row
 * with nothing said after it is still a duplicate. A read that fails answers
 * `unknown`: rule 4 then treats a found row as it treats an unreadable ledger —
 * an essential warning is attempted within its bound (essentialAttemptBudget.ts),
 * anything else stays a duplicate.
 */
const RETURN_NOTICE_SOURCE_TYPES: readonly string[] = Object.freeze(["layover_return", "layover_replan"]);
const RETURN_NOTICE_SELECT = "source_type, source_id, created_at";
/** Rows read, newest first. Same-identity rows inside rule 4's window are deduplicated, so the first other notice is within reach. */
const RETURN_NOTICE_SCAN_LIMIT = 10;

export async function returnWarningSupersededSince(
  db: SupabaseClient,
  userId: string,
  sessionId: string,
  sourceId: string,
): Promise<string | null | "unknown"> {
  try {
    const { data, error } = await db
      .from("notifications")
      .select(RETURN_NOTICE_SELECT)
      .eq("user_id", userId)
      .eq("action_url", `/airport/sessions/${sessionId}`)
      .in("source_type", [...RETURN_NOTICE_SOURCE_TYPES])
      .order("created_at", { ascending: false })
      .limit(RETURN_NOTICE_SCAN_LIMIT);
    if (error || !Array.isArray(data)) {
      logger.warn({ err: error, sourceId }, "layover return warning: whether a newer notice superseded the last one is unknown");
      return "unknown";
    }
    const other = (data as Array<{ source_type?: unknown; source_id?: unknown; created_at?: unknown }>).find(
      (r) => !(r.source_type === "layover_return" && r.source_id === sourceId) && typeof r.created_at === "string",
    );
    return typeof other?.created_at === "string" ? other.created_at : null;
  } catch (err) {
    logger.warn({ err, sourceId }, "layover return warning: superseding-notice read threw — unknown");
    return "unknown";
  }
}

/**
 * The server's timed reminder (LayoverReturnReminders.ts) says the same words
 * and goes only to phones whose app knows it. Has it already told the phones
 * this warning is for?
 *   all    no timed reminder of this action stands: every phone is warned, as before
 *   some   it was sent, and there are phones it left out: only those are warned
 *   none   it was sent, and it left out no phone
 * "Stands": its push was handed over, nothing else was said about this layover
 * since, and it was for the return time that holds now. A flight can move without
 * a notice, and a reminder for another return time says nothing about this one.
 * Whatever cannot be read answers `all`: a phone may then be told twice, and none
 * is left without the warning.
 */
async function phonesLeftOutByTimedReminder(
  db: SupabaseClient, userId: string, sessionId: string, sourceId: string, supersededSince: string | null | "unknown",
): Promise<"all" | "some" | "none"> {
  try {
    if (supersededSince === "unknown") return "all";
    const timed = await db.from("notifications").select("id, source_type, created_at, metadata")
      .eq("user_id", userId).eq("source_type", TIMED_REMINDER_SOURCE_TYPE).eq("source_id", sourceId)
      .order("created_at", { ascending: false }).limit(1);
    const last = timed.error ? null : (timed.data as Array<{ id: string; source_type?: string; created_at: string; metadata?: { layoverReminder?: { deadline?: unknown } } | null }> | null)?.[0];
    if (!last || last.source_type !== TIMED_REMINDER_SOURCE_TYPE) return "all";
    if (supersededSince !== null && Date.parse(last.created_at) <= Date.parse(supersededSince)) return "all";
    const now = await certifiedReturn(db, sessionId, userId, Date.now());
    const apart = now.state === "live" ? Math.abs(now.deadlineMs - Date.parse(String(last.metadata?.layoverReminder?.deadline))) : NaN;
    if (!(apart < REMINDER_MATERIAL_DRIFT_MIN * 60_000)) return "all";
    const pushed = await db.from("notification_delivery_attempts").select("status")
      .eq("notification_id", last.id).eq("channel", "push").in("status", ["sent", "delivered", "accepted_unconfirmed"]).limit(1);
    if (pushed.error || !pushed.data?.length) return "all";
    const phones = await db.from("notification_devices").select("layover_return_reminders_capable").eq("user_id", userId);
    if (phones.error || !Array.isArray(phones.data)) return "all";
    return phones.data.every((p: { layover_return_reminders_capable?: unknown }) => p.layover_return_reminders_capable === true) ? "none" : "some";
  } catch (err) {
    logger.warn({ err, sourceId }, "layover return warning: whether a timed reminder already said this is unknown; every phone is warned");
    return "all";
  }
}
import { REMINDER_MATERIAL_DRIFT_MIN, TIMED_REMINDER_SOURCE_TYPE } from "./LayoverReturnEscalation.js"; import { backAtTheAirport, certifiedReturn } from "./LayoverReturnReminders.js";
/** The ladder's words for a connection at risk, without the way to the airport: for a traveler who is there. */
const AT_RISK_AT_THE_AIRPORT = "Your connection is at risk — find help at the airport.";

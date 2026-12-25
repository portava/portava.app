/**
 * How an administrator clears an event that an approved appeal still owes (rulings of the owner, 2026-12-25). Whether it
 * is owed is the judgement of eventRestoration.ts, and stays there.
 *
 *   RESTORE  A moderator's recorded decision from before the appeal is taken back, by the same deciders as an approval
 *            and as `restore` on PATCH /api/admin/events/:eventId/moderate. It leaves the `admin_restore` row that
 *            takes the event off the list.
 *   CLOSE    Where nothing can be restored, an administrator writes down what they found. That is a row in the
 *            moderation log with their account and the time, and the row takes the event off the list. The event is not
 *            touched: one that its organizer cancelled stays cancelled.
 *
 * A moderator's decision from after the appeal stands. The appeal was not about it, so there is no restore beside it.
 * While a restore is possible the entry cannot be closed: the person would be told that nothing more can be restored.
 *
 * The person is told what came of it (routes/appeals.ts). What the administrator found stays with the staff: it can
 * name somebody who reported the event.
 */
import {
  applyEventModeration, planEventRestore, stateKeptRecordOf,
  type EventModerationOutcome, type EventRestorePlan, type ModeratedEventRow,
} from "../../lib/eventModerationClaim.js";
import { classifyEventRestoration, readEventRecords, type EventRecord, type EventRestorationVerdict } from "./eventRestoration.js";
import type { Appeal, RestorationOwed } from "./resolveAppeal.js";

/** `moderation_actions.action_type`: an administrator looked at an owed event and found nothing to restore. */
export const OWED_EVENT_CLOSED = "appeal_restoration_closed";

/** The decisions of a moderator that hold an event until a restore. */
const DECISIONS: readonly unknown[] = ["admin_hide", "admin_cancel", "admin_remove"];

/** `created_at`: when the appeal was made. `updated_at`: when it was approved, which is its last change. */
export type EventAppeal = Pick<Appeal, "id" | "appellant_id" | "target_id"> & { created_at: string; updated_at: string };
/** A moderator's decision about the event from after the appeal was made. */
export interface LaterDecision { action: string; at: string }
/** Where an administrator closes the entry. `because`: why nothing can be restored, for the staff. */
export interface WayToClose { method: "POST"; path: string; because?: string }
export type EventRestore = Extract<EventRestorePlan, { possible: true }>;

/** How an appeal about an event stands. While it is owed, exactly one of `restore` and `close` is there. */
export interface OwedEvent {
  /** `closed`: an administrator recorded that nothing can be restored. */
  verdict: RestorationOwed | Extract<EventRestorationVerdict, { owed: false }> | { owed: false; by: "closed" };
  event: ModeratedEventRow | null;
  restore: EventRestore | null;
  close: WayToClose | null;
  laterDecision: LaterDecision | null;
}

export function wayToClose(appealId: string, because?: string): WayToClose {
  return { method: "POST", path: `/api/appeals/${appealId}/restoration/close`, ...(because ? { because } : {}) };
}

/** How each of these approved appeals about an event stands, from what the database holds now. A read that fails is an answer of its own, never "not owed". */
export async function readOwedEvents(sc: any, appeals: readonly EventAppeal[]): Promise<{ ok: true; byAppeal: Map<string, OwedEvent> } | { ok: false; reason: string }> {
  const [events, closed] = await Promise.all([
    readEventRecords(sc, appeals.map((a) => a.target_id)),
    sc.from("moderation_actions").select("id").in("id", appeals.map((a) => a.id)).eq("action_type", OWED_EVENT_CLOSED), // closeOwedEvent
  ]);
  if (!events.ok) return events;
  if (closed.error || !Array.isArray(closed.data)) return { ok: false, reason: `moderation_actions could not be read: ${closed.error?.message ?? "no rows answered"}` };
  const done = new Set<string>(closed.data.map((c: { id: string }) => c.id));
  const byAppeal = new Map<string, OwedEvent>();
  for (const a of appeals) byAppeal.set(a.id, await standing(a, events.records.get(a.target_id) ?? { event: null, activity: [] }, done.has(a.id)));
  return { ok: true, byAppeal };
}

async function standing(appeal: EventAppeal, record: EventRecord, closed: boolean): Promise<OwedEvent> {
  const event = record.event && { ...record.event, id: appeal.target_id };
  const verdict = closed ? { owed: false as const, by: "closed" as const } : classifyEventRestoration(record, appeal.id, appeal.updated_at);
  const nothing = (because?: string, laterDecision: LaterDecision | null = null): OwedEvent => ({ verdict, event, restore: null, close: wayToClose(appeal.id, because), laterDecision });
  if (!verdict.owed) return { verdict, event, restore: null, close: null, laterDecision: null };
  if (!event) return nothing();
  // Not before or at the same time as the appeal: a time that cannot be compared counts as later, and nothing is taken back on it.
  const later = record.activity.find((r) => DECISIONS.includes(r.action) && !(Date.parse(String(r.created_at)) <= Date.parse(appeal.created_at)));
  if (later) return nothing(`A moderator's decision from after the appeal stands (${later.action}, ${later.created_at})`, { action: String(later.action), at: String(later.created_at) });
  if (event.host_id !== appeal.appellant_id) return nothing("The person who appealed is not its organizer");
  const plan = await planEventRestore(event, record.activity);
  return plan.possible ? { verdict, event, restore: plan, close: null, laterDecision: null } : nothing(plan.why);
}

/**
 * Take back what `restore` names. The change, the event's own record and the moderation log stand together or not at all
 * (applyEventModeration), and nothing is written when the event has changed since it was read.
 */
export async function restoreOwedEvent(
  sc: any, req: any, appeal: EventAppeal & Pick<Appeal, "resolution_note">, adminId: string, event: ModeratedEventRow, restore: EventRestore,
): Promise<EventModerationOutcome> {
  const kept = stateKeptRecordOf(restore.stateKept);
  return applyEventModeration(sc, req, event, {
    changes: restore.visibility ? { visibility: restore.visibility.to } : {}, stateDecision: restore.state, now: new Date().toISOString(), activityAction: "admin_restore",
    writeActivity: (change) => sc.from("event_activity_log").insert({
      event_id: event.id, actor_id: adminId, action: "admin_restore", metadata: { via: "appeal", appeal_id: appeal.id, reason: appeal.resolution_note, ...change, ...kept },
    }).select("id"),
    writeAudit: () => sc.from("moderation_actions").insert({
      target_user_id: appeal.appellant_id, action_type: "event_restore", reason: `Appeal ${appeal.id} was approved`, performed_by: adminId,
      metadata: { event_id: event.id, event_title: event.title, appeal_id: appeal.id, ...kept },
    }),
  });
}

/**
 * Record that an administrator looked and found nothing to restore. The row has the id of the appeal, so the database
 * itself refuses a second one for the same appeal, and the list finds it without searching the log.
 */
export async function closeOwedEvent(
  sc: any, appeal: EventAppeal, adminId: string, found: string, event: ModeratedEventRow | null,
): Promise<{ outcome: "closed" } | { outcome: "already_closed" } | { outcome: "failed"; reason: string }> {
  const { error } = await sc.from("moderation_actions").insert({
    id: appeal.id, target_user_id: appeal.appellant_id, action_type: OWED_EVENT_CLOSED, reason: found, performed_by: adminId,
    metadata: { appeal_id: appeal.id, event_id: appeal.target_id, event_state: event?.state ?? null, event_visibility: event?.visibility ?? null },
  });
  if (!error) return { outcome: "closed" };
  return error.code === "23505" ? { outcome: "already_closed" } : { outcome: "failed", reason: error.message ?? String(error) };
}

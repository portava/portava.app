/**
 * What an approved appeal still owes for an EVENT, read from the event and its
 * activity log, for the two places that must agree: resolveAppeal.ts, when the
 * reversal is refused, and pendingRestorations.ts, for the list of what is owed.
 *
 * WHY. An `event` appeal can be approved although nothing could be reversed (a
 * hide that never recorded what it found, a cancellation that nothing explains).
 * The PATCH answer then sent the administrator to the list of owed restorations,
 * which read memberships only: the event was never in it, and after a reload
 * nobody could see that it was owed.
 *
 * NO LEDGER, for the reasons in pendingRestorations.ts. The record is there
 * already: every restore of an event writes an `admin_restore` row with the
 * change itself, or is undone (lib/eventModerationClaim.ts). One made by an
 * appeal names the appeal in it.
 *
 * AS THE APPROVAL LEFT IT. The list is read long after the approval. A moderator
 * may have hidden the event again by then, or its host archived it. The appeal
 * was about neither, so what was decided later counts only when it is a restore.
 *
 * READ-ONLY, and a failed read is never "nothing owed".
 */
import { EVENT_HIDDEN_VISIBILITY, EVENT_HOST_VISIBILITY_ACTIVITY, EVENT_MODERATION_HOLD_ACTIVITY, EVENT_MODERATION_VISIBILITY_ACTIVITY } from "../../lib/eventModerationClaim.js";
import { EVENT_MODERATION_REVERSIBLE_STATES, EVENT_MODERATION_STATE_ACTIVITY } from "../../lib/eventLifecycle.js";
import { inChunks, unique, UnreadableError } from "../../lib/boundedReads.js";
import type { RestorationOwed } from "./resolveAppeal.js";

/** One row of event_activity_log. */
export interface EventActivityRow { id?: unknown; action?: unknown; metadata?: unknown; created_at?: unknown }
/** An event as it stands, with its activity NEWEST FIRST. `event` is null when it no longer exists. */
export interface EventRecord { event: { state?: unknown; visibility?: unknown; host_id?: string | null; title?: unknown; featured?: unknown } | null; activity: readonly EventActivityRow[] }

export type EventRestorationVerdict =
  | RestorationOwed
  /** This appeal restored it. `stateKept`: the visibility came back and the event's own state was left as it is. */
  | { owed: false; by: "this_appeal"; stateKept: string | null }
  /** No decision of a moderator holds the event: it never did, or a moderator restored it. */
  | { owed: false; by: "nobody_holds_it" };

const metadataOf = (row: EventActivityRow | undefined): Record<string, unknown> => (row?.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : {});

/** A column a moderator can withhold an event with: who sets it, where a row says what it found, and which values withhold. */
interface Column { moderator: readonly string[]; host: readonly string[]; found: string; withholds: (value: unknown) => boolean }
const VISIBILITY: Column = {
  moderator: EVENT_MODERATION_VISIBILITY_ACTIVITY, host: [EVENT_HOST_VISIBILITY_ACTIVITY], found: "from_visibility",
  withholds: (value: unknown) => value === EVENT_HIDDEN_VISIBILITY,
};
const STATE: Column = {
  moderator: EVENT_MODERATION_STATE_ACTIVITY, host: ["cancelled", "archived"], found: "from_state", // the host's own: routes/events.ts, /cancel and /archive
  withholds: (value: unknown) => (EVENT_MODERATION_REVERSIBLE_STATES as readonly unknown[]).includes(value),
};

/**
 * What withholds the event in one column: the newest decision of a moderator, "unexplained", or null for nothing.
 *
 *   a restore                   released it, whenever it was made.
 *   a hide, remove or cancel    holds it, when it was made before the approval.
 *   none of these on record     the host's own act on record is the host's. Without one, an event that was hidden,
 *                               cancelled or archived at the approval is unexplained: its host may have done it, or a
 *                               moderation from before these records. A person must look, as the refused reversal says.
 */
function heldBy(column: Column, now: unknown, activity: readonly EventActivityRow[], approvedAt?: unknown): string | null {
  const later = (row: EventActivityRow) => approvedAt !== undefined && Date.parse(String(row.created_at)) > Date.parse(String(approvedAt));
  const nothingLeft = (row: EventActivityRow, i: number) => column === STATE && row.action !== "admin_restore" && typeof metadataOf(row)[column.found] !== "string" && activity.slice(i + 1).some((r) => column.host.includes(String(r.action))); const decisions = activity.filter((row, i) => column.moderator.includes(String(row.action)) && !nothingLeft(row, i)); // a cancel of an event that its host had ended changed nothing, so it holds nothing (eventModerationClaim.ts, THE RULE)
  const newest = decisions.find((row) => row.action === "admin_restore" || !later(row));
  if (newest) return newest.action === "admin_restore" ? null : String(newest.action);
  if (activity.some((row) => column.host.includes(String(row.action)))) return null;
  const found = metadataOf(decisions.at(-1))[column.found]; // the first decision after the approval says what the approval had left
  return column.withholds(typeof found === "string" ? found : now) ? "unexplained" : null;
}

/**
 * Is the restoration of this event still owed to this appeal? Pure. `approvedAt` is left out while it is being approved.
 * What this appeal restored is never owed again. A hide holds whatever the visibility reads now, as it does for the host
 * (THE HOLD); a cancel or remove holds only an event that is still cancelled or archived.
 */
export function classifyEventRestoration({ event, activity }: EventRecord, appealId: string, approvedAt?: unknown): EventRestorationVerdict {
  const own = activity.find((row) => row.action === "admin_restore" && metadataOf(row).appeal_id === appealId);
  if (own) { const kept = metadataOf(own).state_kept; return { owed: false, by: "this_appeal", stateKept: typeof kept === "string" && kept !== "" ? kept : null }; }
  const owed = (reason: string): RestorationOwed => ({ owed: true, requiredCommand: null, blockedOn: null, reason }); // no command restores it for an appeal that is already approved
  if (!event) return owed("the event no longer exists, so it cannot be restored");

  const hide = heldBy(VISIBILITY, event.visibility, activity, approvedAt);
  const end = STATE.withholds(event.state) ? heldBy(STATE, event.state, activity, approvedAt) : null;
  const held = [
    hide && (hide === "unexplained" ? `its visibility is '${event.visibility}', and nothing on record hid it (its host did, or a moderation from before the record)`
      : `the ${hide} of a moderator still holds its visibility ('${event.visibility}')`),
    end && (end === "unexplained" ? `it is '${event.state}', and nothing on record put it there (its host did, or a moderation from before the record)`
      : `it is '${event.state}', and the newest moderation of its state is an ${end}`),
  ].filter(Boolean);
  return held.length ? owed(`the event has not been restored for this appeal: ${held.join("; ")}`) : { owed: false, by: "nobody_holds_it" };
}

/** The decisions of a moderator that hold an event until a restore. */
const HOLDING: readonly unknown[] = ["admin_hide", "admin_cancel", "admin_remove"];

/** A moderator's decision about the event from after the appeal was made. */
export interface LaterDecision { action: string; at: string }

/**
 * What a moderator decided about an owed event after the appeal was made, or null. The appeal was not about it, so it stands,
 * and nothing is restored beside it: neither by the approval nor afterwards (rulings of the owner, 2026-12-25). A time that
 * cannot be compared counts as later, so that nothing is taken back on it.
 */
export function laterDecisionOn(activity: readonly EventActivityRow[], appealedAt: unknown): LaterDecision | null {
  const later = activity.find((row) => HOLDING.includes(row.action) && !(Date.parse(String(row.created_at)) <= Date.parse(String(appealedAt))));
  return later ? { action: String(later.action), at: String(later.created_at) } : null;
}
/** The same for the staff. */
export const thatStands = ({ action, at }: LaterDecision) => `A moderator's decision from after the appeal stands (${action}, ${at})`;

export type EventRecordsRead = { ok: true; records: Map<string, EventRecord> } | { ok: false; reason: string };

/** The database writes every time in one form, so their order as text is their order in time, to the microsecond. */
const descending = (a: string, b: string) => (a === b ? 0 : a < b ? 1 : -1);

/** The records of these events, each complete. One that is missing from `events` is there with `event: null`. */
export async function readEventRecords(sc: any, eventIds: readonly unknown[]): Promise<EventRecordsRead> {
  const ids = unique([...eventIds]), actions = [...EVENT_MODERATION_HOLD_ACTIVITY, ...VISIBILITY.host, ...STATE.host];
  try {
    const [events, rows] = await Promise.all([
      inChunks("events", ids, (chunk) => sc.from("events").select("id, host_id, title, state, visibility, featured").in("id", chunk)),
      inChunks("the moderation of the events (event_activity_log)", ids, (chunk) => sc.from("event_activity_log").select("id, event_id, action, metadata, created_at").in("event_id", chunk).in("action", actions)),
    ]);
    const newestFirst = rows.sort((a, b) => descending(a.created_at, b.created_at) || descending(a.id, b.id));
    return { ok: true, records: new Map(ids.map((id) => [id, { event: events.find((e) => e.id === id) ?? null, activity: newestFirst.filter((r) => r.event_id === id) }])) };
  } catch (err) {
    const cause = err instanceof UnreadableError ? (err.cause as { message?: unknown } | null) : null;
    return { ok: false, reason: `${(err as Error)?.message ?? err}${cause ? `: ${cause.message ?? cause}` : ""}` };
  }
}

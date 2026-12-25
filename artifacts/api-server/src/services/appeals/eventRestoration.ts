/**
 * What an approved appeal still owes for an EVENT — read from the event and its
 * moderation record, for the two places that must agree: resolveAppeal.ts, when
 * the reversal is refused, and pendingRestorations.ts, for the list of what is
 * owed.
 *
 * WHY. An `event` appeal can be approved although nothing could be reversed (a
 * hide that never recorded what it found, a cancellation no moderation put
 * there). The PATCH answer then sent the administrator to the list of owed
 * restorations, which read memberships only: the event was never in it, and
 * after a reload nobody could see that it was owed.
 *
 * NO LEDGER, for the reasons in pendingRestorations.ts. The record is there
 * already: an appeal that restores an event writes an `admin_restore` activity
 * row with its own `appeal_id`, and a moderator who restores one by hand writes
 * the same row without it (lib/eventModerationClaim.ts).
 *
 * READ-ONLY, and a failed read is never "nothing owed".
 */
import { EVENT_HIDDEN_VISIBILITY, EVENT_MODERATION_HOLD_ACTIVITY, EVENT_MODERATION_VISIBILITY_ACTIVITY } from "../../lib/eventModerationClaim.js";
import { EVENT_MODERATION_REVERSIBLE_STATES, EVENT_MODERATION_STATE_ACTIVITY } from "../../lib/eventLifecycle.js";
import { inChunks, unique, UnreadableError } from "../../lib/boundedReads.js";
import type { RestorationOwed } from "./resolveAppeal.js";

/** One moderation row of an event (event_activity_log). */
export interface EventModerationRow { id?: unknown; action?: unknown; metadata?: unknown; created_at?: unknown }
/** An event as it stands, with its moderation NEWEST FIRST. `event` is null when it no longer exists. */
export interface EventRecord { event: { state?: unknown; visibility?: unknown } | null; moderation: readonly EventModerationRow[] }

export type EventRestorationVerdict =
  | RestorationOwed
  /** This appeal restored it. `stateKept`: the visibility came back and the event's own state was left as it is. */
  | { owed: false; by: "this_appeal"; stateKept: string | null }
  /** No decision of a moderator holds the event: it never did, or a moderator restored it. */
  | { owed: false; by: "nobody_holds_it" };

const metadataOf = (row: EventModerationRow): Record<string, unknown> => (row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : {});

/**
 * Is the restoration of this event still owed to this appeal? Pure.
 *
 *   restored by THIS appeal      its own `admin_restore` row: never owed again,
 *                                whatever a moderator decided later.
 *   otherwise, for the visibility and for the state on its own: the newest
 *   moderation that can set it decides.
 *     a restore                  released it: not owed.
 *     a hide, remove or cancel   holds it: owed. A hide holds whatever the
 *                                visibility reads now, as it does for the host
 *                                (THE HOLD). A cancel or remove holds only an
 *                                event that is still cancelled or archived; one
 *                                without the state it found counts as well,
 *                                because it may be older than that record.
 *     none on record             owed while the event is hidden, cancelled or
 *                                archived: its host may have done it, or the
 *                                moderation is older than the record. A person
 *                                must look, as the refused reversal says.
 */
export function classifyEventRestoration({ event, moderation }: EventRecord, appealId: string): EventRestorationVerdict {
  const own = moderation.find((row) => row.action === "admin_restore" && metadataOf(row).appeal_id === appealId);
  if (own) { const kept = metadataOf(own).state_kept; return { owed: false, by: "this_appeal", stateKept: typeof kept === "string" && kept !== "" ? kept : null }; }
  const owed = (reason: string): RestorationOwed => ({ owed: true, requiredCommand: null, blockedOn: null, reason }); // no command restores it for an appeal that is already approved
  if (!event) return owed("the event no longer exists, so it cannot be restored");

  const newest = (actions: readonly string[]) => moderation.find((row) => actions.includes(String(row.action)))?.action ?? null;
  const held: string[] = [];
  const hide = newest(EVENT_MODERATION_VISIBILITY_ACTIVITY), end = newest(EVENT_MODERATION_STATE_ACTIVITY);
  if (hide === null ? event.visibility === EVENT_HIDDEN_VISIBILITY : hide !== "admin_restore") {
    held.push(hide === null ? `its visibility is '${event.visibility}', and no moderation on record hid it (its host did, or the moderation predates the record)`
      : `the ${hide} of a moderator still holds its visibility ('${event.visibility}')`);
  }
  if ((EVENT_MODERATION_REVERSIBLE_STATES as readonly string[]).includes(String(event.state)) && end !== "admin_restore") {
    held.push(end === null ? `it is '${event.state}', and no moderation on record put it there (its host did, or the moderation predates the record)`
      : `it is '${event.state}', and the newest moderation of its state is an ${end}`);
  }
  return held.length ? owed(`the event has not been restored for this appeal: ${held.join("; ")}`) : { owed: false, by: "nobody_holds_it" };
}

export type EventRecordsRead = { ok: true; records: Map<string, EventRecord> } | { ok: false; reason: string };

/** The database writes every time in one form, so their order as text is their order in time, to the microsecond. */
const descending = (a: string, b: string) => (a === b ? 0 : a < b ? 1 : -1);

/** The records of these events, each complete. One that is missing from `events` is there with `event: null`. */
export async function readEventRecords(sc: any, eventIds: readonly unknown[]): Promise<EventRecordsRead> {
  const ids = unique([...eventIds]);
  try {
    const [events, rows] = await Promise.all([
      inChunks("events", ids, (chunk) => sc.from("events").select("id, state, visibility").in("id", chunk)),
      inChunks("the moderation of the events (event_activity_log)", ids, (chunk) => sc.from("event_activity_log").select("id, event_id, action, metadata, created_at").in("event_id", chunk).in("action", [...EVENT_MODERATION_HOLD_ACTIVITY])),
    ]);
    const newestFirst = rows.sort((a, b) => descending(a.created_at, b.created_at) || descending(a.id, b.id));
    return { ok: true, records: new Map(ids.map((id) => [id, { event: events.find((e) => e.id === id) ?? null, moderation: newestFirst.filter((r) => r.event_id === id) }])) };
  } catch (err) {
    const cause = err instanceof UnreadableError ? (err.cause as { message?: unknown } | null) : null;
    return { ok: false, reason: `${(err as Error)?.message ?? err}${cause ? `: ${cause.message ?? cause}` : ""}` };
  }
}

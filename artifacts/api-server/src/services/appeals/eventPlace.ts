/**
 * How a person's PLACE at an event came to stand as it does, read from the RSVP
 * and the event's activity log. For classifyEventMembershipRestoration in
 * resolveAppeal.ts, which the approval and the list of owed restorations share.
 *
 * WHY. The RSVP alone cannot say what an approved appeal still owes:
 *   - A missing row looks the same when a host removed the person and when the
 *     person withdrew after the approval. The second one is no debt.
 *   - A present row looks the same when the person answered and when a host
 *     changed the answer (PATCH /events/:id/attendees/:userId/status).
 *
 * NO LEDGER, for the reasons in pendingRestorations.ts. The routes record every
 * end of an RSVP and every answer that a host sets, with the answer it replaced
 * (`previousStatus`). An answer that the person gives is not recorded: it is seen
 * in the row, which is newer than the last record or does not follow from it.
 *
 * READ-ONLY, and a failed read is never "nothing owed".
 */
import { inChunks, unique, UnreadableError } from "../../lib/boundedReads.js";

/** What routes/events.ts records about a place. `left` is the person's own act, and the others name the person in `targetUserId`. */
export type PlaceAction = "left" | "attendee_status_updated" | "attendee_removed" | "user_blocked";
const BY_A_HOST: readonly PlaceAction[] = ["attendee_status_updated", "attendee_removed", "user_blocked"];

/** One row of event_activity_log. */
export interface PlaceActivityRow { id?: unknown; actor_id?: unknown; action?: unknown; metadata?: unknown; created_at?: unknown }
/** The RSVP as it stands, or null, with the activity of the event NEWEST FIRST. */
export interface EventPlace { person: string; rsvp: { status?: unknown; updated_at?: unknown } | null; activity: readonly PlaceActivityRow[] }

/** An answer, null for no RSVP, undefined where no record says it. */
type Answer = string | null | undefined;
interface Step { own: boolean; before: Answer; after: string | null; at: number }

const time = (value: unknown): number => Date.parse(String(value));

/** What the log says about this person's place, newest first. */
function stepsOf({ person, activity }: EventPlace): Step[] {
  return activity.flatMap((row): Step[] => {
    const metadata = (row.metadata ?? {}) as Record<string, unknown>, at = time(row.created_at);
    if (row.action === "left") return row.actor_id === person ? [{ own: true, before: undefined, after: null, at }] : [];
    if (String(metadata.targetUserId).toLowerCase() !== person) return [];
    const before = metadata.previousStatus as Answer;
    if (row.action === "user_blocked" && typeof before !== "string") return []; // they had no RSVP that this could end
    return [{ own: row.actor_id === person, before, after: row.action === "attendee_status_updated" ? String(metadata.newStatus) : null, at }];
  });
}

export interface PlaceHistory {
  /** How it stands: the answer, or null without an RSVP. */
  now: string | null;
  /** The person's own last answer before the decisions of a host that led here. */
  own: Answer;
  /** What the last of these decisions from before the approval left. Undefined when there is none: how it stands is the person's own doing, or came later. */
  left: Answer;
  /** The record shows an RSVP later than the approval: it was changed or ended then. So nothing was missing any more. */
  stoodSince: boolean;
}

/** `approvedAt` is left out while the appeal is being approved. */
export function historyOf(place: EventPlace, approvedAt?: unknown): PlaceHistory {
  const steps = stepsOf(place), now = place.rsvp ? String(place.rsvp.status) : null;
  const later = (step: Step) => approvedAt !== undefined && step.at > time(approvedAt);
  // Back through the decisions of a host, for as long as each one starts from what the one before it left.
  const decisions: Step[] = [];
  let own: Answer = now;
  for (const step of steps) {
    if (step.own || (own !== undefined && step.after !== own)) break; // the person acted, or answered in between
    if (decisions.length === 0 && place.rsvp && time(place.rsvp.updated_at) > step.at) break; // the person gave the same answer again
    decisions.push(step);
    own = step.before;
  }
  return { now, own, left: decisions.find((step) => !later(step))?.after, stoodSince: steps[0] !== undefined && later(steps[0]) };
}

export type PlaceActivityRead = { ok: true; of: (event: unknown) => PlaceActivityRow[] } | { ok: false; reason: string };

/** The database writes every time in one form, so their order as text is their order in time, to the microsecond. */
const descending = (a: string, b: string) => (a === b ? 0 : a < b ? 1 : -1);

/** What the log of these events says about places, complete and newest first. */
export async function readPlaceActivity(sc: any, eventIds: readonly unknown[], people: readonly unknown[]): Promise<PlaceActivityRead> {
  const events = unique([...eventIds]), persons = unique([...people]), columns = "id, event_id, actor_id, action, metadata, created_at";
  const read = (rows: (query: any) => any) => inChunks("what became of the places (event_activity_log)", events, (chunk) => rows(sc.from("event_activity_log").select(columns).in("event_id", chunk)));
  try {
    const [byAHost, left] = await Promise.all([
      read((query) => query.in("action", BY_A_HOST)),
      read((query) => query.eq("action", "left").in("actor_id", persons)),
    ]);
    const rows = [...byAHost, ...left].sort((a, b) => descending(a.created_at, b.created_at) || descending(a.id, b.id));
    return { ok: true, of: (event) => rows.filter((row) => row.event_id === event) };
  } catch (err) {
    const cause = err instanceof UnreadableError ? (err.cause as { message?: unknown } | null) : null;
    return { ok: false, reason: `${(err as Error)?.message ?? err}${cause ? `: ${cause.message ?? cause}` : ""}` };
  }
}

/**
 * The events behind the items of a trip's plan: whether they still take place at the hour the plan has, and who has to
 * hear that one was called off. An item keeps the hour it was added with. It belongs to the person who planned it, so the
 * server never changes it when the host moves the event: the plan says that it was moved, and they decide.
 */
import { isLiveTripMember } from "../../lib/http.js";
import { logger as rootLogger } from "../../lib/logger.js";
import { readEveryRow } from "../../lib/moderationCounts.js";
import { exactly, storedMs } from "../../domain/trips/services/PlanItemTime.js";
import { checkEventEligibility, opensForReader } from "../../routes/events.js"; // it reads this file too: both use the other only when a request is answered

const logger = rootLogger.child({ service: "planSources" });

/** event_activity_log: the start of an event was changed. `metadata.from` is the hour it had. */
export const EVENT_TIME_CHANGED = "time_changed";
/** Only what is still ahead in the plan can be shown as moved. The trip kernel stores "moved" itself, for a confirmed item that was given another hour. */
const PLANNED = ["draft", "proposed", "tentative", "confirmed", "moved"], OVER = ["done", "cancelled", "skipped"];
/** The app stores an event that is added from the brief of a trip under the name of a meetup. Its id tells which of the two it is. */
const MAY_BE_EVENT = ["event", "meetup"], UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The moment an item starts, null when it has none. What is stored as a meetup has its hour on the clock of the trip: undefined when nobody can say which moment that is. */
const startOf = (item: any): number | null | undefined => (item.source_type === "event" || !item.starts_at ? storedMs(item.starts_at) : exactly(item.plan_time?.start ?? null) ?? undefined);

/**
 * When somebody last confirmed this item, by the record of it: the event of the trip kernel, or the audit row of the
 * server without it. Every other change of the item, also by the organizer, says nothing about its hour. null: no record.
 */
async function lastConfirmed(sc: any, { id, trip_id }: any): Promise<number | null> {
  const [kernel, audit] = await Promise.all([
    sc.from("trip_events").select("occurred_at, recorded_at").eq("trip_id", trip_id)
      .eq("payload_json->result->>id", id).eq("payload_json->payload->patch->>status", "confirmed").order("sequence", { ascending: false }).limit(1),
    sc.from("trip_activity_log").select("created_at").eq("trip_id", trip_id).eq("event_type", "plan_item_updated")
      .eq("metadata->>item_id", id).eq("metadata->>status_to", "confirmed").order("created_at", { ascending: false }).limit(1),
  ]);
  if (kernel.error || audit.error) throw kernel.error ?? audit.error;
  // Made on a phone that was offline, it counts from when it was made: the event may have been moved before it arrived.
  const at = [...(kernel.data ?? []).map((e: any) => Math.min(Date.parse(e.occurred_at), Date.parse(e.recorded_at))), ...(audit.data ?? []).map((e: any) => Date.parse(e.created_at))];
  return at.length ? Math.max(...at) : null;
}

/** The hour an event has now. null for whoever may not open it, and when it has none. An item that says "moved" without it was moved in the plan itself. */
type MovedTo = { movedTo: { startsAt: string; endsAt: string | null } | null };
export type EventsBehindPlan = { calledOff: string[]; moved: Map<string, MovedTo> };

/** The rule of the event page. Throws when it cannot be read. */
async function mayOpen(sc: any, event: any, viewerId: string): Promise<boolean> {
  return await opensForReader(sc, event, viewerId) && (await checkEventEligibility(sc, event, viewerId)).ok;
}

/** When it cannot be read who may open the event, the plan says that the event was moved, and not to when. */
async function hourFor(sc: any, event: any, viewerId: string): Promise<MovedTo> {
  if (event.state === "draft" || !event.starts_at) return { movedTo: null };
  try {
    return { movedTo: await mayOpen(sc, event, viewerId) ? { startsAt: event.starts_at, endsAt: event.ends_at ?? null } : null };
  } catch (err) { logger.warn({ err, eventId: event.id }, "whether somebody may open a moved event is unreadable: they are not told its hour"); return { movedTo: null }; }
}

/**
 * Of these items, as they are shown to somebody: the ids of the events that were called off, and the ids of the items
 * whose event left the hour they have. An item that is withheld names no event here, so nothing is said about it.
 * null: it could not be read, and the caller has to say so: nothing found is what a plan looks like whose events all take place.
 *
 * An hour that the person chose is theirs and is not called moved. It is the event's own when nobody touched the item
 * since it was added, or when the event is recorded to have had it. Such an hour stays wrong when somebody confirms it:
 * the sign ends with another hour in the plan, or when the event is back. An item without an hour stands for whatever
 * hour the event had when it was added, or confirmed since. An event that was postponed has no hour until it is published
 * again.
 *
 * Whoever may open the event is told its hour now, beside the one of the plan.
 */
export async function eventsBehindPlan(sc: any, rows: readonly any[], viewerId: string): Promise<EventsBehindPlan | null> {
  const items = rows.filter((row) => MAY_BE_EVENT.includes(row.source_type) && UUID.test(String(row.source_id))), moved: EventsBehindPlan["moved"] = new Map(), calledOff: string[] = [];
  if (!items.length) return { calledOff, moved };
  const events = await sc.from("events").select("*").in("id", [...new Set(items.map((item) => item.source_id))]);
  if (events.error || !Array.isArray(events.data)) { logger.warn({ err: events.error }, "the events behind a plan could not be read"); return null; }
  const leftItsHour = (event: any, item: any): boolean => {
    if (!PLANNED.includes(item.status)) return false;
    const start = startOf(item);
    return event.state === "draft" || (start === null ? item.source_type === "meetup" : start !== undefined && start !== storedMs(event.starts_at));
  };
  const asked = events.data.filter((event: any) => event.state === "archived" || items.some((item) => item.source_id === event.id && leftItsHour(event, item)));
  const log = asked.length ? await sc.from("event_activity_log").select("event_id, action, metadata, created_at")
    .in("event_id", asked.map((event: any) => event.id)).in("action", [EVENT_TIME_CHANGED, "postponed", "cancelled"]) : { data: [], error: null };
  if (log.error || !Array.isArray(log.data)) { logger.warn({ err: log.error }, "what became of the events behind a plan could not be read"); return null; }
  for (const event of events.data) {
    const past = log.data.filter((entry: any) => entry.event_id === event.id);
    // An event that took place is archived too. One that was cancelled first, or whose hour is still to come, was called off.
    if (event.state === "cancelled" || (event.state === "archived" && (past.some((entry: any) => entry.action === "cancelled") || Date.parse(event.starts_at) > Date.now()))) { calledOff.push(event.id); continue; }
    let now: MovedTo | undefined;
    const isMoved = async (item: any) => { now ??= await hourFor(sc, event, viewerId); moved.set(item.id, now); };
    for (const item of items) {
      if (item.source_id !== event.id || !leftItsHour(event, item)) continue;
      const start = startOf(item), postponed = event.state === "draft";
      if (!postponed && item.source_type === "event" && Date.parse(item.created_at) === Date.parse(item.updated_at)) { await isMoved(item); continue; }
      const eventHadIt = start !== null && (start === storedMs(event.starts_at) || past.some((entry: any) => entry.action === EVENT_TIME_CHANGED && storedMs(entry.metadata?.from) === start));
      const since = (from: number) => past.filter((entry: any) => Date.parse(entry.created_at) > from
        && (postponed ? entry.action === "postponed" : entry.action === EVENT_TIME_CHANGED && (start === null || storedMs(entry.metadata?.from) === start)));
      let left = since(Date.parse(item.created_at));
      try {
        if (left.length && !eventHadIt && item.status === "confirmed") left = since(Math.max(Date.parse(item.created_at), await lastConfirmed(sc, item) ?? 0));
        if (!left.length) continue;
        const first = left.reduce((a: any, b: any) => (Date.parse(b.created_at) < Date.parse(a.created_at) ? b : a));
        // Without an hour in the plan: an event that was moved and moved back is where it was.
        if (postponed || start !== null || storedMs(first.metadata?.from) !== storedMs(event.starts_at)) await isMoved(item);
      } catch (err) { logger.warn({ err }, "when an item of a plan was confirmed could not be read"); return null; }
    }
  }
  return { calledOff, moved };
}

/** What an item says when its event left the hour it has. */
export const movedSign = (events: EventsBehindPlan | null, itemId: string): { status?: "moved" } & Partial<MovedTo> => (events?.moved.has(itemId) ? { status: "moved", ...events.moved.get(itemId) } : {});

/** The signs of one item for the answer to a change of it, the same as in the plan: the app puts that answer in place of the item. */
export async function signsOfItem(sc: any, row: any, viewerId: string): Promise<{ warnings: string[]; sign: Record<string, unknown> }> {
  const ofMeetup = row.source_type === "meetup" && UUID.test(String(row.source_id));
  const [events, meetup] = await Promise.all([eventsBehindPlan(sc, [row], viewerId), ofMeetup ? sc.from("meetups").select("status").eq("id", row.source_id).maybeSingle() : { data: null, error: null }]);
  if (meetup.error) logger.warn({ err: meetup.error }, "the meetup behind an item of a plan could not be read");
  const off = !!events?.calledOff.length || meetup.data?.status === "cancelled";
  return { warnings: off ? ["cancelled_source"] : [], sign: { ...movedSign(events, row.id), ...(events && !meetup.error ? {} : { incomplete: true }) } };
}

/**
 * Who has this event ahead of them in the plan of a trip they are on. It does not say who of them may still hear of the
 * event. Nobody when that cannot be read: those who answered the event are told all the same.
 */
async function whoPlannedEvent(sc: any, eventId: string): Promise<string[]> {
  try {
    const items = await readEveryRow((from, to, count) => sc.from("trip_plan_items").select("id, trip_id, creator_id, status", { count })
      .in("source_type", MAY_BE_EVENT).eq("source_id", eventId).is("removed_at", null).order("id", { ascending: true }).range(from, to));
    if (items.error || !items.data) throw new Error(items.error?.message ?? "no rows answered");
    const people = new Set<string>();
    for (const { trip_id, creator_id, status } of items.data) {
      if (creator_id && !OVER.includes(status) && !people.has(creator_id) && await isLiveTripMember(sc, trip_id, creator_id)) people.add(creator_id);
    }
    return [...people];
  } catch (err) {
    logger.warn({ err, eventId }, "who has an event in the plan of a trip could not be read: only those who answered it are told");
    return [];
  }
}

/**
 * Who has this event in the plan of a trip and could open its page until it was called off. Whoever answered the event is
 * told of a cancellation because they answered. A plan proves nothing like that: the host may have banned the person since,
 * or closed the event to them, and its title now is not for them. Nobody of whom this cannot be read. `by`: the host who
 * cancelled it, and need not be told.
 */
export async function plannersWhoMayOpen(sc: any, eventId: string, by?: string): Promise<string[]> {
  const planners = await whoPlannedEvent(sc, eventId);
  if (!planners.length) return [];
  const { data: ev, error } = await sc.from("events").select("*").eq("id", eventId).maybeSingle();
  if (error || !ev) { logger.warn({ err: error, eventId }, "a cancelled event could not be read again: only those who answered it are told"); return []; }
  const before = { ...ev, state: "open" }, told: string[] = [];
  for (const who of planners) {
    if (who === by) continue;
    try { if (await mayOpen(sc, before, who)) told.push(who); } catch (err) { logger.warn({ err, eventId }, "whether somebody who planned a cancelled event could open it is unreadable: they are not told"); }
  }
  return told;
}

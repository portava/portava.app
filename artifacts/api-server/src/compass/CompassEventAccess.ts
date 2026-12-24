/**
 * Which events Compass may still name to a person who saved them or said they are going.
 *
 * A save and an answer stay when the person leaves the event's circle or trip, is removed from it, or is blocked. So they
 * open nothing by themselves: each event passes what GET /events/:id asks, in the same order. First a block with the
 * host, in either direction, which also closes the event to a co-host. Then the audience of the event, which is a circle
 * without whoever is across a block with its owner (lib/eventViewAccess.ts). Then a ban and the age, trust and verified
 * limits. All of them are judged together, so the number of reads does not grow with the events.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { readEventViewAccess } from "../lib/eventViewAccess.js";
import { readBlockExclusions } from "../lib/exclusionSet.js";
import { openEventsTogether } from "../routes/events.js"; import { SOURCE_LOCALE, tr, type ServerLocale } from "../i18n/index.js";

/** What the row of an event must carry, besides what the caller shows. A row without its host opens nothing. */
type EventRow = Parameters<typeof readEventViewAccess>[1];

/**
 * Of these events, the ones this person may open now, in the order given. Null when that could not be read for one of
 * them: then nothing is named, and the caller says that its source was not read, never that there is no event.
 *
 * Select id, host_id, state, visibility, circle_id, trip_id, verified_only, trust_score_min, age_min and age_max.
 */
export async function eventsStillOpenTo<T extends EventRow>(sc: SupabaseClient, events: readonly T[], viewerId: string): Promise<T[] | null> {
  if (events.length === 0) return [];
  try {
    const blocked = await readBlockExclusions(sc, viewerId, { among: [...new Set(events.map((e) => e.host_id).filter((id) => id && id !== viewerId))] });
    return blocked.ok ? await openEventsTogether(sc, events, viewerId, blocked) : null;
  } catch {
    return null;
  }
}

const REMINDER = /^(?:compass\.(?:sense|live)\.)?saved_event_starting$/;

/** Which of the events that reminders name are open to this person now. Null when that could not be read. */
export async function remindedEventsOpen(sc: SupabaseClient, viewerId: string, eventIds: readonly string[]): Promise<Set<string> | null> {
  const { data, error } = await sc.from("events").select("id, host_id, state, visibility, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max").in("id", [...eventIds]);
  const open = error || !Array.isArray(data) ? null : await eventsStillOpenTo(sc, data, viewerId);
  return open && new Set(open.map((e) => e.id));
}

/**
 * Stored reminders of saved events, for the lists that show them later. One whose event is not open to the person
 * now, or for which that could not be read, keeps its place and names nothing. Both say the same, so neither tells which
 * it is, and the pages of a list stay as long as they are counted.
 */
export async function withoutClosedReminders<T extends { title: string; body: string; actionUrl: string | null }>(
  sc: SupabaseClient, viewerId: string, rows: T[], typeOf: (row: T) => string, locale: ServerLocale = SOURCE_LOCALE,
): Promise<T[]> {
  const eventOf = (row: T) => /^\/event\/([0-9a-f-]{36})$/i.exec(row.actionUrl ?? "")?.[1]?.toLowerCase() ?? "";
  const reminders = rows.filter((row) => REMINDER.test(typeOf(row)));
  if (reminders.length === 0) return rows;
  const open = await remindedEventsOpen(sc, viewerId, [...new Set(reminders.map(eventOf).filter(Boolean))]) ?? new Set<string>();
  return rows.map((row) => (!REMINDER.test(typeOf(row)) || open.has(eventOf(row)) ? row
    : { ...row, title: tr(locale, "nudges.closedReminderTitle"), body: tr(locale, "nudges.closedReminderBody"), actionUrl: null }));
}

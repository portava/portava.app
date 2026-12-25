/**
 * The place where the two people of a Buddy booking meet, for a booking that is
 * not an exact appointment (those take it from the reviewed offer).
 *
 * It was asked for at the checkout, sent, and stored nowhere, so nobody could read
 * it afterwards. It is kept in `rab_meeting_label` now, the column that the exact
 * appointments have for it (4202). The database asks nothing of that column in a
 * booking without a quote version. A layover booking has the place in the first line
 * of its notes, because its database function (3894) takes only the older columns.
 *
 * A database without 4202, as production still is, takes the booking without the
 * place. The answer then has no `meetingPlace`, and the app says so to the traveller.
 */
import { lacks4202 } from "./rentBuddySessionNow.js";

/** As long as the place of an exact appointment may be. */
export const LONGEST_PLACE = 400;

/** What a request says about the place, or null. An older app can send a kind of place (`{ type }`) and no name. */
export function placeIn(meetupLocation: unknown): string | null {
  return typeof meetupLocation === "string" && meetupLocation.trim() ? meetupLocation.trim() : null;
}

/** Stores a booking with its place, and without it only where the database has no column for one. */
export async function insertWithPlace(
  place: string | null, insert: (columns: { rab_meeting_label?: string }) => PromiseLike<{ data: any; error: any }>,
): Promise<{ data: any; error: any }> {
  if (!place) return insert({});
  const stored = await insert({ rab_meeting_label: place });
  return stored.error && lacks4202(stored.error) ? insert({}) : stored;
}

const LAYOVER_PLACE = "Public meeting place: ";
export const layoverNotes = (place: unknown, notes: unknown): string => `${LAYOVER_PLACE}${place}\n${typeof notes === "string" ? notes : ""}`;

/** Where the two meet, from a booking's row. Undefined: it is not known. */
export function placeOf(row: { rab_meeting_label?: string | null; category?: string | null; notes?: string | null }): string | undefined {
  if (row.rab_meeting_label) return row.rab_meeting_label;
  if (row.category !== "layover" || !row.notes?.startsWith(LAYOVER_PLACE)) return undefined;
  return row.notes.slice(LAYOVER_PLACE.length).split("\n", 1)[0]!.trim() || undefined;
}

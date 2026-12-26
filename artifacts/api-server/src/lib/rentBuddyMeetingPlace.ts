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
import { isPrivatePlace as saysPrivate } from "./rentBuddyPublicPlace.js";
import { lacks4202 } from "./rentBuddySessionNow.js";

/** As long as the place of an exact appointment may be. */
export const LONGEST_PLACE = 400;

/** What a request says about the place, or null. An older app can send a kind of place (`{ type }`) and no name. */
export function placeIn(meetupLocation: unknown): string | null {
  return typeof meetupLocation === "string" && meetupLocation.trim() ? meetupLocation.trim().replace(/\s+/g, " ") : null;
}

/**
 * Stores a booking with its place, and without it only where the database has no column for one. Our own
 * client asks the migration ledger about that column before it sends anything: when the ledger could not
 * be read, nothing was stored, so it is tried once more before the place is given up. The answer to the
 * traveller names the place that was stored, and the checkout says so when there is none.
 */
export async function insertWithPlace(
  place: string | null, insert: (columns: { rab_meeting_label?: string }) => PromiseLike<{ data: any; error: any }>,
): Promise<{ data: any; error: any }> {
  if (!place) return insert({});
  let stored = await insert({ rab_meeting_label: place });
  if (stored.error?.code === "SCHEMA_UNKNOWN") stored = await insert({ rab_meeting_label: place });
  return stored.error && lacks4202(stored.error) ? insert({}) : stored;
}

/** A room or a home, as far as the words say it. For a layover more words count, as at its checkout. */
export function isPrivatePlace(place: unknown, category?: string | null): boolean {
  return saysPrivate(place) || (category === "layover" && typeof place === "string" && /\b(private|apartment|bedroom|home|residence)\b/i.test(place));
}

type PlaceRow = { rab_meeting_label?: string | null; category?: string | null; notes?: string | null; city?: string | null };
const LAYOVER_PLACE = "Public meeting place: ";
export const layoverNotes = (place: unknown, notes: unknown): string => `${LAYOVER_PLACE}${place}\n${typeof notes === "string" ? notes : ""}`;

/** Where the two meet, from a booking's row. Undefined: it is not known. */
export function placeOf(row: PlaceRow): string | undefined {
  if (row.rab_meeting_label) return row.rab_meeting_label;
  if (row.category !== "layover" || !row.notes?.startsWith(LAYOVER_PLACE)) return undefined;
  return row.notes.slice(LAYOVER_PLACE.length).split("\n", 1)[0]!.trim() || undefined;
}

/**
 * The other place that a suggestion names, or null when it names none. An app up to
 * December 2026 sends the city of the booking with every suggestion, because its form
 * began with it: that is nobody's idea of a meeting place.
 */
export function otherPlace(row: PlaceRow, proposedLocation: unknown): string | null {
  const place = placeIn(proposedLocation), same = (other?: string | null) => !!other && other.trim().toLowerCase() === place?.toLowerCase();
  return !place || same(row.city) || same(placeOf(row)) ? null : place;
}

/** What is written when the two have agreed on another place: where `placeOf` reads it. */
export function placeChange(row: PlaceRow, place: string): { notes: string } | { rab_meeting_label: string } {
  if (row.category !== "layover" || !row.notes?.startsWith(LAYOVER_PLACE)) return { rab_meeting_label: place };
  return { notes: layoverNotes(place, row.notes.split("\n").slice(1).join("\n")) };
}

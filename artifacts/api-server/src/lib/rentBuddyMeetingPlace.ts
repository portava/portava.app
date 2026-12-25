/**
 * Where the two people of a Rent-a-Buddy booking meet, in the words of the
 * traveller who chose it.
 *
 * It is kept in rent_buddy_bookings.rab_meeting_label. The rules for an exact
 * appointment (4202 and later) start from rab_quote_version, rab_request_id or
 * rab_rescue_of and never from this column, so an ordinary booking may carry a
 * place without becoming an appointment.
 *
 * Two kinds of booking keep it as the first line of `notes` instead:
 *   - a layover, whose database function (3894) writes a fixed list of columns;
 *   - any booking made on a database that does not have the column yet.
 * bookingPlace() reads both, so no reader has to know which one it was.
 */
import { isMissingColumnError } from "./capability/schemaCapability.js";
import { storable } from "./rentBuddyDistress.js";

const LINE = "Public meeting place: ";

/** What the traveller sent, on one line. Null when it is not a text or says nothing. */
export function chosenMeetingPlace(value: unknown): string | null {
  return typeof value === "string" ? storable(value).replace(/\s+/g, " ").trim() || null : null;
}

/** The notes with the place in front of them, for a booking that cannot keep it in the column. */
export function notesWithMeetingPlace(place: string | null, notes: unknown): string | null {
  const own = typeof notes === "string" ? notes : null;
  return place ? `${LINE}${place}\n${own ?? ""}` : own;
}

/** The place and the traveller's own notes, apart. `meetingPlace` is left out when none was stored. */
export function bookingPlace(row: { rab_meeting_label?: string | null; notes?: string | null }): { meetingPlace?: string; notes: string | null } {
  const notes = row.notes ?? null;
  if (row.rab_meeting_label) return { meetingPlace: row.rab_meeting_label, notes };
  if (!notes?.startsWith(LINE)) return { notes };
  const [first, ...own] = notes.slice(LINE.length).split("\n");
  return { ...(first ? { meetingPlace: first } : {}), notes: own.join("\n") || null };
}

/**
 * Insert a booking together with its place. `insert` gets the columns that hold
 * the place and the notes, and spreads them into its row. A database without
 * the column refuses the whole statement and stores nothing, so the booking is
 * then sent a second time with the place in its notes. For a booking without a
 * place, or with a label of its own (an exact appointment), pass null.
 */
export async function insertWithMeetingPlace<Reply extends { data?: any; error: any }>(
  place: string | null,
  notes: string | null | undefined,
  insert: (kept: { rab_meeting_label?: string; notes: string | null }) => PromiseLike<Reply>,
): Promise<Reply> {
  const own = notes ?? null;
  if (!place) return insert({ notes: own });
  const stored = await insert({ rab_meeting_label: place, notes: own });
  const noColumn = isMissingColumnError(stored.error) && String(stored.error.message).includes("rab_meeting_label");
  return noColumn ? insert({ notes: notesWithMeetingPlace(place, own) }) : stored;
}

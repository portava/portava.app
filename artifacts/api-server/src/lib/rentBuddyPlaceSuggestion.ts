/**
 * Another meeting place for an ordinary Rent-a-Buddy booking: one of its two
 * people suggests it, and it counts once the other one accepts.
 *
 * A suggestion is a row of buddy_booking_change_requests with the change_field
 * below. That column is plain text without a list of allowed values, and
 * rab_suggest_booking_changes (4372) stores the changes it is given, so this
 * needs no migration. An accepted place goes where the place of a booking is
 * kept, rent_buddy_bookings.rab_meeting_label (lib/rentBuddyMeetingPlace.ts).
 *
 * The row is the only place where a suggested place stands. It goes when the
 * traveller or the person who suggested it deletes the account
 * (lib/deletion/proposals/bookings.ts), so the history of the booking does not
 * name it. The place that counts now is read from the booking when a suggestion
 * is shown, and not copied into the row.
 */
import { bookingPlace, chosenMeetingPlace } from "./rentBuddyMeetingPlace.js";
import { isPrivateLocation } from "./rentaBuddyScanner.js";

export const MEETING_PLACE_FIELD = "meeting_place";
/** The longest place an exact appointment takes (POST /rent-a-buddy/bookings). */
const LONGEST_PLACE = 400;

/** The columns of rent_buddy_bookings that are read here. */
interface BookingRow {
  city?: string | null;
  category?: string | null;
  notes?: string | null;
  rab_meeting_label?: string | null;
  rab_quote_version?: number | null;
}
export interface PlaceRefusal { status: 400 | 409; body: { error: string; message: string } }

const sameWords = (a: string, b: string | null | undefined) => a.toLowerCase() === (b ?? "").trim().toLowerCase();

/**
 * The place in a suggestion, or null when it changes nothing: no words, the place
 * of now, or only the city. Older apps filled the field with the city and sent it
 * along with every suggested date.
 */
export function suggestedPlace(booking: BookingRow, sent: unknown): string | null {
  const place = chosenMeetingPlace(sent);
  return !place || sameWords(place, booking.city) || sameWords(place, bookingPlace(booking).meetingPlace) ? null : place;
}

/** Why this place cannot be the meeting place of this booking. Asked when it is suggested and again when it is accepted. */
export function placeRefusal(booking: BookingRow, place: unknown): PlaceRefusal | null {
  const refuse = (status: 400 | 409, error: string, message: string): PlaceRefusal => ({ status, body: { error, message } });
  if (booking.rab_quote_version != null) {
    return refuse(409, "appointment_review_required", "The meeting place is part of the agreed offer. Request a new offer to change it.");
  }
  // As for every change of a layover booking but its times (3894, revalidateLayoverBuddyBooking).
  if (booking.category === "layover") {
    return refuse(409, "layover_checkout_required", "The meeting place of a layover booking can only be chosen when it is booked.");
  }
  if (typeof place !== "string" || !place || place.length > LONGEST_PLACE) {
    return refuse(400, "invalid_payload", `A meeting place is a text of at most ${LONGEST_PLACE} characters.`);
  }
  if (isPrivateLocation(place)) {
    return refuse(400, "invalid_location", "Meetups must start at a public location (venue entrance, hotel lobby, landmark, etc.). Private rooms and homes are not allowed.");
  }
  return null;
}

/** What an accepted place changes on the booking. An earlier place in front of the notes goes, or both people would read two. */
export function placePatch(booking: BookingRow, place: string): { rab_meeting_label: string; notes?: string | null } {
  const { notes } = bookingPlace(booking);
  return { rab_meeting_label: place, ...(notes === (booking.notes ?? null) ? {} : { notes }) };
}

/** The present value that is shown beside a suggestion. An answered one has none: the place of now may be the one it brought. */
export function shownCurrentValue(change: { change_field: string; status: string; current_value?: Record<string, unknown> | null }, booking: BookingRow): Record<string, unknown> {
  if (change.change_field !== MEETING_PLACE_FIELD) return change.current_value ?? {};
  return change.status === "pending" ? { [MEETING_PLACE_FIELD]: bookingPlace(booking).meetingPlace ?? null } : {};
}

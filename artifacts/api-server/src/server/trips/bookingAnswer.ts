/**
 * What of a booking (`trip_reservations`) leaves the server, and for whom. Every route that answers with one goes
 * through here: the row itself holds more than anybody but its owner may read, and more than the app needs.
 *
 *   the pasted confirmation (`raw_text`)     nobody, its owner included
 *   the program's reading of it              only the texts of its times: they tell the app whether an hour was written
 *     (`extraction`)                         with an offset. A text that is no time goes as "?".
 *   the booking code (`confirmation_ref`)    its owner. With the code and a name an airline lets anybody change a flight.
 *   a booking that waits for confirmation,   its owner
 *     or was dismissed
 *   a booking across a block                 nobody: the list only says that there are more
 *
 * A column that is added later stays on the server until it is named here.
 */
import { digits, readTimeText, storedMs } from "../../domain/trips/services/PlanItemTime.js";
import type { BookingSideEffects } from "../../domain/trips/services/TripImpactPreview.js";
import { bookingStands, DEADLINES_UNREAD, type ReadinessItem } from "../../domain/trips/services/tripReadiness.js";
import { identityWithheldAcrossBlocks } from "../../services/telegraph/identityAcrossBlocks.js";
import { RESERVATION_TYPES } from "./integrationAdapters/reservationExtract.js";
import { withBookingTimes } from "./planItemTimes.js";

type Booking = Record<string, any>;

const ANSWERED = [
  "id", "trip_id", "user_id", "type", "title", "starts_at", "ends_at", "location_name", "cancellation_deadline_at",
  "extraction_confidence", "status", "created_from", "created_at", "updated_at", "version", "cancelled_at",
  "timeZone", "tripZones", // withBookingZones
] as const;

const isTheirs = (viewerId: string, booking: Booking): boolean => booking.user_id === viewerId;

/** Waiting for its owner's confirmation, or dismissed by them: nothing the others were told of. */
export const isUnsettledBooking = (booking: Booking): boolean => booking.status === "pending_confirm" || booking.status === "dismissed";

const isTold = (viewerId: string, booking: Booking): boolean => isTheirs(viewerId, booking) || !isUnsettledBooking(booking);

function timesOf(extraction: unknown): Record<string, string | null> | null {
  if (!extraction || typeof extraction !== "object") return null; // the app has to know that no text is left
  const read = extraction as Record<string, unknown>;
  const text = (value: unknown) => (typeof value !== "string" || !value ? null : readTimeText(value) ? value : "?");
  return {
    startsAt: text(read.startsAt), endsAt: text(read.endsAt), cancellationDeadlineAt: text(read.cancellationDeadlineAt),
    ...((RESERVATION_TYPES as readonly unknown[]).includes(read.type) ? { type: read.type as string } : {}),
  };
}

/** The booking as this person may read it. */
export function bookingAnswer(viewerId: string, booking: Booking): Booking {
  return {
    ...Object.fromEntries(ANSWERED.filter((key) => booking[key] !== undefined).map((key) => [key, booking[key]])),
    ...(booking.extraction === undefined ? {} : { extraction: timesOf(booking.extraction) }),
    ...(booking.confirmation_ref === undefined ? {} : { confirmation_ref: isTheirs(viewerId, booking) ? booking.confirmation_ref : null }),
  };
}

/** May this person open one booking by its id? What the list keeps from them does not open here either, for no change and nobody's role. */
export async function bookingOpens(sc: unknown, viewerId: string, booking: Booking): Promise<"open" | "closed" | "unchecked"> {
  if (!isTold(viewerId, booking)) return "closed";
  const across = await identityWithheldAcrossBlocks(sc, viewerId, [booking.user_id]);
  return !across.withhold(booking.user_id) ? "open" : across.unreadable ? "unchecked" : "closed";
}

export interface OpenBookings<T> {
  open: T[];
  /** Why some of the others' bookings are missing. "unchecked": the blocks could not be read, so all of them are. */
  notShown: "more" | "unchecked" | null;
}

/**
 * The readiness items are stored once for the whole trip, with the title and the hour of a booking whose free
 * cancellation ends soon. These are the items for one person, by the bookings as they are now: one that is gone, dismissed
 * or cancelled since, and one that the list does not show them (they could do nothing about it) are left out. When the
 * bookings or the blocks cannot be read, one line says that the deadlines could not be checked.
 */
export async function readinessItemsFor(sc: any, tripId: string, viewerId: string, items: ReadinessItem[]): Promise<ReadinessItem[]> {
  const bookingOf = (item: ReadinessItem) => (typeof item.actionRef?.reservationId === "string" ? item.actionRef.reservationId : null);
  const ids = [...new Set(items.map(bookingOf).filter((id): id is string => id !== null))];
  if (ids.length === 0) return items;
  const { data, error } = await sc.from("trip_reservations").select("id, user_id, status").eq("trip_id", tripId).in("id", ids);
  const { open, notShown } = error ? { open: [], notShown: "unchecked" } : await openBookings(sc, viewerId, ((data ?? []) as Booking[]).filter(bookingStands));
  const shown = new Set(open.map((b) => String(b.id)));
  const told = items.filter((item) => { const booking = bookingOf(item); return booking === null || shown.has(booking); });
  if (notShown === "unchecked") return [...told, { ...DEADLINES_UNREAD, computedAt: items[0]!.computedAt }];
  return told.length === items.length ? items : told;
}

/** Bookings linked from other trips, as this person may know of them and with the hours as they were booked. Null: not readable. */
export async function linkedBookings(sc: any, viewerId: string, links: ReadonlyArray<{ id: string }>): Promise<{ links: Booking[]; notShown: OpenBookings<Booking>["notShown"] } | null> {
  if (links.length === 0) return { links: [], notShown: null };
  const { data, error } = await sc.from("trip_reservations").select("id, trip_id, user_id, status, type, starts_at, ends_at, extraction, created_from").in("id", links.map(({ id }) => id));
  if (error || !Array.isArray(data)) return null;
  const { open, notShown } = await openBookings(sc, viewerId, data as Booking[]);
  const trips = [...new Set(open.map((b) => String(b.trip_id)))];
  const timed = new Map((await Promise.all(trips.map((trip) => withBookingTimes(sc, trip, open.filter((b) => b.trip_id === trip))))).flat().map((b) => [b.id, b]));
  return {
    links: links.filter(({ id }) => timed.has(id)).map((link) => {
      const b = timed.get(link.id)!;
      const booked = (kind: string, stored: unknown): string | null => {
        const ms = storedMs(stored);
        return ms === null || kind === "moment" ? null : digits(ms).slice(0, kind === "day" ? 10 : 19); // an exact time is in the link already
      };
      return { ...link, shownStart: booked(b.plan_time.kind, b.starts_at), shownEnd: booked(b.plan_time.endKind, b.ends_at) };
    }), notShown,
  };
}

/** What a stored proposal says of the bookings it puts at risk. The whole crew reads it, so it names none of them. */
export function sideEffectsForCrew(effects: BookingSideEffects): Omit<BookingSideEffects, "bookingsAtRisk" | "cancellationDeadline"> & { bookingsAtRisk: Array<Pick<BookingSideEffects["bookingsAtRisk"][number], "reservationId" | "why">> } {
  const { bookingsAtRisk, cancellationDeadline: hour, ...rest } = effects;
  return { ...rest, explanation: rest.explanation.filter((line) => !hour || !line.includes(hour)), bookingsAtRisk: bookingsAtRisk.map(({ reservationId, why }) => ({ reservationId, why })) };
}

/** The bookings of a trip that this person may know of. The rows need `user_id` and `status`. */
export async function openBookings<T extends Booking>(sc: unknown, viewerId: string, bookings: readonly T[]): Promise<OpenBookings<T>> {
  const told = bookings.filter((b) => isTold(viewerId, b));
  const across = await identityWithheldAcrossBlocks(sc, viewerId, told.map((b) => b.user_id));
  const open = told.filter((b) => typeof b.user_id === "string" && !across.withhold(b.user_id));
  return { open, notShown: open.length === told.length ? null : across.unreadable ? "unchecked" : "more" };
}

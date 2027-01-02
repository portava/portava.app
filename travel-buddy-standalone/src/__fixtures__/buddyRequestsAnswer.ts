/**
 * What GET /api/rent-a-buddy/me/requests answers for a Buddy's bookings, for the app's tests.
 *
 * It is not a guess: artifacts/api-server/src/test/rentBuddySafetyBookingContract.test.ts writes the same bookings into a
 * database double, asks the real router, and fails when the two answers differ in any booking or in its order. Until
 * 2026-12-23 the stand-ins of the app returned running sessions, which the real server left out of this list.
 */
import { endedAt, isOfNow, pickSafetyBooking, rankSafetyBookings, type SafetyBookingKind } from '../services/rentABuddySafetyBooking.ts';

export interface BuddyRequestRow {
  id: string;
  status: string;
  bookingDate: string;
  startTime: string | null;
  durationH: number;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  /** Only where a test needs them. */
  confirmedAt?: string | null;
  cancelledAt?: string | null;
  travelerId: string;
  /** In the profile of the traveller. */
  travelerName: string | null;
}

export const ALL_BOOKING_STATUSES = [
  'pending', 'requested', 'confirmed', 'scheduled', 'in_progress', 'completed_pending_traveler_confirmation', 'completed',
  'cancelled', 'cancelled_by_traveler', 'cancelled_by_buddy', 'declined', 'disputed', 'expired', 'no_show_pending',
] as const;

const HOUR = 3_600_000;
const OPEN = ['pending', 'requested', 'confirmed', 'scheduled', 'in_progress', 'no_show_pending'];
const ENDED = ['completed_pending_traveler_confirmation', 'completed', 'disputed'];
const CANCELLED = ['cancelled', 'cancelled_by_traveler', 'cancelled_by_buddy'];

const away = (b: BuddyRequestRow, nowMs: number) => Math.abs(Date.parse(`${b.bookingDate}T${b.startTime ?? '00:00:00'}`) - nowMs);

const day = (nowMs: number, days: number) => new Date(nowMs + days * 24 * HOUR).toISOString().slice(0, 10);

/** `knowsOld`: the app asks for old sessions that were never closed too (?old=1), as every app that knows the rule does. */
export function buddyRequestsAnswer(bookings: readonly BuddyRequestRow[], nowMs: number, knowsOld = true): { requests: BuddyRequestRow[] } {
  const there = [
    ...bookings.filter((b) => OPEN.includes(b.status)),
    ...bookings.filter((b) => ENDED.includes(b.status) && b.startedAt !== null && Date.parse(b.startedAt) >= nowMs - 48 * HOUR),
    // A no-show report that nobody answered: a dispute about a booking that nobody started.
    ...bookings.filter((b) => b.status === 'disputed' && b.startedAt === null && b.bookingDate >= day(nowMs, -3) && b.bookingDate <= day(nowMs, 2)),
    ...bookings.filter((b) => knowsOld && CANCELLED.includes(b.status) && !!b.confirmedAt && Date.parse(b.cancelledAt ?? '') >= nowMs - 4 * HOUR),
  ];
  const placed = rankSafetyBookings(there, nowMs);
  const other = placed.some(({ booking, kind }) => ['running', 'now', 'near'].includes(kind) && ['in_progress', 'scheduled'].includes(booking.status));
  const rest = there.filter((b) => !placed.some(({ booking }) => booking === b)).sort((a, b) => away(a, nowMs) - away(b, nowMs));
  const list = [...placed.filter(({ kind }) => knowsOld || !other || kind !== 'open').map(({ booking }) => booking), ...rest];
  // The Buddy does not learn from this list who asks before they have accepted.
  return { requests: list.map((b) => (['pending', 'requested'].includes(b.status) ? { ...b, travelerName: null } : b)) };
}

/** What POST /api/rent-a-buddy/safety/alert answers the Buddy as `about` when the bookings can be read. The same test compares it with the router. */
export function safetyAlertAbout(bookings: readonly BuddyRequestRow[], nowMs: number, press: { bookingId?: string | null; guessed?: boolean }) {
  const ranked = rankSafetyBookings(bookings, nowMs).filter(({ kind }) => kind !== 'next'), found = pickSafetyBooking(bookings.filter((b) => ranked.some((r) => r.booking === b)), nowMs);
  const own = bookings.find((b) => b.id === press.bookingId), kind = (own && rankSafetyBookings([own], nowMs)[0]?.kind) ?? null, chosen = !!own && !press.guessed;
  const keeps = chosen || (!!own && !CANCELLED.includes(own.status) && ((!!kind && isOfNow(kind)) || !(found && isOfNow(found.kind))));
  const first: { booking: BuddyRequestRow; kind: SafetyBookingKind | null } | null = keeps ? { booking: own!, kind } : found;
  const others = chosen ? ranked.filter((r) => r.booking !== own && isOfNow(r.kind)) : first && first.booking === found?.booking ? found.others : ranked.filter((r) => r.booking !== first?.booking);
  const say = ({ booking: b, kind: place }: { booking: BuddyRequestRow; kind: SafetyBookingKind | null }) => ({
    bookingId: b.id, kind: place, status: b.status, date: b.bookingDate, startTime: b.startTime, endedAt: endedAt(b), person: ['pending', 'requested'].includes(b.status) ? null : b.travelerName,
  });
  return { ...(first ? say(first) : { bookingId: null }), certain: chosen || (!!first?.kind && isOfNow(first.kind) && others.length === 0), others: others.map(say) };
}

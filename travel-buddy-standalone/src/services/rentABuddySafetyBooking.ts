/**
 * Which booking an emergency alert, a report, an early end or a cash flag is about, when nobody has chosen one.
 *
 * THE RULE. The server has the same one (api-server/src/lib/rentBuddySessionNow.ts), and its test
 * rentBuddySafetyBookingContract.test.ts compares the two over every status, time and pair of bookings.
 *
 * "Now" is a matter of time, not only of status. From the most to the least plausible:
 *   running  it was really started and has no real end, also when it is disputed or its cash was flagged since; and its
 *            length (added time is part of it) plus 4 hours has not passed since the start. IN TIME it is only while it
 *            is in progress and neither its length nor its booked time is over;
 *   now      it was accepted, nobody pressed Start, and its booked time contains now; also when a no-show was reported and
 *            has become a dispute since;
 *   ended    it ended less than 30 minutes ago. Without a stored end it ended at its last change, and never later than
 *            its length after the start: a decision of today does not make yesterday's session one that has just ended. Nor
 *            does End pressed more than 4 hours after that: it ended at its length then;
 *            — these three are the MEETINGS OF NOW —
 *   near     it was accepted, not started, and it begins within 2 hours, or its booked time ended less than 4 hours ago;
 *   today    it ended less than 24 hours ago;
 *   open     it was started and never closed, and all that time has passed: an old session, and named as that;
 *   cancelled  it had been accepted, was cancelled less than 4 hours ago, and its booked time contains now: the two can be
 *            together all the same. It is never named by itself, only offered;
 *   next     it was accepted and begins later. Nobody has met yet, so an alert never names it by itself.
 * Everything else is nothing: not accepted, cancelled for longer, declined, expired, never started on an earlier day, over for long.
 * Of two in one place, the one started or ended last, or the one nearest to its booked time, or the earliest one.
 *
 * It is CERTAIN only when nothing else is plausible: exactly one meeting of now is there, and, unless that one is
 * running in time, no other is near or cancelled, and none ended after that one was to be over.
 *
 * Kept free of imports, so that the server's test can run it.
 */
import { formatDate, formatTime } from '../i18n/format.ts'; import { showClock } from '../lib/meetupTime.ts'; import { tr } from '../i18n/index.ts'; export interface SafetyListBooking {
  id: string;
  status: string;
  bookingDate: string;
  startTime?: string | null;
  durationH?: number;
  /** With a time zone, where the server knows it. */
  startsAt?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  updatedAt?: string | null;
  confirmedAt?: string | null;
  cancelledAt?: string | null;
  /** Null when the server could not read it. */
  travelerName?: string | null;
}

export const SAFETY_PLACES = ['running', 'now', 'ended', 'near', 'today', 'open', 'cancelled', 'next'] as const;
export type SafetyBookingKind = (typeof SAFETY_PLACES)[number];
export interface SafetyBooking<B extends SafetyListBooking = SafetyListBooking> { booking: B; kind: SafetyBookingKind }
/** `others`: the meetings that are plausible too. */
export interface SafetyChoice<B extends SafetyListBooking = SafetyListBooking> extends SafetyBooking<B> { certain: boolean; others: SafetyBooking<B>[] }

const HOUR = 3_600_000;
const JUST_ENDED_MS = HOUR / 2, TODAY_MS = 24 * HOUR, BEFORE_START_MS = 2 * HOUR, MARGIN_MS = 4 * HOUR;
const ENDED = ['completed_pending_traveler_confirmation', 'completed'];
/** `disputed` only without a start and an end: a no-show report that nobody answered. */
const ACCEPTED = ['scheduled', 'confirmed', 'no_show_pending', 'disputed'];
const CANCELLED = ['cancelled', 'cancelled_by_traveler', 'cancelled_by_buddy'];
/** The first of two times that are known; NaN when neither is. */
const earlier = (a: number, b: number) => (Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.min(a, b));

/** The times of a booking in milliseconds, NaN when not known. `from` and `to`: the earliest and the latest the booked start can be. */
interface Times { status: string; from: number; to: number; length: number; started: number; ended: number; /** Of a booking that had been accepted. */ cancelled: number }
function timesOf(b: SafetyListBooking): Times {
  // Without a time zone it is on the clock of this phone, which is where the meeting is. Without an hour it is any time of the day.
  const from = Date.parse(b.startsAt ?? `${b.bookingDate}T${b.startTime ? b.startTime.slice(0, 5) : '00:00'}:00`);
  const length = (b.durationH || 0) * HOUR, started = Date.parse(b.startedAt ?? ''), planned = started + length, pressed = Date.parse(b.completedAt ?? '');
  return {
    status: b.status, from, to: from + (b.startsAt || b.startTime ? 0 : 24 * HOUR), length, started,
    ended: b.completedAt ? (pressed > planned + MARGIN_MS ? planned : pressed) : ENDED.includes(b.status) ? earlier(Date.parse(b.updatedAt ?? ''), planned) : NaN,
    cancelled: CANCELLED.includes(b.status) && b.confirmedAt ? Date.parse(b.cancelledAt ?? '') : NaN,
  };
}

/** The place in the rule, and the order inside it: the smallest number first. */
function placeOf(b: Times, now: number): [SafetyBookingKind, number] | null {
  const over = (end: number): [SafetyBookingKind, number] | null => (now - end < JUST_ENDED_MS ? ['ended', -end] : now - end < TODAY_MS ? ['today', -end] : null);
  if (ENDED.includes(b.status) || (b.status === 'disputed' && !Number.isNaN(b.ended))) return over(b.ended);
  // Reported as a no-show after it was started: like a dispute without an end.
  if (b.status === 'in_progress' || (['disputed', 'no_show_pending'].includes(b.status) && !Number.isNaN(b.started))) {
    const began = Number.isNaN(b.started) ? b.to : b.started, end = began + b.length;
    if (now < end + MARGIN_MS) return ['running', -began];
    return b.status === 'in_progress' ? ['open', -began || 0] : now - end < TODAY_MS ? ['today', -end] : null;
  }
  const inBookedTime = now >= b.to && now < b.from + b.length;
  if (now - b.cancelled < MARGIN_MS && inBookedTime) return ['cancelled', -b.to];
  if (!ACCEPTED.includes(b.status) || Number.isNaN(b.from)) return null;
  if (inBookedTime) return ['now', -b.to];
  if (now > b.from - BEFORE_START_MS && now < b.to + b.length + MARGIN_MS) return ['near', Math.max(0, b.from - now, now - b.to - b.length)];
  return b.from > now ? ['next', b.from] : null;
}

/** A running session was to be over at the end of its length or of its booked time. Past that it no longer pushes another meeting aside. */
const dueAt = (b: Times): number => Math.min(Number.isNaN(b.started) ? b.to : b.started, b.to) + b.length;
/** When End was pressed, unless that was so late that it says nothing about the end. */
export const endedAt = (booking: SafetyListBooking): string | null => (booking.completedAt && timesOf(booking).ended === Date.parse(booking.completedAt) ? booking.completedAt : null);

/** Every booking that has a place, the most plausible first. */
export const rankSafetyBookings = <B extends SafetyListBooking>(bookings: readonly B[], nowMs: number): SafetyBooking<B>[] =>
  ranked(bookings, nowMs).map(({ booking, kind }) => ({ booking, kind }));
/** `over`: when a running one was to be over, and when one of today ended. */
function ranked<B extends SafetyListBooking>(bookings: readonly B[], nowMs: number): Array<SafetyBooking<B> & { over: number }> {
  return bookings.flatMap((booking) => {
    const times = timesOf(booking), place = placeOf(times, nowMs);
    return place ? [{ booking, kind: place[0], order: place[1], from: times.from || 0, over: place[0] === 'running' ? dueAt(times) : place[0] === 'today' ? -place[1] : NaN }] : [];
  }).sort((x, y) => SAFETY_PLACES.indexOf(x.kind) - SAFETY_PLACES.indexOf(y.kind) || x.order - y.order || x.from - y.from || (x.booking.id < y.booking.id ? -1 : 1))
    .map(({ booking, kind, over }) => ({ booking, kind, over }));
}

/** A meeting of now, as the rule has it. */
export const isOfNow = (kind: SafetyBookingKind): boolean => kind === 'running' || kind === 'now' || kind === 'ended';

/** The booking of now, by the rule. Null: there is none. One that was cancelled is only among `others`, and with null in the list alone. */
export function pickSafetyBooking<B extends SafetyListBooking>(bookings: readonly B[], nowMs: number): SafetyChoice<B> | null {
  const all = ranked(bookings, nowMs), first = all.find(({ kind }) => kind !== 'cancelled');
  if (!first) return null;
  const alone = first.kind === 'running' && first.booking.status === 'in_progress' && nowMs < first.over;
  // Ended after the first one was to be over: somebody who forgot to press End can have been with that person since.
  const since = (b: { kind: SafetyBookingKind; over: number }) => b.kind === 'today' && first.kind === 'running' && b.over >= first.over;
  const others = all.filter((b) => b !== first
    && (isOfNow(b.kind) || (['near', 'cancelled'].includes(b.kind) && !alone) || (['today', 'open'].includes(b.kind) && !isOfNow(first.kind)) || since(b)));
  return { booking: first.booking, kind: first.kind, certain: isOfNow(first.kind) && others.length === 0, others: others.map(({ booking, kind }) => ({ booking, kind })) };
}

/** The session took place, or is taking place. */
export const hasBegun = (b: NamedBooking): boolean => b.kind !== null && ['running', 'ended', 'today', 'open'].includes(b.kind);
/** A booking that is shown or chosen. `kind` null: it has no place in the rule. */
export interface NamedBooking { booking: SafetyListBooking; kind: SafetyBookingKind | null }

/** "with Ana on 10 October 2026", and with an hour "with Ana on 10 October 2026 at 2:00 PM" */
export function whoAndWhen(booking: SafetyListBooking, hour?: string | null): string {
  const name = booking.travelerName || tr('buddy.somebodyWhoseNameWeCouldNotLoad'), day = dayOf(booking.bookingDate); return hour ? tr('buddy.withPersonOnDayAt', { name, day, time: showClock(hour.slice(0, 5), 'numeric') }) : tr('buddy.withPersonOnDay', { name, day });
}
export function dayOf(date: string): string {
  const day = new Date(`${date}T12:00:00`);
  return Number.isNaN(day.getTime()) ? date : formatDate(day, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** "your session with Ana on 10 October 2026, which is running now". Always the person, the date and what it is. */
export function describeSafetyBooking({ booking, kind }: NamedBooking): string {
  if (!kind) return tr('buddy.yourBooking', { whoAndWhen: whoAndWhen(booking) });
  const about = whoAndWhen(booking), withHour = { about: whoAndWhen(booking, booking.startTime) };
  if (kind === 'open') return tr('buddy.yourSessionWhichNeverClosed', { about });
  if (kind === 'running') return booking.status === 'disputed' ? tr('buddy.yourSessionDisputeOpenNoEnd', { about }) : booking.status === 'no_show_pending' ? tr('buddy.yourSessionNoShowReported', { about }) : tr('buddy.yourSessionRunningNow', { about });
  if (kind === 'ended' || kind === 'today') {
    const end = endedAt(booking);
    return end ? tr('buddy.yourSessionEndedAt', { about, time: formatTime(end, { hour: '2-digit', minute: '2-digit' }) }) : booking.status === 'disputed' ? tr('buddy.yourSessionDisputeOpen', { about }) : tr('buddy.yourSessionOver', { about });
  }
  if (kind === 'cancelled') return tr('buddy.yourBookingWhichCancelled', withHour);
  if (booking.status === 'no_show_pending') return tr('buddy.yourBookingWhichNoShowReported', { about });
  if (booking.status === 'disputed') return tr('buddy.yourBookingWhichDisputeOpen', withHour);
  return kind === 'next' ? tr('buddy.yourNextBookingWhichHasNotBegun', { about }) : tr('buddy.yourBookingWhichNobodyHasStartedYet', withHour);
}

/** What is true when the server refused to end a session: its status was read again after that (undefined: it could not be). `cancel`: that is done on the page of the booking. */
export function whyNotEnded(status: string | undefined): { title: string; text: string; cancel?: true } {
  if (status === undefined) return { title: tr('buddy.theSessionMayStillOpen'), text: tr('buddy.weCouldNotMakeSureEnded') };
  if (status === 'in_progress') return { title: tr('buddy.theSessionStillOpen'), text: tr('buddy.itCouldNotEndedJustNowPlease') };
  if (ENDED.includes(status)) return { title: tr('buddy.theSessionHasEndedAlready'), text: tr('buddy.itOverBeforeEndedHere') };
  if (CANCELLED.includes(status)) return { title: tr('buddy.nothingToEnd'), text: tr('buddy.thisBookingCancelledAlready') };
  if (status === 'disputed') return { title: tr('buddy.notEndedHere'), text: tr('buddy.aDisputeOpenAboutSessionSoCannot') };
  if (status === 'no_show_pending') return { title: tr('buddy.notEndedHere'), text: tr('buddy.aNoShowReportedBookingSoCannot') };
  if (status === 'scheduled' || status === 'confirmed') return { title: tr('buddy.nothingToEndYet'), text: tr('buddy.theSessionHasNotStartedStillBooked'), cancel: true };
  if (status === 'requested' || status === 'pending') return { title: tr('buddy.nothingToEndYet'), text: tr('buddy.thisBookingHasNotBeenAcceptedCan'), cancel: true };
  return { title: tr('buddy.nothingToEnd'), text: tr('buddy.thisBookingNoLongerOpen') };
}

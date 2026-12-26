/**
 * Rent a Buddy — which lifecycle controls a viewer is offered, per status.
 *
 * Testing mode (lane tm-rab, WP-01 / PLAT-F45): a booking could never be
 * started or completed from the app, because nothing called startBooking,
 * completeBooking or travelerConfirmComplete. The booking screen and the
 * buddy's sessions list now offer those controls, and this module decides
 * WHICH — mirroring the server's own guards, so the app never offers a button
 * the server would answer with 409 `invalid_transition`:
 *
 *   start               buddy, from scheduled / confirmed            (POST /start)
 *   complete            either party, from in_progress               (POST /complete:
 *                       the buddy's completion opens the traveller's confirmation
 *                       window; the traveller's completes directly)
 *   confirm completion  traveller, from completed_pending_traveler_confirmation
 *                                                                     (POST /traveler-confirm)
 *   emergency phrase    traveller only, while in_progress            (POST /safety/emergency-phrase)
 *   check-in            either party, from acceptance through the session
 *   suggest / respond   before the session starts                    (POST /suggest, /respond-change-request)
 *   report a no-show    either party, accepted but never started, once the agreed time has come (POST /no-show);
 *                       after the start the dispute sheet has the same reason
 *
 * The server stays the authority: every control still posts to a route that
 * re-checks party and status. It imports only plain helpers, so it runs under node:test.
 */
import { formatISODay } from '../lib/dateTime/formatters.ts';
import { showClock } from '../lib/meetupTime.ts'; import { meetingPlaceText } from '../lib/rentBuddyPublicZones.ts';

export type BookingParty = 'traveler' | 'buddy';

/** Statuses a booking can be in before it starts (server: UPCOMING_STATUSES). */
const BEFORE_START = new Set(['pending', 'requested', 'confirmed', 'scheduled']);
/** Accepted and not yet started (server: ACCEPTED_STATUSES). */
const ACCEPTED = new Set(['confirmed', 'scheduled']);

const LABELS: Record<string, string> = {
  pending: tr('buddy.requested'),
  requested: tr('buddy.requested'),
  confirmed: tr('buddy.confirmed'),
  scheduled: tr('buddy.confirmed'),
  in_progress: tr('buddy.active'),
  completed_pending_traveler_confirmation: tr('buddy.awaitingConfirmation'),
  completed: tr('buddy.completed'),
  cancelled: tr('buddy.cancelled'),
  cancelled_by_traveler: tr('buddy.cancelledByTraveller'),
  cancelled_by_buddy: tr('buddy.cancelledByBuddy'),
  declined: tr('buddy.declined'),
  disputed: tr('buddy.disputed'),
  expired: tr('buddy.expired'),
  no_show_pending: tr('buddy.noShowReview'),
};

/** A human label for any booking status; an unknown one is de-snake-cased, never shown raw. */
export function bookingStatusLabel(status: string): string {
  const known = LABELS[status];
  if (known) return known;
  const words = codeText(status).trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Which side of the booking the viewer is on. The server has already refused
 * anyone who is neither (GET /bookings/:id is party-only), so a signed-in
 * viewer who is not the traveller is the buddy.
 */
export function bookingParty(
  booking: { travelerId: string },
  viewerUserId: string | null | undefined,
): BookingParty | null {
  if (!viewerUserId) return null;
  return booking.travelerId === viewerUserId ? 'traveler' : 'buddy';
}

export interface LifecycleActions {
  start: boolean;
  complete: boolean;
  confirmCompletion: boolean;
  checkIn: boolean;
  emergencyPhrase: boolean;
  suggestChange: boolean;
  respondToChange: boolean;
  reportNoShow: boolean;
}

export function lifecycleActions(status: string, party: BookingParty | null): LifecycleActions {
  if (!party) {
    return {
      start: false, complete: false, confirmCompletion: false, checkIn: false,
      emergencyPhrase: false, suggestChange: false, respondToChange: false, reportNoShow: false,
    };
  }
  const isBuddy = party === 'buddy';
  const isTraveler = party === 'traveler';
  return {
    start: isBuddy && ACCEPTED.has(status),
    complete: status === 'in_progress',
    confirmCompletion: isTraveler && status === 'completed_pending_traveler_confirmation',
    checkIn: ACCEPTED.has(status) || status === 'in_progress',
    emergencyPhrase: isTraveler && status === 'in_progress',
    suggestChange: BEFORE_START.has(status),
    respondToChange: BEFORE_START.has(status),
    reportNoShow: ACCEPTED.has(status),
  };
}

/** Whether the agreed time has come: the server's instant where it is known, else the booking's day and hour here. No hour agreed: the end of that day. */
export function bookingTimeCame(
  booking: { startsAt?: string | null; bookingDate: string; startTime: string | null }, now: number = Date.now(),
): boolean {
  const at = Date.parse(booking.startsAt || `${booking.bookingDate}T${booking.startTime || '23:59'}`);
  return Number.isFinite(at) && at <= now;
}

// ── Suggested changes ─────────────────────────────────────────────────────────

export interface ChangeRequestLike {
  changeField: string;
  currentValue: Record<string, unknown>;
  proposedValue: Record<string, unknown>;
}

const FIELD_LABEL: Record<string, { label: string; key: string; words: (value: string) => string }> = {
  date: { label: tr('buddy.date'), key: 'date', words: (v) => formatISODay(v, { weekday: 'short', month: 'short', day: 'numeric' }) },
  start_time: { label: tr('buddy.startTime'), key: 'start_time', words: (v) => showClock(v, 'numeric') },
  duration_h: { label: tr('buddy.duration'), key: 'duration_h', words: (v) => formatSpan(v, 'hour') },
  meeting_place: { label: tr('buddy.meetingPlace'), key: 'meeting_place', words: (v) => meetingPlaceText(v) },
  price_usd: { label: tr('buddy.price'), key: 'price_usd', words: (v) => formatUsd(v) },
};

/** "Start time: 10:00 AM → 2:00 PM" — a suggestion in plain words. */
export function describeChangeRequest(cr: ChangeRequestLike): string {
  if (cr.changeField === 'service') return tr('buddy.serviceAnotherPackage'); // the server names it by its id only
  const f = FIELD_LABEL[cr.changeField];
  if (!f) {
    return labelled(bookingStatusLabel(cr.changeField), inOrder(JSON.stringify(cr.currentValue ?? {}), JSON.stringify(cr.proposedValue ?? {})));
  }
  const [from, to] = [cr.currentValue, cr.proposedValue].map((side) => {
    const v = side?.[f.key];
    return v === undefined || v === null || v === '' ? tr('buddy.notSet') : f.words(String(v));
  });
  if (cr.changeField === 'meeting_place' && cr.currentValue?.[f.key] === undefined) return tr('buddy.newMeetingPlaceIs', { place: to }); // null: there is none yet. Not there: the server could not read it
  return labelled(f.label, inOrder(from, to));
}

import { codeText, formatSpan, formatUsd, inOrder, tr, labelled } from '../i18n/index.ts';

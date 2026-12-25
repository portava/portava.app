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
 *
 * The server stays the authority: every control still posts to a route that
 * re-checks party and status. Kept import-free so it runs under node:test.
 */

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
}

export function lifecycleActions(status: string, party: BookingParty | null): LifecycleActions {
  if (!party) {
    return {
      start: false, complete: false, confirmCompletion: false, checkIn: false,
      emergencyPhrase: false, suggestChange: false, respondToChange: false,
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
  };
}

// ── Suggested changes ─────────────────────────────────────────────────────────

export interface ChangeRequestLike {
  changeField: string;
  currentValue: Record<string, unknown>;
  proposedValue: Record<string, unknown>;
}

const FIELD_LABEL: Record<string, { label: string; key: string; shown?: (stored: string) => string }> = {
  date: { label: tr('buddy.date'), key: 'date', shown: formatStoredDay },
  start_time: { label: tr('buddy.startTime'), key: 'start_time', shown: formatStoredClock },
  duration_h: { label: tr('buddy.duration'), key: 'duration_h', shown: (hours) => formatSpan(hours, 'hour') },
  service: { label: tr('buddy.service'), key: 'service_id' },
  price_usd: { label: tr('buddy.price'), key: 'price_usd', shown: formatAmount },
};

function fmt(v: unknown, shown: (stored: string) => string = String): string {
  if (v === undefined || v === null || v === '') return tr('buddy.notSet');
  return shown(String(v));
}

/** "Start time: 10:00 → 14:00" — a suggestion in plain words. */
export function describeChangeRequest(cr: ChangeRequestLike): string {
  const f = FIELD_LABEL[cr.changeField];
  if (!f) {
    return labelled(bookingStatusLabel(cr.changeField), inOrder(JSON.stringify(cr.currentValue ?? {}), JSON.stringify(cr.proposedValue ?? {})));
  }
  return labelled(f.label, inOrder(fmt(cr.currentValue?.[f.key], f.shown), fmt(cr.proposedValue?.[f.key], f.shown)));
}

import { codeText, formatAmount, formatSpan, formatStoredClock, formatStoredDay, inOrder, tr, labelled } from '../i18n/index.ts';

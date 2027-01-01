/**
 * Rent a Buddy — booking refusal classification and human copy.
 *
 * The service layer's apiFetch surfaces the server's error CODE and drops its
 * human-readable `message`. That is fine for genuine failures, but Rent a Buddy
 * is deliberately CLOSED for launch: identity verification and payments are
 * not yet live, there is no override (the old KYC flag is retired), and every
 * booking-creating endpoint answers 503 `verification_unavailable`
 * (api-server/src/lib/rentBuddyKycGate.ts). Without the mapping below, a
 * traveller who has just filled in the whole checkout form is shown an alert
 * reading "verification_unavailable" — a raw enum, framed as a failure they
 * caused.
 *
 * These codes are a STATE of the feature, not a rejection of the request.
 *
 * A THIRD class was added 2026-09-16 (census-trust TV-2a) and the two are not
 * interchangeable: `verification_required` is neither a closed feature nor a
 * failure, it is something the traveller can CLEAR, and it carries the route to
 * the screen that clears it. `classifyBookingRefusal` at the bottom of this file
 * is the single place that decides which of the three a code is.
 *
 * Kept free of imports (no react-native, no supabase) so it can be unit-tested
 * under node:test; re-exported from rentABuddy.ts, which is where callers
 * import it from.
 */
import { errorCopy } from '../lib/errorCopy.ts';

/** Refusal codes meaning "this feature is not open", not "your request was wrong". */
export const BOOKING_UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  'verification_unavailable',
  'feature_disabled',
  'waitlist_only',
  'globally_paused',
  'city_not_launched',
]);

export function isBookingUnavailable(code: string | null | undefined): boolean {
  return typeof code === 'string' && BOOKING_UNAVAILABLE_CODES.has(code);
}

const BOOKING_UNAVAILABLE_COPY: Record<string, string> = {
  // Honest, not coy: name the reason and say plainly that it is not open yet.
  verification_unavailable:
    "Rent a Buddy isn't open yet. We're still setting up identity verification, and we won't take bookings until we can confirm who you're meeting.",
  feature_disabled:
    "Rent a Buddy isn't available yet. We'll open bookings once it's ready.",
  waitlist_only:
    "Rent a Buddy isn't open for bookings in this city yet. Join the waitlist and we'll let you know the moment it is.",
  globally_paused:
    'Rent a Buddy bookings are paused at the moment. Nothing is wrong with your request. Please check back soon.',
  city_not_launched:
    "Rent a Buddy hasn't launched in this city yet. Join the waitlist to hear when it does.",
};

const GENERIC_BOOKING_ERROR =
  "Something went wrong on our side and we couldn't complete that. Please try again.";

// ── The third class: a refusal the traveller can actually clear ──────────────
//
// census-trust TV-2a: *"the server-side gate exists … but a user it refuses is
// given no route to satisfy it."*
//
// `routes/rentABuddyRollout.ts` refuses an MVP-mode booking with
// `verification_required` when the traveller's ID is not verified. That code
// was in NEITHER map above, so `bookingErrorCopy` fell through to
// `GENERIC_BOOKING_ERROR` and a person who had just filled in the whole
// checkout form read "Something went wrong on our side … Please try again."
// Nothing went wrong, it was not on our side, and trying again does the same
// thing forever: the gate is a fact about the account, not a transient failure.
//
// WHY THIS IS NOT JUST ANOTHER `BOOKING_UNAVAILABLE_CODES` ENTRY. Those five
// mean "the feature is closed, wait" — the checkout screen disables the Book
// button under the heading "Not available yet". That is the wrong sentence for
// something the person can clear themselves in one sitting, and it would hide
// the only fact that helps them. This class says what is missing AND where to
// go and get it.
const BOOKING_ACTIONABLE_COPY: Record<string, string> = {
  exit_report_unconfirmed: 'Your session is over. We could not confirm whether the safety team received your report. You can send it again.',
  report_not_stored: 'Your session is over, but your report has not reached our safety team yet. Please send it again. If you are in danger, call emergency services.', handoff_review_required: 'Open the booking to review the remaining service and its price.',
  plan_consent_required: 'Open the service plan in this booking to review its dates and total.',
  verification_required:
    "Your ID isn't verified yet, and Rent a Buddy needs it before a booking can go through. It's how we can tell you who you're meeting. Verify once and you can come straight back here.",
  age_verification_required: "This location checks your age before a booking can go through, and we couldn't find a date of birth on your profile. Add it and you can come straight back here.", }; // census-trust §31 (TV-5b), 403 `age_verification_required`: see the note at the foot of this file. On the closing line so cited lines keep their numbers.

/** A refusal the user can clear, and the screen that clears it. */
export interface BookingRefusalAction {
  /** Button text. Human copy, never a code. */
  label: string;
  /** An app route, as registered in `src/navigation/portavaRoutes.ts`. */
  route: string;
}

const BOOKING_REFUSAL_ACTIONS: Record<string, BookingRefusalAction> = {
  verification_required: { label: 'Verify my ID', route: '/profile/verification' },
  age_verification_required: { label: 'Add my date of birth', route: '/profile/edit/identity' }, }; // census-trust §31 (TV-5b); closing line, so cited lines keep their numbers

/**
 * The screen that satisfies this refusal, or `null` when there is nothing the
 * user can do about it.
 *
 * `null` is the answer for every feature-closed code on purpose: sending a
 * person whose CITY has not launched off to photograph their passport would be
 * a worse dead end than the one this closes, because it looks like progress.
 */
export function bookingRefusalAction(
  code: string | null | undefined,
): BookingRefusalAction | null {
  if (!code) return null;
  return BOOKING_REFUSAL_ACTIONS[code === 'identity_verification_required' || code === 'layover_identity_verification_required' ? 'verification_required' : code] ?? null;
}

/**
 * Human copy for any Rent-a-Buddy refusal.
 *
 * Unknown codes fall back to generic copy rather than being echoed: apiFetch
 * yields either a server error code (`snake_case`, no spaces), an `HTTP <status>`
 * placeholder, or the text of a request without an answer ("Load failed").
 * None of them is written for a person: errorCopy() finds and replaces them.
 *
 * `fallback` is the caller's own sentence for "no usable copy from the server".
 * Many call sites already had one — `'Could not accept booking.'`, and in the
 * safety flow `'Please call local emergency services if you are in danger.'` —
 * and those are better than anything generic this module could invent, so they
 * are preserved rather than replaced. The rule this function enforces is only
 * that a raw code is never what a user reads.
 */
export function bookingErrorCopy(
  code: string | null | undefined,
  fallback?: string,
): string {
  // The Rent-a-Buddy map first — a feature-closed code has specific, honest
  // copy that must beat any caller fallback. Everything else is the general
  // "don't show a machine string" rule, which lives in lib/errorCopy so other
  // features can use it WITHOUT inheriting Rent-a-Buddy's wording.
  if (code) {
    const known = BOOKING_UNAVAILABLE_COPY[code] ?? LAYOVER_BOOKING_COPY[code];
    if (known) return known;
    const actionable = code === 'identity_verification_required' ? 'Rent a Buddy bookings require a current identity check. Open verification to check your status and continue.' : BOOKING_ACTIONABLE_COPY[code];
    if (actionable) return actionable; const ineligible = BOOKING_INELIGIBLE_COPY[code]; if (ineligible) return ineligible; const knownFailure = BOOKING_FAILURE_COPY[code]; if (knownFailure) return knownFailure; // census-trust §31: one line, so cited lines keep their numbers
  }
  return errorCopy(code, fallback ?? (code === 'precondition_unavailable' ? NOT_CHECKED : GENERIC_BOOKING_ERROR));
}

// ── The three-way decision, in ONE place ─────────────────────────────────────
//
// The checkout screen made this decision inline, as two `if`s and a fallthrough,
// and the ORDER of those `if`s is the whole behaviour: the actionable class must
// be tested before the feature-closed class and before the Alert, or the one
// refusal with a way out of it gets reported as one without. That ordering was
// invisible to every test, because it lived in a screen. It lives here now, and
// `__tests__/rentABuddy.verificationRoute.test.ts` pins all three arms.

export type BookingRefusal =
  /** The person can clear this themselves. Persistent, and it carries the route. */
  | { kind: 'actionable'; body: string; action: BookingRefusalAction }
  /** The feature is closed. Persistent, and the Book button goes down with it. */
  | { kind: 'unavailable'; body: string } /** …or a requirement this account does not meet (census-trust §31): persistent, no action, no retry. */ | { kind: 'ineligible'; body: string }
  /** Something actually failed. An Alert, and a retry is a reasonable thing to offer. */
  | { kind: 'failure'; body: string };

/**
 * Classify a refusal code into the one of three treatments it deserves.
 *
 * `fallback` is the caller's own sentence for the failure arm, preserved for the
 * same reason `bookingErrorCopy` preserves it: many call sites have a better
 * sentence than anything generic this module could invent.
 */
export function classifyBookingRefusal(
  code: string | null | undefined,
  fallback?: string,
): BookingRefusal {
  const action = bookingRefusalAction(code);
  if (action) return { kind: 'actionable', body: bookingErrorCopy(code), action };
  if (isBookingUnavailable(code)) return { kind: 'unavailable', body: bookingErrorCopy(code) };
  if (isBookingIneligible(code)) return { kind: 'ineligible', body: bookingErrorCopy(code) };
  return { kind: 'failure', body: (code && REQUEST_REFUSED_COPY[code]) || bookingErrorCopy(code, fallback) };
}

// ── The fourth class: a requirement this account does not meet ───────────────
//
// census-trust §31 (TV-5b). The server refuses a traveller whose identity check
// says they are under 18 — or who is under the location's minimum age — with
// 403 `age_requirement` (routes/rentABuddy.ts). The code was in no map here, so
// it fell through to GENERIC_BOOKING_ERROR: "Something went wrong on our side …
// Please try again." For a verified minor that is false three times over AND it
// invites the retry the age gate exists to stop.
//
// Not "unavailable" (the feature is not closed, there is nothing to wait for),
// not "actionable" (no screen clears an age result), not "failure" (retrying
// changes nothing). The copy states the requirement; it does not say which
// requirement failed or why, because apiFetch drops the server's message and
// the client cannot tell a verified-minor refusal from an under-minimum one —
// and it never discloses what an identity document said.
//
// (A MISSING date of birth, 403 `age_verification_required`, is not here: the
// person can add one, so it is in the actionable class below.)
const BOOKING_INELIGIBLE_COPY: Record<string, string> = {
  age_requirement:
    "You don't meet the age requirement for Rent a Buddy bookings here, so this booking can't go through.",
};

/** A refusal about the account that no retry, wait or screen will clear. */
export function isBookingIneligible(code: string | null | undefined): boolean {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(BOOKING_INELIGIBLE_COPY, code);
}

// Failures whose cause is KNOWN: still the retry arm (retrying is honest), but
// the sentence says what failed instead of a generic "on our side".
export function bookingFailureCode(body: unknown, status: number): string {
  const failure = body as { error?: unknown; reportRecorded?: unknown; checkinRecorded?: unknown } | null;
  const code = failure?.error;
  if (status === 409 && code === 'booking_no_show_blocked') {
    if (failure?.reportRecorded === true) return 'booking_no_show_report_saved';
    if (failure?.checkinRecorded === true) return 'booking_no_show_checkin_saved';
  }
  return typeof code === 'string' ? code : `HTTP ${status}`;
}

// A booking that exists already has a private meeting place, and no page can change it there. The checkout, where another
// place can be chosen, has its own words for both codes (REQUEST_REFUSED_COPY).
const PRIVATE_PLACE_KEPT = "The meeting place of this booking isn't public, so this can't go ahead. The place can't be changed here. It takes a new request with a public place, such as a hotel lobby, an airport or a café."; /** To the Buddy, wherever something of theirs would become bookable. There is no page in the app for it, so none is named. */ const PAYOUTS_MISSING = "Travellers can't book you yet, because your payouts aren't set up and verified. Until they are, you can't send offers, open packages for booking or show as available now. The app has no page for setting up payouts yet, so there is nothing for you to do here at the moment.";

/** The way on is a new request, with another meeting place. */
export function needsAnotherPlace(code: string | null | undefined): boolean {
  return code === 'invalid_location' || code === 'public_meetup_required';
}

const BOOKING_FAILURE_COPY: Record<string, string> = {
  invalid_location: PRIVATE_PLACE_KEPT,
  public_meetup_required: PRIVATE_PLACE_KEPT,
  rescue_review_required: 'Nothing was cancelled. The reported delay needs to be resolved before you can cancel.', payout_setup_required: PAYOUTS_MISSING, payout_status_unavailable: "We couldn't check whether your payouts are set up, so this didn't go through. Please try again in a moment.",
  cancel_refused: 'Nothing was cancelled. Check the updated booking before trying again.', payment_verification_unavailable: "We couldn't finish the checks for this booking, so it wasn't made. Please try again in a moment.",
  no_answer: 'Rumazi did not answer, so this may or may not have gone through. Check it here before you try again.', unauthenticated: 'Could not check your sign-in, so nothing was changed. Please try again.',
  booking_start_blocked: 'Check the payment status and resolve any pending booking changes before starting.',
  booking_no_show_blocked: 'Resolve the pending booking change before reporting a no-show.',
  booking_no_show_report_saved: 'Your report was saved. The grace period could not start while a booking change is pending.',
  booking_no_show_checkin_saved: 'Your safety check-in was saved. The grace period could not start while a booking change is pending.',
  booking_terms_change_blocked: 'Resolve the pending booking change before changing these terms.',
  booking_addons_payment_pending: 'Check the existing payment before adding paid extras.',
  booking_addons_changed: 'Refresh the booking before adding extras.',
  booking_price_change_unrecorded: 'Request a change to the agreed price before continuing.',
  own_booking: "This is about a booking of your own. Another administrator has to decide it. Nothing was changed.",
  own_buddy_profile: "This is about your own Buddy profile or account. Another administrator has to decide it. Nothing was changed.",
  age_verification_unavailable:
    "We couldn't check your age just now, so the booking wasn't sent. Please try again in a moment.",
  appointment_review_required: 'This needs a reviewed offer with the time and price agreed. Request a new offer to continue.',
  booking_changed: 'This booking changed while you were looking at it. Check it, then try again.',
  // An answer to a suggested change that came second or too late. The panel reads the booking and its changes again.
  change_request_decided: 'This change was answered already, so nothing was changed now. Check the booking to see what applies.',
  change_request_expired: 'This change can no longer be answered, because the time for it is over. The booking stays as it was. You can suggest the change again.',
  change_request_stale: 'The booking or this suggestion changed in the meantime, so the change was not made. Check the booking, then suggest it again.',
  change_request_unusable: "This change can't be put on the booking, so nothing was changed. Decline it and suggest another one.",
  change_not_possible: "This booking can't have that change, so nothing was sent. Suggest a day that isn't over and a time before midnight.",
  schedule_conflict: 'Another booking takes that time, so nothing was changed. Suggest another time.',
  // About the person's own Buddy page: sending it for review, pausing it, opening it again.
  admin_hold: 'Our team has put your Buddy page on hold, so nothing was changed. If you think this is wrong, contact support.',
  invalid_state: "This can't be done as your Buddy page stands now, so nothing was changed. Open the page again to see where it stands.",
  // Another Buddy is booked while an earlier payment of the same request may still go through, or was taken. Nobody is told here
  // that they were not charged.
  prior_payment_reconciliation_required: "We're still checking the payment for your earlier booking, so this can't go ahead yet. Please try again in a few minutes. If this keeps happening, contact support.",
  verified_segment_required: "This booking can't be reviewed. A review needs a meeting that was confirmed in the app and a service that took place.",
  review_not_anonymous: 'The other person on this booking can see who wrote the review. Nothing was saved. Choose Public only if you want to share it.',
  already_reviewed: 'You have already reviewed this booking. A booking takes one review from you.',
};
/** The server could not read something it has to know first, so it did nothing. A caller that can say what it was says so itself. */
const NOT_CHECKED = "We couldn't check something we need to know first, so nothing was changed. Please try again in a moment.";

// census-trust §31 (TV-5b): 403 `age_verification_required` (in
// BOOKING_ACTIONABLE_COPY above) — the location checks age and no date of
// birth was found on the profile. "Couldn't find", not "has none": the server
// sends the same code when it could not read one.

const LAYOVER_BOOKING_COPY: Record<string,string> = {
 layover_identity_verification_required:'Complete live identity verification before offering or booking layover services.',
 layover_specialist_disabled:'Layover specialist bookings are not open here yet.',
 layover_specialist_unavailable:'This specialist cannot offer layover services right now. An eligible account and verified payout setup are required.',
 layover_specialist_checks_unavailable:'We could not check specialist eligibility. Please try again.',
 layover_booking_crosses_deadline:'This booking falls outside the confirmed time of your layover. Choose an earlier or shorter visit, or return to your layover to refresh it.',
 layover_safety_gate_not_passed:'Your current layover does not allow this visit. Return to your layover to check the safety advice.',
 layover_booking_time_invalid:'Choose a valid date, start time and duration in the airport’s local time.',
 layover_buddy_availability_unconfirmed:'The specialist has not confirmed availability for that whole slot. Choose another time.',
 layover_buddy_already_booked:'That slot is already booked. Choose another time.',
 layover_public_meetup_required:'Choose a public meeting place, such as the airport arrivals hall.',
 layover_checkout_required:'Start a new booking from your active layover so its current return deadline can be checked.',
 layover_session_required:'Return to your active layover and choose a specialist there.',
 layover_not_exploring:'This layover is no longer exploring. A new specialist booking cannot be made.',
 layover_booking_unavailable:'We could not check your layover booking. Please retry from your layover.',
 layover_change_not_applied:'The booking changed or no longer fits the confirmed time of your layover. Your change was not applied.',
};

/** Refusals of a suggested change or of the answer to one. Elsewhere the same codes are about something else, and the caller has its own words. */
const CHANGE_REFUSED_COPY: Record<string, string> = {
  request_expired: "The time to answer this booking request is over, so it can't be changed any more.",
  invalid_transition: "This booking can't be changed any more, so nothing was changed. Check the booking to see where it stands.",
  buddy_unavailable: "The Buddy doesn't take bookings on that day, so nothing was changed. Suggest another day.",
  // The page or the account of one of the two is closed. No other day or time helps, and nobody is told which of the two it is.
  booking_party_unavailable: "This booking can't be changed at the moment, so nothing was changed. You can still cancel it.",
  precondition_unavailable: "This isn't possible at the moment, so nothing was changed. Please try again in a few minutes.",
};
export const changeRefusedCopy = (code: string | null | undefined, fallback: string): string => (code && CHANGE_REFUSED_COPY[code]) || fallback;

/** The change on the screen is not open any more: answered, over or replaced, or the booking itself is. What the server holds has to be read again. */
export function changeIsOver(code: string | null | undefined): boolean {
  return code === 'change_request_decided' || code === 'change_request_expired' || code === 'change_request_stale'
    || code === 'request_expired' || code === 'invalid_transition';
}

/** The server may have done it: no reply came back, or a gateway stopped waiting for one. Never call this a failure. */
export function noReply(res: { ok: boolean; error?: string; transportFailed?: boolean; httpStatus?: number; uncertain?: boolean }): boolean {
  if (res.ok || res.error === 'unauthenticated') return false; // without a token the server did nothing
  return res.uncertain === true || res.error === 'no_answer' || res.transportFailed === true || res.httpStatus === 502 || res.httpStatus === 504;
}

/** After no reply, for a change that the server makes only once however often it arrives. */
export const REPEAT_IS_SAFE = 'Rumazi did not answer, so this may or may not have been saved. You can do it again: it is only saved once.';

/** After no reply, where the form closed so that the list can be seen. It opens again with what was entered. */
export const ENTRY_KEPT = 'Rumazi did not answer, so this may or may not have been saved. Check it here before you try again. What you entered is still there when you do.';

/** What an alert says about a change that did not succeed, title and text. Without an answer it was neither made nor refused. */
export function changeNotice(res: Parameters<typeof noReply>[0], title: string, fallback?: string, unanswered = bookingErrorCopy('no_answer')): [string, string] {
  return noReply(res) ? ['No reply yet', unanswered] : [title, bookingErrorCopy(res.error, fallback)];
}

/** For an alert to the safety team: no reply, or an error of the server itself, which can come after it stored the alert. */
export function mayHaveArrived(res: Parameters<typeof noReply>[0]): boolean {
  return noReply(res) || (!res.ok && (res.httpStatus ?? 0) >= 500);
}

/**
 * How long something that was sent may still arrive after the app stopped waiting for the reply. The connection can break
 * while the server is still checking it, and a look finds only what is stored.
 */
export const LATE_ARRIVAL_MS = 15_000;
const LOOK_AGAIN_MS = 3_000;

/**
 * Looks for it until it is there, or until it can no longer arrive: only then is `null` true. `undefined`, a look that
 * could not be read, is an answer at once. `gaveUpAt`: when the app stopped waiting. `wanted`: false once nobody asks any more.
 */
export async function findLate<T>(find: () => Promise<T | null | undefined>, gaveUpAt: number, wanted: () => boolean = () => true): Promise<T | null | undefined> {
  let left = Math.min(LATE_ARRIVAL_MS, gaveUpAt + LATE_ARRIVAL_MS - Date.now());
  for (;;) {
    const found = await find();
    if (found !== null || left <= 0 || !wanted()) return found;
    left -= LOOK_AGAIN_MS;
    await new Promise<void>((done) => { setTimeout(done, LOOK_AGAIN_MS); });
  }
}

/**
 * Why a request for a new booking was refused, as the checkout says it. Each of these was told as "Something went wrong on
 * our side ... Please try again", although trying again cannot help. For a note with forbidden words it did harm: the
 * server counts every try, and limits the account of whoever goes on.
 *
 * Only for a new request: elsewhere the same code can be about something else, and the caller has its own words.
 */
const REQUEST_REFUSED_COPY: Record<string, string> = {
  policy_violation: "Your note has words that the rules of Rent a Buddy don't allow, so nothing was sent. Change the note first. Sending it again as it is can limit your account.",
  access_limited: "Your account has a limit that this booking goes over, so nothing was sent. The limit can be about booking at all, paying in cash, the length of a booking or nightlife. If you think this is wrong, contact support.",
  duration_exceeded: "That's more hours than this Buddy can take in one booking for now. Choose a shorter time.",
  invalid_group_size: "That's more people than this Buddy can take. Choose a smaller group.",
  group_bookings_unavailable: "Bookings for a group aren't open yet. You can book for one person.",
  buddy_unavailable: "This Buddy can't be booked at the moment. You can choose another one.",
  category_not_approved: "This Buddy can't take bookings of this kind yet. Choose another kind of help, or another Buddy.",
  category_not_available: "Bookings of this kind aren't open yet. Choose another kind of help.",
  nightlife_disabled: "Nightlife bookings aren't open yet. Choose another kind of help.",
  packages_unavailable: "Packages can't be booked yet. You can book this Buddy by the hour.",
  layover_specialist_required: 'A visit during a layover needs a Buddy who is approved for layovers. Choose one from your layover.',
  invalid_location: 'The first meeting has to be at a public place, such as a hotel lobby, an airport or a café. Choose another place.',
  private_meetup_unavailable: 'The meeting has to be at a public place for now. Choose another place.',
  public_meetup_required: 'Here the meeting has to start at a public place, such as a hotel lobby, a landmark or the entrance of a venue. Choose another place.',
  cash_payment_unavailable: "Paying in cash isn't possible here. Choose to pay in the app.",
  payment_mode_required: 'Here everything is paid in the app. Choose that way to pay.',
  location_unavailable: "Rent a Buddy isn't open for this place or this kind of help yet.",
  verification_unsupported_market: "Bookings aren't open here yet, because we can't check identity papers for this place.",
  verification_market_unknown: "Bookings here are paused for now, because we couldn't confirm that identity papers can be checked for this place.",
  self_booking: "This is your own Buddy page, so you can't book it.",
  blocked: "You can't book this Buddy.",
  nightlife_not_approved: "This Buddy isn't approved for nightlife bookings. Choose another kind of help, or another Buddy.",
  account_restricted: "Your account can't make this kind of booking at the moment. You can ask for a review under Appeals.",
  cash_balance_paused: "Paying part of it in cash isn't open at the moment. Choose to pay everything in the app.",
  full_payment_required: 'For now everything is paid in the app. Choose that way to pay.',
  trip_time_conflict: "This overlaps something in your trip's plan, so nothing was sent. Choose another time.",
  trip_fit_unverified: "This doesn't clearly fit your trip's plan, so nothing was sent. Check the times there, or choose another time.",
  invalid_appointment_time: 'Choose a time that is still ahead, in the time zone of the meeting.',
  invalid_appointment: 'Something about the meeting is missing or not valid. Check the place, the length and the number of people.',
  invalid_settlement_terms: 'The way of paying does not fit this booking any more. Open the Buddy again and start a new request.',
  booking_terms_changed: 'The price or the details changed while you were looking. Check them, then send the request again.',
  inventory_refresh_required: 'The free times or the price changed. Go back to the search and choose again.',
  invalid_market_offer: 'This offer is not valid any more. Go back to your offers and choose again.',
  market_offer_changed: 'This offer changed or was taken back. Go back to your offers and look at it again.',
  offers_unavailable: "Offers can't be accepted yet.",
  offer_already_replaced: 'A newer offer has already taken the place of this one. Open the newest one.',
  cannot_reissue_quote: "This offer can't be renewed. Ask for a new one.",
  rescue_changed: 'The search for another Buddy changed meanwhile. Open the booking again to see where it stands.',
  booking_party_unavailable: "This booking isn't possible between these two accounts at the moment. Nothing was sent.",
  party_eligibility_changed: "One of the two accounts can't take part in bookings at the moment. Nothing was sent.",
  invalid_appointment_key: 'This page is out of date. Open the Buddy again and start a new request.',
  action_key_conflict: 'A request was already sent from this page, with other details. Look at your bookings before you send another one.',
  city_not_available: "Rent a Buddy isn't open in this city yet. Join the waitlist to hear when it is.",
  city_paused: 'Rent a Buddy is paused in this city at the moment. Bookings that are already confirmed stay.',
  not_open_for_bookings: "Rent a Buddy isn't open for bookings in this city yet. Join the waitlist to hear when it is.",
  internal_testing: "Rent a Buddy isn't open for bookings in this city yet. Join the waitlist to hear when it is.",
  city_beta_access_required: 'Rent a Buddy is only open by invitation in this city. Join the waitlist to be considered.',
  beta_access_required: 'Rent a Buddy is only open by invitation at the moment.',
  admin_only: "Rent a Buddy isn't open yet.",
};

/**
 * A posted request, or a search for an appointment, names no Buddy yet. The server refuses it with the codes of a booking where
 * no booking could follow. These are the words where those of a booking would not be true.
 */
const WISH_REFUSED_COPY: Record<string, string> = {
  access_limited: 'Your account has a limit that this goes over. The limit can be about booking at all, the length of a booking or nightlife. If you think this is wrong, contact support.',
  age_requirement: "You don't meet the age requirement for Rent a Buddy bookings here.",
  age_verification_unavailable: "We couldn't check your age just now. Please try again in a moment.",
  globally_paused: 'Rent a Buddy bookings are paused at the moment. Nothing is wrong with what you entered. Please check back soon.',
  offers_unavailable: "Booking from an offer isn't open yet, so a request can't lead to a booking.",
  restrictions_unavailable: "We couldn't check whether Rent a Buddy is open here. Please try again in a moment.",
};

/** Why a posted request or a search for an appointment was not stored: title, text and, where one helps, the page that clears it. */
export function wishRefused(res: { error?: string; gate?: string }, fallback?: string): { title: string; body: string; action: BookingRefusalAction | null } {
  const stopped = res.error === 'feature_disabled' && !!res.gate && res.gate !== 'rent_buddy_enabled', code = stopped ? 'globally_paused' : res.error; // an emergency stop, not "not ready yet"
  const said = (code && (WISH_REFUSED_COPY[code] ?? REQUEST_REFUSED_COPY[code])) || bookingErrorCopy(code, fallback);
  return { title: 'Request not posted', body: `${said} What you entered is still here.`, action: bookingRefusalAction(code) };
}

/** What an alert says when an application to become a Buddy was not taken. */
export function applicationNotice(res: Parameters<typeof noReply>[0]): [string, string] {
  if (res.error === 'age_requirement') return ['Only from 18', 'Only people aged 18 and over can become a Buddy, so this was not sent. If you think this is wrong, contact support.'];
  if (res.error === 'age_verification_unavailable') return ['Could not submit', "We couldn't check your age just now, so this was not sent. Please try again in a moment."];
  return changeNotice(res, 'Could not submit', 'Please try again.', REPEAT_IS_SAFE);
}

/** The page with all availability settings: the weekly times are saved on their own, and "available now" holds back the rest of the page. Null: something else. */
export function notAvailableNow(code: string | null | undefined): [string, string] | null {
  return code !== 'payout_setup_required' && code !== 'payout_status_unavailable' ? null
    : ['Not switched on', `${bookingErrorCopy(code)} Your weekly times were saved. The other settings on this page were not: ${code === 'payout_setup_required' ? 'the switch is off again, so save once more to keep them' : 'save again to keep them'}.`];
}

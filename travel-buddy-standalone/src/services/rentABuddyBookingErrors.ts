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
import { errorCopy } from '../lib/errorCopy.ts'; import { tr } from '../i18n/index.ts';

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
    tr('buddyBooking.rentBuddyIsntOpenYetWereStill'),
  feature_disabled:
    tr('buddyBooking.rentBuddyIsntAvailableYetWellOpen'),
  waitlist_only:
    tr('buddyBooking.rentBuddyIsntOpenBookingsCityYet'),
  globally_paused:
    tr('buddyBooking.rentBuddyBookingsPausedMomentNothing'),
  city_not_launched:
    tr('buddyBooking.rentBuddyHasntLaunchedCityYetJoin'),
};

const GENERIC_BOOKING_ERROR =
  tr('buddyBooking.somethingWentWrongOurSideWeCouldnt');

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
  exit_report_unconfirmed: tr('buddyBooking.yourSessionOverWeCouldNotConfirm'),
  report_not_stored: tr('buddyBooking.yourSessionOverButReportHasNot'), handoff_review_required: tr('buddyBooking.openBookingReviewRemainingServicePrice'),
  plan_consent_required: tr('buddyBooking.openServicePlanBookingReviewDatesTotal'),
  verification_required:
    tr('buddyBooking.yourIdIsntVerifiedYetRentBuddy'),
  age_verification_required: tr('buddyBooking.thisLocationChecksAgeBeforeBookingCan'), }; // census-trust §31 (TV-5b), 403 `age_verification_required`: see the note at the foot of this file. On the closing line so cited lines keep their numbers.

/** A refusal the user can clear, and the screen that clears it. */
export interface BookingRefusalAction {
  /** Button text. Human copy, never a code. */
  label: string;
  /** An app route, as registered in `src/navigation/portavaRoutes.ts`. */
  route: string;
}

const BOOKING_REFUSAL_ACTIONS: Record<string, BookingRefusalAction> = {
  verification_required: { label: tr('buddyBooking.verifyMyId'), route: '/profile/verification' },
  age_verification_required: { label: tr('buddyBooking.addMyDateBirth'), route: '/profile/edit/identity' }, }; // census-trust §31 (TV-5b); closing line, so cited lines keep their numbers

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
    const actionable = code === 'identity_verification_required' ? tr('buddyBooking.rentBuddyBookingsRequireCurrentIdentity') : BOOKING_ACTIONABLE_COPY[code];
    if (actionable) return actionable; const ineligible = BOOKING_INELIGIBLE_COPY[code]; if (ineligible) return ineligible; const knownFailure = BOOKING_FAILURE_COPY[code]; if (knownFailure) return knownFailure; // census-trust §31: one line, so cited lines keep their numbers
  }
  return errorCopy(code, fallback ?? GENERIC_BOOKING_ERROR);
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
    tr('buddyBooking.youDontMeetAgeRequirementRentBuddy'),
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
const PRIVATE_PLACE_KEPT = tr('buddyBooking.privatePlaceKept');

/** The way on is a new request, with another meeting place. */
export function needsAnotherPlace(code: string | null | undefined): boolean {
  return code === 'invalid_location' || code === 'public_meetup_required';
}

const BOOKING_FAILURE_COPY: Record<string, string> = {
  invalid_location: PRIVATE_PLACE_KEPT,
  public_meetup_required: PRIVATE_PLACE_KEPT,
  rescue_review_required: tr('buddyBooking.nothingCancelledReportedDelayNeedsResolved'),
  cancel_refused: tr('buddyBooking.nothingCancelledCheckUpdatedBooking'),
  no_answer: tr('buddyBooking.portavaDidNotAnswerSoMayMay'), unauthenticated: tr('buddyBooking.couldNotCheckSignSoNothingChanged'),
  booking_start_blocked: tr('buddyBooking.checkPaymentStatusResolveAnyPending'),
  booking_no_show_blocked: tr('buddyBooking.resolvePendingBookingChangeBeforeReporting'),
  booking_no_show_report_saved: tr('buddyBooking.yourReportSavedGracePeriodCouldNot'),
  booking_no_show_checkin_saved: tr('buddyBooking.yourSafetyCheckSavedGracePeriodCould'),
  booking_terms_change_blocked: tr('buddyBooking.resolvePendingBookingChangeBeforeChanging'),
  booking_addons_payment_pending: tr('buddyBooking.checkExistingPaymentBeforeAddingPaid'),
  booking_addons_changed: tr('buddyBooking.refreshBookingBeforeAddingExtras'),
  booking_price_change_unrecorded: tr('buddyBooking.requestChangeAgreedPriceBeforeContinuing'),
  own_booking: tr('buddyBooking.thisAboutBookingOwnAnotherAdministrator'),
  own_buddy_profile: tr('buddyBooking.thisAboutOwnBuddyProfileAccountAnother'),
  age_verification_unavailable:
    tr('buddyBooking.weCouldntCheckAgeJustNowSo'),
  appointment_review_required: tr('buddyBooking.thisNeedsReviewedOfferTimePriceAgreed'),
  booking_changed: tr('buddyBooking.thisBookingChangedWhileWereLookingCheck'),
  // Another Buddy is booked while an earlier payment of the same request may still go through, or was taken. Nobody is told here
  // that they were not charged.
  prior_payment_reconciliation_required: tr('buddyBooking.wereStillCheckingPaymentEarlierBooking'),
};

// census-trust §31 (TV-5b): 403 `age_verification_required` (in
// BOOKING_ACTIONABLE_COPY above) — the location checks age and no date of
// birth was found on the profile. "Couldn't find", not "has none": the server
// sends the same code when it could not read one.

const LAYOVER_BOOKING_COPY: Record<string,string> = {
 layover_identity_verification_required:tr('buddyBooking.completeLiveIdentityVerificationBefore'),
 layover_specialist_disabled:tr('buddyBooking.layoverSpecialistBookingsNotOpenHere'),
 layover_specialist_unavailable:tr('buddyBooking.thisSpecialistCannotOfferLayoverServices'),
 layover_specialist_checks_unavailable:tr('buddyBooking.weCouldNotCheckSpecialistEligibility'),
 layover_booking_crosses_deadline:tr('buddyBooking.thisBookingFallsOutsideCertifiedLayover'),
 layover_safety_gate_not_passed:tr('buddyBooking.yourCurrentLayoverDoesNotAllowVisit'),
 layover_booking_time_invalid:tr('buddyBooking.chooseValidDateStartTimeDurationAirports'),
 layover_buddy_availability_unconfirmed:tr('buddyBooking.theSpecialistHasNotConfirmedAvailability'),
 layover_buddy_already_booked:tr('buddyBooking.thatSlotAlreadyBookedChooseAnotherTime'),
 layover_public_meetup_required:tr('buddyBooking.choosePublicMeetingPlaceSuchAirport'),
 layover_checkout_required:tr('buddyBooking.startNewBookingFromActiveLayoverSo'),
 layover_session_required:tr('buddyBooking.returnActiveLayoverChooseSpecialist'),
 layover_not_exploring:tr('buddyBooking.thisLayoverNoLongerExploringNewSpecialist'),
 layover_booking_unavailable:tr('buddyBooking.weCouldNotCheckLayoverBookingPlease'),
 layover_change_not_applied:tr('buddyBooking.theBookingChangedNoLongerFitsCertified'),
};

/** The server may have done it: no reply came back, or a gateway stopped waiting for one. Never call this a failure. */
export function noReply(res: { ok: boolean; error?: string; transportFailed?: boolean; httpStatus?: number; uncertain?: boolean }): boolean {
  if (res.ok || res.error === 'unauthenticated') return false; // without a token the server did nothing
  return res.uncertain === true || res.error === 'no_answer' || res.transportFailed === true || res.httpStatus === 502 || res.httpStatus === 504;
}

/** After no reply, for a change that the server makes only once however often it arrives. */
export const REPEAT_IS_SAFE = tr('buddyBooking.portavaDidNotAnswerSoMayMay2');

/** After no reply, where the form closed so that the list can be seen. It opens again with what was entered. */
export const ENTRY_KEPT = tr('buddyBooking.portavaDidNotAnswerSoMayMay3');

/** What an alert says about a change that did not succeed, title and text. Without an answer it was neither made nor refused. */
export function changeNotice(res: Parameters<typeof noReply>[0], title: string, fallback?: string, unanswered = bookingErrorCopy('no_answer')): [string, string] {
  return noReply(res) ? [tr('buddyBooking.noReplyYet'), unanswered] : [title, bookingErrorCopy(res.error, fallback)];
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
  policy_violation: tr('buddyBooking.refusedPolicyViolation'),
  access_limited: tr('buddyBooking.refusedAccessLimited'),
  duration_exceeded: tr('buddyBooking.refusedDurationExceeded'),
  invalid_group_size: tr('buddyBooking.refusedInvalidGroupSize'),
  group_bookings_unavailable: tr('buddyBooking.refusedGroupBookingsUnavailable'),
  buddy_unavailable: tr('buddyBooking.refusedBuddyUnavailable'),
  category_not_approved: tr('buddyBooking.refusedCategoryNotApproved'),
  category_not_available: tr('buddyBooking.refusedCategoryNotAvailable'),
  nightlife_disabled: tr('buddyBooking.refusedNightlifeDisabled'),
  packages_unavailable: tr('buddyBooking.refusedPackagesUnavailable'),
  layover_specialist_required: tr('buddyBooking.refusedLayoverSpecialistRequired'),
  invalid_location: tr('buddyBooking.refusedInvalidLocation'),
  private_meetup_unavailable: tr('buddyBooking.refusedPrivateMeetupUnavailable'),
  public_meetup_required: tr('buddyBooking.refusedPublicMeetupRequired'),
  cash_payment_unavailable: tr('buddyBooking.refusedCashPaymentUnavailable'),
  payment_mode_required: tr('buddyBooking.refusedPaymentModeRequired'),
  location_unavailable: tr('buddyBooking.refusedLocationUnavailable'),
  verification_unsupported_market: tr('buddyBooking.refusedVerificationUnsupportedMarket'),
  verification_market_unknown: tr('buddyBooking.refusedVerificationMarketUnknown'),
  self_booking: tr('buddyBooking.refusedSelfBooking'),
  blocked: tr('buddyBooking.refusedBlocked'),
  nightlife_not_approved: tr('buddyBooking.refusedNightlifeNotApproved'),
  account_restricted: tr('buddyBooking.refusedAccountRestricted'),
  cash_balance_paused: tr('buddyBooking.refusedCashBalancePaused'),
  full_payment_required: tr('buddyBooking.refusedFullPaymentRequired'),
  trip_time_conflict: tr('buddyBooking.refusedTripTimeConflict'),
  trip_fit_unverified: tr('buddyBooking.refusedTripFitUnverified'),
  invalid_appointment_time: tr('buddyBooking.refusedInvalidAppointmentTime'),
  invalid_appointment: tr('buddyBooking.refusedInvalidAppointment'),
  invalid_settlement_terms: tr('buddyBooking.refusedInvalidSettlementTerms'),
  booking_terms_changed: tr('buddyBooking.refusedBookingTermsChanged'),
  inventory_refresh_required: tr('buddyBooking.refusedInventoryRefreshRequired'),
  invalid_market_offer: tr('buddyBooking.refusedInvalidMarketOffer'),
  market_offer_changed: tr('buddyBooking.refusedMarketOfferChanged'),
  offers_unavailable: tr('buddyBooking.refusedOffersUnavailable'),
  offer_already_replaced: tr('buddyBooking.refusedOfferAlreadyReplaced'),
  cannot_reissue_quote: tr('buddyBooking.refusedCannotReissueQuote'),
  rescue_changed: tr('buddyBooking.refusedRescueChanged'),
  booking_party_unavailable: tr('buddyBooking.refusedBookingPartyUnavailable'),
  party_eligibility_changed: tr('buddyBooking.refusedPartyEligibilityChanged'),
  invalid_appointment_key: tr('buddyBooking.refusedInvalidAppointmentKey'),
  action_key_conflict: tr('buddyBooking.refusedActionKeyConflict'),
  city_not_available: tr('buddyBooking.refusedCityNotAvailable'),
  city_paused: tr('buddyBooking.refusedCityPaused'),
  not_open_for_bookings: tr('buddyBooking.refusedNotOpenForBookings'),
  internal_testing: tr('buddyBooking.refusedNotOpenForBookings'),
  city_beta_access_required: tr('buddyBooking.refusedCityBetaAccessRequired'),
  beta_access_required: tr('buddyBooking.refusedBetaAccessRequired'),
  admin_only: tr('buddyBooking.refusedAdminOnly'),
};

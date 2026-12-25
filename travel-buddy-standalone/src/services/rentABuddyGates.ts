/**
 * Rent a Buddy — WHICH gate refused, and what unblocks it.
 *
 * Testing mode (lane tm-rab, WP-01) requires that when a Rent-a-Buddy gate
 * refuses, the app shows a state of its own that names the gate and says what
 * unblocks it — never an empty list and never a generic error. The gates are
 * all enforced on the SERVER; nothing here decides whether anything is allowed.
 * This module only turns the server's refusal (its `error` code, plus the
 * `gate` field the server adds where one code covers several gates) into that
 * sentence.
 *
 * The server gates, in the order a booking meets them:
 *   rent_buddy_enabled                     master switch (requireRentBuddyEnabled)
 *   identity-verification readiness        KYC gate (lib/rentBuddyKycGate.ts); no override
 *                                          (owner 2026-10-04: "No tester bypass")
 *   disable_rent_buddy_booking /
 *   disable_rab_bookings                   booking kill switches
 *   rent_buddy_global_controls.*           platform-wide pauses
 *   RENT_BUDDY_ADMIN_ONLY_MODE / _MVP_MODE / RENT_BUDDY_BETA_ONLY_MODE
 *   rent_buddy_city_rollouts               per-city rollout stage
 *   rent_buddy_beta_access                 per-user beta invitations
 *   rent_buddy_launch_controls             per city/country/category policy
 *   rent_buddy_user_limits                 per-account admin limits
 *
 * `feature_disabled` is the one code three gates share (the master switch and
 * both kill switches); the server names which in `gate`. A `feature_disabled`
 * WITHOUT a `gate` can only have come from checkRentBuddyAccess's step 1 —
 * the master switch — so that is what it is reported as.
 *
 * Kept import-free so it runs under node:test.
 */

export interface GateRefusal {
  /** The gate's own name — a flag, a table, or a table column — as an admin would search for it. */
  gate: string;
  /** Short heading. */
  title: string;
  /** What refused and why, in plain words. */
  body: string;
  /** What unblocks it, and who can do that. */
  unblock: string;
  /** The same for somebody who only uses the app: no switches, no tables, nothing an admin would do. Shown first. */
  plain: { title: string; body: string };
  /** An in-app route that clears it, when the person themselves can. */
  action?: { label: string; route: string };
}

const KILL_SWITCHES = new Set(['disable_rent_buddy_booking', 'disable_rab_bookings', 'rab_booking_kill_switch']);

const ROLLOUT_ADMIN = tr('buddy.anAdminChangesCityAdminRentBuddy');

function masterSwitch(): GateRefusal {
  return {
    gate: 'rent_buddy_enabled',
    plain: { title: tr('buddy.plainNotAvailable'), body: tr('buddy.plainSwitchedOff') },
    title: tr('buddy.rentBuddySwitchedOff'),
    body: tr('buddy.theRentBuddyEnabledFeatureFlagOff'),
    unblock: tr('buddy.anAdminTurnsRentBuddyEnabledAdmin'),
  };
}

function killSwitch(name: string): GateRefusal {
  const which = name === 'rab_booking_kill_switch' ? tr('buddy.aBookingKillSwitch') : name;
  return {
    gate: name,
    plain: { title: tr('buddy.plainNewBookingsPaused'), body: tr('buddy.plainCantBookNowOldOnesWork') },
    title: tr('buddy.newBookingsStoppedKillSwitch'),
    body: tr('buddy.isEngagedStateCouldNotReadWhich', { which }),
    unblock: tr('buddy.anAdminTurnsOffAdminFeatureFlags', { name: name === 'rab_booking_kill_switch' ? formatList(['disable_rent_buddy_booking', 'disable_rab_bookings']) : name }),
  };
}

const BY_CODE: Record<string, (gate?: string) => GateRefusal> = {
  verification_unavailable: () => ({
    gate: 'identity-verification readiness (lib/rentBuddyKycGate.ts)',
    plain: { title: tr('buddy.plainBookingsNotOpenYet'), body: tr('buddy.plainBothVerifyNotReady') },
    title: tr('buddy.bookingsWaitIdentityVerification'),
    body: tr('buddy.noRealIdentityVerificationProviderOperational'),
    unblock: tr('buddy.aCertifiedIdentityVerificationProvider'),
  }),
  globally_paused: () => ({
    gate: 'rent_buddy_global_controls.all_bookings_paused',
    plain: { title: tr('buddy.allBookingsArePaused'), body: tr('buddy.plainCantBookNowOldOnesWork') },
    title: tr('buddy.allBookingsArePaused'),
    body: tr('buddy.thePlatformWidePauseAllBookingsControl'),
    unblock: tr('buddy.anAdminClearsAllBookingsPausedAdmin'),
  }),
  applications_paused: () => ({
    gate: 'rent_buddy_global_controls.applications_paused',
    plain: { title: tr('buddy.buddyApplicationsArePaused'), body: tr('buddy.plainCantApplyNow') },
    title: tr('buddy.buddyApplicationsArePaused'),
    body: tr('buddy.thePlatformWidePauseApplicationsControl'),
    unblock: tr('buddy.anAdminClearsApplicationsPausedAdmin'),
  }),
  admin_only: () => ({
    gate: 'RENT_BUDDY_ADMIN_ONLY_MODE',
    plain: { title: tr('buddy.plainNotOpenYet'), body: tr('buddy.plainStillBeingPrepared') },
    title: tr('buddy.rentBuddyAdminOnlyMode'),
    body: tr('buddy.onlyAdminsWhileFlagOn', { flag: 'RENT_BUDDY_ADMIN_ONLY_MODE' }),
    unblock: tr('buddy.anAdminTurnsFlagOff', { flag: 'RENT_BUDDY_ADMIN_ONLY_MODE' }),
  }),
  city_not_available: () => ({
    gate: 'rent_buddy_city_rollouts',
    plain: { title: tr('buddy.plainNotInThisCityYet'), body: tr('buddy.plainNotOpenInCityWaitlist') },
    title: tr('buddy.thisCityIsntRolledOut'),
    body: tr('buddy.thisCityHasNoRolloutRolloutDisabled'),
    unblock: tr('buddy.untilThenCanJoinWaitlist', { rolloutAdmin: ROLLOUT_ADMIN }),
  }),
  city_not_launched: () => ({
    gate: 'rent_buddy_city_rollouts',
    plain: { title: tr('buddy.plainNotInThisCityYet'), body: tr('buddy.plainNotOpenInCityWaitlist') },
    title: tr('buddy.thisCityHasntLaunched'),
    body: tr('buddy.thisCityHasNoActiveRolloutSo'),
    unblock: tr('buddy.untilThenCanJoinWaitlist', { rolloutAdmin: ROLLOUT_ADMIN }),
  }),
  waitlist_only: () => ({
    gate: 'rent_buddy_city_rollouts / rent_buddy_launch_controls (waitlist only)',
    plain: { title: tr('buddy.plainOnlyWaitlistSoFar'), body: tr('buddy.plainCantBookHereJoinWaitlist') },
    title: tr('buddy.thisLocationWaitlistOnly'),
    body: tr('buddy.thisCitysRolloutStageLaunchControlLocation'),
    unblock: tr('buddy.orEditsLocationsLaunchControlAdminRent', { rolloutAdmin: ROLLOUT_ADMIN }),
  }),
  not_open_for_bookings: () => ({
    gate: 'rent_buddy_city_rollouts (buddy_applications_open)',
    plain: { title: tr('buddy.plainCityLooksForBuddiesFirst'), body: tr('buddy.plainBookingsOpenLater') },
    title: tr('buddy.thisCityRecruitingBuddiesNotTakingBookings'),
    body: tr('buddy.theCitysRolloutBuddyApplicationsStage'),
    unblock: tr('buddy.itMustAdvancedPastBuddyApplications', { rolloutAdmin: ROLLOUT_ADMIN }),
  }),
  internal_testing: () => ({
    gate: 'rent_buddy_city_rollouts (internal_testing)',
    plain: { title: tr('buddy.plainNotInThisCityYet'), body: tr('buddy.plainStillTriedOut') },
    title: tr('buddy.thisCityInternalTesting'),
    body: tr('buddy.theCitysRolloutInternalTestingStage'),
    unblock: tr('buddy.itMustAdvancedBetaPublic', { rolloutAdmin: ROLLOUT_ADMIN }),
  }),
  city_paused: () => ({
    gate: 'rent_buddy_city_rollouts (paused)',
    plain: { title: tr('buddy.bookingsCityPaused'), body: tr('buddy.plainCantBookHereNowOldOnesWork') },
    title: tr('buddy.bookingsCityPaused'),
    body: tr('buddy.theCitysRolloutPausedSoNewBookings'),
    unblock: tr('buddy.itMustBeResumed', { rolloutAdmin: ROLLOUT_ADMIN }),
  }),
  city_beta_access_required: () => ({
    gate: 'rent_buddy_beta_access',
    plain: { title: tr('buddy.plainCityByInvitation'), body: tr('buddy.plainNoInvitationForCityYet') },
    title: tr('buddy.thisCityBeta'),
    body: tr('buddy.theCitysRolloutBetaStageAccountHas'),
    unblock: tr('buddy.anAdminGrantsAccountBetaAccessCity'),
  }),
  beta_access_required: () => ({
    gate: 'RENT_BUDDY_BETA_ONLY_MODE + rent_buddy_beta_access',
    plain: { title: tr('buddy.plainByInvitation'), body: tr('buddy.plainNoInvitationYet') },
    title: tr('buddy.rentBuddyBetaOnly'),
    body: tr('buddy.betaOnlyNoAccess', { flag: 'RENT_BUDDY_BETA_ONLY_MODE' }),
    unblock: tr('buddy.anAdminGrantsBetaOrTurnsFlagOff', { flag: 'RENT_BUDDY_BETA_ONLY_MODE' }),
  }),
  location_unavailable: () => ({
    gate: 'rent_buddy_launch_controls',
    plain: { title: tr('buddy.plainCantBookHereYet'), body: tr('buddy.plainKindNotOpenForPlace') },
    title: tr('buddy.noLaunchControlCoversBooking'),
    body: tr('buddy.launchControlsDenyDefaultThereNoEnabled'),
    unblock: tr('buddy.anAdminAddsEnablesLaunchControlLocation'),
  }),
  restrictions_unavailable: () => ({
    gate: 'rent_buddy_launch_controls (unreadable)',
    plain: { title: tr('buddy.plainPlaceNotChecked'), body: tr('buddy.plainCouldNotSeeWhetherOpen') },
    title: tr('buddy.availabilityHereCouldntChecked'),
    body: tr('buddy.theLaunchControlTableCouldNotRead'),
    unblock: tr('buddy.tryAgainShortlyIfPersistsDatabaseNeeds'),
  }),
  verification_required: () => ({
    gate: 'rent_buddy_launch_controls.require_id_verification / RENT_BUDDY_MVP_MODE',
    plain: { title: tr('buddy.yourIdNeedsVerifyingFirst'), body: tr('buddy.verifyIdOnceComeStraightBack') },
    title: tr('buddy.yourIdNeedsVerifyingFirst'),
    body: tr('buddy.thisLocationMvpLaunchPhaseRequiresVerified'),
    unblock: tr('buddy.verifyIdOnceComeStraightBack'),
    action: { label: tr('buddy.verifyMyId'), route: '/profile/verification' },
  }),
  age_verification_required: () => ({
    gate: 'rent_buddy_launch_controls (age)',
    plain: { title: tr('buddy.yourDateBirthNeeded'), body: tr('buddy.plainMinimumAgeAddBirthDate') },
    title: tr('buddy.yourDateBirthNeeded'),
    body: tr('buddy.theLaunchControlLocationChecksAgeProfile'),
    unblock: tr('buddy.addDateBirthProfileThenTryAgain'),
  }),
  age_requirement: () => ({
    gate: 'rent_buddy_launch_controls.min_age / nightlife_min_age',
    plain: { title: tr('buddy.plainThereIsMinimumAge'), body: tr('buddy.plainProfileBelowMinimumAge') },
    title: tr('buddy.youreUnderLocationsMinimumAge'),
    body: tr('buddy.theLaunchControlLocationSetsMinimum'),
    unblock: tr('buddy.onlyAdminCanChangeMinimumAgeAdmin'),
  }),
  access_limited: () => ({
    gate: 'rent_buddy_user_limits',
    plain: { title: tr('buddy.yourRentBuddyAccessLimited'), body: tr('buddy.plainLimitOnAccount') },
    title: tr('buddy.yourRentBuddyAccessLimited'),
    body: tr('buddy.anAdminHasPlacedLimitAccountExample'),
    unblock: tr('buddy.contactSupportAdminLiftsAccountLimits'),
  }),
  offers_unavailable: () => ({
    gate: 'RENT_BUDDY_OFFERS_ENABLED',
    plain: { title: tr('buddy.plainOffersNotNow'), body: tr('buddy.plainOfferBookingOff') },
    title: tr('buddy.offerBookingsAreOff'),
    body: tr('buddy.offersOffDuringMvp', { mvp: 'RENT_BUDDY_MVP_MODE', flag: 'RENT_BUDDY_OFFERS_ENABLED' }),
    unblock: tr('buddy.anAdminTurnsFlagOn', { flag: 'RENT_BUDDY_OFFERS_ENABLED' }),
  }),
  packages_unavailable: () => ({
    gate: 'RENT_BUDDY_PACKAGES_ENABLED',
    plain: { title: tr('buddy.plainPackagesNotNow'), body: tr('buddy.plainPackageBookingOff') },
    title: tr('buddy.packageBookingsAreOff'),
    body: tr('buddy.packagesOffDuringMvp', { mvp: 'RENT_BUDDY_MVP_MODE', flag: 'RENT_BUDDY_PACKAGES_ENABLED' }),
    unblock: tr('buddy.anAdminTurnsFlagOn', { flag: 'RENT_BUDDY_PACKAGES_ENABLED' }),
  }),
  category_not_available: () => ({
    gate: 'RENT_BUDDY_MVP_MODE (category list)',
    plain: { title: tr('buddy.plainCategoryNotOpenYet'), body: tr('buddy.plainCategoriesForNow') },
    title: tr('buddy.thisCategoryIsntOpenMvpPhase'),
    body: tr('buddy.mvpLimitsCategories', { mvp: 'RENT_BUDDY_MVP_MODE' }),
    unblock: tr('buddy.chooseThoseCategoriesOrFlagOff', { mvp: 'RENT_BUDDY_MVP_MODE' }),
  }),
  nightlife_disabled: () => ({
    gate: 'RENT_BUDDY_NIGHTLIFE_ENABLED / rent_buddy_global_controls.nightlife_paused',
    plain: { title: tr('buddy.plainNightlifeNotNow'), body: tr('buddy.plainChooseOtherCategory') },
    title: tr('buddy.nightlifeBookingsAreOff'),
    body: tr('buddy.nightlifeFlagOffOrPaused', { flag: 'RENT_BUDDY_NIGHTLIFE_ENABLED' }),
    unblock: tr('buddy.anAdminTurnsNightlifeOn', { flag: 'RENT_BUDDY_NIGHTLIFE_ENABLED' }),
  }),
  group_bookings_unavailable: () => ({
    gate: 'RENT_BUDDY_GROUP_BOOKINGS_ENABLED',
    plain: { title: tr('buddy.plainGroupsOverFour'), body: tr('buddy.plainFourOrFewer') },
    title: tr('buddy.groupBookingsAreOff'),
    body: tr('buddy.groupsOver4Refused', { mvp: 'RENT_BUDDY_MVP_MODE', flag: 'RENT_BUDDY_GROUP_BOOKINGS_ENABLED' }),
    unblock: tr('buddy.bookFor4OrFlagOn', { flag: 'RENT_BUDDY_GROUP_BOOKINGS_ENABLED' }),
  }),
};

/**
 * The gate behind a refusal, or `null` when the code is not a gate refusal
 * (an ordinary failure, a validation error, a state conflict) — those keep
 * their own error treatment.
 */
export function describeGateRefusal(
  code: string | null | undefined,
  gate?: string | null,
): GateRefusal | null {
  if (!code) return null;
  if (code === 'feature_disabled') {
    if (gate && KILL_SWITCHES.has(gate)) return killSwitch(gate);
    return masterSwitch();
  }
  const make = BY_CODE[code];
  return make ? make(gate ?? undefined) : null;
}

/** True when this refusal is a gate, and so gets the gate state rather than an error. */
export function isGateRefusal(code: string | null | undefined, gate?: string | null): boolean {
  return describeGateRefusal(code, gate) !== null;
}

/** The layout's own refusal: the master switch read as OFF (not unreadable). */
export function masterSwitchOffRefusal(): GateRefusal {
  return masterSwitch();
}

import { formatList, tr } from '../i18n/index.ts';

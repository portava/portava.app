/** What a recorded answer to an outing request says to a person. The server sends only its name. */
export const receiptMessage: Record<string, string> = {
  moved: tr('gems.theMeetingWasUpdated'),
  ended: tr('gems.theOutingHasEnded'),
  invalid_meeting_time: tr('gems.chooseFutureMeetingDeadlineWithinOuting'),
  checked_in: tr('gems.yourPartyCheckedIn'),
  started: tr('gems.theOutingStarted'),
  paused: tr('gems.admissionsArePaused'),
  open: tr('gems.admissionsAreOpen'),
  waitlist_enabled: tr('gems.newWaitlistRequestsOpen'),
  waitlist_disabled: tr('gems.newWaitlistRequestsClosed'),
  pending: tr('gems.theHostReceivedPartyRequest'),
  approved: tr('gems.theApprovalWasRecorded'),
  withdrawn: tr('gems.theWithdrawalWasRecorded'),
  waitlisted: tr('gems.thePartyJoinedWaitlist'),
  held: tr('gems.thePlacesHeldUntilOfferExpires'),
  waitlist:
    tr('gems.thereTooFewPlacesPartyCanJoin'),
  request: tr('gems.placesAvailableCanRequestThemNow'),
  full: tr('gems.thereTooFewPlacesWholeParty'),
  party_mismatch: tr('gems.thePartySizeChangedReviewCurrentRequest'),
  request_changed: tr('gems.thisRequestChangedReviewCurrentState'),
  refresh_checkpoint: tr('gems.theMeetingChangedReviewNewMeetingPoint'),
  traveler_must_confirm_change:
    tr('gems.theTravelerMustAcceptChangedMeeting'),
  approval_closed: tr('gems.approvalClosedRequest'),
  joining_closed: tr('gems.theOutingClosedNewRequests'),
  no_active_change: tr('gems.theMeetingConfirmationWindowHasClosed'),
  active_parties: tr('gems.thisOutingStillHasActiveParties'),
  unpublished: tr('gems.theOutingRemovedFromPublicLivePlans'),
  cohost_removed: tr('gems.cohostApprovalAccessHasBeenRemoved'),
};

import { tr } from '../../i18n/index.ts';

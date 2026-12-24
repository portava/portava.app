import { codeText, tr } from '../../i18n/index.ts';

// What the server calls the state of a party or the outcome of a step, as a word inside our own sentence: "Your party
// of 2 is {state}", "Booking result: {outcome}". Some of them ("open", "held", "full") mean something else elsewhere in
// the app, so they are not in the shared list of codeText().
const WORDS: Record<string, string> = {
  pending: tr('gems.roamPending'),
  waitlisted: tr('gems.roamWaitlisted'),
  held: tr('gems.roamHeld'),
  reconfirm: tr('gems.roamReconfirm'),
  approved: tr('gems.roamApproved'),
  checked_in: tr('gems.roamCheckedIn'),
  expired: tr('gems.roamExpired'),
  withdrawn: tr('gems.roamWithdrawn'),
  ended: tr('gems.roamEnded'),
  closed: tr('gems.roamClosed'),
  not_confirmed: tr('gems.roamNotConfirmed'),
  unavailable: tr('gems.roamUnavailable'),
  declined: tr('gems.roamDeclined'),
  hosting: tr('gems.roamHosting'),
  request_changed: tr('gems.roamRequestChanged'),
  no_active_request: tr('gems.roamNoActiveRequest'),
  no_pending_request: tr('gems.roamNoPendingRequest'),
  refresh_checkpoint: tr('gems.roamRefreshCheckpoint'),
  active_parties: tr('gems.roamActiveParties'),
  unpublished: tr('gems.roamUnpublished'),
  invalid_meeting_time: tr('gems.roamInvalidMeetingTime'),
  moved: tr('gems.roamMoved'),
  started: tr('gems.roamStarted'),
  waitlist_enabled: tr('gems.roamWaitlistEnabled'),
  waitlist_disabled: tr('gems.roamWaitlistDisabled'),
  cohost_removed: tr('gems.roamCohostRemoved'),
  open: tr('gems.roamOpen'),
  paused: tr('gems.roamPaused'),
  party_mismatch: tr('gems.roamPartyMismatch'),
  party_unavailable: tr('gems.roamPartyUnavailable'),
  joining_closed: tr('gems.roamJoiningClosed'),
  full: tr('gems.roamFull'),
  waitlist: tr('gems.roamWaitlist'),
  request: tr('gems.roamRequest'),
  no_active_change: tr('gems.roamNoActiveChange'),
  already_current: tr('gems.roamAlreadyCurrent'),
  traveler_must_confirm_change: tr('gems.roamTravelerMustConfirmChange'),
  approval_closed: tr('gems.roamApprovalClosed'),
  published: tr('gems.roamPublished'),
  created: tr('gems.roamCreated'),
  attached: tr('gems.roamAttached'),
  acknowledged: tr('gems.roamAcknowledged'),
};

/** A state or an outcome as a person reads it. One that a newer server adds is shown in its own words. */
export const roamWord = (code: string): string => WORDS[code] ?? codeText(code);

const MEDIA: Record<string, string> = { image: tr('gems.image'), video: tr('gems.video') };
export const mediaWord = (kind: string): string => MEDIA[kind] ?? codeText(kind);

const AUDIENCE: Record<string, string> = { public: tr('gems.forPublic'), group: tr('gems.forGroup') };
export const audienceWord = (audience: string): string => AUDIENCE[audience] ?? codeText(audience);

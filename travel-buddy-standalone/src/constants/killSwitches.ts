export const KILL_SWITCH_LABELS: Record<string, string> = {
  disable_posting: 'Posting disabled', // i18n-ignore: staff read these, and work in English
  disable_messaging: 'Messaging disabled', // i18n-ignore: the same
  disable_signups: 'Sign-ups disabled', // i18n-ignore: the same
  disable_rent_buddy_booking: 'Rent Buddy booking disabled', // i18n-ignore: the same
  invite_only_beta: 'Invite-only mode', // i18n-ignore: the same
};

export const KILL_SWITCH_FLAGS = Object.keys(KILL_SWITCH_LABELS);

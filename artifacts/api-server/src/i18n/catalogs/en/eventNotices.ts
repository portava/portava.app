/** Pushes and notices about events, to the people who go, wait or ask to come, and to the host. {event} is the title its host gave it. */
export const eventNotices = {
  // Stand-ins when the title could not be read.
  anEventFirst: "An event",
  theEvent: "the event",
  yourEvent: "your event",
  eventFirst: "Event",

  updatedTitle: "Event updated",
  updatedBody: '"{event}" has been updated — check the details.',
  cancelledTitle: "Event cancelled",
  cancelledBody: '"{event}" has been cancelled.',
  cancelledBodyByHost: '"{event}" has been cancelled by the host.',
  postponedTitle: "Event postponed",
  postponedBody: '"{event}" has been postponed. Stay tuned for updates.',
  /** The text below it is the host's own. */
  announcementTitle: "Update: {event}",
  reviewTitle: "How was the event?",
  reviewBody: 'Leave a review for "{event}" — your feedback helps the community.',
  reviewBodyShort: 'Leave a review for "{event}"',

  joinRequestTitle: "New join request",
  joinRequestBody: 'Someone wants to join "{event}"',
  joinApprovedTitle: "You're in! 🎉",
  joinApprovedBody: 'Your request to join "{event}" was approved.',
  joinDeclinedTitle: "Join request declined",
  joinDeclinedBody: 'Your request to join "{event}" was declined.',
  inviteTitle: "You're invited!",
  inviteBody: "You received an event invitation.",

  spotOpenedTitle: "A spot opened up!",
  spotOpenedBody: "You're next on the waitlist. Open the event to check the deadline and accept.",
  spotWithdrawnTitle: "Spot no longer available",
  spotWithdrawnBody: "The host reduced the number of spots. You keep your place on the waitlist.",
  spotWithdrawnBodyLong: "The host reduced the number of spots, so the spot offered to you was withdrawn. You keep your place on the waitlist.",

  /** What a person agrees to before past events shape the suggestions (lib/masterRanking/publish.ts). A change of its meaning needs a new version there. */
  historyConsent: "Use categories from my confirmed attendance at past public events to personalize event suggestions on this surface until the selected expiry. I can withdraw this permission at any time.",
} as const;

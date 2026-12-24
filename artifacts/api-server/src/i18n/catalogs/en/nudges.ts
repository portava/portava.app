/** What Compass says without being asked: about today's plan, the weather, a saved event, a layover. */
export const nudges = {
  // Stands in the lists for a reminder whose event is not open to the reader any more, or could not be checked.
  closedReminderTitle: "Reminder about a saved event",
  closedReminderBody: "The details are not available right now.",

  // A layover that changed. The body lists what changed, up to three of these, with ";" between them.
  layoverChangedTitle: "Your layover options changed",
  layoverMovedTitle: "Your layover window moved",
  layoverVerdict: "the landside verdict changed",
  layoverReturnState: "the return state changed",
  layoverTier: "the layover tier changed",
  layoverOptionsLost: { other: "{count} planned option(s) no longer fit" },
  layoverOptionsGained: { other: "{count} new option(s) fit" },
  layoverUsableTime: { other: "usable time moved by {count} min" },
  layoverDeadline: { other: "the return deadline moved by {count} min" },
  layoverReasonCodes: "new reason code(s): {codes}", // English lists the codes; the other languages have words for them (layoverWord)
} as const;

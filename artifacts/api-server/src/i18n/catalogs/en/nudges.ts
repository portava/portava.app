/** What Compass says without being asked: about today's plan, the weather, a saved event, a layover. */
export const nudges = {
  yourNextStop: "your next stop",
  savedEventTitle: "Saved event starting soon",
  savedEventBody: "{event} starts at {time}.",
  // Stands in the lists for a reminder whose event is not open to the reader any more, or could not be checked.
  closedReminderTitle: "Reminder about a saved event",
  closedReminderBody: "The details are not available right now.",
  leaveEarlierTitle: "Leave earlier to make your next stop",
  leaveEarlierBody: { other: "Travel to {stop} takes longer than the time left — head out about {count} min earlier." },
  rainTitle: "Rain expected in {city} today",
  rainBody: "{summary} with {amount} mm forecast — your plans today may need an indoor backup.",
  clearTitle: "Clear skies in {city}",
  clearBody: "{summary}, {range}°C — a good window for today's plans.",
  meetupCancelledTitle: "A meetup you joined was cancelled",
  meetupCancelledBody: "{meetup} is now cancelled.",
  meetupConfirmedTitle: "Your meetup is confirmed",
  meetupConfirmedBody: "{meetup} is now confirmed.",
  freeTimeTitle: "You have a free block today",
  freeTimeBody: "Nothing on your plan for the rest of today — want ideas nearby?",
  freeTimeBodyHours: { other: "Nothing on your plan for about {count} hours — want ideas nearby?" },
  nextUpTitle: "Next up on your plan",
  nextUpBody: { other: "{item} starts in about {count} min." },
  earlyTitle: "You're ahead of schedule",
  earlyBody: { other: "About {count} min until {item} — room for a detour nearby." },
  rideHomeTitle: "Heading back soon?",
  rideHomeBody: "It's getting late — want a hand planning a safe way back?",

  // The day's weather in a word or two; it stands in {summary}.
  weatherClear: "Clear sky",
  weatherCloudy: "Partly cloudy",
  weatherFog: "Foggy",
  weatherRain: "Rain",
  weatherSnow: "Snow",
  weatherShowers: "Showers",
  weatherStorm: "Thunderstorms",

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

/**
 * Notices about somebody's safety: Safe Return, calls for help, live location, a return to the airport.
 * They are read in a hurry and by people who worry: short, plain, and nothing that is not known.
 */
export const safety = {
  reminderTitle: "Safe Return check-in",
  reminderBody: "Are you back okay? Tap to confirm you're safe.",
  reminderBodyBuddy: "Your time with your Buddy is over. Are you all right? Tap to open your booking.",
  missedTitle: "Missed Safe Return check-in",
  missedBody: "Your timer expired. Tap to confirm you're okay or get help.",
  checkInPromptTitle: "🛡️ Safe Return check-in",
  checkInPromptBody: "Please check in — time remaining before alert",
  checkInPromptBodyLeft: "Please check in — {time} remaining before alert",

  // To the people somebody chose, when that person has not come back.
  alertTitle: "{name} missed their check-in",
  alertBody: "They were last in {area} and expected back by {time}",
  alertBodyPlace: "They were last around {place} in {area} and expected back by {time}",
  alertBodyPlanUnchecked: "They were last in {area} (they had a plan, but we could not check its place) and expected back by {time}",
  // What is not known is said in a sentence of its own, never as a word in the place of the area or the time.
  alertBodyAreaUnknown: "They were last in an unknown area and expected back by {time}",
  alertBodyTimeUnknown: "They were last in {area}. The time they were expected back is not known.",
  alertBodyAreaAndTimeUnknown: "They were last in an unknown area. The time they were expected back is not known.",
  alertBodyPlaceAreaUnknown: "They were last around {place} in an unknown area and expected back by {time}",
  alertBodyPlaceTimeUnknown: "They were last around {place} in {area}. The time they were expected back is not known.",
  alertBodyPlaceAreaAndTimeUnknown: "They were last around {place} in an unknown area. The time they were expected back is not known.",
  alertBodyPlanUncheckedAreaUnknown: "They were last in an unknown area (they had a plan, but we could not check its place) and expected back by {time}",
  alertBodyPlanUncheckedTimeUnknown: "They were last in {area} (they had a plan, but we could not check its place). The time they were expected back is not known.",
  alertBodyPlanUncheckedAreaAndTimeUnknown: "They were last in an unknown area (they had a plan, but we could not check its place). The time they were expected back is not known.",
  clearedTitle: "{name} is safe",
  clearedBody: "{name} confirmed they're okay",
  clearedBodyNobody: "They confirmed they're okay",

  liveShareTitle: "{actor} shared their location",
  liveShareBody: "Live location sharing is active. No exact coordinates are shown.",
  liveShareHidden: "Live location active — open the app to view.",
  contactAddedTitle: "{actor} shared their location with you",
  contactAddedBody: "{actor} added you as a Safe Return contact",
  /** Stands where a coordinate or an address was taken out of a text. */
  locationRemoved: "[location]",
  coordinatesRemoved: "[location removed]",
  addressRemoved: "[address removed]",

  // In a conversation
  alarmTitle: "Safety alert",
  alarmBody: "{actor} raised a safety alert",
  alarmBody_need_help: "{actor} asked for help",
  alarmBody_heads_up: "{actor} raised a safety heads-up",
  alarmBody_all_clear: "{actor} posted ALL CLEAR",
  allClearTitle: "All clear",
  allClearBody: "{actor} posted ALL CLEAR",

  // To the host of a trip or an event
  needHelpTitle: "Circle safety alert",
  needHelpBody: "{actor} may need assistance. Tap to check in with them.",
  needHelpBodyIn: "{actor} may need assistance during {context}. Tap to check in with them.",

  // To administrators. They name nobody.
  buddyAlertTitle: "Safety alert",
  buddyAlertBody: "A Buddy safety alert is open.",
  buddyAlertBodyUnchecked: "An emergency alert arrived. We could not check yet who it concerns. Open the list.",

  // The way back to the airport
  returnTitle_explore: "You have more time on your layover",
  returnTitle_start_heading_back: "Start heading back to the airport",
  returnTitle_leave_now: "Head back to the airport now",
  returnTitle_get_help: "Your connection is at risk",
  returnBody_explore: "You have time — explore.",
  returnBody_start_heading_back: "Start wrapping up and plan your way back.",
  returnBody_leave_now: "Head back to the airport now.",
  returnBody_get_help: "Your connection is at risk — get to the airport and find help.",
  bookedTravelerTitle: "Your booked traveler",
  bookedTravelerBody: "Your booked traveler is heading back to the airport.",
} as const;

/** Trip Heartbeat and its suggested fixes (compass/CompassAutopilotEngine.ts). Stored in English with the suggestion and translated when read. */
export const heartbeat = {
  // {min} is a number of minutes. English writes the unit in the sentence; elsewhere the value brings its unit (i18n/format.ts).
  overlaps: "\"{first}\" ({start}–{end}) overlaps \"{second}\" at {time}.",
  shortGap: "\"{first}\" ends {end}, \"{second}\" starts {time} — only {gap} min gap but getting there takes about {min} min.",
  weatherClash: "\"{title}\" on {day} clashes with the forecast ({weather}, {mm} mm) — it's an outdoor plan.",
  meetupCancelled: "\"{title}\" is linked to a meetup that was cancelled.",
  cancelled: "\"{title}\" was cancelled.",
  cancelledNote: "\"{title}\" was cancelled — {note}.",
  delayed: "Transport for \"{title}\" is delayed about {min} min.",
  delayedNote: "Transport for \"{title}\" is delayed about {min} min — {note}.",
  mayBeClosed: "\"{title}\" may be closed at the planned time.",
  mayBeClosedNote: "\"{title}\" may be closed at the planned time — {note}.",
  // What is suggested, after the problem ({issue} is one of the sentences above)
  startLater: "{issue} Suggest starting \"{title}\" {min} min later.",
  startEarlier: "{issue} Suggest starting \"{title}\" {min} min earlier to free up the gap.",
  shiftLater: "{issue} Suggest shifting it {min} min later.",
  markCancelled: "{issue} Suggest marking it cancelled. Everything else stays as planned.",
  markCancelledMoveUp: "{issue} Suggest marking it cancelled and moving \"{title}\" up to use the freed time. Everything else stays as planned.",
  indoorInstead: "{issue} Consider an indoor alternative or a different day.",
  markTentative: "{issue} Suggest marking it tentative until hours are confirmed.",
  // Coming weather
  rainOn: "Rain on {day}",
  rainOnDetail: "{weather}, {mm} mm — plans that day may need an indoor backup.",
  // Why a fix was not made
  gone: "{title}: item no longer exists",
  fixed: "{title}: item is Fixed — never auto-moved",
  notPermitted: "{title}: not permitted by your autopilot settings",
  followsLayover: "{title}: it follows your layover. Open the layover to change it.",
  notYours: "{title}: Only the person who added this private plan can change it.",
  notChecked: "{title}: We could not check this plan item right now. Please try again shortly.",
} as const;

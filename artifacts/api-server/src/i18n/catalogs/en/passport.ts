/** What a passport says about where somebody is and what two people share (services/passport). Built in English, because its parts are compared and cached, and translated as it is sent. */
export const passport = {
  // Where a person is now
  home: "Home",
  travelingIn: "Traveling · {city}",
  traveling: "Traveling",
  exploring: "Exploring",
  openToPlans: "Open to Plans",
  atEventIn: "At Event · {city}",
  atEvent: "At Event",
  withCrew: "With Crew",
  unavailable: "Unavailable",
  // What the reader and the owner share
  noOverlap: "No overlap yet",
  someOverlap: "Some overlap",
  goodOverlap: "Good travel overlap",
  strongOverlap: "Strong travel overlap",
  sameCity: "Both in the same city",
  freeTonight: "Both free tonight",
  mutualFollows: { one: "{count} mutual follow", other: "{count} mutual follows" },
  sharedCities: { one: "{count} shared city", other: "{count} shared cities" },
  sharedInterests: "Shared interests",
  tripsTogether: { one: "{count} trip together", other: "{count} trips together" },
  sameDestination: "Both heading to the same place",
  sharedMoments: { one: "{count} Shared Moment", other: "{count} Shared Moments" },
  days: { one: "{count} day", other: "{count} days" },
} as const;

/** What our own ideas for a layover are about, and the lodging and lounges an airport published. Stored with the layover in English. */
export const layoverIdeaAbout = {
  loungeWith: "Use your lounge access to relax, eat, and recharge.",
  loungeWithout: "Find a quiet gate area or pay-per-use lounge to rest.",
  diningAbout: "Explore terminal restaurants — many airports have excellent local food options.",
  dutyFreeAbout: "Browse duty-free, local souvenirs, and travel essentials.",
  artAbout: "Many international airports feature galleries, cultural exhibits, and installations.",
  sleepPodAbout: "Catch some sleep at a transit hotel or airport sleep pod.",
  cityTourHalfDay: "A short exploration of {city}'s highlights — ideal for a half-day layover.",
  cityTourQuick: "A short exploration of {city}'s highlights — ideal for a quick layover.",
  // From the airport's published information. {access} is what it says about who may enter, as it was entered.
  lodging: "{kind} airside. Checked against the airport's official information.",
  lodgingOpen: "{kind} airside, {hours}. Checked against the airport's official information.",
  transitHotel: "Transit hotel",
  sleepPods: "Sleep pods",
  airportHotel: "Airport hotel",
  restArea: "Rest area",
  airsideLounge: "Airside lounge.",
  airsideLoungeOpen: "Airside lounge, {hours}.",
  airsideLoungeFor: "Airside lounge — {access}.",
  airsideLoungeOpenFor: "Airside lounge, {hours} — {access}.",
  openAlways: "open 24 hours",
  openBetween: "open {from}–{to} local time",
} as const;

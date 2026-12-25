/** Single notes on the screens of a trip: how sure times are, facts about a country, drafts. */
export const tripInfo = {
  straightLine: "Travel times are straight-line lower bounds, not measured routes. A schedule shown as workable may still not be.",
  allRouted: "Travel times are routed estimates for the departure time. A schedule shown as workable can still be disrupted.",
  someRouted: "Some travel times are routed estimates; the rest are straight-line lower bounds, not measured routes. A schedule shown as workable may still not be.",
  emergencyNumbers: "Confirm emergency numbers locally on arrival — they vary by region and can change.",
  entryRules: "Entry and visa rules change without notice. Portava shows curated data with a last-verified date — always confirm with the official government source before you travel.",
  addLanding: "Add flight reservations with a landing time to populate the arrival board.",
  reviewDraft: "Review and confirm to create this trip.",
  // Titles that stand in the place of a plan the reader may not see, or that could not be checked
  privatePlan: "Private plan",
  planNotLoaded: "Plan not loaded",
  // Which day of the trip it is
  beforeTrip: "Before trip",
  afterTrip: "After trip",
  tripDay: "Day {number}",
  // Asked after a trip about a plan nobody marked as done (TripCloseout.ts); {plan} is its place or title
  madeItTo: "Did you make it to {plan}?",
  madeItToThatPlan: "Did you make it to that plan?",
  fromSuggestion: "From a §13 opportunity: {why}",
  fromIdeas: "Added from the ideas for your free time.",
} as const;

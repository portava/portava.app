/** How busy a suggested place is and how fresh that is (lib/inputAssistance/liveSuggestions.ts). */
export const inputLive = {
  pickingUp: "Starting to pick up",
  gettingBusier: "Getting busier",
  atBusiest: "At its busiest",
  steady: "Holding steady",
  windingDown: "Winding down",
  thinningOut: "Thinning out",
  movingOn: "Crowd moving on",
  veryQuiet: "Very quiet right now",
  quiet: "Quiet right now",
  moderate: "Moderately busy",
  busy: "Busy right now",
  packed: "Packed right now",
  confirmed: "Recently confirmed",
  // English writes the unit in the sentence; elsewhere {minutes}, {hours} and {days} bring it
  justNow: "Updated just now",
  minutesAgo: "Updated {minutes}m ago",
  hoursAgo: "Updated {hours}h ago",
  daysAgo: "Updated {days}d ago",
} as const;

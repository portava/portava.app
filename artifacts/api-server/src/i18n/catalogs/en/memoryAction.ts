/** Going to the place of a memory again: what the memory says about the past, and what is known about now (services/memory/memoryActionService.ts). Why something cannot be done stands with the refusals in i18n/errors. */
export const memoryAction = {
  saved: "Saved",
  recordedOn: "This Memory records being at {place} on {date}.",
  recorded: "This Memory records being at {place}.",
  pastOnly: "from the Memory — a record of the past, not of now",
  openNow: "{place} is open right now.",
  closedNow: "{place} is closed right now.",
  checkedVia: "checked {at} via {source}",
  noCoordinates: "This place has no stored coordinates, so no live record can be confirmed as this place and nothing may be said about whether it is open now.",
  noLiveRecord: "No live record was confirmed as this place, or no live source answered, so nothing may be said about whether it is open now.",
  noHours: "{place}: a live source answered but published no opening hours.",
  bothClaims: "Two separate claims: one historical, one a fresh reading of the world. Do not present either as evidence for the other.",
  historicalOnly: "Historical only. This says where the user has been, not what is true there now — no fresh world reading was available, so no current claim may be made.",
  // Why free time on a trip was not looked at. It stands behind a line of the app that says so
  tripsUnread: "Your trips could not be read, so free time was not checked.",
  noTripChosen: "No trip was chosen, so free time was not checked.",
  freeTimeUnread: "Free time on this trip could not be checked.",
  whereItHappened: "Where this Memory happened",
} as const;

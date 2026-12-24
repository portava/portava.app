/** Words for the codes of a layover: what the certified record names by a code and a person reads as a word. Found by the code, never by the English text. */
export const layoverWord = {
  // The reason codes (LAYOVER_REASON_CODES), as they stand in a list inside a sentence. Beside the answers the app has its own titles for them (layoverReasonCodes.ts).
  ENTRY_NOT_CONFIRMED: "entry permission not confirmed",
  BAGGAGE_STATUS_CRITICAL_UNKNOWN: "bag routing not known",
  INSUFFICIENT_USABLE_TIME: "not enough usable time",
  SECURITY_WAIT_HIGH: "security queue running long",
  RETURN_ROUTE_UNRELIABLE: "the way back is not dependable",
  AIRPORT_CHANGE_REQUIRED: "you have to change airports",
  SELF_TRANSFER_FRICTION: "self-transfer connection",
  DATA_STALE: "some of the data is out of date",
  SOURCE_CONFLICT: "sources disagree",
  TRAFFIC_DEGRADED: "ground transport is degraded",
  FLIGHT_MOVED_EARLIER: "your flight moved earlier",
  FLIGHT_DELAY_CREATED_OPPORTUNITY: "a delay widened your window",
  RETURN_THRESHOLD_REACHED: "time to head back",
  RECOMMENDATION_EXPIRED: "a suggestion has expired",
  AIRPORT_MATURITY_LIMITED: "limited data for this airport",
  // Why leaving the airport is not confirmed (LandsideCaution)
  tight_window: "your time window is tight",
  entry_unconfirmed: "entry to the country could not be confirmed",
  // How sure an estimate is
  HIGH: "high",
  MEDIUM: "medium",
  LOW: "low",
  INSUFFICIENT: "not enough",
  unknown: "unknown",
  // What could not be measured about the way back
  reliability: "how dependable the route is",
  queueFriction: "queues",
  weather: "weather",
  airportReentryMinutes: "getting back into the airport",
  // What the traveller has to do about the way back (RETURN_REQUIRED_ACTIONS)
  explore: "time to explore",
  start_heading_back: "start heading back",
  leave_now: "head back now",
  get_help: "get to the airport and find help",
  // What a layover's own status is called
  active: "active",
  returning: "on the way back",
  completed: "completed",
  cancelled: "cancelled",
  expired: "expired",
} as const;

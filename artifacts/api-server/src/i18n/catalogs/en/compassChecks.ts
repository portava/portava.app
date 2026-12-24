/** What the server puts in place of, or below, an answer of the assistant that claims more than was checked. */
export const compassChecks = {
  unknownHours: "I couldn’t verify the opening or closing time.",
  unknownPrice: "I couldn’t verify the admission price.",
  freeAdmission: "{name} is listed with free admission.",
  // The note below an answer. The parts follow each other in one paragraph.
  note: "Grounding note:",
  live_claim_without_verified_source: "no source checked live in this turn, so treat anything above about conditions right now as last-known rather than checked just now.",
  wait_time_without_source: "no wait or queue reading was returned by any tool in this turn, so any wait figure above is not a measurement.",
  crowd_claim_without_observation: "no crowd reading was returned by any tool in this turn, so any statement above about how busy a place is right now is not a measurement.",
  travel_duration_without_route: "no route or travel time was returned by any tool in this turn, so any journey time above is an estimate rather than a measured route.",
  truth_class_not_qualified: "the evidence behind at least one place above is not an observation (a prediction, an inference, disagreeing reports, stale data, or no current evidence), so any state asserted about it above carries that qualification even where the sentence dropped it.",
} as const;

/** What does not fit together in a trip (domain/trips/invariants/TripSpatialConsistency.ts), written in English with the finding and translated when it is sent. */
export const planFinding = {
  planOutsideStage: "This plan is scheduled outside the dates of the stage it belongs to.",
  planFarFromStage: "This plan is {km} km from the place its stage is anchored to.",
  samePlaceName: { other: "{count} plans are called \"{name}\" and point at {places} different places." },
} as const;

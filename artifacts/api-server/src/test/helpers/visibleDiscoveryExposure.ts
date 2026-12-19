/** One ordered, canonical Discovery exposure shared by the narrow outcome doubles. */
export const visibleDiscovery = {
  recommendation_id: "v".repeat(22),
  served_at: "2025-06-01T00:00:00.000Z",
  first_visible_at: "2025-06-01T00:00:01.000Z",
};

export function claimedExposureFilter(expression: string) {
  const token = /^recommendation_id\.eq\.([A-Za-z0-9_-]{22}),features->>recommendationId\.eq\.\1$/.exec(expression)?.[1];
  if (!token) throw new Error("unexpected claimed exposure filter");
  return (row: any) => row.recommendation_id === token || row.features?.recommendationId === token;
}

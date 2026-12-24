/** The source the server writes for a layover in a trip's plan (one row per layover, added by the traveller themselves). */
export const isLayoverPlanSource = (sourceType: string): boolean => sourceType === 'layover_session';

/**
 * The layover a row of the plan stands for, when it is the viewer's own. Null for every other row.
 *
 * To anybody else the server sends such a row as "Private plan", without its source. An owner can share the place of a
 * plan with somebody on the trip, and then its source comes along: that layover does not open for them, so whose row it is
 * is compared as well.
 */
export function ownLayoverOf(item: { sourceType: string; sourceId: string | null; creatorId: string }, viewerId: string): string | null {
  return isLayoverPlanSource(item.sourceType) && item.sourceId && item.creatorId === viewerId ? item.sourceId : null;
}

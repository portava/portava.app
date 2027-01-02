import { planEndInstant } from './planTime.ts';

/** The source the server writes for a layover in a trip's plan (one row per layover, added by the traveller themselves). */
export const isLayoverPlanSource = (sourceType: string): boolean => sourceType === 'layover_session';

type PlanRow = { sourceType: string; sourceId: string | null; creatorId: string };

/**
 * The layover a row of the plan stands for, when it is the viewer's own. Null for every other row.
 *
 * To anybody else the server sends such a row as "Private plan", without its source. An owner can share the place of a
 * plan with somebody on the trip, and then its source comes along: that layover does not open for them, so whose row it is
 * is compared as well.
 */
export function ownLayoverOf(item: PlanRow, viewerId: string): string | null {
  return isLayoverPlanSource(item.sourceType) && item.sourceId && item.creatorId === viewerId ? item.sourceId : null;
}

const OVER: readonly string[] = ['done', 'cancelled', 'skipped'];

/**
 * Whether the viewer's own layover still decides what its row says: the title, kind, status, day, times and place, and that
 * the row is there at all. The server refuses to change those from the plan while the layover is live, so they are not
 * offered then. Once it is over the row is like any other, and so is one whose end the server did not say.
 */
export function followsLayover(item: PlanRow & { status: string; endInstant?: string | null }, viewerId: string): boolean {
  const end = planEndInstant(item);
  return ownLayoverOf(item, viewerId) !== null && !OVER.includes(item.status) && end !== null && Date.parse(end) > Date.now();
}

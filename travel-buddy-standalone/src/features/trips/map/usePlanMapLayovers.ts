/**
 * The viewer's own layovers on the map of the plan: "Map" in the Trip Plan of a trip's page (census-trips TR425).
 *
 * That map shows the plan's shared places. A layover is one person's, and the plan keeps it without a place, so that
 * nothing measures the trip by way of it. Its row in the plan therefore only tells this map that the viewer has a
 * layover, and lets the plan's filters of day and kind leave it out like any other row. Where it is comes from the
 * trip's map projection (tripLayoverPoints.ts). When that says nothing of it (an older server, or a layover that is
 * over) the map is what it is without one.
 */
import { followsLayover, isLayoverPlanSource } from '../../../lib/layoverPlanSource.ts';
import type { TripPlanItem } from '../../../types/models.ts';
import type { TripLayoverNotDrawn, TripLayoverPoint } from './tripLayoverPoints.ts';
import { useTripLayoverPins } from './useTripLayoverPins.ts';

/** A layover as the plan keeps it. One that its traveller gave a public place is a stop like any other. A private place is drawn nowhere, so that one still counts as without. */
export const isUnplacedLayover = (i: Pick<TripPlanItem, 'sourceType' | 'lat' | 'lng' | 'locationIsPrivate'>): boolean =>
  isLayoverPlanSource(i.sourceType) && !(i.locationIsPrivate === false && i.lat != null && i.lng != null);

export interface PlanMapLayovers {
  /** The rows without the layovers: what this map has always shown. */
  stops: TripPlanItem[];
  layovers: TripLayoverPoint[];
  notDrawn: TripLayoverNotDrawn[];
  /** The plan has a layover that is not over, and it could not be read where it is. */
  unread: boolean;
  /** There is something to say of a layover. */
  any: boolean;
  refresh: () => Promise<void>;
}

/** `rows` are what the plan's map is given (useTripPlanMap.ts): shared stops, and the viewer's own layovers. Without one of these nothing is asked. */
export function usePlanMapLayovers(rows: TripPlanItem[]): PlanMapLayovers {
  'use no memo'; const own = rows.filter(isUnplacedLayover);
  const pins = useTripLayoverPins(own[0]?.tripId ?? null);
  const shown = (l: { sessionId: string }) => own.some((r) => r.sourceId === l.sessionId);
  const layovers = pins.layovers.filter(shown);
  const notDrawn = pins.notDrawn.filter(shown);
  const missing = own.filter((r) => followsLayover(r, r.creatorId) && ![...layovers, ...notDrawn].some((l) => l.sessionId === r.sourceId));
  const unread = pins.unread && missing.length > 0;
  return {
    stops: own.length === 0 ? rows : rows.filter((r) => !isUnplacedLayover(r)),
    layovers, notDrawn, unread, any: unread || layovers.length + notDrawn.length > 0, refresh: pins.refresh,
  };
}

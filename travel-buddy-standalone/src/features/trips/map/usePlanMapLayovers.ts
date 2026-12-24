/**
 * The viewer's own layovers on the map of the plan: "Map" in the Trip Plan of a trip's page (census-trips TR425).
 *
 * That map shows the plan's shared places. A layover is one person's, and the plan keeps it without a place, so that
 * nothing measures the trip by way of it. Its row in the plan therefore only tells this map that the viewer has a
 * layover, and lets the plan's filters of day and kind leave it out like any other row. Where it is comes from the
 * trip's map projection (tripLayoverPoints.ts). When that says nothing of it (an older server, or a layover that is
 * over) the map is what it is without one.
 */
import { isLayoverPlanSource } from '../../../lib/layoverPlanSource.ts';
import type { TripPlanItem } from '../../../types/models.ts';
import type { TripLayoverNotDrawn, TripLayoverPoint } from './tripLayoverPoints.ts';
import { useTripLayoverPins } from './useTripLayoverPins.ts';

/** A layover as the plan keeps it. One that somebody gave a public place of their own accord is a stop like any other. */
export const isUnplacedLayover = (i: Pick<TripPlanItem, 'sourceType' | 'lat' | 'lng'>): boolean =>
  isLayoverPlanSource(i.sourceType) && i.lat == null && i.lng == null;

export interface PlanMapLayovers {
  /** The rows without the layovers: what this map has always shown. */
  stops: TripPlanItem[];
  layovers: TripLayoverPoint[];
  notDrawn: TripLayoverNotDrawn[];
  /** The plan has a layover, and it could not be read where it is. */
  unread: boolean;
  /** There is something to say of a layover. */
  any: boolean;
  refresh: () => Promise<void>;
}

/** `rows` are what the plan's map is given (useTripPlanMap.ts): shared stops, and the viewer's own layovers. Without one of these nothing is asked. */
export function usePlanMapLayovers(rows: TripPlanItem[]): PlanMapLayovers {
  const own = rows.filter(isUnplacedLayover);
  const pins = useTripLayoverPins(own[0]?.tripId ?? null);
  const shown = (l: { sessionId: string }) => own.some((r) => r.sourceId === l.sessionId);
  const layovers = pins.layovers.filter(shown);
  const notDrawn = pins.notDrawn.filter(shown);
  const unread = pins.unread && layovers.length + notDrawn.length < own.length;
  return {
    stops: own.length === 0 ? rows : rows.filter((r) => !isUnplacedLayover(r)),
    layovers, notDrawn, unread, any: unread || layovers.length + notDrawn.length > 0, refresh: pins.refresh,
  };
}

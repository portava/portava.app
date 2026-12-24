import { calendarDay, tripWindowEnded, type TripWindow } from '../../../lib/tripCalendar.ts';
import { deriveTripDisplayStatus } from '../../../lib/tripStatus.ts';

/**
 * What the clock says about a trip, read again on every render.
 *
 * React Compiler caches a render's plain function calls until their arguments
 * change, and "now" is not an argument: a Trip screen left open past midnight
 * would keep yesterday's date and an ended trip would stay open. A hook call
 * always runs, and 'use no memo' keeps its body uncached. Return plain values
 * only, so callers still skip work when none of them changed.
 */
export function useTripClock(trip: (TripWindow & { status: string }) | null | undefined) {
  'use no memo';
  return {
    todayDate: calendarDay(trip?.timezone, Date.now()), // the day at the destination: in Da Nang it begins seven hours before the one of UTC
    windowEnded: !!trip && tripWindowEnded(trip),
    displayStatus: trip ? deriveTripDisplayStatus(trip.status, trip.endDate, trip.timezone) : null,
  };
}

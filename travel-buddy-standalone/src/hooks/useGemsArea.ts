/**
 * Where "This City" and "My Trip" on the Gems page look: the city the person is in or chose, and the city of the
 * trip they are on, or else of their next one. Both were asked for without a place, which the server refuses.
 */
import { useContext, useMemo } from 'react';
import { ResolvedLocationContext } from '../context/locationContextValue.ts';
import { tripWindowEnded } from '../lib/tripCalendar.ts';
import type { TripRow } from '../services/trips.ts';
import type { GeoAreaMode } from '../stores/mediaStore.ts';
import { useMyTrips } from './useBackend.ts';

type Stay = Pick<TripRow, 'id' | 'destinationCity' | 'startDate' | 'endDate' | 'status' | 'timezone'>;

/** The trip of today, else the next one. A trip without a city cannot show gems; one without dates comes last. */
export function tripForGems<T extends Stay>(trips: readonly T[], now = Date.now()): T | null {
  return trips
    .filter((trip) => trip.destinationCity?.trim() && !tripWindowEnded(trip, now))
    .sort((a, b) => (a.startDate ?? '9999').localeCompare(b.startDate ?? '9999'))[0] ?? null;
}

export interface GemsArea {
  city: string | null;
  tripId: string | null;
  /** Why there is nothing to ask the server for yet; null when there is. */
  missing: 'city' | 'trip' | 'loading' | 'trips_unread' | null;
  retry: () => void;
}

export function useGemsArea(areaMode: GeoAreaMode): GemsArea {
  const city = useContext(ResolvedLocationContext)?.place.city?.trim() || null;
  const onTrip = areaMode === 'my_trip';
  const trips = useMyTrips({ enabled: onTrip });
  const trip = useMemo(() => (onTrip ? tripForGems(trips.data) : null), [onTrip, trips.data]);
  const missing = areaMode === 'this_city' ? (city ? null : 'city')
    : !onTrip || trip ? null
      : trips.loading ? 'loading' : trips.error ? 'trips_unread' : 'trip';
  return { city: areaMode === 'this_city' ? city : null, tripId: trip?.id ?? null, missing, retry: trips.reload };
}

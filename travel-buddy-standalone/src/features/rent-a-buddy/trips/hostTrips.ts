import { readTripJson, sendTripWrite } from '../../trips/shared/tripApi.ts';

export type ShareMode = 'private' | 'shared' | 'request_to_join';
export type TripPeriod = 'current' | 'upcoming' | 'past' | 'undated';
export interface HostTrip {
  tripId: string;
  title: string;
  period: TripPeriod;
  shareMode: ShareMode;
  city: string | null;
  country: string | null;
  startDate: string | null;
  endDate: string | null;
  visibility?: string;
  showOnProfile?: boolean;
  allowJoinRequests?: boolean;
  requestStatus?: 'pending' | 'approved' | 'member' | 'declined' | null;
  requestId?: string | null;
  packageId?: string | null;
}

const base = '/api/rent-a-buddy';
const hostPath = (id: string) => base + '/hosts/' + encodeURIComponent(id) + '/trips';

export function loadHostTrips(buddyId?: string, cursor?: string) {
  const path = buddyId ? hostPath(buddyId) : base + '/dashboard/trips';
  const target = cursor ? path + '?cursor=' + encodeURIComponent(cursor) : path;
  return readTripJson<{ trips: HostTrip[]; nextCursor: string | null }>(target, body =>
    (body?.nextCursor == null || typeof body.nextCursor === 'string') &&
    Array.isArray(body?.trips) && body.trips.every((trip: HostTrip | null) => trip
      && typeof trip.tripId === 'string' && typeof trip.title === 'string'
      && ['current', 'upcoming', 'past', 'undated'].includes(trip.period)
      && ['private', 'shared', 'request_to_join'].includes(trip.shareMode)
      && (!buddyId || trip.shareMode !== 'private')),
  );
}

export function shareHostTrip(tripId: string, shareMode: ShareMode, packageId?: string | null) {
  return sendTripWrite('PUT', base + '/dashboard/trips/' + encodeURIComponent(tripId) + '/sharing', { shareMode, packageId });
}

export function requestHostTrip(buddyId: string, tripId: string) {
  return sendTripWrite('POST', hostPath(buddyId) + '/' + encodeURIComponent(tripId) + '/join-request', {});
}

export const periods: ReadonlyArray<[TripPeriod, string]> = [
  ['current', 'On the road now'], ['upcoming', 'Upcoming trips'],
  ['past', 'Previous trips'], ['undated', 'Dates to be announced'],
];

export function tripSubtitle(trip: HostTrip): string {
  const dates = [trip.startDate, trip.endDate]
    .filter((v, i, a): v is string => !!v && a.indexOf(v) === i)
    .map(date => {
      const time = new Date(date.slice(0, 10) + 'T12:00:00');
      return Number.isNaN(time.valueOf()) ? '' : time.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    }).filter(Boolean).join(' – ');
  return [[trip.city, trip.country].filter(Boolean).join(', '), dates].filter(Boolean).join(' · ');
}

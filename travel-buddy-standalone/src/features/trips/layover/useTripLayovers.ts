/**
 * One read of the trip's layovers for everything on the trip page that shows them: the running layover at the top and the
 * connections card further down. It is read again whenever the page comes back to the front: that is how a layover that
 * was ended meanwhile goes away, and how somebody who has just landed finds theirs.
 */
import { useKeptRead, type KeptRead } from '../shared/useKeptRead.ts';
import { fetchLayoverConnections, type ConnectionsBody } from './tripLayoverConnections.ts';

export type TripLayovers = Omit<KeptRead<ConnectionsBody>, 'take'>;

/** `refreshKey`: changes when the page knows that the trip's legs changed. Without a trip nothing is asked. */
export function useTripLayovers(tripId: string | undefined, refreshKey = 0, load: typeof fetchLayoverConnections = fetchLayoverConnections): TripLayovers {
  return useKeptRead(tripId, refreshKey, load);
}

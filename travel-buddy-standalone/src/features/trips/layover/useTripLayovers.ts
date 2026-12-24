/**
 * One read of the trip's layovers for everything on the trip page that shows them: the running layover at the top and the
 * connections card further down. The page holds it, so the two can never show different answers or ask twice.
 *
 * It is read again whenever the page comes back to the front, from another screen or from the phone's background. That is
 * how a layover that was ended meanwhile goes away, and how somebody who has just landed finds theirs.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { usePrivateFocusEffect } from '../../../hooks/usePrivateSurfaceKey.ts';
import { useLatestRead } from '../shared/latestRead.ts';
import { keepsLast, type ApiRead } from '../shared/tripApi.ts';
import { fetchLayoverConnections, type ConnectionsBody } from './tripLayoverConnections.ts';

export interface TripLayovers {
  /** The last answer about this trip. Undefined until there is one. */
  read: ApiRead<ConnectionsBody> | undefined;
  /** The newest read failed, and `read` is the answer before it. */
  stale: boolean;
  /** Reads again. What was shown stays until the answer comes. */
  refresh: () => Promise<void>;
  /** Reads again from nothing, for "Try again" on a read that never worked. */
  retry: () => Promise<void>;
}

/** `refreshKey`: changes when the page knows that the trip's legs changed. Without a trip nothing is asked. */
export function useTripLayovers(tripId: string | undefined, refreshKey = 0, load: typeof fetchLayoverConnections = fetchLayoverConnections): TripLayovers {
  const [answer, setAnswer] = useState<{ tripId: string; read: ApiRead<ConnectionsBody>; stale: boolean } | null>(null);

  // The latest read wins, so a late answer for an earlier trip, or from before a change, is dropped.
  const begin = useLatestRead();
  const refresh = useCallback(async () => {
    const current = begin();
    if (tripId === undefined) return;
    const read = await load(tripId).catch((e: unknown): ApiRead<ConnectionsBody> => ({ state: 'unavailable', detail: e instanceof Error ? e.message : 'unexpected error' }));
    if (!current()) return;
    setAnswer((last) => {
      const kept = keepsLast(read) && last?.tripId === tripId && last.read.state === 'ok';
      return kept ? { ...last, stale: true } : { tripId, read, stale: false };
    });
  }, [tripId, load, begin]);
  const retry = useCallback(() => { setAnswer(null); return refresh(); }, [refresh]);

  usePrivateFocusEffect(useCallback(() => { void refresh(); return () => {}; }, [refresh]));
  const asked = useRef(refreshKey);
  useEffect(() => {
    if (asked.current === refreshKey) return;
    asked.current = refreshKey;
    void refresh();
  }, [refreshKey, refresh]);

  const mine = answer?.tripId === tripId ? answer : null;
  return { read: mine?.read, stale: mine?.stale ?? false, refresh, retry };
}

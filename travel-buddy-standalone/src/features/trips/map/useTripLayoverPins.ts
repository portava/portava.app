/**
 * The viewer's own layovers on one trip, ready for the map of that trip.
 *
 * They are read on their own, like the positions of the crew, so that a slow or broken source of the trip does not hold
 * them back. They are read again whenever the map comes back to the front, from another screen or from the phone's
 * background: that is how a layover that was ended meanwhile leaves the map. One that ends while the map is open leaves
 * it at its own time, without a read.
 *
 * A layover is one person's. What was read for one account is never shown to the next one on the same phone.
 */
import { useCallback, useMemo, useState } from 'react';

import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { useTripWindowClock } from '../../../hooks/useTripWindowClock.ts';
import { tripWindowEnded } from '../../../lib/tripCalendar.ts';
import type { MapObject } from '../../../types/mapObjects.ts';
import { useLatestRead } from '../shared/latestRead.ts';
import { layoverMapObject, layoversUnread, ownLayovers } from './tripLayoverPoints.ts';
import type { TripMapPayload } from './tripMapModel.ts';
import { fetchTripMapProjection, type ProjectionRead } from './tripMapProjection.ts';

export interface TripLayoverPins {
  /** One object for the map per layover. The same array until something changes. */
  objects: MapObject<TripMapPayload>[];
  /** The newest read failed, so it is not known whether there is a layover (any more). */
  unread: boolean;
  refresh: () => Promise<void>;
}

const NONE: MapObject<TripMapPayload>[] = [];

/** Without a trip nothing is asked. */
export function useTripLayoverPins(tripId: string | null, load: typeof fetchTripMapProjection = fetchTripMapProjection): TripLayoverPins {
  const viewer = usePrivateSurfaceKey();
  const scope = JSON.stringify([viewer, tripId]);
  const [answer, setAnswer] = useState<{ scope: string; objects: MapObject<TripMapPayload>[]; unread: boolean } | null>(null);

  const begin = useLatestRead();
  const refresh = useCallback(async () => {
    const current = begin();
    if (tripId === null) return;
    const read = await load(tripId).catch((): ProjectionRead => ({ state: 'unavailable', detail: 'unexpected error' }));
    if (!current()) return;
    const unread = layoversUnread(read);
    setAnswer((last) => {
      // A failed read does not unsay the last answer. It says that it is not the newest one.
      if (unread) return { scope, unread, objects: last?.scope === scope ? last.objects : NONE };
      return { scope, unread, objects: read.state === 'ok' ? ownLayovers(read.projection).map((l) => layoverMapObject(tripId, l)) : NONE };
    });
  }, [tripId, scope, load, begin]);
  usePrivateFocusEffect(useCallback(() => { void refresh(); return () => {}; }, [refresh]));

  const mine = answer?.scope === scope ? answer : null;
  const objects = mine?.objects ?? NONE;
  const now = useTripWindowClock(useMemo(() => objects.map((o) => ({ expiresAt: o.expiresAt })), [objects]));
  const over = objects.some((o) => tripWindowEnded({ expiresAt: o.expiresAt }, now));
  return { objects: over ? objects.filter((o) => !tripWindowEnded({ expiresAt: o.expiresAt }, now)) : objects, unread: mine?.unread ?? false, refresh };
}

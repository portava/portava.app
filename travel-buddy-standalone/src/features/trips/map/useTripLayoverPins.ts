/**
 * The viewer's own layovers on one trip, ready for the map of that trip.
 *
 * They are read on their own, like the positions of the crew, so that a slow or broken source of the trip does not hold
 * them back. They are read again whenever the map comes back to the front, from another screen or from the phone's
 * background: that is how a layover that was ended meanwhile leaves the map. One that ends while the map is open leaves
 * it at its own time, and is asked for once more then: if its flight was delayed, it is still there.
 *
 * A layover is one person's. What was read for one account is never shown to the next one on the same phone.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';

import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { useTripWindowClock } from '../../../hooks/useTripWindowClock.ts';
import { tripWindowEnded } from '../../../lib/tripCalendar.ts';
import type { MapObject } from '../../../types/mapObjects.ts';
import { useLatestRead } from '../shared/latestRead.ts';
import {
  layoverMapObject, layoversNotDrawn, layoversUnread, ownLayovers, type TripLayoverNotDrawn, type TripLayoverPoint,
} from './tripLayoverPoints.ts';
import type { TripMapPayload } from './tripMapModel.ts';
import { fetchTripMapProjection, type ProjectionRead } from './tripMapProjection.ts'; import { tr } from '../../../i18n/index.ts';

/** Every array here is the same one until something changes. */
export interface TripLayoverPins {
  layovers: TripLayoverPoint[];
  /** The same as objects for the map, one per layover. */
  objects: MapObject<TripMapPayload>[];
  /** Those the map cannot place. */
  notDrawn: TripLayoverNotDrawn[];
  /** The newest read failed, so it is not known whether there is a layover (any more). */
  unread: boolean;
  refresh: () => Promise<void>;
}

interface Answer { scope: string; layovers: TripLayoverPoint[]; notDrawn: TripLayoverNotDrawn[]; unread: boolean }
const NONE: Pick<Answer, 'layovers' | 'notDrawn'> = { layovers: [], notDrawn: [] };
const over = (l: TripLayoverPoint, now?: number) => tripWindowEnded({ expiresAt: l.endsAt }, now);

/** Without a trip nothing is asked. */
export function useTripLayoverPins(tripId: string | null, load: typeof fetchTripMapProjection = fetchTripMapProjection): TripLayoverPins {
  'use no memo'; const viewer = usePrivateSurfaceKey();
  const scope = JSON.stringify([viewer, tripId]);
  const [answer, setAnswer] = useState<Answer | null>(null);

  const begin = useLatestRead();
  const refresh = useCallback(async () => {
    const current = begin();
    if (tripId === null) return;
    const read = await load(tripId).catch((): ProjectionRead => ({ state: 'unavailable', detail: tr('itinerary.unexpectedError') }));
    if (!current()) return;
    const unread = layoversUnread(read);
    setAnswer((last) => {
      // A failed read does not unsay the last answer. It says that it is not the newest one.
      if (unread) return { ...(last?.scope === scope ? last : NONE), scope, unread };
      return { scope, unread, ...(read.state === 'ok' ? { layovers: ownLayovers(read.projection), notDrawn: layoversNotDrawn(read.projection) } : NONE) };
    });
  }, [tripId, scope, load, begin]);
  usePrivateFocusEffect(useCallback(() => { void refresh(); return () => {}; }, [refresh]));

  const mine = answer?.scope === scope ? answer : null;
  const read = mine?.layovers ?? NONE.layovers;
  const now = useTripWindowClock(useMemo(() => read.map((l) => ({ expiresAt: l.endsAt })), [read]));
  const ended = read.filter((l) => over(l, now)).length; // a number, because the time is another one in every render
  const layovers = useMemo(() => (ended === 0 ? read : read.filter((l) => !over(l))), [read, ended]);
  useEffect(() => { if (ended > 0) void refresh(); }, [ended, refresh]);
  const objects = useMemo(() => (tripId === null ? [] : layovers.map((l) => layoverMapObject(tripId, l))), [tripId, layovers]);
  return { layovers, objects, notDrawn: mine?.notDrawn ?? NONE.notDrawn, unread: mine?.unread ?? false, refresh };
}

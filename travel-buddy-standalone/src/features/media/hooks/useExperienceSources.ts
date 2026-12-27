/**
 * useExperienceSources — gathers the canonical Event / Trip ids the EXPERIENCES
 * lens resolves (census-media §19; see `state/experienceSources.ts`).
 *
 * Reads three existing canonical client services — nothing new is fetched from
 * Media: `listMyEvents` (hosting + attending, coming and past in turn, because the
 * photos are of what has begun), `listMyTrips` (membership, via
 * `GET /api/trips/me`), and `listEvents` near the viewer's coarse location. A
 * source that fails contributes nothing; it never blocks the others, and the
 * lens still resolves whatever ids it has (including a deep-linked one). It is
 * told of the failure, because no ids then does not mean that there are none.
 */
import { useCallback, useEffect, useState } from 'react';
import { listMyEvents, listEvents } from '../../../services/events.ts';
import { listMyTrips } from '../../../services/trips.ts';
import { experienceIdsFrom } from '../state/experienceSources.ts'; import { useInputAccountEpoch } from '../../../platform/input-assistance/hooks/useInputAccountEpoch.ts';

const NEARBY_EVENT_RADIUS_KM = 10;

export type SourcesState = 'loading' | 'unread' | 'read';

export function useExperienceSources(opts: {
  deepLinkedIds?: readonly string[];
  center?: { lat: number; lng: number } | null;
}): { ids: string[]; sources: SourcesState; reload: () => void } {
  const deepKey = (opts.deepLinkedIds ?? []).join(',');
  const lat = opts.center?.lat ?? null;
  const lng = opts.center?.lng ?? null;
  const epoch = useInputAccountEpoch(); // another account, or a block: what was found before is not theirs to see
  const unasked = { ids: experienceIdsFrom({ deepLinked: opts.deepLinkedIds ?? [] }), sources: 'loading' as const };
  const [found, setFound] = useState<{ ids: string[]; sources: SourcesState; epoch: number }>({ ...unasked, epoch });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    const deepLinked = deepKey ? deepKey.split(',') : [];
    void Promise.allSettled([
      listMyEvents(10),
      listMyEvents(10, undefined, true),
      listMyTrips(),
      lat != null && lng != null
        ? listEvents({ nearLat: lat, nearLng: lng, nearRadiusKm: NEARBY_EVENT_RADIUS_KM, limit: 5 })
        : Promise.resolve(null),
    ]).then(([mine, over, trips, nearby]) => {
      if (cancelled) return;
      const [coming, past] = [mine, over].map((r) => (r.status === 'fulfilled' && r.value.ok ? r.value.data?.events ?? [] : []));
      const myEvents = Array.from({ length: Math.max(coming.length, past.length) }, (_, i) => [coming[i], past[i]]).flat().filter((e) => !!e);
      const myTrips = trips.status === 'fulfilled' ? trips.value : [];
      const nearbyEvents =
        nearby.status === 'fulfilled' && nearby.value && nearby.value.ok ? nearby.value.data?.events ?? [] : [];
      const failed = trips.status === 'rejected'
        || [mine, over, nearby].some((r) => r.status === 'rejected' || r.value?.ok === false);
      setFound({ ids: experienceIdsFrom({ deepLinked, myEvents, myTrips, nearbyEvents }), sources: failed ? 'unread' : 'read', epoch });
    });
    return () => {
      cancelled = true;
    };
  }, [deepKey, lat, lng, attempt, epoch]);

  const { ids, sources } = found.epoch === epoch ? found : unasked;
  return { ids, sources, reload };
}

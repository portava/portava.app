/** City-scoped events and availability for the Pulse landing page. */
import { leaveHidden, useHiddenChoices } from '../services/hiddenChoices.ts'; import { useMemo, useState, useEffect, useCallback } from 'react';
import type { CityEvent, PulseBuckets } from '../types/models.ts';
import { filterPulse } from '../lib/recommend.ts';
import { resolveStatus } from '../lib/availability.ts';
import { useInputAccountEpoch } from '../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { useAvailabilityStore } from '../context/AvailabilityStore.tsx';
import { useEventMenuRevision } from '../services/eventMenuRevision.ts';
import { freshToken } from '../services/apiToken.ts';
export { mapApiEvent, fetchCityEvents, resolveEventsOnSuccess, resolveEventsOnError, sortEventsByStartTime } from './cityPulseUtils.ts';
export type { FetchCityEventsResult } from './cityPulseUtils.ts';
import { fetchCityEvents } from './cityPulseUtils.ts'; import { tr } from '../i18n/index.ts';

/** How long fetched events are considered fresh before a background re-fetch fires. */
const TTL_MS = 5 * 60 * 1000; // 5 minutes

/** How long to wait for the city slug to settle before firing a fetch request.
 * Absorbs rapid picker changes without hammering the API. */
const DEBOUNCE_MS = 150;

const EMPTY_EVENTS: CityEvent[] = [];
const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';


export function useAvailability() {
  const { availability } = useAvailabilityStore();
  return { availability, loading: false, error: null };
}

export function useCityPulse({
  currentCitySlug,
  cityName,
  interests,
  categoryAffinities,
  ttlMs = TTL_MS,
  paused = false,
}: {
  currentCitySlug?: string;
  cityName?: string;
  interests?: string[];
  /**
   * Learned category affinities from the Telegraph preference engine.
   * Pass the `inferred.categoryAffinities` value from GET /api/me/preferences.
   * When provided, these nudge ranking for each visit after the user has
   * interacted with recommendations — making the pulse improve over time.
   */
  categoryAffinities?: Record<string, number>;
  /**
   * How long fetched events are considered fresh before a background re-fetch
   * fires automatically. Defaults to TTL_MS (5 minutes). Pass a shorter value
   * in tests or high-frequency contexts; pass a longer value to reduce traffic
   * when events are unlikely to change (e.g. late-night hours).
   */
  ttlMs?: number;
  paused?: boolean;
}) {
  const { availability } = useAvailability();
  const accountEpoch=useInputAccountEpoch();
  const menuRevision = useEventMenuRevision();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const [batch, setBatch] = useState<{
    accountEpoch:number; menuRevision: number; city: string; events: CityEvent[]; sessionId?: string; error?: string;
  }>();
  const [fetching, setFetching] = useState(false);

  useEffect(() => {
    if (!currentCitySlug || paused) { setBatch(undefined); return; }
    const slug = currentCitySlug;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      setFetching(true);
      try {
        const base = apiBase();
        const token = base && await freshToken();
        if (cancelled) return;
        if (!token) throw new Error('City events unavailable'); // i18n-ignore: caught below, which says it in the reader's language
        const result = await fetchCityEvents(base, token, cityName ?? slug.replace(/-/g, ' '), slug);
        if (!cancelled) setBatch({ accountEpoch, menuRevision, city: slug, ...result });
      } catch {
        if (!cancelled) setBatch({ accountEpoch, menuRevision, city: slug, events: [], error: tr('discovery.cityEventsUnavailable') });
      } finally {
        if (!cancelled) {
          setFetching(false);
          timer = setTimeout(load, ttlMs);
        }
      }
    }
    timer = setTimeout(load, DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [currentCitySlug, cityName, revision, ttlMs, paused, accountEpoch, menuRevision]);

  const current = !paused && currentCitySlug && batch?.accountEpoch===accountEpoch && batch.menuRevision === menuRevision && batch.city === currentCitySlug ? batch : undefined;
  const hidden = useHiddenChoices(); const events = useMemo(() => leaveHidden(current?.events ?? EMPTY_EVENTS, (event) => event.hideable ?? {}, hidden), [current?.events, hidden]);
  const buckets: PulseBuckets = useMemo(
    () => filterPulse(events, {
      availability,
      currentCitySlug,
      interests,
      categoryAffinities,
    }),
    [events, availability, currentCitySlug, interests, categoryAffinities],
  );

  const status = resolveStatus(availability, new Date().toISOString(), currentCitySlug);
  // `events` is the raw fetched list before bucket filtering. Expose it so
  // consumers like ExploreTodaySection can do their own time-band grouping
  // without re-fetching or pulling in the full filterPulse machinery.
  return { buckets, events, availability, status, sessionId: current?.sessionId, refresh,
    loading: Boolean(!paused && currentCitySlug && (!current || fetching)), error: current?.error ?? null };
}

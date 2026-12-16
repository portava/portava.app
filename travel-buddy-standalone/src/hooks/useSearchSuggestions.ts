import { withoutPeopleGroups, usePeopleSearchActivity } from './usePeopleSearchActivity.ts';
import { useInputAccountEpoch } from '../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { tripSearchType, useTripSearchMinute } from './useTripSearchMinute.ts';
/**
 * useSearchSuggestions — live grouped typeahead for the global search bar.
 *
 * Responsiveness contract:
 *  - 250ms debounce; in-flight request aborted when a newer keystroke lands.
 *  - Previous groups stay rendered while the next request runs (progressive),
 *    so the panel never flashes empty mid-typing.
 *  - 60s in-memory LRU cache (60 entries) keyed by query + coarse coords, so
 *    backspacing restores safe groups while the server checks people again.
 *  - Stale-response guard: only the latest request may commit state.
 */
import { useEffect, useRef, useState } from 'react';
import { getSearchSuggestions } from '../services/discovery.ts';
import type { SuggestGroup } from '../services/discovery.ts';

const DEBOUNCE_MS = 250;
const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 60;
const MIN_CHARS = 2;

interface CacheEntry { groups: SuggestGroup[]; ts: number; /** §80 (DV-83): the cached answer was partial. */ incomplete: boolean }

export interface UseSearchSuggestionsOpts {
  lat?: number;
  lng?: number;
  city?: string;
  /** Master switch — false clears results and stops all fetching. */
  enabled?: boolean;
}

export function useSearchSuggestions(query: string, opts: UseSearchSuggestionsOpts = {}) {
  const { lat, lng, city, enabled = true } = opts;
  const [groups, setGroups] = useState<SuggestGroup[]>([]);
  const minute = useTripSearchMinute(enabled && groups.some(group => tripSearchType(group.type)));
  const earlierMinute = useRef(minute);
  const [loading, setLoading] = useState(false);
  /**
   * The last answer was a REFUSAL, not a result — the server did not read the
   * sources. `groups` then holds whatever was on screen before, deliberately,
   * so a consumer that renders "no matches" must consult this first.
   */
  const [refused, setRefused] = useState(false); const [incomplete, setIncomplete] = useState(false); // §80: a partial answer, rows real, list short

  const accountEpoch = useInputAccountEpoch();
  const active = usePeopleSearchActivity(enabled && query.trim().length >= MIN_CHARS);
  const allowedKey = JSON.stringify([accountEpoch, active.generation, query.trim().toLowerCase(), lat, lng, city, enabled]);
  const decision = useRef('');
  const renderedEpoch = useRef(accountEpoch);
  const currentKey = useRef(allowedKey);
  currentKey.current = allowedKey;
  const safeGroups = withoutPeopleGroups;

  const cacheRef = useRef<Map<string, CacheEntry>>(new Map());
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);

  const trimmed = query.trim().toLowerCase();
  // ~1km coord rounding: tiny GPS drift must not bust the cache key
  const latKey = lat != null ? Math.round(lat * 100) / 100 : null;
  const lngKey = lng != null ? Math.round(lng * 100) / 100 : null;

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (renderedEpoch.current !== accountEpoch) {
      renderedEpoch.current = accountEpoch; cacheRef.current.clear(); decision.current = ''; setGroups([]);
    }

    if (!enabled || trimmed.length < MIN_CHARS) {
      abortRef.current?.abort();
      abortRef.current = null;
      seqRef.current++;
      setGroups([]);
      setLoading(false);
      setRefused(false); setIncomplete(false);
      return;
    }

    const key = JSON.stringify([accountEpoch, trimmed, latKey, lngKey, city]);
    if (!active.available) {
      abortRef.current?.abort(); seqRef.current++; decision.current = '';
      setGroups(safeGroups); setLoading(false); return;
    }
    if (earlierMinute.current !== minute) {
      earlierMinute.current = minute;
      setGroups(previous => previous.filter(group => !tripSearchType(group.type)));
    }
    const cached = cacheRef.current.get(key);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS && (Math.floor(cached.ts / 60_000) === minute || !cached.groups.some(group=>tripSearchType(group.type)))) {
      // Refresh LRU position
      cacheRef.current.delete(key);
      cacheRef.current.set(key, cached);
      setGroups(safeGroups(cached.groups));
      setLoading(false);
      setRefused(false); setIncomplete(cached.incomplete);
    }

    setLoading(true); // keep previous groups visible while fetching
    const mySeq = ++seqRef.current;

    debounceRef.current = setTimeout(async () => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      const res = await getSearchSuggestions(
        trimmed,
        { lat: lat ?? undefined, lng: lng ?? undefined, city },
        ctrl.signal,
      );

      if (mySeq !== seqRef.current || currentKey.current !== allowedKey || !active.isCurrent(active.generation)) return; // superseded by a newer keystroke

      if (res.ok) {
        // `ok: true` IS NOT "the server answered". A refusal arrives as
        // `ok: true` with `groups: []` and a `refusal` on the body, which the
        // service already parses off for us — so branching on `res.ok` alone
        // treated an outage as a perfectly good empty typeahead.
        //
        // Owner ruling, 2026-09-14: "Do not cache rate limits or outages as
        // 'this location does not exist.'" and "A distinguishable response body
        // alone is insufficient if consumers still treat it as successful empty
        // data." Both halves were being broken here, by one missing check.
        //
        // `coverage: "nothing"` means no source was read; the empty `groups` are
        // padding. A `partial` refusal is NOT this case — the groups it carries
        // are real, so it is cached and rendered like any other answer, the same
        // line useCommunityDiscovery draws.
        const refusedNow = res.refusal?.coverage === 'nothing';
        setRefused(refusedNow); setIncomplete(!refusedNow && res.refusal?.coverage === 'partial');
        if (refusedNow) {
          decision.current = ''; setGroups(safeGroups);
          // Identical handling to the transport-error arm below, and for the
          // same stated reason: keep whatever was on screen, never flash empty.
          // Caching this would freeze the outage in for 60s with no further
          // request able to notice the server had recovered.
          setLoading(false);
          return;
        }
        const cache = cacheRef.current;
        cache.set(key, { groups: safeGroups(res.groups), ts: Date.now(), incomplete: res.refusal?.coverage === 'partial' });
        while (cache.size > CACHE_MAX) {
          const oldest = cache.keys().next().value;
          if (oldest == null) break;
          cache.delete(oldest);
        }
        decision.current = allowedKey;
        setGroups(res.groups);
        setLoading(false);
      } else if (!res.aborted) {
        decision.current = ''; setGroups(safeGroups);
        // Transient error: keep whatever was on screen (never flash empty)
        setLoading(false);
      }
    }, DEBOUNCE_MS);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [trimmed, enabled, latKey, lngKey, city, lat, lng, minute, accountEpoch, active.available, allowedKey]);

  // Abort any in-flight request on unmount
  useEffect(() => () => { abortRef.current?.abort(); }, []);

  return { groups: renderedEpoch.current !== accountEpoch ? [] : (active.available && decision.current === allowedKey ? groups : safeGroups(groups)), loading, refused, incomplete };
}

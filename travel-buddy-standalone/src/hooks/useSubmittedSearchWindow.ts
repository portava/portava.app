import { useCallback, useEffect, useRef, useState } from 'react';
import { searchUnified, type UnifiedSearchResponse, type UnifiedSearchResult } from '../services/discovery.ts';
import { usePeopleSearchActivity } from './usePeopleSearchActivity.ts';

type SearchOptions = NonNullable<Parameters<typeof searchUnified>[3]>;

type SearchWindow = {
  query: string;
  tab: string;
  options: SearchOptions;
  pages: number;
  served: Map<string, string | undefined>;
};

type RequestTicket = {
  window: SearchWindow;
  generation: number;
  activity: string;
  epoch: number;
  page: number;
};

export function consultedTripTiming(rows: UnifiedSearchResult[]): boolean | undefined {
  for (const row of rows) {
    const fit = row.metadata?.tripFit as { verdict?: string } | undefined;
    if (row.type === 'events' && fit?.verdict) return fit.verdict !== 'NOT_CONSULTED';
  }
  return undefined;
}

/** Repeat the submitted query from its first cursor. When someone opts out,
 * the offsets of subsequent pages can change. */
export function useSubmittedSearchWindow(
  query: string, tab: string, submitted: boolean, locationGranted: boolean,
  onRefreshing: () => void, onPages: (pages: UnifiedSearchResponse[]) => void,
) {
  const watch = submitted && query.length >= 2 && (tab === 'all' || tab === 'travelers');
  const activity = usePeopleSearchActivity(watch);
  const stamp = JSON.stringify([query, tab, submitted, locationGranted, watch ? activity.generation : 0]);
  const available = !watch || activity.available;
  const currentView = { stamp, available, query, tab, submitted, locationGranted, watch, activity };
  const live = useRef(currentView);
  live.current = currentView;
  const callbacks = useRef({ onRefreshing, onPages });
  callbacks.current = { onRefreshing, onPages };
  const generation = useRef(0);
  const window = useRef<SearchWindow | null>(null);
  const [newResultsAvailable, setNewResultsAvailable] = useState(false);
  const [verified, setVerified] = useState<string | null>(null);

  const begin = useCallback((q: string, type: string, cursor: string | null | undefined, options: SearchOptions): RequestTicket => {
    if (!cursor || !window.current || window.current.query !== q || window.current.tab !== type) {
      window.current = { query: q, tab: type, options, pages: 0, served: new Map() };
      setNewResultsAvailable(false);
      setVerified(null);
    }
    return {
      window: window.current,
      generation: ++generation.current,
      activity: live.current.stamp,
      epoch: live.current.activity.generation,
      page: cursor ? window.current.pages + 1 : 1,
    };
  }, []);

  const current = useCallback((ticket: RequestTicket) => {
    const state = live.current;
    return state.submitted && state.available && (!state.watch || state.activity.isCurrent(ticket.epoch))
      && ticket.activity === state.stamp && generation.current === ticket.generation
      && ticket.window.query === state.query && ticket.window.tab === state.tab;
  }, []);

  const invalidate = useCallback(() => {
    generation.current++;
    window.current = null;
    setNewResultsAvailable(false);
    setVerified(null);
  }, []);

  const accept = useCallback((ticket: RequestTicket, rows: UnifiedSearchResult[]) => {
    for (const row of rows) ticket.window.served.set(`${row.type}:${row.id}`, row.recommendationId);
    ticket.window.pages = ticket.page;
    setVerified(ticket.activity);
  }, []);

  const refresh = useCallback(async (passive = true) => {
    const original = window.current;
    const state = live.current;
    if (!original || !state.submitted || original.query !== state.query || original.tab !== state.tab) return;
    const ticket = {
      window: original, generation: ++generation.current, activity: state.stamp,
      epoch: state.activity.generation, page: 1,
    };
    setVerified(null);
    callbacks.current.onRefreshing();
    if (!state.available) return;
    if (!state.locationGranted) {
      const { lat, lng, city, ...withoutLocation } = original.options;
      original.options = withoutLocation;
    }
    const options = passive ? { ...original.options, background: true } : original.options;
    // All slices one fixed mixed pool. Replaying up to 50 positions per read
    // follows the same server cursors as ordinary 20-position pages. Travelers
    // retains its own candidate-pool and ranking semantics.
    const pageSize = 20;
    const windowSize = pageSize * Math.max(1, original.pages);
    const batch = passive && original.tab === 'all' && original.pages > 2;
    let checkedPositions = 0;
    const pages: UnifiedSearchResponse[] = [];
    const visited = new Set<string>();
    let unseen = false;
    let cursor: string | null = null;
    let timing: boolean | undefined;
    try {
      while (checkedPositions < windowSize) {
        const width = batch ? Math.min(50, windowSize - checkedPositions) : pageSize;
        const response = await searchUnified(original.query, original.tab, cursor,
          batch ? { ...options, refreshLimit: width } : options);
        if (!current(ticket) || !response.ok || response.data.refusal?.coverage === 'nothing') return;

        const pageTiming = original.options.tripId ? consultedTripTiming(response.data.results) : undefined;
        if (pageTiming !== undefined && timing !== undefined && pageTiming !== timing) break;
        if (pageTiming !== undefined) timing = pageTiming;

        const results = response.data.results.flatMap(row => {
          const key = `${row.type}:${row.id}`;
          if (!passive) {
            original.served.set(key, row.recommendationId);
            return [row];
          }
          // An automated check cannot create a new impression. Refresh the
          // fields of previously served rows and retain their original receipt.
          if (!original.served.has(key)) {
            unseen = true;
            return [];
          }
          const receipt = original.served.get(key);
          return [receipt ? { ...row, recommendationId: receipt } : row];
        });
        checkedPositions += width;
        pages.push({ ...response.data, results });
        cursor = response.data.nextCursor;
        if (!cursor || visited.has(cursor)) break;
        visited.add(cursor);
      }
    } catch { return; }
    if (!current(ticket) || pages.length === 0) return;
    original.pages = Math.ceil(checkedPositions / pageSize);
    callbacks.current.onPages(pages);
    setNewResultsAvailable(unseen);
    setVerified(ticket.activity);
  }, [current]);

  const lastActivity = useRef({ generation: activity.generation, locationGranted });
  useEffect(() => {
    if (lastActivity.current.generation === activity.generation && lastActivity.current.locationGranted === locationGranted) return;
    lastActivity.current = { generation: activity.generation, locationGranted };
    if (watch) void refresh();
  }, [activity.generation, locationGranted, watch, refresh]);

  useEffect(() => () => {
    generation.current++;
    window.current = null;
  }, []);

  return { begin, current, accept, invalidate, refresh, newResultsAvailable, peopleVisible: !watch || (available && verified === stamp) };
}

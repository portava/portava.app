/**
 * useWallFeed — paginates GET /wall for one feed session (Wall spec §28).
 *
 * CURSOR-STABLE. Page 2 must never reshuffle page 1: this hook only ever
 * APPENDS newly-arrived items and de-duplicates by `canonicalObjectId`, so a
 * projection that already appeared in the session is dropped rather than moved.
 * The server's For You cursor carries the rank session snapshot, so the pages
 * of one session stay internally ordered; Following is strict reverse chronology
 * and likewise only grows downward.
 *
 * A change of `mode` or `sessionIntent` starts a NEW session (fresh cursor,
 * cleared dedup set, items reset). `refresh()` also starts a new session.
 *
 * FAIL-SOFT (spec §40): a failed page keeps whatever items are already on
 * screen — a safe social feed always remains. "Not configured / disabled"
 * resolves to an empty, non-error feed (`degraded: true`).
 */

import { useLayoutEffect, useCallback, useEffect, useRef, useState } from 'react';
import { fetchWall } from '../services/wallApi.ts';
import {
  prefetchWallMedia,
  readFirstPageCache,
  revalidateFirstPageCache,
  writeFirstPageCache,
} from '../services/wallPrefetch.ts'; import { recordScreen } from '../../../lib/perf/deviceTiming.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../../../services/discoveryViewerScope.ts';
import type { WallLane, WallMode, WallProjection } from '../types/wallProjection.ts';

const PAGE_LIMIT = 12;

type FetchReason = 'initial' | 'refresh' | 'more' | 'resume';

export interface UseWallFeedResult {
  restoring: boolean;
  items: WallProjection[];
  /** First-page load in flight (no items yet). */
  loading: boolean;
  /** Pull-to-refresh in flight. */
  refreshing: boolean;
  /** Next-page load in flight. */
  loadingMore: boolean;
  /** Last transport error (kept items remain visible). null when healthy. */
  error: string | null;
  /** True when the Wall is disabled / unconfigured → safe empty feed. */
  degraded: boolean;
  /**
   * The FEED's lanes the server could not read for this session's pages
   * (census-wall §19; the response's `degraded`, minus the header strips,
   * which report on their own). Empty means every page so far was complete.
   * Non-empty with no items is an outage, never "nothing here yet".
   */
  failedLanes: WallLane[];
  /** Following only: viewer reached the end of eligible content (spec §27). */
  caughtUp: boolean;
  /**
   * True when the items on screen are the OFFLINE cached first page, not a live
   * fetch — the feed must label them as saved/stale (spec §31/§37). Cleared the
   * moment a live page arrives.
   */
  stale: boolean;
  /** When `stale`, the epoch-ms the cached page was saved (for the label). */
  cachedAt: number | null;
  hasMore: boolean;
  loadMore: () => void;
  refresh: () => void;
  /** Drop an object the viewer marked "not interested" and keep it hidden (§7/§32). */
  hide: (projectionId: string) => void;
  mode: WallMode;
}

/**
 * Keep only items whose canonicalObjectId has not already been seen (spec §28)
 * and that the viewer has not hidden (§7 not-interested control).
 */
function dedupe(
  incoming: WallProjection[],
  seen: Set<string>,
  hidden: Set<string>,
): WallProjection[] {
  const out: WallProjection[] = [];
  for (const item of incoming) {
    if (hidden.has(item.projectionId)) continue;
    const key = item.canonicalObjectId;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * The lanes of a page's `degraded` that are the FEED's. The Live For You strip
 * and the Quick Media row are header surfaces with their own requests and their
 * own (ignorable, render-nothing) failure behaviour; their failure says nothing
 * about whether the feed below is complete.
 */
const HEADER_LANES: ReadonlySet<WallLane> = new Set<WallLane>(['live', 'quick_media']);
function feedLanesOf(degraded: readonly WallLane[] | undefined): WallLane[] {
  return (degraded ?? []).filter((l) => !HEADER_LANES.has(l));
}

export function useWallFeed(
  mode: WallMode,
  sessionIntent?: string | null,
  verifiedFocus?: boolean,
): UseWallFeedResult {
  const governed = verifiedFocus !== undefined;
  const visibleRef = useRef(verifiedFocus !== false);
  const resumeRef = useRef<string | null>(null);
  const depthRef = useRef(1);
  const [restoring,setRestoring] = useState(false);
  const [items, setItems] = useState<WallProjection[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [degraded, setDegraded] = useState(false);
  const [failedLanes, setFailedLanes] = useState<WallLane[]>([]);
  const [caughtUp, setCaughtUp] = useState(false);
  const [stale, setStale] = useState(false);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);

  // Non-reactive session state.
  const cursorRef = useRef<string | null>(null);
  const seenRef = useRef<Set<string>>(new Set());
  const hiddenRef = useRef<Set<string>>(new Set());
  const genRef = useRef(0);
  const inFlightRef = useRef(false);
  const requestRef = useRef<AbortController | null>(null);
  const refreshQueued = useRef(false);
  const latestFetch = useRef<(reason: FetchReason) => Promise<void>>(async () => {});

  const normalizedIntent = sessionIntent ?? null;
  // spec §5/§17 / TABLE 1: a session-intent steer is a RELEVANCE filter and must
  // never touch Following, the strict-chronology trust anchor. The server ignores
  // it in Following; the client refrains from sending it too — and, because the
  // effective value is what the fetch depends on, changing the steer while in
  // Following does not restart the Following session (only For You re-sessions on
  // an intent change).
  const effectiveIntent = mode === 'for_you' ? normalizedIntent : null;

  const doFetch = useCallback(
    async (reason: FetchReason) => {
      if (!visibleRef.current) return;
      const reset = reason !== 'more';
      if (inFlightRef.current) { if (reason === 'refresh') refreshQueued.current = true; return; }
      if (reason === 'more' && !cursorRef.current) return;

      if (reset) {
        genRef.current += 1;
        cursorRef.current = null;
      }
      const gen = genRef.current;
      const owner = currentDiscoveryScope();
      const request = new AbortController(); const startedAt = Date.now();
      requestRef.current = request;
      const current = () => gen === genRef.current && isCurrentDiscoveryScope(owner);
      const cursor = reason === 'resume' ? resumeRef.current : reset ? null : cursorRef.current;

      inFlightRef.current = true;
      if (reason === 'initial') setLoading(true);
      else if (reason === 'refresh') setRefreshing(true);
      else setLoadingMore(true);

      try {
        let res = await fetchWall({
          mode,
          cursor,
          sessionIntent: effectiveIntent,
          limit: PAGE_LIMIT,
          signal: request.signal,
        });
        // A newer session started while this was in flight — drop the result.
        if (!current()) return;

        if (
          reason === 'resume' &&
          cursor &&
          !res.ok &&
          res.error === 'invalid_payload'
        ) {
          res = await fetchWall({
            mode,
            cursor: null,
            sessionIntent: effectiveIntent,
            limit: PAGE_LIMIT,
            signal: request.signal,
          });
          depthRef.current = 1;
          if (!current()) return;
        }
        // Restore the mounted list atomically from currently authorized pages.
        // A revoked item can shift the next page boundary, so walk the fresh
        // continuations from the signed start rather than replaying old offsets.
        if (reason === 'resume' && res.ok && cursor) {
          const first = res.data;
          const restored = [...first.items];
          let pages = 1;
          while (res.ok && res.data.nextCursor && pages < depthRef.current) {
            res = await fetchWall({
              mode,
              cursor: res.data.nextCursor,
              sessionIntent: effectiveIntent,
              limit: PAGE_LIMIT,
              signal: request.signal,
            });
            if (!current()) return;
            if (res.ok) restored.push(...res.data.items);
            pages++;
          }
          if (res.ok)
            res = {
              ...res,
              data: {
                ...res.data,
                items: restored,
                resumeCursor: first.resumeCursor,
              },
            };
          depthRef.current = pages;
        }
        if (res.ok) {
          setError(null);
          setDegraded(res.degraded);
          if (reset) {
            resumeRef.current = res.data.resumeCursor ?? null;
            if (reason !== 'resume' || !cursor) depthRef.current = 1;
          } else depthRef.current++;
          cursorRef.current = res.data.nextCursor ?? null;
          setHasMore(!!res.data.nextCursor);
          setCaughtUp(!!res.data.caughtUp);
          const pageFailed = feedLanesOf(res.data.degraded);
          // A new session starts from this page's report; a later page can
          // only ADD to what is missing from the session (its earlier pages
          // stay on screen as they were).
          setFailedLanes((prev) =>
            reset ? pageFailed : [...prev, ...pageFailed.filter((l) => !prev.includes(l))],
          );
          if (reset) {
            seenRef.current = new Set();
            const first = dedupe(res.data.items, seenRef.current, hiddenRef.current);
            setItems(first);
            // A live page has arrived — it is authoritative, so the cached
            // offline page (if any was showing) is no longer stale (§31).
            setStale(false);
            setCachedAt(null);
            // Persist the canonical feed's first page for fast reopen. A typed
            // intent is a temporary session (§17) and must not be restored, so
            // it is never cached.
            if (!governed && normalizedIntent === null) {
              void writeFirstPageCache(mode, first);
            }
          } else {
            const fresh = dedupe(res.data.items, seenRef.current, hiddenRef.current);
            if (fresh.length > 0) setItems((prev) => [...prev, ...fresh]);
          }
        } else if (res.error !== 'aborted') {
          // Keep existing items — a safe social feed remains (spec §40).
          setError(res.error);
          if (governed && reset) {setItems([]);setHasMore(false);setCaughtUp(false);}
          // Offline first open of the canonical feed: fall back to the cached
          // first page and label it stale instead of showing the empty state
          // (§31 offline + §37 no fabricated live). Only on the initial load,
          // where there is nothing live on screen to overwrite.
          if (!governed && reason === 'initial' && normalizedIntent === null) {
            const cached = await readFirstPageCache(mode);
            if (!current()) return;
            if (cached) {
              seenRef.current = new Set();
              setItems(dedupe(cached.items, seenRef.current, hiddenRef.current));
              setStale(true);
              setCachedAt(cached.cachedAt); recordScreen('Wall', 'cold', 'saved', startedAt);
              setHasMore(false);
              setCaughtUp(false);
              // §37: the offline cached page is the ONE path on which a
              // taken-down object could still paint. Ask the server which of
              // these the viewer may still be shown, and drop the rest from
              // BOTH the screen and the persisted page. If the server cannot be
              // reached — the usual reason this branch ran at all — the answer
              // is null and the cache is left exactly as it was (§31: cached
              // social content must still work offline). Fire-and-forget: the
              // feed is already on screen and never waits for this.
              void revalidateFirstPageCache(mode).then((survivors) => {
                if (survivors === null) return; // unreachable ≠ a takedown
                if (!current()) return; // a newer session took over
                const allowed = new Set(survivors.map((i) => i.canonicalObjectId));
                setItems((prev) => prev.filter((i) => allowed.has(i.canonicalObjectId)));
              });
            }
          }
        }
      } catch {
        if (current()) { if (governed && reset) {setItems([]);setHasMore(false);setCaughtUp(false);} setError('The feed could not load. Please try again.'); setDegraded(true); }
      } finally {
        // Guard BOTH the loading resets AND the in-flight release by generation:
        // a superseded (stale-gen) request that resolves must not clear
        // inFlightRef while a NEWER request is still running — doing so would let
        // a refresh in that window supersede the newer request and strand
        // `loading` true (a permanent spinner instead of the empty state). Only
        // the latest request (gen === genRef.current) releases the guard; the
        // effect-cleanup path resets inFlightRef for a genuinely new session.
        if (gen === genRef.current) {
          setRestoring(false);
          if (reset) setLoading(false);
          if (reason === 'refresh') setRefreshing(false);
          else setLoadingMore(false);
          inFlightRef.current = false;
          requestRef.current = null;
          if (refreshQueued.current) { refreshQueued.current = false; void latestFetch.current('refresh'); }
        }
      }
    },
    [mode, effectiveIntent, governed],
  );

  latestFetch.current = doFetch;

  // Start a fresh session whenever mode / sessionIntent changes.
  useEffect(() => {
    setItems([]); setCaughtUp(false); setHasMore(false); setStale(false); setCachedAt(null);
    setError(null); setFailedLanes([]); setRefreshing(false); setLoadingMore(false);
    resumeRef.current=null; depthRef.current=1;
    void doFetch('initial');
    return () => {
      // Invalidate any in-flight request from the previous session.
      genRef.current += 1;
      requestRef.current?.abort();
      refreshQueued.current = false;
      inFlightRef.current = false;
    };
  }, [doFetch]);

  useLayoutEffect(() => {
    const visible = verifiedFocus !== false;
    if (visible === visibleRef.current) return;
    visibleRef.current = visible;
    if (!visible) {
      genRef.current++;
      requestRef.current?.abort();
      inFlightRef.current = false;
      refreshQueued.current = false;
      setRestoring(true);
      setLoadingMore(false);
      setRefreshing(false);
    } else {
      void latestFetch.current('resume');
    }
  }, [verifiedFocus]);

  // Warm the media of the next few objects into the shared image cache
  // (spec §31 "prefetch media for the next small number of visible objects").
  // Fail-soft inside prefetchWallMedia; a pure optimisation.
  useEffect(() => {
    if (items.length === 0) return;
    void prefetchWallMedia(items);
  }, [items]);

  const loadMore = useCallback(() => {
    void doFetch('more');
  }, [doFetch]);

  const refresh = useCallback(() => {
    void doFetch('refresh');
  }, [doFetch]);

  const hide = useCallback((projectionId: string) => {
    hiddenRef.current.add(projectionId);
    setItems((prev) => prev.filter((i) => i.projectionId !== projectionId));
  }, []);

  return {
    restoring,
    items,
    loading,
    refreshing,
    loadingMore,
    error,
    degraded,
    failedLanes,
    caughtUp,
    stale,
    cachedAt,
    hasMore,
    loadMore,
    refresh,
    hide,
    mode,
  };
}

/**
 * useGridFeed — fetches paginated Grid-mode feed items.
 *
 * Manages filter state, cursor pagination, and session IDs for the grid feed.
 * Switching the filter resets the cursor and fetches a fresh first page.
 *
 * Uses the mediaFeed service (authenticated, base-URL-aware) rather than
 * calling fetch() directly, so requests carry the correct bearer token and
 * base URL on all platforms.
 */

import { useState, useCallback, useRef, useLayoutEffect } from 'react';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../services/ownedApiRequest.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope, ANONYMOUS_VIEWER } from '../services/discoveryViewerScope.ts';
import { clearViewerContext } from '../lib/viewerContext.ts';
import { fetchGridFeed } from '../services/mediaFeed.ts';
import type { MediaGridItem, GridFilter } from '../types/media.ts';

/** Viewer coordinates used when filter=nearby is active. */
interface NearbyCoords {
  lat: number;
  lng: number;
}

// ── State shape ───────────────────────────────────────────────────────────────

interface GridSlot {
  items: MediaGridItem[];
  nextCursor: string | null;
  issuedCursors: Set<string>;
  seenIds: Set<string>;
  manual: boolean;
  sessionId: string;
  loading: boolean;
  error: string | null;
}

function newSlot(sessionId: string): GridSlot {
  return {
    items: [],
    nextCursor: null,
    issuedCursors: new Set(),
    seenIds: new Set(),
    manual: false,
    sessionId,
    loading: false,
    error: null,
  };
}

function genSessionId(): string {
  return `gsess_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export interface GridFeedState {
  filter: GridFilter;
  /**
   * Switch to a new filter.
   * For filter=nearby, pass the viewer's coordinates so they can be forwarded
   * to the API for radius filtering.
   */
  setFilter: (f: GridFilter, coords?: NearbyCoords) => void;

  items: MediaGridItem[];
  loading: boolean;
  error: string | null;

  /** Load the first page (or refresh the current filter). */
  loadFeed: () => Promise<void>;
  /** Continue explicitly, including after a failed or fully filtered page. */
  continuePage?: () => Promise<void>;
  /** Automatic scrolling only continues after a page that added rows. */
  loadMore: () => Promise<void>;
}

export function useGridFeed(): GridFeedState {
  const [filter, setFilterState] = useState<GridFilter>('all');

  // Single slot — filter switches reset state entirely.
  const slotRef = useRef<GridSlot>(newSlot(genSessionId()));

  // Nearby coordinates — stored so loadFeed / loadMore can re-use them.
  const nearbyCoords = useRef<NearbyCoords | undefined>(undefined);

  // Trigger re-render by bumping a version counter.
  const [, bumpVersion] = useState(0);
  const rerender = useCallback(() => bumpVersion((v) => v + 1), []);

  const pending = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pending.current?.abort();
    };
  }, []);

  // ── Fetch helper ────────────────────────────────────────────────────────────

  const fetchPage = useCallback(
    async (f: GridFilter, cursor: string | null): Promise<void> => {
      const s = slotRef.current;
      if (s.loading || !mounted.current) return;
      const scope = currentDiscoveryScope();
      if (scope.viewer === ANONYMOUS_VIEWER) return;
      const owner = captureMessagingOwnerRequest();
      const requestSessionId = s.sessionId;
      pending.current?.abort();
      const request = new AbortController();
      pending.current = request;
      const isCurrent = () => mounted.current && pending.current === request
        && slotRef.current.sessionId === requestSessionId && isCurrentDiscoveryScope(scope);

      slotRef.current = { ...s, loading: true, error: null };
      rerender();

      const coords = f === 'nearby' ? nearbyCoords.current : undefined;

      const result = await fetchGridFeed({
        filter: f,
        cursor: cursor ?? undefined,
        sessionId: requestSessionId,
        lat: coords?.lat,
        lng: coords?.lng,
      }, { owner: owner ?? undefined, signal: request.signal, isCurrent }, fetchOwnedApi);

      // Even a transport that ignores cancellation cannot commit a retired page.
      if (!isCurrent()) return;
      pending.current = null;

      if (result.ok && result.data) {
        const { items, nextCursor } = result.data;
        // Only a current, successfully checked page can advance the cursor.
        // A retry must use the original cursor until then.
        const added = items.filter(item => {
          if (s.seenIds.has(item.id)) return false;
          s.seenIds.add(item.id);
          return true;
        });
        const repeated = !!nextCursor && s.issuedCursors.has(nextCursor);
        if (nextCursor) s.issuedCursors.add(nextCursor);
        slotRef.current = {
          ...s,
          items: added.length ? s.items.concat(added) : s.items,
          nextCursor: repeated ? null : nextCursor,
          manual: added.length === 0,
          loading: false,
          error: repeated ? 'Refresh posts to continue.' : null,
        };
      } else {
        const reset = result.errorKind === 'auth' || result.errorKind === 'eligibility';
        // A tap may have queued the sibling list before this refusal arrived.
        if (reset) clearViewerContext();
        const retained = reset ? newSlot(genSessionId()) : s;
        slotRef.current = {
          ...retained,
          nextCursor: result.errorKind === 'cursor' ? null : retained.nextCursor,
          loading: false,
          error: result.message ?? 'Failed to load grid feed',
        };
      }

      rerender();
    },
    [rerender],
  );

  // ── Public API ──────────────────────────────────────────────────────────────

  const setFilter = useCallback(
    (f: GridFilter, coords?: NearbyCoords) => {
      nearbyCoords.current = f === 'nearby' ? coords : undefined;
      setFilterState(f);
      // Reset state and immediately fetch the first page for the new filter.
      slotRef.current = newSlot(genSessionId());
      rerender();
      fetchPage(f, null);
    },
    [fetchPage, rerender],
  );

  const loadFeed = useCallback(async () => {
    const currentFilter = filter;
    slotRef.current = newSlot(genSessionId());
    rerender();
    await fetchPage(currentFilter, null);
  }, [filter, fetchPage, rerender]);

  const slot = slotRef.current;
  const continuePage = useCallback(async () => {
    // A queued scroll or tap from a previous filter/page must not consume
    // the next cursor of a newer page, even in the same viewer session.
    if (slotRef.current !== slot || slot.loading || !slot.nextCursor) return;
    await fetchPage(filter, slot.nextCursor);
  }, [slot, filter, fetchPage]);

  const loadMore = useCallback(async () => {
    if (!slot.error && !slot.manual) await continuePage();
  }, [slot, continuePage]);

  return {
    filter,
    setFilter,
    items: slot.items,
    loading: slot.loading,
    error: slot.error,
    loadFeed,
    loadMore,
    continuePage: slot.nextCursor ? continuePage : undefined,
  };
}

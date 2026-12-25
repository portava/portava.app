/**
 * useHighlightRingState — fetches and caches active-highlight ring state for a user.
 *
 * Uses a module-level LRU-style cache (60 s TTL) so multiple cards showing the
 * same user don't hammer the API.
 *
 * Pass an incrementing `refreshKey` to force a cache-bust and immediate re-fetch
 * (e.g. after the owner creates a new highlight so the ring activates instantly).
 *
 * The "which highlights has this account personally viewed" storage/account-
 * scoping logic lives in services/highlightViewedStorage.ts (a pure module,
 * unlike this file, which transitively imports 'react-native' via
 * services/highlights.ts → lib/supabase.ts and so can't load under
 * node:test). viewedHighlightIds/markViewed are re-exported here so every
 * existing import site keeps working unchanged.
 */
import { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { fetchUserHighlights, type Highlight } from '../services/highlights.ts';
import { viewedHighlightIds, markViewed, initViewedIds } from '../services/highlightViewedStorage.ts'; import { currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts'; import { useUnderShareSheet } from './useUnderShareSheet.ts';

export { viewedHighlightIds, markViewed };

export interface HighlightRingState {
  hasActive: boolean;
  allViewed: boolean;
  highlights: Highlight[];
  /**
   * §28.11. TRUE when the read FAILED, so `hasActive:false` here is "we could
   * not find out", not "this person has no Highlights".
   *
   * `GET /users/:id/highlights` refuses with `db_error` rather than serving an
   * empty list precisely because the empty list is a claim about another
   * person. Collapsing that refusal to `[]` re-fabricated the claim the server
   * had just declined to make. A caller that draws a ring should draw NEITHER
   * an active ring nor a confident empty one while this is true.
   */
  unreadable: boolean;
}

interface CacheEntry {
  state: HighlightRingState;
  fetchedAt: number;
}

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, CacheEntry>();
/**
 * One read per user at a time, SHARED by every hook asking about that user.
 *
 * This used to be a `Set` of user ids, and a hook that found its user already
 * in it simply returned — so when two cards for the same person mounted
 * together (two posts by one friend in the feed, a profile header plus a
 * traveler row) only the first ever got an answer. The second stayed `null`
 * and drew no ring until it remounted. Every asker now awaits the same promise.
 */
const inFlight = new Map<string, Promise<HighlightRingState>>();

function readRingState(userId: string): Promise<HighlightRingState> {
  const existing = inFlight.get(userId);
  if (existing) return existing;
  const scope = currentDiscoveryScope();
  const p = (async () => {
    try {
      const r = await fetchUserHighlights(userId);
      // §28.11. The read failed. Do not answer the question, and above all do
      // not CACHE the non-answer: a cached `hasActive:false` is
      // indistinguishable from the truth for 60 seconds on every surface that
      // asks about this user.
      if (!r.ok || !r.data) return unreadableState();
      const computed = computeState(r.data);
      // A reply that started before access changed must not answer later cards.
      if (isCurrentDiscoveryScope(scope)) cache.set(userId, { state: computed, fetchedAt: Date.now() });
      return computed;
    } catch {
      return unreadableState();
    } finally {
      // After a scope change this slot may hold the next viewer's read.
      if (isCurrentDiscoveryScope(scope)) inFlight.delete(userId);
    }
  })();
  inFlight.set(userId, p);
  return p;
}

// The Highlights in a ring are what the server let THIS viewer see at that
// moment: `circle_only` needs the follow, and a block hides all of them. Both
// maps are keyed by the person looked at, so they are emptied whenever the
// viewer changes or does something that changes their access.
onDiscoveryScopeChange(() => { cache.clear(); inFlight.clear(); });
const currentEpoch = () => currentDiscoveryScope().epoch;

function getCached(userId: string): HighlightRingState | null {
  const entry = cache.get(userId);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > CACHE_TTL_MS) {
    cache.delete(userId);
    return null;
  }
  // A warm entry may outlive one of its items. Check before the first paint.
  return computeState(entry.state.highlights);
}

function computeState(items: Highlight[]): HighlightRingState {
  const now = Date.now();
  const highlights = items.filter(h => h.deletedAt == null && h.archivedAt == null
    && (h.expiresAt === null || Date.parse(h.expiresAt) > now));
  const hasActive = highlights.length > 0;
  const allViewed = hasActive && highlights.every((h) => viewedHighlightIds.has(h.id));
  return { hasActive, allViewed, highlights, unreadable: false };
}

/**
 * The state for a read that did not happen. It is NOT cached — see the call
 * site — because caching it would hold a fabricated "no Highlights" over every
 * card showing this user for the whole TTL, from one failed request.
 */
function unreadableState(): HighlightRingState {
  return { hasActive: false, allViewed: false, highlights: [], unreadable: true };
}

/** Invalidate the cache for a user (e.g. after creating a new highlight). */
export function invalidateHighlightCache(userId: string): void {
  cache.delete(userId);
}

/**
 * Hook: returns { hasActive, allViewed, highlights } for the given userId.
 * Returns null while loading. Safe to call with null userId (returns null immediately).
 *
 * Pass an incrementing `refreshKey` to force a cache-bust and immediate re-fetch.
 * Increment it (e.g. via setState(k => k + 1)) after a successful highlight creation
 * so the ring activates without waiting for the 60-second TTL to expire.
 */
export function useHighlightRingState(userId: string | null, refreshKey = 0): HighlightRingState | null {
  const epoch = useSyncExternalStore(onDiscoveryScopeChange, currentEpoch, currentEpoch);
  const [held, setHeld] = useState<{ userId: string | null; epoch: number; state: HighlightRingState | null }>(() => ({
    userId, epoch, state: userId ? getCached(userId) : null,
  }));
  const userIdRef = useRef(userId);
  userIdRef.current = userId;

  useEffect(() => {
    const setState = (state: HighlightRingState | null) => setHeld({ userId, epoch, state });
    if (!userId) {
      setState(null);
      return;
    }

    // A non-zero refreshKey means the caller explicitly requested a fresh fetch.
    // Bust the cache entry so the fetch below runs unconditionally.
    if (refreshKey > 0) {
      cache.delete(userId);
    }

    const cached = getCached(userId);
    if (cached) {
      // Re-compute allViewed with latest viewedIds
      setState(computeState(cached.highlights));
      return;
    }

    // Wait for the persisted IDs to finish loading before the first fetch so
    // computeState uses the full set and avoids a spurious "unviewed" flash.
    let cancelled = false;
    const run = async () => {
      await initViewedIds();
      if (cancelled || userIdRef.current !== userId || currentEpoch() !== epoch) return;
      const next = await readRingState(userId);
      if (cancelled || userIdRef.current !== userId) return;
      // allViewed is recomputed per asker: the viewed set may have grown while
      // the shared read was in flight.
      setState(next.unreadable ? next : computeState(next.highlights));
    };

    run();
    return () => { cancelled = true; };
  }, [userId, refreshKey, epoch]);

  // A mounted card may never remount or request another page. Wake at the
  // earliest expiry and only replace the snapshot that scheduled the timer.
  useEffect(() => {
    if (!held.state?.hasActive || held.userId !== userId || held.epoch !== epoch) return;
    const items = held.state.highlights;
    const nextExpiry = items.reduce((first, h) => h.expiresAt === null
      ? first : Math.min(first, Date.parse(h.expiresAt)), Infinity);
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(() => {
      setHeld(previous => previous === held ? { ...held, state: computeState(items) } : previous);
    }, Math.min(2_147_483_647, Math.max(0, nextExpiry - Date.now())));
    return () => clearTimeout(timer);
  }, [held, userId, epoch]);

  // Checked while rendering, so a recycled row or a revoked viewer never gets a
  // frame of the previous answer while the effect above reads again.
  return useUnderShareSheet(held.userId === userId && held.epoch === epoch ? held.state : null);
}

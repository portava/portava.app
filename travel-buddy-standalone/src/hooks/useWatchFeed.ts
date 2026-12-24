/**
 * useWatchFeed — fetches paginated Watch-mode feed items.
 *
 * Maintains independent cursors, active-item indices, and session IDs for the
 * For You and Following feeds.  Switching feedType immediately returns the
 * previously-loaded items for that feed (they are cached in refs) while a
 * background refresh may run if the cache is stale.
 *
 * Uses the mediaFeed service (authenticated, base-URL-aware) rather than
 * calling fetch() directly, so requests carry the correct bearer token and
 * base URL on all platforms.
 */

import { useVisibleMedia } from '../stores/mediaStore.ts';
import { useState, useCallback, useRef, useEffect } from 'react';
import { newClientEventId } from '../services/clientEventId.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { fetchWatchFeed, trackMediaWindow } from '../services/mediaFeed.ts';
import { fetchOwnedApi } from '../services/ownedApiRequest.ts'; import { errorCopy } from '../lib/errorCopy.ts';
import type { MediaFeedItem, WatchFeedType } from '../types/media.ts'; import { tr } from '../i18n/index.ts';

// ── Per-feed state ────────────────────────────────────────────────────────────

type PlanningChoice = {city:string;trip?:string|null;expiresAt:number};
interface FeedSlot {
  planning?: PlanningChoice;
  items: MediaFeedItem[];
  nextCursor: string | null;
  issuedCursors: Set<string>;
  seenIds: Set<string>;
  manual: boolean;
  sessionId: string;
  loading: boolean;
  error: string | null; offline?: boolean;
  /** Index of the visible (active) item. */
  activeIndex: number;
}

const newSlot = (sessionId: string): FeedSlot => ({
  items: [],
  nextCursor: null,
  issuedCursors: new Set(),
  seenIds: new Set(),
  manual: false,
  sessionId,
  loading: false,
  error: null,
  activeIndex: 0,
});

function genSessionId(): string {
  return newClientEventId();
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export interface WatchFeedState {
  planning?: PlanningChoice;
  selectPlanningCity: (city:string|null,trip?:string)=>Promise<void>;
  feedType: WatchFeedType;
  setFeedType: (t: WatchFeedType) => void;

  items: MediaFeedItem[];
  sessionId: string;
  loading: boolean;
  error: string | null; /** The error is that no answer came. */ offline: boolean;
  activeIndex: number;
  setActiveIndex: (idx: number) => void;

  /** Load the first page (or refresh). */
  loadFeed: () => Promise<void>;
  /** A filtered window or failed append requires a deliberate continuation. */
  continuePage?: () => Promise<void>;
  manual: boolean;
  /** Append the next page. */
  loadMore: () => Promise<void>;

  /** Patch a single item's commentCount in place (e.g. after posting a comment). */
  setItemCommentCount: (id: string, count: number) => void;
}

export function useWatchFeed(): WatchFeedState {
  const [feedType, setFeedTypeState] = useState<WatchFeedType>('for_you');
  const mounted = useRef(true);
  const requests = useRef(new Map<WatchFeedType, AbortController>());
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; for (const controller of requests.current.values()) controller.abort(); requests.current.clear(); };
  }, []);

  // Per-feed slots — keep state for both feeds simultaneously.
  const slotsRef = useRef<Record<WatchFeedType, FeedSlot>>({
    'for_you': newSlot(genSessionId()),
    'following': newSlot(genSessionId()),
  });

  // Trigger re-render by bumping a version counter.
  const [, bumpVersion] = useState(0);
  const rerender = useCallback(() => bumpVersion((v) => v + 1), []);

  const change = useRef(0);
  const slot = slotsRef.current[feedType];

  // ── Fetch helper ────────────────────────────────────────────────────────────

  const fetchPage = useCallback(
    async (type: WatchFeedType, cursor: string | null): Promise<void> => {
      const s = slotsRef.current[type];
      if (s.loading) return;
      const owner = captureMessagingOwnerRequest();
      if (!owner?.isCurrent() || !mounted.current) return;
      const controller = new AbortController();
      requests.current.get(type)?.abort();
      requests.current.set(type, controller);
      const isCurrent = () => mounted.current && owner.isCurrent() && slotsRef.current[type].sessionId === s.sessionId;

      slotsRef.current[type] = { ...s, loading: true, error: null };
      rerender();

      const result = await fetchWatchFeed({
        feedType: type,           // 'for_you' | 'following' — matches API contract
        cursor: cursor ?? undefined,
        sessionId: s.sessionId,
        ...(s.planning && {planningCity:s.planning.city,planningTrip:s.planning.trip??undefined}),
        owner, signal: controller.signal, isCurrent,
      }, fetchOwnedApi);
      if (requests.current.get(type) === controller) requests.current.delete(type);
      // isCurrent also retires an answer for a replaced session (planning city change).
      if (!isCurrent()) return;
      if (result.ok && result.data) {
        const { added, ...page } = trackMediaWindow(s, result.data.items, result.data.nextCursor);
        const latest = slotsRef.current[type];
        slotsRef.current[type] = {
          ...latest, ...page,
          items: added.length ? latest.items.concat(added) : latest.items,
          loading: false,
        };
      } else {
        if (result.errorKind === 'auth' || result.errorKind === 'eligibility') {
          // Neither retained tab is evidence of continuing access. Rotate
          // both sessions to fence any response still arriving for the other.
          change.current++;
          const retired = () => ({ ...newSlot(genSessionId()), error: tr('posts.couldNotVerifyThesePosts') });
          slotsRef.current = { for_you: retired(), following: retired() };
        }
        const latest = slotsRef.current[type];
        slotsRef.current[type] = {
          ...latest,
          nextCursor: result.errorKind === 'cursor' ? null : latest.nextCursor,
          loading: false,
          error: errorCopy(result.message, tr('posts.failedToLoadFeed')), offline: result.errorKind === 'network',
        };
      }

      rerender();
    },
    [rerender],
  );

  useEffect(() => () => { change.current++; }, []);
  const selectPlanningCity = useCallback(async (city:string|null,trip?:string) => {
    const revision=++change.current;
    const current=slotsRef.current.for_you;
    const session=genSessionId();
    if (!city) {
      slotsRef.current.for_you=newSlot(session);
      rerender();
      void fetchPage("for_you",null);
      if(current.planning) {
        const {watchPlanningChoice}=await import("../services/roamOutings.ts");
        if(revision===change.current)await watchPlanningChoice("clear",current.sessionId,current.planning.city);
      }
      return;
    }
    const {watchPlanningChoice}=await import("../services/roamOutings.ts");
    if(revision!==change.current)return;
    const {selection}=await watchPlanningChoice("choose",session,city,trip);
    if(revision!==change.current)return;
    if(!selection)throw new Error(tr('posts.theCitySelectionCouldNotConfirmed'));
    slotsRef.current.for_you={...newSlot(session),planning:selection};
    rerender();
    await fetchPage("for_you",null);
  },[fetchPage,rerender]);
  const planning=slotsRef.current.for_you.planning;
  useEffect(()=>{
    if(!planning)return;
    const timer=setTimeout(()=>{void selectPlanningCity(null).catch(()=>{});},Math.max(0,planning.expiresAt*1000-Date.now()));
    return ()=>clearTimeout(timer);
  },[planning,selectPlanningCity]);

  // ── Public API ──────────────────────────────────────────────────────────────

  const setFeedType = useCallback(
    (t: WatchFeedType) => {
      setFeedTypeState(t);
      // Load immediately on first visit to a feed type.
      if (slotsRef.current[t].items.length === 0 && !slotsRef.current[t].loading && !slotsRef.current[t].nextCursor) {
        if (!slotsRef.current[t].planning) slotsRef.current[t] = newSlot(genSessionId());
        rerender();
        fetchPage(t, null);
      }
    },
    [fetchPage, rerender],
  );

  const loadFeed = useCallback(async () => {
    // Reset cursor + session when explicitly refreshing.
    const current=slotsRef.current[feedType];
    if(current.planning && current.loading)return;
    slotsRef.current[feedType] = current.planning ? {...newSlot(current.sessionId),planning:current.planning} : newSlot(genSessionId());
    rerender();
    await fetchPage(feedType, null);
  }, [feedType, fetchPage, rerender]);

  const continuePage = useCallback(async () => {
    const latest = slotsRef.current[feedType];
    if (slot.sessionId !== latest.sessionId || slot.nextCursor !== latest.nextCursor ||
        !latest.nextCursor || latest.loading) return;
    await fetchPage(feedType, latest.nextCursor);
  }, [feedType, fetchPage, slot.sessionId, slot.nextCursor]);

  const loadMore = useCallback(async () => {
    const latest = slotsRef.current[feedType];
    if (!latest.manual && !latest.error) await continuePage();
  }, [feedType, continuePage]);

  const setActiveIndex = useCallback(
    (idx: number) => {
      slotsRef.current[feedType] = { ...slotsRef.current[feedType], activeIndex: idx };
      rerender();
    },
    [feedType, rerender],
  );

  // Patches commentCount for a single item across BOTH feed slots (an item can
  // be present in both for_you and following simultaneously), so the bubble
  // updates immediately after a comment is posted regardless of which tab is
  // active.
  const setItemCommentCount = useCallback(
    (id: string, count: number) => {
      let changed = false;
      (Object.keys(slotsRef.current) as WatchFeedType[]).forEach((type) => {
        const s = slotsRef.current[type];
        const idx = s.items.findIndex((it) => it.id === id);
        if (idx === -1) return;
        const nextItems = [...s.items];
        nextItems[idx] = { ...nextItems[idx], commentCount: count };
        slotsRef.current[type] = { ...s, items: nextItems };
        changed = true;
      });
      if (changed) rerender();
    },
    [rerender],
  );

  const visible = useVisibleMedia('post', slot.items);
  return {
    planning, selectPlanningCity,
    feedType,
    setFeedType,
    items: visible,
    sessionId: slot.sessionId,
    loading: slot.loading,
    error: slot.error, offline: slot.offline === true,
    activeIndex: Math.max(0, Math.min(slot.activeIndex, visible.length - 1)),
    setActiveIndex,
    loadFeed,
    loadMore,
    manual: slot.manual,
    continuePage: slot.nextCursor ? continuePage : undefined,
    setItemCommentCount,
  };
}

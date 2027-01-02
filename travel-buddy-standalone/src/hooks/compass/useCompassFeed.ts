import { useState, useEffect, useCallback, useRef, useMemo } from 'react'; import { useRefreshOnReturn } from '../useRefreshOnReturn.ts'; import { cardInViewKey, useCardRecheck, type CardsInView } from '../useCardRecheck.ts'; import { compassCardName, compassCardsStillShown } from '../../services/cardRecheck.ts';
import {
  fetchCompassSection,
  getCachedFeed,
  setCachedFeed,
  clearCachedFeed,
  type CompassFeedScope,
  type CompassFeedResponse,
} from '../../services/compass.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { usePrivateSurfaceKey } from '../usePrivateSurfaceKey.ts';
import { useSession } from '../../context/SessionContext.tsx';

interface UseCompassFeedOptions {
  section?: string;
  city?: string | null;
  enabled?: boolean; /** The cards of this section on the page. With them, those in view are asked about every few seconds (useCardRecheck). */ cards?: CardsInView;
}

interface UseCompassFeedResult {
  owner: CompassFeedScope['owner'] | null;
  data:         CompassFeedResponse | null; /** Ids of items of `data` that were withdrawn since. `data` keeps them, so that the other cards keep their receipts. */ withdrawn: ReadonlySet<string>;
  loading:      boolean;
  refreshing:   boolean;
  fallback:     boolean;
  compassEnabled: boolean;
  error:        string | null;
  refresh:      () => void;
  refreshIfStale: () => void;
}

/**
 * Fetches one Compass section with a short, same-session memory cache.
 *
 * - On mount: serves cached feed immediately (no loading flash), then
 *   silently refreshes in the background.
 * - On manual refresh: shows refreshing indicator.
 * - Falls back gracefully when `compassEnabled` is false in the response.
 */
export function useCompassFeed({
  section = 'for_you',
  city,
  enabled = true, cards,
}: UseCompassFeedOptions = {}): UseCompassFeedResult {
  const { userId, isAuthed } = useSession();
  const session = usePrivateSurfaceKey();
  const scope = useMemo<CompassFeedScope | null>(() => {
    if (!enabled || !isAuthed || !userId) return null;
    const owner = captureMessagingOwnerRequest();
    return owner?.ownerId === userId ? { owner, city, section } : null;
  }, [enabled, isAuthed, userId, session, city, section]);
  const active = useRef(scope);
  const [page, setPage] = useState<{ scope: CompassFeedScope; data: CompassFeedResponse } | null>(null);
  const [loading, setLoading]     = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError]         = useState<string | null>(null);
  const loadIdRef = useRef(0);
  const visibleData = scope?.owner.isCurrent() && page?.scope === scope ? page.data : null;
  const dataRef = useRef(visibleData);
  dataRef.current = visibleData;
  const lastRequestedAt = useRef(0);
  const pending = useRef(false);
  const networkAnswered = useRef(false);

  // A disabled interval ends reuse, even if the login and city do not change.
  useEffect(() => () => { active.current = null; }, []);
  useEffect(() => {
    const previous = active.current;
    if (!scope && previous) void clearCachedFeed(previous.owner.ownerId, previous).catch(() => {});
    active.current = scope;
    setPage(null);
    setError(null);
    if (!userId || !scope) return;
    let cancelled = false;
    networkAnswered.current = false;
    getCachedFeed(userId, scope).then(cached => {
      if (!cancelled && !networkAnswered.current && scope.owner.isCurrent() && cached) setPage({ scope, data: cached });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [userId, scope]);

  const load = useCallback(async (isRefresh = false) => {
    if (!scope || !userId || active.current !== scope || !scope.owner.isCurrent() || pending.current) return;
    const request = captureMessagingOwnerRequest();
    if (!request || request.ownerId !== userId || request.sessionId !== scope.owner.sessionId) return;
    const myId = ++loadIdRef.current;
    const stale = () => loadIdRef.current !== myId || active.current !== scope || !scope.owner.isCurrent();
    pending.current = true;
    lastRequestedAt.current = Date.now();
    setError(null);

    if (isRefresh) setRefreshing(true);
    else if (!dataRef.current) setLoading(true);

    const result = await fetchCompassSection(scope.section, { city: scope.city ?? undefined }, request)
      .catch(() => ({ ok: false, data: undefined, error: 'network_error' }));

    if (stale()) return;
    pending.current = false;
    networkAnswered.current = true;
    setLoading(false);
    setRefreshing(false);

    if (result.ok && result.data) {
      setPage({ scope, data: result.data });
      setError(null);
      void setCachedFeed(userId, result.data, scope).catch(() => {});
    } else {
      setPage(null);
      void clearCachedFeed(userId, scope).catch(() => {});
      lastRequestedAt.current = 0;
      setError(result.error ?? 'unknown');
    }
  }, [scope, userId]);

  useEffect(() => {
    pending.current = false;
    lastRequestedAt.current = 0;
    setLoading(false);
    setRefreshing(false);
    void load(false);
    return () => { loadIdRef.current += 1; pending.current = false; };
  }, [load]);

  const refresh = useCallback(() => load(true), [load]);
  // The mount request already counts. Re-entering a fresh tab must not start
  // another request, and receiving data must not change this callback's identity.
  const refreshIfStale = useCallback(() => {
    if (Date.now() - lastRequestedAt.current >= 60_000) void load(true);
  }, [load]); useRefreshOnReturn(refreshIfStale, false); // it names the city, never a position
  const [gone, setGone] = useState<{ data: CompassFeedResponse; ids: ReadonlySet<string> } | null>(null);
  const withdrawn = gone && gone.data === visibleData ? gone.ids : NOTHING;
  const askable = useMemo(() => new Map((visibleData?.fallback ? [] : visibleData?.sections ?? []).flatMap(({ items }) => items.flatMap((item) => {
    const name = compassCardName(item);
    return name ? [[cardInViewKey('compass', item.id), name] as const] : [];
  }))), [visibleData]);
  useCardRecheck({
    cards, askable, viewer: scope?.owner.ownerId ?? null,
    ask: async (names, signal) => {
      if (!scope) return null;
      const still = await compassCardsStillShown(scope.section, names, scope.owner, signal);
      if (still !== 'closed') return still;
      void load(); // what the page then shows is decided by the read itself, as on a return
      return null;
    },
    withdraw: (names) => {
      if (!scope || !userId || !visibleData) return;
      const ids = new Set([...withdrawn, ...[...names].map((name) => name.slice(name.indexOf('/') + 1))]);
      setGone({ data: visibleData, ids });
      const sections = visibleData.sections.map((row) => ({ ...row, items: row.items.filter((item) => !ids.has(item.id)) }));
      void setCachedFeed(userId, { ...visibleData, sections }, scope).catch(() => {});
    },
  });

  return {
    owner: scope?.owner ?? null,
    data: visibleData, withdrawn,
    loading,
    refreshing,
    fallback:       visibleData?.fallback ?? false,
    // Treat missing compassEnabled as disabled when the response is a fallback —
    // the section route omits the field on disabled/error paths, so this prevents
    // the client from treating a fallback response as "enabled" and waiting forever.
    compassEnabled: !!scope && !visibleData?.fallback && visibleData?.compassEnabled !== false,
    error,
    refresh,
    refreshIfStale,
  };
}

const NOTHING: ReadonlySet<string> = new Set();

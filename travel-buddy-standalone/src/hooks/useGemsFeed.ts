/**
 * useGemsFeed — data hook for the Gems (hidden gems) full-screen feed.
 *
 * Fetches from GET /api/media/gems-feed with the current areaMode, category,
 * and cursor from mediaStore. Manages loading, pagination, and error state.
 *
 * Location headers (X-User-Lat / X-User-Lng) are injected automatically when
 * areaMode = 'near_me' and the caller provides coords.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../services/ownedApiRequest.ts';
import { trackMediaWindow } from '../services/mediaFeed.ts';
import { useMediaStore, useVisibleMedia, type GeoAreaMode, type GemCategory } from '../stores/mediaStore.ts'; import { errorCopy } from '../lib/errorCopy.ts';
import type { GemState, GemConfidence } from '../lib/gems/gemStateDisplay.ts'; import { tr } from '../i18n/index.ts';

function newWindow() {
  return { sessionId: '', seenIds: new Set<string>(), issuedCursors: new Set<string>() };
}

export interface GemsFeedItem {
  id: string;
  sourceType: 'gem';
  gemId: string | null;
  caption: string | null;
  tags: string[];
  createdAt: string;
  creator: {
    id: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
    isPrivate: boolean;
    isVerified: boolean;
    followersCount: number | null;
    followingCount: number | null;
    bio: string | null;
  };
  media: Array<{
    id: string;
    type: 'image' | 'video';
    url: string;
    thumbnailUrl: string | null;
    provenanceLabel: 'illustrative' | null;
  }>;
  stats: {
    viewCount: number;
    likeCount: number | null;
    saveCount: number | null;
    commentCount: number | null;
  };
  location: {
    name: string | null;
    city: string | null;
    country: string | null;
    canonicalPlaceId: string | null;
    placeType: string | null;
    isVerified: boolean;
    lat: number | null;
    lng: number | null;
  } | null;
  viewerState: {
    hasLiked: boolean | null;
    hasSaved: boolean | null;
    isFollowingCreator: boolean | null;
    hasFollowRequestPending: boolean | null;
  };
  /**
   * §16 Hidden Gem Intelligence projections. Optional: the media gems-feed only
   * carries these once the backend enriches the item; when absent the overlay
   * renders exactly as before (degrade, never throws).
   */
  gemState?: GemState | null;
  gemConfidence?: GemConfidence | null;
}

export interface UseGemsFeedOptions {
  areaMode: GeoAreaMode;
  category: GemCategory | null;
  tripId?: string | null;
  city?: string | null;
  /** GPS coords for near_me mode — only passed after permission granted. */
  userLat?: number | null;
  userLng?: number | null;
}

interface UseGemsFeedResult {
  items: GemsFeedItem[];
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  /**
   * Why the last load failed. 'unauthenticated' matters because the gems feed
   * is auth-only, so a signed-out user fails here every time and needs to be
   * told to sign in — not shown a transport error.
   */
  errorKind: 'unauthenticated' | 'other' | 'refresh' | null;
  hasMore: boolean;
  manual: boolean;
  refresh: () => void;
  loadMore: () => void;
}

export function useGemsFeed(opts: UseGemsFeedOptions): UseGemsFeedResult {
  const { setGemsModeState } = useMediaStore();

  const [items, setItems] = useState<GemsFeedItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<'unauthenticated' | 'other' | 'refresh' | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  const history = useRef(newWindow());

  const abortRef = useRef<AbortController | null>(null);

  const fetchPage = useCallback(async (cursor: string | null, reset: boolean) => {
    if (reset) {
      abortRef.current?.abort();
      abortRef.current = null;
      history.current = newWindow();
      setLoadingMore(false);
      setError(null);
      setErrorKind(null);
      setManual(false);
    } else if (abortRef.current || !cursor) return;
    // Each area needs its place: the server refuses it without one
    if (opts.areaMode === 'near_me' && (opts.userLat == null || opts.userLng == null)
      || opts.areaMode === 'this_city' && !opts.city || opts.areaMode === 'my_trip' && !opts.tripId) {
      if (reset) {
        setItems([]);
        setLoading(false);
      }
      return;
    }

    const owner = captureMessagingOwnerRequest();
    const controller = new AbortController();
    abortRef.current = controller;

    reset ? setLoading(true) : setLoadingMore(true);
    setError(null);
    setErrorKind(null);

    try {
      const params = new URLSearchParams({ areaMode: opts.areaMode });
      if (opts.category) params.set('category', opts.category);
      if (opts.tripId) params.set('tripId', opts.tripId);
      if (opts.city) params.set('city', opts.city);
      if (cursor) {
        params.set('cursor', cursor);
        params.set('sessionId', history.current.sessionId);
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };

      if (!owner?.isCurrent()) throw Object.assign(new Error('Sign in required'), { status: 401 }); // i18n-ignore: known by its status below, never shown

      if (opts.areaMode === 'near_me' && opts.userLat != null && opts.userLng != null) {
        headers['X-User-Lat'] = String(opts.userLat);
        headers['X-User-Lng'] = String(opts.userLng);
      }

      const resp = await fetchOwnedApi(`/api/media/gems-feed?${params.toString()}`, {
        owner, headers, signal: controller.signal, isCurrent: () => abortRef.current === controller,
      });

      if (!resp.ok) {
        // The server's `message` is diagnostic text for developers — it used to
        // be thrown straight through and rendered to the user, which is how
        // "Missing or malformed Authorization header" ended up on screen as the
        // explanation for an empty Gems tab. Classify it instead; the raw text
        // stays available to the caller but the UI no longer has to print it.
        const body = await resp.json().catch(() => ({}));
        const err = new Error((body as any)?.message ?? `HTTP ${resp.status}`);
        (err as any).status = resp.status;
        throw err;
      }

      const data = await resp.json() as {
        items: GemsFeedItem[]; nextCursor: string | null; sessionId: string; failedSources?: string[];
      };
      if (controller.signal.aborted || abortRef.current !== controller || !owner.isCurrent()) return;
      const window = history.current;
      if (!data.sessionId || typeof data.sessionId !== 'string' ||
          (cursor && data.sessionId !== window.sessionId) ||
          (data.failedSources != null && (!Array.isArray(data.failedSources) || data.failedSources.includes('blocks')))) {
        throw Object.assign(new Error(tr('gems.couldNotVerifyGems')), { retire: true });
      }
      if (!Array.isArray(data.items) || (data.nextCursor != null && typeof data.nextCursor !== 'string')) {
        throw new Error(tr('gems.couldNotReadGems'));
      }
      window.sessionId = data.sessionId;
      const page = trackMediaWindow(window, data.items, data.nextCursor);
      setItems(prev => reset ? page.added : prev.concat(page.added));
      setNextCursor(page.nextCursor);
      setManual(page.manual);
      if (page.error) {
        setErrorKind('refresh');
        setError(tr('gems.refreshGemsToContinue'));
      }
      setGemsModeState({ sessionId: data.sessionId, cursor: page.nextCursor });
    } catch (e: any) {
      if (e?.name === 'AbortError' || controller.signal.aborted || abortRef.current !== controller) return; // expected cancellation
      const status = (e as any)?.status as number | undefined;
      const denied = status === 401 || status === 403;
      const expired = !!cursor && (status === 400 || status === 410);
      if (denied || e?.retire) setItems([]);
      if (denied || e?.retire || expired) {
        setNextCursor(null);
        setGemsModeState({ sessionId: '', cursor: null, activeItemId: null });
      }
      setErrorKind(denied ? 'unauthenticated' : expired ? 'refresh' : 'other');
      setError(errorCopy(e, tr('gems.failedToLoadGems')));
    } finally {
      // Only a SUPERSEDED request declines to clear the flag — a newer request
      // is in flight and owns the state. An aborted request that is still the
      // current one must clear it.
      //
      // The old guard was `!controller.signal.aborted`, which skipped the reset
      // for ANY aborted request. Switching Roam's Watch/Grid/Gems segments
      // quickly aborts the in-flight fetch, and if no replacement took
      // ownership the spinner ran forever — observed stuck for over a minute on
      // an endpoint that answers 401 immediately.
      if (abortRef.current === controller) {
        abortRef.current = null;
        reset ? setLoading(false) : setLoadingMore(false);
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts.areaMode, opts.category, opts.tripId, opts.city, opts.userLat, opts.userLng]);

  // Reset and reload when filters change
  useEffect(() => {
    setItems([]);
    setNextCursor(null);
    fetchPage(null, true);
    return () => { abortRef.current?.abort(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchPage]);

  const refresh = useCallback(() => {
    setItems([]);
    setNextCursor(null);
    fetchPage(null, true);
  }, [fetchPage]);

  const loadMore = useCallback(() => {
    if (!nextCursor || loadingMore || loading) return;
    fetchPage(nextCursor, false);
  }, [loadingMore, loading, nextCursor, fetchPage]);

  const visible = useVisibleMedia('gem', items);
  return { items: visible, loading, loadingMore, error, errorKind, hasMore: !!nextCursor, manual, refresh, loadMore };
}

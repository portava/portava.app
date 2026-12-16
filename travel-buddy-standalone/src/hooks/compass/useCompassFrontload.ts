import { useEffect, useCallback } from 'react';
import {
  fetchCompassFrontload,
  postCompassFrontloadEvent,
  type CompassFrontloadData,
} from '../../services/compass.ts';
import { useCompassContext } from '../../context/CompassContext.tsx';

interface UseCompassFrontloadResult {
  frontload:       CompassFrontloadData | null;
  compassEnabled:  boolean;
  postNavEvent:    (screen: string, city?: string) => void;
}

/**
 * Fetches Compass Tier 0 data once after auth resolves and persists the result
 * into CompassContext so every screen can read it without refetching.
 *
 * Exposes `postNavEvent` for major tab screens to call on focus.
 */
export function useCompassFrontload(params: {
  city?: string | null;
  interests?: string[];
} = {}): UseCompassFrontloadResult {
  const { session, feedTier0, setFeedTier0, compassEnabled } = useCompassContext();
  const city = params.city;
  const interests = params.interests?.join(',');

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    setFeedTier0(null);
    void fetchCompassFrontload({ city, interests: interests?.split(',') }, { ...session, signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted && result.ok && result.data) setFeedTier0(result.data);
      });
    return () => controller.abort();
  }, [session, city, interests, setFeedTier0]);

  const postNavEvent = useCallback((screen: string, city?: string) => {
    if (session?.isCurrent?.()) void postCompassFrontloadEvent({ eventType: 'navigation', screen, city }, session);
  }, [session]);

  return { frontload: feedTier0, compassEnabled, postNavEvent };
}

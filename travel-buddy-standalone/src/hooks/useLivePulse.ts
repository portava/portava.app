/**
 * useLivePulse — manages state for the Live Pulse smart rail.
 *
 * Features:
 *  - Fetch on mount, on context change, and every 3 minutes while active.
 *  - Dismissed items are excluded from the returned list.
 *  - Exposes refresh(), dismiss(id), and changeContext(ctx).
 *  - Post-action refresh trigger via triggerRefresh().
 */
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  getLivePulseItems,
  dismissLivePulseItem,
  isLivePulseDismissed,
  type LivePulseItem,
  type LivePulseContext,
} from '../services/livePulse.ts';

import { usePrivateSurfaceKey } from './usePrivateSurfaceKey.ts';
import { useTripWindowClock } from './useTripWindowClock.ts';

const EMPTY_ITEMS: LivePulseItem[] = [];
const AUTO_REFRESH_MS = 3 * 60 * 1000; // 3 minutes

export interface UseLivePulseOptions {
  context?: LivePulseContext;
  citySlug?: string | null;
  lat?: number | null;
  lng?: number | null;
  /** Disable auto-fetch (e.g. screen not mounted). Default: false. */
  paused?: boolean;
}

export interface UseLivePulseResult {
  items: LivePulseItem[];
  loading: boolean;
  error: string | null;
  /**
   * Session UUID the server stamped on the rank_events serve rows for the
   * items currently in `items` — null when the server did not return one.
   *
   * Kept in lockstep with `items`: both are written together in the success
   * branch and neither is touched on a failed fetch, so this always identifies
   * the batch the user is actually looking at. Forward it to any outcome
   * reported from a Live Pulse card (surface 'live_pulse') so the outcome route
   * can narrow its impression lookup to this serve instead of picking whichever
   * live_pulse impression happens to be most recent.
   *
   * This is a precision improvement only. Live Pulse cards are safe from
   * cross-surface mis-attribution because they report under their own surface,
   * not because a session is present — nothing here is load-bearing.
   */
  sessionId: string | null;
  refresh: () => void;
  dismiss: (id: string) => void;
  changeContext: (ctx: LivePulseContext) => void;
}

export function useLivePulse(opts: UseLivePulseOptions = {}): UseLivePulseResult {
  const { citySlug, lat, lng, paused = false } = opts;

  /**
   * Context resolution:
   * - If the caller provides `opts.context`, it always wins (external source of truth).
   * - Internal state (`internalContext`) is used when `opts.context` is undefined, so
   *   `changeContext()` calls work for uncontrolled usage.
   * This means external prop changes are immediately picked up without a stale render.
   */
  const [internalContext, setInternalContext] = useState<LivePulseContext>(opts.context ?? 'myPlans');
  const context: LivePulseContext = opts.context ?? internalContext;

  const viewer = usePrivateSurfaceKey();
  const scope = JSON.stringify([viewer, context, citySlug, lat, lng]);
  const [batch, setBatch] = useState<{
    scope: string; items: LivePulseItem[]; sessionId: string | null;
  }>();
  const [request, setRequest] = useState<{ scope: string; loading: boolean; error: string | null }>();
  const sequence = useRef(0);
  const [, setDismissedVersion] = useState(0);

  const refresh = useCallback(async () => {
    if (paused) return;
    const id = ++sequence.current;
    setRequest({ scope, loading: true, error: null });
    try {
      const result = await getLivePulseItems({ context, citySlug, lat, lng });
      if (sequence.current !== id) return;
      if (result.ok) {
        setBatch({ scope, items: result.items, sessionId: result.sessionId });
      }
      setRequest({ scope, loading: false, error: result.ok ? null : result.error });
    } catch {
      if (sequence.current === id) setRequest({ scope, loading: false, error: 'Live plans unavailable' });
    }
  }, [paused, scope, context, citySlug, lat, lng]);

  useEffect(() => {
    if (paused) return;
    void refresh();
    const timer = setInterval(refresh, AUTO_REFRESH_MS);
    return () => {
      sequence.current++;
      clearInterval(timer);
    };
  }, [paused, refresh]);

  const dismiss = useCallback((id: string) => {
    dismissLivePulseItem(id);
    setDismissedVersion((v) => v + 1);
  }, []);

  /**
   * changeContext: sets internal context state. Has no effect when
   * opts.context is provided (external context takes precedence).
   */
  const changeContext = useCallback((ctx: LivePulseContext) => {
    setInternalContext(ctx);
  }, []);

  const current = !paused && batch?.scope === scope ? batch : undefined;
  const allItems = current?.items ?? EMPTY_ITEMS;
  const windows = useMemo(() => allItems.map(item => ({ expiresAt: item.expires_at })), [allItems]);
  const now = useTripWindowClock(windows);
  const items = allItems.filter(item =>
    !isLivePulseDismissed(item.id) && (item.expires_at == null || Date.parse(item.expires_at) > now)
  );
  return {
    items, sessionId: current?.sessionId ?? null, refresh, dismiss, changeContext,
    loading: !paused && (request?.scope !== scope || request.loading),
    error: request?.scope === scope ? request.error : null,
  };
}

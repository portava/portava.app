/**
 * useLivePulse — manages state for the Live Pulse smart rail.
 *
 * Features:
 *  - Fetch on mount, on context change, and every 3 minutes while active.
 *  - Dismissed items are excluded from the returned list.
 *  - Exposes refresh(), dismiss(id), and changeContext(ctx).
 *  - Post-action refresh trigger via triggerRefresh().
 */
import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react';
import {
  getLivePulseItems,
  dismissLivePulseItem,
  isLivePulseDismissed,
  isLivePulseDismissible,
  livePulseItemKey,
  type LivePulseItem,
  type LivePulseContext,
} from '../services/livePulse.ts';

import { fromFeedback, isHiddenCard, useHiddenChoices } from '../services/hiddenChoices.ts';
import { usePrivateSurfaceKey } from './usePrivateSurfaceKey.ts';
import { useTripWindowClock } from './useTripWindowClock.ts'; import { tr } from '../i18n/index.ts';

const EMPTY_ITEMS: LivePulseItem[] = [];
const AUTO_REFRESH_MS = 3 * 60 * 1000; // 3 minutes

export interface UseLivePulseOptions {
  context?: LivePulseContext;
  /** Distinguish map modes that share the same transport query. */
  mapMode?: string;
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
   * branch and retired together on access loss or a scope change. This identifies
   * the batch the user is actually looking at. Live Pulse credit requires
   * both this load and the observed card's recommendation id.
   */
  sessionId: string | null;
  refresh: () => void;
  dismiss: (id: string, reviewed?: LivePulseItem) => void;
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
  // Each visit is distinct, including A → B → A while B is still loading.
  const scope = useMemo(() => ({ viewer, context, citySlug, lat, lng, paused, mode: opts.mapMode }),
    [viewer, context, citySlug, lat, lng, paused, opts.mapMode]);
  const active = useRef<typeof scope | null>(null);
  useLayoutEffect(() => {
    active.current = paused ? null : scope;
    return () => { active.current = null; };
  }, [scope, paused]);
  const [batch, setBatch] = useState<{
    scope: typeof scope; items: LivePulseItem[]; sessionId: string | null;
  }>();
  const [request, setRequest] = useState<{ scope: typeof scope; loading: boolean; error: string | null }>();
  const sequence = useRef(0);
  const [, setDismissedVersion] = useState(0);

  const refresh = useCallback(async () => {
    if (active.current !== scope) return;
    const id = ++sequence.current;
    setRequest({ scope, loading: true, error: null });
    try {
      const result = await getLivePulseItems({ context, citySlug, lat, lng });
      if (active.current !== scope || sequence.current !== id) return;
      if (result.ok) {
        setBatch({ scope, items: result.items, sessionId: result.sessionId });
      } else if (result.accessLost) setBatch(undefined);
      setRequest({ scope, loading: false, error: result.ok ? null : result.error });
    } catch {
      if (active.current === scope && sequence.current === id) setRequest({ scope, loading: false, error: tr('posts.livePlansUnavailable') });
    }
  }, [scope, context, citySlug, lat, lng]);

  useEffect(() => {
    if (paused) return;
    void refresh();
    const timer = setInterval(refresh, AUTO_REFRESH_MS);
    return () => {
      sequence.current++;
      clearInterval(timer);
    };
  }, [paused, refresh]);

  const visibleBatch = useRef(batch);
  useLayoutEffect(() => { visibleBatch.current = batch; }, [batch]);
  const dismiss = useCallback((id: string, reviewed?: LivePulseItem) => {
    if (active.current !== scope || batch?.scope !== scope || visibleBatch.current !== batch) return;
    const candidates = batch.items.filter(item => item.id === id && isLivePulseDismissible(item));
    const item = reviewed ?? (candidates.length === 1 ? candidates[0] : undefined);
    if (!item || !candidates.includes(item)) return;
    if (item.expires_at != null && !(Date.parse(item.expires_at) > Date.now())) return;
    dismissLivePulseItem(livePulseItemKey(item));
    setDismissedVersion((v) => v + 1);
  }, [scope, batch]);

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
  const hidden = useHiddenChoices();
  const items = allItems.filter(item => !isHiddenCard(hidden, fromFeedback(item.feedback)) &&
    (!isLivePulseDismissible(item) || !isLivePulseDismissed(livePulseItemKey(item))) && (item.expires_at == null || Date.parse(item.expires_at) > now)
  );
  return {
    items, sessionId: current?.sessionId ?? null, refresh, dismiss, changeContext,
    loading: !paused && (request?.scope !== scope || request.loading),
    error: request?.scope === scope ? request.error : null,
  };
}

import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { fetchTripPlan, type TripPlanResult } from '../features/trips/planning/tripPlan.ts';

export interface UsePlanSyncOptions {
  /** When false, polling is disabled (e.g. access denied). Defaults to true. */
  enabled?: boolean;
  /** Poll interval in ms while the screen is focused and the app is active. */
  intervalMs?: number;
  /** Called with the latest plan on every successful poll. */
  onResult: (result: TripPlanResult) => void;
  /** Optional error handler; polling errors are otherwise swallowed. */
  onError?: (error: unknown) => void;
}

export interface UsePlanSyncApi {
  /** Force an immediate re-fetch outside the regular interval. */
  syncNow: () => Promise<void>;
}

/**
 * Lightweight background sync for a trip plan. While the host screen is focused
 * and the app is in the foreground, it polls `fetchTripPlan(tripId)` on a fixed
 * interval and hands the result to `onResult`. Polling stops when the screen
 * loses focus or the app is backgrounded, and resumes (with an immediate sync)
 * when it returns. Overlapping requests are suppressed.
 */
export function usePlanSync(
  tripId: string,
  { enabled = true, intervalMs = 10_000, onResult, onError }: UsePlanSyncOptions,
): UsePlanSyncApi {
  const callbacks = useRef({ onResult, onError });
  useLayoutEffect(() => { callbacks.current = { onResult, onError }; }, [onResult, onError]);
  const scope = useMemo(() => ({ tripId, enabled }), [tripId, enabled]);
  const active = useRef<typeof scope | null>(null);
  const pending = useRef<object | null>(null);

  const syncNow = useCallback(async () => {
    if (active.current !== scope || pending.current) return;
    const request = {};
    pending.current = request;
    try {
      const result = await fetchTripPlan(scope.tripId);
      if (pending.current === request) callbacks.current.onResult(result);
    } catch (error) {
      if (pending.current === request) callbacks.current.onError?.(error);
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }, [scope]);

  useFocusEffect(
    useCallback(() => {
      if (!scope.enabled || !scope.tripId) return;

      let timer: ReturnType<typeof setInterval> | null = null;
      const start = () => {
        active.current = scope;
        if (timer) return;
        timer = setInterval(() => {
          if (AppState.currentState === 'active') void syncNow();
        }, intervalMs);
      };
      const stop = () => {
        active.current = null;
        pending.current = null;
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
      };

      start();
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'active') {
          start();
          void syncNow();
        } else {
          stop();
        }
      });

      return () => {
        stop();
        sub.remove();
      };
    }, [scope, intervalMs, syncNow]),
  );

  return { syncNow };
}

/**
 * useRoutePlan — loads and periodically polls a route plan for checkpoint updates.
 * For trip-linked plans, also fetches group member progress.
 *
 * A refresh that fails for the moment keeps the plan and sets `refreshFailed`;
 * a definite answer (404, 403, signed out) takes it away. What is held belongs
 * to one account and one plan, and is never shown for another.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { AppState } from 'react-native';
import {
  fetchRoutePlan,
  fetchRoutePlanMembers,
  patchRoutePlanStop,
  type FullRoutePlan,
  type CheckpointStatus,
  type PatchStopPayload,
  type RoutePlanMembersResult,
} from '../services/routePlan.ts';
import { deriveRouteProgress } from './routeProgress.ts';
import { useAccountKey } from './useAccountKey.ts';
import { isDefiniteRefusal } from '../lib/refreshFailure.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { tr, errorText } from '../i18n/index.ts';

const POLL_INTERVAL_MS    = 10_000;
const MEMBERS_POLL_MS     = 30_000;

export interface UseRoutePlanOptions {
  planId: string | null;
  pollingEnabled?: boolean;
}

export interface UseRoutePlanResult {
  plan: FullRoutePlan | null;
  loading: boolean;
  error: string | null;
  /** The plan shown is the last one that loaded; the newest refresh got no answer. */
  refreshFailed: boolean;
  refresh: () => Promise<void>;
  /** Re-reads who is on the route (after joining or leaving it). */
  refreshMembers: () => Promise<void>;
  markArrived: (stopId: string) => Promise<void>;
  skipStop: (stopId: string) => Promise<void>;
  patchStop: (stopId: string, payload: PatchStopPayload) => Promise<void>;
  completedCount: number;
  totalCount: number;
  progressFraction: number;
  nextStop: FullRoutePlan['stops'][number] | null;
  memberProgress: RoutePlanMembersResult | null;
}

export function useRoutePlan({ planId, pollingEnabled = true }: UseRoutePlanOptions): UseRoutePlanResult {
  // Both polls (10 s plan, 30 s members) used to keep running with the app in the background (2026-10-22 hunt).
  const [appActive, setAppActive] = useState(AppState.currentState !== 'background');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => setAppActive(st === 'active'));
    return () => sub.remove();
  }, []);
  const scope = JSON.stringify([useAccountKey() ?? null, planId]);
  const [held, setHeld]               = useState<Held | null>(null);
  const shown = held?.scope === scope ? held : null;
  const plan  = shown?.plan ?? null;
  // The scope on screen, or null once it is left: an answer for another one is dropped.
  const liveScope = useRef<string | null>(null);
  const newest    = useRef({ asked: 0, answered: 0 });

  const timerRef   = useRef<ReturnType<typeof setInterval> | null>(null);
  const membersRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    if (!planId) return;
    const asked = ++newest.current.asked;
    const answer = (next: (old: Held | null) => Held) => {
      // An answer that arrives after a newer one says nothing new.
      if (liveScope.current !== scope || asked < newest.current.answered) return;
      newest.current.answered = asked;
      setHeld((old) => next(old?.scope === scope ? old : null));
    };
    try {
      const data = await fetchRoutePlan(planId);
      answer((old) => ({ scope, plan: data, error: null, refreshFailed: false, members: old?.members ?? null }));
    } catch (e: unknown) {
      const error = errorCopy(e, tr('itinerary.couldNotLoadRoutePleaseTryAgain'));
      const refused = isDefiniteRefusal((e as { status?: number } | null)?.status);
      answer((old) => old?.plan && !refused
        ? { ...old, refreshFailed: true }
        : { scope, plan: null, error, refreshFailed: false, members: null });
    }
  }, [planId, scope]);

  const loadMembers = useCallback(async () => {
    if (!planId || !plan?.plan.tripId) return;
    try {
      const result = await fetchRoutePlanMembers(planId);
      setHeld((old) => (old?.scope === scope && old.plan ? { ...old, members: result } : old));
    } catch {
      // Non-fatal: member progress is supplementary
    }
  }, [planId, scope, plan?.plan.tripId]);

  useEffect(() => {
    liveScope.current = scope;
    load();
    return () => { liveScope.current = null; };
  }, [load, scope]);

  // Fetch member progress once the plan loads (only for trip-linked plans)
  useEffect(() => {
    if (plan?.plan.tripId) {
      loadMembers();
    }
  }, [plan?.plan.tripId, loadMembers]);

  useEffect(() => {
    if (!pollingEnabled || !planId || !appActive) return;
    timerRef.current = setInterval(() => load(), POLL_INTERVAL_MS);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [load, planId, pollingEnabled, appActive]);

  // Poll member progress less frequently
  useEffect(() => {
    if (!pollingEnabled || !planId || !plan?.plan.tripId || !appActive) return;
    membersRef.current = setInterval(loadMembers, MEMBERS_POLL_MS);
    return () => {
      if (membersRef.current) clearInterval(membersRef.current);
    };
  }, [loadMembers, planId, pollingEnabled, plan?.plan.tripId, appActive]);

  const patchStop = useCallback(async (stopId: string, payload: PatchStopPayload) => {
    if (!planId) return;
    const updated = await patchRoutePlanStop(planId, stopId, payload);
    setHeld((old) => {
      if (old?.scope !== scope || !old.plan) return old;
      return {
        ...old,
        plan: { ...old.plan, stops: old.plan.stops.map((s) => (s.id === updated.id ? updated : s)) },
      };
    });
  }, [planId, scope]);

  const markArrived = useCallback(async (stopId: string) => {
    await patchStop(stopId, { checkpointStatus: 'arrived' });
  }, [patchStop]);

  const skipStop = useCallback(async (stopId: string) => {
    await patchStop(stopId, { checkpointStatus: 'skipped' });
  }, [patchStop]);

  const { completedCount, totalCount, progressFraction, nextStop } =
    deriveRouteProgress(plan?.stops ?? []);

  return {
    plan,
    loading: !!planId && !shown, // nothing has answered yet
    error: shown?.error ?? null,
    refreshFailed: shown?.refreshFailed ?? false,
    refresh: load,
    /** Re-reads who is on the route (after joining or leaving it). */
    refreshMembers: loadMembers,
    markArrived,
    skipStop,
    patchStop,
    completedCount,
    totalCount,
    progressFraction,
    nextStop,
    memberProgress: shown?.members ?? null,
  };
}

/** The last answer, and the account and plan it is for. */
interface Held {
  scope: string;
  plan: FullRoutePlan | null;
  error: string | null;
  refreshFailed: boolean;
  members: RoutePlanMembersResult | null;
}

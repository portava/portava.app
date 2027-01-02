/**
 * useMediaWorld — loads the NOW/World projection (spec §4.1/§39).
 *
 * Wraps the pure worldReducer with the projection service. Handles request
 * cancellation on unmount / reload, and stale-while-revalidate: a reload keeps
 * showing the previous dashboard until the new one arrives. Never throws — a
 * failed/absent endpoint resolves to an empty or error VIEW state that the
 * screen renders cleanly.
 */
import { useCallback, useEffect, useReducer, useRef } from 'react';
import {
  INITIAL_WORLD_STATE,
  worldReducer,
  type WorldAction,
  type WorldViewState,
} from '../state/worldState.ts'; import { useInputAccountEpoch } from '../../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { fetchWorld, type WorldParams } from '../services/mediaProjection.ts';

export interface UseMediaWorldResult {
  state: WorldViewState;
  reload: () => void;
}

interface ScopedWorldState {
  scope: string;
  state: WorldViewState;
}

function worldScope(params: WorldParams, epoch: number): string {
  return JSON.stringify([epoch, params.cityId ?? null, params.city ?? null, params.lat ?? null, params.lng ?? null]);
}

function scopedWorldReducer(current: ScopedWorldState, update: { scope: string; action: WorldAction }): ScopedWorldState {
  return {
    scope: update.scope,
    state: worldReducer(current.scope === update.scope ? current.state : INITIAL_WORLD_STATE, update.action),
  };
}

export function useMediaWorld(params: WorldParams = {}): UseMediaWorldResult {
  const epoch = useInputAccountEpoch(); // a block or account change is a different world
  const scope = worldScope(params, epoch);
  const [scopedState, dispatch] = useReducer(scopedWorldReducer, { scope, state: INITIAL_WORLD_STATE });
  const abortRef = useRef<AbortController | null>(null);
  // Keep the latest params in a ref so reload() has a stable identity.
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const epochRef = useRef(epoch);
  epochRef.current = epoch;

  const load = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestScope = worldScope(paramsRef.current, epochRef.current);
    dispatch({ scope: requestScope, action: { type: 'load_start' } });
    void fetchWorld({ ...paramsRef.current, signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      dispatch({ scope: requestScope, action: { type: 'load_result', result, at: Date.now() } });
    });
  }, []);

  useEffect(() => {
    load();
    return () => abortRef.current?.abort();
    // Reload when the coarse location/city inputs change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, params.cityId, params.city, params.lat, params.lng, epoch]);

  return { state: scopedState.scope === scope ? scopedState.state : INITIAL_WORLD_STATE, reload: load };
}

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useSession } from './SessionContext.tsx';
import { useFeatureFlags } from './FeatureFlagsContext.tsx';
import { DISCOVERY_TRAIL_OPEN_FLAG, DISCOVERY_TRAIL_PRIVACY_FLAG } from '../services/discoveryTrailOpen.ts';
import { requestTrailHistoryPreference, type TrailHistoryOperation, type TrailHistoryPreference } from '../services/discoveryTrailPrivacy.ts';

interface Snapshot {
  owner: string | null;
  preference: TrailHistoryPreference | null;
  busy: boolean;
  error: boolean;
}
const EMPTY: Snapshot = { owner: null, preference: null, busy: false, error: false };
const TrailHistoryContext = createContext<Snapshot & { update: (operation: TrailHistoryOperation) => Promise<void> }>({
  ...EMPTY, update: async () => {},
});

export function TrailHistoryProvider({ children }: { children: React.ReactNode }) {
  const { userId } = useSession();
  const { isEnabled } = useFeatureFlags();
  const released = isEnabled(DISCOVERY_TRAIL_OPEN_FLAG) && isEnabled(DISCOVERY_TRAIL_PRIVACY_FLAG);
  const [state,setState] = useState<Snapshot>(EMPTY);
  const activeOwner = useRef(userId);
  activeOwner.current = userId;
  const pending = useRef<{ owner: string; controller: AbortController; writing: boolean } | null>(null);

  const update = useCallback(async (operation: TrailHistoryOperation) => {
    if (!userId || activeOwner.current !== userId) return;
    if (pending.current?.owner === userId && pending.current.writing) return;
    pending.current?.controller.abort();
    const controller = new AbortController();
    pending.current = { owner: userId, controller, writing: operation !== 'get' };
    // Withdraw use of the prior generation immediately, including during a
    // clear. A late response for a previous owner or older request is ignored.
    setState({ owner: userId, preference: null, busy: true, error: false });
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const preference = await requestTrailHistoryPreference(userId, operation, controller.signal);
      if (activeOwner.current === userId && pending.current?.controller === controller && !controller.signal.aborted) {
        setState({ owner: userId, preference, busy: false, error: false });
      }
    } catch {
      if (activeOwner.current === userId && pending.current?.controller === controller) {
        setState({ owner: userId, preference: null, busy: false, error: true });
      }
    } finally {
      clearTimeout(timer);
      if (pending.current?.controller === controller) pending.current = null;
    }
  },[userId]);

  useEffect(() => { setState(EMPTY); }, [userId]);
  useEffect(() => {
    if (released && userId) void update('get');
    const listener = AppState.addEventListener('change', next => { if (next === 'active' && released && userId) void update('get'); });
    return () => {
      listener.remove();
      pending.current?.controller.abort();
      pending.current = null;
    };
  },[released,userId,update]);

  const value = state.owner === userId ? state : EMPTY;
  const preference = value.preference && !released
    ? { ...value.preference, available: false, version: null }
    : value.preference;
  return <TrailHistoryContext.Provider value={{ ...value, preference, update }}>{children}</TrailHistoryContext.Provider>;
}

export const useTrailHistory = () => useContext(TrailHistoryContext);

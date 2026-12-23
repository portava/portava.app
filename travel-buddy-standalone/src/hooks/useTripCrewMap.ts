/**
 * useTripCrewMap
 *
 * Polls GET /api/trips/:tripId/crew/map every 30 seconds.
 * Same pattern as useThreadMessages — interval ref prevents drift on re-renders.
 * Polling is paused when the app is backgrounded or inactive and resumes
 * (with an immediate refresh) when it returns to the foreground.
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from './usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { getCrewMap, type CrewMemberCard } from '../features/trips/crew/tripCrewLocation.ts'; import { KEEP_LAST_POSITIONS_MS } from '../lib/refreshFailure.ts';

export interface UseTripCrewMapResult {
  members: CrewMemberCard[];
  totalCount: number;
  featureEnabled: boolean;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

const POLL_INTERVAL_MS = 30_000;

type Snapshot = Pick<UseTripCrewMapResult, 'members' | 'totalCount' | 'featureEnabled' | 'loading' | 'error'>;
const empty: Snapshot = { members: [], totalCount: 0, featureEnabled: true, loading: false, error: null };

function removeExpired(state: Snapshot): Snapshot {
  const now = Date.now();
  const members = state.members.filter(member =>
    !member.liveShareActive || Date.parse(member.liveShareExpiresAt ?? '') > now);
  return members.length === state.members.length ? state :
    { ...state, members, totalCount: Math.max(0, state.totalCount - (state.members.length - members.length)) };
}

export function useTripCrewMap(tripId: string | null, refreshKey = 0): UseTripCrewMapResult {
  const viewer = usePrivateSurfaceKey();
  const scope = JSON.stringify([viewer, tripId]);
  const [snapshot, setSnapshot] = useState<{ scope: string; state: Snapshot; answeredAt?: number } | null>(null);
  const active = useRef<{ scope: string; refresh: () => Promise<void> } | null>(null);
  const refresh = useCallback(async () => {
    if (active.current?.scope === scope) await active.current.refresh();
  }, [scope]);

  usePrivateFocusEffect(useCallback(() => {
    const owner = captureMessagingOwnerRequest();
    if (!tripId || !owner) {
      setSnapshot(null);
      return () => {};
    }
    let request: AbortController | undefined;
    const read = async () => {
      request?.abort();
      const current = new AbortController();
      request = current;
      if (!owner.isCurrent()) { setSnapshot(null); return; }
      setSnapshot(old => { const kept = lastAnswer(old, scope); return { scope, answeredAt: kept?.answeredAt, state: { ...(kept?.state ?? empty), loading: true } }; });
      const result = await getCrewMap(tripId, current.signal).catch(() => ({ ok: false as const, error: 'Could not refresh crew locations.', temporary: true }));
      if (current.signal.aborted || request !== current) return;
      if (!owner.isCurrent()) { setSnapshot(null); return; }
      if (!result.ok) {
        setSnapshot(old => { const kept = result.temporary ? lastAnswer(old, scope) : null; // a refusal clears everybody at once
          if (!kept) return { scope, state: { ...empty, error: result.error } };
          const state = removeExpired(kept.state); // a share still ends at its own time
          return { ...kept, state: { ...state, loading: false, error: state.members.length ? 'Could not refresh crew locations. Showing the last answer.' : result.error } }; });
        return;
      }
      const { members, totalCount, featureEnabled } = result.data;
      setSnapshot({ scope, answeredAt: Date.now(), state: featureEnabled && Array.isArray(members)
        ? removeExpired({ ...empty, members, totalCount, featureEnabled })
        : { ...empty, featureEnabled: false } });
    };
    active.current = { scope, refresh: read };
    void read();
    const timer = setInterval(() => { void read(); }, POLL_INTERVAL_MS);
    return () => {
      clearInterval(timer);
      request?.abort();
      active.current = null;
      setSnapshot(null);
    };
  }, [scope, tripId, refreshKey]));

  // Expire grants on the device even if the next network response never arrives.
  useEffect(() => {
    if (!snapshot || snapshot.scope !== scope) return;
    const ends = snapshot.state.members.filter(m => m.liveShareActive).map(m => Date.parse(m.liveShareExpiresAt ?? ''));
    if (!ends.length) return;
    const timer = setTimeout(() => {
      setSnapshot(old => old === snapshot ? { ...old, state: removeExpired(old.state) } : old);
    }, Math.max(0, Math.min(...ends) - Date.now()));
    return () => clearTimeout(timer);
  }, [snapshot, scope]);

  return { ...(snapshot?.scope === scope ? snapshot.state : empty), refresh };
}

/** What this viewer was last told about this trip, while it is recent enough to show without a new answer. */
function lastAnswer<T extends { scope: string; answeredAt?: number }>(old: T | null, scope: string): T | null {
  return old?.scope === scope && old.answeredAt !== undefined && Date.now() - old.answeredAt < KEEP_LAST_POSITIONS_MS ? old : null;
}

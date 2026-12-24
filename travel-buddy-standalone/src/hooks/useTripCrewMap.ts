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
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts'; import { captureOwnerWhileAnonymous } from '../services/observedOwnerSnapshot.ts';
import { getCrewMap, type CrewMemberCard } from '../features/trips/crew/tripCrewLocation.ts'; import { KEEP_LAST_POSITIONS_MS } from '../lib/refreshFailure.ts';
import { answerWithin } from '../lib/answerWithin.ts';
import { elapsedMs, moment, type Moment } from '../lib/liveShareTime.ts'; import { tr } from '../i18n/index.ts';

export interface UseTripCrewMapResult {
  members: CrewMemberCard[];
  totalCount: number;
  featureEnabled: boolean; /** The server could not read who has arrived. */ arrivalsUnknown: boolean;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

const POLL_INTERVAL_MS = 30_000;
/** A read without an answer counts as failed before the next one starts; otherwise nothing would ever say so. */
const READ_LIMIT_MS = 20_000;
const UNANSWERED = { ok: false as const, error: tr('trips.couldNotRefreshCrewLocations'), temporary: true };

type Snapshot = Pick<UseTripCrewMapResult, 'members' | 'totalCount' | 'featureEnabled' | 'arrivalsUnknown' | 'loading' | 'error'>;
const empty: Snapshot = { members: [], totalCount: 0, featureEnabled: true, arrivalsUnknown: false, loading: false, error: null };

function removeExpired(state: Snapshot): Snapshot {
  const now = Date.now();
  const members = state.members.filter(member =>
    !member.liveShareActive || Date.parse(member.liveShareExpiresAt ?? '') > now);
  return members.length === state.members.length ? state :
    { ...state, members, totalCount: Math.max(0, state.totalCount - (state.members.length - members.length)) };
}

/** `onPoll` runs with every poll, so that what stands beside the map needs no timer of its own. */
export function useTripCrewMap(tripId: string | null, refreshKey = 0, onPoll?: () => void): UseTripCrewMapResult {
  'use no memo'; const beside = useRef(onPoll);
  useEffect(() => { beside.current = onPoll; });
  const viewer = usePrivateSurfaceKey();
  const scope = JSON.stringify([viewer, tripId]);
  const [snapshot, setSnapshot] = useState<{ scope: string; state: Snapshot; answeredAt?: Moment } | null>(null);
  const active = useRef<{ scope: string; refresh: () => Promise<void> } | null>(null);
  const refresh = useCallback(async () => {
    if (active.current?.scope === scope) await active.current.refresh();
  }, [scope]);

  usePrivateFocusEffect(useCallback(() => {
    // Without a token for a moment Discovery is anonymous, but somebody is still signed in: ask, and say when no answer comes.
    const owner = captureMessagingOwnerRequest() ?? captureOwnerWhileAnonymous();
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
      setSnapshot(old => {
        const kept = lastAnswer(old, scope);
        // Asking again does not unsay a failure: the reason stays until there is an answer.
        const reason = old?.scope !== scope ? null : old.state.members.length ? UNANSWERED.error : old.state.error;
        return { scope, answeredAt: kept?.answeredAt, state: { ...(kept?.state ?? { ...empty, error: reason }), loading: true } };
      });
      const asked = moment();
      const result = await answerWithin(READ_LIMIT_MS, () => getCrewMap(tripId, current.signal), UNANSWERED).catch(() => UNANSWERED);
      if (current.signal.aborted || request !== current) return;
      if (result === UNANSWERED) current.abort(); // nobody waits for it any more
      if (!owner.isCurrent()) { setSnapshot(null); return; }
      if (!result.ok) {
        setSnapshot(old => { const kept = result.temporary ? lastAnswer(old, scope) : null; // a refusal clears everybody at once
          if (!kept) return { scope, state: { ...empty, error: result.temporary ? UNANSWERED.error : result.error } }; // no answer: the server's text, such as one about a missing header, is not about the crew
          const state = removeExpired(kept.state); // a share still ends at its own time
          return { ...kept, state: { ...state, loading: false, error: state.members.length ? tr('trips.couldNotRefreshCrewLocationsShowing') : UNANSWERED.error } }; });
        return;
      }
      const { members, totalCount, featureEnabled, checkInsUnreadable } = result.data;
      setSnapshot({ scope, answeredAt: asked, state: featureEnabled && Array.isArray(members)
        ? removeExpired({ ...empty, members, totalCount, featureEnabled, arrivalsUnknown: checkInsUnreadable === true })
        : { ...empty, featureEnabled: false } });
    };
    active.current = { scope, refresh: read };
    void read();
    const timer = setInterval(() => { void read(); beside.current?.(); }, POLL_INTERVAL_MS);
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

  // Everybody leaves the screen when the last answer is too old, also while a read is still waiting.
  useEffect(() => {
    if (snapshot?.scope !== scope || !snapshot.answeredAt || !snapshot.state.members.length) return;
    const timer = setTimeout(() => {
      setSnapshot(old => old === snapshot ? { scope, state: { ...empty, loading: old.state.loading, error: UNANSWERED.error } } : old);
    }, Math.max(0, KEEP_LAST_POSITIONS_MS - elapsedMs(snapshot.answeredAt)));
    return () => clearTimeout(timer);
  }, [snapshot, scope]);

  return { ...(snapshot?.scope === scope ? snapshot.state : empty), refresh };
}

/** What this viewer was last told about this trip, while it is recent enough to show without a new answer. */
function lastAnswer<T extends { scope: string; answeredAt?: Moment }>(old: T | null, scope: string): T | null {
  return old?.scope === scope && old.answeredAt !== undefined && elapsedMs(old.answeredAt) < KEEP_LAST_POSITIONS_MS ? old : null;
}

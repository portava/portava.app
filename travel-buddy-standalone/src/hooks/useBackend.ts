/**
 * Backend hooks. Same {data, loading, error} shape as the existing mock hooks,
 * so screens can swap import source with minimal churn. When Supabase isn't
 * configured these return empty/false so the app still runs on mock screens.
 */
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { usePrivateSurfaceKey } from './usePrivateSurfaceKey.ts';
import { useEffect, useLayoutEffect, useMemo, useState, useCallback, useRef } from 'react';
import { isSupabaseConfigured } from '../lib/supabase.ts';
import { getSessionUserId, onAuthChange } from '../services/auth.ts';
import { listMyTrips, getTrip, type TripRow, getPendingTripInvites, type TripInvite } from '../services/trips.ts';

export function useSession() {
  const [userId, setUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    getSessionUserId().then((uid) => { if (active) { setUserId(uid); setLoading(false); } });
    const unsub = onAuthChange((uid) => { if (active) setUserId(uid); });
    return () => { active = false; unsub(); };
  }, []);

  return { userId, isAuthed: Boolean(userId), loading, configured: isSupabaseConfigured };
}

export function useMyTrips({ enabled = true }: { enabled?: boolean } = {}) {
  const generation = useRef(0);
  const [data, setData] = useState<TripRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const request = ++generation.current;
    // Waiting for authentication is not a completed empty read. Keep consumers
    // from replacing their snapshot until an enabled request actually finishes.
    if (!enabled) { setData([]); setError(null); setLoading(true); return; }
    setLoading(true); setError(null);
    try {
      const trips = await listMyTrips();
      if (request === generation.current) setData(trips);
    } catch (e: any) {
      if (request === generation.current) setError(e?.message ?? 'Failed to load trips');
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [enabled]);

  useEffect(() => { void reload(); return () => { generation.current += 1; }; }, [reload]);

  return { data, loading, error, reload };
}

export function useTrip(id: string | undefined) {
  const [data, setData] = useState<TripRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!id) { setLoading(false); return; }
    setLoading(true); setError(null);
    getTrip(id)
      .then((t) => { if (active) setData(t); })
      .catch((e) => { if (active) setError(e?.message ?? 'Failed to load trip'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [id]);

  const reload = useCallback(() => {
    if (!id) return;
    setLoading(true); setError(null);
    getTrip(id)
      .then((t) => setData(t))
      .catch((e) => setError(e?.message ?? 'Failed to load trip'))
      .finally(() => setLoading(false));
  }, [id]);

  return { data, loading, error, reload };
}

export function usePendingTripInvites(enabled = true) {
  const viewer = usePrivateSurfaceKey();
  const scope = useMemo(() => ({
    owner: enabled ? captureMessagingOwnerRequest() : null, mounted: true, sequence: 0,
  }), [viewer, enabled]);
  const isCurrent = useCallback(() => scope.mounted && !!scope.owner?.isCurrent(), [scope]);
  const [saved, setSaved] = useState<{scope:typeof scope; invites:TripInvite[]; error:string|null; loading:boolean}>();
  useLayoutEffect(() => {
    scope.mounted = true;
    return () => { scope.mounted = false; scope.sequence++; };
  }, [scope]);

  const reload = useCallback(async () => {
    if (!isCurrent() || !scope.owner) return;
    const ticket = ++scope.sequence;
    const current = () => isCurrent() && ticket === scope.sequence;
    setSaved(prev => ({scope, invites: prev?.scope === scope ? prev.invites : [], error:null, loading:true}));
    try {
      const invites = await getPendingTripInvites({owner:scope.owner, isCurrent:current});
      if (current()) setSaved({scope,invites,loading:false,error:null});
    } catch {
      if (current()) setSaved({scope,invites:[],loading:false,error:'Could not load your trip invites.'});
    }
  }, [scope,isCurrent]);

  useEffect(() => { void reload(); }, [reload]);
  const visible = saved?.scope === scope && isCurrent() ? saved : null;
  return {
    invites:visible?.invites ?? [], error:visible?.error ?? null,
    loading:visible?.loading ?? isCurrent(), reload, isCurrent,
  };
}

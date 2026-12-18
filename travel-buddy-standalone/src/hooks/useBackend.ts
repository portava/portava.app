/**
 * Backend hooks. Same {data, loading, error} shape as the existing mock hooks,
 * so screens can swap import source with minimal churn. When Supabase isn't
 * configured these return empty/false so the app still runs on mock screens.
 */
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from './usePrivateSurfaceKey.ts';
import { useEffect, useLayoutEffect, useMemo, useState, useCallback } from 'react';
import { isSupabaseConfigured } from '../lib/supabase.ts';
import { getSessionUserId, onAuthChange } from '../services/auth.ts';
import type { OwnedApiContext } from '../services/ownedApiRequest.ts';
import { onTripSaved, listMyTrips, getTrip, type TripRow, getPendingTripInvites, type TripInvite } from '../services/trips.ts';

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

// Detail, conversation and list share the same read lifetime. A different trip,
// viewer or privacy revision must hide the previous response during render.
function useTripRead<T>(
  enabled: boolean,
  tripId: string | undefined,
  read: (context: OwnedApiContext) => Promise<T>,
) {
  const viewer = usePrivateSurfaceKey();
  const scope = useMemo(() => ({
    owner: enabled ? captureMessagingOwnerRequest() : null, focused: false, sequence: 0,
  }), [viewer, enabled, tripId]);
  const [saved, setSaved] = useState<{ scope: typeof scope; revision?: number; data?: T; error?: string }>();
  const refresh = useCallback(async (background: boolean) => {
    if (!enabled || !scope.focused || !scope.owner?.isCurrent()) return;
    const ticket = ++scope.sequence;
    const current = () => scope.focused && scope.sequence === ticket && !!scope.owner?.isCurrent();
    if (!background) setSaved(undefined);
    try {
      const data = await read({ owner: scope.owner, isCurrent: current });
      if (current()) setSaved({ scope, data, revision: ticket });
    } catch {
      if (current()) setSaved({ scope, error: 'Could not load trip information.' });
    }
  }, [enabled, scope, read]);

  const reload = useCallback(() => refresh(false), [refresh]);

  // A saved notice can outlive membership. Withdraw the old result before
  // returning to this route, even if the account and trip ID did not change.
  useLayoutEffect(() => () => { scope.focused = false; }, [scope]);
  usePrivateFocusEffect(useCallback(() => {
    scope.focused = true;
    const unsubscribe = enabled ? onTripSaved(id => {
      if (!tripId || id === tripId) void reload();
    }) : undefined;
    void reload();
    return () => {
      scope.focused = false;
      scope.sequence++;
      unsubscribe?.();
      setSaved(undefined);
    };
  }, [enabled, scope, tripId, reload]));

  const authorized = !!scope.owner?.isCurrent();
  const visible = authorized && scope.focused && saved?.scope === scope ? saved : undefined;
  // Retained screens can stay focused across a removal. Recheck only
  // populated views and schedule the next read after the previous settles.
  useEffect(() => {
    if (!visible?.data || (Array.isArray(visible.data) && !visible.data.length)) return;
    const timer = setTimeout(() => {
      if (scope.sequence === visible.revision) void refresh(true);
    }, 60_000);
    return () => clearTimeout(timer);
  }, [visible, scope, refresh]);
  return {
    accessRevision: visible?.revision,
    data: visible?.data,
    loading: authorized && !visible,
    error: enabled && !authorized ? 'Reopen your trip after signing in.' : visible?.error ?? null,
    reload,
  };
}

const noTrips: TripRow[] = [];

export function useMyTrips({ enabled = true }: { enabled?: boolean } = {}) {
  const result = useTripRead(enabled, undefined, listMyTrips);
  // Waiting for authentication is not a completed empty read.
  return { ...result, loading: !enabled || result.loading, data: result.data ?? noTrips };
}

export function useTrip(id: string | undefined) {
  const read = useCallback(async () => {
    if (!id) return null;
    const row = await getTrip(id);
    if (row && row.id !== id) throw new Error('Trip response did not match the request.');
    return row;
  }, [id]);
  const result = useTripRead(!!id, id, read);
  return { ...result, data: result.data ?? null };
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

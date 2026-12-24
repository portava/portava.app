/**
 * Backend hooks. Same {data, loading, error} shape as the existing mock hooks,
 * so screens can swap import source with minimal churn. When Supabase isn't
 * configured these return empty/false so the app still runs on mock screens.
 */
import type { PlanEditBuffer } from '../features/trips/planning/planEditBuffer.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from './usePrivateSurfaceKey.ts';
import { useEffect, useLayoutEffect, useMemo, useState, useCallback } from 'react';
import { isSupabaseConfigured } from '../lib/supabase.ts';
import { getSessionUserId, onAuthChange } from '../services/auth.ts';
import type { OwnedApiContext } from '../services/ownedApiRequest.ts'; import { onInvitationAnswered } from '../services/tripInvitationResponse.ts';
import { onTripSaved, listMyTrips, getTrip, type TripRecheck, type TripRow, getPendingTripInvites, type TripInvite } from '../services/trips.ts'; import { tr } from '../i18n/index.ts';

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
  read: (context: OwnedApiContext, recheck?: TripRecheck) => Promise<T>,
) {
  const viewer = usePrivateSurfaceKey();
  const scope = useMemo(() => ({
    editBuffer: { current: null } as PlanEditBuffer,
    owner: enabled ? captureMessagingOwnerRequest() : null, focused: false, sequence: 0,
  }), [viewer, enabled, tripId]);
  const [saved, setSaved] = useState<{ scope: typeof scope; revision?: number; refreshDelayed?: boolean; data?: T; error?: string }>();
  const refresh = useCallback(async (background: boolean) => {
    if (!enabled || !scope.focused || !scope.owner?.isCurrent()) return;
    const ticket = ++scope.sequence;
    const current = () => scope.focused && scope.sequence === ticket && !!scope.owner?.isCurrent();
    if (!background) setSaved(undefined);
    try {
      const context = { owner: scope.owner, isCurrent: current };
      const data = background && tripId ? await read(context, {
        current,
        delayed: () => {
          if (current()) setSaved(last => last?.scope === scope ? { ...last, refreshDelayed: true } : last);
        },
      }) : await read(context);
      if (!current()) return;
      if (!data) scope.editBuffer.current = null;
      setSaved({ scope, data, revision: ticket });
    } catch (failure) {
      if (!current()) return;
      const status = (failure as { status?: number } | null)?.status;
      if (status === 401 || status === 403 || status === 404) scope.editBuffer.current = null;
      setSaved({ scope, error: tr('ui.couldNotLoadTripInformation') });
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
      scope.editBuffer.current = null;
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
    editBuffer: scope.editBuffer,
    accessRevision: visible?.revision,
    refreshDelayed: visible?.refreshDelayed === true,
    data: visible?.data,
    loading: authorized && !visible,
    error: enabled && !authorized ? tr('ui.reopenTripAfterSigning') : visible?.error ?? null,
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
  const read = useCallback(async (_context: OwnedApiContext, recheck?: TripRecheck) => {
    if (!id) return null;
    const row = recheck ? await getTrip(id, recheck) : await getTrip(id);
    if (row && row.id !== id) throw new Error(tr('ui.tripResponseDidNotMatchRequest'));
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
    return () => { scope.mounted = false; scope.sequence = ++inviteReads; };
  }, [scope]);

  const reload = useCallback(async () => {
    if (!isCurrent() || !scope.owner) return;
    const ticket = scope.sequence = ++inviteReads;
    const current = () => isCurrent() && ticket === scope.sequence;
    setSaved(prev => ({scope, invites: prev?.scope === scope ? prev.invites : [], error:null, loading:true}));
    try {
      const invites = await getPendingTripInvites({owner:scope.owner, isCurrent:current});
      if (current()) for (const inbox of inviteInboxes) inbox.adopt(ticket, invites); // every open screen shows the newest list
    } catch {
      if (current()) setSaved({scope,invites:[],loading:false,error:tr('ui.couldNotLoadTripInvites')});
    }
  }, [scope,isCurrent]);

  useEffect(() => { const leave = joinInviteInboxes({ isCurrent, reload, adopt(ticket, invites) { if (!isCurrent() || ticket < scope.sequence) return; scope.sequence = ticket; setSaved({scope,invites,loading:false,error:null}); } }); void reload(); return leave; }, [reload, isCurrent, scope]);
  const visible = saved?.scope === scope && isCurrent() ? saved : null;
  return {
    invites:visible?.invites ?? [], error:visible?.error ?? null,
    loading:visible?.loading ?? isCurrent(), reload, isCurrent,
  };
}

// The tab badge, the Trips list and an open trip each hold the invitation list. All of them are current only for the
// signed-in session, so a list one of them read is right for the others. Reads are numbered in the order they began:
// an older reply never replaces a newer one.
type InviteInbox = { isCurrent(): boolean; reload(): Promise<void>; adopt(ticket: number, invites: TripInvite[]): void };
let inviteReads = 0;
const inviteInboxes = new Set<InviteInbox>();

function joinInviteInboxes(inbox: InviteInbox): () => void {
  inviteInboxes.add(inbox);
  return () => { inviteInboxes.delete(inbox); };
}

// One read after an answer given anywhere: its result reaches every open screen.
onInvitationAnswered(() => {
  for (const inbox of inviteInboxes) if (inbox.isCurrent()) return void inbox.reload();
});

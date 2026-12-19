import { useCallback, useEffect, useRef, useState } from 'react';
import { useBlockedIds } from '../../../context/BlockedIdsContext.tsx';
import type { NotificationScope } from '../../../hooks/useNotificationScope.ts';
import { tripExpiryTime, tripWindowEnded } from '../../../lib/tripCalendar.ts';
import { getTrip, type TripRow } from '../../../services/trips.ts';
import { completeTripRoster, getTripMembers, sendTripInvite, tripInviteOutcome, type FriendUser } from '../../../services/friends.ts';
import { intentKey } from './tripApi.ts';

interface Roster {
  trip: TripRow;
  members: FriendUser[];
  invited: FriendUser[];
}

/** Mounted inside a viewer + session + trip keyed surface. The roster names
 * existing relationships. Only the invite endpoint can confirm a new one. */
export function useTripGuestList(tripId: string | undefined, scope: NotificationScope) {
  const blocks = useBlockedIds();
  const [roster, setRoster] = useState<Roster | null>(null);
  const [loading, setLoading] = useState(!!tripId);
  const [failed, setFailed] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [sent, setSent] = useState<string[]>([]);
  const seq = useRef(0);
  const current = useRef<Roster | null>(null);
  const writing = useRef(false);
  const intents = useRef(new Map<string, string>());
  const [now, setNow] = useState(Date.now);
  const owner = scope.owner?.ownerId;

  const reload = useCallback(async () => {
    if (!tripId || !scope.isCurrent() || writing.current) return;
    const ticket = ++seq.current;
    current.current = null;
    setRoster(null);
    setFailed(false);
    setLoading(true);
    setSent([]);
    const active = () => scope.isCurrent() && ticket === seq.current;
    try {
      const [trip, result] = await Promise.all([getTrip(tripId), getTripMembers(tripId, {isCurrent: active})]);
      if (!active()) return;
      if (trip?.id !== tripId || !result.ok || !completeTripRoster(result.data)) {
        setFailed(true);
        return;
      }
      const {members, invited} = result.data;
      current.current = { trip, members, invited };
      setRoster(current.current);
      setUncertain(false);
    } catch {
      if (active()) setFailed(true);
    } finally {
      if (active()) setLoading(false);
    }
  }, [tripId, scope]);
  useEffect(() => { void reload(); }, [reload]);

  const trip = roster?.trip;
  useEffect(() => {
    const end = trip && tripExpiryTime(trip);
    if (!end || end <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, Math.min(2147483647, end - Date.now())));
    return () => clearTimeout(timer);
  }, [trip, now]);

  const visible = (id: string) => id !== owner && !blocks.blockedIds.has(id) && !blocks.blockerIds.has(id);
  const latestBlocks = useRef(blocks);
  latestBlocks.current = blocks;
  const members = roster?.members.filter(person => visible(person.id)) ?? [];
  const invited = roster?.invited.filter(person => visible(person.id)) ?? [];
  const occupied = new Set([...members, ...invited].map(person => person.id));
  const canInvite = !!trip && trip.ownerId === owner && !tripWindowEnded(trip)
    && !blocks.loadFailed && !blocks.isLoading;
  const canSelect = (id: string) => canInvite && visible(id) && !occupied.has(id) && !uncertain;
  function requireRecheck() {
    // Invalidate previously captured handlers before React has rendered the error.
    current.current = null;
    setUncertain(true);
  }
  async function invite(person: FriendUser, stillListed: () => boolean) {
    const id = person.id;
    // A row can leave the screen after dispatch. Its old handler may no longer
    // send, but the same trip still needs to reconcile the outstanding write.
    const sameRoster = () => scope.isCurrent() && roster === current.current && !!trip && !tripWindowEnded(trip);
    const active = () => sameRoster() && stillListed() && visible(id) && !latestBlocks.current.loadFailed && !latestBlocks.current.isLoading
      && !latestBlocks.current.blockedIds.has(id) && !latestBlocks.current.blockerIds.has(id);
    if (!tripId || !roster || !active() || !canSelect(id) || writing.current) return;
    writing.current = true;
    setSending(id);
    const key = intents.current.get(id) ?? intentKey('invite');
    intents.current.set(id, key);
    try {
      const response = await sendTripInvite(tripId, id, active, key);
      if (!sameRoster()) return;
      if (!active()) { requireRecheck(); return; }
      const outcome = response.ok ? tripInviteOutcome(response.data, tripId, id) : 'unknown';
      if (outcome === 'unknown') { requireRecheck(); return; }
      intents.current.delete(id);
      if (outcome === 'created') setSent(prev => [...prev, id]);
      current.current = outcome === 'member' ? { ...roster, members: [...roster.members, person] }
        : { ...roster, invited: [...roster.invited, person] };
      setRoster(current.current);
    } catch {
      if (sameRoster()) requireRecheck();
    } finally {
      writing.current = false;
      if (scope.isCurrent()) setSending(null);
    }
  }
  return { trip, members, invited, sent, loading, failed, reload, sending, uncertain, canInvite, canSelect, invite };
}

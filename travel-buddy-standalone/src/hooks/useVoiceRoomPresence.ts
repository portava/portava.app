import { useCallback, useRef, useState } from 'react';
import { usePrivateFocusEffect } from './usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { getCrewCall, getEventRoom, type CallSessionDto } from '../services/calls.ts';
import { telegraphRealtime, type TelegraphEvent } from '../services/telegraphRealtimeService.ts';

const POLL_MS = 30_000;

/** Share the focused, latest-only presence read and join lock. Each card
 * retains its own controls and the server decides who may enter. */
export function useVoiceRoomPresence(kind: 'trip_crew' | 'event', id: string, viewerId?: string | null) {
  const [loaded, setLoaded] = useState(false);
  const [allowed, setAllowed] = useState(true);
  const [live, setLive] = useState<{ session: CallSessionDto | null; count: number; canStart: boolean }>({
    session: null, count: 0, canStart: false,
  });
  const [justEnded, setJustEnded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const scope = useRef<{ current: () => boolean; refresh: () => Promise<void>; joining: boolean } | null>(null);

  usePrivateFocusEffect(useCallback(() => {
    const captured = captureMessagingOwnerRequest();
    if (!captured || (kind === 'event' && captured.ownerId !== viewerId) || !captured.isCurrent()) return () => {};
    const owner = captured;
    let read: AbortController | null = null;
    let hadLive = false;
    const active = { current: () => scope.current === active && owner.isCurrent(), refresh, joining: false };
    scope.current = active;
    async function refresh() {
      if (!active.current()) return;
      read?.abort();
      const request = new AbortController();
      read = request;
      const isCurrent = () => active.current() && !request.signal.aborted;
      const readRoom = kind === 'event' ? getEventRoom : getCrewCall;
      const res = await readRoom(id, { owner, signal: request.signal, isCurrent });
      if (!isCurrent()) return;
      setLoaded(true);
      if (!res.ok || !res.data) {
        hadLive = false;
        setAllowed(false);
        setLive({ session: null, count: 0, canStart: false });
        setJustEnded(false);
        setFailed(false);
        return;
      }
      const { session, participantCount, canStart } = res.data;
      setAllowed(true);
      setJustEnded(!session && hadLive);
      hadLive = !!session;
      setLive({ session, count: participantCount, canStart });
    }
    void refresh();
    const iv = setInterval(() => { void refresh(); }, POLL_MS);
    const unsub = telegraphRealtime.subscribe((evt: TelegraphEvent) => {
      if (evt.type !== 'call.group_started' && evt.type !== 'call.group_ended') return;
      const session = (evt.payload as { session?: CallSessionDto } | null)?.session;
      if (session?.contextType === kind && session.contextId === id) void refresh();
    });
    return () => {
      scope.current = null;
      read?.abort();
      clearInterval(iv);
      unsub();
      setLive({ session: null, count: 0, canStart: false });
      setLoaded(false);
      setJustEnded(false);
      setFailed(false);
      setBusy(false);
    };
  }, [kind, id, viewerId]));

  const join = async (start: () => Promise<boolean>) => {
    const active = scope.current;
    if (!active?.current() || active.joining) return;
    active.joining = true;
    setBusy(true);
    setFailed(false);
    try {
      const joined = await start();
      if (active.current()) setFailed(!joined);
    } catch {
      if (active.current()) setFailed(true);
    } finally {
      if (active.current()) {
        await active.refresh();
        active.joining = false;
        if (active.current()) setBusy(false);
      }
    }
  };

  return { visible: loaded && allowed && !!scope.current?.current(), live, justEnded, busy, failed, join };
}

/**
 * EventVoiceRoomCard — event-page entry state for the Event Voice Room
 * (spec Phase 5). Visible only to users inside the event context: the
 * presence endpoint denies everyone else and this card renders nothing.
 *
 * States: no room (hosts see "Start Voice Room", attendees see nothing) →
 * "Live Voice Room · N listening" (join) → "The voice room has ended"
 * (shown briefly after a live room closes). Joining respects multiple-call
 * prevention via CallContext.
 */
import React, { useCallback, useRef, useState } from 'react';
import { usePrivateFocusEffect } from '../../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { Radio } from 'lucide-react-native';
import { color, space, radius, type as t, shadow } from '../../theme/tokens.ts';
import { getEventRoom, type CallSessionDto } from '../../services/calls.ts';
import { useCallActions, useCallState } from '../../context/CallContext.tsx';
import { telegraphRealtime, type TelegraphEvent } from '../../services/telegraphRealtimeService.ts';

const POLL_MS = 30_000;

export function EventVoiceRoomCard({ eventId, viewerId }: { eventId: string; viewerId: string | null | undefined }) {
  const actions = useCallActions();
  const callState = useCallState();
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
    if (!captured || captured.ownerId !== viewerId || !captured.isCurrent()) return () => {};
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
      const res = await getEventRoom(eventId, { owner, signal: request.signal, isCurrent });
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
      if (session?.contextType === 'event' && session.contextId === eventId) void refresh();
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
  }, [eventId, viewerId]));

  if (!allowed || !loaded) return null;

  const isLive = !!live.session;
  const inThisRoom =
    callState.session?.callType === 'group_voice' &&
    callState.session.contextType === 'event' &&
    callState.session.contextId === eventId;

  if (!isLive && !live.canStart && !justEnded) return null; // "no room" state for attendees

  if (!isLive && justEnded) {
    return (
      <View style={s.card}>
        <Text style={s.ended}>The voice room has ended.</Text>
      </View>
    );
  }

  const count = live.count;
  const label = inThisRoom
    ? "You're in this Voice Room"
    : isLive
      ? `Live Voice Room · ${count} listening`
      : 'Start Voice Room';

  const onPress = async () => {
    const active = scope.current;
    if (!active?.current() || active.joining) return;
    if (inThisRoom) { actions.setMinimized(false); return; }
    if (callState.session) return; // already in another call
    active.joining = true;
    setBusy(true);
    setFailed(false);
    try {
      const joined = live.session ? await actions.joinEventRoom({ callId: live.session.id })
        : await actions.startEventRoom({ eventId });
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

  return (
    <View style={s.card}>
      <Pressable
        style={[s.btn, isLive && !inThisRoom && s.btnLive]}
        onPress={() => { void onPress(); }}
        disabled={busy || (!!callState.session && !inThisRoom)}
        accessibilityState={{ busy, disabled: busy || (!!callState.session && !inThisRoom) }}
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        {busy ? (
          <ActivityIndicator size="small" color="#fff" />
        ) : (
          <Radio size={17} color="#fff" />
        )}
        <Text style={s.btnText}>{label}</Text>
      </Pressable>
      {failed && !inThisRoom ? <Text accessibilityRole="alert" style={s.hint}>Could not connect. Please try again.</Text> : null}
      {isLive && !inThisRoom ? (
        <Text style={s.hint}>Join to listen — raise your hand to speak.</Text>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: {
    backgroundColor: color.paperRaised, borderRadius: radius.lg,
    padding: space.md, marginBottom: space.md, ...shadow.card,
  },
  btn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 8, backgroundColor: color.deep, borderRadius: radius.md,
    paddingVertical: 12,
  },
  btnLive: { backgroundColor: color.success },
  btnText: { ...t.bodyStrong, color: '#fff' },
  hint: { ...t.small, color: color.mute, textAlign: 'center', marginTop: space.xs },
  ended: { ...t.small, color: color.mute, textAlign: 'center' },
});

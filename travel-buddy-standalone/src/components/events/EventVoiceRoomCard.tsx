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
import React from 'react';
import { useVoiceRoomPresence } from '../../hooks/useVoiceRoomPresence.ts';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { Radio } from 'lucide-react-native';
import { color, space, radius, type as t, shadow } from '../../theme/tokens.ts';
import { useCallActions, useCallState } from '../../context/CallContext.tsx'; import { tr } from '../../i18n/index.ts';


export function EventVoiceRoomCard({ eventId, viewerId }: { eventId: string; viewerId: string | null | undefined }) {
  const actions = useCallActions();
  const callState = useCallState();
  const { visible, live, justEnded, busy, failed, join } = useVoiceRoomPresence('event', eventId, viewerId);
  if (!visible) return null;

  const isLive = !!live.session;
  const inThisRoom =
    callState.session?.callType === 'group_voice' &&
    callState.session.contextType === 'event' &&
    callState.session.contextId === eventId;

  if (!isLive && !live.canStart && !justEnded) return null; // "no room" state for attendees

  if (!isLive && justEnded) {
    return (
      <View style={s.card}>
        <Text style={s.ended}>{tr('events.theVoiceRoomHasEnded')}</Text>
      </View>
    );
  }

  const count = live.count;
  const label = inThisRoom
    ? tr('events.youreVoiceRoom')
    : isLive
      ? tr('events.liveVoiceRoomListening', { count })
      : tr('events.startVoiceRoom');

  const onPress = () => {
    if (inThisRoom) { actions.setMinimized(false); return; }
    if (callState.session) return;
    return join(() => live.session ? actions.joinEventRoom({ callId: live.session.id })
      : actions.startEventRoom({ eventId }));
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
      {failed && !inThisRoom ? <Text accessibilityRole="alert" style={s.hint}>{tr('events.couldNotConnectPleaseTryAgain')}</Text> : null}
      {isLive && !inThisRoom ? (
        <Text style={s.hint}>{tr('events.joinListenRaiseHandSpeak')}</Text>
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
  btnText: { ...t.bodyStrong, color: '#fff', flexShrink: 1 },
  hint: { ...t.small, color: color.mute, textAlign: 'center', marginTop: space.xs },
  ended: { ...t.small, color: color.mute, textAlign: 'center' },
});

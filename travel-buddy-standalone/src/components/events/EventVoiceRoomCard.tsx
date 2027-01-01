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
import { ChevronRight, Radio } from 'lucide-react-native';
import { brand, corner } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { useCallActions, useCallState } from '../../context/CallContext.tsx';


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
      <View style={[s.card, s.cardStill]}>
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

  const onPress = () => {
    if (inThisRoom) { actions.setMinimized(false); return; }
    if (callState.session) return;
    return join(() => live.session ? actions.joinEventRoom({ callId: live.session.id })
      : actions.startEventRoom({ eventId }));
  };

  /** Somebody speaks: ink. An empty room that the host may open: pale. */
  const on = isLive || inThisRoom, ink = on ? brand.paper : brand.ink;
  return (
    <View style={[s.card, !on && s.cardStill]}>
      <Pressable
        style={({ pressed }) => [s.btn, pressed && s.pressed]}
        onPress={() => { void onPress(); }}
        disabled={busy || (!!callState.session && !inThisRoom)}
        accessibilityState={{ busy, disabled: busy || (!!callState.session && !inThisRoom) }}
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        <View style={s.mark}>
          {busy ? (
            <ActivityIndicator size="small" color={brand.ink} />
          ) : (
            <Radio size={24} color={brand.ink} strokeWidth={2.3} />
          )}
        </View>
        <Text style={[s.btnText, { color: ink }]}>{label}</Text>
        <ChevronRight size={22} color={ink} strokeWidth={2.3} />
      </Pressable>
      {failed && !inThisRoom ? <Text accessibilityRole="alert" style={[s.hint, { color: ink }]}>Could not connect. Please try again.</Text> : null}
      {isLive && !inThisRoom ? (
        <Text style={s.hint}>Join to listen. Raise your hand to speak.</Text>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderRadius: corner.ticket, padding: 16, marginHorizontal: 16, marginTop: 16, gap: 10, backgroundColor: brand.ink },
  cardStill: { backgroundColor: brand.soft },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 48 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  mark: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },
  btnText: { flex: 1, fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.4 },
  hint: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.onInk, paddingLeft: 62 },
  ended: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, paddingHorizontal: 6, paddingVertical: 4 },
});

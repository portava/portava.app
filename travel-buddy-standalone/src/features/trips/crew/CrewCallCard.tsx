/**
 * CrewCallCard — Start/Join affordance for the trip crew's voice room
 * (spec Phase 4). Shows "Start Crew Call" when no room is live and
 * "Join Crew Call · N people" while one is. Presence comes from the
 * member-only group endpoint, refreshed by realtime group events plus a
 * gentle poll. Renders nothing for non-members (server denies the fetch).
 */
import React from 'react';
import { usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { useVoiceRoomPresence } from '../../../hooks/useVoiceRoomPresence.ts';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { Phone } from 'lucide-react-native';
import { brand } from '../../../theme/brand.ts';
import { tripCard } from '../shared/tripLook.tsx';
import { useCallActions, useCallState } from '../../../context/CallContext.tsx';


export function CrewCallCard({ tripId }: { tripId: string }) {
  const key = usePrivateSurfaceKey();
  return <CrewPresence key={JSON.stringify([key, tripId])} tripId={tripId} />;
}

function CrewPresence({ tripId }: { tripId: string }) {
  const actions = useCallActions();
  const callState = useCallState();
  const { visible, live, busy, failed, join } = useVoiceRoomPresence('trip_crew', tripId);
  if (!visible) return null;

  const inThisCall =
    callState.session?.callType === 'group_voice' &&
    callState.session.contextType === 'trip_crew' &&
    callState.session.contextId === tripId;

  const isLive = !!live.session;
  const label = inThisCall
    ? "You're in this Crew Call"
    : isLive
      ? `Join Crew Call · ${live.count} ${live.count === 1 ? 'person' : 'people'}`
      : 'Start Crew Call';

  const disabled = busy || (!!callState.session && !inThisCall);
  const onPress = () => {
    if (inThisCall) { actions.setMinimized(false); return; }
    if (disabled) return;
    return join(() => actions.startCrewCall({ tripId }));
  };

  return (
    <View style={s.card}>
      <Pressable
        style={({ pressed }) => [s.btn, isLive && !inThisCall && s.btnLive, disabled && !busy && { opacity: 0.5 }, pressed && s.pressed]}
        onPress={() => { void onPress(); }}
        disabled={disabled}
        accessibilityState={{ busy, disabled }}
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        {busy ? (
          <ActivityIndicator size="small" color={isLive && !inThisCall ? brand.ink : brand.paper} />
        ) : (
          <Phone size={22} strokeWidth={2.2} color={isLive && !inThisCall ? brand.ink : brand.paper} />
        )}
        <Text style={[s.btnText, isLive && !inThisCall && s.btnLiveText]}>{label}</Text>
      </Pressable>
      {failed && <Text accessibilityRole="alert" style={s.hint}>Could not join. Try again.</Text>}
      {isLive && !inThisCall ? (
        <Text style={s.hint}>A voice room is live for your crew.</Text>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { marginTop: 4 },
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, minHeight: 58, borderRadius: 29, paddingHorizontal: 22, paddingVertical: 14, backgroundColor: brand.ink },
  btnLive: { backgroundColor: brand.orange },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  btnText: { ...tripCard.title, color: brand.paper, flexShrink: 1, textAlign: 'center' },
  btnLiveText: { color: brand.ink },
  hint: { ...tripCard.body, marginTop: 10 },
});

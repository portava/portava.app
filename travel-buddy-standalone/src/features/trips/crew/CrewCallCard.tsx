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
import { color, space, radius, type as t, shadow } from '../../../theme/tokens.ts';
import { useCallActions, useCallState } from '../../../context/CallContext.tsx'; import { tr } from '../../../i18n/index.ts';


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
    ? tr('tripLive.youreCrewCall')
    : isLive
      ? tr('tripLive.joinCrewCallPeople', { count: live.count })
      : tr('tripLive.startCrewCall');

  const disabled = busy || (!!callState.session && !inThisCall);
  const onPress = () => {
    if (inThisCall) { actions.setMinimized(false); return; }
    if (disabled) return;
    return join(() => actions.startCrewCall({ tripId }));
  };

  return (
    <View style={s.card}>
      <Pressable
        style={[s.btn, isLive && !inThisCall && s.btnLive]}
        onPress={() => { void onPress(); }}
        disabled={disabled}
        accessibilityState={{ busy, disabled }}
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        {busy ? (
          <ActivityIndicator size="small" color="#fff" />
        ) : (
          <Phone size={17} color="#fff" />
        )}
        <Text style={s.btnText}>{label}</Text>
      </Pressable>
      {failed && <Text accessibilityRole="alert" style={s.hint}>{tr('tripLive.couldNotJoinTryAgain')}</Text>}
      {isLive && !inThisCall ? (
        <Text style={s.hint}>{tr('tripLive.aVoiceRoomLiveCrew')}</Text>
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
});

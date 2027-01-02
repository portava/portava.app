import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { useMediaSurfaceActivity } from '../../hooks/useMediaSurfaceActivity.ts';
import { BeatLine } from './BeatLine.tsx';
import { BeatRail } from './BeatRail.tsx';
import type { BeatTicketProps } from './BeatTicket.tsx';
import type { Activity } from './cityBeat.ts';
import { GAP, RAIL_EDGE, TICKET, useBeatMotion } from './useBeatMotion.ts';
import { useStillRail } from './useStillRail.ts';

/** What the top says and offers while there is nothing to put on the line. */
export interface Calm {
  title: string;
  text?: string;
  /** Places for the tickets that are on their way. */
  waiting?: boolean;
  action?: { label: string; onPress: () => void };
}

interface HeartbeatProps extends Pick<BeatTicketProps, 'now' | 'liveSession' | 'citySession' | 'onActionDone'> {
  /** What is on around the viewer's time, in the order of the rail. */
  activities: readonly Activity[];
  zone: string | null;
  width: number;
  /** The top is still on the screen. */
  inSight: boolean;
  calm: Calm | null;
}

/** The living part of the top: the heartbeat of the city, and the tickets of what is on around this hour. */
export function Heartbeat({ activities, zone, width, inSight, calm, now, ...rail }: HeartbeatProps) {
  const still = useStillRail();
  const { active } = useMediaSurfaceActivity(() => {});
  const motion = useBeatMotion(activities.length, width, active && inSight && !still);
  return (
    <View>
      <BeatLine activities={activities} now={now} zone={zone} width={width} motion={motion} still={still} />
      {activities.length > 0 ? (
        <BeatRail activities={activities} now={now} motion={motion} still={still} {...rail} />
      ) : calm ? (
        <View style={s.calm}>
          <Text accessibilityRole="header" style={s.title}>{calm.title}</Text>
          {calm.text ? <Text style={s.text}>{calm.text}</Text> : null}
          {calm.waiting ? (
            <View style={s.waiting} aria-hidden importantForAccessibility="no-hide-descendants">
              <View style={s.ghost} /><View style={s.ghost} /><View style={s.ghost} />
            </View>
          ) : null}
          {calm.action ? (
            <Pressable accessibilityRole="button" onPress={calm.action.onPress} style={({ pressed }) => [s.button, pressed && s.pressed]}>
              <Text style={s.buttonText}>{calm.action.label}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  calm: { paddingHorizontal: 24, paddingTop: 4, gap: 6 },
  title: { ...voice.card, color: brand.paper },
  text: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.paper },
  waiting: { flexDirection: 'row', gap: GAP, marginTop: 10, marginLeft: RAIL_EDGE - 24, marginRight: -24, overflow: 'hidden' },
  ghost: { width: TICKET, height: 236, flexShrink: 0, borderRadius: corner.ticket, backgroundColor: 'rgba(255,255,255,0.13)' },
  button: { minHeight: 54, justifyContent: 'center', alignItems: 'center', borderRadius: 27, paddingHorizontal: 24, paddingVertical: 14, marginTop: 10, backgroundColor: brand.orange },
  buttonText: { ...voice.button, color: brand.ink, textAlign: 'center' },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.9 },
});

import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ArrowUpRight, PlaneTakeoff, Ticket } from 'lucide-react-native';
import { brand, corner, TILT_DEG, voice } from '../../theme/brand.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { useWordGrowth } from '../../theme/textRoom.ts';

interface PlanTilesProps {
  onTrips: () => void;
  onEvents: () => void;
  onPeople: () => void;
  onLayover: () => void;
}

/** The four ways to plan. Four sizes and four grounds, so each is found by its place and not only by its word. */
export function PlanTiles({ onTrips, onEvents, onPeople, onLayover }: PlanTilesProps) {
  // One size for all four, so far as the longest word fits the narrower tile.
  const most = useWordGrowth()('My trips Events People Layover', voice.card.fontSize, 110, 0.47);
  const press = ({ pressed }: { pressed: boolean }) => pressed && s.pressed;
  return (
    <View style={s.group}>
      <View style={s.row}>
        <Pressable accessibilityRole="button" onPress={onTrips} style={state => [s.tile, s.trips, press(state)]}>
          <CityPhoto scene="wing" width={560} height={720} style={StyleSheet.absoluteFill} />
          <Text maxFontSizeMultiplier={most} style={[s.big, s.light]}>My trips</Text>
        </Pressable>
        <View style={s.column}>
          <Pressable accessibilityRole="button" onPress={onEvents} style={state => [s.tile, s.half, s.events, press(state)]}>
            <View style={s.eventsTicket} pointerEvents="none"><Ticket size={92} strokeWidth={1.5} color={brand.ink} /></View>
            <Text maxFontSizeMultiplier={most} style={s.big}>Events</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={onPeople} style={state => [s.tile, s.half, press(state)]}>
            <CityPhoto scene="friends" width={560} height={400} style={StyleSheet.absoluteFill} />
            <Text maxFontSizeMultiplier={most} style={[s.big, s.light]}>People</Text>
          </Pressable>
        </View>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Layover" accessibilityHint="Plan a few hours in the city between two flights"
        onPress={onLayover} style={state => [s.tile, s.layover, press(state)]}>
        <PlaneTakeoff size={27} strokeWidth={2.1} color={brand.strong} />
        <View style={s.layoverWords}>
          <Text maxFontSizeMultiplier={most} style={s.big}>Layover</Text>
          <Text style={s.quiet}>Make a few spare hours count.</Text>
        </View>
        <ArrowUpRight size={22} strokeWidth={2.1} color={brand.ink} />
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  group: { gap: 10, marginHorizontal: 16, marginTop: 34 },
  row: { flexDirection: 'row', gap: 10 },
  column: { flex: 1, gap: 10 },
  tile: { borderRadius: corner.tile, overflow: 'hidden', justifyContent: 'flex-end', padding: 16, backgroundColor: brand.ink },
  trips: { flex: 1.12, minHeight: 214 },
  half: { flex: 1, minHeight: 102 },
  events: { backgroundColor: brand.orange },
  eventsTicket: { position: 'absolute', right: -16, top: -14, transform: [{ rotate: TILT_DEG }], opacity: 0.9 },
  layover: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', gap: 14, minHeight: 78, paddingVertical: 14, paddingHorizontal: 18, backgroundColor: brand.tint },
  layoverWords: { flex: 1, minWidth: 0 },
  big: { ...voice.card, color: brand.ink },
  light: { color: brand.paper },
  quiet: { fontSize: 14, lineHeight: 19, letterSpacing: -0.2, color: brand.secondary },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
});

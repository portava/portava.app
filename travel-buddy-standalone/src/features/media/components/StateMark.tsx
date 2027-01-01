/**
 * The state of a place in words, with the way it is going: "Building" and an arrow that rises. Its colour is the one of
 * the state (state/stateColors.ts). It is drawn only for a state the server really sent: with no live claim there is no
 * mark, and never a made-up one (§46 "no fake-live treatment").
 *
 * Over a picture it needs the darker shade (PHOTO_STATES): 0.88 is the least at which every state colour clears 4.5:1.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { TrendingDown, TrendingUp } from 'lucide-react-native';
import { dot } from '../../../theme/tokens.ts';
import type { CityZoneState } from '../types/mediaContext.ts';
import type { ActivityTrend } from '../types/perspective.ts';
import { ZONE_COLOR } from '../state/stateColors.ts';
import { zoneGlyph, zoneStateLabel } from '../state/cityPulse.ts';

export function StateMark({ state, trend }: { state: CityZoneState; trend?: ActivityTrend | null }) {
  const accent = ZONE_COLOR[state], glyph = zoneGlyph(state, trend ?? 'steady');
  return (
    <View style={styles.row}>
      {glyph === 'arrow-up' ? <TrendingUp size={17} color={accent} strokeWidth={2.6} />
        : glyph === 'arrow-down' ? <TrendingDown size={17} color={accent} strokeWidth={2.6} />
          : <View style={[styles.holdDot, { backgroundColor: accent }]} />}
      <Text style={[styles.stateText, { color: accent }]}>{zoneStateLabel(state)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stateText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3 },
  holdDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2 },
});

/**
 * CityVisualPulse — the city visual-state list (spec §4.1/§20).
 *
 *   24   Lantern Row      Peak ●
 *   11   Copper Lane      Building ↑
 *    5   The Quiet Garden
 *
 * One place a line: how many perspectives there are of it, as large as a clock, its name, and the state it is in. The
 * bar at the edge fills with the state. A SUBTLE current-state pulse — never a fake-live animation or a vanity counter
 * (§46 / §46.2).
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { color, typography } from '../../../theme/tokens.ts';
import { displayText } from '../../../theme/brand.ts';
import type { CityVisualZone } from '../types/mediaContext.ts';
import { ZONE_COLOR } from '../state/stateColors.ts';
import { zoneStateLabel, zoneIntensity } from '../state/cityPulse.ts'; import { spokenValue } from '../../../lib/spokenValue.ts';
import { StateMark } from './StateMark.tsx';
import { EDGE, PartHead, kit } from './worldKit.tsx';

export interface CityVisualPulseProps {
  zones: CityVisualZone[];
  onSelectZone?: (zone: CityVisualZone) => void;
}

const NEUTRAL_ACCENT = 'rgba(250,249,246,0.45)';

const views = (n: number) => `${n} ${n === 1 ? 'perspective' : 'perspectives'}`;

export function CityVisualPulse({ zones, onSelectZone }: CityVisualPulseProps) {
  return (
    <View>
      <PartHead title="Place by place" line="How many perspectives each place has, and what is going on there." />
      <View style={kit.column}>
        {zones.map((z) => {
          // A qualitative state is present ONLY when a gated live claim resolved it.
          // With no live claim we show a neutral row (name + coverage) and NEVER a
          // fabricated "Building/Peak" pulse (§46 "no fake-live treatment").
          const state = z.state ?? null;
          const accent = state ? ZONE_COLOR[state] : NEUTRAL_ACCENT;
          const intensity = state ? zoneIntensity(state) : 0.28;
          const count = z.perspectiveCount != null && z.perspectiveCount > 0 ? z.perspectiveCount : null;
          return (
            <View key={z.id}>
              <Pressable disabled={!onSelectZone}
                style={({ pressed }) => [styles.row, pressed && kit.pressed]}
                onPress={onSelectZone ? () => onSelectZone(z) : undefined}
                accessibilityRole={onSelectZone ? 'button' : undefined}
                accessibilityLabel={state ? `${z.name}, ${zoneStateLabel(state)}` : z.name} accessibilityValue={spokenValue(count != null && views(count))}
              >
                {/* sized by the qualitative state, not by views */}
                <View style={styles.barTrack}>
                  <View style={[styles.barFill, { height: `${Math.round(intensity * 100)}%`, backgroundColor: accent }]} />
                </View>
                {count != null ? <Text style={styles.count}>{count}</Text> : null}
                <View style={styles.words}>
                  <Text style={styles.zoneName} numberOfLines={2}>{z.name}</Text>
                  {state ? <StateMark state={state} trend={z.trend} />
                    : count != null ? <Text style={styles.coverageLabel}>{count === 1 ? 'perspective' : 'perspectives'}</Text> : null}
                </View>
              </Pressable>
              {/* §18: the zone's "Mixed reports" line, exactly when the server's zone
                  consensus says its reports disagree (census-media §26, MD152). */}
              {z.uncertaintyLabel ? (
                <Text style={styles.uncertainty} accessibilityRole="alert" testID={`zone-uncertainty-${z.id}`}>
                  {z.uncertaintyLabel}
                </Text>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 74, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: EDGE, paddingVertical: 9 },
  barTrack: { width: 5, height: 50, borderRadius: 3, justifyContent: 'flex-end', backgroundColor: 'rgba(250,249,246,0.10)', overflow: 'hidden' },
  barFill: { width: 5, borderRadius: 3 },
  count: { ...displayText(42), minWidth: 56, color: color.onInk, fontVariant: ['tabular-nums'] },
  words: { flex: 1, gap: 2 },
  zoneName: { color: color.onInk, fontSize: 20, lineHeight: 24, fontWeight: '800', letterSpacing: -0.5 },
  coverageLabel: { color: color.faint, fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2 },
  uncertainty: { ...typography.label, fontSize: 14, lineHeight: 19, color: color.warn, marginLeft: EDGE + 21, marginRight: EDGE, marginBottom: 8 },
});

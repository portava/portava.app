/**
 * GemStateBadge — the §16 / §46.1 Hidden Gem Intelligence visual language.
 *
 * Says the ten-state gem status as calm small print (a mark + a human label)
 * plus an optional calm confidence indicator and, for detail views, the
 * protective one-line note.
 *
 * §16.2 / §46.1 hard rules honoured here:
 *   • No popularity-first / viral / trending / hot / vanity-counter language —
 *     every string comes from gemStateDisplay.ts, which is hype-free by test.
 *   • overcrowding_risk (and the other fragile / discovery-pressure states) get
 *     a protective treatment (their own mark and the note), never an enticement.
 *     No state has a colour of its own: a coloured pill would shout.
 *
 * Degrade: when `state` is absent / unrecognised AND there is no usable
 * confidence, the component renders `null` — the card looks exactly as it did
 * before Phase 8 (older payloads never break).
 *
 * It lies on a photograph or on ink by default (list card, media overlay); `ground="paper"` is for a white page.
 */
import React from 'react';
import { View, Text, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { CircleCheck, Clock, Diamond, Earth, Eye, Info, Leaf, Route, Sun, Users, type LucideIcon } from 'lucide-react-native';
import {
  gemStateTreatment,
  gemConfidenceIndicator,
  type GemState,
  type GemConfidence,
} from '../../lib/gems/gemStateDisplay.ts';
import { brand } from '../../theme/brand.ts';

const MARKS: Record<GemState, LucideIcon> = {
  recently_confirmed: CircleCheck, still_hidden: Diamond, quiet_now: Leaf, getting_discovered: Eye, seasonal: Sun,
  hard_to_find: Route, access_changed: Info, temporarily_unavailable: Clock, overcrowding_risk: Users, no_longer_hidden: Earth,
};

export interface GemStateBadgeProps {
  state: GemState | string | null | undefined;
  confidence?: GemConfidence | null;
  /** Show the calm confidence indicator next to the state. */
  showConfidence?: boolean;
  /** Show the protective one-line note beneath (detail view). */
  showNote?: boolean;
  /** 'compact' for list cards, 'full' for the detail page. */
  size?: 'compact' | 'full';
  ground?: 'dark' | 'paper';
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function GemStateBadge({
  state,
  confidence,
  showConfidence = false,
  showNote = false,
  size = 'compact',
  ground = 'dark',
  style,
  testID,
}: GemStateBadgeProps) {
  const treatment = gemStateTreatment(state);
  const confInd = showConfidence ? gemConfidenceIndicator(confidence) : null;

  // Degrade: nothing meaningful to show → render as today (nothing).
  if (!treatment && !confInd) return null;

  const full = size === 'full', strong = ground === 'paper' ? brand.ink : brand.paper, quiet = ground === 'paper' ? brand.secondary : brand.paper;
  const Mark = treatment ? MARKS[treatment.state] : null, text = full ? styles.full : styles.compact;

  return (
    <View style={[styles.wrap, style]} testID={testID}>
      <View style={[styles.row, full && Mark && styles.rowFull]}>
        {treatment && Mark ? (
          <View style={styles.state} accessible accessibilityLabel={`Gem status: ${treatment.label}`}>
            <View style={full && styles.hung}><Mark size={full ? 22 : 15} color={strong} strokeWidth={2.3} /></View>
            <Text style={[text, styles.strong, { color: strong }]}>{treatment.label}</Text>
          </View>
        ) : null}

        {confInd ? (
          <Text style={[text, { color: quiet }]} accessibilityLabel={`Confidence: ${confInd.label}`}>{confInd.label}</Text>
        ) : null}
      </View>

      {showNote && treatment?.note ? <Text style={[styles.note, { color: quiet }, full && styles.noteFull]}>{treatment.note}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 10 },
  state: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  /** The mark hangs before the words, so that what wraps stands under the words. */
  rowFull: { paddingLeft: 29 },
  hung: { position: 'absolute', left: -29 },
  compact: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15 },
  full: { fontSize: 17, lineHeight: 23, letterSpacing: -0.35 },
  strong: { fontWeight: '700' },
  note: { fontSize: 14, lineHeight: 19 },
  noteFull: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, marginLeft: 29 },
});

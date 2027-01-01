/**
 * RsvpBar — a slim, colour-segmented progress bar summarising a meetup's RSVP
 * split: Going (orange), Maybe (ink, or a grey that also shows on a dark
 * chat), Invited/Pending (pale grey).
 *
 * The bar is capped at `total` (the invitee count); when no one has responded
 * yet it renders as a fully grey track. A compact legend with colour dots shows
 * the exact counts below the bar. Static render only (no animated fill).
 */
import React from 'react';
import { View, Text, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { brand } from '../theme/brand.ts';
import { dot } from '../theme/tokens.ts';

const GOING_COLOR   = brand.orange;
const MAYBE_COLOR   = '#8F8F98';
const PENDING_COLOR = '#D5D5DB';     // grey track / invited

export interface RsvpBarProps {
  going: number;
  maybe: number;
  pending: number;
  /** Total invitee count; the bar is capped at this. Defaults to the sum. */
  total?: number;
  /** On paper: ink words, and ink for Maybe. */
  onPaper?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function RsvpBar({ going, maybe, pending, total, onPaper, style }: RsvpBarProps) {
  const maybeColor = onPaper ? brand.ink : MAYBE_COLOR;
  const words = onPaper ? brand.ink : brand.secondary;
  const g = Math.max(0, going);
  const m = Math.max(0, maybe);
  const p = Math.max(0, pending);
  const sum = g + m + p;

  // Bar length is capped at the invitee `total` when provided (in either
  // direction); otherwise it falls back to the sum of the counts. Segment
  // weights are clamped so the responded portions never overflow the cap.
  const cap = typeof total === 'number' && total > 0 ? total : sum;
  const goingBar = Math.min(g, cap);
  const maybeBar = Math.min(m, Math.max(0, cap - goingBar));
  const greyBar = Math.max(0, cap - goingBar - maybeBar);

  return (
    <View style={style}>
      <View style={styles.track}>
        {goingBar > 0 ? <View style={{ flex: goingBar, backgroundColor: GOING_COLOR }} /> : null}
        {maybeBar > 0 ? <View style={{ flex: maybeBar, backgroundColor: maybeColor }} /> : null}
        {greyBar > 0 ? <View style={{ flex: greyBar, backgroundColor: PENDING_COLOR }} /> : null}
      </View>

      <View style={styles.legend}>
        <LegendItem dotColor={GOING_COLOR} count={g} label="Going" words={words} />
        <LegendItem dotColor={maybeColor} count={m} label="Maybe" words={words} />
        <LegendItem dotColor={PENDING_COLOR} count={p} label="Invited" words={words} />
      </View>
    </View>
  );
}

function LegendItem({ dotColor, count, label, words }: { dotColor: string; count: number; label: string; words: string }) {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.dot, { backgroundColor: dotColor }]} />
      <Text style={[styles.legendText, { color: words }]}>
        {count} {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: 'row', height: 8, borderRadius: 4, overflow: 'hidden', gap: 2, backgroundColor: 'transparent' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 2, marginTop: 7 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  dot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2 },
  legendText: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, fontVariant: ['tabular-nums'] },
});

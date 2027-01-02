/**
 * FreshnessBadge — freshness/last-updated label (spec §10/§17/§39/§46).
 *
 * A dot in the colour of the class and the "last updated" time beside it. It is a
 * FRESHNESS label, never a fabricated "busy now" / "live" treatment (§46.2). A
 * `live` class means "just captured" and is styled calm-confident, not urgent.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { color, radius, dot } from '../../../theme/tokens.ts';
import type { FreshnessClass } from '../types/media.ts';
import { FRESHNESS_COLOR } from '../state/stateColors.ts';
import { freshnessClassLabel, relativeAgeLabel } from '../state/freshness.ts';

export interface FreshnessBadgeProps {
  freshness: FreshnessClass;
  /** Minutes since capture/update; when present, shown as "· 4m ago". */
  ageMinutes?: number | null;
  /** Explicit label overrides the derived one (server-supplied copy). */
  label?: string | null;
  /** Over a picture, or on another colour than the ink of the page, it brings a ground of its own. */
  onPhoto?: boolean;
}

export function FreshnessBadge({ freshness, ageMinutes, label, onPhoto = false }: FreshnessBadgeProps) {
  const dotColor = FRESHNESS_COLOR[freshness];
  const rel = relativeAgeLabel(ageMinutes);
  const text = label?.trim() || (rel ? rel : freshnessClassLabel(freshness));
  return (
    <View style={[styles.wrap, onPhoto && styles.pill]} accessibilityLabel={`Updated ${text}`}>
      <View style={[styles.dot, { backgroundColor: dotColor }]} />
      <Text style={styles.text} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pill: { minHeight: 28, paddingHorizontal: 11, borderRadius: radius.pill, backgroundColor: 'rgba(20,20,22,0.88)' },
  dot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2 },
  text: { color: color.onInk, fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2 },
});

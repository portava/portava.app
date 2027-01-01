/**
 * FeedModeSwitcher — the persistent For You / Following control (Wall spec §5/§35).
 *
 * Simple, always-present, near the feed start. For You is the ranked/exploratory
 * default; Following is the strict-chronology trust anchor. The control never
 * disappears, so the user can always choose predictable chronology (spec §40
 * non-negotiable #3). Focus order is logical for screen readers (spec §36).
 */

import React from 'react';
import { View, Text, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import { color, space, radius } from '../../../theme/tokens.ts';
import { lineGrowth } from '../../../theme/textRoom.ts';
import { webState } from '../../../lib/spokenOnWeb.ts';
import type { WallMode } from '../types/wallProjection.ts';

const MODES: { key: WallMode; label: string }[] = [
  { key: 'for_you', label: 'For You' },
  { key: 'following', label: 'Following' },
];

export function FeedModeSwitcher({
  mode,
  onChange,
}: {
  mode: WallMode;
  onChange: (mode: WallMode) => void;
}) {
  // Both names stand in one row: with very large text they grow as far as the phone is wide.
  const growth = lineGrowth('For YouFollowing', 25, useWindowDimensions().width - 2 * space.lg - space.xl);
  return (
    <View style={s.container} accessibilityRole="tablist">
      {MODES.map(({ key, label }) => {
        const active = key === mode;
        return (
          <Pressable
            key={key}
            testID={`wall-mode-${key}`}
            style={({ pressed }) => [s.tab, pressed && s.pressed]}
            onPress={() => onChange(key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }} {...webState({ selected: active }, 'tab')}
            accessibilityLabel={label}
          >
            <Text style={[s.label, active && s.labelActive]} maxFontSizeMultiplier={growth}>{label}</Text>
            {active ? <View style={s.underline} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  // The two names of the feed are its heading: as large as one, and the open one underlined.
  container: {
    flexDirection: 'row',
    gap: space.xl,
    paddingHorizontal: space.lg,
    backgroundColor: color.paper,
  },
  tab: { minHeight: 56, justifyContent: 'center', paddingVertical: space.sm },
  pressed: { opacity: 0.7 },
  // §36 contrast: the INACTIVE tab is still a control the user must be able to
  // read before choosing it. `faint` is 2.73:1 on paper; `mute` is 5.27:1.
  label: { fontSize: 25, lineHeight: 30, letterSpacing: -0.9, color: color.mute, fontWeight: '800' },
  labelActive: { color: color.ink },
  underline: {
    position: 'absolute',
    bottom: space.xs,
    left: 0,
    height: 5,
    width: 30,
    borderRadius: radius.pill,
    backgroundColor: color.signal,
  },
});

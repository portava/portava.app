/**
 * AvailabilityChip — compact availability indicator for the Passport header.
 *
 * Renders an ink pill with a green dot when the user is open to meet. The dot
 * is the state; the pill is the same for every state. Returns null (nothing
 * rendered) when chipState is null.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import type { AvailabilityChipState } from '../../lib/availabilityChip.ts';
import { brand } from '../../theme/brand.ts';
import { dot } from '../../theme/tokens.ts';

interface AvailabilityChipProps {
  chipState: AvailabilityChipState | null | undefined;
  onPress?: () => void;
  testID?: string;
}

const GREEN_DOT = '#22C55E';

export function AvailabilityChip({ chipState, onPress, testID }: AvailabilityChipProps) {
  if (!chipState) return null;

  return (
    <Pressable
      style={s.chip}
      onPress={onPress}
      disabled={!onPress}
      hitSlop={6}
      accessibilityLabel={
        chipState.secondary
          ? `${chipState.primary} · ${chipState.secondary}`
          : chipState.primary
      }
      accessibilityRole="button"
      testID={testID ?? 'availability-chip'}
    >
      {/* Green accent dot */}
      <View style={s.dot} />

      {/* Text content */}
      <View style={s.textWrap}>
        <Text style={s.primary} numberOfLines={2}>
          {chipState.primary}
          {chipState.secondary ? (
            <Text style={s.secondary}>{` · ${chipState.secondary}`}</Text>
          ) : null}
        </Text>
      </View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    maxWidth: '100%',
    gap: 8,
    minHeight: 34,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: brand.ink,
  },
  dot: {
    width: dot.s8,
    height: dot.s8,
    borderRadius: dot.s8 / 2,
    backgroundColor: GREEN_DOT,
  },
  textWrap: {
    flexShrink: 1,
  },
  primary: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '700',
    color: brand.paper,
    letterSpacing: -0.2,
  },
  secondary: {
    fontWeight: '500',
    color: brand.onInk,
  },
});

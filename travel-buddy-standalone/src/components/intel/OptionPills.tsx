/**
 * OptionPills — the one-tap option row a Quick Signal prompt is built from.
 *
 * The composer's whole job is a single tap: the traveler reads the prompt, taps
 * one option, and the structured observation is sent. No free-text field ever.
 * A light haptic fires on tap; the tapped pill shows a spinner while its write
 * is in flight, and the others disable so a double-tap can't fork two writes.
 */
import React from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import * as Haptics from 'expo-haptics';
import { space, radius } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

export interface OptionPillsProps {
  options: readonly string[];
  onSelect: (option: string) => void;
  /** The option whose write is currently in flight (shows a spinner). */
  busyOption?: string | null;
  /** The already-chosen option (stays highlighted after it lands). */
  selectedOption?: string | null;
  /** Disable the whole row (e.g. suppressed, or another write in flight). */
  disabled?: boolean;
  /** Map raw option → display label (defaults to the option with a capital). */
  labelFor?: (option: string) => string;
  testIDPrefix?: string;
  /** The answers to the question of the screen: two in a row, each as large as a thumb. */
  large?: boolean;
}

export function OptionPills({
  options,
  onSelect,
  busyOption,
  selectedOption,
  disabled,
  labelFor = (option) => option.charAt(0).toUpperCase() + option.slice(1),
  testIDPrefix = 'intel-option',
  large,
}: OptionPillsProps) {
  const anyBusy = !!busyOption;
  return (
    <View style={styles.row}>
      {options.map((opt) => {
        const busy = busyOption === opt;
        const selected = selectedOption === opt && !busy;
        const isDisabled = disabled || (anyBusy && !busy);
        return (
          <Pressable
            key={opt}
            testID={`${testIDPrefix}-${opt}`}
            accessibilityRole="button"
            accessibilityLabel={labelFor(opt)}
            accessibilityState={{ disabled: isDisabled, busy, selected }} {...webState({ disabled: isDisabled, busy, selected })}
            disabled={isDisabled}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              onSelect(opt);
            }}
            style={({ pressed }) => [
              styles.pill,
              large && styles.pillLarge,
              (busy || selected) && styles.pillOn,
              pressed && !isDisabled && styles.pillPressed,
            ]}
          >
            {busy ? <ActivityIndicator size="small" color={brand.paper} /> : null}
            <Text
              style={[styles.pillText, large && styles.pillTextLarge, isDisabled && !busy && styles.pillTextOff, (busy || selected) && styles.pillTextOn]}
              numberOfLines={2}
            >
              {labelFor(opt)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: brand.soft,
    minHeight: 44,
    maxWidth: '100%',
  },
  pillLarge: { flexBasis: '46%', flexGrow: 1, minHeight: 72, borderRadius: 36, paddingHorizontal: space.xl },
  pillPressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  pillOn: { backgroundColor: brand.ink },
  pillText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, flexShrink: 1 },
  pillTextLarge: { fontSize: 20, lineHeight: 25, fontWeight: '800', letterSpacing: -0.55, textAlign: 'center' },
  pillTextOff: { color: brand.secondary },
  pillTextOn: { color: brand.paper },
});

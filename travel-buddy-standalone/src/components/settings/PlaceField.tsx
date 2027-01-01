/**
 * A place in a settings form: the box that opens the list of cities, and the two ways to fill it. The place itself is
 * never typed here, so the box is a button and no text field.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronDown, List, LocateFixed } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import { space } from '../../theme/tokens.ts';
import { SettingsButton, fieldBox } from './SettingsUI.tsx';

export function PlaceBox({ value, placeholder, onPress }: {
  value: string;
  placeholder: string;
  /** Without it the place is only shown: another choice sets it. */
  onPress?: () => void;
}) {
  const words = <Text style={[s.words, !value && s.placeholder]}>{value || placeholder}</Text>;
  if (!onPress) return <View style={[fieldBox, s.box, s.shown]}>{words}</View>;
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [fieldBox, s.box, pressed && s.pressed]} onPress={onPress}>
      {words}
      <ChevronDown size={20} color={brand.secondary} strokeWidth={2.2} />
    </Pressable>
  );
}

export function PlaceActions({ locating, onLocate, onList }: { locating: boolean; onLocate: () => void; onList: () => void }) {
  return (
    <View style={s.actions}>
      <SettingsButton small tone="paper" icon={LocateFixed} label="Use my current location"
        accessibilityLabel="Use my current location" onPress={onLocate} disabled={locating} busy={locating} />
      <SettingsButton small tone="paper" icon={List} label="Choose from list" onPress={onList} />
    </View>
  );
}

const s = StyleSheet.create({
  box: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  shown: { borderColor: brand.paper },
  pressed: { opacity: 0.7 },
  words: { flex: 1, fontSize: 16, lineHeight: 21, color: brand.ink },
  placeholder: { color: brand.secondary },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
});

/** PassportPills: one row of choices above a collection of the passport. The chosen one is ink. */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { brand, voice } from '../../theme/brand.ts';

interface Props<K extends string> {
  options: readonly { key: K; label: string; accessibilityLabel?: string; testID?: string }[];
  selected: K;
  onSelect: (key: K) => void;
}

export function PassportPills<K extends string>({ options, selected, onSelect }: Props<K>) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.row}>
      {options.map(({ key, label, accessibilityLabel, testID }) => {
        const on = selected === key;
        return (
          <Pressable key={key} testID={testID} accessibilityRole="button" accessibilityState={{ selected: on }} aria-pressed={on} accessibilityLabel={accessibilityLabel ?? label}
            onPress={() => onSelect(key)} style={({ pressed }) => [s.pill, on && s.on, pressed && s.pressed]}>
            <Text style={[s.text, on && s.textOn]}>{label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  row: { flexGrow: 1, gap: 8, paddingHorizontal: 16 },
  pill: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 18, backgroundColor: brand.soft },
  on: { backgroundColor: brand.ink },
  text: { ...voice.button, fontSize: 15, color: brand.ink },
  textOn: { color: brand.paper },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
});

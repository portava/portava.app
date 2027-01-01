/** A plain action inside a page or form. Its ground is a step darker than a soft panel, so it reads as a button on that too. */
import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { avatar, color, radius, space } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { webState } from '../../lib/spokenOnWeb.ts';
import { choice } from './formKit.tsx';

export function SmallButton({ label, onPress, disabled = false, selected, centered = false, testID }: {
  label: string; onPress: () => void; disabled?: boolean; selected?: boolean; centered?: boolean; testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityState={{ disabled, ...(selected === undefined ? {} : { selected }) }} {...webState({ selected })}
      disabled={disabled} onPress={onPress} testID={testID}
      style={({ pressed }) => [s.button, centered && s.centered, selected && s.selected, disabled && s.off, pressed && choice.pressed]}
    >
      <Text style={[choice.text, s.text, selected && choice.textOn]}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  button: {
    alignSelf: 'flex-start', minHeight: avatar.s46, justifyContent: 'center', backgroundColor: color.haze,
    borderRadius: radius.pill, paddingHorizontal: space.lg + 2, paddingVertical: space.sm,
  },
  centered: { alignSelf: 'center' },
  selected: { backgroundColor: brand.ink },
  off: { opacity: 0.5 },
  text: { textAlign: 'center' },
});

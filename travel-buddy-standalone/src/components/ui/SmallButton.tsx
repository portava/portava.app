/** A plain action inside a page or form, outlined so that it reads as a button. */
import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { avatar, color, layout, radius, space, typography } from '../../theme/tokens.ts';

export function SmallButton({ label, onPress, disabled = false, selected, centered = false, testID }: {
  label: string; onPress: () => void; disabled?: boolean; selected?: boolean; centered?: boolean; testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityState={{ disabled, ...(selected === undefined ? {} : { selected }) }}
      disabled={disabled} onPress={onPress} testID={testID}
      style={({ pressed }) => [s.button, centered && s.centered, selected && s.selected, disabled && s.off, pressed && { opacity: layout.pressedOpacity }]}
    >
      <Text style={s.text}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  button: {
    alignSelf: 'flex-start', minHeight: avatar.s44, justifyContent: 'center', backgroundColor: color.paper,
    borderWidth: 1, borderColor: color.mute, borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.sm,
  },
  centered: { alignSelf: 'center' },
  selected: { borderColor: color.ink, borderWidth: 2 },
  off: { opacity: 0.5 },
  text: { ...typography.button, color: color.ink },
});

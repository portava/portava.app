import React from 'react';
import { View, Text, Pressable, TextInput, StyleSheet } from 'react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts';

export const ui = StyleSheet.create({
  card: {
    padding: space.md,
    gap: space.sm,
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
  },
  title: { ...t.bodyStrong, color: color.ink },
  label: { ...t.small, color: color.ink },
  note: { ...t.small, color: color.mute },
  action: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.sm },
  link: { ...t.bodyStrong, color: color.deep },
  selected: { backgroundColor: color.haze, borderRadius: radius.sm },
  input: {
    ...t.body, lineHeight: undefined,
    color: color.ink,
    borderColor: color.haze,
    borderWidth: 1,
    borderRadius: radius.sm,
    minHeight: 44,
    paddingHorizontal: space.sm,
  },
});
export function Button({
  label,
  onPress,
  disabled = false,
  selected,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={[ui.action, selected && ui.selected, { opacity: disabled ? 0.5 : 1 }]}
    >
      <Text style={ui.link}>{label}</Text>
    </Pressable>
  );
}
export function Field({
  label,
  value,
  change,
  numeric = false,
  multiline = false,
}: {
  label: string;
  value: string;
  change: (s: string) => void;
  numeric?: boolean;
  multiline?: boolean;
}) {
  return (
    <View>
      <Text style={ui.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={change}
        multiline={multiline}
        keyboardType={numeric ? 'decimal-pad' : 'default'}
        autoCorrect={false}
        style={ui.input}
      />
    </View>
  );
}

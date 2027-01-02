import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { space, radius } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { TextField } from '../../components/settings/SettingsUI.tsx'; import { webState } from '../../lib/spokenOnWeb.ts';

/** The parts of the two panels about event suggestions: the consent of Compass settings and the preferences of a session. */
export const ui = StyleSheet.create({
  card: { padding: space.lg, gap: space.md, backgroundColor: brand.soft, borderRadius: corner.tile },
  title: { ...voice.card, color: brand.ink },
  label: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  note: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  action: { minHeight: 50, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start', maxWidth: '100%', borderRadius: radius.pill, backgroundColor: brand.ink, paddingHorizontal: 22, paddingVertical: 12 },
  link: { ...voice.button, color: brand.paper, textAlign: 'center' },
  /** One of several, or a choice that is on or off. */
  choice: { minHeight: 44, backgroundColor: brand.paper, paddingHorizontal: space.lg, paddingVertical: 10 },
  choiceText: { fontSize: 15, letterSpacing: -0.25, color: brand.ink },
  selected: { backgroundColor: brand.ink },
  selectedText: { color: brand.paper },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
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
      accessibilityState={{ disabled, selected }} {...webState({ selected })}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [ui.action, selected !== undefined && ui.choice, selected && ui.selected, pressed && ui.pressed, { opacity: disabled ? 0.5 : 1 }]}
    >
      <Text style={[ui.link, selected !== undefined && ui.choiceText, selected && ui.selectedText]}>{label}</Text>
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
    <View style={{ gap: space.sm }}>
      <Text style={ui.label}>{label}</Text>
      <TextField
        accessibilityLabel={label}
        value={value}
        onChangeText={change}
        multiline={multiline}
        keyboardType={numeric ? 'decimal-pad' : 'default'}
        autoCorrect={false}
      />
    </View>
  );
}

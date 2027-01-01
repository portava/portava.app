/** What the forms for events and meetups add to the shared fields (ui/formKit.tsx): a larger name over a field, and choices. */
import React from 'react';
import { Pressable, StyleSheet, Text, View, type PressableProps, type StyleProp, type TextProps, type ViewStyle } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import { choice, field } from '../ui/formKit.tsx';
import { webState } from '../../lib/spokenOnWeb.ts';

/** The name of a field. `right` is a small action, such as Clear. */
export function FieldName({ children, right, ...rest }: TextProps & { right?: React.ReactNode }) {
  return (
    <View style={s.nameRow}>
      <Text style={s.name} {...rest}>{children}</Text>
      {right}
    </View>
  );
}

/** What a field needs or does, under it. `fault` is read out as soon as it stands there. */
export function FieldNote({ children, fault, ...rest }: TextProps & { fault?: boolean }) {
  return <Text accessibilityRole={fault ? 'alert' : undefined} style={fault ? field.error : field.hint} {...rest}>{children}</Text>;
}

/** Everything that belongs to one field. */
export function FieldGroup({ children, half }: { children: React.ReactNode; /** Beside another one, where both fit. */ half?: boolean }) {
  return <View style={[s.group, half && s.half]}>{children}</View>;
}

interface ChoiceProps extends Omit<PressableProps, 'children' | 'style'> {
  label: string;
  chosen: boolean;
  icon?: LucideIcon;
  /** Under the words, for a choice that needs a sentence. It is a whole row then. */
  note?: string;
  style?: StyleProp<ViewStyle>;
}

/** One of several choices. The chosen one is ink. */
export function Choice({ label, chosen, icon: Icon, note, style, accessibilityState, disabled, ...rest }: ChoiceProps) {
  const ink = chosen ? brand.paper : brand.ink;
  const state = { selected: chosen, ...(disabled ? { disabled: true } : null), ...accessibilityState };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={state} {...webState(state, rest.accessibilityRole)}
      disabled={disabled}
      style={({ pressed }) => [choice.chip, note ? s.row : null, chosen && choice.on, disabled && field.off, pressed && choice.pressed, style]}
      {...rest}
    >
      {Icon ? <Icon size={note ? 25 : 19} color={ink} strokeWidth={2.3} /> : null}
      <View style={note ? s.words : s.word}>
        <Text style={[choice.text, note ? s.title : null, { color: ink }]}>{label}</Text>
        {note ? <Text style={[s.note, chosen && choice.smallOn]}>{note}</Text> : null}
      </View>
    </Pressable>
  );
}

export function Choices({ children, stack, style }: { children: React.ReactNode; stack?: boolean; style?: StyleProp<ViewStyle> }) {
  return <View style={[stack ? s.stack : choice.row, style]}>{children}</View>;
}

const s = StyleSheet.create({
  nameRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  name: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink, flexShrink: 1 },
  group: { gap: 10 },
  half: { flexGrow: 1, flexBasis: 130, alignSelf: 'flex-end' },
  stack: { gap: 10 },
  row: { justifyContent: 'flex-start', borderRadius: 22, paddingHorizontal: 20, paddingVertical: 17, gap: 16 },
  words: { flex: 1, gap: 2 },
  word: { flexShrink: 1 },
  title: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45 },
  note: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: '#5D5D64' },
});

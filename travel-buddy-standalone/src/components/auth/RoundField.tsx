import React from 'react';
import { Platform, StyleSheet, Text, View, type TextStyle } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';

interface RoundFieldProps {
  label: string;
  /** The field in it says the same name to a screen reader, so the words above it are only for the eye. */
  named?: boolean;
  icon?: LucideIcon;
  focused?: boolean;
  /** Beside the label: how much of the field is used up. */
  aside?: React.ReactNode;
  children: React.ReactNode;
}

/** A text field of the pages one arrives on: its name above, and below it a tall round box that turns to ink in use. */
export function RoundField({ label, named, icon: Icon, focused, aside, children }: RoundFieldProps) {
  return (
    <View>
      <View style={s.head}>
        <Text style={s.label} {...(named ? { 'aria-hidden': true } : {})}>{label}</Text>
        {aside}
      </View>
      <View style={[roundField.box, focused && roundField.focused]}>
        {Icon ? <Icon size={20} strokeWidth={2.1} color={focused ? brand.ink : brand.secondary} /> : null}
        {children}
      </View>
    </View>
  );
}

const input: TextStyle = {
  // The box around it shows the focus. A browser would draw its own ring inside that, square and of another colour.
  ...(Platform.OS === 'web' ? { outlineStyle: 'none' } as object : null),
  flex: 1, minWidth: 0, color: brand.ink, fontSize: 17, letterSpacing: -0.2, minHeight: 54, paddingVertical: 14,
};

export const roundField = StyleSheet.create({
  box: {
    flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 58, paddingHorizontal: 20,
    borderRadius: 29, borderWidth: 2, borderColor: brand.line, backgroundColor: brand.soft,
  },
  focused: { borderColor: brand.ink, backgroundColor: brand.paper },
  input,
});

const s = StyleSheet.create({
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12, paddingHorizontal: 4, marginBottom: 8 },
  label: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, flexShrink: 1 },
});

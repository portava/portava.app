/** One command of the host: an icon and what happens, as wide as the panel. */
import React from 'react';
import { Pressable, StyleSheet, Text, type PressableProps } from 'react-native';
import { ChevronRight, type LucideIcon } from 'lucide-react-native';
import { brand, corner } from '../../theme/brand.ts';
import { FAULT_ON_INK, RAISED } from './HostKit.tsx';

interface Props extends Omit<PressableProps, 'children' | 'style'> { label: string; icon: LucideIcon; danger?: boolean }

export function ControlButton({ label, icon: Icon, danger, ...rest }: Props) {
  const words = danger ? FAULT_ON_INK : brand.paper;
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [s.button, pressed && s.pressed]} {...rest}>
      <Icon size={22} color={words} strokeWidth={2.2} />
      <Text style={[s.text, { color: words }]}>{label}</Text>
      <ChevronRight size={20} color={words} strokeWidth={2.2} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  button: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: corner.ticket, paddingHorizontal: 18, paddingVertical: 14, backgroundColor: RAISED },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  text: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35 },
});

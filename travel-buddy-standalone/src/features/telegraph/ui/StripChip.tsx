import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, type PressableProps } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { useTelegraphPalette } from '../theme/telegraphTheme.ts';
import { pressedLook, say } from './look.ts';

/**
 * The small buttons in the place above the conversation. On the page they lie on soft ground, inside a soft panel
 * (`raised`) on paper, and the chosen one is ink. They are 40 high and reach four points further on every side.
 */
export function StripChip({ label, Icon, EndIcon, on = false, raised = false, busy = false, ...press }: Omit<PressableProps, 'style' | 'children'> & {
  label: string; Icon?: LucideIcon; EndIcon?: LucideIcon; on?: boolean; raised?: boolean; busy?: boolean;
}) {
  const p = useTelegraphPalette();
  const ink = on ? p.mainOn : p.recvText;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ busy, disabled: !!press.disabled }} hitSlop={4} {...press}
      style={({ pressed }) => [s.chip, { backgroundColor: on ? p.main : raised ? p.surfaceRaised : p.soft }, press.disabled && s.off, pressed && pressedLook]}>
      {busy ? <ActivityIndicator size="small" color={ink} /> : Icon ? <Icon size={16} strokeWidth={2.3} color={ink} /> : null}
      <Text style={[s.text, { color: ink }]}>{label}</Text>
      {EndIcon ? <EndIcon size={16} strokeWidth={2.3} color={ink} /> : null}
    </Pressable>
  );
}

const s = StyleSheet.create({
  chip: { alignSelf: 'flex-start', minHeight: 40, borderRadius: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingHorizontal: 14, paddingVertical: 9 },
  text: { ...say.button, fontSize: 14, lineHeight: 18 },
  off: { opacity: 0.5 },
});

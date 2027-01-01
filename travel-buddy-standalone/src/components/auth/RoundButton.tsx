import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';

interface RoundButtonProps extends Omit<PressableProps, 'children' | 'style'> {
  title: string;
  /** One of a view is `main`: that is what the page is for. */
  look?: 'main' | 'ink' | 'soft' | 'light';
  icon?: LucideIcon;
  /** The icon stands before the words, not after them. */
  iconFirst?: boolean;
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
}

const LOOKS = {
  main: { ground: brand.orange, words: brand.ink },
  ink: { ground: brand.ink, words: brand.paper },
  soft: { ground: brand.soft, words: brand.ink },
  /** On ink or on a photograph. */
  light: { ground: brand.paper, words: brand.ink },
} as const;

/** The round buttons of the pages one arrives on. */
export function RoundButton({ title, look = 'main', icon: Icon, iconFirst, busy, style, ...press }: RoundButtonProps) {
  const { ground, words } = LOOKS[look];
  const icon = Icon ? <Icon size={20} strokeWidth={2.4} color={words} /> : null;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ busy: !!busy, disabled: !!press.disabled }} {...press}
      style={({ pressed }) => [s.button, look === 'main' && s.main, { backgroundColor: ground }, style, press.disabled && s.disabled, pressed && s.pressed]}>
      {busy ? <ActivityIndicator color={words} /> : (
        <>
          {iconFirst ? icon : null}
          <Text style={[s.title, look === 'main' && s.mainTitle, { color: words }]}>{title}</Text>
          {iconFirst ? null : icon}
        </>
      )}
    </Pressable>
  );
}

const s = StyleSheet.create({
  button: {
    minHeight: 56, borderRadius: 28, paddingHorizontal: 22, paddingVertical: 14,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
  },
  main: { minHeight: 60, borderRadius: 30 },
  title: { ...voice.button, flexShrink: 1, textAlign: 'center' },
  mainTitle: { fontSize: 18, lineHeight: 23, fontWeight: '800' },
  disabled: { opacity: 0.6 },
  pressed: { opacity: 0.9, transform: [{ scale: 0.975 }] },
});

import React from 'react';
import { Pressable, StyleSheet, type PressableProps, type StyleProp, type View, type ViewStyle } from 'react-native';
import { avatar } from '../../../theme/tokens.ts';
import { useTelegraphPalette } from '../theme/telegraphTheme.ts';
import { pressedLook } from './look.ts';

type Tone = 'soft' | 'main' | 'plain' | 'raised';

/** The round buttons of a conversation: back, call, more, plus and send. 44 points, so a thumb finds them while walking. */
export const RoundButton = React.forwardRef<View, Omit<PressableProps, 'style' | 'children'> & {
  tone?: Tone; children: React.ReactNode; style?: StyleProp<ViewStyle>;
}>(function RoundButton({ tone = 'soft', children, style, ...press }, ref) {
  const p = useTelegraphPalette();
  const ground = tone === 'main' ? p.main : tone === 'soft' ? p.soft : tone === 'raised' ? p.surfaceRaised : 'transparent';
  return (
    <Pressable ref={ref} accessibilityRole="button" hitSlop={4} {...press}
      style={({ pressed }) => [s.button, { backgroundColor: ground }, style, pressed && pressedLook]}>
      {children}
    </Pressable>
  );
});

const s = StyleSheet.create({
  button: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
});

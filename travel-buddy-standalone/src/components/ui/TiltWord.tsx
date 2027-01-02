import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Platform, StyleSheet, type StyleProp, type TextStyle } from 'react-native';
import { useReducedMotionSetting } from '../../features/wall/hooks/useReducedMotionSetting.ts';
import { useScreenFocused } from '../../hooks/useScreenFocused.ts';
import { brand, TILT } from '../../theme/brand.ts';

interface TiltWordProps {
  children: string;
  style?: StyleProp<TextStyle>;
  /** How far the phone may enlarge it (`theme/textRoom.ts`). */
  most?: number;
}

const FRAMES = 30;
const HOLD = 0.1; // it hangs straight for a moment, so that the drop is seen
const steps = Array.from({ length: FRAMES + 1 }, (_, i) => i / FRAMES);

/** A sign that loses its right-hand nail: it drops past its resting angle, swings back and settles. */
const angles = steps.map(at => {
  if (at <= HOLD) return '0deg';
  if (at === 1) return `${TILT}deg`;
  const t = (at - HOLD) / (1 - HOLD);
  return `${(TILT * (1 - Math.exp(-4.4 * t) * Math.cos(13 * t))).toFixed(2)}deg`;
});

/** Place beside a Text in a wrapping row. Only the accent moves, never the line box. */
export function TiltWord({ children, style, most }: TiltWordProps) {
  const reduced = useReducedMotionSetting();
  // A tab stays mounted behind the others, so the word drops again each time its page comes to the front.
  const inFront = useScreenFocused();
  const position = useRef(new Animated.Value(0)).current;
  const size = StyleSheet.flatten(style)?.fontSize ?? 16;
  useEffect(() => {
    const still = reduced || !inFront;
    position.setValue(still ? 1 : 0);
    if (still) return;
    const drop = Animated.timing(position, {
      toValue: 1,
      duration: 1350,
      easing: Easing.linear, // the swing itself is in `angles`
      // Run immediately on native. A delayed JS start can outlive a fast tab change.
      useNativeDriver: Platform.OS !== 'web',
      isInteraction: false,
    });
    drop.start();
    return () => drop.stop();
  }, [children, position, reduced, inFront]);

  return (
    <Animated.Text maxFontSizeMultiplier={most}
      style={[{ color: brand.accent, alignSelf: 'flex-start' }, style, {
        transformOrigin: 'left center',
        transform: [
          { translateY: position.interpolate({ inputRange: [0, HOLD, 0.3, 1], outputRange: [0, 0, size * 0.05, size * 0.05] }) },
          { rotate: position.interpolate({ inputRange: steps, outputRange: angles }) },
        ],
      }]}
    >
      {children}
    </Animated.Text>
  );
}

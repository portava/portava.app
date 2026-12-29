import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Platform, StyleSheet, type StyleProp, type TextStyle } from 'react-native';
import { useReducedMotionSetting } from '../../features/wall/hooks/useReducedMotionSetting.ts';
import { brand } from '../../theme/brand.ts';

interface TiltWordProps {
  children: string;
  style?: StyleProp<TextStyle>;
}

/** Place beside a Text in a wrapping row. Only the accent moves, never the line box. */
export function TiltWord({ children, style }: TiltWordProps) {
  const reduced = useReducedMotionSetting();
  const position = useRef(new Animated.Value(0)).current;
  const size = StyleSheet.flatten(style)?.fontSize ?? 16;
  useEffect(() => {
    position.setValue(reduced ? 1 : 0);
    if (reduced) return;
    const drop = Animated.timing(position, {
      toValue: 1,
      duration: 900,
      easing: Easing.bezier(0.2, 1.35, 0.3, 1),
      // Run immediately on native. A delayed JS start can outlive a fast tab change.
      useNativeDriver: Platform.OS !== 'web',
      isInteraction: false,
    });
    drop.start();
    return () => drop.stop();
  }, [children, position, reduced]);

  return (
    <Animated.Text
      style={[{ color: brand.accent }, style, {
        transform: [
          { translateY: position.interpolate({ inputRange: [0, 1], outputRange: [0, size * 0.14] }) },
          { rotate: position.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '7deg'] }) },
        ],
      }]}
    >
      {children}
    </Animated.Text>
  );
}

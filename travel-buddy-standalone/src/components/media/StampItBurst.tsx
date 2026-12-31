/**
 * StampItBurst — the stamp that lands on the video when somebody double-taps it: the orange ticket of the brand, at its
 * one angle, pressed down and gone again.
 *
 * Usage:
 *   const ref = useRef<StampItBurstHandle>(null);
 *   ref.current?.trigger();
 *   <StampItBurst ref={ref} />
 */
import React, {
  useRef,
  forwardRef,
  useImperativeHandle,
  useCallback,
} from 'react';
import { View, Text, Animated, StyleSheet, useWindowDimensions } from 'react-native';
import { brand, displayText, TILT, TILT_DEG } from '../../theme/brand.ts';
import { useReducedMotionSetting } from '../../features/wall/hooks/useReducedMotionSetting.ts';
import { StampIcon } from '../stamps/StampIcon.tsx';
import { TicketShape } from '../ui/Ticket.tsx';

export interface StampItBurstHandle {
  trigger: () => void;
}

const WIDTH = 190, HEIGHT = 128;

export const StampItBurst = forwardRef<StampItBurstHandle, object>(
  function StampItBurst(_props, ref) {
    const scaleAnim  = useRef(new Animated.Value(0)).current;
    const opacityAnim = useRef(new Animated.Value(0)).current;
    const rotateAnim  = useRef(new Animated.Value(0)).current;
    const isAnimating = useRef(false);
    const still = useReducedMotionSetting(), { fontScale } = useWindowDimensions();

    const trigger = useCallback(() => {
      if (isAnimating.current) return;
      isAnimating.current = true;

      // It comes down from above, larger and still straight. With motion turned down it is simply there for a moment.
      scaleAnim.setValue(still ? 1 : 1.7);
      rotateAnim.setValue(still ? 1 : 0);
      opacityAnim.setValue(still ? 1 : 0);

      Animated.sequence([
        ...(still ? [] : [Animated.parallel([
          Animated.timing(opacityAnim, { toValue: 1, duration: 90, useNativeDriver: true }),
          Animated.spring(scaleAnim, { toValue: 1, friction: 6, tension: 230, useNativeDriver: true }),
          Animated.timing(rotateAnim, { toValue: 1, duration: 180, useNativeDriver: true }),
        ])]),
        Animated.delay(still ? 700 : 300),
        Animated.timing(opacityAnim, { toValue: 0, duration: 250, useNativeDriver: true }),
      ]).start(() => { isAnimating.current = false; });
    }, [scaleAnim, opacityAnim, rotateAnim, still]);

    useImperativeHandle(ref, () => ({ trigger }), [trigger]);

    const rotate = rotateAnim.interpolate({ inputRange: [0, 1], outputRange: [`${-TILT}deg`, TILT_DEG] });

    return (
      <Animated.View style={[s.container, { opacity: opacityAnim }]} pointerEvents="none" aria-hidden>
        <Animated.View style={[s.ticket, { transform: [{ scale: scaleAnim }, { rotate }] }]}>
          <View style={StyleSheet.absoluteFill}><TicketShape width={WIDTH} height={HEIGHT} /></View>
          {/* In a View of its own: on the web a bare drawing lies under the ticket's shape. */}
          <View><StampIcon size={44} color={brand.ink} active /></View>
          <Text style={[displayText(Math.round(30 / Math.max(1, fontScale))), s.word]}>Stamped</Text>
        </Animated.View>
      </Animated.View>
    );
  },
);

const s = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 100,
  },
  ticket: { width: WIDTH, height: HEIGHT, alignItems: 'center', justifyContent: 'center', gap: 4 },
  word: { color: brand.ink },
});

/**
 * StampImpression — the mark a stamp leaves, drawn inside the item it belongs to.
 *
 * One overlay per item, in the item's own coordinates. It replaces the stamp
 * that flew across the window to a fixed point (see stampImpressionPlacement):
 * a mark now lands where the finger was, inside the item that was touched, and
 * scrolls, clips and unmounts with that item.
 *
 * Motion (STAMP_MOTION): the mark comes down, is pressed at contact, lets go,
 * stays still and fades. With motion reduced (STAMP_STILL) it does not move.
 * One haptic at contact, and only when the caller says this play is an add.
 *
 * It holds no state of the stamp. Whether an item is stamped, and its count,
 * belong to the stamp controller; this only draws. A new play while one is
 * running takes over the mark, so nothing queues and nothing can stay locked.
 *
 * The artwork is the caller's (children): the Watch ticket, the card's stamp.
 */
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { Animated, Easing, StyleSheet, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { useReducedMotionSetting } from '../../features/wall/hooks/useReducedMotionSetting.ts';
import { placeImpression, type ImpressionPlacement, type ImpressionPoint, type ImpressionSize } from '../../lib/stampImpressionPlacement.ts';
import { stampHaptic, STAMP_MOTION, STAMP_STILL } from '../../lib/stampFeedback.ts';

export interface StampImpressionOptions {
  /** False for a mark that repeats a stamp already there: it is drawn, but nothing is felt. Default true. */
  haptic?: boolean;
}

export interface StampImpressionHandle {
  /**
   * Lands the mark once. `point` is in this overlay's own coordinates; a
   * missing axis lands on the middle of that axis. Returns where it landed.
   */
  play: (point?: ImpressionPoint | null, options?: StampImpressionOptions) => ImpressionPlacement;
}

interface StampImpressionProps {
  markWidth: number;
  markHeight: number;
  /** The mark's resting angle, e.g. the brand's tilt. */
  tilt?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  children: React.ReactNode;
}

export const StampImpression = forwardRef<StampImpressionHandle, StampImpressionProps>(
  function StampImpression({ markWidth, markHeight, tilt, style, testID, children }, ref) {
    const bounds = useRef<ImpressionSize | null>(null);
    const opacity = useRef(new Animated.Value(0)).current;
    const scale = useRef(new Animated.Value(1)).current;
    const dx = useRef(new Animated.Value(0)).current;
    const dy = useRef(new Animated.Value(0)).current;
    const running = useRef<Animated.CompositeAnimation | null>(null);
    const turn = useRef(0);
    const mounted = useRef(true);
    const still = useReducedMotionSetting();

    // An item recycled or closed mid-mark: stop drawing, and let no late callback fire a haptic for it.
    useEffect(() => {
      mounted.current = true;
      return () => { mounted.current = false; turn.current += 1; running.current?.stop(); running.current = null; };
    }, []);

    const onLayout = useCallback((event: LayoutChangeEvent) => {
      const { width, height } = event.nativeEvent.layout;
      bounds.current = { width, height };
    }, []);

    const play = useCallback((point?: ImpressionPoint | null, options?: StampImpressionOptions): ImpressionPlacement => {
      const placement = placeImpression(bounds.current, point, { width: markWidth, height: markHeight });
      if (!mounted.current) return placement;
      const mine = ++turn.current;
      running.current?.stop();
      dx.setValue(placement.dx);
      dy.setValue(placement.dy);
      const contact = () => { if (mounted.current && turn.current === mine && options?.haptic !== false) stampHaptic(); };
      const fade = Animated.timing(opacity, { toValue: 0, duration: still ? STAMP_STILL.fadeMs : STAMP_MOTION.fadeMs, useNativeDriver: true });

      if (still) {
        scale.setValue(1);
        opacity.setValue(0);
        contact();
        const shown = Animated.sequence([
          Animated.timing(opacity, { toValue: 1, duration: STAMP_STILL.appearMs, useNativeDriver: true }),
          Animated.delay(STAMP_STILL.holdMs),
          fade,
        ]);
        running.current = shown;
        shown.start();
        return placement;
      }

      scale.setValue(STAMP_MOTION.fromScale);
      opacity.setValue(0);
      const approach = Animated.parallel([
        Animated.timing(opacity, { toValue: 1, duration: Math.round(STAMP_MOTION.approachMs * 0.6), useNativeDriver: true }),
        Animated.timing(scale, { toValue: 1, duration: STAMP_MOTION.approachMs, easing: Easing.in(Easing.quad), useNativeDriver: true }),
      ]);
      const afterContact = Animated.sequence([
        Animated.timing(scale, { toValue: STAMP_MOTION.pressedScale, duration: STAMP_MOTION.pressMs, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.timing(scale, { toValue: 1, duration: STAMP_MOTION.releaseMs, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.delay(STAMP_MOTION.holdMs),
        fade,
      ]);
      running.current = approach;
      approach.start(({ finished }) => {
        if (!finished || turn.current !== mine) return;
        contact();
        running.current = afterContact;
        afterContact.start();
      });
      return placement;
    }, [dx, dy, opacity, scale, still, markWidth, markHeight]);

    useImperativeHandle(ref, () => ({ play }), [play]);

    const transform = [{ translateX: dx }, { translateY: dy }, { scale }, ...(tilt ? [{ rotate: tilt }] : [])];

    return (
      <View
        style={[StyleSheet.absoluteFill, s.overlay, style]}
        onLayout={onLayout}
        testID={testID}
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Animated.View style={[s.mark, { width: markWidth, height: markHeight, opacity, transform }]}>
          {children}
        </Animated.View>
      </View>
    );
  },
);

const s = StyleSheet.create({
  // Never takes a touch: the item under it keeps every press and gesture.
  overlay: { alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' },
  mark: { alignItems: 'center', justifyContent: 'center' },
});

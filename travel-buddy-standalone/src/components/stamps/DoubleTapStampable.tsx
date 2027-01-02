/**
 * DoubleTapStampable — wrapper that fires `onDoubleTap` with the position of
 * the double tap INSIDE the wrapped content.
 *
 * Not mounted by any screen at the moment (2027-01-02). If it is used, the
 * mark belongs inside the same wrapper, in the same coordinates, and a double
 * tap may only add (audit A0):
 *
 * @example
 * const stamp = useStamp({ entityType, entityId, ... });
 * const mark = useRef<StampImpressionHandle>(null);
 *
 * <DoubleTapStampable
 *   onDoubleTap={(x, y) => {
 *     const outcome = stamp.add();            // never removes
 *     if (outcome === 'busy') return;         // a removal is on its way: no cue
 *     mark.current?.play({ x, y }, { haptic: outcome === 'added' });
 *   }}
 * >
 *   <PostImage ... />
 *   <StampImpression ref={mark} markWidth={96} markHeight={96}>…</StampImpression>
 * </DoubleTapStampable>
 *
 * It used to hand out absolute screen coordinates for the stamp that
 * travelled across the window (StampAnimationContext), which no surface uses
 * any more.
 *
 * Requires GestureHandlerRootView to be an ancestor (already present in
 * _layout.tsx).
 */
import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface DoubleTapStampableProps {
  children: React.ReactNode;
  /**
   * Called on the JS thread with where the double tap was inside this
   * wrapper: the coordinates a StampImpression inside it takes.
   */
  onDoubleTap: (x: number, y: number) => void;
  /** When true, the double-tap gesture is disabled (passes touches through). */
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function DoubleTapStampable({
  children,
  onDoubleTap,
  disabled = false,
  style,
}: DoubleTapStampableProps) {
  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .maxDuration(300)
    .enabled(!disabled)
    .onEnd((event) => {
      'worklet';
      runOnJS(onDoubleTap)(event.x, event.y);
    });

  return (
    <GestureDetector gesture={doubleTap}>
      <View style={style}>{children}</View>
    </GestureDetector>
  );
}

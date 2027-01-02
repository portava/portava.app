/**
 * useDoubleTapToStamp — Instagram-style double-tap-to-like disambiguation.
 *
 * Wraps a single `onPress` handler on a Pressable so that:
 *  - A single tap fires `onSingleTap` after a short delay (so it can be
 *    cancelled if a second tap arrives in time).
 *  - Two taps within the window fire `onDoubleTap` instead, and the single
 *    tap's action (e.g. navigation) is suppressed entirely.
 *
 * `onDoubleTap` is given where the second tap was (TapPoint), so the stamp's
 * mark can land at the finger. A press without a position — a keyboard or a
 * screen-reader activation — gives none, and the mark lands in place.
 *
 * A card that is recycled or unmounted with a single tap still pending never
 * fires it: the timer is cleared with the card.
 *
 * This intentionally does NOT use a gesture-handler TapGestureHandler
 * because the surface already has a `Pressable` driving navigation +
 * press-opacity feedback; adding a GestureDetector on top of that Pressable
 * causes the two gesture systems to fight over the same touch stream. Plain
 * timestamp-based tap counting composes cleanly with the existing Pressable.
 */
import { useCallback, useEffect, useRef } from 'react';
import type { GestureResponderEvent } from 'react-native';
import type { TapPoint } from '../lib/stampImpressionPlacement.ts';

const DOUBLE_TAP_WINDOW_MS = 260;

function tapOf(event?: GestureResponderEvent | null): TapPoint | undefined {
  const e = event?.nativeEvent;
  if (!e || typeof e.pageX !== 'number' || typeof e.pageY !== 'number') return undefined;
  return { pageX: e.pageX, pageY: e.pageY, locationX: e.locationX, locationY: e.locationY };
}

export function useDoubleTapToStamp(onSingleTap: () => void, onDoubleTap: (tap?: TapPoint) => void) {
  const lastTapAtRef = useRef(0);
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (pendingTimerRef.current) clearTimeout(pendingTimerRef.current);
    pendingTimerRef.current = null;
  }, []);

  const handlePress = useCallback((event?: GestureResponderEvent | null) => {
    const now = Date.now();
    const sinceLastTap = now - lastTapAtRef.current;

    if (sinceLastTap < DOUBLE_TAP_WINDOW_MS) {
      // Second tap arrived in time — cancel the pending single-tap action
      // and treat this as a double-tap.
      if (pendingTimerRef.current) {
        clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = null;
      }
      lastTapAtRef.current = 0;
      onDoubleTap(tapOf(event));
      return;
    }

    lastTapAtRef.current = now;
    pendingTimerRef.current = setTimeout(() => {
      pendingTimerRef.current = null;
      onSingleTap();
    }, DOUBLE_TAP_WINDOW_MS);
  }, [onSingleTap, onDoubleTap]);

  return handlePress;
}

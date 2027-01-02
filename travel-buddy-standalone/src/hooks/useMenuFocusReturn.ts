import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { Platform, type View } from 'react-native';
import { afterWindowReturns, cancelWindowReturn } from './androidWindowReturn.ts';
import { useIsOnScreen } from './useIsOnScreen.ts';
import { moveAccessibilityFocusTo } from '../platform/input-assistance/components/a11yFocus.ts';

/** Request focus only on dismissal. A sheet or alert opened by a menu item
 * owns focus instead. Retain the ref so a recycled row cannot focus a stale node.
 * An overlay drawn inside the screen has no window to restore: call `onDismiss` when it closes.
 * `onSchedule`: a stable function, run whenever Android starts waiting. */
export function useMenuFocusReturn(visible: boolean, { onSchedule }: { onSchedule?: () => void } = {}) {
  const onScreen = useIsOnScreen();
  const opener = useRef<View>(null);
  const pending = useRef<RefObject<View | null> | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const request = useCallback((source: RefObject<View | null> = opener) => {
    pending.current = source;
  }, []);
  const cancelReturn = useCallback(() => { pending.current = null; stop.current?.(); }, []);
  const onDismiss = useCallback(() => {
    const target = pending.current?.current;
    cancelReturn();
    // Another screen can cover this one while its menu closes.
    if (!target || !onScreen()) return;
    if (Platform.OS === 'web') target.focus?.();
    else moveAccessibilityFocusTo(target);
  }, [onScreen, cancelReturn]);

  useLayoutEffect(() => {
    if (visible) {
      pending.current = null;
      cancelWindowReturn();
    }
    // UIKit owns the transition until the native dismissal event.
    else if (Platform.OS === 'android') {
      if (!pending.current) return;
      const cancel = afterWindowReturns(onDismiss, onSchedule);
      stop.current = cancel;
      return cancel;
    } else if (Platform.OS !== 'ios') onDismiss();
  }, [visible, onDismiss, onSchedule]);
  useLayoutEffect(() => () => { pending.current = null; }, []);
  return { opener, request, onDismiss, cancelReturn };
}

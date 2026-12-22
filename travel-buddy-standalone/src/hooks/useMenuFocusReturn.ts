import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { Platform, type View } from 'react-native';
import { useIsOnScreen } from './useIsOnScreen.ts';
import { moveAccessibilityFocusTo } from '../platform/input-assistance/components/a11yFocus.ts';

/** Request focus only on dismissal. A sheet or alert opened by a menu item
 * owns focus instead. Retain the ref so a recycled row cannot focus a stale node. */
export function useMenuFocusReturn(visible: boolean, androidDelayMs = 0) {
  const onScreen = useIsOnScreen();
  const opener = useRef<View>(null);
  const pending = useRef<RefObject<View | null> | null>(null);
  const request = useCallback((source: RefObject<View | null> = opener) => {
    pending.current = source;
  }, []);
  const cancelReturn = useCallback(() => { pending.current = null; }, []);
  const onDismiss = useCallback(() => {
    const target = pending.current?.current;
    pending.current = null;
    // Another screen can cover this one while its menu closes.
    if (!target || !onScreen()) return;
    if (Platform.OS === 'web') target.focus?.();
    else moveAccessibilityFocusTo(target);
  }, [onScreen]);

  useLayoutEffect(() => {
    if (visible) pending.current = null;
    // UIKit owns the transition until the native dismissal event.
    else if (Platform.OS === 'android' && pending.current && androidDelayMs) {
      // TalkBack can replace an early focus request when the dialog window disappears.
      const timer = setTimeout(onDismiss, androidDelayMs);
      return () => clearTimeout(timer);
    } else if (Platform.OS !== 'ios') onDismiss();
  }, [visible, onDismiss, androidDelayMs]);
  useLayoutEffect(() => () => { pending.current = null; }, []);
  return { opener, request, onDismiss, cancelReturn };
}

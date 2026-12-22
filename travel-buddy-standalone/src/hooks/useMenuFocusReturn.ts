import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { AppState, Platform, type View } from 'react-native';
import { useIsOnScreen } from './useIsOnScreen.ts';
import { moveAccessibilityFocusTo } from '../platform/input-assistance/components/a11yFocus.ts';

/** Request focus only on dismissal. A sheet or alert opened by a menu item
 * owns focus instead. Retain the ref so a recycled row cannot focus a stale node. */
export function useMenuFocusReturn(visible: boolean, androidReturn?: { delayMs: number; onSchedule: () => void }) {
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
    else if (Platform.OS === 'android' && pending.current && androidReturn) {
      // Android returns the activity window after the Modal unmounts. TalkBack
      // then restores its own window focus, overwriting earlier requests.
      // Start a fallback now in case the window already regained focus.
      const finish = () => {
        subscription.remove();
        onDismiss();
      };
      androidReturn.onSchedule();
      let timer = setTimeout(finish, androidReturn.delayMs);
      const subscription = AppState.addEventListener('focus', () => {
        if (!pending.current) return;
        clearTimeout(timer);
        androidReturn.onSchedule();
        timer = setTimeout(finish, androidReturn.delayMs);
      });
      return () => {
        clearTimeout(timer);
        subscription.remove();
      };
    } else if (Platform.OS !== 'ios') onDismiss();
  }, [visible, onDismiss, androidReturn]);
  useLayoutEffect(() => () => { pending.current = null; }, []);
  return { opener, request, onDismiss, cancelReturn };
}

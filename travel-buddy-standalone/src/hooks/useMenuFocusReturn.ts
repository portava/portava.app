import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { AppState, Platform, type View } from 'react-native';
import { useIsOnScreen } from './useIsOnScreen.ts';
import { moveAccessibilityFocusTo } from '../platform/input-assistance/components/a11yFocus.ts';

// TalkBack can choose its own initial node nearly a second after the window
// change. Hosts without a focus event need to allow for dialog dismissal too.
const WINDOW_SETTLE_MS = 1200;
export const ANDROID_RETURN_FALLBACK_MS = 1800;

/** Request focus only on dismissal. A sheet or alert opened by a menu item
 * owns focus instead. Retain the ref so a recycled row cannot focus a stale node. */
export function useMenuFocusReturn(visible: boolean, onAndroidReturn?: () => void) {
  const onScreen = useIsOnScreen();
  const opener = useRef<View>(null);
  const pending = useRef<RefObject<View | null> | null>(null);
  const stopWaiting = useRef<(() => void) | null>(null);
  const cancelReturn = useCallback(() => {
    stopWaiting.current?.();
    pending.current = null;
  }, []);
  const request = useCallback((source: RefObject<View | null> = opener) => {
    pending.current = source;
  }, []);
  const onDismiss = useCallback(() => {
    const target = pending.current?.current;
    cancelReturn();
    // Another screen can cover this one while its menu closes.
    if (!target || !onScreen()) return;
    if (Platform.OS === 'web') target.focus?.();
    else {
      moveAccessibilityFocusTo(target);
      if (Platform.OS === 'android') onAndroidReturn?.();
    }
  }, [onScreen, cancelReturn, onAndroidReturn]);

  useLayoutEffect(() => {
    if (visible) { cancelReturn(); return; }
    if (!pending.current || Platform.OS === 'ios') return;
    if (Platform.OS !== 'android' || !onAndroidReturn) {
      onDismiss();
      return;
    }

    // The dialog owns a different Android window. TalkBack picks an initial
    // node when the activity regains focus, overriding earlier focus events.
    // Some hosts don't deliver window focus events, so keep a bounded fallback.
    let timer = setTimeout(onDismiss, ANDROID_RETURN_FALLBACK_MS);
    const focus = AppState.addEventListener('focus', () => {
      focus.remove();
      clearTimeout(timer);
      timer = setTimeout(onDismiss, WINDOW_SETTLE_MS);
    });
    const blur = AppState.addEventListener('blur', cancelReturn);
    stopWaiting.current = () => {
      clearTimeout(timer);
      focus.remove();
      blur.remove();
      stopWaiting.current = null;
    };
    return cancelReturn;
  }, [visible, onDismiss, onAndroidReturn, cancelReturn]);
  useLayoutEffect(() => cancelReturn, [cancelReturn]);
  return { opener, request, onDismiss, cancelReturn };
}

import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { NavigationContext } from '@react-navigation/native';

/**
 * What a list shows can be withdrawn while the app or the screen is away, so coming back
 * asks again. 'inactive' alone (a system dialog, Control Centre) is not leaving,
 * and a screen under another one waits until it is focused.
 */
export function useRefreshOnReturn(refreshIfStale: () => void) {
  // The context, not a hook that requires it: sections also render outside a screen.
  const navigation = useContext(NavigationContext);
  useEffect(() => {
    let away = false;
    const app = AppState.addEventListener('change', (state) => {
      if (state === 'background') away = true;
      if (state !== 'active' || !away) return;
      away = false;
      if (navigation?.isFocused() ?? true) refreshIfStale();
    });
    const unfocus = navigation?.addListener('focus', refreshIfStale);
    return () => { app?.remove(); unfocus?.(); };
  }, [navigation, refreshIfStale]);
}

/**
 * Reads again each time the person comes back to this page from another one: what they did there (a booking
 * answered, sharing paused) must show here at once. The first visit is not a return.
 */
export function useReadAfterLeaving(read: () => void) {
  const navigation = useContext(NavigationContext);
  const left = useRef(false);
  useEffect(() => {
    const leave = navigation?.addListener('blur', () => { left.current = true; });
    const back = navigation?.addListener('focus', () => {
      if (!left.current) return;
      left.current = false;
      read();
    });
    return () => { leave?.(); back?.(); };
  }, [navigation, read]);
}

const STALE_AFTER_MS = 60_000;

/**
 * How often somebody came back to this page after a minute or more. A list reads again at each step: a
 * person who was blocked, or withdrew, meanwhile goes. The app and the page may both come back; that is one return.
 */
export function useReturns(): number {
  const readAt = useRef(0);
  const [returns, setReturns] = useState(0);
  useEffect(() => { readAt.current = Date.now(); }, []);
  useRefreshOnReturn(useCallback(() => {
    if (Date.now() - readAt.current < STALE_AFTER_MS) return;
    readAt.current = Date.now();
    setReturns((count) => count + 1);
  }, []));
  return returns;
}

/** Calls `read` once for each return. While the list is not `shown`, the read waits until it is. */
export function useReadOnReturn(read: () => void, shown = true) {
  const returns = useReturns();
  const done = useRef(0);
  // After every render, so that it is always the latest `read` that runs.
  useEffect(() => {
    if (!shown || done.current === returns) return;
    done.current = returns;
    read();
  });
}

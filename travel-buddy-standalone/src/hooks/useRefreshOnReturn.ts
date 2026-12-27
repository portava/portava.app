import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { NavigationContext } from '@react-navigation/native';
import { watchReturns } from './watchReturns.ts';

/**
 * What a list shows can be withdrawn while the app or the screen is away, so coming back
 * asks again. 'inactive' alone (a system dialog, Control Centre) is not leaving,
 * and a screen under another one waits until it is focused.
 *
 * A read that sends a position waits until it is known that it may still be sent (watchReturns).
 * One that sends none says so with `carriesPosition` false, and is not held up.
 */
export function useRefreshOnReturn(refreshIfStale: () => void, carriesPosition = true) {
  // The context, not a hook that requires it: sections also render outside a screen.
  const navigation = useContext(NavigationContext);
  // The newest one runs, also when it changed while the phone was being asked.
  const latest = useRef({ refreshIfStale, carriesPosition });
  useEffect(() => { latest.current = { refreshIfStale, carriesPosition }; }, [refreshIfStale, carriesPosition]);
  useEffect(() => {
    const returns = watchReturns(
      () => { if (navigation?.isFocused() ?? true) latest.current.refreshIfStale(); },
      () => latest.current.carriesPosition,
    );
    const unfocus = navigation?.addListener('focus', () => { if (returns.ready()) latest.current.refreshIfStale(); });
    return () => { returns.stop(); unfocus?.(); };
  }, [navigation]);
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
export function useReturns(carriesPosition = true): number {
  const readAt = useRef(0);
  const [returns, setReturns] = useState(0);
  useEffect(() => { readAt.current = Date.now(); }, []);
  useRefreshOnReturn(useCallback(() => {
    if (Date.now() - readAt.current < STALE_AFTER_MS) return;
    readAt.current = Date.now();
    setReturns((count) => count + 1);
  }, []), carriesPosition);
  return returns;
}

/** Calls `read` once for each return. While the list is not `shown`, the read waits until it is. */
export function useReadOnReturn(read: () => void, shown = true, carriesPosition = true) {
  const returns = useReturns(carriesPosition);
  const done = useRef(0);
  // After every render, so that it is always the latest `read` that runs.
  useEffect(() => {
    if (!shown || done.current === returns) return;
    done.current = returns;
    read();
  });
}

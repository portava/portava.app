import { useCallback, useEffect, useRef } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';

/**
 * Tells the page whether its list has left its top, so that the page can clear what floats over the list.
 * Used inside the list itself: a list that goes (a reload, an error, the map) says "at the top" on its way out,
 * because the next one starts there. Without a listener it gives nothing and the list is not asked for scroll events.
 */
export function useAwayFromTop(tell: ((away: boolean) => void) | undefined) {
  const latest = useRef(tell);
  useEffect(() => { latest.current = tell; }, [tell]);
  useEffect(() => () => latest.current?.(false), []);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => latest.current?.(e.nativeEvent.contentOffset.y > 8), []);
  return tell ? { onScroll, scrollEventThrottle: 64 } : null;
}

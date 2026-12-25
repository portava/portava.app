/**
 * For a button that leads to another screen: it goes there once per visit of the page. The second tap of a double tap
 * comes before the next render and would open the screen twice, so a ref remembers that the first one went. Coming back
 * to the page, or to the app from the phone's background, clears it.
 */
import { useCallback, useRef } from 'react';

import { usePrivateFocusEffect } from './usePrivateSurfaceKey.ts';

export function useOncePerVisit(): (go: () => void) => void {
  const gone = useRef(false);
  usePrivateFocusEffect(useCallback(() => { gone.current = false; return () => {}; }, []));
  return useCallback((go: () => void) => {
    if (gone.current) return;
    gone.current = true;
    go();
  }, []);
}

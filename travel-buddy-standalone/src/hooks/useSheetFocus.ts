import { useCallback, useRef } from 'react';
import type { Text } from 'react-native';
import { moveAccessibilityFocusTo } from '../platform/input-assistance/components/a11yFocus.ts';

/** Put screen reader focus on a sheet's title once it is on screen. When one
 * Modal replaces another, iOS returns focus to the control behind them both. */
export function useSheetFocus(onMove?: () => void) {
  const title = useRef<Text>(null);
  const onShow = useCallback(() => { onMove?.(); moveAccessibilityFocusTo(title.current); }, [onMove]);
  return { title, onShow };
}

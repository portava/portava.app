import React from 'react';
import { StatusBar, type StatusBarProps } from 'expo-status-bar';
import { useOnScreen } from '../../hooks/useIsOnScreen.ts';

/** The clock and battery in the colour one page needs, only while that page is in front. It stays mounted
 * under the pages opened from it, and its light clock used to stay on their light background. */
export function FrontStatusBar(props: StatusBarProps) {
  return useOnScreen() ? <StatusBar {...props} /> : null;
}

import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';

// Native state can still be null at startup while the focused view is visible.
function isForeground() {
  return AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
}

/** One subscription per grid. A mounted tab can be hidden by the viewer or
 * another tab even while the app itself is active. */
export function useInViewAutoplay(): boolean {
  const [focused, setFocused] = useState(false);
  const [foreground, setForeground] = useState(isForeground);

  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => setForeground(state === 'active'));
    setForeground(isForeground());
    return () => subscription.remove();
  }, []);

  return focused && foreground;
}

import { useCallback, useContext, useSyncExternalStore } from 'react';
import { NavigationContext } from '@react-navigation/native';

/** Ask, at the moment it matters, whether this component's screen is in front.
 * A covered screen stays mounted. True outside a navigator. */
export function useIsOnScreen(): () => boolean {
  const navigation = useContext(NavigationContext);
  return useCallback(() => navigation?.isFocused() ?? true, [navigation]);
}

/** The same for what is drawn: it changes when the screen is covered, and when it is in front again. */
export function useOnScreen(): boolean {
  const navigation = useContext(NavigationContext);
  const isOnScreen = useIsOnScreen();
  const watch = useCallback((changed: () => void) => {
    const focus = navigation?.addListener('focus', changed);
    const blur = navigation?.addListener('blur', changed);
    return () => { focus?.(); blur?.(); };
  }, [navigation]);
  return useSyncExternalStore(watch, isOnScreen, isOnScreen);
}

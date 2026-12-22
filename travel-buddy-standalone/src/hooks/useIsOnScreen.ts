import { useCallback, useContext } from 'react';
import { NavigationContext } from '@react-navigation/native';

/** Ask, at the moment it matters, whether this component's screen is in front.
 * A covered screen stays mounted. True outside a navigator. */
export function useIsOnScreen(): () => boolean {
  const navigation = useContext(NavigationContext);
  return useCallback(() => navigation?.isFocused() ?? true, [navigation]);
}

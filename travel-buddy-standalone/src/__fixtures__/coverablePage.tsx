import * as React from 'react';
import { NavigationContext } from '@react-navigation/native';

/** A page of a navigator for tests. `front(false)` puts another page in front of it, as a change of tab or a push does: it stays mounted. */
export function coverablePage(startsInFront = true) {
  let inFront = startsInFront;
  const listeners = { focus: new Set<() => void>(), blur: new Set<() => void>() };
  const navigation = {
    isFocused: () => inFront,
    addListener: (event: keyof typeof listeners, tell: () => void) => { listeners[event]?.add(tell); return () => { listeners[event]?.delete(tell); }; },
  };
  return {
    front(now: boolean) { inFront = now; [...listeners[now ? 'focus' : 'blur']].forEach((tell) => tell()); },
    Page: ({ children }: { children: React.ReactNode }) => <NavigationContext.Provider value={navigation as never}>{children}</NavigationContext.Provider>,
  };
}

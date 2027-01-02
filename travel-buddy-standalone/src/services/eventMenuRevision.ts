import { useSyncExternalStore } from 'react';

// Both menu surfaces read the same viewer's private hides. A returned screen
// can finish its next read before the previous screen's write settles. Retire
// just those reads, without retaining event IDs or resetting unrelated work.
let revision = 0;
const listeners = new Set<() => void>();
const snapshot = () => revision;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function invalidateEventMenus() {
  revision++;
  for (const listener of listeners) listener();
}

export function useEventMenuRevision() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

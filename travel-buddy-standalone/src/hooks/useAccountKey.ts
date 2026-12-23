import { useSyncExternalStore } from 'react';
import { onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';
import { currentAccountKey, onObservedLoginChange } from '../services/observedOwnerSnapshot.ts';

/** currentAccountKey() follows both: Discovery's viewer, and the observed login while that viewer is anonymous. */
function subscribe(changed: () => void): () => void {
  const stops = [onDiscoveryScopeChange(changed), onObservedLoginChange(changed)];
  return () => { for (const stop of stops) stop(); };
}

/** The account in use. It changes when somebody signs in or out, not when a token refresh fails. */
export const useAccountKey = (): string | undefined => useSyncExternalStore(subscribe, currentAccountKey);

import { useSyncExternalStore } from 'react';
import { onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';
import { currentAccountKey } from '../services/observedOwnerSnapshot.ts';

export function useAccountKey(): string | undefined {
  return useSyncExternalStore(onDiscoveryScopeChange, currentAccountKey, currentAccountKey);
}

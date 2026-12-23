import { useSyncExternalStore } from 'react';
import { onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';
import { currentAccountKey } from '../services/observedOwnerSnapshot.ts';

/** The account in use. It changes when somebody signs in or out, not when a token refresh fails. */
export const useAccountKey = (): string | undefined => useSyncExternalStore(onDiscoveryScopeChange, currentAccountKey);

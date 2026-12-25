import { useSyncExternalStore } from 'react';
import { useUnderShareSheet } from '../../../hooks/useUnderShareSheet.ts';
import { currentDiscoveryScope, onDiscoveryScopeChange } from '../../../services/discoveryViewerScope.ts';

function currentEpoch(): number {
  return currentDiscoveryScope().epoch;
}

export function useInputAccountEpoch(): number {
  return useUnderShareSheet(useSyncExternalStore(onDiscoveryScopeChange, currentEpoch, currentEpoch));
}

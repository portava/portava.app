import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { currentDiscoveryScope, onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';

/** Remount private screens on account, session or privacy-scope replacement. */
export function usePrivateSurfaceKey(): string {
  const [revision, setRevision] = useState(0);
  const owner = useRef(captureMessagingOwnerRequest());
  const scope = useSyncExternalStore(onDiscoveryScopeChange, () => {
    const value = currentDiscoveryScope();
    return `${value.viewer}:${value.epoch}`;
  });
  useEffect(() => {
    let mounted = true;
    const subscription = isSupabaseConfigured ? supabase.auth.onAuthStateChange(() => {
      // The observer must finish consuming the SDK event before comparing it.
      queueMicrotask(() => {
        if (!mounted || owner.current?.isCurrent()) return;
        owner.current = captureMessagingOwnerRequest();
        setRevision(value => value + 1);
      });
    }).data.subscription : null;
    return () => { mounted = false; subscription?.unsubscribe(); };
  }, []);
  return `${scope}:${revision}`;
}

/** Navigation focus can outlive a background transition. Retire the read
 * while hidden and recheck authorization once on return. Ignore transient
 * inactive states, including a system permission dialog. */
export function usePrivateFocusEffect(start: () => (reason: 'background' | 'blur') => void) {
  useFocusEffect(useCallback(() => {
    let stop = AppState.currentState === 'background' ? undefined : start();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'background') {
        stop?.('background');
        stop = undefined;
      } else if (state === 'active' && !stop) stop = start();
    });
    return () => { listener.remove(); stop?.('blur'); };
  }, [start]));
}

import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { currentDiscoveryScope, onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';
import { captureMessagingLogin, captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts'; import { useAccountKey } from './useAccountKey.ts'; import { useUnderShareSheet } from './useUnderShareSheet.ts';
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';

/** Remount private screens on account, session or privacy-scope replacement. `loginOnly`: not for the last, for a form that
 * must outlive a failed token refresh, which makes Discovery anonymous for a while. */
export function usePrivateSurfaceKey(loginOnly = false): string {
  const capture = loginOnly ? captureMessagingLogin : captureMessagingOwnerRequest, account = useAccountKey();
  const [revision, setRevision] = useState(0);
  const owner = useRef(capture());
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
        owner.current = capture();
        setRevision(value => value + 1);
      });
    }).data.subscription : null;
    return () => { mounted = false; subscription?.unsubscribe(); };
  }, []);
  return useUnderShareSheet(`${loginOnly ? account : scope}:${revision}`);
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

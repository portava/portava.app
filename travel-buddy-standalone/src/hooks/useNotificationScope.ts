import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { usePrivateSurfaceKey } from './usePrivateSurfaceKey.ts';
import { useSocialVersion, currentSocialVersion } from './useSocialVersion.ts';
import { notificationAccess, resumeNotifications, subscribeNotificationAccess } from '../services/notificationEvents.ts';

/** Includes the bell and stream above the navigation stack, so use app visibility, not route focus. */
export function useNotificationScope(filter = '') {
  const viewer = usePrivateSurfaceKey();
  const social = useSocialVersion();
  const access = useSyncExternalStore(subscribeNotificationAccess, notificationAccess);
  const [visibility, setVisibility] = useState(() => ({ revision: 0, active: AppState.currentState !== 'background' && AppState.currentState !== 'inactive' }));
  const current = useRef(visibility);
  useLayoutEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      const active = state === 'active';
      if (current.current.active === active) return;
      current.current = { active, revision: current.current.revision + 1 };
      setVisibility(current.current);
      if (active) resumeNotifications();
    });
    return () => sub.remove();
  }, []);
  const scope = useMemo(() => {
    const owner = captureMessagingOwnerRequest();
    const enabled = !!owner && visibility.active && !access.denied?.isCurrent();
    return {
      key: JSON.stringify([viewer, social, visibility.revision, filter]),
      owner, enabled, mounted: true,
      isCurrent() {
        return this.mounted && enabled && visibility === current.current && !!owner?.isCurrent()
          && access === notificationAccess() && social === currentSocialVersion();
      },
    };
  }, [viewer, social, access, visibility, filter]);
  useLayoutEffect(() => {
    scope.mounted = true;
    return () => { scope.mounted = false; };
  }, [scope]);
  return scope;
}

export type NotificationScope = ReturnType<typeof useNotificationScope>;

/** A new scope must render empty even before the new effect runs. */
export function useNotificationState<T>(scope: NotificationScope, initial: T) {
  'use no memo'; const [saved, setSaved] = useState({ scope, value: initial });
  const update = useCallback((fn: (prev: T) => T) => {
    if (!scope.isCurrent()) return;
    setSaved(prev => prev.scope === scope ? { scope, value: fn(prev.value) } : { scope, value: fn(initial) });
  }, [scope, initial]);
  return [saved.scope === scope && scope.isCurrent() ? saved.value : initial, update] as const;
}

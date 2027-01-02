import React, { createContext, useContext, useMemo, useState } from 'react';
import { usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { useMediaSurfaceActivity } from '../hooks/useMediaSurfaceActivity.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../services/discoveryViewerScope.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import type { OwnedApiContext } from '../services/ownedApiRequest.ts';
import type { CompassActiveReward, CompassFrontloadData } from '../services/compass.ts';
import { useSession } from './SessionContext.tsx';

interface CompassContextValue {
  session: OwnedApiContext | null;
  reward: CompassActiveReward | null;
  feedTier0: CompassFrontloadData | null;
  compassEnabled: boolean;
  setReward: (r: CompassActiveReward | null) => void;
  setFeedTier0: (f: CompassFrontloadData | null) => void;
}

const CompassCtx = createContext<CompassContextValue>({
  session: null, reward: null, feedTier0: null, compassEnabled: false,
  setReward: () => {}, setFeedTier0: () => {},
});

export function CompassProvider({ children }: { children: React.ReactNode }) {
  'use no memo'; const { isAuthed, userId } = useSession();
  const key = usePrivateSurfaceKey();
  const { active, isCurrent } = useMediaSurfaceActivity(() => {});
  // Keep the navigation tree mounted. Only the data owned by this session
  // survives, even in the render before the previous effects are cleaned up.
  const session = useMemo(() => {
    const scope = currentDiscoveryScope();
    const owner = captureMessagingOwnerRequest();
    if (!active || !isAuthed || !userId || scope.viewer !== `u:${userId}` || owner?.ownerId !== userId) return null;
    return { owner, isCurrent: () => owner.isCurrent() && isCurrent() && isCurrentDiscoveryScope(scope) };
  }, [active, isAuthed, userId, key, isCurrent]);
  const [snapshot, setSnapshot] = useState<Pick<CompassContextValue,'session'|'reward'|'feedTier0'>>({
    session, reward: null, feedTier0: null,
  });
  if (snapshot.session !== session) setSnapshot({session, reward: null, feedTier0: null});
  const setters = useMemo(() => {
    const update = (patch: Partial<Pick<CompassContextValue,'reward'|'feedTier0'>>) => {
      if (session?.isCurrent()) setSnapshot(previous => previous.session === session ? {...previous, ...patch} : previous);
    };
    return {
      setReward: (reward: CompassActiveReward | null) => update({reward}),
      setFeedTier0: (feedTier0: CompassFrontloadData | null) => update({feedTier0}),
    };
  }, [session]);
  const visible = snapshot.session === session && session?.isCurrent();
  const feedTier0 = visible ? snapshot.feedTier0 : null;
  return (
    <CompassCtx.Provider value={{ session, reward: visible ? snapshot.reward : null, feedTier0,
      compassEnabled: feedTier0?.compassEnabled === true, ...setters }}>
      {children}
    </CompassCtx.Provider>
  );
}

export function useCompassContext(): CompassContextValue {
  return useContext(CompassCtx);
}

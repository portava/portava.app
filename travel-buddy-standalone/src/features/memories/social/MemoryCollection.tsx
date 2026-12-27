import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Text } from 'react-native';
import { returnToPreviousScreen } from '../../../components/ui/RouteBackButton.tsx';
import { useSession } from '../../../context/SessionContext.tsx';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { currentSocialVersion, useSocialVersion } from '../../../hooks/useSocialVersion.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import type { MemoryDetailAccess } from '../../../services/memoryOwnerRequest.ts';
import { SmallButton } from '../../../components/ui/SmallButton.tsx';

type Content = (access: MemoryDetailAccess) => React.ReactNode;

/** The route may name a person or place from a previous login. Bind the entire
 * view, including the title and header actions, to the session that opened it. */
export function MemoryCollection({ children }: { children: Content }) {
  const { userId, loading } = useSession();
  const scope = usePrivateSurfaceKey();
  const social = useSocialVersion();
  const viewer = useMemo(captureMessagingOwnerRequest, [scope, userId, loading]);
  const openedBy = useRef<MessagingOwnerRequest | null>(null);
  if (loading) return null;
  if (viewer?.ownerId === userId && viewer?.isCurrent() && !openedBy.current) openedBy.current = viewer;
  if (!viewer?.isCurrent() || userId !== viewer.ownerId || openedBy.current?.ownerId !== userId
    || openedBy.current.sessionId !== viewer.sessionId) {
    return <SmallButton centered label="Go back and reopen Memories with your current account." onPress={() => returnToPreviousScreen('/(tabs)/passport')} />;
  }
  return <FocusedCollection key={JSON.stringify([scope, social])} viewer={viewer} social={social}>
    {children}
  </FocusedCollection>;
}

function FocusedCollection({ viewer, social, children }: {
  viewer: MessagingOwnerRequest; social: number; children: Content;
}) {
  'use no memo'; const active = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const [visit, setVisit] = useState<{ id: number; access: MemoryDetailAccess } | null>(null);
  useLayoutEffect(() => () => active.current?.abort(), []);
  usePrivateFocusEffect(useCallback(() => {
    const controller = new AbortController();
    active.current = controller;
    setVisit({ id: ++generation.current, access: {
      viewerId: viewer.ownerId, signal: controller.signal,
      isCurrent: () => !controller.signal.aborted && viewer.isCurrent() && currentSocialVersion() === social,
    } });
    return () => {
      controller.abort();
      setVisit(null);
    };
  }, [viewer, social]));
  return visit?.access.isCurrent()
    ? <React.Fragment key={visit.id}>{children(visit.access)}</React.Fragment>
    : null;
}

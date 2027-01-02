import React, { useCallback, useEffect, useRef } from 'react';
import { View, type ViewProps } from 'react-native';
import { useVisibleEvent } from '../../features/eventMenu/useVisibleEvent.ts'; import { useCardInView } from '../../hooks/useCardRecheck.ts';
import { discoveryViewKey, livePulseViewKey, isLivePulseSession, publishView, retireLivePulseView } from '../../services/pendingVisibleEvidence.ts';
import { fetchOwnedApi } from '../../services/ownedApiRequest.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';

type Props = ViewProps & {
  item: string;
  token?: string;
  session?: string | null;
  page?: object;
  onConfirmed?: () => void;
  surface?: 'discovery' | 'compass' | 'live_pulse';
};

export function VisibleRecommendation({ item, token, session = null, surface = 'discovery', page, onConfirmed, ...props }: Props) {
  const confirmation = useRef(onConfirmed);
  confirmation.current = onConfirmed;
  const binding = useRef<{ item: string; token: string; session: string | null; surface: string;
    owner: NonNullable<ReturnType<typeof captureMessagingOwnerRequest>> } | null>(null);
  const tokenShape = surface === 'compass' ? /^[A-Za-z0-9_-]{23,4096}$/ : /^[A-Za-z0-9_-]{22}$/;
  const validSession = surface !== 'live_pulse' || isLivePulseSession(session);
  const served = validSession && token && tokenShape.test(token) ? token : undefined;

  useEffect(() => {
    const owner = served ? captureMessagingOwnerRequest() : null;
    binding.current = owner && served ? { owner, item, token: served, session, surface } : null;
    return () => {
      if (surface === 'live_pulse' && owner && served && session) {
        retireLivePulseView(livePulseViewKey(item, served, session), owner);
      } else owner?.invalidate();
      binding.current = null;
    };
  }, [item, served, session, surface, page]);

  const publish = useCallback(async (id: string, recommendation: string) => {
    const current = binding.current;
    if (!current || current.item !== id || current.token !== recommendation || current.surface !== surface
        || current.session !== session || !current.owner.isCurrent()) throw new Error('Recommendation is no longer current');
    const send = async () => {
      const result = await fetchOwnedApi('/api/rank-events/visible', {
        owner: current.owner, method: 'POST',
        body: { item_id: id, recommendation_id: recommendation, session_id: session, surface },
      });
      return result.ok;
    };
    const key = surface === 'discovery' ? discoveryViewKey(id, recommendation)
      : surface === 'live_pulse' && session ? livePulseViewKey(id, recommendation, session) : null;
    const accepted = key ? await publishView(key, current.owner, send) : await send();
    if (!accepted) throw new Error('Visible recommendation could not be matched');
    if (binding.current === current && current.owner.isCurrent()) confirmation.current?.();
  }, [session, surface, page]);

  const ref = useVisibleEvent(item, served, publish); useCardInView(surface, item, ref);
  return <View {...props} collapsable={false} ref={ref} />;
}

export function VisibleProjectedRecommendation({ recommendation, children }: {
  recommendation?: { item: string; token: string };
  children: React.ReactNode;
}) {
  return recommendation
    ? <VisibleRecommendation {...recommendation}>{children}</VisibleRecommendation>
    : <>{children}</>;
}

import React, { useCallback, useEffect, useRef } from 'react';
import { View, type ViewProps } from 'react-native';
import { useVisibleEvent } from '../../features/eventMenu/useVisibleEvent.ts';
import { fetchOwnedApi } from '../../services/ownedApiRequest.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts'; import { trackVisibleReport } from '../../services/discoveryVisibleReceipts.ts';

type Props = ViewProps & {
  item: string;
  token?: string;
  session?: string | null;
  page?: object;
  onConfirmed?: () => void;
  surface?: 'discovery' | 'compass';
};

export function VisibleRecommendation({ item, token, session = null, surface = 'discovery', page, onConfirmed, ...props }: Props) {
  const confirmation = useRef(onConfirmed);
  confirmation.current = onConfirmed;
  const binding = useRef<{ item: string; token: string; session: string | null; surface: string;
    owner: NonNullable<ReturnType<typeof captureMessagingOwnerRequest>> } | null>(null);
  const tokenShape = surface === 'compass' ? /^[A-Za-z0-9_-]{23,4096}$/ : /^[A-Za-z0-9_-]{22}$/;
  const served = token && tokenShape.test(token) ? token : undefined;

  useEffect(() => {
    const owner = served ? captureMessagingOwnerRequest() : null;
    binding.current = owner && served ? { owner, item, token: served, session, surface } : null;
    return () => {
      owner?.invalidate();
      binding.current = null;
    };
  }, [item, served, session, surface, page]);

  const publish = useCallback(async (id: string, recommendation: string) => {
    const current = binding.current;
    if (!current || current.item !== id || current.token !== recommendation || current.surface !== surface
        || current.session !== session || !current.owner.isCurrent()) throw new Error('Recommendation is no longer current');
    const result = await trackVisibleReport(surface, recommendation, current.owner, fetchOwnedApi('/api/rank-events/visible', {
      owner: current.owner, method: 'POST',
      body: { item_id: id, recommendation_id: recommendation, session_id: session, surface },
    }));  // an outcome for this stamp waits for this report (credit needs a seen exposure)
    if (!result.ok) throw new Error('Visible recommendation could not be matched');
    if (binding.current === current && current.owner.isCurrent()) confirmation.current?.();
  }, [session, surface, page]);

  const ref = useVisibleEvent(item, served, publish);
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

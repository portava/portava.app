import { useCallback } from 'react';
import {
  postCompassFeedback,
  type CompassFeedbackAction,
} from '../../services/compass.ts';
import { currentDiscoveryScope } from '../../services/discoveryViewerScope.ts';
import { forgetStoredMap } from '../../services/forgetStoredMap.ts';

/** What the server keeps for good (compass/CompassFeedbackEngine.ts there), so that the place is on no list and not on the map. */
const FOR_GOOD: readonly CompassFeedbackAction[] = ['not_interested', 'hide_this', 'already_went'];

interface FeedbackOptions {
  recommendationId: string;
  servedItemId?: string;
  itemType:         string;
  category?:        string;
  topic?:           string;
  targetUserId?:    string;
}

interface UseCompassFeedbackResult {
  sendFeedback: (action: CompassFeedbackAction, opts: FeedbackOptions) => Promise<boolean>;
}

/**
 * Submit a feedback action for a Compass recommendation.
 * All submissions are fire-and-forget from the caller's perspective — errors
 * are swallowed so the optimistic UI update is not blocked.
 */
export function useCompassFeedback(session?: import('../../services/messagingOwnerRequest.ts').MessagingOwnerRequest): UseCompassFeedbackResult {
  const sendFeedback = useCallback(async (
    action: CompassFeedbackAction,
    opts: FeedbackOptions,
  ): Promise<boolean> => {
    const viewer = currentDiscoveryScope().viewer;
    const r = await postCompassFeedback({
      action,
      recommendationId: opts.recommendationId,
      servedItemId:     opts.servedItemId,
      itemType:         opts.itemType,
      category:         opts.category,
      topic:            opts.topic,
      targetUserId:     opts.targetUserId,
    }, session);
    if (r.ok && FOR_GOOD.includes(action)) forgetStoredMap(viewer);
    return r.ok;
  }, [session]);

  return { sendFeedback };
}

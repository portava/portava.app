import { useCallback } from 'react';
import {
  postCompassFeedback,
  type CompassFeedbackAction,
} from '../../services/compass.ts';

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
    const r = await postCompassFeedback({
      action,
      recommendationId: opts.recommendationId,
      servedItemId:     opts.servedItemId,
      itemType:         opts.itemType,
      category:         opts.category,
      topic:            opts.topic,
      targetUserId:     opts.targetUserId,
    }, session);
    return r.ok;
  }, [session]);

  return { sendFeedback };
}

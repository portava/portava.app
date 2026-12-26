/** After an objection was upheld and the trust event is dismissed: its limit goes, and the score is worked out again. Neither may
 * take the decision back, so a failure is logged. The maintenance run works the score out later as well. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '../../lib/logger.js';
import { liftCapsBySourceEvents } from './TrustCapService.js';
import { recalculateTrustScore } from './TrustScoreService.js';

export async function undoDismissedEvent(db: SupabaseClient, { userId, eventId, by }: { userId: string; eventId: string; by: string | null }): Promise<void> {
  try {
    if ((await liftCapsBySourceEvents(db, [eventId], by)).failed) logger.error({ userId, eventId }, 'an objection was upheld, and the limit of the score still stands');
    await recalculateTrustScore(db, userId);
  } catch (err) { logger.error({ err, userId, eventId }, 'an objection was upheld, and the score was not worked out again'); }
}

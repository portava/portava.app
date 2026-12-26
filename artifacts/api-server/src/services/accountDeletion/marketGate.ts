/** Two more questions before anything of an account is erased. Planning brief of 26 December 2026, questions 9 to 11.
 *
 *  1. Is everything about deleting confirmed for all five countries, and has the owner commanded it (market_activation.sql)?
 *     ACCOUNT_DELETION_ENABLED alone is not enough any more.
 *  2. Is there a child safety incident about this account that a trained person has not decided yet, or whose evidence is not
 *     preserved or not reported (child_safety.sql)? An ordinary open report holds nothing.
 *
 * Only `true` is a yes. A database that does not know the question has not got the lock, and then nothing is erased. The
 * database refuses the claim once more by itself for the second one. */
import { logger } from '../../lib/logger.js';
import { marketFeatureReady } from '../markets/activation.js';
import { usesRealRulings } from './approvedRulings.js';
import { CHILD_SAFETY_FIRST, MARKETS_UNCONFIRMED } from './erasureHolds.js';

export async function marketsRefuse(sc: any, userId: string): Promise<string | null> {
  if (!usesRealRulings()) return null;
  if (!await marketFeatureReady(sc, 'account_deletion')) return MARKETS_UNCONFIRMED;
  try {
    const { data, error } = await sc.rpc('child_safety_account_free', { p_user: userId });
    if (!error && data === true) return null;
    if (error) logger.error({ code: error.code }, 'account deletion: whether a safety check is open could not be read');
  } catch (err) { logger.error({ err }, 'account deletion: whether a safety check is open could not be read'); }
  return CHILD_SAFETY_FIRST;
}

/** Whether a feature of the five countries may start something new right now (lib/markets/requirements.ts, market_activation.sql).
 *
 * Two things have to be true at the same moment: the switch is on, and the database still says that everything is confirmed for
 * all five countries and that the owner's command stands. The database refuses to turn the switch on without the second, but a
 * proof can run out later. Whatever cannot be read is a no.
 *
 * Ending a restriction, answering an appeal and keeping evidence never ask this. They have to work also after a stop. */
import { readFlagState } from '../../lib/featureFlags.js';
import { logger } from '../../lib/logger.js';
import { FEATURE_FLAG, type Feature } from '../../lib/markets/requirements.js';

export type FeatureState = 'on' | 'off' | 'not_ready' | 'unknown';
export async function marketFeatureReady(sc: any, feature: Feature): Promise<boolean> {
  try {
    const { data, error } = await sc.rpc('market_feature_ready', { p_feature: feature });
    if (error) logger.warn({ feature, code: error.code }, 'five countries: the database did not say whether everything is confirmed');
    return !error && data === true;
  } catch (err) { logger.warn({ err, feature }, 'five countries: the database did not say whether everything is confirmed'); return false; }
}
export async function marketFeatureState(sc: any, feature: Feature): Promise<FeatureState> {
  const flag = FEATURE_FLAG[feature]; if (!flag) return await marketFeatureReady(sc, feature) ? 'on' : 'not_ready';
  const state = await readFlagState(sc, flag); if (state !== 'on') return state;
  return await marketFeatureReady(sc, feature) ? 'on' : 'not_ready';
}

/** Before somebody can be booked or paid in one of the five countries. Planning brief of 26 December 2026, page 1.
 *
 *  1. The country: everything about payments there is confirmed, the provider approved it in writing, and the owner commanded it.
 *  2. The Buddy: a person of the team checked that they may do every service they offer there (market_sellers.sql).
 *
 * Other countries are not asked here. They stay behind the locks they have. Whatever cannot be read is a no. */
import { logger } from '../../lib/logger.js';
import { toCountryCode } from '../../lib/countryCodes.js';
import { isMarket, MARKET, type Market } from '../../lib/markets/markets.js';
import { marketFeatureState } from './activation.js';

/** `country` can be what a Buddy typed about themselves: "th", " Th" and "Thailand" are Thailand. Text that nobody can read is a no. */
export async function marketLaunched(sc: any, country: unknown): Promise<boolean> {
  const code = toCountryCode(typeof country === 'string' ? country : null); if (code === null) return false;
  return !isMarket(code) || await marketFeatureState(sc, 'payments') === 'on';
}
/** `country`: where the Buddy works, as their Buddy page says it. */
export async function guideMayWork(sc: any, userId: string, country?: string | null): Promise<boolean> {
  try {
    let where = country;
    if (where === undefined) { const { data, error } = await sc.from('rent_buddy_profiles').select('country').eq('user_id', userId).maybeSingle(); if (error || !data) return false; where = data.country; }
    const market = toCountryCode(where); if (market === null) return false; if (!isMarket(market)) return true; // another country is not asked, and one that nobody can read is a no
    const { data, error } = await sc.rpc('guide_eligible', { p_user: userId, p_market: market });
    if (error) logger.error({ code: error.code, market }, 'five countries: whether a Buddy may work there could not be read'); return !error && data === true;
  } catch (err) { logger.error({ err }, 'five countries: whether a Buddy may work there could not be read'); return false; }
}
/** The bank route the brief names. In the Philippines InstaPay ends at 50,000 pesos, and more goes through PESONet. For the
 * provider's own answer see its agreement (requirement `provider_agreement`): this only says what to ask for. */
export const INSTAPAY_MOST_CENTAVOS = 50_000_00;
export function payoutRoute(market: Market, amountMinor: number, currency: string): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new Error('payoutRoute: a whole amount above zero');
  if (currency !== MARKET[market].currency) throw new Error(`payoutRoute: ${market} is paid in ${MARKET[market].currency}`);
  return market === 'PH' ? (amountMinor <= INSTAPAY_MOST_CENTAVOS ? 'InstaPay' : 'PESONet') : MARKET[market].payoutRoutes[0]!;
}

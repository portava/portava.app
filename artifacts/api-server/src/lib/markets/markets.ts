/** The five countries of the owner's planning brief of 26 December 2026 ("Payments and Data Protection").
 *
 * They are PLANNED launches. Nothing in this folder says that something is allowed. What a lawyer, a payment provider or
 * an authority has to confirm stands in requirements.ts, and the database keeps the proof (market_activation.sql). */
import { toCountryCode } from '../countryCodes.js';

export const MARKETS = ['US', 'VN', 'JP', 'PH', 'TH'] as const;
export type Market = (typeof MARKETS)[number];
export const isMarket = (value: unknown): value is Market => (MARKETS as readonly unknown[]).includes(value);

export interface MarketFacts {
  readonly name: string;
  /** Where a day begins and ends. For the United States: California, where the company is. */
  readonly timeZone: string;
  readonly currency: string;
  /** Places behind the point. VND and JPY have none. */
  readonly minorUnits: 0 | 2;
  /** The local bank route the brief names for a payout. */
  readonly payoutRoutes: readonly string[];
  readonly language: 'en' | 'vi' | 'ja' | 'fil' | 'th';
}
export const MARKET: Readonly<Record<Market, MarketFacts>> = Object.freeze({
  US: { name: 'United States', timeZone: 'America/Los_Angeles', currency: 'USD', minorUnits: 2, payoutRoutes: ['ACH'], language: 'en' },
  VN: { name: 'Vietnam', timeZone: 'Asia/Ho_Chi_Minh', currency: 'VND', minorUnits: 0, payoutRoutes: ['NAPAS'], language: 'vi' },
  JP: { name: 'Japan', timeZone: 'Asia/Tokyo', currency: 'JPY', minorUnits: 0, payoutRoutes: ['Zengin'], language: 'ja' },
  PH: { name: 'Philippines', timeZone: 'Asia/Manila', currency: 'PHP', minorUnits: 2, payoutRoutes: ['InstaPay', 'PESONet'], language: 'fil' },
  TH: { name: 'Thailand', timeZone: 'Asia/Bangkok', currency: 'THB', minorUnits: 2, payoutRoutes: ['PromptPay'], language: 'th' },
});

/** The market of a person: the country they gave. Null when it is none of the five or cannot be told, and then nothing that
 * depends on a country may happen to them. A guess, for example from an address on the network, is not made. */
export function marketOf(person: { country_code?: string | null; home_country?: string | null; country?: string | null } | null | undefined): Market | null {
  for (const said of [person?.country_code, person?.home_country, person?.country]) {
    if (!said || !String(said).trim()) continue;
    const code = toCountryCode(said);
    return isMarket(code) ? code : null; // the first one that is filled in counts, also when it is another country
  }
  return null;
}

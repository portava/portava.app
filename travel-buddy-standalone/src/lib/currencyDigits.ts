/** Amounts of money that are typed, stored and shown. The decimals of each currency stand in currencyTable.ts. */
import { asTyped, formatUsd, latinDigits } from '../i18n/index.ts';
import { currencyDigits } from './currencyTable.ts';

export { CURRENCY_DIGITS, currencyDigits } from './currencyTable.ts';

/** What was typed, in minor units, with a point or a comma before the decimals. Null where it is no amount of this currency. */
export function typedToMinor(text: string, currency: string): number | null {
  const digits = currencyDigits(currency), m = /^(\d{1,9})(?:[.,\u066b](\d+))?$/.exec(latinDigits(text).trim());
  return !m || (m[2]?.length ?? 0) > digits ? null : Number(m[1] + (m[2] ?? '').padEnd(digits, '0'));
}

/** A price in dollars as the pages write it: whole dollars without cents, and never "$12.5". */
export const dollarsText = (usd: number): string => formatUsd(Number(usd) % 1 ? Number(usd).toFixed(2) : usd);

/** Minor units as a person types them, for a field that already has an amount. */
export const minorToTyped = (minor: number, currency: string): string => {
  const digits = currencyDigits(currency), text = (minor / 10 ** digits).toFixed(digits);
  return asTyped(text, digits).slice(0, text.length); // "12,500" dinars: asTyped would add a zero, which typedToMinor refuses
};

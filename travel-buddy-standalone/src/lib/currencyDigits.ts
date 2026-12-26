/**
 * How many decimals an amount in whole minor units has: ISO 4217, the numbers the
 * server counts in (`minorUnitExponent`, artifacts/api-server/src/services/payments/
 * PaymentProvider.ts; a test holds the two tables together).
 *
 * Never ask Intl for it. Intl answers how prices are usually written, and that
 * depends on the device: for IDR an iPhone says 2 and a new browser 0, so what is typed
 * on one of them is read a hundred times wrong on the other.
 */
export const CURRENCY_DIGITS: Readonly<Record<string, number>> = {
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0,
  UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
  CLF: 4, UYW: 4,
};

/** The decimals of a currency by its three capital letters; two where the table does not name it. */
export function currencyDigits(currency: string): number {
  return Object.prototype.hasOwnProperty.call(CURRENCY_DIGITS, currency) ? CURRENCY_DIGITS[currency] : 2;
}

/** What was typed, in minor units, with a point or a comma before the decimals. Null where it is no amount of this currency. */
export function typedToMinor(text: string, currency: string): number | null {
  const digits = currencyDigits(currency), m = /^(\d{1,9})(?:[.,](\d+))?$/.exec(text.trim());
  return !m || (m[2]?.length ?? 0) > digits ? null : Number(m[1] + (m[2] ?? '').padEnd(digits, '0'));
}

/** A price in dollars as the pages write it: whole dollars without cents, and never "$12.5". */
export const dollarsText = (usd: number): string => `$${Number(usd) % 1 ? Number(usd).toFixed(2) : usd}`;

/** Minor units as a person types them, for a field that already has an amount. */
export const minorToTyped = (minor: number, currency: string): string => (minor / 10 ** currencyDigits(currency)).toFixed(currencyDigits(currency));

/** Minor units written as a price. The formatter is given the digits too: left to itself it would round some of them away. */
export function formatMinorUnits(minor: number, currency: string, locale?: string, currencyDisplay?: 'code'): string {
  const digits = currencyDigits(currency);
  return new Intl.NumberFormat(locale, {
    style: 'currency', currency, currencyDisplay, minimumFractionDigits: digits, maximumFractionDigits: digits,
  }).format(minor / 10 ** digits);
}

import { latinDigits } from '../i18n/typedNumbers.ts';

/**
 * A number as a person types it, in any digits. The keypad of a phone has either a point or a comma before the decimals, depending on
 * the region it is set to, so both count. `parseFloat` stops at the comma: a price of 12,50 became 12.
 *
 * Null for anything else, and also for more decimals than there can be: "1,250" may mean 1250 as well as 1.25.
 */
export function typedNumber(text: string, decimals = 2): number | null {
  const typed = /^(\d+)(?:[.,\u066b](\d*))?$/.exec(latinDigits(text).trim());
  return !typed || (typed[2]?.length ?? 0) > decimals ? null : Number(`${typed[1]}.${typed[2] || 0}`);
}

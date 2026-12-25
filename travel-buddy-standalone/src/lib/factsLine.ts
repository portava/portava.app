import { appLocale, isRTL, isolate } from '../i18n/index.ts';

/** An invisible letter that runs right to left. Without it an Arabic line that starts with a Latin name would run the other way. */
const RTL_MARK = '\u200F';

function joined(parts: readonly (string | null | undefined | false)[], sign: string): string {
  const shown = parts.filter((part): part is string => !!part);
  return isRTL() && shown.length > 0 ? `${RTL_MARK}${shown.map(isolate).join(sign)}` : shown.join(sign);
}

/** Short facts in one line, without the empty ones: "Da Nang · city · 3h". */
export const factsLine = (...facts: readonly (string | null | undefined | false)[]): string => joined(facts, ' · ');

/** Things behind a label: "SIM card, night market". Inside a sentence formatList() says "a, b and c". */
export const commaList = (items: readonly string[]): string => joined(items, appLocale() === 'ar' ? '، ' : appLocale() === 'zh' ? '、' : ', ');

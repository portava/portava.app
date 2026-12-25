import { appLocale, isolate, isRTL } from '../../i18n/index.ts';

type Fact = string | null | undefined | false;
const shown = (facts: readonly Fact[]): string[] => facts.filter((fact): fact is string => !!fact);

/**
 * Facts in a row, without the empty ones: "Hanoi · Vietnam · Jun 2026". A line that starts with a foreign name runs left
 * to right as a whole, so in Arabic it gets an invisible mark in front and each fact keeps a direction of its own.
 */
export const factLine = (...facts: Fact[]): string =>
  isRTL() && shown(facts).length > 1 ? `\u200F${shown(facts).map(isolate).join(' · ')}` : shown(facts).join(' · ');

/** Short names in a row with the reader's own comma: "Slow travel, Food". For a sentence there is formatList(). */
export const commaList = (names: readonly Fact[]): string =>
  isRTL() && shown(names).length > 1 ? `\u200F${shown(names).map(isolate).join('، ')}` : shown(names).join(appLocale() === 'zh' ? '、' : ', ');

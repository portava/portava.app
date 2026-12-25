import type { AppLocale } from './locales.ts';

export type PluralForm = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

/**
 * CLDR cardinal rules. Written out because the phone's JavaScript engine (Hermes) has no Intl.PluralRules;
 * __tests__/core.test.ts compares them with Node's.
 */
const RULES: Record<AppLocale, { forms: readonly PluralForm[]; pick: (n: number) => PluralForm }> = {
  en: { forms: ['one', 'other'], pick: (n) => (n === 1 ? 'one' : 'other') }, es: { forms: ['one', 'other'], pick: (n) => (n === 1 ? 'one' : 'other') }, pt: { forms: ['one', 'other'], pick: (n) => (n < 2 ? 'one' : 'other') }, fr: { forms: ['one', 'other'], pick: (n) => (n < 2 ? 'one' : 'other') }, // these three say "1 millón de fotos" with a form of its own (many): no text of ours counts that far
  vi: { forms: ['other'], pick: () => 'other' }, ko: { forms: ['other'], pick: () => 'other' }, zh: { forms: ['other'], pick: () => 'other' }, ja: { forms: ['other'], pick: () => 'other' }, th: { forms: ['other'], pick: () => 'other' },
  ar: {
    forms: ['zero', 'one', 'two', 'few', 'many', 'other'],
    pick: (n) => {
      if (n === 0) return 'zero';
      if (n === 1) return 'one';
      if (n === 2) return 'two';
      if (!Number.isInteger(n)) return 'other';
      const rest = n % 100;
      if (rest >= 3 && rest <= 10) return 'few';
      return rest >= 11 ? 'many' : 'other';
    },
  },
};

export const pluralForms = (locale: AppLocale): readonly PluralForm[] => RULES[locale].forms;
export const pluralForm = (locale: AppLocale, count: number): PluralForm => RULES[locale].pick(Math.abs(count));

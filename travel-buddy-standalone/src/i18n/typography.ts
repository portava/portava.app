import { appLocale } from './core.ts';

/**
 * The app's type was drawn for English: tight lines, letters pushed apart or together, and Courier for the stamp
 * look. In other scripts that damages the words, so it is adjusted for the whole app in one place:
 *  - Arabic letters are joined; any letterSpacing tears them apart. And Arabic has no italics: a slanted line leans
 *    against its reading direction, and its first letter is cut off at the edge.
 *  - Korean, Chinese and Japanese signs stand in squares of one size: space between them, or less than none, breaks a word apart,
 *    and there are no italics either. A sign fills its whole height, so lines need more air between them. Thai is alike: its vowels sit on the letter before.
 *  - Courier has none of these and only part of the Vietnamese letters; the phone would mix two fonts in one word. Spanish, Portuguese and French it has.
 *  - Marks above and below the letters (É, Ế, ệ, إِ) need a taller line than 1.1 times the size, and Thai stacks two of them above a letter (ที่).
 * English styles come back untouched, as the same object.
 */
const LINE = { vi: 1.3, ar: 1.4, ko: 1.4, zh: 1.4, es: 1.2, pt: 1.2, fr: 1.2, ja: 1.4, th: 1.5 } as const;

export function readableStyle<T>(style: T): T {
  const locale = appLocale();
  if (locale === 'en' || style === null || typeof style !== 'object') return style;
  const { fontFamily, fontSize, fontStyle, lineHeight, letterSpacing } = style as { [key: string]: unknown };
  const next = { ...style } as { [key: string]: unknown }, western = /^(es|pt|fr)$/.test(locale), latin = western || locale === 'vi';
  if (!latin && letterSpacing !== undefined) delete next.letterSpacing;
  if (!latin && fontStyle === 'italic') delete next.fontStyle;
  if (!western && fontFamily === 'Courier') delete next.fontFamily;
  if (typeof fontSize === 'number' && typeof lineHeight === 'number') next.lineHeight = Math.max(lineHeight, Math.ceil(fontSize * LINE[locale]));
  return next as T;
}

/** For boot.ts, before any screen module makes its styles. */
export function installReadableStyles(sheet: { create: unknown }): void {
  if (appLocale() === 'en') return;
  const create = sheet.create as (styles: Record<string, unknown>) => unknown;
  sheet.create = (styles: Record<string, unknown>) =>
    create(Object.fromEntries(Object.entries(styles).map(([name, style]) => [name, readableStyle(style)])));
}

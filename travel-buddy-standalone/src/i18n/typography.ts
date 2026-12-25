import { appLocale } from './core.ts';

/**
 * The app's type was drawn for English: tight lines, letters pushed apart or together, and Courier for the stamp
 * look. In other scripts that damages the words, so it is adjusted for the whole app in one place:
 *  - Arabic letters are joined; any letterSpacing tears them apart. And Arabic has no italics: a slanted line leans
 *    against its reading direction, and its first letter is cut off at the edge.
 *  - Korean and Chinese signs stand in squares of one size: space between them, or less than none, breaks a word apart, and
 *    there are no italics either. A sign fills its whole height, so lines need more air between them.
 *  - Courier has no Arabic, Korean or Chinese and only part of the Vietnamese letters; the phone would mix two fonts in one word.
 *  - Marks above and below the letters (Ế, ệ, إِ) need a taller line than 1.1 times the size.
 * English styles come back untouched, as the same object.
 */
const LINE = { vi: 1.3, ar: 1.4, ko: 1.4, zh: 1.4 } as const;

export function readableStyle<T>(style: T): T {
  const locale = appLocale();
  if (locale === 'en' || style === null || typeof style !== 'object') return style;
  const { fontFamily, fontSize, fontStyle, lineHeight, letterSpacing } = style as { [key: string]: unknown };
  const next = { ...style } as { [key: string]: unknown };
  if (locale !== 'vi' && letterSpacing !== undefined) delete next.letterSpacing;
  if (locale !== 'vi' && fontStyle === 'italic') delete next.fontStyle;
  if (fontFamily === 'Courier') delete next.fontFamily;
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

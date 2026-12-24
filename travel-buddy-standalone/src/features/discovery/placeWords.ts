/**
 * A stored word on a place (its kind, a tag) as the reader should see it. The word itself stays what filters and
 * icons compare; the server sends its translations beside it in `words`, for readers of another language only.
 */
export function placeWord(place: { words?: Record<string, string> }, word: string): string {
  return place.words?.[word] ?? word;
}

/** What kind of place it is. A place without `words` (an older answer kept on the phone) still gets our own words. */
export function placeKind(place: { type?: string | null; category: string; words?: Record<string, string> }): string {
  const kind = place.type ?? place.category;
  return place.words?.[kind] ?? (appLocale() === 'en' ? kind : codeText(kind));
}

/** A code on a chip of its own, such as a category or an amenity. */
export const chipWord = (code: string): string => (appLocale() === 'en' ? codeText(code) : codeLabel(code));

/** Style for all of these: English writes "Coffee Shop", other languages have no capitals inside a name. */
export const wordCase = appLocale() === 'en' ? 'capitalize' as const : 'none' as const;

import { appLocale, codeLabel, codeText } from '../../i18n/index.ts';

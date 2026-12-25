import { translationOf } from './core.ts';

/**
 * Words for a value the server stores or sends: a status, a category, a reason, an interest. codeText('in_review')
 * is "in review", and codeText('Street food') stays "Street food"; in another language both are looked up in the
 * `codes` language file under in_review and street_food. The list is open, because a newer server may send a value
 * this version has never heard of: that one is shown in its own words instead of not at all.
 *
 * The value itself never changes: compare it, store it and send it as it is, and call this only to show it.
 * Not for text that people wrote, for names, or for time zones. Countries have countryName().
 */
export function codeText(code: string): string {
  return translationOf('codes', codeKey(code)) ?? code.replace(/_/g, ' ');
}

/** The key of a value in the `codes` language file. "Food & Drinks" and the same as a slug, "food_&_drinks", are one. */
export const codeKey = (code: string): string => code.trim().replace(/[\W_]+/g, '_').toLowerCase();

/** codeText for the start of a line or a label. */
export function codeLabel(code: string): string {
  const text = codeText(code);
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

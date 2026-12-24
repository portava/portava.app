/** Small wordings that several cards of a trip share. No React here: node tests and the API server's tests load it. */
import { appLocale, isolate, tr } from '../../../i18n/index.ts';

/**
 * What a request that got no answer says of itself, for a sentence like "Couldn't load notes ({detail})". The phone's
 * network layer throws a TypeError and writes it in English, so the other languages say it in their own words. What
 * our own code throws is in the person's language already.
 */
export function noAnswerText(error: unknown): string {
  const { message, name } = (error ?? {}) as { message?: unknown; name?: unknown };
  const fromThePhone = error instanceof TypeError || name === 'AbortError';
  return message == null || (fromThePhone && appLocale() !== 'en') ? tr('itinerary.networkError') : String(message);
}

/** "a, b, c", for a list behind a colon or in brackets. In a sentence formatList() puts an "and" before the last one. */
export const listed = (items: readonly string[]): string => items.map((item) => isolate(item)).join(tr('itinerary.listComma'));

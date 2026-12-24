import { appLocale, NO_CONNECTION, tr } from '../../../i18n/index.ts';

/** Letters that no sentence of ours in that language is without. */
const OWN_LETTERS: Partial<Record<ReturnType<typeof appLocale>, RegExp>> = { vi: /[\u00c0-\u1ef9]/, ar: /[\u0600-\u06ff]/ };

/**
 * What a failed request may tell the person. Our own errors carry their words in the person's language. The phone's
 * ("Network request failed", "JSON Parse error: …", "database is locked") are English on every phone, so in the other
 * languages they count as no words at all, and the screen says its own sentence instead. That there is no connection is said.
 */
export function failureWords(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const own = OWN_LETTERS[appLocale()];
  if (own && NO_CONNECTION.test(error.message)) return tr('ui.networkRequestFailed');
  return !own || own.test(error.message) ? error.message : undefined;
}

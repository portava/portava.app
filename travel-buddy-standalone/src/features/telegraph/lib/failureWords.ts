import { appLocale, inOwnLanguage, NO_CONNECTION, tr } from '../../../i18n/index.ts';

/**
 * What a failed request may tell the person. Our own errors carry their words in the person's language. The phone's
 * ("Network request failed", "JSON Parse error: …", "database is locked") are English on every phone, so in the other
 * languages they count as no words at all, and the screen says its own sentence instead. That there is no connection is said.
 */
export function failureWords(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  if (appLocale() !== 'en' && NO_CONNECTION.test(error.message)) return tr('ui.networkRequestFailed');
  return inOwnLanguage(error.message) ? error.message : undefined;
}

import { appLocale } from './core.ts';

/**
 * What an Error says, for the screen. Our own errors and the server's refusals are in the reader's language; what the
 * phone, the browser or a library writes ("JSON Parse error …") is English. Outside of English that one is left out, and
 * `otherwise` says it, as for anything that is no Error.
 */
const LETTERS_OF_ITS_OWN = { vi: /[^\x00-\x7f]/, ar: /[\u0600-\u06ff]/ } as const;

export function errorText(error: unknown, otherwise: string): string {
  if (!(error instanceof Error)) return otherwise;
  const locale = appLocale();
  return locale === 'en' || LETTERS_OF_ITS_OWN[locale].test(error.message) ? error.message : otherwise;
}

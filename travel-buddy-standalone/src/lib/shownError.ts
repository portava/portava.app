/**
 * shownError — the words of a failure, for the screen.
 *
 * Our services throw sentences in the person's language, and those are shown as they are. What the phone itself
 * throws ("Network request failed", "Location is not readable") is English on every phone. English shows it, as it
 * always has; the other languages say in their own words that there is no connection, or the caller's sentence.
 */
import { appLocale, tr } from '../i18n/index.ts';

// Letters that no sentence of ours in that language is without.
const OWN_LETTERS: Partial<Record<ReturnType<typeof appLocale>, RegExp>> = { vi: /[^\x00-\x7f]/, ar: /[\u0600-\u06ff]/ };
const NO_CONNECTION = /network request (failed|timed out)|failed to fetch|load failed|unable to resolve host|failed to connect|connection (abort|reset)|^timeout$/i;

/** `otherwise` is the caller's sentence for a failure without words of its own. */
export function shownError(error: unknown, otherwise: string): string {
  const message = error instanceof Error ? error.message : otherwise;
  const own = OWN_LETTERS[appLocale()];
  if (!own || own.test(message)) return message;
  return NO_CONNECTION.test(message) ? tr('common.checkConnectionTryAgain') : otherwise;
}

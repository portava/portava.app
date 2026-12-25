/**
 * shownError — the words of a failure, for the screen.
 *
 * Our services throw sentences in the person's language, and those are shown as they are. What the phone itself
 * throws ("Network request failed", "Location is not readable") is English on every phone. English shows it, as it
 * always has; the other languages say in their own words that there is no connection, or the caller's sentence.
 */
import { appLocale, inOwnLanguage, tr } from '../i18n/index.ts';

// What the phone, the browser or a library says when no answer came.
const NO_CONNECTION = /network request (failed|timed out)|failed to fetch|load failed|unable to resolve host|failed to connect|connection (abort|reset)|^timeout$/i;

/** `otherwise` is the caller's sentence for a failure without words of its own. */
export function shownError(error: unknown, otherwise: string): string {
  const message = error instanceof Error ? error.message : otherwise;
  if (appLocale() === 'en' || inOwnLanguage(message)) return message;
  return NO_CONNECTION.test(message) ? tr('ui.networkRequestFailed') : otherwise;
}

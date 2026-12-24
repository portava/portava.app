import { appLocale, tr } from '../i18n/index.ts';

const NO_ANSWER = /network request (failed|timed out)|failed to fetch|networkerror|load failed|offline/i;

/**
 * What a person reads when a request threw instead of answering.
 *
 * Our own errors are thrown with a sentence in the person's language. What the phone, the browser or a library throws
 * ("Network request failed", "JSON Parse error: …") is English everywhere: English keeps showing it, and the other
 * languages get a sentence of ours.
 */
export function thrownMessage(error: unknown): string {
  const { message, name, code } = (error ?? {}) as { message?: unknown; name?: unknown; code?: unknown };
  if (typeof message !== 'string' || !message) return tr('common.networkError');
  if (appLocale() === 'en') return message;
  if (NO_ANSWER.test(message)) return tr('common.networkErrorPleaseTryAgain');
  return name === 'Error' && code === undefined ? message : tr('common.somethingWentWrongPleaseTryAgain');
}

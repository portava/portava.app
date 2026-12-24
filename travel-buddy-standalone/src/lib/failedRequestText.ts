import { appLocale, tr } from '../i18n/index.ts';

/** What a phone or a browser calls a request that never got an answer. */
const NO_CONNECTION = /^(network request (failed|timed out)|failed to fetch|fetch failed|load failed|networkerror\b.*)\.?$/i;

/**
 * What a request that threw says to a person. Our own errors are in their language already. The phone writes its few
 * messages ("Network request failed", "Unexpected token <") in English on every phone: English shows them as they are,
 * and in another language they become "Network error" in that language.
 */
export function failedRequestText(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  const phoneSays = error instanceof TypeError || error instanceof SyntaxError || NO_CONNECTION.test(message);
  return !message || (phoneSays && appLocale() !== 'en') ? tr('common.networkError') : message;
}

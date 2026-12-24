import { appLocale, tr } from '../i18n/index.ts';

// What the phone and the browser say, in English for everybody: fetch() without a connection, and an answer that is no
// JSON (the page of a proxy, for example).
const NO_CONNECTION = /^(?:TypeError: )?(?:Network request (?:failed|timed out)|Failed to fetch|Load failed|NetworkError when .*)\.?$/i;
const NOT_READABLE = /^(?:SyntaxError: )?(?:JSON Parse error|Unexpected token|Unexpected end of JSON|Unexpected non-whitespace)/i;

/**
 * The words of a failure as a screen shows them. What the server and this app say is in the person's language already;
 * only those of the machine would stand there in English.
 */
export function failureWords(said: string): string {
  if (appLocale() === 'en') return said;
  if (NO_CONNECTION.test(said)) return tr('common.networkErrorPleaseTryAgain');
  return NOT_READABLE.test(said) ? tr('common.somethingWentWrongPleaseTryAgain') : said;
}

/** The same for a failure that becomes a part of our own sentence, which has its own full stop. */
export const failureDetail = (said: string): string => failureWords(said).replace(/\.$/, '');

import { appLocale, messageTemplate, tr, withoutMarks } from './core.ts'; import { en } from './catalogs/en/index.ts';

/**
 * What an Error says, for the screen. Our own errors and the server's refusals are in the reader's language; what the
 * phone, the browser or a library writes ("JSON Parse error …") is English. Outside of English that one is left out, and
 * `otherwise` says it, as for anything that is no Error. Only that there is no connection is said in words of ours: a screen
 * adds "Check your connection" to its own sentence then (lib/errorCopy.ts).
 */
export const NO_CONNECTION = /^(?:TypeError: )?(?:network request (?:failed|timed out)|failed to fetch|load failed|networkerror\b.*)\.?$/i;
const LETTERS_OF_ITS_OWN = { vi: /[\u00c0-\u1ef9]/, ar: /[\u0600-\u06ff]/ } as const;

export function errorText(error: unknown, otherwise: string): string {
  if (!(error instanceof Error)) return otherwise;
  const locale = appLocale();
  if (locale === 'en' || LETTERS_OF_ITS_OWN[locale].test(error.message)) return error.message;
  return NO_CONNECTION.test(error.message) ? tr('ui.networkRequestFailed') : otherwise;
}

/**
 * A text of ours as the English file writes it, so that a rule about failures (lib/errorCopy.ts) judges it the same in every
 * language: "Lỗi mạng" is "Network error". Several when they share one translation; any other text comes back as it is.
 */
export function inEnglish(text: string): readonly string[] {
  const locale = appLocale();
  if (locale === 'en') return [text];
  let known = englishOf.get(locale);
  if (!known) {
    englishOf.set(locale, known = new Map<string, string[]>());
    for (const [ns, entries] of Object.entries(en)) for (const [name, english] of Object.entries(entries as Record<string, unknown>)) {
      if (typeof english !== 'string' || english.includes('{')) continue;
      const said = bare(messageTemplate(`${ns}.${name}`, 0)), same = known.get(said);
      if (same) same.push(english); else known.set(said, [english]);
    }
  }
  return known.get(bare(text)) ?? [text];
}
const englishOf = new Map<string, Map<string, string[]>>();
const bare = (text: string): string => withoutMarks(text).trim().replace(/\.$/, '');

/** "Check your connection", or that it broke. Not "Your Circle" and not "could not connect", which are the same words in Vietnamese and Arabic. */
export const NAMES_CONNECTION = /\bconnection\b|kiểm tra (?:lại )?kết nối|có kết nối|kết nối (?:đã )?bị|التحقق من (?:ال)?اتصال|انقطع الاتصال|توفّ?ر الاتصال/i;
/** "Please try again." behind the last sentence, in the languages of the app; $1 is the end of the sentence in front of it. */
export const TRY_AGAIN_AT_END = new RegExp('(^|[.!?…؟]\\s+)(?:' + [
  '(?:please )?try again(?: later| in a moment| in a few minutes)?', '(?:vui lòng |hãy )?thử lại(?: sau(?: giây lát| ít phút)?)?',
  '(?:يُرجى )?(?:إعادة المحاولة|المحاولة (?:مجددًا|مرة أخرى))(?: لاحقًا| بعد لحظات| بعد قليل)?',
].join('|') + ')[.!]?$', 'i');

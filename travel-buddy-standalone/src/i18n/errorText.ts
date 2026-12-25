import { appLocale, messageTemplate, tr, withoutMarks } from './core.ts'; import { en } from './catalogs/en/index.ts'; import { SMALL_WORDS, TRY_AGAIN } from './errorWords.ts';

/**
 * What an Error says, for the screen. Our own errors and the server's refusals are in the reader's language; what the
 * phone, the browser or a library writes ("JSON Parse error …") is English. Outside of English that one is left out, and
 * `otherwise` says it, as for anything that is no Error. Only that there is no connection is said in words of ours: a screen
 * adds "Check your connection" to its own sentence then (lib/errorCopy.ts).
 */
export const NO_CONNECTION = /^(?:TypeError: )?(?:network request (?:failed|timed out)|failed to fetch|load failed|networkerror\b.*)\.?$/i;
export const LETTERS_OF_ITS_OWN = { vi: /[\u00c0-\u1ef9]/, ar: /[\u0600-\u06ff]/, ko: /[\uac00-\ud7a3]/, zh: /[\u4e00-\u9fff]/, ja: /[\u3041-\u30ff\u4e00-\u9fff]/, th: /[\u0e01-\u0e5b]/, ...SMALL_WORDS }; // no sentence of ours in that language is without one

export function errorText(error: unknown, otherwise: string): string {
  if (!(error instanceof Error)) return otherwise;
  const locale = appLocale();
  if (locale === 'en' || inOwnLanguage(error.message)) return error.message;
  return NO_CONNECTION.test(error.message) ? tr('ui.networkRequestFailed') : otherwise;
}

/**
 * A text of ours as the English file writes it, so that a rule about failures (lib/errorCopy.ts) judges it the same in every
 * language: "Lỗi mạng" is "Network error". Several when they share one translation; any other text comes back as it is.
 */
export function inEnglish(text: string): readonly string[] {
  const locale = appLocale();
  if (locale === 'en') return [text];
  return englishTexts().get(bare(text)) ?? [text];
}
/** Whether a text is in the app's language, and not in the English of a phone or a library. "Annulé" alone is known from the language files. */
export function inOwnLanguage(text: string): boolean {
  const locale = appLocale();
  const known = locale === 'en' ? undefined : englishTexts().get(bare(text));
  return locale === 'en' || LETTERS_OF_ITS_OWN[locale].test(text) || (!!known && !known.some((english) => bare(english) === bare(text)));
}
function englishTexts(): ReadonlyMap<string, readonly string[]> {
  const locale = appLocale();
  let known = englishOf.get(locale);
  if (!known) {
    englishOf.set(locale, known = new Map<string, string[]>());
    for (const [ns, entries] of Object.entries(en)) for (const [name, english] of Object.entries(entries as Record<string, unknown>)) {
      if (typeof english !== 'string' || english.includes('{')) continue;
      const said = bare(messageTemplate(`${ns}.${name}`, 0)), same = known.get(said);
      if (same) same.push(english); else known.set(said, [english]);
    }
  }
  return known;
}
const englishOf = new Map<string, Map<string, string[]>>();
const bare = (text: string): string => withoutMarks(text).trim().replace(/[.。]$/, '');

/** "Check your connection", or that it broke. Not "Your Circle" and not "could not connect", which are the same words in Vietnamese and Arabic; nor a call that could not be connected. */
export const NAMES_CONNECTION = /\bconnection\b|kiểm tra (?:lại )?kết nối|có kết nối|kết nối (?:đã )?bị|التحقق من (?:ال)?اتصال|انقطع الاتصال|توفّ?ر الاتصال|(?:인터넷|네트워크) 연결|연결(?:을|과| 상태)[^.!?]{0,16}확인|연결이 끊겼(?:어요|습니다)|网络连接|检查[^。！？，]{0,6}(?:连接|网络)|连接(?:已|意外)?(?:中断|断开)|conexión a internet|(?:comprueba|revisa|verifica)[^.!?]{0,16}conexión|conexión (?:se )?(?:ha )?(?:perdid|cort|interrump)|interrumpió la conexión|(?:no tienes|tengas) conexión|conexão (?:com a|de) internet|(?:verifique|confira)[^.!?]{0,20}conexão|tiver conexão|conexão (?:foi )?(?:caiu|perdida|interrompida)|connexion (?:à )?internet|vérifie[rz][^.!?]{0,16}connexion(?! (?:au|à votre) compte)|aurez une connexion|connexion (?:a été )?(?:perdue|coupée|interrompue)|(?:インターネット|ネットワーク)(?:に|の)?接続|接続[^。]{0,16}確認|接続が(?:切|途切|中断|不安定|戻)|接続できるとき|ตรวจสอบ[^ ]{0,16}การเชื่อมต่อ|(?:การเชื่อมต่อ|เชื่อมต่อ)อินเทอร์เน็ต|การเชื่อมต่อ(?:ขาด|หลุด|ถูกตัด|ของคุณไม่เสถียร)|มีการเชื่อมต่อ/i;
/** "Please try again." behind the last sentence, in the languages of the app; $1 is the end of the sentence in front of it. */
export const TRY_AGAIN_AT_END = new RegExp('(^|[.!?…؟]\\s+|[。！？…，；]\\s*|[\\u0e01-\\u0e5b\\w"”’)]\\s+(?=(?:โปรด|กรุณา)?ลอง))(?:' + [ // Thai ends a sentence with a space alone
  '(?:please )?try again(?: later| in a moment| in a few minutes)?', '(?:vui lòng |hãy )?thử lại(?: sau(?: giây lát| ít phút)?)?',
  '(?:يُرجى )?(?:إعادة المحاولة|المحاولة (?:مجددًا|مرة أخرى))(?: لاحقًا| بعد لحظات| بعد قليل)?',
  '(?:(?:잠시|조금|몇 분) (?:후|뒤)(?:에)? |나중에 )?다시 (?:한번 )?시도(?:해 ?(?:주세요|보세요)|하세요|하기)?', '(?:，?然后)?请?(?:稍后|稍候|过一会儿|过几分钟)?(?:再?重试|再试)(?:一次|一下)?', ...TRY_AGAIN,
].join('|') + ')[.!。！]?$', 'i');

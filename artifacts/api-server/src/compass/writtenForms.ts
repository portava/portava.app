/**
 * One spelling for a text before a list of words is held against it, for Spanish, Portuguese, French, Japanese and Thai.
 *
 * These lists look for a claim, a request or something private, so a word must be found however it was typed: without
 * its accents, with a straight or a curved apostrophe, in wide or narrow Japanese signs, with Thai digits. What comes
 * out is for comparing only, never to be shown.
 */

/** Spanish, Portuguese, French. A space that does not break a line is a space. */
export const plainLatin = (text: string): string => text.normalize("NFC").replace(/[’‘ʼ´`]/g, "'").replace(/[\u00A0\u202F\u2007\u2009]/g, " ").replace(/\u00AD/g, "");

/** Letters and digits of one width: "１８：００" is "18:00", "ｵｰﾌﾟﾝ" is "オープン", and one wave for "from … to". */
export const plainJapanese = (text: string): string => text.normalize("NFKC").replace(/[〜∼～]/g, "~").replace(/[‐‑‒–—−](?=\s*\d)/g, "-");

const THAI_DIGITS = /[๐-๙]/g;
/** Digits 0-9, no invisible word breaks, "ำ" and "แ" as one letter however they were typed. */
export const plainThai = (text: string): string => text.normalize("NFC").replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").replace(/\u00A0/g, " ")
  .replace(/\u0E4D([\u0E48-\u0E4B]?)\u0E32/g, "$1\u0E33").replace(/([\u0E33])([\u0E48-\u0E4B])/g, "$2$1").replace(/\u0E40\u0E40/g, "\u0E41").replace(THAI_DIGITS, (digit) => String(digit.charCodeAt(0) - 0x0E50));

const BARE: Record<string, string> = { á: "a", à: "a", â: "a", ã: "a", ç: "c", é: "e", è: "e", ê: "e", ë: "e", í: "i", î: "i", ï: "i", ñ: "n", ó: "o", ô: "o", õ: "o", ú: "u", ù: "u", û: "u", ü: "u" };
/**
 * A pattern written with its accents that also finds the words without them: "está" finds "esta". The other way round it
 * does not, so "esta noche" is no "está" where the pattern asks for more than the word. No accented letter may stand
 * inside square brackets.
 */
export const accentsOptional = (pattern: string): string => pattern.replace(/[áàâãçéèêëíîïñóôõúùûü]/g, (letter) => `[${letter}${BARE[letter]}]`).replace(/œ/g, "(?:œ|oe)");

/** Whole words of a language with spaces. \b only knows ASCII letters, so the borders are spelled out. What ends with a digit may go on: "de 1" is found in "de 18h". */
export const wholeWords = (words: string, flags = "iu"): RegExp => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${accentsOptional(words)})(?!(?<!\\p{N})[\\p{L}\\p{M}\\p{N}])`, flags);

/** Any part of the text: Japanese and Thai have no spaces between words. */
export const anywhere = (words: string, flags = "iu"): RegExp => new RegExp(`(?:${words})`, flags);

/** Words that only an English sentence has, to tell it from one in the other languages of the same alphabet. */
const ENGLISH_ONLY = /(?<!\p{L})(?:the|is|are|was|were|and|of|at|to|for|with|from|until|you|your|it|this|that|in|open|opens|opening|closed|closes|closing|hours|daily|free|likes?|loves?|prefers?|enjoys?|wants?|hates?|dislikes?|avoids?|never|without|allergic|not|we|our|have|there|what|where|when|which|who|how|any|should|tonight|today|tomorrow)(?!\p{L})/iu;
export const looksEnglish = (text: string): boolean => ENGLISH_ONLY.test(text);

/** Small words by which a sentence is known to be in one of the three: "me gusta la playa". "No" and "do" are English too, so they count before a Portuguese ending: "no centro", not "no bars". */
const ROMANCE = /(?<!\p{L})(?:el|la|los|las|le|les|un|una|une|um|uma|os|de|del|des|du|da|dos|das|(?:do|no) \p{L}{2,}(?:o|eu|im|que)|en|em|na|con|com|avec|y|et|ou|para|pour|por|sur|que|dónde|donde|onde|où|cuándo|cómo|como|meu|minha|mi|tengo|tenho|quiero|quero|veux|hacer|fazer|faire|viaj\p{L}+|voyag\p{L}+|gustan?|gost[ao]|gostam|adora[nm]?|prefiere[ns]?|prefere[mn]?|aime(?:nt)?|odian?|odeia|evita[nm]?|siempre|sempre|nunca)(?!\p{L})|[áàâãçéèêëíîïñóôõúùûü]/iu;
/** Vietnamese writes some of these words and letters too ("em", "la", "ã"). Beside a letter only it has, more is asked for: "gosta de Đà Nẵng". */
const VIETNAMESE = /[ăđơưĩũ\u1EA0-\u1EF9]/iu, SURELY_ROMANCE = /(?<!\p{L})(?:gust\p{L}+|gosto|gosta[mr]?|aim\p{L}+|ador\p{L}+|prefier\p{L}+|prefer\p{L}|préfèr\p{L}+|de|del|el|en|et|los|las|les|dos|dans|aux|por|avec|pour|para|sin|sem)(?!\p{L})/iu;
export const looksVietnamese = (text: string): boolean => VIETNAMESE.test(text.normalize("NFC")) && !SURELY_ROMANCE.test(text);
/** Such a sentence may still hold an English name, as in "Le gusta The Note Coffee". */
const SAYS_IT = /(?<!\p{L})(?:gustan?|gosto|gosta[mr]?|aimer?|aiment|ador\p{L}+|prefier\p{L}+|préfèr\p{L}+|dónde|donde|cómo|où|onde|qué)(?!\p{L})|[¿¡]/iu;
export const isRomance = (text: string): boolean => (!looksEnglish(text) || SAYS_IT.test(text.normalize("NFC"))) && !looksVietnamese(text) && ROMANCE.test(text.normalize("NFC"));

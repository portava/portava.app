/**
 * What memoryNarrativeLanguages.ts needs for Spanish, Portuguese, French, Japanese and Thai.
 *
 * Japanese and Thai have no spaces between words, so there every sign counts by itself, a Thai one with the marks on it,
 * and a joining word only as the whole run of its signs, as in Chinese.
 */
import type { ServerLocale } from "../../i18n/index.js";

/** Words that join facts and state none themselves: none that means "until", "only", "also", "again" or "not". */
export const JOINING_WORDS = {
  es: ["un", "recuerdo", "este", "es", "el", "la", "de", "del", "en", "a", "al", "desde", "con", "y", "e", "día", "tu", "sobre"],
  pt: ["uma", "lembrança", "esta", "é", "o", "a", "de", "do", "da", "em", "no", "na", "desde", "com", "e", "dia", "sua", "sobre"],
  fr: ["un", "souvenir", "ce", "c’est", "est", "le", "la", "l’", "de", "du", "d’", "à", "au", "en", "avec", "et", "jour", "votre", "sur"],
  ja: ["思い出", "この", "の", "で", "に", "と", "から", "一緒", "一緒に", "です"],
  th: ["ความทรงจำ", "นี้", "เป็น", "คือ", "มี", "ของ", "ของคุณ", "ที่", "ใน", "จาก", "วันที่", "เมื่อ", "กับ", "พร้อม", "และ", "ด้วย"],
} as const satisfies Partial<Record<ServerLocale, readonly string[]>>;

/** Where a joining word is known only as a run of signs. */
export const JOINED_AS_A_WHOLE: ReadonlySet<ServerLocale> = new Set(["zh", "ja", "th"]);

/** Everything in a text that is a word of its own. */
export const WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]|(?=\p{L})\p{Script=Thai}\p{M}*|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー\p{Script=Thai}])[\p{L}\p{M}\p{Nd}])+/gu;

const SIGNS_IN_A_WORD: readonly (readonly [signs: RegExp, each: number])[] = [
  [/\p{Script=Han}/gu, 2], [/[\p{Script=Hiragana}\p{Script=Katakana}ー]/gu, 3], [/(?=\p{L})\p{Script=Thai}\p{M}*/gu, 4],
];

/** How many words a text has, where some are written without a space between them. */
export function lengthInWords(text: string): number {
  let words = 0;
  const rest = SIGNS_IN_A_WORD.reduce((left, [signs, each]) => {
    words += Math.ceil((left.match(signs)?.length ?? 0) / each);
    return left.replace(signs, " ");
  }, text);
  return words + (rest.match(/[\p{L}\p{M}\p{Nd}]+/gu)?.length ?? 0);
}

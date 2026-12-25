/**
 * Short words of Japanese and Thai in a text without spaces (lib/searchWords.ts).
 *
 * "ชา" is tea and also the beginning of "ชาย" (man), "バー" a bar and a piece of "カバー" (cover), "海" the sea and a part of
 * "海外" (abroad). So a short word counts only where the runtime's own dictionary begins and ends a word. A longer one is
 * looked for anywhere by the caller: names are in no dictionary, and "カフェ" is right in "カフェバー".
 */
import type { ServerLocale } from "../i18n/index.js";

const THAI = /^[\p{Script=Thai}]{1,4}$/u;
const KANA = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]{1,2}$/u;
const segmenters = new Map<string, Intl.Segmenter>();

function segmenter(language: "ja" | "th"): Intl.Segmenter {
  let own = segmenters.get(language);
  if (!own) segmenters.set(language, own = new Intl.Segmenter(language, { granularity: "word" }));
  return own;
}

/** Whether `word` stands in `text` from the beginning of a word to the end of one. */
function standsAlone(text: string, word: string, language: "ja" | "th"): boolean {
  if (!text.includes(word)) return false; // cutting a text into words is the slow part
  const borders = new Set([text.length, ...[...segmenter(language).segment(text)].map(({ index }) => index)]);
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) if (borders.has(at) && borders.has(at + word.length)) return true;
  return false;
}

/** How to look for `wanted`, when it is too short to be looked for as a part of any word. One Chinese character stays one: there it is a word of its own. */
export function shortWord(wanted: string, locale: ServerLocale | undefined): ((text: string) => boolean) | null {
  const language = THAI.test(wanted) ? "th" : KANA.test(wanted) || (locale === "ja" && /^\p{Script=Han}$/u.test(wanted)) ? "ja" : null;
  return language && ((text) => standsAlone(text, wanted, language));
}

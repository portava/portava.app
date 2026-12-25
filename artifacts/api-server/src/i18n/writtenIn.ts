/** Whether a text is written in the language it was asked for: a model asked for another language sometimes answers in English all the same. */
import type { ServerLocale } from "./locale.js";

type Translated = Exclude<ServerLocale, "en">;

/** The letters only this language has, where that is enough. Names of places alone do not make up a third of the words. */
const OWN_LETTERS: Partial<Record<Translated, RegExp>> = { vi: /[\u00C0-\u024F\u1E00-\u1EFF]/, ar: /\p{Script=Arabic}/u, ko: /\p{Script=Hangul}/u, zh: /\p{Script=Han}/u };

/** The small words of languages with the letters of English. None of them is an English word, and a name has one at most here and there. */
const SMALL_WORDS: Partial<Record<Translated, ReadonlySet<string>>> = {
  es: new Set("el la los las de del y en un una que con para por es se su sus al más lo como muy sin o entre hasta desde".split(" ")),
  pt: new Set("os da das dos de e em um uma que com para por é na nas nos ao aos mais seu sua seus suas se como muito sem ou entre até desde à às".split(" ")),
  fr: new Set("le la les de des du et en un une que qui avec pour par est sur au aux dans ce cette ces ses son sa plus très sans ou à entre jusque depuis".split(" ")),
};
const ENGLISH = new Set("the and of in is to with for on at it that this from are by its an you your".split(" "));

export function isWrittenIn(locale: Translated, text: string): boolean {
  const small = SMALL_WORDS[locale];
  if (small) {
    const words = text.toLowerCase().normalize("NFC").match(/[\p{L}\p{M}]+/gu) ?? [];
    const own = words.filter((word) => small.has(word)).length;
    return own * 6 >= words.length && own > words.filter((word) => ENGLISH.has(word)).length;
  }
  // Japanese and Thai have no spaces, so letters are counted. Characters alone could be Chinese: a Japanese sentence has kana.
  if (locale === "ja" || locale === "th") {
    const count = (letters: RegExp) => text.match(letters)?.length ?? 0;
    const own = locale === "th" ? count(/(?=\p{L})\p{Script=Thai}/gu) : count(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu);
    return own * 3 >= count(/\p{L}/gu) && (locale === "th" || count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) * 6 >= own);
  }
  // Chinese has no spaces, so there every character is a word.
  const words = locale === "zh" ? text.match(/\p{Script=Han}|[^\s\p{Script=Han}]+/gu) ?? [] : text.split(/\s+/);
  return words.filter((word) => OWN_LETTERS[locale]!.test(word)).length * 3 >= words.length;
}

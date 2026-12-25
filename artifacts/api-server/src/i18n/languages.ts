/**
 * Names of languages. A profile stores them as they were picked, by their English name ("Vietnamese"); a few places have
 * the code. The names in the reader's language come from the runtime.
 */
import { SOURCE_LOCALE, type ServerLocale } from "./locale.js";

/** What the app offers (its LANGUAGE_DICTIONARY and the list in the profile). */
const CODES = ["en", "es", "fr", "de", "zh", "ja", "ar", "pt", "ru", "hi", "it", "ko", "nl", "tr", "pl", "sv", "da", "no", "fi", "fil", "id", "th", "vi", "ms", "sw", "zu", "el", "cs", "ro", "hu"];
const byEnglishName = new Map([
  ...CODES.map((code) => [new Intl.DisplayNames(["en"], { type: "language" }).of(code)!.toLowerCase(), code] as const),
  ["mandarin", "zh"], ["tagalog", "fil"],
]);

/** Whether `word` is the English name of a language, written like one. "vietnamese" in small letters is a kind of food. */
export const isLanguageName = (word: string): boolean => /^\p{Lu}/u.test(word) && byEnglishName.has(word.toLowerCase());

/** "Vietnamese" or "vi" as the reader calls it; anything else comes back as it is. */
export function languageForReader(locale: ServerLocale, language: string): string {
  if (locale === SOURCE_LOCALE) return language;
  const code = byEnglishName.get(language.toLowerCase()) ?? (/^[a-z]{2,3}(?:-[a-z]{2,8})?$/i.test(language) ? language : null);
  return (code && new Intl.DisplayNames([locale], { type: "language" }).of(code)?.replace(/^\p{Ll}/u, (first) => first.toLocaleUpperCase(locale))) || language; // the runtime has the form inside a sentence: "español"
}

/** The same inside a sentence or a list: "tiếng Việt". */
export function languageInside(locale: ServerLocale, language: string): string {
  const own = languageForReader(locale, language);
  return own === language ? language : own.replace(/^./u, (first) => first.toLocaleLowerCase(locale));
}

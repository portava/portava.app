/**
 * Finding something by the words a person types.
 *
 * Posts and places carry our English codes ("nightlife") and often the English name of a city ("Hanoi"). English
 * readers keep the plain comparison the searches always had. A reader of another language also finds things by their
 * own words for those, and by a name written with or without its marks: "Đà Nẵng", "da nang".
 */
import { withoutVowelMarks } from "../compass/answerWords.js"; import { simplified } from "../compass/answerWordsEastAsia.js"; import { KOREAN_WORD_END } from "../compass/compassMemoryWordsEastAsia.js";
import { SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from "../i18n/index.js";
import { trName } from "../i18n/names.js";
import { strokeFold } from "./canonicalLocations.js";
import { LATIN_MARKS_RE } from "./latinLetterFold.js";
import { placeWord } from "./placeWords.js"; import { shortWord } from "./searchWordsUnspaced.js";

const withoutMarks = (text: string): string => strokeFold(text).normalize("NFD").replace(LATIN_MARKS_RE, "").normalize("NFC");

/** One spelling for what may be written in several: marks, capitals, dots, in Arabic أ for ا, ة for ه, ى for ي and "the", and Traditional Chinese characters. */
const fold = (text: string): string => simplified(withoutVowelMarks(withoutMarks(text))).toLowerCase()
  .replace(/[\p{P}\s]+/gu, " ").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/(?<!\p{L})ال(?=\p{L}{2})/gu, "").trim();

/** The letters of a word and, apart from them, its marks: "hoá" and "hóa" are one word, "phở" and "phố" are two. */
interface Word { letters: string; marks: string }
const wordsOf = (text: string): Word[] => (text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).map((word) => ({
  letters: fold(word), marks: [...word.replace(/đ/g, "\u0335").normalize("NFD").matchAll(/\p{M}/gu)].map(String).sort().join(""),
}));
/** Marks count where both have them. Whoever types without them finds every word with these letters. */
const sameWord = (a: Word, b: Word): boolean => a.letters === b.letters && (a.marks === b.marks || !a.marks || !b.marks);

/**
 * Looks for typed words in a text. Whole words only: without its marks "phở" is "pho", and a photo is no soup. Arabic
 * writes "in" and "and" onto a word, Korean its particles, and Chinese, Japanese and Thai have no spaces, so there any part of the text is enough.
 */
function lookFor(typed: string, locale?: ServerLocale): (text: string) => boolean {
  if (/\p{Script=Arabic}/u.test(typed)) {
    const wanted = fold(typed);
    return (text) => fold(text).includes(wanted);
  } if (/[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(typed)) return partOf(typed, locale);
  const wanted = wordsOf(typed), exact = wanted.length === 1 && wanted[0]!.marks !== "" && wanted[0]!.letters.length <= 3 && (locale === "es" || locale === "pt" || locale === "fr"); // "thé" is tea, and "the" is in every English text
  return (text) => {
    const words = wanted.length > 0 ? wordsOf(text) : [];
    return words.some((_, at) => wanted.every((word, i) => words[at + i] !== undefined && sameWord(word, words[at + i]!) && (!exact || word.marks === words[at + i]!.marks)));
  };
}

/** The cities Portava starts in. Their names are in catalogs/<language>/searchWords.ts. */
const CITIES: readonly MessageKey[] = [
  "searchWords.city_hanoi", "searchWords.city_da_nang", "searchWords.city_hoi_an", "searchWords.city_ho_chi_minh",
];

/** The city somebody typed, by its English and its Vietnamese names and those of the reader's language: people write all of them in posts. Empty for any other word. */
function cityNames(locale: ServerLocale, typed: string): { english: string[]; vietnamese: string[]; own: string[] } {
  const names = (language: ServerLocale, key: MessageKey) => tr(language, key).split(/, |[、，]/);
  const wanted = fold(typed);
  const city = CITIES.find((key) => [...names(SOURCE_LOCALE, key), ...names("vi", key), ...names(locale, key)].some((name) => fold(name) === wanted));
  return city ? { english: names(SOURCE_LOCALE, city), vietnamese: names("vi", city), own: names(locale, city) } : { english: [], vietnamese: [], own: [] };
}

/** `typed` and the texts it is looked for in are in small letters. `category` is the code of the thing, if it has one. */
export function finder(locale: ServerLocale | undefined, typed: string): (text: string, category?: string | null) => boolean {
  if (!locale || locale === SOURCE_LOCALE) return (text) => text.includes(typed);
  const { english, vietnamese, own } = cityNames(locale, typed);
  const finds = [typed, ...english, ...vietnamese, ...own].map((one) => lookFor(one, locale));
  const categories = new Map<string, boolean>();
  const isCategory = (code: string): boolean => {
    let known = categories.get(code);
    if (known === undefined) {
      categories.set(code, known = finds[0]!(`${placeWord(locale, code)}, ${trName(locale, "searchWords", code.toLowerCase(), "")}`));
    }
    return known;
  };
  const anywhere = !/^\p{Script=Hangul}$/u.test(typed) && !shortWord(typed, locale); return (text, category) => (anywhere && text.includes(typed)) || (!!category && isCategory(category)) || finds.some((find) => find(text));
}

/**
 * A typed city, for a search over rows that carry a city: how it may be written there, at most three ways to ask the
 * database for, and whether the city of a row is the typed one by another name. English readers get the typed one only.
 */
export function typedCity(locale: ServerLocale | undefined, typed: string | null): { spellings: (string | null)[]; isSame: (city: string | null) => boolean } {
  if (!typed || !locale || locale === SOURCE_LOCALE) return { spellings: [typed], isSame: () => false };
  const { english, vietnamese, own } = cityNames(locale, typed);
  const ways = [typed, ...(english.length > 0 ? [english[0]!, vietnamese[0]!] : [withoutMarks(typed)])];
  const known = new Set([typed, ...english, ...vietnamese, ...own].map(fold));
  return {
    spellings: ways.filter((one, i) => ways.findIndex((other) => other.toLowerCase() === one.toLowerCase()) === i),
    isSame: (city) => city !== null && known.has(fold(city)),
  };
}

/**
 * Korean, Chinese, Japanese and Thai words anywhere in the text, however it is spaced: "숨은명소" is "숨은 명소". A single
 * Korean syllable is a piece of too many words ("바" is a bar, "바다" the sea), so it counts only as a word, with or without a particle.
 */
function partOf(typed: string, locale?: ServerLocale): (text: string) => boolean {
  const wanted = fold(typed).replaceAll(" ", "");
  if (!wanted) return () => false;
  if (/^\p{Script=Hangul}$/u.test(wanted)) { const word = new RegExp(`(?<![\\p{L}\\p{N}])${wanted}${KOREAN_WORD_END}`, "u"); return (text) => word.test(fold(text)); }
  const short = shortWord(wanted, locale); if (short) return (text) => short(fold(text)); return (text) => fold(text).replaceAll(" ", "").includes(wanted);
}

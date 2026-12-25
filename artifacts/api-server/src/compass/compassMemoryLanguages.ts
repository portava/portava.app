/**
 * What Compass remembers about somebody, in the language of that person.
 *
 * The sentence is written once, by the model, for the person who reads and edits it in the app, and it stays the way it
 * was written. Two things still depend on its words: the marks where something private was cut out, which are ours, and
 * the ranker, which holds the words against English tags of places and would no longer hear what a reader of
 * another language likes.
 */
import { writeInLanguage } from "../i18n/ai.js";
import { placeType } from "../i18n/catalogs/en/placeType.js";
import { SERVER_LOCALES, SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from "../i18n/index.js";
import { readable } from "./answerWords.js"; import { KOREAN_AND_CHINESE_ALSO, KOREAN_WORD_END } from "./compassMemoryWordsEastAsia.js"; import { JAPANESE_AND_THAI_ALSO, japaneseWord, likedIn as likedInJapaneseOrThai, thaiWord } from "./compassMemoryWordsJapaneseThai.js"; import { likedIn as likedInRomance, ROMANCE_ALSO, romanceWord } from "./compassMemoryWordsRomance.js"; import { isRomance } from "./writtenForms.js";

/** What the request to the model ends with: nothing for an English reader, whose request stays as it was. */
export const rememberedIn = (locale: ServerLocale = SOURCE_LOCALE): string => {
  const rule = writeInLanguage(locale);
  return rule === null ? "" : ` ${rule}`;
};

const MARKS = ["locationRemoved", "emailRemoved", "numberRemoved"] as const;

const markedIn = (to: ServerLocale, content: string, from: ServerLocale): string =>
  from === to || !content.includes("[") ? content : MARKS.reduce((text, mark) => text.replaceAll(tr(from, `compassMemory.${mark}`), tr(to, `compassMemory.${mark}`)), content);

/** The marks scrubMemoryText leaves are stored in English and shown in the reader's language. */
export const withMarksFor = (locale: ServerLocale, content: string): string => markedIn(locale, content, SOURCE_LOCALE);
/** A sentence that comes back from being edited in the app, with the marks as they are stored. */
export const withStoredMarks = (locale: ServerLocale, content: string): string => markedIn(SOURCE_LOCALE, content, locale);

export const compassMemoryForReader = <T extends { content: string }>(locale: ServerLocale, memory: T): T => ({ ...memory, content: withMarksFor(locale, memory.content) });

/** Words that say too little about what somebody likes to weigh a place by them. */
const TOO_GENERAL: ReadonlySet<string> = new Set([
  "for_you", "place", "places", "other", "activity", "activities", "event", "events", "explore", "group", "groups", "mixed", "local", "regional", "international",
  "building", "street", "square", "station", "transport", "language", "planner", "balanced", "flexible", "packed", "slow",
]);

type Language = Exclude<ServerLocale, "en">;

/** What people say beside the names in our own list of places: other words for the same, and the plurals of Arabic. */
const ALSO: Record<Language, Record<string, string>> = {
  vi: {
    "quán cà phê": "coffee cafe", "ăn chay": "vegetarian", "thuần chay": "vegan", "đồ ăn đường phố": "street food", "món đường phố": "street food", "đồ biển": "seafood",
    "đi biển": "beach", "leo núi": "hiking", "đi bộ đường dài": "hiking", "thiên nhiên": "nature", "chơi đêm": "nightlife", "yên tĩnh": "quiet", "ngắm cảnh": "viewpoint sightseeing", "nhạc sống": "live music",
  },
  ar: {
    "مقاهي": "coffee cafe", "مقاهٍ": "coffee cafe", "متاحف": "museum", "شواطئ": "beach", "مطاعم": "restaurant food", "أسواق": "market", "حدائق": "park garden", "معابد": "temple", "معارض": "gallery", "جزر": "island",
    "طعام الشارع": "street food", "أكل الشارع": "street food", "مأكولات بحرية": "seafood", "نباتي": "vegetarian", "نباتية": "vegetarian", "الطبيعة": "nature", "السهر": "nightlife", "حياة ليلية": "nightlife", "هادئ": "quiet", "هادئة": "quiet",
  }, ...KOREAN_AND_CHINESE_ALSO, ...ROMANCE_ALSO, ...JAPANESE_AND_THAI_ALSO,
};
const ROMANCE: ReadonlySet<Language> = new Set(["es", "pt", "fr"]), spelled = (locale: Language, text: string): string => (ROMANCE.has(locale) ? romanceWord(text) : (locale === "vi" || locale === "ko" ? text : readable(locale, text)).normalize("NFC").toLowerCase());

let dictionary: Array<{ locale: Language; found: RegExp; english: Map<string, string[]> }> | undefined;

function dictionaries() {
  return dictionary ??= SERVER_LOCALES.filter((locale): locale is Language => locale !== SOURCE_LOCALE).map((locale) => {
    const english = new Map<string, string[]>();
    for (const key of Object.keys(placeType)) {
      if (TOO_GENERAL.has(key)) continue;
      const own = spelled(locale, tr(locale, `placeType.${key}` as MessageKey));
      english.set(own, [...(english.get(own) ?? []), ...key.split("_")]);
    }
    for (const [also, meant] of Object.entries(ALSO[locale])) english.set(spelled(locale, also), meant.split(" "));
    const words = [...english.keys()].filter((word) => locale !== "zh" || word.length > 1).sort((a, b) => b.length - a.length).flatMap((word) => (locale === "ja" ? japaneseWord(word) : locale === "th" ? thaiWord(word) ?? [] : word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("|");
    // \b only knows ASCII letters; Arabic writes "and", "the" and "in" onto the word that follows, Korean its particles behind it, and Chinese has no spaces.
    return { locale, english, found: locale === "zh" || locale === "ja" || locale === "th" ? new RegExp(`(${words})`, "gu") : locale === "ko" ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(${words})${KOREAN_WORD_END}`, "gu") : new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${locale === "ar" ? "[وفبلك]?(?:ال)?" : ""}(${words})(?![\\p{L}\\p{M}\\p{N}])`, "gu") };
  });
}

/** The English words of the places and pastimes that a sentence in another language names: "thích quán bar" gives "bar". */
export function preferenceWords(text: string): string[] {
  if (!/[^\u0000-\u007F]/.test(text) && !isRomance(text)) return []; const romance = isRomance(text), liked = romance ? likedInRomance(text) : likedInJapaneseOrThai(text), kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text); // Japanese has its own words for what it writes in Chinese characters
  return dictionaries().filter(({ locale }) => (ROMANCE.has(locale) ? romance : locale === "zh" ? !kana : locale !== "ja" || kana)).flatMap(({ locale, found, english }) => [...spelled(locale, liked).matchAll(found)].flatMap(([, word]) => english.get(word!) ?? []));
}

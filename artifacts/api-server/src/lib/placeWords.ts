/**
 * Our own words on places and search results, in the reader's language.
 *
 * Places sit in caches that every reader of a city shares, and their type, category and tags are also what
 * filters, icons and the ranker compare. So a stored word never changes. An answer in another language carries
 * the translations beside it, in `words`, and the app shows `words[word] ?? word`. English answers are unchanged.
 */
import { SOURCE_LOCALE, tr, type ServerLocale } from "../i18n/index.js";
import { formatList } from "../i18n/format.js";
import { languageForReader } from "../i18n/languages.js";
import { trName } from "../i18n/names.js";

/** "fast_food", "Fast food" and "fast food" are one word, and so are "Food & Drinks" and "food_drinks". */
export const placeWord = (locale: ServerLocale, word: string): string =>
  trName(locale, "placeType", word.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_"), word);

/** The same inside a sentence. The words are written for chips, with a capital that Vietnamese does not have there. */
export function placeWordInside(locale: ServerLocale, word: string): string {
  const own = placeWord(locale, word);
  return own === word ? word : own.replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (first) => first.toLocaleLowerCase(locale));
}

/** Several of them as a value of its own: "Ẩm thực, nhiếp ảnh và âm nhạc". */
export const placeWordList = (locale: ServerLocale, words: readonly string[]): string =>
  formatList(locale, words.map((word, i) => (i === 0 ? placeWord : placeWordInside)(locale, word)));

/** What to say under a picture that is not a photo of the place. Null for every other accuracy status. */
export function imageNotice(locale: ServerLocale, accuracyStatus: string | null | undefined): string | null {
  if (accuracyStatus === "illustrative_only") return tr(locale, "discovery.illustrative");
  return accuracyStatus === "rejected" ? tr(locale, "discovery.mayNotShowPlace") : null;
}

interface PlaceWords {
  type?: string | null; category?: string | null; tag?: string | null; tags?: readonly string[] | null;
  accuracyStatus?: string | null; disclaimerText?: string | null;
}

/** One served place. A new object, so the cached one stays as every other reader needs it. */
export function placeForReader<T extends object>(locale: ServerLocale, place: T): T {
  if (locale === SOURCE_LOCALE) return place;
  const own = place as PlaceWords;
  const words: Record<string, string> = {};
  for (const word of [own.type, own.category, own.tag, ...(own.tags ?? [])]) {
    if (word && !(word in words)) words[word] = placeWord(locale, word);
  }
  const notice = own.disclaimerText ? imageNotice(locale, own.accuracyStatus) : null;
  return { ...place, words, ...(notice ? { disclaimerText: notice } : {}) };
}

/** The title a post without text gets in search. */
export const MEDIA_POST_TITLE = tr(SOURCE_LOCALE, "discovery.mediaPost");

interface SearchWords {
  type: string; title: string; subtitle: string | null; matchedReason: string | null; metadata: unknown;
}

/** One search result: its category, count and reason. Titles that people wrote stay as they are. */
export function searchResultForReader<T extends SearchWords>(locale: ServerLocale, result: T): T {
  if (locale === SOURCE_LOCALE && result.type !== "stamps") return result;
  const meta = (result.metadata ?? {}) as { usageCount?: unknown; accuracyStatus?: string | null; disclaimerText?: string | null };
  const translated = { ...result };
  if (result.subtitle) {
    if (result.type === "hashtags" && typeof meta.usageCount === "number") {
      translated.subtitle = tr(locale, "discovery.hashtagPosts", { count: meta.usageCount });
    } else if (result.type === "hidden_gems") {
      translated.subtitle = trName(locale, "gemCategory", result.subtitle, result.subtitle);
    } else if (result.type === "places" || result.type === "activities" || result.type === "saved") {
      translated.subtitle = placeWord(locale, result.subtitle);
    }
  }
  const slug = (result.metadata as { slug?: string } | null)?.slug;
  if (result.type === "stamps") {
    translated.title = trName(locale, "stampName", slug, result.title);
    translated.subtitle = result.subtitle && trName(locale, "stampAbout", slug, result.subtitle);
  }
  if (result.type === "interests" || result.type === "vibes") translated.title = placeWord(locale, result.title);
  if (result.type === "languages") translated.title = languageForReader(locale, result.title);
  if (result.type === "posts" && result.title === MEDIA_POST_TITLE) translated.title = tr(locale, "discovery.mediaPost");
  if (result.type === "saved" && result.matchedReason) translated.matchedReason = tr(locale, "discovery.matchedSaved");
  if (meta.disclaimerText) translated.metadata = { ...meta, disclaimerText: imageNotice(locale, meta.accuracyStatus) ?? meta.disclaimerText };
  return translated;
}

/** Words that several trip and event screens and services share. */
import { appLocale, codeLabel, countryName, formatList, isolate, placeWithCountry, tr } from '../i18n/index.ts';
import { COUNTRY_DICTIONARY } from '../platform/input-assistance/data/countries.ts'; import { storedCountry } from './typedNames.ts'; import { foldForMatch } from '../platform/input-assistance/services/queryNormalization.ts';

/**
 * The event categories that the app and the server name themselves: the filter of the Events tab and the ideas for a new
 * event. The left side is what is stored, sent and filtered by.
 */
const CATEGORY_WORDS: ReadonlyMap<string, string> = new Map(Object.entries({
  Hiking: tr('events.categoryHiking'), Food: tr('events.categoryFood'), Music: tr('events.categoryMusic'), Art: tr('events.categoryArt'),
  Nightlife: tr('events.categoryNightlife'), Sports: tr('events.categorySports'), Wellness: tr('events.categoryWellness'),
  Travel: tr('events.categoryTravel'), 'Beach & Water': tr('events.categoryBeachWater'), 'Food & Drinks': tr('events.categoryFoodDrinks'),
  Culture: tr('events.categoryCulture'), Photography: tr('events.categoryPhotography'), Adventure: tr('events.categoryAdventure'),
  Social: tr('events.categorySocial'), Shopping: tr('events.categoryShopping'), Nature: tr('events.categoryNature'),
}));
/** A category as it is shown. It is free text, so it can also be a word of the host's own. */
export const categoryToShow = (stored: string): string => (appLocale() === 'en' ? stored : categoryLabel(stored)); /** The same with a capital also in English, for where nobody edits it: "food_tour" is "Food tour". */ export const categoryLabel = (stored: string): string => CATEGORY_WORDS.get(stored) ?? codeLabel(stored);

/** For comparing: without capitals, accents ("musica" is "Música") and the Arabic article, so "حياة ليلية" is "الحياة الليلية". */
const plain = (text: string): string => foldForMatch(text).replace(/(^|\s)(و?)ال/g, '$1$2');

/**
 * Some fields are free text, but what they hold is looked for in English: the filter of the Events tab wants "Food", and
 * countries are stored by their English names. Such a field shows a known word in the reader's language, and the same word
 * typed there goes back as the stored one. Anything else stays as it was typed.
 */
export function toStore(typed: string, stored: string | null | undefined, known: readonly string[], shown: (word: string) => string): string {
  const text = typed.trim();
  if (appLocale() === 'en') return text;
  if (stored && text === shown(stored).trim()) return stored; // nobody touched the field, so it must not count as a change
  return known.find((word) => plain(shown(word)) === plain(text)) ?? text;
}
/** `stored` is the category that the event has now. */
export const categoryToStore = (typed: string, stored?: string | null): string => toStore(typed, stored, [...CATEGORY_WORDS.keys()], categoryToShow);
/** The counterpart of countryName(), which also knows other names: "호주" for what the app writes 오스트레일리아. */
export const countryToStore = (typed: string, stored?: string | null): string =>
  (appLocale() === 'en' ? typed.trim() : storedCountry(toStore(typed, stored, COUNTRY_DICTIONARY.map((country) => country.label), countryName)));

/** Names inside a sentence. English keeps its plain list. */
export const nameList = (names: readonly string[]): string => (appLocale() === 'en' ? names.join(', ') : formatList(names.map(isolate)));

/** A picked place, whose own label ends in the English name of its country: "Da Nang, Vietnam". */
export function placeToShow({ displayName, country }: { displayName: string; country: string | null }): string {
  const end = `, ${country}`;
  return country && displayName.endsWith(end) ? placeWithCountry(displayName.slice(0, -end.length), country) : displayName;
}

/** Errors that the phone or the browser writes, always in English: "Network request failed", "Aborted". Our own are in the reader's language. */
const WRITTEN_BY_THE_PHONE = /^(Type|Abort|Syntax|Range)Error$/;
/** What went wrong on the way to the server. */
export function networkText(error: unknown): string {
  const { name = '', message } = (error ?? {}) as Partial<Error>;
  return message && (appLocale() === 'en' || !WRITTEN_BY_THE_PHONE.test(name)) ? message : tr('common.networkError');
}

/** Who an event is for: "Ages 18+", "Ages 18–35" or "Ages up to 35". */
export function agesText(min: number | null, max: number | null): string {
  if (min && max) return tr('events.agesBetween', { min, max });
  return min ? tr('events.agesFrom', { min }) : tr('events.agesUpTo', { max: max ?? '' });
}

/** What a trip needs, as the readiness checks name it. */
export const READINESS_WORDS: Readonly<Record<string, string>> = {
  plan: tr('trips.stepPlan'), stay: tr('trips.stepStay'), transport: tr('trips.stepTransport'), budget: tr('trips.stepBudget'),
  entry: tr('trips.stepEntry'), documents: tr('trips.stepDocuments'), reservations: tr('trips.stepReservations'),
};

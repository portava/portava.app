/**
 * Names that people type in their own language, and that the server compares with the English ones it stores: who
 * types "tiếng Việt" would find no Buddy who speaks "Vietnamese", and who guides in "Đà Nẵng" would be told that the
 * city has no service, because it is stored as "Da Nang". Each function gives the stored name for a spelling it knows
 * and anything else as it was typed. Plain letters typed in the English app are sent as they are.
 * To be called when something is sent, never while the person is typing.
 */
import { appLocale, codeText, countryName } from '../i18n/index.ts';
import { COUNTRY_DICTIONARY } from '../platform/input-assistance/data/countries.ts';
import { LANGUAGE_DICTIONARY } from '../platform/input-assistance/data/languages.ts';
import { foldForMatch } from '../platform/input-assistance/services/queryNormalization.ts';
import type { BuddyCategory } from '../services/rentABuddy.ts';

/** A name however it is typed: capitals, marks and spaces do not count, nor do "tiếng", "اللغة" and the Arabic article and ending. */
function spellings(name: string): string[] {
  const plain = foldForMatch(name).replace(/[\u0640\u064b-\u065f\u0670]/g, '')
    .replace(/^(tieng|(ال)?لغ[ةه]) /, '').replace(/[\s.\-]/g, '').replace(/^(..+)[ةه]$/, '$1');
  return [plain, plain.replace(/^ال/, '')].filter(Boolean);
}

type Names = Readonly<Record<string, readonly string[]>>;
/** The cities the app starts in, by their stored names, as they are written in Vietnamese and in Arabic. */
const CITIES: Names = {
  'Da Nang': ['Đà Nẵng', 'دا نانغ', 'دا نانج'], // i18n-ignore: compared with what was typed, here and below
  Hanoi: ['Hà Nội', 'هانوي'], // i18n-ignore: the same
  'Hoi An': ['Hội An', 'هوي آن'], // i18n-ignore: the same
  'Ho Chi Minh City': ['Hồ Chí Minh', 'Thành phố Hồ Chí Minh', 'TP Hồ Chí Minh', 'TPHCM', 'Sài Gòn', 'هو تشي منه', 'مدينة هو تشي منه', 'سايغون'], // i18n-ignore: the same
};
const BUDDY_CATEGORIES: readonly BuddyCategory[] = ['arrival', 'city', 'nightlife', 'language', 'content', 'food', 'nature', 'culture', 'adventure', 'shopping', 'wellness', 'other', 'layover'];
/** What the list of languages does not know: the everyday names of Chinese. */
const MORE_LANGUAGES: Names = { Mandarin: ['tiếng Trung', 'tiếng Trung Quốc', 'tiếng Hoa', 'الصينية'] };

function stored(typed: string, known: () => (readonly [stored: string, otherNames: readonly string[]])[]): string {
  const name = typed.trim();
  if (!name || (appLocale() === 'en' && /^[ -~]*$/.test(name))) return name;
  const wanted = spellings(name);
  const found = known().find(([own, others]) => [own, ...others].some((one) => spellings(one).some((way) => wanted.includes(way))));
  return found ? found[0] : name;
}

export const storedCity = (typed: string): string => stored(typed, () => Object.entries(CITIES));
/** The kind of a Buddy by the word that codeText() shows for it. */
export const storedCategory = (typed: string): string => stored(typed, () => BUDDY_CATEGORIES.map((code) => [code, [codeText(code)]]));
export const storedCountry = (typed: string): string =>
  stored(typed, () => COUNTRY_DICTIONARY.map(({ label, aliases = [] }) => [label, [...aliases, countryName(label)]]));
export const storedLanguage = (typed: string): string =>
  stored(typed, () => LANGUAGE_DICTIONARY.map(({ label, aliases = [] }) => [label, [...aliases, codeText(label), ...(MORE_LANGUAGES[label] ?? [])]]));
/** Several, as in "tiếng Anh, tiếng Nhật": each by its stored name. */
export const storedLanguages = (typed: string): string =>
  typed.split(/[,،]/).map((one) => storedLanguage(one)).filter(Boolean).join(', ');

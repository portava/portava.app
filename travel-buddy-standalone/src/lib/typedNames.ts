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

/** A name however it is typed: capitals, marks and spaces do not count, nor do "tiếng", "اللغة" and the Arabic article and ending, nor how Korean and Chinese end a city (시, 市) and a language (한국어, 한국말; 英语, 英文). */
function spellings(name: string): string[] {
  const plain = foldForMatch(name).replace(/[\u0640\u064b-\u065f\u0670]/g, '')
    .replace(/^(tieng|(ال)?لغ[ةه]) /, '').replace(/[\s.\-]/g, '').replace(/^(..+)[ةه]$/, '$1').normalize('NFC').replace(/^(..+)[시市어말]$/, '$1').replace(/^(.+)[语語文话話]$/, '$1');
  return [plain, plain.replace(/^ال/, '')].filter(Boolean);
}

type Names = Readonly<Record<string, readonly string[]>>;
/** The cities the app starts in, by their stored names, as they are written in Vietnamese, Arabic, Korean and Chinese. */
const CITIES: Names = {
  'Da Nang': ['Đà Nẵng', 'دا نانغ', 'دا نانج', '다낭', '岘港', '峴港'], // i18n-ignore: compared with what was typed, here and below
  Hanoi: ['Hà Nội', 'هانوي', '하노이', '河内', '河內'], // i18n-ignore: the same
  'Hoi An': ['Hội An', 'هوي آن', '호이안', '会安', '會安'], // i18n-ignore: the same
  'Ho Chi Minh City': ['Hồ Chí Minh', 'Thành phố Hồ Chí Minh', 'TP Hồ Chí Minh', 'TPHCM', 'Sài Gòn', 'هو تشي منه', 'مدينة هو تشي منه', 'سايغون', '호찌민', '호치민', '사이공', '胡志明', '西贡', '西貢'], // i18n-ignore: the same
};
const BUDDY_CATEGORIES: readonly BuddyCategory[] = ['arrival', 'city', 'nightlife', 'language', 'content', 'food', 'nature', 'culture', 'adventure', 'shopping', 'wellness', 'other', 'layover'];
/** What the lists do not know: the everyday names of Chinese, and those that Korean and Chinese have beside the one the app shows. */
const MORE_LANGUAGES: Names = { Mandarin: ['tiếng Trung', 'tiếng Trung Quốc', 'tiếng Hoa', 'الصينية', '중국어', '북경어', '만다린', '中文', '汉语', '漢語', '华语', '国语', '國語', '中国话'], Korean: ['한국말', '조선어', '韩国语', '韓國語', '朝鲜语'], Japanese: ['日本语'], Vietnamese: ['월남어', '越语'], Tagalog: ['필리핀어', '菲律宾语'], Indonesian: ['인니어', '印尼语'], Malay: ['말레이시아어', '马来西亚语'], Spanish: ['西语'], Arabic: ['阿语'], Portuguese: ['葡语'], Russian: ['노어'] };
const MORE_COUNTRIES: Names = {
  'South Korea': ['대한민국', '남한', '南韩', '大韩民国'], Australia: ['호주', '澳洲'], Turkey: ['터키'], Taiwan: ['타이완', '台灣', '臺灣'], 'Hong Kong': ['중국 홍콩', '中国香港'], Macau: ['中国澳门'], China: ['중화인민공화국', '中华人民共和国'],
  'United States': ['미합중국', '美利坚合众国'], 'United Kingdom': ['잉글랜드', '스코틀랜드', '英格兰', '苏格兰'], 'United Arab Emirates': ['아랍에미리트연합', '아랍에미리트연합국', '阿联酋'], 'Saudi Arabia': ['사우디', '沙特'],
  'South Africa': ['남아프리카공화국', '남아공'], 'New Zealand': ['纽西兰'], 'Czech Republic': ['체코공화국', '捷克共和国'], 'Vatican City': ['바티칸'], Myanmar: ['버마'], Mongolia: ['몽고', '蒙古国'], Georgia: ['그루지야'], Eswatini: ['스와질란드', '埃斯瓦蒂尼'], Laos: ['寮国'],
};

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
  stored(typed, () => COUNTRY_DICTIONARY.map(({ label, aliases = [] }) => [label, [...aliases, countryName(label), ...(MORE_COUNTRIES[label] ?? [])]]));
export const storedLanguage = (typed: string): string =>
  stored(typed, () => LANGUAGE_DICTIONARY.map(({ label, aliases = [] }) => [label, [...aliases, codeText(label), ...(MORE_LANGUAGES[label] ?? [])]]));
/** Several, as in "tiếng Anh, tiếng Nhật": each by its stored name. */
export const storedLanguages = (typed: string): string =>
  typed.split(/[,،、，]/).map((one) => storedLanguage(one)).filter(Boolean).join(', ');
/** Other names under which people look for a language or a country in a list, beside the one it shows: "중국어", "中文", "英文", "호주". */
export function otherNamesOf(stored: string): readonly string[] {
  const shown = codeText(stored);
  return [...(MORE_LANGUAGES[stored] ?? []), ...(MORE_COUNTRIES[stored] ?? []), ...(shown.endsWith('语') ? [shown.replace(/语$/, '文')] : [])];
}

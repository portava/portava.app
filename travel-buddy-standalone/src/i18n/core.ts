/**
 * The app's own words, in the person's language.
 *
 *   tr('settings.logOut')                       a text
 *   tr('trip.saved', { name })                  with a value in it
 *   tr('trip.photoCount', { count })            singular/plural chosen by `count`
 *
 * One language per run of the app. boot.ts sets it before any other app module loads, and choosing another
 * language in Settings restarts the app (changeLanguage.ts), because right-to-left layout needs a restart
 * anyway. That is why tr() is a plain function: it works in services and in module-level tables, and no
 * component can be left showing the old language.
 */
import { en } from './catalogs/en/index.ts';
import { LOCALES, localeOf, SOURCE_LOCALE, type AppLocale } from './locales.ts';
import { pluralForm, type PluralForm } from './plural.ts'; import { withoutHonorific } from './honorific.ts'; import { articleOfTime } from './articleOfTime.ts';

type EnglishCatalog = typeof en;
type Namespace = keyof EnglishCatalog & string;
export type MessageKey = { [N in Namespace]: `${N}.${keyof EnglishCatalog[N] & string}` }[Namespace];

type Entry<K> = K extends `${infer N}.${infer R}`
  ? N extends Namespace ? (R extends keyof EnglishCatalog[N] ? EnglishCatalog[N][R] : never) : never
  : never;
type Placeholder<S> = S extends `${string}{${infer P}}${infer Rest}` ? P | Placeholder<Rest> : never;
/** Names in a message. A plural message always needs its `count`, also when one form leaves it out. */
export type MessageParam<K extends MessageKey> = Entry<K> extends infer E
  ? E extends string ? Placeholder<E> : 'count' | Placeholder<E[keyof E]>
  : never;
export type ParamValue = string | number;
type Args<K extends MessageKey> = [MessageParam<K>] extends [never]
  ? []
  : [params: { [P in MessageParam<K>]: P extends 'count' ? number : ParamValue }];

export type PluralEntry = Partial<Record<PluralForm, string>> & { other: string };
/** A translated file: the keys of the English one. A missing key shows English and `pnpm check:translations` reports it. */
export type Translation<T> = { [K in keyof T]?: T[K] extends string ? string : PluralEntry };
export type Catalog = Record<string, Record<string, string | PluralEntry> | undefined>;

let activeLocale: AppLocale = SOURCE_LOCALE;
let activeCatalog: Catalog | null = null;
let deviceTag: string | null = null;

/** For boot.ts and tests only. `phoneTag` is the phone's own regional setting, such as "en-GB". */
export function setActiveLocale(locale: AppLocale, catalog: Catalog | null, phoneTag: string | null = null): void {
  activeLocale = locale;
  activeCatalog = locale === SOURCE_LOCALE ? null : catalog;
  deviceTag = phoneTag;
}

export const appLocale = (): AppLocale => activeLocale;
export const phoneLocaleTag = (): string | null => deviceTag;
export const isRTL = (): boolean => LOCALES[activeLocale].direction === 'rtl';

// Their own calendar counts other years (2026 is 1448 or 2569), and an iPhone may not follow "-ca-gregory".
const OTHER_CALENDAR = /-(SA|TH|IR|AF)$/i;

/** The locale for Intl. The phone's region counts (en-GB writes 24/12/2026) when it is set to the app's language. */
export function intlLocale(): string {
  const locale = activeLocale;
  const phone = deviceTag?.replace(/_/g, '-').split('-u-')[0];
  const base = phone && localeOf(phone) === locale && !OTHER_CALENDAR.test(phone) ? phone : LOCALES[locale].defaultTag;
  // Trips, tickets and prices use the Gregorian calendar and 0-9 digits in every Arabic-speaking country we show, and ours in Thailand too.
  return locale === 'ar' || locale === 'th' ? `${base}-u-ca-gregory-nu-latn` : base;
}

function lookup(catalog: Catalog | null, key: string): string | PluralEntry | undefined {
  const dot = key.indexOf('.');
  return catalog?.[key.slice(0, dot)]?.[key.slice(dot + 1)];
}

// The letters of our languages and of names in others, with the invisible mark that counts as a letter of each side.
const RTL_LETTER = '\\u200F\\u0590-\\u08FF\\uFB1D-\\uFEFC';
const LTR_LETTER = '\\u200EA-Za-z\\u00AA\\u00B5\\u00BA\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F\\u0370-\\u052F\\u0900-\\u1FFF\\u3041-\\u30FA\\u30FC-\\uD7FB\\uF900-\\uFAFF';
const HAS_RTL_LETTER = new RegExp(`[${RTL_LETTER}]`);
const STARTS_RTL = new RegExp(`^[^${LTR_LETTER}${RTL_LETTER}]*[${RTL_LETTER}]`);
const STARTS_LTR = new RegExp(`^[^${LTR_LETTER}${RTL_LETTER}]*[${LTR_LETTER}]`);
/**
 * A phone and a browser give a line the direction of its first letter. So an Arabic line that starts with "Portava", or
 * that has no letter of its own ("{from} ← {to}"), would run left to right as a whole. It gets an invisible mark in front.
 */
function inItsDirection(text: string): string {
  const own = text.replace(PLACEHOLDER, '');
  return STARTS_RTL.test(own) || (own === text && !HAS_RTL_LETTER.test(own)) ? text : `${RTL_MARK}${text}`;
}
/** Whether the first letter of a text runs left to right. A value held by isolate() or ltrText() does not count. */
export const startsLeftToRight = (text: string): boolean => STARTS_LTR.test(text.replace(/[\u2066-\u2068][^\u2069]*\u2069/g, ''));

/** A plain text from the active language only; undefined in English and for what nobody translated. For codes.ts and countries.ts. */
export function translationOf(namespace: string, key: string): string | undefined {
  const entry = activeCatalog?.[namespace]?.[key];
  return typeof entry === 'string' ? entry : undefined;
}

/** The text for a key before its values go in. Shared with trx (rich.ts). */
export function messageTemplate(key: string, count: unknown): string {
  const translated = lookup(activeCatalog, key);
  const entry = translated ?? lookup(en as unknown as Catalog, key);
  if (entry === undefined) return key;
  const text = typeof entry === 'string' ? entry : entry[pluralForm(translated === undefined ? SOURCE_LOCALE : activeLocale, Number(count))] ?? entry.other;
  return translated !== undefined && isRTL() ? inItsDirection(text) : text;
}

// A Latin name inside an Arabic sentence would drag its neighbours to the wrong side. These two invisible
// marks keep each value in its own direction (Unicode bidi isolates).
const ISOLATE = '\u2068';
const END_ISOLATE = '\u2069';
// Not around a web address: apps that turn addresses into links may take the mark behind it for a part of it.
const ADDRESS = /:\/\/|^www\./;
// What a value brings along to join it to the words around it: "/20", ", Vietnam", " · 3 km". It belongs to the sentence;
// inside the marks it would end up on the far side of the value.
const JOINTS = /^((?:[\s,/·•|:;]|[–—](?=\s))*)(.*?)((?:[\s,·•|:;–—])*)$/s;
export function isolate(value: string): string {
  if (!value || !isRTL() || ADDRESS.test(value)) return value;
  const [, before, own, after] = JOINTS.exec(value) as unknown as string[];
  return own ? `${before}${ISOLATE}${own}${END_ISOLATE}${after}` : value;
}
/** A text of ours that leaves the screen, because it is sent, stored, copied or used as a name: without those marks. */
export const withoutMarks = (text: string): string => text.replace(/[\u200e\u200f\u2066-\u2069]/g, '');
const LTR_ISOLATE = '\u2066';
/**
 * For text that reads left to right in every language: a phone number, an e-mail, a code, a web address, an @handle,
 * coordinates, a flight number, "+3". Most of these have no letter to take a direction from, so in Arabic their parts would
 * change places. Not for "18:05 – 19:30", which Arabic reads from the right. `isolate` is for names and other free text.
 */
export const ltrText = (value: string): string => (value && isRTL() ? `${LTR_ISOLATE}${value}${END_ISOLATE}` : value);

/** An invisible letter that runs right to left. */
const RTL_MARK = '\u200F';
/** Values in the order of reading with an arrow between them: "Hanoi → Hue". */
export const inOrder = (...values: string[]): string =>
  isRTL() && values.length > 0 ? `${RTL_MARK}${values.map(isolate).join(' ← ')}` : values.join(' → ');
/** Arrows that stand alone and mean "forward". The second one would be turned round by the text itself in some lines, so it is held. */
export const forwardArrow = (): string => (isRTL() ? '←' : '→');
export const forwardChevron = (): string => (isRTL() ? ltrText('‹') : '›');

export const PLACEHOLDER = /\{(\w+)\}/g;

export function tr<K extends MessageKey>(key: K, ...args: Args<K>): string {
  const params = args[0] as Record<string, ParamValue> | undefined;
  const template = messageTemplate(key, params?.count);
  if (!params) return template;
  return closedUp(template, params).replace(PLACEHOLDER, (whole, name: string) => {
    const value = params[name];
    return value === undefined ? whole : typeof value === 'number' ? String(value) : isolate(String(value));
  });
}

/**
 * Chinese sets a space between its characters and Latin letters or digits, so the texts have one beside each value:
 * "{name} 关注了你". A value that is Chinese itself stands without: "小明关注了你", but "Ana 关注了你". The server has the same rule. Korean and Japanese: honorific.ts, Spanish and Portuguese: articleOfTime.ts. Shared with trx.
 */
export function closedUp(template: string, params: Readonly<Record<string, unknown>>): string {
  return activeLocale !== 'zh' ? withoutHonorific(activeLocale, articleOfTime(activeLocale, template, params), params, (key) => lookup(activeCatalog, key)) : template.replace(/([\u3400-\u9fff]) \{(\w+)\}/g, (whole, before: string, name: string) => (/^[\u3400-\u9fff]/.test(String(params[name] ?? '')) ? `${before}{${name}}` : whole))
    .replace(/\{(\w+)\} (?=[\u3400-\u9fff])/g, (whole, name: string) => (/[\u3400-\u9fff]$/.test(String(params[name] ?? '')) ? `{${name}}` : whole));
}

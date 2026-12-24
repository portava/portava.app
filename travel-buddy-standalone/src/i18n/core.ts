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
import { LOCALES, SOURCE_LOCALE, type AppLocale } from './locales.ts';
import { pluralForm, type PluralForm } from './plural.ts';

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
/** A translated file: the keys of the English one. A missing key shows English and `pnpm check:i18n` reports it. */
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

function lookup(catalog: Catalog | null, key: string): string | PluralEntry | undefined {
  const dot = key.indexOf('.');
  return catalog?.[key.slice(0, dot)]?.[key.slice(dot + 1)];
}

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
  if (typeof entry === 'string') return entry;
  return entry[pluralForm(translated === undefined ? SOURCE_LOCALE : activeLocale, Number(count))] ?? entry.other;
}

// A Latin name inside an Arabic sentence would drag its neighbours to the wrong side. These two invisible
// marks keep each value in its own direction (Unicode bidi isolates).
const ISOLATE = '\u2068';
const END_ISOLATE = '\u2069';
// Not around a web address: apps that turn addresses into links may take the mark behind it for a part of it.
const ADDRESS = /:\/\/|^www\./;
export const isolate = (value: string): string => (value && isRTL() && !ADDRESS.test(value) ? `${ISOLATE}${value}${END_ISOLATE}` : value);
/** A text of ours that leaves the screen, because it is sent, stored, copied or used as a name: without those marks. */
export const withoutMarks = (text: string): string => text.replace(/[\u200e\u200f\u2066-\u2069]/g, '');

export const PLACEHOLDER = /\{(\w+)\}/g;

export function tr<K extends MessageKey>(key: K, ...args: Args<K>): string {
  const params = args[0] as Record<string, ParamValue> | undefined;
  const template = messageTemplate(key, params?.count);
  if (!params) return template;
  return template.replace(PLACEHOLDER, (whole, name: string) => {
    const value = params[name];
    return value === undefined ? whole : typeof value === 'number' ? String(value) : isolate(String(value));
  });
}

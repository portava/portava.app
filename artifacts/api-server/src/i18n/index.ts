/**
 * Texts the server writes to people, in the person's language.
 *
 *   tr("vi", "notifications.tripInvite", { actor })
 *   tr(locale, "notifications.photos", { count })     singular/plural chosen by `count`
 *
 * The language is an argument, never a global: one process answers many people at once. Take it from
 * requestLocale(req) for an answer and from localesForUsers(db, ids) for a notice (locale.ts).
 * Works like the app's own tr() (travel-buddy-standalone/src/i18n/core.ts).
 */
import { en } from "./catalogs/en/index.js";
import { vi } from "./catalogs/vi/index.js";
import { ar } from "./catalogs/ar/index.js";
import { SOURCE_LOCALE, isRtlLocale, type ServerLocale } from "./locale.js";

export { localeForUser, localesForUsers, requestLocale, supportedLocale, visitorLocale, SERVER_LOCALES, SOURCE_LOCALE, type ServerLocale } from "./locale.js";

export type PluralEntry = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
/** A translated file: the keys of the English one. A missing key is written in English. */
export type Translation<T> = { [K in keyof T]?: T[K] extends string ? string : PluralEntry };
export type Catalog = Record<string, Record<string, string | PluralEntry> | undefined>;

type EnglishCatalog = typeof en;
type Namespace = keyof EnglishCatalog & string;
export type MessageKey = { [N in Namespace]: `${N}.${keyof EnglishCatalog[N] & string}` }[Namespace];
export type MessageParams = Record<string, string | number | null | undefined>;

const catalogs: Record<ServerLocale, Catalog> = { en, vi, ar };
const pluralRules = new Map<ServerLocale, Intl.PluralRules>();

export function pluralForm(locale: ServerLocale, count: number): Intl.LDMLPluralRule {
  let rules = pluralRules.get(locale);
  if (!rules) pluralRules.set(locale, rules = new Intl.PluralRules(locale));
  return rules.select(count);
}

/** A Latin name inside an Arabic sentence would drag its neighbours to the wrong side; these invisible marks prevent it. */
export const isolate = (locale: ServerLocale, value: string) => (value && isRtlLocale(locale) ? `\u2068${value}\u2069` : value);

export function render(catalogByLocale: Record<ServerLocale, Catalog>, locale: ServerLocale, key: string, params: MessageParams = {}): string {
  const dot = key.indexOf(".");
  const name = key.slice(dot + 1);
  // The name can be a word somebody typed (names.ts): "constructor" is not one of ours.
  const read = (from: ServerLocale) => { const namespace = catalogByLocale[from][key.slice(0, dot)]; return namespace && Object.hasOwn(namespace, name) ? namespace[name] : undefined; };
  const translated = read(locale);
  const entry = translated ?? read(SOURCE_LOCALE);
  if (entry === undefined) return key;
  const template = typeof entry === "string"
    ? entry
    : entry[pluralForm(translated === undefined ? SOURCE_LOCALE : locale, Number(params.count))] ?? entry.other;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name];
    return value === undefined || value === null ? whole : typeof value === "number" ? String(value) : isolate(locale, value);
  });
}

export const tr = (locale: ServerLocale, key: MessageKey, params?: MessageParams): string => render(catalogs, locale, key, params);

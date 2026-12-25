/**
 * Dates, times, numbers and lists inside the server's own sentences, as the reader writes them.
 * English keeps the exact form its sentence has always had, so each function is told that form.
 */
import { isFullWidth, type ServerLocale } from "./locale.js";

// Arabic and Thai: Gregorian years and 0-9 digits, like the app (travel-buddy-standalone/src/i18n/format.ts).
const TAGS: Record<Exclude<ServerLocale, "en">, string> = { vi: "vi-VN", ar: "ar-u-ca-gregory-nu-latn", ko: "ko-KR", zh: "zh-CN", es: "es-ES", pt: "pt-BR", fr: "fr-FR", ja: "ja-JP", th: "th-TH-u-ca-gregory-nu-latn" };

/** The tag for Intl. `english` is the one the English text of that place is written with. */
export const intlTag = (locale: ServerLocale, english = "en-US"): string => (locale === "en" ? english : TAGS[locale]);

/** A date or time in the parts the options name. The time zone belongs in the options. */
export function formatDate(
  locale: ServerLocale, value: Date | number | string, options: Intl.DateTimeFormatOptions, english = "en-US",
): string {
  return firstOfMonth(locale, new Date(value).toLocaleString(intlTag(locale, english), options));
}

/** A number with a fixed count of decimals: "1.5" in English, "1,5" in Vietnamese. */
export function formatDecimal(locale: ServerLocale, value: number, digits: number): string {
  if (locale === "en") return value.toFixed(digits);
  return value.toLocaleString(TAGS[locale], { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatNumber(locale: ServerLocale, value: number, options?: Intl.NumberFormatOptions, english = "en-US"): string {
  return value.toLocaleString(intlTag(locale, english), options);
}

/** A list inside a sentence. `english` is the separator the English sentence uses; other languages write "a, b and c". */
export function formatList(
  locale: ServerLocale, items: readonly string[], english = ", ", type: "conjunction" | "disjunction" = "conjunction",
): string {
  if (locale === "en") return items.join(english);
  if (locale === "th") return thaiList(items, type); const said = new Intl.ListFormat(TAGS[locale], { type }).format(items); return locale === "zh" ? said.replace(/(?<=[\w\u00c0-\u1eff])(?=[和或])|(?<=[和或])(?=[\w\u00c0-\u1eff])/gu, " ") : said; // "小明和小红", "Ana 和 Ben"
}

/** What stands between parts that have commas of their own. */
export const semicolon = (locale: ServerLocale): string => (locale === "ar" ? "؛ " : isFullWidth(locale) ? "；" : locale === "fr" ? "\u00a0; " : "; ");

const RANGE = /^(\d+(?:\.\d+)?)(?:[–-](\d+(?:\.\d+)?))?$/;

/**
 * An amount for a sentence whose English text carries the unit itself: "in about {min} min". Elsewhere the unit is
 * part of the value, because its form depends on the number: "10 دقائق", "11 دقيقة". A range may be given as "10–20".
 */
export function withUnit(locale: ServerLocale, amount: number | string, unit: "minute" | "hour" | "day" | "kilometer" | "meter"): string {
  const range = RANGE.exec(String(amount));
  if (locale === "en" || (!range && !Number.isFinite(Number(amount)))) return String(amount);
  const short = unit === "kilometer" || unit === "meter";
  const format = new Intl.NumberFormat(TAGS[locale], { style: "unit", unit, unitDisplay: short ? "short" : "long", maximumFractionDigits: 1 }) as
    Intl.NumberFormat & { formatRange(from: number, to: number): string };
  const said = range?.[2] ? format.formatRange(Number(range[1]), Number(range[2])) : format.format(Number(amount)); if (locale === "ja") return said.replace(/(?<=\d) (?=[^\p{Script=Latin}\d])/gu, ""); if (locale === "th") return said.replace("กม.", "km").replace("ม.", "m"); return locale === "zh" ? said.replace("公里", "km").replace("米", "m").replace(/(\d)(?=\p{L})/u, "$1 ") : said; // "10 分钟", "10分", "3 km", as the app writes them
}

/** "7:30 PM", as English sentences of the server write a time of day, on the 24-hour clock of the other languages. */
export function clockText(locale: ServerLocale, english: string): string {
  const [, hour, minute, half] = /^(\d{1,2}):(\d{2})\s?([AP])M$/u.exec(english) ?? [];
  if (locale === "en" || hour === undefined) return english;
  return `${String((Number(hour) % 12) + (half === "P" ? 12 : 0)).padStart(2, "0")}:${minute}`;
}

/** A moment for a reader whose time zone the server does not know: in UTC, and it says so. English texts have forms of their own. */
export function utcMoment(locale: ServerLocale, at: Date | number | string): string {
  return formatDate(locale, at, {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC", timeZoneName: "short",
  });
}

/** Between the things of a list that has no "and" in front of its last one. */
export const comma = (locale: ServerLocale): string => (locale === "ar" ? "، " : isFullWidth(locale) ? "、" : ", ");

/** Whole sentences behind one another. Chinese and Japanese have no space between them: their full stop is as wide as a letter. Thai has no full stop, only the space. */
export const sentences = (locale: ServerLocale, parts: readonly string[]): string => (isFullWidth(locale) ? parts.join(" ").replace(/(?<=[。！？；：…][”’）」』]?) /gu, "") : parts.join(" "));

/** What ends a sentence: nothing in Thai. */
export const fullStop = (locale: ServerLocale): string => (locale === "th" ? "" : isFullWidth(locale) ? "。" : ".");

/** Between a name and what is said about it: "title: …". */
export const colon = (locale: ServerLocale): string => (isFullWidth(locale) ? "：" : locale === "fr" ? "\u00a0: " : ": ");

/** "a, b และ c": the runtime puts only spaces between the things and none behind the "and". */
function thaiList(items: readonly string[], type: "conjunction" | "disjunction"): string {
  const last = items.at(-1) ?? "";
  return items.length < 2 ? last : `${items.slice(0, -1).join(", ")} ${type === "conjunction" ? "และ" : "หรือ"} ${last}`;
}

/**
 * French and Brazilian Portuguese call the first day of a month "the first", "1er juin" and "1º de junho", all others by their
 * number. Intl writes "1 juin". The app has the same rule.
 */
const firstOfMonth = (locale: ServerLocale, text: string): string =>
  (locale === "fr" ? text.replace(/(^|\D)1 (?=janv|févr|mars|avr|mai|juin|juil|août|sept|oct|nov|déc)/, (_one, before: string) => `${before}1er `) : locale === "pt" ? text.replace(/(^|\D)1 (?=de )/, (_one, before: string) => `${before}1º `) : text);

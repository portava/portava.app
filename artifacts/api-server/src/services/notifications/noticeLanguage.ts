/**
 * The language of a notice: the one its RECIPIENT reads the app in, never that of whoever caused it.
 *
 * A producer that tells one person gives words that depend on the reader as a function of the language
 * (LocalText); NotificationService and sendPushWithRetry look the language up. A producer that tells several
 * people reads all their languages in one go (noticeLocales) and passes each recipient theirs (`locale`).
 *
 * A language that cannot be read, or not within LANGUAGE_WAIT_MS, is English: no notice, and least of all a
 * safety notice, waits for its translation or is lost over it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { localesForUsers, SOURCE_LOCALE, tr, type ServerLocale } from "../../i18n/index.js";
import { within } from "../../lib/boundedReads.js";
import { logger } from "../../lib/logger.js"; import { comma } from "../../i18n/format.js";

/** A finished text (somebody's own words, a title), or one that is written for each language. */
export type LocalText = string | ((locale: ServerLocale) => string);

export const textIn = (locale: ServerLocale, text: LocalText): string => (typeof text === "function" ? text(locale) : text);

/** The longest a notice waits for the language of its reader. */
export const LANGUAGE_WAIT_MS = 1_000;
/** People in one read (localesForUsers reads as many at once). Several reads run side by side, so the wait stays one. */
const PEOPLE_PER_READ = 200;

export async function noticeLocales(db: SupabaseClient | null | undefined, userIds: readonly string[]): Promise<Map<string, ServerLocale>> {
  const ids = [...new Set(userIds.filter(Boolean))];
  const locales = new Map<string, ServerLocale>(ids.map((id) => [id, SOURCE_LOCALE]));
  const parts = Array.from({ length: Math.ceil(ids.length / PEOPLE_PER_READ) }, (_, n) => ids.slice(n * PEOPLE_PER_READ, (n + 1) * PEOPLE_PER_READ));
  if (!db) return locales;
  await Promise.all(parts.map(async (part) => {
    try {
      for (const [id, locale] of await within(LANGUAGE_WAIT_MS, "the language of the recipients", localesForUsers(db, part))) locales.set(id, locale);
    } catch (err) {
      logger.warn({ err, people: part.length }, "notice: the recipients' languages did not arrive in time, writing in English");
    }
  }));
  return locales;
}

export async function noticeLocale(db: SupabaseClient | null | undefined, userId: string): Promise<ServerLocale> {
  return (await noticeLocales(db, [userId])).get(userId) ?? SOURCE_LOCALE;
}

// Arabic and Thai: Gregorian years and 0-9 digits, as the app writes them. English keeps the form these notices always had.
const TAGS: Record<ServerLocale, string> = { en: "en-US", vi: "vi-VN", ar: "ar-u-ca-gregory-nu-latn", ko: "ko-KR", zh: "zh-CN", es: "es-ES", pt: "pt-BR", fr: "fr-FR", ja: "ja-JP", th: "th-TH-u-ca-gregory-nu-latn" };

/** A date or a time inside a notice. The time zone belongs in the options. An invalid date reads "Invalid Date" and does not throw. */
export function noticeDate(locale: ServerLocale, at: Date | number | string, options: Intl.DateTimeFormatOptions): string {
  return new Date(at).toLocaleString(TAGS[locale], options);
}

export const noticeNumber = (locale: ServerLocale, value: number): string => new Intl.NumberFormat(TAGS[locale]).format(value);

/** Somebody's own words between the app's. In Arabic they keep their direction (Unicode isolates), or Latin ones would drag their neighbours along. */
export const ownWords = (locale: ServerLocale, words: string): string => (locale === "ar" ? `\u2068${words}\u2069` : words);

/** Titles one after another. */
export function noticeList(locale: ServerLocale, items: readonly string[]): string {
  return items.map((item) => ownWords(locale, item)).join(comma(locale));
}

/** A person's name inside a notice. A producer that may not or cannot name them passes "". */
export const nameOrSomeone = (locale: ServerLocale, name: string | null | undefined): string => name || tr(locale, "common.someone");

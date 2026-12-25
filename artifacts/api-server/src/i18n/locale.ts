import type { Request } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../lib/logger.js";

/**
 * The languages the server writes to people in. The same set as the app's own
 * (travel-buddy-standalone/src/i18n/locales.ts); src/test/serverI18n.test.ts compares the two.
 */
export const SERVER_LOCALES = ["en", "vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const;
export type ServerLocale = (typeof SERVER_LOCALES)[number];
export const SOURCE_LOCALE = "en" satisfies ServerLocale;
const RTL: ReadonlySet<ServerLocale> = new Set(["ar"]);

export const isRtlLocale = (locale: ServerLocale): boolean => RTL.has(locale);

/** "vi-VN" is "vi", "es-MX" is "es" and "pt-PT" is "pt". Null for a language we do not write in, and for Traditional Chinese: our `zh` is Simplified, which is another way of writing. */
export function supportedLocale(tag: unknown): ServerLocale | null {
  if (typeof tag !== "string") return null;
  const [language, ...rest] = tag.trim().toLowerCase().split(/[-_]/); if (language === "zh" && isTraditional(rest)) return null;
  return SERVER_LOCALES.find((locale) => locale === language) ?? null;
}

type Asking = Pick<Request, "headers">;

/**
 * The language the app is in, for the texts in an answer to it: one bare tag, `Accept-Language: vi`. A list with
 * weights is the phone's own. App versions from before the translation send that or nothing, are English throughout
 * and compare some of our sentences word for word, so they keep getting the English they know.
 */
export function requestLocale(req: Asking): ServerLocale {
  const header = req.headers["accept-language"];
  return (typeof header === "string" && !/[,;]/.test(header) && supportedLocale(header)) || SOURCE_LOCALE;
}

/** The language of somebody who opens a page of ours in a browser, which sends a weighted list. The bare "zh" that browsers add behind "zh-TW" by themselves stands for it. */
export function visitorLocale(req: Asking): ServerLocale {
  const header = req.headers["accept-language"];
  if (typeof header !== "string") return SOURCE_LOCALE;
  const wanted = header.split(",").map((part) => {
    const [tag, ...options] = part.split(";");
    const q = options.map((option) => /^\s*q=([\d.]+)\s*$/.exec(option)?.[1]).find(Boolean);
    return { tag: tag!.trim().toLowerCase(), locale: supportedLocale(tag), q: q === undefined ? 1 : Number(q) };
  }).filter((choice) => choice.q > 0);
  // sort() is stable, so equal weights keep the order they were written in.
  wanted.sort((a, b) => b.q - a.q); const traditional = wanted.findIndex(({ tag, locale }) => /^zh[-_]/.test(tag) && locale === null); return wanted.find(({ tag, locale }, i) => locale !== null && !(tag === "zh" && traditional >= 0 && traditional < i))?.locale ?? SOURCE_LOCALE;
}

const IDS_PER_READ = 200;

/**
 * The language each person reads the app in (profiles.default_language, written by the app), for texts sent
 * when they are not asking: notifications, pushes, e-mails. One read per 200 people, never one per person.
 * Someone with no stored language, or whose language could not be read, gets English: a notice in the wrong
 * language is better than none, so this never throws.
 */
export async function localesForUsers(
  db: SupabaseClient | null | undefined, userIds: readonly string[],
): Promise<Map<string, ServerLocale>> {
  const ids = [...new Set(userIds.filter(Boolean))];
  const locales = new Map<string, ServerLocale>(ids.map((id) => [id, SOURCE_LOCALE]));
  if (!db) return locales;
  for (let start = 0; start < ids.length; start += IDS_PER_READ) {
    const chunk = ids.slice(start, start + IDS_PER_READ);
    try {
      const { data, error } = await db.from("profiles").select("id, default_language").in("id", chunk);
      if (error) throw error;
      for (const row of (data ?? []) as { id: string; default_language: string | null }[]) {
        const locale = supportedLocale(row.default_language);
        if (locale && locales.has(row.id)) locales.set(row.id, locale);
      }
    } catch (err) {
      logger.warn({ err, people: chunk.length }, "i18n: stored languages could not be read, writing in English");
    }
  }
  return locales;
}

export async function localeForUser(db: SupabaseClient | null | undefined, userId: string): Promise<ServerLocale> {
  return (await localesForUsers(db, [userId])).get(userId) ?? SOURCE_LOCALE;
}

/** The parts of a "zh-…" tag behind the language: by the script it names, else by the places that write Traditional Chinese. */
const isTraditional = (rest: readonly string[]): boolean => rest.includes("hant") || (!rest.includes("hans") && rest.some((part) => part === "tw" || part === "hk" || part === "mo"));

/** The language of a page of ours for the browser, which chooses the shapes of Chinese characters by it. Our Portuguese is that of Brazil. */
export const htmlLanguage = (locale: ServerLocale): string => (locale === "zh" ? "zh-Hans" : locale === "pt" ? "pt-BR" : locale);

/** Chinese and Japanese: signs as wide as a letter ("。" and "："), and no space behind them. */
export const isFullWidth = (locale: ServerLocale): boolean => locale === "zh" || locale === "ja";

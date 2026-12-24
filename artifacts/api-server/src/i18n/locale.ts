import type { Request } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../lib/logger.js";

/**
 * The languages the server writes to people in. The same set as the app's own
 * (travel-buddy-standalone/src/i18n/locales.ts); src/test/serverI18n.test.ts compares the two.
 */
export const SERVER_LOCALES = ["en", "vi", "ar"] as const;
export type ServerLocale = (typeof SERVER_LOCALES)[number];
export const SOURCE_LOCALE: ServerLocale = "en";
const RTL: ReadonlySet<ServerLocale> = new Set(["ar"]);

export const isRtlLocale = (locale: ServerLocale): boolean => RTL.has(locale);

/** "vi-VN" is "vi". Null for a language we do not write in. */
export function supportedLocale(tag: unknown): ServerLocale | null {
  if (typeof tag !== "string") return null;
  const language = tag.trim().toLowerCase().split(/[-_]/)[0];
  return SERVER_LOCALES.find((locale) => locale === language) ?? null;
}

/**
 * The language of one request, for texts in its answer. The app sends its own language as a plain
 * `Accept-Language: vi`; a browser sends a weighted list. English when neither names a language we have.
 */
export function requestLocale(req: Pick<Request, "headers">): ServerLocale {
  const header = req.headers["accept-language"];
  if (typeof header !== "string") return SOURCE_LOCALE;
  const wanted = header.split(",").map((part) => {
    const [tag, ...options] = part.split(";");
    const q = options.map((option) => /^\s*q=([\d.]+)\s*$/.exec(option)?.[1]).find(Boolean);
    return { locale: supportedLocale(tag), q: q === undefined ? 1 : Number(q) };
  }).filter((choice): choice is { locale: ServerLocale; q: number } => choice.locale !== null && choice.q > 0);
  // sort() is stable, so equal weights keep the order they were written in.
  return wanted.sort((a, b) => b.q - a.q)[0]?.locale ?? SOURCE_LOCALE;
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

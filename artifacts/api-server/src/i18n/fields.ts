import type { RequestHandler } from "express";
import { requestLocale, SOURCE_LOCALE, type ServerLocale } from "./index.js";

/**
 * Our own sentences inside a deep answer, in the reader's language.
 *
 * A passport, a layover or a map is put together from many parts, stored, cached and fresh, which all speak English.
 * `fields` names the places where our sentences stand; `read` translates one (i18n/stored.ts) and gives any other text
 * back as it is. Names and titles that people typed are in other fields and are not looked at. The answer is copied:
 * parts of it may belong to a cache that the next reader shares.
 */
export function inFields<T>(answer: T, fields: ReadonlySet<string>, read: (english: string) => string): T {
  const copy = (value: unknown, ours: boolean): unknown => {
    if (typeof value === "string") return ours ? read(value) : value;
    if (Array.isArray(value)) return value.map((item) => copy(item, ours));
    // Only plain objects: a Date or a Buffer writes itself into JSON its own way.
    if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item, fields.has(key))]));
  };
  return copy(answer, false) as T;
}

/** The same for every successful JSON answer of the routes it is mounted on. English readers get the answer untouched, unless rows in it can hold a former name of the app (`english`). */
export function answersInReadersLanguage(translate: (locale: ServerLocale, answer: unknown) => unknown, { english = false } = {}): RequestHandler {
  return (req, res, next) => {
    const locale = requestLocale(req);
    if (english || locale !== SOURCE_LOCALE) {
      const json = res.json.bind(res);
      res.json = (answer: unknown) => json(res.statusCode < 400 ? translate(locale, answer) : answer);
    }
    next();
  };
}

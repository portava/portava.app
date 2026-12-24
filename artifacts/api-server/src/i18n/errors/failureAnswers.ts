/**
 * The answer to a refused or failed request, in the language the app is set to. Mounted once, in app.ts, before
 * everything that can refuse, so it also covers the rate limiter and the global error handler.
 *
 * Only the sentence written for a person changes: `message`, `detail`, and `error` where a route puts the sentence
 * there. Codes, ids, values and what people wrote stay as they are; so do streams and files, which do not go through
 * res.json.
 */
import type { NextFunction, Request, Response } from "express";
import { logger } from "../../lib/logger.js";
import { requestLocale, SOURCE_LOCALE, type ServerLocale } from "../locale.js";
import { translateFailure } from "./translate.js";

const SENTENCE_FIELDS = ["message", "error", "detail"] as const;
type Body = Record<string, unknown>;
const isObject = (value: unknown): value is Body => typeof value === "object" && value !== null && !Array.isArray(value);

/** One refusal in `locale`, or null when it stays English. It never throws: the refusal matters more than its language. */
function inLanguage(locale: ServerLocale, english: string): string | null {
  try { return translateFailure(locale, english); } catch (err) { logger.error({ err, locale }, "i18n: a refusal could not be translated, answering in English"); return null; }
}

/** For the few routes that refuse with status 200 and the sentence in a field of their own. */
export const refusalInLanguage = (req: Pick<Request, "headers">, english: string): string => inLanguage(requestLocale(req), english) ?? english;

/** The same body with its sentence translated; the body itself when there is nothing to translate. */
export function failureInLanguage(locale: ServerLocale, status: number, body: unknown): unknown {
  if (!isObject(body) || (status < 400 && body.ok !== false)) return body;
  const translated: Body = {};
  for (const field of SENTENCE_FIELDS) {
    const text = body[field];
    const said = typeof text === "string" ? inLanguage(locale, text) : null;
    if (said !== null) translated[field] = said;
  }
  return Object.keys(translated).length ? { ...body, ...translated } : body;
}

export function translateFailureAnswers(req: Request, res: Response, next: NextFunction): void {
  const locale = requestLocale(req);
  if (locale !== SOURCE_LOCALE) {
    const json = res.json;
    res.json = function (this: Response, body?: unknown) {
      const answer = failureInLanguage(locale, this.statusCode, body);
      if (answer !== body) this.vary("Accept-Language");
      return json.call(this, answer);
    } as Response["json"];
  }
  next();
}

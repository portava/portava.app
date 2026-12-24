/**
 * The answer to a refused or failed request, in the language the app is set to. Mounted once, in app.ts, before
 * everything that can refuse, so it also covers the rate limiter and the global error handler.
 *
 * Only the sentence written for a person changes: `message`, `detail`, `error` where a route puts the sentence
 * there, and the `message` of each entry in `issues` (the fields a check refused). Codes, ids, values and what
 * people wrote stay as they are; so do streams and files, which do not go through res.json.
 */
import type { NextFunction, Request, Response } from "express";
import { requestLocale, SOURCE_LOCALE, type ServerLocale } from "../locale.js";
import { translateFailure } from "./translate.js";

const SENTENCE_FIELDS = ["message", "error", "detail"] as const;
type Body = Record<string, unknown>;
const isObject = (value: unknown): value is Body => typeof value === "object" && value !== null && !Array.isArray(value);

/** The same body with its sentence translated; the body itself when there is nothing to translate. */
export function failureInLanguage(locale: ServerLocale, status: number, body: unknown): unknown {
  if (!isObject(body) || (status < 400 && body.ok !== false)) return body;
  const translated: Body = {};
  for (const field of SENTENCE_FIELDS) {
    const text = body[field];
    const said = typeof text === "string" ? translateFailure(locale, text) : null;
    if (said !== null) translated[field] = said;
  }
  if (Array.isArray(body.issues)) {
    const issues = body.issues.map((issue) => {
      const said = isObject(issue) && typeof issue.message === "string" ? translateFailure(locale, issue.message) : null;
      return said === null ? issue : { ...issue, message: said };
    });
    if (issues.some((issue, i) => issue !== (body.issues as unknown[])[i])) translated.issues = issues;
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

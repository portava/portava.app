import type { NextFunction, Request, Response } from "express";

/**
 * JSON answers carry texts in the reader's language, so whoever keeps one must keep it per language.
 * Added when the answer is written, because some handlers set the whole Vary header themselves.
 * Pictures and files do not go through json() and stay one copy for everybody.
 */
export function varyJsonByLanguage(_req: Request, res: Response, next: NextFunction): void {
  const json = res.json;
  res.json = function jsonByLanguage(body) {
    if (!res.headersSent) res.vary("Accept-Language");
    return json.call(res, body);
  };
  next();
}

import type { RequestHandler } from "express";

/**
 * An answer to somebody who is signed in belongs to that person. Nothing on the way may keep it, and a phone that is
 * handed to somebody else must not find it: that holds for an error as much as for a list.
 *
 * Every signed-in request carries an Authorization header (lib/http.ts), so its presence decides, whether the token is
 * good or not. This is only where an answer starts. A route that sets its own Cache-Control replaces it: public photos,
 * counts that are the same for everybody, streams. Requests without the header are left alone.
 */
export const privateByDefault: RequestHandler = (req, res, next) => {
  if (req.headers.authorization !== undefined) res.setHeader("Cache-Control", "private, no-store");
  next();
};

import type { RequestHandler } from "express";

const STAMP = /^_=\d+$/;

/**
 * Takes the time stamp out of the address before any route reads the query.
 *
 * On a phone, React Native's fetch (the whatwg-fetch library) adds `_=<time>` to every GET and
 * HEAD that must not be cached. It carries nothing for us, but the reads that allow only the
 * parameters they know (`.strict()`, or a count of the keys) refused the whole request for it:
 * the map of a layover plan, the fare list of a Trail, the calendar search of a trip.
 *
 * Only `_` with digits goes; an unknown parameter of any other shape still reaches the route
 * and is still refused there. req.query is read from req.url, so changing that is enough.
 */
export const dropCacheStamp: RequestHandler = (req, _res, next) => {
  const at = req.method === "GET" || req.method === "HEAD" ? req.url.indexOf("?") : -1;
  if (at >= 0) {
    const parts = req.url.slice(at + 1).split("&");
    const kept = parts.filter((part) => !STAMP.test(part));
    if (kept.length < parts.length) req.url = req.url.slice(0, at) + (kept.length ? `?${kept.join("&")}` : "");
  }
  next();
};

/**
 * destinationScope — the opt-in country scope shared by the Gems, Events and
 * Pulse owners for the destination guide (/destination/:slug?kind=country).
 *
 * The scope is a query parameter, `countryCode` (ISO-3166-1 alpha-2). It is
 * parsed strictly: a value that is not exactly a registry code is REFUSED by the
 * caller (400), never reinterpreted as a name and never dropped, because dropping
 * it would silently widen a country page into the general feed.
 *
 * `hidden_gems.country` and `events.country` are free text with no code column,
 * so the filter is the registry's own label set for the code (canonical name +
 * aliases), matched case-insensitively IN THE QUERY so it applies before the
 * ranking pool / page limit. A row whose country is blank or unknown to the
 * registry matches nothing: no authoritative fact, no match.
 */
import { countryLabelsForCode, parseCountryCodeParam } from "./countryCodes.js";

export type CountryScope = { ok: true; code: string | null } | { ok: false };

/** `undefined`/"" → no scope; a valid code → scoped; anything else → refused. */
export function readCountryScope(raw: unknown): CountryScope {
  if (raw === undefined || raw === null || raw === "") return { ok: true, code: null };
  const code = parseCountryCodeParam(raw);
  return code ? { ok: true, code } : { ok: false };
}

/** PostgREST `.or()` expression matching a free-text country column to `code`. */
export function countryColumnOr(column: string, code: string): string {
  const quote = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  return countryLabelsForCode(code).map((l) => `${column}.ilike.${quote(l)}`).join(",");
}

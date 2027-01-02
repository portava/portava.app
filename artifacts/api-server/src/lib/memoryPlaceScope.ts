/**
 * Place selection for GET /memories.
 *
 * The client sends a canonical location id, or a city, plus a country when it
 * has one. This module only reads the request; it never widens it. A request
 * that names a place but cannot be understood is refused, because answering it
 * as the general feed would show every place for one that was asked for.
 *
 * PURE: no database access.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT = 120;
const PLACE_KEYS = ["canonicalLocationId", "city", "country"] as const;

export interface MemoryPlaceScope {
  canonical: string | null;
  city: string | null;
  country: string | null;
}

export type MemoryPlaceScopeResult =
  | { kind: "none" }
  | { kind: "scoped"; scope: MemoryPlaceScope }
  | { kind: "invalid"; message: string };

export function parseMemoryPlaceScope(query: Record<string, unknown>): MemoryPlaceScopeResult {
  // Any key that looks like a place parameter counts as naming a place, so a
  // near miss (`city[a]`, `City`) is refused and never read as "no place".
  const lowered = PLACE_KEYS.map((k) => k.toLowerCase());
  const looksLikePlace = Object.keys(query).some((key) => lowered.some((l) => key.toLowerCase().startsWith(l)));
  const present = PLACE_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(query, k));
  if (!looksLikePlace) return { kind: "none" };
  if (Object.keys(query).some((key) => lowered.some((l) => key.toLowerCase().startsWith(l)) && !(PLACE_KEYS as readonly string[]).includes(key))) {
    return { kind: "invalid", message: "Choose one valid place." };
  }

  const read = (key: (typeof PLACE_KEYS)[number]): string | null | "bad" => {
    if (!present.includes(key)) return null;
    const v = query[key];
    if (typeof v !== "string") return "bad"; // repeated or nested parameter
    const t = v.normalize("NFC").trim();
    if (t === "" || t.length > MAX_TEXT || /[\u0000-\u001f\u007f]/.test(t)) return "bad";
    return t;
  };

  const canonical = read("canonicalLocationId");
  const city = read("city");
  const country = read("country");
  if (canonical === "bad" || city === "bad" || country === "bad") {
    return { kind: "invalid", message: "Choose one valid place." };
  }
  if (canonical !== null && !UUID.test(canonical)) {
    return { kind: "invalid", message: "Choose one valid place." };
  }
  return {
    kind: "scoped",
    scope: { canonical: canonical ? canonical.toLowerCase() : null, city, country },
  };
}

/** What the served (already coarsened) row must show for it to belong to this place. */
export function servedRowMatchesScope(row: any, scope: MemoryPlaceScope): boolean {
  if (scope.canonical !== null && String(row?.canonical_location_id ?? "").toLowerCase() !== scope.canonical) return false;
  if (scope.city !== null && row?.location_city !== scope.city) return false;
  if (scope.country !== null && row?.location_country !== scope.country) return false;
  return true;
}

/** The finest-precision rungs a stored row may hold and still show this selection to a non-owner. */
export function rungsThatShowScope(scope: MemoryPlaceScope): string[] {
  if (scope.canonical !== null) return ["exact", "venue"];
  if (scope.city !== null) return ["exact", "venue", "neighborhood", "city"];
  return ["exact", "venue", "neighborhood", "city", "country"];
}

// ── Keyset cursor: "<created_at>" (older clients) or "<created_at>|<id>" ──────

export interface MemoryFeedCursor { at: string; id: string | null }

// Strict on purpose: the value is placed in a PostgREST filter, so only an ISO
// timestamp is accepted, never anything the filter grammar could read as syntax.
const CURSOR_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

export function parseFeedCursor(raw: string | null): MemoryFeedCursor | null | "bad" {
  if (raw === null || raw === "") return null;
  const [at, id, ...rest] = raw.split("|");
  if (rest.length > 0 || !at || !CURSOR_AT.test(at) || Number.isNaN(Date.parse(at))) return "bad";
  if (id !== undefined && !UUID.test(id)) return "bad";
  return { at, id: id ? id.toLowerCase() : null };
}

export function formatFeedCursor(row: { created_at: string; id: string }): string {
  return `${row.created_at}|${row.id}`;
}

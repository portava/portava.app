/**
 * canonicalLocations — the server half of the universal location service.
 *
 * Responsibilities:
 *  - Normalize location names so provider variants compare equal
 *    ("Cebu City" / "Cebu" / "city of cebu" -> "cebu").
 *  - Resolve any Place-shaped object to a canonical_locations row
 *    (find-or-create), merging provider ids and aliases as variants appear.
 *  - Degrade gracefully: if the table is missing or the DB is down, callers
 *    get `canonicalId: null` and everything else keeps working.
 *
 * The matching core (`matchCanonical`) is a pure function so it can be
 * unit-tested without a database.
 */
import type { SupabaseClient } from "@supabase/supabase-js"; import { isTableAbsentError } from "./tableAbsence"; // one line: census docs cite this file by line
import { logger as rootLogger } from "./logger"; import { isPhonePosition, namesNoPlace, roundToTownPrecision } from "./phonePosition"; import { LATIN_LETTER_FOLD, LATIN_MARKS_RE } from "./latinLetterFold"; // §73: the stroke/hook/bar table; §77: the four Latin mark blocks

const logger = rootLogger.child({ lib: "canonicalLocations" });

// ── Types ─────────────────────────────────────────────────────────────────────

/** Mirror of the client Place shape (only the fields the resolver reads). */
export interface PlaceInput {
  id: string;
  type: string;
  name: string;
  displayName?: string | null;
  city?: string | null;
  district?: string | null;
  region?: string | null;
  country?: string | null;
  countryCode?: string | null;
  postalCode?: string | null;
  lat?: number | null;
  lng?: number | null; source?: string | null; // "gps": the position is the phone's own (lib/phonePosition)
}

export interface CanonicalRow {
  id: string;
  kind: string;
  name: string;
  normalized_name: string;
  /**
   * Diacritic/stroke-folded search key (§10). Populated by the
   * `search_key` STORED generated column added in migration 2220 (mirrors
   * `searchKey()` below). Optional here so pre-migration rows and unit
   * fixtures without the column still type-check; the folded resolver falls
   * back to `normalized_name` when it is absent.
   */
  search_key?: string | null;
  display_name: string;
  city: string | null;
  region: string | null;
  country: string | null;
  country_code: string | null;
  postal_code: string | null;
  lat: number | null;
  lng: number | null;
  provider_ids: Record<string, string>;
  aliases: string[];
}

export interface ResolveResult {
  canonicalId: string | null;
  /** Canonical fields to merge over the input place (may be empty on failure). */
  canonical: Partial<{
    name: string;
    displayName: string;
    city: string | null;
    region: string | null;
    country: string | null;
    countryCode: string | null;
    postalCode: string | null;
    lat: number | null;
    lng: number | null;
  }>;
}

// ── Name normalization ────────────────────────────────────────────────────────

const GENERIC_PREFIX = /^(?:city|municipality|province|district|town) of\s+/;
const GENERIC_SUFFIX = /\s+(?:city|municipality|metro)$/;

/**
 * Normalize a location name for comparison:
 * lowercase, strip diacritics, drop punctuation, collapse whitespace, and
 * remove generic prefixes/suffixes ("Cebu City" -> "cebu", "City of Manila"
 * -> "manila"). Output only contains [a-z0-9 ] so it is safe in queries.
 */
export function normalizeLocationName(name: string): string {
  let n = name
    .normalize("NFD")
    .replace(LATIN_MARKS_RE, "") // diacritics: all four Latin combining blocks, U+0300–U+036F, U+1AB0–U+1AFF, U+1DC0–U+1DFF, U+FE20–U+FE2F (§77)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")    // punctuation -> space
    .replace(/\s+/g, " ")
    .trim();
  const stripped = n.replace(GENERIC_PREFIX, "").replace(GENERIC_SUFFIX, "").trim();
  // Never strip down to nothing ("Mexico City" -> "mexico", fine; "City" -> keep "city")
  return stripped.length > 0 ? stripped : n;
}

// ── Stroke / hook / bar letter fold (§10; census-discovery §73, DV-20 and B01) ──
//
// Unicode NFD (used by normalizeLocationName) decomposes a *precomposed base +
// combining mark*, but a Latin letter whose mark is a STROKE, BAR, HOOK, CURL,
// TAIL or LOOP through or on the glyph (đ, ø, ł, ƀ, ƙ, ȥ, …) has NO canonical
// decomposition: NFD leaves it whole and the `[^a-z0-9\s]` strip then DELETES it.
// For Đà Nẵng (a launch city) that turned "Đà Nẵng" into "a nang", which never
// matches a typed "da nang". The client Phase-1 SDK hit and fixed this exact bug.
//
// THE TABLE is lib/latinLetterFold's LATIN_LETTER_FOLD (§73): every Latin letter
// named "LATIN … LETTER X WITH …" (or BARRED X / X BAR) folds as X does, the
// other case of each wherever Unicode puts it, ſ and ı, and 2220's eth and İ.
// Until §73 this was fourteen letters (đ Đ ø Ø ł Ł ħ Ħ ŧ Ŧ ð Ð ı İ), applied to
// the raw text only, so Ǿ ǿ (Ø/ø + acute) never met it and Ƀ Ƙ ȥ … had no entry:
// "Ǿresund" keyed `resund` (B01) and 114 of the 398 letters in U+00C0–U+024F
// were deleted from a Trail slug (DV-20). strokeFold now applies the table as
// typed AND to the decomposition. ß æ œ þ ŋ are NOT in it: census-discovery
// §66.9 owner question 4 is open.
//
// discoveryLetterFoldCompleteness.test.ts enumerates every Latin letter Node
// knows; 3440 and 3441 carry the same table to SQL, and the db suites run both.
// Only the derived key is folded, never `name`/`display_name`.
// It still runs BEFORE normalizeLocationName, on the text and on its NFD form.
// STROKE_FOLD keeps its name: the census, 2220 and the tests all call the table that.
export const STROKE_FOLD: Readonly<Record<string, string>> = LATIN_LETTER_FOLD;
const STROKE_FOLD_RE = new RegExp(`[${Object.keys(STROKE_FOLD).join("")}]`, "gu"), STROKE_FOLD_ANY = new RegExp(STROKE_FOLD_RE.source, "u");
const foldTable = (s: string) => s.replace(STROKE_FOLD_RE, (ch) => STROKE_FOLD[ch] ?? ch);

/**
 * Fold stroke/hook/bar Latin letters (đ→d, ø→o, ƀ→b, …) to their base letter, as typed AND
 * inside a decomposition (Ǿ is Ø + acute: → ó). Pure, idempotent; other text is unchanged.
 */
export function strokeFold(s: string): string {
  if (!s) return s;
  const direct = foldTable(s), nfd = direct.normalize("NFD"); // §73: the table ran before NFD, so Ǿ ǿ ẛ never met it
  return STROKE_FOLD_ANY.test(nfd) ? foldTable(nfd).normalize("NFC") : direct;
}

/**
 * The canonical geographic SEARCH KEY for a name: stroke-fold then the existing
 * diacritic/case/punctuation normalization. Diacritic- and case-insensitive,
 * never mutating the stored display spelling.
 *   searchKey("Đà Nẵng") === searchKey("da nang") === "da nang"
 *   searchKey("Ho Chi Minh City")                  === "ho chi minh"
 * The `search_key` generated column (2220, recomputed by 3440) holds the same
 * value in SQL, so the query side and the stored side always fold the same way.
 */
export function searchKey(name: string): string {
  return normalizeLocationName(strokeFold(name));
}

// ── Canonical city keys (shared with the intelligence graph) ─────────────────
//
// Known misspellings/variants observed in live rows that normalization alone
// cannot collapse. Keys and values are already-normalized names
// (post-normalizeLocationName). "cebu city"→"cebu" and "new york city"→
// "new york" are handled by the generic suffix strip; this map is only for
// true misspellings and abbreviations.
export const CITY_NAME_ALIASES: Record<string, string> = {
  "siargoa": "siargao",   // common misspelling of Siargao
  "nyc": "new york",
};

// ── City abbreviations / transliterations / misspellings (§10, §11) ───────────
//
// Maps an already-`searchKey`ed query form to the `searchKey` of the CANONICAL
// city it means, so free text resolves to a city ID (not merely a country).
// The audit flagged that "hcmc"/"saigon"/"danang" resolved to a COUNTRY at best;
// these entries resolve them to the canonical CITY row instead.
//
// Keys and values are POST-searchKey (lowercase, diacritic/stroke-folded, and —
// crucially — the generic "city" suffix is already stripped, so "Ho Chi Minh
// City" canonicalizes to "ho chi minh"). Never destructive: this only steers the
// LOOKUP KEY; stored display spelling is untouched (§10).
export const CITY_GEO_ALIASES: Record<string, string> = {
  // Ho Chi Minh City — abbreviation + historical/local name + spacing variants.
  "hcmc": "ho chi minh",
  "saigon": "ho chi minh",
  "sai gon": "ho chi minh",
  "hochiminh": "ho chi minh",
  // Đà Nẵng — closed-up spelling and its airport-adjacent shorthand.
  "danang": "da nang",
  // Phú Quốc — the canonical example misspelling ("phu qouc") + closed-up form.
  "phu qouc": "phu quoc",
  "phuquoc": "phu quoc",
  // Other launch-city shorthands.
  "ft lauderdale": "fort lauderdale",
  "krung thep": "bangkok",
};

/**
 * Resolve a raw query to its canonical geographic lookup key: `searchKey` it,
 * then apply the abbreviation/misspelling alias dictionary. Returns the folded
 * key the canonical registry is indexed by. Non-aliased input just returns its
 * own `searchKey`.
 */
export function resolveGeoAlias(rawOrKey: string): string {
  const key = searchKey(rawOrKey);
  return CITY_GEO_ALIASES[key] ?? CITY_NAME_ALIASES[key] ?? key;
}

// Junk/fragment strings seen in live city columns that must never become
// city nodes ("san" is a truncated "San ..." fragment, not a city).
const JUNK_CITY_NAMES = new Set([
  "san", "n a", "na", "none", "null", "unknown", "undefined", "test",
]);

/**
 * Canonical city key for grouping/aggregation: normalized name with known
 * misspellings collapsed and junk fragments rejected. Returns null when the
 * input is empty, junk, or too short to be a real city name.
 *
 * "Cebu City" / "cebu" -> "cebu"; "New York City" -> "new york";
 * "Siargoa" -> "siargao"; "san" -> null.
 */
export function canonicalCityKey(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const norm = normalizeLocationName(s);
  const key = CITY_NAME_ALIASES[norm] ?? norm;
  if (key.length < 2 || JUNK_CITY_NAMES.has(key)) return null;
  return key;
}

/** Coarse kind classes: matching rules differ per class. */
export type KindClass = "admin" | "city" | "venue";

export function kindClass(type: string): KindClass {
  switch (type) {
    case "country":
    case "region":
      return "admin";
    case "city":
    case "town":
    case "district":
    case "neighborhood":
      return "city";
    default:
      return "venue"; // place | landmark | airport | anything else
  }
}

export function haversineKm(
  aLat: number, aLng: number, bLat: number, bLng: number,
): number {
  const R = 6371;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLng = ((bLng - aLng) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) *
    Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Extract {provider, providerId} from a Place id like "nominatim-12345". */
export function providerKeyOf(placeId: string): { provider: string; providerId: string } | null {
  const m = /^(nominatim|foursquare|maptiler|google)-(.+)$/.exec(placeId);
  if (!m) return null;
  return { provider: m[1], providerId: m[2] };
}

// Max distance (km) for two same-named locations to be considered the same.
const CITY_MATCH_KM = 50;
const VENUE_MATCH_KM = 1.5;

/**
 * Pure matching core: given candidate rows (pre-filtered by name/provider),
 * pick the row that IS this place, or null if none qualifies.
 *
 * Rules:
 *  1. Shared provider id -> same location, always.
 *  2. Same kind class + compatible country + same normalized name (or alias)
 *     + geographic proximity when both sides have coordinates
 *     (50 km for city-class, 1.5 km for venue-class, unlimited for admin).
 *     Missing coordinates on either side -> name+country is enough.
 */
export function matchCanonical(rows: CanonicalRow[], place: PlaceInput): CanonicalRow | null {
  const pk = providerKeyOf(place.id);
  if (pk) {
    const byProvider = rows.find((r) => r.provider_ids?.[pk.provider] === pk.providerId);
    if (byProvider) return byProvider;
  }

  const norm = normalizeLocationName(place.name);
  const cls = kindClass(place.type);
  const cc = place.countryCode?.toUpperCase() ?? null;
  const countryNorm = place.country ? normalizeLocationName(place.country) : null;

  for (const row of rows) {
    if (kindClass(row.kind) !== cls) continue;

    // Country compatibility: equal codes, or fall back to country-name compare,
    // or one side unknown (null) — unknown never disqualifies.
    const rowCc = row.country_code?.toUpperCase() ?? null;
    if (cc && rowCc && cc !== rowCc) continue;
    if (!cc || !rowCc) {
      const rowCountryNorm = row.country ? normalizeLocationName(row.country) : null;
      if (countryNorm && rowCountryNorm && countryNorm !== rowCountryNorm) continue;
    }

    const nameHit =
      row.normalized_name === norm || (row.aliases ?? []).includes(norm);
    if (!nameHit) continue;

    if (
      place.lat != null && place.lng != null &&
      row.lat != null && row.lng != null &&
      cls !== "admin"
    ) {
      const maxKm = cls === "city" ? CITY_MATCH_KM : VENUE_MATCH_KM;
      if (haversineKm(place.lat, place.lng, row.lat, row.lng) > maxKm) continue;
    }
    return row;
  }
  return null;
}

// ── Resolution (find-or-create) ───────────────────────────────────────────────

const TABLE = "canonical_locations";

// place.id -> ResolveResult, 1 h TTL. Provider ids are stable so this is safe.
const resolveCache = new Map<string, { result: ResolveResult; ts: number }>();
const RESOLVE_CACHE_TTL_MS = 60 * 60 * 1000;
const inFlight = new Map<string, Promise<ResolveResult>>();

let tableMissingLogged = false;
const NULL_RESULT: ResolveResult = { canonicalId: null, canonical: {} };

function isMissingTable(err: any): boolean {
  // lib/tableAbsence. The old `canonical_locations` + "not exist" message test read a 42703
  // `column canonical_locations.<col> does not exist` as an absent table: suggest answered [].
  return isTableAbsentError(err);
}

function rowToCanonicalFields(row: CanonicalRow): ResolveResult["canonical"] {
  return {
    name: row.name,
    displayName: row.display_name,
    city: row.city,
    region: row.region,
    country: row.country,
    countryCode: row.country_code,
    postalCode: row.postal_code,
    lat: servedCentre(row, row.lat),
    lng: servedCentre(row, row.lng),
  };
}

// ── Alias plausibility (the append is the attack surface, not the read) ───────
//
// WHY THIS EXISTS. `matchCanonical`'s first rule is "shared provider id -> same
// location, always", with no name or country comparison — which is correct, a
// provider id IS the identity. But `buildRowPatch` then appended the INCOMING
// name to that row's alias set unconditionally, and `matchCanonical`'s later
// name test and `resolveCanonicalLocation`'s candidate query both READ aliases.
// `POST /locations/resolve` is authenticated and rate-limited, but `place.id`
// and `place.name` are entirely caller-supplied, and provider ids travel in the
// app's own place payloads. So a caller holding a real row's provider id could
// attach an arbitrary name to it, and from then on that name resolved to that
// place through canonical identity merging.
//
// THE GUARD IS ON THE APPEND, NOT THE READ. Refusing to READ aliases would
// break the legitimate variants the alias set exists for. Refusing an
// implausible WRITE keeps the set meaning what it says. The provider-id match
// is untouched: an implausible name still identifies and returns the row, it
// just does not get to rename it. A refused alias must never become a refused
// resolution.
//
// WHAT "PLAUSIBLE" MEANS. The base rule is the obvious one — a variant of a
// name shares a word with it. Four carve-outs exist because real variants that
// share no word do occur, and each is a shape this codebase already handles
// elsewhere rather than a new invention:
//   spacing   "danang" for "da nang"            (squash whitespace)
//   folds     "da nang" for stored "Đà Nẵng"    (searchKey, migration 2220)
//   dictionary "hcmc" for "ho chi minh"          (CITY_GEO_ALIASES/CITY_NAME_ALIASES)
//   initials  "nyc" for "new york city"          (first letters, in order)
//
// KNOWN LIMITS, stated rather than papered over. (1) Generic geographic
// particles are not counted as a shared word — otherwise "San Juan" would be a
// plausible alias of "San Francisco" — but two names that share a rare word
// still pass, so this narrows the hole rather than closing it. (2) A row whose
// every word is generic has no non-generic word to share, so appends to it
// resolve through the carve-outs only; that is the fail-closed direction.
// (3) This says nothing about whether the caller SHOULD be trusted; it says the
// name is at least a variant of the row it is being attached to.

/** Words too common in place names to count as evidence of the same place. */
const GENERIC_NAME_TOKENS = new Set([
  "de", "del", "la", "las", "le", "les", "los", "el", "da", "do", "dos", "di",
  "van", "von", "al", "the", "of", "and", "y", "e",
  "san", "santa", "santo", "sao", "saint", "st", "sankt",
  "new", "nova", "nuevo", "old", "north", "south", "east", "west", "central",
  "upper", "lower", "great", "greater", "little", "big",
  "port", "puerto", "lake", "fort", "mount", "mt", "cape", "isla", "island",
  "city", "town", "village", "municipality", "province", "district", "county",
  "region", "state", "prefecture", "area", "metro",
]);

function nameTokens(s: string): string[] {
  return s.split(" ").filter((t) => t.length > 0);
}

function squash(s: string): string {
  return s.replace(/\s+/g, "");
}

/** `["new","york","city"]` -> `"nyc"`. Empty for a single-word name. */
function initialsOf(tokens: string[]): string {
  return tokens.length >= 2 ? tokens.map((t) => t[0]).join("") : "";
}

/**
 * Is `norm` (an already-normalized incoming name) plausibly another name for
 * `row`? Pure; exported so the rule is testable without a database.
 *
 * Compared against every name the row already answers to: its
 * `normalized_name`, the normalized form of its display `name`, and each
 * existing alias — so a row legitimately grown one variant at a time keeps
 * accepting further variants of what it has become.
 */
export function isPlausibleAlias(row: CanonicalRow, norm: string): boolean {
  if (!norm) return false;

  const known = [
    row.normalized_name,
    row.name ? normalizeLocationName(row.name) : "",
    ...(row.aliases ?? []),
  ].filter((k): k is string => typeof k === "string" && k.length > 0);
  if (known.length === 0) return false;

  const incoming = nameTokens(norm);
  const incomingSquashed = squash(norm);
  const incomingKey = searchKey(norm);
  const incomingAliased = resolveGeoAlias(norm);
  const incomingInitials = initialsOf(incoming);

  for (const k of known) {
    if (k === norm) return true;

    // 1. Shares a non-generic word — the base rule.
    const kt = nameTokens(k);
    if (incoming.some((t) => !GENERIC_NAME_TOKENS.has(t) && kt.includes(t))) return true;

    // 2. Spacing variant: "danang" / "da nang", "newyork" / "new york".
    if (incomingSquashed === squash(k)) return true;

    // 3. Diacritic / stroke fold: a typed "da nang" for a stored "Đà Nẵng".
    if (incomingKey === searchKey(k)) return true;

    // 4. The abbreviation dictionary this module already ships.
    if (incomingAliased === k || incomingAliased === resolveGeoAlias(k) || norm === resolveGeoAlias(k)) {
      return true;
    }

    // 5. Initialism, in order, in either direction: "hcmc" / "ho chi minh city".
    if (incomingSquashed.length >= 2 && incomingSquashed === initialsOf(kt)) return true;
    if (incomingInitials.length >= 2 && incomingInitials === squash(k)) return true;
  }

  return false;
}

/** Prefer non-null incoming values to backfill canonical rows over time. */
function buildRowPatch(row: CanonicalRow, place: PlaceInput, norm: string, at: StoredPosition | null): Partial<CanonicalRow> | null {
  const patch: any = {};
  const pk = providerKeyOf(place.id);
  if (pk && row.provider_ids?.[pk.provider] !== pk.providerId) {
    patch.provider_ids = { ...(row.provider_ids ?? {}), [pk.provider]: pk.providerId };
  }
  if (norm !== row.normalized_name && !(row.aliases ?? []).includes(norm)) {
    if (isPlausibleAlias(row, norm)) {
      patch.aliases = [...(row.aliases ?? []), norm];
    } else {
      // The row is still matched, patched and returned — only the alias growth
      // is refused. Logged because a provider-id match carrying an unrelated
      // name is either a provider data error worth seeing or an attempt at
      // canonical identity poisoning, and both are invisible otherwise.
      logger.warn(
        { canonicalId: row.id, rowNormalizedName: row.normalized_name, refusedAlias: norm },
        "canonicalLocations: refused an implausible alias append",
      );
    }
  }
  if (row.lat == null && at) { patch.lat = at.lat; patch.lng = at.lng; }
  if (row.postal_code == null && place.postalCode && !isPhonePosition(place)) patch.postal_code = place.postalCode;
  if (row.country == null && place.country) patch.country = place.country;
  if (row.country_code == null && place.countryCode) patch.country_code = place.countryCode.toUpperCase();
  if (row.region == null && place.region) patch.region = place.region;
  if (Object.keys(patch).length === 0) return null;
  patch.updated_at = new Date().toISOString();
  return patch;
}

/**
 * Resolve a place to its canonical location row, creating one if needed.
 * Never throws — failures return `{ canonicalId: null, canonical: {} }`.
 */
export async function resolveCanonicalLocation(
  db: SupabaseClient,
  place: PlaceInput, opts: ResolveOptions = {},
): Promise<ResolveResult> {
  if (!place?.name || typeof place.name !== "string" || namesNoPlace(place.name)) return NULL_RESULT; // "Current Location" is not a place: never listed, and one listed before is somebody's position, so never matched

  const cacheKey = `${place.id}|${normalizeLocationName(place.name)}`;
  const hit = resolveCache.get(cacheKey);
  if (hit && Date.now() - hit.ts < RESOLVE_CACHE_TTL_MS) return hit.result;

  const existing = inFlight.get(cacheKey);
  if (existing) return existing;

  const promise = doResolve(db, place, storablePosition(place, opts))
    .then((result) => {
      if (result.canonicalId) resolveCache.set(cacheKey, { result, ts: Date.now() });
      return result;
    })
    .catch((err) => {
      logger.warn({ err, placeId: isPhonePosition(place) ? "phone" : place.id }, "canonical resolve failed"); // a phone's id spells out its position
      return NULL_RESULT;
    })
    .finally(() => inFlight.delete(cacheKey));

  inFlight.set(cacheKey, promise);
  return promise;
}

async function doResolve(db: SupabaseClient, place: PlaceInput, at: StoredPosition | null, retried = false): Promise<ResolveResult> {
  const norm = normalizeLocationName(place.name);
  if (!norm) return NULL_RESULT;

  // Candidate set: provider-id match first (exact), then name/alias matches.
  let candidates: CanonicalRow[] = [];
  const pk = providerKeyOf(place.id);

  try {
    if (pk) {
      const { data, error } = await db
        .from(TABLE)
        .select("*")
        .contains("provider_ids", { [pk.provider]: pk.providerId })
        .limit(3);
      if (error) throw error;
      candidates = (data ?? []) as CanonicalRow[];
    }

    if (candidates.length === 0) {
      const [byName, byAlias] = await Promise.all([
        db.from(TABLE).select("*").eq("normalized_name", norm)
          .order("created_at", { ascending: true }).limit(20),
        db.from(TABLE).select("*").contains("aliases", [norm])
          .order("created_at", { ascending: true }).limit(20),
      ]);
      if (byName.error) throw byName.error;
      if (byAlias.error) throw byAlias.error;
      const seen = new Set<string>();
      for (const r of [...(byName.data ?? []), ...(byAlias.data ?? [])] as CanonicalRow[]) {
        if (!seen.has(r.id)) { seen.add(r.id); candidates.push(r); }
      }
    }
  } catch (err) {
    if (isMissingTable(err)) {
      if (!tableMissingLogged) {
        tableMissingLogged = true;
        logger.error("canonical_locations table missing — apply migration 0125. Resolving is disabled until then.");
      }
      return NULL_RESULT;
    }
    throw err;
  }

  const match = matchCanonical(candidates, place);

  if (match) {
    const patch = buildRowPatch(match, place, norm, at);
    if (patch) {
      // Best-effort enrichment; a race here only loses an alias/backfill.
      const { error } = await db.from(TABLE).update(patch).eq("id", match.id);
      if (error) logger.warn({ error, id: match.id }, "canonical row patch failed");
      Object.assign(match, patch);
    }
    return { canonicalId: match.id, canonical: rowToCanonicalFields(match) };
  }

  // No match — create the canonical row from this place.
  const insertRow = {
    kind: place.type || "place",
    name: place.name,
    normalized_name: norm,
    display_name: place.displayName || place.name,
    city: place.city ?? (kindClass(place.type) === "city" ? place.name : null),
    region: place.region ?? null,
    country: place.country ?? null,
    country_code: place.countryCode?.toUpperCase() ?? null,
    postal_code: isPhonePosition(place) ? null : place.postalCode ?? null, // the phone's street, not the town
    lat: at?.lat ?? null,
    lng: at?.lng ?? null,
    provider_ids: pk ? { [pk.provider]: pk.providerId } : {},
    aliases: [] as string[],
  };

  const { data, error } = await db.from(TABLE).insert(insertRow).select("*").single();
  if (error) {
    if (isMissingTable(error)) return NULL_RESULT;
    // 23505: lost a create race — another resolve inserted the same canonical
    // identity (unique index from migration 0126). Re-run the match once; the
    // winner's row is now in the candidate set.
    if ((error as { code?: string }).code === "23505" && !retried) {
      return doResolve(db, place, at, true);
    }
    throw error;
  }
  const row = data as CanonicalRow;
  return { canonicalId: row.id, canonical: rowToCanonicalFields(row) };
}

// ── D11: an unread canonical registry is not an empty one ─────────────────────
//
// swallowed-read-inventory.md, SILENT column — the site that inventory calls
// "the one worth reading first". `suggestCanonicalLocations` refused only when
// BOTH of its reads failed, so a single-source failure silently HALVED the
// candidate pool and the caller got a short list that looked complete; and a
// total failure returned the same `[]` a genuine no-match returns.
//
// The caller is routes/discoverySearch.ts:2727 (GET /discovery/suggest), which
// merges these rows into the `cities` group of a route whose stated doctrine
// (discoverySearch.ts:2710-2714) is that a REJECTED source must not become an
// empty group indistinguishable from one that was read and matched nothing.
// Rejecting hands this read to the refusal envelope that route already sends,
// which keeps the fail-closed direction (empty groups) and puts the difference
// on the wire. A MISSING TABLE is not a failed read — it is the permanent
// structural absence `isMissingTable` already treats as "no registry", so that
// still degrades to [].
export class CanonicalReadUnavailableError extends Error {
  /** The postgrest error object the read resolved with. */
  readonly readError: unknown;
  constructor(which: string, readError: unknown) {
    super(`canonical_locations ${which} read failed`);
    this.name = "CanonicalReadUnavailableError";
    this.readError = readError;
  }
}

// ── Typeahead: canonical city/admin suggestions ───────────────────────────────
//
// Powers the global search bar's Cities group so location suggestions come
// from the normalized canonical registry (not raw profile text). Venue-class
// rows are excluded — venue typeahead belongs to /api/places/search.
// Prefix matches are listed ahead of contains matches; rows are deduped by
// normalized_name.
//
// D11: NOT fail-soft any more. Either read erroring throws
// `CanonicalReadUnavailableError` so the caller can tell an unread registry
// from an empty one; a MISSING table still degrades to [].
export async function suggestCanonicalLocations(
  db: SupabaseClient,
  q: string,
  limit = 5,
): Promise<CanonicalRow[]> {
  const norm = normalizeLocationName(q);
  if (!norm || norm.length < 2) return [];
  try {
    const esc = norm.replace(/[%_]/g, "\\$&");
    const [prefix, contains] = await Promise.all([
      db.from(TABLE).select("*").ilike("normalized_name", `${esc}%`).limit(limit * 3),
      db.from(TABLE).select("*").ilike("normalized_name", `%${esc}%`).limit(limit * 3),
    ]);
    // Either half erroring is refused, not just both: `contains` (%x%) is a
    // superset of `prefix` (x%), so losing one silently halves the pool the
    // caller ranks and dedupes — a short list that looks complete. A missing
    // table is the one absence that is honestly [] (see isMissingTable).
    const readErrs = [prefix.error, contains.error].filter((e) => e != null);
    if (readErrs.length > 0) {
      if (readErrs.every((e) => isMissingTable(e))) return [];
      throw new CanonicalReadUnavailableError(prefix.error ? "prefix" : "contains", readErrs[0]);
    }
    const rows = [
      ...((prefix.data ?? []) as CanonicalRow[]),
      ...((contains.data ?? []) as CanonicalRow[]),
    ];
    const seen = new Set<string>();
    const out: CanonicalRow[] = [];
    for (const r of rows) {
      // City-class rows only: admin rows (regions/countries) would be
      // mislabeled by callers that group these under "Cities" (countries
      // already surface via their own search type), and venues are handled
      // by the places search path.
      if (kindClass(r.kind) !== "city") continue;
      if (seen.has(r.normalized_name)) continue;
      seen.add(r.normalized_name);
      out.push(r);
      if (out.length >= limit) break;
    }
    return out;
  } catch (e) {
    if (e instanceof CanonicalReadUnavailableError) throw e;
    return [];
  }
}

// ── Diacritic/stroke/alias-aware canonical city resolution (§10/§11/§12) ──────
//
// The strengthened city path behind the Global Input Intelligence gateway.
// Unlike suggestCanonicalLocations (which matches raw `normalized_name`), this:
//   - folds the query with `searchKey` (so "da nang" matches stored "Đà Nẵng"),
//   - applies the abbreviation/misspelling dictionary ("hcmc" → the HCMC city),
//   - queries the `search_key` generated column (migration 2220) AND, as a
//     graceful fallback for the pre-migration deploy window (or fixtures without
//     the column), the legacy `normalized_name` — whichever returns rows.
// Prefix matches lead contains matches; rows are deduped and city-class only.
// Fail-soft on a PARTIAL error; when EVERY read fails it throws CanonicalRegistryUnreadable (an outage is not "no such city").
export async function suggestCanonicalLocationsFolded(
  db: SupabaseClient,
  q: string,
  limit = 5,
): Promise<CanonicalRow[]> {
  const key = resolveGeoAlias(q);
  if (!key || key.length < 2) return [];
  const escKey = key.replace(/[%_]/g, "\\$&");
  // Fallback pattern for the legacy column: the plain normalized form of the
  // *aliased* key (ASCII already, so identical to its own searchKey).
  const escNorm = key.replace(/[%_]/g, "\\$&");
  const fetch = limit * 3;
  try {
    const [skPrefix, skContains, nnPrefix, nnContains] = await Promise.all([
      db.from(TABLE).select("*").ilike("search_key", `${escKey}%`).limit(fetch),
      db.from(TABLE).select("*").ilike("search_key", `%${escKey}%`).limit(fetch),
      db.from(TABLE).select("*").ilike("normalized_name", `${escNorm}%`).limit(fetch),
      db.from(TABLE).select("*").ilike("normalized_name", `%${escNorm}%`).limit(fetch),
    ]);
    if ([skPrefix, skContains, nnPrefix, nnContains].every((r) => r.error)) throw new CanonicalRegistryUnreadable(); // Prefix rows first (both columns), then contains rows. A per-result error
    // (e.g. search_key missing pre-migration) is simply skipped — the other
    // column still yields matches.
    const prefixRows = [
      ...((skPrefix.data ?? []) as CanonicalRow[]),
      ...((nnPrefix.data ?? []) as CanonicalRow[]),
    ];
    const containsRows = [
      ...((skContains.data ?? []) as CanonicalRow[]),
      ...((nnContains.data ?? []) as CanonicalRow[]),
    ];
    const seenId = new Set<string>();
    const seenName = new Set<string>();
    const out: CanonicalRow[] = [];
    for (const r of [...prefixRows, ...containsRows]) {
      if (kindClass(r.kind) !== "city") continue;
      if (seenId.has(r.id)) continue;
      const nameKey = (r.search_key ?? r.normalized_name ?? "").toLowerCase();
      // Dedupe by normalized identity too, but keep same-name rows in DIFFERENT
      // countries (genuine ambiguity, e.g. Paris FR vs Paris TX) so the caller
      // can disambiguate them.
      const dedupeKey = `${nameKey}|${(r.country_code ?? r.country ?? "").toLowerCase()}`;
      if (seenName.has(dedupeKey)) continue;
      seenId.add(r.id);
      seenName.add(dedupeKey);
      out.push(r);
      if (out.length >= limit) break;
    }
    return out;
  } catch (e) { // A thrown read (network, client) is an outage exactly like four errored ones.
    throw e instanceof CanonicalRegistryUnreadable ? e : new CanonicalRegistryUnreadable();
  }
}

/**
 * The folded search key actually stored for a canonical row: the generated
 * `search_key` column when present, else derived from the display name. Used to
 * decide exact-tier equality for disambiguation.
 */
export function rowSearchKey(row: CanonicalRow): string {
  return (row.search_key ?? searchKey(row.name)) || "";
}

/**
 * Every read of the registry failed — an OUTAGE, not "no such city". Thrown by
 * `suggestCanonicalLocationsFolded` so the input gateway can record the cities
 * source as unreadable on its coverage (§80) instead of serving an empty list
 * that reads as "nothing matched" (§24 paste honesty, GII-F08).
 */
export class CanonicalRegistryUnreadable extends Error {
  constructor() {
    super("canonical_locations unreadable");
    this.name = "CanonicalRegistryUnreadable";
  }
}

// ── Whose position a listed place may carry ───────────────────────────────────
// Appended at the tail so no cited line above moves; declarations hoist.
//
// This list is served to everybody. "Use my current location" sends the TOWN'S NAME
// with the PHONE'S POSITION, and until this rule the first person to do so in a town
// became its centre. The popular-cities job did the same with the exact point of
// somebody's trip or event. So a town's position is taken only from somebody who
// knows where the town is: the search provider the row's id names, or the caller's
// own curated table. Everything else lists the town without one; the first
// provider pick fills it in, and every reader of `lat`/`lng` here already takes
// null as "not placed yet".
interface StoredPosition { lat: number; lng: number }

export interface ResolveOptions {
  /** The caller's position comes from a table we curate (the launch cities, the airport dataset). Never set it for anything a user, a trip or an event supplied. */
  curatedPosition?: boolean;
}

function storablePosition(place: PlaceInput, opts: ResolveOptions): StoredPosition | null {
  if (place.lat == null || place.lng == null || isPhonePosition(place)) return null;
  const known = opts.curatedPosition === true || providerKeyOf(place.id) !== null;
  // A venue's position is the venue's: it came with the search result that was picked.
  return known || kindClass(place.type) === "venue" ? { lat: place.lat, lng: place.lng } : null;
}

/**
 * A stored centre on its way out. Rows from before this rule may still carry the
 * exact point of a phone, a trip or an event; what tells them apart is that no
 * provider stands behind them. Those leave rounded, which places a town just as well.
 */
function servedCentre(row: CanonicalRow, degrees: number | null): number | null {
  if (degrees == null || kindClass(row.kind) === "venue" || Object.keys(row.provider_ids ?? {}).length > 0) return degrees;
  return roundToTownPrecision(degrees);
}

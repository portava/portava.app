/**
 * countryCodes.ts — ISO-3166-1 alpha-2 country resolution.
 *
 * Portava stores trip destination_country as a free-text NAME while the
 * entry-requirements corridor table is keyed on ISO2 codes. This module maps
 * either an ISO2 code or an English country name (case/diacritic-insensitive,
 * common variants included) to a canonical uppercase ISO2 code.
 *
 * Pure data + pure functions. No I/O.
 */

/** ISO2 → canonical English name. */
const CODES: Record<string, string> = {
  AF: "Afghanistan", AL: "Albania", DZ: "Algeria", AD: "Andorra", AO: "Angola",
  AG: "Antigua and Barbuda", AR: "Argentina", AM: "Armenia", AU: "Australia",
  AT: "Austria", AZ: "Azerbaijan", BS: "Bahamas", BH: "Bahrain",
  BD: "Bangladesh", BB: "Barbados", BY: "Belarus", BE: "Belgium",
  BZ: "Belize", BJ: "Benin", BT: "Bhutan", BO: "Bolivia",
  BA: "Bosnia and Herzegovina", BW: "Botswana", BR: "Brazil", BN: "Brunei",
  BG: "Bulgaria", BF: "Burkina Faso", BI: "Burundi", CV: "Cabo Verde",
  KH: "Cambodia", CM: "Cameroon", CA: "Canada", CF: "Central African Republic",
  TD: "Chad", CL: "Chile", CN: "China", CO: "Colombia", KM: "Comoros",
  CG: "Congo", CD: "Democratic Republic of the Congo", CR: "Costa Rica",
  CI: "Cote d'Ivoire", HR: "Croatia", CU: "Cuba", CY: "Cyprus",
  CZ: "Czechia", DK: "Denmark", DJ: "Djibouti", DM: "Dominica",
  DO: "Dominican Republic", EC: "Ecuador", EG: "Egypt", SV: "El Salvador",
  GQ: "Equatorial Guinea", ER: "Eritrea", EE: "Estonia", SZ: "Eswatini",
  ET: "Ethiopia", FJ: "Fiji", FI: "Finland", FR: "France", GA: "Gabon",
  GM: "Gambia", GE: "Georgia", DE: "Germany", GH: "Ghana", GR: "Greece",
  GD: "Grenada", GT: "Guatemala", GN: "Guinea", GW: "Guinea-Bissau",
  GY: "Guyana", HT: "Haiti", HN: "Honduras", HU: "Hungary", IS: "Iceland",
  IN: "India", ID: "Indonesia", IR: "Iran", IQ: "Iraq", IE: "Ireland",
  IL: "Israel", IT: "Italy", JM: "Jamaica", JP: "Japan", JO: "Jordan",
  KZ: "Kazakhstan", KE: "Kenya", KI: "Kiribati", KP: "North Korea",
  KR: "South Korea", KW: "Kuwait", KG: "Kyrgyzstan", LA: "Laos",
  LV: "Latvia", LB: "Lebanon", LS: "Lesotho", LR: "Liberia", LY: "Libya",
  LI: "Liechtenstein", LT: "Lithuania", LU: "Luxembourg", MG: "Madagascar",
  MW: "Malawi", MY: "Malaysia", MV: "Maldives", ML: "Mali", MT: "Malta",
  MH: "Marshall Islands", MR: "Mauritania", MU: "Mauritius", MX: "Mexico",
  FM: "Micronesia", MD: "Moldova", MC: "Monaco", MN: "Mongolia",
  ME: "Montenegro", MA: "Morocco", MZ: "Mozambique", MM: "Myanmar",
  NA: "Namibia", NR: "Nauru", NP: "Nepal", NL: "Netherlands",
  NZ: "New Zealand", NI: "Nicaragua", NE: "Niger", NG: "Nigeria",
  MK: "North Macedonia", NO: "Norway", OM: "Oman", PK: "Pakistan",
  PW: "Palau", PS: "Palestine", PA: "Panama", PG: "Papua New Guinea",
  PY: "Paraguay", PE: "Peru", PH: "Philippines", PL: "Poland",
  PT: "Portugal", QA: "Qatar", RO: "Romania", RU: "Russia", RW: "Rwanda",
  KN: "Saint Kitts and Nevis", LC: "Saint Lucia",
  VC: "Saint Vincent and the Grenadines", WS: "Samoa", SM: "San Marino",
  ST: "Sao Tome and Principe", SA: "Saudi Arabia", SN: "Senegal",
  RS: "Serbia", SC: "Seychelles", SL: "Sierra Leone", SG: "Singapore",
  SK: "Slovakia", SI: "Slovenia", SB: "Solomon Islands", SO: "Somalia",
  ZA: "South Africa", SS: "South Sudan", ES: "Spain", LK: "Sri Lanka",
  SD: "Sudan", SR: "Suriname", SE: "Sweden", CH: "Switzerland",
  SY: "Syria", TW: "Taiwan", TJ: "Tajikistan", TZ: "Tanzania",
  TH: "Thailand", TL: "Timor-Leste", TG: "Togo", TO: "Tonga",
  TT: "Trinidad and Tobago", TN: "Tunisia", TR: "Turkey",
  TM: "Turkmenistan", TV: "Tuvalu", UG: "Uganda", UA: "Ukraine",
  AE: "United Arab Emirates", GB: "United Kingdom", US: "United States",
  UY: "Uruguay", UZ: "Uzbekistan", VU: "Vanuatu", VA: "Vatican City",
  VE: "Venezuela", VN: "Vietnam", YE: "Yemen", ZM: "Zambia", ZW: "Zimbabwe",
  // Common travel territories (distinct entry rules from their sovereign state)
  HK: "Hong Kong", MO: "Macao", PR: "Puerto Rico", GU: "Guam",
  VI: "U.S. Virgin Islands", KY: "Cayman Islands", BM: "Bermuda",
  AW: "Aruba", CW: "Curacao", SX: "Sint Maarten", TC: "Turks and Caicos Islands",
  VG: "British Virgin Islands", GI: "Gibraltar", FO: "Faroe Islands",
  GL: "Greenland", NC: "New Caledonia", PF: "French Polynesia",
  RE: "Reunion", GP: "Guadeloupe", MQ: "Martinique",
};

/** Extra name variants → ISO2 (keys are normalized: lowercase, no diacritics). */
const ALIASES: Record<string, string> = {
  "usa": "US", "u.s.": "US", "u.s.a.": "US", "united states of america": "US",
  "america": "US", "estados unidos": "US",
  "uk": "GB", "u.k.": "GB", "great britain": "GB", "britain": "GB",
  "england": "GB", "scotland": "GB", "wales": "GB", "northern ireland": "GB",
  "uae": "AE", "emirates": "AE",
  "south korea": "KR", "republic of korea": "KR", "korea": "KR",
  "korea, republic of": "KR", "korea south": "KR",
  "north korea": "KP", "dprk": "KP", "korea north": "KP",
  "viet nam": "VN",
  "czech republic": "CZ",
  "turkiye": "TR",
  "burma": "MM",
  "ivory coast": "CI", "cote divoire": "CI", "côte d'ivoire": "CI",
  "drc": "CD", "dr congo": "CD", "congo-kinshasa": "CD",
  "congo kinshasa": "CD", "democratic republic of congo": "CD",
  "congo-brazzaville": "CG", "congo brazzaville": "CG",
  "republic of the congo": "CG",
  "cape verde": "CV",
  "east timor": "TL", "timor leste": "TL",
  "swaziland": "SZ",
  "macedonia": "MK",
  "holland": "NL", "the netherlands": "NL",
  "russian federation": "RU",
  "iran, islamic republic of": "IR",
  "syrian arab republic": "SY",
  "lao pdr": "LA", "lao people's democratic republic": "LA",
  "brunei darussalam": "BN",
  "the bahamas": "BS", "the gambia": "GM", "the philippines": "PH",
  "vatican": "VA", "holy see": "VA",
  "palestinian territories": "PS", "palestine, state of": "PS",
  "taiwan, province of china": "TW", "chinese taipei": "TW",
  "hong kong sar": "HK", "hong kong, china": "HK",
  "macau": "MO", "macao sar": "MO",
  "bolivia, plurinational state of": "BO",
  "venezuela, bolivarian republic of": "VE",
  "tanzania, united republic of": "TZ",
  "moldova, republic of": "MD",
  "micronesia, federated states of": "FM",
  "saint martin": "SX", "st. lucia": "LC", "st lucia": "LC",
  "st. kitts and nevis": "KN", "st kitts and nevis": "KN",
  "st. vincent and the grenadines": "VC", "st vincent and the grenadines": "VC",
  "sao tome & principe": "ST", "são tomé and príncipe": "ST",
  "curaçao": "CW", "réunion": "RE",
  "trinidad & tobago": "TT", "antigua & barbuda": "AG",
  "bosnia & herzegovina": "BA", "bosnia": "BA",
  // ── Popular regional / island names stored as destination_country in Portava ──
  // Indonesia
  "bali": "ID", "lombok": "ID", "java": "ID", "sumatra": "ID",
  "sulawesi": "ID", "kalimantan": "ID", "komodo": "ID", "flores": "ID",
  "gili islands": "ID", "nusa penida": "ID", "labuan bajo": "ID",
  // Thailand
  "phuket": "TH", "koh samui": "TH", "ko samui": "TH",
  "koh phangan": "TH", "ko phangan": "TH", "koh tao": "TH", "ko tao": "TH",
  "chiang mai": "TH", "chiang rai": "TH", "pattaya": "TH",
  "krabi": "TH", "koh lanta": "TH", "ko lanta": "TH", "hua hin": "TH",
  // Vietnam
  "ha long bay": "VN", "halong bay": "VN", "hoi an": "VN", "da nang": "VN",
  "hue": "VN", "nha trang": "VN", "phu quoc": "VN", "sapa": "VN",
  // Cambodia
  "siem reap": "KH", "angkor": "KH", "kampot": "KH", "koh rong": "KH",
  // Laos
  "luang prabang": "LA", "vang vieng": "LA",
  // Philippines
  "boracay": "PH", "palawan": "PH", "cebu": "PH", "siargao": "PH",
  "el nido": "PH", "coron": "PH",
  // Malaysia
  "penang": "MY", "langkawi": "MY", "kota kinabalu": "MY", "borneo": "MY",
  "sabah": "MY", "sarawak": "MY",
  // Japan (cities/regions sometimes entered as country)
  "okinawa": "JP", "hokkaido": "JP",
  // India
  "goa": "IN", "kerala": "IN", "rajasthan": "IN", "kashmir": "IN",
  // UAE
  "abu dhabi": "AE", "dubai": "AE", "sharjah": "AE",
  // Spain (regions often stored as country)
  "catalonia": "ES", "cataluña": "ES", "basque country": "ES", "andalusia": "ES",
  "canary islands": "ES", "mallorca": "ES", "ibiza": "ES", "tenerife": "ES",
  "gran canaria": "ES",
  // Italy
  "sicily": "IT", "sardinia": "IT", "tuscany": "IT",
  // Greece
  "santorini": "GR", "mykonos": "GR", "crete": "GR", "corfu": "GR",
  "rhodes": "GR",
  // Portugal
  "algarve": "PT", "azores": "PT", "madeira": "PT",
  // Morocco
  "marrakech": "MA", "marrakesh": "MA",
  // Egypt
  "sharm el sheikh": "EG", "hurghada": "EG",
};

/** Normalize for lookup: lowercase, strip diacritics, collapse whitespace. */
function norm(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Name → code index built once (canonical names + aliases).
const NAME_INDEX: Record<string, string> = (() => {
  const idx: Record<string, string> = {};
  for (const [code, name] of Object.entries(CODES)) idx[norm(name)] = code;
  for (const [alias, code] of Object.entries(ALIASES)) idx[norm(alias)] = code;
  return idx;
})();

/**
 * Resolve an ISO2 code or English country name to an uppercase ISO2 code.
 * Returns null when unrecognized — callers must treat null as an honest
 * unknown, never guess.
 */
export function toCountryCode(input: string | null | undefined): string | null {
  if (!input || typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  // Already an ISO2 code?
  //
  // A TWO-LETTER STRING THAT IS NOT A CODE FALLS THROUGH, and it did not used
  // to. The branch returned `null` outright, which reads as "two letters are a
  // code or they are nothing" — and skips the alias table on the way past.
  // `ALIASES` has exactly one two-letter key, `"uk"`, and `UK` is not an
  // ISO-3166-1 code (the United Kingdom is `GB`). So the single most-typed
  // colloquial country string in the product resolved to nothing: an entry-
  // requirements lookup found no corridor, and a stamp keyed itself `XX`.
  //
  // Found by a Discovery test, not by reasoning: `home_country: "UK"` failed to
  // fold into the canonical "United Kingdom" row and the picker offered both.
  //
  // The widening is STRICTLY ADDITIVE and only in the one safe direction. The
  // ISO branch still runs first and wins, so no input that resolves today can
  // change code; the only possible transition is null -> a real code, never
  // A -> B. That is the same argument `lib/stamps/countryLookup.ts`'s header
  // already makes for its own fallback, and `lib/stamps/xxCatalogRepair.ts` is
  // the machinery that exists to carry an `XX` row to a real code when one
  // appears.
  if (/^[A-Za-z]{2}$/.test(trimmed)) {
    const upper = trimmed.toUpperCase();
    if (CODES[upper]) return upper;
  }
  return NAME_INDEX[norm(trimmed)] ?? null;
}

/**
 * Strict ISO2 parse for a request parameter: exactly two letters AND a code the
 * registry carries. Unlike toCountryCode this never resolves a NAME, so a label
 * cannot stand in for an authoritative code. Returns the uppercase code or null.
 */
export function parseCountryCodeParam(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const t = input.trim();
  if (!/^[A-Za-z]{2}$/.test(t)) return null;
  const up = t.toUpperCase();
  return CODES[up] ? up : null;
}

/**
 * Every free-text label (canonical name + registry aliases) that
 * toCountryCode resolves to `code`, for matching a free-text `country` column
 * when the table has no code column. Original spelling, deduplicated. Aliases
 * that are regions/islands (e.g. "bali") resolve to the code in toCountryCode
 * and are therefore included: that is the registry's own statement.
 */
export function countryLabelsForCode(code: string): string[] {
  const up = code.trim().toUpperCase();
  const name = CODES[up];
  if (!name) return [];
  const out = new Set<string>([name, up]); // the ISO code itself is a label toCountryCode accepts
  for (const [alias, c] of Object.entries(ALIASES)) if (c === up) out.add(alias);
  return [...out];
}

/** Canonical English name for an ISO2 code, or null. */
export function countryName(code: string | null | undefined): string | null {
  if (!code) return null;
  return CODES[code.trim().toUpperCase()] ?? null;
}

// ── The resolver a country PICKER needs, as opposed to a country PARSER ───────
//
// `toCountryCode` answers "is this string a country?" — one input, one answer,
// exact. A picker asks a different question: "which countries could the person
// typing this mean?" Until now Discovery had no way to ask it, so
// `routes/discoverySearch.ts`'s `searchCountries` aggregated
// `profiles.home_country` instead: the set of countries that EXISTED as a
// suggestion was a function of who had signed up, and Iceland was not a country
// on that surface until an Icelander was. census-discovery B05 /
// census-input-intelligence G277 record that as a construction defect, and this
// is the missing half — deliberately HERE and not in Discovery, because a
// second country list inside a product surface is how two lists disagree.
//
// It is PURE, like everything above it: no I/O, no clock, no cache. The three
// tables it reads are already built at module load.
//
// ORDERING IS PART OF THE CONTRACT, not an accident of iteration. A picker is
// read top-down, so the rungs are ranked by how sure the match is:
//
//   0  the query IS an ISO2 code            "in"       -> India
//   1  a canonical name EQUALS it           "japan"    -> Japan
//   2  an alias EQUALS it                   "uk"       -> United Kingdom
//   3  a canonical name starts with it      "united"   -> United Arab Emirates…
//   4  an alias starts with it              "congo-"   -> DR Congo
//   5  a canonical name contains it         "ran"      -> France
//   6  an alias contains it                 "ali"      -> Indonesia (Bali)
//
// then alphabetically by canonical name, so the same query always produces the
// same page and a cursor means the same thing on the second request.
//
// AN EXACT ALIAS OUTRANKS A PREFIX NAME, and that rung order was WRITTEN BY A
// FAILING TEST rather than guessed. With alias-prefix below name-prefix, "uk"
// returned **Ukraine** first: `UK` is not an ISO code (the United Kingdom is
// `GB`), so the code rung declines it, and "Ukraine" happens to start with the
// two letters that are the most-typed colloquial name for a different country.
// A person typing "uk" into a country picker does not mean Ukraine. Matching
// the WHOLE of a name a human actually uses is stronger evidence than matching
// the first two letters of one they did not, so exactness ranks above shape.
//
// SUBSTRING AND NOT PREFIX-ONLY, on purpose: the profile leg this joins in
// Discovery is a PostgREST `ilike '%q%'`, so a registry that matched only
// prefixes would make the two halves of one bucket disagree about what
// "matches" means.
//
// AN ALIAS NEVER BECOMES A TITLE. `holland` resolves to "Netherlands" and
// `bali` to "Indonesia"; the alias is how the row was REACHED, reported in
// `via`, never what the row is called. Showing the alias would let a picker
// mint country names the entry-requirements corridor has never heard of.

/** One country the registry can offer, with how the query reached it. */
export interface CountryRegistryMatch {
  /** Uppercase ISO-3166-1 alpha-2. */
  code: string;
  /** Canonical English name — never the alias that matched. */
  name: string;
  /** Provenance of the match, so a caller can rank or explain it. */
  via: "code" | "name" | "alias";
}

/** Default page size. Callers that page pass their own. */
const COUNTRY_REGISTRY_DEFAULT_LIMIT = 25;

export function searchCountryRegistry(
  query: string | null | undefined,
  limit: number = COUNTRY_REGISTRY_DEFAULT_LIMIT,
): CountryRegistryMatch[] {
  if (typeof query !== "string") return [];
  const q = norm(query);
  if (q.length === 0 || limit <= 0) return [];

  // Best (lowest) rung wins per country, so a row reached three ways is still
  // one row and is ranked by its STRONGEST evidence.
  const best = new Map<string, { rank: number; via: CountryRegistryMatch["via"] }>();
  const consider = (code: string, rank: number, via: CountryRegistryMatch["via"]): void => {
    // An alias pointing at a code the canonical table does not carry is a data
    // error, not a country. Dropping it here keeps a nameless row off a picker.
    if (!CODES[code]) return;
    const prev = best.get(code);
    if (prev && prev.rank <= rank) return;
    best.set(code, { rank, via });
  };

  if (/^[a-z]{2}$/.test(q)) consider(q.toUpperCase(), 0, "code");

  for (const [code, name] of Object.entries(CODES)) {
    const n = norm(name);
    const at = n.indexOf(q);
    if (n === q) consider(code, 1, "name");
    else if (at === 0) consider(code, 3, "name");
    else if (at > 0) consider(code, 5, "name");
  }
  for (const [alias, code] of Object.entries(ALIASES)) {
    const a = norm(alias);
    const at = a.indexOf(q);
    if (a === q) consider(code, 2, "alias");
    else if (at === 0) consider(code, 4, "alias");
    else if (at > 0) consider(code, 6, "alias");
  }

  return [...best.entries()]
    .sort((a, b) => a[1].rank - b[1].rank || CODES[a[0]]!.localeCompare(CODES[b[0]]!))
    .slice(0, limit)
    .map(([code, m]) => ({ code, name: CODES[code]!, via: m.via }));
}

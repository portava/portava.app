/**
 * Where: the city that a question to Compass names, and how the rows of a city are found.
 *
 * One city is stored in several spellings: "Cebu" and "Cebu City", "Da Nang" and "Đà Nẵng". `resolveGeoAlias` says which
 * names are one city; `cityPattern` is the same rule for the database, so that a question finds the rows of all of them.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { CITY_GEO_ALIASES, CITY_NAME_ALIASES, resolveGeoAlias } from "../lib/canonicalLocations.js";
import { eventWindow } from "../lib/eventListWindow.js";
import { timezoneForCoords } from "../lib/inputAssistance/geoResolver.js";
import { tzOffsetMinutes } from "../services/airport/AirportTime.js";
import { inGoodStanding } from "./CompassItemStanding.js";
import { BEFORE_A_CITY, fold, isKnown, NOT, wordsOf } from "./CompassWords.js";

// ── One city, several spellings ──────────────────────────────────────────────

/** "a" with everything it is written with: "aàáâãäåāăąạảấầ…". Small letters do, the filter takes capitals for the same. */
const WRITTEN = new Map<string, string>();
for (const [first, last] of [[0xdf, 0x17f], [0x1a0, 0x1b0], [0x218, 0x21b], [0x1ea0, 0x1ef9]] as const) {
  for (let code = first; code <= last; code++) {
    const letter = String.fromCodePoint(code), plain = fold(letter);
    if (letter === letter.toLowerCase() && /^[a-z]$/.test(plain)) WRITTEN.set(plain, (WRITTEN.get(plain) ?? plain) + letter);
  }
}
WRITTEN.set("i", `${WRITTEN.get("i") ?? "i"}İ`); // "İzmir": its small letter is the plain one
/** A key has only a-z, 0-9 and spaces. A space stands for what was between two words: "St. John's", "Ho-Chi-Minh". */
const spelled = (key: string, accents: boolean) =>
  [...key].map((letter) => (letter === " " ? "[ .,'’-]+" : accents && WRITTEN.has(letter) ? `[${WRITTEN.get(letter)}]` : letter)).join("");
const aliasesOf = (key: string) => [CITY_GEO_ALIASES, CITY_NAME_ALIASES].flatMap((table) => Object.keys(table).filter((alias) => table[alias] === key));

/** The pattern goes into an address, which may not be endless: this many letters of it, as they are sent. */
const MOST_OF_A_PATTERN = 5_000;

/**
 * For `.filter("city", "imatch", …)`: every spelling of these cities, the likeliest name first. When there is no more room,
 * names are looked for without accents, and then not at all. Null: a name in another script, which has no key.
 */
export function cityPattern(names: readonly string[]): string | null {
  const keys = new Map<string, string>(), all = new Set<string>();
  for (const name of names) { const key = resolveGeoAlias(name); if (key && !keys.has(key)) keys.set(key, name.trim()); }
  let room = MOST_OF_A_PATTERN;
  const add = (one: string): boolean => {
    const size = encodeURIComponent(one).length + 3;
    if (all.has(one) || size > room) return all.has(one);
    room -= size;
    all.add(one);
    return true;
  };
  for (const [key, name] of keys) {
    for (const one of [key, ...aliasesOf(key)]) void (add(spelled(one, true)) || add(spelled(one, false)));
    // "Gießen", "Xi'an": not every name can be written back from its key, so the name stands for itself as well.
    if (!new RegExp(`^(?:${[...all].join("|") || "(?!)"})$`, "i").test(name)) add(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  }
  return all.size > 0 ? `^(?:city of )?(?:${[...all].join("|")})(?: city)?[ .,'’-]*$` : null;
}

/** Only the rows of this city, in all its spellings. */
export function inCity<Q>(rows: Q, city: string): Q {
  const query = rows as unknown as { filter: (column: string, operator: string, value: string) => Q; eq: (column: string, value: string) => Q };
  const pattern = cityPattern([city]);
  return pattern ? query.filter("city", "imatch", pattern) : query.eq("city", city);
}

/**
 * The clock that this city goes by: how many minutes it is ahead of UTC at a moment. Taken from where most of its places
 * are, or else from the register, when all cities of that name there have the same. Null: not known.
 */
export async function clockOf(db: SupabaseClient, city: string, unread: Set<string>): Promise<((at: number) => number) | null> {
  const [places, register] = await Promise.all([
    inCity(db.from("discovery_places").select("lat, lng").eq("status", "active"), city).not("lat", "is", null).limit(20),
    db.from("canonical_locations").select("lat, lng").eq("search_key", resolveGeoAlias(city)).in("kind", ["city", "town"]).limit(20),
  ]);
  if (places.error && register.error) unread.add("cities");
  const zones = (read: { data: unknown }) => ((read.data ?? []) as { lat: unknown; lng: unknown }[])
    .flatMap(({ lat, lng }) => (lat === null || lng === null ? [] : timezoneForCoords(Number(lat), Number(lng)) ?? []));
  const here = zones(places), known = new Set(zones(register)), times = (zone: string) => here.filter((one) => one === zone).length;
  const zone = here.length > 0 ? here.reduce((most, one) => (times(one) > times(most) ? one : most)) : known.size === 1 ? [...known][0]! : null;
  return zone ? (at) => tzOffsetMinutes(zone, new Date(at)) : null;
}

// ── The city in a question ───────────────────────────────────────────────────

/** Stands between two things that are asked for, and may say more ("|or"). No word has this sign in it. */
export const CUT = "|";
export const isCut = (word: string) => word.startsWith(CUT);

export interface Phrase { from: number; to: number; words: string; key: string; /** "in Tokyo", or the only words that say nothing else, as in "Kyoto temples". */ plain: boolean }

const MOST_NAMES = 60;
/** Without one of these a word is in another script and cannot be held against a key: "ラーメン Tokyo" asks for two things. */
const HAS_LATIN = /[a-z0-9]/;

/** The words that could name a city, the likeliest first. "New York" and "Cape Town" have a word that also means something else. */
function cityPhrases(words: readonly string[]): Phrase[] {
  const found: (Phrase & { named: boolean; strange: number })[] = [];
  const isName = (word: string) => HAS_LATIN.test(word) && !isKnown(word);
  const unknown = words.filter(isName).length;
  for (let from = 0; from < words.length; from++) {
    for (let to = from + 1; to <= Math.min(words.length, from + 4); to++) {
      const part = words.slice(from, to), isLast = to === words.length;
      if (!part.every((word) => HAS_LATIN.test(word))) break;
      const named = BEFORE_A_CITY.has(words[from - 1] ?? ""), strange = part.filter(isName).length;
      // "in Nice": the last word after "in" may be one that is known for something else.
      if (strange === 0 && !(named && isLast && part.length === 1 && !/^(?:me|here|the|my|a)$/.test(part[0]!))) continue;
      const key = resolveGeoAlias(part.join(" "));
      if (key.length > 1) found.push({ from, to, words: part.join(" "), key, plain: named || strange === unknown, named, strange });
    }
  }
  // Of a long question: what stands after "in", then what is nothing but a name, and single words before chains of them.
  return found.sort((a, b) => Number(b.named) - Number(a.named) || Number(b.plain) - Number(a.plain) || (a.to - a.from) - (b.to - b.from))
    .slice(0, MOST_NAMES);
}
/** Of two names that are both known the longer one is meant: "New York" and not "York". */
const longestFirst = (a: Phrase, b: Phrase) => (b.to - b.from) - (a.to - a.from) || Number(b.plain) - Number(a.plain);

const titled = (words: string) => words.replace(/(^|\s)(\S)/g, (_, gap, letter) => gap + letter.toUpperCase());

/** After these somebody names where: "events in Porto". Not after "to" and "of" ("places to hang out"), unless they travel. */
const WHERE_TO = new Set(["in", "around", "near", "visiting"]), TRAVELS = /^(?:trip|travel|travell?ing|fly|flying|flights?|going|moving)$/;
/**
 * The name after one of them that is no word this map knows: "events in Porto" while nothing knows Porto. After a "the" only
 * with a word for an area behind it: "the Mandaue area", and not "the rain".
 */
function placeAfterIn(words: readonly string[]): string | null {
  for (let at = 1; at < words.length; at++) {
    const withThe = words[at - 1] === "the", before = withThe ? at - 2 : at - 1;
    if (NOT.has(words[before - 1] ?? "")) continue;
    if (!(WHERE_TO.has(words[before] ?? "") || (words[before] === "to" && TRAVELS.test(words[before - 1] ?? "")))) continue;
    let end = at;
    while (end < Math.min(words.length, at + 3) && !isCut(words[end]!) && !isKnown(words[end]!)) end++;
    if (end > at && (!withThe || /^(?:area|city|town|neighbou?rhood|district)$/.test(words[end] ?? ""))) return titled(words.slice(at, end).join(" "));
  }
  return null;
}

const STATES = `alabama alaska arizona arkansas california colorado connecticut delaware florida georgia hawaii idaho illinois indiana iowa kansas kentucky louisiana maine
  maryland massachusetts michigan minnesota mississippi missouri montana nebraska nevada new_hampshire new_jersey new_mexico new_york north_carolina north_dakota ohio oklahoma
  oregon pennsylvania rhode_island south_carolina south_dakota tennessee texas utah vermont virginia washington west_virginia wisconsin wyoming dc d_c ny nyc ca fl tx il ma wa nv az ga nj
  ontario quebec british_columbia queensland victoria new_south_wales bali java lombok palawan bohol mindanao luzon hokkaido okinawa sicily sardinia tuscany andalusia catalonia crete bavaria`
  .split(/\s+/).map((name) => name.replace(/_/g, " "));
const REGIONS = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }), A_TO_Z = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const COUNTRIES = new Set([..."usa us uk uae england scotland wales korea turkey".split(" "), ...STATES, ...A_TO_Z.flatMap((a) => A_TO_Z.flatMap((b) => wordsOf(REGIONS.of(a + b) ?? "").join(" ") || []))]);
/** "Tokyo, Japan", "Miami, FL", "Ubud, Bali": the country or the state behind a city says nothing more. Gives where it ends. */
const pastCountry = (words: readonly string[], to: number) => [4, 3, 2, 1].map((long) => to + long).find((end) => end <= words.length && COUNTRIES.has(words.slice(to, end).join(" "))) ?? to;

export interface Where {
  /** The words that were the city, and its name. */
  named: { from: number; to: number; city: string } | null;
  /** The words for a city that they come from: "from Osaka to Kyoto". */
  leaves: readonly { from: number; to: number }[];
  /** The name of a place that was asked for and that Compass does not know. */
  unknownPlace: string | null;
  /** The keys of the areas of this city that the question may name. */
  areas: ReadonlySet<string>;
}

export interface Viewer { id: string; /** Whose things they do not see, for one of the two has blocked or muted the other. */ hidden: ReadonlySet<string> }
interface Shown { id?: string; city?: string; neighborhood?: string; submitted_by?: string | null; host_id?: string | null; canonical_place_id?: string | null }
interface Named { row: Shown; type: string; key: string; isArea: boolean }
const MOST_JUDGED = 40;
/**
 * The rows that this viewer may see, by the rules of the answer: a city or an area in which all there is belongs to somebody
 * who has blocked them, to a closed account or to a hold of a moderator is as unknown as one without anything. A city of the
 * register is known in any case. Of each name only some rows are judged, for one is enough.
 */
async function forThisViewer(db: SupabaseClient, { viewer, unread }: { viewer?: Viewer; unread: Set<string> }, all: readonly Named[], isKnownCity: (key: string) => boolean): Promise<readonly Named[]> {
  if (!viewer) return all;
  const ownerOf = ({ row }: Named) => row.submitted_by ?? row.host_id ?? null, counted = new Map<string, number>();
  const seen = all.filter((one) => !viewer.hidden.has(ownerOf(one) ?? "")), isSure = (one: Named) => !one.isArea && isKnownCity(one.key);
  const judged = seen.filter((one) => {
    const name = `${one.isArea} ${one.key}`, n = (counted.get(name) ?? 0) + 1;
    counted.set(name, n);
    return !isSure(one) && n <= MOST_JUDGED;
  });
  if (judged.length === 0) return seen.filter(isSure);
  const standing = await inGoodStanding(db, viewer.id, judged, (one) => ({
    type: one.type, ownerId: ownerOf(one), communityPlaceId: one.type === "place" ? String(one.row.id) : undefined, linkedPlaceId: one.row.canonical_place_id,
  }));
  for (const source of standing.unread) unread.add(source);
  return [...seen.filter(isSure), ...standing.rows];
}

/**
 * The city that the question names. The one asked from needs no read. Any other is looked up in the register of cities and
 * among the cities that have something to show; a name among other unknown words ("Nara dreamland ramen") has to be one of
 * the latter. An area is no city: "ramen in Shibuya" stays in Tokyo and looks for the word.
 * `said` has the cuts in it, and `from` and `to` count the words without them.
 */
export async function namedCity(
  db: SupabaseClient, said: readonly string[], asked: { city: string | null; mayChooseCity: boolean; unread: Set<string>; viewer?: Viewer; now: number },
): Promise<Where> {
  const words = said.filter((word) => !isCut(word)), before = (at: number) => words[at - 1] ?? "", isRefused = ({ from }: Phrase) => NOT.has(before(from)) || (BEFORE_A_CITY.has(before(from)) && NOT.has(before(from - 1)));
  const phrases = cityPhrases(words).filter((one) => !isRefused(one)), here = asked.city ? resolveGeoAlias(asked.city) : null;
  const pattern = cityPattern(phrases.map((one) => one.words)), keys = [...new Set(phrases.map((one) => one.key))];
  // "From Osaka to Kyoto": where they come from is asked about only when no other city is named.
  const comesFrom = ({ from }: Phrase) => before(from) === "from", goesOn = phrases.some((one) => one.plain && /^(?:in|to|around|near|visiting)$/.test(before(one.from)));
  phrases.sort((a, b) => Number(comesFrom(a)) - Number(comesFrom(b)) || longestFirst(a, b));
  const same = phrases.find((one) => one.key === here && !(goesOn && comesFrom(one))), noAreas: ReadonlySet<string> = new Set();
  const found = (phrase: Phrase, city: string, isCity: (key: string) => boolean = () => false) => ({
    named: { from: phrase.from, to: pastCountry(words, phrase.to), city },
    leaves: phrases.filter((one) => one !== phrase && comesFrom(one) && (one.key === here || isCity(one.key)) && (one.to <= phrase.from || one.from >= phrase.to)),
  });
  const unknownPlace = placeAfterIn(said), areasOnly = !asked.mayChooseCity || same !== undefined;
  if (same && phrases.every((one) => one.from < same.to && same.from < one.to)) return { ...found(same, asked.city!), unknownPlace: null, areas: noAreas };
  if (pattern === null) return { named: null, leaves: [], unknownPlace, areas: noAreas };
  const none = { data: [], error: null };
  // Only what the answer would show makes a city known: nothing withheld tells that it is there.
  const [register, areas, ...shown] = await Promise.all([
    !areasOnly ? db.from("canonical_locations").select("name, kind, search_key").in("search_key", keys).in("kind", ["city", "town"]).limit(200) : none,
    asked.city ? inCity(db.from("discovery_places").select("id, neighborhood, submitted_by").eq("status", "active"), asked.city).filter("neighborhood", "imatch", pattern).limit(200) : none,
    ...(!areasOnly ? [
      db.from("discovery_places").select("id, city, submitted_by").filter("city", "imatch", pattern).eq("status", "active").limit(1000),
      db.from("events").select("id, city, host_id").filter("city", "imatch", pattern).eq("visibility", "public").not("host_id", "is", null).in("state", ["open", "full", "waitlist"]).or(eventWindow(false, false, asked.now)).limit(1000),
      db.from("hidden_gems").select("id, city, submitted_by, canonical_place_id").filter("city", "imatch", pattern).eq("status", "active").eq("sensitivity_level", "public").eq("visibility", "public").limit(1000),
    ] : []),
  ]);
  // A city that could not be looked up is a word like any other: the answer can then lack what is there.
  if ([register, areas, ...shown].some((read) => read.error)) asked.unread.add("cities");
  const rows = <T>(read: { data: unknown }) => (read.data ?? []) as T[];
  const registered = new Map(rows<{ name: string; search_key: string }>(register).map((row) => [row.search_key, row.name]));
  const kept = await forThisViewer(db, asked, [
    ...rows<Shown>(areas).map((row) => ({ row, type: "place", key: resolveGeoAlias(row.neighborhood!), isArea: true })),
    ...shown.flatMap((read, n) => rows<Shown>(read).map((row) => ({ row, type: ["place", "event", "hidden_gem"][n]!, key: resolveGeoAlias(row.city!), isArea: false }))),
  ], (key) => registered.has(key));
  const areasHere = new Set(kept.filter((one) => one.isArea).map((one) => one.key));
  if (same) return { ...found(same, asked.city!), unknownPlace: null, areas: areasHere };
  const withRows = new Map(kept.filter((one) => !one.isArea).map(({ key, row }) => [key, row.city!]));
  for (const phrase of phrases) {
    const { key, plain } = phrase;
    if (areasHere.has(key)) continue;
    const city = withRows.has(key) ? registered.get(key) ?? withRows.get(key) : plain ? registered.get(key) : undefined;
    if (city) return { ...found(phrase, city, (one) => withRows.has(one) || registered.has(one)), unknownPlace: null, areas: areasHere };
  }
  return { named: null, leaves: [], unknownPlace: unknownPlace && !areasHere.has(resolveGeoAlias(unknownPlace)) ? unknownPlace : null, areas: areasHere };
}

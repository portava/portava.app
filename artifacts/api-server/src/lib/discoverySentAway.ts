/**
 * discoverySentAway — which places a dismissal is about.
 *
 * A dismissal keeps one id, and one place can have three rows: a pick of a
 * traveler (`discovery_places`), a row of the registry (`places`) and a row of
 * the map data (`node/<n>`), which no table of ours holds. A list shows one of
 * them and the menu of Compass often knows another. So the id alone is not
 * enough, and neither is the list at hand: the row that was sent away can be in
 * another category, beyond the rows that a list reads, or of somebody who was
 * blocked since.
 *
 * THE LINKS DECIDE. `osm_id`, `canonical_location_id` and
 * `external_place_references` say which rows are one place. They are the links
 * that moderation follows as well (lib/discoveryPlaceGovernance.ts). The tag
 * `osm:<type>/<n>` counts on a seeded row only: on any other row a traveler
 * typed it.
 *
 * THE NAME DECIDES ONLY WHERE NO LINK DOES, and only between rows of two
 * different kinds: the nearest one of the same name, no farther than two rows of
 * one venue can be for the registry (lib/places/placeResolve.ts): 75 meters, and
 * 300 for a beach, a park and the like. A hotel is not its bar. Two picks of one
 * name are two places, and so are two branches on the map. In doubt a place stays,
 * because whoever sees it can send it away, and nobody can bring back a place
 * that they never sent away. Which one is the nearest depends on the rows that
 * are at hand, so a few cards that are only checked again are not asked by name.
 *
 * WHAT CANNOT BE KNOWN. A row of the map data that was sent away has no name
 * here. Its twin among our own rows is found by a link, or while the map data's
 * row is in the same answer. Without either the twin stays.
 *
 * PRIVACY. Only facts about places are read and kept here, for the ids that the
 * caller hands over. Whose dismissals they are is not known to this module.
 */
import { createHash } from "node:crypto";
import { placeKey } from "./discoveryDismissed.js";
import { haversineKm } from "./discoveryPlaceAggregates.js";
import { categoryFamily, LANDMARK_CATEGORY_FAMILIES, LANDMARK_MERGE_DISTANCE_KM, MERGE_DISTANCE_KM, type PlaceCategory } from "./places/placeResolve.js";

/** Whose row it is: a traveler's pick, the registry's or the map data's. */
type Kind = "pick" | "registry" | "map";
const KINDS: readonly Kind[] = ["pick", "registry", "map"];

/** A row of an answer, as far as it matters here. `kind: null` is a row that only its id can name. */
export interface Spot { id: string; kind: Kind | null; name: string; lat: number | null; lng: number | null; family: PlaceCategory }

/** One place that was sent away: the kinds of row that are known by an id, and how and where those rows say that it is. */
interface Place { kinds: ReadonlySet<Kind>; spots: ReadonlyArray<Omit<Spot, "id" | "kind">> }

/** Every key (placeKey) that is gone, with the place it belongs to. */
export type SentAway = ReadonlyMap<string, Place>;

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const MAP_ID = /^(?:node|way|relation)\/\d+$/;
const named = (name: unknown) => String(name ?? "").toLowerCase().trim();

/** What a place is, by the first of its words that says it. "other": none does. */
export const familyOf = (...words: Array<string | null | undefined>): PlaceCategory => words.map(categoryFamily).find((one) => one !== "other") ?? "other";
const reachOf = (one: PlaceCategory, other: PlaceCategory): number => apart(one, other) ? -1 :
  LANDMARK_CATEGORY_FAMILIES.has(one === "other" ? other : one) && (one === other || one === "other" || other === "other") ? LANDMARK_MERGE_DISTANCE_KM : MERGE_DISTANCE_KM;

/** The same list is asked about again with every answer, so what was found is kept for a while, without whose list it is. */
const KEPT_MS = 4 * 60_000, KEPT_MAX = 100;
/** Everybody who asks the same waits for one read, so a read that hangs must end. */
const PATIENCE_MS = 4_000;
const kept = new WeakMap<object, Map<string, { at: number; found: Promise<SentAway> }>>();

/**
 * `degraded`: the links could not be read. What was sent away is then gone under its own id and may still be there under
 * another one, and the answer has to say so.
 */
export async function whatWasSentAway(sc: any, ids: ReadonlySet<string>): Promise<{ sentAway: SentAway; degraded: boolean }> {
  const keys = [...new Set([...ids].map(placeKey))].sort();
  const byIdAlone = (): SentAway => new Map(keys.map((key) => [key, { kinds: new Set<Kind>(), spots: [] }]));
  if (!keys.some((key) => UUID.test(key) || MAP_ID.test(key))) return { sentAway: byIdAlone(), degraded: false };
  if (!sc) return { sentAway: byIdAlone(), degraded: true };
  const mine = kept.get(sc) ?? new Map<string, { at: number; found: Promise<SentAway> }>();
  kept.set(sc, mine);
  const question = createHash("sha256").update(keys.join("\n")).digest("base64");
  for (const [older, { at }] of mine) { // the oldest come first
    if (Date.now() - at <= KEPT_MS) break;
    mine.delete(older);
  }
  let held = mine.get(question);
  if (!held) {
    if (mine.size >= KEPT_MAX) mine.delete(mine.keys().next().value!);
    mine.set(question, held = { at: Date.now(), found: inTime(followLinks(sc, keys)) });
  }
  try {
    return { sentAway: await held.found, degraded: false };
  } catch {
    if (mine.get(question) === held) mine.delete(question);
    return { sentAway: byIdAlone(), degraded: true };
  }
}

export function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("what was sent away took too long")), PATIENCE_MS); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const PICK = "id, name, city, category, place_type, lat, lng, tag, source, osm_id, canonical_location_id", REFERENCE = "provider_place_id, place_id";
const COUNTED = { count: "exact" } as const;

async function followLinks(sc: any, keys: readonly string[]): Promise<SentAway> {
  /** The keys of one place point to each other: each to another one of them, and the last one to itself. */
  const toward = new Map<string, string>();
  const rootOf = (key: string): string => { let at = key; while (toward.get(at)! !== at) at = toward.get(at)!; return at; };
  const rows: Array<{ key: string; kind: Kind; name?: unknown; lat?: unknown; lng?: unknown; family?: PlaceCategory }> = [];
  let fresh: string[] = [];
  const add = (id: unknown): string | null => {
    const key = typeof id === "string" ? placeKey(id) : "";
    if (!UUID.test(key) && !MAP_ID.test(key)) return null;
    if (!toward.has(key)) {
      toward.set(key, key);
      fresh.push(key);
      if (MAP_ID.test(key)) rows.push({ key, kind: "map" });
    }
    return key;
  };
  const link = (one: unknown, other: unknown): void => {
    const a = add(one), b = add(other);
    if (a && b) toward.set(rootOf(a), rootOf(b));
  };

  for (const key of keys) add(key);
  while (fresh.length > 0) {
    const ours = fresh.filter((key) => UUID.test(key)), onMap = fresh.filter((key) => MAP_ID.test(key));
    fresh = [];
    const [byId, byRegistry, byMap, byTag, registry, references, mapReferences] = await Promise.all([
      inBatches(ours, "id", (some) => sc.from("discovery_places").select(PICK, COUNTED).in("id", some)),
      inBatches(ours, "canonical_location_id", (some) => sc.from("discovery_places").select(PICK, COUNTED).in("canonical_location_id", some)),
      inBatches(onMap, "osm_id", (some) => sc.from("discovery_places").select(PICK, COUNTED).in("osm_id", some)),
      inBatches(onMap.map((key) => `osm:${key}`), "tag", (some) => sc.from("discovery_places").select(PICK, COUNTED).eq("source", "osm").in("tag", some)),
      inBatches(ours, "id", (some) => sc.from("places").select("id, name, primary_category, latitude, longitude, merged_into_place_id", COUNTED).in("id", some)),
      inBatches(ours, "place_id", (some) => sc.from("external_place_references").select(REFERENCE, COUNTED).eq("provider", "osm").in("place_id", some)),
      inBatches(onMap, "provider_place_id", (some) => sc.from("external_place_references").select(REFERENCE, COUNTED).eq("provider", "osm").in("provider_place_id", some)),
    ]);
    for (const row of [...byId, ...byRegistry, ...byMap, ...byTag]) {
      const key = add(row.id);
      if (!key) continue;
      // A row without a city is nobody's pick. It only counts who kept a place of the map data, and its name is what one phone sent.
      if (row.city) rows.push({ key, kind: "pick", name: row.name, lat: row.lat, lng: row.lng, family: familyOf(row.place_type, row.category) });
      for (const other of [row.osm_id, row.canonical_location_id, row.source === "osm" ? row.tag : null]) link(key, other);
    }
    for (const row of registry) {
      const key = add(row.id);
      if (!key) continue;
      rows.push({ key, kind: "registry", name: row.name, lat: row.latitude, lng: row.longitude, family: familyOf(row.primary_category) });
      link(key, row.merged_into_place_id);
    }
    for (const row of [...references, ...mapReferences]) link(row.place_id, row.provider_place_id);
  }

  const places = new Map<string, { kinds: Set<Kind>; spots: Array<Omit<Spot, "id" | "kind">> }>();
  const placeOf = (root: string) => { const place = places.get(root) ?? { kinds: new Set<Kind>(), spots: [] }; places.set(root, place); return place; };
  for (const { key, kind, name, lat, lng, family = "other" } of rows) {
    const place = placeOf(rootOf(key));
    place.kinds.add(kind);
    if (lat != null && lng != null) place.spots.push({ name: named(name), lat: Number(lat), lng: Number(lng), family });
  }
  return new Map([...new Set([...keys, ...toward.keys()])].map((key) => [key, placeOf(toward.has(key) ? rootOf(key) : key)]));
}

/** A hundred ids at a time. One read that failed, or that a limit of rows cut short, is a failure of the whole. */
async function inBatches(values: readonly string[], column: string, ask: (some: string[]) => PromiseLike<{ data: any; error: unknown; count: number | null }>): Promise<Record<string, any>[]> {
  const batches: string[][] = [];
  for (let from = 0; from < values.length; from += 100) batches.push(values.slice(from, from + 100));
  const answers = await Promise.all(batches.map(async (some) => {
    const { data, error, count } = await ask(some);
    if (error || !Array.isArray(data) || data.length !== count) throw new Error(`discoverySentAway: the links by ${column} could not be read`);
    return data as Record<string, any>[];
  }));
  return answers.flat();
}

/** The rows without what was sent away, in the same order, and the same array where nothing was. */
export function withoutSentAway<T>(rows: T[], sentAway: SentAway, spotOf: (row: NoInfer<T>) => Spot): T[] {
  const gone = rowsSentAway(rows, sentAway, spotOf);
  return gone.size === 0 ? rows : rows.filter((_row, i) => !gone.has(i));
}

/** Which of the rows were sent away, by their place in the list, each with every id (placeKey) that is known of its place. */
export function rowsSentAway<T>(rows: readonly T[], sentAway: SentAway, spotOf: (row: NoInfer<T>) => Spot): ReadonlyMap<number, readonly string[]> {
  if (sentAway.size === 0 || rows.length === 0) return new Map();
  const shown = rows.map(spotOf), gone = new Map<Spot, Place[]>(), goes = (spot: Spot, place: Place) => gone.set(spot, [...(gone.get(spot) ?? []), place]);
  // What these rows say themselves. Our tables do not know how a row of the map data is called, nor where it is.
  const told = new Map<Place, Spot[]>();
  for (const spot of shown) {
    const place = sentAway.get(placeKey(spot.id));
    if (!place) continue;
    goes(spot, place);
    told.set(place, [...(told.get(place) ?? []), spot]);
  }
  const byName = new Map<string, Spot[]>();
  for (const spot of shown) {
    const key = `${spot.kind} ${named(spot.name)}`, some = byName.get(key);
    if (some) some.push(spot); else byName.set(key, [spot]);
  }
  for (const place of new Set(sentAway.values())) {
    const here = told.get(place) ?? [];
    for (const kind of KINDS) {
      if (place.kinds.has(kind) || here.some((spot) => spot.kind === kind)) continue;
      let twin: Spot | null = null, nearest = Infinity;
      for (const at of [...place.spots, ...here]) for (const spot of byName.get(`${kind} ${named(at.name)}`) ?? []) {
        if (at.lat == null || at.lng == null || spot.lat == null || spot.lng == null) continue;
        const away = haversineKm(at.lat, at.lng, spot.lat, spot.lng);
        if (away <= nearest && away <= reachOf(at.family, spot.family)) { twin = spot; nearest = away; }
      }
      if (twin) goes(twin, place);
    }
  }
  if (gone.size === 0) return new Map();
  const idsOf = new Map<Place, string[]>([...gone.values()].flat().map((place) => [place, []]));
  for (const [key, place] of sentAway) idsOf.get(place)?.push(key);
  return new Map(shown.flatMap((spot, i) => { const places = gone.get(spot); return places ? [[i, places.flatMap((place) => idsOf.get(place)!)] as const] : []; }));
}

/** A hotel and its bar or restaurant. Other sorts tell nothing apart: a pick is often known by the tab it was put under only. */
function apart(one: PlaceCategory, other: PlaceCategory): boolean {
  const table = (sort: PlaceCategory) => sort === "food" || sort === "nightlife";
  return (one === "accommodation" && table(other)) || (table(one) && other === "accommodation");
}

/** A row of one of our own tables, with the columns as they are called there. */
export function rowSpot(kind: "pick" | "registry" | null, { id, name, lat, lng, latitude = lat, longitude = lng, place_type, category, primary_category }: Record<string, any>): Spot {
  const at = (one: unknown) => one == null ? null : Number(one);
  return { id: String(id), kind, name: String(name ?? ""), lat: at(latitude), lng: at(longitude), family: familyOf(place_type, category, primary_category) };
}

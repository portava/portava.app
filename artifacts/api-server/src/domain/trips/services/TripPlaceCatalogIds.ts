/**
 * Which catalog place (`places.id`) a trip's saved place names.
 *
 * `trip_saved_places.place_id` is text the client sent, and a prefix is not a
 * table. `place:<uuid>` comes from a Compass card, so it is a
 * `discovery_places.id`. Discovery serves `db/<uuid>` for rows of both
 * `discovery_places` and `places`. A community row names its catalog place in
 * `discovery_places.canonical_location_id`, a foreign key to `places.id`.
 *
 * So a prefixed id is looked for among the community places first. If it is
 * there, only that link counts: the catalog is never asked for a community id.
 * If it is not, `db/<uuid>` is a catalog id, and `place:<uuid>` names nothing
 * the catalog can answer for. A bare uuid is read as a catalog id, as before.
 * Anything else (an OSM or provider id) names no catalog place.
 */
import { logger } from "../../../lib/logger.js";

const BARE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SERVED = /^(db\/|place:)([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i;
const BATCH = 100;

export interface TripPlaceCatalogIds {
  /** The stored id → the catalog place it names, lower case. Absent: it names none. */
  ids: Map<string, string>;
  /** Stored ids whose place could not be read. Not the same answer as "none". */
  unread: Set<string>;
}

/** Equal for the prefixed and the bare form of one uuid, so that a place saved under several ids is listed once. */
export function tripPlaceKey(stored: string): string {
  return SERVED.exec(stored)?.[2]?.toLowerCase() ?? (BARE.test(stored) ? stored.toLowerCase() : stored);
}

const lower = (id: unknown): string | null => typeof id === "string" ? id.toLowerCase() : null;

/** Read stored ids. Only prefixed ids need the database. */
export async function readTripPlaceCatalogIds(sc: any, stored: Iterable<unknown>): Promise<TripPlaceCatalogIds> {
  const out: TripPlaceCatalogIds = { ids: new Map(), unread: new Set() };
  const served = new Map<string, { stored: string; canBeCatalog: boolean }[]>();
  for (const id of new Set(stored)) {
    if (typeof id !== "string") continue;
    if (BARE.test(id)) { out.ids.set(id, id.toLowerCase()); continue; }
    const [, prefix, uuid] = SERVED.exec(id) ?? [];
    if (!prefix || !uuid) continue;
    const names = served.get(uuid.toLowerCase()) ?? [];
    names.push({ stored: id, canBeCatalog: prefix.toLowerCase() === "db/" });
    served.set(uuid.toLowerCase(), names);
  }
  const uuids = [...served.keys()];
  const batches = Array.from({ length: Math.ceil(uuids.length / BATCH) }, (_, i) => uuids.slice(i * BATCH, (i + 1) * BATCH));
  await Promise.all(batches.map(async (batch) => {
    const { data, error } = await sc.from("discovery_places").select("id, canonical_location_id").in("id", batch);
    const readable = !error && Array.isArray(data);
    if (!readable) logger.warn({ err: error?.message, places: batch.length }, "trip places: discovery_places unreadable — which catalog place these saves name is unknown");
    const links = new Map<string | null, string | null>((readable ? data : []).map((r: any) => [lower(r.id), lower(r.canonical_location_id)]));
    for (const uuid of batch) for (const name of served.get(uuid)!) {
      if (!readable) { out.unread.add(name.stored); continue; }
      const catalogId = links.has(uuid) ? links.get(uuid) : name.canBeCatalog ? uuid : null;
      if (catalogId) out.ids.set(name.stored, catalogId);
    }
  }));
  return out;
}

/**
 * The reverse, for a query by place: every stored id that names one of these
 * catalog places → that place. When the links cannot be read only the catalog
 * ids themselves are given, so a match may be missed and is never wrong.
 */
export async function tripPlaceIdsNaming(sc: any, catalogIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map(catalogIds.map((id) => [id, id]));
  const wanted = new Map(catalogIds.filter((id) => BARE.test(id)).map((id) => [id.toLowerCase(), id]));
  if (!wanted.size) return out;
  const { data, error } = await sc.from("discovery_places").select("id, canonical_location_id").in("canonical_location_id", [...wanted.keys()]);
  const prefixed = [...wanted.keys()].map((id) => `db/${id}`);
  for (const r of !error && Array.isArray(data) ? data : []) {
    const community = lower(r.id);
    if (community && wanted.has(lower(r.canonical_location_id) ?? "")) prefixed.push(`db/${community}`, `place:${community}`);
  }
  for (const [stored, id] of (await readTripPlaceCatalogIds(sc, prefixed)).ids) {
    const place = wanted.get(id);
    if (place) out.set(stored, place);
  }
  return out;
}

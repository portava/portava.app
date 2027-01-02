const SERVED_COMMUNITY_PLACE = /^(?:db\/|place:)([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i;

/**
 * The ids one place can have in a trip's list, the one to store first.
 *
 * Discovery and the map serve a community place as `db/<uuid>`, Compass as
 * `place:<uuid>`. The list compares ids as text, so a place is stored under the
 * first form only. Entries that Compass cards stored before stay under the
 * second, and Compass picks saved on the map under the bare uuid: they are the
 * same place, and are shown and removed as such. A bare uuid that is asked for
 * stays as it is, because it can also name a gem, an event or a city.
 */
export function tripPlaceIds(id: string): [string, ...string[]] {
  const uuid = SERVED_COMMUNITY_PLACE.exec(id)?.[1]?.toLowerCase();
  return uuid ? [`db/${uuid}`, `place:${uuid}`, uuid] : [id];
}

/**
 * The id a served place is bookmarked under. A community place has one bookmark, whichever surface served it: its
 * uuid, because collections accept nothing else. Any other id stays as it is.
 */
export function bookmarkPlaceId(id: string): string {
  return tripPlaceIds(id).at(-1)!;
}

/** A place that only the map data knows, such as `node/123`. It has no uuid, so the general place list keeps its bookmark. */
export function isMapPlaceId(id: string): boolean {
  return /^(?:node|way|relation)\/\d+$/.test(id);
}

/**
 * The entries of a list, grouped by place, in the order the places first appear.
 * A bare uuid joins a place only when the list also holds that place under one
 * of its own forms; alone, it can name something else.
 */
export function groupByTripPlace<T extends { id: string }>(entries: readonly T[]): T[][] {
  const former = new Map<string, string>();
  for (const { id } of entries) {
    const [key, ...others] = tripPlaceIds(id);
    for (const other of others) former.set(other, key);
  }
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const key = former.get(entry.id) ?? tripPlaceIds(entry.id)[0];
    const group = groups.get(key);
    if (group) group.push(entry); else groups.set(key, [entry]);
  }
  return [...groups.values()];
}

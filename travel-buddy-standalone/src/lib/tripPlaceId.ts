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

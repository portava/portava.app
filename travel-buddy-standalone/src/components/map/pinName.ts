/**
 * What a screen reader calls a pin: its kind, and the title its object carries.
 *
 * Nothing the map withholds is said here. A place, a hidden gem or a meeting
 * point below `place_level` is drawn near where it is and not on it, so its pin
 * says that and leaves the name out; a pin that stands for a person has no name
 * where `mayRenderIdentity` forbids a face (spec section 23).
 */
import type { MapEntity } from '../../types/mapTypes.ts';
import { objectOf } from '../../types/mapCardPayloads.ts';
import { mayRenderIdentity, precisionRank, type MapObjectKind } from '../../types/mapObjects.ts';
import { standsForPeople } from '../../features/map/interaction/longPress.ts';

const KIND_NAME: Partial<Record<MapObjectKind, string>> = {
  place: 'Place', saved_place: 'Place', hidden_gem: 'Hidden gem', event: 'Event',
  trip_stop: 'Trip', meeting_point: 'Meeting point', buddy_zone: 'Buddy',
};
const LOCATED: readonly MapObjectKind[] = ['place', 'saved_place', 'hidden_gem', 'meeting_point'];

/** `fallback` names a pin whose payload is no map object: then its kind is all there is to say. */
export function pinName(entity: MapEntity, fallback: string): string {
  const obj = objectOf(entity);
  if (!obj) return fallback;
  const kind = KIND_NAME[obj.kind] ?? fallback;
  if (obj.privacyClass === 'none' || (standsForPeople(obj.kind) && !mayRenderIdentity(obj.privacyClass))) return kind;
  if (LOCATED.includes(obj.kind) && precisionRank(obj.privacyClass) < precisionRank('place_level')) return `${kind}, approximate location`;
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  return title === '' || title === kind ? kind : `${kind}: ${title}`;
}

/**
 * What a screen reader calls a pin: its kind, and the title its object carries.
 *
 * Nothing the map withholds is said here. A place, a hidden gem or a meeting
 * point below `place_level` is drawn near where it is and not on it, so its pin
 * says that and leaves the name out; a pin that stands for a person has no name
 * where `mayRenderIdentity` forbids a face (spec section 23).
 */
import { MAP_LAYER_CONFIG, type MapEntity } from '../../types/mapTypes.ts';
import { objectOf, passportCardPayload } from '../../types/mapCardPayloads.ts';
import { freshnessLabel } from '../../features/map/truth/liveTruth.ts';
import { layoverMarker } from '../../features/trips/map/tripLayoverPoints.ts';
import { mayRenderIdentity, precisionRank, type MapObject, type MapObjectKind } from '../../types/mapObjects.ts';
import { standsForPeople } from '../../features/map/interaction/longPress.ts';

const KIND_NAME: Partial<Record<MapObjectKind, string>> = {
  place: 'Place', saved_place: 'Saved place', memory: 'Memory', safety_notice: 'Safety notice', hidden_gem: 'Hidden gem', event: 'Event',
  trip_stop: 'Trip', meeting_point: 'Meeting point', buddy_zone: 'Buddy',
};
const LOCATED: readonly MapObjectKind[] = ['place', 'saved_place', 'memory', 'safety_notice', 'hidden_gem', 'meeting_point'];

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

/** The name of an entity's pin, for the marker and for the button in it. Null for one that has no pin. */
export function entityPinName(entity: MapEntity): string | null {
  switch (entity.type) {
    case 'buddies': return pinName(entity, 'Buddy');
    case 'events': return pinName(entity, 'Event');
    case 'gems': return pinName(entity, 'Hidden gem');
    case 'trips': return layoverMarker(entity)?.title ?? pinName(entity, 'Trip');
    case 'friends': {
      const obj = objectOf(entity);
      if (!obj) return 'Friend';
      const name = obj.title.trim() || 'Friend';
      return obj.freshness != null ? `${name}, ${freshnessLabel(obj.freshness, obj.observedAt)}` : name;
    }
    case 'stamps': {
      const card = passportCardPayload(entity.payload);
      return countryPinName(card?.country, card?.stampCount ?? 0);
    }
    case 'places': return PLACE_PINS.includes(objectOf(entity)?.kind) ? pinName(entity, 'Place') : null; // the others are drawn by DiscoveryMapView and ActivityZoneLayer
    default: return null;
  }
}

/** The stamps of one country. */
export const countryPinName = (country: string | undefined, stamps: number): string => (country === undefined ? 'Stamp' : `${country}, ${stamps} ${stamps === 1 ? 'stamp' : 'stamps'}`);

/** Several of one kind at one place: `of` is any of them. */
export const clusterPinName = (count: number, of: MapEntity): string => `${count} ${SEVERAL[objectOf(of)?.kind ?? ''] ?? MAP_LAYER_CONFIG[of.type].label}`;

/** A numbered stop of a route. Its colour says how far along it is, so that is spoken too. */
export function routeStopPin(stop: { id: string; title: string; checkpointStatus: string }, index: number, nextStopId: string | null): { name: string; value: string } {
  const title = stop.title?.trim();
  return {
    name: title ? `Stop ${index + 1}: ${title}` : `Stop ${index + 1}`,
    value: stop.checkpointStatus === 'arrived' ? 'Arrived' : stop.checkpointStatus === 'skipped' ? 'Skipped' : stop.id === nextStopId ? 'Next stop' : '',
  };
}

/** What shares the `places` type and has a pin of its own in EntityMarkers.tsx. */
const PLACE_PINS: readonly (MapObjectKind | undefined)[] = ['place', 'saved_place', 'memory', 'safety_notice'];
const SEVERAL: Record<string, string | undefined> = { saved_place: 'Saved places', memory: 'Memories' } satisfies Partial<Record<MapObjectKind, string>>;

/** Whether it is drawn as a pin now. What shares the `places` type was decided by the layers of section 16 before this, and a stamp has no switch. */
export const hasPin = (entity: MapEntity, enabledLayers: readonly string[]): boolean =>
  entityPinName(entity) !== null && (entity.type === 'places' || entity.type === 'stamps' || enabledLayers.includes(entity.type));

/** The objects that stand on the map as a pin now, each with the id of its marker. A country of the Passport has no object. */
export const pinObjects = (entities: readonly MapEntity[], enabledLayers: readonly string[]): MapObject[] =>
  entities.flatMap((e) => (hasPin(e, enabledLayers) ? objectOf(e) ?? [] : []));

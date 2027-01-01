/**
 * Where a Buddy's meeting area lies on the radar. Everything here is worked out on the phone, from the approximate area
 * the server already returns for a Buddy, and it is never sent anywhere.
 *
 * The rings and the map under them are one picture: the camera is chosen so that the outer ring is `outerPx` wide in
 * the projection of MapLibre (Web Mercator, features/map/render/collision.ts), and the points go through that same
 * projection. North is up.
 */
import { projectToWorld, TILE_SIZE } from '../../features/map/render/collision.ts';
import { haversineKm } from '../../utils/geoDistance.ts';

export interface Point { lat: number; lng: number }
export interface Area extends Point { id: string }

/** From the centre of the radar, in points: right and down. */
export interface Offset { x: number; y: number }

export interface Spot {
  id: string;
  km: number;
  /** Clockwise from north, in degrees. */
  bearing: number;
  /** Where the area lies on the map. */
  at: Offset;
  /** Where the face is drawn. The same place, or beside it where faces would cover each other. */
  face: Offset;
}

export interface RadarPlan {
  /** Kilometres between two rings, and at the outer one. */
  stepKm: number;
  outerKm: number;
  /** The camera of the map under the rings. */
  zoom: number;
  /** Nearest first. */
  spots: Spot[];
  /** Too far for any ring to help: these are named with their distance instead. Nearest first. */
  beyond: Array<{ id: string; km: number }>;
}

export const RINGS = 3;
/** A mistaken area on another continent must not press everybody else into one dot. */
export const FARTHEST_KM = 100;
const STEPS_KM = [0.25, 0.5, 1, 1.5, 2, 3, 4, 5, 8, 10, 15, 20, 25, 30, 34];

const RAD = Math.PI / 180;
/** The circle MapLibre measures its map on. */
const WORLD_M = 2 * Math.PI * 6378137;

export const isPoint = (p: { lat?: number | null; lng?: number | null } | null | undefined): p is Point =>
  !!p && typeof p.lat === 'number' && typeof p.lng === 'number' && Number.isFinite(p.lat) && Number.isFinite(p.lng)
  && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;

export function kmBetween(from: Point, to: Point): number {
  return haversineKm(from.lat, from.lng, to.lat, to.lng);
}

/** The direction in which somebody sets off, clockwise from north. */
export function bearingTo(from: Point, to: Point): number {
  const a = from.lat * RAD, b = to.lat * RAD, across = (to.lng - from.lng) * RAD;
  const y = Math.sin(across) * Math.cos(b);
  const x = Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(across);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** The smallest round distance between the rings at which the farthest Buddy is still inside the outer one. */
export function ringStepKm(farthestKm: number): number {
  return STEPS_KM.find(step => step * RINGS >= farthestKm) ?? STEPS_KM[STEPS_KM.length - 1]!;
}

/** The zoom at which `km` at this latitude is `px` points wide on the map. */
export function zoomFor(lat: number, km: number, px: number): number {
  return Math.log2((WORLD_M * Math.cos(lat * RAD) * px) / (TILE_SIZE * km * 1000));
}

/** Where a place lies on the screen, from the centre of a map that is turned to north. */
export function onScreen(centre: Point, zoom: number, place: Point): Offset {
  const c = projectToWorld(centre.lat, centre.lng, zoom), world = TILE_SIZE * 2 ** zoom;
  // The short way round: a city on the date line has areas on both sides of it.
  const near = place.lng - centre.lng > 180 ? place.lng - 360 : place.lng - centre.lng < -180 ? place.lng + 360 : place.lng;
  const p = projectToWorld(place.lat, near, zoom);
  return { x: ((p.x - c.x) % world), y: p.y - c.y };
}

interface Room {
  /** The radius of the outer ring. */
  outerPx: number;
  /** The width of a face, and the space around the centre that belongs to its own mark. */
  face: number;
  hub: number;
}

const GAP = 4;

/**
 * Faces that would cover each other step aside, along their ring first and outwards only where the ring is full. Nobody
 * is drawn nearer than somebody who is nearer, so the order of the radar is the order of the list.
 */
function spread(spots: Omit<Spot, 'face'>[], { outerPx, face, hub }: Room): Spot[] {
  const apart = face + GAP, placed: Spot[] = [];
  let least = hub + face / 2;
  for (const spot of spots) {
    const true_ = Math.hypot(spot.at.x, spot.at.y);
    const own = true_ < 0.5 ? spot.bearing * RAD : Math.atan2(spot.at.x, -spot.at.y);
    const from = Math.min(Math.max(true_, least), Math.max(outerPx, least));
    const free = (at: Offset) => placed.every(other => Math.hypot(other.face.x - at.x, other.face.y - at.y) >= apart - 0.01);
    let best: { r: number; face: Offset; cost: number } | null = null;
    // As far out as it takes. Beyond the outer ring only when every place inside is taken.
    for (let r = from; !best || r <= Math.min(outerPx, from + best.cost / 2); r += 3) {
      const turn = 6 / r;
      for (let i = 0; i * turn <= Math.PI; i += 1) {
        const cost = i * 6 + (r - from) * 2;
        if (best && cost >= best.cost) break;
        const at = [own + i * turn, own - i * turn].map(a => ({ x: Math.sin(a) * r, y: -Math.cos(a) * r })).find(free);
        if (at) { best = { r, face: at, cost }; break; }
      }
    }
    least = best.r;
    placed.push({ ...spot, face: best.face });
  }
  return placed;
}

/** Null without room for a ring: there nothing can be placed, and the search for a free place would never end. */
export function planRadar(centre: Point, areas: readonly Area[], room: Room): RadarPlan | null {
  if (!(room.outerPx > 0) || !Number.isFinite(room.outerPx) || !isPoint(centre)) return null;
  const measured = areas.filter(isPoint).map(area => ({ area, km: kmBetween(centre, area) }))
    .sort((a, b) => a.km - b.km || (a.area.id < b.area.id ? -1 : 1));
  const near = measured.filter(m => m.km <= FARTHEST_KM);
  const stepKm = ringStepKm(near.length ? near[near.length - 1]!.km : 1), outerKm = stepKm * RINGS;
  const zoom = zoomFor(centre.lat, outerKm, room.outerPx);
  return {
    stepKm, outerKm, zoom,
    spots: spread(near.map(({ area, km }) => ({ id: area.id, km, bearing: bearingTo(centre, area), at: onScreen(centre, zoom, area) })), room),
    beyond: measured.filter(m => m.km > FARTHEST_KM).map(({ area, km }) => ({ id: area.id, km })),
  };
}

/** The direction in which the distances on the rings are in nobody's way. */
export function labelBearing(faces: readonly Offset[], outerPx: number): number {
  let best = 90, room = -1;
  for (const bearing of [90, 270, 180, 60, 120, 240, 300, 150, 210, 30, 330]) {
    const a = bearing * RAD;
    const points = Array.from({ length: RINGS }, (_, i) => ((i + 1) / RINGS) * outerPx).map(r => ({ x: Math.sin(a) * r, y: -Math.cos(a) * r }));
    const clear = Math.min(200, ...faces.flatMap(f => points.map(p => Math.hypot(f.x - p.x, f.y - p.y))));
    if (clear > room + 6) { room = clear; best = bearing; }
  }
  return best;
}

/** The middle of the areas, for a city whose own centre is not known here. */
export function middleOf(areas: readonly Point[]): Point | null {
  const known = areas.filter(isPoint);
  if (!known.length) return null;
  const first = known[0]!.lng;
  const lng = known.reduce((sum, p) => sum + (p.lng - first > 180 ? p.lng - 360 : p.lng - first < -180 ? p.lng + 360 : p.lng), 0) / known.length;
  return { lat: known.reduce((sum, p) => sum + p.lat, 0) / known.length, lng: ((lng + 540) % 360) - 180 };
}

/** How long a face stays lit behind the beam, as a part of one turn. */
export const AFTERGLOW = 0.42;

/** 1 at the moment the beam passes a face, then fading. `sweep` and `bearing` in degrees, clockwise from north. */
export function glowAt(sweep: number, bearing: number): number {
  'worklet';
  const behind = ((((sweep - bearing) % 360) + 360) % 360) / 360;
  return behind >= AFTERGLOW ? 0 : (1 - behind / AFTERGLOW) ** 2;
}

/** The distance to an area a Buddy chose on a map, so no more exact than the area is. */
export function areaDistance(km: number): string {
  if (km < 1) return 'under 1 km';
  return km < 10 ? `${km.toFixed(1).replace(/\.0$/, '')} km` : `${Math.round(km)} km`;
}

export const ringLabel = (km: number): string => (km < 1 ? `${Math.round(km * 1000)} m` : `${km} km`);

/** The point the distances are measured from, and what the page may call it. */
export interface Centre extends Point { kind: 'you' | 'last' | 'city' | 'middle' }

const same = (a: string | null | undefined, b: string | null | undefined) => !!a?.trim() && a.trim().toLowerCase() === b?.trim().toLowerCase();

/**
 * The person themselves, when the app already knows that they are in this city. Else the middle of the city: the one that
 * came with the choice of the city, or a known one. Else the middle of the meeting areas. Asks for nothing.
 */
export function radarCentre({ city, chosen, here, known, areas }: {
  city: string;
  /** What the city picker returned for the city. */
  chosen: { lat?: number; lng?: number; /** They chose "my current location". */ own?: boolean };
  /** The position the app holds: the place it belongs to, the point, and where it is from. */
  here: { city: string | null | undefined; coords: { lat: number; lng: number } | null; source: string } | null;
  known: ReadonlyArray<{ city: string | null; lat: number | null; lng: number | null }>;
  areas: readonly Point[];
}): Centre | null {
  if (here && same(here.city, city) && isPoint(here.coords)) {
    const { lat, lng } = here.coords;
    if (here.source.startsWith('gps')) return { lat, lng, kind: 'you' };
    if (here.source === 'last_known') return { lat, lng, kind: 'last' };
  }
  const kind = chosen.own ? 'you' : 'city';
  if (isPoint(chosen)) return { lat: chosen.lat, lng: chosen.lng, kind };
  // The place of the account can be this city without a point of its own. The next one in the list may have it.
  const place = known.filter(p => same(p.city, city)).map(({ lat, lng }) => ({ lat, lng })).find(isPoint);
  if (place) return { lat: place.lat, lng: place.lng, kind: 'city' };
  const middle = middleOf(areas);
  return middle && { ...middle, kind: 'middle' };
}

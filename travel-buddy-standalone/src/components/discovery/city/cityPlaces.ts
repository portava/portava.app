/** What the city page works out from places and events that are already loaded. Nothing here asks a server. */
import type { DiscoveryPlace } from '../../../services/discovery.ts';
import type { EventListItem } from '../../../services/events.ts';
import { splitIso } from '../../../lib/eventDateTime.ts';

/** One place, whichever list it came in. */
export const placeKey = (place: Pick<DiscoveryPlace, 'id' | 'canonicalPlaceId'>): string =>
  place.canonicalPlaceId ?? bareId(place.id);
/** The id without the mark of the list that it came in. */
export const bareId = (id: string): string => id.replace(/^(db\/|comm\/|place:)/, '');

/** Every place once. The first copy stays: put the list with the freshest facts in front. */
export function eachPlaceOnce(...lists: ReadonlyArray<readonly DiscoveryPlace[]>): DiscoveryPlace[] {
  const seen = new Set<string>();
  return lists.flat().filter((place) => {
    const names = [placeKey(place), bareId(place.id)]; // a copy from the travelers comes without the catalogue id
    const known = names.some((name) => seen.has(name));
    for (const name of names) seen.add(name);
    return !known;
  });
}

export interface Neighborhood { name: string; places: DiscoveryPlace[] }

const plain = (word: string) => word.trim().replace(/\s+/g, ' ').toLocaleLowerCase();

/**
 * The parts of the city that at least two loaded places name, those with the most places first. A place that names the
 * city itself names no part of it.
 */
export function neighborhoodsOf(places: readonly DiscoveryPlace[], city: string): Neighborhood[] {
  const cityName = plain(city.split(',')[0] ?? '');
  const found = new Map<string, Neighborhood>();
  for (const place of places) {
    const name = place.neighborhood?.trim().replace(/\s+/g, ' ');
    if (!name || plain(name) === cityName) continue;
    const area = found.get(plain(name)) ?? { name, places: [] };
    if (!area.places.some(other => plain(other.name) === plain(place.name))) area.places.push(place);
    found.set(plain(name), area);
  }
  return [...found.values()].filter(area => area.places.length >= 2)
    .sort((a, b) => b.places.length - a.places.length || a.name.localeCompare(b.name));
}

export interface TodayEvent { event: EventListItem; on: boolean }

/** What is on now, then what still starts today: today on the clock of the place where it happens. */
export function eventsOfToday(events: readonly EventListItem[], now: Date): TodayEvent[] {
  const at = now.getTime();
  const today: TodayEvent[] = [];
  for (const event of events) {
    if (event.state === 'cancelled' || event.state === 'completed') continue;
    const start = Date.parse(event.startsAt ?? ''), end = Date.parse(event.endsAt ?? '');
    if (!Number.isFinite(start) || end <= at) continue;
    // Without an end, only the server can say that it is still on.
    const on = start <= at && (event.state === 'started' || end > at);
    const later = start > at && splitIso(event.startsAt!, event.timezone).dateStr === splitIso(now.toISOString(), event.timezone).dateStr;
    if (on || later) today.push({ event, on });
  }
  return today.sort((a, b) => Number(b.on) - Number(a.on) || Date.parse(a.event.startsAt!) - Date.parse(b.event.startsAt!));
}

export interface PlotPoint { key: string; x: number; y: number }

/**
 * Where the places lie to each other, from 0 to 1 across and down. One place far out of the city would press all the
 * others into a corner, so those much further out than the rest are left out.
 */
export function plotPlaces(places: readonly DiscoveryPlace[]): PlotPoint[] {
  const real = places.filter((p): p is DiscoveryPlace & { lat: number; lng: number } => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (real.length < 2) return [];
  const middle = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const lat = middle(real.map(p => p.lat)), lng = middle(real.map(p => p.lng)), narrow = Math.cos(lat * Math.PI / 180);
  const points = real.map(p => ({ key: placeKey(p), x: (p.lng - lng) * narrow, y: lat - p.lat }));
  const usual = middle(points.map(p => Math.hypot(p.x, p.y)));
  const near = usual > 0 ? points.filter(p => Math.hypot(p.x, p.y) <= usual * 5) : points;
  const xs = near.map(p => p.x), ys = near.map(p => p.y);
  const left = Math.min(...xs), top = Math.min(...ys), width = Math.max(...xs) - left, height = Math.max(...ys) - top;
  return near.map(p => ({ key: p.key, x: width ? (p.x - left) / width : 0.5, y: height ? (p.y - top) / height : 0.5 }));
}

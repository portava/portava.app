import type { OsmElement } from '../routes/discovery.js';
import { haversineKm } from './discoveryPlaceAggregates.js';
import { catalogJson } from './discoveryCatalogData.js';

type Place = OsmElement & {lat: number; lon: number; categories: string[]};
const catalog: {retrieved: string; places: Place[]} = JSON.parse(catalogJson);
export const catalogDate = catalog.retrieved.slice(0,10);
const byCategory = new Map<string, Place[]>();
for (const place of catalog.places) {
  for (const category of place.categories) {
    if (!byCategory.has(category)) byCategory.set(category, []);
    byCategory.get(category)!.push(place);
  }
}

/** Public POIs only. No account data, user activity, or inferred opening hours. */
export function catalogPlaces(lat: number, lng: number, radiusM: number, category: string): OsmElement[] {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat)>90 || Math.abs(lng)>180 ||
      !(radiusM>0 && radiusM<=100000)) return [];
  return (byCategory.get(category) ?? [])
    .filter(p => Math.abs(p.lat-lat) <= radiusM/110000)
    .map(p => ({p, distance: haversineKm(lat,lng,p.lat,p.lon)*1000}))
    .filter(row => row.distance <= radiusM)
    .sort((a,b) => a.distance-b.distance)
    .slice(0,60)
    .map(({p}) => p);
}

// Existing warm pages can predate meal details. Join by OSM identity and
// unchanged name only. Never turn a stored schedule into a live claim.
const meals = new Map(catalog.places.filter(p => p.categories.includes('food') && p.tags?.opening_hours)
  .map(p => [p.type + '/' + p.id, p.tags] as const));
export function catalogHours(id:string,name:string) {
  const t = meals.get(id);
  return t?.name === name ? t?.opening_hours : undefined;
}

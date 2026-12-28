import { gunzipSync } from 'node:zlib';
import type { OsmElement } from '../routes/discovery.js';
import { haversineKm } from './discoveryPlaceAggregates.js';
import { catalogJson } from './discoveryCatalogData.js';
import { cityIndex } from './discoveryCityIndex.js';
import { photonPlaces } from './discoveryPhoton.js';

type Place = OsmElement & {lat: number; lon: number; categories: string[]};
type Result = Awaited<ReturnType<typeof photonPlaces>>[number];
const legacy: {retrieved: string; places: Place[]} = JSON.parse(catalogJson);
const seed: {date:string; centres:Record<string,[number,number]>; places:Place[]} =
  JSON.parse(gunzipSync(Buffer.from(cityIndex,'base64')).toString('utf8'));
const centres = Object.values(seed.centres);
const details = new Map(legacy.places.map(p => [p.type + '/' + p.id,p]));

function byCategory(places: Place[]) {
  const index = new Map<string,Place[]>();
  for (const place of places) for (const category of place.categories) {
    if (!index.has(category)) index.set(category,[]);
    index.get(category)!.push(place);
  }
  return index;
}
const current = byCategory(seed.places);
const reserve = byCategory(legacy.places);

function nearby(index: Map<string,Place[]>, lat:number, lon:number, radiusM:number, category:string) {
  return (index.get(category) ?? [])
    .filter(p => Math.abs(p.lat-lat) <= radiusM/110000)
    .map(p => ({p, distance:haversineKm(lat,lon,p.lat,p.lon)*1000}))
    .filter(row => row.distance <= radiusM)
    .sort((a,b) => a.distance-b.distance)
    .slice(0,60).map(row => row.p);
}

// Vector tiles omit addresses and meal details. Only reuse stable details for
// the same nearby OSM feature and name. A saved schedule is not live status.
function withDetails(p: Result): Result {
  const old = details.get(p.type + '/' + p.id);
  if (!old?.tags || !p.tags || old.tags.name !== p.tags.name || p.lat == null || p.lon == null ||
      haversineKm(old.lat,old.lon,p.lat,p.lon) > 0.15) return p;
  const tags = {...p.tags};
  for (const [key,value] of Object.entries(old.tags)) {
    if (key.startsWith('addr:') || key === 'cuisine' || key.startsWith('diet:') ||
        ['takeaway','outdoor_seating'].includes(key)) tags[key] ??= value;
  }
  return {...p,tags};
}

export function catalogHours(id:string,name:string) {
  const p = details.get(id);
  return p?.categories.includes('food') && p.tags?.name === name ? p.tags.opening_hours : undefined;
}

// Refresh the requested city slice through the signed daily index on a cache
// miss. Keep the bundled copies usable if the edge or publisher is offline.
export async function regionalPlaces(lat:number, lon:number, radiusM:number, category:string):Promise<Result[]> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat)>90 || Math.abs(lon)>180 ||
      !(radiusM>0 && radiusM<=100000)) return [];
  const city = centres.some(([y,x]) => haversineKm(lat,lon,y,x) <= 12);
  const local = nearby(current,lat,lon,radiusM,category);
  const older = nearby(reserve,lat,lon,radiusM,category);
  const region = city || !!local.length || !!older.length;
  const live = await photonPlaces(lat,lon,radiusM,category,region);
  const found = live[0];
  const date = found?.archiveDate ?? found?.photonDate;
  const offlineDate = local.length ? seed.date : older.length ? legacy.retrieved.slice(0,10) : undefined;
  if (found && (!date || !offlineDate || date >= offlineDate)) {
    return region ? live.map(withDetails) : live;
  }
  if (local.length) return local.map(p => withDetails({...p, archiveDate:seed.date}));
  return older.map(p => ({...p,photonDate:legacy.retrieved.slice(0,10)}));
}

import { createHmac } from 'node:crypto';
import { readDiscoveryProvider } from './discoveryProviderDeadline.js';
import { haversineKm } from './discoveryPlaceAggregates.js';
import type { OsmElement } from '../routes/discovery.js';

const categories: Record<string,string> = {
  for_you: 'tourism:attraction tourism:museum tourism:viewpoint tourism:gallery leisure:park natural:beach',
  places: 'tourism:attraction tourism:museum tourism:viewpoint tourism:gallery historic:monument historic:castle',
  food: 'amenity:restaurant amenity:cafe amenity:fast_food amenity:food_court amenity:ice_cream shop:bakery',
  nightlife: 'amenity:bar amenity:pub amenity:nightclub amenity:casino amenity:biergarten',
  activities: 'leisure:park leisure:sports_centre leisure:fitness_centre leisure:swimming_pool tourism:theme_park tourism:zoo tourism:aquarium',
  events: 'amenity:marketplace amenity:community_centre amenity:events_venue amenity:theatre amenity:cinema amenity:arts_centre tourism:gallery',
  beaches: 'natural:beach leisure:beach_resort',
  transport: 'amenity:bus_station amenity:ferry_terminal amenity:taxi amenity:car_rental amenity:bicycle_rental railway:station railway:halt railway:tram_stop aeroway:terminal',
};
const types = new Map<string,OsmElement['type']>([['N','node'],['W','way'],['R','relation']]);
let active = 0, retryAfter = 0, hostedUntil = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The Render network refuses direct Photon connections. Send only the
// already rounded query to this environment's signed, single-purpose function.
function edgeLookup(body: string): {url: string; init: RequestInit} {
  const origin = process.env.SUPABASE_URL?.replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!origin || !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(origin) || !key) {
    throw Error('Missing Photon lookup configuration');
  }
  const timestamp = String(Date.now());
  const signature = createHmac('sha256', key)
    .update('rumazi/discovery-photon/v1\n' + timestamp + '\n' + body).digest('hex');
  return {
    url: origin + '/functions/v1/discovery-photon',
    init: {
      method: 'POST', body, redirect: 'error',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded',
        'x-rumazi-time': timestamp, 'x-rumazi-signature': signature },
    },
  };
}

// Preserve data provenance through the existing place mapper and caches.
type PhotonElement = OsmElement & { photonDate?: string; heigit?: boolean; archiveDate?: string };
export function photonAttribution(place: PhotonElement) {
  const osm = '© OpenStreetMap contributors';
  if (place.archiveDate) return osm + ' via Protomaps · ' + place.archiveDate;
  if (place.photonDate) return osm + ' via Photon · ' + place.photonDate;
  if (place.heigit) return osm + ' via Photon · openrouteservice.org by HeiGIT';
  return osm + ' via Photon';
}

// Query only a rounded destination centre. Never forward the viewer, search
// string, authorization, or exact device position. Filter the padded circle locally.
export async function photonPlaces(lat:number, lon:number, meters:number, category:string, hasSaved = false):Promise<PhotonElement[]> {
  if (!Object.hasOwn(categories,category) || !Number.isFinite(lat) || Math.abs(lat)>90 ||
      !Number.isFinite(lon) || Math.abs(lon)>180 || !Number.isFinite(meters) || meters<=0 ||
      active>=3 || Date.now()<retryAfter) return [];
  const tags = categories[category]!.split(' ');
  const url = new URL('https://photon.komoot.io/reverse');
  url.searchParams.set('lat',lat.toFixed(2));
  url.searchParams.set('lon',lon.toFixed(2));
  url.searchParams.set('radius',String(Math.min(50,meters/1000+0.8)));
  url.searchParams.set('limit','50');
  for (const tag of tags) url.searchParams.append('osm_tag',tag);
  const edge = process.env.RENDER === 'true' || !!process.env.RENDER_EXTERNAL_HOSTNAME;
  // A hosted quota only affects HeiGIT. Keep asking the edge for local
  // places and archived results even when the current credit window is full.
  if (edge && (hasSaved || Date.now() < hostedUntil)) url.searchParams.set('skip_hosted', '1');
  active++;
  let status = 0;
  let heigit = false;
  try {
    const request = edge ? edgeLookup(url.searchParams.toString()) : {
      url: url.href,
      init: { headers: { 'User-Agent': 'Rumazi/1.0 (https://rumazi.com; Discovery)' }, redirect: 'error' as const },
    };
    const body = await readDiscoveryProvider<unknown>(request.url, request.init, async res => {
      status = res.status;
      heigit = edge && res.headers.get('x-rumazi-provider') === 'heigit';
      const pause = Number(res.headers.get('x-rumazi-hosted-retry'));
      if (edge && Number.isSafeInteger(pause) && pause > 0 && pause <= 86400) {
        hostedUntil = Math.max(hostedUntil, Date.now() + pause * 1000);
      }
      if (status === 429) {
        const delay = res.headers.get('retry-after') ?? '';
        const until = Number.isFinite(Number(delay)) ? Date.now() + Number(delay) * 1000 : Date.parse(delay);
        retryAfter = Math.max(retryAfter, Date.now() + 60_000, Number.isFinite(until) ? until : 0);
      }
      if (!res.ok) throw Error('Place lookup unavailable');
      return res.json();
    }, edge ? 6500 : 2300);
    if (!isRecord(body) || !Array.isArray(body.features)) return [];
    const seen = new Set<string>();
    const out: PhotonElement[] = [];
    const dataDate = edge && typeof body.dataDate === 'string'
      && /^\d{4}-\d{2}-\d{2}$/.test(body.dataDate) ? body.dataDate : undefined;
    for (const feature of body.features.slice(0, 50)) {
      if (!isRecord(feature)) continue;
      const { properties, geometry } = feature;
      if (!isRecord(properties) || !isRecord(geometry) || geometry.type !== 'Point' ||
          !Array.isArray(geometry.coordinates)) continue;

      const [x, y] = geometry.coordinates;
      const { osm_type, osm_id: id, name, osm_key: key, osm_value: value } = properties;
      const type = typeof osm_type === 'string' ? types.get(osm_type) : undefined;
      if (!type || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 ||
          typeof name !== 'string' || !name.trim() ||
          typeof key !== 'string' || typeof value !== 'string' || !tags.includes(key + ':' + value) ||
          !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90 ||
          haversineKm(lat, lon, y, x) * 1000 > meters || seen.has(type + '/' + id)) continue;

      seen.add(type + '/' + id);
      const attrs: Record<string, string> = { name: name.trim(), [key]: value };
      for (const k of ['street', 'housenumber', 'city', 'postcode']) {
        if (typeof properties[k] === 'string') attrs['addr:' + k] = properties[k];
      }
      const place: PhotonElement = { type, id, lat: y, lon: x, tags: attrs };
      if (dataDate && body.source === 'photon-index') place.photonDate = dataDate;
      if (dataDate && body.source === 'protomaps') place.archiveDate = dataDate;
      if (heigit) place.heigit = true;
      out.push(place);
    }
    return out;
  } catch (error) {
    const code = providerErrorCode(error);
    if (code === 'ECONNREFUSED' || code === 'ENOTFOUND') {
      retryAfter = Math.max(retryAfter, Date.now() + 60_000);
    }
    if (edge) retryAfter = Math.max(retryAfter, Date.now() + 30_000);
    console.warn('[discovery-photon] request unavailable', edge ? 'edge' : 'direct', status || code);
    return [];
  } finally {
    active--;
  }
}

export function providerErrorCode(e: unknown): string {
  const code = (e as {cause?:{code?:unknown}})?.cause?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code) ? code : 'no_status';
}

// An uncached, successful Overpass search can prepare the same neighbourhood
// without altering the answer or consuming a hosted lookup. Use a fixed tag
// and radius because the edge saves all kinds before filtering. Keep this
// best-effort work independent of interactive slots and provider backoff.
const warmed = new Map<string,number>();
let warming = 0;
export async function warmPlaceCatalog(lat:number, lon:number):Promise<void> {
  if (!(process.env.RENDER === 'true' || process.env.RENDER_EXTERNAL_HOSTNAME) ||
      !Number.isFinite(lat) || Math.abs(lat)>85.05 || !Number.isFinite(lon) || Math.abs(lon)>180 ||
      warming>=2 || active>=3 || Date.now()<retryAfter) return;
  const body = new URLSearchParams({lat:lat.toFixed(2),lon:lon.toFixed(2),radius:'1',limit:'50',
    osm_tag:'tourism:museum',skip_hosted:'1'}).toString();
  if ((warmed.get(body) ?? 0) > Date.now()) return;
  if (warmed.size >= 256) warmed.delete(warmed.keys().next().value!);
  warmed.set(body,Date.now()+600000);
  warming++;
  try {
    const request=edgeLookup(body);
    await readDiscoveryProvider(request.url, request.init, async res=>{
      if (!res.ok) throw Error('Catalog unavailable');
      await res.body?.cancel();
    },6500);
  } catch {
    warmed.delete(body);
  } finally {
    warming--;
  }
}

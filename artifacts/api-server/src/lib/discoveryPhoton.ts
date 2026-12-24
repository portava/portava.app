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
let active = 0, retryAfter = 0;

// Query only a rounded destination centre. Never forward the viewer, search
// string, authorization, or exact device position. Filter the padded circle locally.
export async function photonPlaces(lat:number, lon:number, meters:number, category:string):Promise<OsmElement[]> {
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
  active++;
  try {
    const body = await readDiscoveryProvider(url.href, {headers:{'User-Agent':'Rumazi/1.0 (https://rumazi.com; Discovery)'}}, async res=>{
      if (res.status===429) retryAfter=Date.now()+Math.max(60000,(Number(res.headers.get('retry-after'))||0)*1000);
      if (!res.ok) throw Error('Place lookup unavailable');
      return res.json();
    },2300);
    if (!Array.isArray(body?.features)) return [];
    const seen=new Set<string>(), out:OsmElement[]=[];
    for (const f of body.features.slice(0,50)) {
      const p=f?.properties, xy=f?.geometry?.coordinates;
      if (!p || f?.geometry?.type!=='Point' || !Array.isArray(xy)) continue;
      const [x,y]=xy, type=types.get(p.osm_type), id=p.osm_id;
      if (!type || !Number.isSafeInteger(id) || id<=0 || typeof p.name!=='string' || !p.name.trim() ||
          !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x)>180 || Math.abs(y)>90 ||
          !tags.includes(p.osm_key+':'+p.osm_value) || haversineKm(lat,lon,y,x)*1000>meters ||
          seen.has(type+'/'+id)) continue;
      seen.add(type+'/'+id);
      const attrs:Record<string,string>={name:p.name.trim(),[p.osm_key]:p.osm_value};
      for (const k of ['street','housenumber','city','postcode']) if (typeof p[k]==='string') attrs['addr:'+k]=p[k];
      out.push({type,id,lat:y,lon:x,tags:attrs});
    }
    return out;
  } catch (error) {
    const code = providerErrorCode(error);
    if (code === 'ECONNREFUSED' || code === 'ENOTFOUND') {
      retryAfter = Math.max(retryAfter, Date.now() + 60_000);
    }
    console.warn('[discovery-photon] request unavailable', code);
    return [];
  } finally {
    active--;
  }
}

export function providerErrorCode(e: unknown): string {
  const code = (e as {cause?:{code?:unknown}})?.cause?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code) ? code : 'no_status';
}

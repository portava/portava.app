import { gunzipSync } from 'node:zlib';
import { Buffer } from 'node:buffer';
import { dataDate, tiles } from './tiles.ts';

type Place = [string, number, number, number, string, string];
const radians = Math.PI/180;
function km(lat: number, lon: number, y: number, x: number) {
  const a = Math.sin((lat-y)*radians/2)**2 +
    Math.cos(lat*radians)*Math.cos(y*radians)*Math.sin((lon-x)*radians/2)**2;
  return 12742 * Math.asin(Math.sqrt(Math.min(a,1)));
}

// Each tile is a quarter degree. Read every tile intersecting the padded
// radius, including across the antimeridian, then order by actual distance.
export function indexedPlaces(lat: number, lon: number, radius: number, tags: string[]) {
  const dy = radius/110;
  const dx = Math.min(180,dy/Math.max(0.0001, Math.cos(Math.min(90,Math.abs(lat)+dy)*radians)));
  const matches: { distance: number; row: Place }[] = [];
  for (const [key, data] of Object.entries(tiles)) {
    const [i,j] = key.split('/').map(Number);
    if (i! > 4*(lat+dy) || i!+1 < 4*(lat-dy)) continue;
    const delta = Math.abs((j!+0.5)/4-lon);
    if (Math.min(delta,360-delta) > dx+0.125) continue;
    const rows: Place[] = JSON.parse(gunzipSync(Buffer.from(data,'base64')).toString('utf8'));
    for (const row of rows) {
      if (!tags.includes(row[4])) continue;
      const distance = km(lat,lon,row[3],row[2]);
      if (distance <= radius) matches.push({distance,row});
    }
  }
  const features = [];
  const seen = new Set<string>();
  for (const {row} of matches.sort((a,b) => a.distance-b.distance)) {
    const [osm_type, osm_id, x, y, tag, name] = row;
    if (seen.has(osm_type+osm_id)) continue;
    seen.add(osm_type+osm_id);
    const [osm_key,osm_value] = tag.split(':');
    features.push({
      type:'Feature', geometry:{type:'Point',coordinates:[x,y]},
      properties:{osm_type,osm_id,osm_key,osm_value,name},
    });
    if (features.length === 50) break;
  }
  return { type:'FeatureCollection', source:'photon-index', dataDate, features };
}

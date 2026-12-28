import { PMTiles, SharedPromiseCache } from 'npm:pmtiles@4.5.0';
import { VectorTile } from 'npm:@mapbox/vector-tile@3.0.0';
import { PbfReader } from 'npm:pbf@5.2.1';
import { nearestPlaces, type Place } from './lookup.ts';

// Bounded server-side extracts of the public OSM archive, only on fallback.
// https://source.coop/protomaps/openstreetmap (Open Database License).
const source = 'https://data.source.coop/protomaps/openstreetmap/v4.pmtiles';
const archiveDate = '2026-03-31';
function openArchive() {
  return new PMTiles({
    getKey: () => source,
    async getBytes(offset, length, signal) {
      if (length <= 0 || length > 1_048_576) throw Error('Invalid range');
      const end = offset + length - 1;
      const response = await fetch(source, {
        redirect: 'error',
        headers: { Range: 'bytes=' + offset + '-' + end },
        signal: signal ?? AbortSignal.timeout(3000),
      });
      if (response.status !== 206 || Number(response.headers.get('content-length')) !== length ||
          !response.headers.get('content-range')?.startsWith('bytes ' + offset + '-' + end + '/')) {
        await response.body?.cancel();
        throw Error('Invalid extract');
      }
      return {data:await response.arrayBuffer(), etag:response.headers.get('etag') ?? undefined};
    },
  }, new SharedPromiseCache(24));
}
let archive = openArchive();
const recent = new Map<string, Promise<ArrayBuffer | undefined>>();

function tile(z: number, x: number, y: number, signal: AbortSignal) {
  const key = [z,x,y].join('/');
  const saved = recent.get(key);
  if (saved) return saved;
  const current = archive;
  const pending = current.getZxy(z,x,y,signal).then(result => result?.data).catch(error => {
    if (recent.get(key) === pending) recent.delete(key);
    // Do not retain a failed header or directory promise on a warm worker.
    if (current === archive) archive = openArchive();
    throw error;
  });
  if (recent.size >= 24) recent.delete(recent.keys().next().value!);
  recent.set(key,pending);
  return pending;
}

async function readPlaces(z: number, x: number, y: number, kinds: Map<string,string>, signal: AbortSignal) {
  const data = await tile(z,x,y,signal);
  const rows: Place[] = [];
  if (!data) return rows;
  const pois = new VectorTile(new PbfReader(new Uint8Array(data))).layers.pois;
  if (!pois) return rows;
  for (let i = 0; i < pois.length; i++) {
    const f = pois.feature(i);
    const { name, kind } = f.properties;
    const tag = typeof kind === 'string' && kinds.get(kind);
    if (!tag || f.type !== 1 || !f.id || !Number.isSafeInteger(f.id) ||
        typeof name !== 'string' || !name.trim() || name.length > 256) continue;
    // Protomaps v4 puts the OSM element type above the low 44 ID bits.
    const type = ['', 'N', 'W', 'R'][Math.floor(f.id / 2**44)];
    const id = f.id % 2**44;
    if (!type || id <= 0) continue;
    const geometry = f.toGeoJSON(x,y,z).geometry;
    if (geometry.type !== 'Point') continue;
    const [lon,lat] = geometry.coordinates;
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) rows.push([type,id,lon,lat,tag,name]);
  }
  return rows;
}

export async function archivedPlaces(lat: number, lon: number, radius: number, tags: string[]) {
  const kinds = new Map(tags.map(tag => [tag.split(':')[1]!, tag]));
  const reads: Promise<Place[]>[] = [];
  const signal = AbortSignal.timeout(3700);
  if (Math.abs(lat) < 85.051129) {
    // Four detailed neighbourhood tiles plus one wider tile for landmarks.
    // Only tile offsets leave this worker. Never forward the signed request.
    for (const z of [15,14]) {
      const n = 2**z;
      const u = (lon+180)/360*n;
      const v = (1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*n/2;
      const xs = z === 15 ? [Math.round(u)-1,Math.round(u)] : [Math.floor(u)];
      const ys = z === 15 ? [Math.round(v)-1,Math.round(v)] : [Math.floor(v)];
      for (const x of xs) for (const y of ys) {
        if (y >= 0 && y < n) reads.push(readPlaces(z,(x+n)%n,y,kinds,signal));
      }
    }
  }
  const results = await Promise.allSettled(reads);
  if (reads.length && results.every(result => result.status === 'rejected')) throw Error('No tiles');
  const rows = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  return nearestPlaces(lat,lon,radius,rows,'protomaps',archiveDate);
}

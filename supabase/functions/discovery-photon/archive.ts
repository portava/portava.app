import { PMTiles, SharedPromiseCache } from 'npm:pmtiles@4.5.0';
import { VectorTile } from 'npm:@mapbox/vector-tile@3.0.0';
import { PbfReader } from 'npm:pbf@5.2.1';
import { nearestPlaces, type Place } from './lookup.ts';
import { archiveSources, osmDate } from './daily.ts';

// Each reader owns its directory, metadata and tile cache. Never combine
// tile offsets, place records or attribution from different daily releases.
function openArchive(source: string, opening: AbortSignal) {
  const archive = new PMTiles({
    getKey: () => source,
    async getBytes(offset, length, signal, etag) {
      if (length <= 0 || length > 1_048_576) throw Error('Invalid range');
      const end = offset + length - 1;
      const timeout = AbortSignal.timeout(signal ? 3000 : 2200);
      const response = await fetch(source, {
        redirect: 'error',
        headers: { Range: 'bytes=' + offset + '-' + end },
        signal: AbortSignal.any([signal ?? opening, timeout]),
      });
      const revision = response.headers.get('etag');
      if (
        response.status !== 206 || !revision || (etag && revision !== etag) ||
        Number(response.headers.get('content-length')) !== length ||
        !response.headers.get('content-range')?.startsWith('bytes ' + offset + '-' + end + '/')
      ) {
        await response.body?.cancel();
        throw Error('Invalid extract');
      }
      const data = await response.arrayBuffer();
      if (data.byteLength !== length) throw Error('Truncated extract');
      return { data, etag: revision };
    },
  }, new SharedPromiseCache(24));
  const date = archive.getMetadata().then(osmDate);
  const recent = new Map<string, Promise<ArrayBuffer | undefined>>();
  function tile(z: number, x: number, y: number, signal: AbortSignal) {
    const key = [z, x, y].join('/');
    const saved = recent.get(key);
    if (saved) return saved;
    const pending = archive.getZxy(z, x, y, signal).then((result) => result?.data).catch((error) => {
      if (recent.get(key) === pending) recent.delete(key);
      throw error;
    });
    if (recent.size >= 24) recent.delete(recent.keys().next().value!);
    recent.set(key, pending);
    return pending;
  }
  return { date, tile };
}
type Reader = ReturnType<typeof openArchive>;
const readers = new Map<string, Reader>();

async function readPlaces(
  reader: Reader,
  z: number,
  x: number,
  y: number,
  kinds: Map<string, string>,
  signal: AbortSignal,
) {
  const data = await reader.tile(z, x, y, signal);
  const rows: Place[] = [];
  if (!data) return rows;
  const pois = new VectorTile(new PbfReader(new Uint8Array(data))).layers.pois;
  if (!pois) return rows;
  for (let i = 0; i < pois.length; i++) {
    const f = pois.feature(i);
    const { name, kind } = f.properties;
    const tag = typeof kind === 'string' && kinds.get(kind);
    if (
      !tag || f.type !== 1 || !f.id || !Number.isSafeInteger(f.id) ||
      typeof name !== 'string' || !name.trim() || name.length > 256
    ) continue;
    // Protomaps v4 puts the OSM element type above the low 44 ID bits.
    const type = ['', 'N', 'W', 'R'][Math.floor(f.id / 2 ** 44)];
    const id = f.id % 2 ** 44;
    if (!type || id <= 0) continue;
    const geometry = f.toGeoJSON(x, y, z).geometry;
    if (geometry.type !== 'Point') continue;
    const [lon, lat] = geometry.coordinates;
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) rows.push([type, id, lon, lat, tag, name]);
  }
  return rows;
}

async function extract(
  reader: Reader,
  signal: AbortSignal,
  lat: number,
  lon: number,
  radius: number,
  tags: string[],
) {
  const kinds = new Map(tags.map((tag) => [tag.split(':')[1]!, tag]));
  const reads: Promise<Place[]>[] = [];
  if (Math.abs(lat) < 85.051129) {
    // Four detailed neighbourhood tiles plus one wider tile for landmarks.
    // Only tile offsets leave this worker. Never forward the signed request.
    for (const z of [15, 14]) {
      const n = 2 ** z;
      const u = (lon + 180) / 360 * n;
      const v = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * n / 2;
      const xs = z === 15 ? [Math.round(u) - 1, Math.round(u)] : [Math.floor(u)];
      const ys = z === 15 ? [Math.round(v) - 1, Math.round(v)] : [Math.floor(v)];
      for (const x of xs) {
        for (const y of ys) {
          if (y >= 0 && y < n) reads.push(readPlaces(reader, z, (x + n) % n, y, kinds, signal));
        }
      }
    }
  }
  const [archiveDate, results] = await Promise.all([reader.date, Promise.allSettled(reads)]);
  if (reads.length && results.every((result) => result.status === 'rejected')) throw Error('No tiles');
  const rows = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
  return nearestPlaces(lat, lon, radius, rows, 'protomaps', archiveDate);
}

export async function archivedPlaces(
  lat: number,
  lon: number,
  radius: number,
  tags: string[],
  signal = AbortSignal.timeout(5400),
) {
  const sources = await archiveSources();
  for (const url of readers.keys()) if (!sources.includes(url)) readers.delete(url);
  for (const source of sources) {
    signal.throwIfAborted();
    const reader = readers.get(source) ?? openArchive(source, signal);
    readers.set(source, reader);
    try {
      return await extract(reader, signal, lat, lon, radius, tags);
    } catch {
      // A corrupt header, retired build or changed ETag must not poison
      // subsequent requests. Retry the prior release within the same budget.
      if (readers.get(source) === reader) readers.delete(source);
      console.warn('Place archive failed', source.split('/').pop());
    }
  }
  throw Error('No compatible place archive available');
}

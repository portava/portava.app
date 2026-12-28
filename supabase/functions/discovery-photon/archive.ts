import { PMTiles, SharedPromiseCache } from 'npm:pmtiles@4.5.0';
import { VectorTile } from 'npm:@mapbox/vector-tile@3.0.0';
import { PbfReader } from 'npm:pbf@5.2.1';
import type { Catalog, Tile } from './catalog.ts';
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
    if (
      typeof kind !== 'string' || !/^[a-z_]{1,32}$/.test(kind) || f.type !== 1 || !f.id ||
      !Number.isSafeInteger(f.id) ||
      typeof name !== 'string' || !name.trim() || name.length > 256
    ) continue;
    // Protomaps v4 puts the OSM element type above the low 44 ID bits.
    const type = ['', 'N', 'W', 'R'][Math.floor(f.id / 2 ** 44)];
    const id = f.id % 2 ** 44;
    if (!type || id <= 0) continue;
    const geometry = f.toGeoJSON(x, y, z).geometry;
    if (geometry.type !== 'Point') continue;
    const [lon, lat] = geometry.coordinates;
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) rows.push([type, id, lon, lat, kind, name]);
  }
  return rows;
}

function neighbourhood(lat: number, lon: number) {
  const area = new Map<string, [number, number, number]>();
  if (Math.abs(lat) >= 85.051129) return area;
  // Four detailed neighbourhood tiles plus one wider tile for landmarks.
  for (const z of [15, 14]) {
    const n = 2 ** z;
    const u = (lon + 180) / 360 * n;
    const v = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * n / 2;
    const xs = z === 15 ? [Math.round(u) - 1, Math.round(u)] : [Math.floor(u)];
    const ys = z === 15 ? [Math.round(v) - 1, Math.round(v)] : [Math.floor(v)];
    for (const x of xs) {
      for (const y of ys) {
        if (y < 0 || y >= n) continue;
        const coords: [number, number, number] = [z, (x + n) % n, y];
        area.set(coords.join('/'), coords);
      }
    }
  }
  return area;
}

export async function archivedPlaces(
  lat: number,
  lon: number,
  radius: number,
  tags: string[],
  signal = AbortSignal.timeout(5400),
  catalog?: Catalog,
) {
  const area = neighbourhood(lat, lon);
  if (!area.size) throw Error('Outside map coverage');
  const kinds = new Map(tags.map((tag) => [tag.split(':')[1]!, tag]));
  function matches(tiles: Tile[]) {
    const rows: Place[] = [];
    for (const tile of tiles) {
      for (const [type, id, x, y, kind, name] of tile.rows) {
        const tag = kinds.get(kind);
        if (tag) rows.push([type, id, x, y, tag, name]);
      }
    }
    return nearestPlaces(lat, lon, radius, rows, 'protomaps', tiles[0]!.data_date);
  }

  const [sources, saved] = await Promise.all([
    archiveSources(),
    catalog?.load([...area.keys()], signal).catch(() => {
      console.warn('OSM catalog read unavailable');
      return [];
    }) ?? [],
  ]);
  // Retain the newest usable single-release answer during a failed refresh.
  // Never present yesterday's POIs as today's, even on a partial tile read.
  saved.sort((a, b) => b.build.localeCompare(a.build));
  const previous = () => {
    for (const build of new Set(saved.map((tile) => tile.build))) {
      const subset = saved.filter((tile) => tile.build === build);
      const result = matches(subset.filter((tile) => tile.data_date === subset[0]!.data_date));
      if (result.features.length) return result;
    }
  };
  for (const url of readers.keys()) if (!sources.includes(url)) readers.delete(url);
  for (const source of sources) {
    const build = source.match(/\/(\d{8})\.pmtiles$/)?.[1] ?? '';
    if (saved.length && (!build || build < saved[0]!.build)) {
      const last = previous();
      if (last) return last;
    }
    const current = saved.filter((tile) => tile.build === build);
    if (current.length === area.size && current.every((tile) => tile.data_date === current[0]!.data_date)) {
      console.info('OSM catalog hit', current.length);
      return matches(current);
    }
    if (signal.aborted) break;
    const reader = readers.get(source) ?? openArchive(source, signal);
    readers.set(source, reader);
    try {
      const data_date = await reader.date;
      const ready = current.filter((tile) => tile.data_date === data_date);
      const missing = [...area].filter(([key]) => !ready.some((tile) => tile.tile_key === key));
      const reads = await Promise.allSettled(missing.map(async ([tile_key, coords]) => ({
        tile_key,
        build,
        data_date,
        rows: await readPlaces(reader, ...coords, signal),
      })));
      const fresh = reads.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
      if (!fresh.length && !ready.length) throw Error('No tiles');
      if (build && catalog && fresh.length) {
        await catalog.save(fresh).catch(() => console.warn('OSM catalog write unavailable'));
      }
      const result = matches([...ready, ...fresh]);
      if (!result.features.length && fresh.length < missing.length) return previous() ?? result;
      return result;
    } catch {
      if (readers.get(source) === reader) readers.delete(source);
      console.warn('Place archive failed', source.split('/').pop());
    }
  }
  const stale = previous();
  if (stale) return stale;
  throw Error('No compatible place archive available');
}

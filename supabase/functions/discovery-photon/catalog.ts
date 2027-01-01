import { Buffer } from 'node:buffer';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Place } from './lookup.ts';

// One complete neighbourhood tile, independent of the search that warmed it.
// The fifth tuple field stores a Protomaps kind until the caller selects tags.
export type Tile = { tile_key: string; build: string; data_date: string; rows: Place[] };
export type Catalog = {
  load(keys: string[], signal: AbortSignal): Promise<Tile[]>;
  save(tiles: Tile[]): Promise<void>;
};

// Retain every Discovery kind across searches. Other map labels (for
// example, offices) would crowd out dense neighbourhoods under the size cap.
export const catalogKinds = new Set([
  'attraction', 'museum', 'viewpoint', 'gallery', 'park', 'beach', 'monument', 'castle',
  'restaurant', 'cafe', 'fast_food', 'food_court', 'ice_cream', 'bakery', 'bar', 'pub', 'nightclub',
  'casino', 'biergarten', 'sports_centre', 'fitness_centre', 'swimming_pool', 'theme_park', 'zoo',
  'aquarium', 'marketplace', 'community_centre', 'events_venue', 'theatre', 'cinema', 'arts_centre',
  'beach_resort', 'bus_station', 'ferry_terminal', 'taxi', 'car_rental', 'bicycle_rental', 'station',
  'halt', 'tram_stop', 'terminal',
]);

const maxRaw = 524288;
function valid(row: unknown): row is Place {
  return Array.isArray(row) && row.length === 6 &&
    ['N', 'W', 'R'].includes(row[0]) && Number.isSafeInteger(row[1]) && row[1] > 0 &&
    Number.isFinite(row[2]) && Math.abs(row[2]) <= 180 &&
    Number.isFinite(row[3]) && Math.abs(row[3]) <= 90 &&
    typeof row[4] === 'string' && /^[a-z_]{1,32}$/.test(row[4]) &&
    typeof row[5] === 'string' && row[5].length <= 256 && !!row[5].trim();
}

function unpack(item: Record<string, unknown>, keys: string[]): Tile[] {
  const { tile_key, build, data_date, payload } = item;
  if (
    typeof tile_key !== 'string' || !keys.includes(tile_key) ||
    typeof build !== 'string' || !/^\d{8}$/.test(build) ||
    typeof data_date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(data_date) ||
    !(Date.parse(data_date) <= Date.now()) ||
    typeof payload !== 'string' || payload.length > 65536
  ) return [];
  try {
    const rows = JSON.parse(
      gunzipSync(Buffer.from(payload, 'base64'), { maxOutputLength: maxRaw }).toString(),
    );
    if (Array.isArray(rows) && rows.every(valid)) return [{ tile_key, build, data_date, rows }];
  } catch { /* A damaged tile is a cache miss. */ }
  return [];
}

export function serverCatalog(origin?: string, key?: string): Catalog | undefined {
  if (!origin || !/^https:\/\/[a-z0-9]{20}\.supabase\.co\/?$/.test(origin) || !key) return;
  const base = new URL('/rest/v1/', origin);
  const headers = new Headers({ apikey: key });
  if (!key.startsWith('sb_secret_')) headers.set('Authorization', 'Bearer ' + key);
  return {
    async load(keys, signal) {
      const url = new URL('discovery_osm_catalog', base);
      url.searchParams.set('select', 'tile_key,build,data_date,payload');
      url.searchParams.set('tile_key', 'in.(' + keys.join(',') + ')');
      url.searchParams.set('refreshed_at', 'gte.' + new Date(Date.now() - 14 * 86400000).toISOString());
      const res = await fetch(url, {
        redirect: 'error',
        headers,
        signal: AbortSignal.any([signal, AbortSignal.timeout(800)]),
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw Error('Catalog read failed');
      }
      const results = await res.json();
      if (!Array.isArray(results) || results.length > keys.length) return [];
      return results.flatMap((item) => unpack(item, keys));
    },
    async save(tiles) {
      const batch = tiles.flatMap(({ rows, ...meta }) => {
        const bytes = Buffer.from(JSON.stringify(rows.filter((row) => catalogKinds.has(row[4]))));
        if (bytes.length > maxRaw) return [];
        const payload = gzipSync(bytes, { level: 3 }).toString('base64');
        return payload.length <= 65536 ? [{ ...meta, payload }] : [];
      });
      if (!batch.length) return;
      const post = new Headers(headers);
      post.set('Content-Type', 'application/json');
      const res = await fetch(new URL('rpc/store_discovery_osm_tiles', base), {
        method: 'POST',
        headers: post,
        redirect: 'error',
        signal: AbortSignal.timeout(1000),
        body: JSON.stringify({ batch }),
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw Error('Catalog write failed');
      }
      const n = await res.json();
      if (Number.isInteger(n)) console.info('OSM catalog stored', n);
    },
  };
}

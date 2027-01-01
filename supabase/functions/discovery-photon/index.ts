import { archivedPlaces } from './archive.ts';
import { serverCatalog } from './catalog.ts';
import { handlePhoton } from './handler.ts';

const keys = [
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  ...Object.values(
    JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}') as Record<string, string>,
  ),
].filter((key): key is string => typeof key === 'string' && key.length > 0);

const store = serverCatalog(Deno.env.get('SUPABASE_URL'), keys[0]);

// Let the database finish warming the area without delaying the response.
declare const EdgeRuntime: { waitUntil(task: Promise<unknown>): void };
const catalog: typeof store = store && {
  load: store.load,
  async save(tiles) {
    const write = store.save(tiles);
    if (typeof EdgeRuntime === 'undefined') return await write;
    EdgeRuntime.waitUntil(write.catch(() => console.warn('OSM catalog write unavailable')));
  },
};

Deno.serve((req: Request) =>
  handlePhoton(req, keys, Deno.env.get('HEIGIT_API_KEY'), (...args) => archivedPlaces(...args, catalog))
);

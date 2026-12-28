import assert from 'node:assert/strict';
import { archivedPlaces } from './archive.ts';
import { type Catalog, serverCatalog, type Tile } from './catalog.ts';

const origin = 'https://abcdefghijklmnopqrst.supabase.co';
const sample: Tile = {
  tile_key: '15/121/20',
  build: '20230203',
  data_date: '2023-02-02',
  rows: [['W', 42, 8.71, 49.41, 'museum', 'Museum'], ['N', 67, 8.71, 49.41, 'cafe', 'Café']],
};

Deno.test('only the server database receives credentials and bounded public data', async () => {
  assert.equal(serverCatalog('https://example.org', 'test'), undefined);
  assert.equal(serverCatalog(origin), undefined);
  const catalog = serverCatalog(origin, 'test')!;
  const original = globalThis.fetch;
  let batch: Record<string, unknown>[] = [];
  const requests: Request[] = [];
  globalThis.fetch = async (url, init) => {
    const req = new Request(url, init);
    requests.push(req);
    if (req.method === 'POST') {
      batch = (await req.json()).batch;
      return Response.json(batch.length);
    }
    return Response.json(batch);
  };
  try {
    const read = () => catalog.load([sample.tile_key], AbortSignal.timeout(1000));
    await catalog.save([sample]);
    assert.deepEqual(Object.keys(batch[0]).sort(), ['build', 'data_date', 'payload', 'tile_key']);
    assert.deepEqual(await read(), [sample]);
    batch[0].payload = 'corrupt';
    assert.deepEqual(await read(), []);
    await catalog.save([{ ...sample, rows: Array(30000).fill(sample.rows[0]) }]);
    assert.equal(requests.length, 3);
    assert.equal(requests[0].url, origin + '/rest/v1/rpc/store_discovery_osm_tiles');
    const readURL = new URL(requests[1].url);
    assert.equal(readURL.pathname, '/rest/v1/discovery_osm_catalog');
    assert.equal(readURL.searchParams.get('tile_key'), 'in.(' + sample.tile_key + ')');
    for (const request of requests) {
      assert.equal(new URL(request.url).origin, origin);
      assert.equal(request.headers.get('authorization'), 'Bearer test');
      assert.equal(request.redirect, 'error');
    }
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test('a saved neighbourhood handles multiple categories, and survives a broken newer build', async () => {
  const original = globalThis.fetch, clock = Date.now;
  let now = Date.parse('2023-02-03T06:00:00Z'), reads = 0;
  Date.now = () => now;
  const catalog: Catalog = {
    load(keys) {
      assert.equal(new Set(keys).size, 5);
      return Promise.resolve(keys.map((tile_key) => ({ ...sample, tile_key })));
    },
    save() {
      throw Error('No writes expected');
    },
  };
  globalThis.fetch = (url) => {
    if (String(url).endsWith('builds.json')) {
      const day = new Date(now).toISOString().slice(0, 10).replaceAll('-', '');
      return Promise.resolve(Response.json([{ key: day + '.pmtiles', version: '4.15.2' }]));
    }
    reads++;
    return Promise.resolve(new Response(null, { status: 503 }));
  };
  try {
    const query = (tag: string, radius: number) =>
      archivedPlaces(49.41, 8.71, radius, [tag], undefined, catalog);
    assert.deepEqual((await query('tourism:museum', 1)).features.map((f) => f.properties.name), ['Museum']);
    assert.deepEqual((await query('amenity:cafe', 2)).features.map((f) => f.properties.name), ['Café']);
    assert.deepEqual((await query('leisure:park', 3)).features, []);
    assert.equal(reads, 0);
    now += 86400000;
    const saved = await query('tourism:museum', 3);
    assert.equal(reads, 1);
    assert.equal(saved.dataDate, sample.data_date);
    assert.equal(saved.features.length, 1);
  } finally {
    globalThis.fetch = original;
    Date.now = clock;
  }
});

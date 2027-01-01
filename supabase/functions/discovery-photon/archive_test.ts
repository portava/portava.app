import assert from 'node:assert/strict';
import { archivedPlaces } from './archive.ts';
import { newestKeys, osmDate } from './daily.ts';

const version = '4.15.2';
const build = (day: string) => ({ key: day + '.pmtiles', version });
const metadata = (day: string) => ({
  version,
  vector_layers: [{ id: 'pois' }],
  'planetiler:osm:osmosisreplicationtime': day + 'T04:00:00Z',
});

Deno.test('only the two newest distinct, valid, compatible UTC builds are eligible', () => {
  const now = Date.parse('2024-03-02T00:05:00Z');
  assert.deepEqual(
    newestKeys([
      build('20240228'),
      build('20240303'),
      build('20240229'),
      build('20240301'),
      build('20240301'),
      build('20240230'),
      build('../20240302'),
      build('https://example.org/20240302'),
      { key: '20240302.pmtiles', version: '5.0.0' },
      null,
      {},
      0,
    ], now),
    ['20240301.pmtiles', '20240229.pmtiles'],
  );
  assert.deepEqual(newestKeys({}, now), []);
});

Deno.test('attribution requires compatible POIs and a real OSM timestamp', () => {
  assert.equal(osmDate(metadata('2024-02-29')), '2024-02-29');
  for (
    const input of [null, {}, metadata('2024-02-30'), metadata('2999-12-01'), {
      ...metadata('2024-02-29'),
      version: '5.1.0',
    }, { ...metadata('2024-02-29'), vector_layers: [] }]
  ) {
    assert.throws(() => osmDate(input));
  }
});

// An empty synthetic PMTiles v3 root exercises the real range and metadata
// reader without network access, downloaded tiles, secrets or a live service.
function archive(day: string) {
  const data = new TextEncoder().encode(JSON.stringify(metadata(day)));
  const bytes = new Uint8Array(16384 + data.length);
  bytes.set(new TextEncoder().encode('PMTiles'));
  bytes[7] = 3;
  const view = new DataView(bytes.buffer);
  [127, 1, 16384, data.length].forEach((n, i) => view.setBigUint64(8 + i * 8, BigInt(n), true));
  bytes.set([1, 1, 1, 0, 15], 97);
  bytes.set(data, 16384);
  return bytes;
}

Deno.test('warm workers roll forward, isolate revisions and survive a broken release and listing', async () => {
  const original = globalThis.fetch;
  const clock = Date.now;
  let now = Date.parse('2024-03-03T08:30:00Z');
  let listed = [build('20240301')];
  let offline = false, mismatched = false, dailyDown = false;
  let checks = 0;
  const headers: string[] = [];
  const query = async () => (await archivedPlaces(49.41, 8.71, 3, ['tourism:museum'])).dataDate;
  Date.now = () => now;
  globalThis.fetch = (url, init) => {
    const u = new URL(String(url));
    assert.equal(init?.redirect, 'error');
    assert.equal(u.search, '');
    const request = new Headers(init?.headers);
    assert.equal(request.has('authorization'), false);
    if (u.host === 'build-metadata.protomaps.dev') {
      checks++;
      return Promise.resolve(offline ? new Response(null, { status: 503 }) : Response.json(listed));
    }
    const isMirror = u.host === 'data.source.coop';
    if (!isMirror && dailyDown) return Promise.resolve(new Response(null, { status: 404 }));
    const day = isMirror ? '2023-12-31' : u.pathname.includes('20240301') ? '2024-02-29' : '2024-03-02';
    const data = archive(day);
    const range = request.get('range')!.match(/^bytes=(\d+)-(\d+)$/)!;
    const start = Number(range[1]), end = Number(range[2]);
    if (!start) headers.push(u.pathname);
    const etag = mismatched && start && !isMirror ? 'changed' : day;
    return Promise.resolve(
      new Response(data.slice(start, end + 1), {
        status: 206,
        headers: {
          'content-range': 'bytes ' + start + '-' + end + '/' + data.length,
          'content-length': String(end - start + 1),
          etag,
        },
      }),
    );
  };
  try {
    assert.deepEqual(await Promise.all([query(), query()]), ['2024-02-29', '2024-02-29']);
    assert.equal(checks, 1);
    assert.deepEqual(headers, ['/20240301.pmtiles']);
    listed.push(build('20240302'));
    now += 599_000;
    assert.equal(await query(), '2024-02-29');
    now += 1001;
    mismatched = true;
    assert.equal(await query(), '2024-02-29');
    assert.equal(checks, 2);
    mismatched = false;
    assert.equal(await query(), '2024-03-02');
    assert.equal(headers.filter((path) => path === '/20240302.pmtiles').length, 2);
    now += 601_000;
    offline = true;
    assert.equal(await query(), '2024-03-02');
    offline = false;
    now += 61_000;
    listed = [build('20240301')];
    assert.equal(await query(), '2024-03-02');
    // Two new releases replace both cached readers, then disappear.
    now += 2 * 86_400_000;
    listed = [build('20240304'), build('20240305')];
    dailyDown = true;
    assert.equal(await query(), '2023-12-31');
    assert.equal(headers.at(-1), '/protomaps/openstreetmap/v4.pmtiles');
  } finally {
    Date.now = clock;
    globalThis.fetch = original;
  }
});

import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { readGeocodeFromDb, readPlacesFromDb } from '../lib/discoveryPersistentCache.js';
import { _setTestServiceClient } from '../lib/supabase.js';

const venue = { id: 'node/123', name: 'Café', category: 'food', tags: ['cafe'], lat: 0, lng: 0 };
const future = '2099-01-01T00:00:00Z';
const page = { places: [venue], cached_at: '2020-01-01T00:00:00Z', expires_at: future, geocode_lat: 0, geocode_lng: 0, geocode_display: 'Town' };
const point = { lat: 0, lng: 0, display_name: 'Town', expires_at: future };

function transport(fetch: typeof globalThis.fetch) {
  _setTestServiceClient(createClient('http://127.0.0.1:9', 'test-cache-only', {
    global: { fetch }, auth: { persistSession: false, autoRefreshToken: false },
  }));
}
function respond(row: unknown) { transport(async () => Response.json([row])); }
afterEach(() => _setTestServiceClient(null));

it('falls back for an invalid cached page, including a malformed row after a valid one', async () => {
  for (const places of [{ results: [venue] }, [venue, null], [{ ...venue, lat: 'unknown' }], [{ ...venue, tags: {} }]]) {
    respond({ ...page, places });
    assert.equal(await readPlacesFromDb('town:food:1'), null);
  }
  respond({ ...page, places: [] });
  assert.deepEqual((await readPlacesFromDb('town:food:1'))?.entry.places, []);
  respond({ ...page, expires_at: '2020-01-02T00:00:00Z' });
  const stale = await readPlacesFromDb('town:food:1');
  assert.equal(stale?.isStale, true);
  assert.deepEqual(stale?.entry.places, [venue]);
});

it('checks the cached geocode coordinates and expiry before using it', async () => {
  for (const row of [{ ...point, lat: 91 }, { ...point, lng: -181 }, { ...point, display_name: '' }, { ...point, expires_at: 'unknown' }]) {
    respond(row);
    assert.equal(await readGeocodeFromDb('town'), null);
  }
  respond(point);
  assert.deepEqual(await readGeocodeFromDb('town'), { lat: 0, lng: 0, display: 'Town' });
});

it('cancels both optional cache reads at their deadline', async t => {
  const controller = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout', () => controller.signal);
  let started = 0;
  transport(async (_url, init) => {
    assert.equal(init?.signal, controller.signal);
    started++;
    if (started === 2) queueMicrotask(() => controller.abort());
    return new Promise<Response>((_resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
    });
  });
  const answers = await Promise.all([readPlacesFromDb('town:food:1'), readGeocodeFromDb('town')]);
  assert.deepEqual(answers, [null, null]);
  assert.equal(started, 2);
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[1000], [1000]]);
});

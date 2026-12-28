import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handlePhoton } from '../../../../supabase/functions/discovery-photon/handler.ts';
import { photonPlaces } from '../lib/discoveryPhoton.js';

const secret = 'test-only-signing-key';
const origin = 'https://abcdefghijklmnopqrst.supabase.co';
const endpoint = origin + '/functions/v1/discovery-photon';
const valid = 'lat=41.15&lon=-8.61&radius=2.8&limit=50&osm_tag=tourism%3Amuseum';
const signed = (body: string, time = Date.now(), sent = body) => new Request(endpoint, {
  method: 'POST', body: sent, headers: {
    'x-rumazi-time': String(time),
    'x-rumazi-signature': createHmac('sha256', secret)
      .update('rumazi/discovery-photon/v1\n' + time + '\n' + body).digest('hex'),
  },
});

test('edge refuses unauthenticated, expired, altered and unbounded requests before lookup', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const run = async (req: Request, keys = [secret]) => (await handlePhoton(req, keys)).status;
  assert.equal(await run(new Request(endpoint)), 405);
  assert.equal(await run(new Request(endpoint, {method:'POST', body:valid})), 401);
  assert.equal(await run(signed(valid), []), 401);
  assert.equal(await run(signed(valid), ['unrelated']), 401);
  assert.equal(await run(signed(valid, Date.now() - 90_000)), 401);
  assert.equal(await run(signed(valid, Date.now(), valid + '&other=field')), 401);
  assert.equal(await run(signed('x'.repeat(769))), 413);
  for (const body of [valid + '&url=https://example.com', valid.replace('41.15','41.1531'),
    valid.replace('2.8','51'), valid.replace('50','100'), valid.replace('-8.61','181.00'),
    valid.replace('museum','museum%0A'), valid + '&lat=41.15']) {
    assert.equal(await run(signed(body)), 400);
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test('signed Render lookup rounds the centre and sends no credentials to Photon', async t => {
  const old = {...process.env};
  Object.assign(process.env, {RENDER:'true', SUPABASE_URL:origin, SUPABASE_SERVICE_ROLE_KEY:secret});
  t.after(() => {
    for (const k of ['RENDER','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY']) {
      if (old[k] == null) delete process.env[k]; else process.env[k] = old[k];
    }
  });
  const seen: Request[] = [];
  let limited = false;
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
    const req = new Request(input, init);
    seen.push(req.clone());
    if (req.url === endpoint) return handlePhoton(req, [secret]);
    if (limited) return new Response(null, {status:429, headers:{'retry-after':'180'}});
    return Response.json({features:[{
      geometry:{type:'Point',coordinates:[-8.61,41.15]},
      properties:{osm_id:32,osm_type:'N',name:'Museum',osm_key:'tourism',osm_value:'museum'},
    }]});
  });
  const places = await photonPlaces(41.15083, -8.61132, 2000, 'places');
  assert.equal(places[0]?.id, 32);
  assert.equal(seen.length, 2);
  const [edge, upstream] = seen as [Request, Request];
  assert.equal(edge.url, endpoint);
  assert.equal(edge.method, 'POST');
  assert.equal(edge.redirect, 'error');
  assert.ok(!JSON.stringify([...edge.headers]).includes(secret));
  const query = new URLSearchParams(await edge.text());
  assert.equal(query.get('lat'), '41.15');
  assert.equal(query.get('lon'), '-8.61');
  assert.equal(upstream.url, 'https://photon.komoot.io/reverse?' + query);
  assert.equal(upstream.redirect, 'error');
  assert.deepEqual([...upstream.headers.keys()], ['user-agent']);
  limited = true;
  assert.deepEqual(await photonPlaces(41.15, -8.61, 3000, 'food'), []);
  assert.deepEqual(await photonPlaces(41.15, -8.61, 3500, 'food'), []);
  assert.equal(seen.length, 4);
});

test('public demo budget and retry window reset over time', async t => {
  const old = {...process.env};
  Object.assign(process.env, {RENDER:'true', SUPABASE_URL:origin, SUPABASE_SERVICE_ROLE_KEY:secret});
  t.after(() => {
    for (const k of ['RENDER','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY']) {
      if (old[k] == null) delete process.env[k]; else process.env[k] = old[k];
    }
  });
  let clock = Date.now() + 3_700_000;
  t.mock.method(Date, 'now', () => clock);
  const requests = t.mock.method(globalThis, 'fetch', async () => Response.json({ features: [] }));
  for (let n=0;n<13;n++) await photonPlaces(41.15,-8.61,2000+n,'places');
  assert.equal(requests.mock.callCount(),12);
  clock += 3_600_001;
  await photonPlaces(41.15,-8.61,2000,'places');
  assert.equal(requests.mock.callCount(),13);
});

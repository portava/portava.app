import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handlePhoton } from '../../../../supabase/functions/discovery-photon/handler.ts';
import { photonPlaces, photonAttribution } from '../lib/discoveryPhoton.js';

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

test('signed Render requests query the Photon extract without contacting the public demo', async t => {
  const old = {...process.env};
  Object.assign(process.env, {RENDER:'true', SUPABASE_URL:origin, SUPABASE_SERVICE_ROLE_KEY:secret});
  t.after(() => {
    for (const k of ['RENDER','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY']) {
      if (old[k] == null) delete process.env[k]; else process.env[k] = old[k];
    }
  });
  const seen: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
    const req = new Request(input, init);
    seen.push(req.clone());
    if (req.url !== endpoint) throw Error('Unexpected destination');
    return handlePhoton(req, [secret]);
  });
  const rows = await photonPlaces(41.15083, -8.61132, 2000, 'places');
  assert.ok(rows.length > 10);
  assert.ok(rows.every(x => x.tags?.name && x.photonDate && x.id > 0));
  assert.match(photonAttribution(rows[0]!), /via Photon · \d{4}-\d{2}-\d{2}$/);
  assert.equal(new Set(rows.map(r=>r.type+'/'+r.id)).size,rows.length);
  const req = seen[0]!;
  assert.equal(req.method, 'POST');
  assert.equal(req.redirect, 'error');
  assert.ok(!JSON.stringify([...req.headers]).includes(secret));
  const query = new URLSearchParams(await req.text());
  assert.equal(query.get('lat'), '41.15');
  assert.equal(query.get('lon'), '-8.61');
  assert.equal(query.get('limit'), '50');
  const food = await photonPlaces(38.72,-9.14,2000,'food');
  assert.ok(food.length && food.every(r=>r.tags?.amenity || r.tags?.shop));
  assert.deepEqual(await photonPlaces(0,0,2000,'places'),[]);
  assert.equal(seen.length,3);
});

test('outside the extract only an explicitly configured Photon service is queried', async t => {
  const query = valid.replace('41.15','52.52').replace('-8.61','13.40');
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({features:[]}));
  const r = await handlePhoton(signed(query),[secret]);
  assert.equal((await r.json()).features.length,0);
  assert.equal(upstream.mock.callCount(),0);
  const managed = await handlePhoton(signed(query),[secret],'provider-only');
  assert.equal(managed.headers.get('x-rumazi-provider'),'heigit');
  const [url,init] = upstream.mock.calls[0]!.arguments as unknown as [URL,RequestInit];
  assert.equal(String(url),'https://api.heigit.org/photon/v1/reverse?'+query);
  assert.equal(init.redirect,'error');
  assert.deepEqual([...new Headers(init.headers).keys()],['authorization','user-agent']);
  assert.equal(new Headers(init.headers).get('authorization'),'provider-only');
  assert.ok(!JSON.stringify(init).includes(secret));
});

test('a provider throttle prevents immediate retries', async t => {
  const old = {...process.env};
  Object.assign(process.env, {RENDER:'true', SUPABASE_URL:origin, SUPABASE_SERVICE_ROLE_KEY:secret});
  t.after(() => {
    for (const k of ['RENDER','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY']) {
      if (old[k] == null) delete process.env[k]; else process.env[k] = old[k];
    }
  });
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  const upstream=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:429,headers:{'retry-after':'180'}}));
  await photonPlaces(1,2,2000,'places');
  clock+=90_000;
  await photonPlaces(1,2,2000,'places');
  assert.equal(upstream.mock.callCount(),1);
  clock+=91_000;
  await photonPlaces(1,2,2000,'places');
  assert.equal(upstream.mock.callCount(),2);
});

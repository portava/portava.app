import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { catalogKinds } from '../../../../supabase/functions/discovery-photon/catalog.ts';
import { handlePhoton } from '../../../../supabase/functions/discovery-photon/handler.ts';
import { photonPlaces, photonAttribution } from '../lib/discoveryPhoton.js';

async function responseFeatures(response: Response) {
  const data = await response.json() as { features?: unknown };
  assert.ok(Array.isArray(data?.features));
  return data.features;
}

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
    valid.replace('museum','museum%0A'), valid + '&lat=41.15', valid + '&skip_hosted=0', valid + '&skip_hosted=1&skip_hosted=1']) {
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

test('every supported Discovery kind fits the shared catalog vocabulary',async t=>{
  const env={...process.env};
  Object.assign(process.env,{RENDER:'true',SUPABASE_URL:origin,SUPABASE_SERVICE_ROLE_KEY:secret});
  t.after(()=>{for (const key of ['RENDER','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY']) {
    if (env[key] == null) delete process.env[key]; else process.env[key] = env[key];
  }});
  const kinds=new Set<string>();
  t.mock.method(globalThis,'fetch',async (_url:string,init:RequestInit)=>{
    for(const tag of new URLSearchParams(String(init.body)).getAll('osm_tag')) kinds.add(tag.split(':')[1]!);
    return Response.json({features:[]});
  });
  for(const category of ['for_you','places','food','nightlife','activities','events','beaches','transport']) {
    await photonPlaces(49.41,8.71,2000,category);
  }
  assert.deepEqual(kinds,catalogKinds);
});

test('outside the extract only an explicitly configured Photon service is queried', async t => {
  const query = valid.replace('41.15','52.52').replace('-8.61','13.40');
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({features:[]}));
  const r = await handlePhoton(signed(query),[secret]);
  assert.equal((await responseFeatures(r)).length,0);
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

const overseas = valid.replace('41.15','52.52').replace('-8.61','13.40');
const museum = {type:'Feature', geometry:{type:'Point',coordinates:[13.4,52.52]},
  properties:{name:'Museum',osm_type:'W',osm_id:42,osm_key:'tourism',osm_value:'museum'}};
const archive = async () => ({type:'FeatureCollection',dataDate:'2026-03-31',
  source:'protomaps' as const,features:[museum]});

const missing = async () => ({...await archive(),features:[]});

test('worldwide daily matches win, and only empty unpaused lookups may spend a credit',async t=>{
  const hosted = t.mock.method(globalThis,'fetch',async()=>Response.json({features:[museum]}));
  const daily = t.mock.fn(archive);
  for (const query of [overseas,overseas+'&skip_hosted=1']) {
    const response=await handlePhoton(signed(query),[secret],'configured',daily);
    assert.equal(response.headers.get('x-rumazi-provider'),'protomaps');
    assert.deepEqual(await responseFeatures(response),[museum]);
  }
  assert.equal(daily.mock.callCount(),2);
  const empty=t.mock.fn(missing);
  const paused=await handlePhoton(signed(overseas+'&skip_hosted=1'),[secret],'configured',empty);
  assert.deepEqual(await responseFeatures(paused),[]);
  assert.equal(hosted.mock.callCount(),0);
  const gap=await handlePhoton(signed(overseas),[secret],'configured',empty);
  assert.equal(gap.headers.get('x-rumazi-provider'),'heigit');
  assert.equal(hosted.mock.callCount(),1);
  assert.equal(empty.mock.callCount(),2);
});

test('daily quota on a gap preserves subsequent daily lookups and resumes at reset',async t => {
  const old = {...process.env};
  Object.assign(process.env, {RENDER:'true', SUPABASE_URL:origin, SUPABASE_SERVICE_ROLE_KEY:secret});
  t.after(() => {
    for (const k of ['RENDER','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY']) {
      if (old[k] == null) delete process.env[k]; else process.env[k] = old[k];
    }
  });
  let clock = Date.now();
  t.mock.method(Date,'now',()=>clock);
  let hosted = 0;
  let covered = false;
  const backup = t.mock.fn(async () => covered ? archive() : missing());
  t.mock.method(globalThis,'fetch',async (url:URL|string,init:RequestInit):Promise<Response>=>{
    if (String(url) === endpoint) return handlePhoton(new Request(url,init),[secret],'credential',backup);
    assert.match(String(url),/^https:\/\/api\.heigit\.org\/photon\/v1\/reverse\?/);
    assert.ok(!String(url).includes('skip_hosted'));
    hosted++;
    if (hosted===1) return Response.json({error:'Quota exceeded'},{status:403,headers:{
      'x-ratelimit-remaining':'0','x-ratelimit-reset':String(Math.floor(clock/1000)+3600),
    }});
    return Response.json({features:[museum]});
  });
  const query = () => photonPlaces(52.52,13.40,2000,'places');
  assert.deepEqual(await query(),[]);
  covered = true;
  const first=await query();
  assert.equal(first.length,1);
  assert.equal(photonAttribution(first[0]!),'© OpenStreetMap contributors via Protomaps · 2026-03-31');
  clock+=3500_000;
  assert.deepEqual(await query(),first);
  const local = await photonPlaces(41.15,-8.61,2000,'places');
  assert.ok(local.length>0 && local.every(r=>r.photonDate));
  assert.equal(hosted,1);
  assert.equal(backup.mock.callCount(),4); // Three Berlin requests and one Porto freshness check.
  covered = false;
  clock+=101_000;
  assert.match(photonAttribution((await query())[0]!),/by HeiGIT$/);
  assert.equal(hosted,2);
});

test('last credit succeeds and sends reset, quota errors never expose provider responses',async t=>{
  const now=Date.UTC(2026,11,28,15);
  t.mock.method(Date,'now',()=>now);
  for (const [status,headers,error,delay] of [
    [200,{'x-ratelimit-remaining':'0','x-ratelimit-reset':String(now+7200000)},'',7200],
    [403,{},'Quota exceeded',900],
    [403,{},'Access denied',60],
    [429,{'retry-after':'180'},'',180],
    [429,{'retry-after':new Date(now+120000).toUTCString()},'',120],
    [429,{'retry-after':'n/a'},'',60],
    [403,{'x-ratelimit-remaining':'0','x-ratelimit-reset':String(now/1000+999999)},'',86400],
    [502,{},'Service unavailable',60],
  ] as const) {
    const stub=t.mock.method(globalThis,'fetch',async()=>Response.json(status===200?{features:[museum]}:{error},
      {status,headers:new Headers(headers)}));
    const reply=await handlePhoton(signed(overseas),[secret],'credential',missing);
    assert.equal(reply.status,200);
    assert.equal(reply.headers.get('x-rumazi-hosted-retry'),String(delay));
    assert.equal(reply.headers.get('x-rumazi-provider'),status===200?'heigit':null);
    assert.deepEqual(await responseFeatures(reply),status===200?[museum]:[]);
    stub.mock.restore();
  }
});

test('an unavailable archive neither invents matches nor disables the local index',async t=>{
  const upstream=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:429}));
  const failing=async()=>{throw Error('unavailable')};
  const reply=await handlePhoton(signed(overseas),[secret],'credential',failing);
  assert.equal(reply.headers.get('x-rumazi-hosted-retry'),'60');
  assert.deepEqual(await responseFeatures(reply),[]);
  const next=await handlePhoton(signed(valid+'&skip_hosted=1'),[secret],'credential',failing);
  assert.ok((await responseFeatures(next)).length);
  assert.equal(upstream.mock.callCount(),1);
});

test('a gateway throttle prevents immediate retries', async t => {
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

test('Portugal prefers a later OSM release, retaining the regional extract on errors or older data',async t=>{
  const hosted = t.mock.method(globalThis,'fetch',async()=>Response.json({features:[]}));
  const query = () => signed(valid);
  const base = await handlePhoton(query(),[secret],'configured');
  const before = await base.json() as {source:string;dataDate:string;features:unknown[]};
  assert.equal(before.source,'photon-index');
  assert.ok(before.features.length);
  const newer = async () => ({...await archive(),dataDate:'2030-01-01'});
  const refresh = await handlePhoton(query(),[secret],'configured',newer);
  assert.equal(refresh.headers.get('x-rumazi-provider'),'protomaps');
  assert.deepEqual(await refresh.json(),await newer());
  for (const fallback of [archive, async()=>({...await newer(),features:[]}),async()=>{throw Error('timeout')}]) {
    const retained = await handlePhoton(query(),[secret],'configured',fallback);
    assert.deepEqual(await retained.json(),before);
  }
  assert.equal(hosted.mock.callCount(),0);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import { regionalPlaces } from '../lib/discoveryCatalog.js';
import { photonAttribution, warmPlaceCatalog } from '../lib/discoveryPhoton.js';

test('city searches prefer a daily release, keep the signed lookup private and retain an offline copy',async t=>{
  const env = {...process.env};
  Object.assign(process.env,{RENDER:'true',SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-only'});
  t.after(()=>{for (const key of ['RENDER','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY']) {
    if (env[key] == null) delete process.env[key]; else process.env[key] = env[key];
  }});
  let date = '2030-01-01';
  const calls: URLSearchParams[] = [];
  t.mock.method(globalThis,'fetch',async (_url:string,init:RequestInit)=>{
    calls.push(new URLSearchParams(String(init.body)));
    return Response.json({source:'protomaps',dataDate:date,features:date?[{
      geometry:{type:'Point',coordinates:[2.32,48.86]},
      properties:{osm_type:'N',osm_id:42,name:'New museum',osm_key:'tourism',osm_value:'museum'},
    }]:[]});
  });
  const paris = () => regionalPlaces(48.86,2.32,2000,'places');
  const live=await paris();
  assert.equal(live[0]?.id,42);
  assert.match(photonAttribution(live[0]!),/Protomaps · 2030-01-01/);
  assert.equal(calls[0]?.get('skip_hosted'),'1');
  date='2020-01-01';
  const saved=await paris();
  assert.ok(saved.length>1 && saved.every(row=>row.archiveDate && row.id!==42));
  date='';
  assert.deepEqual(await paris(),saved);
  await regionalPlaces(49.41,8.71,2000,'places');
  assert.equal(calls.at(-1)?.has('skip_hosted'),false);
  // An uncovered category inside an existing city also allows gap filling.
  await regionalPlaces(48.86,2.32,100,'beaches');
  assert.equal(calls.at(-1)?.has('skip_hosted'),false);
  assert.deepEqual(await regionalPlaces(91,1,2000,'places'),[]);
  assert.equal(calls.length,5);
});

test('successful searches prepare a rounded area once without a hosted credit or user query',async t=>{
  const env = {...process.env};
  Object.assign(process.env,{RENDER:'true',SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-only'});
  t.after(()=>{for (const key of ['RENDER','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY']) {
    if (env[key] == null) delete process.env[key]; else process.env[key] = env[key];
  }});
  const seen:string[]=[];
  t.mock.method(globalThis,'fetch',async (_url:string,init:RequestInit)=>{
    seen.push(String(init.body));
    return Response.json({});
  });
  await Promise.all([warmPlaceCatalog(49.4111,8.7102),warmPlaceCatalog(49.412,8.711)]);
  await warmPlaceCatalog(49.41,8.71);
  await warmPlaceCatalog(94,12);
  assert.deepEqual(seen,['lat=49.41&lon=8.71&radius=1&limit=50&osm_tag=tourism%3Amuseum&skip_hosted=1']);
});

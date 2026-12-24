import {test} from 'node:test';
import assert from 'node:assert/strict';
import {photonPlaces} from '../lib/discoveryPhoton.js';

const feature={geometry:{type:'Point',coordinates:[2.35,48.86]},properties:{osm_type:'W',osm_id:42,name:'Museum',osm_key:'tourism',osm_value:'museum'}};
test('bounded place fallback preserves OSM identity, category and distance, and rounds the destination',async t=>{
 let sent='';
 t.mock.method(globalThis,'fetch',async (url:string)=>{
   sent=url;
   return Response.json({features:[null,feature,feature,
    {...feature,properties:{...feature.properties,osm_id:50,osm_value:'hotel'}},
    {...feature,properties:{...feature.properties,osm_id:51},geometry:{type:'Point',coordinates:[3,49]}},
    {...feature,properties:{...feature.properties,osm_id:52,name:' '}}]});
 });
 const result=await photonPlaces(48.85661,2.35221,2000,'places');
 assert.deepEqual(result,[{type:'way',id:42,lat:48.86,lon:2.35,tags:{name:'Museum',tourism:'museum'}}]);
 assert.equal(new URL(sent).searchParams.get('lat'),'48.86');
 assert.equal(new URL(sent).searchParams.get('lon'),'2.35');
 assert.deepEqual(await photonPlaces(48.86,2.35,2000,'food'),[]);
});
test('provider errors and malformed replies contribute no false matches',async t=>{
 for(const res of [new Response('',{status:503}),Response.json({features:42}),new Response('not json')]){
  const mock=t.mock.method(globalThis,'fetch',async()=>res);
  assert.deepEqual(await photonPlaces(1,2,1000,'places'),[]);
  mock.mock.restore();
 }
});

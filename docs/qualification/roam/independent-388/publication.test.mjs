import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publish, reviewedCard } from './publication.mjs';
import { Unsupported } from './admission.mjs';
const id = (...parts)=>parts.join('.');
const o = {id:'out',hosts:['host','other'],venue:'gate',city:'city',tag:'walk',capacity:3,
  start:10,end:60,request_until:8,decision_until:9,meet_until:12,waitlist:true,late_admission:true};
const params = {HOLD_CAP:6,RECONFIRM_CAP:10};
test('host publishes alone and the invited person accepts', async()=>{
  const calls = [];
  const send = async(actor,path,body)=>{
    calls.push({actor,path,body});
    return {status:200,body:body.action ? {id:body.id,state:body.action==='invite'?'pending':'accepted'} :
      {outingId:body.id,outcome:'published'}};
  };
  await publish(o,params,{send,id,handle:x=>x});
  assert.deepEqual(calls.map(c=>c.actor),['host','host','other']);
  assert.deepEqual(calls[0].body.cohosts,[]);
  assert.equal(calls[0].body.holdSeconds,360);
  assert.equal(calls[1].body.id,calls[2].body.id);
  assert.equal(calls[2].body.action,'accept');
});
test('never substitute a different public card, party or revision', async()=>{
  const cmd = {actor:'guest',party:2,checkpoint:1};
  const card = {id:'outing.out',venue:'venue.gate',party:2,checkpoint:1,card:'token'};
  const get = rows=>reviewedCard(cmd,o,{id,now:10,send:async()=>({status:200,body:{cards:rows}})});
  assert.equal(await get([card]),'token');
  for (const change of [{id:'another'},{party:1},{checkpoint:2},{venue:'other'}])
    await assert.rejects(get([{...card,...change}]),Unsupported);
  await assert.rejects(get([]),Unsupported);
});
test('selects one picker by tick and never substitutes a waitlist for a request', async()=>{
  const paths = [];
  const get = (now,op,rows)=>reviewedCard({actor:'guest',party:2,checkpoint:1,op},o,{
    id,now,send:async(_,path)=>{ paths.push(path); return {status:200,body:{cards:rows}}; },
  });
  const card = {id:'outing.out',venue:'venue.gate',party:2,checkpoint:1,card:'token',upcoming:true};
  assert.equal(await get(9,'request',[card]),'token');
  await assert.rejects(get(9,'join_waitlist',[card]),Unsupported);
  assert.equal(await get(9,'join_waitlist',[{...card,waitlist:true}]),'token');
  await assert.rejects(get(10,'request',[card]),Unsupported);
  assert.deepEqual(paths,[...Array(3).fill('/roam/upcoming-plans'),'/roam/live-plans']);
});

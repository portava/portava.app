// Independent synthetic smoke test. No expected files or frozen inputs.
import assert from 'node:assert/strict';
import { environment } from './environment.mjs';
import { ordinary } from './ordinary.mjs';
const env=await environment();
try {
  const o={id:'park',hosts:['guide','helper'],city:'Probe City',venue:'Lake',tag:'Walk',capacity:4,
    start:60,end:120,request_until:40,decision_until:50,meet_until:80,waitlist:true,late_admission:true};
  const actions=await ordinary(env,{occurrences:[o]},{HOLD_CAP:6,RECONFIRM_CAP:10});
  const request={actor:'pat',occ:o.id,op:'request',party:2,checkpoint:1,key:'pat-intent'};
  await env.advance(1);
  await (await actions.prepare(request))('before');
  assert.equal((await actions.observe()).occurrences.park.pending_seats,0);
  await (await actions.prepare(request))('after');
  assert.equal((await actions.observe()).occurrences.park.pending_seats,2);
  assert.equal((await actions.command(request)).outcome,'ok');
  assert.equal((await actions.command({...request,party:1})).reason,'key_conflict');
  assert.equal((await actions.command({actor:'helper',occ:o.id,op:'approve',target:'pat',key:'vote'})).outcome,'ok');
  assert.equal((await actions.observe()).occurrences.park.occupied,2);
  const replies=await actions.concurrent(['lee','sam'].map(actor=>({...request,actor,key:actor})));
  assert.deepEqual(replies.map(r=>r.outcome),['ok','ok']);
  assert.equal((await actions.observe()).occurrences.park.pending_seats,4);
  const approvals=await actions.concurrent(['lee','sam'].map(target=>({
    actor:'guide',occ:o.id,op:'approve',target,key:'approve-'+target,
  })));
  assert.deepEqual(approvals.map(r=>r.outcome).sort(),['ok','rejected']);
  assert.equal(approvals.find(r=>r.outcome==='rejected').reason,'no_whole_party_fit');
  assert.equal((await actions.observe()).occurrences.park.occupied,4);
  await env.advance(40);
  assert.equal((await actions.observe()).occurrences.park.admission,'closed');
  await assert.rejects(env.advance(39),/backwards/);
  await env.restart();
  assert.equal((await actions.command(request)).outcome,'ok');
  await env.advance(50);
  assert.equal((await actions.observe()).occurrences.park.pending_seats,0);
  assert.equal((await actions.observe()).occurrences.park.occupied,4);
  console.log('Synthetic ordinary HTTP checks passed');
} finally {await env.close();}

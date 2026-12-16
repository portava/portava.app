import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {it} from 'node:test';
import {shadowReplanReviewedTrip} from '../lib/masterRanking/tripsHandoff.js';

// Two independently reviewed visits in the gap after the museum. The original
// three visits and all outbound, intermediate and return legs remain required.
function example(surface='pulse',limit=100,second=40) {
  const {job,now}=JSON.parse(readFileSync(new URL('./fixtures/trailThreeStopDeparture.json',import.meta.url),'utf8'));
  job.binding.surface=surface;
  const payer=job.attendees[0],first=job.binding.stops[0];
  job.people[0].facts.budget_minor=limit;
  job.people[0].facts.reserve_minor=20;
  for(const p of job.people) p.facts.goals.food.target=5;
  const visits=['A','B'].map((id,i)=>{
    const start=first.start+first.duration+30*i;
    const amount=i===0?60:second;
    return {id,source_key:'source-'+id,source_revision:1,source_receipt:'visit-'+id,quote:'quote-'+id,
      place:first.place,starts:[start],duration:30,attendees:job.attendees,capacity:2,
      open_windows:[[start,start+30]],valid_until:now+120,
      coverage:Object.fromEntries(job.attendees.map((p:string)=>[p,{food:1}])),
      price:{USD:amount},costs:{[payer]:{USD:amount}}};
  });
  const snapshot={
    scope:{trip:job.trip,version:job.version,generation:job.generation,request:job.request,quote:job.quote,surface},
    observed:now-1,until:now+60,complete:true,visits,
    exposure:Object.fromEntries(job.people.map((p:{id:string})=>[p.id,{USD:p.id===payer?60:0}])),
    credits:[{id:'A',source_key:'source-A',source_revision:1,source_receipt:'visit-A',quote:'quote-A',
      start:visits[0]!.starts[0]!,payer,currency:'USD',amount:60,receipt:'paid-A',line:0}],
  };
  return {job,now,snapshot};
}
type Case=ReturnType<typeof example>;
async function search({job,now,snapshot}:Case,limit=512) {
  return shadowReplanReviewedTrip(job,now,{read:async()=>snapshot,refresh:async()=>job,clock:()=>now,nodeLimit:limit});
}
it('counts only selected receipts while preserving the existing Trail on both surfaces',async()=>{
  for(const surface of ['pulse','trip_planning']) {
    const sample=example(surface);
    const result=await search(sample);
    assert.ok('status' in result && result.status==='OPTIMAL',JSON.stringify(result));
    assert.deepEqual(result.optional,['A']);
    assert.equal(result.complete,true);
    assert.deepEqual(sample,example(surface));
  }
});

it('rechecks each finite choice at the reserve boundary including omitted and unrelated holds',async()=>{
  const records=[];
  for (const surface of ['pulse','trip_planning']) {
    for(const [limit,available,expected] of [
      [120,true,['A','B']],[119,true,['A']],[100,false,[]],[120,false,['B']],[79,true,null],
    ] as const) {
      const sample=example(surface,limit);
      if (!available) sample.snapshot.visits[0]!.capacity=1;
      const result=await search(sample);
      assert.ok('status' in result,JSON.stringify(result));
      assert.equal(result.status,expected?'OPTIMAL':'INFEASIBLE');
      assert.deepEqual(result.optional,expected??[]);
      records.push({...sample,result});
    }
  }
  if(process.env.TRIPS_OPTIONS_EXPORT) writeFileSync(process.env.TRIPS_OPTIONS_EXPORT,JSON.stringify(records));
});
it('keeps mixed currency limits and sponsor authority independent',async()=>{
  const sample=example();
  const sponsor=sample.job.people[2];
  const b=sample.snapshot.visits[1]!;
  Object.assign(b,{price:{JPY:40},costs:{[sponsor.id]:{JPY:40}}});
  sample.snapshot.exposure[sponsor.id].JPY=5;
  sponsor.facts.currency_limits={JPY:{budget_minor:55,reserve_minor:10}};
  assert.deepEqual((await search(sample) as {optional:string[]}).optional,['A','B']);
  sponsor.facts.currency_limits.JPY.budget_minor--;
  assert.deepEqual((await search(sample) as {optional:string[]}).optional,['A']);
  delete sponsor.facts.currency_limits;
  delete sample.snapshot.exposure[sponsor.id].JPY;
  assert.ok('error' in await search(sample));
});
it('refuses stale, duplicate, mismatched or incomplete funding evidence',async()=>{
  for (const mutate of [
    (s:Case)=>{s.snapshot.credits.push(s.snapshot.credits[0]!);},
    (s:Case)=>{s.snapshot.scope.generation++;},
    (s:Case)=>{s.snapshot.scope.trip='other';},
    (s:Case)=>{s.snapshot.credits[0]!.quote='new';},
    (s:Case)=>{s.snapshot.credits[0]!.payer=s.job.attendees[1];},
    (s:Case)=>{s.snapshot.credits[0]!.source_receipt='earlier';},
    (s:Case)=>{s.snapshot.credits[0]!.amount--;},
    (s:Case)=>{s.snapshot.credits[0]!.start++;},
    (s:Case)=>{s.snapshot.until=s.now;},
    (s:Case)=>{s.snapshot.visits[0]!.valid_until=s.now;},
    (s:Case)=>{s.snapshot.complete=false;},
    (s:Case)=>{s.snapshot.visits[0]!.starts.push(s.now+100);},
    (s:Case)=>{s.snapshot.exposure[s.job.attendees[0]].USD=59;},
  ]) {
    const sample=example();
    mutate(sample);
    assert.ok('error' in await search(sample),String(mutate));
  }
});
it('never reports an optimum when cut short or when the source changes during search',async()=>{
  const sample=example();
  const partial=await search(sample,1);
  assert.ok('status' in partial && partial.complete===false && partial.status==='FEASIBLE');
  const {job,now,snapshot}=sample;
  for (const changed of ['review','exposure','clock']) {
    let reads=0;
    const result=await shadowReplanReviewedTrip(job,now,{
      read:async()=>++reads===2 && changed==='exposure'?{...snapshot,complete:false}:snapshot,
      refresh:async()=>changed==='review'?{...job,generation:job.generation+1}:job,
      clock:()=>changed==='clock' && reads===2?now+1:now,
    });
    assert.deepEqual(result,{error:'FRESH_OPTION_EVIDENCE_REQUIRED'});
  }
});

import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {it} from 'node:test';
import {createClient} from '@supabase/supabase-js';
import {_setTestServiceClient} from '../lib/supabase.js';
import {readTrailFundedOptions} from '../lib/masterRanking/wholeTrail.js';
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
const boundaries=[
      [120,true,['A','B']],[119,true,['A']],[100,false,[]],[120,false,['B']],[79,true,null],
    ] as const;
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
    for(const [limit,available,expected] of boundaries) {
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
it('keeps a required pickup conflict across all funded choices without certifying an optimum',async()=>{
  for (const surface of ['pulse','trip_planning']) {
    const sample=example(surface,120);
    const {job}=sample;
    const [a,b]=job.people;
    const ready=job.binding.ready, first=job.binding.stops[0];
    a.calendar.commitments.push({id:'before',place:job.binding.origin,start:ready,end:ready+120});
    b.calendar.commitments.push({id:'after',place:first.place,start:ready+240,end:first.start,prep:1});
    const blocked=await search(sample);
    assert.ok('status' in blocked && blocked.status==='INFEASIBLE',JSON.stringify(blocked));
    assert.deepEqual(blocked.optional,[]);
    assert.equal(blocked.certificate,null);
    b.calendar.commitments[0].prep=0;
    const restored=await search(sample);
    assert.ok('status' in restored && restored.status==='OPTIMAL',JSON.stringify(restored));
    assert.deepEqual(restored.optional,['A','B']);
  }
});
it('leaves a possible duplicate required booking unresolved while unrelated choices remain optional',async()=>{
  const sample=example();
  const first=sample.job.binding.stops[0];
  const copied={id:'calendar-copy',start:first.start,end:first.start+first.duration,place:first.place};
  sample.job.people[0].calendar.commitments.push(copied);
  const blocked=await search(sample);
  assert.ok('status' in blocked && blocked.status==='NEEDS_INFORMATION' && !blocked.complete,JSON.stringify(blocked));
  assert.deepEqual(blocked.optional,[]);
  copied.start=copied.end;
  copied.end+=30;
  const omitted=await search(sample);
  assert.ok('status' in omitted && omitted.status==='OPTIMAL',JSON.stringify(omitted));
  assert.deepEqual(omitted.optional,[]);
});
it('checks the same fixed pickup across a calendar copy and all funded choices',async()=>{
  for (const surface of ['pulse','trip_planning']) {
    const sample=example(surface,120);
    const {job,now}=sample;
    const [first]=job.binding.stops;
    const [ride]=job.legs;
    const copy={id:'copy',place:first.place,start:first.start,end:first.start+first.duration,prep:1};
    job.people[0].calendar.commitments.push(copy);
    const original=structuredClone(sample.snapshot);
    for (const delay of [1,0]) {
      ride.depart_from=first.start-ride.seconds+delay;
      const expected=delay?'INFEASIBLE':'NEEDS_INFORMATION';
      const fixed=await shadowReplanReviewedTrip(job,now);
      assert.ok('status' in fixed && fixed.status===expected,JSON.stringify(fixed));
      const result=await search(sample);
      assert.ok('status' in result && result.status===expected,JSON.stringify(result));
      assert.deepEqual(result.optional,[]);
      assert.equal(result.complete,false);
      assert.equal(result.certificate,null);
      assert.deepEqual(sample.snapshot,original);
    }
  }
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

// Exercise the production Trips reader and Payments owner on the same finite
// choices. Only SQL results and the independent carrier receipt are fixtures.
function reviewedOptions(sample:Case) {
  const {job,now,snapshot}=sample;
  const key=(i:number)=>'b2222222-2222-4222-8222-'+String(i).padStart(12,'0');
  const actor=job.attendees[0],device=key(1),item=key(2);
  const input={actor,device,item,version:job.version,now};
  const reviews=snapshot.visits.map((visit,i)=>({
    id:key(10+i),owner_request:key(20+i),generation:3,observed_s:now-1,expires_s:now+90,
    visit:{...visit,quote:key(30+i)},
    prior:i===0?{request:key(40),version:key(41),quote:key(43),line:0,receipt:'paid-A',booking:'booking-A',
      stop:key(42),service:{kind:'activity',issuer:'museum',occurrence:'slot-A'}}:null,
  }));
  const terms={scope:snapshot.scope,complete:true,reviews};
  const first=reviews[0]!.visit,start=first.starts[0]!;
  const locator={trip:job.trip,request:key(40),quote:key(43),line:0,receipt:first.source_receipt};
  const settlement={processor:'fake',chargeModel:'platform',recipientRef:null,recipientCountry:null};
  const share={canceled:false,provider:'museum',booking:'booking-A',native_receipt:'paid-A',settlement,
    locator,version:key(41),currency:'USD',amount:60,quote_digest:'a'.repeat(64),revision_digest:'b'.repeat(64)};
  const receipt={locator,issuer:'museum',booking:share.booking,receipt:share.native_receipt,settlement,state:'confirmed',
    terms:{service:{kind:'activity',issuer:'museum',occurrence:'slot-A'},stop:key(42),place:first.place,
      start,end:start+first.duration,currency:'USD',price:60,passengers:job.attendees,source_revision:1,source_receipt:'visit-A'},
    billing:{currency:'USD',amount_minor:60,shares:{[actor]:60}},valid_until:now+300};
  const owners={carriers:new Map([['museum',{lookup:async(ref:unknown)=>{assert.deepEqual(ref,locator);return receipt;}}]])};
  const calls:string[]=[];
  const client=createClient('http://127.0.0.1:1','fixture',{auth:{persistSession:false,autoRefreshToken:false},
    global:{fetch:async(url,init)=>{
      const fn=String(url).split('/').pop()!,args=JSON.parse(String(init?.body));
      calls.push(fn);
      switch(fn) {
        case 'reviewed_trail_option_bookings':
          assert.deepEqual(args,{actor,device,item,version_id:job.version,t:now});
          return Response.json(terms);
        case 'trail_fare_plan':
          assert.deepEqual(args,{actor,target:job.trip,request_id:job.request,version_id:job.version});
          return Response.json(job);
        case 'trail_fare_instruction':
          assert.equal(args.op,'budget');
          return Response.json({instructions:[],native:args.actor===actor?[share]:[]});
        case 'trail_other_reservations':return Response.json('0');
        case 'trail_service_evidence':return Response.json({known:'0',selected:'0'});
        default:throw new Error('Unexpected operation '+fn);
      }
    }}});
  _setTestServiceClient(client);
  return {terms,calls,receipt,share,read:()=>readTrailFundedOptions(input,owners,()=>now)};
}

it('combines reviewed choices with read-only owner balances on both planning surfaces',async t=>{
  t.after(()=>_setTestServiceClient(null));
  const records=[];
  for (const surface of ['pulse','trip_planning']) {
    for (const [limit,available,expected] of boundaries) {
      const sample=example(surface,limit);
      const {job,now}=sample;
      if (!available) sample.snapshot.visits[0]!.capacity=1;
      const owner=reviewedOptions(sample);
      const reads:Awaited<ReturnType<typeof owner.read>>[]=[];
      const result=await shadowReplanReviewedTrip(job,now,{
        read:async()=>{const s=await owner.read(); reads.push(s);return s;},refresh:async()=>job,clock:()=>now,
      });
      assert.ok('status' in result,JSON.stringify(result));
      assert.equal(result.status,expected?'OPTIMAL':'INFEASIBLE');
      assert.deepEqual(result.optional,expected??[]);
      assert.equal(reads.length,2);
      const snapshot=reads[0];
      assert.ok(snapshot);
      assert.deepEqual(snapshot.exposure,sample.snapshot.exposure);
      assert.deepEqual(snapshot.credits,[{...sample.snapshot.credits[0],quote:owner.terms.reviews[0]!.visit.quote}]);
      assert.equal('withheld' in snapshot || 'commitments' in snapshot,false);
      assert.equal(owner.calls.filter(fn=>fn==='reviewed_trail_option_bookings').length,2);
      // Before and after search, each stable snapshot needs two equal
      // owner passes. A pass reads balances once per payer, never per option.
      assert.equal(owner.calls.filter(fn=>fn==='trail_fare_plan').length,4);
      assert.equal(owner.calls.filter(fn=>fn==='trail_fare_instruction').length,job.people.length*4);
      records.push({job,now,snapshot,result});
    }
  }
  if(process.env.TRIPS_OWNER_OPTIONS_EXPORT) writeFileSync(process.env.TRIPS_OWNER_OPTIONS_EXPORT,JSON.stringify(records));
});

it('keeps balance reads bounded when the review grows from one to eight options',async t=>{
  t.after(()=>_setTestServiceClient(null));
  for(const count of [1,2,8]) {
    const sample=example();
    const {terms,calls,read}=reviewedOptions(sample);
    if(count===1) terms.reviews.pop();
    while(terms.reviews.length<count) {
      const original=terms.reviews[1]!, i=terms.reviews.length;
      const key=(n:number)=>'b2222222-2222-4222-8222-'+String(n+i).padStart(12,'0');
      terms.reviews.push({...original,id:key(10),owner_request:key(20),
        visit:{...original.visit,id:'extra-'+i,source_key:'src-'+i,source_receipt:'doc-'+i,quote:key(30)}});
    }
    assert.equal((await read())?.visits.length,count);
    assert.equal(calls.filter(fn=>fn==='reviewed_trail_option_bookings').length,1);
    assert.equal(calls.filter(fn=>fn==='trail_fare_plan').length,2);
    assert.equal(calls.filter(fn=>fn==='trail_fare_instruction').length,2*sample.job.people.length);
    assert.equal(calls.filter(fn=>fn==='trail_other_reservations').length,2*sample.job.people.length);
    assert.equal(calls.filter(fn=>fn==='trail_service_evidence').length,2*sample.job.people.length);
  }
});

it('never uses a matching route UUID as a booking and refuses an unbound service line',async t=>{
  t.after(()=>_setTestServiceClient(null));
  for(const surface of ['pulse','trip_planning']) {
    const sample=example(surface);
    const {read,terms,receipt,share}=reviewedOptions(sample);
    const first=terms.reviews[0]!, proof=first.prior!;
    assert.notEqual(proof.quote,first.visit.quote);
    const funded=await read();
    assert.equal(funded?.credits.length,1);
    assert.equal(JSON.stringify(funded).includes(proof.booking),false);
    assert.equal(JSON.stringify(funded).includes(proof.quote),false);
    first.prior=null;
    first.visit.quote=share.locator.quote;
    const unlinked=await read();
    assert.deepEqual(unlinked?.credits,[]);
    assert.deepEqual(unlinked?.exposure,funded?.exposure);
    first.prior={...proof,line:1};
    assert.equal(await read(),null);
    first.prior={...proof,receipt:'stale'};
    assert.equal(await read(),null);
    first.prior=proof;
    receipt.terms.passengers=[...receipt.terms.passengers].reverse();
    assert.equal((await read())?.credits.length,1);
    const {job,now}=sample;
    let reads=0;
    assert.deepEqual(await shadowReplanReviewedTrip(job,now,{
      read:async()=>{if(++reads===2) first.prior=null;return read();},refresh:async()=>job,clock:()=>now,
    }),{error:'FRESH_OPTION_EVIDENCE_REQUIRED'});
  }
});

it('rejects expired, duplicate, incomplete or replaced reviews without borrowing another approval',async t=>{
  t.after(()=>_setTestServiceClient(null));
  const sample=example(),{job,now}=sample;
  const {terms,read,calls,receipt}=reviewedOptions(sample);
  const first=terms.reviews[0]!;
  terms.complete=false;
  assert.equal(await read(),null);
  terms.complete=true;
  terms.reviews.push(first);
  assert.equal(await read(),null);
  terms.reviews.pop();
  first.expires_s=now;
  assert.equal(await read(),null);
  first.expires_s=now+1;
  assert.ok(calls.every(fn=>fn==='reviewed_trail_option_bookings'));
  assert.equal((await read())?.until,now+1);
  let count=0;
  assert.deepEqual(await shadowReplanReviewedTrip(job,now,{
    read:async()=>{if(++count===2) first.generation++;return read();},refresh:async()=>job,clock:()=>now,
  }),{error:'FRESH_OPTION_EVIDENCE_REQUIRED'});
  receipt.terms.source_revision++;
  assert.equal(await read(),null);
  receipt.terms.source_revision--;
  receipt.billing.amount_minor=59;
  receipt.billing.shares[sample.job.attendees[0]]=59;
  assert.equal(await read(),null);
  terms.reviews.length=0;
  assert.equal(await read(),undefined);
});

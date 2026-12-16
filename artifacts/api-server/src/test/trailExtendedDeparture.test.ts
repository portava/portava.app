import assert from 'node:assert/strict';
import {it} from 'node:test';
import {readFileSync,writeFileSync} from 'node:fs';
import {createClient} from '@supabase/supabase-js';
import { _setTestServiceClient } from '../lib/supabase.js';
import {evaluateReviewedTrip} from '../lib/masterRanking/tripsHandoff.js';
import {personalFareExposure,trailDeparture} from '../services/payments/trailFareAuthority.js';
import {randomUUID} from 'node:crypto';

it('checks the entire three-stop route and the traveler’s imported obligation after the last stop',async t=>{
  const {now,job}=JSON.parse(readFileSync(new URL('./fixtures/trailThreeStopDeparture.json',import.meta.url),'utf8'));
  const client=createClient('http://127.0.0.1:1','fixture',{auth:{persistSession:false,autoRefreshToken:false},
    global:{fetch:async(url,init)=>{
      if(String(url).endsWith('/rpc/trail_observe_service')) {
        const {p}=JSON.parse(String(init?.body));
        const stop=job.binding.stops.find((row:{stop:string})=>row.stop===p.stop);
        assert.deepEqual(p.service,stop.booking_service);
        assert.equal(p.receipt,'confirmed-'+stop.stop);
        return Response.json(true);
      }
      assert.ok(String(url).endsWith('/rpc/trail_departure_facts'));
      assert.deepEqual(JSON.parse(String(init?.body)),{actor:job.attendees[0],target:job.trip,request_id:job.request,version_id:job.version});
      return Response.json({plan:job,booked:true,funded:true,fares:[]});
    }}});
  _setTestServiceClient(client);
  t.after(()=>_setTestServiceClient(null));
  t.mock.method(Date,'now',()=>now*1000);
  const scope={actor:job.attendees[0],target:job.trip,request_id:job.request};
  const inputs:unknown[]=[];
  const check=async(label:string,ready:boolean,status:string)=>{
    assert.equal((await trailDeparture(scope,job.version,true)).departure_ready,ready,label);
    inputs.push({surface:'trip_planning',label,job:structuredClone(job),now,status});
  };
  await check('three-stop-return',true,'FEASIBLE');
  const last=job.binding.stops[2];
  job.people.find((person:{id:string})=>person.id===scope.actor).calendar.commitments.push({
    id:'reservation:imported-connection',place:last.place,end_place:job.binding.origin,
    start:last.start+60,end:last.start+180});
  await check('third-stop-personal-overlap',false,'INFEASIBLE');
  const traveler=job.people.find((p:{id:string})=>p.id===scope.actor);
  traveler.calendar.commitments.pop();
  const companion=job.people.find((p:{id:string})=>p.id===job.attendees[1]);
  const nextDay=(Math.floor(now/86400)+1)*86400;
  const home=job.binding.origin;
  const lodge='90000000-0000-4000-8000-000000000987';
  job.binding.deadline=nextDay+3600;
  for(const member of job.people) member.facts.deadline=job.binding.deadline;
  // The companion boards from the shared return, sleeps at the arrival place,
  // and has a separate morning connection. The other attendee stays in town.
  companion.calendar.commitments.push(
    {id:'evening-outing',place:home,end_place:lodge,start:nextDay-3600,end:nextDay-1800},
    {id:'overnight-stay',place:lodge,start:nextDay-1800,end:nextDay+900},
    {id:'morning-return',place:lodge,end_place:home,start:nextDay+900,end:nextDay+1800});
  traveler.calendar.commitments.push({id:'evening-at-home',place:home,start:nextDay-3300,end:nextDay-1000});
  await check('private-overnight-return',true,'FEASIBLE');
  companion.facts.deadline=nextDay+1799;
  await check('companion-misses-private-return',false,'NEEDS_INFORMATION');
  // Combine moving services and a separate rejoin with the same two private
  // calendars. Quote order is unchanged; only the companion takes the direct leg.
  companion.facts.deadline=nextDay+1860;
  companion.facts.endpoint_prep=60;
  const [first,second]=job.binding.stops;
  const airport='90000000-0000-4000-8000-000000000988';
  const station='90000000-0000-4000-8000-000000000989';
  const solo=[traveler.id];
  job.binding.stop_attendees=[job.attendees,solo,job.attendees];
  job.binding.leg_passengers=[job.attendees,solo,solo,job.attendees];
  for(const [i,leg] of job.legs.entries()){
    leg.passengers=job.binding.leg_passengers[i];
    leg.party=leg.passengers.length;
  }
  job.legs.push({...job.legs[1],receipt:'direct-after-arrival',passengers:[companion.id],to_stop:last.stop});
  job.allocations.push({});
  const carriers=new Map<string,{lookup(ref:unknown):Promise<unknown>}>();
  for(const [index,kind] of ['flight','transport','stay'].entries()){
    const stop=job.binding.stops[index];
    const issuer='fixture-'+kind;
    const service={kind,issuer,occurrence:'service-'+index,...(index===2?{}:{movement:{
      end_place:index===0?airport:station,end_revision:stop.place_version,mode:'transit',travel_seconds:180,walking:25}})};
    stop.booking_service=service;
    const locator={trip:job.trip,request:job.request,quote:job.quote,line:job.legs.length+index,receipt:stop.source_receipt};
    const terms={service,stop:stop.stop,place:stop.place,start:stop.start,end:stop.start+stop.duration,
      currency:'USD',price:0,passengers:job.binding.stop_attendees[index],source_revision:stop.source_revision,source_receipt:stop.source_receipt};
    const receipt=structuredClone({locator,terms,issuer,booking:'booking-'+kind,receipt:'confirmed-'+stop.stop,
      settlement:{processor:'fixture',chargeModel:'platform',recipientRef:null,recipientCountry:null},
      billing:{currency:'USD',amount_minor:0,shares:{}},valid_until:stop.until,state:'confirmed'});
    carriers.set(issuer,{lookup:async(ref:unknown)=>{assert.deepEqual(ref,locator);return receipt;}});
  }
  const afterFlight=first.start+first.duration;
  companion.calendar.commitments.push({id:'personal-pickup',place:airport,start:afterFlight,end:afterFlight+60});
  const moving=async(label:string,status:string)=>{
    const result=await evaluateReviewedTrip({whole_trail:job,now});
    assert.equal('status' in result && result.status,status,label+' '+JSON.stringify(result));
    const verdict=await trailDeparture(scope,job.version,true,{carriers});
    assert.equal(verdict.commitment,'confirmed',label);
    assert.equal(verdict.departure_ready,status==='FEASIBLE',label);
    inputs.push({surface:'trip_planning',label,job:structuredClone(job),now,status});
  };
  await moving('moving-rejoin-overnight','FEASIBLE');
  companion.facts.deadline--;
  await moving('moving-return-one-second-short','NEEDS_INFORMATION');
  companion.facts.deadline++;
  companion.calendar.commitments.at(-1).place=first.place;
  await moving('moving-wrong-pickup','NEEDS_INFORMATION');
  companion.calendar.commitments.at(-1).place=airport;
  second.booking_service.movement.end_place=first.place;
  assert.equal((await trailDeparture(scope,job.version,true,{carriers})).departure_ready,false);
  const mixed=JSON.parse(readFileSync(new URL('./fixtures/trailThreeStopDeparture.json',import.meta.url),'utf8')).job;
  const sponsor=mixed.people.find((p:{id:string})=>!mixed.attendees.includes(p.id));
  const attendee=mixed.people.find((p:{id:string})=>p.id===mixed.attendees[0]);
  // The sponsor covers JPY transit, the attendee pays for a EUR visit. USD is the session currency.
  mixed.legs[0].currency='JPY'; mixed.legs[0].fare=1200;
  mixed.allocations[mixed.binding.stops.length]={[sponsor.id]:1200};
  mixed.binding.stops[0].currency='EUR';mixed.binding.stops[0].price=600;
  mixed.allocations[0]={[attendee.id]:600};
  sponsor.facts.currency_limits={JPY:{budget_minor:1300,reserve_minor:100}};
  attendee.facts.currency_limits={EUR:{budget_minor:650,reserve_minor:50},JPY:{budget_minor:50000,reserve_minor:0}};
  async function checkLimits(label:string,status:string) {
    const result=await evaluateReviewedTrip({whole_trail:mixed,now});
    assert.ok('status' in result && result.status===status,JSON.stringify(result));
    inputs.push({surface:'trip_planning',label,job:structuredClone(mixed),now,status});
  }
  await checkLimits('mixed-limits-exact','FEASIBLE');
  sponsor.facts.currency_limits.JPY.budget_minor--;
  await checkLimits('sponsor-one-yen-short','INFEASIBLE');
  sponsor.facts.currency_limits.JPY.budget_minor++;
  delete attendee.facts.currency_limits.EUR;
  await checkLimits('missing-personal-euro-limit','INFEASIBLE');
  if(process.env.TRIPS_THREE_STOP_EXPORT) writeFileSync(process.env.TRIPS_THREE_STOP_EXPORT,JSON.stringify(inputs));
});

it('keeps unrelated native fares, party holds and protected reserves in the payer’s own currency',async t=>{
  const scope={actor:randomUUID(),target:randomUUID(),request_id:randomUUID()};
  const review={version:randomUUID(),quote:randomUUID(),generation:1,currency:'USD',my_amount:100,
    my_facts:{budget_minor:900,reserve_minor:100,currency_limits:{JPY:{budget_minor:2500,reserve_minor:100}}}};
  const native={canceled:false,provider:'fixture-carrier',booking:'unrelated',native_receipt:'original',
    settlement:{processor:'fake',chargeModel:'platform',recipientRef:null,recipientCountry:null},version:randomUUID(),
    locator:{trip:scope.target,request:randomUUID(),quote:randomUUID(),line:0,receipt:'earlier-quote'},
    currency:'JPY',amount:2351,quote_digest:'a'.repeat(64),revision_digest:'b'.repeat(64)};
  const client=createClient('http://127.0.0.1:1','fixture',{auth:{persistSession:false,autoRefreshToken:false},
    global:{fetch:async(url,init)=>{
      const args=JSON.parse(String(init?.body));
      assert.equal(args.actor,scope.actor);
      assert.equal(args.target,scope.target);
      const fn=String(url).split('/').pop();
      if(fn==='trail_fare_instruction')return Response.json({native:[native],instructions:[]});
      assert.ok(['USD','JPY'].includes(args.c));
      if(fn==='trail_other_reservations')return Response.json(args.c==='JPY'?'47':'0');
      assert.equal(fn,'trail_service_evidence');
      return Response.json({known:args.c==='JPY'?'3':'0',selected:'0'});
    }}});
  _setTestServiceClient(client);
  t.after(()=>_setTestServiceClient(null));
  const current=()=>personalFareExposure(scope,review);
  const before=await current();
  assert.deepEqual(before.additional_fare_budgets,[{currency:'JPY',remaining_minor:'-1'}]);
  assert.equal(before.fare_budget?.remaining_minor,'700');
  native.canceled=true;
  const released=await current();
  assert.deepEqual(released.additional_fare_budgets,[{currency:'JPY',remaining_minor:'2350'}]);
  assert.deepEqual(before.fare_budget,released.fare_budget);
});

for (const registered of [false,true]) {
  it('credits only the matching reviewed alternative with '+(registered?'a payer instruction':'an unregistered share'),async t=>{
    const now=1800080100;
    t.mock.method(Date,'now',()=>now*1000);
    const scope={actor:randomUUID(),target:randomUUID(),request_id:randomUUID()};
    const review={version:randomUUID(),quote:randomUUID(),generation:3,currency:'USD',my_amount:60,
      my_facts:{budget_minor:100,reserve_minor:20}};
    const locator={trip:scope.target,request:scope.request_id,quote:review.quote,line:0,receipt:'source-v3'};
    const allocation={trip_id:scope.target,payer:scope.actor,quote_digest:'a'.repeat(64),revision_digest:'b'.repeat(64),
      currency:'USD',amount_minor:60};
    const terms={service:{kind:'activity',issuer:'fixture',occurrence:'slot'},stop:randomUUID(),place:randomUUID(),
      start:now+50,end:now+100,currency:'USD',price:60,passengers:[scope.actor],source_revision:3,source_receipt:locator.receipt};
    const shares={[scope.actor]:60};
    const context={request:scope.request_id,version:review.version,quote:review.quote,generation:3,revision:2,
      valid_until:now+100,can_authorize:true,lines:[{provider:'fixture',line:0,locator,terms,allocation,shares}]};
    const settlement={processor:'fake',chargeModel:'platform',recipientRef:null,recipientCountry:null};
    const savedLocator={...locator};
    const original={booking:'paid-A',native_receipt:'paid-A-receipt',settlement,locator:savedLocator};
    const native={...original,version:review.version,currency:'USD',amount:60,canceled:false,provider:'fixture',
      quote_digest:allocation.quote_digest,revision_digest:allocation.revision_digest};
    const instruction={id:randomUUID(),request:scope.request_id,version:review.version,quote:review.quote,line:0,provider:'fixture',
      amount:60,currency:'USD',until:now+100,created_at:new Date(now*1000).toISOString(),native_canceled:false,
      last_verified:null,void_requested:false,withdrawn:false,claimed:false,intent:null,
      binding:{...allocation,...original,native_amount_minor:60,issuer:'fixture'}};
    const calls:string[]=[];
    const client=createClient('http://127.0.0.1:1','fixture',{auth:{persistSession:false,autoRefreshToken:false},
      global:{fetch:async(url,init)=>{
        const args=JSON.parse(String(init?.body)), fn=String(url).split('/').pop()!;
        calls.push(fn);
        if(fn==='trail_fare_instruction') {
          assert.deepEqual(args,{actor:scope.actor,target:scope.target,request_id:null,op:'budget',p:{}});
          return Response.json(registered ? {native:[],instructions:[instruction]} : {native:[native],instructions:[]});
        }
        if(fn==='trail_fare_context') {assert.deepEqual(args,scope);return Response.json(context);}
        assert.ok(['trail_other_reservations','trail_service_evidence'].includes(fn));
        return Response.json(fn==='trail_other_reservations'?'0':{known:'0',selected:'0'});
      }}});
    _setTestServiceClient(client);
    t.after(()=>_setTestServiceClient(null));
    const lookup=async()=>({locator,terms,issuer:'fixture',booking:original.booking,receipt:original.native_receipt,
      settlement,billing:{currency:'USD',amount_minor:60,shares},valid_until:now+100,state:'confirmed'});
    const owners={carriers:new Map([['fixture',{lookup}]])};
    const preview=async(which=review)=>{
      const result=await personalFareExposure(scope,which,owners);
      const b=result.fare_budget!;
      return [b.known_exposure_minor,b.selected_credit_minor,b.remaining_minor];
    };
    // The master host fixture retains a 60-unit obligation and a 20-unit reserve.
    // Omitting that booking does not release the money for a 40-unit alternative.
    assert.deepEqual(await preview(),['60','60','20']);
    assert.deepEqual(await preview({...review,version:randomUUID(),quote:randomUUID(),my_amount:40}),['60','0','-20']);
    for(const replacement of [{receipt:'earlier-source'},{request:randomUUID()},{trip:randomUUID()},{line:1}]) {
      Object.assign(savedLocator,locator,replacement);
      assert.deepEqual(await preview(),['60','0','-40'],Object.keys(replacement)[0]);
    }
    Object.assign(savedLocator,locator);
    context.generation++;
    assert.deepEqual(await preview(),['60','0','-40'],'the same quote with a superseded approval');
    context.generation--;
    const actorBefore=allocation.payer;
    allocation.payer=randomUUID();
    assert.deepEqual(await preview(),['60','0','-40'],'different payer');
    allocation.payer=actorBefore;
    // The caller carries additional device state used only by the review reader.
    const readScope={...scope,device:randomUUID()};
    const refreshed=await personalFareExposure(readScope,review,owners);
    assert.equal(refreshed.fare_budget?.remaining_minor,'20');
    assert.ok(calls.includes('trail_fare_context'));
    assert.equal(calls.filter(fn=>fn==='trail_fare_instruction').length,9,'one budget snapshot per choice');
  });
}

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

import assert from 'node:assert/strict';
import {it} from 'node:test';
import {readFileSync,writeFileSync} from 'node:fs';
import {createClient} from '@supabase/supabase-js';
import { _setTestServiceClient } from '../lib/supabase.js';
import {evaluateReviewedTrip,shadowReplanReviewedTrip} from '../lib/masterRanking/tripsHandoff.js';
import {personalFareExposure,stillPaid,trailDeparture} from '../services/payments/trailFareAuthority.js';
import {randomUUID} from 'node:crypto';

// These facts are synthetic. Use the actual worker for both the departure gate
// and the replan certificate so neither can silently waive the other's checks.
function day() {
  const {job,now}=JSON.parse(readFileSync(new URL('./fixtures/trailThreeStopDeparture.json',import.meta.url),'utf8'));
  const [a,b]=job.people;
  const [first,second,last]=job.binding.stops;
  return {job,now,a,b,first,second,last,home:job.binding.origin,ready:job.binding.ready};
}
async function verdict(d:ReturnType<typeof day>, status:string) {
  const result=await evaluateReviewedTrip({whole_trail:d.job,now:d.now});
  const plan=await shadowReplanReviewedTrip(d.job,d.now);
  assert.ok('status' in result && 'status' in plan);
  assert.equal(result.status,status);
  assert.equal(plan.status==='OPTIMAL'?'FEASIBLE':plan.status,status);
  if (status==='NEEDS_INFORMATION') {
    // Search can exhaust its finite choices while the evidence is incomplete.
    assert.equal(plan.certificate,null);
  }
}

it('a shared ride must depart once and arrive before each rider’s preparation',async()=>{
  const d=day();
  const {a,b,ready,home,first}=d;
  b.calendar.commitments.push({id:'pickup',place:home,start:ready,end:ready+90});
  a.facts.commitments.push({id:'meeting',place:first.place,start:ready+220,end:first.start,prep:10});
  await verdict(d,'FEASIBLE');
  a.facts.commitments[0].prep++;
  // The only common pickup would be at +90 or later and at +89 or earlier.
  await verdict(d,'INFEASIBLE');
  // Individually timed walks are not a vehicle for two passengers.
  d.job.legs[0].mode='walk';
  for (const p of [a,b]) p.facts.modes.push('walk');
  await verdict(d,'FEASIBLE');
});
it('the latest elapsed commitment can invalidate a traveler’s earlier location confirmation',async()=>{
  const d=day();
  const {b,home,ready,first}=d;
  b.calendar.commitments.push({id:'connector',place:home,end_place:first.place,start:ready,end:ready+45});
  d.now=ready+45;
  await verdict(d,'NEEDS_INFORMATION');
  b.facts.ready_at=d.now;
  await verdict(d,'FEASIBLE');
  b.facts.ready_at=ready;
  b.facts.commitments.push({id:'return',place:first.place,end_place:home,start:d.now,end:d.now+30});
  d.now+=30;
  await verdict(d,'FEASIBLE');
});
it('keeps later obligations after a personal return and checks their preparation',async()=>{
  const d=day();
  const {a,home,last}=d;
  const finish=last.start+last.duration+120;
  a.facts.deadline=finish;
  a.calendar.commitments.push({id:'home',place:home,start:finish,end:finish+300});
  await verdict(d,'FEASIBLE');
  a.facts.commitments.push({id:'call',place:home,start:finish+330,end:finish+600,prep:30});
  await verdict(d,'FEASIBLE');
  a.facts.commitments[0].prep++;
  await verdict(d,'NEEDS_INFORMATION');
});
it('an exact possible copy requires reconciliation while a different location is a conflict',async()=>{
  const d=day();
  const {a,home,second}=d;
  const copy={id:'imported',place:second.place,start:second.start,end:second.start+second.duration};
  a.calendar.commitments.push(copy);
  await verdict(d,'NEEDS_INFORMATION');
  copy.place=home;
  await verdict(d,'INFEASIBLE');
});
it('binds each ride to its stop occurrence even when two directed legs have identical places',async()=>{
  const d=day();
  d.last.place=d.first.place;
  d.second.place=d.home;
  for(const leg of d.job.legs) {
    leg.depart_from=d.ready;
    leg.depart_until=d.job.binding.deadline;
  }
  await verdict(d,'FEASIBLE');
  d.job.legs[2].depart_until=d.second.start+d.second.duration;
  // No departure at this occurrence. The identical first edge cannot stand in.
  await verdict(d,'INFEASIBLE');
  d.job.legs[2].depart_until++;
  await verdict(d,'FEASIBLE');
});

it('proves a vehicle cannot fit any gap even with instantaneous connections',async()=>{
  const d=day();
  const {a,b,ready,home,first}=d;
  // Each rider has a 120-second window, but never at the same time.
  a.calendar.commitments.push({id:'before',place:home,start:ready,end:ready+120});
  b.facts.commitments.push({id:'after',place:first.place,start:ready+230,end:first.start,prep:1});
  await verdict(d,'INFEASIBLE');
  b.facts.commitments[0].start+=11; // exactly 120 seconds plus preparation
  await verdict(d,'FEASIBLE');
  d.job.legs[0].depart_until=ready+120;
  await verdict(d,'INFEASIBLE');
  d.job.legs[0].depart_until++;
  await verdict(d,'FEASIBLE');
});

it('retains uncertainty for unconfirmed coverage, expired vehicle evidence and ambiguous copies',async()=>{
  const d=day();
  const {a,b,first,now}=d;
  const ride=d.job.legs[0];
  ride.depart_from=first.start-ride.seconds+1;
  await verdict(d,'INFEASIBLE');
  const original=ride.until;
  ride.until=now;
  await verdict(d,'NEEDS_INFORMATION');
  ride.until=original;
  b.calendar.recurrence_complete=false;
  await verdict(d,'NEEDS_INFORMATION');
  b.calendar.recurrence_complete=true;
  // A possible copy of the first visit may be one obligation with it. The late
  // ride fails under that reading too, so the copy cannot change the answer.
  const copy={id:'possible-copy',place:first.place,start:first.start,end:first.start+first.duration,prep:0};
  a.calendar.commitments.push(copy);
  await verdict(d,'INFEASIBLE');
  // On time, only the copy's own preparation could make the ride late.
  ride.depart_from=first.start-ride.seconds-20;
  copy.prep=21;
  await verdict(d,'NEEDS_INFORMATION');
});
it('reads identical entries as one obligation with the weaker preparation',async()=>{
  const d=day();
  const {a,second}=d;
  const after=second.start+second.duration;
  const entry={place:'elsewhere',start:after+30,end:after+90};
  a.facts.commitments.push({...entry,id:'c1',prep:30},{...entry,id:'c2',prep:31});
  // Only the second record's preparation would overlap the visit.
  await verdict(d,'NEEDS_INFORMATION');
  for (const c of a.facts.commitments) c.prep++;
  await verdict(d,'INFEASIBLE');
});

it('leaves an imported copy of the only possible ride unresolved until reconciled',async()=>{
  const d=day();
  const {first,a,home,job,ready}=d;
  const leg=job.legs[0];
  leg.depart_until=ready+1;
  const imported={id:'imported:airport-ride',place:home,end_place:first.place,start:ready,end:ready+leg.seconds};
  a.calendar.commitments.push(imported);
  await verdict(d,'NEEDS_INFORMATION');
  imported.end_place=home;
  await verdict(d,'INFEASIBLE');
  a.calendar.commitments=[];
  await verdict(d,'FEASIBLE');
});

// A proof of impossibility uses only confirmed facts. Each case below adds one
// unrelated open question to a day that fails on its own, and a control one
// second away that the open question keeps undecided.
function lateFirstRide(d:ReturnType<typeof day>) {
  d.job.legs[0].depart_from=d.first.start-d.job.legs[0].seconds+1;
  return d;
}
function openStart(d:ReturnType<typeof day>) {
  // An entry that ended elsewhere leaves b's position open, as in the test above.
  d.b.calendar.commitments.push({id:'connector',place:d.home,end_place:d.first.place,start:d.ready-60,end:d.ready-30});
  d.b.facts.ready_at=d.ready-100;
  return d;
}
it('proves a late reviewed ride while a start, an onward connection or a spanning entry stays open',async()=>{
  let d=openStart(lateFirstRide(day()));
  await verdict(d,'INFEASIBLE');
  d.job.legs[0].depart_from--;
  await verdict(d,'NEEDS_INFORMATION');
  // A later entry after the personal return, reached by no quoted connection.
  d=lateFirstRide(day());
  const finish=d.job.binding.deadline;
  d.a.calendar.commitments.push({id:'dinner',place:'elsewhere',start:finish+600,end:finish+900});
  await verdict(d,'INFEASIBLE');
  d.job.legs[0].depart_from--;
  await verdict(d,'NEEDS_INFORMATION');
  // An entry spanning the return constrains nothing here, so it cannot help either.
  d=lateFirstRide(day());
  d.b.calendar.commitments.push({id:'overnight',place:d.home,start:finish-60,end:finish+3600});
  await verdict(d,'INFEASIBLE');
  d.job.legs[0].depart_from--;
  await verdict(d,'NEEDS_INFORMATION');
});
it('keeps a rider in an entry running at the confirmed start until it ends',async()=>{
  const d=day();
  const {a,home,first,ready}=d;
  d.now=ready;
  const desk={id:'desk',place:home,start:ready-600,end:first.start-d.job.legs[0].seconds+1,in_progress:true};
  a.calendar.commitments.push(desk);
  await verdict(d,'INFEASIBLE');
  desk.end--;
  await verdict(d,'FEASIBLE');
  desk.end++;
  // Running somewhere else, the traveler's start is open.
  desk.place='elsewhere';
  await verdict(d,'NEEDS_INFORMATION');
});
it('binds a rider’s own seats across an unquoted gap but not an unreconciled through ride',async()=>{
  const busy=(d:ReturnType<typeof day>,end:number)=>{
    d.b.calendar.commitments.push({id:'packing',place:d.home,start:d.ready,end});
    return d;
  };
  // b holds no seat from the second to the last stop. The seats b holds join b's own visits.
  let d=day();
  d.job.legs[2].passengers=[d.a.id];
  busy(d,d.first.start-d.job.legs[0].seconds+1);
  await verdict(d,'INFEASIBLE');
  d.b.calendar.commitments[0].end--;
  await verdict(d,'NEEDS_INFORMATION');
  // b rides through the second stop without attending it: b's seats need reconciling.
  d=day();
  d.job.binding.stop_attendees=[[d.a.id,d.b.id],[d.a.id],[d.a.id,d.b.id]];
  busy(d,d.first.start-d.job.legs[0].seconds+1);
  await verdict(d,'NEEDS_INFORMATION');
  // a's own seat on the same late ride still proves it.
  d.b.calendar.commitments=[];
  lateFirstRide(d);
  await verdict(d,'INFEASIBLE');
});
it('rejects reviewed stop terms and ride modes that confirmed facts contradict',async()=>{
  let d=openStart(day());
  d.second.window[1]=d.second.start+d.second.duration-1;
  await verdict(d,'INFEASIBLE');
  d.second.window[1]++;
  await verdict(d,'NEEDS_INFORMATION');
  d.second.capacity=1;
  await verdict(d,'INFEASIBLE');
  d.second.capacity=2;
  await verdict(d,'NEEDS_INFORMATION');
  d=openStart(day());
  d.job.binding.deadline=d.last.start+d.last.duration-1;
  for (const p of d.job.people) p.facts.deadline=d.job.binding.deadline;
  await verdict(d,'INFEASIBLE');
  d=openStart(day());
  d.a.facts.modes=['walk'];
  await verdict(d,'INFEASIBLE');
  d.a.facts.modes.push('transit');
  await verdict(d,'NEEDS_INFORMATION');
});
it('proves a visit or the return conflicts with a confirmed entry elsewhere, not with one stay',async()=>{
  const d=openStart(day());
  const {a,b,second}=d;
  const end=second.start+second.duration;
  const call:{id:string,place:string,end_place?:string,start:number,end:number,prep?:number}=
    {id:'call',place:'elsewhere',start:end-1,end:end+40};
  a.facts.commitments.push(call);
  await verdict(d,'INFEASIBLE');
  // An instantaneous private transfer is never ruled out between place IDs.
  call.start++;
  await verdict(d,'NEEDS_INFORMATION');
  // One stay at the visit's own place may serve both: that is ruling R2.
  call.start--;
  call.place=second.place;
  await verdict(d,'NEEDS_INFORMATION');
  call.end_place='elsewhere';
  await verdict(d,'INFEASIBLE');
  // The entry's preparation needs the traveler elsewhere before the visit ends.
  Object.assign(call,{place:'elsewhere',end_place:'elsewhere',start:end+30,end:end+60,prep:31});
  await verdict(d,'INFEASIBLE');
  call.prep=30;
  await verdict(d,'NEEDS_INFORMATION');
  // The return needs its preparation at home.
  const finish=d.job.binding.deadline;
  a.facts.endpoint_prep=50;
  Object.assign(call,{start:finish-200,end:finish-49,prep:0});
  await verdict(d,'INFEASIBLE');
  call.end--;
  await verdict(d,'NEEDS_INFORMATION');
  // Two entries that only contradict each other: which one stands is missing.
  a.facts.endpoint_prep=0;
  const gap=d.first.start+d.first.duration;
  a.facts.commitments=[{id:'x',place:'p1',start:gap+5,end:gap+40},{id:'y',place:'p2',start:gap+30,end:gap+55}];
  await verdict(d,'NEEDS_INFORMATION');
  // A visit b does not attend never binds b.
  a.facts.commitments=[];
  d.job.binding.stop_attendees=[[a.id,b.id],[a.id],[a.id,b.id]];
  d.job.legs[1].passengers=[a.id];
  d.job.legs[2].passengers=[a.id];
  d.job.legs.splice(2,0,{...d.job.legs[1],from_stop:d.first.stop,to_stop:d.last.stop,passengers:[b.id],
    depart_from:d.first.start+d.first.duration,depart_until:d.last.start-119});
  d.job.allocations.splice(d.job.binding.stops.length+2,0,{});
  b.facts.commitments.push({...call,start:end-1,end:end+40});
  await verdict(d,'NEEDS_INFORMATION');
  a.facts.commitments.push(b.facts.commitments.pop());
  await verdict(d,'INFEASIBLE');
});
it('uses the late joiner’s first ride even when another traveler has a possible copy',async()=>{
  const d=day();
  const {a,b,first,second,job}=d;
  job.binding.stop_attendees=[[a.id],[a.id,b.id],[a.id,b.id]];
  for (const leg of job.legs.slice(0,2)) Object.assign(leg,{passengers:[a.id],party:1});
  const join={...job.legs[0],to_stop:second.stop,passengers:[b.id],depart_until:second.start+1,receipt:'late-join'};
  job.legs.push(join);
  job.allocations.push({});
  const latest=second.start-join.seconds;
  b.facts.ready_at=latest;
  await verdict(d,'FEASIBLE');
  a.calendar.commitments.push({id:'copy',place:first.place,start:first.start,end:first.start+first.duration});
  for (const offset of [-1,0,1]) {
    b.facts.ready_at=latest+offset;
    await verdict(d,offset>0?'INFEASIBLE':'NEEDS_INFORMATION');
  }
  // A possible import of the joiner's own ride still needs an occurrence link.
  b.facts.ready_at=latest;
  join.depart_from=latest;
  join.depart_until=latest+1;
  b.calendar.commitments.push({id:'imported-join',place:d.home,end_place:second.place,start:latest,end:second.start});
  await verdict(d,'NEEDS_INFORMATION');
  a.calendar.commitments=[];
  b.calendar.commitments=[];
  await verdict(d,'FEASIBLE');
});

it('uses a rider’s actual return and the reviewed vehicle even when other riders have time',async()=>{
  const d=day();
  const {b,last}=d;
  // A private obligation makes the native transfer graph incomplete.
  b.calendar.commitments.push({id:'exit',place:last.place,start:last.start+last.duration,end:last.start+last.duration+30});
  b.facts.endpoint_prep=40;
  b.facts.deadline=last.start+last.duration+30+120+40;
  await verdict(d,'FEASIBLE');
  b.facts.deadline--;
  await verdict(d,'INFEASIBLE');
  b.facts.deadline++;
  b.facts.origin_confirmed=false;
  await verdict(d,'NEEDS_INFORMATION');
});

function toPickup(seconds=240) {
  const d=day();
  const {a,now,ready,home}=d;
  const key='walk-to-pickup';
  a.facts.private_origin_walk=key;
  a.facts.private_walks=[key];
  a.facts.modes.push('walk');
  a.calendar.private_walks=[{key,from:'hotel',to:home,observed:now,until:now+60,
    seconds,walking:60,access:{},depart_from:ready,depart_until:ready+1}];
  return d;
}
it('proves a private walk to a shared departure only with enough time, walking and authority',async()=>{
  const d=toPickup();
  d.a.facts.walk_limit=60;
  await verdict(d,'FEASIBLE');
  const plan=await shadowReplanReviewedTrip(d.job,d.now);
  assert.ok('status' in plan && !plan.complete && !plan.certificate);
  await verdict(toPickup(241),'NEEDS_INFORMATION');
  d.a.facts.walk_limit--;
  await verdict(d,'NEEDS_INFORMATION');
  d.a.facts.walk_limit++;
  d.a.facts.use_group_route=false;
  await verdict(d,'NEEDS_INFORMATION');
  d.a.facts.use_group_route=true;
  d.a.calendar.private_walks[0].until=d.now;
  await verdict(d,'NEEDS_INFORMATION');
});
it('keeps payer, personal fare and shared seat costs when proving a transfer',async()=>{
  const d=toPickup();
  const sponsor=d.job.people[2];
  const leg=d.job.legs[0];
  leg.fare=31;
  d.job.allocations[d.job.binding.stops.length]={[sponsor.id]:31};
  sponsor.facts.budget_minor=31+sponsor.facts.reserve_minor;
  const ride=d.a.calendar.private_walks[0];
  Object.assign(ride,{fare:18,mode:'transit',currency:'USD',payer:d.a.id,passengers:[d.a.id],provider:'test',receipt:'ticket'});
  d.a.facts.budget_minor=18+d.a.facts.reserve_minor;
  await verdict(d,'FEASIBLE');
  sponsor.facts.budget_minor--;
  await verdict(d,'NEEDS_INFORMATION');
  sponsor.facts.budget_minor++;
  d.a.facts.budget_minor--;
  await verdict(d,'NEEDS_INFORMATION');
  d.a.facts.budget_minor++;
  leg.until=d.now;
  await verdict(d,'NEEDS_INFORMATION');
});
it('retains a named ride when a quicker personal walk reaches the same place',async()=>{
  const d=toPickup(60);
  delete d.a.facts.private_origin_walk;
  const walk=d.a.calendar.private_walks[0];
  Object.assign(walk,{from:d.home,to:d.first.place});
  await verdict(d,'FEASIBLE');
  // A paid alternative cannot quietly disappear from the chosen day.
  Object.assign(walk,{fare:15,currency:'USD',mode:'transit'});
  await verdict(d,'NEEDS_INFORMATION');
});

function rideThrough() {
  const d=day();
  const {job,a,b}=d;
  job.binding.stop_attendees=[[a.id,b.id],[b.id],[a.id,b.id]];
  job.binding.leg_passengers=job.legs.map((leg:Record<string,unknown>)=>{
    const passengers=[a.id,b.id];
    Object.assign(leg,{passengers,capacity:2});
    return passengers;
  });
  return d;
}
it('requires the complete chain for someone riding through a stop they do not attend',async()=>{
  const d=rideThrough();
  d.a.facts.stop_coverage[1]={};
  d.a.calendar.commitments.push({id:'phone',place:d.second.place,start:d.second.start,end:d.second.start+d.second.duration});
  await verdict(d,'FEASIBLE');
  d.a.calendar.commitments=[];
  await verdict(d,'FEASIBLE');
  d.job.binding.leg_passengers[2].shift();
  d.job.legs[2].party=1;
  await verdict(d,'NEEDS_INFORMATION');
});
it('accepts a selected private walk across an unassigned gap only for its owner and occurrence',async()=>{
  const d=rideThrough();
  const {job,a,first,last,now}=d;
  for (const i of [1,2]) {
    job.binding.leg_passengers[i].shift();
    job.legs[i].party=1;
  }
  await verdict(d,'NEEDS_INFORMATION');
  const key='to-last';
  a.facts.private_walks=[key];
  a.facts.modes.push('walk');
  const ready=first.start+first.duration;
  const walk={key,from:first.place,to:last.place,observed:now,until:now+60,
    seconds:last.start-ready,walking:80,access:{},depart_from:ready,depart_until:ready+1};
  a.calendar.private_walks=[walk];
  await verdict(d,'FEASIBLE');
  walk.seconds++;
  await verdict(d,'NEEDS_INFORMATION');
  walk.seconds--;
  a.facts.private_walks=[];
  await verdict(d,'NEEDS_INFORMATION');
});

it('uses a paid connection just once across two identical private crossings',async()=>{
  const d=day();
  const {a,first,now,last}=d;
  const start=first.start+first.duration;
  const away='office';
  const at=(id:string,place:string,from:number,to:number,end_place=place)=>
    ({id,place,start:start+from,end:start+to,end_place});
  a.calendar.commitments=[
    at('first-out',first.place,0,15,away),at('back',first.place,45,50),
    at('second-out',first.place,50,65,away),at('finish',first.place,115,120),
  ];
  const offer={key:'private',from:away,to:first.place,observed:now,until:now+60,seconds:25,
    walking:10,access:{},depart_from:start,depart_until:last.start};
  const paid={...offer,mode:'transit',fare:45,payer:a.id,passengers:[a.id],provider:'test',receipt:'paid',currency:'USD'};
  const free={...offer,key:'path',seconds:40};
  a.facts.modes.push('walk');
  a.facts.private_walks=[paid.key,free.key];
  a.calendar.private_walks=[paid,free];
  await verdict(d,'FEASIBLE');
  free.seconds=51;
  await verdict(d,'NEEDS_INFORMATION');
  free.seconds=40;
  paid.payer=d.b.id;
  await verdict(d,'NEEDS_INFORMATION');
});
it('keeps a through passenger on the reviewed clock even while other people visit the stop',async()=>{
  const d=rideThrough();
  const {job,a,b,second}=d;
  // Only a boards from the first stop to the intermediate place. b attends
  // the visit and has a separate approved walk there.
  const leg=job.legs[1];
  job.binding.leg_passengers[1]=[a.id];
  Object.assign(leg,{passengers:[a.id],party:1,depart_from:second.start+1,depart_until:second.start+2});
  job.legs.push({...leg,passengers:[b.id],mode:'walk',depart_from:d.first.start+d.first.duration,
    depart_until:second.start,receipt:'walk-to-second'});
  job.allocations.push({});
  b.facts.modes.push('walk');
  await verdict(d,'FEASIBLE');
  leg.depart_from=second.start+second.duration;
  leg.depart_until=leg.depart_from+1;
  job.legs[2].depart_until=leg.depart_from+1;
  // The through passenger is still aboard the first vehicle when the next closes.
  await verdict(d,'INFEASIBLE');
  job.legs[2].depart_until=leg.depart_from+leg.seconds;
  await verdict(d,'INFEASIBLE');
  job.legs[2].depart_until++;
  await verdict(d,'FEASIBLE');
});

it('joins two current personal walks only across the same waypoint with both windows and access',async()=>{
  const d=toPickup(100);
  const {a,ready,home}=d;
  const first=a.calendar.private_walks[0];
  first.to='waypoint';
  const second={...first,key:'forward',from:first.to,to:home,seconds:140,
    depart_from:ready+100,depart_until:ready+101};
  a.calendar.private_walks.push(second);
  a.facts.private_walks.push(second.key);
  a.facts.walk_limit=120;
  await verdict(d,'FEASIBLE');
  second.depart_from++;
  second.depart_until++;
  await verdict(d,'NEEDS_INFORMATION');
  second.depart_from-=2;
  second.depart_until-=2;
  await verdict(d,'NEEDS_INFORMATION');
  second.depart_from++;
  second.depart_until++;
  a.facts.walk_limit--;
  await verdict(d,'NEEDS_INFORMATION');
  a.facts.walk_limit++;
  a.facts.requirements=['stepFree'];
  for (const leg of d.job.legs) leg.access={stepFree:'yes'};
  for (const stop of d.job.binding.stops) stop.access=['stepFree'];
  a.facts.endpoint_access={stepFree:'yes'};
  first.access={stepFree:'yes'};
  await verdict(d,'NEEDS_INFORMATION');
  second.access={stepFree:'yes'};
  await verdict(d,'FEASIBLE');
});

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

it('a fare lost to the payer’s bank is not paid for a departure, and an open dispute does not stop it (D32-2)',()=>{
  for(const [states,paid] of [[[],true],[['needs_response'],true],[['under_review'],true],[['won'],true],[['lost'],false],[['won','lost'],false],[['under_review','lost'],false]] as const)
    assert.equal(stillPaid(states.map(state=>({state}))),paid,states.join());
  assert.equal(stillPaid(undefined),false,'a list that was not read proves nothing');
});

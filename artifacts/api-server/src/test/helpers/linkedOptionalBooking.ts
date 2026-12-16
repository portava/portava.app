import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {shadowReplanReviewedTrip} from '../../lib/masterRanking/tripsHandoff.js';
import {readFareReview,type TrailFareOwners} from '../../services/payments/trailFareAuthority.js';
import {readTrailFundedOptions} from '../../lib/masterRanking/wholeTrail.js';

type Context={
  db:{query<T extends Record<string,unknown>=Record<string,unknown>>(sql:string,args?:unknown[]):Promise<{rows:T[]}>;
    exec(sql:string):Promise<unknown>};
  key:(i:number)=>string; clock:number; now:number; stamp:string; viewer:string; host:string; device:string; trip:string;
  session:string; trail:string; origin:string; place:string; second:string; ids:string[]; token:string; people:string[];
  base:string; layoutPath:string; ownerPath:string; farePath:string; headers:Record<string,string>;
  visit:object; facts:object; personal:object; request:{id:string;layout:string}; legs:object[]; allocations:object[];
  post:(path:string,token:string,body:object,status?:number,headers?:Record<string,string>)=>Promise<unknown>;
  get:(path:string,token:string)=>Promise<{status:number;body:any;raw:string}>;
};

// Two genuine Trail revisions and a separate native group review. Only the
// service issuer is simulated. Observation must create no payer authorization.
export async function linkedOptionalBooking(c:Context) {
  const {db,key,clock,viewer,host,place,token,base,post,get}=c;
  const first=key(95101),second=key(95102),nextLayout=key(95103),newPlace=key(95104);
  const service={kind:'activity',issuer:'fixture-museum',occurrence:'afternoon-entry'};
  const source='museum-afternoon';
  await post('/admin/discovery/place/'+place+'/visit-review','admin',{...c.visit,command:key(95105),revision:2,
    receipt:source,booking_service:service,available_from_s:clock+450});
  const goals={food:{target:3,weight:1}};
  const issue=async(id:string,layout:string,replaces:string,quote:string,version:string,outbound=590)=>{
    await post(base,token,{...c.request,id,layout,replaces});
    // The viewer's 1,000-unit allowance covers two services at 150,
    // a 590-unit outbound and a 110-unit return exactly.
    const legs=id===first?c.legs:c.legs.map((l,i)=>({...l,...(i===0?{fare:outbound}:{}),from_place:[c.origin,place,c.second][i],
      to_place:[newPlace,c.second,c.origin][i],receipt:'later-route-'+i}));
    await post(c.farePath,token,{id:quote,replaces:null,request:id,legs},200,c.headers);
    const path=base+'/'+id;
    await post(path+'/allocations',token,{id:version,quote,replaces:null,allocations:id===first?c.allocations:
      c.allocations.map((split,i)=>i===2?{[viewer]:outbound}:split)});
    for(const who of c.people) await post(path+'/responses',who,{action:'share',version,expected:0,
      facts:{...c.personal,goals}});
    for(const who of c.people) {
      const {generation,revision,my_amount}= (await get(path,who)).body;
      await post(path+'/responses',who,{action:'approve',version,expected:revision,generation,quote,currency:'USD',amount:my_amount});
    }
  };
  const priorQuote=key(95106),priorVersion=key(95107);
  await issue(first,c.request.layout,c.request.id,priorQuote,priorVersion);
  const ticket={
    issuer:service.issuer,booking:'confirmed-entry',receipt:'original-invoice',state:'confirmed',valid_until:clock+500,
    locator:{trip:c.trip,request:first,quote:priorQuote,line:3,receipt:source},
    terms:{service,stop:c.ids[1],place,start:clock+450,end:clock+750,currency:'USD',price:150,
      passengers:[viewer,host].sort(),source_revision:2,source_receipt:source},
    billing:{currency:'USD',amount_minor:150,shares:{[viewer]:150}},
    settlement:{processor:'fake',chargeModel:'platform',recipientRef:null,recipientCountry:null}};
  let available=true;
  const owners:TrailFareOwners={carriers:new Map([[service.issuer,{lookup:async ref=>{
    assert.deepEqual(ref,ticket.locator);
    return available?ticket:null;
  }}]])};
  const fare=await readFareReview({actor:viewer,target:c.trip,request_id:first},owners);
  assert.equal(fare?.offers.find(x=>x.line===3)?.booking,ticket.booking);
  assert.deepEqual(fare?.instructions,[]);
  await db.exec('RESET ROLE');
  await db.query("INSERT INTO places(id,name,city,status,updated_at) VALUES ($1,'Next gallery','Tokyo','active',$2)",[newPlace,c.stamp]);
  await db.query("UPDATE route_stops SET source_id=$2,planned_arrival_time=to_timestamp($3) WHERE id=$1",[c.ids[1],newPlace,clock+270]);
  await db.exec('SET ROLE service_role');
  await post('/admin/discovery/place/'+newPlace+'/visit-review','admin',{...c.visit,command:key(95108),place:newPlace,receipt:'next-gallery',channels:[],
    available_from_s:clock+250,duration_s:180,booking_service:{kind:'transport',issuer:'fixture-shuttle',occurrence:'museum-arrival',
      movement:{end_place:place,end_revision:c.stamp,mode:'transit',travel_seconds:150,walking:0}}});
  await post(c.layoutPath,'host',{id:nextLayout,replaces:c.request.layout,trail_version:c.stamp,places:[newPlace,c.second]});
  const version=key(95110);
  await issue(second,nextLayout,first,key(95109),version);
  const target=c.ownerPath+'/terms?context='+c.session+'&kind=place&item='+place;
  const details=await get(target,token);
  assert.equal(details.status,200,details.raw);
  const {replaces,currency,price_minor,fare_minor,source_revision,quote}=details.body;
  assert.notEqual(quote,priorQuote);
  const extra=key(95111),path=c.ownerPath+'/'+extra;
  await post(c.ownerPath,token,{request:extra,replaces,context:c.session,kind:'place',item:place,
    attendees:[host,viewer],shares:{[viewer]:150},currency,price_minor,fare_minor,source_revision,quote});
  for(const who of [token,'host']) await post(path,who,{action:'share',expected:0,
    facts:{...c.facts,goals}});
  const mine=(await get(path,token)).body;
  await post(path,token,{action:'approve_amount',expected:mine.revision,generation:mine.generation,
    currency,amount_minor:mine.my_amount_minor});
  const readVersion=(selected:string)=>readTrailFundedOptions({actor:viewer,device:c.device,item:c.trail,version:selected,now:c.now},owners,()=>c.now);
  const read=()=>readVersion(version);
  assert.equal((await db.query<{blocked:boolean}>(
    "SELECT NOT has_table_privilege('service_role','trail_fare_bookings','SELECT') blocked")).rows[0]?.blocked,true);
  for(const [actor,device] of [[host,c.device],[viewer,key(95115)]] as const) {
    assert.equal(await readTrailFundedOptions({actor,device,item:c.trail,version,now:c.now},owners,()=>c.now),null);
  }
  const snapshot=await read();
  assert.ok(snapshot,'missing current group review');
  assert.deepEqual(snapshot.visits.map(v=>[v.id,v.quote,v.starts]),[[place,quote,[clock+450]]]);
  assert.equal(snapshot.exposure[viewer]?.USD,150);
  assert.deepEqual(snapshot.credits.map(x=>[x.quote,x.receipt,x.line,x.amount]),[[quote,ticket.receipt,3,150]]);
  // The second Trail ends its first service at the museum. The already
  // booked visit fits there exactly, without changing the next paid leg.
  const compare=async(selected:string,over:boolean)=>{
    const refresh=async()=> (await db.query<{job:Record<string,unknown>}>(
      'SELECT ready_whole_trail($1,$2,$3,$4,$5,true,true) job',[viewer,c.device,c.trail,selected,c.now])).rows[0]?.job;
    const job=await refresh();
    assert.ok(job);
    const evidence=await readVersion(selected);
    assert.deepEqual(evidence?.credits,snapshot.credits);
    assert.deepEqual(evidence?.exposure,snapshot.exposure);
    const result=await shadowReplanReviewedTrip(job,c.now,{read:()=>readVersion(selected),refresh,clock:()=>c.now});
    if(process.env.TRIPS_LINKED_EXPORT) writeFileSync(process.env.TRIPS_LINKED_EXPORT+'-'+snapshot.scope.surface+
      (over?'-over':'')+'.json',JSON.stringify({job,now:c.now,snapshot:evidence,result}));
    assert.ok('status' in result && result.complete,JSON.stringify(result));
    assert.equal(result.status,over?'INFEASIBLE':'OPTIMAL');
    assert.deepEqual(result.optional,over?[]:[place]);
  };
  await compare(version,false);
  await db.exec('SAVEPOINT one_over');
  try {
    const next=key(95118);
    await issue(key(95116),nextLayout,second,key(95117),next,591);
    assert.equal(await read(),null);
    await compare(next,true);
  } finally {await db.exec('ROLLBACK TO SAVEPOINT one_over; RELEASE SAVEPOINT one_over');}
  const ledger=async()=>{
    return (await db.query(`SELECT payment->'native' shares,payment->'instructions' instructions FROM
      (SELECT trail_fare_instruction($1,$2,NULL,'budget','{}') payment) current_state`,[viewer,c.trip])).rows;
  };
  const before=await ledger();
  assert.equal((before[0]?.shares as unknown[])?.length,1);
  assert.deepEqual(before[0]?.instructions,[]);
  assert.equal(JSON.stringify(snapshot).includes(priorQuote),false);
  assert.equal(JSON.stringify(snapshot).includes(ticket.booking),false);
  // Only the fixture owner can introduce a broken historical association.
  // Every case keeps the same public source, clock, amount and service issuer.
  for (const [label,statement] of [
    ['service digest', "UPDATE trail_fare_bookings SET invoice=jsonb_set(invoice,'{quote_digest}',to_jsonb(repeat('0',64)))"],
    ['payer allocation', "UPDATE trail_fare_bookings SET invoice=jsonb_set(invoice,'{shares}','{}')"],
    ['different occurrence', "UPDATE trail_itinerary_requests SET binding=jsonb_set(binding,'{stops,0,booking_service,occurrence}',to_jsonb('other'::text)) WHERE id='"+first+"'"],
    ['missing original quote', "UPDATE trail_fare_bookings SET quote_id='"+key(95113)+"'"],
    ['another invoice', "INSERT INTO trail_fare_bookings SELECT issuer,'duplicate',binding,'"+key(95112)+"',line_index,trip_id,invoice,NULL FROM trail_fare_bookings"],
  ] as const) {
    await db.exec('SAVEPOINT changed_proof; RESET ROLE');
    try {
      await db.exec(statement);
      await db.exec('SET ROLE service_role');
      assert.equal(await read(),null,label);
    } finally {await db.exec('ROLLBACK TO SAVEPOINT changed_proof; RELEASE SAVEPOINT changed_proof');}
  }
  available=false;
  assert.equal(await read(),null);
  available=true;
  assert.deepEqual(await read(),snapshot);
  await post(path,token,{action:'withdraw_amount',expected:(await get(path,token)).body.revision});
  assert.equal(await read(),undefined);
  assert.deepEqual(await ledger(),before);
}

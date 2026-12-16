import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import type {TrailFareOwners} from '../../services/payments/trailFareAuthority.js';
import {createFakePaymentProvider} from '../../services/payments/FakePaymentProvider.js';
import {buildCharge, fakeTax, LOCAL_ENV} from './paymentFixtures.js';
import {createMemoryStore} from './memoryBookingPayments.js';
import {paymentLedgerAdapter} from '../../services/payments/bookingPayments/ledgerAdapter.js';
import {processPaymentWebhook} from '../../services/payments/bookingPayments/webhookProcessor.js';

type Head={version:string;quote:string;generation:number;revision:number};
type DB={
  query<T extends Record<string,unknown>=Record<string,unknown>>(sql:string,args?:unknown[]):Promise<{rows:T[]}>;
  exec(sql:string):Promise<unknown>;
};
type Context={
  db:DB;key:(i:number)=>string;clock:number;returnBy:number;stamp:string;ids:string[];
  origin:string;place:string;second:string;plan:string;layout:string;context:string;previous:string;
  layoutPath:string;base:string;visit:object;headers:Record<string,string>;personal:object;
  trip:string;viewer:string;companion:string;sponsor:string;organizer:string;privateKey:string;personalPlan:string;
  post:(path:string,token:string,body:object,status?:number,headers?:Record<string,string>)=>Promise<any>;
  get:(path:string,token:string)=>Promise<{status:number;body:any;raw:string;cacheControl:string|null}>;
  compass:(id:string,head:Head)=>string;
  compare:(head:Omit<Head,'revision'>,label:string,status:string)=>Promise<void>;
  useOwners:(owners:TrailFareOwners)=>void;
};

// Run inside the existing moving-service fixture with its independently
// published private quote and overnight reservations. New rows are rolled back.
export async function bookedTrailDay(c:Context) {
  const {db,key,clock,returnBy,stamp,origin,place,second,plan,layout,post,get,viewer,companion,sponsor,organizer}=c;
  const request=key(9800),version=key(9801),quote=key(9802),nextLayout=key(9803);
  const third=key(9804),thirdStop=key(9805),station=key(9806);
  const stops=[c.ids[1]!,c.ids[2]!,thirdStop];
  const places=[place,second,third],destination=[origin,station,third];
  const both=[viewer,companion].sort(),solo=[viewer],parties=[both,solo,both];
  const services=['flight','transport','stay'].map((kind,i)=>({
    kind,issuer:'fixture-'+kind,occurrence:'booked-'+kind,
    ...(i===2?{}:{movement:{end_place:destination[i],end_revision:stamp,mode:'transit',travel_seconds:180,walking:25}}),
  }));
  await db.exec('RESET ROLE');
  await db.query("INSERT INTO places(id,name,city,status,updated_at) VALUES ($1,'Hotel','Tokyo','active',$3),($2,'Rail terminal','Tokyo','active',$3)",[third,station,stamp]);
  await db.query('UPDATE route_stops SET order_index=4 WHERE id=$1',[c.ids[3]]);
  await db.query("INSERT INTO route_stops(id,route_plan_id,source_type,source_id,updated_at,order_index,planned_arrival_time) VALUES ($1,$2,'place',$3,$4,3,to_timestamp($5))",
    [thirdStop,plan,third,stamp,clock+1650]);
  await db.exec('SET ROLE service_role');
  const revisions=[2,3,1];
  for (const [i,service] of services.entries()) {
    await post('/admin/discovery/place/'+places[i]+'/visit-review','admin',{
      ...c.visit,command:key(9810+i),revision:revisions[i],place:places[i],receipt:'source-'+service.kind,
      channels:i===2?['nearby']:[],booking_service:service,party:parties[i]!.length,available_until_s:clock+2100});
  }
  await post(c.layoutPath,'host',{id:nextLayout,replaces:layout,trail_version:stamp,places});
  await post(c.base,organizer,{id:request,replaces:c.previous,layout:nextLayout,context:c.context,plan,
    attendees:both,payers:[viewer,companion,sponsor],stop_attendees:parties,leg_passengers:[both,solo,solo,both]});
  const chain=[c.ids[0],...stops,c.ids[3]];
  const pairs:[number,number,string[]][]=[[0,1,both],[1,2,solo],[2,3,solo],[3,4,both],[1,3,[companion]]];
  const legs=pairs.map(([a,b,passengers],i)=>{
    const from=a,to=b;
    return {from_stop:chain[from],to_stop:chain[to],from_place:[origin,...destination][from],to_place:[origin,...places,origin][to],
      passengers,party:passengers.length,capacity:2,seconds:120,walking:0,observed:clock-5,until:clock+600,
      depart_from:clock+[90,750,1350,1950][from]!,depart_until:clock+[0,451,1051,1651,2201][to]!,
      mode:'transit',provider:'fixture-transit',currency:'USD',fare:0,access:{},receipt:'transfer-'+i};
  });
  const quotePath='/route-plans/'+plan+'/trail-quotes';
  await post(quotePath,organizer,{id:quote,replaces:null,request,legs},200,c.headers);
  const path=c.base+'/'+request;
  await post(path+'/allocations',organizer,{id:version,quote,replaces:null,
    allocations:[{[viewer]:150},{[sponsor]:150},{[viewer]:150},{},{},{},{},{}]});
  const roles=[{token:organizer,id:viewer,total:300},{token:'host',id:companion,total:45},{token:'admin',id:sponsor,total:150}];
  const detour={budget_minor:145,reserve_minor:100,private_walks:[c.privateKey],commitments:[
    {id:'private-pickup',place:origin,end_place:second,start:clock+750,end:clock+860,travel_seconds:110},
    {id:'private-checkpoint',place:origin,start:clock+885,end:clock+910}]};
  const detail=async(token:string)=>{
    const response=await get(path,token);
    assert.equal(response.status,200,response.raw);
    return response.body;
  };
  const respond=async(token:string,body:object)=>{
    const {revision}=await detail(token);
    return post(path+'/responses',token,{version,expected:revision,...body});
  };
  for (const {token} of roles) await respond(token,{action:'share',facts:{...c.personal,deadline:returnBy,
    stop_coverage:[{food:1},{food:1},{food:1}],...(token==='host'?detour:{})}});
  const approve=async()=>{
    for(const {token,total} of roles) {
      const mine=await detail(token);
      assert.equal(mine.my_amount,total);
      const terms={generation:mine.generation,quote};
      if(mine.attending) await respond(token,{...terms,action:'approve_attendance'});
      await respond(token,{...terms,action:'approve_payment',amount:total,currency:'USD'});
    }
    return {version,quote,generation:(await detail(organizer)).generation};
  };
  const head=await approve();
  await c.compare(head,'booked-private-day','FEASIBLE');
  const endpoints=await Promise.all(roles.map(async({token})=>c.compass(request,await detail(token))));
  const preview=async(i:number)=>{
    const response=await get(endpoints[i]!,roles[i]!.token);
    assert.equal(response.status,200,response.raw);
    assert.equal(response.cacheControl,'private, no-store');
    assert.doesNotMatch(response.raw,/private-pickup|private-checkpoint|private-return-only|native-ticket-|source-(flight|stay|transport)/);
    assert.equal(response.raw.includes(c.privateKey),false);
    return response.body;
  };
  assert.equal((await get(endpoints[0]!,'wl')).status,403);
  const payments=createFakePaymentProvider({env:LOCAL_ENV});
  const settlement={processor:payments.id,chargeModel:'platform',recipientRef:null,recipientCountry:null};
  const tickets=services.map((service,i)=>{
    const start=clock+450+600*i,payer=i===1?sponsor:viewer;
    return {locator:{trip:c.trip,request,quote,line:legs.length+i,receipt:'source-'+service.kind},issuer:service.issuer,
      terms:{service,stop:stops[i],place:places[i],start,end:start+300,currency:'USD',price:150,passengers:parties[i],
        source_revision:revisions[i],source_receipt:'source-'+service.kind},
      booking:'booking-'+service.kind,receipt:'native-ticket-'+service.kind,settlement,state:'confirmed',valid_until:clock+500,
      billing:{currency:'USD',amount_minor:150,shares:{[payer]:150}}};
  });
  const privateContext=await db.query<{v:{lines:{line:number;locator:{receipt:string};terms:Record<string,unknown>}[]}}>(
    'SELECT trail_fare_context($1,$2,$3) v',[companion,c.trip,request]);
  const invoice=privateContext.rows[0]!.v.lines.find(l=>l.locator.receipt==='private-return-only')!;
  assert.ok(invoice.line>=1000);
  assert.deepEqual(invoice.terms.passengers,[companion]);
  assert.equal(invoice.terms.from_place,second);
  assert.equal(invoice.terms.to_place,origin);
  assert.equal(invoice.terms.firm_return,returnBy);
  const ride={locator:invoice.locator,issuer:'fixture-transit',terms:invoice.terms,booking:'ride-connection',receipt:'native-ticket-private',
    settlement,state:'confirmed',valid_until:clock+500,billing:{currency:'USD',amount_minor:45,shares:{[companion]:45}}};
  const issued=[...tickets,ride];
  let unavailable='', correction:unknown;
  const owners:TrailFareOwners={payments,carriers:new Map(issued.map(ticket=>[ticket.issuer,{
    lookup:async(ref:unknown)=>{
      assert.deepEqual(ref,ticket.locator);
      return ticket.issuer===unavailable ? correction??null : ticket;
    },
  }]))};
  c.useOwners(owners);
  for(const i of [0,1,2]) {
    const view=await preview(i);
    assert.equal(view.proposed_total,roles[i]!.total);
    assert.equal(view.departure_ready,false);
    assert.equal(view.stops.length,[3,2,1][i]);
    assert.equal(view.legs.length,[4,3,0][i]);
    if(i===1) {
      assert.equal(view.private_walks[0].fare,45);
      assert.equal(view.legs[1].from_place,origin);
      assert.equal(view.legs[1].to_place,third);
    } else assert.equal(view.private_walks,undefined);
  }
  const funding={...head,currency:'USD'};
  assert.equal((await post(path+'/funding',organizer,funding)).reserved,true);
  assert.equal((await post(path+'/funding',organizer,funding)).reserved,true);
  const fares=path+'/fare-payments';
  const instructions:string[]=[];
  for(const [i,ticket] of issued.entries()) {
    const token=i===3?'host':i===1?'admin':organizer;
    const line=i===3?invoice.line:legs.length+i;
    const offers=(await get(fares,token)).body.offers;
    const offer=offers.find((item:{line:number})=>item.line===line);
    assert.ok(offer?.token,'expected a verified fare for '+ticket.issuer);
    const authorization={action:'authorize',line,token:offer.token};
    const {instruction}=await post(fares,token,authorization);
    assert.equal((await post(fares,token,authorization)).instruction,instruction);
    instructions.push(instruction);
    const {idempotencyKey,reference,payerProfileId,capture,...pricing}=await buildCharge({
      key:'booked-'+i,recipientRef:null,serviceMinor:i===3?41:136,chargeModel:'platform'});
    assert.equal(pricing.amount.amountMinor,ticket.billing.amount_minor);
    c.useOwners({...owners,checkout:async()=>({pricing,paymentMethodRef:'pm'})});
    assert.equal((await post(fares,token,{action:'place_hold',instruction})).state,'held');
    // Exercise only the Trips side here. The paired worker test uses the
    // Payments proposal to produce this marker on an actual dispatch claim.
    if(i===0) {
      await db.exec('SAVEPOINT pending_review_capture');
      try {
        await db.exec('RESET ROLE; ALTER TABLE public.trail_fare_instructions ADD COLUMN IF NOT EXISTS capture_claimed_at timestamptz');
        const proposal=(suffix:string)=>readFileSync(new URL(
          '../db/proposals/trail_review_withdrawal'+suffix+'.sql',import.meta.url),'utf8');
        const definition=async()=> (await db.query(`SELECT pg_get_functiondef(oid) AS body,proacl::text AS grants
          FROM pg_proc WHERE oid='public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)'::regprocedure`)).rows;
        const before=await definition();
        await db.exec(proposal(''));
        await db.query('UPDATE public.trail_fare_instructions SET capture_claimed_at=now() WHERE id=$1',[instruction]);
        await db.exec('SET ROLE service_role');
        const mine=await detail(token);
        assert.equal(mine.payment_approved,true);
        const terms={version,quote,expected:mine.revision,generation:mine.generation};
        for(const action of ['withdraw_payment','decline_payment','withdraw_payment']) {
          await post(path+'/responses',token,{action,...terms},409);
          assert.deepEqual(await detail(token),mine);
        }
        await post(path+'/responses','wl',{action:'withdraw_payment',...terms},403);
        await respond('admin',{action:'withdraw_payment',quote,generation:mine.generation});
        assert.equal((await detail('admin')).payment_decision,'withdraw_payment');
        assert.equal((await detail(token)).payment_approved,true);
        await db.exec('RESET ROLE');
        await db.exec(proposal('.rollback'));
        assert.deepEqual(await definition(),before);
      } finally {
        await db.exec('ROLLBACK TO SAVEPOINT pending_review_capture; RELEASE SAVEPOINT pending_review_capture');
      }
    }
    assert.equal((await post(fares,token,{action:'capture',instruction})).state,'captured');
  }
  c.useOwners(owners);
  assert.equal(new Set(instructions).size,4);
  assert.equal((await preview(1)).departure_ready,false,'capture without a central receipt');
  const ledger=paymentLedgerAdapter({rpc:async(name:string,args:{p:unknown})=>{
    assert.ok(['payment_account_ensure','payment_post_transaction'].includes(name));
    return {data:(await db.query<{v:unknown}>(`SELECT public.${name}($1::jsonb) v`,[JSON.stringify(args.p)])).rows[0]!.v,error:null};
  }});
  let counter=9900;
  const hooks={provider:payments,tax:fakeTax(),store:createMemoryStore(),ledger,newId:()=>key(++counter),now:()=>new Date(clock*1000),
    paymentsOperational:()=>({operational:false,reason:'fixture'}),bookingParties:async()=>{throw new Error('Unexpected booking read');},
    personVerified:async()=>('unreadable' as const)};
  for(const delivery of payments.control.webhooks.deliver()) {
    assert.equal((await processPaymentWebhook(hooks,delivery)).httpStatus,200);
    assert.equal((await processPaymentWebhook(hooks,delivery)).httpStatus,200);
  }
  const history=async()=>{
    await db.exec('RESET ROLE');
    try {
      const services=await db.query('SELECT booking,receipt FROM trail_service_observations WHERE version=$1 ORDER BY stop',[version]);
      const amounts=await db.query<{minor:number}>(`SELECT j.cause_id,j.original_amount_minor::int AS minor
        FROM payment_transactions j WHERE j.scope='trail_fare' AND j.kind='capture'
        AND j.cause_id=ANY($1::text[]) ORDER BY minor,j.cause_id`,[instructions]);
      assert.equal(services.rows.length,3);
      assert.deepEqual(amounts.rows.map(row=>row.minor),[45,150,150,150]);
      return {receipts:services.rows,amounts:amounts.rows};
    } finally {await db.exec('SET ROLE service_role');}
  };
  const original=await history();
  await c.compare(head,'booked-verified-return','FEASIBLE');
  for(const i of [0,1,2]) {
    const view=await preview(i);
    assert.equal(view.departure_ready,i!==2,JSON.stringify({role:i,booking:view.commitment,funding:view.funding,budget:view.fare_budget}));
    if(i!==2) assert.deepEqual([view.commitment,view.funding],['confirmed','confirmed']);
  }
  // Neither an outage nor a substitution can update the original contract.
  for (const [i,ticket] of issued.entries()) {
    unavailable=ticket.issuer;
    assert.equal((await preview(0)).departure_ready,false,'missing '+ticket.issuer);
    correction={...ticket,receipt:'changed-ticket-'+i};
    assert.equal((await preview(1)).departure_ready,false,'changed '+ticket.issuer);
    unavailable='';
    correction=undefined;
    assert.deepEqual(await history(),original);
  }
  assert.equal((await preview(1)).departure_ready,true);
  for(const [label,budget_minor,deadline] of [
    ['booked-private-fare-short',144,returnBy],['booked-private-return-short',145,returnBy-1],
  ] as const) {
    await db.exec('SAVEPOINT changed_private_limit');
    try {
      const facts=(await detail('host')).my_facts;
      await respond('host',{action:'share',facts:{...facts,budget_minor,deadline}});
      const current=await approve();
      await c.compare(current,label,'NEEDS_INFORMATION');
      const changed=await get(c.compass(request,await detail('host')),'host');
      assert.equal(changed.status,200,changed.raw);
      assert.equal(changed.body.departure_ready,false);
      assert.deepEqual(await history(),original);
    } finally {await db.exec('ROLLBACK TO SAVEPOINT changed_private_limit; RELEASE SAVEPOINT changed_private_limit');}
  }
  for(const change of ['permission','connection','withdrawal']) {
    await db.exec('SAVEPOINT interrupt_booked_day');
    try {
      if(change==='permission') {
        await db.exec('RESET ROLE');
        await db.query("UPDATE trip_members SET permissions=$1 WHERE user_id=$2",[{access:'retained_record_only'},companion]);
        await db.exec('SET ROLE service_role');
        const lost=await get(endpoints[1]!,'host');
        // The actor belonged to the reviewed version. Membership change retires
        // the entire review (409). An outsider never held the review (403).
        assert.equal(lost.status,409);
        assert.equal((await get(endpoints[0]!,organizer)).status,409);
        assert.equal((await get(endpoints[2]!,'admin')).status,409);
        assert.doesNotMatch(lost.raw,/private_walks|departure_ready|proposed_total|private-return-only/);
      } else if(change==='connection') {
        await db.exec('RESET ROLE');
        await db.query("UPDATE route_plans SET updated_at=updated_at+interval '1 second' WHERE id=$1",[c.personalPlan]);
        await db.exec('SET ROLE service_role');
        const group=await preview(0);
        assert.equal(group.departure_ready,false);
        assert.equal(group.private_connection_unavailable,undefined);
        assert.equal((await preview(2)).private_connection_unavailable,undefined);
        const changed=await preview(1);
        assert.equal(changed.private_connection_unavailable,true);
        assert.equal(changed.departure_ready,false);
        assert.deepEqual(changed.private_walks,[]);
      } else {
        const facts=(await detail('host')).my_facts;
        await respond('host',{action:'share',facts:{...facts,private_walks:[]}});
        for(const [i,role] of roles.entries()) {
          const previous=await get(endpoints[i]!,role.token);
          assert.equal(previous.status,409);
          const next=await detail(role.token);
          assert.equal(next.payment_approved,false);
          const result=await get(c.compass(request,next),role.token);
          assert.equal(result.status,200,result.raw);
          assert.equal(result.body.departure_ready,false);
        }
      }
      assert.deepEqual(await history(),original);
    } finally {await db.exec('ROLLBACK TO SAVEPOINT interrupt_booked_day; RELEASE SAVEPOINT interrupt_booked_day');}
  }
}

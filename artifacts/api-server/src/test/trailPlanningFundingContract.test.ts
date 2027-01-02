/**
 * The read-only funding contract the planner consumes (planningFundingView).
 *
 * Codex owns combination search and the final itinerary evaluation; Payments
 * owns what money a payer has and which funded lines may be credited. For each
 * payer and currency this pins: limit, protected reserve, exposure already
 * carried, holds elsewhere, the exact funded lines the selected alternative may
 * credit (receipt identity and freshness), and remaining headroom, with other
 * private currency limits reported separately and never offset.
 *
 * Fixtures only (local PostgREST-shaped fetch stub, fixed clock). No database,
 * provider or network. The contract must never initiate a hold or charge: every
 * call is a read RPC, and the payment provider is a trap that fails on use.
 */
import assert from 'node:assert/strict';
import {it} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {_setTestServiceClient} from '../lib/supabase.js';
import {planningFundingView} from '../services/payments/trailFareAuthority.js';

const READS=new Set(['trail_fare_instruction','trail_fare_context','trail_other_reservations','trail_service_evidence']);
const now=1800080100;

function world(payer=randomUUID()) {
  const scope={actor:payer,target:randomUUID(),request_id:randomUUID()};
  const review={version:randomUUID(),quote:randomUUID(),generation:3,currency:'USD',my_amount:60,
    my_facts:{budget_minor:100,reserve_minor:20,currency_limits:{JPY:{budget_minor:2500,reserve_minor:100}}}};
  const locator={trip:scope.target,request:scope.request_id,quote:review.quote,line:0,receipt:'source-v3'};
  const allocation={trip_id:scope.target,payer:scope.actor,quote_digest:'a'.repeat(64),revision_digest:'b'.repeat(64),
    currency:'USD',amount_minor:60};
  const terms={service:{kind:'activity',issuer:'fixture',occurrence:'slot'},stop:randomUUID(),place:randomUUID(),
    start:now+50,end:now+100,currency:'USD',price:60,passengers:[scope.actor],source_revision:3,source_receipt:locator.receipt};
  const shares={[scope.actor]:60};
  const context={request:scope.request_id,version:review.version,quote:review.quote,generation:3,revision:2,
    valid_until:now+100,can_authorize:true,lines:[{provider:'fixture',line:0,locator,terms,allocation,shares}]};
  const settlement={processor:'fake',chargeModel:'platform',recipientRef:null,recipientCountry:null};
  const original={booking:'paid-A',native_receipt:'paid-A-receipt',settlement,locator:{...locator}};
  const native={...original,version:review.version,currency:'USD',amount:60,canceled:false,provider:'fixture',
    quote_digest:allocation.quote_digest,revision_digest:allocation.revision_digest};
  const instruction={id:randomUUID(),request:scope.request_id,version:review.version,quote:review.quote,line:0,provider:'fixture',
    amount:60,currency:'USD',until:now+100,created_at:new Date(now*1000).toISOString(),native_canceled:false,
    last_verified:null,void_requested:false,withdrawn:false,claimed:false,intent:null,
    binding:{...allocation,...original,native_amount_minor:60,issuer:'fixture'}};
  // An unrelated earlier JPY booking of the same payer: always charged, never credited.
  const unrelated={canceled:false,provider:'fixture-carrier',booking:'unrelated',native_receipt:'original',settlement,
    version:randomUUID(),locator:{trip:scope.target,request:randomUUID(),quote:randomUUID(),line:0,receipt:'earlier-quote'},
    currency:'JPY',amount:400,quote_digest:'c'.repeat(64),revision_digest:'d'.repeat(64)};
  const receipt={locator,terms,issuer:'fixture',booking:original.booking,receipt:original.native_receipt,
    settlement,billing:{currency:'USD',amount_minor:60,shares},valid_until:now+90,state:'confirmed'};
  return {scope,review,context,native,instruction,unrelated,receipt};
}

type World=ReturnType<typeof world>;
function serve(t:any,w:World,snapshot:{native:unknown[];instructions:unknown[]},calls:string[]) {
  const client=createClient('http://127.0.0.1:1','fixture',{auth:{persistSession:false,autoRefreshToken:false},
    global:{fetch:async(url,init)=>{
      const args=JSON.parse(String(init?.body)), fn=String(url).split('/').pop()!;
      calls.push(fn);
      assert.ok(String(init?.method??'POST')==='POST' && READS.has(fn),`only read RPCs: ${fn}`);
      assert.equal(args.actor,w.scope.actor);
      if(fn==='trail_fare_instruction') {assert.equal(args.op,'budget');return Response.json(snapshot);}
      if(fn==='trail_fare_context') return Response.json(w.context);
      if(fn==='trail_other_reservations') return Response.json(args.c==='JPY'?'50':'0');
      return Response.json({known:'0',selected:'0'});
    }}});
  _setTestServiceClient(client);
  t.after(()=>_setTestServiceClient(null));
}
// The provider is never touched by a planning read: any method call fails the test.
const trap=new Proxy({id:'fake'},{get:(o:any,k)=>k in o?o[k]:()=>{throw new Error(`planning used the payment provider: ${String(k)}`);}});
function owners(w:World,lookup:()=>Promise<unknown>=async()=>w.receipt,cancellation?:()=>Promise<unknown>) {
  return {carriers:new Map([['fixture',{lookup,...(cancellation?{readCancellation:cancellation}:{})}]]),payments:trap as any};
}

it('reports limit, reserve, exposure and the one creditable funded line with its receipt and freshness',async t=>{
  t.mock.method(Date,'now',()=>now*1000);
  const w=world(), calls:string[]=[];
  serve(t,w,{native:[w.unrelated],instructions:[w.instruction]},calls);
  const view=await planningFundingView(w.scope,w.review,owners(w));
  assert.deepEqual(view,{read_only:true,payer:w.scope.actor,trip:w.scope.target,request:w.scope.request_id,
    version:w.review.version,quote:w.review.quote,generation:3,currency:'USD',limit_minor:'100',reserve_minor:'20',
    planned_minor:'60',existing_exposure_minor:'60',party_reserved_minor:'0',selected_credit_minor:'60',remaining_minor:'20',
    // valid_until is the earlier of the approval (now+100) and the carrier receipt (now+90).
    credited_lines:[{line:0,source:'instruction',issuer:'fixture',booking:'paid-A',receipt:'paid-A-receipt',
      currency:'USD',amount_minor:'60',valid_until:now+90}],
    // The unrelated JPY booking stays charged against the JPY limit: 2500-100-(400+50 held elsewhere).
    other_currencies:[{currency:'JPY',remaining_minor:'1950'}]});
  assert.ok(calls.every(fn=>READS.has(fn)));
});

it('credits a line once when an instruction and the carrier record both name the same receipt',async t=>{
  t.mock.method(Date,'now',()=>now*1000);
  const w=world();
  serve(t,w,{native:[w.native],instructions:[w.instruction]},[]);
  const view=(await planningFundingView(w.scope,w.review,owners(w)))!;
  assert.equal(view.credited_lines.length,1);
  assert.equal(view.selected_credit_minor,'60');
  // (The budget snapshot never returns both rows for one receipt; native rows are
  // the ones without an instruction. The fixture forces it to prove the single credit.)
});

it('credits nothing to an omitted alternative and keeps its obligation charged',async t=>{
  t.mock.method(Date,'now',()=>now*1000);
  const w=world();
  serve(t,w,{native:[],instructions:[w.instruction]},[]);
  const omitted={...w.review,version:randomUUID(),quote:randomUUID(),my_amount:40};
  const view=(await planningFundingView(w.scope,omitted,owners(w)))!;
  assert.deepEqual(view.credited_lines,[]);
  assert.equal(view.selected_credit_minor,'0');
  assert.equal(view.existing_exposure_minor,'60');
  assert.equal(view.remaining_minor,'-20');
});

for(const [label,change] of [
  ['stale evidence (the receipt expired)',(w:World)=>({lookup:async()=>({...w.receipt,valid_until:now})})],
  ['revoked evidence (the carrier reports a cancellation)',(w:World)=>({cancellation:async()=>({canceled:true})})],
  ['uncertain evidence (the carrier read fails)',()=>({lookup:async()=>{throw new Error('carrier unavailable');}})],
  ['ambiguous evidence (a different payer share)',(w:World)=>({lookup:async()=>({...w.receipt,billing:{...w.receipt.billing,shares:{[randomUUID()]:60}}})})],
  ['a superseded approval generation',(w:World)=>{w.context.generation++;return {};}],
] as const) {
  it(`rejects ${label}: no credit, the obligation stays`,async t=>{
    t.mock.method(Date,'now',()=>now*1000);
    const w=world();
    serve(t,w,{native:[],instructions:[w.instruction]},[]);
    const c:any=change(w);
    const view=(await planningFundingView(w.scope,w.review,owners(w,c.lookup,c.cancellation)))!;
    assert.deepEqual(view.credited_lines,[]);
    assert.equal(view.selected_credit_minor,'0');
    assert.equal(view.existing_exposure_minor,'60');
  });
}

it('keeps each payer to their own lines and returns null without the payer’s reviewed limit',async t=>{
  t.mock.method(Date,'now',()=>now*1000);
  const w=world();
  serve(t,w,{native:[],instructions:[w.instruction]},[]);
  assert.equal(await planningFundingView(w.scope,{...w.review,my_facts:null},owners(w)),null);
  // The same funded line, read for a co-traveller, is not theirs to credit.
  const other=randomUUID();
  const w2={...w,scope:{...w.scope,actor:other}};
  serve(t,w2,{native:[],instructions:[w.instruction]},[]);
  const view=(await planningFundingView(w2.scope,w.review,owners(w)))!;
  assert.equal(view.payer,other);
  assert.deepEqual(view.credited_lines,[]);
});

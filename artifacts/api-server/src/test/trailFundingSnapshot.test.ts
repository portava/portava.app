/**
 * PAY · the read-only funding snapshot that Trips compares optional visits against.
 *
 * Payments supplies, for every participant and currency of one reviewed whole Trail,
 * the current commitments, the reserves held for other reviews, and the paid receipt
 * lines that fund exactly one reviewed visit. The Trips reader adds its own reviewed
 * visits. The synthetic example is checked by the packaged Trips worker itself.
 *
 * The store double answers only the five reads. Any other call is a write and fails
 * the test, so the snapshot provably records, reserves, captures and refunds nothing.
 *
 * Run: node --import tsx/esm --test src/test/trailFundingSnapshot.test.ts
 * Rewrite the example: FUNDING_SNAPSHOT_EXAMPLE=write (then review the diff).
 */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {describe,it,type TestContext} from 'node:test';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {createClient} from '@supabase/supabase-js';
import {_setTestServiceClient} from '../lib/supabase.js';
import {shadowReplanReviewedTrip} from '../lib/masterRanking/tripsHandoff.js';
import {FUNDING_SNAPSHOT_PASSES,decideFare,fareHistory,planFareChargeback,recordFareDispute,recoverFareChargebacks,personalFareExposure,readTrailFundingSnapshot,type FundingVisit,type TrailFareOwners,
  type TrailFundingSnapshot} from '../services/payments/trailFareAuthority.js';
import {planChargebackRecovery,recoverTrailChargebacks} from '../scripts/lib/trailChargebackRecoveryCore.ts';
import {intentHandle,type PaymentProvider} from '../services/payments/PaymentProvider.js';
import {createFakePaymentProvider} from '../services/payments/FakePaymentProvider.js';
import {rankingDigest} from '../lib/masterRanking/rank.js';
import {processPaymentWebhook} from '../services/payments/bookingPayments/webhookProcessor.js';
import type {PaymentSliceDeps} from '../services/payments/bookingPayments/deps.js';
import {createMemoryLedger,createMemoryStore} from './helpers/memoryBookingPayments.js';
import {LOCAL_ENV,buildCharge,okValue} from './helpers/paymentFixtures.js';

const fixture=JSON.parse(readFileSync(new URL('./fixtures/trailThreeStopDeparture.json',import.meta.url),'utf8'));
const now:number=fixture.now;
const [A,B,C]=(fixture.job.people as {id:string}[]).map(p=>p.id) as [string,string,string];
const exampleFile=new URL('./fixtures/trailFundingSnapshot.example.json',import.meta.url);
// Receipts bought under another request of the same trip, one quote per visit.
const OTHER_REQUEST='b2222222-2222-4222-8222-222222222201', OTHER_VERSION='b2222222-2222-4222-8222-222222222202';
const QUOTE={A:'b2222222-2222-4222-8222-2222222222a1',B:'b2222222-2222-4222-8222-2222222222b1',
  J:'b2222222-2222-4222-8222-2222222222c1',F:'b2222222-2222-4222-8222-2222222222f1',R:'b2222222-2222-4222-8222-2222222222e1'};
// Another review of the same trip whose fare A claims during a read.
const REVIEW_2={id:'R2',source_key:'review-2',source_revision:1,source_receipt:'review-2-fare',quote:QUOTE.R,starts:[now+900],costs:{}};
const BOOKED_STOP='d4444444-4444-4444-8444-444444444401';
const settlement={processor:'fake',chargeModel:'platform',recipientRef:null,recipientCountry:null};
const READS=['trail_fare_plan','trail_fare_instruction','trail_fare_context','trail_other_reservations','trail_service_evidence'];

type Visit=FundingVisit&Record<string,unknown>;
type Locator={trip:string;request:string;quote:string;line:number;receipt:string};
type Row=Record<string,any>&{id:string;binding:Record<string,any>&{locator:Locator}};
const key=(ref:Locator)=>[ref.trip,ref.request,ref.quote,ref.line,ref.receipt].join('|');
interface World {
  job:any; rows:Record<string,Row[]>; native:Record<string,Record<string,unknown>[]>;
  held:Record<string,Record<string,string>>; services:Record<string,Record<string,{known:string;selected:string}&Record<string,unknown>>>;
  receipts:Map<string,Record<string,any>>; canceled:Set<string>; intents:Map<string,Record<string,unknown>>;
  contexts:Record<string,unknown>; calls:string[]; writes:string[]; planReads:number;
  /** Payers named on the reviewed request. Anyone else cannot read the plan. */
  payers:string[];
  /** Processor and carrier calls, by method. */
  external:string[];
  onPlanRead?:(n:number,plan:any)=>void;
  /** The store's answer to trail_record_fare_dispute. */
  recordDispute?:(args:Record<string,unknown>)=>unknown;
  /** The carrier's refund authorization for a booking line, if any. */
  refundCredit?:(ref:Locator,payer:string)=>unknown;
  priorRefund?:{operation?:string|null;state:string;unsure?:boolean;rejected?:boolean};
  searchRefund?:(key:string)=>unknown;
  closeRefund?:boolean;
  /** Runs before every store read is answered. */
  onRead?:(fn:string,args:Record<string,unknown>)=>void;
  /** A one-shot barrier: the nth matching store, processor or carrier read waits for onPause before it is answered. */
  pauseAt?:(fn:string,args:Record<string,unknown>)=>boolean;
  pauseOn?:number;
  onPause?:()=>Promise<void>;
}
async function gate(w:World,fn:string,args:Record<string,unknown>) {
  if(!w.onPause || !w.pauseAt?.(fn,args) || --w.pauseOn!>0) return;
  const pause=w.onPause;
  w.onPause=undefined;
  await pause();
}

function world() {
  const job=structuredClone(fixture.job);
  job.people[0].facts.budget_minor=150;
  job.people[0].facts.reserve_minor=20;
  job.people[2].facts.currency_limits={JPY:{budget_minor:5000,reserve_minor:500}};
  for(const p of job.people) p.facts.goals.food.target=5;
  const w:World={job,rows:{},native:{},held:{[A]:{USD:'15'},[C]:{JPY:'300'}},services:{},
    receipts:new Map(),canceled:new Set(),intents:new Map(),contexts:{},calls:[],writes:[],planReads:0,
    payers:[A,C],external:[]};
  const first=job.binding.stops[0];
  const visit=(id:'A'|'B'|'J',start:number,price:Record<string,number>,payer=A):Visit=>({
    id,source_key:'source-'+id,source_revision:1,source_receipt:'visit-'+id,quote:QUOTE[id],
    place:first.place,starts:[start],duration:30,attendees:job.attendees,capacity:2,open_windows:[[start,start+30]],
    valid_until:now+120,coverage:Object.fromEntries(job.attendees.map((p:string)=>[p,{food:1}])),
    price,costs:{[payer]:price}});
  const start=first.start+first.duration;
  const visits=[visit('A',start,{USD:60}),visit('B',start+30,{USD:40})];
  // A paid 60 for visit A in full. A's 40 for visit B was captured, then 10 refunded.
  paid(w,{payer:A,visit:visits[0]!,amount:60,receipt:'paid-A',captured:60});
  paid(w,{payer:A,visit:visits[1]!,amount:40,receipt:'paid-B',captured:40,refunded:10});
  // C, a sponsor with a JPY limit, owes an unrelated ferry booked natively.
  w.native[C]=[{canceled:false,provider:'ferry',booking:'ferry-1',native_receipt:'ferry-ticket',settlement,
    locator:{trip:job.trip,request:OTHER_REQUEST,quote:QUOTE.F,line:0,receipt:'ferry-crossing'},version:OTHER_VERSION,
    currency:'JPY',amount:1200,quote_digest:'c'.repeat(64),revision_digest:'d'.repeat(64)}];
  return {w,visits,visit};
}

/** One payer instruction for a visit, its carrier receipt and (when charged) its processor intent.
 * The receipt states the visit it was bought for: its place, times, travelers and the whole bill. */
function paid(w:World,o:{payer:string;visit:FundingVisit;amount:number;receipt:string;currency?:string;line?:number;
  captured?:number;refunded?:number;credited?:number;pending?:number;until?:number;valid_until?:number;
  shares?:Record<string,number>;request?:string;version?:string}) {
  const currency=o.currency??'USD', line=o.line??0, refunded=o.refunded??0;
  const locator={trip:w.job.trip,request:o.request??OTHER_REQUEST,quote:o.visit.quote,line,receipt:o.visit.source_receipt};
  const claimed=o.captured!==undefined;
  const id=crypto.randomUUID();
  const row:Row={id,created_at:new Date(now*1000).toISOString(),request:locator.request,version:o.version??OTHER_VERSION,
    quote:locator.quote,line,provider:'museum',amount:o.amount,currency,until:o.until??now+600,
    refund_pending_minor:o.pending??0,refund_credited_minor:o.credited??refunded,last_verified:null,native_canceled:false,
    void_requested:false,withdrawn:false,claimed,disputes:[],
    intent:claimed?{processor:'fake',intentRef:'pi-'+id,chargeModel:'platform',recipientRef:null}:null,
    binding:{trip_id:w.job.trip,revision_digest:'a'.repeat(64),quote_digest:'b'.repeat(64),payer:o.payer,currency,amount_minor:o.amount,
      locator,native_amount_minor:o.amount,issuer:'museum',booking:'booking-'+o.receipt,native_receipt:o.receipt,settlement}};
  (w.rows[o.payer]??=[]).push(row);
  const start=o.visit.starts[0]!, shares=o.shares??{[o.payer]:o.amount};
  const price=Object.values(shares).reduce((sum,v)=>sum+v,0);
  w.receipts.set(key(locator),{locator:{...locator},issuer:'museum',booking:row.binding.booking,receipt:o.receipt,settlement:{...settlement},state:'confirmed',
    terms:{service:{kind:'activity',issuer:'museum',occurrence:'slot-'+o.visit.id},stop:BOOKED_STOP,
      place:o.visit.place,start,end:start+(o.visit.duration??0),currency,price,passengers:[...(o.visit.attendees??[])],
      source_revision:o.visit.source_revision,source_receipt:o.visit.source_receipt},
    billing:{currency,amount_minor:price,shares},valid_until:o.valid_until??now+300});
  if(claimed) w.intents.set('pi-'+id,{intentRef:'pi-'+id,chargeModel:'platform',recipientRef:null,
    reference:{kind:'trail_fare',id},state:'succeeded',amount:{currency,amountMinor:o.amount},capture:'manual',
    amountCapturableMinor:0,amountCapturedMinor:o.captured,amountRefundedMinor:refunded,
    updatedAt:new Date(now*1000).toISOString(),livemode:false});
  return row;
}

function install(t:TestContext,w:World) {
  t.mock.method(Date,'now',()=>now*1000);
  const client=createClient('http://127.0.0.1:1','fixture',{auth:{persistSession:false,autoRefreshToken:false},
    global:{fetch:async(url,init)=>{
      const fn=String(url).split('/').pop()!, args=JSON.parse(String(init?.body));
      w.calls.push(fn);
      w.onRead?.(fn,args);
      await gate(w,fn,args);
      if(!READS.includes(fn)) {
        w.writes.push(fn);
        // The dispatch reader records what it observed. The snapshot never may.
        if(fn==='trail_link_fare_intent') {
          const {at,captured,refunded,capturable,state}=args.observed;
          return Response.json({at,captured,refunded,capturable,state});
        }
        // A refund offer is read; a refund request reserves its credit.
        if(fn==='trail_fare_credit' && w.priorRefund) {
          return Response.json(args.p.mode==='read' ? {state:w.priorRefund.state} :
            {reserved:true,operation:args.p.operation??w.priorRefund.operation,rejected:w.priorRefund.rejected??false,unsure:w.priorRefund.unsure});
        }
        if(fn==='trail_fare_credit') return Response.json(args.p.mode==='read' ? {state:'available'} : {reserved:true});
        if(fn==='trail_fare_credit_refused') return Response.json(w.closeRefund??null);
        if(fn==='trail_record_fare_dispute') return Response.json(w.recordDispute?.(args) ?? null);
        return Response.json(null);
      }
      if(fn==='trail_fare_plan') {
        assert.deepEqual(args,{actor:args.actor,target:w.job.trip,request_id:w.job.request,version_id:w.job.version});
        if(!w.payers.includes(args.actor)) return Response.json(null);
        const plan=structuredClone(w.job);
        w.onPlanRead?.(++w.planReads,plan);
        return Response.json(plan);
      }
      if(fn==='trail_fare_instruction') {
        // The budget spans the trip; private history may name one request.
        assert.ok(args.op==='budget' ? args.request_id===null : args.op==='history',JSON.stringify(args));
        assert.deepEqual(args.p,{});
        const rows=(w.rows[args.actor]??[]).filter(r=>args.request_id===null || r.request===args.request_id);
        return Response.json({instructions:rows,native:args.op==='budget' ? w.native[args.actor]??[] : null});
      }
      if(fn==='trail_fare_context') return Response.json(w.contexts[args.actor]??{error:'forbidden'});
      assert.deepEqual([args.target,args.version_id,args.generation_id],[w.job.trip,w.job.version,w.job.generation]);
      if(fn==='trail_other_reservations') return Response.json(w.held[args.actor]?.[args.c]??'0');
      return Response.json(w.services[args.actor]?.[args.c]??{known:'0',selected:'0'});
    }}});
  _setTestServiceClient(client);
  t.after(()=>_setTestServiceClient(null));
}

function owners(w:World):TrailFareOwners {
  const museum={
    lookup:async(ref:Locator)=>{
      w.external.push('carrier.lookup');
      await gate(w,'carrier.lookup',ref);
      return structuredClone(w.receipts.get(key(ref))??null);
    },
    readCancellation:async(ref:Locator)=>{
      w.external.push('carrier.readCancellation');
      await gate(w,'carrier.readCancellation',ref);
      const r=w.receipts.get(key(ref));
      return w.canceled.has(key(ref)) && r ? {locator:ref,issuer:'museum',booking:r.booking,native_receipt:r.receipt,
        void_receipt:'void-'+r.receipt,state:'canceled',billing:'void_uncaptured',retained_minor:0} : null;
    },
    readRefundCredit:async(ref:Locator,payer:string)=>{
      w.external.push('carrier.readRefundCredit');
      return w.refundCredit?.(ref,payer) ?? null;
    }};
  const read=async(h:{intentRef:string})=>{
    w.external.push('processor.getPaymentIntent');
    await gate(w,'processor.getPaymentIntent',h);
    const s=w.intents.get(h.intentRef);
    return s ? {status:'ok',provider:'fake',value:structuredClone(s)} : {status:'unavailable',provider:'fake'};
  };
  // Every other processor method (create, confirm, capture, cancel, refund) is recorded and unavailable.
  const payments=new Proxy({},{get:(_,name)=>{
    if(name==='id') return 'fake';
    if(name==='getPaymentIntent') return read;
    w.external.push('processor.'+String(name));
    if(name==='findRefund' && w.searchRefund) return async ({requestKey}:{requestKey:string})=>w.searchRefund!(requestKey);
    return undefined;
  }}) as PaymentProvider;
  return {carriers:new Map([['museum',museum]]),payments};
}

async function snapshot(w:World,visits:readonly FundingVisit[],scope:Partial<Record<'generation'|'surface'|'actor',unknown>>={}) {
  const j=w.job;
  const result=await readTrailFundingSnapshot({actor:A,trip:j.trip,version:j.version,generation:j.generation,request:j.request,
    quote:j.quote,surface:j.binding.surface,...scope} as Parameters<typeof readTrailFundingSnapshot>[0],visits,owners(w),()=>now);
  assert.deepEqual(w.writes,[],'the snapshot is read-only');
  return result;
}
const reasons=(s:TrailFundingSnapshot|null)=>s!.withheld.map(l=>[l.visit,l.receipt,l.reason]);
const credited=(s:TrailFundingSnapshot|null)=>s!.credits.map(l=>[l.id,l.payer,l.currency,l.amount,l.receipt,l.line]);

it('exposes commitments, reserves and one creditable line per payer and currency, accepted by the Trips worker',async t=>{
  const {w,visits}=world();
  install(t,w);
  const funding=await snapshot(w,visits);
  assert.ok(funding);
  // The Trips reader returns the funding facts with its own reviewed visits.
  const terms={...funding,visits};
  if(process.env.FUNDING_SNAPSHOT_EXAMPLE==='write') writeFileSync(exampleFile,JSON.stringify({now,terms},null,2)+'\n');
  assert.deepEqual(JSON.parse(JSON.stringify(terms)),JSON.parse(readFileSync(exampleFile,'utf8')).terms);
  assert.equal(funding.complete,true);
  assert.deepEqual(funding.scope,{trip:w.job.trip,version:w.job.version,generation:3,request:w.job.request,quote:w.job.quote,surface:'pulse'});
  assert.deepEqual([funding.observed,funding.until],[now,now+60]);
  // 60 paid for A, and 30 still retained of the partly refunded 40 for B.
  assert.deepEqual(funding.commitments,{[A]:{USD:90},[B]:{USD:0},[C]:{JPY:1200,USD:0}});
  assert.deepEqual(funding.reserves,{[A]:{USD:15},[B]:{USD:0},[C]:{JPY:300,USD:0}});
  assert.deepEqual(funding.exposure,{[A]:{USD:105},[B]:{USD:0},[C]:{JPY:1500,USD:0}});
  assert.deepEqual(credited(funding),[['A',A,'USD',60,'paid-A',0]]);
  assert.deepEqual(reasons(funding),[['B','paid-B','refunded']]);

  // Limit 150, exposure 105, reserve 20: 25 is free. A's paid ticket makes A free;
  // B's 40 does not fit. Without the receipt line A does not fit either.
  const compare=(read:unknown)=>shadowReplanReviewedTrip(w.job,now,{read:async()=>read,refresh:async()=>w.job,clock:()=>now});
  const result=await compare(terms);
  assert.ok('status' in result && result.status==='OPTIMAL',JSON.stringify(result));
  assert.deepEqual(result.optional,['A']);
  const uncredited=await compare({...terms,credits:[]});
  assert.ok('status' in uncredited,JSON.stringify(uncredited));
  assert.deepEqual(uncredited.optional,[]);
  assert.ok('error' in await compare({...terms,complete:false}),'Trips refuses an incomplete snapshot');
});

it('applies the same rule as the dispatch budget in every currency',async t=>{
  const {w,visits}=world();
  install(t,w);
  const funding=(await snapshot(w,visits))!;
  const review={version:w.job.version,generation:w.job.generation,quote:w.job.quote,currency:'USD',my_amount:0};
  const scope=(actor:string)=>({actor,target:w.job.trip,request_id:w.job.request});
  const mine=await personalFareExposure(scope(A),{...review,my_facts:{budget_minor:150,reserve_minor:20}},owners(w));
  assert.equal(mine.fare_budget?.remaining_minor,String(150-20-funding.exposure[A]!.USD!));
  const sponsor=await personalFareExposure(scope(C),{...review,my_facts:{budget_minor:1100,reserve_minor:100,
    currency_limits:{JPY:{budget_minor:5000,reserve_minor:500}}}},owners(w));
  assert.deepEqual(sponsor.additional_fare_budgets,[{currency:'JPY',remaining_minor:String(5000-500-funding.exposure[C]!.JPY!)}]);
  assert.equal(sponsor.fare_budget?.remaining_minor,String(1100-100-funding.exposure[C]!.USD!));
  assert.ok(w.writes.includes('trail_link_fare_intent'),'only the dispatch reader records processor observations');
});

it('keeps an original Buddy charge that the payment records cannot establish out of every budget',async t=>{
  const {w,visits}=world();
  install(t,w);
  const held={known:'100',selected:'0',reconcile:[{booking:'e1111111-1111-4111-8111-111111111111',reason:'payment_detail_missing'}]};
  w.services[A]={USD:held};
  const funding=(await snapshot(w,visits))!;
  assert.equal(funding.complete,false);
  assert.deepEqual(funding.incomplete,['service_unreconciled']);
  const review={version:w.job.version,generation:w.job.generation,quote:w.job.quote,currency:'USD',my_amount:0};
  const scope={actor:A,target:w.job.trip,request_id:w.job.request};
  const mine=await personalFareExposure(scope,{...review,my_facts:{budget_minor:1_000_000,reserve_minor:0}},owners(w));
  assert.equal(mine.fare_budget,null);
  assert.ok('service_reconciliation_required' in mine && mine.service_reconciliation_required===true);
  w.services[A]={JPY:held};
  const limited=await personalFareExposure(scope,{...review,my_facts:{budget_minor:1_000_000,reserve_minor:0,
    currency_limits:{JPY:{budget_minor:1_000_000,reserve_minor:0}}}},owners(w));
  assert.equal(limited.fare_budget,null);
  // A store answer this reader does not know is refused, never silently dropped.
  w.services[A]={USD:{known:'0',selected:'0',released:'100'}};
  await assert.rejects(personalFareExposure(scope,{...review,my_facts:{budget_minor:1_000_000,reserve_minor:0}},owners(w)));
  await assert.rejects(snapshot(w,visits));
});

it('counts a receipt line once and withholds ambiguous or already priced lines',async t=>{
  {
    // The same carrier line registered twice credits once.
    const {w,visits}=world();
    install(t,w);
    const first=w.rows[A]![0]!;
    w.rows[A]!.push({...structuredClone(first),id:crypto.randomUUID(),claimed:false,intent:null});
    assert.deepEqual(credited(await snapshot(w,visits)),[['A',A,'USD',60,'paid-A',0]]);
  }
  {
    // Two different paid lines for one visit and payer: keep both obligations, credit neither.
    const {w,visits}=world();
    install(t,w);
    paid(w,{payer:A,visit:visits[0]!,amount:60,receipt:'paid-A-again',line:1,captured:60});
    const s=await snapshot(w,visits);
    assert.deepEqual(s!.credits,[]);
    assert.deepEqual(reasons(s),[['A','paid-A','duplicate'],['A','paid-A-again','duplicate'],['B','paid-B','refunded']]);
    assert.equal(s!.commitments[A]!.USD,150);
  }
  {
    // A line the reviewed plan already prices is netted once and never credited again.
    const {w,visits,visit}=world();
    install(t,w);
    const stop=w.job.binding.stops[0];
    const same=visit('A',stop.start,{USD:60});
    Object.assign(same,{id:'A-again',quote:w.job.quote,source_receipt:stop.source_receipt});
    const row=paid(w,{payer:A,visit:same,amount:60,receipt:'paid-stop',request:w.job.request,version:w.job.version,captured:60});
    const receipt=w.receipts.get(key(row.binding.locator))!;
    const b=row.binding;
    const allocation={trip_id:b.trip_id,revision_digest:b.revision_digest,quote_digest:b.quote_digest,payer:A,currency:'USD',amount_minor:60};
    w.contexts[A]={request:w.job.request,version:w.job.version,quote:w.job.quote,generation:w.job.generation,revision:1,
      valid_until:now+300,can_authorize:true,lines:[{line:0,provider:'museum',locator:b.locator,terms:receipt.terms,
        allocation,shares:{[A]:60}}]};
    const s=await snapshot(w,[...visits,same]);
    assert.equal(s!.commitments[A]!.USD,90,'the plan line is netted from commitments');
    assert.deepEqual(reasons(s).filter(([v])=>v==='A-again'),[['A-again','paid-stop','duplicate']]);
    assert.equal(s!.complete,true);
  }
});

it('withholds partial credits and keeps what is owed',async t=>{
  const {w,visits}=world();
  install(t,w);
  w.rows[A]=[];
  // A receipt for 40 cannot fund a visit that costs A 60.
  paid(w,{payer:A,visit:visits[0]!,amount:40,receipt:'paid-A-part',captured:40});
  // The carrier bills A for only 30 of a 60 line.
  paid(w,{payer:A,visit:visits[1]!,amount:60,receipt:'paid-B-shared',shares:{[A]:30,[B]:30}});
  visits[1]!.costs={[A]:{USD:60}};
  const s=await snapshot(w,visits);
  assert.deepEqual(s!.credits,[]);
  assert.deepEqual(reasons(s),[['A','paid-A-part','partial'],['B','paid-B-shared','partial']]);
  assert.equal(s!.commitments[A]!.USD,100);
});

it('withholds expired quotes and bounds freshness by the receipts it credits',async t=>{
  {
    const {w,visits}=world();
    install(t,w);
    w.rows[A]=[];
    // An authorization whose quote expired, and a receipt that expires now.
    paid(w,{payer:A,visit:visits[0]!,amount:60,receipt:'paid-A-stale',until:now});
    paid(w,{payer:A,visit:visits[1]!,amount:40,receipt:'paid-B-stale',captured:40,valid_until:now});
    const s=await snapshot(w,visits);
    assert.deepEqual(s!.credits,[]);
    assert.deepEqual(reasons(s),[['A','paid-A-stale','expired'],['B','paid-B-stale','expired']]);
    assert.equal(s!.commitments[A]!.USD,100,'an expired authorization still owes its carrier booking');
  }
  {
    const {w,visits}=world();
    install(t,w);
    w.receipts.get(key(w.rows[A]![0]!.binding.locator))!.valid_until=now+30;
    assert.equal((await snapshot(w,visits))!.until,now+30);
    w.job.binding.until=now;
    assert.equal(await snapshot(w,visits),null,'an expired review has no snapshot');
  }
});

it('credits only the payer who paid, and only while the carrier still bills that payer',async t=>{
  {
    const {w,visits}=world();
    install(t,w);
    visits[0]!.costs={[B]:{USD:60}};
    const s=await snapshot(w,visits);
    assert.deepEqual(s!.credits,[]);
    assert.deepEqual(reasons(s),[['A','paid-A','payer_changed'],['B','paid-B','refunded']]);
    assert.deepEqual([s!.commitments[A]!.USD,s!.commitments[B]!.USD],[90,0]);
  }
  {
    const {w,visits}=world();
    install(t,w);
    w.receipts.get(key(w.rows[A]![0]!.binding.locator))!.billing.shares={[B]:60};
    assert.deepEqual(reasons(await snapshot(w,visits)),[['A','paid-A','payer_changed'],['B','paid-B','refunded']]);
  }
  {
    // An instruction whose binding names another payer never credits the reader's payer.
    const {w,visits}=world();
    install(t,w);
    w.rows[A]=[];
    paid(w,{payer:A,visit:visits[0]!,amount:60,receipt:'paid-A'}).binding.payer=B;
    assert.deepEqual(reasons(await snapshot(w,visits)),[['A','paid-A','payer_changed']]);
  }
});

it('keeps only the retained part of a refund and never credits a refunded line',async t=>{
  const {w,visits}=world();
  install(t,w);
  w.rows[A]=[];
  paid(w,{payer:A,visit:visits[0]!,amount:60,receipt:'paid-A-refunded',captured:60,refunded:60});
  paid(w,{payer:A,visit:visits[1]!,amount:40,receipt:'paid-B-pending',captured:40,pending:40});
  const s=await snapshot(w,visits);
  assert.deepEqual(s!.credits,[]);
  assert.deepEqual(reasons(s),[['A','paid-A-refunded','refunded'],['B','paid-B-pending','refunded']]);
  assert.equal(s!.commitments[A]!.USD,40,'a pending refund is still owed until it is confirmed');
  assert.equal(s!.complete,true);
});

it('keeps mixed currencies independent',async t=>{
  const {w,visits,visit}=world();
  install(t,w);
  const first=w.job.binding.stops[0];
  const ferry=visit('J',first.start+first.duration+60,{JPY:800},C);
  paid(w,{payer:C,visit:ferry,amount:800,currency:'JPY',receipt:'paid-J'});
  // A JPY receipt cannot fund a visit priced in USD.
  const dollars={...visit('J',ferry.starts[0]!,{USD:8},C),id:'J-usd'};
  const s=await snapshot(w,[...visits,ferry,dollars]);
  assert.deepEqual(credited(s),[['A',A,'USD',60,'paid-A',0],['J',C,'JPY',800,'paid-J',0]]);
  assert.deepEqual(reasons(s).filter(([v])=>v.startsWith('J')),[['J-usd','paid-J','currency']]);
  assert.deepEqual(s!.exposure,{[A]:{USD:105},[B]:{USD:0},[C]:{JPY:2300,USD:0}});
  // Every participant appears with exactly the currencies of their limits.
  assert.deepEqual(Object.fromEntries(Object.entries(s!.exposure).map(([p,v])=>[p,Object.keys(v)])),{[A]:['USD'],[B]:['USD'],[C]:['JPY','USD']});
});

it('states its scope and completeness, and refuses a changed or mismatched review',async t=>{
  {
    const {w,visits}=world();
    install(t,w);
    assert.equal(await snapshot(w,visits,{generation:4}),null);
    assert.equal(await snapshot(w,visits,{surface:'trip_planning'}),null);
    w.planReads=0;
    w.onPlanRead=(n,plan)=>{if(n===2) plan.generation++;};
    assert.equal(await snapshot(w,visits),null,'the review changed while it was read');
  }
  {
    // The processor cannot confirm A's charge: count it in full and say so.
    const {w,visits}=world();
    install(t,w);
    w.intents.clear();
    const s=await snapshot(w,visits);
    assert.deepEqual([s!.complete,s!.incomplete],[false,['processor_unconfirmed']]);
    assert.equal(s!.commitments[A]!.USD,100);
    assert.deepEqual(reasons(s),[['A','paid-A','unverified'],['B','paid-B','refunded']]);
  }
  {
    // A carrier release the store has not recorded keeps its full amount.
    const {w,visits}=world();
    install(t,w);
    w.canceled.add(key(w.rows[A]![0]!.binding.locator));
    const s=await snapshot(w,visits);
    assert.deepEqual([s!.complete,s!.incomplete],[false,['release_unrecorded']]);
    assert.equal(s!.commitments[A]!.USD,90);
    assert.deepEqual(reasons(s),[['A','paid-A','released'],['B','paid-B','refunded']]);
    assert.ok(w.calls.every(fn=>READS.includes(fn)));
  }
});

// ── The receipt must state the visit that was reviewed ───────────────────────
// Every case changes one fact. The obligation is 60 throughout, whoever holds the
// record: a payment instruction, or the carrier's own booking share with no charge.
type Receipt=Record<string,any>;
const RECORDS=['payment instruction','native booking'] as const;
const OTHER='b2222222-2222-4222-8222-2222222222d1';
/** A's paid line for one visit, alone, held as one kind of record. */
function oneLine(record:typeof RECORDS[number],linked=false) {
  const {w,visits}=world();
  const visit=visits[0]!;
  w.held={}; w.native={}; w.rows={};
  hold(w,record,paid(w,{payer:A,visit,amount:60,receipt:'paid-A',captured:60}));
  if(linked) Object.assign(visit,proofOf(w,visit));
  return {w,visit,receipt:w.receipts.get([w.job.trip,OTHER_REQUEST,visit.quote,0,visit.source_receipt].join('|'))!};
}
/** Keep the instruction, or replace it with the same share booked natively. */
function hold(w:World,record:typeof RECORDS[number],row:Row) {
  if(record==='payment instruction') return;
  const {payer,currency,locator,booking,native_receipt,quote_digest,revision_digest}=row.binding;
  w.rows[payer]=w.rows[payer]!.filter(r=>r!==row);
  (w.native[payer]??=[]).push({canceled:false,provider:row.provider,booking,native_receipt,settlement:{...settlement},locator,
    version:row.version,currency,amount:row.amount,quote_digest,revision_digest});
}
/** What Trips adds to a visit it linked to its original booking (4342). */
function proofOf(w:World,visit:FundingVisit) {
  const receipt=[...w.receipts.values()].find(r=>r.locator.receipt===visit.source_receipt)!;
  const service=structuredClone(receipt.terms.service);
  return {stop:BOOKED_STOP,booking_service:service,prior:{request:OTHER_REQUEST,version:OTHER_VERSION,quote:visit.quote,line:0,
    receipt:receipt.receipt,booking:receipt.booking,stop:BOOKED_STOP,service:structuredClone(service)}};
}
const MOVE={end_place:OTHER,end_revision:'2026-08-01T00:00:00.000Z',mode:'walk',travel_seconds:10,walking:10};
type ReceiptCase=[string,(r:Receipt)=>void,string?];
const RECEIPT_CASES:ReceiptCase[]=[
  ['unchanged',()=>{}],
  ['different venue',r=>{r.terms.place=OTHER;},'unverified'],
  ['missing traveler',r=>{r.terms.passengers=[A];},'unverified'],
  ['ends one second later',r=>{r.terms.end++;},'unverified'],
  ['ends one second earlier',r=>{r.terms.end--;},'unverified'],
  ['starts one second later',r=>{r.terms.start++;r.terms.end++;},'unverified'],
  ['higher full price',r=>{r.terms.price++;},'unverified'],
  ['new source revision',r=>{r.terms.source_revision++;},'unverified'],
  ['higher billed total',r=>{r.billing.amount_minor++;},'unverified'],
  ['higher price and billed total',r=>{r.terms.price++;r.billing.amount_minor++;},'unverified'],
  ['different settlement processor',r=>{r.settlement.processor='other';},'unverified'],
  ['different source receipt',r=>{r.terms.source_receipt='other';},'unverified'],
];
const IDENTITY_CASES:ReceiptCase[]=[
  ['same travelers in reverse order',r=>{r.terms.passengers.reverse();}],
  ['duplicate traveler',r=>{r.terms.passengers.push(A);},'unverified'],
  ['duplicate in place of a traveler',r=>{r.terms.passengers=[A,A];},'unverified'],
  ['substituted traveler',r=>{r.terms.passengers[1]=OTHER;},'unverified'],
  ['different issuer inside the service',r=>{r.terms.service.issuer='another-issuer';},'unverified'],
  ['second payer billed above the full price',r=>{r.billing.shares[B]=1;},'unverified'],
  ['second payer billed and added to the price',r=>{r.billing.shares[B]=1;r.billing.amount_minor++;r.terms.price++;},'unverified'],
  ['different settlement recipient',r=>{r.settlement.recipientRef='other-destination';},'unverified'],
  ['different settlement model',r=>{r.settlement.chargeModel='direct';},'unverified'],
  ['different settlement country',r=>{r.settlement.recipientCountry='TH';},'unverified'],
  ['different issuer on the receipt',r=>{r.issuer='another-issuer';},'unverified'],
  ['different booking',r=>{r.booking='other-booking';},'unverified'],
  ['different native receipt',r=>{r.receipt='other-receipt';},'unverified'],
  ['different quote on the locator',r=>{r.locator.quote=OTHER;},'unverified'],
  ['different line on the locator',r=>{r.locator.line++;},'unverified'],
  ['not confirmed',r=>{r.state='pending';},'unverified'],
  ['an unreviewed service fact',r=>{r.terms.service.seat='1A';},'unverified'],
  ['an unreviewed movement to another place',r=>{r.terms.service.movement=MOVE;},'unverified'],
  ['expires exactly now',r=>{r.valid_until=now;},'expired'],
];
const LINKED_CASES:ReceiptCase[]=[
  ['linked booking',()=>{}],
  ['different occurrence',r=>{r.terms.service.occurrence='slot-B';},'unverified'],
  ['different service type',r=>{r.terms.service.kind='transport';},'unverified'],
  ['different booked stop',r=>{r.terms.stop=OTHER;},'unverified'],
  ['an unreviewed movement',r=>{r.terms.service.movement=MOVE;},'unverified'],
  ['other booking',r=>{r.booking='booking-B';},'unverified'],
  ['other native receipt',r=>{r.receipt='paid-B';},'unverified'],
];
for(const record of RECORDS) {
  for(const [group,cases,linked] of [['receipt',RECEIPT_CASES,false],['identity',IDENTITY_CASES,false],['linked',LINKED_CASES,true]] as const) {
    it(`credits a ${record} only for the visit its receipt states: ${group} cases`,async t=>{
      for(const [name,change,reason] of cases) {
        const {w,visit,receipt}=oneLine(record,linked);
        change(receipt);
        install(t,w);
        const s=(await snapshot(w,[visit]))!;
        assert.deepEqual(credited(s),reason ? [] : [['A',A,'USD',60,'paid-A',0]],name);
        assert.deepEqual(reasons(s),reason ? [['A','paid-A',reason]] : [],name);
        // The issuer's contradiction never releases what is owed.
        assert.deepEqual([s.commitments[A]!.USD,s.exposure[A]!.USD,s.complete],[60,60,true],name);
        assert.deepEqual(await snapshot(w,[visit]),s,'the same receipt gives the same answer: '+name);
        assert.ok(w.external.filter(c=>c==='carrier.lookup').length===4,'one receipt read per pass: '+name);
      }
    });
  }
  it(`rejects a partial or contradictory booking proof for a ${record}`,async t=>{
    const refuse=async(name:string,change:(v:Record<string,any>)=>void)=>{
      const {w,visit}=oneLine(record,true);
      change(visit);
      install(t,w);
      const s=(await snapshot(w,[visit]))!;
      assert.deepEqual([credited(s),reasons(s),s.exposure[A]!.USD],[[],[['A','paid-A','unverified']],60],name);
    };
    for(const part of ['prior','stop','booking_service']) {
      await refuse('without '+part,v=>{delete v[part];});
      await refuse('only '+part,v=>{for(const other of ['prior','stop','booking_service']) if(other!==part) delete v[other];});
    }
    for(const [field,value] of Object.entries({request:OTHER,version:OTHER,quote:OTHER,line:1,receipt:'paid-B',booking:'booking-B',stop:OTHER,
      service:{kind:'activity',issuer:'museum',occurrence:'slot-B'}})) {
      await refuse('another '+field+' in the proof',v=>{v.prior[field]=value;});
      await refuse('no '+field+' in the proof',v=>{delete v.prior[field];});
    }
    await refuse('another stop on the visit',v=>{v.stop=OTHER;});
    await refuse('another service on the visit',v=>{v.booking_service.occurrence='slot-B';});
  });
  it(`credits nothing for a ${record} when the review omits or garbles what it compared`,async t=>{
    for(const [field,bad] of Object.entries({place:'the museum',duration:0,attendees:[],price:{USD:60,JPY:1}})) {
      for(const value of [undefined,bad]) {
        const {w,visit}=oneLine(record);
        Object.assign(visit,{[field]:value});
        install(t,w);
        const s=(await snapshot(w,[visit]))!;
        assert.deepEqual([credited(s),reasons(s),s.exposure[A]!.USD],[[],[['A','paid-A','unverified']],60],`${field} ${JSON.stringify(value)}`);
      }
    }
  });
  it(`credits each payer of one split ${record} once, and neither when the split differs`,async t=>{
    // C pays 40 of the 100 without traveling.
    const split=(shares:Record<string,number>={[A]:60,[C]:40})=>{
      const {w,visits}=world();
      const visit=visits[0]!;
      w.held={}; w.native={}; w.rows={};
      Object.assign(visit,{price:{USD:100},costs:{[A]:{USD:60},[C]:{USD:40}}});
      for(const [payer,amount] of [[A,60],[C,40]] as const) hold(w,record,paid(w,{payer,visit,amount,receipt:'paid-A',captured:amount,shares}));
      assert.ok(!visit.attendees!.includes(C),'a payer need not travel');
      return {w,visit};
    };
    const {w,visit}=split();
    install(t,w);
    const s=(await snapshot(w,[visit]))!;
    assert.deepEqual(credited(s),[['A',A,'USD',60,'paid-A',0],['A',C,'USD',40,'paid-A',0]]);
    assert.deepEqual([reasons(s),s.exposure[A]!.USD,s.exposure[C]!.USD],[[],60,40]);
    // The issuer bills B for C's part: A's own share is unchanged, the bill is not the reviewed one.
    const moved=split({[A]:60,[B]:40});
    install(t,moved.w);
    const m=(await snapshot(moved.w,[moved.visit]))!;
    assert.deepEqual(credited(m),[]);
    assert.deepEqual([reasons(m),m.exposure[A]!.USD,m.exposure[C]!.USD],[[['A','paid-A','unverified'],['A','paid-A','payer_changed']].sort((a,b)=>a[2]!<b[2]!?-1:1),60,40]);
  });
}

// ── Consistency while the review stays identical ─────────────────────────────
// Review, generation, quote and clock are fixed. Only funding records change.
// One snapshot pass is 12 store reads here: the plan, three budget snapshots,
// and a hold and a service read for each of A·USD, B·USD, C·JPY and C·USD.
const PASS=12;
const rowOf=(w:World,payer:string,receipt:string)=>w.rows[payer]!.find(r=>r.binding.native_receipt===receipt)!;
const receiptOf=(w:World,payer:string,receipt:string)=>w.receipts.get(key(rowOf(w,payer,receipt).binding.locator))!;
/** A confirmed refund: the store credits it and the processor reports it. */
function refund(w:World,payer:string,receipt:string,amount:number) {
  const row=rowOf(w,payer,receipt);
  row.refund_credited_minor=amount;
  const intent=w.intents.get(row.intent.intentRef)!;
  intent.amountRefundedMinor=amount;
}
/** Pause the reader at one store read, apply one atomic change, then let it continue. */
/** Where a read pauses: a predicate over the store, processor or carrier call about to be answered. */
type Barrier=(w:World)=>(fn:string,args:Record<string,unknown>)=>boolean;
async function across(w:World,visits:readonly FundingVisit[],at:Barrier,change:(w:World)=>void,pass=1) {
  let reached!:()=>void, resume!:()=>void;
  const paused=new Promise<void>(r=>{reached=r;}), held=new Promise<void>(r=>{resume=r;});
  w.pauseAt=at(w);
  w.pauseOn=pass;
  w.onPause=async()=>{reached();await held;};
  const pending=snapshot(w,visits);
  await Promise.race([paused,pending.then(()=>{throw new Error('the barrier was never reached');})]);
  change(w);
  resume();
  return pending;
}
// A is fully read; B's budget is next.
const afterA:Barrier=()=>(fn,args)=>fn==='trail_fare_instruction' && args.actor===B;
// A's budget is read; A's holds are next.
const insideA:Barrier=()=>(fn,args)=>fn==='trail_other_reservations' && args.actor===A;
// A's first charge is confirmed; the processor is asked about the second.
const betweenCharges:Barrier=w=>(fn,args)=>fn==='processor.getPaymentIntent' && args.intentRef===rowOf(w,A,'paid-B').intent.intentRef;
// A's obligations are counted; the issuer is asked for the receipt that would fund visit A.
const atReceiptProof:Barrier=()=>(fn,args)=>fn==='carrier.lookup' && args.receipt==='visit-A';
const contest=(state:string,amount=60)=>({state,amount_minor:amount,currency:'USD',at:new Date(now*1000).toISOString()});
const scenarios:{name:string;at:Barrier;change:(w:World)=>void}[]=[
  {name:'unchanged control',at:afterA,change:()=>{}},
  {name:'another review reserves A·USD 25 and C·JPY 400',at:afterA,
    change:w=>{w.held[A]!.USD='40';w.held[C]!.JPY='700';}},
  {name:'the other review releases A·USD 15 and C·JPY 300',at:afterA,
    change:w=>{w.held[A]!.USD='0';w.held[C]!.JPY='0';}},
  {name:'A·USD 15 moves from a hold to a claimed fare',at:insideA,
    change:w=>{w.held[A]!.USD='0';paid(w,{payer:A,visit:REVIEW_2,amount:15,receipt:'paid-R2',captured:15});}},
  {name:'A·USD 30 moves from a refunded fare to a new hold',at:insideA,
    change:w=>{refund(w,A,'paid-B',40);w.held[A]!.USD='45';}},
  {name:'the credited line is refunded',at:afterA,change:w=>refund(w,A,'paid-A',60)},
  {name:'the processor can no longer confirm A’s charges',at:afterA,change:w=>w.intents.clear()},
  {name:'the carrier releases the credited booking',at:afterA,
    change:w=>{w.canceled.add(key(rowOf(w,A,'paid-A').binding.locator));}},
  {name:'the processor stops answering between A’s two charges',at:betweenCharges,change:w=>w.intents.clear()},
  {name:'a dispute opens on the credited line',at:afterA,change:w=>{rowOf(w,A,'paid-A').disputes=[contest('needs_response')];}},
  {name:'the carrier releases the credited booking before its receipt is proved',at:atReceiptProof,
    change:w=>{w.canceled.add(key(rowOf(w,A,'paid-A').binding.locator));}},
];
for(const scenario of scenarios) {
  it('returns one coherent observation when '+scenario.name,async t=>{
    // The two coherent results: the state before the change, and after it.
    const before=world(), after=world();
    scenario.change(after.w);
    install(t,before.w);
    const old=await snapshot(before.w,before.visits);
    install(t,after.w);
    const fresh=await snapshot(after.w,after.visits);
    // The change lands during the first pass: the reader settles on the new state.
    const {w,visits}=world();
    install(t,w);
    const result=await across(w,visits,scenario.at,scenario.change);
    assert.deepEqual(result,fresh);
    // A transfer never shows up as an omission or a double count.
    if(scenario.name.includes('moves')) assert.equal(result!.exposure[A]!.USD,105);
    if(scenario.name.includes('credited')) assert.deepEqual(result!.credits,[]);
    const passes=w.calls.length/PASS;
    assert.equal(passes,scenario.name==='unchanged control'?2:3,'store reads '+w.calls.length);
    // The change lands during the pass that would confirm the first: never a mix of the two.
    const late=world();
    install(t,late.w);
    const settled=await across(late.w,late.visits,scenario.at,scenario.change,2);
    assert.ok(isDeepStrictEqual(settled,old) || isDeepStrictEqual(settled,fresh),JSON.stringify(settled));
    const latePasses=late.w.calls.length/PASS;
    assert.ok(latePasses<=FUNDING_SNAPSHOT_PASSES);
    t.diagnostic(`first pass: ${w.calls.length} store reads (${passes} passes), ${w.external.length} processor/carrier reads; `+
      `second pass: ${latePasses} passes, settled on the ${isDeepStrictEqual(settled,fresh)?'new':'old'} state`);
  });
}

it('declines after bounded retries when funding changes during every pass',async t=>{
  const {w,visits}=world();
  install(t,w);
  let held=15;
  w.onRead=(fn,args)=>{if(fn==='trail_fare_instruction' && args.actor===B) w.held[A]!.USD=String(++held);};
  // Unavailable: no mixed amounts and no credit leave the reader.
  assert.equal(await snapshot(w,visits),null);
  assert.equal(FUNDING_SNAPSHOT_PASSES,4);
  assert.equal(w.calls.length,4*PASS,'four passes at most');
  assert.deepEqual(w.writes,[]);
});

it('honours the exact expiry boundary of receipts, authorizations, the review and the comparison',async t=>{
  const {w,visits}=world();
  install(t,w);
  const credit=async()=>{const s=(await snapshot(w,visits))!;return [credited(s).length,reasons(s)[0]?.[2],s.until];};
  receiptOf(w,A,'paid-A').valid_until=now+1;
  assert.deepEqual(await credit(),[1,'refunded',now+1]);
  receiptOf(w,A,'paid-A').valid_until=now;
  assert.deepEqual(await credit(),[0,'expired',now+60]);
  receiptOf(w,A,'paid-A').valid_until=now+300;
  rowOf(w,A,'paid-A').until=now+1;
  assert.deepEqual(await credit(),[1,'refunded',now+1]);
  rowOf(w,A,'paid-A').until=now;
  assert.deepEqual(await credit(),[0,'expired',now+60]);
  rowOf(w,A,'paid-A').until=now+600;
  const review=w.job.binding.until;
  w.job.binding.until=now+1;
  assert.equal((await snapshot(w,visits))!.until,now+1);
  w.job.binding.until=now;
  assert.equal(await snapshot(w,visits),null);
  w.job.binding.until=review;
  // Trips may use the snapshot while observed <= now < until, and not at until.
  const s=(await snapshot(w,visits))!;
  const at=(clock:number)=>shadowReplanReviewedTrip(w.job,clock,{read:async()=>({...s,visits}),refresh:async()=>w.job,clock:()=>clock});
  const last=await at(s.until-1);
  assert.ok('status' in last && last.status==='OPTIMAL',JSON.stringify(last));
  assert.deepEqual(await at(s.until),{error:'FRESH_OPTION_EVIDENCE_REQUIRED'});
});

it('funds an optional visit at the exact limit and refuses it one minor unit short',async t=>{
  const {w,visits}=world();
  install(t,w);
  const s=(await snapshot(w,visits))!;
  // A: exposure 105 and reserve 20. Visit A is paid; visit B costs 40.
  const choose=async(limit:number)=>{
    w.job.people[0].facts.budget_minor=limit;
    const r=await shadowReplanReviewedTrip(w.job,now,{read:async()=>({...s,visits}),refresh:async()=>w.job,clock:()=>now});
    assert.ok('optional' in r,JSON.stringify(r));
    return r.optional;
  };
  assert.deepEqual(await choose(105+20+40),['A','B']);
  assert.deepEqual(await choose(105+20+40-1),['A']);
});

it('reads nothing private for an actor who cannot read the review',async t=>{
  const {w,visits}=world();
  install(t,w);
  for(const actor of [B,randomUUID()]) {
    w.calls.length=0;
    assert.equal(await snapshot(w,visits,{actor}),null);
    assert.deepEqual(w.calls,['trail_fare_plan']);
  }
  assert.deepEqual(w.external,[]);
});

it('makes no financial write and logs nothing',async t=>{
  const {w,visits}=world();
  install(t,w);
  const logged:unknown[]=[];
  for(const level of ['log','info','warn','error','debug'] as const) t.mock.method(console,level,(...line:unknown[])=>{logged.push(line);});
  assert.ok(await snapshot(w,visits));
  assert.deepEqual(logged,[]);
  assert.deepEqual(w.writes,[]);
  assert.deepEqual([...new Set(w.external)].sort(),['carrier.lookup','carrier.readCancellation','processor.getPaymentIntent']);
  t.diagnostic(`store reads ${w.calls.length}, external ${w.external.length}`);
});

it('declines, without retrying, a reviewed plan that changes under the same generation',async t=>{
  const {w,visits}=world();
  install(t,w);
  // Another payer narrows the review window between the two passes.
  w.onPlanRead=(n,plan)=>{if(n>=2) plan.binding.until=now+30;};
  assert.equal(await snapshot(w,visits),null);
  assert.equal(w.planReads,2);
});

it('never mixes a plan line withdrawn while the review context is read',async t=>{
  // A's line for the first planned stop is already priced by the review, so it is netted once.
  const priced=()=>{
    const {w,visits,visit}=world();
    const stop=w.job.binding.stops[0];
    const same=visit('A',stop.start,{USD:60});
    const row=paid(w,{payer:A,visit:Object.assign(same,{id:'A-again',quote:w.job.quote,source_receipt:stop.source_receipt}),
      amount:60,receipt:'paid-stop',request:w.job.request,version:w.job.version,captured:60});
    const b=row.binding;
    w.contexts[A]={request:w.job.request,version:w.job.version,quote:w.job.quote,generation:w.job.generation,revision:1,
      valid_until:now+300,can_authorize:true,lines:[{line:0,provider:'museum',locator:b.locator,terms:w.receipts.get(key(b.locator))!.terms,
      allocation:{trip_id:b.trip_id,revision_digest:b.revision_digest,quote_digest:b.quote_digest,payer:A,currency:'USD',amount_minor:60},
      shares:{[A]:60}}]};
    return {w,visits};
  };
  // A withdraws the line, and the review's authorization window closes. The
  // carrier is still asked about the line, so only the context itself shows the change.
  const change=(w:World)=>{rowOf(w,A,'paid-stop').withdrawn=true;(w.contexts[A] as {valid_until:number}).valid_until=now;};
  const before=priced(), after=priced();
  change(after.w);
  install(t,before.w);
  const old=(await snapshot(before.w,before.visits))!;
  install(t,after.w);
  const fresh=(await snapshot(after.w,after.visits))!;
  assert.deepEqual([old.commitments[A]!.USD,old.complete],[90,true]);
  assert.deepEqual([fresh.commitments[A]!.USD,fresh.complete],[150,true]);
  for(const pass of [1,2]) {
    const {w,visits}=priced();
    install(t,w);
    const s=await across(w,visits,()=>(fn,args)=>fn==='trail_fare_context' && args.actor===A,change,pass);
    assert.deepEqual(s,fresh,`a change in pass ${pass}`);
  }
});

// ── Disputes (4320) ──────────────────────────────────────────────────────────

it('withholds a disputed line from credit and keeps its full charge, until the dispute is won',async t=>{
  const {w,visits}=world();
  install(t,w);
  const compare=(read:unknown)=>shadowReplanReviewedTrip(w.job,now,{read:async()=>read,refresh:async()=>w.job,clock:()=>now});
  for(const state of ['needs_response','under_review','lost']) {
    rowOf(w,A,'paid-A').disputes=[contest(state)];
    const s=(await snapshot(w,visits))!;
    assert.deepEqual(credited(s),[],state);
    assert.deepEqual(reasons(s),[['A','paid-A','disputed'],['B','paid-B','refunded']],state);
    // The bank may have returned the money, but the payer is still charged until Payments learns otherwise.
    assert.deepEqual([s.commitments[A]!.USD,s.exposure[A]!.USD,s.complete],[90,105,true],state);
    const r=await compare({...s,visits});
    assert.ok('optional' in r,JSON.stringify(r));
    assert.deepEqual(r.optional,[],'without its credit visit A no longer fits: '+state);
  }
  // A won dispute leaves the charge standing, so the line funds visit A again.
  rowOf(w,A,'paid-A').disputes=[contest('won')];
  const won=(await snapshot(w,visits))!;
  assert.deepEqual(credited(won),[['A',A,'USD',60,'paid-A',0]]);
  // A second, still open dispute on the same charge contests it again.
  rowOf(w,A,'paid-A').disputes=[contest('won'),contest('needs_response',20)];
  assert.deepEqual(credited((await snapshot(w,visits))!),[]);
  // A store without dispute evidence cannot fund anything with a charge.
  delete rowOf(w,A,'paid-A').disputes;
  const blind=(await snapshot(w,visits))!;
  assert.deepEqual(credited(blind),[]);
  assert.deepEqual(reasons(blind)[0],['A','paid-A','unverified']);
});

it('refuses a refund and withdraws the refund offer while a charge is disputed or lost',async t=>{
  const {w}=world();
  install(t,w);
  const row=rowOf(w,A,'paid-A');
  const b=row.binding;
  w.refundCredit=(ref,payer)=>key(ref)===key(b.locator) && payer===A ? {locator:b.locator,issuer:'museum',booking:b.booking,
    native_receipt:b.native_receipt,credit:'credit-A',payer:A,currency:'USD',amount_minor:60,state:'refund_authorized'} : null;
  const scope={actor:A,target:w.job.trip,request_id:OTHER_REQUEST};
  const offer=async()=>(await fareHistory(A,w.job.trip,OTHER_REQUEST,owners(w))).find(r=>r.id===row.id)!.refund_offer;
  const token=(await offer())?.token;
  assert.ok(token,'an undisputed captured charge is offered a refund');
  for(const state of ['needs_response','under_review','lost']) {
    row.disputes=[contest(state)];
    assert.equal(await offer(),null,state);
    w.writes.length=0; w.external.length=0;
    assert.equal(await decideFare(scope,{action:'request_refund',instruction:row.id,token},owners(w)),null,state);
    // Nothing is reserved and the processor is never asked: a refund after a lost dispute pays twice.
    assert.deepEqual([w.writes,w.external],[[],[]],state);
  }
  // Control: once the dispute is won, the same command reserves the credit and asks the processor.
  row.disputes=[contest('won')];
  w.writes.length=0; w.external.length=0;
  assert.deepEqual(await decideFare(scope,{action:'request_refund',instruction:row.id,token},owners(w)),{state:'refund_pending'});
  assert.ok(w.writes.includes('trail_fare_credit'));
  assert.ok(w.external.includes('processor.refundPayment'));
});

it('unanswered refund retries look up the original request and stop on uncertain or stale answers',async t=>{
  const {w}=world();
  install(t,w);
  const row=rowOf(w,A,'paid-A'), b=row.binding;
  w.refundCredit=(ref,payer)=>key(ref)===key(b.locator) && payer===A ? {locator:b.locator,issuer:'museum',booking:b.booking,
    native_receipt:b.native_receipt,credit:'linked-A',payer:A,currency:'USD',amount_minor:60,state:'refund_authorized'} : null;
  const scope={actor:A,target:w.job.trip,request_id:OTHER_REQUEST};
  const token=(await fareHistory(A,w.job.trip,OTHER_REQUEST,owners(w))).find(r=>r.id===row.id)!.refund_offer?.token;
  assert.ok(token);
  for(const mode of ['found','missing','wrong key','wrong charge','incomplete','ambiguous','linked during search','refused during search','no decision','closed','still owed']) {
    w.priorRefund={operation:null,state:'pending',unsure:['no decision','closed','still owed'].includes(mode)};
    w.closeRefund=mode==='closed'?true:['missing','still owed','refused during search'].includes(mode)?false:undefined;
    w.searchRefund=requestKey=>{
      const intent=structuredClone(w.intents.get(row.intent.intentRef)!);
      if(mode==='wrong charge') intent.intentRef='different';
      if(mode==='linked during search') w.priorRefund!.operation='other';
      if(mode==='refused during search') w.priorRefund!.rejected=true;
      const refund={...row.intent,requestKey:mode==='wrong key'?'different':requestKey,refundRef:'original',
        amount:{currency:'USD',amountMinor:60},state:'pending',livemode:false};
      return {provider:'fake',status:'ok',value:{intent,complete:mode!=='incomplete',
        seen:mode==='ambiguous'?[{requestKey}]:[],refund:['found','wrong key'].includes(mode)?refund:null}};
    };
    w.external.length=0;
    w.writes.length=0;
    let linked:unknown;
    w.onRead=(fn,args)=>{if(fn==='trail_fare_credit') linked=(args.p as {operation?:string}).operation;};
    const answer=await decideFare(scope,{action:'request_refund',instruction:row.id,token},owners(w));
    assert.ok(w.external.includes('processor.findRefund'),mode);
    assert.equal(w.external.includes('processor.refundPayment'),['missing','still owed'].includes(mode),mode);
    assert.equal(linked,mode==='found'?'original':undefined,mode);
    // Before a second send the database is always asked whether the refund is still owed, and without a clear answer nothing is sent.
    assert.equal(w.writes.includes('trail_fare_credit_refused'),['missing','no decision','closed','still owed'].includes(mode),mode);
    assert.deepEqual(answer,{state:mode==='closed'?'refund_rejected':'refund_pending'},mode);
  }
});

/** A captured charge whose refund the carrier has granted, and the payer's request for it. */
async function grantedRefund(t:TestContext) {
  const {w}=world();
  install(t,w);
  const row=rowOf(w,A,'paid-A'), b=row.binding;
  w.refundCredit=(ref,payer)=>key(ref)===key(b.locator) && payer===A ? {locator:b.locator,issuer:'museum',booking:b.booking,
    native_receipt:b.native_receipt,credit:'linked-A',payer:A,currency:'USD',amount_minor:60,state:'refund_authorized'} : null;
  const scope={actor:A,target:w.job.trip,request_id:OTHER_REQUEST};
  const token=(await fareHistory(A,w.job.trip,OTHER_REQUEST,owners(w))).find(r=>r.id===row.id)!.refund_offer?.token;
  assert.ok(token);
  return {w,intent:w.intents.get(row.intent.intentRef)!,request:()=>decideFare(scope,{action:'request_refund',instruction:row.id,token},owners(w))};
}

it('before a refund without an answer is sent again, what the processor says is on record and the database is told what else went back',async t=>{
  const {w,intent,request}=await grantedRefund(t);
  const other=(refundRef:string,state:string,amountMinor:number)=>({intentRef:intent.intentRef,recipientRef:null,refundRef,requestKey:null,state,
    amount:{currency:'USD',amountMinor},livemode:false});
  let refunded=7;
  const asked:unknown[]=[];
  w.searchRefund=()=>{
    asked.length=0;
    w.priorRefund!.operation=null; // by now the database has the request on record
    return {provider:'fake',status:'ok',value:{intent:{...structuredClone(intent),amountRefundedMinor:refunded},complete:true,refund:null,
      seen:[other('by-hand','succeeded',7),other('on-its-way','pending',3),other('failed','failed',60),other('canceled','canceled',60)]}};
  };
  w.onRead=(fn,args)=>{
    const p=args.p as {mode?:string;looks?:boolean}|undefined, sent=w.external.includes('processor.refundPayment');
    // A database that hears of no search gives no answer while other money is unexplained.
    if(fn==='trail_fare_credit' && p!.mode!=='read') assert.equal(p!.looks,true);
    if(fn==='trail_link_fare_intent') asked.push([fn,(args.observed as {refunded:number}).refunded,sent]);
    else if(fn==='trail_fare_credit') asked.push([fn,sent]);
    else if(fn==='trail_fare_credit_refused') asked.push([fn,args.reason,args.seen,sent]);
  };
  // `operation` is missing on a request that is new to the database: while other money is unexplained the processor is asked all the same.
  for(const operation of [null,undefined]) {
    w.priorRefund={operation,state:'pending',unsure:operation===undefined};
    w.closeRefund=false;
    w.external.length=0;
    assert.deepEqual(await request(),{state:'refund_pending'});
    assert.deepEqual(asked.slice(0,3),[['trail_link_fare_intent',7,false],['trail_fare_credit',false],
      ['trail_fare_credit_refused','not_made',[{refund:'by-hand',request:null,minor:7},{refund:'on-its-way',request:null,minor:3}],false]]);
    assert.ok(w.external.includes('processor.refundPayment'));
  }
  // More went back than was taken: that cannot be put on record, so nobody is asked and nothing is sent.
  refunded=61;
  w.external.length=0;
  assert.deepEqual(await request(),{state:'refund_pending'});
  assert.deepEqual(asked,[]);
  assert.ok(!w.external.includes('processor.refundPayment'));
});

it('a refund that went through since the payment was read is told from a new reading',async t=>{
  for(const [how,state,expected] of [['the ledger has it','confirmed','refunded'],['the processor has it','pending','refunded'],
    ['the ledger has it, and the payment cannot be read again','confirmed','refund_pending']] as const) {
    const {w,intent,request}=await grantedRefund(t);
    const goesThrough=()=>{if(expected==='refunded') intent.amountRefundedMinor=60; else w.intents.clear();};
    w.priorRefund={operation:'refund-1',state};
    w.onRead=(fn,args)=>{if(state==='confirmed' && fn==='trail_fare_credit' && (args.p as {mode?:string}).mode==='read') goesThrough();};
    w.searchRefund=requestKey=>{
      goesThrough();
      return {provider:'fake',status:'ok',value:{intent,complete:true,seen:[],refund:{intentRef:intent.intentRef,recipientRef:null,requestKey,refundRef:'refund-1',
        amount:{currency:'USD',amountMinor:60},state:'succeeded',livemode:false}}};
    };
    assert.deepEqual(await request(),{state:expected},how);
    assert.ok(!w.external.includes('processor.refundPayment'),how);
  }
});

it('a linked refund is read on payer retry without sending the processor another instruction',async t=>{
  const {w}=world();
  install(t,w);
  const row=rowOf(w,A,'paid-A'), b=row.binding;
  w.refundCredit=(ref,payer)=>key(ref)===key(b.locator) && payer===A ? {locator:b.locator,issuer:'museum',booking:b.booking,
    native_receipt:b.native_receipt,credit:'linked-A',payer:A,currency:'USD',amount_minor:60,state:'refund_authorized'} : null;
  const scope={actor:A,target:w.job.trip,request_id:OTHER_REQUEST};
  const token=(await fareHistory(A,w.job.trip,OTHER_REQUEST,owners(w))).find(r=>r.id===row.id)!.refund_offer?.token;
  assert.ok(token);
  for(const [state,expected] of [['pending','refund_pending'],['rejected','refund_rejected'],['unknown','refund_pending']] as const) {
    w.priorRefund={operation:'refund-1',state};
    w.external.length=0;
    w.writes.length=0;
    const answer=await decideFare(scope,{action:'request_refund',instruction:row.id,token},owners(w));
    assert.equal(w.external.includes('processor.refundPayment'),false,state);
    assert.deepEqual(answer,{state:expected},state);
    assert.equal(w.writes.filter(fn=>fn==='trail_fare_credit').length,2);
  }
  const intent=w.intents.get(row.intent.intentRef)!;
  intent.amountRefundedMinor=60;
  w.priorRefund={operation:'refund-1',state:'pending'};
  for(const refundRef of ['different','refund-1']) {
    w.searchRefund=requestKey=>({provider:'fake',status:'ok',value:{intent,complete:true,seen:[],
      refund:{...row.intent,requestKey,refundRef,amount:{currency:'USD',amountMinor:60},state:'succeeded',livemode:false}}});
    w.external.length=0;
    const answer=await decideFare(scope,{action:'request_refund',instruction:row.id,token},owners(w));
    assert.deepEqual(answer,{state:refundRef==='refund-1'?'refunded':'refund_pending'});
    assert.ok(w.external.includes('processor.findRefund'));
    assert.equal(w.external.includes('processor.refundPayment'),false);
  }
});

describe('a processor dispute on a trail fare charge, through the payment webhook',()=>{
  const PAYER=randomUUID(), TRIP=randomUUID();
  type Sent={disputeRef:string;state:string;amount:{amountMinor:number;currency:string};updatedAt:string;postsLoss?:boolean};
  type Recorded={provider:string;p:Sent};
  // A captured platform charge on the fake processor, referenced to one trail fare instruction.
  async function setup(t:TestContext) {
    const fake=createFakePaymentProvider({env:LOCAL_ENV});
    const instruction=randomUUID();
    const created=okValue(await fake.createPaymentIntent({...await buildCharge({key:'fare-1',recipientRef:null,chargeModel:'platform',serviceMinor:60}),
      reference:{kind:'trail_fare',id:instruction}}),'create');
    let paid=okValue(await fake.confirmPaymentIntent({idempotencyKey:'fare-1-confirm',intent:intentHandle(created),paymentMethodRef:'pm_fake',returnUrl:null}),'confirm');
    if(paid.state==='requires_capture') paid=okValue(await fake.capturePaymentIntent({intent:intentHandle(paid),idempotencyKey:'fare-1-capture',
      amountMinor:'full',partial:null}),'capture');
    assert.equal(paid.state,'succeeded');
    fake.control.webhooks.deliver(); // the intent's own events are not under test
    const store=createMemoryStore(), ledger=createMemoryLedger();
    const deps={provider:fake,tax:undefined,store,ledger,
      paymentsOperational:()=>({operational:true,reason:'ok'}),bookingParties:async()=>({allowed:true}),
      personVerified:async()=>'verified',newId:()=>randomUUID(),now:()=>new Date()} as unknown as PaymentSliceDeps;
    const calls:Recorded[]=[];
    // 4347's recorder, as rows: lost outranks won, a closed state is final, then the newest report. A worker that
    // does not post losses is refused one after it is recorded, and contradictory closed reports are held.
    const rows:{dispute:string;at:string;rank:number;state:string;amount:number;currency:string}[]=[];
    const rank=(state:string)=>state==='needs_response' ? 0 : state==='under_review' ? 1 : 2;
    const recorder=(p:Sent)=>{
      const row={dispute:p.disputeRef,at:p.updatedAt,rank:rank(p.state),state:p.state,amount:p.amount.amountMinor,currency:p.amount.currency};
      if(!rows.some(r=>isDeepStrictEqual(r,row))) rows.push(row);
      const d=rows.filter(r=>r.dispute===p.disputeRef).sort((a,b)=>b.rank-a.rank || Number(b.state==='lost')-Number(a.state==='lost')
        || Date.parse(b.at)-Date.parse(a.at))[0]!;
      const answer={state:d.state,amount_minor:d.amount,currency:d.currency,at:d.at};
      if(d.state!=='lost') return answer;
      if(p.postsLoss!==true) return {error:'worker_outdated'};
      const closed=new Set(rows.filter(r=>r.dispute===p.disputeRef && r.rank===2).map(r=>[r.state,r.amount,r.currency].join()));
      return {...answer,...(closed.size>1 ? {held:'conflicting_reports'} : {chargeback:{instruction,payer:PAYER,trip:TRIP}})};
    };
    let reply:(p:Sent)=>unknown=recorder;
    let down=false;
    const client=createClient('http://127.0.0.1:1','fixture',{auth:{persistSession:false,autoRefreshToken:false},
      global:{fetch:async(url,init)=>{
        const fn=String(url).split('/').pop()!, args=JSON.parse(String(init?.body)) as Recorded;
        assert.equal(fn,'trail_record_fare_dispute','the dispute path calls nothing else');
        calls.push(args);
        return down ? new Response('{"message":"unavailable"}',{status:503}) : Response.json(reply(args.p));
      }}});
    _setTestServiceClient(client);
    t.after(()=>_setTestServiceClient(null));
    type Delivery=Parameters<typeof processPaymentWebhook>[1];
    // In emission order, one at a time.
    const process=async(ds:Delivery[])=>{ const out=[]; for(const d of ds) out.push(await processPaymentWebhook(deps,d)); return out; };
    // Concurrently, as the processor may send them.
    const deliver=async(plan?:Parameters<typeof fake.control.webhooks.deliver>[0])=>
      Promise.all(fake.control.webhooks.deliver(plan).map(d=>processPaymentWebhook(deps,d)));
    const chargebacks=()=>[...ledger.postings.values()].filter(p=>p.kind==='chargeback');
    return {fake,paid,store,ledger,instruction,calls,process,deliver,chargebacks,
      answer:(r:typeof reply)=>{reply=r;},recorded:()=>{reply=recorder;},fail:()=>{down=true;}};
  }

  it('records the dispute against the fare it names, and each later state',async t=>{
    const {fake,paid,calls,deliver,store,chargebacks}=await setup(t);
    const opened=fake.control.openDispute(paid.intentRef);
    const [first]=await deliver();
    assert.deepEqual([first!.httpStatus,first!.body],[200,{received:true,outcome:'applied'}]);
    assert.deepEqual(calls[0],{provider:'fake',p:{disputeRef:opened.disputeRef,intentRef:paid.intentRef,recipientRef:null,
      state:'needs_response',amount:{amountMinor:paid.amountCapturedMinor,currency:'USD'},updatedAt:opened.updatedAt,postsLoss:true}});
    assert.equal(chargebacks().length,0,'an open dispute posts nothing');
    fake.control.resolveDispute(opened.disputeRef,'lost');
    const [second]=await deliver();
    assert.equal(second!.httpStatus,200);
    assert.equal(calls[1]!.p.state,'lost');
    // No Buddy payment exists for this intent, and none was invented.
    assert.equal(store.payments.size,0);
  });

  it('posts one chargeback for a lost dispute in either delivery order, and none for a won one',async t=>{
    for(const outcome of ['won','lost'] as const) for(const reversed of [false,true]) {
      const {fake,paid,ledger,instruction,deliver,chargebacks}=await setup(t);
      const opened=fake.control.openDispute(paid.intentRef);
      const closed=fake.control.resolveDispute(opened.disputeRef,outcome);
      const order=fake.control.webhooks.pending().map((_,i)=>i);
      assert.equal(order.length,2);
      if(reversed) order.reverse();
      const statuses=(await deliver({order,duplicates:2})).map(d=>d.httpStatus);
      const label=`${outcome}, ${reversed ? 'closure' : 'opening'} first`;
      assert.deepEqual(statuses,[200,200,200,200,200,200],label);
      if(outcome==='won') { assert.deepEqual(chargebacks(),[],label); continue; }
      const amount=closed.amount.amountMinor;
      assert.deepEqual(chargebacks(),[{key:rankingDigest(['fake',null,opened.disputeRef,'chargeback']),kind:'chargeback',
        fare:{payer:PAYER,trip:TRIP},subjectId:instruction,bookingId:instruction,processor:'fake',currency:'USD',
        occurredAt:closed.updatedAt,externalRef:opened.disputeRef,entries:[
          {account:'user_receivable',partyId:null,amountMinor:amount,reason:'chargeback'},
          {account:'processor_clearing',partyId:null,amountMinor:-amount,reason:'chargeback'}]}],label);
      // The money left the processor's balance for the payer's bank: the reverse of the capture.
      assert.deepEqual([ledger.balance('user_receivable',null,'USD'),ledger.balance('processor_clearing',null,'USD')],[amount,-amount],label);
    }
  });

  it('retries a lost dispute until the journal takes its chargeback, and converges on one',async t=>{
    const {fake,paid,ledger,process,chargebacks}=await setup(t);
    const opened=fake.control.openDispute(paid.intentRef);
    fake.control.resolveDispute(opened.disputeRef,'lost');
    const [opening,loss]=fake.control.webhooks.deliver();
    // The loss arrives first while the journal is down: recorded, not acknowledged.
    ledger.setAvailable(false);
    assert.deepEqual((await process([loss!])).map(d=>d.httpStatus===200),[false]);
    assert.equal(chargebacks().length,0);
    ledger.setAvailable(true);
    // The opening, arriving late, finds the recorded loss and posts its chargeback.
    assert.deepEqual((await process([opening!])).map(d=>d.httpStatus),[200]);
    assert.equal(chargebacks().length,1);
    // The processor retries the loss, then sends both again: one chargeback still.
    assert.deepEqual((await process([loss!])).map(d=>d.httpStatus),[200]);
    assert.deepEqual((await process([opening!,loss!])).map(d=>d.httpStatus),[200,200]);
    assert.equal(chargebacks().length,1);
  });

  it('replays the chargeback when its acknowledgement was lost, and holds different money under the same dispute',async t=>{
    const {fake,paid,ledger,instruction,chargebacks,answer}=await setup(t);
    const opened=fake.control.openDispute(paid.intentRef);
    const lost=fake.control.resolveDispute(opened.disputeRef,'lost');
    assert.equal(await recordFareDispute(fake,lost,ledger),'recorded');
    // The posting landed but the processor never heard back, so it sends the loss again.
    assert.equal(await recordFareDispute(fake,lost,ledger),'recorded');
    assert.deepEqual([chargebacks().length,ledger.replays()],[1,1]);
    // A later report of the same loss for less is evidence to reconcile, not a second chargeback.
    const less={...lost,amount:{...lost.amount,amountMinor:lost.amount.amountMinor-1},updatedAt:new Date(Date.parse(lost.updatedAt)+1000).toISOString()};
    assert.equal(await recordFareDispute(fake,less,ledger),'held');
    assert.deepEqual([chargebacks().map(p=>p.entries[0]!.amountMinor),ledger.replays()],[[lost.amount.amountMinor],1]);
    // Even if the store did not notice, the journal refuses other money under the same key and the webhook is retried.
    answer(p=>({state:'lost',amount_minor:p.amount.amountMinor,currency:'USD',at:p.updatedAt,chargeback:{instruction,payer:PAYER,trip:TRIP}}));
    assert.equal(await recordFareDispute(fake,less,ledger),'unposted');
    assert.equal(chargebacks().length,1);
    // A lost answer that names no fare, or a fare on an open dispute, is not trusted.
    answer(p=>({state:'lost',amount_minor:p.amount.amountMinor,currency:'USD',at:p.updatedAt}));
    assert.equal(await recordFareDispute(fake,lost,ledger),'invalid');
    answer(p=>({state:'needs_response',amount_minor:p.amount.amountMinor,currency:'USD',at:p.updatedAt,
      chargeback:{instruction:randomUUID(),payer:PAYER,trip:TRIP}}));
    assert.equal(await recordFareDispute(fake,lost,ledger),'invalid');
    assert.equal(chargebacks().length,1);
  });

  it('acknowledges a held loss without posting it, and does not trust an answer that both holds and charges back',async t=>{
    const {fake,paid,ledger,chargebacks,answer,recorded,process}=await setup(t);
    const opened=fake.control.openDispute(paid.intentRef);
    fake.control.resolveDispute(opened.disputeRef,'lost');
    const at=opened.updatedAt, base={state:'lost',amount_minor:60,currency:'USD',at};
    const [opening,loss]=fake.control.webhooks.deliver();
    for(const bad of [base,{...base,held:'exceeds_fare',chargeback:{instruction:randomUUID(),payer:PAYER,trip:TRIP}},{...base,held:'because'},
      {...base,state:'won',held:'exceeds_fare'},{error:'worker_outdated'}]) {
      answer(()=>bad);
      assert.deepEqual((await process([loss!])).map(d=>d.httpStatus),[503],JSON.stringify(bad));
    }
    answer(()=>({...base,held:'exceeds_fare'}));
    const [held]=await process([opening!]);
    assert.deepEqual([held!.httpStatus,held!.body],[200,{received:true,outcome:'applied'}]);
    assert.equal(chargebacks().length,0);
    // The recorder still allowed it, but the journal found it held by the time it was posted. Any other refusal is retried.
    recorded();
    const journal=async(reason:'held'|'rejected')=>{
      const refusing=t.mock.method(ledger,'post',async()=>({ok:false as const,reason,detail:'conflicting_reports'}));
      const status=(await process([loss!])).map(d=>d.httpStatus);
      assert.equal(refusing.mock.callCount(),1);
      refusing.mock.restore();
      return status;
    };
    assert.deepEqual([await journal('rejected'),await journal('held')],[[503],[200]]);
    assert.equal(chargebacks().length,0);
  });

  it('ignores an intent no trail fare holds, and retries a mismatch or an unavailable store',async t=>{
    const {fake,paid,deliver,answer,fail,chargebacks}=await setup(t);
    answer(()=>null);
    fake.control.openDispute(paid.intentRef);
    const [unknown]=await deliver();
    assert.deepEqual([unknown!.httpStatus,unknown!.body],[200,{received:true,outcome:'ignored'}]);
    answer(()=>({error:'mismatch'}));
    const disputed=fake.control.openDispute(paid.intentRef);
    const [mismatch]=await deliver();
    assert.notEqual(mismatch!.httpStatus,200,'a dispute that names another fare or amount is not acknowledged');
    fail();
    fake.control.resolveDispute(disputed.disputeRef,'lost');
    const [unavailable]=await deliver();
    assert.notEqual(unavailable!.httpStatus,200,'the processor retries until the dispute is stored');
    assert.equal(chargebacks().length,0);
  });
});

describe('recovering trail fare losses the journal lacks, with no webhook',()=>{
  type Owed={processor:string;recipient:string|null;dispute:string;amount_minor:number;currency:string;at:string;
    chargeback:{instruction:string;payer:string;trip:string};journal_key:string};
  // trail_unposted_fare_losses over a real in-memory journal: a loss is owed exactly while its key is not posted.
  function setup(t:TestContext,count:number,held:{fare:string;reason:string}[]=[]) {
    const ledger=createMemoryLedger();
    const losses:Owed[]=Array.from({length:count},(_,i)=>{
      const base={processor:'fake',recipient:i%2 ? 'acct_'+i : null,dispute:'dp_'+i,amount_minor:10+i,currency:'USD',at:'2026-12-16T12:00:00.000+00:00',
        chargeback:{instruction:randomUUID(),payer:randomUUID(),trip:randomUUID()}};
      return {...base,journal_key:planFareChargeback(base.processor,base.recipient,base.dispute,{...base,state:'lost'}).key};
    }).sort((a,b)=>a.journal_key<b.journal_key ? -1 : 1);
    const reads:(string|null)[]=[];
    const page=2;
    let down=false;
    const owed=()=>losses.filter(l=>!ledger.postings.has(l.journal_key));
    _setTestServiceClient({rpc:async(fn:string,args:{after_key:string|null;page:number})=>{
      assert.equal(fn,'trail_unposted_fare_losses','recovery reads nothing else');
      reads.push(args.after_key);
      if(down) return {data:null,error:{message:'unavailable'}};
      const rest=owed().filter(l=>args.after_key===null || l.journal_key>args.after_key);
      return {data:structuredClone({losses:rest.slice(0,Math.min(page,args.page)),owed:owed().length,posted:losses.length-owed().length,held}),error:null};
    }} as never);
    t.after(()=>_setTestServiceClient(null));
    const entries=()=>[...ledger.postings.values()].flatMap(p=>p.entries);
    return {ledger,losses,reads,owed,entries,fail:(v:boolean)=>{down=v;}};
  }

  it('reports without posting, then posts each owed loss once across pages, and a repeat finds nothing',async t=>{
    const held=[{fare:randomUUID(),reason:'conflicting_reports'}];
    const {ledger,losses,entries}=setup(t,5,held);
    const dry=await recoverFareChargebacks(ledger,false);
    assert.deepEqual(dry,{found:5,posted:0,replayed:0,refused:{},after:{owed:5,posted:0},held});
    assert.equal(ledger.postings.size,0);
    const run=await recoverFareChargebacks(ledger,true);
    assert.deepEqual(run,{found:5,posted:5,replayed:0,refused:{},after:{owed:0,posted:5},held});
    for(const l of losses) {
      const p=ledger.postings.get(l.journal_key)!;
      assert.deepEqual([p.kind,p.subjectId,p.fare,p.currency,p.externalRef],['chargeback',l.chargeback.instruction,
        {payer:l.chargeback.payer,trip:l.chargeback.trip},'USD',l.dispute]);
      assert.deepEqual(p.entries.map(e=>[e.account,e.amountMinor]),[['user_receivable',l.amount_minor],['processor_clearing',-l.amount_minor]]);
    }
    assert.equal(entries().reduce((sum,e)=>sum+e.amountMinor,0),0);
    assert.deepEqual(await recoverFareChargebacks(ledger,true),{found:0,posted:0,replayed:0,refused:{},after:{owed:0,posted:5},held});
    assert.equal(ledger.replays(),0);
  });

  it('a refused loss does not hide the ones after it, and stays owed',async t=>{
    const {ledger,losses}=setup(t,5);
    const bad=losses[1]!.journal_key;
    const port={post:async(p:Parameters<typeof ledger.post>[0])=>p.key===bad ? {ok:false as const,reason:'rejected' as const,detail:'fixture'} : ledger.post(p)};
    const run=await recoverFareChargebacks(port,true);
    assert.deepEqual([run.posted,run.refused,run.after],[4,{rejected:1},{owed:1,posted:4}]);
    assert.deepEqual([...ledger.postings.keys()].includes(bad),false);
    const again=await recoverFareChargebacks(ledger,true);
    assert.deepEqual([again.found,again.posted,again.after.owed],[1,1,0]);
  });

  it('a loss the journal finds held while the run is posting is not booked, and is returned as held, not refused',async t=>{
    const held:{fare:string;reason:string}[]=[];
    const {ledger,losses}=setup(t,3,held);
    const late=losses[0]!;
    const port={post:async(p:Parameters<typeof ledger.post>[0])=>{
      if(p.key!==late.journal_key) return ledger.post(p);
      losses.splice(losses.indexOf(late),1);held.push({fare:late.chargeback.instruction,reason:'conflicting_reports'});
      return {ok:false as const,reason:'held' as const,detail:'conflicting_reports'};
    }};
    assert.deepEqual(await recoverFareChargebacks(port,true),{found:3,posted:2,replayed:0,refused:{},after:{owed:0,posted:2},held});
    assert.equal(held.length,1);
    assert.equal(ledger.postings.has(late.journal_key),false);
  });

  it('stops at an unavailable journal, and a restart after a lost acknowledgement finishes without a second posting',async t=>{
    const {ledger,reads}=setup(t,5);
    ledger.setAvailable(false);
    const stopped=await recoverFareChargebacks(ledger,true);
    assert.deepEqual([stopped.posted,stopped.refused,stopped.after],[0,{ledger_unavailable:1},{owed:5,posted:0}]);
    assert.equal(reads.length,2,'it did not walk the remaining pages');
    ledger.setAvailable(true);
    // The third posting lands, but its answer never arrives and the run dies there.
    let n=0;
    const dies={post:async(p:Parameters<typeof ledger.post>[0])=>{const r=await ledger.post(p);if(++n===3) throw Error('connection lost');return r;}};
    await assert.rejects(recoverFareChargebacks(dies,true),/connection lost/);
    assert.equal(ledger.postings.size,3);
    const resumed=await recoverFareChargebacks(ledger,true);
    assert.deepEqual([resumed.found,resumed.posted,resumed.replayed,resumed.after],[2,2,0,{owed:0,posted:5}]);
    assert.equal(ledger.replays(),0);
  });

  it('two runners that read the same owed losses book each one once',async t=>{
    const {ledger}=setup(t,5);
    let nested:Awaited<ReturnType<typeof recoverFareChargebacks>>|null=null;
    // The second runner starts and finishes between the first one's read and its first posting.
    const slow={post:async(p:Parameters<typeof ledger.post>[0])=>{nested??=await recoverFareChargebacks(ledger,true);return ledger.post(p);}};
    const first=await recoverFareChargebacks(slow,true);
    assert.deepEqual([nested!.posted,nested!.after.owed],[5,0]);
    assert.deepEqual([first.found,first.posted,first.replayed,first.after],[5,0,2,{owed:0,posted:5}],'its first page replays, then nothing is left');
    assert.equal(ledger.postings.size,5);
  });

  it('the operator script reads unless told to apply, exits 0 only when nothing is owed or held, and prints no payer or reference',async t=>{
    const held=[{fare:randomUUID(),reason:'exceeds_fare'}];
    const {ledger,losses}=setup(t,3,held);
    const lines:string[]=[];
    let connected=0;
    const script=(...args:string[])=>recoverTrailChargebacks([...args,'--target=cifixture'],'https://cifixture.supabase.co',()=>{connected++;return ledger;},l=>lines.push(l));
    assert.equal(await script('--aply'),2);
    assert.equal(connected,0,'a refused run builds no client');
    assert.equal(await script(),1);
    assert.equal(ledger.postings.size,0);
    assert.equal(await script('--apply'),1,'a held loss still needs a person');
    assert.equal(ledger.postings.size,3);
    held.length=0;
    assert.equal(await script(),0);
    assert.deepEqual(lines.slice(1).map(l=>JSON.parse(l).mode),['read only','apply','read only']);
    for(const l of losses) for(const secret of [l.dispute,l.journal_key,l.chargeback.payer,l.chargeback.trip]) assert.ok(!lines.join().includes(secret));
  });

  it('the operator script reads nothing until the operator has named the configured project, and builds no client before that',async t=>{
    const {ledger}=setup(t,2);
    const lines:string[]=[];
    let connected=0;
    const run=(args:readonly string[],url='https://cifixture.supabase.co',connect:()=>typeof ledger|null=()=>ledger)=>
      recoverTrailChargebacks(args,url,()=>{connected++;return connect();},l=>lines.push(l));
    const refused:Array<{args:string[];url?:string;why:RegExp}>=[
      {args:[],why:/No --target/},
      {args:['--apply'],why:/No --target/},
      {args:['--target=cifixture','--target=cifixture'],why:/more than once/},
      {args:['--target=cifixture','--apply','--apply'],why:/--apply is given more than once/},
      {args:['--target=cifixture','--dry-run'],why:/Unknown argument "--dry-run"/},
      {args:['--target='],why:/bare project ref/},
      {args:['--target=CIFIXTURE'],why:/bare project ref/},
      {args:['--target=https://cifixture.supabase.co'],why:/bare project ref/},
      {args:['--target=prodfixture','--apply'],why:/not the one named/},
      {args:['--target=cifixture','--apply'],url:'https://prodfixture.supabase.co',why:/not the one named/},
      {args:['--target=cifixture'],url:'',why:/cannot be compared/},
      {args:['--target=cifixture'],url:'http://127.0.0.1:9',why:/cannot be compared/},
      {args:['--target=cifixture'],url:'https://cifixture.supabase.co.elsewhere.test',why:/cannot be compared/},
    ];
    for(const r of refused) {
      lines.length=0;
      assert.equal(await run(r.args,r.url),2,JSON.stringify(r.args));
      assert.match(lines.join(),r.why,JSON.stringify(r.args));
      assert.match(lines.join(),/Nothing was read or posted/);
    }
    assert.deepEqual([connected,ledger.postings.size],[0,0],'no refusal built a client, read or posted');
    assert.deepEqual(planChargebackRecovery(['--apply','--target=cifixture'],'https://cifixture.supabase.co/'),{ok:true,apply:true,target:'cifixture'});
    assert.equal(await run(['--target=cifixture'],undefined,()=>null),2,'a confirmed target with no client is refused too');
    assert.deepEqual([connected,ledger.postings.size],[1,0]);
    assert.equal(await run(['--target=cifixture']),1,'confirmed: it reads, and two losses are owed');
    assert.deepEqual([connected,ledger.postings.size],[2,0]);
  });

  it('never posts under a key the database did not look for, and throws when the store is unavailable or malformed',async t=>{
    const {ledger,losses,fail}=setup(t,2);
    const real=losses[0]!.journal_key;
    losses[0]!.journal_key='0'.repeat(64);
    const run=await recoverFareChargebacks(ledger,true);
    assert.deepEqual([run.posted,run.refused,run.after.owed],[1,{key_differs:1},1]);
    assert.equal(ledger.postings.has(real),false);
    fail(true);
    await assert.rejects(recoverFareChargebacks(ledger,true));
    _setTestServiceClient({rpc:async()=>({data:{losses:[],owed:0,posted:0},error:null})} as never);
    await assert.rejects(recoverFareChargebacks(ledger,true));
  });
});

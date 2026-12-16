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
import {it,type TestContext} from 'node:test';
import {createClient} from '@supabase/supabase-js';
import {_setTestServiceClient} from '../lib/supabase.js';
import {shadowReplanReviewedTrip} from '../lib/masterRanking/tripsHandoff.js';
import {personalFareExposure,readTrailFundingSnapshot,type FundingVisit,type TrailFareOwners,
  type TrailFundingSnapshot} from '../services/payments/trailFareAuthority.js';
import type {PaymentProvider} from '../services/payments/PaymentProvider.js';

const fixture=JSON.parse(readFileSync(new URL('./fixtures/trailThreeStopDeparture.json',import.meta.url),'utf8'));
const now:number=fixture.now;
const [A,B,C]=(fixture.job.people as {id:string}[]).map(p=>p.id) as [string,string,string];
const exampleFile=new URL('./fixtures/trailFundingSnapshot.example.json',import.meta.url);
// Receipts bought under another request of the same trip, one quote per visit.
const OTHER_REQUEST='b2222222-2222-4222-8222-222222222201', OTHER_VERSION='b2222222-2222-4222-8222-222222222202';
const QUOTE={A:'b2222222-2222-4222-8222-2222222222a1',B:'b2222222-2222-4222-8222-2222222222b1',
  J:'b2222222-2222-4222-8222-2222222222c1',F:'b2222222-2222-4222-8222-2222222222f1'};
const settlement={processor:'fake',chargeModel:'platform',recipientRef:null,recipientCountry:null};
const READS=['trail_fare_plan','trail_fare_instruction','trail_fare_context','trail_other_reservations','trail_service_evidence'];

type Visit=FundingVisit&Record<string,unknown>;
type Locator={trip:string;request:string;quote:string;line:number;receipt:string};
type Row=Record<string,any>&{id:string;binding:Record<string,any>&{locator:Locator}};
const key=(ref:Locator)=>[ref.trip,ref.request,ref.quote,ref.line,ref.receipt].join('|');
interface World {
  job:any; rows:Record<string,Row[]>; native:Record<string,Record<string,unknown>[]>;
  held:Record<string,Record<string,string>>; services:Record<string,Record<string,{known:string;selected:string}>>;
  receipts:Map<string,Record<string,any>>; canceled:Set<string>; intents:Map<string,Record<string,unknown>>;
  contexts:Record<string,unknown>; calls:string[]; writes:string[]; planReads:number;
  onPlanRead?:(n:number,plan:any)=>void;
}

function world() {
  const job=structuredClone(fixture.job);
  job.people[0].facts.budget_minor=150;
  job.people[0].facts.reserve_minor=20;
  job.people[2].facts.currency_limits={JPY:{budget_minor:5000,reserve_minor:500}};
  for(const p of job.people) p.facts.goals.food.target=5;
  const w:World={job,rows:{},native:{},held:{[A]:{USD:'15'},[C]:{JPY:'300'}},services:{},
    receipts:new Map(),canceled:new Set(),intents:new Map(),contexts:{},calls:[],writes:[],planReads:0};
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

/** One payer instruction for a visit, its carrier receipt and (when charged) its processor intent. */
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
    void_requested:false,withdrawn:false,claimed,
    intent:claimed?{processor:'fake',intentRef:'pi-'+id,chargeModel:'platform',recipientRef:null}:null,
    binding:{trip_id:w.job.trip,revision_digest:'a'.repeat(64),quote_digest:'b'.repeat(64),payer:o.payer,currency,amount_minor:o.amount,
      locator,native_amount_minor:o.amount,issuer:'museum',booking:'booking-'+o.receipt,native_receipt:o.receipt,settlement}};
  (w.rows[o.payer]??=[]).push(row);
  const start=o.visit.starts[0]!;
  w.receipts.set(key(locator),{locator,issuer:'museum',booking:row.binding.booking,receipt:o.receipt,settlement,state:'confirmed',
    terms:{service:{kind:'activity',issuer:'museum',occurrence:'slot-'+o.visit.id},stop:'d4444444-4444-4444-8444-444444444401',
      place:'d4444444-4444-4444-8444-444444444402',start,end:start+1800,currency,price:o.amount,passengers:[o.payer],
      source_revision:o.visit.source_revision,source_receipt:o.visit.source_receipt},
    billing:{currency,amount_minor:o.amount,shares:o.shares??{[o.payer]:o.amount}},valid_until:o.valid_until??now+300});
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
      if(!READS.includes(fn)) {
        w.writes.push(fn);
        // The dispatch reader records what it observed. The snapshot never may.
        if(fn==='trail_link_fare_intent') {
          const {at,captured,refunded,capturable,state}=args.observed;
          return Response.json({at,captured,refunded,capturable,state});
        }
        return Response.json(null);
      }
      if(fn==='trail_fare_plan') {
        assert.deepEqual(args,{actor:A,target:w.job.trip,request_id:w.job.request,version_id:w.job.version});
        const plan=structuredClone(w.job);
        w.onPlanRead?.(++w.planReads,plan);
        return Response.json(plan);
      }
      if(fn==='trail_fare_instruction') {
        assert.deepEqual([args.request_id,args.op,args.p],[null,'budget',{}]);
        return Response.json({instructions:w.rows[args.actor]??[],native:w.native[args.actor]??[]});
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
    lookup:async(ref:Locator)=>structuredClone(w.receipts.get(key(ref))??null),
    readCancellation:async(ref:Locator)=>{
      const r=w.receipts.get(key(ref));
      return w.canceled.has(key(ref)) && r ? {locator:ref,issuer:'museum',booking:r.booking,native_receipt:r.receipt,
        void_receipt:'void-'+r.receipt,state:'canceled',billing:'void_uncaptured',retained_minor:0} : null;
    }};
  const payments={id:'fake',getPaymentIntent:async(h:{intentRef:string})=>{
    const s=w.intents.get(h.intentRef);
    return s ? {status:'ok',provider:'fake',value:structuredClone(s)} : {status:'unavailable',provider:'fake'};
  }} as unknown as PaymentProvider;
  return {carriers:new Map([['museum',museum]]),payments};
}

async function snapshot(w:World,visits:readonly FundingVisit[],scope:Partial<Record<'generation'|'surface',unknown>>={}) {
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

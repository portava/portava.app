// Run from artifacts/api-server. All RPCs are local in-memory fixtures.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {createClient}=createRequire(resolve('package.json'))('@supabase/supabase-js');
const api=file=>import(pathToFileURL(resolve('src',file)).href);
const {_setTestServiceClient}=await api('lib/supabase.ts');
const {readTrailFundingSnapshot}=await api('services/payments/trailFareAuthority.ts');
const {job,now}=JSON.parse(readFileSync('src/test/fixtures/trailThreeStopDeparture.json','utf8'));
const actor=job.attendees[0],first=job.binding.stops[0];
const key=i=>'b2222222-2222-4222-8222-'+String(i).padStart(12,'0');
const scope={actor,trip:job.trip,request:job.request,version:job.version,generation:job.generation,quote:job.quote,surface:job.binding.surface};
const start=first.start+first.duration;
const visit={id:'A',source_key:'source-A',source_revision:1,source_receipt:'visit-A',quote:key(30),
  starts:[start],place:first.place,duration:30,attendees:job.attendees,price:{USD:60},costs:{[actor]:{USD:60}}};
const locator={trip:job.trip,request:key(40),quote:visit.quote,line:0,receipt:visit.source_receipt};
const settlement={processor:'fake',chargeModel:'platform',recipientRef:null,recipientCountry:null};
const share={canceled:false,provider:'museum',booking:'booking-A',native_receipt:'paid-A',settlement,
  locator,version:key(41),currency:'USD',amount:60,quote_digest:'a'.repeat(64),revision_digest:'b'.repeat(64)};
const original={locator,issuer:'museum',booking:share.booking,receipt:share.native_receipt,settlement,state:'confirmed',
  terms:{service:{kind:'activity',issuer:'museum',occurrence:'slot-A'},stop:key(42),place:first.place,
    start,end:start+visit.duration,currency:'USD',price:60,passengers:job.attendees,source_revision:1,source_receipt:'visit-A'},
  billing:{currency:'USD',amount_minor:60,shares:{[actor]:60}},valid_until:now+300};
const unexpected=[];
_setTestServiceClient(createClient('http://127.0.0.1:1','fixture',{auth:{persistSession:false,autoRefreshToken:false},
  global:{fetch:async(url,init)=>{
    const fn=String(url).split('/').pop(),args=JSON.parse(String(init?.body));
    if(fn==='trail_fare_plan') return Response.json(job);
    if(fn==='trail_fare_instruction' && args.op==='budget')
      return Response.json({instructions:[],native:args.actor===actor?[share]:[]});
    if(fn==='trail_other_reservations') return Response.json('0');
    if(fn==='trail_service_evidence') return Response.json({known:'0',selected:'0'});
    unexpected.push(fn);
    throw new Error('Unexpected operation');
  }}}));
// Keep the original nine-case replay independently reproducible. The extra
// controls change a single field of the same response, never the reviewed facts.
const identity=process.argv.includes('--identity');
const linked=process.argv.includes('--linked');
if(linked) {
  // This is the private proof that Trips now passes to the Payments reader.
  // The reviewed group route command never substitutes for this service quote.
  visit.prior={request:locator.request,version:share.version,quote:locator.quote,line:locator.line,
    receipt:share.native_receipt,booking:share.booking,stop:original.terms.stop,service:original.terms.service};
  visit.booking_service=visit.prior.service;
  visit.stop=visit.prior.stop;
}
const cases=linked?[
  ['linked booking',()=>{},60],
  ['different occurrence',r=>r.terms.service.occurrence='slot-B'],
  ['different service type',r=>r.terms.service.kind='transport'],
  ['different booked stop',r=>r.terms.stop=key(886)],
  ['other booking',r=>r.booking='booking-B'],
  ['other receipt',r=>r.receipt='paid-B'],
]:identity?[
  ['unchanged',()=>{},60],
  ['same people in reverse order',r=>r.terms.passengers.reverse(),60],
  ['duplicate passenger',r=>r.terms.passengers.push(actor)],
  ['substituted passenger',r=>r.terms.passengers[1]=key(888)],
  ['different issuer inside service terms',r=>r.terms.service.issuer='another-issuer'],
  ['another billed payer above the full amount',r=>r.billing.shares[job.attendees[1]]=1],
  ['different settlement recipient',r=>r.settlement.recipientRef='other-destination'],
  ['different issuer on receipt',r=>r.issuer='another-issuer'],
  ['different booking',r=>r.booking='other-booking'],
  ['different native receipt',r=>r.receipt='other-receipt'],
  ['different quote on locator',r=>r.locator.quote=key(887)],
  ['different line on locator',r=>r.locator.line++],
  ['unconfirmed',r=>r.state='pending'],
  ['expires exactly now',r=>r.valid_until=now],
]:[
  ['unchanged',()=>{},60],
  ['different venue',r=>r.terms.place=key(888)],
  ['missing attendee',r=>r.terms.passengers=[actor]],
  ['different end',r=>r.terms.end++],
  ['different gross price',r=>r.terms.price++],
  ['different source revision',r=>r.terms.source_revision++],
  ['different billing total',r=>r.billing.amount_minor++],
  ['different settlement',r=>r.settlement.processor='other'],
  ['different source receipt',r=>r.terms.source_receipt='other'],
];
let failures=0;
for(const [label,change,expected=0] of cases) {
  const receipt=structuredClone(original); change(receipt);
  const owners={carriers:new Map([['museum',{lookup:async()=>receipt}]])};
  const result=await readTrailFundingSnapshot(scope,[visit],owners,()=>now);
  const credited=result?.complete?result.credits.reduce((n,l)=>n+l.amount,0):0;
  const ok=credited===expected && (!result?.complete || result.exposure[actor].USD===60);
  console.log(ok?'PASS':'FAIL',label,JSON.stringify({credited,exposure:result?.exposure[actor].USD,complete:result?.complete}));
  if(!ok) failures++;
}
_setTestServiceClient(null);
assert.deepEqual(unexpected,[]);
console.log('Unexpected operations',unexpected.length,'failed comparisons',failures);
if(failures) process.exitCode=1;

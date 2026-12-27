import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { trailMovement } from '../../lib/masterRanking/trailMovement.js';
import { z } from 'zod';
import { getServiceClient } from '../../lib/supabase.js';
import { fakePaymentProviderPermitted } from '../../lib/paymentsMode.js';
import { evaluateReviewedTrip } from '../../lib/masterRanking/tripsHandoff.js';
import { rankingDigest } from '../../lib/masterRanking/rank.js';
import { getPaymentProvider } from './providerRegistry.js';
import { intentCounters } from './paymentEventFold.js';
import { PAYMENT_INTENT_STATES, intentHandle, type PaymentIntentSnapshot, type PaymentProvider, type PaymentResult, type RefundSearch, type RefundSnapshot, type CreatePaymentIntentRequest } from './PaymentProvider.js';

const id=z.string().uuid(), n=z.number().int().nonnegative().safe();
const amount=n.positive().max(9_000_000_000_000_000), currency=z.string().regex(/^[A-Z]{3}$/);
const digest=z.string().regex(/^[0-9a-f]{64}$/);
const name=z.string().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/);
const locator=z.object({trip:id,request:id,quote:id,line:n,receipt:name});
const allocation=z.object({trip_id:id,revision_digest:digest,quote_digest:digest,payer:id,currency,amount_minor:amount});
const travelTerms=z.object({
  leg:z.object({from_stop:id,to_stop:id,depart_from:n,depart_until:n,fare:amount,currency,mode:name,
    provider:name}).passthrough(), passengers:z.array(id).min(1),from_place:id,to_place:id
}).passthrough();
const serviceTerms=z.object({service:z.object({kind:z.enum(['flight','stay','activity','transport','other']),
  issuer:name, occurrence:name, movement:trailMovement.optional()}),stop:id,place:id,start:n,end:n,currency,price:amount,
  passengers:z.array(id).min(1),source_revision:n,source_receipt:name}).strict();
const line=z.object({line:n,provider:name,locator,allocation,shares:z.record(id,n),terms:z.union([serviceTerms,travelTerms])});
const context=z.object({request:id,version:id,quote:id,generation:n,revision:n,valid_until:n,can_authorize:z.boolean(),lines:z.array(line)});
const settlement=z.object({processor:name,chargeModel:z.enum(['platform','direct','destination']),recipientRef:name.nullable(),recipientCountry:z.string().length(2).nullable()}).strict();
const cancellation=z.object({locator,issuer:name,booking:name,native_receipt:name,void_receipt:name,
  state:z.literal('canceled'),billing:z.literal('void_uncaptured'),retained_minor:z.literal(0)});
// Each carrier credit is one immutable, payer-specific cancellation adjustment.
const credit = z.object({locator, issuer:name, booking:name, native_receipt:name, credit:name,
  payer:id, currency, amount_minor:amount, state:z.literal('refund_authorized')});
const receipt=z.object({locator,terms:z.unknown(),issuer:name,booking:name,receipt:name,settlement,billing:z.object({currency,amount_minor:amount,shares:z.record(id,n)}),valid_until:n,state:z.literal('confirmed')});
const handle=z.object({processor:name,intentRef:name,chargeModel:z.enum(['direct','platform','destination']),recipientRef:name.nullable()});
const observation=z.object({at:z.string().datetime({offset:true}),captured:n,refunded:n,capturable:n,state:z.enum(PAYMENT_INTENT_STATES as [string,...string[]])});
// The current state of each processor dispute on the charge (4320). The service
// client sends trail_fare_instruction only once 4320's receipt is present.
const fareDispute=z.object({state:z.enum(['needs_response','under_review','won','lost']),amount_minor:amount,currency,
  at:z.string().datetime({offset:true})});
// 4395: another payment for the same activity, from other fares, may still be taken or was taken: anybody's on the trip.
const earlierPayment=z.enum(['pending','taken']).nullable().optional();
const instruction=z.object({id,created_at:z.string().datetime({offset:true}),request:id,version:id,quote:id,line:n,provider:name,amount,currency,until:n,
  refund_pending_minor:n.optional(),refund_rejected_count:n.optional(),refund_credited_minor:n.optional(),returned_outside_minor:n.optional(),last_verified:observation.nullable(),native_canceled:z.boolean(),
  binding:allocation.extend({locator,native_amount_minor:amount,issuer:name,booking:name,native_receipt:name,settlement,valid_until:n.optional()}),void_requested:z.boolean(),
  // `returned_outside_minor`: what operators recorded as sent back by hand (4395). The processor knows nothing about it.
  // 4385: a capture was claimed and the processor's answer to it is not on record yet.
  // 4395: somebody asked to cancel it. A request, never an outcome. `withdrawal_paused`: its payer asked to withdraw
  // while somebody else's share of the fare was charged. It is neither released nor charged until that is settled.
  withdrawn:z.boolean(),claimed:z.boolean(),capture_pending:z.boolean().optional(),cancel_requested:z.boolean().optional(),share_ended:z.boolean().optional(),share_unsettled:z.boolean().optional(),terms_changed:z.boolean().optional(),
  share_waiting:z.boolean().optional(),others_unpaid:z.boolean().optional(),withdrawal_paused:z.boolean().optional(),earlier_payment:earlierPayment,intent:handle.nullable(),disputes:z.array(fareDispute).optional()});
export const fareDecision=z.discriminatedUnion('action',[
  z.object({action:z.literal('authorize'),line:n,token:digest}).strict(),
  z.object({action:z.literal('withdraw'),instruction:id}).strict(),
  z.object({action:z.literal('request_cancel'),instruction:id}).strict(),
  z.object({action:z.literal('keep'),instruction:id}).strict(),
  z.object({action:z.literal('place_hold'),instruction:id}).strict(),
  z.object({action:z.literal('capture'),instruction:id}).strict(),
  z.object({action:z.literal('request_refund'),instruction:id,token:digest}).strict(),
  z.object({action:z.literal('request_void'),instruction:id}).strict(),
]);
type Context=z.infer<typeof context>;
type Line=z.infer<typeof line>;
type History=z.infer<typeof instruction>;
export interface FareOwner {
  // Read from the carrier's booking system by the issuer's original quote locator.
  // The expected booking, passengers, terms and price are deliberately not supplied.
  lookup(ref:z.infer<typeof locator>):Promise<unknown>;
  // The newest credit of this payer, and it goes on being stated until there is a newer one. A credit is never changed: another amount is another credit.
  // Only the one that is stated now is offered to the payer. An earlier one that was not taken has to go back by hand (4395).
  readRefundCredit?(ref:z.infer<typeof locator>,payer:string):Promise<unknown>;
  readCancellation?(ref:z.infer<typeof locator>):Promise<unknown>;
}
type FarePricing=Omit<CreatePaymentIntentRequest,'idempotencyKey'|'reference'|'payerProfileId'|'capture'>;
export interface TrailFareOwners {
  // Only the configured local checkout owner supplies the payer method and the priced breakdown.
  readonly checkout?: (scope:FareScope, instruction:string, invoice:z.infer<typeof allocation> & {native_receipt:string})=>
    Promise<{pricing:FarePricing;paymentMethodRef:string}|null>;
  readonly carriers:ReadonlyMap<string,FareOwner>;
  readonly payments?:PaymentProvider;
}

export interface FareScope {actor:string;target:string;request_id:string}
// A funding snapshot pass passes `trace` to record each store reply it reads.
async function rpc(name:string,args:Record<string,unknown>,trace?:Trace) {
  const client=getServiceClient();
  if (!client) throw new Error('Trips storage unavailable');
  const result=await client.rpc(name,args);
  if(result.error) {
    if(trace) traceOf(trace,'store.'+name,args,{thrown:true});
    // Another case has the credit that this is about (takeOverCredit). The tables refuse it, and a trigger has only an error for that. It means what the functions say themselves of a case that said that it sends the money.
    if(result.error.code==='TF409') return {error:'other_case',case:result.error.details};
    // What a case took over may have left already, and this does not fit into the rest of the charge beside it.
    if(result.error.code==='TF413') return {error:'too_much'};
    // Waiting for its database upgrade (`missing`), or unable to tell: try again later. The error handler reads status and code.
    // Our own check says SCHEMA_MISSING for what is on its list. For anything else PostgREST or PostgreSQL says that there is no such function.
    const missing=['SCHEMA_MISSING','PGRST202','42883'].includes(result.error.code);
    throw Object.assign(new Error('Trips storage unavailable'),
      missing || result.error.code==='SCHEMA_UNKNOWN' ? {status:503,code:'degraded_unavailable',missing} : {});
  }
  if(trace) traceOf(trace,'store.'+name,args,result.data);
  return result.data;
}
async function current(scope:FareScope,trace?:Trace) {
  const value=await rpc('trail_fare_context',{actor:scope.actor,target:scope.target,request_id:scope.request_id},trace);
  if(value?.error) return null;
  return context.parse(value);
}
/** What the carrier says about a fare now. `other`: it confirms this fare, and not for what the review says, such as
 * another price. `past`: the time for it is over. Null: nothing that can be used, or the booking was released. */
async function carrierAnswer(ctx:Context,l:Line,owners?:TrailFareOwners) {
  const source=owners?.carriers.get(l.provider);
  if(!source || !ctx.can_authorize) return null;
  try {
    const v=receipt.safeParse(await source.lookup(l.locator));
    if(!v.success || v.data.issuer!==l.provider || !isDeepStrictEqual(v.data.locator,l.locator)) return null;
    if(source.readCancellation) {
      const canceled=await source.readCancellation(l.locator);
      // This optional lookup is scoped to the original locator. Conflicting or
      // unreadable cancellation evidence must never mint fresh payment authority.
      if(canceled!=null) return null;
    }
    if(!isDeepStrictEqual(v.data.terms,l.terms) || v.data.billing.currency!==l.allocation.currency ||
      v.data.billing.amount_minor!==('leg' in l.terms?l.terms.leg.fare:l.terms.price) || !isDeepStrictEqual(v.data.billing.shares,l.shares)) return 'other' as const;
    const until=Math.min(ctx.valid_until,v.data.valid_until);
    const p={version:ctx.version,quote:ctx.quote,generation:ctx.generation,revision:ctx.revision,line:l.line,
      allocation:l.allocation,issuer:l.provider,booking:v.data.booking,receipt:v.data.receipt,settlement:v.data.settlement,until};
    return {p,token:rankingDigest(p),past:until<=Math.floor(Date.now()/1000)};
  } catch {return null;}
}
/** Only what the review says, and while there is time for it. */
async function verified(ctx:Context,l:Line,owners?:TrailFareOwners) {
  const answer=await carrierAnswer(ctx,l,owners);
  return answer && answer!=='other' && !answer.past ? {p:answer.p,token:answer.token} : null;
}
// An open or lost dispute contests the charge: the payer's bank may already have
// returned the money, so it can be neither refunded nor credited again. A won
// dispute leaves the charge standing. Exposure keeps the full charge either way.
function contested(row:{disputes?:z.infer<typeof fareDispute>[]}) {
  return (row.disputes??[]).some(d=>d.state!=='won');
}
async function history(actor:string,target:string,request_id:string|null) {
  const result=await rpc('trail_fare_instruction',{actor,target,request_id,op:'history',p:{}});
  return z.array(instruction).parse(result.instructions);
}
function checkedObservation(s:PaymentIntentSnapshot) {
  const v=observation.safeParse({at:s.updatedAt,captured:s.amountCapturedMinor,refunded:s.amountRefundedMinor,capturable:s.amountCapturableMinor,state:s.state});
  if(!v.success || v.data.refunded>v.data.captured || v.data.captured>s.amount.amountMinor-v.data.capturable ||
    (['succeeded','canceled'].includes(s.state) && v.data.capturable!==0) || (s.state==='succeeded' && v.data.captured===0)) return null;
  return v.data;
}
async function recordObservation(provider:PaymentProvider,s:PaymentIntentSnapshot) {
  const v=checkedObservation(s);
  if(!v) return null;
  return observation.nullable().parse(await rpc('trail_link_fare_intent',{instruction_id:s.reference.id,provider:provider.id,
    handle:intentHandle(s),observed:{...s.amount,...v,rank:intentCounters(s)[2]}}));
}
// A read-only caller checks the processor's reply the same way but records nothing.
// `stored` hears when the reply added an observation the row did not have.
async function paymentStatus(row:History,provider:PaymentProvider,persist=true,stored?:()=>void) {
  const unknown={state:'reconciling',processorExposure:row.amount};
  if(!row.claimed) return {processorExposure:0,state:row.withdrawn?'withdrawn':row.until<=Math.floor(Date.now()/1000)?'expired':'authorized_by_payer'};
  if(!row.intent || provider.id!==row.intent.processor) return unknown;
  try {
    const result=await provider.getPaymentIntent(row.intent);
    if(result.status!=='ok' || result.provider!==provider.id) return unknown;
    const s=result.value;
    if(s.reference.kind!=='trail_fare' || s.reference.id!==row.id || s.amount.currency!==row.currency ||
      s.amount.amountMinor!==row.amount || s.capture!=='manual' || !isDeepStrictEqual(intentHandle(s),intentHandle(row.intent)) ||
      !n.safeParse(s.amountCapturedMinor).success || !n.safeParse(s.amountRefundedMinor).success ||
      !n.safeParse(s.amountCapturableMinor).success || s.amountCapturableMinor>row.amount-s.amountCapturedMinor ||
      s.amountCapturedMinor>row.amount || s.amountRefundedMinor>s.amountCapturedMinor) return unknown;
    const recorded=persist ? await recordObservation(provider,s) : checkedObservation(s);
    if(!recorded) return unknown;
    if(persist && !isDeepStrictEqual(recorded,row.last_verified)) stored?.();
    const {captured,refunded,capturable,state:processorState}=recorded;
    const state=refunded>0?(refunded===captured?'refunded':'partially_refunded'):
      captured>0?(captured===row.amount?'captured':'partially_captured'):
      processorState==='canceled'?'canceled':processorState==='requires_capture'?'held':'pending';
    // A dispatched authorization with no definitive outcome encumbers the full approved amount.
    // An authenticated capture replaces the hold. Only a confirmed refund reduces net spending.
    const terminal=processorState==='canceled' || processorState==='succeeded';
    if(terminal && (capturable!==0 || (processorState==='succeeded' && captured===0))) return unknown;
    const held=terminal ? 0 : processorState==='requires_capture' && capturable>0
      ? capturable : row.amount-captured;
    const fullHold=state==='held' && capturable===row.amount && s.state==='requires_capture' && s.amountCapturableMinor===row.amount;
    return {state,captured,refunded,fullHold,processorExposure:held+(captured-refunded)};
  } catch {return unknown;}
}
type Status=Awaited<ReturnType<typeof paymentStatus>>;
const tookMoney=(status:Status)=>'captured' in status && (status.captured??0)>0;
// What the processor may still reserve. It says nothing about the permission or about money taken.
// 'releasing' lasts until the processor says the payment is canceled: until then a hold may stand, or still land.
// What it once said about money taken or a cancelled payment stays true, also while it cannot be read.
function holdState(row:History,status:Status) {
  if(!row.claimed || tookMoney(status) || row.last_verified?.captured) return 'none' as const;
  if(status.state==='canceled' || row.last_verified?.state==='canceled') return 'released' as const;
  if(row.withdrawn) return 'releasing' as const;
  return status.state==='held' ? 'held' as const : 'unknown' as const;
}
/** Hears why a release did not get further. It decides nothing. */
type Unfinished=(why:unknown)=>void;
/**
 * The processor never answered the creation of this payment, so there is nothing to cancel by. The
 * same creation under the same key gives the same payment. One that was never linked was never
 * confirmed either, so it holds nothing, and it is cancelled right away.
 */
async function linkLost(row:History,owners:TrailFareOwners|undefined,unfinished?:Unfinished) {
  const b=row.binding, scope={actor:b.payer,target:b.trip_id,request_id:row.request};
  const checkout=await owners?.checkout?.(scope,row.id,{...allocation.parse(b),native_receipt:b.native_receipt});
  if(!owners?.payments || checkout?.pricing.amount.amountMinor!==row.amount || checkout.pricing.amount.currency!==row.currency) {
    unfinished?.('the payment has no reference, and its creation cannot be repeated');
    return row;
  }
  if(await createIntent(owners.payments,scope,row.id,checkout.pricing,unfinished)!=='linked') return row;
  return await ownRow(scope,row.id) ?? row;
}
/**
 * Ends what the processor still holds for a payment whose permission has ended, and reads the
 * result back. Only the processor's own 'canceled' is an ending: from then on it refuses a capture
 * or a hold that a stalled worker still sends. Safe to repeat. A refused or lost attempt leaves
 * the payment as it was, for the next try.
 */
async function releaseHold(ended:History,owners:TrailFareOwners|undefined,reason:'requested_by_payer'|'service_unavailable'='requested_by_payer',unfinished?:Unfinished):Promise<Status> {
  const provider=owners?.payments;
  if(provider?.id!=='fake' || !fakePaymentProviderPermitted()) return {state:ended.claimed?'reconciling':'withdrawn',processorExposure:ended.claimed?ended.amount:0};
  const row=ended.withdrawn && ended.claimed && !ended.intent ? await linkLost(ended,owners,unfinished) : ended;
  const before=await paymentStatus(row,provider);
  // A reply that was not verified names no payment of ours, so nothing is cancelled on the strength of it.
  if(!row.withdrawn || !row.intent || !('captured' in before) || before.captured || before.state==='canceled') return before;
  try {
    // A new key for each try: the processor answers a repeated key with the refusal it gave the first time.
    const asked=await provider.cancelPaymentIntent({intent:row.intent,idempotencyKey:`trail-fare-release:${randomUUID()}:${row.id}`,reason});
    if(asked.status!=='ok') unfinished?.(refusal(asked));
  } catch(why) { unfinished?.(why); /* The payment itself is the authority, also after a lost reply. */ }
  return paymentStatus(row,provider);
}
const refusal=(result:PaymentResult<unknown>)=>'the processor answered '+result.status+('reason' in result ? ': '+result.reason : '');
const outcome=(status:Status)=>tookMoney(status) || status.state==='canceled' ? status.state : 'reconciling';
async function ownRow(scope:FareScope,instructionId:string) {
  return (await history(scope.actor,scope.target,scope.request_id)).find(r=>r.id===instructionId);
}
/**
 * After a confirmed payment withdrawal in the review: releases what that request still holds for this
 * payer. The withdrawal stands whatever happens here, and what is left is taken up by the sweep.
 */
export async function releaseWithdrawnHolds(scope:FareScope,owners?:TrailFareOwners):Promise<{hold:'released'|'releasing'|'unknown'}|null> {
  try {
    const rows=(await history(scope.actor,scope.target,scope.request_id)).filter(r=>r.claimed && r.withdrawn &&
      r.last_verified?.state!=='canceled' && !r.last_verified?.captured);
    const after:Status[]=[];
    for(let start=0;start<rows.length;start+=4) after.push(...await Promise.all(rows.slice(start,start+4).map(r=>releaseHold(r,owners))));
    const open=after.filter(status=>!tookMoney(status));
    return open.length ? {hold:open.every(status=>status.state==='canceled')?'released':'releasing'} : null;
  } catch {return {hold:'unknown'};}
}
const dueRelease=z.object({instruction:id,payer:id,trip:id,request:id});
async function releaseOne(due:z.infer<typeof dueRelease>,owners:TrailFareOwners|undefined,unfinished?:Unfinished) {
  const row=await ownRow({actor:due.payer,target:due.trip,request_id:due.request},due.instruction);
  return row ? outcome(await releaseHold(row,owners,'requested_by_payer',unfinished)) : 'reconciling';
}
async function within<T>(limitMs:number,work:Promise<T>):Promise<T> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error(`no answer within ${limitMs} ms`)),limitMs);})]);
  } finally {clearTimeout(timer);}
}
/**
 * The sweep. Whatever is still held after its permission ended is on the database's list, however it got there.
 * Each payment has `limitMs`, so one that never answers holds nobody up: it is tried again later. `waiting`
 * counts everything that is left, not only what this pass tried. `unfinished` hears why one was not released.
 */
export async function releaseDueHolds(owners:TrailFareOwners|undefined,{most=20,limitMs=15_000,unfinished}:{most?:number;limitMs?:number;
  unfinished?:(instruction:string,why:unknown)=>void}={}):Promise<{tried:number;released:number;taken:number;waiting:number;since:string|null}> {
  const run={tried:0,released:0,taken:0,waiting:0,since:null as string|null};
  if(owners?.payments?.id!=='fake' || !fakePaymentProviderPermitted()) return run;
  const list=z.array(dueRelease).parse(await rpc('trail_fare_due_releases',{most,only_instruction:null}));
  for(let start=0;start<list.length;start+=4) await Promise.all(list.slice(start,start+4).map(async due=>{
    run.tried++;
    const report=(why:unknown)=>unfinished?.(due.instruction,why);
    try {
      const state=await within(limitMs,releaseOne(due,owners,report));
      if(state==='canceled') run.released++; else if(state!=='reconciling') run.taken++;
    } catch(why) {report(why); /* It stays on the list. */}
  }));
  return {...run,...z.object({waiting:n,since:z.string().nullable()}).parse(await rpc('trail_fare_unreleased',{}))};
}
// What trail_fare_operator_row says about one payment (4395), where every reason is explained. `seen` goes back with a request to close the case.
// `return_owed` is what still has to go back. Of it an operator sends `by_hand`, the payer can take `payer_can_take`, and the processor has accepted
// `with_processor` without saying how that ended. `case_by_hand`: what the one who closed the case said that they send, and did not record yet.
// `promise_void`: what of that is not needed any more. `promise_other`: how much of `promise_void` is for something that nobody had credited, so that a credit that came later can be that money. `bank_returned` and `refunded_directly` went back without a name: through the payer's bank, or as a refund that nobody asked for here.
// `unclaimed`: what the payer can take besides that and never asked for. It is owed all the same. `by_itself` below says when it goes back without them.
// `refunds`: every refund and held credit, how it stands, what was sent by hand for it (`sent`), what still has to go back for it (`owes`), and what an operator has to say first (`asks`).
// `guess`: the processor took one back and did not say which, and it may have been another one.
// `maybe_replaced`: those that have to go back by hand although another one came after them.
// `carrier_answered_at`: `over` goes by what the carrier last said about the terms, and this is how old that is.
const openPayment=z.object({instruction:id,trip:id,request:id,payer:id,provider:name,amount,currency,linked:z.boolean(),over:z.boolean(),
  capture_started_at:z.string().nullable(),permission_ended_at:z.string().nullable(),cancel_requested_at:z.string().nullable(),
  operator_canceled_at:z.string().nullable(),operator_case:z.string().nullable(),release_tries:n,release_tried_at:z.string().nullable(),
  last_verified:z.object({at:z.string(),state:z.string()}).nullable(),carrier_answered_at:z.string(),taken:z.boolean(),others_unpaid:z.boolean(),blocks_new_fare:z.boolean(),
  withdrawal_paused:z.boolean(),withdrawal_requested_at:z.string().nullable(),others_withdrawing:z.boolean(),case_closed_at:z.string().nullable(),case_closed_ref:z.string().nullable(),
  refund_refused:z.boolean(),refund_unanswered:z.boolean(),refund_accepted:z.boolean(),refund_after_close:z.boolean(),credit_held:z.boolean(),credit_short:z.boolean(),credit_changed:z.boolean(),refund_ended:z.boolean(),refund_waiting:z.boolean(),
  dispute_open:z.boolean(),bank_after_return:z.boolean(),refund_after_return:z.boolean(),return_corrected:z.boolean(),refund_undone:z.boolean(),
  share_waiting:z.boolean(),earlier_payment:earlierPayment,case_open:z.boolean(),seen:digest,returned_twice:z.boolean(),
  return_owed:n,by_hand:n,payer_can_take:n,with_processor:n,case_by_hand:n,promise_void:n,promise_other:n,unclaimed:n,left:n,returned_outside:n,bank_returned:n,refunded_directly:n,maybe_replaced:z.array(z.string()),
  refunds:z.array(z.object({credit:z.string(),amount:n,state:z.enum(['done','undone','asked','accepted','accepted_after_close','refused','ended','replaced','held','offered','short','by_hand','covered']),
    sent:n,owes:n,same_as:z.string().nullable(),asks:z.enum(['back','changed','new']).nullable(),guess:z.boolean()}))});
/** For what only a newer database knows: an older one has nothing of the kind. Any other failure stays one, so that nobody takes it for "nothing". */
const noneIfMissing=(why:{missing?:boolean}|undefined)=>{if(why?.missing) return []; throw why;};
// What becomes of a credit without its payer. `waits`: it is there for its payer, and `from` is when it goes back by itself. Without `from` something else has to be settled first, or the payer's bank decides.
// `asked`: nobody pressed for it, it was asked for by itself (askDueCredits). `taken`: an operator took it over, `since` then, and `case` has nothing on record for it yet. `stuck`: it was still there a week after its day, so an operator has to settle it.
const byItself=z.object({instruction:id,credit:z.string(),amount:n,how:z.enum(['waits','asked','taken','stuck']),from:z.string().nullable(),case:z.string().nullable(),since:z.string().nullable()});
/** Read once for the whole page. */
async function withByItself(payments:z.infer<typeof openPayment>[]) {
  const said=payments.length ? z.array(byItself).parse(await rpc('trail_fare_by_itself',{instruction_ids:payments.map(payment=>payment.instruction)}).catch(noneIfMissing)) : [];
  return payments.map(payment=>({...payment,by_itself:said.filter(each=>each.instruction===payment.instruction).map(({instruction:_,...credit})=>credit)}));
}
/** A window can contain no open cases and still have a continuation. */
export async function openFarePayments(after:string|null) {
  const page=z.object({payments:z.array(openPayment).max(50),next:id.nullable()})
    .parse(await rpc('trail_fare_payment_window',{after_id:after}));
  if (after && page.next && page.next.toLowerCase() <= after.toLowerCase()) throw new Error('Invalid Trail payment cursor');
  return {...page,payments:await withByItself(page.payments)};
}
/**
 * For operators: any payment, also one that has left the list, by its identifier or a case reference that is on record with it. Exactly as written.
 * After those come the payments of the person whose id it is, because a deletion that waits names the person and not the payment, and those of which a credit was taken over under this case.
 * `payers` is false where the database cannot look for a person yet: an empty answer does not mean there that this person has no payments.
 */
export async function findFarePayments(word:string) {
  const sought={word:word.trim()}, named=z.array(openPayment).parse(await rpc('trail_fare_operator_find',sought));
  let payers=true;
  const theirs=z.array(openPayment).parse(await rpc('trail_fare_operator_find_payer',sought).catch(why=>{payers=false; return noneIfMissing(why);}));
  return {payments:await withByItself([...named,...theirs.filter(one=>!named.some(each=>each.instruction===one.instruction))]),payers};
}
const caseReference=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:\/-]{3,127}$/);
export const operatorCancel=z.object({case:caseReference}).strict();
export const operatorClose=z.object({case:caseReference,seen:digest,by_hand_minor:n}).strict();
/**
 * An operator asks to cancel a payment that has no outcome, without the carrier. The answer is the
 * processor's: 'canceled', what was taken, or 'reconciling'. 'withdrawn' if it was never asked for anything. There is no way to declare one.
 */
export async function operatorCancelFare(operator:string,instructionId:string,caseRef:string,owners?:TrailFareOwners) {
  const asked=await rpc('trail_fare_operator_cancel',{operator,instruction_id:instructionId,case_ref:caseRef});
  if(asked?.error) return {error:z.enum(['invalid','not_found','conflict']).parse(asked.error)};
  const due=dueRelease.parse(asked), row=await ownRow({actor:due.payer,target:due.trip,request_id:due.request},due.instruction);
  // Nothing was sent to the processor, and the claim that would send it is refused from now on.
  if(row && !row.claimed) return {state:'withdrawn'};
  return {state:row ? outcome(await releaseHold(row,owners)) : 'reconciling'};
}
/**
 * An operator closes the case of a payment that was taken. It moves no money and allows no charge, and what waits for that payment goes on waiting.
 * 'refund_waiting': a refund was asked for within the hour, or sent again just now, and has no outcome, so it may be on its way.
 * 'dispute_open': the payer's bank has not decided yet whether it takes the money back. 'too_much': more than can still go back.
 * 'changed': something else has to be settled than what the operator had before them (`seen`, from the list). 'already_closed': under
 * another case, which is named, so that two operators do not both send the money. 'other_case': the same, while the money that case promised is not on record, or while it has a credit of this payment (takeOverCredit).
 * That can be the case that asks: it puts on record what became of that credit before it says that it sends more.
 * 'unclear': money went back without a name, or the carrier changed an amount, and nobody said yet what that means for a refund. Until then nothing is sent for it.
 * 'own_payment': the operator is the payer. The owner decided on 23 December 2026 that somebody else settles it. The same for the three below.
 * `by_hand_minor`: what the operator sends back by hand from now on. The payment stays on the list until that is recorded. Nought: they send nothing.
 */
export async function closeFareCase(operator:string,instructionId:string,said:z.infer<typeof operatorClose>) {
  const done=await rpc('trail_fare_operator_close',{operator,instruction_id:instructionId,case_ref:said.case,seen:said.seen,by_hand:said.by_hand_minor});
  if(done?.error==='already_closed' || done?.error==='other_case') return {error:done.error as 'already_closed'|'other_case',case:z.string().parse(done.case)};
  if(done?.error) return {error:z.enum(['invalid','not_found','conflict','refund_waiting','changed','dispute_open','too_much','unclear','own_payment']).parse(done.error)};
  return z.object({closed:z.literal(true)}).parse(done);
}
/**
 * `credit`: which refund or credit the money is for. Null: for none of them. Left out: the operator did not say, and is asked if it could be several.
 * `whole`: all of it was for this one, although this one does not need so much and the others do ('split' otherwise).
 * Nought: nothing went back for this one beyond what is on record for it, or it is other money than one that came later. So it is still owed.
 */
export const operatorReturn=z.object({case:caseReference,entry:id,amount_minor:n,credit:z.string().min(1).max(500).nullable().optional(),already_sent:z.boolean().optional(),whole:z.boolean().optional()}).strict();
/**
 * `credit` is no further money: it is the same as `same_as`, which has the right amount, or, without that, as money that went back without a name.
 * `smaller`: the operator knows that `same_as` is smaller, and that this is the right amount.
 */
export const operatorReplaced=z.object({case:caseReference,entry:id,credit:z.string().min(1).max(500),same_as:z.string().min(1).max(500).nullable(),smaller:z.boolean().optional()}).strict();
const returnedMoney=z.object({entry:id,instruction:id,trip:id,payer:id,provider:name,amount:n,currency,answer:z.enum(['sent','nothing','same']),credit:z.string().nullable(),same_as:z.string().nullable(),covers:n,
  case:z.string(),recorded_at:z.string(),corrected_at:z.string().nullable(),corrected_case:z.string().nullable()});
/** For operators: every entry about money that went back outside the processor, the newest first, fifty at a time. */
export async function returnedByHand(before:string|null) {
  const returns=z.array(returnedMoney).parse(await rpc('trail_fare_operator_returns',{before}));
  return {returns,next:returns.length===50 ? returns.at(-1)!.entry : null};
}
/**
 * An operator records money that they returned outside the processor. It counts as returned everywhere, and is no refund of the processor.
 * 'refund_waiting': a refund has no outcome yet, so the same money can still go back by itself. 'dispute_open': the payer's bank can still take it.
 * 'other_case': another case, which is named, said that it sends the money, or has the same amount on record, or has this credit (takeOverCredit). 'too_much': more than was taken and
 * has not gone back, also counting what a case took over and has not recorded yet. 'not_owed': that refund or credit does not need so much any more. 'unclear': something has to be said first about it. Money that has left all the same is
 * recorded with `already_sent`, up to what was taken. 'other_entry': this case has another amount on record, or the entry was corrected. 'conflict': no such credit, or nought, and no
 * credit waits for that. 'split': this one does not need so much, but all of them together do, or the case said that it sends this much, so it is recorded for each by itself, unless all of it was for this one (`whole`). 'which_credit': it could be for several, or for one that waits for something else. 'sent_for_it': nought, and money went back for it, or for one that was the same.
 */
export async function recordReturn(operator:string,instructionId:string,said:z.infer<typeof operatorReturn>) {
  const entry={operator,instruction_id:instructionId,entry:said.entry,case_ref:said.case,amount:said.amount_minor,
    already_sent:said.already_sent??false,about:said.credit===null ? '' : said.credit??null,whole:said.whole??false};
  // The first one also asks whether the money has left already where another case took a credit over (takeOverCredit). Without it nobody can take one over.
  const done=await rpc('trail_fare_operator_sent',entry).catch(why=>{if(why?.missing) return rpc('trail_fare_operator_return',entry); throw why;});
  if(done?.error==='other_case') return {error:'other_case' as const,case:z.string().parse(done.case)};
  if(done?.error) return {error:z.enum(['invalid','not_found','refund_waiting','too_much','not_owed','unclear','other_entry','conflict','dispute_open','which_credit','sent_for_it','split','own_payment']).parse(done.error)};
  return z.object({entry:id,owed:n}).parse(done);
}
/**
 * An operator says that a refund or credit is the same money as another one, so that it does not have to go back as well. 'refund_waiting': it is on its way, or the other one is still being asked for.
 * 'conflict': one of them is unknown, the first is said to be the same as another one already, or there is no money without a name left for it.
 * 'other_case': another case, which is named, said that it sends money for one of them, or has the first one (takeOverCredit).
 * 'smaller': the second is smaller than what it stands for. With `smaller` that is recorded: then its amount is the right one, and the rest is not owed any more.
 */
export async function recordReplaced(operator:string,instructionId:string,said:z.infer<typeof operatorReplaced>) {
  const done=await rpc('trail_fare_operator_replaced',{operator,instruction_id:instructionId,entry:said.entry,case_ref:said.case,refused:said.credit,instead:said.same_as,
    smaller:said.smaller??false});
  if(done?.error==='other_case') return {error:'other_case' as const,case:z.string().parse(done.case)};
  if(done?.error) return {error:z.enum(['invalid','not_found','refund_waiting','other_entry','conflict','smaller','own_payment']).parse(done.error)};
  return z.object({entry:id,owed:n}).parse(done);
}
/** The entry was wrong. It stays on record and counts no longer. `owed`: what still has to go back to the payer. `leaving`: their account is being deleted already, or is gone. */
export async function correctReturn(operator:string,entry:string,caseRef:string) {
  const done=await rpc('trail_fare_operator_correct',{operator,entry,case_ref:caseRef});
  if(done?.error) return {error:z.enum(['invalid','not_found','own_payment']).parse(done.error)};
  return z.object({corrected:z.literal(true),owed:n,leaving:z.boolean().default(false)}).parse(done);
}
export const operatorTakeOver=z.object({case:caseReference,credit:z.string().min(1).max(500)}).strict();
/**
 * An operator takes over a credit that its payer can take, to settle it by hand. It moves no money. From then on it does not go back by itself, and its payer cannot take it either, so the money is sent only after this,
 * and then recorded (recordReturn). Nought there says that it is money of its own, and then its payer can take it again. One that is a question for an operator already can be taken over too.
 * `sends`: how much can be sent and recorded now. Null: something has to be said about this one first (`asks` is 'back' or 'changed'), for example because another credit had been called the same money. Until then nobody sends anything.
 * `stated`: whether the carrier states this credit now. False: it states another one, which may be the same money. Null: it could not be read, so `sends` goes by an earlier reading. That is often why somebody takes one over, so it is no refusal.
 * `since`: when this same case took it over before, if it has it already. Then another person may work under that case, and may have sent the money by now.
 * Until this case has something on record for this credit, no other case can answer for it, and nobody can close the case and say that they send money. If that entry is corrected, it is so again.
 * What could not be recorded is refused. 'refund_waiting': this one or another refund of the payment was asked for and has no outcome yet. 'dispute_open': the payer's bank has not decided yet. 'too_much': there is nothing left to send,
 * or not enough beside what else can still go back: another credit that was taken over or that the payer can take. 'promised': this case said by closing that it sends money, and that is not on record yet. It may be the money for this one,
 * so it is recorded first, or the case is closed once more with the amount that it really sends. 'other_entry': this case has an amount on record for it already, so what still has to go back needs another case. 'by_hand': its payer cannot take it, and an operator has to send it without this, as after a refund that was refused. Then the one who closes the case says how much they send.
 * 'other_case': another case, which is named, has it, or said that it sends money for this payment, so that two operators do not both send it. 'conflict': nothing under this name can be taken over any more.
 */
export async function takeOverCredit(operator:string,instructionId:string,said:z.infer<typeof operatorTakeOver>,owners?:TrailFareOwners,limitMs=5_000) {
  // First what the carrier states now goes on record, as when the payer opens the payment: the amount there can be days old. The app waits ten seconds for all of this.
  const stated=await within(limitMs,creditStatedNow(instructionId,owners)).catch(()=>null);
  const done=await rpc('trail_fare_operator_take_over',{operator,instruction_id:instructionId,credit:said.credit,case_ref:said.case});
  if(done?.error==='other_case') return {error:'other_case' as const,case:z.string().parse(done.case)};
  if(done?.error) return {error:z.enum(['invalid','not_found','own_payment','refund_waiting','dispute_open','too_much','promised','by_hand','other_entry','conflict']).parse(done.error)};
  return {...z.object({taken:z.literal(true),sends:amount.nullable(),since:z.string().nullable()}).parse(done),stated:stated===null ? null : stated===said.credit};
}
/** The credit that the carrier states now. It and what the processor says go on record. Null: one of them cannot be read, there is no credit, or the payer's bank decides, and then reading would make a question of what the payer can take. */
async function creditStatedNow(instructionId:string,owners?:TrailFareOwners):Promise<string|null> {
  const provider=owners?.payments;
  if(provider?.id!=='fake' || !fakePaymentProviderPermitted()) return null;
  const payment=z.array(openPayment).parse(await rpc('trail_fare_operator_find',{word:instructionId})).find(one=>one.instruction===instructionId.toLowerCase());
  const scope=payment && {actor:payment.payer,target:payment.trip,request_id:payment.request}, row=scope && await ownRow(scope,payment.instruction);
  if(!row?.intent || row.intent.processor!==provider.id || row.disputes?.some(d=>d.state!=='won' && d.state!=='lost')) return null;
  const status=await paymentStatus(row,provider), approval='captured' in status && status.captured ? await fareCredit(row,owners) : null;
  if(!approval) return null;
  await rpc('trail_fare_credit',{...scope,p:{...approval,instruction:row.id,command_key:creditKey(row.id,approval.credit),mode:'read'}});
  return approval.credit;
}
/**
 * Reads again at the processor what was sent and has no outcome yet, so that a hold that ran out while it
 * waited is noticed without a webhook. The database spaces the readings out. Reading charges nobody.
 */
export async function readWaitingPayments(owners:TrailFareOwners|undefined,{most=20,limitMs=15_000,unfinished}:{most?:number;limitMs?:number;
  unfinished?:(instruction:string,why:unknown)=>void}={}):Promise<number> {
  const provider=owners?.payments;
  if(provider?.id!=='fake' || !fakePaymentProviderPermitted()) return 0;
  const list=z.array(dueRelease).parse(await rpc('trail_fare_due_reads',{most}));
  for(let start=0;start<list.length;start+=4) await Promise.all(list.slice(start,start+4).map(async due=>{
    try {
      const row=await ownRow({actor:due.payer,target:due.trip,request_id:due.request},due.instruction);
      if(row) await within(limitMs,paymentStatus(row,provider));
    } catch(why) {unfinished?.(due.instruction,why); /* It is read again later. */}
  }));
  return list.length;
}
// What a payer has to hear about a payment although they did nothing themselves (4395 says what each one means).
const fareNews=z.object({instruction:id,trip:id,payer:id,news:z.enum(['others_unpaid','hold_ended','share_ended','time_over','released','ready'])});
export type FareNews=z.infer<typeof fareNews>;
export async function untoldFareNews() {return z.array(fareNews).parse(await rpc('trail_fare_untold_news',{}));}
export async function fareNewsTold(instructionId:string,news:FareNews['news']) {
  await rpc('trail_fare_news_told',{instruction_id:instructionId,news});
}
// `told`: their notice about this trip is on record as stored. `since`: when the first payment without one was started.
const pendingPayer=z.object({trip:id,payer:id,told:z.boolean(),since:z.string().nullable()});
export type PendingPayer={payer:string;told:boolean;since?:string|null};
/**
 * Whose Trail payment for this trip was started and has no outcome yet. Null: it could not be read,
 * which is not the same as nobody. Without 4395 only `person` can be looked up. `complete` says so:
 * whether others have one is not known then, nor who was told.
 */
export async function pendingFarePayers(trip:string,person:string):Promise<{payers:PendingPayer[];complete:boolean}|null> {
  try {
    const result=await getServiceClient()?.rpc('trail_fare_pending_payers',{target:trip});
    if(result?.error?.code==='SCHEMA_MISSING') {
      const own=await startedFarePayment({actor:person,target:trip,request_id:null});
      return own==='unknown' ? null : {payers:own==='pending'?[{payer:person,told:false}]:[],complete:false};
    }
    return !result || result.error ? null : {payers:z.array(pendingPayer).parse(result.data),complete:true};
  } catch {return null;}
}
/** Everybody whose trip, or whose place on it, has ended while their payment has no outcome, and who was not told. */
export async function untoldFarePayers() {
  return z.array(pendingPayer).parse(await rpc('trail_fare_pending_payers',{target:null}));
}
export async function farePayerTold(trip:string,payer:string) {
  await rpc('trail_fare_payer_told',{target:trip,payer_id:payer});
}
/** The same, for one payer: in one review that they leave or replace, or in the whole trip. */
export async function startedFarePayment(scope:{actor:string;target:string;request_id:string|null}):Promise<'pending'|'none'|'unknown'> {
  try {
    const rows=await history(scope.actor,scope.target,scope.request_id);
    if(rows.some(r=>r.capture_pending)) return 'pending';
    // Before 4385 a placed hold and a started capture look the same.
    return rows.some(r=>r.capture_pending===undefined && r.claimed && !r.last_verified?.captured && r.last_verified?.state!=='canceled') ? 'unknown' : 'none';
  } catch {return 'unknown';}
}
export async function fareHistory(actor:string,target:string,request:string|null,owners?:TrailFareOwners) {
  return summarizeFares(await history(actor,target,request),owners);
}
export const fareHistoryCursor=z.object({before:z.string().datetime({offset:true}),id}).strict();
export async function fareHistoryPage(actor:string,target:string,cursor:z.infer<typeof fareHistoryCursor>|null,owners?:TrailFareOwners) {
  const result=await rpc('trail_fare_instruction',{actor,target,request_id:null,op:'page',p:cursor??{}});
  const rows=z.array(instruction).max(21).parse(result.instructions);
  const page=rows.slice(0,20);
  const last=page.at(-1);
  return {instructions:await summarizeFares(page,owners),next:rows.length>20 && last ? {before:last.created_at,id:last.id} : null};
}
async function summarizeFares(rows:History[],owners?:TrailFareOwners) {
  const provider=owners?.payments??getPaymentProvider();
  // Keeps a payer from being offered what the claim would refuse (claimCollection). The claim still decides.
  // Once the review carries other terms than the ones approved, it never carries those again. Every other refusal may
  // pass: a missing approval, a calendar that moved, a block or a suspension. Unread reviews keep the history visible but cannot support a payment offer.
  const reviews=new Map<string,ReturnType<typeof current>>();
  // A hold may be placed while the others' shares or an earlier payment for the activity are not ready. A charge may not.
  const collectionBlocked=async(row:History,charge:boolean)=>{
    if(row.share_ended) return 'share_ended' as const;
    if(row.until<=Math.floor(Date.now()/1000)) return 'expired' as const;
    if(row.terms_changed) return 'terms_changed' as const; // what the carrier said when somebody last reviewed this fare
    const review=reviews.get(row.request)??current({actor:row.binding.payer,target:row.binding.trip_id,request_id:row.request});
    reviews.set(row.request,review);
    try {
      const ctx=await review, approved=ctx?.lines.find(l=>l.line===row.line);
      if(!ctx) return 'not_now' as const;
      if(!approved || !isDeepStrictEqual(allocation.parse(row.binding),approved.allocation)) return 'terms_changed' as const;
      if(row.withdrawal_paused) return 'withdrawal_paused' as const;
      if(row.share_unsettled) return 'share_unsettled' as const; // may pass, so after everything that does not
      if(charge && row.earlier_payment) return row.earlier_payment==='taken' ? 'earlier_taken' as const : 'earlier_pending' as const;
      if(charge && row.share_waiting) return 'share_waiting' as const;
      return ctx.can_authorize ? null : 'not_now' as const;
    } catch {return 'not_now' as const;}
  };
  const summarize=async(row:History)=>{
    const {intent:_,binding:__,share_ended:_ended,share_unsettled:_unsettled,terms_changed:_changed,share_waiting:_waiting,...summary}=row;
    const status=await paymentStatus(row,provider);
    const canVoid=!['canceled','captured','partially_captured','refunded','partially_refunded'].includes(status.state) &&
      owners?.payments?.id==='fake' && fakePaymentProviderPermitted() && Boolean(await cancellationFor(row.binding,owners));
    const local = owners?.payments?.id==='fake' && fakePaymentProviderPermitted();
    const refund = local && 'captured' in status && status.captured && !contested(row) ? await fareCredit(row,owners) : null;
    const previous=refund && await rpc('trail_fare_credit',{actor:row.binding.payer,target:row.binding.trip_id,request_id:row.request,
      p:{...refund,instruction:row.id,command_key:creditKey(row.id,refund.credit),mode:'read'}});
    // Reading the status may itself have put the outcome on record after this row was read.
    const open=row.capture_pending && status.state!=='canceled' && !('captured' in status && (status.captured??0)>0);
    const takeable=local && 'fullHold' in status && Boolean(status.fullHold) && !row.withdrawn && !row.native_canceled;
    // The processor may be unreadable just now. Nothing is said about a new hold for money it was last seen holding, taking or letting go.
    const seen=row.last_verified, past=row.capture_pending || Boolean(seen && (seen.captured || ['requires_capture','succeeded','canceled'].includes(seen.state)));
    const holdable=local && !!owners?.checkout && ['authorized_by_payer','pending','reconciling'].includes(status.state) &&
      !row.withdrawn && !row.native_canceled && !past;
    // Until 4395 is installed the claim is refused, whatever the review says. It also adds cancel_requested to the row.
    const blocked=!takeable && !holdable ? null : row.cancel_requested===undefined ? 'unavailable' as const : canVoid ? 'released' as const : await collectionBlocked(row,takeable);
    // Asking for a release also ends the permission. It is not shown as withdrawn while the payment can still be taken.
    return {...summary,...status,...(row.capture_pending===undefined?{}:{capture_pending:open}),withdrawn:row.withdrawn && !open,can_void:canVoid,
      hold:holdState(row,status),can_request_cancel:Boolean(open) && row.cancel_requested===false && !row.withdrawal_paused,
      ...(row.withdrawal_paused?{can_keep:!row.share_ended && !row.terms_changed && row.until>Math.floor(Date.now()/1000)}:{}),
      can_place_hold:holdable && !blocked,...(holdable && blocked?{hold_blocked:blocked}:{}),
      can_capture:takeable && !blocked,...(takeable && blocked?{capture_blocked:blocked}:{}),
      refund_offer:refund && (previous?.state==='available' || previous?.state==='pending') ? {amount_minor:refund.amount_minor,token:rankingDigest(refund)} : null};

  };
  const summaries:Awaited<ReturnType<typeof summarize>>[]=[];
  for(let start=0;start<rows.length;start+=4) {
    summaries.push(...await Promise.all(rows.slice(start,start+4).map(summarize)));
  }
  return summaries;
}

const nativeShare=z.object({canceled:z.boolean(),provider:name,booking:name,native_receipt:name,settlement,locator,version:id,
  currency,amount,quote_digest:digest,revision_digest:digest});
type NativeShare=z.infer<typeof nativeShare>;
type Reviewed={version:string;generation?:number;quote:string;currency:string};
interface CountedLine {
  status:Awaited<ReturnType<typeof paymentStatus>>|null;
  value:bigint; released:boolean; releaseUnrecorded:boolean; selected:boolean;
}
// Keep currencies independent. An exact current fare can already be present in the
// selected plan. Credit only that part of processor exposure, once, to its own payer.
// Every reader counts obligations with this one rule. Only the dispatch path
// persists processor observations and carrier releases. A read-only caller keeps
// an unrecorded release at its full value and reports it as unrecorded.
async function countObligations(scope:FareScope,reviewed:Reviewed,rows:History[],nativeOnly:NativeShare[],owners:TrailFareOwners|undefined,persist:boolean,
  trace?:Trace, onCredit?:(line:CreditedFareLine)=>void) {
  const totals=new Map<string,bigint>();
  const obligations=new Map<string,bigint>();
  const lines=new Map<History|NativeShare,CountedLine>();
  const provider=owners?.payments??getPaymentProvider();
  const candidates=rows.filter(row=>row.request===scope.request_id && row.version===reviewed.version && row.quote===reviewed.quote);
  const active=candidates.length || nativeOnly.some(row=>row.version===reviewed.version) ? await current(scope,trace) : null;
  const ctx=active && active.request===scope.request_id && active.version===reviewed.version &&
    active.quote===reviewed.quote && active.generation===reviewed.generation ? active : null;
  const released=async(binding:Parameters<typeof cancellationFor>[0])=>persist
    ? {release:await recordRelease(scope,binding,owners),unrecorded:false}
    : {release:null,unrecorded:!!await cancellationFor(binding,owners)};
  // A matching amount or carrier booking alone cannot fund a different selection.
  // Keep the full obligation until the current payer, trip, quote and source all match.
  const credited=new Set<number>();
  function selectedLine(index:number,ref:Line['locator']) {
    if (!ctx || credited.has(index) || ref.trip!==scope.target || ref.request!==scope.request_id ||
        ref.quote!==reviewed.quote || ref.line!==index) return;
    return ctx.lines.find(l=>l.line===index && isDeepStrictEqual(l.locator,ref) &&
      l.allocation.payer===scope.actor && l.allocation.trip_id===scope.target &&
      l.shares[scope.actor]===l.allocation.amount_minor && l.allocation.currency===reviewed.currency);
  }
  // Exposure accounting and permission to dispatch are different. A payer
  // may have enough headroom even when an already bound receipt is unreadable.
  // Include unregistered co-payers, but never mix a different review into this gate.
  let changed=false;
  const pendingReceipts=new Set<unknown>([...candidates,...nativeOnly.filter(row=>
    row.version===reviewed.version && row.locator.quote===reviewed.quote)]);
  let selected=0n;
  for(const row of rows) {
    const status=await paymentStatus(row,provider,persist,()=>{changed=true;});
    const processor=BigInt(status.processorExposure), byHand=BigInt(row.returned_outside_minor??0);
    if(row.claimed) totals.set(row.currency,(totals.get(row.currency)??0n)+processor);
    let native=BigInt(row.binding.native_amount_minor);
    const read=row.native_canceled ? {release:{unsubmitted:!row.claimed},unrecorded:false} : await released(row.binding);
    const release=read.release;
    if(release && !row.native_canceled) changed=true;
    if(row.void_requested || release) {
      // Preserve the original booking. Only settled corrections or a durable
      // pre-dispatch fence plus a carrier release can eliminate its exposure.
      const confirmedRefund='refunded' in status ? status.refunded??0 : 0;
      native-=BigInt(confirmedRefund);
      if((status.state==='canceled' && 'captured' in status && status.captured===0) || release?.unsubmitted || (row.void_requested && !row.claimed)) native=0n;
    }
    if(!release && !row.void_requested) native-=BigInt(row.refund_credited_minor??0);
    // What an operator sent back by hand is not spent any more, although the processor still has the whole charge.
    const spent=native>processor?native:processor, value=spent>byHand?spent-byHand:0n;
    obligations.set(row.currency,(obligations.get(row.currency)??0n)+value);
    const counted:CountedLine={status,value,released:!!release,releaseUnrecorded:read.unrecorded,selected:false};
    lines.set(row,counted);
    if(release || row.void_requested || !ctx || row.currency!==reviewed.currency || row.version!==ctx.version || row.quote!==ctx.quote) continue;
    const b=row.binding;
    const l=selectedLine(row.line,b.locator);
    if(!l || row.request!==ctx.request || row.provider!==l.provider || row.amount!==l.allocation.amount_minor) continue;
    const proof=await verified(ctx,l,owners);
    if(proof && b.issuer===proof.p.issuer && b.booking===proof.p.booking && b.native_receipt===proof.p.receipt &&
      isDeepStrictEqual(b.settlement,proof.p.settlement) && isDeepStrictEqual(allocation.parse(b),l.allocation)) {
      credited.add(l.line);
      selected+=value;
      counted.selected=true;
      onCredit?.({line:l.line,source:'instruction',issuer:proof.p.issuer,booking:proof.p.booking,receipt:proof.p.receipt,
        currency:row.currency,amount_minor:value.toString(),valid_until:proof.p.until});
      if(!row.withdrawn && row.until>Math.floor(Date.now()/1000)) pendingReceipts.delete(row);
    }
  }
  for(const row of nativeOnly) {
    const read=row.canceled ? {release:{unsubmitted:true},unrecorded:false} : await released({...row,issuer:row.provider});
    const release=read.release;
    if(release && !row.canceled) changed=true;
    // A claim may have won while the carrier was being read. Carry the full
    // amount for this snapshot. The next atomic budget read joins its intent.
    const original=release?.unsubmitted ? 0n : BigInt(row.amount);
    obligations.set(row.currency,(obligations.get(row.currency)??0n)+original);
    const counted:CountedLine={status:null,value:original,released:!!release,releaseUnrecorded:read.unrecorded,selected:false};
    lines.set(row,counted);
    if(release || !ctx || row.currency!==reviewed.currency || row.version!==ctx.version || row.locator.quote!==ctx.quote) continue;
    const l=selectedLine(row.locator.line,row.locator);
    if(!l || row.quote_digest!==l.allocation.quote_digest || row.revision_digest!==l.allocation.revision_digest ||
      row.amount!==l.allocation.amount_minor || row.currency!==l.allocation.currency) continue;
    const proof=await verified(ctx,l,owners);
    if(proof && row.provider===proof.p.issuer && row.booking===proof.p.booking && row.native_receipt===proof.p.receipt &&
      isDeepStrictEqual(row.settlement,proof.p.settlement)) {
      credited.add(l.line);
      selected+=original;
      counted.selected=true;
      onCredit?.({line:l.line,source:'native',issuer:proof.p.issuer,booking:proof.p.booking,receipt:proof.p.receipt,
        currency:row.currency,amount_minor:original.toString(),valid_until:proof.p.until});
      pendingReceipts.delete(row);
    }
  }
  // `changed`: this pass stored a release or an observation, so the rows it was given are no longer current.
  return {totals,obligations,selected,pendingReceipts,lines,changed};
}

// trail_service_evidence (4354): what the payer's original Buddy bookings in a mixed
// recovery still hold, each booking once. `reconcile` names a booking whose outstanding
// amount the payment records cannot establish. Nothing is inferred for it, so the
// payer's budget cannot be computed and funding waits for reconciliation.
const serviceEvidence=z.object({known:z.string().regex(/^\d+$/),selected:z.string().regex(/^\d+$/),
  reconcile:z.array(z.object({booking:id,reason:z.enum(['payment_detail_missing','payment_currency_differs','dispute_held'])}).strict())
    .min(1).optional()}).strict();

export async function personalFareExposure(scope:FareScope,reviewed:{version:string;generation?:number;quote:string;currency:string;my_amount:number;
  my_facts:{budget_minor:number;reserve_minor:number;currency_limits?:Record<string,{budget_minor:number;reserve_minor:number}>}|null},owners?:TrailFareOwners, onSnapshot?:(snapshot:unknown,service:{known:string;selected:string},receiptsCurrent:boolean)=>void, onCredit?:(line:CreditedFareLine)=>void) {
  const read=async()=>{
    // Load both sets in one database snapshot so a concurrent payer registration
    // cannot remove a share from one read before it appears in the other.
    const snapshot=await rpc('trail_fare_instruction',{actor:scope.actor,target:scope.target,request_id:null,op:'budget',p:{}});
    const service=serviceEvidence.parse(
      await rpc('trail_service_evidence',{actor:scope.actor,target:scope.target,version_id:reviewed.version,generation_id:reviewed.generation??null,c:reviewed.currency}));
    const rows=z.array(instruction).parse(snapshot.instructions);
    const nativeOnly=z.array(nativeShare).parse(snapshot.native);
    return {snapshot,service,...await countObligations(scope,reviewed,rows,nativeOnly,owners,!onCredit,undefined,onCredit)};
  };
  let seen=await read();
  // A claim compares these exact rows. Judge the payer on the evidence this read
  // stored, once. Anything that moves again is left for the claim to refuse.
  if(!onCredit && seen.changed) seen=await read();
  const {snapshot,service,totals,obligations,selected,pendingReceipts}=seen;
  onSnapshot?.(snapshot,service,pendingReceipts.size===0);
  const amounts=[...totals].sort(([a],[b])=>a.localeCompare(b)).map(([currency,value])=>({currency,amount_minor:value.toString()}));
  // An original charge that cannot be established is never read as released.
  const unreconciled={fare_processor_exposure:amounts,fare_budget:null,additional_fare_budgets:undefined,service_reconciliation_required:true as const};
  if(service.reconcile) return unreconciled;
  const facts=reviewed.my_facts;
  if(!facts || !n.safeParse(facts.budget_minor).success || !n.safeParse(facts.reserve_minor).success || !n.safeParse(reviewed.my_amount).success)
    return {fare_processor_exposure:amounts,fare_budget:null,additional_fare_budgets:undefined};
  const exposure=obligations.get(reviewed.currency)??0n;
  const heldElsewhere=BigInt(z.string().regex(/^\d+$/).parse(await rpc('trail_other_reservations',{actor:scope.actor,target:scope.target,
    version_id:reviewed.version,generation_id:reviewed.generation??null,c:reviewed.currency})));
  const balance=BigInt(facts.budget_minor)-heldElsewhere-BigInt(facts.reserve_minor)-BigInt(reviewed.my_amount)-exposure+selected-BigInt(service.known)+BigInt(service.selected);
  // Published selections currently spend only the session currency. Outstanding
  // obligations in every other private limit still belong to this payer.
  const otherLimits=Object.entries(facts.currency_limits??{}).filter(([c])=>c!==reviewed.currency);
  const additionalBudgets=[];
  if(!onSnapshot) for(const [unit,limit] of otherLimits) {
    const args={actor:scope.actor,target:scope.target,version_id:reviewed.version,generation_id:reviewed.generation??null,c:unit};
    const [otherHolds,raw]=await Promise.all([rpc('trail_other_reservations',args),rpc('trail_service_evidence',args)]);
    const native=serviceEvidence.parse(raw);
    if(native.reconcile) return unreconciled;
    const outstanding=(obligations.get(unit)??0n)+BigInt(z.string().regex(/^\d+$/).parse(otherHolds))
      +BigInt(native.known);
    additionalBudgets.push({currency:unit,remaining_minor:(BigInt(limit.budget_minor)-BigInt(limit.reserve_minor)-outstanding).toString()});
  }
  return {fare_processor_exposure:amounts,...(additionalBudgets.length?{additional_fare_budgets:additionalBudgets}:{}),
    fare_budget:{currency:reviewed.currency,selected_credit_minor:selected.toString(),
    known_exposure_minor:exposure.toString(),...(service.known!=='0'?{service_exposure_minor:service.known,service_selected_credit_minor:service.selected}:{}),party_reserved_minor:heldElsewhere.toString(),reserve_minor:facts.reserve_minor,remaining_minor:balance.toString()}};
}

/**
 * Read-only funding facts for comparing reviewed optional visits with a fixed
 * Trail (Trips `readTrailFundedOptions`). The shape is the Trips fixture's funding
 * part; that reader adds its own reviewed `visits`. It holds every participant's
 * private exposure, so it never leaves the server. Nothing here reserves money,
 * records evidence, captures, voids or refunds.
 */
export const FUNDING_SNAPSHOT_TTL_S=60;
/** Minor units by participant, then currency. Every participant of the reviewed
 * plan appears, with exactly the currencies of their reviewed limits. */
export type FundingAmounts=Record<string,Record<string,number>>;
export interface TrailFundingScope {trip:string;version:string;generation:number;request:string;quote:string;surface:string}
export interface FundingService {kind:'flight'|'stay'|'activity'|'transport'|'other';issuer:string;occurrence:string;
  movement?:z.infer<typeof trailMovement>}
/** The original booking Trips linked to a visit. It is private to the server. */
export interface FundingBookingProof {request:string;version:string;quote:string;line:number;receipt:string;booking:string;
  stop:string;service:FundingService}
/**
 * The parts of a reviewed optional visit that a paid receipt must match exactly.
 * Trips forwards its whole reviewed visit. The optional members are checked when
 * the visit is read, not by the compiler: a visit without its place, duration,
 * travelers or price earns no credit. `stop`, `booking_service` and `prior` come
 * together, for a visit linked to its original booking, or not at all.
 */
export interface FundingVisit {id:string;source_key:string;source_revision:number;source_receipt:string;quote:string;
  starts:readonly number[];costs:FundingAmounts;
  place?:string;duration?:number;attendees?:readonly string[];price?:Record<string,number>;
  stop?:string;booking_service?:FundingService;prior?:FundingBookingProof}
/** One paid receipt line that funds exactly one visit's cost for its own payer. */
export interface CreditableReceiptLine {id:string;source_key:string;source_revision:number;source_receipt:string;quote:string;
  start:number;payer:string;currency:string;amount:number;receipt:string;line:number}
export type WithheldReason='duplicate'|'partial'|'refunded'|'expired'|'payer_changed'|'currency'|'released'|'unverified'|'disputed';
/** A receipt line bound to a visit that cannot be credited. Its obligation stays in `commitments`. */
export interface WithheldReceiptLine {visit:string;payer:string;currency:string;amount:number;receipt:string;line:number;reason:WithheldReason}
export interface TrailFundingSnapshot {
  scope:TrailFundingScope;
  /** True only when every obligation was read from its owner. Trips must not compare otherwise. */
  complete:boolean;
  incomplete:string[];
  /** Epoch seconds. Usable while observed <= now < until. */
  observed:number;
  until:number;
  /** Owed or paid, less what the reviewed plan already prices. */
  commitments:FundingAmounts;
  /** Held by funding reservations for the payer's other current reviews. */
  reserves:FundingAmounts;
  /** commitments + reserves: what Trips subtracts from each limit. */
  exposure:FundingAmounts;
  credits:CreditableReceiptLine[];
  withheld:WithheldReceiptLine[];
}
const fundingPlan=z.object({trip:id,request:id,version:id,generation:n,quote:id,private_until:n.optional(),
  binding:z.object({surface:name,currency,until:n}).passthrough(),
  people:z.array(z.object({id,facts:z.object({currency_limits:z.record(currency,z.unknown()).optional()}).passthrough()}).passthrough()).min(1),
}).passthrough();
const bookedService=serviceTerms.shape.service.strict();
// A service fact this reader does not know cannot be compared with the review.
const visitReceipt=receipt.extend({terms:serviceTerms.extend({service:bookedService})});
const reviewedVisit=z.object({place:id,duration:n.positive(),attendees:z.array(id).min(1),starts:z.array(n).length(1),
  price:z.record(currency,n),costs:z.record(id,z.record(currency,n)),stop:id.optional(),booking_service:bookedService.optional(),
  prior:z.object({request:id,version:id,quote:id,line:n,receipt:name,booking:name,stop:id,service:bookedService}).strict().optional()});
const minor=z.string().regex(/^\d+$/);
type BudgetRow=History|NativeShare;

// Settled, unrefunded and wholly this payer's: anything less needs finer evidence.
function withheldFor(row:BudgetRow,counted:CountedLine,payer:string,visit:FundingVisit,observed:number):WithheldReason|null {
  const status=counted.status;
  if('binding' in row) {
    if(row.binding.payer!==payer) return 'payer_changed';
    if(row.withdrawn || row.void_requested || row.native_canceled) return 'released';
    if(contested(row)) return 'disputed';
    // Without dispute evidence a charge cannot fund anything.
    if(row.intent && row.disputes===undefined) return 'unverified';
  } else if(row.canceled) return 'released';
  if(counted.released || counted.releaseUnrecorded) return 'released';
  // The reviewed plan already prices this line. Crediting it again would count it twice.
  if(counted.selected) return 'duplicate';
  if('binding' in row && ((row.refund_pending_minor??0)>0 || (row.refund_credited_minor??0)>0 ||
    (row.returned_outside_minor??0)>0 || (status && 'refunded' in status && (status.refunded??0)>0))) return 'refunded';
  if(counted.value===0n) return 'refunded';
  if(status?.state==='reconciling') return 'unverified';
  if(status?.state==='expired' || ('binding' in row && row.until<=observed)) return 'expired';
  if(counted.value!==BigInt(row.amount)) return 'partial';
  const cost=visit.costs[payer];
  if(!cost) return 'payer_changed';
  if(cost[row.currency]===undefined) return 'currency';
  if(cost[row.currency]!==row.amount) return 'partial';
  if(visit.starts.length!==1) return 'unverified';
  return null;
}
const sameMembers=(a:readonly string[],b:readonly string[])=>
  a.length===b.length && new Set(a).size===a.length && new Set(b).size===b.length && a.every(x=>b.includes(x));
// Everything the issuer confirmed must be what was reviewed: the service and its
// stop, place and times, the travelers, the full price and how it is split. A
// payer need not travel. Amounts alone never show that two visits are the same.
function confirmsReview(r:z.infer<typeof visitReceipt>,row:BudgetRow,input:FundingVisit) {
  const parsed=reviewedVisit.safeParse(input);
  if(!parsed.success) return false;
  const visit=parsed.data, t=r.terms, b=r.billing;
  const [ref,booking,native]='binding' in row
    ? [row.binding.locator,row.binding.booking,row.binding.native_receipt] : [row.locator,row.booking,row.native_receipt];
  if(t.service.issuer!==r.issuer || t.place!==visit.place || t.start!==visit.starts[0] || t.end!==t.start+visit.duration ||
    !sameMembers(t.passengers,visit.attendees)) return false;
  // One bill in one currency. Its shares are the reviewed split and add up to the whole price.
  if(!isDeepStrictEqual(visit.price,{[t.currency]:t.price}) || b.currency!==t.currency || b.amount_minor!==t.price) return false;
  const billed=Object.entries(b.shares).filter(([,v])=>v>0);
  const split=Object.entries(visit.costs).flatMap(([payer,units])=>Object.entries(units).filter(([,v])=>v>0).map(([unit,v])=>({payer,unit,v})));
  if(billed.reduce((sum,[,v])=>sum+BigInt(v),0n)!==BigInt(t.price) || billed.length!==split.length ||
    split.some(s=>s.unit!==t.currency || b.shares[s.payer]!==s.v)) return false;
  // A linked visit names its booking in full. Half a proof is no proof.
  const {prior,stop,booking_service:service}=visit;
  // An unlinked review says nothing about a service that ends somewhere else.
  if(!prior && !stop && !service) return !t.service.movement;
  if(!prior || !stop || !service) return false;
  return prior.request===ref.request && prior.version===row.version && prior.quote===ref.quote && prior.line===ref.line &&
    prior.receipt===native && prior.booking===booking && prior.stop===stop && t.stop===stop &&
    isDeepStrictEqual(prior.service,service) && isDeepStrictEqual(t.service,service);
}
// The receipt is read from its issuer by the original locator. Returns its expiry.
async function visitReceiptProof(row:BudgetRow,payer:string,visit:FundingVisit,owners?:TrailFareOwners):Promise<number|WithheldReason> {
  const [issuer,ref,booking,native,settled]='binding' in row
    ? [row.binding.issuer,row.binding.locator,row.binding.booking,row.binding.native_receipt,row.binding.settlement]
    : [row.provider,row.locator,row.booking,row.native_receipt,row.settlement];
  const owner=owners?.carriers.get(issuer);
  if(!owner) return 'unverified';
  try {
    const v=visitReceipt.safeParse(await owner.lookup(ref));
    if(!v.success) return 'unverified';
    const r=v.data, t=r.terms;
    if(r.issuer!==issuer || !isDeepStrictEqual(r.locator,ref) || r.booking!==booking || r.receipt!==native ||
      t.source_receipt!==visit.source_receipt || t.source_revision!==visit.source_revision || t.start!==visit.starts[0]) return 'unverified';
    if(r.billing.currency!==row.currency || t.currency!==row.currency) return 'currency';
    const share=r.billing.shares[payer];
    if(!share) return 'payer_changed';
    if(share!==row.amount) return 'partial';
    if(!isDeepStrictEqual(r.settlement,settled) || !confirmsReview(r,row,visit)) return 'unverified';
    if(owner.readCancellation && await owner.readCancellation(ref)!=null) return 'released';
    return r.valid_until;
  } catch {return 'unverified';}
}

// Funding facts live in separate stores, processors and carriers, and no one
// transaction covers them. A read is accepted only when two consecutive passes
// observe identical raw facts. Unless a fact changed and changed back between
// its two reads, each fact then held throughout the gap between the passes, so
// the snapshot describes one moment, not a mix of two. The dispatch claim
// rechecks every payer's budget under the trip lock before money moves.
export const FUNDING_SNAPSHOT_PASSES=4;
type Trace=Map<string,unknown[]>;
function traceOf(trace:Trace,kind:string,args:unknown,value:unknown) {
  const k=JSON.stringify([kind,args]);
  let copy:unknown;
  try {copy=structuredClone(value);} catch {copy=JSON.stringify(value);}
  (trace.get(k) ?? trace.set(k,[]).get(k)!).push(copy);
}
async function traced<T>(trace:Trace,kind:string,args:unknown,call:()=>Promise<T>):Promise<T> {
  try {
    const value=await call();
    traceOf(trace,kind,args,value);
    return value;
  } catch(error) {
    traceOf(trace,kind,args,{thrown:true});
    throw error;
  }
}
// The same owners, recording every reply they give. Nothing else changes.
function tracedOwners(owners:TrailFareOwners|undefined,trace:Trace):TrailFareOwners {
  const carriers=new Map<string,FareOwner>();
  for(const [issuer,owner] of owners?.carriers??[]) {
    carriers.set(issuer,new Proxy(owner,{get(target,key) {
      const value=Reflect.get(target,key,target);
      if(typeof value!=='function') return value;
      if(key==='lookup' || key==='readCancellation') {
        return (ref:unknown)=>traced(trace,'carrier.'+key+':'+issuer,ref,()=>value.call(target,ref));
      }
      return value.bind(target);
    }}));
  }
  const provider=owners?.payments??getPaymentProvider();
  const payments=new Proxy(provider,{get(target,key) {
    const value=Reflect.get(target,key,target);
    if(typeof value!=='function') return value;
    if(key==='getPaymentIntent') {
      return (handle:unknown)=>traced(trace,'processor.getPaymentIntent:'+target.id,handle,()=>value.call(target,handle));
    }
    return value.bind(target);
  }});
  return {...owners,carriers,payments};
}
/**
 * Current commitments, reserves and creditable receipt lines for each participant
 * and currency of one reviewed whole Trail. `actor` is a payer named on the
 * request; the plan is read as that payer. Returns null when the plan is not
 * current for exactly this scope, changes during the read or expires, or when
 * funding keeps changing for FUNDING_SNAPSHOT_PASSES passes. Throws when storage
 * is unavailable. Writes nothing.
 */
export async function readTrailFundingSnapshot(request:TrailFundingScope&{actor:string},visits:readonly FundingVisit[],
  owners?:TrailFareOwners,clock:()=>number=()=>Math.floor(Date.now()/1000)):Promise<TrailFundingSnapshot|null> {
  let plan:unknown, previous:unknown;
  for(let pass=0;pass<FUNDING_SNAPSHOT_PASSES;pass++) {
    const trace:Trace=new Map();
    const result=await fundingPass(request,visits,tracedOwners(owners,trace),clock,trace);
    if(!result) return null;
    // The reviewed plan itself must not change. That is a different review.
    if(pass===0) plan=result.plan;
    else if(!isDeepStrictEqual(plan,result.plan)) return null;
    const facts=[...trace].sort(([a],[b])=>a<b?-1:a>b?1:0);
    if(pass>0 && isDeepStrictEqual(previous,facts)) {
      return clock()<result.snapshot.until ? result.snapshot : null;
    }
    previous=facts;
  }
  return null;
}
async function fundingPass(request:TrailFundingScope&{actor:string},visits:readonly FundingVisit[],
  owners:TrailFareOwners,clock:()=>number,trace:Trace):Promise<{plan:unknown;snapshot:TrailFundingSnapshot}|null> {
  const observed=clock();
  const scope:TrailFundingScope={trip:request.trip,version:request.version,generation:request.generation,
    request:request.request,quote:request.quote,surface:request.surface};
  const planArgs={actor:request.actor,target:scope.trip,request_id:scope.request,version_id:scope.version};
  const raw=await rpc('trail_fare_plan',planArgs,trace);
  const parsed=fundingPlan.safeParse(raw);
  if(!parsed.success) return null;
  const plan=parsed.data;
  if(plan.trip!==scope.trip || plan.request!==scope.request || plan.version!==scope.version ||
    plan.generation!==scope.generation || plan.quote!==scope.quote || plan.binding.surface!==scope.surface) return null;
  const session=plan.binding.currency;
  const reviewed={version:scope.version,generation:scope.generation,quote:scope.quote,currency:session};
  let until=Math.min(observed+FUNDING_SNAPSHOT_TTL_S,plan.binding.until,plan.private_until??Infinity);
  const incomplete=new Set<string>();
  const commitments:Record<string,Record<string,bigint>>={}, reserves:Record<string,Record<string,bigint>>={};
  type Eligible={visit:FundingVisit;payer:string;currency:string;amount:number;receipt:string;line:number;until:number};
  const eligible:Eligible[]=[];
  const withheld:WithheldReceiptLine[]=[];
  for(const person of plan.people) {
    const payer=person.id;
    if(commitments[payer]) continue;
    // One budget snapshot per participant. Mixed currencies stay separate.
    const personal={actor:payer,target:scope.trip,request_id:scope.request};
    const budget=await rpc('trail_fare_instruction',{...personal,request_id:null,op:'budget',p:{}},trace);
    const rows=z.array(instruction).parse(budget.instructions);
    const nativeOnly=z.array(nativeShare).parse(budget.native);
    const counted=await countObligations(personal,reviewed,rows,nativeOnly,owners,false,trace);
    commitments[payer]={}; reserves[payer]={};
    for(const unit of [...new Set([session,...Object.keys(person.facts.currency_limits??{})])].sort()) {
      const args={actor:payer,target:scope.trip,version_id:scope.version,generation_id:scope.generation,c:unit};
      const [held,service]=await Promise.all([rpc('trail_other_reservations',args,trace),rpc('trail_service_evidence',args,trace)]);
      const booked=serviceEvidence.parse(service);
      // An original charge the payment records cannot establish keeps this read incomplete.
      if(booked.reconcile) incomplete.add('service_unreconciled');
      reserves[payer]![unit]=BigInt(minor.parse(held));
      const owed=(counted.obligations.get(unit)??0n)-(unit===session?counted.selected:0n)+BigInt(booked.known)-BigInt(booked.selected);
      commitments[payer]![unit]=owed;
      if(owed<0n) incomplete.add('negative_commitment');
    }
    for(const [row,line] of counted.lines) {
      // Unknown processor state or an unrecorded release is counted in full, so the read is incomplete.
      if(line.status?.state==='reconciling') incomplete.add('processor_unconfirmed');
      if(line.releaseUnrecorded) incomplete.add('release_unrecorded');
      const planned='binding' in row ? row.request===scope.request && row.version===scope.version && row.quote===scope.quote
        : row.version===scope.version && row.locator.quote===scope.quote;
      const settled=line.selected || line.released || ('binding' in row && (row.withdrawn || row.void_requested));
      if(planned && !settled) incomplete.add('plan_receipt_unverified');
    }
    for(const visit of visits) {
      for(const [row,line] of counted.lines) {
        const ref='binding' in row ? row.binding.locator : row.locator;
        if(ref.trip!==scope.trip || ref.quote!==visit.quote || ref.receipt!==visit.source_receipt) continue;
        const native='binding' in row ? row.binding.native_receipt : row.native_receipt;
        const base={visit:visit.id,payer,currency:row.currency,amount:row.amount,receipt:native,line:ref.line};
        const reason=withheldFor(row,line,payer,visit,observed);
        if(reason) {withheld.push({...base,reason});continue;}
        const proof=await visitReceiptProof(row,payer,visit,owners);
        if(typeof proof==='string') withheld.push({...base,reason:proof});
        else if(proof<=observed) withheld.push({...base,reason:'expired'});
        // A credited line is usable only while both its receipt and its instruction are current.
        else eligible.push({...base,visit,until:'binding' in row ? Math.min(proof,row.until) : proof});
      }
    }
  }
  // Count one receipt line once. Two lines for one visit and payer, or one line
  // offered for two visits, is ambiguous: keep every obligation and credit neither.
  const unique=new Map<string,Eligible>();
  for(const e of eligible) unique.set(JSON.stringify([e.visit.id,e.payer,e.receipt,e.line]),e);
  const tally=(key:string,counts:Map<string,number>)=>counts.set(key,(counts.get(key)??0)+1);
  const perVisit=new Map<string,number>(), perLine=new Map<string,number>();
  for(const e of unique.values()) {
    tally(JSON.stringify([e.visit.id,e.payer,e.currency]),perVisit);
    tally(JSON.stringify([e.payer,e.receipt,e.line]),perLine);
  }
  const credits:CreditableReceiptLine[]=[];
  for(const e of unique.values()) {
    const {visit,until:expires,...line}=e;
    if(perVisit.get(JSON.stringify([visit.id,e.payer,e.currency]))!==1 || perLine.get(JSON.stringify([e.payer,e.receipt,e.line]))!==1) {
      withheld.push({...line,visit:visit.id,reason:'duplicate'});
      continue;
    }
    credits.push({id:visit.id,source_key:visit.source_key,source_revision:visit.source_revision,source_receipt:visit.source_receipt,
      quote:visit.quote,start:visit.starts[0]!,payer:e.payer,currency:e.currency,amount:e.amount,receipt:e.receipt,line:e.line});
    until=Math.min(until,expires);
  }
  const order=(a:{payer:string;currency:string;receipt:string;line:number},b:typeof a)=>
    JSON.stringify([a.payer,a.currency,a.receipt,a.line])<JSON.stringify([b.payer,b.currency,b.receipt,b.line])?-1:1;
  credits.sort((a,b)=>a.id===b.id?order(a,b):a.id<b.id?-1:1);
  withheld.sort((a,b)=>a.visit===b.visit?(a.reason===b.reason?order(a,b):a.reason<b.reason?-1:1):a.visit<b.visit?-1:1);
  if(until<=observed) return null;
  const limit=BigInt(Number.MAX_SAFE_INTEGER);
  const amounts=(source:Record<string,Record<string,bigint>>,add?:Record<string,Record<string,bigint>>)=>{
    const result:FundingAmounts={};
    for(const [payer,units] of Object.entries(source)) {
      result[payer]={};
      for(const [unit,value] of Object.entries(units)) {
        const total=value+(add?.[payer]?.[unit]??0n);
        if(total>limit || total< -limit) return null;
        result[payer]![unit]=Number(total);
      }
    }
    return result;
  };
  const owed=amounts(commitments), held=amounts(reserves), exposure=amounts(commitments,reserves);
  if(!owed || !held || !exposure) return null;
  return {plan:raw,snapshot:{scope,complete:incomplete.size===0,incomplete:[...incomplete].sort(),observed,until,
    commitments:owed,reserves:held,exposure,credits,withheld}};
}

/** One funded line the exposure read credited to the selected plan: exactly once, to its own payer. */
export interface CreditedFareLine {line:number;source:'instruction'|'native';issuer:string;booking:string;receipt:string;
  currency:string;amount_minor:string;valid_until:number}

/**
 * Read-only funding view for the planner (Codex owns combination search and the
 * final itinerary evaluation). For one payer and the reviewed currency it reports
 * the payer's limit and protected reserve, the exposure already carried, holds
 * elsewhere, the exact funded lines that the selected alternative may credit
 * (receipt identity and how long that evidence stays current), and the remaining
 * headroom; other private currency limits are reported separately and never
 * offset. It is personalFareExposure's own computation: stale, ambiguous,
 * revoked or uncertain evidence credits nothing, unrelated obligations stay
 * charged, and a line is credited once even when an instruction and a carrier
 * record both name it. It reads only: it never opens, holds or charges anything.
 */
export async function planningFundingView(scope:FareScope,reviewed:Parameters<typeof personalFareExposure>[1],owners?:TrailFareOwners) {
  const lines:CreditedFareLine[]=[];
  const result=await personalFareExposure(scope,reviewed,owners,undefined,l=>lines.push(l));
  const b=result.fare_budget, facts=reviewed.my_facts;
  if(!b || !facts) return null;
  return {read_only:true as const,payer:scope.actor,trip:scope.target,request:scope.request_id,version:reviewed.version,
    quote:reviewed.quote,generation:reviewed.generation??null,currency:b.currency,limit_minor:String(facts.budget_minor),
    reserve_minor:String(facts.reserve_minor),planned_minor:String(reviewed.my_amount),existing_exposure_minor:b.known_exposure_minor,
    party_reserved_minor:b.party_reserved_minor,selected_credit_minor:b.selected_credit_minor,remaining_minor:b.remaining_minor,
    credited_lines:lines.sort((x,y)=>x.line-y.line),other_currencies:result.additional_fare_budgets??[]};
}

export async function readFareReview(scope:FareScope,owners?:TrailFareOwners) {
  const ctx=await current(scope);
  if(!ctx) return null;
  // First what the carriers confirm now. The database notes it on every payment of the fare (4395), and the payments are
  // read after that, so that nothing is offered which the claim would refuse. A carrier's confirmed invoice exists
  // independently of permission to collect: persisting its receipt creates no payer instruction or dispatch.
  const confirmed=new Map(await Promise.all(ctx.lines.map(async l=>{
    const answer=await carrierAnswer(ctx,l,owners);
    const saved=answer && await rpc('trail_fare_instruction',{...scope,op:'observe',
      p:answer==='other' ? {quote:ctx.quote,line:l.line,other_terms:true} : answer.p});
    return [l.line,answer && answer!=='other' && saved?.observed===true ? {...answer,ended:saved.share_ended===true,unsettled:saved.share_unsettled===true,earlier:earlierPayment.parse(saved.earlier_payment)} : null] as const;
  })));
  const rows=await history(scope.actor,scope.target,scope.request_id), summaries=await summarizeFares(rows,owners);
  const offers=ctx.lines.map(l=>{
    // A permission that was never sent and was withdrawn can be given again (4395). Any other row decides this fare.
    const recorded=summaries.some(row=>row.quote===ctx.quote && row.line===l.line &&
      (row.state!=='withdrawn' || row.void_requested || row.cancel_requested===undefined));
    const proof=confirmed.get(l.line);
    // A fare of a quote has one permission of each payer, with one set of terms. With any other terms it cannot be used, nor given again.
    const changed=rows.some(row=>row.quote===ctx.quote && row.line===l.line && row.terms_changed);
    const why=proof?.ended ? {share_ended:true} : changed ? {terms_changed:true} : proof?.unsettled ? {share_unsettled:true} : null;
    const terms=l.terms;
    return {line:l.line,provider:l.provider,...('leg' in terms
      ? {from_stop:terms.leg.from_stop,to_stop:terms.leg.to_stop,depart_from:terms.leg.depart_from,depart_until:terms.leg.depart_until}
      : {kind:terms.service.kind,from_stop:terms.stop,to_stop:terms.stop,depart_from:terms.start,depart_until:terms.end}),
      party:terms.passengers.length,
      amount:l.allocation.amount_minor,currency:l.allocation.currency,recorded,token:recorded || why?null:proof?.token??null,...(recorded?{}:why??{}),
      // It can be approved and held all the same. It is only charged after that one is settled.
      ...(!recorded && !why && proof?.earlier?{earlier_payment:proof.earlier}:{}),
      booking:proof?.p.booking??null,until:proof?.p.until??ctx.valid_until};
  });
  // The owner read can take time. Recheck grants, quote and group facts before exposing results.
  const latest=await current(scope);
  if(!isDeepStrictEqual(ctx,latest)) return null;
  // The claim asks the carrier again. Without a usable answer it would refuse, whatever the records say.
  const instructions=summaries.map(row=>row.quote!==ctx.quote || confirmed.get(row.line) ? row : {...row,can_place_hold:false,can_capture:false,
    ...(row.can_place_hold?{hold_blocked:'not_now' as const}:{}),...(row.can_capture?{capture_blocked:'not_now' as const}:{})});
  return {request:ctx.request,version:ctx.version,quote:ctx.quote,generation:ctx.generation,revision:ctx.revision,offers,instructions};
}
async function decide(scope:FareScope,index:number,token:string,op:'authorize'|'claim',owners?:TrailFareOwners,instructionId?:string,checkout?:Omit<CreatePaymentIntentRequest,'idempotencyKey'|'reference'|'payerProfileId'|'capture'>,funding?:{plan:unknown;budgets:Record<string,unknown>}) {
  const ctx=await current(scope);
  const l=ctx?.lines.find(x=>x.line===index);
  if(!ctx || !l) return null;
  const proof=await verified(ctx,l,owners);
  if(!proof || proof.token!==token) return null;
  if(checkout && !isDeepStrictEqual(proof.p.settlement,{processor:(owners?.payments??getPaymentProvider()).id,
    chargeModel:checkout.chargeModel,recipientRef:checkout.recipientRef,recipientCountry:checkout.recipientCountry})) return null;
  const p={...proof.p,instruction:instructionId,checkout_digest:checkout ? rankingDigest(checkout) : undefined,...(op==='claim' ? {purpose:'hold'} : {})};
  const result=funding ? await rpc('trail_claim_funded_fare',{...scope,p,...funding})
    : await rpc('trail_fare_instruction',{...scope,op,p});
  if(result?.error==='stale') return 'stale' as const;
  return result && !result.error ? result : null;
}
/**
 * A claim counts on what every payer's budget said when it was read. Of several people who place their holds at
 * once only the first still finds that, so the others read it again and ask again. A refused claim did nothing.
 */
const STALE_TRIES=8;
async function whileStale<T>(claim:()=>Promise<T|'stale'>):Promise<T|null> {
  for(let tries=1;;tries++) {
    const answer=await claim();
    if(answer!=='stale') return answer;
    if(tries===STALE_TRIES) return null;
    await new Promise(next=>setTimeout(next,Math.random()*50*tries));
  }
}
async function fareCredit(row:History,owners?:TrailFareOwners) {
  if(row.binding.settlement.chargeModel!=='platform') return null;
  const source=owners?.carriers.get(row.provider);
  if(!source?.readRefundCredit) return null;
  try {
    const v=credit.safeParse(await source.readRefundCredit(row.binding.locator,row.binding.payer));
    if(!v.success) return null;
    const c=v.data, b=row.binding;
    return c.issuer===b.issuer && c.booking===b.booking && c.native_receipt===b.native_receipt &&
      isDeepStrictEqual(c.locator,b.locator) && c.payer===b.payer && c.currency===row.currency &&
      c.amount_minor<=row.amount ? c : null;
  } catch {return null;}
}

function creditKey(instruction:string,credit:string) {return 'trail-fare-credit:'+rankingDigest([instruction,credit]);}

/**
 * Whether everybody else's share of this fare is on hold or paid, as the processor has it now. What it says is put on
 * record, and the claim decides by that (4395). A share that cannot be read counts as not ready.
 */
async function othersReady(scope:FareScope,shares:Record<string,number>,row:History,provider:PaymentProvider) {
  for(const payer of Object.keys(shares).filter(each=>each!==scope.actor && shares[each]!>0)) {
    const theirs=(await history(payer,scope.target,scope.request_id)).find(r=>r.quote===row.quote && r.line===row.line);
    const status=theirs && await paymentStatus(theirs,provider);
    if(!status || !('captured' in status) || !(status.fullHold || status.captured)) return false;
  }
  return true;
}
// The claim says what it is for. A capture claim is marked before the processor is asked (4385):
// from then on no withdrawal of this payment is confirmed until its outcome is on record.
const claimCollection=(scope:FareScope,row:History,purpose:'hold'|'capture',owners?:TrailFareOwners)=>whileStale(async()=>{
  const ctx=await current(scope), line=ctx?.lines.find(l=>l.line===row.line);
  if(!ctx || !line || ctx.quote!==row.quote || ctx.version!==row.version) return null;
  if(purpose==='capture' && !(owners?.payments && await othersReady(scope,line.shares,row,owners.payments))) return null;
  const funding=await reviewPartyFunding(scope,ctx,row.currency,owners);
  const proof=funding && await verified(ctx,line,owners);
  if(!proof) return null;
  const claim=await rpc('trail_claim_fare_capture',{...scope,...funding,p:{...proof.p,instruction:row.id,purpose}});
  return claim?.error==='stale' ? 'stale' as const : claim?.id===row.id;
});

async function placeFareHold(scope:FareScope,instructionId:string,owners?:TrailFareOwners) {
  const provider=owners?.payments;
  if(provider?.id!=='fake' || !fakePaymentProviderPermitted() || !owners?.checkout) return null;
  const row=(await history(scope.actor,scope.target,scope.request_id)).find(r=>r.id===instructionId);
  if(!row || row.withdrawn || row.native_canceled || row.until<=Math.floor(Date.now()/1000)) return null;
  const before=await paymentStatus(row,provider);
  if(before.state==='held' || ('captured' in before && before.captured)) return {state:before.state};
  const ctx=await current(scope), line=ctx?.lines.find(l=>l.line===row.line);
  const proof=ctx && line && await verified(ctx,line,owners);
  if(!proof || proof.p.receipt!==row.binding.native_receipt || proof.p.booking!==row.binding.booking) return null;
  const checkout=await owners.checkout(scope,row.id,{...allocation.parse(row.binding),native_receipt:row.binding.native_receipt});
  if(!checkout || !name.safeParse(checkout.paymentMethodRef).success) return null;
  const opened=await openTrailFareIntent(scope,row.line,proof.token,row.id,checkout.pricing,owners);
  if(opened==='refused') return null;
  if(opened!=='linked') return {state:'reconciling'};
  const linked=await ownRow(scope,row.id);
  if(!linked?.intent) return null;
  if(!await claimCollection(scope,linked,'hold',owners)) {
    await releaseLateHold(scope,row.id,owners);
    return null;
  }
  try {
    await provider.confirmPaymentIntent({intent:linked.intent,idempotencyKey:'trail-fare-hold:'+row.id,
      paymentMethodRef:checkout.paymentMethodRef,returnUrl:null});
  } catch { /* Check the same authorization after an interrupted reply. */ }
  const late=await releaseLateHold(scope,row.id,owners);
  return {state:late??(await paymentStatus(linked,provider)).state};
}
// The permission can end between the claim and the processor's answer. What was placed then is
// released here and not reported as held. Null: the permission still stands.
async function releaseLateHold(scope:FareScope,instructionId:string,owners:TrailFareOwners) {
  try {
    const now=await ownRow(scope,instructionId);
    return now && !now.withdrawn ? null : now ? outcome(await releaseHold(now,owners)) : 'reconciling';
  } catch {return 'reconciling';}
}

async function settleFare(scope:FareScope,command:Extract<z.infer<typeof fareDecision>,{action:'capture'|'request_refund'}>,owners?:TrailFareOwners) {
  const provider=owners?.payments;
  if(provider?.id!=='fake' || !fakePaymentProviderPermitted()) return null;
  const row=(await history(scope.actor,scope.target,scope.request_id)).find(r=>r.id===command.instruction);
  if(!row?.intent || row.intent.processor!==provider.id) return null;
  // A refund after a lost dispute would return the money twice.
  if(command.action==='request_refund' && contested(row)) return null;
  const status=await paymentStatus(row,provider);
  if(command.action==='capture') {
    if('captured' in status && status.captured) return {state:status.state};
    if(!('fullHold' in status) || !status.fullHold || row.withdrawn || row.native_canceled || row.void_requested || row.until<=Math.floor(Date.now()/1000)) return null;
    if(!await claimCollection(scope,row,'capture',owners)) return null;
    try {
      await provider.capturePaymentIntent({intent:row.intent,idempotencyKey:'trail-fare-capture:'+row.id,amountMinor:'full',partial:null});
    } catch { /* Re-read the original intent even when the processor reply was lost. */ }
    const after=await paymentStatus(row,provider);
    return {state:after.state==='held'?'reconciling':after.state};
  }

  const approval=await fareCredit(row,owners);
  if(!approval || command.token!==rankingDigest(approval) || !('captured' in status) || !status.captured) return null;
  const p={...approval,instruction:row.id,command_key:creditKey(row.id,approval.credit),looks:true};
  const claim=await rpc('trail_fare_credit',{...scope,p});
  if(!claim?.reserved) return null;
  if(claim.rejected) return {state:'refund_rejected'};
  const pending={state:'refund_pending'};
  // The first reading can be older than the refund. If the payment cannot be read again, its answer comes later.
  const standsNow=async()=>{const now=await paymentStatus(row,provider); return 'captured' in now ? {state:now.state} : pending;};
  if(claim.operation) {
    const posted=await rpc('trail_fare_credit',{...scope,p:{...p,mode:'read'}});
    if(posted?.state==='confirmed') return await standsNow();
    if(posted?.state==='rejected') return {state:'refund_rejected'};
    if(posted?.state!=='pending') return pending;
    // An exact processor confirmation can precede the ledger event. Never
    // send or relink a request that already has an operation.
    try {
      const refund=(await lookupFareRefund(row,provider,p.command_key,claim.operation))?.refund;
      if(refund?.refundRef===claim.operation && refund?.state==='succeeded' &&
        matchesFareRefund(row,refund,approval.amount_minor)) return await standsNow();
    } catch { /* Keep waiting for the event. */ }
    return pending;
  }
  try {
    const sent=await sendRefund(scope,row,{credit:approval.credit,amount_minor:approval.amount_minor},provider,claim.operation===null || claim.unsure===true);
    return sent==='refused' ? {state:'refund_rejected'} : sent==='done' ? {state:(await paymentStatus(row,provider)).state} : pending;
  } catch {return pending;}
}
/** A refund that is on record as asked for, as trail_fare_credit knows it. `looks`: this server looks for it at the processor before it sends it again. */
const askedRefund=(row:History,asked:{credit:string;amount_minor:number})=>({instruction:row.id,payer:row.binding.payer,issuer:row.binding.issuer,booking:row.binding.booking,
  native_receipt:row.binding.native_receipt,locator:row.binding.locator,currency:row.currency,...asked,command_key:creditKey(row.id,asked.credit),looks:true});
/** What the processor answers when a refund can never have an effect. Anything else may still have one, or may be tried again. */
const NO_REFUND:readonly string[]=['invalid_request','invalid_amount','invalid_currency','currency_mismatch','amount_exceeds_refundable','not_found','illegal_state'];
function matchesFareRefund(row:History,refund:RefundSnapshot,minor:number) {
  return row.intent && refund.intentRef===row.intent.intentRef && refund.recipientRef===row.intent.recipientRef &&
    refund.amount.currency===row.currency && refund.amount.amountMinor===minor && refund.livemode===false;
}
// `refund` is null only after a complete negative answer. Undefined means wait.
async function lookupFareRefund(row:History,provider:PaymentProvider,command_key:string,refundRef:string|null,unfinished?:Unfinished):Promise<RefundSearch|undefined> {
  if(!row.intent) return undefined;
  const looked=await provider.findRefund?.({intent:row.intent,requestKey:command_key,refundRef});
  if(!looked || looked.provider!==provider.id || looked.status!=='ok') {unfinished?.(looked?.status==='ok' || !looked ? 'the processor cannot look for this refund' : refusal(looked)); return undefined;}
  const found=looked.value.intent;
  if(found.reference.kind!=='trail_fare' || found.reference.id!==row.id ||
    !isDeepStrictEqual(intentHandle(found),intentHandle(row.intent)) ||
    found.amount.currency!==row.currency || found.amount.amountMinor!==row.amount) {
    unfinished?.('the refund search did not identify this payment'); return undefined;
  }
  const refund=looked.value.refund;
  if(refund && refund.requestKey!==command_key) {unfinished?.('the refund search did not identify this request'); return undefined;}
  if(!refund) {
    if(!looked.value.complete || looked.value.seen.some(seen=>seen.requestKey===command_key)) {unfinished?.('the processor did not say whether it has this refund'); return undefined;}
  }
  return looked.value;
}
/**
 * Sends a refund that is on record as asked for, under its own key, so that it is one refund however often it is sent.
 * 'refused': the processor said so for good, and that is on record (4395). Null: no outcome yet.
 * `retry`: it was asked for before and had no answer. The processor may have made it, and somebody may have sent the money there by themselves, and sending it then would return the money twice.
 * So the processor is asked first. If it has this refund, it is put on record. If not, what it says about the payment is on record before the database is asked once more whether this one can be sent:
 * another worker, a dispute or a refund that nobody asked for here may have come in between. The database is told which refunds the processor has, and says each time whether this one can still be sent,
 * ends ('refused') because nothing is owed for it any more or somebody has to explain other money first, or has to wait for a message of the processor. While the processor cannot say, nothing is sent.
 */
async function sendRefund(scope:FareScope,row:History,asked:{credit:string;amount_minor:number},provider:PaymentProvider,retry:boolean,unfinished?:Unfinished):Promise<'done'|'refused'|null> {
  if(!row.intent) return null;
  const p=askedRefund(row,asked), {command_key}=p;
  let refund:RefundSnapshot|null=null;
  // The reservation RPC omits operation on first use and returns null on
  // unanswered retries. A lost reply can hide an accepted refund.
  if(retry) {
    const looked=await lookupFareRefund(row,provider,command_key,null,unfinished);
    if(!looked) return null;
    refund=looked.refund;
    if(!refund) {
      if(!await recordObservation(provider,looked.intent)) {unfinished?.('what the processor says could not be put on record'); return null;}
      const current=await rpc('trail_fare_credit',{...scope,p});
      if(!current?.reserved || current.operation!==null || current.rejected) {unfinished?.('the refund reservation changed during lookup'); return null;}
      // A refund without a request of ours may still be on its way, and then no report counts it.
      const seen=looked.seen.filter(each=>each.state!=='failed' && each.state!=='canceled').map(each=>({refund:each.refundRef,request:each.requestKey,minor:each.amount.amountMinor}));
      const ended=await rpc('trail_fare_credit_refused',{instruction_id:row.id,command:command_key,reason:'not_made',seen}).catch(()=>null);
      if(ended===true) {unfinished?.('nothing is owed for this refund any more, or an operator has to say first what other money was for'); return 'refused';}
      if(ended!==false) {unfinished?.('another worker was faster, or the processor returned other money and its message has not come'); return null;}
    }
  }
  if(!refund) {
    const result=await provider.refundPayment({intent:row.intent,idempotencyKey:command_key,amountMinor:asked.amount_minor,
      reason:'service_unavailable',refundPlatformFee:false,reverseTransfer:false});
    if(result.provider!==provider.id) return null;
    if(result.status!=='ok') {
      unfinished?.(refusal(result));
      return result.status==='failed' && !result.retriable && NO_REFUND.includes(result.reason) &&
        await rpc('trail_fare_credit_refused',{instruction_id:row.id,command:command_key,reason:result.reason})===true ? 'refused' : null;
    }
    refund=result.value;
  }
  if(!matchesFareRefund(row,refund,asked.amount_minor)) return null;
  const linked=await rpc('trail_fare_credit',{...scope,p:{...p,operation:refund.refundRef}});
  return linked?.reserved && refund.state==='succeeded' ? 'done' : null;
}
const dueCredit=dueRelease.extend({credit:name,amount_minor:amount});
/**
 * Sends what was asked back and has no answer: the worker may have stopped before the processor heard of it, or nobody pressed and askDueCredits
 * asked for it. The database lists them and spaces out the tries. Not while the charge is disputed: the bank may have returned the money already.
 */
export async function resendDueRefunds(owners:TrailFareOwners|undefined,{most=20,limitMs=15_000,unfinished}:{most?:number;limitMs?:number;
  unfinished?:(instruction:string,why:unknown)=>void}={}):Promise<number> {
  const provider=owners?.payments;
  if(provider?.id!=='fake' || !fakePaymentProviderPermitted()) return 0;
  const list=z.array(dueCredit).parse(await rpc('trail_fare_due_credits',{most}));
  // Refunds of one payment one after another: what one of them did is on record before the next one is looked at.
  const payments=[...new Set(list.map(due=>due.instruction))].map(id=>list.filter(due=>due.instruction===id));
  const send=async (due:z.infer<typeof dueCredit>)=>{
    const scope={actor:due.payer,target:due.trip,request_id:due.request}, report=(why:unknown)=>unfinished?.(due.instruction,why);
    try {
      await within(limitMs,(async()=>{
        const row=await ownRow(scope,due.instruction);
        if(!row?.intent || row.intent.processor!==provider.id) return report('the payment has no reference');
        if(contested(row)) return report('the charge is disputed');
        // What the processor returned by itself since is on record before anything is sent again. If it cannot be read now, it is sent later.
        if(!('captured' in await paymentStatus(row,provider))) return report('the processor cannot be read');
        // The database looks again under its lock: the bank can have disputed the charge, or an operator closed the case, since this row was read.
        const asked={credit:due.credit,amount_minor:due.amount_minor}, claim=await rpc('trail_fare_credit',{...scope,p:askedRefund(row,asked)});
        if(!claim?.reserved || claim.rejected) return report('the refund may not be sent any more');
        if(!claim.operation) await sendRefund(scope,row,asked,provider,true,report);
        await paymentStatus(row,provider);
      })());
    } catch(why) {report(why); /* It is sent again later. */}
  };
  for(let start=0;start<payments.length;start+=4) await Promise.all(payments.slice(start,start+4).map(async dues=>{for(const due of dues) await send(due);}));
  return list.length;
}
/**
 * Asks for a credit of the carrier that its payer did not take, because they never opened the payment again or have no account any more. The database lists the payments to look at and spaces the looks out. It also decides:
 * the payer has a day to take it first, and nothing goes by itself that an operator has to say something about. The processor is read before the carrier, so that what it returned by itself is on record by then.
 * This sends nothing. It puts the same request on record as the payer's press, under the same key, so both at once are one refund, and resendDueRefunds sends it.
 * After the payer's bank took some of the money it reads all the same: what the carrier credits then does not go by itself, but an operator has to hear of it, and nobody else reads it.
 * A carrier that credits nothing is no failure, and neither is one that cannot be read: what is still there a week after its day becomes a question for an operator. A database without this step lists nothing.
 */
export async function askDueCredits(owners:TrailFareOwners|undefined,{most=20,limitMs=15_000,unfinished}:{most?:number;limitMs?:number;
  unfinished?:(instruction:string,why:unknown)=>void}={}):Promise<{looked:number;asked:number}> {
  const provider=owners?.payments, run={looked:0,asked:0};
  if(provider?.id!=='fake' || !fakePaymentProviderPermitted()) return run;
  const list=z.array(dueRelease).parse(await rpc('trail_fare_due_looks',{most}).catch(noneIfMissing));
  for(let start=0;start<list.length;start+=4) await Promise.all(list.slice(start,start+4).map(async due=>{
    run.looked++;
    const report=(why:unknown)=>unfinished?.(due.instruction,why);
    let over=false;
    try {
      await within(limitMs,(async()=>{
        const row=await ownRow({actor:due.payer,target:due.trip,request_id:due.request},due.instruction);
        if(!row?.intent || row.intent.processor!==provider.id) return report('the payment has no reference');
        if(row.disputes?.some(d=>d.state!=='won' && d.state!=='lost')) return; // The payer's bank decides first.
        const status=await paymentStatus(row,provider);
        if(!('captured' in status)) return report('the processor cannot be read');
        const approval=status.captured ? await fareCredit(row,owners) : null;
        // An answer that came after the time was over may not be what the carrier states now.
        if(!approval || over) return;
        const said=z.enum(['asked','waiting','held','pending','confirmed','rejected']).nullable().parse(await rpc('trail_fare_credit_by_itself',{instruction_id:row.id,
          p:{...approval,instruction:row.id,command_key:creditKey(row.id,approval.credit),looks:true}}));
        if(said==='asked') run.asked++;
      })());
    } catch(why) {over=true; report(why); /* It is looked at again later. */}
  }));
  return run;
}
// Why a withdrawal is not confirmed. 'capture_started': the payment may still be taken (4385). 'withdrawal_paused': the request is
// kept, because of somebody else's charge for the same fare. 'already_charged': it was taken, so only a refund can undo it (4395).
const withdrawalRefused=z.enum(['capture_started','withdrawal_paused','already_charged']);
export type WithdrawalRefusal=z.infer<typeof withdrawalRefused>;
export async function decideFare(scope:FareScope,command:z.infer<typeof fareDecision>,owners?:TrailFareOwners) {
  if(command.action==='place_hold') return placeFareHold(scope,command.instruction,owners);
  if(command.action==='capture' || command.action==='request_refund') return settleFare(scope,command,owners);
  if(command.action==='request_void') return requestFareVoid(scope,command.instruction,owners);
  if(command.action==='withdraw') {
    const r=await rpc('trail_fare_instruction',{...scope,op:'withdraw',p:{instruction:command.instruction}});
    const refused=withdrawalRefused.safeParse(r?.error);
    if(refused.success) return {error:refused.data};
    if(!r || r.error) return null;
    const row=instruction.parse(r.instructions[0]);
    if(!row.claimed) return {withdrawn:true};
    // The permission has ended, whatever the release does. What was already taken stays taken.
    const status=await releaseHold(row,owners).catch(()=>null);
    return {withdrawn:true,state:status?outcome(status):'reconciling',hold:status?holdState(row,status):'releasing'};
  }
  if(command.action==='request_cancel') {
    const r=await rpc('trail_fare_instruction',{...scope,op:'request_cancel',p:{instruction:command.instruction}});
    const refused=withdrawalRefused.safeParse(r?.error);
    if(refused.success) return {error:refused.data};
    if(!r || r.error) return null;
    const row=instruction.parse(r.instructions[0]);
    // Nothing was sent to the processor, and the claim that would send it is refused from now on.
    if(!row.claimed) return {state:'withdrawn'};
    const status=await releaseHold(row,owners).catch(()=>null);
    return {state:status?outcome(status):'reconciling'};
  }
  if(command.action==='keep') {
    const r=await rpc('trail_fare_instruction',{...scope,op:'keep',p:{instruction:command.instruction}});
    const row=r && !r.error && await ownRow(scope,command.instruction);
    return row ? {state:(await paymentStatus(row,owners?.payments??getPaymentProvider())).state} : null;
  }
  const r=await decide(scope,command.line,command.token,'authorize',owners);
  return r && r!=='stale' ? {instruction:r.id} : null;
}

// A payer can request recovery for their historical instruction. Only a carrier
// cancellation that explicitly releases the fare can permit a processor void.
async function cancellationFor(binding:Pick<History['binding'],'issuer'|'booking'|'native_receipt'|'locator'>,owners?:TrailFareOwners) {
  const source=owners?.carriers.get(binding.issuer);
  if(!source?.readCancellation) return null;
  try {
    const v=cancellation.safeParse(await source.readCancellation(binding.locator));
    return v.success && v.data.issuer===binding.issuer && v.data.booking===binding.booking &&
      v.data.native_receipt===binding.native_receipt && isDeepStrictEqual(v.data.locator,binding.locator) ? v.data : null;
  } catch {return null;}
}
async function recordRelease(scope:FareScope,binding:Parameters<typeof cancellationFor>[0],owners?:TrailFareOwners) {
  const proof=await cancellationFor(binding,owners);
  if(!proof) return null;
  const saved=await rpc('trail_record_fare_release',{actor:scope.actor,target:scope.target,p:proof});
  return z.object({unsubmitted:z.boolean()}).nullable().parse(saved);
}
async function requestFareVoid(scope:FareScope,id:string,owners?:TrailFareOwners) {
  const row=(await history(scope.actor,scope.target,scope.request_id)).find(r=>r.id===id);
  const proof=row && await cancellationFor(row.binding,owners);
  const provider=owners?.payments;
  if(!row || !proof || provider?.id!=='fake' || !fakePaymentProviderPermitted()) return null;
  if(!await rpc('trail_record_fare_release',{actor:scope.actor,target:scope.target,p:proof})) return null;
  const result=await rpc('trail_fare_instruction',{...scope,op:'request_void',p:{instruction:id,...proof}});
  if(result?.error) return null;
  const latest=instruction.parse(result.instructions.find((r:History)=>r.id===id));
  if(!latest.claimed) return {state:'withdrawn'};
  return {state:(await releaseHold(latest,owners,'service_unavailable')).state};
}

async function reviewPartyFunding(scope:FareScope,ctx:Context,expectedCurrency:string,owners?:TrailFareOwners,dispatch=false) {
  const args={...scope,version_id:ctx.version};
  const plan=await rpc('trail_fare_plan',args);
  if(!plan || plan.generation!==ctx.generation || plan.quote!==ctx.quote) return null;
  const verdict=await evaluateReviewedTrip({whole_trail:plan,now:Math.floor(Date.now()/1000)});
  if('error' in verdict || verdict.status!=='FEASIBLE') return null;
  // The accepted whole-plan job supplies its allocated payers. Reuse each
  // payer's private review internally and expose only the aggregate decision.
  const allocations = z.array(z.record(id,n)).safeParse(plan.allocations);
  if (!allocations.success) return null;
  const payers = new Set(allocations.data.flatMap(row => Object.keys(row).filter(payer => row[payer]! > 0)));
  if (!payers.has(scope.actor)) return null;
  const budgets:Record<string,unknown>={};
  for (const actor of payers) {
    const payerScope = {...scope,actor};
    const personal = await rpc('trail_review_action',{...payerScope,device:null,op:'read',p:{}});
    if (!personal?.payment_approved || personal.version !== ctx.version || personal.quote !== ctx.quote ||
        personal.generation !== ctx.generation || personal.currency !== expectedCurrency ||
        (actor === scope.actor && personal.revision !== ctx.revision)) return null;
    let snapshot:unknown,service:{known:string;selected:string}|undefined;
    let verifiedReceipts=false;
    const {fare_budget} = await personalFareExposure(payerScope,personal,owners,(s,native,current)=>{
      snapshot=s;service=native;verifiedReceipts=current;
    });
    if(dispatch && !verifiedReceipts) return null;
    if (!fare_budget || BigInt(fare_budget.remaining_minor) < 0n) return null;
    budgets[actor]={snapshot,service,currency:personal.currency,remaining:(BigInt(fare_budget.remaining_minor)+BigInt(fare_budget.party_reserved_minor)).toString(),
      extra:(BigInt(personal.my_amount)-BigInt(fare_budget.selected_credit_minor)-BigInt(service!.selected)).toString()};
  }
  if(dispatch && !await confirmedServices(plan,scope,owners)) return null;
  if(!isDeepStrictEqual(plan,await rpc('trail_fare_plan',args))) return null;
  return {plan,budgets};
}
/** The owner reads never leave the server. Compass receives one verdict for this viewer. */
// A service confirmation is read from the configured owner with the original
// quote locator. An imported itinerary or a captured fare alone cannot attest attendance.
const serviceConfirmation=receipt.extend({billing:z.object({currency,amount_minor:n,shares:z.record(id,n)})});
async function confirmedServices(plan:any,scope:FareScope,owners?:TrailFareOwners) {
  const confirmations=[];
  const {binding}=plan;
  let complete=true;
  for(const [index,stop] of binding.stops.entries()) {
    if(!stop.booking_service) continue;
    const issuer=stop.booking_service.issuer;
    const owner=owners?.carriers.get(issuer);
    if(!owner){complete=false;continue;}
    const ref={trip:scope.target,request:scope.request_id,quote:plan.quote,line:plan.legs.length+index,receipt:stop.source_receipt};
    const terms={service:stop.booking_service,stop:stop.stop,place:stop.place,start:stop.start,end:stop.start+stop.duration,
      currency:binding.currency,price:stop.price,passengers:binding.stop_attendees?.[index]??plan.attendees,
      source_revision:stop.source_revision,source_receipt:stop.source_receipt};
    try {
      const record=serviceConfirmation.safeParse(await owner.lookup(ref));
      if(!record.success || record.data.issuer!==issuer || !isDeepStrictEqual(record.data.locator,ref)
         || !isDeepStrictEqual(record.data.terms,terms) || record.data.valid_until<=Math.floor(Date.now()/1000)
         || !isDeepStrictEqual(record.data.billing,{currency:binding.currency,amount_minor:stop.price,shares:plan.allocations[index]})
         || await owner.readCancellation?.(ref)!=null){complete=false;continue;}
      const retained=await rpc('trail_observe_service',{...scope,version_id:plan.version,p:{quote:plan.quote,stop:stop.stop,
        source_receipt:stop.source_receipt,service:stop.booking_service,booking:record.data.booking,receipt:record.data.receipt}});
      if(retained!==true){complete=false;continue;}
      confirmations.push({line:ref.line,issuer,booking:record.data.booking,receipt:record.data.receipt});
    } catch {complete=false;}
  }
  return complete?confirmations:null;
}
export async function trailDeparture(scope:FareScope,version:string,attending:boolean,owners?:TrailFareOwners) {
  const unknown={departure_ready:false,commitment:'unverified',funding:'unverified'};
  if(!attending)return unknown;
  const args={...scope,version_id:version};
  const first=await rpc('trail_departure_facts',args);
  if(!first?.plan)return unknown;
  const services=await confirmedServices(first.plan,scope,owners);
  if(!first.booked || !services || services.some(service=>first.fares.some((fare:{line:number;issuer:string;booking:string;receipt:string})=>
    fare.line===service.line && (fare.issuer!==service.issuer || fare.booking!==service.booking || fare.receipt!==service.receipt))))return unknown;
  const verdict=await evaluateReviewedTrip({whole_trail:first.plan,now:Math.floor(Date.now()/1000)});
  let funded=first.funded===true;
  const shares=z.array(z.record(id,n)).parse(first.plan.allocations);
  const payer=shares.flatMap(row=>Object.keys(row).filter(key=>row[key]!>0))[0];
  if(funded && payer) {
    const payerScope={...scope,actor:payer}, ctx=await current(payerScope);
    funded=!!ctx && !!await reviewPartyFunding(payerScope,ctx,first.plan.binding.currency,owners);
  }
  for(const fare of first.fares) {
    if(!funded)break;
    const payerScope={...scope,actor:fare.payer};
    const ctx=await current(payerScope), l=ctx?.lines.find(x=>x.line===fare.line);
    const proof=ctx && l ? await verified(ctx,l,owners) : null;
    const records=await history(fare.payer,scope.target,scope.request_id);
    const instruction=records.find(row=>row.id===fare.instruction);
    const status=instruction ? await paymentStatus(instruction,owners?.payments??getPaymentProvider()):null;
    funded=!!proof && proof.p.issuer===fare.issuer && proof.p.booking===fare.booking && proof.p.receipt===fare.receipt &&
      status?.state==='captured' && 'captured' in status && status.captured===fare.amount && 'refunded' in status && status.refunded===0 && !instruction?.returned_outside_minor && disputesRead(instruction?.disputes);
  }
  if(!isDeepStrictEqual(first,await rpc('trail_departure_facts',args)) ||
    !isDeepStrictEqual(services,await confirmedServices(first.plan,scope,owners)))return unknown;
  return {commitment:'confirmed',funding:funded?'confirmed':'unverified',departure_ready:funded && 'status' in verdict && verdict.status==='FEASIBLE'
    && first.plan.binding.until>Math.floor(Date.now()/1000)};
}
export async function reservePartyFunding(scope:FareScope,expected:{version:string;quote:string;generation:number;currency:string},owners?:TrailFareOwners,purpose:"reserve"|"dispatch"="reserve") {
  const ctx=await current(scope);
  if(!ctx || ctx.version!==expected.version || ctx.quote!==expected.quote || ctx.generation!==expected.generation) return null;
  const funding=await reviewPartyFunding(scope,ctx,expected.currency,owners,purpose==="dispatch");
  if(!funding)return null;
  const result=await rpc('trail_claim_funded_fare',{...scope,p:expected,...funding});
  return result?.reserved ? result : null;
}

/** Internal checkout entry. Pricing and tax come from the existing Payments owner. A claim
 * fences withdrawal before the first outbound operation. Any uncertain attempt retains its ID. */
export async function openTrailFareIntent(scope:FareScope,index:number,token:string,instructionId:string,
  pricing:FarePricing,owners:TrailFareOwners) {
  // Ranking remains in shadow and only the local processor fixture may create an intent.
  const provider=owners.payments;
  if(!provider || provider.id!=='fake' || !fakePaymentProviderPermitted()) return 'refused';
  const claimed=await whileStale(async()=>{
    const ctx=await current(scope);
    const l=ctx?.lines.find(x=>x.line===index);
    if(!ctx || !l || pricing.amount.amountMinor!==l.allocation.amount_minor || pricing.amount.currency!==l.allocation.currency) return null;
    const funding=await reviewPartyFunding(scope,ctx,pricing.amount.currency,owners);
    if (!funding) return null;
    return decide(scope,index,token,'claim',owners,instructionId,pricing,funding);
  });
  if(!claimed || claimed.id!==instructionId) return 'refused';
  return createIntent(provider,scope,instructionId,pricing);
}
/** Creates the payment at the processor and keeps its reference. The key is the payment's own, so a repeat gives the same one. */
async function createIntent(provider:PaymentProvider,scope:FareScope,instructionId:string,pricing:FarePricing,unfinished?:Unfinished):Promise<'linked'|'reconciling'> {
  try {
    const result=await provider.createPaymentIntent({...pricing,idempotencyKey:'trail-fare:'+instructionId,
      reference:{kind:'trail_fare',id:instructionId},payerProfileId:scope.actor,capture:'manual'});
    if(result.status!=='ok' && result.status!=='requires_action') {unfinished?.(refusal(result));return 'reconciling';}
    const s=result.value;
    if(result.provider!==provider.id || s.reference.kind!=='trail_fare' || s.reference.id!==instructionId || s.capture!=='manual' ||
      s.amount.amountMinor!==pricing.amount.amountMinor || s.amount.currency!==pricing.amount.currency ||
      s.chargeModel!==pricing.chargeModel || s.recipientRef!==pricing.recipientRef) return 'reconciling';
    const recorded=await recordObservation(provider,s);
    return recorded?'linked':'reconciling';
  } catch(why) {unfinished?.(why);return 'reconciling';}
}

// The recorder's answer (4347): the dispute's current state, and for a lost
// dispute either the fare its chargeback is posted against or why it is held.
const chargedFare=z.object({instruction:id,payer:id,trip:id}).strict();
const lossHold=z.enum(['conflicting_reports','exceeds_fare','journal_differs','fare_differs']);
const recordedDispute=fareDispute.extend({chargeback:chargedFare.optional(),held:lossHold.optional()})
  .refine(d=>Number(d.chargeback!==undefined)+Number(d.held!==undefined)===Number(d.state==='lost'));
type LedgerPort=import('./bookingPayments/ledgerPostings.js').PaymentLedgerPort;
type LedgerPosting=import('./bookingPayments/ledgerPostings.js').LedgerPosting;

/**
 * A lost dispute: the processor returned the disputed amount to the payer's
 * bank, the reverse of the fare's capture. The key is the dispute's own, so
 * every delivery of it, in any order, plans this one posting. Different money
 * under that key is refused by the journal, never posted twice.
 */
export function planFareChargeback(processor:string,recipientRef:string|null,disputeRef:string,
  lost:z.infer<typeof recordedDispute>&{chargeback:{instruction:string;payer:string;trip:string}}):LedgerPosting {
  return {key:rankingDigest([processor,recipientRef,disputeRef,'chargeback']),kind:'chargeback',
    fare:{payer:lost.chargeback.payer,trip:lost.chargeback.trip},subjectId:lost.chargeback.instruction,
    bookingId:lost.chargeback.instruction,processor,currency:lost.currency,occurredAt:lost.at,externalRef:disputeRef,entries:[
      {account:'user_receivable',partyId:null,amountMinor:lost.amount_minor,reason:'chargeback'},
      {account:'processor_clearing',partyId:null,amountMinor:-lost.amount_minor,reason:'chargeback'},
    ]};
}

/**
 * Records a processor dispute on a trail fare charge, under the trip's funding
 * lock, and posts the chargeback once the dispute is lost. 'unknown': no trail
 * fare holds this intent. 'mismatch': an unclaimed fare, another currency, more
 * than the fare, or a dispute already bound to another fare. 'held': the loss
 * contradicts other evidence, so it is stored for a person and nothing is
 * posted. 'unposted': the dispute is lost but the journal did not take its
 * chargeback, so the webhook is retried. Throws when storage is unavailable,
 * for the same reason.
 */
export async function recordFareDispute(provider:PaymentProvider,snap:import('./PaymentProvider.js').DisputeSnapshot,
  ledger:LedgerPort):Promise<'recorded'|'held'|'unknown'|'mismatch'|'invalid'|'unposted'> {
  // postsLoss: this worker posts what a loss owes. The recorder refuses a lost dispute to one that does not say so.
  const result=await rpc('trail_record_fare_dispute',{provider:provider.id,p:{disputeRef:snap.disputeRef,intentRef:snap.intentRef,
    recipientRef:snap.recipientRef,state:snap.state,amount:snap.amount,updatedAt:snap.updatedAt,postsLoss:true}});
  if(result===null) return 'unknown';
  if(result?.error==='mismatch') return 'mismatch';
  const current=recordedDispute.safeParse(result);
  if(!current.success) return 'invalid';
  // The recorded state decides, not this delivery's: a late opening event after
  // the loss still finds the chargeback posted, or posts it.
  if(current.data.held) return 'held';
  if(!current.data.chargeback) return 'recorded';
  const posted=await ledger.post(planFareChargeback(provider.id,snap.recipientRef,snap.disputeRef,
    {...current.data,chargeback:current.data.chargeback}));
  // The journal checks the loss again under the recorder's lock: a report stored since the answer above still holds it.
  return posted.ok ? 'recorded' : posted.reason==='held' ? 'held' : 'unposted';
}

const unpostedLosses=z.object({losses:z.array(z.object({processor:name,recipient:name.nullable(),dispute:name,journal_key:digest,
  amount_minor:amount,currency,at:z.string().datetime({offset:true}),chargeback:chargedFare}).strict()),
  owed:n,posted:n,held:z.array(z.object({fare:id,reason:lossHold}).strict())}).strict();
export type FareChargebackRecovery={
  /** Recorded losses the journal lacked when the run began. */
  found:number;
  /** Posted by this run, and found already posted by another one meanwhile. */
  posted:number; replayed:number;
  /** What the journal would not take, by its reason. Still owed. */
  refused:Record<string,number>;
  /** Read back from the journal after the run. */
  after:{owed:number;posted:number};
  held:{fare:string;reason:z.infer<typeof lossHold>}[];
};

/**
 * Posts every recorded trail fare loss the journal lacks: one a previous worker
 * acknowledged, or one whose delivery never came back. It needs no webhook and
 * keeps no state. What is owed is read from the journal, and each posting
 * carries the key the webhook would use, so a repeat, a restart or a second
 * runner cannot book a loss twice. Contradictory losses are returned in `held`
 * and never posted. With apply false it only reads. Throws when storage is
 * unavailable: what was posted stays, and the next run finds the rest.
 */
export async function recoverFareChargebacks(ledger:LedgerPort,apply:boolean):Promise<FareChargebackRecovery> {
  const read=async(after:string|null)=>unpostedLosses.parse(await rpc('trail_unposted_fare_losses',{after_key:after,page:100}));
  let page=await read(null);
  const run:FareChargebackRecovery={found:page.owed,posted:0,replayed:0,refused:{},after:{owed:page.owed,posted:page.posted},held:page.held};
  if(!apply) return run;
  const refuse=(reason:string)=>{run.refused[reason]=(run.refused[reason]??0)+1;};
  pages: while(page.losses.length) {
    for(const loss of page.losses) {
      const planned=planFareChargeback(loss.processor,loss.recipient,loss.dispute,{state:'lost',amount_minor:loss.amount_minor,
        currency:loss.currency,at:loss.at,chargeback:loss.chargeback});
      // The database looked for this loss under its own key. Posting under any other could book it twice.
      if(planned.key!==loss.journal_key) {refuse('key_differs');continue;}
      const result=await ledger.post(planned);
      if(result.ok) {if(result.replayed) run.replayed++; else run.posted++;continue;}
      if(result.reason==='held') continue; // Contradicted since the page was read: the last read returns it in `held`.
      refuse(result.reason);
      if(result.reason==='ledger_unavailable') break pages; // It would refuse the rest too.
    }
    page=await read(page.losses.at(-1)!.journal_key);
  }
  const last=await read(null);
  return {...run,after:{owed:last.owed,posted:last.posted},held:last.held};
}
export async function reconcileFareCredit(provider:PaymentProvider,parent:PaymentIntentSnapshot,
  snap:import('./PaymentProvider.js').RefundSnapshot,eventId:string) {
  if(provider.id!=='fake' || snap.livemode || parent.reference.kind!=='trail_fare') return true;
  const key=await provider.readFareRefundRequest?.(snap);
  if(!key?.startsWith('trail-fare-credit:')) return true;
  const said={instruction_id:parent.reference.id,processor_id:provider.id,
    handle:intentHandle(parent),p:{command_key:key,operation:snap.refundRef,event:eventId,state:snap.state,
      currency:snap.amount.currency,amount_minor:snap.amount.amountMinor}};
  const known=await rpc('trail_reconcile_fare_credit',said)===true;
  // An operator may have closed its case, because there was no answer (4395). Then its end is not on record yet: that it
  // went through was not accepted, and that it failed was accepted without a word about it. Without 4395 nobody can close one.
  if(snap.state==='succeeded' ? known : !known || snap.state==='pending') return known;
  return await rpc('trail_fare_late_credit',said).catch(why=>{if(why?.missing) return false; throw why;})===true || known;
}

// The verified webhook establishes the handle. Only an authoritative fresh processor read
// can attach a late reply to a claimed instruction. This path has no dispatch capability.
export async function recoverTrailFareIntent(provider:PaymentProvider,event:PaymentIntentSnapshot,ledger:import('./bookingPayments/ledgerPostings.js').PaymentLedgerPort) {
  if(event.reference.kind!=='trail_fare' || !id.safeParse(event.reference.id).success) return false;
  const result=await provider.getPaymentIntent(intentHandle(event));
  if(result.status!=='ok' || result.provider!==provider.id) return false;
  const s=result.value;
  if(s.capture!=='manual' || !isDeepStrictEqual(s.reference,event.reference) || !isDeepStrictEqual(intentHandle(s),intentHandle(event))) return false;
  const observed=await recordObservation(provider,s);
  if(!observed) return false;
  if (observed.captured === 0 && observed.refunded === 0) {
    // A hold or a reference that arrives after its permission ended. Failing here must not refuse the report: the sweep has it too.
    if(observed.state!=='canceled' && provider.id==='fake' && fakePaymentProviderPermitted()) try {
      for(const due of z.array(dueRelease).parse(await rpc('trail_fare_due_releases',{most:1,only_instruction:s.reference.id}))) await releaseOne(due,{carriers:new Map(),payments:provider});
    } catch { /* It stays on the list. */ }
    return 'linked';
  }
  const moves = await provider.readFareMovements?.(intentHandle(s));
  if (!moves || !moves.length || new Set(moves.map(m=>m.operation)).size !== moves.length) return 'posting_pending';
  let captured=0n, refunded=0n;
  for (const move of moves) {
    if (!amount.safeParse(move.amount.amountMinor).success || move.amount.currency !== s.amount.currency ||
        !['capture','refund'].includes(move.kind) || !/^[A-Za-z0-9_:-]{1,200}$/.test(move.operation) ||
        !Number.isFinite(Date.parse(move.occurredAt))) return 'posting_pending';
    if (move.kind === 'capture') captured+=BigInt(move.amount.amountMinor);
    else refunded+=BigInt(move.amount.amountMinor);
  }
  if (captured!==BigInt(observed.captured) || refunded!==BigInt(observed.refunded)) return 'posting_pending';
  const binding=await rpc('trail_fare_posting_binding',{instruction_id:s.reference.id,processor_id:provider.id,handle:intentHandle(s)});
  if (!binding?.payer || !binding.trip) return 'posting_pending';
  for (const m of [...moves].sort((a,b)=>Number(a.kind==='refund')-Number(b.kind==='refund'))) {
    const debit=m.kind==='capture'?m.amount.amountMinor:-m.amount.amountMinor;
    const reason=m.kind==='capture'?'principal':'refund';
    const journalKey=rankingDigest([provider.id,s.recipientRef,m.operation]);
    const posted=await ledger.post({key:journalKey,kind:m.kind,
      fare:{payer:binding.payer,trip:binding.trip},subjectId:s.reference.id,bookingId:s.reference.id,processor:provider.id,
      currency:m.amount.currency,occurredAt:m.occurredAt,externalRef:m.operation,entries:[
        {account:'processor_clearing',partyId:null,amountMinor:debit,reason},
        {account:'user_receivable',partyId:null,amountMinor:-debit,reason},
      ]});
    if (!posted.ok || !await rpc('trail_fare_posted',{instruction_id:s.reference.id,processor_id:provider.id,handle:intentHandle(s),
      p:{operation:m.operation,kind:m.kind,minor:m.amount.amountMinor,currency:m.amount.currency,journal_key:journalKey}})) return 'posting_pending';
  }
  return 'linked';
}

/** Owner, 27 Dec 2026: a traveler whose payment is lost in a bank dispute may still go on the trip. What was lost stays owed.
 * Nor does an open dispute stop a fare (22 Dec 2026, D32-2). A list that was not read proves nothing, and stops it. */
export function disputesRead(disputes:{state:string}[]|undefined) {
  return disputes!==undefined;
}

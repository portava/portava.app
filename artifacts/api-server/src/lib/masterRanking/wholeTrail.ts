import { rankingDigest } from './rank.js';
import { readTrailFundingSnapshot, type TrailFareOwners, reservePartyFunding, trailDeparture } from '../../services/payments/trailFareAuthority.js';
import { expandRecurrences, RecurrenceHorizonError } from '../../domain/trips/invariants/TripRecurrence.js';
import { rowToRule } from '../../domain/trips/services/TripRoutineContext.js';
import { isDeepStrictEqual } from 'node:util';
import { decideFare, fareDecision, fareHistoryCursor, fareHistoryPage, personalFareExposure, readFareReview, releaseWithdrawnHolds, startedFarePayment, type WithdrawalRefusal } from '../../services/payments/trailFareAuthority.js';
import { projectPersonalTrailReview } from '../../domain/trips/projections/TripCompassTrailReview.js'; import { newFarePaymentRefusal } from '../../services/payments/newFarePaymentsStop.js';
import { isCompassEnabled } from '../../compass/flags.js';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../asyncHandler.js';
import { sessionIdFromAccessToken } from '../deviceSessionGate.js';
import { requireUser, sendError } from '../http.js';
import { getServiceClient } from '../supabase.js';
import { participantFields } from './groupReview.js'; import { withShownNames } from './trailPersonNames.js';
import { authorizedFareProducer } from './publish.js';
import { evaluateReviewedTrip, shadowReplanReviewedTrip } from './tripsHandoff.js';
import type { MasterRankingShadow } from './shadow.js';

const id = z.string().uuid().toLowerCase();
const n = z.number().int().nonnegative().safe();
const epoch = n.max(253402300799);
const title = z.string().trim().min(1).max(128);
const currency = z.string().regex(/^[A-Z]{3}$/);
const people = z.array(id).max(16).refine(xs => xs.length === new Set(xs).size);
const next = { id, replaces: id.nullable() };
const layout = z.object({ ...next, trail_version: z.string().datetime({ offset: true }), places: z.array(id).min(2).max(16) }).strict();
const namedParty = people.refine(xs => xs.length > 0).transform(xs => xs.sort());
const open = z.object({ ...next, context: id, layout: id, plan: id, attendees: people, payers: people,
  stop_attendees: z.array(namedParty).min(2).max(16).optional(),
  leg_passengers: z.array(people.transform(xs => xs.sort())).min(3).max(17).optional(),
}).strict().refine(r => (r.stop_attendees === undefined) === (r.leg_passengers === undefined));
const leg = z.object({
  passengers: namedParty.optional(), capacity: n.positive().max(2147483647).optional(),
  from_stop: id, to_stop: id, from_place:id.optional(), to_place:id.optional(), party: n.positive().max(16), currency, fare: n,
  provider: title.refine(s => !['approximate', 'approximated', 'unknown'].includes(s.toLowerCase())), receipt: title,
  mode: z.enum(['walk', 'bike', 'transit', 'rideshare', 'drive']), seconds: n, walking: n,
  observed: epoch, until: epoch, depart_from: epoch, depart_until: epoch, access: z.record(title, z.enum(['yes', 'no', 'unknown']))
}).strict().refine(l => l.depart_from < l.depart_until && l.observed < l.until);
// Up to 17 adjacent group legs, plus one individually quoted connection per traveler and transition.
const maxQuotedLegs = 17 + 16 * 17;
const quote = z.object({ ...next, request: id, legs: z.array(leg).min(1).max(maxQuotedLegs) }).strict()
  .refine(q => q.legs.length >= 3 || q.legs.every(l => l.passengers !== undefined))
  .refine(q => new Set(q.legs.map(l => l.receipt)).size === q.legs.length);
const allocate = z.object({ ...next, quote: id, allocations: z.array(z.record(id, n.positive())).min(3).max(16 + maxQuotedLegs) }).strict();
const privateWalkKey = z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}:(outbound|inbound)$/i);
const reserveDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(day => {
  const t=Date.parse(day+'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0,10)===day;
});
const reserveSchedule=z.array(z.object({day:reserveDay,minor:n.positive()}).strict()).max(366)
  .refine(rows=>new Set(rows.map(r=>r.day)).size===rows.length);
const currencyLimits=z.record(currency,z.object({budget_minor:n,reserve_minor:n}).strict()
  .refine(v=>v.reserve_minor<=v.budget_minor)).refine(v=>Object.keys(v).length<=16);
const facts = participantFields.extend({ currency_limits:currencyLimits.optional(), reserve_schedule:reserveSchedule.optional(), private_origin_walk:privateWalkKey.nullable().optional(), private_walks: z.array(privateWalkKey).max(32).refine(keys=>new Set(keys).size===keys.length).optional(), use_group_route: z.boolean(), stop_coverage: z.array(z.record(title, n)).min(2).max(16) }).strict()
  .refine(f => (f.reserve_schedule??[]).reduce((sum,r)=>sum+BigInt(r.minor),0n)<=BigInt(f.reserve_minor))
  .refine(f => !f.private_origin_walk || f.private_walks?.includes(f.private_origin_walk))
  .refine(f => f.ready_at < f.deadline && f.reserve_minor <= f.budget_minor && Object.keys(f.goals).length <= 32 &&
    Object.values(f.goals).some(g => g.weight > 0));
const expected = { version: id, expected: n.max(2147483647) };
const response = z.discriminatedUnion('action', [
  z.object({ action: z.literal('share'), ...expected, facts }).strict(),
  z.object({ action: z.literal('approve'), ...expected, quote: id, generation: n.max(2147483647), amount: n, currency }).strict(),
  z.object({ action: z.literal('approve_payment'), ...expected, quote: id, generation: n.max(2147483647), amount: n, currency }).strict(),
  z.object({ action: z.enum(['approve_attendance','withdraw_attendance','decline_attendance','withdraw_payment','decline_payment']),
    ...expected, quote: id, generation: n.max(2147483647) }).strict(),
  z.object({ action: z.literal('withdraw'), ...expected }).strict(),
]);
const selection = z.object({ version: id, quote: id, generation: n.max(2147483647) }).strict();
const deviceOf = (req: Request) => sessionIdFromAccessToken(req.headers.authorization?.slice(7).trim());

async function read(fn: string, args: Record<string, unknown>) {
  const db = getServiceClient();
  if (!db) throw new Error('Trips storage unavailable');
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error('Trips storage unavailable');
  return withShownNames(db, data, args.actor);
}
const notWithdrawn: Record<WithdrawalRefusal, string> = {
  // 4385: the claimed capture may still land, so this withdrawal cannot be confirmed yet.
  capture_started: 'This payment is already being taken. Refresh it to see the outcome.',
  // 4395: somebody else's share of the fare is being taken or was taken. The request is on record and an operator settles it.
  withdrawal_paused: 'Somebody else\'s payment for this fare was already started or taken. Your withdrawal is on hold until our support team has settled it. Your share is not charged meanwhile.',
  already_charged: 'This payment was already charged, so it can\'t be withdrawn. Only a refund can return the money.',
};
const withdrawalRefused = (res: Response, reason: WithdrawalRefusal) => sendError(res, 'conflict', notWithdrawn[reason], { reason });
async function reply(res: Response, pending: ReturnType<typeof read>) {
  res.set('Cache-Control', 'private, no-store');
  const result = await pending;
  if (!result || result.error === 'forbidden') return sendError(res, 'forbidden', 'This itinerary is unavailable');
  if (result.error === 'capture_started' || result.error === 'withdrawal_paused') return withdrawalRefused(res, result.error);
  // 4395: these fares had a payment that was withdrawn or cancelled. It cannot be started again, so approving it would lead nowhere.
  if (result.error === 'payment_ended') return sendError(res, 'conflict', 'Your payment for these fares has ended and cannot be started again. It takes new fares to pay for this review.', { reason: 'payment_ended' });
  // The same through somebody else's payment, whose fares this payer shares.
  if (result.error === 'share_ended') return sendError(res, 'conflict', 'Somebody else\'s payment for your fares has ended, so they cannot be booked any more. It takes new fares to pay for this review.', { reason: 'share_ended' });
  if (result.error) return sendError(res, 'conflict', 'The reviewed itinerary changed');
  res.json(result);
}

export const publishTrailLayout = asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const input = layout.safeParse(req.body);
  if (!id.safeParse(req.params.id).success || !input.success) return sendError(res, 'invalid_payload');
  await reply(res, read('publish_trail_layout', { actor: auth.user.id, item: req.params.id, p: input.data }));
});
export const readLayout = asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  if (!id.safeParse(req.params.id).success) return sendError(res, 'invalid_payload');
  await reply(res, read('read_trail_layout', { actor: auth.user.id, item: req.params.id }));
});
export const searchLayoutStops = asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const query = z.string().trim().min(2).max(100).safeParse(req.query.q);
  if (!id.safeParse(req.params.id).success || !query.success) return sendError(res, 'invalid_payload');
  await reply(res, read('search_trail_layout_stops', { actor: auth.user.id, item: req.params.id, term: query.data }));
});
export const pendingTrailFares = asyncHandler(async (req, res) => {
  if (!authorizedFareProducer(req, res)) return;
  const cursor = id.optional().safeParse(req.query.after);
  if (!cursor.success) return sendError(res, 'invalid_payload');
  const requests = await read('pending_trail_fares', { after_id: cursor.data ?? null });
  res.set('Cache-Control', 'private, no-store').json({ requests, next: requests.length === 50 ? requests[49].request : null });
});
export const publishTrailFares = asyncHandler(async (req, res) => {
  if (!authorizedFareProducer(req, res)) return;
  const input = quote.safeParse(req.body);
  if (!id.safeParse(req.params.planId).success || !input.success) return sendError(res, 'invalid_payload');
  await reply(res, read('publish_trail_fares', { plan_id: req.params.planId, p: input.data }));
});

export const wholeTrailReviews = Router({ mergeParams: true });
function reviewRoute(op: 'open' | 'read' | 'list' | 'choices' | 'allocate' | 'respond', schema?: z.ZodType) {
  return asyncHandler(async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const auth = await requireUser(req, res, "current");
    if (!auth) return;
    const target = id.safeParse(req.params.tripId), request = id.optional().safeParse(req.params.request);
    const input = schema?.safeParse(req.body);
    if (!target.success || !request.success || (input && !input.success)) return sendError(res, 'invalid_payload');
    const actor = auth.user.id, device = deviceOf(req);
    if (!device && (op === 'open' || op === 'allocate' || op === 'choices')) return sendError(res, 'unauthenticated');
    if (op === 'choices') return reply(res, read('trail_review_choices', { actor, device, target: target.data }));
    if (op === 'list') return reply(res, read('list_trail_reviews', { actor, target: target.data }));
    if (op === 'open') return reply(res, read('open_trail_itinerary', { actor, device, target: target.data, p: input?.data }).then(async opened => {
      // Replacing a review ends nothing at the processor. Whoever replaces it hears about their own payment.
      if (!req.body.replaces || !opened || opened.error) return opened;
      const previous_payment = await startedFarePayment({ actor, target: target.data, request_id: req.body.replaces });
      return previous_payment === 'none' ? opened : { ...opened, previous_payment };
    }));
    if (op === 'read' && request.data && req.query.accounting === 'selection') {
      res.set('Cache-Control','private, no-store');
      const args={actor,device,target:target.data,request_id:request.data};
      const detail=await read('trail_review_detail',args);
      if (!detail || detail.error==='forbidden') return sendError(res,'forbidden');
      if (detail.error || !detail.version || !detail.quote) return sendError(res,'conflict');
      const exposure=await personalFareExposure(args,detail,req.app.locals.trailFareOwners);
      if (!isDeepStrictEqual(detail,await read('trail_review_detail',args))) return sendError(res,'conflict');
      return res.json({...detail,selection_budget:exposure.fare_budget,additional_fare_budgets:exposure.additional_fare_budgets});
    }
    if (op === 'read') return reply(res, read('trail_review_detail',{actor,device,target:target.data,request_id:request.data}));
    if (op==='respond' && req.body.action==='share' && req.body.facts?.currency_limits) {
      const current=await read('trail_review_detail',{actor,device,target:target.data,request_id:request.data});
      if (!current || current.error==='forbidden') return sendError(res,'forbidden');
      if (current.error || current.version!==req.body.version) return sendError(res,'conflict');
      if (Object.hasOwn(req.body.facts.currency_limits,current.currency)) return sendError(res,'invalid_payload','Use the reviewed session budget for its currency.');
    }
    const result = read('trail_review_action', {
      actor, device, target: target.data, request_id: request.data,
      op: op === 'respond' ? req.body.action : op, p: input?.data ?? {}
    });
    const action = op === 'respond' ? String(req.body.action) : '', scope = { actor, target: target.data, request_id: request.data! };
    // Leaving goes ahead while a payment is being taken. It ends nothing at the processor, and the answer says so.
    if (['withdraw_attendance','decline_attendance'].includes(action)) return reply(res, result.then(async answer => {
      if (!answer || answer.error) return answer;
      const payment = await startedFarePayment(scope);
      return payment === 'none' ? answer : { ...answer, payment };
    }));
    if (!['withdraw','withdraw_payment','decline_payment'].includes(action)) return reply(res, result);
    // 4395 ended the permission of what this payer already sent to the processor. The holds go separately.
    return reply(res, result.then(async answer => !answer || answer.error ? answer
      : { ...answer, ...await releaseWithdrawnHolds(scope, req.app.locals.trailFareOwners) }));
  });
}
wholeTrailReviews.get('/', reviewRoute('list'));
wholeTrailReviews.post('/', reviewRoute('open', open));
wholeTrailReviews.get('/choices', reviewRoute('choices'));
wholeTrailReviews.get('/fare-instructions',asyncHandler(async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const auth=await requireUser(req,res,"current");
  if(!auth) return;
  const trip=id.safeParse(req.params.tripId);
  if(!trip.success) return sendError(res,'invalid_payload');
  const cursor=Object.keys(req.query).length ? fareHistoryCursor.safeParse(req.query) : null;
  if(cursor && !cursor.success) return sendError(res,'invalid_payload');
  res.json(await fareHistoryPage(auth.user.id,trip.data,cursor?.data??null,req.app.locals.trailFareOwners));
}));
wholeTrailReviews.route('/:request/fare-payments').get(fareRoute(false)).post(fareRoute(true));
function fareRoute(write:boolean) {
  return asyncHandler(async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const auth=await requireUser(req,res,"current");
    if(!auth) return;
    const ids=z.object({tripId:id,request:id}).safeParse(req.params);
    if(!ids.success) return sendError(res,'invalid_payload');
    const scope={actor:auth.user.id,target:ids.data.tripId,request_id:ids.data.request};
    const owners=req.app.locals.trailFareOwners;
    if(write){
      const command=fareDecision.safeParse(req.body);
      if(!command.success) return sendError(res,'invalid_payload');
      const stopped=await newFarePaymentRefusal(getServiceClient(),command.data.action); if(stopped) return sendError(res,'degraded_unavailable',stopped.message,{reason:stopped.reason});
      const decision=await decideFare(scope,command.data,owners);
      if(!decision) return sendError(res,'conflict','Refresh the fare review.');
      if('error' in decision && decision.error) return withdrawalRefused(res,decision.error);
      return res.json(decision);
    }
    const view=await readFareReview(scope,owners);
    if(!view) return sendError(res,'forbidden','This fare review is unavailable.');
    res.json(view);
  });
}
wholeTrailReviews.post('/:request/funding',asyncHandler(async(req,res)=>{
  const auth=await requireUser(req,res,"current");if(!auth)return;
  const ids=z.object({tripId:id,request:id}).safeParse(req.params);
  const input=z.object({version:id,quote:id,generation:n,currency}).strict().safeParse(req.body);
  if(!input.success || !ids.success)return sendError(res,'invalid_payload');
  const result=await reservePartyFunding({actor:auth.user.id,target:ids.data.tripId,request_id:ids.data.request},input.data,req.app.locals.trailFareOwners);
  if(!result)return sendError(res,'conflict','The current party funding could not be reserved.');
  res.set('Cache-Control','private, no-store').json(result);
}));
wholeTrailReviews.get('/:request/service-recovery',asyncHandler(async(req,res)=>{
  const user=await requireUser(req,res,"current");if(!user)return;
  const ids=z.object({tripId:id,request:id}).safeParse(req.params);
  if(!ids.success)return sendError(res,'invalid_payload');
  res.set('Cache-Control','private, no-store');
  return reply(res, read('trail_mixed_status',{actor:user.user.id,target:ids.data.tripId,request_id:ids.data.request}));
}));
wholeTrailReviews.post('/:request/service-recovery',asyncHandler(async(req,res)=>{
  const user=await requireUser(req,res,"current");if(!user)return;
  const ids=z.object({tripId:id,request:id}).safeParse(req.params);
  const digest=z.string().regex(/^[0-9a-f]{64}$/);
  const cmd=z.object({id,version:id,generation:n,stop:id,rab:id,roam:id,rabReview:digest,roamReview:digest,previous:id.nullable()}).strict().safeParse(req.body);
  if(!ids.success || !cmd.success)return sendError(res,'invalid_payload');
  res.set('Cache-Control','private, no-store');
  return reply(res, read('trail_mixed_register',{actor:user.user.id,target:ids.data.tripId,request_id:ids.data.request,p:cmd.data}));
}));
const routineChoice=z.object({rule:id,revision:z.string().regex(/^[0-9a-f]{64}$/),version:id,attending:z.boolean()}).strict();
function personalRoutineRoute(write:boolean) {
  return asyncHandler(async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const auth=await requireUser(req,res,"current");
    if(!auth) return;
    const ids=z.object({tripId:id,request:id}).safeParse(req.params);
    if(!ids.success) return sendError(res,'invalid_payload');
    const args={actor:auth.user.id,target:ids.data.tripId,request_id:ids.data.request};
    const view=await read('trail_member_routines',{...args,p:{}});
    if(!view || view.error) return sendError(res,'forbidden');
    const rules=view.rules as Array<{source:Record<string,any>;revision:string;attending:boolean|null}>;
    if(!write) return res.json({version:view.version,rules:rules.map(({source,revision,attending})=>({
      rule:source.id,label:source.label??source.type,local_time:source.local_time,timezone:source.timezone,revision,attending}))});
    const input=routineChoice.safeParse(req.body);
    if(!input.success) return sendError(res,'invalid_payload');
    const selected=rules.find(r=>r.source.id===input.data.rule && r.revision===input.data.revision);
    if(!selected || input.data.version!==view.version) return sendError(res,'conflict');
    const intervals=[];
    if(input.data.attending) {
      let result;
      try { result=expandRecurrences([rowToRule(selected.source)],new Date(view.lo*1000),new Date(view.hi*1000),'protected'); }
      catch(error) { if(error instanceof RecurrenceHorizonError) return sendError(res,'conflict'); throw error; }
      if(result.truncated || result.rejected.length) return sendError(res,'conflict');
      for(const o of result.occurrences) {
        if(!o.placeId || !o.endsAt) return sendError(res,'conflict');
        const start=Math.floor(o.requiredArrivalAt.getTime()/1000)-o.prepMinutes*60,end=Math.ceil(o.endsAt.getTime()/1000);
        if(end<=start) return sendError(res,'conflict');
        intervals.push({id:o.id,place:o.placeId,start,end});
      }
    }
    const saved=await read('trail_member_routines',{...args,p:{...input.data,lo:view.lo,hi:view.hi,intervals}});
    if(!saved || saved.error) return sendError(res,'conflict');
    res.json({saved:true});
  });
}
wholeTrailReviews.get('/:request/routines',personalRoutineRoute(false));
wholeTrailReviews.post('/:request/routines',personalRoutineRoute(true));
wholeTrailReviews.get('/:request', reviewRoute('read'));
wholeTrailReviews.post('/:request/allocations', reviewRoute('allocate', allocate));
wholeTrailReviews.post('/:request/responses', reviewRoute('respond', response));

export const readCompassTrailReview = asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const auth = await requireUser(req,res,"current");
  if (!auth) return;
  const ids = z.object({ tripId:id, request:id }).safeParse(req.params);
  const expected = z.object({version:id,quote:id,generation:z.coerce.number().int().nonnegative(),
    revision:z.coerce.number().int().nonnegative()}).strict().safeParse(req.query);
  if (!ids.success || !expected.success) return sendError(res,'invalid_payload');
  const db = getServiceClient();
  if (!db) return sendError(res,'degraded_unavailable');
  if (!(await isCompassEnabled(db))) return sendError(res,'feature_disabled');
  const args={actor:auth.user.id,device:deviceOf(req),target:ids.data.tripId,request_id:ids.data.request};
  const data=await read('trail_review_detail',args);
  if (!data || data.error==='forbidden') return sendError(res,'forbidden');
  if (data.error || data.version!==expected.data.version || data.quote!==expected.data.quote ||
    data.generation!==expected.data.generation || data.revision!==expected.data.revision) return sendError(res,'conflict');
  const exposure=await personalFareExposure({actor:auth.user.id,target:ids.data.tripId,request_id:ids.data.request},data,req.app.locals.trailFareOwners);
  const personal=projectPersonalTrailReview(data,auth.user.id);
  const departure=await trailDeparture({actor:auth.user.id,target:ids.data.tripId,request_id:ids.data.request},data.version,
    !personal.private_connection_unavailable && data.attendees.includes(auth.user.id),req.app.locals.trailFareOwners);
  // A live owner read can span a change of grant, source or membership.
  const current=await read('trail_review_detail',args);
  if(!isDeepStrictEqual(current,data)) return sendError(res,'conflict');
  res.json({...personal,...exposure,...departure});
});

const optionalReview = z.object({
  scope:z.object({trip:id,request:id,version:id,generation:n,quote:id,surface:z.enum(['pulse','trip_planning'])}),
  complete:z.literal(true),
  reviews:z.array(z.object({
    id,owner_request:id,generation:n,observed_s:epoch,expires_s:epoch,
    prior:z.object({
      quote:id,request:id,version:id,line:n,receipt:z.string().min(1).max(256),booking:z.string().min(1).max(256),
      stop:id,service:z.object({kind:z.enum(['flight','stay','activity','transport','other']),
        issuer:title,occurrence:title}).strict(),
    }).strict().nullable(),
    visit:z.object({
      id:title,source_key:title,source_revision:n.positive(),source_receipt:title,quote:id,
      starts:z.array(epoch).length(1),valid_until:epoch,
      costs:z.record(id,z.record(currency,n)),
    }).passthrough(),
  })).max(8),
});
type OptionInput={actor:string;device:string;item:string;version:string;now:number};

// undefined means the current review has no eligible extras. A missing or
// truncated read cannot stand in for an empty comparison.
export async function readTrailFundedOptions(input:OptionInput,owners?:TrailFareOwners,
  clock:()=>number=()=>Math.floor(Date.now()/1000)) {
  const {actor,device,item,version,now}=input;
  const result=optionalReview.safeParse(await read('reviewed_trail_option_bookings',{actor,device,item,version_id:version,t:now}));
  if (!result.success || result.data.scope.version!==version || clock()!==now) return null;
  const {scope,reviews}=result.data;
  if (!reviews.length) return undefined;
  const visits=reviews.map(r=>r.visit);
  if ([reviews.map(r=>r.id),reviews.map(r=>r.owner_request),visits.map(v=>v.id),visits.map(v=>v.source_key)]
        .some(keys=>new Set(keys).size!==reviews.length) ||
      reviews.some(r=>r.observed_s>now || now>=r.expires_s || now>=r.visit.valid_until)) return null;
  // Only an independently bound service can offset exposure. A group route
  // command is never a payment locator, even when the UUIDs happen to match.
  const linked=reviews.flatMap(({visit,prior})=>prior?[{...visit,quote:prior.quote,
    booking_service:prior.service,stop:prior.stop,prior}]:[]);
  const funding=await readTrailFundingSnapshot({...scope,actor},linked,owners,clock);
  if (!funding?.complete || funding.observed!==now || clock()!==now) return null;
  // An ambiguous or partial match cannot support a definitive affordability verdict.
  if (funding.withheld.some(line=>['duplicate','partial','expired','unverified'].includes(line.reason))) return null;
  // Keep the route quote in planner inputs. Only translate a line back after
  // Payments independently verified this exact invoice under its original quote.
  const credits=[];
  for (const line of funding.credits) {
    const match=reviews.find(r=>r.visit.id===line.id);
    if(!match?.prior || match.prior.quote!==line.quote || match.prior.line!==line.line ||
      match.prior.receipt!==line.receipt) return null;
    credits.push({...line,quote:match.visit.quote});
  }
  // Recheck the review identities as well as the terms. Replacing a withdrawn
  // review with identical amounts must still invalidate an in-flight comparison.
  return {scope,complete:true,observed:funding.observed,
    until:Math.min(funding.until,...reviews.map(r=>Math.min(r.expires_s,r.visit.valid_until))),
    visits,exposure:funding.exposure,credits,review_digest:rankingDigest(reviews)};
}

export const selectWholeTrail = asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  res.set('Cache-Control', 'private, no-store');
  const item = id.safeParse(req.params.id), device = deviceOf(req);
  if (!item.success) return sendError(res, 'invalid_payload');
  if (!device) return sendError(res, 'unauthenticated');
  const host = req.app.locals.masterRankingShadow as MasterRankingShadow | undefined;
  const list = req.method === 'GET';
  if (host?.catalog !== 'discovery') {
    if (list) return res.json({ reviews: [] });
    return sendError(res, 'conflict', 'This review is unavailable');
  }
  const input = list ? null : selection.safeParse(req.body);
  if (input && !input.success) return sendError(res, 'invalid_payload');
  const clock = host.nowSeconds();
  const args = { actor: auth.user.id, device, item: item.data, version_id: input?.data.version ?? null, t: clock, supports_named_parties: true, supports_detours: true };
  const rows = await read('ready_whole_trail', args);
  if (list) return res.json({
    reviews: rows.map((j: ReadyTrail) => ({
      version: j.version, generation: j.generation, quote: j.quote,
      party: j.binding.party, currency: j.binding.currency,
      my_amount: j.allocations.reduce((sum, allocation) => sum + (allocation[auth.user.id] ?? 0), 0) +
        (j.people.find(person=>person.id===auth.user.id)?.calendar.private_walks??[]).reduce((sum,route)=>sum+(route.fare??0),0),
      surface: j.binding.surface, deadline: j.binding.deadline, stops: j.binding.stops.map(s => ({ place: s.place, name: s.name, start: s.start }))
    }))
  });
  const job = rows[0];
  if (!job || job.quote !== input?.data.quote || job.generation !== input?.data.generation)
    return sendError(res, 'conflict', 'Refresh the whole Trail review');
  const outcome = await evaluateReviewedTrip({ whole_trail: job, now: clock });
  if ('error' in outcome) return sendError(res, 'degraded_unavailable', 'Trips review unavailable');
  if (outcome.status === 'INVALID') return sendError(res, 'conflict', 'Trips could not verify the reviewed inputs');
  const finished = host.nowSeconds();
  const current = await read('ready_whole_trail', { ...args, t: finished });
  if (current.length !== 1 || JSON.stringify(job) !== JSON.stringify(current[0]) || host.nowSeconds() !== clock || finished >= job.binding.deadline)
    return sendError(res, 'conflict', 'Refresh the whole Trail review');
  req.log?.info({ mode: 'SHADOW', served: false, outcome: outcome.status }, 'Whole Trail proposal review');
  res.json({ scope: 'whole_trail', proposal_only: true, version: job.version, quote: job.quote, generation: job.generation, reviewed: true });
  try {
    // Optional offers are server-owned. A client selection never supplies budgets or receipts.
    const readOptions=req.app.locals.readTrailFundedOptions ??
      ((input:OptionInput)=>readTrailFundedOptions(input,req.app.locals.trailFareOwners,()=>host.nowSeconds()));
    let optional=false;
    const comparison=await shadowReplanReviewedTrip(job,clock,{
      read:async()=>{
        const result=await readOptions({actor:args.actor,device,item:item.data,version:job.version,now:clock});
        optional=result!==undefined;
        return result;
      },
      refresh:async()=>{
        const rows=await read('ready_whole_trail',{...args,t:host.nowSeconds()});
        return rows.length===1 ? rows[0] : null;
      },
      clock:()=>host.nowSeconds(),
    });
    if ('error' in comparison) {
      req.log?.info({mode:'SHADOW',served:false},'Whole Trail schedule comparison unavailable');
    } else {
      const {status,complete,certificate,nodes}=comparison;
      req.log?.info({mode:'SHADOW',served:false,status,complete,certificate,nodes},
        optional ? 'Whole Trail optional comparison' : 'Whole Trail schedule comparison');
    }
  } catch {
    req.log?.info({mode:'SHADOW',served:false},'Whole Trail schedule comparison unavailable');
  }
});
interface ReadyTrail {
  people:{id:string;calendar:{private_walks?:{fare?:number}[]}}[];
  version: string;
  generation: number;
  quote: string;
  allocations: Record<string, number>[];
  binding: {
    surface: string;
    deadline: number;
    currency: string;
    party: number;
    stops: { place: string; name: string; start: number }[];
  };
}

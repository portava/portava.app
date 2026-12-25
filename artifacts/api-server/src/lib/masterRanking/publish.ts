import { randomUUID } from 'node:crypto'; import { requestLocale, tr } from '../../i18n/index.js';
import { reviewedVenueHours } from '../../domain/trips/services/ReviewedVenueHours.js';
import { trailMovement } from './trailMovement.js';
import { z } from 'zod';
import type { Request, Response } from 'express';
import { requireUser, safeSecretEquals, sendError } from '../http.js';
import { requireAdmin } from '../requireAdmin.js';
import { asyncHandler } from '../asyncHandler.js';
import { getServiceClient } from '../supabase.js';
import { sessionIdFromAccessToken } from '../deviceSessionGate.js';
import { rankingCategories, type RankingSurface } from './contract.js';

const uuid = z.string().uuid();
const number = z.number().int().nonnegative().safe();
const text = z.string().trim().min(1).max(128).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/u);
const category = text.refine(value => rankingCategories.has(value));
const currency = z.string().regex(/^[A-Z]{3}$/);
const party = number.min(1).max(32);
const basisPoints = number.max(10000);
const identifiers = z.array(text).max(2048).refine(ids => new Set(ids).size === ids.length);
const timestamp = z.string().datetime({ offset: true });
const header = { command: uuid, until_s: number };
const session = z.object({
  ...header, replaces: uuid.nullable(), session: uuid, city: text, origin: uuid, starts_s: number, ends_s: number,
  budget_minor: number, currency, party, menu_size: number.min(1).max(8),
  interests: z.record(category,basisPoints), requirements: identifiers, share_access:z.literal(true).optional(),
  hidden_ids: z.array(uuid).max(2048).refine(ids => new Set(ids).size === ids.length),
}).strict();
const sourceTerms = z.object({
  ...header, reviewed_creator:uuid.optional(), observed_s: number, receipt: text, event_revision: timestamp, revision: number.positive(),
  place: uuid, safety: z.enum(['PASS','FAIL','UNKNOWN']), categories: z.array(category).min(1).max(6).refine(ids => new Set(ids).size===ids.length),
  requirements: identifiers, quality_bp: basisPoints,
  quote: z.object({ minor: number,currency,party }).strict().nullable(),
}).strict();
// Select exactly one evidence owner per reviewed revision. A local calculation
// never accepts counts, a score or a community assignment from the caller.
const source = z.union([
  sourceTerms.extend({trend_bp:basisPoints,exposures:number,successes:number}).refine(r=>r.successes<=r.exposures),
  sourceTerms.extend({evidence_source:z.literal('qualified_actions')}),
]);
const direction = z.object({seconds:number.max(2147483647), provider:text.refine(s=>s.toLowerCase()!=='approximated'), mode:z.enum(['walk','rideshare','transit','bike','drive'])}).strict();
const fare = z.object({
  ...header, observed_s:number, receipt:text, plan_revision:timestamp, origin_stop:uuid, visit_stop:uuid,
  origin_revision:timestamp, visit_revision:timestamp, place:uuid, context:uuid, party,currency,
  outward:direction,homeward:direction,cost_minor:number,
}).strict();
const historyDisclosure = {
  version: 'event-menu-attendance-v1',
  text: 'Use categories from my confirmed attendance at past public events to personalize event suggestions on this surface until the selected expiry. I can withdraw this permission at any time.',
} as const;
const consent = z.discriminatedUnion('action', [
  z.object({...header,action:z.literal('grant'),disclosure:z.literal(historyDisclosure.version),replaces:text.nullable()}).strict(),
  z.object({command:uuid,action:z.literal('withdraw')}).strict(),
]);
const surfaceName = z.enum(['pulse','trip_planning']);

async function publish(res: Response, kind: string, actor: string|null, device: string|null, command: string, data: object) {
  const db = getServiceClient();
  if (!db) return sendError(res,'server_not_configured','Owner storage is unavailable');
  const reply = await db.rpc('publish_event_menu',{p_kind:kind,p_actor:actor,p_device:device,p_command:command,p:data});
  return publicationResult(res, command, reply);
}

function publicationResult(res: Response, command: string, reply: {data: unknown; error: unknown}) {
  if (reply.error || !reply.data) return sendError(res,'degraded_unavailable','Could not confirm publication');
  switch (reply.data) {
    case 'published': case 'replayed': return res.json({command,status:reply.data});
    case 'forbidden': return sendError(res,'forbidden','The owner scope does not authorize this publication');
    case 'expired': case 'conflict': return sendError(res,'conflict','The referenced terms have changed or expired');
    case 'invalid': return sendError(res,'invalid_payload','Invalid owner terms');
    default: return sendError(res,'degraded_unavailable','Unrecognized publication outcome');
  }
}

export const publishSession = (surface: RankingSurface) => asyncHandler(async (req, res) => {
  const auth=await requireUser(req,res,"current");
  if (!auth) return;
  const device=sessionIdFromAccessToken(req.headers.authorization?.slice(7).trim());
  if (!device) { sendError(res,'unauthenticated','A verified device session is required'); return; }
  const trip=surface==='pulse'?null:req.params.tripId;
  const input=session.safeParse(req.body);
  if (!input.success || (surface==='trip_planning' && !uuid.safeParse(trip).success)) {
    sendError(res,'invalid_payload','Invalid event menu session'); return;
  }
  const {command,...terms}=input.data;
  if (terms.share_access) {
    if (surface!=='trip_planning' || !terms.requirements.length || terms.requirements.length>32)
      return sendError(res,'invalid_payload','Share 1–32 requirements on a trip session.');
    const db=getServiceClient();
    if (!db) return sendError(res,'server_not_configured','Owner storage is unavailable');
    const reply=await db.rpc('publish_trip_access_session',{p_kind:'session',p_actor:auth.user.id,p_device:device,p_command:command,p:{...terms,surface,trip}});
    return publicationResult(res,command,reply);
  }
  await publish(res,'session',auth.user.id,device,command,{...terms,surface,trip});
});

export const readSessionEditor = (surface: RankingSurface) => asyncHandler(async (req,res) => {
  const auth = await requireUser(req,res,"current");
  if (!auth) return;
  const device = sessionIdFromAccessToken(req.headers.authorization?.slice(7).trim());
  if (!device) { sendError(res,'unauthenticated','A verified device session is required'); return; }
  const city = text.safeParse(req.query.city);
  const search = z.string().trim().max(128).safeParse(req.query.search ?? '');
  const trip = surface === 'pulse' ? null : req.params.tripId;
  if (!city.success || !search.success || (surface === 'trip_planning' && !uuid.safeParse(trip).success)) {
    sendError(res,'invalid_payload','Invalid event menu scope'); return;
  }
  const db = getServiceClient();
  if (!db) { sendError(res,'server_not_configured','Owner storage is unavailable'); return; }
  const {data,error} = await db.rpc('event_menu_session_editor',{p_viewer:auth.user.id,p_device:device,p_surface:surface,
    p_trip:trip,p_city:city.data,p_search:search.data});
  if (error || !data) { sendError(res,'degraded_unavailable','Could not read event preferences'); return; }
  if (data.error === 'forbidden') { sendError(res,'forbidden','This trip is unavailable'); return; }
  if (data.error) { sendError(res,'conflict','The current session is ambiguous'); return; }
  res.set('Cache-Control','private, no-store').json({...data, nextCommand:randomUUID()});
});

export const publishReviewedSource = asyncHandler(async (req,res) => {
  const reviewer=await requireAdmin(req,res);
  if (!reviewer) return;
  await commitSourceReview(res, reviewer.userId, req.params.eventId, req.body);
});

export async function commitSourceReview(res: Response, reviewer: string, eventId: string, review: unknown) {
  const input = source.safeParse(review);
  if (!input.success || !uuid.safeParse(eventId).success) {
    sendError(res, 'invalid_payload', 'Invalid event review');
    return;
  }
  const {command, ...terms} = input.data;
  if(terms.reviewed_creator) {
    const db=getServiceClient();
    if(!db) return sendError(res,'server_not_configured','Owner storage is unavailable');
    return publicationResult(res,command,await db.rpc('publish_menu_creator_review',{
      p_actor:reviewer,p_kind:'event',p_object:eventId,p_command:command,p:terms}));
  }
  await publish(res, 'source', reviewer, null, command, {...terms, event: eventId});
}

const visitReview = z.object({
  opening_hours:reviewedVenueHours.optional(),
  booking_service:z.object({kind:z.enum(['flight','stay','activity','transport','other']),
    issuer:z.string().trim().min(1).max(128),occurrence:z.string().trim().min(1).max(128), movement:trailMovement.optional()}).strict().optional(),
  reviewed_creator:uuid.optional(),checkpoint:number.positive().optional(),
  channels:z.array(z.enum(['nearby','interest','emerging','curated'])).max(4).refine(v=>new Set(v).size===v.length),
  ...header, receipt:text, revision:number.positive(), object_revision:timestamp, place_revision:timestamp,
  place:uuid, party, currency, cost_minor:number, available_from_s:number, available_until_s:number,
  duration_s:number.positive(), capacity:number.nullable(), observed_s:number,
  availability:z.enum(['PASS','FAIL','UNKNOWN']), safety:z.enum(['PASS','FAIL','UNKNOWN']),
  categories:z.array(category).min(1).max(6).refine(values=>new Set(values).size===values.length),
  requirements:identifiers, quality_bp:basisPoints, exposures:number, successes:number, trend_bp:basisPoints,
}).strict().refine(v=>v.available_from_s<v.available_until_s && v.successes<=v.exposures)
  .refine(v => {
    const move = v.booking_service?.movement;
    return move ? move.end_place !== v.place.toLowerCase() && move.travel_seconds <= v.duration_s && v.channels.length === 0
      : v.channels.length > 0;
  });

export const publishVisitReview = asyncHandler(async (req,res) => {
  const reviewer = await requireAdmin(req,res);
  if (!reviewer) return;
  const input = visitReview.safeParse(req.body);
  const kind = z.enum(['place','trail','roam']).safeParse(req.params.kind);
  if (!input.success || !kind.success || (kind.data==='roam')!==(input.data.checkpoint!==undefined) ||
      (kind.data!=='place' && (input.data.booking_service?.movement!==undefined || input.data.opening_hours!==undefined)) ||
      (kind.data==='roam' && input.data.capacity!==null) || !uuid.safeParse(req.params.id).success) {
    sendError(res,'invalid_payload','Invalid reviewed visit'); return;
  }
  const {command,...terms} = input.data;
  // One occurrence keeps its name when it is moved, and another one has a name of its own. The name is never changed
  // here, because the carrier compares it letter by letter. Before 4395 nothing is paid, so nothing is compared.
  if (terms.booking_service) {
    const same = await reviewer.sc.rpc('trail_fare_occurrence_ambiguous',{visit_kind:kind.data,visit_object:req.params.id,service:terms.booking_service});
    if (same.error && !['SCHEMA_MISSING','PGRST202'].includes(same.error.code)) { sendError(res,'degraded_unavailable','Could not compare the published visit'); return; }
    if (same.data === true) {
      sendError(res,'conflict','This occurrence differs from the published one only in capitals or spaces. Use the published name for the same occurrence, or a clearly different one for another.',{reason:'occurrence_ambiguous'}); return;
    }
  }
  const {data,error} = await reviewer.sc.rpc(terms.reviewed_creator?'publish_menu_creator_review':'publish_discovery_menu_visit',{
    p_actor:reviewer.userId,p_kind:kind.data,p_object:req.params.id,p_command:command,p:terms,
  });
  publicationResult(res,command,{data,error});
});

export const readSourceReview = asyncHandler(async (req, res) => {
  const reviewer = await requireAdmin(req, res);
  if (!reviewer) return;
  if (!uuid.safeParse(req.params.eventId).success) {
    sendError(res, 'invalid_payload', 'Invalid event id');
    return;
  }
  const {data, error} = await reviewer.sc.rpc('event_source_review_editor', {p_event: req.params.eventId});
  if (error) { sendError(res, 'degraded_unavailable', 'Event review is unavailable'); return; }
  if (!data) { sendError(res, 'not_found', 'Event not found'); return; }
  res.set('Cache-Control', 'private, no-store').json(data);
});

export function authorizedFareProducer(req: Request, res: Response) {
  const secret = process.env.EVENT_MENU_FARE_PRODUCER_SECRET;
  if (!secret) {
    sendError(res, 'server_not_configured', 'Fare publication is unconfigured');
    return false;
  }
  if (!safeSecretEquals(req.get('x-route-fare-producer'), secret)) {
    sendError(res, 'forbidden', 'Fare producer required');
    return false;
  }
  return true;
}

export const publishMeasuredFare = asyncHandler(async (req,res) => {
  if (!authorizedFareProducer(req, res)) return;
  const input=fare.safeParse(req.body);
  if (!input.success || !uuid.safeParse(req.params.planId).success) { sendError(res,'invalid_payload','Invalid round-trip quote'); return; }
  const {command,...terms}=input.data;
  await publish(res,'fare',null,null,command,{...terms,plan:req.params.planId});
});

// A routing completion carries the two provider observations, each for the
// entire party. The traveler and the optimizer never supply measured prices.
const pricedLeg = direction.extend({
  from_stop: uuid, to_stop: uuid, receipt: text, is_approximated: z.literal(false),
  walking_meters: number.optional(), depart_from: number.optional(), depart_until: number.optional(),
  access: z.record(text,z.enum(['yes','no','unknown'])).optional(),
  party, currency, fare_minor: number, observed_s: number, until_s: number,
}).strict();
const completedQuote = z.object({
  command: uuid, receipt: text, request: uuid,
  outbound: pricedLeg, inbound: pricedLeg,
}).strict();

const quoteRequest = z.object({origin_stop: uuid, visit_stop: uuid}).strict();

export const requestRouteQuote = asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const device = sessionIdFromAccessToken(req.headers.authorization?.slice(7).trim());
  if (!device) { sendError(res, 'unauthenticated', 'A verified device session is required'); return; }
  const input = quoteRequest.safeParse(req.body);
  if (!input.success || !uuid.safeParse(req.params.planId).success) {
    sendError(res, 'invalid_payload', 'Select an origin and destination stop'); return;
  }
  if (!process.env.EVENT_MENU_FARE_PRODUCER_SECRET) {
    sendError(res, 'server_not_configured', 'Measured route quotes are unconfigured'); return;
  }
  const db = getServiceClient();
  if (!db) { sendError(res, 'server_not_configured', 'Route storage is unavailable'); return; }
  const {data, error} = await db.rpc('request_route_plan_quote', {p_plan:req.params.planId, p_viewer:auth.user.id,
    p_device:device, p_origin:input.data.origin_stop, p_visit:input.data.visit_stop});
  if (error) { sendError(res, 'degraded_unavailable', 'Could not confirm the quote request'); return; }
  if (!data) { sendError(res, 'conflict', 'Set current event preferences with this route origin before requesting a quote'); return; }
  res.set('Cache-Control', 'private, no-store').json(data);
});

export const pendingRouteQuotes = asyncHandler(async (req, res) => {
  if (!authorizedFareProducer(req, res)) return;
  const cursor = uuid.optional().safeParse(req.query.after);
  if (!cursor.success) { sendError(res, 'invalid_payload', 'Invalid quote cursor'); return; }
  const db = getServiceClient();
  if (!db) { sendError(res, 'server_not_configured', 'Route storage is unavailable'); return; }
  const {data, error} = await db.rpc('pending_route_plan_quotes', {p_after:cursor.data ?? null});
  if (error || !Array.isArray(data)) { sendError(res, 'degraded_unavailable', 'Route requests are unavailable'); return; }
  res.set('Cache-Control', 'private, no-store').json({requests:data, after:data.length === 50 ? data[49].request : null});
});

export const completeRouteQuote = asyncHandler(async (req, res) => {
  if (!authorizedFareProducer(req, res)) return;
  const input = completedQuote.safeParse(req.body);
  if (!input.success || !uuid.safeParse(req.params.planId).success) {
    sendError(res, 'invalid_payload', 'Expected two measured and priced route legs');
    return;
  }
  const {command, ...quote} = input.data;
  const db = getServiceClient();
  if (!db) { sendError(res, 'server_not_configured', 'Route storage is unavailable'); return; }
  const reply = await db.rpc('complete_route_plan_quote', {p_plan: req.params.planId, p_command: command, p: quote});
  publicationResult(res, command, reply);
});

export const publishSurfaceConsent = asyncHandler(async (req,res) => {
  const auth=await requireUser(req,res,"current");
  if (!auth) return;
  const surface=surfaceName.safeParse(req.params.surface);
  const input=consent.safeParse(req.body);
  if (!surface.success || !input.success) { sendError(res,'invalid_payload','Invalid consent decision'); return; }
  const {command,action,...decision}=input.data;
  await publish(res,action,auth.user.id,null,command,{...decision,surface:surface.data});
});

export const readSurfaceConsent = asyncHandler(async (req: Request,res: Response) => {
  const auth=await requireUser(req,res,"current");
  if (!auth) return;
  const surface=surfaceName.safeParse(req.params.surface);
  if (!surface.success) { sendError(res,'invalid_payload','Unknown event menu surface'); return; }
  const db=getServiceClient();
  if (!db) { sendError(res,'server_not_configured','Consent storage unavailable'); return; }
  const {data,error}=await db.rpc('event_menu_consent_editor',{p_viewer:auth.user.id,p_surface:surface.data});
  if (error || !data) { sendError(res,'degraded_unavailable','Could not read consent'); return; }
  res.set('Cache-Control','private, no-store').json({ surface:surface.data, grant:data.grant, historyEnabled:data.historyEnabled, disclosure:{ ...historyDisclosure, text: tr(requestLocale(req), "eventNotices.historyConsent") }, nextCommand:randomUUID() });
});

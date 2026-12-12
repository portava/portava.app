import { randomUUID } from 'node:crypto';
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
  interests: z.record(category,basisPoints), requirements: identifiers,
  hidden_ids: z.array(uuid).max(2048).refine(ids => new Set(ids).size === ids.length),
}).strict();
const source = z.object({
  ...header, observed_s: number, receipt: text, event_revision: timestamp, revision: number.positive(),
  place: uuid, safety: z.enum(['PASS','FAIL','UNKNOWN']), categories: z.array(category).min(1).max(6).refine(ids => new Set(ids).size===ids.length),
  requirements: identifiers, quality_bp: basisPoints, trend_bp: basisPoints, exposures: number, successes: number,
  quote: z.object({ minor: number,currency,party }).strict().nullable(),
}).strict().refine(r=>r.successes<=r.exposures);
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
  const auth=await requireUser(req,res);
  if (!auth) return;
  const device=sessionIdFromAccessToken(req.headers.authorization?.slice(7).trim());
  if (!device) { sendError(res,'unauthenticated','A verified device session is required'); return; }
  const trip=surface==='pulse'?null:req.params.tripId;
  const input=session.safeParse(req.body);
  if (!input.success || (surface==='trip_planning' && !uuid.safeParse(trip).success)) {
    sendError(res,'invalid_payload','Invalid event menu session'); return;
  }
  const {command,...terms}=input.data;
  await publish(res,'session',auth.user.id,device,command,{...terms,surface,trip});
});

export const readSessionEditor = (surface: RankingSurface) => asyncHandler(async (req,res) => {
  const auth = await requireUser(req,res);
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
  const input=source.safeParse(req.body);
  if (!input.success || !uuid.safeParse(req.params.eventId).success) { sendError(res,'invalid_payload','Invalid event review'); return; }
  const {command,...terms}=input.data;
  await publish(res,'source',reviewer.userId,null,command,{...terms,event:req.params.eventId});
});

export const publishMeasuredFare = asyncHandler(async (req,res) => {
  const secret=process.env.EVENT_MENU_FARE_PRODUCER_SECRET;
  if (!secret) { sendError(res,'server_not_configured','Fare publication is unconfigured'); return; }
  if (!safeSecretEquals(req.get('x-route-fare-producer'),secret)) { sendError(res,'forbidden','Fare producer required'); return; }
  const input=fare.safeParse(req.body);
  if (!input.success || !uuid.safeParse(req.params.planId).success) { sendError(res,'invalid_payload','Invalid round-trip quote'); return; }
  const {command,...terms}=input.data;
  await publish(res,'fare',null,null,command,{...terms,plan:req.params.planId});
});

export const publishSurfaceConsent = asyncHandler(async (req,res) => {
  const auth=await requireUser(req,res);
  if (!auth) return;
  const surface=surfaceName.safeParse(req.params.surface);
  const input=consent.safeParse(req.body);
  if (!surface.success || !input.success) { sendError(res,'invalid_payload','Invalid consent decision'); return; }
  const {command,action,...decision}=input.data;
  await publish(res,action,auth.user.id,null,command,{...decision,surface:surface.data});
});

export const readSurfaceConsent = asyncHandler(async (req: Request,res: Response) => {
  const auth=await requireUser(req,res);
  if (!auth) return;
  const surface=surfaceName.safeParse(req.params.surface);
  if (!surface.success) { sendError(res,'invalid_payload','Unknown event menu surface'); return; }
  const db=getServiceClient();
  if (!db) { sendError(res,'server_not_configured','Consent storage unavailable'); return; }
  const {data,error}=await db.rpc('event_menu_consent_editor',{p_viewer:auth.user.id,p_surface:surface.data});
  if (error || !data) { sendError(res,'degraded_unavailable','Could not read consent'); return; }
  res.set('Cache-Control','private, no-store').json({ surface:surface.data, grant:data.grant, historyEnabled:data.historyEnabled, disclosure:historyDisclosure, nextCommand:randomUUID() });
});

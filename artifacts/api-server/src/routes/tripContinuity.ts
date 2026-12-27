import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/asyncHandler.js';
import { isLiveTripMember,requireUser,sendError } from '../lib/http.js';
import { getServiceClient } from '../lib/supabase.js';
import { refuseIfTrustRestricted } from '../lib/discoveryTrustGate.js';
import { isBlockedBetween } from '../lib/blockGuard.js';
import { isTripKernelEnabled,executeTripCommand,sendKernelRejection } from '../domain/trips/commands/tripKernel.js';

const uuid=z.string().uuid();
const version=z.number().int().nonnegative().safe();
const selection=z.object({version,items:z.array(uuid).min(1).max(100).refine(ids=>new Set(ids).size===ids.length)}).strict();
const handover=z.object({version,command:uuid,offer:uuid,successor:uuid,action:z.enum(['offer','withdraw','accept','decline'])}).strict();
export const tripContinuity=Router({mergeParams:true});

tripContinuity.use(asyncHandler(async(req,res,next)=>{
  res.set('Cache-Control','private, no-store');
  const auth=await requireUser(req,res,"current"); // Runs before the nested route is matched.
  if(!auth)return;
  if(!uuid.safeParse(req.params.tripId).success)return sendError(res,'invalid_payload');
  const sc=getServiceClient();
  if(!sc)return sendError(res,'server_not_configured');
  if(!await isLiveTripMember(sc,req.params.tripId as string,auth.user.id))return sendError(res,'forbidden'); // the database functions read the status alone, and an unanswered invitation has it too
  res.locals.tripContinuity={actor:auth.user.id,target:req.params.tripId,sc};
  next();
}));

tripContinuity.get('/',asyncHandler(async(req,res)=>{
  const {actor,target,sc}=res.locals.tripContinuity;
  const query=z.object({after:uuid.optional()}).strict().safeParse(req.query);
  if(!query.success)return sendError(res,'invalid_payload');
  const {data,error}=await sc.rpc('trip_continuity_view',{actor,target,after_id:query.data.after??null});
  if(error)return sendError(res,'degraded_unavailable');
  if(!data)return sendError(res,'forbidden');
  const places=data.places.slice(0,100);
  res.json({...data,places,next:data.places.length>100?places.at(-1).item:null});
}));

tripContinuity.post('/handover',asyncHandler(async(req,res)=>{
  const {actor,target,sc}=res.locals.tripContinuity;
  const input=handover.safeParse(req.body);
  if(!input.success)return sendError(res,'invalid_payload');
  if(!await isTripKernelEnabled(sc))return sendError(res,'feature_disabled');
  const {version,command,...payload}=input.data;
  if(payload.action==='offer'||payload.action==='accept'){
    const {data,error}=await sc.rpc('trip_continuity_view',{actor,target,after_id:null});
    if(error)return sendError(res,'degraded_unavailable');
    if(!data)return sendError(res,'forbidden');
    if(payload.action==='offer' && !data.successors.some((s:{id:string})=>s.id===payload.successor))return sendError(res,'forbidden');
    if(payload.action==='accept' && actor!==payload.successor)return sendError(res,'forbidden');
    if(data.organizer!==payload.successor && await isBlockedBetween(sc,data.organizer,payload.successor))return sendError(res,'forbidden');
    if(await refuseIfTrustRestricted(res,sc,payload.successor,'hosting'))return;
  }
  const key=['organizer',actor,payload.action,payload.offer,payload.successor,version,command].join(':');
  const result=await executeTripCommand(sc,{tripId:target,actorUserId:actor,commandId:command,expectedTripVersion:version,
    idempotencyKey:key,type:'ORGANIZER_HANDOVER',payload});
  if(!result.ok)return sendKernelRejection(res,result,req.log);
  res.json({version:result.version,result:result.result});
}));

for(const action of ['copy','export'] as const){
  tripContinuity.post('/'+action,asyncHandler(async(req,res)=>{
    const {actor,target,sc}=res.locals.tripContinuity;
    const input=(action==='copy'?selection.extend({command:uuid}):selection).safeParse(req.body);
    if(!input.success)return sendError(res,'invalid_payload');
    const {data,error}=await sc.rpc('trip_place_snapshot',{actor,target,expected:input.data.version,
      selected:input.data.items,command:'command' in input.data?input.data.command:null});
    if(error)return sendError(res,'degraded_unavailable');
    if(!data||data.error==='forbidden')return sendError(res,'forbidden');
    if(data.error==='unavailable')return sendError(res,'feature_disabled');
    if(data.error)return res.status(409).json({error:'conflict',message:'Review the current trip and places.'});
    res.json(data);
  }));
}

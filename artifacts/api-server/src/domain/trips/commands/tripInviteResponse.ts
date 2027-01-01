import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash, randomUUID } from "node:crypto";
import { executeTripCommand, isTripFull, sendKernelRejection, IDEMPOTENCY_KEY_HEADER, readCommandEnvelope, setTripVersionHeader } from "./tripKernel.js";
import type { Request, Response } from "express";
import { readTripAcceptanceHost } from "../../../lib/tripTrustGate.js";
import { sendError } from "../../../lib/http.js"; import { logger } from "../../../lib/logger.js";

interface InvitationRow { status?: string | null; created_at?: string | null }

type Action = "accept" | "decline" | "cancel";
const commands = {accept:"ACCEPT_INVITE",decline:"DECLINE_INVITE",cancel:"REMOVE_PARTICIPANT"} as const;
const revisionHeader = "X-Trip-Invitation-Revision";

/** An opaque comparison value for both invitation lists. Never authority. */
export function invitationRevision(trip: string, guest: string, host: string, row: InvitationRow) {
  return createHash("sha256").update(JSON.stringify([
    trip.toLowerCase(), guest.toLowerCase(), host.toLowerCase(), row.created_at ?? null, row.status ?? null,
  ])).digest("hex");
}

function changed(res: Response) {
  res.status(409).json({error:"invitation_changed",message:"The invitation changed. Refresh the guest list."});
  return null;
}

export function reviewedInvitation(req:Request, res:Response, trip:string, guest:string, row:InvitationRow, host:string) {
  const server = {host, created_at:row.created_at ?? null, status:row.status ?? null};
  const supplied = req.get(revisionHeader);
  if (!req.get(IDEMPOTENCY_KEY_HEADER) && supplied === undefined) return {invitation:server, key:null};
  const env = readCommandEnvelope(req);
  if (!env.ok || !req.get(IDEMPOTENCY_KEY_HEADER)) {
    sendError(res,"invalid_payload","A valid invitation retry key is required.");
    return null;
  }
  const revision = invitationRevision(trip, guest, host, row);
  if (supplied !== undefined && supplied !== revision) return changed(res);
  return {invitation:{...server,revision,...(supplied !== undefined ? {reviewed:true} : {})},key:env.idempotencyKey};
}

interface PriorMember {
  role: string;
  status?: string | null;
  permissions?: {access?: string} | null;
  created_at?: string;
  permissions_version?: number;
}

export function mayInviteAgain(row: PriorMember) {
  // Somebody who left, or who holds only the record of a trip that goes on again (the caller has seen that it is not over).
  return row.status === (row.permissions?.access === "retained_record_only" ? "accepted" : "left") && ["member","co_host","viewer"].includes(row.role);
}

/** The organizer can request a new invitation, never restore a departed
 * traveler directly. The command carries only the server-read generation. */
export async function inviteAgain(req:Request,res:Response,sc:SupabaseClient,kernel:SupabaseClient|null,
  trip:string,host:string,guest:string,row:PriorMember) {
  if (!mayInviteAgain(row) || !row.created_at || !Number.isSafeInteger(row.permissions_version)) {
    res.status(409).json({error:"membership_inactive",message:"This membership is no longer active."});
    return false;
  }
  const env=readCommandEnvelope(req);
  if (!env.ok) { sendError(res,"invalid_payload",env.message); return false; }
  const departure={role:row.role,created_at:row.created_at,permissions_version:row.permissions_version};
  if (kernel) {
    const result=await executeTripCommand(kernel,{
      commandId:randomUUID(),type:"INVITE_PARTICIPANT",actorUserId:host,tripId:trip,
      expectedTripVersion:env.expectedTripVersion,idempotencyKey:env.idempotencyKey,
      payload:{user_id:guest,departure},
    });
    if (!result.ok) { sendKernelRejection(res,result,req.log); return false; }
    setTripVersionHeader(res,result.version);
    return true;
  }
  const {data,error}=await sc.rpc("trip_open_return_invite",{
    p_trip:trip,p_host:host,p_guest:guest,p_key:env.idempotencyKey,p_previous:departure,
  });
  if (error || typeof data !== "boolean") {
    sendError(res,"degraded_unavailable","Could not confirm the new invitation.");
    return false;
  }
  if (!data) { changed(res); return false; }
  return true;
}

function keyedCommand(trip:string,actor:string,target:string,action:Action,key:string,invitation:object) {
  return {trip_id:trip,actor_user_id:actor,actor_role:"user",type:commands[action],idempotency_key:key,
    payload:{invitation,...(action==="cancel"?{user_id:target}:{})}};
}

/** Called only after a successful membership read found no pending invitation.
 * A lookup may acknowledge the exact prior write. It can never create one. */
export async function replayInvitation(req:Request,res:Response,sc:SupabaseClient,trip:string,
  actor:string,target:string,action:Action,answer:object):Promise<boolean> {
  if (!req.get(IDEMPOTENCY_KEY_HEADER)) return false;
  const env = readCommandEnvelope(req);
  if (!env.ok) { sendError(res,"invalid_payload",env.message); return true; }
  const {data,error}=await sc.rpc("trip_invitation_response_once",{
    p_command:keyedCommand(trip,actor,target,action,env.idempotencyKey,{revision:req.get(revisionHeader)}),
    p_kernel:null,
  });
  if (!error && data?.ok===false && data.reason==="missing") return false;
  if (!error && data?.ok===false && data.reason==="TRIP_INVITATION_CHANGED") {
    changed(res);
    return true;
  }
  if (error || data?.ok!==true || data.duplicate!==true || data.trip_id!==trip.toLowerCase()
      || data.user_id!==target.toLowerCase() || data.action!==action
      || (data.version!==null && !Number.isSafeInteger(data.version))) {
    sendError(res,"degraded_unavailable","Could not verify the previous response.");
    return true;
  }
  // Recovery may lead straight into a private trip. Recheck access even
  // though this code cannot grant membership or send another notification.
  if (action==="accept" && !await readTripAcceptanceHost(res,sc,trip,actor)) return true;
  if (data.version!==null) setTripVersionHeader(res,data.version);
  res.status(200).json(answer);
  return true;
}

/** Keep version and event ownership with the kernel. Both legacy calls
 * delegate the actual membership write and wait to migration 4326. */
export async function respondLegacyInvitation(
  sc: SupabaseClient, res: Response, action: Action, tripId: string, actor: string, target: string,
  review: NonNullable<ReturnType<typeof reviewedInvitation>>,
) {
  const {data, error} = review.key
    ? await sc.rpc("trip_invitation_response_once",{
        p_command:keyedCommand(tripId,actor,target,action,review.key,review.invitation),p_kernel:false,
      })
    : await sc.rpc("trip_legacy_invitation_response", {
        p_trip:tripId,p_actor:actor,p_target:target,p_action:action,p_review:review.invitation,
      });
  if (error?.code === "P4326") {
    sendError(res, "degraded_unavailable", "We could not save your decline. Please try again.");
    return null;
  }
  if (!error && data?.ok===false && ["invitation_changed","TRIP_INVITATION_CHANGED"].includes(data.reason)) {
    return changed(res);
  }
  if (error || data?.ok !== true || data.trip_id !== tripId.toLowerCase() || data.user_id !== target.toLowerCase() || data.action !== action) {
    if (isTripFull(error)) res.status(409).json({error:"conflict",message:"This trip is full",reason:"TRIP_PARTICIPANT_CAPACITY_REACHED"}); else sendError(res, "db_error", "Could not confirm the invitation update.");
    return null;
  }
  if (data.duplicate && Number.isSafeInteger(data.version)) setTripVersionHeader(res,data.version);
  if (action === "accept" && data.duplicate !== true) await closeOwnJoinRequest(sc, tripId, target);
  return { duplicate: data.duplicate === true };
}

/** Requests has always defined a 48-hour wait after a decline. Both entry
 * points use the same direction, current host to declining traveler. */
export async function declineHost(sc: SupabaseClient, res: Response, tripId: string): Promise<string | null> {
  const {data, error} = await sc.from("trips").select("owner_id").eq("id", tripId).maybeSingle(); if (!error && data?.owner_id === null) return changed(res); // the organizer deleted the account: the database says the same (4325, 4326), and trying again never helps
  if (error || !data?.owner_id) {
    sendError(res, "degraded_unavailable", "Could not verify the trip organizer.");
    return null;
  }
  return data.owner_id;
}

export async function canSendTripInviteNow(sc: SupabaseClient, res: Response, host: string, viewer: string) {
  const {data,error} = await sc.from("user_interaction_cooldowns").select("expires_at")
    .eq("user_id",host).eq("target_user_id",viewer).eq("cooldown_type","trip_invite").maybeSingle();
  if (error || (data && !Number.isFinite(Date.parse(data.expires_at)))) {
    sendError(res, "degraded_unavailable", "Could not check invitation availability.");
    return false;
  }
  if (data && Date.parse(data.expires_at) > Date.now()) {
    sendError(res, "forbidden", "An invitation cannot be sent right now.");
    return false;
  }
  return true;
}

/** Accepting the invitation answers the traveler's own pending request too, so nobody can approve it later as if it were
 * still open. The acceptance is already committed: a failure here is logged, and approval refuses an ended membership. */
export async function closeOwnJoinRequest(sc: SupabaseClient, tripId: string, traveler: string): Promise<void> {
  try {
    const {error} = await sc.from("trip_join_requests").update({status:"cancelled"})
      .eq("trip_id",tripId).eq("user_id",traveler).eq("status","pending");
    if (error) logger.warn({err:error,tripId},"invitation accepted: the traveler's pending join request stayed open");
  } catch (err) { logger.warn({err,tripId},"invitation accepted: the traveler's pending join request stayed open"); }
}

/** Somebody who held only the record of a trip was invited to it again and had not answered when it was over: they have
 * the record again. The database decides who (hourly, tripReminderScheduler). One that does not know the function keeps
 * no record during an invitation, so there is none to give back. */
export async function returnUnansweredRecords(sc: SupabaseClient | null, mode: "optional" | "required" = "optional"): Promise<number> {
  if (!sc) {
    if (mode === "required") throw new Error("Invitation recovery requires a service client");
    return 0;
  }
  const {data,error} = await sc.rpc("trip_return_unanswered_records");
  // An explicitly enabled beta release has verified 4427. Missing or invalid
  // responses must fail the scheduled pass, even while old servers tolerate them.
  if (mode === "required" && (error || !Number.isSafeInteger(data) || data < 0)) {
    throw new Error("Invitation recovery did not return a valid count");
  }
  if (error && ["PGRST202","42883"].includes(error.code)) return 0;
  if (error || !Number.isSafeInteger(data)) {
    logger.error({err:error ?? data},"unanswered invitations: the records could not be given back");
    return 0;
  }
  if (data > 0) logger.info({records:data},"unanswered invitations: records given back, the trip is over");
  return data;
}

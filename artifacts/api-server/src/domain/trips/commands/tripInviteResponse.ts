import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { IDEMPOTENCY_KEY_HEADER, readCommandEnvelope, setTripVersionHeader } from "./tripKernel.js";
import type { Request, Response } from "express";
import { readTripAcceptanceHost } from "../../../lib/tripTrustGate.js";
import { sendError } from "../../../lib/http.js";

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
  return {invitation:{...server,revision},key:env.idempotencyKey};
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
    sendError(res, "db_error", "Could not confirm the invitation update.");
    return null;
  }
  if (data.duplicate && Number.isSafeInteger(data.version)) setTripVersionHeader(res,data.version);
  return {duplicate:data.duplicate===true};
}

/** Requests has always defined a 48-hour wait after a decline. Both entry
 * points use the same direction, current host to declining traveler. */
export async function declineHost(sc: SupabaseClient, res: Response, tripId: string): Promise<string | null> {
  const {data, error} = await sc.from("trips").select("owner_id").eq("id", tripId).maybeSingle();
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

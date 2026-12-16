import type { SupabaseClient } from "@supabase/supabase-js";
import type { Response } from "express";
import { sendError } from "../../../lib/http.js";

interface InvitationRow { status?: string | null; created_at?: string | null }

/** The existing command carries only server-read preconditions. The kernel
 * consumes them before constructing event payloads. */
export function reviewedInvitation(row: InvitationRow, host: string) {
  return {host, created_at: row.created_at ?? null, status: row.status ?? null};
}

/** The flag-off path must not advance the trip version. Migration 4326
 * locks the trip and pending membership together and commits a decline
 * only if the same transaction records its waiting period. */
export async function respondLegacyInvitation(
  sc: SupabaseClient, res: Response, action: "accept" | "decline" | "cancel",
  tripId: string, actor: string, target: string, review: ReturnType<typeof reviewedInvitation>,
): Promise<boolean> {
  const {data, error} = await sc.rpc("trip_legacy_invitation_response", {
    p_trip: tripId, p_actor: actor, p_target: target, p_action: action, p_review: review,
  });
  if (error?.code === "P4326") {
    sendError(res, "degraded_unavailable", "We could not save your decline. Please try again.");
    return false;
  }
  if (!error && data?.ok === false && data.reason === "invitation_changed") {
    res.status(409).json({error:"invitation_changed",message:"The invitation changed. Refresh the guest list."});
    return false;
  }
  if (error || data?.ok !== true || data.trip_id !== tripId.toLowerCase() || data.user_id !== target.toLowerCase() || data.action !== action) {
    sendError(res, "db_error", "Could not confirm the invitation update.");
    return false;
  }
  return true;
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

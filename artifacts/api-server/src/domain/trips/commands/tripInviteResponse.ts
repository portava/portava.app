import type { SupabaseClient } from "@supabase/supabase-js";
import type { Response } from "express";
import { sendError } from "../../../lib/http.js";

interface InvitationRow { status?: string | null; created_at?: string | null }

/** The existing command carries only server-read preconditions. The kernel
 * consumes them before constructing event payloads. */
export function reviewedInvitation(row: InvitationRow, host: string) {
  return {host, created_at: row.created_at ?? null, status: row.status ?? null};
}

interface Filter<T> {
  eq(column: string, value: string): T;
  is(column: string, value: null): T;
}

/** Scope an existing legacy write to the observed generation of the invite.
 * A fresh invite can have the same composite membership key after a decline. */
export function matchPendingInvite<T extends Filter<T>>(
  query: T, row: InvitationRow,
): T {
  let pending = query.eq("role", "invited");
  pending = row.status == null ? pending.is("status", null) : pending.eq("status", row.status);
  return row.created_at == null ? pending.is("created_at", null) : pending.eq("created_at", row.created_at);
}

export function confirmInviteWrite(res: Response, result: {error: unknown; data: Array<{user_id: string}> | null}, target: string) {
  if (result.error || !result.data) {
    sendError(res, "db_error", "Could not confirm the invitation update.");
    return false;
  }
  if (result.data.length !== 1 || result.data[0].user_id !== target) {
    res.status(409).json({error:"invitation_changed",message:"The invitation changed. Refresh the guest list."});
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

export async function recordTripDecline(sc: SupabaseClient, res: Response, host: string, viewer: string) {
  const {error} = await sc.from("user_interaction_cooldowns").upsert({
    user_id: host, target_user_id: viewer, cooldown_type: "trip_invite",
    expires_at: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
  }, {onConflict:"user_id,target_user_id,cooldown_type"});
  if (error) {
    sendError(res, "degraded_unavailable", "The invitation was declined. The waiting period could not be confirmed.");
    return false;
  }
  return true;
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

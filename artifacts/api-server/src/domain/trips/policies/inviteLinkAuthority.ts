/**
 * Whether an invite link may still admit someone.
 *
 * A link is worth what its creator may do. POST /trips/:id/invite-link lets the trip's owner make
 * one, through canEditTrip; a co-host may not (canInviteParticipant states the same rule). The
 * routes that redeem a link ask the same question about the link's creator, because a row in
 * trip_invite_links is not proof that the create route wrote it: until migration 4396 a signed-in
 * client could insert one for any trip.
 *
 * One more link is good: the one an owner made and left behind when they handed the trip over
 * (ORGANIZER_HANDOVER, 4291). The new owner sees it in the trip's link list and can revoke it.
 * The trip's own event log says who owned it when the link was made. Clients cannot write that log.
 *
 * sql/trip-invite-link-authority.sql states the same rule as a read-only report.
 */
import type { Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";

import { TripAccessUnavailableError } from "../../../lib/http.js";
import { INVITE_UNAVAILABLE_MESSAGE } from "../../../lib/tripTrustGate.js";
import { canEditTrip, canViewTrip } from "./tripPolicy.js";

export interface InviteLinkOrigin { trip_id: string; created_by?: string | null; created_at?: string | null }

function unreadable(error: { message?: string; code?: string }): TripAccessUnavailableError {
  return new TripAccessUnavailableError("trips", `past owners (trip_events): ${error.message ?? error.code ?? "db_error"}`);
}

/**
 * Who handed the trip over first after `at`, which is who owned it at that moment. Null when there
 * has been no handover since. recorded_at is the database's clock; occurred_at may be the client's.
 */
async function ownerBeforeLaterHandover(client: SupabaseClient, tripId: string, at: string): Promise<string | null> {
  const { data: accepted, error: acceptedErr } = await client
    .from("trip_events")
    .select("sequence, payload_json")
    .eq("trip_id", tripId)
    .eq("type", "trip.organizer_accept")
    .gte("recorded_at", at)
    .order("sequence", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (acceptedErr) throw unreadable(acceptedErr);
  const handover = accepted as { sequence: number; payload_json?: { payload?: { offer?: unknown } } } | null;
  const offer = handover?.payload_json?.payload?.offer;
  if (!handover || typeof offer !== "string") return null;

  // The successor accepts; only the owner of the day may offer. An offer id can be used again
  // after it is settled, so take the last offer before this acceptance.
  const { data: offered, error: offeredErr } = await client
    .from("trip_events")
    .select("actor_user_id")
    .eq("trip_id", tripId)
    .eq("type", "trip.organizer_offer")
    .eq("payload_json->payload->>offer", offer)
    .lt("sequence", handover.sequence)
    .order("sequence", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (offeredErr) throw unreadable(offeredErr);
  return (offered as { actor_user_id?: string | null } | null)?.actor_user_id ?? null;
}

export async function inviteLinkCreatorMayInvite(
  client: SupabaseClient,
  link: InviteLinkOrigin,
  ownerId: string | null,
): Promise<boolean> {
  const creator = link.created_by;
  if (!creator) return false;
  const now = await canEditTrip(client, { userId: creator }, link.trip_id, {
    trip: ownerId ? { id: link.trip_id, owner_id: ownerId } : null,
  });
  if (now.allowed) return true;
  return Boolean(link.created_at) && (await ownerBeforeLaterHandover(client, link.trip_id, link.created_at!)) === creator;
}

/**
 * True when it has answered. Someone already on the trip is not refused: they see the trip in the
 * app anyway. canViewTrip decides that, so a block, an unanswered invitation and an ended membership
 * count as they do on the trip page. A preview then goes on (false); a join is answered here, because
 * this link may not admit them if they leave meanwhile. Anyone else learns nothing about the trip or
 * the creator. An unreadable event log or membership throws: the error handler answers a retryable 503.
 */
export async function refuseIfLinkCreatorMayNotInvite(
  res: Response,
  client: SupabaseClient,
  link: InviteLinkOrigin,
  ownerId: string | null,
  visitor: { id: string; joining: boolean },
): Promise<boolean> {
  if (await inviteLinkCreatorMayInvite(client, link, ownerId)) return false;
  const view = ownerId ? await canViewTrip(client, { userId: visitor.id }, link.trip_id, { trip: { id: link.trip_id, owner_id: ownerId } }) : null;
  if (view?.allowed && view.view === "authorized") {
    if (!visitor.joining) return false;
    res.json({ status: "already_member", tripId: link.trip_id, idempotent: true });
    return true;
  }
  res.status(403).json({ error: "invite_unavailable", message: INVITE_UNAVAILABLE_MESSAGE });
  return true;
}

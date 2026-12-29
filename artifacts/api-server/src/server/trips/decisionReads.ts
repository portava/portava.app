/**
 * What Compass has to know about one row of a trip before it acts on it. The trip tables are read here and not in Compass
 * (Trips spec §19.1); an unreadable row is an error and never "not there".
 */
import type { SupabaseClient } from "@supabase/supabase-js";

type Read<T> = PromiseLike<{ data: T | null; error: { message: string } | null }>;

/** A plan as it is now, when it is still on the trip: its version, and what somebody may have decided about it since. */
export function planItemAsItStands(sc: SupabaseClient, tripId: string, itemId: string): Read<{ id: string; version: number | null; status: string; starts_at: string | null; ends_at: string | null }> {
  return sc.from("trip_plan_items").select("id, version, status, starts_at, ends_at").eq("id", itemId).eq("trip_id", tripId).is("removed_at", null).maybeSingle();
}

/** Whether the crew has decided about a proposal, and until when it is open. */
export function proposalAsItStands(sc: SupabaseClient, proposalId: string): Read<{ status: string; expires_at: string | null }> {
  return sc.from("trip_proposals").select("status, expires_at").eq("id", proposalId).maybeSingle();
}

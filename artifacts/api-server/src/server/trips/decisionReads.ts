/**
 * What Compass has to know about one row of a trip before it acts on it. The trip tables are read here and not in Compass
 * (Trips spec §19.1); an unreadable row is an error, except in `itemForItsAdder`, which then names no item.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { canSeePlanItemLocation } from "../../domain/trips/policies/privateAnchorAccess.js";
import { planItemAccessFor } from "./privateAnchorShares.js";

type Read<T> = PromiseLike<{ data: T | null; error: { message: string } | null }>;

/** A plan as it is now, when it is still on the trip: its version, and what somebody may have decided about it since. */
export function planItemAsItStands(sc: SupabaseClient, tripId: string, itemId: string): Read<{ id: string; version: number | null; status: string; starts_at: string | null; ends_at: string | null }> {
  return sc.from("trip_plan_items").select("id, version, status, starts_at, ends_at").eq("id", itemId).eq("trip_id", tripId).is("removed_at", null).maybeSingle();
}

/** Whether the crew has decided about a proposal, and until when it is open. */
export function proposalAsItStands(sc: SupabaseClient, proposalId: string): Read<{ status: string; expires_at: string | null }> {
  return sc.from("trip_proposals").select("status, expires_at").eq("id", proposalId).maybeSingle();
}

/** Where a plan item comes from: a place, a suggestion of Compass. */
export interface PlanSource { tripId: string; type: string; id: string }

/** The live item with this source that this person added. Since 4480 others can have one of their own. */
export function ownItemId(sc: SupabaseClient, source: PlanSource, userId: string): Read<{ id: string }> {
  return sc.from("trip_plan_items").select("id").eq("trip_id", source.tripId).eq("creator_id", userId).eq("source_type", source.type).eq("source_id", source.id).is("removed_at", null).maybeSingle();
}

/** The same in full, or the item with this id. Null when it is off the plan again, may not be seen by this person, or cannot be read now. */
export async function itemForItsAdder(sc: SupabaseClient, source: PlanSource, userId: string, id?: string | null): Promise<Record<string, any> | null> {
  const live = sc.from("trip_plan_items").select("*").eq("trip_id", source.tripId).is("removed_at", null);
  const { data, error } = await (id ? live.eq("id", id) : live.eq("creator_id", userId).eq("source_type", source.type).eq("source_id", source.id)).maybeSingle();
  return !error && data && canSeePlanItemLocation(await planItemAccessFor(sc, source.tripId, userId), data) ? data : null;
}

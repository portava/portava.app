import type { SupabaseClient } from "@supabase/supabase-js";
import { liveEnvelope, readTripVersion, type TripProjectionEnvelope } from "../contracts/TripProjectionEnvelope.js";
import { PLAN_ITEM_PRIVACY_COLUMNS, withholdDecidedPlanItems } from "../policies/privateAnchorAccess.js";
import { planItemAccessFor } from "../../../server/trips/privateAnchorShares.js"; import { withoutOthersLayovers } from "./TripCompassDayCountProjection.js"; import { LAYOVER_PLAN_SOURCE } from "../policies/layoverInPlan.js";

export const COMPASS_DISRUPTION_PLAN_READ_LIMIT = 5;

export interface TripCompassDisruptionPlanProjection extends TripProjectionEnvelope {
  tripId: string;
  viewerId: string;
  dayDate: string;
  items: Array<{ title: string; placeId: string }>;
  itemBasis: "visible_place_rows_in_capped_read";
  readLimit: typeof COMPASS_DISRUPTION_PLAN_READ_LIMIT;
}

export type TripCompassDisruptionPlanResult =
  | { ok: true; projection: TripCompassDisruptionPlanProjection }
  | { ok: false; reason: "TRIP_PROJECTION_UNAVAILABLE" };

export async function buildTripCompassDisruptionPlanProjection(
  sc: SupabaseClient,
  tripId: string,
  viewerId: string,
  dayDate: string,
  opts: { now?: Date } = {},
): Promise<TripCompassDisruptionPlanResult> {
  const version = await readTripVersion(sc, tripId).catch(() => null); const data = await withoutOthersLayovers(viewerId, COMPASS_DISRUPTION_PLAN_READ_LIMIT, async (again): Promise<Record<string, unknown>[] | null> => {
  const plans = sc.from("trip_plan_items")
    .select("id, title, place_id, status, source_type, creator_id, location_is_private, privacy_scope" satisfies `${string}, ${typeof PLAN_ITEM_PRIVACY_COLUMNS}`)
    .eq("trip_id", tripId)
    .eq("day_date", dayDate)
    .neq("status", "cancelled")
    .is("removed_at", null)
    .limit(COMPASS_DISRUPTION_PLAN_READ_LIMIT); const { data: rows, error } = await (again ? plans.or(`source_type.neq.${LAYOVER_PLAN_SOURCE},creator_id.eq.${viewerId}`) : plans); return error ? null : rows ?? []; });
  if (!data) return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE" }; // census-trips TR425: the places of this person's day, which somebody else's layover is no part of
  const visibleRows = withholdDecidedPlanItems(data, await planItemAccessFor(sc, tripId, viewerId)); if (!visibleRows) return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE" };
  const items: TripCompassDisruptionPlanProjection["items"] = [];
  for (const row of visibleRows) {
    if (typeof row.place_id !== "string" || !row.place_id) continue;
    items.push({ title: String(row.title ?? ""), placeId: row.place_id });
  }
  return { ok: true, projection: {
    ...liveEnvelope(version, opts.now), tripId, viewerId, dayDate, items,
    itemBasis: "visible_place_rows_in_capped_read", readLimit: COMPASS_DISRUPTION_PLAN_READ_LIMIT,
  } };
}

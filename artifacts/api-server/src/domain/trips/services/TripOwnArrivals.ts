/**
 * The I/O half of ownArrivalCounts (domain/trips/policies/tripPresencePolicy.ts): the newest check-in of each person.
 * Their other trips are read too, because a later check-in there says that they are not here.
 *
 * Every read binds its error. What is not there is no arrival. Null: it could not be read, which is no arrival either, but
 * must not be told as "has not arrived".
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../../lib/logger.js";
import { OWN_ARRIVAL_LIMIT_MS, type OwnArrival } from "../policies/tripPresencePolicy.js";

const logger = rootLogger.child({ service: "TripOwnArrivals" });
/** PostgREST answers at most this many rows without saying that it cut the list. */
const PAGE = 1000;
/** A plan item in one of these states is not going on any more. Its written hours decide nothing here. */
const OVER = new Set(["done", "cancelled", "skipped"]); // not "moved": that one has a new time, and whoever is there is there

export async function readOwnArrivals(db: SupabaseClient, tripId: string, userIds: string[], nowMs: number): Promise<Map<string, OwnArrival> | null> {
  const found = new Map<string, OwnArrival>();
  if (userIds.length === 0) return found;
  const unread = (table: string, err: unknown) => {
    logger.warn({ err, tripId, table }, "own arrivals could not be read: nobody is shown as arrived");
    return null;
  };

  const checkIns = await db.from("plan_checkins")
    .select("user_id, trip_id, geofence_id, status, checked_in_at, updated_at")
    .in("user_id", userIds)
    .gte("updated_at", new Date(nowMs - OWN_ARRIVAL_LIMIT_MS).toISOString());
  if (checkIns.error || !Array.isArray(checkIns.data) || checkIns.data.length >= PAGE) return unread("plan_checkins", checkIns.error);

  const byPerson = new Map<string, any[]>();
  for (const row of checkIns.data as any[]) byPerson.set(row.user_id, [...(byPerson.get(row.user_id) ?? []), row]);
  const here = [...byPerson.values()].flatMap((rows) => {
    // A time that cannot be read makes the latest one NaN, and two rows of one instant have no order: neither decides.
    const latest = Math.max(...rows.map((row) => Date.parse(row.updated_at)));
    const last = rows.filter((row) => Date.parse(row.updated_at) === latest);
    return last.length === 1 && last[0].trip_id === tripId && last[0].geofence_id ? last : [];
  });
  if (here.length === 0) return found;

  const points = await db.from("plan_geofences").select("id, plan_item_id, check_in_window_start").eq("trip_id", tripId).in("id", here.map((row) => row.geofence_id));
  if (points.error || !Array.isArray(points.data)) return unread("plan_geofences", points.error);
  const pointOf = new Map((points.data as any[]).map((p) => [p.id, p]));

  const itemIds = (points.data as any[]).map((p) => p.plan_item_id).filter(Boolean);
  const items = itemIds.length === 0 ? { data: [], error: null }
    : await db.from("trip_plan_items").select("id, removed_at, status").eq("trip_id", tripId).in("id", itemIds);
  if (items.error || !Array.isArray(items.data)) return unread("trip_plan_items", items.error);
  const itemOf = new Map((items.data as any[]).map((i) => [i.id, i]));

  for (const row of here) {
    const point = pointOf.get(row.geofence_id), item = point?.plan_item_id ? itemOf.get(point.plan_item_id) : null;
    if (!point || (point.plan_item_id && (!item || item.removed_at || OVER.has(item.status)))) continue;
    found.set(row.user_id, {
      status: row.status ?? null, checkedInAt: row.checked_in_at ?? null, updatedAt: row.updated_at ?? null, opensAt: point.check_in_window_start ?? null,
    });
  }
  return found;
}

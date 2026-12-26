/**
 * Who is told of an OPEN meeting point of a trip, and of whom there.
 *
 * An open point says where the crew is about to be and who is on the way, so it is for who is on the trip now. Somebody
 * who was given back only the record of an ended trip after an appeal (isOnlyTheRecord) is told of a point where they are
 * expected themselves, with their own arrival and nobody else's, because they may still say that they have arrived. The
 * others hear of them there only once they have said something: a new point expects every accepted place, a record too,
 * and the crew must not wait for somebody who is not on the trip.
 *
 * A point that was met or cancelled is the trip's record and is not decided here.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { readRecordHolders } from "./TripCrewSharingStanding.js";

/** The arrivals at one open point as this viewer may read them, or null when the point itself is not for them. */
export function arrivalsToldTo<T extends { user_id: unknown; arrival_state: unknown }>(rows: readonly T[], viewerId: string, recordOnly: ReadonlySet<string>): T[] | null {
  if (recordOnly.has(viewerId)) {
    const own = rows.filter((row) => String(row.user_id) === viewerId);
    return own.length > 0 ? own : null;
  }
  return rows.filter((row) => !recordOnly.has(String(row.user_id)) || String(row.arrival_state) !== "pending");
}

/** Of these open points, those that this viewer may be told of; null when that could not be read, and then none may be. */
export async function openPointsToldTo(sc: SupabaseClient, tripId: string, viewerId: string, pointIds: readonly string[]): Promise<Set<string> | null> {
  if (pointIds.length === 0) return new Set();
  const recordOnly = await readRecordHolders(sc, tripId);
  if (!recordOnly) return null;
  if (!recordOnly.has(viewerId)) return new Set(pointIds);
  const { data, error } = await sc.from("trip_meeting_checkpoint_participants").select("checkpoint_id").eq("user_id", viewerId).in("checkpoint_id", [...pointIds]);
  return error || !Array.isArray(data) ? null : new Set((data as any[]).map((row) => String(row.checkpoint_id)));
}

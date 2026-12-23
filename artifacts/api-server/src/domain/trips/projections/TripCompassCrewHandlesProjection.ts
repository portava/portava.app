import type { SupabaseClient } from "@supabase/supabase-js";
import { liveEnvelope, readTripVersion, type TripProjectionEnvelope } from "../contracts/TripProjectionEnvelope.js"; import { identityWithheldAcrossBlocks } from "../../../services/telegraph/identityAcrossBlocks.js";

export const COMPASS_CREW_HANDLES_READ_LIMIT = 8;

export interface TripCompassCrewHandlesProjection extends TripProjectionEnvelope {
  tripId: string;
  viewerId: string;
  handles: string[]; /** Members across a block: counted, never named. Absent when there is none. */ withheldCount?: number;
  handleBasis: "nonempty_profile_handles_in_capped_accepted_rows";
  readLimit: typeof COMPASS_CREW_HANDLES_READ_LIMIT;
}

export type TripCompassCrewHandlesResult =
  | { ok: true; projection: TripCompassCrewHandlesProjection }
  | { ok: false; reason: "TRIP_PROJECTION_UNAVAILABLE" };

export async function buildTripCompassCrewHandlesProjection(
  sc: SupabaseClient,
  tripId: string,
  viewerId: string,
  opts: { now?: Date } = {},
): Promise<TripCompassCrewHandlesResult> {
  const version = await readTripVersion(sc, tripId).catch(() => null);
  const { data, error } = await sc.from("trip_members")
    .select("user_id, profiles(handle), role, status")
    .eq("trip_id", tripId)
    .eq("status", "accepted")
    .limit(COMPASS_CREW_HANDLES_READ_LIMIT);
  if (error) return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE" };
  const named = ((data ?? []) as Array<{ user_id?: unknown; profiles?: { handle?: unknown } | null }>).map((row) => ({ id: typeof row.user_id === "string" ? row.user_id : null, handle: row.profiles?.handle })).filter((row): row is { id: string | null; handle: string } => typeof row.handle === "string" && row.handle.length > 0);
  const across = await identityWithheldAcrossBlocks(sc, viewerId, named.map((row) => row.id)); if (across.unreadable) return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE" }; // no handle across a block, and none while blocks are unread
  const handles = named.filter((row) => row.id !== null && !across.withhold(row.id)).map((row) => row.handle), withheldCount = named.length - handles.length;
  return { ok: true, projection: {
    ...liveEnvelope(version, opts.now), tripId, viewerId, handles, ...(withheldCount > 0 ? { withheldCount } : {}),
    handleBasis: "nonempty_profile_handles_in_capped_accepted_rows", readLimit: COMPASS_CREW_HANDLES_READ_LIMIT,
  } };
}

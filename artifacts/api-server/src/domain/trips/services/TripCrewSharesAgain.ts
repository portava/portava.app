/**
 * What becomes visible again when somebody switches location sharing back on in Settings: a pause only hides a running
 * crew share, so it shows once more until its unchanged end. The answer to that change names those shares, so that the
 * person learns it there and can stop them, also when they do not open the trip (routes/locationPreferences.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../../lib/logger.js";
import { CREW_LIVE_SHARE_PURPOSE, admitSharesForPurpose } from "../../../lib/locationSharePurpose.js";
import { whoLetsOthersSee } from "../../../services/location/locationSharingAllowed.js";
import { inStanding } from "./TripCrewSharingStanding.js";

const logger = rootLogger.child({ service: "TripCrewSharesAgain" });

export interface ShareInView { tripId: string; tripTitle: string | null; expiresAt: string; /** The phone's clock may be wrong. */ secondsRemaining: number }

/** This person's own crew shares that the people they chose can see now. Null: it could not be found out, which is not "none". */
export async function ownSharesInView(db: SupabaseClient, userId: string): Promise<ShareInView[] | null> {
  const unread = (what: string, err?: unknown) => { logger.warn({ err, what }, "which own shares are visible again could not be read"); return null; };
  try {
    const shown = await whoLetsOthersSee(db, [userId]);
    if (shown === null) return null;
    if (!shown.has(userId)) return []; // still hidden: only one of the two switches was turned on again
    const { data, error } = await db.from("trip_crew_location_sessions").select("id, trip_id, expires_at").eq("user_id", userId).eq("status", "active");
    const now = Date.now(); // read once, when the answer is here
    if (error || !Array.isArray(data)) return unread("trip_crew_location_sessions", error);
    const running = await admitSharesForPurpose(db, (data as any[]).filter((row) => Date.parse(row.expires_at) > now), CREW_LIVE_SHARE_PURPOSE);
    if (running.length === 0) return [];
    const tripIds = [...new Set(running.map((row) => String(row.trip_id)))];
    const [ghosts, trips, ...standing] = await Promise.all([
      db.from("trip_crew_location_preferences").select("trip_id, ghost_mode_enabled").eq("user_id", userId).in("trip_id", tripIds),
      db.from("trips").select("id, title").in("id", tripIds),
      ...tripIds.map((tripId) => inStanding(db, tripId, [userId])),
    ]);
    if (ghosts.error || !Array.isArray(ghosts.data)) return unread("trip_crew_location_preferences", ghosts.error);
    if (standing.includes(null)) return null;
    if (trips.error) logger.warn({ err: trips.error }, "the titles of the trips could not be read; the shares are named without them");
    const hidden = new Set((ghosts.data as any[]).filter((row) => row.ghost_mode_enabled).map((row) => String(row.trip_id))); // Ghost Mode still hides those
    const titles = new Map(((trips.data as any[]) ?? []).map((row) => [String(row.id), row.title ?? null]));
    return running.filter((row) => !hidden.has(String(row.trip_id)) && standing[tripIds.indexOf(String(row.trip_id))]?.has(userId)).map((row) => ({
      tripId: String(row.trip_id), tripTitle: titles.get(String(row.trip_id)) ?? null, expiresAt: row.expires_at,
      secondsRemaining: Math.max(0, Math.ceil((Date.parse(row.expires_at) - now) / 1000)),
    }));
  } catch (err) {
    return unread("purpose", err);
  }
}

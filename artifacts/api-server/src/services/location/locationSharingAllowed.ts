/**
 * Whose position may be shown to somebody else at all: the choice in Settings, before any choice for one trip.
 *
 * Nobody whose sharing is paused, whose location mode is Off, or whose location sharing is switched off altogether
 * (user_privacy_settings.allow_location_sharing). No row is no choice made, and that is allowed. The first two are
 * publishableUserIds, the third is the switch that lib/circleLocationsRead.ts and lib/mapTravelers.ts read as well.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { publishableUserIds, type SeenBy } from "../airport/LayoverPrivacyGuard.js";

const logger = rootLogger.child({ service: "locationSharingAllowed" });

/**
 * Of `userIds`, those who let others see where they are. Null when that could not be read: then nobody may be shown.
 * `chosen`: the people of a trip they joined, for which they decide apart. For anybody else ask as `strangers`: they do
 * not see whoever is in the location mode "Trusted circle".
 */
export async function whoLetsOthersSee(db: SupabaseClient, userIds: string[], seenBy: SeenBy = "chosen"): Promise<Set<string> | null> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Set();
  const [consent, settings] = await Promise.all([
    publishableUserIds(db, ids, seenBy),
    db.from("user_privacy_settings").select("user_id, allow_location_sharing").in("user_id", ids),
  ]);
  // An empty 404 gives neither an error nor data. An empty list is an answer, no list is none.
  if (consent.kind === "degraded" || settings.error || !Array.isArray(settings.data)) {
    logger.warn({ err: settings.error, asked: ids.length }, "whether people let others see their position could not be read");
    return null;
  }
  const off = new Set((settings.data as any[]).filter((row) => row.allow_location_sharing === false).map((row) => row.user_id));
  return new Set(consent.value.allowed.filter((id) => !off.has(id)));
}

/** For the person themself: true when Settings hide them from everybody, null when that could not be read. */
export async function isHiddenInSettings(db: SupabaseClient, userId: string): Promise<boolean | null> {
  const shown = await whoLetsOthersSee(db, [userId]);
  return shown === null ? null : !shown.has(userId);
}

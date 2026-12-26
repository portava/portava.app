/**
 * Whether somebody in a trip's chat is on the trip now, for what the trip's
 * people show each other and nobody else, such as a window of time "for the crew".
 *
 * Being in the chat is no proof. It also holds people who were given back only
 * the record of an ended trip after an appeal, and for a while people who have
 * left. What cannot be read is no: the caller then shows what anybody may see.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isLiveTripMember } from "../../lib/http.js";
import { logger as rootLogger } from "../../lib/logger.js";

const log = rootLogger.child({ mod: "telegraphOnTripNow" });

export async function confirmedOnTripNow(sc: SupabaseClient, tripId: string | null, userId: string): Promise<boolean> {
  if (!tripId) return false;
  try {
    return await isLiveTripMember(sc, tripId, userId);
  } catch (err) {
    log.warn({ err, tripId }, "whether somebody is on the trip now could not be read; they are treated as not on it");
    return false;
  }
}

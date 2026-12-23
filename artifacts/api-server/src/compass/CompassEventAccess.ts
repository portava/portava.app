/**
 * Which events Compass may still name to a person who saved them or said they are going.
 *
 * A save and an answer stay when the person leaves the event's circle or trip, is removed from it, or is blocked. So they
 * open nothing by themselves: each event passes what GET /events/:id asks, in the same order. First a block with the
 * host, in either direction, which also closes the event to a co-host. Then the audience of the event, which is a circle
 * without whoever is across a block with its owner (lib/eventViewAccess.ts). Then a ban and the age, trust and verified
 * limits.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { readEventViewAccess } from "../lib/eventViewAccess.js";
import { isExcluded, readBlockExclusions } from "../lib/exclusionSet.js";
import { checkEventEligibility } from "../routes/events.js";

/** What the row of an event must carry, besides what the caller shows. A row without its host opens nothing. */
type EventRow = Parameters<typeof readEventViewAccess>[1];

/**
 * Of these events, the ones this person may open now, in the order given. Null when that could not be read for one of
 * them: then nothing is named, and the caller says that its source was not read, never that there is no event.
 *
 * Select id, host_id, state, visibility, circle_id, trip_id, verified_only, trust_score_min, age_min and age_max.
 */
export async function eventsStillOpenTo<T extends EventRow>(sc: SupabaseClient, events: readonly T[], viewerId: string): Promise<T[] | null> {
  if (events.length === 0) return [];
  try {
    const hosts = [...new Set(events.map((e) => e.host_id).filter((id) => id && id !== viewerId))];
    const blocked = await readBlockExclusions(sc, viewerId, { among: hosts });
    if (!blocked.ok) return null;
    const opens = await Promise.all(events.map(async (event) => {
      if (isExcluded(blocked, event.host_id)) return false;
      const access = await readEventViewAccess(sc, event, viewerId);
      if (access !== "allowed") return access === "denied" ? false : null;
      const eligible = await checkEventEligibility(sc, event, viewerId);
      return eligible.ok ? true : eligible.unavailable ? null : false;
    }));
    return opens.includes(null) ? null : events.filter((_, i) => opens[i]);
  } catch {
    return null;
  }
}

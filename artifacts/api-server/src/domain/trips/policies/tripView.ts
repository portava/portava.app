/**
 * canViewTrip for a list: which of these trips may this person open?
 *
 * A Passport and a search show many trips at once. Asking `canViewTrip`
 * (tripPolicy.ts) about each would be four reads a trip; this answers for all
 * of them with one read per table. It is the same ladder, and
 * test/tripView.test.ts holds the two together over every combination:
 *
 *   organizer                    → "organizer"
 *   a block, either direction    → closed, also for somebody on the trip
 *   on the trip                  → "crew", or "record" for the record of a trip that is over
 *   draft, cancelled, archived   → closed to everybody else
 *   public                       → "visitor", also when nobody is signed in
 *   buddies                      → "visitor" when the reader and the ORGANIZER follow each other
 *   invite, private, other       → closed
 *
 * A visitor also needs an organizer whose account is open, as GET
 * /trips/:tripId asks before it shows the preview.
 *
 * A trip that is not in the answer is closed. This never throws: what could not
 * be read opens nothing, so a list is short during an outage and never too long.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchBlockedSet } from "../../../lib/blocks.js";
import { refusedOwners } from "../../../lib/contentOwnerAccounts.js";
import { readPlacesOnTrips } from "../../../lib/http.js";
import { closedToVisitors } from "../invariants/tripStatus.js";

/** What the rule needs of a trip. Without `status`, `end_date` and `timezone` it cannot be known to be over, or to be closed to visitors. */
export interface ListedTrip {
  id: string;
  owner_id: string | null;
  visibility?: string | null;
  status?: string | null;
  end_date?: string | null;
  timezone?: string | null;
}

export type TripOpening = "organizer" | "crew" | "record" | "visitor";

/** Those of `others` who follow `viewerId` and are followed back; nobody when that cannot be read. */
async function mutualFollows(sc: SupabaseClient, viewerId: string, others: string[]): Promise<ReadonlySet<string>> {
  const mutual = new Set<string>();
  for (let i = 0; i < others.length; i += 100) {
    const ids = others.slice(i, i + 100);
    try {
      const [following, followers] = await Promise.all([
        sc.from("user_follows").select("following_id").eq("follower_id", viewerId).in("following_id", ids),
        sc.from("user_follows").select("follower_id").eq("following_id", viewerId).in("follower_id", ids),
      ]);
      if (following.error || followers.error) continue;
      const back = new Set((followers.data ?? []).map((r) => r.follower_id));
      for (const r of following.data ?? []) if (back.has(r.following_id)) mutual.add(r.following_id);
    } catch { /* not read: nobody */ }
  }
  return mutual;
}

export async function openTrips(
  sc: SupabaseClient, viewerId: string | null | undefined, trips: readonly ListedTrip[], now = new Date(),
): Promise<ReadonlyMap<string, TripOpening>> {
  const open = new Map<string, TripOpening>();
  let rest = trips.filter((t) => {
    if (!viewerId || t.owner_id !== viewerId) return true;
    open.set(t.id, "organizer");
    return false;
  });
  if (rest.length === 0) return open;

  if (viewerId) {
    const [blocked, places] = await Promise.all([fetchBlockedSet(sc, viewerId), readPlacesOnTrips(sc, viewerId, rest, now)]);
    if (blocked === null) return open;
    rest = rest.filter((t) => {
      if (t.owner_id !== null && blocked.has(t.owner_id)) return false;
      const place = places?.get(t.id);
      if (!place) return true;
      open.set(t.id, place.live ? "crew" : "record");
      return false;
    });
  }

  rest = rest.filter((t) => !closedToVisitors(t));
  const organizersOf =(list: readonly ListedTrip[]) => [...new Set(list.flatMap((t) => (t.owner_id ? [t.owner_id] : [])))];
  const buddies = organizersOf(viewerId ? rest.filter((t) => t.visibility === "buddies") : []);
  const mutual = viewerId && buddies.length > 0 ? await mutualFollows(sc, viewerId, buddies) : new Set<string>();
  rest = rest.filter((t) => t.owner_id !== null && (t.visibility === "public" || (t.visibility === "buddies" && mutual.has(t.owner_id))));
  if (rest.length === 0) return open;

  const refused = await refusedOwners(sc, viewerId ?? null, organizersOf(rest), undefined, "openTrips");
  for (const t of rest) if (!refused.has(t.owner_id as string)) open.set(t.id, "visitor");
  return open;
}

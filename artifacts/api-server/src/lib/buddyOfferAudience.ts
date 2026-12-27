/**
 * Is a Buddy's offer open, and to whom?
 *
 * A critical report, and the word check over a Buddy's own text, stop an offer with `admin_status = 'disabled'` and
 * `risk_hold = true` while `status` stays 'active'. So `status` alone never answers the question. Whoever lists a
 * Buddy, opens a page of theirs or takes a booking asks here.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchBlockedSet } from "./blocks.js";
import { isAdmin } from "./requireAdmin.js";

/** The columns `isLiveOffer` needs. */
export const OFFER_STATE_COLUMNS = "status, admin_status, risk_hold";

/** Accepted, not suspended, and not stopped for safety. */
export function isLiveOffer(row: { status?: unknown; admin_status?: unknown; risk_hold?: unknown } | null | undefined): boolean {
  return !!row && row.status === "active" && row.admin_status === "active" && row.risk_hold !== true;
}

/**
 * How this reader may open the offer: as anybody while it is live, always as the Buddy themselves or an administrator,
 * and as somebody who has booked them, who still has to see with whom. "closed" also where a block parts the two.
 * "unavailable": it could not be read, which is not the same as "not there".
 */
export async function offerAudience(
  sc: SupabaseClient, buddyId: string, viewerId: string | null,
): Promise<"anybody" | "buddy" | "admin" | "guest" | "closed" | "unavailable"> {
  try {
    const { data: offer, error } = await sc.from("rent_buddy_profiles").select(`id, user_id, ${OFFER_STATE_COLUMNS}`).eq("id", buddyId).maybeSingle();
    if (error) return "unavailable";
    if (!offer) return "closed";
    const buddy = (offer as any).user_id as string, live = isLiveOffer(offer as any);
    if (!viewerId) return live ? "anybody" : "closed";
    if (viewerId === buddy) return "buddy";
    const parted = await fetchBlockedSet(sc, viewerId);
    if (!parted) return "unavailable";
    if (parted.has(buddy)) return "closed";
    if (live) return "anybody";
    const { data: booked, error: unread } = await sc.from("rent_buddy_bookings").select("id").eq("buddy_id", buddyId).eq("traveler_id", viewerId).limit(1);
    if (unread) return "unavailable";
    if (booked?.length) return "guest";
    return await isAdmin(sc, viewerId) ? "admin" : "closed";
  } catch { return "unavailable"; }
}

/**
 * Is a Buddy's offer open, and to whom?
 *
 * A critical report, and the word check over a Buddy's own text, stop an offer with `admin_status = 'disabled'` and
 * `risk_hold = true` while `status` stays 'active'. So `status` alone never answers the question. Whoever lists a
 * Buddy, opens a page of theirs or takes a booking asks here.
 *
 * Nor does a ban, a suspension or a request for deletion touch the offer: that stands on the account of the Buddy, and
 * is asked for each time, so the offer is back by itself when it ends. The same goes for somebody whom an administrator
 * closed for Rent a Buddy alone (`rent_buddy_user_limits`, set by hand or by the risk status "suspended"), and for whoever is under 18 by what is on record. */
import type { Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendError } from "./http.js";
import { readPairDirections } from "./exclusionSet.js";
import { askOwners } from "./contentOwnerAccounts.js";
import { isAdmin } from "./requireAdmin.js";

/** The columns `isLiveOffer` needs. */
export const OFFER_STATE_COLUMNS = "status, admin_status, risk_hold";

/** Accepted, not suspended, and not stopped for safety. */
export function isLiveOffer(row: { status?: unknown; admin_status?: unknown; risk_hold?: unknown } | null | undefined): boolean {
  return !!row && row.status === "active" && row.admin_status === "active" && row.risk_hold !== true;
}

/**
 * Without the people whose offer was stopped. For lists that read the older table `buddy_profiles`, which has neither
 * `admin_status` nor `risk_hold`: the stop stands on the same person's row in `rent_buddy_profiles`. Nobody is left
 * when that could not be read, and `notRead` is told.
 */
export async function withoutStoppedOffers<T extends { user_id: string }>(sc: SupabaseClient, rows: readonly T[], notRead?: () => void): Promise<T[]> {
  if (!rows.length) return [];
  const { data, error } = await sc.from("rent_buddy_profiles").select(`user_id, ${OFFER_STATE_COLUMNS}`).in("user_id", [...new Set(rows.map((r) => r.user_id))]);
  if (error || !Array.isArray(data)) { notRead?.(); return []; }
  const stopped = new Set((data as any[]).filter((offer) => !isLiveOffer(offer)).map((offer) => offer.user_id as string));
  return await withoutLimited(sc, null, rows.filter((r) => !stopped.has(r.user_id)), (r) => r.user_id) ?? (notRead?.(), []);
}

/** The rows of Buddies whose account does not close their offer, for a list. `null` when the accounts could not be read. The reader's own row stays. */
export async function ofOpenAccounts<T>(sc: SupabaseClient, viewerId: string | null, rows: readonly T[], where: string, personOf: (row: T) => unknown = (row) => (row as any)?.user_id): Promise<T[] | null> {
  const known = (row: T) => { const person = personOf(row); return typeof person === "string" ? person : ""; }; // an offer without a person is nobody's to book
  const accounts = await askOwners(sc, viewerId, rows.map(known).filter(Boolean), undefined, where);
  return accounts.unreadable ? null : withoutLimited(sc, viewerId, rows.filter((row) => accounts.isOpen(known(row))), known);
}

/** Before a booking is made: refuses it, and answers false, when the account of the Buddy is closed or could not be read. */
export async function buddyAccountOpen(sc: SupabaseClient, res: Response, travelerId: string, buddyUserId: string): Promise<boolean> {
  const refused = (await askOwners(sc, travelerId, [buddyUserId], undefined, "a booking")).refused.get(buddyUserId) ?? await limitOf(sc, buddyUserId);
  if (!refused) return true;
  if (refused === "owner_unreadable") sendError(res, "degraded_unavailable", "This booking could not be checked, so it was not made. Please try again.");
  else res.status(403).json({ error: "buddy_unavailable", message: "This Buddy can't take bookings right now." });
  return false;
}

/**
 * How this reader may open the offer: as anybody while it is live and the Buddy's account is open, always as the Buddy
 * themselves or an administrator, and as somebody who has booked them, who still has to see with whom. "closed" also where a block parts the two.
 * "unavailable": it could not be read, which is not the same as "not there".
 */
export async function offerAudience(
  sc: SupabaseClient, buddyId: string, viewerId: string | null,
): Promise<"anybody" | "buddy" | "admin" | "guest" | "closed" | "unavailable"> {
  try {
    const { data: offer, error } = await sc.from("rent_buddy_profiles").select(`id, user_id, ${OFFER_STATE_COLUMNS}`).eq("id", buddyId).maybeSingle();
    if (error) return "unavailable";
    if (!offer) return "closed";
    const buddy = (offer as any).user_id as string;
    if (viewerId === buddy) return "buddy";
    const account = buddy && isLiveOffer(offer as any) ? (await askOwners(sc, viewerId, [buddy], undefined, "Buddy offer")).refused.get(buddy) ?? await limitOf(sc, buddy) : "owner_inactive";
    const toAStranger = !account ? "anybody" : account === "owner_unreadable" ? "unavailable" : "closed";
    if (!viewerId) return toAStranger;
    if (buddy) { // a page of cards asks for all its Buddies in one query for each direction (coalescedReads.ts)
      const parted = await readPairDirections(sc, viewerId, buddy);
      if (!parted.ok) return "unavailable";
      if (parted.ids.has(buddy)) return "closed";
    }
    if (!account) return "anybody";
    const { data: booked, error: unread } = await sc.from("rent_buddy_bookings").select("id").eq("buddy_id", buddyId).eq("traveler_id", viewerId).limit(1);
    if (unread) return "unavailable";
    if (booked?.length) return "guest";
    return await isAdmin(sc, viewerId) ? "admin" : toAStranger;
  } catch { return "unavailable"; }
}

import { idParts } from "./idParts.js"; import { isKnownMinor, resolveGateAges } from "./gateAge.js";
import { logger } from "./logger.js";

/** Which of these people an administrator closed for Rent a Buddy, altogether or as a Buddy, and who is under 18 by what is on record. An unknown date of birth closes nobody. `null`: it could not be read. */
async function limitedAmong(sc: SupabaseClient, people: readonly string[], ages = true): Promise<Set<string> | null> {
  const limited = new Set<string>();
  for (const part of idParts(people)) {
    const [{ data, error }, known] = await Promise.all([sc.from("rent_buddy_user_limits").select("user_id, rent_buddy_disabled, buddy_disabled").in("user_id", part), ages ? resolveGateAges(sc, part) : []]);
    if (error || !Array.isArray(data)) { logger.error({ err: error }, "the limits of Buddies could not be read, so their offers are withheld"); return null; } for (const [person, age] of known) { if (age.state === "unreadable") { logger.error("the age of Buddies could not be checked, so their offers are withheld"); return null; } if (isKnownMinor(age)) limited.add(person); }
    for (const row of data as any[]) if (row.rent_buddy_disabled === true || row.buddy_disabled === true) limited.add(row.user_id);
  }
  return limited;
}

/** The rows of a list without the Buddies whom an administrator closed or who are known to be under 18. `null` when that could not be read. The reader's own row stays. `ages` false: the caller asked for the ages itself. */
export async function withoutLimited<T>(sc: SupabaseClient, viewerId: string | null, rows: readonly T[], personOf: (row: T) => string, ages = true): Promise<T[] | null> {
  const limited = await limitedAmong(sc, rows.map(personOf).filter((person) => person && person !== viewerId), ages);
  return limited && rows.filter((row) => !limited.has(personOf(row)));
}

/** The same question about one Buddy, in the words that `askOwners` answers in. */
async function limitOf(sc: SupabaseClient, buddyUserId: string): Promise<"owner_inactive" | "owner_unreadable" | undefined> {
  const limited = await limitedAmong(sc, [buddyUserId]);
  return !limited ? "owner_unreadable" : limited.has(buddyUserId) ? "owner_inactive" : undefined;
}

/**
 * buddyNotices — what the Rent a Buddy pages promise to tell a person, and nothing sent:
 *
 *   application_approved / _rejected  "We'll notify you as soon as a decision is made" (buddy-dashboard, become/apply)
 *   offer_received                    "Post an open request and we'll notify you …" (marketplace)
 *   waitlist_match                    "We'll send you a push notification as soon as a verified Buddy is available" (waitlist)
 *   waitlist_city_open                "Join the waitlist to be notified when it launches" (routes/rentABuddyRollout.ts)
 *
 * All go through NotificationService (dedup, privacy guard) and the router (preferences, push), like gemApprovalNotifier.
 * Best-effort: a failure is logged and never thrown; the act itself has been answered already.
 *
 * The waitlist: told are the people whose entry is active and not over, at most once a day each, and only while the city is
 * open for bookings. `notified_at` is claimed first, so two Buddies who come at the same moment do not tell somebody twice.
 * Never told: of a Buddy who cannot be booked yet (payout setup not finished); the Buddy themself, and anybody across a block (block list unreadable: nobody).
 */
import { NotificationService } from "./NotificationService.js";
import { NotificationRouter } from "./NotificationRouter.js";
import { readBuddyPaymentReadiness } from "../payments/bookingPayments/recipientReadiness.js";
import { buddyRecipientReader } from "../payments/bookingPayments/supabaseStore.js";
import { onlySuggestable } from "../../lib/chosenVisibility.js";
import { isExcluded, readBlockExclusions } from "../../lib/exclusionSet.js";
import { escapeLikePattern } from "../../lib/postgrestFilter.js";
import { logger as rootLogger } from "../../lib/logger.js";

const logger = rootLogger.child({ service: "buddyNotices" });
const DAY_MS = 24 * 60 * 60 * 1000;
const AT_ONCE = 200, ROUNDS = 50;

export type BuddyNotice = "application_approved" | "application_rejected" | "offer_received" | "waitlist_match" | "waitlist_city_open";
interface Entry { id: string; user_id: string; city: string; created_at: string }
export interface ComingBuddy { id: string; user_id: string; city: string | null; categories?: string[] | null }

/** Returns true when the notice was written. */
export async function tellBuddyPerson(sc: any, userId: string, notice: BuddyNotice, sourceId: string, params: Record<string, string> = {}): Promise<boolean> {
  try {
    if (!sc || !userId) return false;
    const row = await new NotificationService(sc).create({
      userId, eventType: `rent_buddy.${notice}`, sourceType: `rent_buddy_${notice.split("_")[0]}`, sourceId, params,
    });
    if (!row) return false;
    await new NotificationRouter(sc).route(row);
    return true;
  } catch (err) {
    logger.warn({ err, notice, sourceId }, "buddy notice: the person could not be told");
    return false;
  }
}

/**
 * A Buddy was approved, or is available now. Returns how many people were told.
 * Only of a Buddy who can be booked: one whose payout setup is not finished would refuse every booking. The people who wait
 * are told when that Buddy switches "available now" on, which asks for the setup first.
 */
export async function notifyWaitlistedTravelers(sc: any, buddy: ComingBuddy, now: number = Date.now()): Promise<number> {
  if (!sc || (await onlySuggestable(sc, "", [buddy], (b) => ({ type: "buddy", personId: b.user_id }))).length === 0) return 0; // they switched "Show my Buddy profile in recommendations" off, or it could not be read
  if ((await readBuddyPaymentReadiness(buddyRecipientReader(sc), buddy.user_id)).state !== "ready") return 0;
  const offered = (buddy.categories ?? []).filter((category) => /^[a-z_]+$/.test(category));
  return tellWaiting(sc, buddy.city, now, "waitlist_match", { buddyId: buddy.id }, {
    offered: offered.join(","), buddyUser: buddy.user_id,
  });
}

/** A city opened for bookings. Returns how many people were told. */
export function notifyCityOpened(sc: any, city: string | null, now: number = Date.now()): Promise<number> {
  return tellWaiting(sc, city, now, "waitlist_city_open");
}

async function tellWaiting(
  sc: any, city: string | null, now: number, notice: BuddyNotice, params: Record<string, string> = {}, only: { offered: string; buddyUser: string } | null = null,
): Promise<number> {
  let told = 0;
  try {
    if (!sc || !city) return 0;
    const name = escapeLikePattern(city), at = new Date(now).toISOString();
    const { data: rollout, error: rolloutError } = await sc.from("rent_buddy_city_rollouts").select("status").ilike("city", name).maybeSingle();
    if (rolloutError) throw rolloutError;
    if (rollout?.status !== "public_mvp") return 0;

    const notToday = `notified_at.is.null,notified_at.lt.${new Date(now - DAY_MS).toISOString()}`;
    let after: string | null = null;
    for (let round = 0; round < ROUNDS; round += 1) {
      let read = sc.from("rent_buddy_waitlist").select("id, user_id, city, created_at")
        .ilike("city", name).eq("status", "active").or(notToday).or(`expires_at.is.null,expires_at.gt.${at}`);
      if (only) read = read.neq("user_id", only.buddyUser); // and those who wait for any kind, or for one this Buddy offers
      if (only) read = only.offered ? read.or(`category.is.null,category.in.(${only.offered})`) : read.is("category", null);
      if (after) read = read.gt("created_at", after);
      const { data, error } = await read.order("created_at", { ascending: true }).limit(AT_ONCE);
      if (error) throw error;
      const waiting = (data ?? []) as Entry[];
      if (waiting.length === 0) break;

      const blocked = only ? await readBlockExclusions(sc, only.buddyUser, { among: waiting.map((entry) => entry.user_id) }) : null;
      const ids = waiting.filter((entry) => !blocked || !isExcluded(blocked, entry.user_id)).map((entry) => entry.id);
      if (ids.length > 0) {
        const { data: claimed, error: claimError } = await sc.from("rent_buddy_waitlist")
          .update({ notified_at: at }).in("id", ids).eq("status", "active").or(notToday).select("id, user_id, city");
        if (claimError) throw claimError;
        for (const entry of (claimed ?? []) as Entry[]) if (await tellBuddyPerson(sc, entry.user_id, notice, entry.id, { ...params, city: entry.city })) told += 1;
      }
      if (waiting.length < AT_ONCE) break;
      after = waiting[waiting.length - 1].created_at;
    }
  } catch (err) {
    logger.warn({ err, notice, city, told }, "waitlist: not everybody could be told");
  }
  return told;
}

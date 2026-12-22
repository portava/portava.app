/**
 * The push of a waitlist offer ("A spot opened up!"), sent without the router. One function for every
 * path that makes an offer: the routes (promoteNextWaitlisted in routes/events.ts) and both paths of
 * the sweeper, which used to send none (47-item check, D33-4).
 *
 * Call it only AFTER the claim succeeded and the in-app notice was attempted. It never throws: the
 * claim is the record, and the event screen shows the offer.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "./logger.js";
import { everyPushAddressOf } from "./pushRetrySafety.js";
import { registeredTokenOwners } from "./pushRetryQueue.js";
import { sendPushWithRetry } from "./pushWithRetry.js";

/**
 * What the push is about, for the checks made before the first send and again before a retry: the
 * holder's "plans" mute, push switch and quiet hours (D33-5: without it only the global switch was
 * asked, while the withdrawal push honoured the mute). The event type is the in-app notice's; a test
 * pins that it does not change how long the push lives.
 */
export const OFFER_PUSH_ABOUT = { category: "plans", eventType: "event.waitlist_offer" } as const;

type Log = { warn: (obj: unknown, msg?: string) => void };

/** Returns the number of messages handed to the provider. */
export async function pushWaitlistOffer(db: SupabaseClient, eventId: string, userId: string, log: Log = logger): Promise<number> {
  try {
    const { data: profile, error: profileErr } = await db.from("profiles").select("expo_push_token").eq("id", userId).maybeSingle();
    if (profileErr) log.warn({ err: profileErr, eventId, userId }, "waitlist promotion: push token unreadable — the offer stands; only phones in the device registry are pushed");
    // Every phone of theirs, not only the last one to register (D33-2).
    const found = await everyPushAddressOf(db, userId, (profile as { expo_push_token?: unknown } | null)?.expo_push_token);
    if (!found.length) return 0;
    // D33-6: an address must still be registered to the holder, and to nobody else. A leftover row of a phone's
    // previous owner would otherwise show the new owner this offer. If that cannot be read nothing is pushed:
    // the in-app notice tells them, and a push to the wrong person cannot be taken back.
    let owners: Map<string, string>;
    try { owners = await registeredTokenOwners(db, found); }
    catch (err) { log.warn({ err, eventId, userId }, "waitlist promotion: push address owners unreadable — the offer stands, its push was not sent"); return 0; }
    const tokens = found.filter((t) => owners.get(t) === userId);
    if (!tokens.length) return 0;
    const result = await sendPushWithRetry(db, { userId, tokens },
      { title: "A spot opened up!", body: "You're next on the waitlist. You have 24 hours to accept.", data: { type: "event_waitlist_offer", eventId, actionUrl: `/event/${eventId}` } },
      OFFER_PUSH_ABOUT);
    return result.sent;
  } catch (err) {
    log.warn({ err, eventId, userId }, "waitlist promotion: the offer push threw — the offer stands");
    return 0;
  }
}

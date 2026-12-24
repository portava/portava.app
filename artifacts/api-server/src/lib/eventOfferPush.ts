/**
 * The push of a waitlist offer ("A spot opened up!"), sent without the router. One function for every
 * path that makes an offer: the routes (promoteNextWaitlisted in routes/events.ts) and both paths of
 * the sweeper, which used to send none (47-item check, D33-4).
 *
 * Call it only AFTER the claim succeeded and the in-app notice was attempted. It never throws: the
 * claim is the record, and the event screen shows the offer.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { whoMayHearOfEvent } from "./eventViewAccess.js"; import { logger } from "./logger.js";
import { everyPushAddressOf, offerEventStands } from "./pushRetrySafety.js"; import { tr, type ServerLocale } from "../i18n/index.js";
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

/**
 * Whether the holder's offer is still the one this push announces (47-item check, D33-10): pushes go out one after
 * another and one can hang for many seconds, and an offer declined, accepted or withdrawn meanwhile used to be
 * announced all the same. The row must still carry an offer that has not run out, and, where the caller knows which
 * offer it made, that very one (the same expiry time). Unreadable is "unknown".
 */
export async function offerStillStands(db: SupabaseClient, eventId: string, userId: string, offerExpiresAt: string | undefined, nowMs: number): Promise<boolean | "unknown"> {
  const { data, error } = await db.from("event_waitlist").select("offer_expires_at").eq("event_id", eventId).eq("user_id", userId).maybeSingle();
  if (error) return "unknown";
  const stored = Date.parse(String((data as { offer_expires_at?: unknown } | null)?.offer_expires_at ?? ""));
  if (!Number.isFinite(stored) || stored <= nowMs) return false;
  const made = offerExpiresAt === undefined ? NaN : Date.parse(offerExpiresAt);
  return Number.isFinite(made) ? made === stored : true;
}

/** Returns the number of messages handed to the provider. `offerExpiresAt`: the offer the caller just made. `locale`: the holder's, where the caller has read it. */
export async function pushWaitlistOffer(db: SupabaseClient, eventId: string, userId: string, log: Log = logger, offerExpiresAt?: string, locale?: ServerLocale): Promise<number> {
  try {
    // D33-9: the sweeper offers a freed seat without looking at the event, so an offer can be made for an event that is
    // cancelled, not open any more, or already started. Nothing is announced on the phone for those. Unreadable: no push.
    const event = await db.from("events").select("state, starts_at").eq("id", eventId).maybeSingle();
    if (event.error) { log.warn({ err: event.error, eventId, userId }, "waitlist promotion: the event could not be read — the offer stands, its push was not sent"); return 0; }
    if (!offerEventStands(event.data as { state?: unknown; starts_at?: unknown } | null, Date.now())) {
      log.warn({ eventId, userId, state: (event.data as { state?: unknown } | null)?.state ?? null }, "waitlist promotion: the event takes nobody any more or has started — no offer push");
      return 0;
    }
    const { data: profile, error: profileErr } = await db.from("profiles").select("expo_push_token").eq("id", userId).maybeSingle();
    // (The owner check below reads profiles as well, so with profiles unreadable it usually fails too and nothing is pushed.)
    if (profileErr) log.warn({ err: profileErr, eventId, userId }, "waitlist promotion: push token unreadable — the offer stands; its push needs the device registry and the owner check");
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
    if (!(await whoMayHearOfEvent(db, eventId, [userId])).has(userId)) { log.warn({ eventId, userId }, "waitlist promotion: the holder may not hear of the event any more — no offer push"); return 0; } // unreadable throws: no push
    // D33-10: the last read before the send. Unreadable: no push; the in-app notice and the event screen tell them.
    const stands = await offerStillStands(db, eventId, userId, offerExpiresAt, Date.now());
    if (stands !== true) {
      log.warn({ eventId, userId, offer: stands === false ? "gone or replaced" : "unreadable" }, "waitlist promotion: the offer is no longer the one made, or could not be read — no offer push");
      return 0;
    }
    const result = await sendPushWithRetry(db, { userId, tokens, locale },
      { title: (l) => tr(l, "eventNotices.spotOpenedTitle"), body: (l) => tr(l, "eventNotices.spotOpenedBody"), data: { type: "event_waitlist_offer", eventId, actionUrl: `/event/${eventId}` } },
      OFFER_PUSH_ABOUT);
    return result.sent;
  } catch (err) {
    log.warn({ err, eventId, userId }, "waitlist promotion: the offer push threw — the offer stands");
    return 0;
  }
}

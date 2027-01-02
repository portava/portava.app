/**
 * Ending a trip, or a person's place on it, does not touch a Trail payment they started. The trip
 * action goes ahead, and each payer is told that the payment is still pending and may complete.
 *
 * Every payer gets a notice in the app, which stays there whatever happens to the push: the person
 * acting too, whose app may be too old to read the response header they hear it in (a header, because
 * deleting a trip has no body). Everyone else also gets a push. A payer's payment is never mentioned
 * to anybody but that payer.
 *
 * Once for each payer. The payment keeps that its payer was told (4395), so a repeated request tells
 * only whoever was missed, and so does the release sweep, which runs every minute: the notice could
 * not be stored, the process stopped in between, or the place ended in some other way.
 *
 * The sweep also tells payers what became of a shared fare without their doing (tellFareNews): they paid
 * and somebody else's share cannot follow, their hold will not be charged, or it can be now and could not before.
 */
import type { Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../../../lib/logger.js";
import { fareNewsTold, farePayerTold, pendingFarePayers, untoldFareNews, untoldFarePayers, type FareNews, type PendingPayer } from "../../../services/payments/trailFareAuthority.js";
import { NotificationService, type NotificationRow } from "../../../services/notifications/NotificationService.js";
import { sendTripPush } from "./tripPush.js";

/** `pending`: theirs may still complete. `unknown`: it could not be checked. Absent: nothing to say. */
export const TRAIL_PAYMENT_HEADER = "X-Trail-Payment";

const EVENT = "trip.payment_pending";
/** The notice and the push. The app opens the payments themselves, which stay readable without the trip. An older app opens the trip. */
const wording = (tripId: string, tripTitle?: string | null) => ({
  title: "Trail payment still pending",
  body: `Your payment for ${tripTitle || "a trip"} may still go through. It was not cancelled or refunded.`,
  actionUrl: `/trip/${tripId}?show=payments`,
});

/** Stores the notice of each payer who was not told. Returns the push for all but `acting`, who is told directly. */
async function storeNotices(db: SupabaseClient, tripId: string, payers: PendingPayer[], acting?: string): Promise<() => Promise<void>> {
  const push = new Map<string, NotificationRow | null>();
  const { data: trip, error } = await db.from("trips").select("title").eq("id", tripId).maybeSingle();
  if (error) logger.warn({ err: error, tripId }, "Trail payment notice: the trip's title could not be read");
  const said = wording(tripId, (trip as { title?: string } | null)?.title), notices = new NotificationService(db);
  await Promise.all(payers.filter((due) => !due.told).map(async ({ payer: userId, since }) => {
    /** Theirs is there already: stored by another process, or before one stopped. Only known with 4395. */
    const kept = async () => since ? !!(await db.from("notifications").select("id").eq("user_id", userId).eq("event_type", EVENT).eq("source_id", tripId).gte("created_at", since).limit(1)).data?.length : false;
    const before = await kept();
    // Neither the notice's trip nor its source is "trips": that would withhold it, or its repeated push, from a person
    // whose place on the trip ended, who is one of those to tell.
    const stored = before ? null : await notices.createDetailed({ userId, eventType: EVENT, category: "trips", priority: "important", channels: ["in_app", "push"],
      ...said, sourceType: "trail_payment", sourceId: tripId, essential: true,
      // An earlier notice is about another payment, also when it is only minutes old.
      ...(since ? { dedupNotBefore: since } : {}) }).catch((err: unknown) => ({ row: null, refusal: "insert_failed" as const, err }));
    const there = before || !!stored?.row || await kept();
    if (stored && !stored.row && !there && (since || stored.refusal !== "duplicate")) logger.error({ ...stored, tripId }, "Trail payment notice not stored");
    // Not stored: the sweep tries again, and the push goes with the notice. Before 4395 nothing tries again, so the push is all there is.
    if (userId !== acting && (stored?.row || (!since && stored?.refusal !== "duplicate"))) push.set(userId, stored?.row ?? null);
    if (since && there) await farePayerTold(tripId, userId).catch((err: unknown) => logger.warn({ err, tripId }, "Trail payment notice stored and not marked"));
  }));
  return async () => {
    if (!push.size) return;
    try {
      const { data: profiles, error: unread } = await db.from("profiles").select("id, expo_push_token").in("id", [...push.keys()]);
      if (unread) throw unread;
      await Promise.all((profiles ?? []).map((p: any) => {
        const notice = push.get(p.id);
        return sendTripPush(db, { userId: p.id as string, tokens: [p.expo_push_token] }, {
          title: said.title, body: said.body,
          data: { type: "trail_payment_pending", tripId, actionUrl: said.actionUrl, ...(notice ? { notificationId: notice.id } : {}) },
        });
      }));
    } catch (err) { logger.warn({ err, tripId }, "Trail payment push not sent"); }
  };
}

/** Stores first, so that the notice is there when the answer is. A failure here never undoes what ended the trip. */
async function tell(db: SupabaseClient, tripId: string, payers: PendingPayer[], acting?: string): Promise<void> {
  if (payers.every((due) => due.told)) return;
  try { void (await storeNotices(db, tripId, payers, acting))(); }
  catch (err) { logger.error({ err, tripId }, "Trail payment notices not stored"); }
}

async function pendingPayers(tripId: string, person: string) {
  const pending = await pendingFarePayers(tripId, person);
  if (!pending) logger.warn({ tripId }, "Trail payments of an ended trip or place could not be read");
  else if (!pending.complete) logger.warn({ tripId }, "Trail payments of the trip's other payers cannot be looked up before 4395");
  return pending;
}

/** For the sweep: whoever a request has not told. */
export async function tellMissedPayers(db: SupabaseClient): Promise<void> {
  const trips = new Map<string, PendingPayer[]>();
  for (const { trip, ...due } of await untoldFarePayers()) trips.set(trip, [...trips.get(trip) ?? [], due]);
  for (const [tripId, payers] of trips) await tell(db, tripId, payers);
}

const NEWS_EVENT = "trip.shared_payment";
/** Who else it was is never said. Nothing is called refunded or released here: the payment's own page says what is. */
const NEWS: Record<FareNews["news"], (trip: string) => { title: string; body: string }> = {
  others_unpaid: (trip) => ({ title: "A shared Trail fare was not fully paid", body: `You paid your share for ${trip}, but somebody else's share can't be paid any more. Your money has not been fully refunded. Our support team has this on its list.` }),
  hold_ended: (trip) => ({ title: "Your Trail hold has ended", body: `The hold for your fare on ${trip} ended before it was charged. You were not charged. Booking this now takes new fares.` }),
  share_ended: (trip) => ({ title: "A shared Trail fare can't go ahead", body: `Somebody else's share of a fare for ${trip} has ended, so yours won't be charged. The hold may still be there. You can release it in your payments.` }),
  released: (trip) => ({ title: "Your Trail payment was cancelled", body: `Your payment for ${trip} was cancelled. You were not charged for it. Paying for this now takes new fares.` }),
  ready: (trip) => ({ title: "You can pay your Trail fare now", body: `Your share of a fare for ${trip} is on hold, and nothing stands in the way of paying it any more. You won't be charged until you confirm it in your payments.` }),
  time_over: (trip) => ({ title: "The time to pay a shared Trail fare is over", body: `Not everybody's share for ${trip} was paid in time, so yours won't be charged. The hold may still be there. You can release it in your payments.` }),
};
/** For the sweep. Each thing once for each payment: it is marked after the notice is stored, and a notice that is there already is not stored again. */
export async function tellFareNews(db: SupabaseClient): Promise<void> {
  const notices = new NotificationService(db);
  for (const { instruction, trip: tripId, payer: userId, news } of await untoldFareNews()) {
    try {
      const { data: trip } = await db.from("trips").select("title").eq("id", tripId).maybeSingle();
      const said = { ...NEWS[news]((trip as { title?: string } | null)?.title || "a trip"), actionUrl: `/trip/${tripId}?show=payments` }, sourceId = `${instruction}:${news}`;
      const kept = async () => !!(await db.from("notifications").select("id").eq("user_id", userId).eq("event_type", NEWS_EVENT).eq("source_id", sourceId).limit(1)).data?.length;
      const before = await kept();
      const stored = before ? null : await notices.createDetailed({ userId, eventType: NEWS_EVENT, category: "trips", priority: "important", channels: ["in_app", "push"],
        ...said, sourceType: "trail_payment", sourceId, essential: true });
      if (!before && !stored?.row && !(await kept())) { logger.error({ refusal: stored?.refusal, tripId }, "Trail payment news not stored"); continue; }
      await fareNewsTold(instruction, news);
      if (!stored?.row) continue;
      const { data: profile } = await db.from("profiles").select("expo_push_token").eq("id", userId).maybeSingle();
      await sendTripPush(db, { userId, tokens: [(profile as any)?.expo_push_token] }, { title: said.title, body: said.body,
        data: { type: "trail_payment_pending", tripId, actionUrl: said.actionUrl, notificationId: stored.row.id } });
    } catch (err) { logger.warn({ err, tripId }, "Trail payment news not told"); }
  }
}

/** After the owner cancelled, archived or deleted a trip. `repeated`: it had already ended. Before 4395 nobody is notified again then. */
export async function tellTripEnded(res: Response, db: SupabaseClient, tripId: string, actorId: string, repeated = false): Promise<void> {
  const pending = await pendingPayers(tripId, actorId);
  if (!pending || pending.payers.some((due) => due.payer === actorId)) {
    res.setHeader(TRAIL_PAYMENT_HEADER, pending ? "pending" : "unknown");
    res.appendHeader("Access-Control-Expose-Headers", TRAIL_PAYMENT_HEADER); // a browser build may read it
  }
  if (pending && !(repeated && !pending.complete)) await tell(db, tripId, pending.payers, actorId);
}

/** After a trip was edited. Both edit routes can also cancel or archive it. */
export async function tellIfEnded(res: Response, db: SupabaseClient, tripId: string, actorId: string, before: unknown, after: unknown): Promise<void> {
  if (after !== before && (after === "cancelled" || after === "archived")) await tellTripEnded(res, db, tripId, actorId);
}

/** After somebody's place on a trip ended. Only they are told. */
export async function tellMemberLeft(db: SupabaseClient, tripId: string, memberId: string): Promise<void> {
  await tell(db, tripId, (await pendingPayers(tripId, memberId))?.payers.filter((due) => due.payer === memberId) ?? []);
}

/** After somebody left a trip themself. The answer says it at once, and the notice stays: their app may be too old to read the answer. */
export async function tellOwnDeparture(res: Response, db: SupabaseClient, tripId: string, personId: string): Promise<void> {
  const own = (await pendingPayers(tripId, personId))?.payers.filter((due) => due.payer === personId);
  if (!own || own.length) {
    res.setHeader(TRAIL_PAYMENT_HEADER, own ? "pending" : "unknown");
    res.appendHeader("Access-Control-Expose-Headers", TRAIL_PAYMENT_HEADER);
  }
  if (own) await tell(db, tripId, own, personId);
}

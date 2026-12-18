/**
 * Ending a trip, or a person's place on it, does not touch a Trail payment they started. The trip
 * action goes ahead, and each payer is told that the payment is still pending and may complete.
 *
 * Every payer gets a notice in the app, which stays there whatever happens to the push: the person
 * acting too, whose app may be too old to read the response header they hear it in (a header, because
 * deleting a trip has no body). Everyone else also gets a push. A payer's payment is never mentioned
 * to anybody but that payer.
 */
import type { Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../../../lib/logger.js";
import { pendingFarePayers } from "../../../services/payments/trailFareAuthority.js";
import { NotificationService, type NotificationRow } from "../../../services/notifications/NotificationService.js";
import { sendTripPush } from "./tripPush.js";

/** `pending`: theirs may still complete. `unknown`: it could not be checked. Absent: nothing to say. */
export const TRAIL_PAYMENT_HEADER = "X-Trail-Payment";

/** The notice and the push. The app opens the payments themselves, which stay readable without the trip. An older app opens the trip. */
const wording = (tripId: string, tripTitle?: string | null) => ({
  title: "Trail payment still pending",
  body: `Your payment for ${tripTitle || "a trip"} may still go through. It was not cancelled or refunded.`,
  actionUrl: `/trip/${tripId}?show=payments`,
});

/** Stores each payer's notice. Returns the push for all but `acting`, who is told directly. */
async function storeNotices(db: SupabaseClient, tripId: string, payers: string[], acting?: string): Promise<() => Promise<void>> {
  const told = new Map<string, NotificationRow | null>();
  const { data: trip, error } = await db.from("trips").select("title").eq("id", tripId).maybeSingle();
  if (error) logger.warn({ err: error, tripId }, "Trail payment notice: the trip's title could not be read");
  const said = wording(tripId, (trip as { title?: string } | null)?.title), notices = new NotificationService(db);
  await Promise.all(payers.map(async (userId) => {
    // Not passed as the notice's trip: that would withhold it from a removed member, who is one of those to tell.
    const stored = await notices.createDetailed({ userId, eventType: "trip.payment_pending", category: "trips", priority: "important", channels: ["in_app", "push"],
      ...said, sourceType: "trips", sourceId: tripId, essential: true }).catch((err: unknown) => ({ row: null, refusal: "insert_failed" as const, err }));
    if (!stored.row && stored.refusal !== "duplicate") logger.error({ ...stored, tripId }, "Trail payment notice not stored");
    // Told a moment ago already: no second push. Not stored: the push is all there is.
    if (userId !== acting && (stored.row || stored.refusal !== "duplicate")) told.set(userId, stored.row);
  }));
  return async () => {
    if (!told.size) return;
    try {
      const { data: profiles, error: unread } = await db.from("profiles").select("id, expo_push_token").in("id", [...told.keys()]);
      if (unread) throw unread;
      await Promise.all((profiles ?? []).map((p: any) => {
        const notice = told.get(p.id);
        return sendTripPush(db, { userId: p.id as string, tokens: [p.expo_push_token] }, {
          title: said.title, body: said.body,
          data: { type: "trail_payment_pending", tripId, actionUrl: said.actionUrl, ...(notice ? { notificationId: notice.id } : {}) },
        });
      }));
    } catch (err) { logger.warn({ err, tripId }, "Trail payment push not sent"); }
  };
}

/** Stores first, so that the notice is there when the answer is. A failure here never undoes what ended the trip. */
async function tell(db: SupabaseClient, tripId: string, payers: string[], acting?: string): Promise<void> {
  if (!payers.length) return;
  try { void (await storeNotices(db, tripId, payers, acting))(); }
  catch (err) { logger.error({ err, tripId }, "Trail payment notices not stored"); }
}

async function pendingPayers(tripId: string, person: string) {
  const pending = await pendingFarePayers(tripId, person);
  if (!pending) logger.warn({ tripId }, "Trail payments of an ended trip or place could not be read");
  else if (!pending.complete) logger.warn({ tripId }, "Trail payments of the trip's other payers cannot be looked up before 4395");
  return pending;
}

/** After the owner cancelled, archived or deleted a trip. `repeated`: it had already ended, so nobody is notified again. */
export async function tellTripEnded(res: Response, db: SupabaseClient, tripId: string, actorId: string, repeated = false): Promise<void> {
  const pending = await pendingPayers(tripId, actorId);
  if (!pending || pending.payers.has(actorId)) {
    res.setHeader(TRAIL_PAYMENT_HEADER, pending ? "pending" : "unknown");
    res.appendHeader("Access-Control-Expose-Headers", TRAIL_PAYMENT_HEADER); // a browser build may read it
  }
  if (pending && !repeated) await tell(db, tripId, [...pending.payers], actorId);
}

/** After a trip was edited. Both edit routes can also cancel or archive it. */
export async function tellIfEnded(res: Response, db: SupabaseClient, tripId: string, actorId: string, before: unknown, after: unknown): Promise<void> {
  if (after !== before && (after === "cancelled" || after === "archived")) await tellTripEnded(res, db, tripId, actorId);
}

/** After somebody's place on a trip ended. Only they are told. */
export async function tellMemberLeft(db: SupabaseClient, tripId: string, memberId: string): Promise<void> {
  if ((await pendingPayers(tripId, memberId))?.payers.has(memberId)) await tell(db, tripId, [memberId]);
}

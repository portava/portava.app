/**
 * Ending a trip, or a person's place on it, does not touch a Trail payment they started. The trip
 * action goes ahead, and each payer is told that the payment is still pending and may complete.
 *
 * The person acting hears it in a response header, because deleting a trip has no body. Everyone
 * else hears it in a push. A payer's payment is never mentioned to anybody but that payer.
 */
import type { Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../../../lib/logger.js";
import { pendingFarePayers } from "../../../services/payments/trailFareAuthority.js";
import { sendTripPush } from "./tripPush.js";

/** `pending`: theirs may still complete. `unknown`: it could not be checked. Absent: nothing to say. */
export const TRAIL_PAYMENT_HEADER = "X-Trail-Payment";

async function pushPending(db: SupabaseClient, tripId: string, payers: string[]): Promise<void> {
  if (!payers.length) return;
  try {
    const [{ data: trip }, { data: profiles }] = await Promise.all([
      db.from("trips").select("title").eq("id", tripId).maybeSingle(),
      db.from("profiles").select("id, expo_push_token").in("id", payers),
    ]);
    await sendTripPush(db, (profiles ?? []).map((p: any) => ({ userId: p.id as string, tokens: [p.expo_push_token] })), {
      title: "Trail payment still pending",
      body: `Your payment for ${(trip as any)?.title ?? "a trip"} may still go through. It was not cancelled or refunded.`,
      data: { type: "trail_payment_pending", tripId },
    });
  } catch (err) { logger.warn({ err, tripId }, "Trail payment notice not sent"); }
}

/** After the owner cancelled, archived or deleted a trip. `repeated`: it had already ended, so nobody is pushed again. */
export async function tellTripEnded(res: Response, db: SupabaseClient, tripId: string, actorId: string, repeated = false): Promise<void> {
  const pending = await pendingFarePayers(tripId);
  if (!pending) logger.warn({ tripId }, "Trail payments of an ended trip could not be read");
  if (!pending || pending.has(actorId)) res.setHeader(TRAIL_PAYMENT_HEADER, pending ? "pending" : "unknown");
  if (pending && !repeated) void pushPending(db, tripId, [...pending].filter((id) => id !== actorId));
}

/** After somebody's place on a trip ended. Only they are told. */
export async function tellMemberLeft(db: SupabaseClient, tripId: string, memberId: string): Promise<void> {
  const pending = await pendingFarePayers(tripId);
  if (!pending) logger.warn({ tripId }, "Trail payments of a removed member could not be read");
  if (pending?.has(memberId)) await pushPending(db, tripId, [memberId]);
}

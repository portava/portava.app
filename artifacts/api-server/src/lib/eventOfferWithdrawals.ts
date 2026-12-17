import type { SupabaseClient } from "@supabase/supabase-js";
import { eligibleWithdrawals, WITHDRAWAL_PUSH } from "./eventOfferPushAudience.js";
import { logger } from "./logger.js";
import { registeredTokenOwners } from "./pushRetryQueue.js";
import { sendPushWithRetry } from "./pushWithRetry.js";

type Claim = { notification_id: string; holder: string; outcome: string; queue_since: string };

async function deliver(db: SupabaseClient, eventId: string, claims: Claim[]) {
  const byHolder = new Map(claims.filter(c => c.outcome === "claimed").map(c => [c.holder, c]));
  if (!byHolder.size) return 0;
  const profiles = await db.from("profiles").select("id,expo_push_token", { count: "exact" })
    .in("id", [...byHolder.keys()]);
  if (profiles.error || !Array.isArray(profiles.data) || profiles.count !== profiles.data.length) {
    throw new Error("Incomplete withdrawal destinations");
  }
  const rows = profiles.data.filter(p => byHolder.has(p.id) && p.expo_push_token);
  if (!rows.length) return 0;
  const owners = await registeredTokenOwners(db, rows.map(p => p.expo_push_token));
  const eligible = await eligibleWithdrawals(db, eventId, new Map([...byHolder].map(([id, c]) => [id, c.queue_since])));
  const recipients = rows.filter(p => eligible.has(p.id) && owners.get(p.expo_push_token) === p.id)
    .map(p => ({ userId: p.id, tokens: [p.expo_push_token], notificationId: byHolder.get(p.id)!.notification_id }));
  if (!recipients.length) return 0;
  const result = await sendPushWithRetry(db, recipients, {
    title: "Spot no longer available",
    body: "The host reduced the number of spots. You keep your place on the waitlist.",
    data: { type: WITHDRAWAL_PUSH, eventId, actionUrl: "/event/" + eventId },
  });
  return result.sent;
}

// Run after the capacity cycle, including a raise that may issue a fresh
// offer. A claim records exclusive dispatch rights, never proof of delivery.
export async function pushOfferWithdrawals(db: SupabaseClient, eventId: string): Promise<number> {
  let sent = 0;
  try {
    for (;;) {
      const { data, error } = await db.rpc("event_claim_offer_withdrawal_pushes", { p_event: eventId });
      if (error?.code === "PGRST202") break; // Rolling upgrade before 4364
      if (error || !Array.isArray(data)) throw new Error("Withdrawal claim failed");
      sent += await deliver(db, eventId, data);
      if (data.length < 64) break;
    }
  } catch {
    logger.warn("Event capacity saved. Withdrawal push processing incomplete.");
  }
  return sent;
}

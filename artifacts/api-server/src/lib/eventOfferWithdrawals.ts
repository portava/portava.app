import type { SupabaseClient } from "@supabase/supabase-js";
import { eligibleWithdrawals, WITHDRAWAL_PUSH } from "./eventOfferPushAudience.js";
import { logger } from "./logger.js";
import { registeredTokenOwners } from "./pushRetryQueue.js";
import { deviceAddressesOf } from "./pushRetrySafety.js";
import { sendPushWithRetry } from "./pushWithRetry.js"; import { tr } from "../i18n/index.js";

type Claim = { notification_id: string; holder: string; outcome: string; queue_since: string };

async function deliver(db: SupabaseClient, eventId: string, claims: Claim[]) {
  const byHolder = new Map(claims.filter(c => c.outcome === "claimed").map(c => [c.holder, c]));
  if (!byHolder.size) return 0;
  const profiles = await db.from("profiles").select("id,expo_push_token", { count: "exact" })
    .in("id", [...byHolder.keys()]);
  if (profiles.error || !Array.isArray(profiles.data) || profiles.count !== profiles.data.length) {
    throw new Error("Incomplete withdrawal destinations");
  }
  // Every phone of a holder, not only the last one to register (47-item check, D33-2). An unreadable registry sends
  // nothing, as an unreadable profile does: the owner check below needs the same table (D33-7).
  const devices = await deviceAddressesOf(db, [...byHolder.keys()]);
  if (!devices) throw new Error("Incomplete withdrawal destinations");
  const rows = profiles.data.filter(p => byHolder.has(p.id))
    .map(p => ({ id: p.id as string, tokens: [...new Set([...(devices?.get(p.id) ?? []), p.expo_push_token].filter((t): t is string => typeof t === "string" && t.length > 0))] }))
    .filter(p => p.tokens.length);
  if (!rows.length) return 0;
  const owners = await registeredTokenOwners(db, [...new Set(rows.flatMap(p => p.tokens))]);
  const eligible = await eligibleWithdrawals(db, eventId, new Map([...byHolder].map(([id, c]) => [id, c.queue_since])));
  // Each address must still be registered to the holder.
  const recipients = rows.filter(p => eligible.has(p.id))
    .map(p => ({ userId: p.id, tokens: p.tokens.filter(t => owners.get(t) === p.id), notificationId: byHolder.get(p.id)!.notification_id }))
    .filter(r => r.tokens.length);
  if (!recipients.length) return 0;
  const result = await sendPushWithRetry(db, recipients, {
    title: (l) => tr(l, "eventNotices.spotWithdrawnTitle"),
    body: (l) => tr(l, "eventNotices.spotWithdrawnBody"),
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

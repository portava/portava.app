import type { SupabaseClient } from "@supabase/supabase-js";
import { NotificationPreferenceService } from "../services/notifications/NotificationPreferenceService.js";
import { whoMayHearOfEvent } from "./eventViewAccess.js";

export const WITHDRAWAL_PUSH = "event_waitlist_offer_withdrawn";

// Check after token resolution and again on delayed retries. Only a complete
// preference read can distinguish default preferences from a missing mute.
export async function eligibleWithdrawals(db: SupabaseClient, eventId: string, holders: Map<string, string | undefined>) {
  const ids = [...holders.keys()];
  const service = new NotificationPreferenceService(db);
  const [prefs, overrides, rows, mayHear] = await Promise.all([
    service.getPreferencesForUsers(ids, true),
    service.getCategoryPreferenceForUsers(ids, "plans", true),
    db.from("event_waitlist").select("user_id,created_at,offer_expires_at", { count: "exact" })
      .eq("event_id", eventId).in("user_id", ids),
    whoMayHearOfEvent(db, eventId, ids), // not across a block with the host, nor out of its circle or trip; unreadable throws, as the rest
  ]);
  if (rows.error || !Array.isArray(rows.data) || rows.count !== rows.data.length) {
    throw new Error("Incomplete waitlist");
  }
  const allowed = new Set<string>();
  for (const row of rows.data) {
    const id = row.user_id;
    const pref = prefs.get(id);
    if (!pref || row.offer_expires_at !== null || !holders.has(id) || !mayHear.has(id)) continue;
    const joined = holders.get(id);
    if (joined && joined !== row.created_at) continue;
    if (service.filterChannels(["push"], pref, overrides.get(id), "normal", "plans").length) allowed.add(id);
  }
  return allowed;
}

export async function isCurrentWithdrawalRetry(db: SupabaseClient, eventId: string, userId: string, noticeId: string | null) {
  if (!eventId || !noticeId) return false;
  const [notice, event] = await Promise.all([
    db.from("notifications").select("id,metadata,read_at,dismissed_at,expires_at")
      .eq("user_id", userId).eq("source_type", "event").eq("source_id", eventId)
      .eq("event_type", "event.waitlist_offer_withdrawn").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("events").select("state,starts_at").eq("id", eventId).maybeSingle(),
  ]);
  if (notice.error || event.error) throw new Error("Withdrawal status unavailable");
  const n = notice.data;
  const e = event.data;
  if (!n || n.id !== noticeId || n.metadata?.push !== "claimed" || !n.metadata.queueCreatedAt ||
      n.read_at || n.dismissed_at || (n.expires_at && Date.parse(n.expires_at) <= Date.now()) ||
      !e || !["open", "full", "waitlist"].includes(e.state) || (e.starts_at && Date.parse(e.starts_at) <= Date.now())) return false;
  return (await eligibleWithdrawals(db, eventId, new Map([[userId, n.metadata.queueCreatedAt]]))).has(userId);
}

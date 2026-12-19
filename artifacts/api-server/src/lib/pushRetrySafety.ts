/**
 * What a late push retry reads again before it sends, beyond the notice's own
 * state and the shared audience check. A retry can run up to an hour after the
 * first dispatch, and the facts a first dispatch read once can have changed.
 *
 * Every reader here either answers or throws `RetryCheckUnreadable`; the
 * worker then puts the row back without sending and without using an attempt.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** A read that failed before anything was sent. The row goes back without using up an attempt. */
export class RetryCheckUnreadable extends Error {}

export interface RetryNotice {
  id?: string;
  created_at?: string | null;
  user_id: string; actor_id?: string | null; category?: string | null; event_type?: string | null;
  source_type?: string | null; source_id?: string | null;
  dismissed_at?: string | null; expires_at?: string | null;
}

/** `sourceType` of a conversation's help request (SAFETY_NOTIFICATION_SOURCE in safetyNotifications.ts; a test pins that they agree). */
export const THREAD_SAFETY_SOURCE = "thread_safety_alert";
/** `sourceType` of every Safe Return alert (createAndRoute in SafeReturnNotificationService.ts). */
export const SAFE_RETURN_SOURCE = "safe_return_session";
const SAFE_RETURN_PLACE_EVENT = "safe_return.trusted_circle_alert";

/**
 * The addresses a first dispatch would use for this person now: every device
 * row plus the legacy profile copy. A safety retry sends to these, so a phone
 * that registered a new address after the first attempt is still reached.
 */
export async function currentPushAddresses(db: SupabaseClient, userId: string): Promise<string[]> {
  const [devices, profile] = await Promise.all([
    db.from("notification_devices").select("push_token").eq("user_id", userId),
    db.from("profiles").select("expo_push_token").eq("id", userId).maybeSingle(),
  ]);
  if (devices.error || !Array.isArray(devices.data)) throw new RetryCheckUnreadable("push retry: device registry unreadable");
  const found = devices.data.map((d: { push_token?: unknown }) => d.push_token);
  // As in the router: the legacy copy only matters when the device rows gave nothing.
  if (profile.error && found.length === 0) throw new RetryCheckUnreadable("push retry: profile address unreadable");
  found.push((profile.data as { expo_push_token?: unknown } | null)?.expo_push_token);
  return [...new Set(found.filter((t): t is string => typeof t === "string" && t.length > 0))];
}

/** The help request itself (SAFETY_ALERT_EVENT in safetyNotifications.ts; a test pins that they agree). The ALL CLEAR is a different event. */
export const THREAD_HELP_REQUEST_EVENT = "telegraph.sos";

/**
 * A safety signal in a conversation goes to its active members, and a help
 * request never to a member who archived the conversation (the ALL CLEAR still
 * does). This is the producer's own read (`user_id, archived_at` of the rows
 * with `left_at` null, safetyNotifications.ts), asked again for one recipient,
 * so somebody who left or archived since the first attempt is not told by a
 * retry. Null when the notice is not such a signal or the recipient may still
 * be told; otherwise the reason. Unreadable throws: nothing is sent, as with
 * the block check.
 */
export async function leftTheConversation(db: SupabaseClient, notice: RetryNotice): Promise<string | null> {
  if (notice.source_type !== THREAD_SAFETY_SOURCE || !notice.source_id) return null;
  const { data, error } = await db.from("message_thread_members").select("user_id, archived_at")
    .eq("thread_id", notice.source_id).eq("user_id", notice.user_id).is("left_at", null);
  if (error || !Array.isArray(data)) throw new RetryCheckUnreadable("push retry: conversation membership unreadable");
  if (data.length === 0) return "recipient has left the conversation";
  const archived = (data as Array<{ archived_at?: unknown }>).some((row) => row?.archived_at != null);
  return archived && notice.event_type === THREAD_HELP_REQUEST_EVENT ? "recipient has archived the conversation" : null;
}

/**
 * A Safe Return alert names where the traveller was. A first dispatch leaves
 * the place out for a recipient the traveller has blocked, or who blocked the
 * traveller. A retry sends text that was written before; this returns the text
 * a first dispatch would write now, or null to keep what was queued. The alert
 * still goes out either way, as it does on a first dispatch.
 */
export async function safeReturnTextNow(db: SupabaseClient, notice: RetryNotice): Promise<{ title: string; body: string } | null> {
  if (notice.source_type !== SAFE_RETURN_SOURCE || notice.event_type !== SAFE_RETURN_PLACE_EVENT || !notice.source_id) return null;
  const { safeReturnAlertWithoutPlace } = await import("../services/safeReturn/SafeReturnNotificationService.js");
  return safeReturnAlertWithoutPlace(db, notice.source_id, notice.user_id);
}

/**
 * NOT DECIDED, AND OFF. A safety alert can stop being true while its retry
 * waits: the traveller checks in, or ALL CLEAR is posted in the conversation.
 * Today the retry still goes out, also after the ALL CLEAR. `true` would end
 * such a retry; an alert whose state cannot be read is still sent. This is the
 * one place that decides it.
 */
export const END_SAFETY_RETRY_WHEN_NO_LONGER_TRUE = true; // owner decision I, 2026-12-18
let endWhenNoLongerTrue: boolean = END_SAFETY_RETRY_WHEN_NO_LONGER_TRUE;
/** @internal Only call from tests. Pass null to restore the setting. */
export function _setTestEndWhenNoLongerTrue(on: boolean | null): void { endWhenNoLongerTrue = on ?? END_SAFETY_RETRY_WHEN_NO_LONGER_TRUE; }

/** The reason to end the retry, or null to send. Never throws: unreadable means send. */
export async function alertNoLongerTrue(db: SupabaseClient, notice: RetryNotice): Promise<string | null> {
  if (!endWhenNoLongerTrue || !notice.source_id) return null;
  try {
    if (notice.source_type === SAFE_RETURN_SOURCE) {
      const { data, error } = await db.from("safe_return_sessions").select("status").eq("id", notice.source_id).maybeSingle();
      if (error) return null;
      return ["safe", "cancelled"].includes(String((data as { status?: unknown } | null)?.status)) ? "the traveller has checked in since" : null;
    }
    if (notice.source_type === THREAD_SAFETY_SOURCE && notice.created_at) {
      const { data, error } = await db.from("notifications").select("id")
        .eq("user_id", notice.user_id).eq("event_type", "telegraph.safety_all_clear")
        .eq("source_id", notice.source_id).gt("created_at", notice.created_at).limit(1);
      if (error || !Array.isArray(data)) return null;
      return data.length > 0 ? "ALL CLEAR was posted since" : null;
    }
  } catch { /* unreadable: send */ }
  return null;
}

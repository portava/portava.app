/**
 * pushDeviceRemoval — let a phone finish removing its own push registration
 * after it has signed out (47-item check, D38-1; owner decision of 2026-12-22:
 * "Also implement client-side push deregistration on sign-out as a secondary
 * safeguard").
 *
 * DELETE /me/devices/:id needs the outgoing account's session. When that call
 * fails or times out at sign-out, the session is gone and the app has nothing
 * to ask with. So a registration answers with a removal key, the app keeps it
 * on the phone, and POST /devices/:id/unregister accepts it without a session.
 *
 * The key is not stored. It is an HMAC over the registration row's id, owner
 * and `last_used_at`, under a secret derived from the service role key (never
 * the raw key; the same way lib/telegraphBroadcast.ts derives its own). A new
 * registration of the same row writes a new `last_used_at`, so an older key no
 * longer matches: a removal left over from an earlier sign-out cannot remove
 * the registration of a later sign-in. The key can do one thing, remove that
 * one registration.
 *
 * The first line of defence is the server's own check (lib/pushSessionGate.ts).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

const KEY_CONTEXT = "push-device-removal:v1";

function removalSecret(): string | null {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return serviceKey ? createHmac("sha256", serviceKey).update(KEY_CONTEXT).digest("hex") : null;
}

export interface RegistrationIdentity { id: unknown; user_id: unknown; last_used_at: unknown }

/** The removal key of this registration, or null when it cannot be made (no service key, or the row is incomplete). */
export function pushRemovalKey(row: RegistrationIdentity): string | null {
  const secret = removalSecret();
  const at = typeof row.last_used_at === "string" ? Date.parse(row.last_used_at) : NaN;
  if (!secret || typeof row.id !== "string" || !row.id || typeof row.user_id !== "string" || !row.user_id || !Number.isFinite(at)) return null;
  return createHmac("sha256", secret).update(`${row.id}|${row.user_id}|${at}`).digest("hex");
}

export function pushRemovalKeyMatches(row: RegistrationIdentity, presented: unknown): boolean {
  const expected = pushRemovalKey(row);
  if (!expected || typeof presented !== "string" || presented.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(presented));
}

/**
 * Remove the registration `id` for a caller that holds its removal key. As DELETE /me/devices/:id: the owner's copies
 * of the address first, then the row, and the row only as it was read.
 *   "removed"      the row and the copies are gone
 *   "absent"       there is no such row (already removed, or never there): nothing to do, and not an error
 *   "refused"      the key does not belong to the row as it is now
 *   "unavailable"  a read or write failed; the caller may try again
 */
export async function removeRegistrationByKey(sc: SupabaseClient, id: string, presented: unknown): Promise<"removed" | "absent" | "refused" | "unavailable"> {
  try {
    const { data: row, error } = await sc.from("notification_devices").select("id, user_id, push_token, last_used_at").eq("id", id).maybeSingle();
    if (error) return "unavailable";
    if (!row) return "absent";
    const device = row as { id: string; user_id: string; push_token: string; last_used_at: string };
    if (!pushRemovalKeyMatches(device, presented)) return "refused";
    const { error: legacyError } = await sc.from("profiles").update({ expo_push_token: null }).eq("id", device.user_id).in("expo_push_token", [device.push_token]);
    if (legacyError) return "unavailable";
    const { error: buddyError } = await sc.from("rent_buddy_profiles").update({ expo_push_token: null }).eq("user_id", device.user_id).in("expo_push_token", [device.push_token]);
    if (buddyError) return "unavailable";
    const { data: removed, error: removeError } = await sc.from("notification_devices").delete()
      .eq("id", id).eq("user_id", device.user_id).eq("push_token", device.push_token).eq("last_used_at", device.last_used_at).select("id");
    if (removeError) return "unavailable";
    // Nothing removed: the row was renewed or removed in between. A renewed row is a later sign-in's and is not this key's.
    return Array.isArray(removed) && removed.length ? "removed" : "absent";
  } catch {
    return "unavailable";
  }
}

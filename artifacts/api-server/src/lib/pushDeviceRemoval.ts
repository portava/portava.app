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
 * and `last_used_at`, under a secret derived from the server's session secret
 * (the setting the server requires at start, lib/envValidation.ts; never the
 * raw value, and no database credential is read here). Changing that setting
 * makes outstanding keys useless: such a removal is given up by the app, and
 * the server's own check still leaves the phone out. A new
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
  const base = process.env.SESSION_SECRET;
  return base ? createHmac("sha256", base).update(KEY_CONTEXT).digest("hex") : null;
}

export interface RegistrationIdentity { id: unknown; user_id: unknown; last_used_at: unknown }

/** The removal key of this registration, or null when it cannot be made (no session secret, or the row is incomplete). */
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
 *   "refused"      the key does not belong to the row as it is now, also when the row was renewed while this ran
 *   "unavailable"  a read or write failed; the caller may try again
 *
 * Review N55: a registration renewed between the read and the delete keeps its row (the delete names the instant that
 * was read). The copies cleared for it are put back, and the answer is "refused", not a removal that did not happen.
 */
export async function removeRegistrationByKey(sc: SupabaseClient, id: string, presented: unknown): Promise<"removed" | "absent" | "refused" | "unavailable"> {
  try {
    const { data: row, error } = await sc.from("notification_devices").select("id, user_id, push_token, last_used_at").eq("id", id).maybeSingle();
    if (error) return "unavailable";
    if (!row) return "absent";
    const device = row as { id: string; user_id: string; push_token: string; last_used_at: string };
    if (!pushRemovalKeyMatches(device, presented)) return "refused";
    const { data: legacy, error: legacyError } = await sc.from("profiles").update({ expo_push_token: null }).eq("id", device.user_id).in("expo_push_token", [device.push_token]).select("id");
    if (legacyError) return "unavailable";
    const { data: buddy, error: buddyError } = await sc.from("rent_buddy_profiles").update({ expo_push_token: null }).eq("user_id", device.user_id).in("expo_push_token", [device.push_token]).select("user_id");
    if (buddyError) return "unavailable";
    const { data: removed, error: removeError } = await sc.from("notification_devices").delete()
      .eq("id", id).eq("user_id", device.user_id).eq("push_token", device.push_token).eq("last_used_at", device.last_used_at).select("id");
    if (removeError) return "unavailable";
    if (Array.isArray(removed) && removed.length) return "removed";
    // Nothing removed: the row was renewed or removed in between.
    const { data: still, error: stillError } = await sc.from("notification_devices").select("id").eq("id", id).eq("user_id", device.user_id).eq("push_token", device.push_token).maybeSingle();
    if (stillError) return "unavailable";
    if (!still) return "absent";
    // Renewed: a later sign-in's registration. Give it back the copies this call cleared, where they are still empty.
    if (Array.isArray(legacy) && legacy.length) {
      const { error: e } = await sc.from("profiles").update({ expo_push_token: device.push_token }).eq("id", device.user_id).is("expo_push_token", null);
      if (e) return "unavailable";
    }
    if (Array.isArray(buddy) && buddy.length) {
      const { error: e } = await sc.from("rent_buddy_profiles").update({ expo_push_token: device.push_token }).eq("user_id", device.user_id).is("expo_push_token", null);
      if (e) return "unavailable";
    }
    return "refused";
  } catch {
    return "unavailable";
  }
}

// Review N59. The route that takes a removal key has no session, and the app-wide limit for public routes only
// observes by default. Keys cannot be guessed (HMAC-SHA256), so this bounds load, not guessing: per caller address,
// in this process only (several servers each count for themselves).
export const REMOVALS_PER_MINUTE = 20;
const WINDOW_MS = 60_000, CALLERS_MAX = 10_000;
const callers = new Map<string, { since: number; count: number }>();
/** True when this caller may ask now; otherwise the seconds until it may. */
export function removalAttemptAllowed(caller: string, now: number = Date.now()): true | number {
  const seen = callers.get(caller);
  if (!seen || now - seen.since >= WINDOW_MS) {
    if (callers.size >= CALLERS_MAX) for (const [k, v] of callers) { if (now - v.since >= WINDOW_MS) callers.delete(k); }
    if (callers.size >= CALLERS_MAX) callers.clear();
    callers.set(caller, { since: now, count: 1 });
    return true;
  }
  seen.count += 1;
  return seen.count <= REMOVALS_PER_MINUTE ? true : Math.max(1, Math.ceil((seen.since + WINDOW_MS - now) / 1000));
}
/** @internal tests */
export function _resetRemovalAttempts(): void { callers.clear(); }

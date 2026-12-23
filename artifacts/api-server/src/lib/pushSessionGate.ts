/**
 * pushSessionGate — no push to a phone whose sign-in has ended (47-item check,
 * D38-1; owner decision of 2026-12-22: "The server must stop sending
 * notifications to ended sessions").
 *
 * A push address belongs to an app install, not to a sign-in. When the app
 * signs out it removes its registration (DELETE /me/devices/:id), but that
 * call can fail or never be made, and Supabase Auth ends the session all the
 * same. The registration then stays and the signed-out phone keeps receiving
 * the old account's pushes with their text.
 *
 * So a registration records the Auth session that made it
 * (`notification_devices.auth_session_id`), and before addresses are used the
 * database is asked which of those sessions no longer exist
 * (`auth_sessions_ended`). Their registrations are left out and removed.
 *
 * WHAT IS NOT KNOWN IS KEPT. A registration is only judged when it names a
 * session AND `auth_session_at` equals the row's `last_used_at`. A server from
 * before this change renews `last_used_at` and leaves the session columns as
 * they were, so after it re-registers a phone the two no longer agree and the
 * old session id says nothing about the new registration. Rows without a
 * session (older registrations) are kept as well.
 *
 * NOT INSTALLED CHANGES NOTHING. The two columns and the function come with a
 * migration that is not in this repository yet (draft:
 * docs/qualification/rc-notification-cutover/d38-1-ended-session-draft.sql).
 * Without them every call here answers "nothing ended".
 *
 * A CHECK THAT FAILS FOR ANOTHER REASON also answers "nothing ended", and logs
 * it: an unreadable check is not knowledge that a session ended, and holding
 * every push back while it is unreadable would hold back a help request too.
 * This is recorded as open in the README.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "./logger.js";
import { isMissingColumnError } from "./deviceRevocation.js";
import { sessionIdFromAccessToken } from "./deviceSessionGate.js";

/** How long "not installed" is remembered, so a database without the migration is not asked on every push. */
const NOT_INSTALLED_FOR_MS = 60_000;
let notInstalledUntil = 0;

/** Test seam: forget that the columns or the function were found missing. */
export function _resetPushSessionGate(): void { notInstalledUntil = 0; }

/** PostgREST PGRST202 / Postgres 42883: the function is not in this database yet. */
function isMissingFunctionError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  if (!e) return false;
  const code = String(e.code ?? "");
  return code === "PGRST202" || code === "42883" || /could not find the function|function .* does not exist/i.test(String(e.message ?? ""));
}

interface SessionRow { id?: unknown; user_id?: unknown; push_token?: unknown; last_used_at?: unknown; auth_session_id?: unknown; auth_session_at?: unknown }

const sameInstant = (a: unknown, b: unknown): boolean =>
  typeof a === "string" && typeof b === "string" && Number.isFinite(Date.parse(a)) && Date.parse(a) === Date.parse(b);

/**
 * The push addresses of these people whose registering session has ended, by person. Never throws.
 * The registrations found are removed, with the copies of their address on the person's own profile rows.
 */
export async function endedSessionAddresses(db: SupabaseClient, userIds: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const people = [...new Set(userIds.filter((id) => typeof id === "string" && id))];
  if (!people.length || Date.now() < notInstalledUntil) return out;
  try {
    const { data, error } = await db.from("notification_devices")
      .select("id, user_id, push_token, last_used_at, auth_session_id, auth_session_at")
      .in("user_id", people)
      .not("auth_session_id", "is", null);
    if (error) {
      if (isMissingColumnError(error)) notInstalledUntil = Date.now() + NOT_INSTALLED_FOR_MS;
      else logger.warn({ err: error }, "push: the sessions of the registered phones could not be read; ended sessions are not left out");
      return out;
    }
    const judged = (Array.isArray(data) ? (data as SessionRow[]) : []).filter((r) =>
      typeof r.id === "string" && typeof r.user_id === "string" && typeof r.push_token === "string" && r.push_token
      && typeof r.auth_session_id === "string" && sameInstant(r.auth_session_at, r.last_used_at));
    if (!judged.length) return out;
    const { data: gone, error: goneError } = await db.rpc("auth_sessions_ended", { p_session_ids: [...new Set(judged.map((r) => r.auth_session_id as string))] });
    if (goneError || !Array.isArray(gone)) {
      if (goneError && isMissingFunctionError(goneError)) notInstalledUntil = Date.now() + NOT_INSTALLED_FOR_MS;
      else logger.warn({ err: goneError }, "push: ended sessions could not be read; they are not left out");
      return out;
    }
    // The function answers a set of uuid; PostgREST gives them bare or as one-column rows.
    const ended = new Set(gone.map((g) => String(typeof g === "string" ? g : (g as { auth_sessions_ended?: unknown } | null)?.auth_sessions_ended ?? "").toLowerCase()).filter(Boolean));
    for (const row of judged) {
      if (!ended.has(String(row.auth_session_id).toLowerCase())) continue;
      const user = row.user_id as string; const token = row.push_token as string;
      out.set(user, (out.get(user) ?? new Set()).add(token));
      await removeEndedRegistration(db, row);
    }
    return out;
  } catch (err) {
    logger.warn({ err }, "push: the ended-session check threw; ended sessions are not left out");
    return out;
  }
}

/** One person's ended addresses. */
export async function endedSessionAddressesOf(db: SupabaseClient, userId: string): Promise<Set<string>> {
  return (await endedSessionAddresses(db, [userId])).get(userId) ?? new Set();
}

/**
 * Remove a registration whose session ended, as DELETE /me/devices/:id does: the person's own copies first, then the
 * row, and the row only as it was read (a registration renewed in between belongs to a later sign-in). Each step is
 * best effort; the caller leaves the address out either way, and the next look tries again.
 */
async function removeEndedRegistration(db: SupabaseClient, row: SessionRow): Promise<void> {
  const user = row.user_id as string; const token = row.push_token as string;
  try {
    const profile = await db.from("profiles").update({ expo_push_token: null }).eq("id", user).in("expo_push_token", [token]);
    const buddy = await db.from("rent_buddy_profiles").update({ expo_push_token: null }).eq("user_id", user).in("expo_push_token", [token]);
    const removed = await db.from("notification_devices").delete()
      .eq("id", row.id as string).eq("user_id", user).eq("push_token", token)
      .eq("auth_session_id", row.auth_session_id as string).eq("last_used_at", row.last_used_at as string);
    const failed = profile.error ?? buddy.error ?? removed.error;
    if (failed) logger.warn({ err: failed, userId: user }, "push: a registration of an ended session could not be removed; it is left out and tried again");
    else logger.info({ userId: user }, "push: removed the registration of a phone whose session has ended");
  } catch (err) {
    logger.warn({ err, userId: user }, "push: removing a registration of an ended session threw; it is left out and tried again");
  }
}

/**
 * Record on a just-registered row which Auth session registered it. `registeredAt` is the `last_used_at` the same
 * registration wrote. Never fails the registration; a database without the columns is left alone.
 */
export async function recordRegisteringSession(
  db: SupabaseClient, userId: string, deviceRowId: string | null | undefined, accessToken: string | null, registeredAt: string,
  log?: { warn?: (o: unknown, m: string) => void },
): Promise<"recorded" | "no_session" | "column_absent" | "failed"> {
  const session = sessionIdFromAccessToken(accessToken);
  if (!deviceRowId) return "no_session";
  try {
    // With no session id in the token the columns are emptied: an id left by an earlier registration must not speak for this one.
    const { error } = await db.from("notification_devices")
      .update({ auth_session_id: session, auth_session_at: session ? registeredAt : null })
      .eq("id", deviceRowId).eq("user_id", userId).eq("last_used_at", registeredAt);
    if (!error) return session ? "recorded" : "no_session";
    if (isMissingColumnError(error)) return "column_absent";
    log?.warn?.({ err: error, userId }, "push: the registering session could not be recorded; this phone is not left out when that session ends");
    return "failed";
  } catch (err) {
    log?.warn?.({ err, userId }, "push: recording the registering session threw");
    return "failed";
  }
}

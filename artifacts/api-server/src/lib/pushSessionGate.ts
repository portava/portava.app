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
 * (`auth_sessions_ended`; a session listed in the account's
 * `revoked_device_sessions` counts as ended there too). Their addresses are
 * left out. The registration row is NOT removed: the next registration from
 * that phone renews it in place (review by Chat 08, condition 2).
 *
 * WHAT IS NOT KNOWN IS KEPT. A registration is only judged when it names a
 * session AND `auth_session_at` equals the row's `last_used_at`. A server from
 * before this change renews `last_used_at` and leaves the session columns as
 * they were, so after it re-registers a phone the two no longer agree and the
 * old session id says nothing about the new registration. Rows without a
 * session (older registrations) are kept as well.
 *
 * NOT INSTALLED CHANGES NOTHING. The two columns and the function come with a
 * provisional 4414 in rehearsal. Target verification is pending.
 * Without them every call here answers "nothing ended".
 *
 * A CHECK THAT FAILS FOR ANOTHER REASON also answers "nothing ended", and logs
 * it: an unreadable check is not knowledge that a session ended, and holding
 * every push back while it is unreadable would hold back a help request too.
 * This is recorded as open in the README.
 */
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "./logger.js";
import { isMissingColumnError } from "./deviceRevocation.js";
import { sessionIdFromAccessToken } from "./deviceSessionGate.js";

/** How long "not installed" is remembered, so a database without the migration is not asked on every push. */
const NOT_INSTALLED_FOR_MS = 60_000;
let notInstalledUntil = new WeakMap<SupabaseClient, number>();

// Capability receipts already have a bounded cache. Do not extend the wait
// after a rollout or treat an unreadable ledger as an absent migration.
function receiptMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "SCHEMA_MISSING";
}

/** Test seam: forget that the columns or the function were found missing. */
export function _resetPushSessionGate(): void { notInstalledUntil = new WeakMap(); }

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
 * Nothing is removed or changed: the answer is "this account, this address, not now".
 */
export async function endedSessionAddresses(db: SupabaseClient, userIds: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const people = [...new Set(userIds.filter((id) => typeof id === "string" && id))];
  if (!people.length || Date.now() < (notInstalledUntil.get(db) ?? 0)) return out;
  try {
    const { data, error } = await db.from("notification_devices")
      .select("id, user_id, push_token, last_used_at, auth_session_id, auth_session_at")
      .in("user_id", people)
      .not("auth_session_id", "is", null);
    if (error) {
      if (receiptMissing(error)) return out;
      if (isMissingColumnError(error)) notInstalledUntil.set(db, Date.now() + NOT_INSTALLED_FOR_MS);
      else logger.warn({ err: error }, "push: the sessions of the registered phones could not be read; ended sessions are not left out");
      return out;
    }
    const judged = (Array.isArray(data) ? (data as SessionRow[]) : []).filter((r) =>
      typeof r.id === "string" && typeof r.user_id === "string" && typeof r.push_token === "string" && r.push_token
      && typeof r.auth_session_id === "string" && sameInstant(r.auth_session_at, r.last_used_at));
    if (!judged.length) return out;
    const { data: gone, error: goneError } = await db.rpc("auth_sessions_ended", { p_session_ids: [...new Set(judged.map((r) => r.auth_session_id as string))] });
    if (goneError || !Array.isArray(gone)) {
      if (receiptMissing(goneError)) return out;
      if (goneError && isMissingFunctionError(goneError)) notInstalledUntil.set(db, Date.now() + NOT_INSTALLED_FOR_MS);
      else logger.warn({ err: goneError }, "push: ended sessions could not be read; they are not left out");
      return out;
    }
    // The function answers a set of uuid; PostgREST gives them bare or as one-column rows.
    const ended = new Set(gone.map((g) => String(typeof g === "string" ? g : (g as { auth_sessions_ended?: unknown } | null)?.auth_sessions_ended ?? "").toLowerCase()).filter(Boolean));
    for (const row of judged) {
      if (!ended.has(String(row.auth_session_id).toLowerCase())) continue;
      const user = row.user_id as string; const token = row.push_token as string;
      out.set(user, (out.get(user) ?? new Set()).add(token));
    }
    if (out.size) logger.info({ people: out.size }, "push: left out the address of a phone whose sign-in has ended");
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
 * The session columns for a registration's own upsert, so that address and session are written together (condition 2).
 * With no session id in the token both are null: an id left by an earlier registration must not speak for this one.
 */
export function registeringSessionColumns(accessToken: string | null, registeredAt: string): { auth_session_id: string | null; auth_session_at: string | null } {
  const session = sessionIdFromAccessToken(accessToken);
  return { auth_session_id: session, auth_session_at: session ? registeredAt : null };
}

/** True when a registration upsert failed only because this database has no session columns yet: the caller repeats it without them. */
export function sessionColumnsAbsent(error: unknown): boolean {
  // Only the two optional 4414 fields on this upsert require a migration receipt.
  // The capability check rejects the request before sending it. The legacy
  // registration still passes through that same check. Never retry an outage.
  return receiptMissing(error) || isMissingColumnError(error);
}

/**
 * Run a registration's upsert with the session columns; on a database that has no such columns, once more without
 * them. Any other failure is answered as it is, with no second write.
 */
export async function registerWithSession<T extends { error: unknown }>(upsert: (session: Record<string, unknown>) => PromiseLike<T>, accessToken: string | null, registeredAt: string): Promise<T> {
  const first = await upsert(registeringSessionColumns(accessToken, registeredAt));
  return first.error && sessionColumnsAbsent(first.error) ? await upsert({}) : first;
}

/**
 * The two accounts on one phone can enter registration in the same millisecond.
 * Allocate the order synchronously, before either upsert. Keep millisecond precision
 * for the session binding and removal key. Only a repeat of this address advances.
 * This bounded cache retains no delivery addresses. A different worker or eviction
 * can still produce an exact tie, which the route must reject before settlement.
 */
const registrationTimes = new Map<string, number>();
export function nextPushRegistrationAt(pushToken: string, observedAt: string): string {
  const key = createHash("sha256").update(pushToken).digest("hex");
  const now = Date.parse(observedAt);
  const previous = registrationTimes.get(key);
  const next = previous === undefined ? now : Math.max(now, previous + 1);
  registrationTimes.delete(key);
  registrationTimes.set(key, next);
  if (registrationTimes.size > 4096) registrationTimes.delete(registrationTimes.keys().next().value!);
  return new Date(next).toISOString();
}

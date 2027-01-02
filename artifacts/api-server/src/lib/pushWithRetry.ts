/**
 * sendPushWithRetry — shared wrapper around sendPushNotification that
 * enqueues on the PushRetryQueue when Expo returns a transient
 * (retryable) failure, instead of silently dropping the alert.
 *
 * Callers pass one or more recipients ({ userId, tokens }) so retry-queue
 * rows can be attributed to the right user. Invalid/missing tokens are
 * filtered the same way sendPushNotification does.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "./logger.js";
import { addressIsGone, sendPushNotification, type PushPayload, type PushResult } from "./push.js";
import { PushRetryQueue, pushIsBacked, pushTtlSeconds, pushWantedNow } from "./pushRetryQueue.js";
import { clearDeadTokens } from "./pushTokenCleanup.js";
import { isFlagEnabled } from "./featureFlags.js";
import { endedSessionAddresses } from "./pushSessionGate.js";

// ── Test seam ──────────────────────────────────────────────────────────────────
// Allows unit tests to replace clearDeadTokens with a mock (e.g. one that
// throws) without having to mock the entire module.  Production code always
// sees null here, so the real clearDeadTokens is used.
let _testClearDeadTokensFn: ((db: SupabaseClient, tokens: string[]) => Promise<void>) | null = null;

/** @internal Only call from tests. Pass null to restore the real implementation. */
export function _setTestClearDeadTokens(
  fn: ((db: SupabaseClient, tokens: string[]) => Promise<void>) | null,
): void {
  _testClearDeadTokensFn = fn;
}

/** Recipients whose preferences are read at the same time before a first send. */
const PREFERENCE_READS_AT_ONCE = 10;

export interface PushRecipient {
  notificationId?: string;
  userId: string;
  tokens: (string | null | undefined)[];
}

function validTokens(tokens: (string | null | undefined)[]): string[] {
  return tokens.filter(
    (t): t is string => typeof t === "string" && t.startsWith("ExponentPushToken["),
  );
}

/**
 * Send a push to one or more recipients; on a transient (retryable) failure,
 * enqueue one PushRetryQueue row per recipient so the alert is retried with
 * backoff instead of dropped.
 *
 * Never throws — retry-queue enqueue failures are logged by the queue itself.
 */
export async function sendPushWithRetry(
  db: SupabaseClient | null,
  recipients: PushRecipient | PushRecipient[],
  payload: PushPayload,
  /** What the push is about, for the checks a retry makes again (preferences, quiet hours, class). Without it the retry is checked as an ordinary push. */
  about: { category?: string | null; priority?: string | null; eventType?: string | null } = {},
): Promise<PushResult> {
  // Admin kill switch: push_notifications_enabled is a capability gate seeded
  // true (push on) and admin-writable via PUT /admin/notification-defaults.
  // False-on-DB-error silences push — the conservative direction for a
  // notification storm, which is the primary reason an operator flips this.
  // When db is null the check is skipped and push proceeds unconditionally.
  if (db !== null && !(await isFlagEnabled(db, "push_notifications_enabled"))) {
    logger.info("push: push_notifications_enabled=false — delivery suppressed by admin kill switch");
    return { sent: 0, errors: [] };
  }

  const list = (Array.isArray(recipients) ? recipients : [recipients])
    .map((r) => ({ userId: r.userId, notificationId: r.notificationId, tokens: validTokens(r.tokens) }))
    .filter((r) => r.tokens.length > 0);

  if (list.length === 0) return { sent: 0, errors: [] };

  // Review of 2026-12-19, repair 5. Each recipient's own push switch, category mute and quiet
  // hours are asked before the FIRST send, with the check the retry already made
  // (pushWantedNow): until now a person with push off still got the first send of every push
  // that does not go through the router. The exemption is the router's: priority `urgent` or
  // category `admin` in `about` goes out whatever the preferences say. Preferences that cannot
  // be read are not consent: that recipient is left out, and the log says so. With no db client
  // nothing can be asked and the push goes out as before.
  if (db !== null) {
    let declined = 0, unreadable = 0;
    for (let i = 0; i < list.length; i += PREFERENCE_READS_AT_ONCE) {
      await Promise.all(list.slice(i, i + PREFERENCE_READS_AT_ONCE).map(async (r) => {
        try { if (await pushWantedNow(db, r.userId, payload, about)) return; declined += 1; }
        catch { unreadable += 1; }
        r.tokens = [];
      }));
    }
    if (declined > 0) logger.info({ declined }, "push: not sent to recipients who have this push off, its category muted, or their quiet time now");
    if (unreadable > 0) logger.warn({ unreadable }, "push: preferences unreadable — not sent to those recipients rather than assuming consent");
    // D38-1 (owner, 2026-12-22): not to a phone whose sign-in has ended. Asked here because every sender that reads only
    // the profile's copy of an address passes this function. Account AND address; what is not known to have ended is sent.
    const ended = await endedSessionAddresses(db, list.map((r) => r.userId));
    for (const r of list) { const gone = ended.get(r.userId); if (gone) r.tokens = r.tokens.filter((t) => !gone.has(t)); }
    for (let i = list.length - 1; i >= 0; i--) if (list[i]!.tokens.length === 0) list.splice(i, 1);
    if (list.length === 0) return { sent: 0, errors: [] };
  }

  const allTokens = [...new Set(list.flatMap((r) => r.tokens))];
  // Repair 2: the provider keeps the push only for its useful time (owner decision E), counted from now: this is its event.
  const ttl = payload.ttl ?? pushTtlSeconds(payload, undefined, Date.now(), list.some((r) => pushIsBacked(r.notificationId ?? null, payload)), about.eventType ?? undefined);
  const result = await sendPushNotification(allTokens, { ...payload, ttl });
  // Owner decision F: a push sent this way has no attempt row, so the log line is its only record.
  if (result.unconfirmed) logger.warn({ users: list.length, ticketsMissing: result.ticketsMissing }, "push: MONITOR — the provider answered with success and no ticket; accepted_unconfirmed, not sent again");

  if (result.retryable) {
    if (!db) {
      logger.warn(
        { users: list.length },
        "push retry: transient failure but no db client — alert dropped",
      );
      return result;
    }
    const queue = new PushRetryQueue(db);
    // A send split into several requests retries only the requests that asked for it.
    const again = result.retryTokens ? new Set(result.retryTokens) : null;
    for (const r of list) {
      const tokens = again ? r.tokens.filter((t) => again.has(t)) : r.tokens;
      if (!tokens.length) continue;
      await queue.enqueue({
        notificationId: r.notificationId ?? null,
        userId: r.userId,
        tokens,
        payload,
        deliveryAttemptId: null, retryAfterMs: result.retryAfterMs, outcomeUnknown: result.outcomeUnknown, acceptancePossible: result.acceptancePossible,
        lastError: "transient failure on initial attempt",
        category: about.category, priority: about.priority, eventType: about.eventType,
      });
    }
    // Each enqueue reports its own confirmation or failure. Fall through: the requests
    // that did get an answer may still have named dead addresses to clear.
  }

  // Clear tokens Expo reports as permanently dead so we stop pushing to them.
  // DeviceNotRegistered  — device is permanently gone.
  // InvalidCredentials signals a provider configuration problem. Keep the address.
  const staleTokens = result.errors
    .filter((e) => addressIsGone(e.error))
    .map((e) => e.token);
  if (staleTokens.length > 0) {
    if (db) {
      try {
        const clearFn = _testClearDeadTokensFn ?? clearDeadTokens;
        await clearFn(db, staleTokens);
        logger.info(
          { staleCleared: staleTokens.length },
          "push: cleared dead tokens after DeviceNotRegistered",
        );
      } catch (err) {
        logger.warn(
          { err, staleCount: staleTokens.length },
          "push: clearDeadTokens threw on initial send path — delivery result preserved",
        );
      }
    } else {
      logger.warn(
        { staleCount: staleTokens.length },
        "push: DeviceNotRegistered but no db client — dead tokens not cleared",
      );
    }
  }

  return result;
}

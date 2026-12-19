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
import { PushRetryQueue } from "./pushRetryQueue.js";
import { clearDeadTokens } from "./pushTokenCleanup.js";
import { isFlagEnabled } from "./featureFlags.js";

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

  const allTokens = [...new Set(list.flatMap((r) => r.tokens))];
  const result = await sendPushNotification(allTokens, payload);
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
  // InvalidCredentials   — push credentials are wrong for this token (always
  //                        undeliverable); treat the same as DeviceNotRegistered
  //                        so the token doesn't accumulate as a zombie.
  const staleTokens = result.errors
    .filter((e) => addressIsGone(e.error)) // not InvalidCredentials: wrong project credentials are paged (decision J) and the address is kept
    .map((e) => e.token);
  if (staleTokens.length > 0) {
    if (db) {
      try {
        const clearFn = _testClearDeadTokensFn ?? clearDeadTokens;
        await clearFn(db, staleTokens);
        logger.info(
          { staleCleared: staleTokens.length },
          "push: cleared dead tokens after DeviceNotRegistered/InvalidCredentials",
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
        "push: DeviceNotRegistered/InvalidCredentials but no db client — dead tokens not cleared",
      );
    }
  }

  return result;
}

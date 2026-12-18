/**
 * PushRetryQueue
 *
 * Persists failed push notification deliveries to the `push_retry_queue` table
 * and retries them with exponential backoff.
 *
 * Retry schedule (3 total attempts = 1 initial + 2 retries):
 *   Retry 1: +5 s after initial failure
 *   Retry 2: +15 s after retry 1 failure
 *   A longer provider Retry-After takes precedence at either step.
 *
 * A matching `notification_delivery_attempts` row is set to 'pending' on
 * enqueue and updated to 'sent' or 'failed' after final resolution.
 */

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "./logger.js";
import { pushEvidence, pushRetryClass, sendPushNotification, type PushPayload, type PushRetryClass } from "./push.js";
import { clearDeadTokens } from "./pushTokenCleanup.js";
import { isCurrentWithdrawalRetry, WITHDRAWAL_PUSH } from "./eventOfferPushAudience.js";
import { isFlagEnabled } from "./featureFlags.js";
import { noticeAudienceAllowed } from "../services/notifications/noticeAudience.js";

// ── Test seams ─────────────────────────────────────────────────────────────────
// Allows unit tests to replace sendPushNotification with a mock (e.g. one that
// throws an unexpected error) to exercise processItem's catch block.
// Production code always sees null here, so the real sendPushNotification is used.
type SendPushFn = (tokens: string[], payload: PushPayload) => ReturnType<typeof sendPushNotification>;
let _testSendPushFn: SendPushFn | null = null;

/** @internal Only call from tests. Pass null to restore the real implementation. */
export function _setTestSendPush(fn: SendPushFn | null): void {
  _testSendPushFn = fn;
}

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

// Allows unit tests to intercept the warn call that fires when clearDeadTokens
// throws inside processItem's isolated try/catch.  Production code always sees
// null here, so the real logger.warn is used.
let _testCleanupWarnFn: ((obj: object, msg: string) => void) | null = null;

/** @internal Only call from tests. Pass null to restore the real logger.warn. */
export function _setTestCleanupWarn(
  fn: ((obj: object, msg: string) => void) | null,
): void {
  _testCleanupWarnFn = fn;
}

// Allows unit tests to pin the "now" ISO string used by processQueue() so the
// claim filter (lte("next_retry_at", now)) and the pre-seeded next_retry_at can
// be made exactly equal — testing the inclusive boundary deterministically.
// Production code always sees null here, so new Date().toISOString() is used.
let _testNowFn: (() => string) | null = null;

/** @internal Only call from tests. Pass null to restore the real implementation. */
export function _setTestNow(fn: (() => string) | null): void {
  _testNowFn = fn;
}

/** Returns the current ISO timestamp, or the test-injected value when set. */
function getNow(): string {
  return _testNowFn ? _testNowFn() : new Date().toISOString();
}

const logger = rootLogger.child({ service: "PushRetryQueue" });

/**
 * Format the last_error string for a batch of dead-token errors.
 *
 * Each distinct error code is counted and rendered as "<code> × <count>".
 * Multiple codes are joined with ", ".
 *
 * Exported for direct unit-testing of the string format.  The output is
 * intentionally verbatim — error codes are never escaped or truncated —
 * so callers should treat the resulting string as opaque human-readable text,
 * not as a parseable structured value.
 *
 * @internal Only call from tests or from processItem.
 */
export function _formatDeadTokenErrors(
  deadErrors: Array<{ error: string }>,
): string {
  return Object.entries(
    deadErrors.reduce<Record<string, number>>((acc, e) => {
      acc[e.error] = (acc[e.error] ?? 0) + 1;
      return acc;
    }, {}),
  )
    .map(([code, count]) => `${code} \u00d7 ${count}`)
    .join(", ");
}

/** Delay in seconds before each retry (index 0 = retry 1, index 1 = retry 2). */
const RETRY_DELAYS_SECONDS = [5, 15] as const;

/** Total number of attempts including the initial one (not a retry). */
const MAX_ATTEMPTS = 3;

/**
 * If a row has been in 'processing' status for longer than this threshold it
 * is assumed the server crashed mid-flight.  The worker resets it to 'queued'
 * so it will be picked up again on the next tick.
 */
const STALE_PROCESSING_THRESHOLD_MS = 2 * 60 * 1_000; // 2 minutes

/**
 * The longest a provider's Retry-After may postpone a retry. Without a limit
 * one header can hold a push for hours and deliver it long after it mattered.
 * A provider that asked for longer is simply asked again at this point; if it
 * still refuses, the attempt is counted and the push ends as failed.
 */
export const MAX_PROVIDER_WAIT_MS = 5 * 60 * 1_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function providerWait(retryAfterMs: number | undefined): number {
  return Math.min(Math.max(retryAfterMs ?? 0, 0), MAX_PROVIDER_WAIT_MS);
}

/**
 * DEFAULTS, NOT DECIDED. How long after a push was first queued for retry it
 * is still worth sending, by the event type the router puts in the payload.
 * The queue is paused, not emptied, while push is switched off, so without a
 * limit a push can go out days late. The owner decides the real values; this
 * is the one place they live.
 */
export const PUSH_USEFUL_FOR_MS: Readonly<Record<string, number>> = {
  // A call stops ringing after 45 seconds.
  "call.incoming": 45 * 1_000,
  default: 60 * 60 * 1_000,
};

export { pushRetryClass, type PushRetryClass };

/**
 * NOT DECIDED, ONE SETTING PER CLASS. When no reply came back from the
 * provider (network error, or the request limit ran out) the push may already
 * have been accepted. `true` sends it again and risks a duplicate; `false`
 * ends it with the outcome recorded as unknown. Both are `true` because that
 * is what the server did before this setting existed. The owner decides.
 */
export const RESEND_WHEN_ACCEPTANCE_UNKNOWN: Readonly<Record<PushRetryClass, boolean>> = {
  safety: true,
  other: true,
};

export const OUTCOME_UNKNOWN = "outcome unknown: the provider may have accepted this push";

/**
 * A safety push that the provider definitely refused for now (429, 5xx,
 * MessageRateExceeded) is asked again until its useful time runs out, not
 * three times: an outage of a few minutes must not lose it. Seconds before
 * each further attempt; the last value repeats.
 */
const SAFETY_RETRY_DELAYS_SECONDS = [5, 15, 30, 60, 120, 300] as const;

function hasOwnUsefulTime(payload: PushPayload | undefined): boolean {
  const kind = (payload?.data as { eventType?: unknown } | undefined)?.eventType;
  return typeof kind === "string" && kind !== "default" && Object.hasOwn(PUSH_USEFUL_FOR_MS, kind);
}

function stillUseful(payload: PushPayload | undefined, since: unknown, now: string): boolean {
  const queued = typeof since === "string" ? Date.parse(since) : NaN;
  if (!Number.isFinite(queued)) return true;
  const kind = (payload?.data as { eventType?: unknown } | undefined)?.eventType;
  const limit = (typeof kind === "string" && Object.hasOwn(PUSH_USEFUL_FOR_MS, kind) ? PUSH_USEFUL_FOR_MS[kind] : undefined)
    ?? PUSH_USEFUL_FOR_MS.default!;
  return Date.parse(now) - queued <= limit;
}

interface RetryNotice {
  created_at?: string | null;
  user_id: string; actor_id?: string | null; category?: string | null; source_type?: string | null; source_id?: string | null;
  dismissed_at?: string | null; expires_at?: string | null;
}

/**
 * The first dispatch checks the recipient's account, blocks and trip membership.
 * A retry can run long after, also after push was switched off and on again,
 * so every claim asks the same function again. It has only what the notice row
 * records: the producer's sender and trip context is not kept with the retry.
 */
function audienceStillAllowed(db: SupabaseClient, notice: RetryNotice): Promise<boolean> {
  return noticeAudienceAllowed(db, {
    userId: notice.user_id, actorId: notice.actor_id, category: notice.category,
    sourceType: notice.source_type, sourceId: notice.source_id,
  }, {});
}

let _testAlarmFn: ((fields: Record<string, unknown>, message: string) => void) | null = null;
/** @internal Only call from tests. Pass null to restore the logger. */
export function _setTestRetryAlarm(fn: typeof _testAlarmFn): void { _testAlarmFn = fn; }

let _testAudienceFn: ((db: SupabaseClient, notice: RetryNotice) => Promise<boolean>) | null = null;
/** @internal Only call from tests. Pass null to restore the real audience readers. */
export function _setTestRetryAudience(fn: typeof _testAudienceFn): void { _testAudienceFn = fn; }

/**
 * A retry is only worth sending while its notice is still in the inbox and its
 * recipient may still receive it. Returns why not, or null to send. Throws
 * when the notice or the audience cannot be read, so the caller counts the
 * attempt and tries again instead of sending blind.
 */
async function noticeStillCurrent(
  db: SupabaseClient, notificationId: string, now: string, askAudience: boolean,
): Promise<{ stop: string | null; createdAt: string | null }> {
  const GONE = "notice dismissed, expired or gone before the retry";
  const { data, error } = await db.from("notifications")
    .select("id, user_id, actor_id, category, source_type, source_id, created_at, dismissed_at, expires_at").eq("id", notificationId).maybeSingle();
  if (error) throw new Error("push retry: notice state unreadable");
  const notice = data as RetryNotice | null;
  if (!notice || notice.dismissed_at) return { stop: GONE, createdAt: null };
  const createdAt = notice.created_at ?? null;
  if (notice.expires_at && Date.parse(notice.expires_at) <= Date.parse(now)) return { stop: GONE, createdAt };
  if (!askAudience || !notice.user_id) return { stop: null, createdAt };
  const allowed = await (_testAudienceFn ?? audienceStillAllowed)(db, notice);
  return { stop: allowed ? null : "recipient may no longer receive this notice", createdAt };
}

/** A read that failed before anything was sent. The row goes back without using up an attempt. */
class RetryCheckUnreadable extends Error {}

export interface EnqueueOpts {
  /**
   * True when the first dispatch asked the audience check (the internal send
   * path). A retry asks it again. False or absent for producers that route a
   * notice directly: there a safety retry must not refuse somebody the first
   * dispatch reached.
   */
  audienceChecked?: boolean;
  /** True when the first send got no reply, so the provider may already have accepted it. */
  outcomeUnknown?: boolean;
  notificationId: string | null;
  userId: string;
  tokens: string[];
  payload: PushPayload;
  /**
   * UUID of the notification_delivery_attempts row to update on final
   * resolution. Pass null when the attempt row could not be created — the
   * retry still happens but the delivery-attempt status will not be updated.
   */
  deliveryAttemptId: string | null;
  lastError?: string;
  retryAfterMs?: number;
}

/** Only retry original destinations with positive, unambiguous registration.
 * A reassignment can briefly leave rows for both users. A truncated result
 * could hide such a row, so treat it like an unavailable registry.
 */
async function registeredDestinations(db: SupabaseClient, recipient: string, queued: string[]): Promise<string[]> {
  if (!Array.isArray(queued) || !recipient || queued.some(t => typeof t !== "string" || !t)) return [];
  const original = [...new Set(queued)];
  const owners = await registeredTokenOwners(db, original);
  return original.filter(t => owners.get(t) === recipient);
}

export async function registeredTokenOwners(db: SupabaseClient, original: string[]): Promise<Map<string, string>> {
  const owned = new Map<string, string>();
  const conflicting = new Set<string>();
  function account(owner: unknown, token: unknown) {
    if (typeof owner !== "string" || !owner || typeof token !== "string" || !token) {
      throw new Error("push retry: invalid device registration");
    }
    if (owned.has(token) && owned.get(token) !== owner) conflicting.add(token);
    owned.set(token, owner);
  }
  // Keep the PostgREST filters bounded even for a legacy multi-device job.
  for (let i = 0; i < original.length; i += 32) {
    const batch = original.slice(i, i + 32);
    const [devices, profiles] = await Promise.all([
      db.from("notification_devices").select("user_id,push_token", { count: "exact" }).in("push_token", batch),
      db.from("profiles").select("id,expo_push_token", { count: "exact" }).in("expo_push_token", batch),
    ]);
    if (devices.error || profiles.error || !Array.isArray(devices.data) || !Array.isArray(profiles.data)
        || devices.count !== devices.data.length || profiles.count !== profiles.data.length) {
      throw new Error("push retry: incomplete device registry");
    }
    for (const row of devices.data) account(row?.user_id, row?.push_token);
    for (const row of profiles.data) account(row?.id, row?.expo_push_token);
  }
  for (const token of conflicting) owned.delete(token);
  return owned;
}

export class PushRetryQueue {
  constructor(private readonly db: SupabaseClient) {}

  /**
   * Persist a failed push attempt for later retry.
   * The initial attempt_count is 1 (the initial failure counts as attempt 1).
   * next_retry_at is set to now() + RETRY_DELAYS_SECONDS[0].
   */
  async enqueue(opts: EnqueueOpts): Promise<boolean> {
    const nextRetryAt = new Date(
      Date.now() + Math.max(RETRY_DELAYS_SECONDS[0] * 1_000, providerWait(opts.retryAfterMs)),
    ).toISOString();

    try {
      const { error } = await this.db.from("push_retry_queue").insert({
        notification_id:     opts.notificationId,
        user_id:             opts.userId,
        tokens:              opts.tokens,
        // The two markers travel in the stored payload; only title, body, data and
        // the delivery options are ever sent to the provider.
        payload:             { ...opts.payload, ...(opts.audienceChecked ? { audienceChecked: true } : {}), ...(opts.outcomeUnknown ? { outcomeUnknown: true } : {}) },
        attempt_count:       1,
        max_attempts:        MAX_ATTEMPTS,
        next_retry_at:       nextRetryAt,
        last_error:          opts.lastError ?? null,
        status:              "queued",
        delivery_attempt_id: opts.deliveryAttemptId,
      });
      if (error) throw error;
    } catch {
      logger.error({ notificationId: opts.notificationId, deliveryAttemptId: opts.deliveryAttemptId }, "push retry: enqueue unconfirmed");
      return false;
    }
    logger.info({ userId: opts.userId, notificationId: opts.notificationId, nextRetryAt }, "push retry: enqueued for retry");
    return true;
  }

  /**
   * Reset any rows that have been stuck in 'processing' for longer than
   * STALE_PROCESSING_THRESHOLD_MS back to 'queued' with next_retry_at = now.
   *
   * This handles the case where the server crashed/restarted after claiming a
   * row but before finalise() ran, which would otherwise leave the row in
   * 'processing' forever (the worker only selects 'queued' rows).
   */
  async recoverStaleProcessing(): Promise<void> {
    const nowMs = _testNowFn ? Date.parse(getNow()) : Date.now();
    const staleThreshold = new Date(nowMs - STALE_PROCESSING_THRESHOLD_MS).toISOString();
    const now = new Date(nowMs).toISOString();

    const { data: recovered, error } = await this.db
      .from("push_retry_queue")
      .update({ status: "queued", next_retry_at: now, updated_at: now })
      .eq("status", "processing")
      .lt("updated_at", staleThreshold)
      .select("id");

    if (error) {
      logger.warn({ err: error }, "push retry: stale recovery query failed");
      return;
    }

    if (recovered && recovered.length > 0) {
      logger.warn(
        { count: recovered.length },
        "push retry: reset stale processing rows to queued (likely crash recovery)",
      );
    }
  }

  /**
   * Process all queued items whose next_retry_at is in the past.
   * First recovers any rows stranded in 'processing' from a prior crash, then
   * claims each due 'queued' row atomically by flipping status → 'processing'.
   */
  async processQueue(): Promise<void> {
    // Honor the admin push kill switch BEFORE claiming any items from the queue.
    // Items stay in 'queued' state while push is disabled so they are delivered
    // when push is re-enabled, rather than being failed permanently.
    if (!(await isFlagEnabled(this.db, "push_notifications_enabled"))) {
      logger.info("push retry: push_notifications_enabled=false — queue processing skipped");
      return;
    }

    // Recover rows stranded by a previous crash/restart before claiming new ones
    await this.recoverStaleProcessing();

    const now = getNow();

    const claim = randomUUID();
    // Claim all due items atomically
    const { data: items, error: fetchErr } = await this.db
      .from("push_retry_queue")
      .update({ status: "processing", updated_at: now, claim_nonce: claim })
      .eq("status", "queued")
      .lte("next_retry_at", now)
      .select();

    if (fetchErr) {
      logger.warn({ err: fetchErr }, "push retry: failed to claim queue items");
      return;
    }

    if (!items || items.length === 0) return;

    logger.info({ count: items.length }, "push retry: processing items");

    await Promise.allSettled(items.map((item: any) => this.processItem(item, claim)));
  }

  private async processItem(item: any, claim: string): Promise<void> {
    const {
      id,
      user_id:             userId,
      notification_id:     notificationId,
      tokens,
      payload,
      attempt_count:       prevAttemptCount,
      max_attempts:        maxAttempts,
      delivery_attempt_id: deliveryAttemptId,
    } = item;

    const newAttemptCount: number = prevAttemptCount + 1;

    try {
      const sendable = await registeredDestinations(this.db, userId, tokens);
      if (!sendable.length) {
        await this.finalise(id, claim, "failed", deliveryAttemptId, newAttemptCount, "no current destination for this recipient");
        return;
      }

      if (payload?.data?.type === WITHDRAWAL_PUSH &&
          !await isCurrentWithdrawalRetry(this.db, payload.data.eventId, userId, notificationId)) {
        await this.finalise(id, claim, "failed", deliveryAttemptId, newAttemptCount, "withdrawal no longer current or allowed");
        return;
      }
      // A push held back by the provider can outlive its notice. Deleting a
      // notice clears this row's notification_id (ON DELETE SET NULL), so the
      // id the router put in the payload is read as well.
      const carried = payload?.data?.notificationId;
      const noticeId = notificationId ?? (typeof carried === "string" && UUID.test(carried) ? carried : null);
      const retryClass = pushRetryClass(payload);
      // A safety retry is never stricter than its first dispatch: the audience is asked
      // again only if the first dispatch asked it. Every other retry asks it.
      const askAudience = payload?.audienceChecked === true || retryClass !== "safety";
      let notice: { stop: string | null; createdAt: string | null } = { stop: null, createdAt: null };
      if (noticeId) {
        try { notice = await noticeStillCurrent(this.db, noticeId, getNow(), askAudience); }
        catch (err) { throw new RetryCheckUnreadable(String(err)); }
      }
      // A kind with its own limit (a call rings for 45 s) is timed from when its notice was made,
      // on the database's clock. Everything else is timed from when the retry was queued.
      const since = hasOwnUsefulTime(payload) ? notice.createdAt ?? item.created_at : item.created_at;
      if (!stillUseful(payload, since, getNow())) {
        if (retryClass === "safety") {
          (_testAlarmFn ?? logger.error.bind(logger))({ id, userId, notificationId: noticeId, attempt: prevAttemptCount },
            "push retry: ALARM — a safety push ended undelivered because its useful time ran out");
        }
        await this.finalise(id, claim, "failed", deliveryAttemptId, prevAttemptCount, "queued too long ago to be worth sending");
        return;
      }
      if (notice.stop) {
        await this.finalise(id, claim, "failed", deliveryAttemptId, prevAttemptCount, notice.stop);
        return;
      }
      if (payload?.outcomeUnknown === true && !RESEND_WHEN_ACCEPTANCE_UNKNOWN[retryClass]) {
        await this.finalise(id, claim, "failed", deliveryAttemptId, prevAttemptCount, OUTCOME_UNKNOWN, { pushOutcome: "unknown" });
        return;
      }
      // The reads above take time. A worker that stalled past the stale threshold has
      // lost its claim to another worker, which will send; this one must not.
      const held = await this.db.from("push_retry_queue").select("id")
        .eq("id", id).eq("status", "processing").eq("claim_nonce", claim).maybeSingle();
      if (held.error || !held.data || (Array.isArray(held.data) && held.data.length === 0)) {
        logger.warn({ id }, "push retry: claim no longer held before sending — nothing sent");
        return;
      }
      const doSend = _testSendPushFn ?? sendPushNotification;
      const { audienceChecked: _a, outcomeUnknown: _o, ...sendPayload } = payload as PushPayload & { audienceChecked?: boolean; outcomeUnknown?: boolean };
      const result = await doSend(sendable, sendPayload as PushPayload);

      // Clear any tokens that became permanently invalid since the item was enqueued
      // (DeviceNotRegistered = device gone; InvalidCredentials = always undeliverable).
      const deadErrors = result.errors
        .filter((e) => e.error === "DeviceNotRegistered" || e.error === "InvalidCredentials");
      const deadTokens = deadErrors.map((e) => e.token);
      if (deadTokens.length > 0) {
        // Isolated try/catch: a failure here must NOT prevent a successful partial
        // delivery (result.sent > 0) from being finalised as 'sent'.  The outer
        // try/catch is for the push itself — letting cleanup errors fall into it
        // would cause re-queuing of an already-delivered notification.
        try {
          const clearFn = _testClearDeadTokensFn ?? clearDeadTokens;
          await clearFn(this.db, deadTokens);
          logger.info(
            { id, userId, deadCleared: deadTokens.length },
            "push retry: cleared dead tokens found during retry",
          );
        } catch (cleanupErr) {
          const warnFn = _testCleanupWarnFn ?? logger.warn.bind(logger);
          warnFn(
            { err: cleanupErr, id, userId, deadCount: deadTokens.length },
            "push retry: dead-token cleanup threw — delivery outcome unchanged",
          );
        }
      }

      if (result.refusedStatus !== undefined && !result.retryable) {
        // Expo refused the whole request and will refuse it again: nobody was reached.
        await this.finalise(id, claim, "failed", deliveryAttemptId, newAttemptCount, `push provider refused the request (HTTP ${result.refusedStatus})`);
        return;
      }

      if ((result.sent > 0 && !result.retryable) || (!result.retryable && result.errors.length === 0)) {
        // Success (or all tokens had per-device errors — nothing to retry)
        await this.finalise(id, claim, "sent", deliveryAttemptId, newAttemptCount, undefined, pushEvidence(result));
        return;
      }

      // A definite refusal (429, 5xx, MessageRateExceeded) of a safety push is asked
      // again until its useful time runs out; the age check at the next claim ends it.
      const definite = result.retryable && !result.outcomeUnknown;
      const untilUseless = definite && retryClass === "safety";
      if (result.retryable && result.outcomeUnknown && !RESEND_WHEN_ACCEPTANCE_UNKNOWN[retryClass]) {
        await this.finalise(id, claim, "failed", deliveryAttemptId, newAttemptCount, OUTCOME_UNKNOWN, { pushOutcome: "unknown" });
        return;
      }
      if (result.retryable && (untilUseless || newAttemptCount < maxAttempts)) {
        // Still retryable and haven't exhausted attempts — re-queue
        const delayIdx = newAttemptCount - 1; // 0-based index into RETRY_DELAYS_SECONDS
        const delays: readonly number[] = untilUseless ? SAFETY_RETRY_DELAYS_SECONDS : RETRY_DELAYS_SECONDS;
        const delaySec = delays[delayIdx] ?? delays[delays.length - 1]!;
        // Single clock read — next_retry_at and updated_at derive from the same
        // instant so they can never disagree (split-clock risk).
        const nowMs = _testNowFn ? Date.parse(getNow()) : Date.now();
        const nextRetryAt = new Date(nowMs + Math.max(delaySec * 1_000, providerWait(result.retryAfterMs))).toISOString();

        await this.db
          .from("push_retry_queue")
          .update({
            status:        "queued",
            attempt_count: newAttemptCount,
            next_retry_at: nextRetryAt,
            last_error:    "retryable failure",
            updated_at:    new Date(nowMs).toISOString(),
            // Only the addresses the provider refused go again; the rest were accepted.
            ...(result.retryTokens ? { tokens: result.retryTokens } : {}),
            ...(result.outcomeUnknown && payload?.outcomeUnknown !== true ? { payload: { ...payload, outcomeUnknown: true } } : {}),
          })
          .eq("id", id).eq("status", "processing").eq("claim_nonce", claim);

        logger.info(
          { id, userId, attempt: newAttemptCount, nextRetryAt },
          "push retry: re-queued for next retry",
        );
        return;
      }

      // Exhausted all attempts
      if (result.retryable && result.outcomeUnknown) {
        await this.finalise(id, claim, "failed", deliveryAttemptId, newAttemptCount, OUTCOME_UNKNOWN, { pushOutcome: "unknown" });
        logger.warn({ id, userId, notificationId, attempt: newAttemptCount }, "push retry: ended with the outcome unknown");
        return;
      }
      const lastErr = result.retryable
        ? `failed after ${newAttemptCount} attempts`
        : deadErrors.length > 0
          ? _formatDeadTokenErrors(deadErrors)
          : "non-retryable error";

      await this.finalise(id, claim, "failed", deliveryAttemptId, newAttemptCount, lastErr);
      logger.warn(
        { id, userId, notificationId, attempt: newAttemptCount },
        "push retry: exhausted all attempts — delivery failed",
      );
    } catch (err) {
      if (err instanceof RetryCheckUnreadable) {
        // Nothing was sent, so no attempt is used up. The age check ends a row that can never be read.
        const nowMs = _testNowFn ? Date.parse(getNow()) : Date.now();
        logger.warn({ id, userId }, "push retry: notice or audience unreadable — put back without counting an attempt");
        const { error: putBackErr } = await this.db.from("push_retry_queue")
          .update({
            status: "queued", next_retry_at: new Date(nowMs + RETRY_DELAYS_SECONDS[1] * 1_000).toISOString(),
            last_error: "could not check the notice or its audience; nothing sent", updated_at: new Date(nowMs).toISOString(),
          })
          .eq("id", id).eq("status", "processing").eq("claim_nonce", claim);
        // Left in processing, the row is taken up again by stale recovery, which counts no attempt either.
        if (putBackErr) logger.warn({ err: putBackErr, id }, "push retry: could not put the unchecked row back; stale recovery will");
        return;
      }
      logger.warn({ err, id, userId }, "push retry: unexpected error processing item");

      if (newAttemptCount < maxAttempts) {
        const delayIdx = newAttemptCount - 1;
        const delaySec = RETRY_DELAYS_SECONDS[delayIdx] ?? RETRY_DELAYS_SECONDS[RETRY_DELAYS_SECONDS.length - 1];
        // Single clock read — see the retryable branch above (split-clock risk).
        const nowMs = Date.now();
        const nextRetryAt = new Date(nowMs + delaySec * 1_000).toISOString();

        await this.db
          .from("push_retry_queue")
          .update({
            status:        "queued",
            attempt_count: newAttemptCount,
            next_retry_at: nextRetryAt,
            last_error:    String(err),
            updated_at:    new Date(nowMs).toISOString(),
          })
          .eq("id", id).eq("status", "processing").eq("claim_nonce", claim);
      } else {
        await this.finalise(id, claim, "failed", deliveryAttemptId, newAttemptCount, String(err));
      }
    }
  }

  /**
   * Mark the retry queue row as terminal (sent/failed) and update the
   * corresponding notification_delivery_attempts row.
   */
  private async finalise(
    queueId: string,
    claim: string,
    outcome: "sent" | "failed",
    deliveryAttemptId: string | null,
    attemptCount: number,
    errorMessage?: string,
    evidence: ReturnType<typeof pushEvidence> | { pushOutcome: "unknown" } = {},
  ): Promise<void> {
    const now = new Date().toISOString();

    const completion = await this.db
      .from("push_retry_queue")
      .update({
        status:        outcome,
        attempt_count: attemptCount,
        last_error:    errorMessage ?? null,
        updated_at:    now,
      })
      .eq("id", queueId).eq("status", "processing").eq("claim_nonce", claim).select("id");

    if (completion.error || !completion.data?.length) {
      logger.warn({ queueId }, "push retry: completion unconfirmed or claim superseded");
      return;
    }

    if (deliveryAttemptId) {
      const { error } = await this.db
        .from("notification_delivery_attempts")
        .update({
          status:        outcome,
          error_message: errorMessage ?? null,
          metadata:      { retryAttempts: attemptCount, ...evidence },
        })
        .eq("id", deliveryAttemptId);

      if (error) {
        logger.warn(
          { err: error, deliveryAttemptId },
          "push retry: failed to update delivery attempt status",
        );
      }
    }
  }
}

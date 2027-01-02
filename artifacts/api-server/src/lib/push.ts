/**
 * Minimal Expo Push Notification helper.
 *
 * Uses the Expo Push API directly (no SDK dependency).
 * Silently no-ops if no tokens are provided or the request fails.
 *
 * Response body is parsed so per-token errors (e.g. DeviceNotRegistered) are
 * surfaced in logs rather than silently swallowed.
 *
 * Test slot: _setTestFetch(fn) injects a mock fetch implementation.
 * This is the same pattern as _setTestTokenProvider in pushTokenService.ts.
 * Has zero effect in production because tests never run in the Expo runtime.
 */

import { logger } from "./logger.js"; import { noteRequestStatus, problemForRequestErrors, problemForTicketError, reportPushProviderProblem } from "./pushProviderAlarm.js";

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

// Provider text may contain all or part of the token, even on failures.
const pushTicketCodes = new Set([
  "DeviceNotRegistered", "MessageTooBig", "MessageRateExceeded", "MismatchSenderId", "InvalidCredentials",
]);

export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, unknown>;
  /**
   * Delivery priority forwarded verbatim to the Expo Push API.
   * - "high"    → FCM high priority (wakes a backgrounded Android device) /
   *               APNs priority 10 (immediate delivery on iOS).
   * - "normal"  → FCM normal priority (device decides when to deliver) /
   *               APNs priority 5.
   * - "default" → Expo chooses; effectively "high" for iOS, "normal" for
   *               Android when no explicit value is set.
   * Use "high" for time-sensitive alerts such as incoming calls.
   */
  priority?: "default" | "normal" | "high";
  /**
   * Android notification channel ID.  The channel must be registered in the
   * app's AndroidManifest / app.json (android.notificationChannels) before the
   * push arrives.  For incoming calls use "incoming_calls_v2" which is registered
   * by the app at MAX importance so the notification surfaces as a heads-up overlay
   * rather than a shade-only entry on Android 8+.
   */
  channelId?: string;
  /**
   * OD-1012-LAY-4a: the tokens whose message carries Expo's iOS 15+
   * `interruptionLevel: "time-sensitive"` (APNs `interruption-level`). Every
   * other token gets no level field, i.e. the normal (active) level. The caller
   * lists only devices that themselves reported the entitlement; an unknown or
   * older build is never in it. Never `critical`: no field here can ask for it.
   * Serialisable, so a retried push (PushRetryQueue) keeps the same per-token levels.
   */
  timeSensitiveTokens?: string[]; /** The name this alert has on the phone (Expo `collapseId` on iOS, `tag` on Android; Apple allows 64 bytes): it is shown in place of one already there under the same name, also one the app set itself. */ replaceId?: string;
}

export interface PushTicket {
  status: "ok" | "error";
  id?: string;
  message?: string;
  details?: { error?: string };
}

export interface PushResult {
  sent: number;
  ticketIds?: string[];
  errors: Array<{ token: string; error: string; message?: string }>;
  /**
   * True when the failure was caused by a transient condition (network error,
   * a 5xx response from Expo, or 429) and the caller should retry.
   * False (or absent) for per-token errors such as DeviceNotRegistered.
   */
  retryable?: boolean;
}

// ── Test slot ─────────────────────────────────────────────────────────────────

let _testFetch: typeof fetch | null = null;

/**
 * Override the fetch implementation used by sendPushNotification in tests.
 * Pass null to restore the default global fetch.
 */
/** True in a test run (`node --test` sets NODE_TEST_CONTEXT in each test file's process), as lib/pushReceipts.ts tells it. */
function underTest(): boolean { return process.env.NODE_ENV === "test" || process.env.NODE_TEST_CONTEXT !== undefined; }
/** The text of the refusal below; a test that sees it forgot its provider stand-in. */
export const NO_PROVIDER_STAND_IN = "push: a test asked the real push provider (no stand-in is set); refused";
// Review N68 (2026-12-23): until now `_setTestFetch(null)` fell back to the real network, and a test that forgot to
// set its stand-in again sent a made-up message to the real provider. sendPushNotification now throws instead.
export function _setTestFetch(fn: typeof fetch | null): void {
  _testFetch = fn;
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Send a push notification to one or more Expo push tokens.
 * Tokens that are empty or non-Expo-format are silently dropped.
 *
 * Returns a PushResult summarising how many messages were accepted by Expo and
 * any per-token errors returned in the response body (e.g. DeviceNotRegistered).
 * The caller may use this to clean up stale tokens from the DB.
 */
export async function sendPushNotification(
  tokens: (string | null | undefined)[],
  payload: PushPayload,
  opts?: {
    /** Override the fetch implementation (for tests — prefer _setTestFetch). */
    fetchImpl?: typeof fetch;
  },
): Promise<PushResult> {
  const valid = tokens.filter(
    (t): t is string =>
      typeof t === "string" && t.startsWith("ExponentPushToken["),
  );

  if (valid.length === 0) return { sent: 0, errors: [] }; if (valid.length > PUSH_MAX_MESSAGES_PER_REQUEST) return sendPushInBatches(valid, payload, opts); // one line: the census cites lines below by number

  const messages = valid.map((to) => ({
    to,
    title: payload.title,
    body: payload.body,
    data: payload.data ?? {},
    sound: "default",
    // Forward the caller's priority so time-sensitive pushes (e.g. incoming
    // calls) use FCM high-priority delivery and APNs priority 10, which wakes
    // a backgrounded device. Omitting the field lets Expo choose its default.
    ...(payload.priority !== undefined ? { priority: payload.priority } : {}),
    // Forward the Android channel ID so the OS delivers the notification to
    // the correct channel (e.g. "incoming_calls_v2" with MAX importance).
    ...(payload.channelId !== undefined ? { channelId: payload.channelId } : {}),
    // iOS interruption level (OD-1012-LAY-4a), only for a token the caller listed.
    ...(payload.timeSensitiveTokens?.includes(to) ? { interruptionLevel: "time-sensitive" as const } : {}), ...(pushTtl(payload) !== undefined ? { ttl: pushTtl(payload) } : {}), ...(payload.replaceId ? { collapseId: payload.replaceId, tag: payload.replaceId } : {}),
  }));

  // Review N68: a test without a stand-in never reaches the real provider. Thrown here, outside the exchange below,
  // so that it is not taken for a network failure and queued as a retry: the test that forgot its stand-in fails.
  if (!opts?.fetchImpl && !_testFetch && underTest()) throw new Error(NO_PROVIDER_STAND_IN);
  const doFetch = opts?.fetchImpl ?? _testFetch ?? fetch;

  // One limit and one abort for the whole exchange, body included. `answered`
  // tells a request that never got a reply from one whose reply was accepted
  // but whose body did not arrive.
  let answered = false;
  try {
    const exchange = await withinPushTimeout(async (signal) => {
      const reply = await doFetch(EXPO_PUSH_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(messages),
        signal,
      });
      if (!reply.ok) return { reply, json: undefined as { data?: PushTicket[] } | undefined };
      answered = true;
      return { reply, json: await reply.json() as { data?: PushTicket[] } };
    }).catch((err: unknown) => {
      if (!answered) throw err;
      logger.warn("expo push: failed to parse response body");
      return null;
    });
    if (exchange === null) return { sent: valid.length, errors: [], unconfirmed: true };
    const res = exchange.reply;

    if (!res.ok) {
      logger.warn({ status: res.status }, "expo push: non-2xx response");
      // Owner decision J: refused credentials or a missing endpoint is the provider as a whole. Page.
      const systemic = noteRequestStatus(res.status);
      if (systemic) reportPushProviderProblem(systemic);
      // 429 is a refusal of THIS request, not of the message: nothing was accepted,
      // so sending it again cannot duplicate a push. Other 4xx replies say the
      // request itself is wrong, and repeating it would only be refused again.
      return refusedPush(res);
    }

    const json = exchange.json;
    noteRequestStatus(res.status);
    // A 2xx with request-level errors and no tickets is the provider refusing everybody (decision J).
    const requestProblem = !Array.isArray(json?.data) ? problemForRequestErrors((json as { errors?: unknown } | null)?.errors) : null;
    if (requestProblem) reportPushProviderProblem(requestProblem);
    if (!Array.isArray(json?.data) || json.data.length < valid.length) return withoutTickets(valid, json?.data);
    const tickets: PushTicket[] = json.data;

    let sent = 0;
    const errors: PushResult["errors"] = [];

    const ticketIds: string[] = [];
    const rateLimited: string[] = [];
    tickets.forEach((ticket, i) => {
      if (ticket.status === "ok") {
        sent++;
        if (typeof ticket.id === "string" && ticket.id.length > 0 && ticket.id.length <= 128) ticketIds.push(ticket.id);
      } else {
        const token  = valid[i] ?? "unknown";
        const errCode = ticket.details?.error ?? "unknown";
        if (errCode === "MessageRateExceeded" && valid[i]) rateLimited.push(valid[i]!);
        const errMsg  = ticket.message;
        const code = pushTicketCodes.has(errCode) ? errCode : "unknown";
        logger.warn({
          ticketIndex: i, errCode: code,
          errMsg: code === "DeviceNotRegistered"
            ? (errMsg === "The recipient device is not registered"
              ? "The recipient device is not registered"
              : "This device is not a registered push notification recipient")
            : undefined,
        }, "expo push: per-token error");
        errors.push({ token, error: errCode, message: errMsg });
        // Owner decision J: wrong project credentials are not this address's fault. Page (once per cause).
        const systemic = problemForTicketError(errCode);
        if (systemic) reportPushProviderProblem(systemic);
      }
    });

    if (errors.length > 0) {
      logger.warn(
        { errorCount: errors.length, totalSent: sent },
        "expo push: some tokens had errors",
      );
    }

    return {
      sent, errors, ...(ticketIds.length ? { ticketIds } : {}),
      // The provider took the request and refused these messages for now: not accepted, so sending
      // again cannot duplicate. See RETRY_RATE_LIMITED_SAFETY_PUSH: off, because a test pins "no retry".
      ...(rateLimited.length && retryRateLimitedSafetyPush && pushRetryClass(payload) === "safety" ? { retryable: true, retryTokens: rateLimited } : {}),
    };
  } catch (err) {
    logger.warn({ err }, "expo push: network error");
    // A connection that was never made carried nothing to the provider: a definite refusal.
    if (neverConnected(err)) return { sent: 0, errors: [], retryable: true };
    // No reply at all: the provider may or may not have taken the messages.
    return { sent: 0, errors: [], retryable: true, outcomeUnknown: true };
  }
}

// Declared here, merged into PushResult above, so the lines that the census
// documents cite in this file by number keep their place.
export interface PushResult {
  /**
   * Set when Expo answered the whole request with a non-2xx status: it accepted
   * none of the messages. A caller must not record such a send as delivered.
   */
  refusedStatus?: number; /** Of a split send: the addresses of the requests the provider refused for good (4xx). */ refusedTokens?: string[];
  /** Minimum wait after a transient refusal. Applies to this batch only. */
  retryAfterMs?: number;
  /** Compatibility fallback for an unreadable 2xx body. No ticket was observed. */
  unconfirmed?: boolean;
}

function refusedPush(response: Response): PushResult {
  const status = response.status;
  const retryable = status === 429 || status >= 500;
  const result: PushResult = { sent: 0, errors: [], retryable, refusedStatus: status };
  if (GATEWAY_STATUSES.has(status)) result.acceptancePossible = true;
  const value = retryable ? response.headers?.get("retry-after")?.trim() : null;
  if (!value) return result;

  // Date.parse also accepts fractions, signed numbers and local calendar dates.
  // Only parse the HTTP wire format, and reject dates that normalize on parsing.
  const now = Date.now();
  let delay: number;
  if (/^\d+$/.test(value)) {
    delay = Number(value) * 1000;
  } else if (/^-\d+$/.test(value)) {
    return result; // a wait that is already over
  } else {
    const target = Date.parse(value);
    // The provider asked for a wait and it cannot be read (a fraction, a list, another date
    // format). Asking again after five seconds could be earlier than it said, so the wait counts
    // as longer than any limit (owner decision D): the push expires instead.
    if (!Number.isFinite(target) || new Date(target).toUTCString() !== value) { result.retryAfterMs = RETRY_AFTER_UNREADABLE_MS; return result; }
    const serverTime = Date.parse(response.headers.get("date") ?? "");
    delay = target - (Number.isFinite(serverTime) ? serverTime : now);
  }
  if (delay > 0) {
    // A number too large to be a time counts the same way: too long, not no wait.
    result.retryAfterMs = Number.isSafeInteger(delay) && now + delay < Date.UTC(10000, 0) ? delay : RETRY_AFTER_UNREADABLE_MS;
  }
  return result;
}
/** A Retry-After that was sent and could not be read as a time, or is too large to be one. Longer than every limit, so the push expires. */
export const RETRY_AFTER_UNREADABLE_MS = Number.MAX_SAFE_INTEGER;

/** A positive Expo ticket is evidence of provider acceptance only. */
export function pushEvidence(result: PushResult): { pushTicketAccepted?: true; pushTicketIds?: string[] } {
  return result.sent > 0 && !result.unconfirmed && !result.refusedStatus ? {
    pushTicketAccepted: true, ...(result.ticketIds?.length ? { pushTicketIds: result.ticketIds } : {}),
  } : {};
}

/**
 * How long one exchange with the provider may take. It must stay well under
 * the retry worker's two-minute stale-claim threshold: a reply that outlives
 * the claim is discarded by the claim nonce, the attempt is never counted,
 * and the same push is sent again on every recovery, without end.
 * A request that times out has an unknown outcome and is retried like any
 * other network failure.
 */
export const PUSH_REQUEST_TIMEOUT_MS = 20_000;
let pushRequestTimeoutMs = PUSH_REQUEST_TIMEOUT_MS;

/** Shorten the provider timeout in tests. Pass null to restore it. */
export function _setTestPushTimeoutMs(ms: number | null): void {
  pushRequestTimeoutMs = ms ?? PUSH_REQUEST_TIMEOUT_MS;
}

// The race does not depend on the fetch implementation honouring the signal.
async function withinPushTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const limit = pushRequestTimeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`push provider did not answer within ${limit} ms`);
      controller.abort(error);
      reject(error);
    }, limit);
  });
  try {
    return await Promise.race([run(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** Expo accepts at most this many messages in one request and refuses a larger one whole. */
export const PUSH_MAX_MESSAGES_PER_REQUEST = 100;

export interface PushResult {
  /** Set only when a send was split: the addresses of the requests that asked to be retried. */
  retryTokens?: string[];
  /** A 2xx reply that carried fewer tickets than messages. What happened to the rest is unknown. */
  ticketsMissing?: number;
  /**
   * Set with `retryable` when no reply arrived (network error or the request
   * limit): the provider may already have accepted the push. Absent on a
   * definite refusal (429, 5xx, MessageRateExceeded), where sending again
   * cannot duplicate anything.
   */
  outcomeUnknown?: boolean;
  /**
   * Set with `retryable` on HTTP 500, 502 and 504. Something between this
   * server and the provider's queue failed, and the message may have been
   * accepted behind it. 429 and 503 say the request was turned away.
   */
  acceptancePossible?: boolean;
}

const GATEWAY_STATUSES: ReadonlySet<number> = new Set([500, 502, 504]);

/** Failures raised before any byte of the request left: refused or timed-out connect, failed name lookup. */
const NEVER_CONNECTED: ReadonlySet<string> = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);
function neverConnected(err: unknown): boolean {
  for (let e = err as { code?: unknown; cause?: unknown } | undefined, depth = 0; e && depth < 4; e = e.cause as typeof e, depth++) {
    if (typeof e.code === "string" && NEVER_CONNECTED.has(e.code)) return true;
  }
  return false;
}

/**
 * A 2xx reply with no ticket for some message says nothing about that message.
 * It is reported like an unreadable body (unconfirmed), never as accepted, and
 * not retried, because the provider may have taken it.
 */
function withoutTickets(valid: string[], data: unknown): PushResult {
  const seen = Array.isArray(data) ? data.length : 0;
  logger.warn({ messages: valid.length, tickets: seen }, "expo push: reply carried fewer tickets than messages");
  return { sent: valid.length, errors: [], unconfirmed: true, ticketsMissing: valid.length - seen };
}

async function sendPushInBatches(all: string[], payload: PushPayload, opts?: { fetchImpl?: typeof fetch }): Promise<PushResult> {
  const parts: Array<{ tokens: string[]; result: PushResult }> = [];
  for (let i = 0; i < all.length; i += PUSH_MAX_MESSAGES_PER_REQUEST) {
    const batch = all.slice(i, i + PUSH_MAX_MESSAGES_PER_REQUEST);
    parts.push({ tokens: batch, result: await sendPushNotification(batch, payload, opts) });
  }
  return mergePushResults(parts);
}

function mergePushResults(parts: Array<{ tokens: string[]; result: PushResult }>): PushResult {
  const merged: PushResult = { sent: 0, errors: [] };
  const ticketIds: string[] = [];
  const retryTokens: string[] = [];
  const refused = parts.filter((p) => p.result.refusedStatus !== undefined);
  for (const { tokens, result } of parts) {
    merged.errors.push(...result.errors);
    ticketIds.push(...(result.ticketIds ?? []));
    if (result.retryable) {
      retryTokens.push(...(result.retryTokens ?? tokens));
      if (result.outcomeUnknown) merged.outcomeUnknown = true;
      if (result.acceptancePossible) merged.acceptancePossible = true;
      if (result.retryTokens) merged.sent += result.sent;
      merged.retryAfterMs = Math.max(merged.retryAfterMs ?? 0, result.retryAfterMs ?? 0) || undefined;
      continue;
    }
    if (result.refusedStatus === undefined) merged.sent += result.sent; else (merged.refusedTokens ??= []).push(...tokens);
    if (result.unconfirmed) merged.unconfirmed = true;
    if (result.ticketsMissing) merged.ticketsMissing = (merged.ticketsMissing ?? 0) + result.ticketsMissing;
  }
  if (ticketIds.length) merged.ticketIds = ticketIds;
  if (retryTokens.length) { merged.retryable = true; merged.retryTokens = retryTokens; }
  if (refused.length === parts.length) merged.refusedStatus = refused[0]!.result.refusedStatus;
  return merged;
}

// Imported here, not at the top: the census documents cite lines of this file by number.
import { bandFor } from "../domain/telegraph/policies/attentionLadder.js";
/**
 * The two classes a retry is treated by. Safety is what must not be lost: the
 * categories `safety` and `safe_return` (Safe Return, SOS, need-help), and every
 * event the attention ladder puts in its P0_SAFETY band whatever its category
 * (a Buddy safety alert to administrators is filed under `admin`). Urgent
 * priority alone does not make a push safety: booking disputes, no-shows,
 * admin notices and layover warnings are urgent and keep the ordinary rules.
 *
 * `retryClassFor` is the one place that decides it, from the notice's own
 * category and event type. The router stores its answer with a queued retry
 * (`retryClass`), and `pushRetryClass` reads that first: the category and event
 * type in a push's data can be a producer's own (metadata is spread over them).
 */
export type PushRetryClass = "safety" | "other";
export function retryClassFor(about: { category?: unknown; eventType?: unknown }): PushRetryClass {
  if (about.category === "safety" || about.category === "safe_return") return "safety";
  return typeof about.eventType === "string" && bandFor(about.eventType) === "P0_SAFETY" ? "safety" : "other";
}
export function pushRetryClass(payload: PushPayload | undefined): PushRetryClass {
  const stored = (payload as { retryClass?: unknown } | undefined)?.retryClass;
  if (stored === "safety" || stored === "other") return stored;
  return retryClassFor((payload?.data ?? {}) as { category?: unknown; eventType?: unknown });
}

/**
 * Owner decision H (2026-12-18), ON. A 200 reply can refuse single messages
 * with MessageRateExceeded. Nothing was accepted for those addresses, so a
 * safety push queues a retry of exactly them; the provider's wait and the
 * push's lifetime apply. An ordinary push is not retried for it.
 */
export const RETRY_RATE_LIMITED_SAFETY_PUSH = true; // owner decision H, 2026-12-18
let retryRateLimitedSafetyPush: boolean = RETRY_RATE_LIMITED_SAFETY_PUSH;
/** @internal Only call from tests. Pass null to restore the setting. */
export function _setTestRetryRateLimited(on: boolean | null): void { retryRateLimitedSafetyPush = on ?? RETRY_RATE_LIMITED_SAFETY_PUSH; }

/** What sendPushNotification will send to. Anything else is dropped there without an error, so a list with none of these reaches nobody. */
export function isExpoPushAddress(token: unknown): token is string {
  return typeof token === "string" && token.startsWith("ExponentPushToken[");
}

/**
 * Does this per-address error mean the address itself is dead and may be deleted? Only when
 * the provider says the device is gone (`DeviceNotRegistered`). Owner decision J (2026-12-18):
 * `InvalidCredentials` is wrong project credentials, the provider side's fault. It used to
 * delete the address too, and after the credentials were repaired everybody pushed to in the
 * meantime stayed unreachable until their app registered again.
 */
export function addressIsGone(errorCode: string): boolean {
  return errorCode === "DeviceNotRegistered";
}

/**
 * Review of 2026-12-19, repair 2. Declared here, merged into PushPayload above, so the lines the
 * census documents cite in this file keep their place.
 */
export interface PushPayload {
  /**
   * Expo's `ttl`: for how many seconds the provider may keep the message for a device it cannot
   * reach now. After that the provider drops it. The sender passes what is left of the push's
   * useful time (owner decision E), so a call does not ring minutes late and an alert that is
   * over is not shown hours later when a phone comes back. Absent: the provider's own default
   * (weeks). Whole seconds, zero or more; zero asks for one delivery attempt and no keeping.
   */
  ttl?: number;
}
/** The `ttl` to send: a whole number of seconds, never negative; undefined when the payload names none or names something that is not a time. */
export function pushTtl(payload: PushPayload | undefined): number | undefined {
  const ttl = payload?.ttl;
  return typeof ttl === "number" && Number.isFinite(ttl) ? Math.max(0, Math.floor(ttl)) : undefined;
}

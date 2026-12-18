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

import { logger } from "./logger.js";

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
  timeSensitiveTokens?: string[];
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

  if (valid.length === 0) return { sent: 0, errors: [] };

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
    ...(payload.timeSensitiveTokens?.includes(to) ? { interruptionLevel: "time-sensitive" as const } : {}),
  }));

  const doFetch = opts?.fetchImpl ?? _testFetch ?? fetch;

  try {
    const res = await doFetch(EXPO_PUSH_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(messages),
    });

    if (!res.ok) {
      logger.warn({ status: res.status }, "expo push: non-2xx response");
      // 429 is a refusal of THIS request, not of the message: nothing was accepted,
      // so sending it again cannot duplicate a push. Other 4xx replies say the
      // request itself is wrong, and repeating it would only be refused again.
      return refusedPush(res);
    }

    let tickets: PushTicket[] = [];
    try {
      const json = await res.json() as { data?: PushTicket[] };
      tickets = json.data ?? [];
    } catch {
      logger.warn("expo push: failed to parse response body");
      return { sent: valid.length, errors: [], unconfirmed: true };
    }

    let sent = 0;
    const errors: PushResult["errors"] = [];

    const ticketIds: string[] = [];
    tickets.forEach((ticket, i) => {
      if (ticket.status === "ok") {
        sent++;
        if (typeof ticket.id === "string" && ticket.id.length > 0 && ticket.id.length <= 128) ticketIds.push(ticket.id);
      } else {
        const token  = valid[i] ?? "unknown";
        const errCode = ticket.details?.error ?? "unknown";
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
      }
    });

    if (errors.length > 0) {
      logger.warn(
        { errorCount: errors.length, totalSent: sent },
        "expo push: some tokens had errors",
      );
    }

    return { sent, errors, ...(ticketIds.length ? { ticketIds } : {}) };
  } catch (err) {
    logger.warn({ err }, "expo push: network error");
    return { sent: 0, errors: [], retryable: true };
  }
}

// Declared here, merged into PushResult above, so the lines that the census
// documents cite in this file by number keep their place.
export interface PushResult {
  /**
   * Set when Expo answered the whole request with a non-2xx status: it accepted
   * none of the messages. A caller must not record such a send as delivered.
   */
  refusedStatus?: number;
  /** Minimum wait after a transient refusal. Applies to this batch only. */
  retryAfterMs?: number;
  /** Compatibility fallback for an unreadable 2xx body. No ticket was observed. */
  unconfirmed?: boolean;
}

function refusedPush(response: Response): PushResult {
  const status = response.status;
  const retryable = status === 429 || status >= 500;
  const result: PushResult = { sent: 0, errors: [], retryable, refusedStatus: status };
  const value = retryable ? response.headers?.get("retry-after")?.trim() : null;
  if (!value) return result;

  // Date.parse also accepts fractions, signed numbers and local calendar dates.
  // Only parse the HTTP wire format, and reject dates that normalize on parsing.
  const now = Date.now();
  let delay: number;
  if (/^\d+$/.test(value)) {
    delay = Number(value) * 1000;
  } else {
    const target = Date.parse(value);
    if (!Number.isFinite(target) || new Date(target).toUTCString() !== value) return result;
    const serverTime = Date.parse(response.headers.get("date") ?? "");
    delay = target - (Number.isFinite(serverTime) ? serverTime : now);
  }
  if (Number.isSafeInteger(delay) && delay > 0 && now + delay < Date.UTC(10000, 0)) {
    result.retryAfterMs = delay;
  }
  return result;
}

/** A positive Expo ticket is evidence of provider acceptance only. */
export function pushEvidence(result: PushResult): { pushTicketAccepted?: true; pushTicketIds?: string[] } {
  return result.sent > 0 && !result.unconfirmed && !result.refusedStatus ? {
    pushTicketAccepted: true, ...(result.ticketIds?.length ? { pushTicketIds: result.ticketIds } : {}),
  } : {};
}

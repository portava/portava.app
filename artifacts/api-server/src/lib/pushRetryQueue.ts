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
import { NotificationPreferenceService } from "../services/notifications/NotificationPreferenceService.js";
import type { NotificationPriority } from "../services/notifications/NotificationTemplateService.js";
import { addressIsGone, isExpoPushAddress, pushEvidence, pushRetryClass, retryClassFor, sendPushNotification, type PushPayload, type PushRetryClass } from "./push.js";
import { clearDeadTokens } from "./pushTokenCleanup.js";
import { isCurrentWithdrawalRetry, WITHDRAWAL_PUSH } from "./eventOfferPushAudience.js";
import { isFlagEnabled, readFlagState } from "./featureFlags.js";
import {
  ALL_CLEAR_SINCE, BUDDY_ALERT_NOT_OPEN, CHECKED_IN_SINCE, EVENT_NO_LONGER_STANDS, GATE_REFUSES_NOW, HELP_REQUEST_SINCE, LEFT_CONVERSATION, MUTED_CONVERSATION,
  WAITLIST_OFFER_BODY, RetryCheckUnreadable, alertNoLongerTrue, conversationNoLongerWantsIt, eventNoLongerStands, gateRefusesNow, currentPushAddresses, leftTheConversation, safeReturnTextNow, type RetryNotice,
} from "./pushRetrySafety.js";
import { noticeAudienceAllowed } from "../services/notifications/noticeAudience.js"; import { endedSessionAddressesOf } from "./pushSessionGate.js";
import { noticeEventTime } from "./noticeEventTime.js"; import { ALLOWANCE_REFUSALS, ALLOWANCE_UNAVAILABLE, allowanceOutcome, directPushKind, settleAllowance, storedHold, takeForRetry, type AllowanceHold, type AllowanceOutcome } from "./notificationAllowance.js";
import { readDueReceipts, reportOwedReceiptAlarms } from "./pushReceipts.js";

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

/** Review repair 6: the most rows one pass claims, and the most rows one process holds claimed over all its passes. */
export const CLAIM_PER_PASS = 50;
/** Review repair 6: how many claimed rows a pass works on at the same time. */
export const HANDLE_AT_ONCE = 10;
/** A claimed row whose turn comes later than this before its claim goes stale is given back unsent. A send may take 20 seconds (PUSH_REQUEST_TIMEOUT_MS) and the checks before it a few more. */
const CLAIM_TURN_MARGIN_MS = 45_000;
let claimPerPass: number = CLAIM_PER_PASS;
let handleAtOnce: number = HANDLE_AT_ONCE;
/** @internal Only call from tests. Pass null to restore the limits. */
export function _setTestClaimLimits(v: { perPass?: number; atOnce?: number } | null): void { claimPerPass = v?.perPass ?? CLAIM_PER_PASS; handleAtOnce = v?.atOnce ?? HANDLE_AT_ONCE; }

/** How often one process reads delayed receipts and looks for attempts left pending. */
const HOUSEKEEPING_EVERY_MS = 60_000;
let housekeepingEveryMs: number = HOUSEKEEPING_EVERY_MS;
/** @internal Only call from tests: 0 runs the housekeeping on every pass. Pass null to restore the pace. */
export function _setTestHousekeepingEveryMs(ms: number | null): void { housekeepingEveryMs = ms ?? HOUSEKEEPING_EVERY_MS; }
/** A pending attempt is left to its own worker for this long. Older unfinished attempts remain eligible. */
const LEFT_ATTEMPT_GRACE_MS = 2 * 60_000;
const LEFT_ATTEMPTS_PER_PASS = 50;

/**
 * Owner decision D (2026-12-18). The longest wait a provider may ask for with Retry-After. A
 * wait up to this limit, and inside what is left of the push's useful time, is kept as the
 * provider gave it. A longer one is not cut short: asking again early is what the provider
 * said not to do. The push expires instead (WAIT_TOO_LONG), with the alarm for a safety push.
 */
export const MAX_PROVIDER_WAIT_MS = 15 * 60 * 1_000;
/**
 * Owner decision F (2026-12-18). The provider answered with success but gave no ticket for
 * every address (or a reply that could not be read). That is not evidence enough for `sent`
 * and not a reason to send again. The queue row and the attempt end as `accepted_unconfirmed`:
 * final for automatic sending, counted for monitoring, never reported as sent. The queue
 * status needs migration 4400; a database without it refuses the status (check violation
 * 23514) and the row is then ended as `failed` with NO_STATUS_YET, still never as `sent`.
 */
export const ACCEPTED_UNCONFIRMED = "accepted_unconfirmed";
export const NO_STATUS_YET = "accepted_unconfirmed: the provider answered with success and no ticket; this database has no such status yet (migration 4400)";
type FinalState = "sent" | "failed" | typeof ACCEPTED_UNCONFIRMED;
/** The end of an ordinary push whose counted sends are used up (decision C). */
export const ATTEMPTS_USED_UP = "all send attempts are used up";
export const WAIT_TOO_LONG = "expired: the provider asked to wait longer than the limit or than this push stays useful";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The wait the provider asked for, or "expire" when it is over the limit or ends after the push's useful time. */
function providerWait(retryAfterMs: number | undefined, payload: PushPayload | undefined, since: unknown, nowMs: number, backed = true, noticeKind?: unknown): number | "expire" {
  const wanted = Math.max(retryAfterMs ?? 0, 0);
  if (wanted > MAX_PROVIDER_WAIT_MS) return "expire";
  return wanted > 0 && !stillUseful(payload, since, new Date(nowMs + wanted).toISOString(), backed, noticeKind) ? "expire" : wanted;
}

/**
 * Owner decision E (2026-12-18): how long after its ORIGINAL EVENT a push may still be sent.
 * A retry never extends it. An event that is no longer true ends the push at once, whatever
 * is left (the deliberate stops below).
 *
 * The original event time is, in this order:
 *   1. `eventAt` in the stored payload: the notice's created_at as the first dispatch held it
 *      (the router stores it when it queues the retry);
 *   2. the notice's created_at, read from the database (rows queued before `eventAt` existed);
 *   3. the retry row's own created_at: a push with no notice behind it has no other time,
 *      and for the others it is later than the event only by the first dispatch.
 * The database sets (3) on every row, so a time is never missing.
 *
 * Fifteen minutes for an ordinary push, with a provider wait of up to fifteen (decision D):
 * a wait that ends after the lifetime expires the push, so a long wait usually does.
 */
export const PUSH_USEFUL_FOR_MS: Readonly<Record<string, number>> = {
  // A call stops ringing after 45 seconds, and is one attempt.
  "call.incoming": 45 * 1_000,
  // Every return warning (`layover.return.*`: leave now, get help, start heading back).
  // "or until the relevant event": the retry has no reader for that event yet, so only the ten minutes apply here.
  layover_return: 10 * 60 * 1_000,
  // Need Help.
  "circle.need_help_host_alert": 15 * 60 * 1_000,
  "needs_help_triggered": 15 * 60 * 1_000,
  // ALL CLEAR.
  "telegraph.safety_all_clear": 15 * 60 * 1_000,
  "safe_return.cleared": 15 * 60 * 1_000,
  "safe_return.missed": 30 * 60 * 1_000,
  // Any other push of the safety class (category safety or safe_return).
  safety: 30 * 60 * 1_000,
  // A push with no notice or event behind it. One that names an event or a trip in its data has
  // one behind it (event cancelled, event postponed, a trip invitation) and gets the ordinary life.
  unbacked: 5 * 60 * 1_000,
  default: 15 * 60 * 1_000,
};

export { pushRetryClass, type PushRetryClass };

/**
 * Owner decision G (2026-12-18), one setting per class: yes for a safety push, no for
 * every other. Send again when the provider may already have accepted the push? Two
 * kinds of failure leave that open:
 *   - no reply came back (a network error after the request left, or the
 *     request limit ran out);
 *   - HTTP 500, 502 or 504: something in front of the provider's queue failed.
 * `true` sends again and risks a duplicate (one alert has been accepted 17
 * times in an hour of 502s). `false` ends the retry at once, with the outcome
 * recorded as unknown, and risks losing the push. The owner accepted the
 * duplicate for a safety alert and not for anything else.
 *
 * 429, 503 and a connection that was never made are not covered: nothing was
 * accepted, so sending again cannot duplicate.
 */
export const RESEND_WHEN_ACCEPTANCE_UNKNOWN: Readonly<Record<PushRetryClass, boolean>> = {
  safety: true,
  other: false, // owner decision G, 2026-12-18: no second ordinary push when the first may have been accepted
};
let resendWhenUnknown: Readonly<Record<PushRetryClass, boolean>> = RESEND_WHEN_ACCEPTANCE_UNKNOWN;
/** @internal Only call from tests. Pass null to restore the setting. */
export function _setTestResendWhenUnknown(v: Readonly<Record<PushRetryClass, boolean>> | null): void { resendWhenUnknown = v ?? RESEND_WHEN_ACCEPTANCE_UNKNOWN; }

/**
 * Owner decision J: a lost safety alert uses an eligible fallback channel. None exists in this
 * system today (no text-message or other authorised second channel), and none is introduced
 * here; the record of a lost alert says so in as many words instead of leaving it out.
 */
export const NO_FALLBACK_CHANNEL = "none: no fallback channel is configured";
/** What the delivery attempt of a safety alert that reached nobody carries, wherever it ended. */
export const LOST_ALERT_RECORD = { operationalFailure: true, fallbackChannel: NO_FALLBACK_CHANNEL } as const;

export const OUTCOME_UNKNOWN = "outcome unknown: the provider may have accepted this push";

/**
 * A safety push that the provider refused (429, 5xx, or a connection that was
 * never made) is asked again until its useful time runs out, not three times:
 * an outage of a few minutes must not lose it. Refusals are counted apart from
 * lost replies, which keep their own limit of `max_attempts`. Seconds before
 * each further attempt; the last value repeats.
 */
const SAFETY_RETRY_DELAYS_SECONDS = [5, 15, 30, 60, 120, 300] as const;

/** The words in the lifetime table that name a class, not an event type. */
const CLASS_KEYS: ReadonlySet<string> = new Set(["default", "safety", "unbacked", "layover_return"]);

/**
 * The notice's OWN event type. The `data.eventType` sent to the phone is not it: a producer's
 * metadata is spread over the router's fields, so a "leave now" warning travels as
 * `flight_delay`. The router stores the notice's event type beside the event time (`eventKind`);
 * a row from before that, or one with no notice, falls back to the notice row when the caller
 * has read it, and last to `data.eventType`.
 */
function eventKindOf(payload: PushPayload | undefined, noticeKind?: unknown): string | undefined {
  const stored = (payload as { eventKind?: unknown } | undefined)?.eventKind;
  const kind = typeof stored === "string" ? stored : typeof noticeKind === "string" ? noticeKind : (payload?.data as { eventType?: unknown } | undefined)?.eventType;
  return typeof kind === "string" ? kind : undefined;
}

/** Does something stand behind this push: a notice, or an event or trip its data names? */
export function pushIsBacked(notificationId: unknown, payload: PushPayload | undefined): boolean {
  const data = (payload?.data ?? {}) as { eventId?: unknown; tripId?: unknown };
  return notificationId != null || typeof data.eventId === "string" || typeof data.tripId === "string";
}

/** The lifetime that applies: the kind's own, else the safety class's, else five minutes for a push with nothing behind it, else the ordinary one. */
export function pushLifetimeMs(payload: PushPayload | undefined, backed = true, noticeKind?: unknown): number {
  const kind = eventKindOf(payload, noticeKind);
  if (kind !== undefined && !CLASS_KEYS.has(kind) && Object.hasOwn(PUSH_USEFUL_FOR_MS, kind)) return PUSH_USEFUL_FOR_MS[kind]!;
  if (kind?.startsWith("layover.return.")) return PUSH_USEFUL_FOR_MS.layover_return!;
  // The class goes by the notice's own kind as well: a safety alert filed under another category
  // (rent_buddy.safety_alert_open is `admin`, band P0_SAFETY) is a safety push whatever the data sent to the phone says.
  if (pushRetryClass(payload) === "safety" || retryClassFor({ eventType: kind }) === "safety") return PUSH_USEFUL_FOR_MS.safety!;
  return backed ? PUSH_USEFUL_FOR_MS.default! : PUSH_USEFUL_FOR_MS.unbacked!;
}

/** Owner decision C/E: an incoming call is one attempt. It is never queued, and a row found queued is ended unsent. */
export const SINGLE_ATTEMPT_KIND = "call.incoming";
export const SINGLE_ATTEMPT = "an incoming call is a single attempt: it is not sent again";
export function isSingleAttempt(payload: PushPayload | undefined, noticeKind?: unknown): boolean {
  return eventKindOf(payload, noticeKind) === SINGLE_ATTEMPT_KIND || (payload?.data as { eventType?: unknown } | undefined)?.eventType === SINGLE_ATTEMPT_KIND;
}

/** `eventAt` from the stored payload when it is a readable time. */
function storedEventTime(payload: PushPayload | undefined): string | undefined {
  const at = (payload as { eventAt?: unknown } | undefined)?.eventAt;
  return typeof at === "string" && Number.isFinite(Date.parse(at)) ? at : undefined;
}

/**
 * Where the lifetime starts: the event time, but never later than the time the retry was queued.
 * An event time in the future (a clock jump, a bad import) must not lengthen the life.
 */
function lifetimeStart(eventTime: unknown, queuedAt: unknown): unknown {
  const event = typeof eventTime === "string" ? Date.parse(eventTime) : NaN;
  const queued = typeof queuedAt === "string" ? Date.parse(queuedAt) : NaN;
  if (!Number.isFinite(event)) return queuedAt;
  return Number.isFinite(queued) && queued < event ? queuedAt : eventTime;
}

function stillUseful(payload: PushPayload | undefined, since: unknown, now: string, backed = true, noticeKind?: unknown): boolean {
  const from = typeof since === "string" ? Date.parse(since) : NaN;
  if (!Number.isFinite(from)) return true;
  return Date.parse(now) - from <= pushLifetimeMs(payload, backed, noticeKind);
}

/**
 * The first dispatch and its recovery pass ask this before they send (decision E applies to
 * them too): is a notice of this kind, made at `createdAt`, past its lifetime at `nowMs`?
 */
export function noticePushExpired(notice: { eventType: string; category?: string | null; createdAt: string; metadata?: unknown }, nowMs: number): boolean {
  const payload = { title: "", body: "", data: { category: notice.category ?? undefined } } as PushPayload;
  return !stillUseful(payload, noticeEventTime(notice.createdAt, notice.metadata), new Date(nowMs).toISOString(), true, notice.eventType);
}

/**
 * Review of 2026-12-19, repair 2: what is left of a push's useful time, in whole seconds, for
 * the provider's `ttl` (lib/push.ts). Until this existed no push carried an expiry: a call that
 * may ring for 45 seconds, or an SOS that is useful for 30 minutes, was kept by the provider for
 * weeks and shown whenever the phone came back. Counted from the same start as the lifetime
 * itself, at the first dispatch and again at every retry, so a retry never extends it. A start
 * that cannot be read gives the whole lifetime, as `stillUseful` treats it.
 */
export function pushTtlSeconds(payload: PushPayload | undefined, since: unknown, nowMs: number, backed = true, noticeKind?: unknown): number {
  const life = pushLifetimeMs(payload, backed, noticeKind);
  const from = typeof since === "string" ? Date.parse(since) : NaN;
  const left = Number.isFinite(from) ? Math.min(life, from + life - nowMs) : life;
  return Math.max(0, Math.floor(left / 1_000));
}
/** The same for a notice at its first dispatch. */
export function noticePushTtlSeconds(notice: { eventType: string; category?: string | null; createdAt: string; metadata?: unknown }, nowMs: number): number {
  const payload = { title: "", body: "", data: { category: notice.category ?? undefined } } as PushPayload;
  return pushTtlSeconds(payload, noticeEventTime(notice.createdAt, notice.metadata), nowMs, true, notice.eventType);
}
/** The time a first dispatch stores as `eventAt`: the notice's original event (lib/noticeEventTime.ts). */
export function noticeEventAt(notice: { createdAt: string; metadata?: unknown }): string { return noticeEventTime(notice.createdAt, notice.metadata); }

/**
 * The first dispatch checks the recipient's account, blocks and trip membership.
 * A retry can run long after, also after push was switched off and on again,
 * so every claim asks the same function again. It has only what the notice row
 * records: the producer's sender and trip context is not kept with the retry.
 *
 * Blocks (both directions, against the stored actor) and trip membership are
 * read on every retry. The account state is left out only for a safety push
 * whose first dispatch did not ask it either.
 */
function audienceStillAllowed(db: SupabaseClient, notice: RetryNotice, parts: { account: boolean }): Promise<boolean> {
  return noticeAudienceAllowed(db, {
    userId: notice.user_id, actorId: notice.actor_id, category: notice.category,
    sourceType: notice.source_type, sourceId: notice.source_id,
  }, {}, parts);
}

let _testAlarmFn: ((fields: Record<string, unknown>, message: string) => void) | null = null;
/** @internal Only call from tests. Pass null to restore the logger. */
export function _setTestRetryAlarm(fn: typeof _testAlarmFn): void { _testAlarmFn = fn; }

let _testAudienceFn: ((db: SupabaseClient, notice: RetryNotice, parts: { account: boolean }) => Promise<boolean>) | null = null;
/** @internal Only call from tests. Pass null to restore the real audience readers. */
export function _setTestRetryAudience(fn: typeof _testAudienceFn): void { _testAudienceFn = fn; }

const NOTICE_GONE = "notice dismissed, expired or gone before the retry";
/** Ends that are a decision about the recipient or the notice, not a lost alert. They raise no alarm. */
/**
 * Owner decision E (2026-12-18), the part that needs no table: before every retry the
 * recipient's push preferences and quiet hours are read again, with the filter the first
 * dispatch used (NotificationPreferenceService.filterChannels), so its safety exemption is
 * the same one: an urgent notice or the admin category goes out whatever the preferences say.
 * Only a row the first dispatch put through that filter is checked: the router stores the
 * notice's priority in the payload, other senders (calls, withdrawals) do not.
 *   - push turned off, the category muted, or quiet hours now: the retry ends, as the first
 *     dispatch would have suppressed it, with no alarm (the recipient decided);
 *   - preferences unreadable: an exempt notice is sent, as at the first dispatch; any other
 *     waits without using an attempt, because an unread choice is not consent.
 */
export const PUSH_NOT_WANTED_NOW = "the recipient has turned this push off, or it is their quiet time, at the time of the retry";
async function pushStillWanted(
  db: SupabaseClient, userId: string, payload: PushPayload | undefined, notice?: { category?: string | null; priority?: string | null } | null,
): Promise<boolean> {
  const data = (payload?.data ?? {}) as { priority?: unknown; category?: unknown; notificationId?: unknown; type?: unknown };
  const marks = (payload ?? {}) as RetryMarks;
  const routed = typeof data.priority === "string" && data.notificationId != null;
  // A withdrawal takes an earlier push back. Holding it for quiet hours would leave that push standing.
  if (!routed && data.type === WITHDRAWAL_PUSH) return true;
  // The notice's own priority and category, in the order they can be trusted: the notice row,
  // what the router stored with the retry, then the data that travels to the phone, which a
  // producer's metadata can overwrite. A push sent without a notice (lib/pushWithRetry.ts) names
  // neither: it is checked as an ordinary push, or as urgent when it is a safety push.
  const priority = notice?.priority ?? marks.noticePriority ?? (routed ? data.priority as string : undefined)
    ?? (pushRetryClass(payload) === "safety" ? "urgent" : "normal");
  const category = notice?.category ?? marks.noticeCategory ?? (typeof data.category === "string" ? data.category : undefined);
  const service = new NotificationPreferenceService(db);
  const { prefs, readFailed } = await service.getPreferencesResult(userId);
  const categories = await service.getCategoryPreferencesResult(userId);
  if (readFailed || categories.readFailed) {
    if (priority === "urgent" || category === "admin") return true;
    throw new RetryCheckUnreadable("push retry: notification preferences unreadable");
  }
  const forCategory = categories.categoryPrefs.find((c) => c.category === category);
  return service.filterChannels(["push"], prefs, forCategory, priority as NotificationPriority, category).length > 0;
}
/**
 * Review of 2026-12-19, repair 5: the same question at the FIRST send of a push that does not go
 * through the router (lib/pushWithRetry.ts). Until now only its retry asked; the first send went
 * out to a person with push switched off or in their quiet time. Throws RetryCheckUnreadable
 * when the preferences cannot be read and the push is not exempt.
 */
export function pushWantedNow(db: SupabaseClient, userId: string, payload: PushPayload | undefined, about?: { category?: string | null; priority?: string | null } | null): Promise<boolean> {
  return (_testPushStillWantedFn ?? pushStillWanted)(db, userId, payload, about);
}
let _testGateFn: typeof gateRefusesNow | null = null;
/** @internal Only call from tests. */
export function _setTestRetryGate(fn: typeof gateRefusesNow | null): void { _testGateFn = fn; }
let _testPushStillWantedFn: typeof pushStillWanted | null = null;
export function _setTestPushStillWanted(fn: typeof pushStillWanted | null): void { _testPushStillWantedFn = fn; }

/** `last_error` of a first dispatch's started claim while that dispatch is under way. */
export const FIRST_DISPATCH_STARTED = "first dispatch started; its outcome is not recorded yet";
/** A started claim found after its dispatch had recorded an outcome: only the claim's removal was lost. */
export const FIRST_DISPATCH_RECORDED = "the first dispatch recorded its outcome; only its started claim was left";
/** The started claim of one first dispatch: the row and the nonce it is held under. */
export interface StartedDispatch { id: string; nonce: string }
/** The claim stored BEFORE a safety notice is stored or routed; the provider has not been asked under it. */
export const EARLY_CLAIM = "claimed before the notice was stored or routed; nothing has been sent yet";
/** An early claim whose notice was handled by another dispatch, which has its own record or its own claim. */
export const OTHER_DISPATCH_HAS_IT = "another dispatch of this notice recorded its outcome or holds its own claim";
/** How long an early claim whose notice is not there yet waits before it is looked at again. */
export const EARLY_CLAIM_RECHECK_SECONDS = 120;
/** Tries of the write that turns an early claim into the started claim, and the wait between them (times the try). */
export const UPGRADE_CLAIM_TRIES = 3;
export const UPGRADE_CLAIM_WAIT_MS = 100;
/**
 * Did this ended queue row reach the provider? `sent` and `accepted_unconfirmed`, and a `failed` row whose text starts
 * with "accepted_unconfirmed:" (a database without migration 4400, or one rolled back past it, stores the status so).
 * Any other `failed` row is NOT proof of anything: some failures raise no alarm and others still owe theirs.
 */
export function queueRowAccepted(status: unknown, lastError: unknown): boolean {
  if (status === "sent" || status === ACCEPTED_UNCONFIRMED) return true;
  return status === "failed" && typeof lastError === "string" && lastError.startsWith(`${ACCEPTED_UNCONFIRMED}:`);
}
/** What the recorded history of a notice's push says. "accepted": the provider took it. "reported": a loss was recorded
 *  with its alarm (the alarm is raised before the record is written). "decided": deliberately not sent. "other": a final
 *  record that proves none of these. */
export type NoticeOutcome = "accepted" | "reported" | "decided" | "other";
export function pushAttemptOutcome(status: unknown, metadata: unknown): NoticeOutcome {
  if (status === "sent" || status === "delivered" || status === ACCEPTED_UNCONFIRMED) return "accepted";
  if (metadata && typeof metadata === "object" && (metadata as { operationalFailure?: unknown }).operationalFailure === true) return "reported";
  return status === "suppressed" ? "decided" : "other";
}
/**
 * A push attempt written when the push was only postponed, not decided: `pending` beside a queued retry, or the
 * record of a failed read ("...; queued for retry", "push_tokens_unreadable"). The texts are NotificationRouter's.
 */
export function pushAttemptIsInterim(status: unknown, errorMessage: unknown): boolean {
  if (status === "pending") return true;
  return typeof errorMessage === "string" && (errorMessage.endsWith("; queued for retry") || errorMessage === "push_tokens_unreadable");
}
/** The recorded reason of a dispatch that knew the push must not go out (a suppressed push attempt). */
export const REFUSED_AUDIENCE = "refused at dispatch: the recipient may no longer get it";
export const REFUSED_PRIVACY = "refused at dispatch: blocked by the privacy guard";
/** A claim removed because another early claim of the same notice is already waiting in the queue. */
export const SPARE_CLAIM = "another claim of this notice is waiting";
/** An early claim whose notice was never stored: its producer died first, and promised nobody anything. */
export const NOTICE_NEVER_STORED = "the notice of this claim was never stored";
const PUSH_CLAIM = Symbol.for("rumazi.notification.pushClaim");
/** The early claim `NotificationService` stored for this row, taken off it (a spread copy of the row carries it too; the first router call uses it). */
export function takePushClaim(row: object): StartedDispatch | null {
  const held = (row as Record<symbol, unknown>)[PUSH_CLAIM] as StartedDispatch | undefined;
  if (held) delete (row as Record<symbol, unknown>)[PUSH_CLAIM];
  return held ?? null;
}
export function holdPushClaim(row: object, claim: StartedDispatch): void { (row as Record<symbol, unknown>)[PUSH_CLAIM] = claim; }

const DELIBERATE_ENDS: ReadonlySet<string> = new Set([
  PUSH_NOT_WANTED_NOW, FIRST_DISPATCH_RECORDED,
  // Older workers recorded these terminal refusals on the claim itself.
  REFUSED_AUDIENCE, REFUSED_PRIVACY,
  NOTICE_GONE, "recipient may no longer receive this notice", LEFT_CONVERSATION, "recipient has archived the conversation", MUTED_CONVERSATION,
  "withdrawal no longer current or allowed", CHECKED_IN_SINCE, ALL_CLEAR_SINCE, HELP_REQUEST_SINCE, GATE_REFUSES_NOW, EVENT_NO_LONGER_STANDS, BUDDY_ALERT_NOT_OPEN, ...ALLOWANCE_REFUSALS,
]);

/** The notice behind a retry, or null when it is gone. Throws when it cannot be read, so nothing is sent blind. */
async function readNotice(db: SupabaseClient, notificationId: string): Promise<RetryNotice | null> {
  const { data, error } = await db.from("notifications")
    .select("id, user_id, actor_id, category, event_type, source_type, source_id, priority, created_at, dismissed_at, expires_at, metadata").eq("id", notificationId).maybeSingle();
  if (error) throw new RetryCheckUnreadable("push retry: notice state unreadable");
  return (data as RetryNotice | null) ?? null;
}

/** What the worker keeps with a queued payload. None of it is sent to the provider. */
/** How long a final row keeps its owed-alarm mark before another worker reports it: longer than a worker needs to raise the alarm itself. */
const OWED_ALARM_GRACE_MS = 60_000;
/** How long a pass that took an owed alarm has to raise it and take the mark off, before another pass may. */
const OWED_ALARM_TAKEN_MS = 2 * 60_000;
/** How long a safety retry with no address to send to waits before it looks again. */
const NO_ADDRESS_WAIT_SECONDS = 30;

/**
 * The addresses of one provider request that were taken: those it does not ask to be sent again
 * and reports no error for. Empty unless the push client names the refused ones (`retryTokens`),
 * because without that a retryable result says nothing about single addresses.
 */
export function acceptedAddresses(asked: readonly string[], result: { retryTokens?: string[]; errors: Array<{ token: string }> }): string[] {
  if (!result.retryTokens) return [];
  const refused = new Set(result.retryTokens);
  return asked.filter((t) => isExpoPushAddress(t) && !refused.has(t) && !result.errors.some((e) => e.token === t));
}

interface RetryMarks {
  /** An early claim a worker has put back: no dispatch holds it any more, and it waits for an outcome or its turn. */
  waited?: boolean; /** 4508: the unit of the shared allowance this push holds. Taken once; the end of the row settles it. */ allowance?: AllowanceHold;
  /** The first dispatch asked the audience check. */
  audienceChecked?: boolean;
  /** Some earlier attempt may have been accepted (no reply, or 500/502/504). */
  outcomeUnknown?: boolean;
  /** Attempts that ended with no reply at all, the first dispatch included. */
  lostReplies?: number;
  /** Addresses the provider has already accepted this push for. */
  accepted?: string[];
  /** Set just before the provider is asked; gone again once that attempt's result is written. */
  asked?: boolean;
  /** Stored by an earlier build when the first dispatch was told to wait too long (decision D). Such a push is now ended at the first dispatch and never stored; a row that carries the mark is ended without sending. */
  waitTooLong?: boolean;
  /** The original event time (decision E): the notice's created_at as the first dispatch held it. */
  eventAt?: string;
  /** The class the first dispatch decided from the notice's own category and event type (`retryClassFor`). */
  retryClass?: PushRetryClass;
  /** The notice's own event type, category and priority: the copies in `data` can be a producer's. The lifetime is read from the event type. */
  eventKind?: string;
  noticeCategory?: string;
  noticePriority?: string;
  /** Written by the final write of a lost safety push: its alarm is still owed. Taken off once the alarm was raised. */
  alarmOwed?: boolean;
  /** The row is the started claim of a safety push's first dispatch (startFirstDispatch). */
  firstDispatch?: boolean;
  /** Before the first provider attempt. The worker must reload the notice before sending. */
  early?: boolean;
}
const MARK_KEYS = ["audienceChecked", "outcomeUnknown", "lostReplies", "accepted", "asked", "waitTooLong", "eventAt", "retryClass", "eventKind", "noticeCategory", "noticePriority", "alarmOwed", "firstDispatch", "early", "waited", "allowance"] as const;
/** The safety rows of the queue: the stored class, or (rows stored before it existed) the categories retryClassFor() calls safety. */
const SAFETY_ROWS = "payload->>retryClass.eq.safety,payload->data->>category.in.(safety,safe_return)";
/** The end of a row whose useful time ran out. */
export const TOO_OLD = "queued too long ago to be worth sending";
/**
 * The same end for a row that still carries `asked`: some earlier attempt was about to ask the
 * provider (the mark is written just before) and its result was never written (a final write
 * that kept failing, a worker that died). That push may have been delivered, so the end says so
 * and is recorded as outcome unknown.
 */
export const TOO_OLD_UNCONFIRMED = "queued too long ago; an earlier attempt may have asked the provider and its result was not recorded, so delivery is not confirmed";
/** The end of a safety push whose useful time was over while the push switch could not be read. */
export const SWITCH_UNREADABLE_TOO_LONG = "too old; the push switch could not be read at the end";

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
  /** True when the first send was answered 500, 502 or 504: refused, but possibly accepted behind the error. */
  acceptancePossible?: boolean;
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
  /** The first dispatch's started claim (startFirstDispatch): it becomes the retry row, in one write. */
  started?: StartedDispatch | null;
  lastError?: string;
  retryAfterMs?: number;
  /** When the event happened: the notice's created_at. The lifetime counts from it (decision E). */
  eventAt?: string;
  /** Addresses the provider took on the first dispatch. A safety retry leaves them out. */
  accepted?: string[];
  /** The notice's own event type, category and priority (the router passes them). They decide the class, the single-attempt rule and the preference check; the copies in `payload.data` are what the phone gets. */
  eventType?: string | null;
  category?: string | null;
  priority?: string | null; /** 4508: the unit of the shared allowance the first dispatch took. The retry sends under it and settles it. */ allowance?: AllowanceHold | null;
}

/** True when the provider's wait (decision D) is over the limit or ends after the push stops being useful: the push expires, nothing is queued. */
export function providerWaitTooLong(
  retryAfterMs: number | undefined, payload: PushPayload | undefined, nowMs: number,
  about: { eventAt?: string | null; notificationId?: string | null; eventType?: string | null } = {},
): boolean {
  // The same reading of the event time, the backing and the kind as enqueue() makes.
  const eventAt = typeof about.eventAt === "string" && Number.isFinite(Date.parse(about.eventAt)) ? about.eventAt : undefined;
  return providerWait(retryAfterMs, payload, lifetimeStart(eventAt, new Date(nowMs).toISOString()), nowMs,
    pushIsBacked(about.notificationId ?? null, payload), typeof about.eventType === "string" && about.eventType ? about.eventType : undefined) === "expire";
}

/** Only retry original destinations with positive, unambiguous registration.
 * A reassignment can briefly leave rows for both users. A truncated result
 * could hide such a row, so treat it like an unavailable registry.
 */
export async function registeredDestinations(db: SupabaseClient, recipient: string, queued: string[]): Promise<string[]> {
  if (!Array.isArray(queued) || !recipient || queued.some(t => typeof t !== "string" || !t)) return [];
  const original = [...new Set(queued)];
  const owners = await registeredTokenOwners(db, original); const ended = await endedSessionAddressesOf(db, recipient); // D38-1: a retry queued before sign-out
  return original.filter(t => owners.get(t) === recipient && !ended.has(t));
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
  /**
   * `stopping`: asked just before each claim and once more just before a send. A worker that was
   * told to stop takes no further row, and a row it already holds goes back as it was, with no
   * attempt counted (worker-only mode, lib/notificationWorkerOnly.ts). Never true by default.
   */
  constructor(private readonly db: SupabaseClient, private readonly stopping: () => boolean = () => false) {}

  /**
   * Persist a failed push attempt for later retry.
   * The initial attempt_count is 1 (the initial failure counts as attempt 1).
   * next_retry_at is set to now() + RETRY_DELAYS_SECONDS[0].
   */
  async enqueue(opts: EnqueueOpts): Promise<boolean> {
    const started = Date.now();
    const eventAt = typeof opts.eventAt === "string" && Number.isFinite(Date.parse(opts.eventAt)) ? opts.eventAt : undefined;
    const eventKind = typeof opts.eventType === "string" && opts.eventType ? opts.eventType : undefined;
    // An incoming call is one attempt (owner decisions C and E): nothing is stored, and the caller
    // is told so by the same `true` a stored row gives, because nothing is left unconfirmed.
    if (isSingleAttempt(opts.payload, eventKind)) {
      logger.info({ userId: opts.userId, notificationId: opts.notificationId }, "push retry: an incoming call is a single attempt; not queued");
      return true;
    }
    // A wait the provider may not ask for (decision D) is not shortened, and no row is stored
    // for it: a worker of an older server would not know the mark and would send after five
    // seconds. The router ends such a push itself, with its attempt and its alarm, before it
    // gets here (providerWaitTooLong); for any other sender this is the end of the push.
    const queuedAt = new Date(started).toISOString();
    const wait = providerWait(opts.retryAfterMs, opts.payload, lifetimeStart(eventAt, queuedAt), started, pushIsBacked(opts.notificationId, opts.payload), eventKind);
    if (wait === "expire") {
      logger.warn({ userId: opts.userId, notificationId: opts.notificationId, retryAfterMs: opts.retryAfterMs }, `push retry: not queued — ${WAIT_TOO_LONG}`);
      return true;
    }
    const nextRetryAt = new Date(started + Math.max(RETRY_DELAYS_SECONDS[0] * 1_000, wait)).toISOString();
    const noticeCategory = typeof opts.category === "string" && opts.category ? opts.category : undefined;
    const noticePriority = typeof opts.priority === "string" && opts.priority ? opts.priority : undefined;
    const data = (opts.payload?.data ?? {}) as { category?: unknown; eventType?: unknown };
    const retryClass = retryClassFor({ category: noticeCategory ?? data.category, eventType: eventKind ?? data.eventType });

    try {
      const row = {
        notification_id:     opts.notificationId,
        user_id:             opts.userId,
        tokens:              opts.tokens,
        // The two markers travel in the stored payload; only title, body, data and
        // the delivery options are ever sent to the provider.
        payload:             {
          ...opts.payload, ...(opts.audienceChecked ? { audienceChecked: true } : {}),
          ...(opts.outcomeUnknown || opts.acceptancePossible ? { outcomeUnknown: true } : {}),
          ...(opts.outcomeUnknown ? { lostReplies: 1 } : {}),
          ...(eventAt ? { eventAt } : {}),
          ...(opts.accepted?.length ? { accepted: opts.accepted } : {}),
          retryClass, ...(eventKind ? { eventKind } : {}), ...(noticeCategory ? { noticeCategory } : {}), ...(noticePriority ? { noticePriority } : {}), ...(opts.allowance ? { allowance: opts.allowance } : {}),
        },
        attempt_count:       1,
        max_attempts:        MAX_ATTEMPTS,
        next_retry_at:       nextRetryAt,
        last_error:          opts.lastError ?? null,
        status:              "queued",
        delivery_attempt_id: opts.deliveryAttemptId,
      };
      if (opts.started) {
        // The first dispatch's started claim becomes the retry in one write, so there is no
        // moment with two rows (two sends) or with none (a lost push).
        const { data, error } = await this.db.from("push_retry_queue").update({ ...row, updated_at: new Date(started).toISOString() })
          .eq("id", opts.started.id).eq("claim_nonce", opts.started.nonce).eq("status", "processing").select("id");
        if (error) throw error;
        // Not under this claim any more: stale recovery took the row and a worker has it.
        if (!data?.length) logger.warn({ id: opts.started.id, notificationId: opts.notificationId }, "push retry: the started claim was taken over before its dispatch ended; the worker that has it decides");
      } else {
        const { error } = await this.db.from("push_retry_queue").insert(row);
        if (error) throw error;
      }
    } catch {
      logger.error({ notificationId: opts.notificationId, deliveryAttemptId: opts.deliveryAttemptId }, "push retry: enqueue unconfirmed");
      return false;
    }
    logger.info({ userId: opts.userId, notificationId: opts.notificationId, nextRetryAt }, "push retry: enqueued for retry");
    return true;
  }

  /**
   * A safety push leaves a trace before its first provider request: a row of this queue that
   * is already claimed (`processing`, with a nonce), as a worker's claim is. The dispatch
   * removes it once the outcome is recorded (endFirstDispatch) or turns it into the retry
   * (enqueue with `started`). A server that dies in between leaves the row, stale recovery
   * takes it after two minutes like any dead worker's claim, and a worker sends the push with
   * every check of a retry. Null when the row could not be stored: the push is sent anyway,
   * as it was before, and has no such trace.
   */
  async startFirstDispatch(opts: Pick<EnqueueOpts, "notificationId" | "userId" | "tokens" | "payload" | "audienceChecked" | "eventType" | "category" | "priority" | "eventAt">): Promise<StartedDispatch | null> {
    const nonce = randomUUID();
    const now = getNow();
    try {
      const { data, error } = await this.db.from("push_retry_queue").insert({
        notification_id: opts.notificationId, user_id: opts.userId, tokens: opts.tokens,
        payload: {
          ...opts.payload, ...(opts.audienceChecked ? { audienceChecked: true } : {}),
          // `asked`: the provider may have been asked by the time anybody else reads this row.
          asked: true, firstDispatch: true, retryClass: "safety",
          // The useful time of a claim a dead process left counts from the notice's own time, as a retry's does.
          ...(typeof opts.eventAt === "string" && Number.isFinite(Date.parse(opts.eventAt)) ? { eventAt: opts.eventAt } : {}),
          ...(opts.eventType ? { eventKind: opts.eventType } : {}), ...(opts.category ? { noticeCategory: opts.category } : {}), ...(opts.priority ? { noticePriority: opts.priority } : {}),
        },
        attempt_count: 1, max_attempts: MAX_ATTEMPTS, next_retry_at: now, updated_at: now,
        last_error: FIRST_DISPATCH_STARTED, status: "processing", claim_nonce: nonce, delivery_attempt_id: null,
      }).select("id").single();
      const id = (data as { id?: unknown } | null)?.id;
      if (error || typeof id !== "string") throw error ?? new Error("no id returned");
      return { id, nonce };
    } catch (err) {
      logger.warn({ err, notificationId: opts.notificationId }, "push retry: the started claim of a safety push could not be stored; the push is sent without one");
      return null;
    }
  }

  /**
   * The claim that comes FIRST (review of 2026-12-19, finding 1): stored before the notice itself
   * (NotificationService, `noticeStored: false`) or as the first step of routing it, before
   * preferences, switch and devices are read. Until then a server that died between "notice
   * stored" and the started claim lost the alert with no trace. The row is a started claim like
   * startFirstDispatch's, marked `early` and without `asked`: the provider has not been asked
   * under it. The dispatch turns it into the started claim proper just before it asks
   * (upgradeEarlyClaim), into the retry (enqueue with `started`), or removes it when it decides
   * not to push (endFirstDispatch). A dead process leaves it; stale recovery takes it after two
   * minutes and a worker carries the dispatch out (resumeEarlyClaim). The text is the stored
   * notice's own, so that a worker of an older server, which does not know `early`, sends
   * that under its retry checks. Null when it could not be stored: the dispatch goes on without one.
   */
  async startEarlyClaim(opts: { notificationId: string; userId: string; title: string; body: string; eventType?: string | null; category?: string | null; priority?: string | null; actionUrl?: string | null; eventAt?: string; noticeStored: boolean }): Promise<StartedDispatch | null> {
    const nonce = randomUUID();
    const now = getNow();
    try {
      const { data, error } = await this.db.from("push_retry_queue").insert({
        // The notice may not exist yet (the claim comes first), and this column refers to it: its id travels in the data, where the worker reads it too.
        notification_id: opts.noticeStored ? opts.notificationId : null, user_id: opts.userId, tokens: [],
        payload: {
          title: opts.title, body: opts.body,
          data: { notificationId: opts.notificationId, category: opts.category ?? undefined, eventType: opts.eventType ?? undefined, priority: opts.priority ?? undefined, actionUrl: opts.actionUrl ?? undefined },
          early: true, firstDispatch: true, retryClass: "safety",
          ...(typeof opts.eventAt === "string" && Number.isFinite(Date.parse(opts.eventAt)) ? { eventAt: opts.eventAt } : {}),
          ...(opts.eventType ? { eventKind: opts.eventType } : {}), ...(opts.category ? { noticeCategory: opts.category } : {}), ...(opts.priority ? { noticePriority: opts.priority } : {}),
        },
        attempt_count: 1, max_attempts: MAX_ATTEMPTS, next_retry_at: now, updated_at: now,
        last_error: EARLY_CLAIM, status: "processing", claim_nonce: nonce, delivery_attempt_id: null,
      }).select("id").single();
      const id = (data as { id?: unknown } | null)?.id;
      if (error || typeof id !== "string") throw error ?? new Error("no id returned");
      return { id, nonce };
    } catch (err) {
      logger.warn({ err, notificationId: opts.notificationId }, "push retry: the early claim of a safety notice could not be stored; it is dispatched without one");
      return null;
    }
  }

  /**
   * The dispatch is about to ask the provider: its early claim becomes the started claim, with
   * the addresses and the payload it sends. "lost": the claim is no longer held (stale recovery
   * gave it to a worker, which carries the dispatch out), so this dispatch must not send.
   * "unknown": the write had no usable answer; the claim may or may not be renewed.
   */
  async upgradeEarlyClaim(started: StartedDispatch, opts: Pick<EnqueueOpts, "notificationId" | "tokens" | "payload" | "audienceChecked" | "eventType" | "category" | "priority" | "eventAt">): Promise<"held" | "lost" | "unknown"> {
    // Review of 2026-12-22, N3: one lost reply left the alert to the worker, two minutes later. The write is safe to
    // repeat (it changes the row only while this dispatch holds it), so it is made again before giving up.
    for (let attempt = 1; ; attempt++) {
      const held = await this.upgradeEarlyClaimOnce(started, opts);
      if (held !== "unknown" || attempt >= UPGRADE_CLAIM_TRIES) return held;
      await new Promise((resolve) => setTimeout(resolve, UPGRADE_CLAIM_WAIT_MS * attempt));
    }
  }
  private async upgradeEarlyClaimOnce(started: StartedDispatch, opts: Pick<EnqueueOpts, "notificationId" | "tokens" | "payload" | "audienceChecked" | "eventType" | "category" | "priority" | "eventAt">): Promise<"held" | "lost" | "unknown"> {
    const now = getNow();
    try {
      const { data, error } = await this.db.from("push_retry_queue").update({
        notification_id: opts.notificationId, tokens: opts.tokens,
        payload: {
          ...opts.payload, ...(opts.audienceChecked ? { audienceChecked: true } : {}),
          asked: true, firstDispatch: true, retryClass: "safety",
          ...(typeof opts.eventAt === "string" && Number.isFinite(Date.parse(opts.eventAt)) ? { eventAt: opts.eventAt } : {}),
          ...(opts.eventType ? { eventKind: opts.eventType } : {}), ...(opts.category ? { noticeCategory: opts.category } : {}), ...(opts.priority ? { noticePriority: opts.priority } : {}),
        },
        updated_at: now, last_error: FIRST_DISPATCH_STARTED,
      }).eq("id", started.id).eq("claim_nonce", started.nonce).eq("status", "processing").select("id");
      if (error || !Array.isArray(data)) return "unknown";
      return data.length > 0 ? "held" : "lost";
    } catch { return "unknown"; }
  }

  /** The first dispatch recorded its outcome: its started claim is removed. Tried twice; a claim that stays is ended by a worker without a send. */
  async endFirstDispatch(started: StartedDispatch): Promise<void> {
    let why: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { error } = await this.db.from("push_retry_queue").delete().eq("id", started.id).eq("claim_nonce", started.nonce).eq("status", "processing");
        if (!error) return;
        why = error;
      } catch (err) { why = err; }
    }
    logger.warn({ err: why, id: started.id }, "push retry: could not remove a started claim; a worker ends it when it finds the recorded outcome");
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
    // "Off" and "could not be read" are different: with the switch off nothing is touched. With
    // it unreadable nothing is sent and queued rows keep their time and their place, so one
    // failed read costs a retry nothing. Only a safety push whose useful time is already over is
    // taken, to end it with its alarm and not in silence.
    // The first read is the shared two-state reader: check:flag-schema-prerequisites follows
    // that reader to learn what this switch guards (the queue's claim column among it). Only a
    // "not on" answer is asked again, to tell off from unreadable.
    const pushSwitch = await isFlagEnabled(this.db, "push_notifications_enabled") ? "on" : await readFlagState(this.db, "push_notifications_enabled");
    // An alarm is not a send: owed ones are reported whatever the switch says.
    await this.reportOwedAlarms();
    // The same for a loss the provider's receipts reported (independent tests of 2026-12-22, R6-A): it used to be reached
    // only through housekeeping, which a switch that is off or unreadable never gets to. It asks the provider nothing.
    await this.reportOwedReceiptAlarms();
    if (pushSwitch === "off") {
      logger.info("push retry: push_notifications_enabled=false — queue processing skipped");
      return;
    }
    if (pushSwitch === "unknown") {
      logger.warn("push retry: the push switch could not be read — nothing is sent on this pass");
      // Recovery first: a safety row left in processing (a worker that died, a final write that
      // failed) comes back to queued, so an overdue one gets its alarm on this pass and not only
      // when the switch can be read again.
      await this.recoverStaleProcessing();
      await this.endOverdueSafetyRows();
      return;
    }

    // Recover rows stranded by a previous crash/restart before claiming new ones
    await this.recoverStaleProcessing();

    // Delayed provider receipts and attempts a dead worker left pending: at most once a minute for each process.
    await this.housekeeping();

    if (this.stopping()) return;
    const now = getNow();

    // Review of 2026-12-19, repair 6. A pass used to claim EVERY due row in one update and work
    // on all of them at once. After an outage of the push service that is thousands of rows:
    // their reads blocked each other, every row failed its claim renewal together, all of them
    // waited two minutes for stale recovery, and the same happened again (2,000 rows, 40 safety
    // alerts among them: nothing sent in 100 seconds). Now a pass takes at most CLAIM_PER_PASS
    // rows, safety rows first and then the oldest, works on HANDLE_AT_ONCE at a time, and a
    // process that still has that many in hand from earlier passes claims nothing more.
    const room = claimPerPass - PushRetryQueue.inHand;
    if (room <= 0) {
      logger.warn({ inHand: PushRetryQueue.inHand }, "push retry: earlier passes of this process are still working on their rows — nothing more is claimed on this pass");
      return;
    }
    const due = await this.dueRows(now, room);
    if (due === null || due.length === 0) return;

    const claim = randomUUID();
    // Claimed by id. The status and the time are asked again in the same statement, so a row
    // another worker took since the read is simply not in the answer.
    const { data: items, error: fetchErr } = await this.db
      .from("push_retry_queue")
      .update({ status: "processing", updated_at: now, claim_nonce: claim })
      .eq("status", "queued")
      .lte("next_retry_at", now)
      .in("id", due)
      .select();

    if (fetchErr) {
      logger.warn({ err: fetchErr }, "push retry: failed to claim queue items");
      return;
    }

    if (!items || items.length === 0) return;

    logger.info({ count: items.length }, "push retry: processing items");

    // Safety first, then the oldest: the order they were read in.
    const place = new Map(due.map((id, i) => [id, i]));
    const ordered = [...items].sort((a: any, b: any) => (place.get(a.id) ?? due.length) - (place.get(b.id) ?? due.length));
    const claimedAt = Date.now();
    PushRetryQueue.inHand += ordered.length;
    let next = 0;
    const work = async (): Promise<void> => {
      while (next < ordered.length) {
        const item = ordered[next++];
        try {
          // A row that waited for its turn until its claim is nearly stale goes back, due at once:
          // stale recovery would hand it to another worker while this one began to send it.
          if (Date.now() - claimedAt > STALE_PROCESSING_THRESHOLD_MS - CLAIM_TURN_MARGIN_MS) await this.giveBack(item.id, claim);
          else await this.processItem(item, claim);
        } catch (err) { logger.warn({ err, id: item?.id }, "push retry: a row could not be worked on"); }
        finally { PushRetryQueue.inHand -= 1; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(handleAtOnce, ordered.length) }, work));
  }

  /** Rows this process has claimed and not finished, over all its passes. */
  private static inHand = 0;
  private static lastHousekeepingMs = 0;

  /**
   * The ids of at most `room` due rows, safety rows first (oldest first), then the oldest of all.
   * Two reads: the class filter and the order are in the queries, as in endOverdueSafetyRows, so
   * an answer cut at the limit cannot be filled with ordinary rows ahead of a safety row. Null
   * when a read fails: nothing is claimed on this pass.
   */
  private async dueRows(now: string, room: number): Promise<string[] | null> {
    const due = () => this.db.from("push_retry_queue").select("id").eq("status", "queued").lte("next_retry_at", now);
    const safety = await due().or(SAFETY_ROWS).order("created_at", { ascending: true }).limit(room);
    if (safety.error || !Array.isArray(safety.data)) { logger.warn({ err: safety.error }, "push retry: could not read the due safety rows; nothing is claimed on this pass"); return null; }
    const ids = (safety.data as Array<{ id?: unknown }>).map((r) => r.id).filter((id): id is string => typeof id === "string");
    if (ids.length >= room) return ids.slice(0, room);
    const oldest = await due().order("created_at", { ascending: true }).limit(room);
    if (oldest.error || !Array.isArray(oldest.data)) { logger.warn({ err: oldest.error }, "push retry: could not read the due rows; only the safety rows are claimed on this pass"); return ids; }
    for (const row of oldest.data as Array<{ id?: unknown }>) {
      if (ids.length >= room) break;
      if (typeof row.id === "string" && !ids.includes(row.id)) ids.push(row.id);
    }
    return ids;
  }

  /** A claimed row this pass will not get to in time goes back as it was: queued, due now, no attempt counted. */
  private async giveBack(id: string, claim: string): Promise<void> {
    const at = getNow();
    const { error } = await this.db.from("push_retry_queue").update({ status: "queued", next_retry_at: at, updated_at: at })
      .eq("id", id).eq("status", "processing").eq("claim_nonce", claim);
    if (error) logger.warn({ err: error, id }, "push retry: could not give a row back; stale recovery will");
  }

  /**
   * What a pass does beside sending, at most once a minute for each process: read the provider's
   * delayed receipts (lib/pushReceipts.ts) and finish delivery attempts a dead worker left
   * pending. Neither sends a push. A failure of either is logged and costs the pass nothing.
   */
  private static lastOwedReceiptAlarmsMs = 0;
  /** Receipt losses whose alarm is still owed, at most once a minute for each process. A failure is logged and costs the pass nothing. */
  private async reportOwedReceiptAlarms(): Promise<void> {
    const at = Date.now();
    if (at - PushRetryQueue.lastOwedReceiptAlarmsMs < housekeepingEveryMs) return;
    PushRetryQueue.lastOwedReceiptAlarmsMs = at;
    try { await reportOwedReceiptAlarms(this.db, _testNowFn ? Date.parse(getNow()) : Date.now(), _testAlarmFn ?? undefined); }
    catch (err) { logger.warn({ err }, "push retry: could not look for owed receipt alarms"); }
  }

  private async housekeeping(): Promise<void> {
    const at = Date.now();
    if (at - PushRetryQueue.lastHousekeepingMs < housekeepingEveryMs) return;
    PushRetryQueue.lastHousekeepingMs = at;
    try { await this.finishLeftAttempts(); } catch (err) { logger.warn({ err }, "push retry: could not look for attempts left pending"); }
    try { await readDueReceipts(this.db, _testNowFn ? Date.parse(getNow()) : Date.now(), _testAlarmFn ?? undefined); } catch (err) { logger.warn({ err }, "push retry: could not read provider receipts"); }
  }

  /**
   * Review of 2026-12-19 (low): the queue row is ended first and its delivery attempt second.
   * A worker that died between the two, or whose second write failed, left the attempt
   * `pending` for good beside a row that says sent or failed, and operators counted it as open.
   * Here a pending push attempt older than the grace time whose queue row has a final status
   * gets that status. The ticket evidence of that send died with the worker and is not made up:
   * the attempt says `finishedLater`. An attempt whose row is still live, or is gone, is left.
   */
  private async finishLeftAttempts(): Promise<number> {
    const nowMs = _testNowFn ? Date.parse(getNow()) : Date.now();
    // Filter the relationship before limiting the page. Old pending attempts
    // with no final retry row must not permanently occupy all fifty slots.
    const before = new Date(nowMs - LEFT_ATTEMPT_GRACE_MS).toISOString();
    const ended = await this.db.from("push_retry_queue")
      .select("delivery_attempt_id, status, attempt_count, last_error, updated_at, notification_delivery_attempts!inner(id)")
      .in("status", ["sent", "failed", ACCEPTED_UNCONFIRMED]).lt("updated_at", before)
      // Alarm recovery owns these attempts. Exclude them before the limit, even during a claim.
      .or("payload->>alarmOwed.is.null,payload->>alarmOwed.eq.false")
      .eq("notification_delivery_attempts.channel", "push").eq("notification_delivery_attempts.status", "pending")
      .lt("notification_delivery_attempts.created_at", before)
      .order("updated_at", { ascending: true }).order("id", { ascending: true }).limit(LEFT_ATTEMPTS_PER_PASS);
    if (ended.error || !Array.isArray(ended.data)) return 0;
    let finished = 0;
    for (const row of ended.data as Array<{ delivery_attempt_id: string; status: string; attempt_count: number; last_error: string | null; updated_at: string }>) {
      // The worker that ended the row may still be writing the attempt itself.
      if (nowMs - Date.parse(row.updated_at) < LEFT_ATTEMPT_GRACE_MS) continue;
      // 4400's fallback: the queue could not hold the status, the attempt can.
      const status = queueRowAccepted(row.status, row.last_error) && row.status === "failed" ? ACCEPTED_UNCONFIRMED : row.status;
      const { data, error } = await this.db.from("notification_delivery_attempts")
        .update({ status, error_message: row.last_error, metadata: { retryAttempts: row.attempt_count, finishedLater: true } })
        .eq("id", row.delivery_attempt_id).eq("status", "pending").select("id");
      if (error) { logger.warn({ err: error, deliveryAttemptId: row.delivery_attempt_id }, "push retry: could not finish an attempt left pending"); continue; }
      if (Array.isArray(data) && data.length > 0) finished += 1;
    }
    if (finished > 0) logger.warn({ finished }, "push retry: finished delivery attempts that were left pending beside an ended queue row");
    return finished;
  }

  /**
   * The pass made while the push switch cannot be read. Due safety rows are read, oldest first,
   * not claimed. One whose useful time is over is claimed by its id and ended; every other row
   * is left as it is. The class filter and the order are in the query: an answer cut off at the
   * API's row limit must not be filled with ordinary rows ahead of the overdue safety row.
   */
  private async endOverdueSafetyRows(): Promise<void> {
    const now = getNow();
    const due = await this.db.from("push_retry_queue").select("id, payload, created_at").eq("status", "queued").lte("next_retry_at", now)
      .or(SAFETY_ROWS).order("created_at", { ascending: true });
    if (due.error || !Array.isArray(due.data)) {
      logger.warn({ err: due.error }, "push retry: could not read due rows while the push switch is unreadable");
      return;
    }
    const claim = randomUUID();
    for (const row of due.data as Array<{ id: string; payload: PushPayload | undefined; created_at: unknown }>) {
      if (pushRetryClass(row.payload) !== "safety" || stillUseful(row.payload, lifetimeStart(storedEventTime(row.payload), row.created_at), now)) continue;
      if (this.stopping()) return;
      const taken = await this.db.from("push_retry_queue")
        .update({ status: "processing", updated_at: now, claim_nonce: claim })
        .eq("id", row.id).eq("status", "queued").select();
      if (taken.error) { logger.warn({ err: taken.error, id: row.id }, "push retry: could not claim an overdue safety row"); continue; }
      for (const item of taken.data ?? []) await this.processItem(item, claim, true);
    }
  }

  private async processItem(item: any, claim: string, switchUnreadable = false): Promise<void> {
    const {
      id,
      user_id:             userId,
      notification_id:     notificationId,
      tokens,
      payload,
      attempt_count:       prevAttemptCount,
      max_attempts:        maxAttempts,
      delivery_attempt_id: storedAttemptId,
    } = item;
    let deliveryAttemptId: string | null = storedAttemptId;

    const newAttemptCount: number = prevAttemptCount + 1;
    const retryClass = pushRetryClass(payload);
    const safety = retryClass === "safety";
    const marks: RetryMarks = payload ?? {};
    const lostBefore = typeof marks.lostReplies === "number" ? marks.lostReplies : 0;
    const accepted: string[] = Array.isArray(marks.accepted) ? marks.accepted : [];
    let mayBeAccepted = marks.outcomeUnknown === true;
    let providerAsked = false, held: AllowanceHold | null = storedHold(marks.allowance), answered: AllowanceOutcome | null = null; // 4508: the unit this push holds, and what the provider said about it in this pass
    // A push held back by the provider can outlive its notice. Deleting a
    // notice clears this row's notification_id (ON DELETE SET NULL), so the
    // id the router put in the payload is read as well.
    const carried = payload?.data?.notificationId;
    const noticeId: string | null = notificationId ?? (typeof carried === "string" && UUID.test(carried) ? carried : null);
    const nowMs = (): number => (_testNowFn ? Date.parse(getNow()) : Date.now());

    /**
     * The one way a retry ends. A safety push that ends undelivered, or with
     * its outcome unknown, raises one alarm, and only from the worker whose
     * final write was confirmed. Ends that are a decision about the recipient
     * or the notice (dismissed, blocked, left the conversation) raise none.
     */
    const end = async (outcome: FinalState, attempts: number, reason?: string, evidence: ReturnType<typeof pushEvidence> | { ticketsMissing?: number } = {}): Promise<void> => {
      // `asked`: an earlier attempt was about to ask the provider and its result was never written.
      const unknown = outcome === "failed" && (mayBeAccepted || reason === OUTCOME_UNKNOWN || marks.asked === true);
      const alarm = (confirmedInQueue: boolean): void => (_testAlarmFn ?? logger.error.bind(logger))(
        { id, userId, notificationId: noticeId, attempt: attempts, reason, outcome: unknown ? "unknown" : "undelivered" },
        confirmedInQueue
          ? "push retry: ALARM — a safety push ended undelivered or with its outcome unknown"
          : "push retry: ALARM — a safety push ended undelivered or with its outcome unknown, and that end could not be confirmed in the queue",
      );
      const lost = safety && outcome === "failed" && !DELIBERATE_ENDS.has(reason ?? "");
      // A lost safety alert owes an alarm, and the final write itself says so (`alarmOwed`), in
      // the same statement that ends the row. This worker then raises the alarm and takes the
      // mark off. A worker that dies in between leaves a final row that still carries the mark,
      // and the next pass of any worker reports it (reportOwedAlarms): before, such a row stayed
      // failed with its attempt pending and nobody was told. The alarm is not raised before the
      // final write: when that write fails the row is taken up again and may still be delivered.
      const owed = lost ? { payload: { ...payload, ...(providerAsked || marks.asked === true ? { asked: true } : {}), alarmOwed: true } } : {};
      // Decision E: a safety alert that ends undelivered with no address having accepted it leaves
      // an operational failure record on its delivery attempt, beside the alarm.
      const lostAlert = lost && accepted.length === 0;
      const confirmed = await this.finalise(id, claim, outcome, deliveryAttemptId, attempts, reason,
        { ...(unknown ? { pushOutcome: "unknown" as const } : evidence), ...(lostAlert ? LOST_ALERT_RECORD : {}) }, outcome, owed,
        marks.firstDispatch === true && noticeId ? { notificationId: noticeId, userId } : null);
      if (held && confirmed !== false && confirmed !== "unfinished") await settleAllowance(this.db, held, outcome === "sent" || accepted.length > 0 || answered === "accepted" ? "accepted" : outcome !== "failed" || unknown || answered === "uncertain" || (providerAsked && answered === null) ? "uncertain" : "not_delivered"); if (confirmed === false || confirmed === "unfinished" || !lost) return;
      // "unconfirmed": the final write had no usable reply and the row could not be read back
      // either. The row may be final with its attempt still pending; the alarm is raised now, and
      // if the row did end with the mark, a later pass raises it once more. Twice is the safe side.
      alarm(confirmed === true);
      if (confirmed === true) await this.alarmReported(id);
    };
    // Decision E: the lifetime counts from the original event, never from a retry.
    const backed = pushIsBacked(noticeId, payload);
    const eventSince = lifetimeStart(storedEventTime(payload), item.created_at);
    const tooOld = (): Promise<void> => end("failed", prevAttemptCount, marks.asked === true ? TOO_OLD_UNCONFIRMED : TOO_OLD);
    // What ends a retry as a decision about the notice or its recipient, read once.
    let noticeRead: Promise<RetryNotice | null> | null = null;
    const getNotice = (): Promise<RetryNotice | null> => noticeRead ??= (noticeId ? readNotice(this.db, noticeId) : Promise.resolve(null));
    let stopRead: Promise<{ stop: string | null; notice: RetryNotice | null }> | null = null;
    const deliberateStop = (): Promise<{ stop: string | null; notice: RetryNotice | null }> => stopRead ??= (async () => {
      if (!noticeId) return { stop: null, notice: null };
      const notice = await getNotice();
      return { stop: await this.stopReason(notice, { account: marks.audienceChecked === true || !safety, safety, nowMs: nowMs() }), notice };
    })();
    /** Back to the queue under this worker's claim. `fields` says whether an attempt is counted. */
    const putBack = async (delaySeconds: number, waitMs: number, lastError: string, fields: Record<string, unknown> = {}): Promise<string> => {
      // Single clock read — next_retry_at and updated_at derive from the same
      // instant so they can never disagree (split-clock risk).
      const at = nowMs();
      const nextRetryAt = new Date(at + Math.max(delaySeconds * 1_000, waitMs)).toISOString();
      const write = () => this.db.from("push_retry_queue")
        .update({ status: "queued", next_retry_at: nextRetryAt, last_error: lastError, updated_at: new Date(at).toISOString(), ...fields })
        .eq("id", id).eq("status", "processing").eq("claim_nonce", claim);
      // A failed write is made once more: stale recovery would take the row up again, but it
      // makes the row due at once, and that loses a wait the provider asked for.
      let { error } = await write();
      if (error) ({ error } = await write());
      // Left in processing, the row is taken up again by stale recovery (without the provider's wait).
      if (error) logger.warn({ err: error, id }, "push retry: could not put the row back; stale recovery will");
      return nextRetryAt;
    };

    try {
      if (switchUnreadable) {
        // Claimed only because it is a safety push past its useful time (endOverdueSafetyRows).
        // A dismissed notice, or a recipient who may no longer get it, ends as that decision.
        let gone: string | null = null;
        try { gone = (await deliberateStop()).stop; }
        catch (err) { logger.warn({ err, id }, "push retry: the notice could not be checked; ending the overdue push with its alarm"); }
        // Review of 2026-12-22, R4: a spare early claim of an alert that WAS delivered is removed, not recorded as a lost alert.
        // Quietly only when the record shows the push was accepted, a loss already reported, or a decision not to send. Any
        // other record, none, or an unreadable one ends with the alarm: a repeated alarm is the safe side.
        const known = (marks.early === true || marks.firstDispatch === true) && noticeId ? await this.noticeOutcome(noticeId, id, userId).catch(() => null) : null;
        if (known && known !== "other") { await this.endFirstDispatch({ id, nonce: claim }); return; }
        await end("failed", prevAttemptCount, gone ?? SWITCH_UNREADABLE_TOO_LONG);
        return;
      }
      if (marks.waitTooLong === true) {
        // A dismissed notice, or a recipient who may no longer get it, ends as that decision, without the alarm.
        let gone: string | null = null;
        try { gone = (await deliberateStop()).stop; }
        catch (err) { logger.warn({ err, id }, "push retry: the notice could not be checked; ending the expired push with its alarm"); }
        await end("failed", prevAttemptCount, gone ?? WAIT_TOO_LONG);
        return;
      }
      if (marks.early === true) { await this.resumeEarlyClaim(item, claim, noticeId, { end, tooOld, deliberateStop, putBack }); return; }
      // Owner decision C (2026-12-18): an ordinary push gets max_attempts sends in total, and
      // each is counted in the row before the provider is asked (the claim renewal below). A row
      // that comes back still marked `asked` was counted and then lost its worker: that send
      // may have reached the provider, so by decision G an ordinary push is not sent again.
      if (!safety && marks.asked === true && !resendWhenUnknown[retryClass]) { await end("failed", prevAttemptCount, OUTCOME_UNKNOWN); return; }
      if (!safety && prevAttemptCount >= maxAttempts) { await end("failed", prevAttemptCount, ATTEMPTS_USED_UP); return; }
      // Who to send to. An ordinary retry keeps the addresses of its first attempt. A safety retry
      // reads the recipient's addresses as they are now, so a phone that registered a new address
      // in the meantime is reached, and leaves out the ones the provider already accepted.
      let sendable: string[];
      try {
        const wanted = safety ? (await currentPushAddresses(this.db, userId)).filter((t) => !accepted.includes(t)) : tokens;
        // Only what the push client will send to: it drops anything else without an error, and
        // a row with nothing else left has no destination, which is not "sent".
        sendable = (await registeredDestinations(this.db, userId, wanted)).filter(isExpoPushAddress);
      } catch (err) {
        // An unreadable registry says nothing about the recipient, and nothing was sent: no push
        // loses an attempt to it, as none does to unreadable preferences. Its lifetime ends the wait.
        throw err instanceof RetryCheckUnreadable ? err : new RetryCheckUnreadable(String(err));
      }
      if (!sendable.length) {
        if (safety && accepted.length > 0) { await end("sent", prevAttemptCount); return; }
        // A dismissed notice, or a recipient who may no longer get it, ends here as that decision:
        // waiting an hour for an address and then raising the alarm would report a lost alert.
        const gone = safety ? (await deliberateStop()).stop : null;
        if (gone) { await end("failed", prevAttemptCount, gone); return; }
        // A safety push waits for an address (a phone that signs in again registers one) until
        // its useful time ends, without using an attempt. Everything else ends here, as before.
        if (safety && stillUseful(payload, eventSince, getNow(), backed)) {
          await putBack(NO_ADDRESS_WAIT_SECONDS, 0, "no current destination for this recipient; waiting for one");
          return;
        }
        await end("failed", safety ? prevAttemptCount : newAttemptCount, "no current destination for this recipient");
        return;
      }

      if (payload?.data?.type === WITHDRAWAL_PUSH &&
          !await isCurrentWithdrawalRetry(this.db, payload.data.eventId, userId, notificationId)) {
        await end("failed", newAttemptCount, "withdrawal no longer current or allowed");
        return;
      }

      if (!noticeId) {
        const over = await eventNoLongerStands(this.db, payload?.data as { type?: unknown; eventId?: unknown } | undefined, item.user_id, Date.parse(getNow()));
        if (over) { await end("failed", prevAttemptCount, over); return; }
      }
      const notice = await getNotice();
      if (marks.firstDispatch === true && noticeId) {
        // A started claim that outlived its dispatch. If that dispatch recorded an outcome
        // since, only the claim's removal was lost and nothing is sent. A pending attempt is
        // the dispatch's own (it died before the retry was stored) and gets this row's result.
        // Unreadable: the push is sent, since this is a safety push that may have reached nobody.
        // Review of 2026-12-22, R1: the record of a push that was only postponed is not an outcome either. It used to end this claim, and the alert, with no push and no loss recorded.
        const { data: recorded, error: recordedErr } = await this.db.from("notification_delivery_attempts").select("id, status, error_message")
          .eq("notification_id", noticeId).eq("channel", "push").gte("created_at", item.created_at).order("created_at", { ascending: false }).limit(1);
        const last = recordedErr || !Array.isArray(recorded) ? null : (recorded[0] as { id?: string; status?: string; error_message?: string | null } | undefined) ?? null;
        if (last && pushAttemptIsInterim(last.status, last.error_message)) deliveryAttemptId = last.id ?? null;
        else if (last) { await end("failed", prevAttemptCount, FIRST_DISPATCH_RECORDED); return; }
      }
      // Timed from the original event: the time the first dispatch stored, else the notice's own
      // created_at on the database's clock, else (no notice) when the retry was queued.
      const since = lifetimeStart(storedEventTime(payload) ?? (typeof notice?.created_at === "string" ? noticeEventTime(notice.created_at, notice.metadata) : notice?.created_at), item.created_at);
      const noticeKind = notice?.event_type;
      // A call found queued (a row from before calls stopped being queued) is ended, never sent again.
      if (isSingleAttempt(payload, noticeKind)) { await end("failed", prevAttemptCount, SINGLE_ATTEMPT); return; }
      if (!stillUseful(payload, since, getNow(), backed, noticeKind)) {
        await tooOld();
        return;
      }
      let textNow: { title: string; body: string } | null = null;
      if (noticeId) {
        const checked = await deliberateStop();
        if (checked.stop) { await end("failed", prevAttemptCount, checked.stop); return; }
        textNow = await safeReturnTextNow(this.db, checked.notice!);
      }
      if (mayBeAccepted && !resendWhenUnknown[retryClass]) {
        await end("failed", prevAttemptCount, OUTCOME_UNKNOWN);
        return;
      }
      if (!await (_testPushStillWantedFn ?? pushStillWanted)(this.db, userId, payload, notice)) { await end("failed", prevAttemptCount, PUSH_NOT_WANTED_NOW); return; }
      // Decision E: the first dispatch's gate, read-only, for a push that went through it then.
      if (notice && (payload?.data as { notificationId?: unknown } | undefined)?.notificationId != null) {
        const refused = await (_testGateFn ?? gateRefusesNow)(this.db, userId, notice, { ...payload, ...(textNow ?? {}) });
        if (refused) { await end("failed", prevAttemptCount, refused); return; }
      }
      // Told to stop since this row was taken: nothing is sent. The row goes back due at once, with
      // its attempt not counted and its last error kept, for the next worker.
      if (this.stopping()) {
        await putBack(0, 0, typeof item.last_error === "string" && item.last_error ? item.last_error : "the worker was stopping; nothing sent");
        return;
      }
      const unit = await takeForRetry(this.db, { id, claim, payload, userId, noticeId, kind: notice?.event_type ?? marks.eventKind ?? directPushKind(payload), category: notice?.category ?? marks.noticeCategory, held, now: nowMs() }); if (unit === "claim_lost") return; held = unit.held; if (!unit.answer.go) { if (unit.answer.reason === ALLOWANCE_UNAVAILABLE) throw new RetryCheckUnreadable("push retry: the shared allowance could not be read"); await end("failed", prevAttemptCount, unit.answer.reason); return; } if (payload) { if (held) payload.allowance = held; else delete payload.allowance; } // 4508: a retry of a push that holds its unit is not charged again. The reads above take time. A worker that stalled past the stale threshold has lost its
      // claim to another worker, which will send; this one must not. The write also renews the
      // claim, so stale recovery does not take the row while the provider is being asked, and it
      // counts this attempt (decision C): a worker that dies after it has used the attempt up.
      const renewed = await this.db.from("push_retry_queue")
        .update({ updated_at: new Date(nowMs()).toISOString(), attempt_count: newAttemptCount, payload: { ...payload, asked: true } })
        .eq("id", id).eq("status", "processing").eq("claim_nonce", claim).select("id");
      if (renewed.error || !Array.isArray(renewed.data) || renewed.data.length === 0) {
        logger.warn({ id }, "push retry: claim no longer held before sending — nothing sent");
        return;
      }
      const doSend = _testSendPushFn ?? sendPushNotification;
      const sendPayload: Record<string, unknown> = { ...payload, ...(textNow ?? {}) };
      // Older queued offers promised another 24 hours regardless of the remaining time.
      if (payload?.data?.type === "event_waitlist_offer") sendPayload.body = WAITLIST_OFFER_BODY;
      for (const key of MARK_KEYS) delete sendPayload[key];
      // Repair 2: the provider keeps the push only for what is left of its useful time now, not for what was left at the first dispatch.
      sendPayload.ttl = pushTtlSeconds(payload, since, nowMs(), backed, noticeKind);
      providerAsked = true;
      const result = await doSend(sendable, sendPayload as unknown as PushPayload); answered = allowanceOutcome(sendable, result);

      // Clear any address the provider says is gone (DeviceNotRegistered). InvalidCredentials is
      // NOT the address's fault (owner decision J: wrong project credentials are paged): the
      // address is kept, or everybody pushed to during the fault would stay unreachable after it.
      // The reason written with a failed row still names both codes: that is what an operator reads.
      const refusedErrors = result.errors.filter((e) => e.error === "DeviceNotRegistered" || e.error === "InvalidCredentials");
      const deadTokens = refusedErrors.filter((e) => addressIsGone(e.error)).map((e) => e.token);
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
        await end("failed", newAttemptCount, `push provider refused the request (HTTP ${result.refusedStatus})`);
        return;
      }

      if ((result.sent > 0 && !result.retryable) || (!result.retryable && result.errors.length === 0)) {
        // Success (or all tokens had per-device errors — nothing to retry)
        if (result.sent > 0 && result.unconfirmed) {
          logger.warn({ id, userId, notificationId: noticeId, safety, ticketsMissing: result.ticketsMissing },
            "push retry: MONITOR — the provider answered with success and no ticket; recorded as accepted_unconfirmed and not sent again");
          await end(ACCEPTED_UNCONFIRMED, newAttemptCount, undefined, result.ticketsMissing ? { ticketsMissing: result.ticketsMissing } : {});
          return;
        }
        await end("sent", newAttemptCount, undefined, pushEvidence(result));
        return;
      }

      if (result.retryable) {
        // Three kinds of "try again". A lost reply (no answer at all) and a gateway error (500, 502,
        // 504) may have been accepted; a refusal (429, 503, no connection) was not.
        const lost = result.outcomeUnknown === true;
        if (lost || result.acceptancePossible) mayBeAccepted = true;
        if ((lost || result.acceptancePossible) && !resendWhenUnknown[retryClass]) {
          await end("failed", newAttemptCount, OUTCOME_UNKNOWN);
          return;
        }
        // Lost replies are counted apart from refusals. For a safety push only they are held to
        // max_attempts, because each further one may be a further duplicate; a refusal is asked
        // again until the useful time ends, which the age check at the next claim enforces.
        // Every other push keeps the one limit on all attempts.
        const lostReplies = lostBefore + (lost ? 1 : 0);
        const again = safety ? !lost || lostReplies < maxAttempts : newAttemptCount < maxAttempts;
        if (again) {
          const untilUseless = safety && !lost;
          const delays: readonly number[] = untilUseless ? SAFETY_RETRY_DELAYS_SECONDS : RETRY_DELAYS_SECONDS;
          const step = Math.max(0, (safety ? (lost ? lostReplies : newAttemptCount - lostReplies) : newAttemptCount) - 1);
          const acceptedNow = acceptedAddresses(sendable, result);
          const wait = providerWait(result.retryAfterMs, payload, since, nowMs(), backed, noticeKind);
          if (wait === "expire") { await end("failed", newAttemptCount, WAIT_TOO_LONG); return; }
          const nextRetryAt = await putBack(delays[step] ?? delays[delays.length - 1]!, wait, "retryable failure", {
            attempt_count: newAttemptCount,
            // Only the addresses the provider refused go again; the rest were accepted.
            ...(result.retryTokens ? { tokens: result.retryTokens } : {}),
            payload: {
              ...payload,
              ...(mayBeAccepted ? { outcomeUnknown: true } : {}),
              ...(lostReplies ? { lostReplies } : {}),
              ...(acceptedNow.length ? { accepted: [...new Set([...accepted, ...acceptedNow])] } : {}),
            },
          });
          logger.info(
            { id, userId, attempt: newAttemptCount, nextRetryAt },
            "push retry: re-queued for next retry",
          );
          return;
        }
        await end("failed", newAttemptCount, lost ? OUTCOME_UNKNOWN : `failed after ${newAttemptCount} attempts`);
        logger.warn(
          { id, userId, notificationId, attempt: newAttemptCount },
          lost ? "push retry: ended with the outcome unknown" : "push retry: exhausted all attempts — delivery failed",
        );
        return;
      }

      await end("failed", newAttemptCount, refusedErrors.length > 0 ? _formatDeadTokenErrors(refusedErrors) : "non-retryable error");
      logger.warn(
        { id, userId, notificationId, attempt: newAttemptCount },
        "push retry: exhausted all attempts — delivery failed",
      );
    } catch (err) {
      // A check that could not be read sent nothing, so it uses no attempt. For a safety push the
      // same holds for any other error before the provider was asked: only the useful time ends it.
      // An error after that point may follow an accepted send, so it is counted as before.
      if (err instanceof RetryCheckUnreadable || (safety && !providerAsked)) {
        if (!stillUseful(payload, eventSince, getNow(), backed)) {
          await tooOld();
          return;
        }
        logger.warn({ err, id, userId }, "push retry: a check could not be read — put back without counting an attempt");
        await putBack(RETRY_DELAYS_SECONDS[1], 0, "could not check the notice, its audience or the device registry; nothing sent");
        return;
      }
      logger.warn({ err, id, userId }, "push retry: unexpected error processing item");

      if (safety) {
        // The provider was asked and what it answered is not known here: that is a lost reply,
        // not a refusal. It is counted with the lost replies and held to their limit.
        mayBeAccepted = true;
        const lostReplies = lostBefore + 1;
        if (!resendWhenUnknown[retryClass] || lostReplies >= maxAttempts) {
          await end("failed", newAttemptCount, OUTCOME_UNKNOWN);
          return;
        }
        await putBack(RETRY_DELAYS_SECONDS[lostReplies - 1] ?? RETRY_DELAYS_SECONDS[RETRY_DELAYS_SECONDS.length - 1]!, 0, String(err), {
          attempt_count: newAttemptCount,
          payload: { ...payload, outcomeUnknown: true, lostReplies },
        });
        return;
      }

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
        await end("failed", newAttemptCount, String(err));
      }
    }
  }

  /**
   * An early claim that outlived its process (startEarlyClaim): the notice was stored, or was
   * about to be, and the provider was never asked under this claim. The worker carries the
   * dispatch out, through the router, so the push gets the same checks, text and record as a
   * first dispatch. It sends nothing when
   *  - the notice was never stored (its producer died first), or is dismissed or expired;
   *  - another dispatch of the notice recorded a push outcome or holds its own claim;
   *  - the lifetime is over (ended with the alarm, as any expired safety retry);
   *  - the recipient may no longer get it, or the alert is no longer true.
   * A notice handed to /send whose handoff nobody started goes through that handoff's own
   * claim, so the recovery pass and this worker cannot both send it. Anything unreadable
   * throws: the row is put back without an attempt and tried again until the lifetime ends.
   */
  private async resumeEarlyClaim(item: any, claim: string, noticeId: string | null, h: {
    end: (outcome: FinalState, attempts: number, reason?: string) => Promise<void>; tooOld: () => Promise<void>;
    deliberateStop: () => Promise<{ stop: string | null; notice: RetryNotice | null }>;
    putBack: (delaySeconds: number, waitMs: number, lastError: string, fields?: Record<string, unknown>) => Promise<string>;
  }): Promise<void> {
    const mine: StartedDispatch = { id: item.id, nonce: claim };
    const drop = async (why: string): Promise<void> => {
      logger.info({ id: item.id, notificationId: noticeId }, `push retry: an early claim ended without a send — ${why}`);
      await this.endFirstDispatch(mine);
    };
    // Review of 2026-12-22, N4: a notice can be stored after its claim went stale (a slow store). The dispatch that
    // stores it finds its claim taken ("lost") and leaves the push to the worker, so the worker must still have the
    // claim then: while the alert could still be useful the claim waits in the queue and is looked at again.
    const noNotice = async (): Promise<void> => {
      if (stillUseful(item.payload, lifetimeStart(storedEventTime(item.payload), item.created_at), getNow(), true)) { await h.putBack(EARLY_CLAIM_RECHECK_SECONDS, 0, EARLY_CLAIM); return; }
      await drop(NOTICE_NEVER_STORED);
    };
    if (!noticeId) { await drop(NOTICE_NEVER_STORED); return; }
    const full = await this.db.from("notifications").select("*").eq("id", noticeId).maybeSingle();
    if (full.error) throw new RetryCheckUnreadable("push retry: the notice of an early claim is unreadable");
    if (!full.data) { await noNotice(); return; }
    const stored = full.data as { created_at?: unknown; event_type?: unknown };
    // N1: two early claims of one notice used to give way to each other, and both were removed: nothing was sent and
    // nothing raised an alarm. A claim gives way to a row that is not an early claim (a retry, or a started claim: that
    // dispatch has the push), and among early claims to the ONE that wins, the one with the lowest id.
    // Review of 2026-12-22, R2: it also gives way to an early claim younger than the stale-claim time. That one is still
    // its own dispatch's (no worker can have taken it yet), and the two used to send one alert each.
    // R3: giving way to another EARLY claim does not remove this one. It waits and is looked at again, because the
    // other dispatch may still stop without a push; it is removed once an outcome is recorded.
    // Filter before limiting. A live dispatcher can be behind an entire page of
    // older, higher-id early claims that have no priority over this worker.
    const nowMs = Date.parse(getNow());
    const since = lifetimeStart(storedEventTime(item.payload) ?? (typeof stored.created_at === "string" ? noticeEventTime(stored.created_at, (stored as { metadata?: unknown }).metadata) : stored.created_at), item.created_at);
    const useful = (at: number): boolean => stillUseful(item.payload, since, new Date(at).toISOString(), true, stored.event_type);
    const expired = !useful(nowMs - STALE_PROCESSING_THRESHOLD_MS);
    const youngFrom = new Date(nowMs - STALE_PROCESSING_THRESHOLD_MS).toISOString();
    const contenders = this.db.from("push_retry_queue").select("id, early:payload->>early").eq("user_id", item.user_id)
      .in("status", ["queued", "processing"])
      .or(`notification_id.eq.${noticeId},payload->data->>notificationId.eq.${noticeId}`);
    // A new random id can sort before every existing id. Once even the grace
    // period has elapsed, elect the oldest outstanding claim (including ours)
    // to report the loss. A started dispatch still takes precedence.
    const others = expired
      ? await contenders.order("payload->>early", { nullsFirst: true }).order("created_at").order("id").limit(1)
      : await contenders.neq("id", item.id)
          .or(`payload->>early.is.null,payload->>early.neq.true,id.lt.${item.id},created_at.gte.${youngFrom}`)
          .order("payload->>early", { nullsFirst: true }).order("id").limit(1);
    if (others.error || !Array.isArray(others.data)) throw new RetryCheckUnreadable("push retry: the other claims of a notice are unreadable");
    const rival = others.data[0] as { id: string; early: string | null } | undefined;
    if (rival && rival.early !== "true") { await drop(OTHER_DISPATCH_HAS_IT); return; }
    // A dispatch can record delivery and remove its claim while we read.
    if (await this.noticeOutcome(noticeId, item.id, item.user_id) !== null) { await drop(OTHER_DISPATCH_HAS_IT); return; }
    // N14: an alert its recipient dismissed, or that no longer holds, ends as that, not as "too old" with an alarm.
    const tooOld = async (): Promise<void> => {
      const why = await h.deliberateStop();
      if (why.stop) await h.end("failed", item.attempt_count, why.stop); else await h.tooOld();
    };
    if (expired) {
      if (!rival) throw new RetryCheckUnreadable("push retry: the expired claim is no longer visible");
      if (rival.id === item.id) { await tooOld(); return; }
    }
    if (rival) {
      // Independent tests of 2026-12-22, N3: claims that give way used to be kept, every one of them, and a long fault
      // left hundreds that were read before newer alerts. One waiting claim is enough: this one is removed when another
      // early claim with a lower id has already been put back by a worker (`waited`: no dispatch holds it, so it stays
      // until there is an outcome; the lowest of them never gives way by this rule). A claim that gives way to a
      // dispatch that may still be running is kept, as before (R3), and is marked as one that waits.
      const waiting = await this.db.from("push_retry_queue").select("id").eq("user_id", item.user_id).in("status", ["queued", "processing"])
        .eq("payload->>early", "true").eq("payload->>waited", "true").lt("id", item.id).or(`notification_id.eq.${noticeId},payload->data->>notificationId.eq.${noticeId}`).limit(1);
      if (!waiting.error && Array.isArray(waiting.data) && waiting.data.length > 0) { await drop(SPARE_CLAIM); return; }
      await h.putBack(EARLY_CLAIM_RECHECK_SECONDS, 0, EARLY_CLAIM, { payload: { ...(item.payload as Record<string, unknown>), waited: true } }); return;
    }
    if (!useful(nowMs)) { await tooOld(); return; }
    const checked = await h.deliberateStop();
    if (checked.stop) { await h.end("failed", item.attempt_count, checked.stop); return; }
    if (this.stopping()) { await h.putBack(0, 0, EARLY_CLAIM); return; }
    // Renewed, so stale recovery leaves the row alone while the dispatch runs, and proof that this worker still holds it.
    const renewed = await this.db.from("push_retry_queue").update({ updated_at: new Date(_testNowFn ? Date.parse(getNow()) : Date.now()).toISOString() })
      .eq("id", item.id).eq("status", "processing").eq("claim_nonce", claim).select("id");
    if (renewed.error || !Array.isArray(renewed.data) || renewed.data.length === 0) { logger.warn({ id: item.id }, "push retry: early claim no longer held — nothing sent"); return; }
    const [{ rowToDto }, { carryOutDispatch }] = await Promise.all([
      import("../services/notifications/NotificationService.js"), import("../services/notifications/NotificationDispatch.js"),
    ]);
    logger.warn({ id: item.id, notificationId: noticeId }, "push retry: carrying out the dispatch of a safety notice whose process ended before it asked the provider");
    await carryOutDispatch(this.db, rowToDto(full.data), mine, this.stopping, nowMs);
  }

  /**
   * What has been recorded about this notice's push, or null when nothing final has. A push attempt that is not interim
   * counts, and (review of 2026-12-22, R5) another queue row of the notice that the provider accepted: a retry that
   * delivered may have died before it updated its attempt. A plain `failed` row does not count. The strongest answer
   * wins (accepted, reported, decided, other). Throws RetryCheckUnreadable when it cannot be read.
   * Interim attempts can fill a whole page: the entire history is read before the answer is null.
   */
  /**
   * Whether somebody else answers for the push of this notice: it has a recorded outcome, or another live row of the
   * queue (queued or in processing) besides `exceptRowId`. Which other EARLY claims count is the caller's choice:
   *   "none"   none: those only wait, and a worker that holds one must not give way to them here (R3);
   *   "lower"  only one with a lower id than `exceptRowId`. Early claims have an order, as in resumeEarlyClaim: two
   *            holders that are both refused used to count each other and both delete (review of 7d0ab60e4, N15).
   * A live row that is not an early claim always counts. Unreadable throws.
   */
  async answeredElsewhere(noticeId: string, exceptRowId: string, userId: string, early: "none" | "lower"): Promise<boolean> {
    const candidates = this.db.from("push_retry_queue").select("id").eq("user_id", userId).in("status", ["queued", "processing"]).neq("id", exceptRowId)
      .or(`notification_id.eq.${noticeId},payload->data->>notificationId.eq.${noticeId}`);
    const other = await (early === "lower"
      ? candidates.or(`payload->>early.is.null,payload->>early.neq.true,id.lt.${exceptRowId}`)
      : candidates.or("payload->>early.is.null,payload->>early.neq.true")).limit(1);
    if (other.error || !Array.isArray(other.data)) throw new RetryCheckUnreadable("push retry: the other claims of a notice are unreadable");
    if (other.data.length > 0) return true;
    return await this.noticeOutcome(noticeId, exceptRowId, userId) !== null;
  }

  /**
   * The one rule for a dispatch that did not send (review of 010a4601c: N8, N10, N11): it ends its claim only if
   * somebody else answers for the push. Otherwise the claim stays, and a worker looks at it. Unreadable: it stays.
   * Of several early claims the one with the lowest id never gives way to another early claim, so one always stays.
   */
  async endUnsentDispatch(mine: StartedDispatch, noticeId: string, userId: string): Promise<boolean> {
    let elsewhere = false;
    try { elsewhere = await this.answeredElsewhere(noticeId, mine.id, userId, "lower"); } catch { /* kept */ }
    if (!elsewhere) { logger.warn({ id: mine.id, notificationId: noticeId }, "push retry: a dispatch that sent nothing keeps its claim: the notice has no push outcome and no claim before this one"); return false; }
    await this.endFirstDispatch(mine);
    return true;
  }

  /**
   * A dispatch found its claim no longer its own ("lost"). True: the row still exists, in whatever state (a worker has
   * it, or has ended it: for a check-in, a dismissal, its age; review of 7d0ab60e4, N17), or somebody else answers for
   * the push. False: the row is gone and nobody does, so the dispatch must not assume that a worker sends. Unreadable throws.
   */
  async lostClaimIsHeld(mine: StartedDispatch, noticeId: string, userId: string): Promise<boolean> {
    const row = await this.db.from("push_retry_queue").select("id").eq("id", mine.id).limit(1);
    if (row.error || !Array.isArray(row.data)) throw new RetryCheckUnreadable("push retry: a lost claim is unreadable");
    return row.data.length > 0 || await this.answeredElsewhere(noticeId, mine.id, userId, "lower");
  }

  /**
   * Whether the notice of a safety push is gone, dismissed or expired, or its alert no longer true (a check-in, an all
   * clear): the reason, or null. For a dispatch about to send under a NEW claim because its own row vanished: the claim
   * it gave way to may have been ended for exactly that, with nothing recorded yet (review of 945d9a31f, N17 rest;
   * also N18, a notice erased with its account). Throws when it cannot be read.
   */
  async alertStopped(noticeId: string, accountChecked: boolean): Promise<string | null> {
    // The worker's own rule (review of ec99d466e, N17 rest): audience, left or muted conversation, the alert itself.
    // N38: the recipient's account state is asked only where the first dispatch asked it, as the worker does
    // (`marks.audienceChecked`): a Safe Return alert to a restricted contact is still sent.
    return this.stopReason(await readNotice(this.db, noticeId), { account: accountChecked, safety: true, nowMs: _testNowFn ? Date.parse(getNow()) : Date.now() });
  }

  /**
   * What ends a push as a decision about the notice or its recipient, or null. One rule for the retry worker
   * (deliberateStop) and for a dispatch about to send under a new claim (alertStopped). Unreadable throws.
   */
  private async stopReason(notice: RetryNotice | null, opts: { account: boolean; safety: boolean; nowMs: number }): Promise<string | null> {
    if (!notice || notice.dismissed_at || (notice.expires_at && Date.parse(notice.expires_at) <= Date.parse(getNow()))) return NOTICE_GONE;
    if (notice.user_id) {
      let allowed: boolean;
      try {
        allowed = await (_testAudienceFn ?? audienceStillAllowed)(this.db, notice, { account: opts.account });
      } catch (err) { throw new RetryCheckUnreadable(String(err)); }
      if (!allowed) return "recipient may no longer receive this notice";
    }
    return await leftTheConversation(this.db, notice) ?? await conversationNoLongerWantsIt(this.db, notice, opts.nowMs)
      ?? (opts.safety ? await alertNoLongerTrue(this.db, notice) : null);
  }

  private async noticeOutcome(noticeId: string, exceptRowId: string, userId: string): Promise<NoticeOutcome | null> {
    // A page of ordinary failures cannot rule out an earlier acceptance.
    let cursor: string | undefined;
    for (;;) {
      let query = this.db.from("push_retry_queue").select("id, status, last_error").eq("user_id", userId)
        .in("status", ["sent", "failed", ACCEPTED_UNCONFIRMED]).neq("id", exceptRowId)
        .or(`notification_id.eq.${noticeId},payload->data->>notificationId.eq.${noticeId}`).order("id").limit(50);
      if (cursor) query = query.gt("id", cursor);
      const ended = await query;
      if (ended.error || !Array.isArray(ended.data)) throw new RetryCheckUnreadable("push retry: the ended rows of a notice are unreadable");
      const rows = ended.data as Array<{ id: string; status: string; last_error: string | null }>;
      if (!rows.length) break;
      if (rows.some(r => queueRowAccepted(r.status, r.last_error))) return "accepted";
      const last = rows[rows.length - 1]?.id;
      if (!last || (cursor && last <= cursor)) throw new RetryCheckUnreadable("push retry: queue history did not advance");
      cursor = last;
    }
    const rank: NoticeOutcome[] = ["other", "decided", "reported", "accepted"];
    let best: NoticeOutcome | null = null;
    let afterId: string | undefined;
    for (;;) {
      let query = this.db.from("notification_delivery_attempts").select("id, status, error_message, metadata")
        .eq("notification_id", noticeId).eq("channel", "push").order("id").limit(50);
      if (afterId) query = query.gt("id", afterId);
      const recorded = await query;
      if (recorded.error || !Array.isArray(recorded.data)) throw new RetryCheckUnreadable("push retry: the delivery attempts of an early claim are unreadable");
      const attempts = recorded.data as Array<{ id: string; status: string; error_message: string | null; metadata: unknown }>;
      if (!attempts.length) return best;
      for (const a of attempts) {
        if (pushAttemptIsInterim(a.status, a.error_message)) continue;
        const got = pushAttemptOutcome(a.status, a.metadata);
        if (got === "accepted") return got;
        if (best === null || rank.indexOf(got) > rank.indexOf(best)) best = got;
      }
      const last = attempts[attempts.length - 1]?.id;
      if (!last || (afterId && last <= afterId)) throw new RetryCheckUnreadable("push retry: delivery history did not advance");
      afterId = last;
    }
  }

  /** The alarm of a lost safety push was raised: take the owed mark off its final row. A failure leaves the mark, and a later pass raises the alarm once more. */
  private async alarmReported(queueId: string): Promise<boolean> {
    try {
      const { data, error } = await this.db.from("push_retry_queue").select("payload").eq("id", queueId).eq("status", "failed");
      const stored = (Array.isArray(data) ? data[0] as { payload?: Record<string, unknown> } | undefined : undefined)?.payload;
      if (error || !stored || stored.alarmOwed !== true) return false;
      const { alarmOwed: _owed, alarmTakenAt: _taken, ...rest } = stored;
      try {
        const cleared = await this.db.from("push_retry_queue").update({ payload: rest })
          .eq("id", queueId).eq("status", "failed").eq("payload->>alarmOwed", "true").select("id");
        if (!cleared.error && Array.isArray(cleared.data)) return cleared.data.length > 0;
      } catch {
        logger.warn("Push alarm acknowledgement interrupted. Checking whether the update committed.");
      }
      // The write may have committed. Defer only if the next pass can still
      // see the mark. An ambiguous outcome may repeat an alarm.
      try {
        const again = await this.db.from("push_retry_queue").select("payload").eq("id", queueId).eq("status", "failed");
        const now = (Array.isArray(again.data) ? again.data[0] as { payload?: Record<string, unknown> } | undefined : undefined)?.payload;
        return !!again.error || now?.alarmOwed !== true;
      } catch { return true; }
    } catch { return false; }
  }

  /** Removes a dispatch's own early claim when the notice has another live early claim; otherwise leaves it (one must stay). */
  async endSpareFirstDispatch(mine: StartedDispatch, noticeId: string, userId: string): Promise<void> {
    // Only to a claim with a lower id (N9, N15): two refused passes used to remove each other's claim.
    const other = await this.db.from("push_retry_queue").select("id").eq("user_id", userId).in("status", ["queued", "processing"]).lt("id", mine.id)
      .eq("payload->>early", "true").or(`notification_id.eq.${noticeId},payload->data->>notificationId.eq.${noticeId}`).limit(1);
    if (other.error || !Array.isArray(other.data) || other.data.length === 0) return;
    await this.endFirstDispatch(mine);
  }

  /** Takes an owed alarm for this pass: true when this pass is the one to raise it. The mark stays on the row. */
  private async takeOwedAlarm(queueId: string): Promise<boolean> {
    try {
      const { data, error } = await this.db.from("push_retry_queue").select("payload").eq("id", queueId).eq("status", "failed");
      const stored = (Array.isArray(data) ? data[0] as { payload?: Record<string, unknown> } | undefined : undefined)?.payload;
      if (error || !stored || stored.alarmOwed !== true) return false;
      const nowMs = Date.parse(getNow());
      const taken = await this.db.from("push_retry_queue").update({ payload: { ...stored, alarmTakenAt: new Date(nowMs).toISOString() } })
        .eq("id", queueId).eq("status", "failed").eq("payload->>alarmOwed", "true")
        .or(`payload->>alarmTakenAt.is.null,payload->>alarmTakenAt.lt.${new Date(nowMs - OWED_ALARM_TAKEN_MS).toISOString()}`).select("id");
      // No usable answer: the alarm is raised. Twice is the safe side.
      if (taken.error || !Array.isArray(taken.data)) return true;
      return taken.data.length > 0;
    } catch { return true; }
  }

  /**
   * Safety pushes that ended undelivered while the worker that ended them died before it
   * raised the alarm (or before it wrote the attempt). Their final row still carries the owed
   * mark. Each is reported once: the mark is taken off under a condition only one worker can
   * meet, and that worker raises the alarm and writes the attempt. Rows younger than the
   * grace time belong to a worker that is still finishing.
   */
  private async reportOwedAlarms(): Promise<void> {
    try {
      const before = new Date(Date.parse(getNow()) - OWED_ALARM_GRACE_MS).toISOString();
      const { data, error } = await this.db.from("push_retry_queue")
        .select("id, user_id, notification_id, attempt_count, last_error, delivery_attempt_id, payload")
        .eq("status", "failed").eq("payload->>alarmOwed", "true").lt("updated_at", before);
      if (error || !Array.isArray(data)) return;
      for (const row of data as Array<{ id: string; user_id: string; notification_id: string | null; attempt_count: number; last_error: string | null; delivery_attempt_id: string | null; payload?: RetryMarks }>) {
        // Independent tests of 2026-12-22, N1: the mark used to be taken off BEFORE the alarm, and a process that stopped
        // in between left no mark and no alarm. Now the pass first takes the row for itself for two minutes (the mark
        // stays), raises the alarm, and only then takes the mark off. A pass that dies after taking it leaves the mark,
        // and a later pass reports it. Two passes at once still raise one alarm.
        if (!await this.takeOwedAlarm(row.id)) continue;
        const unknown = row.payload?.asked === true || row.payload?.outcomeUnknown === true || row.last_error === OUTCOME_UNKNOWN;
        (_testAlarmFn ?? logger.error.bind(logger))(
          { id: row.id, userId: row.user_id, notificationId: row.notification_id, attempt: row.attempt_count, reason: row.last_error, outcome: unknown ? "unknown" : "undelivered" },
          "push retry: ALARM — a safety push ended undelivered or with its outcome unknown; the worker that ended it did not report it, a later pass does",
        );
        if (row.delivery_attempt_id) {
          const final = { status: "failed", error_message: row.last_error, metadata: { retryAttempts: row.attempt_count, ...(unknown ? { pushOutcome: "unknown" } : {}), ...LOST_ALERT_RECORD } };
          const { error: attemptErr } = await this.db.from("notification_delivery_attempts").update(final).eq("id", row.delivery_attempt_id).eq("status", "pending");
          // The first dispatch may have stored the attempt as failed or suppressed with an interim text ("…; queued for
          // retry"): that is no more an outcome than `pending` (pushAttemptIsInterim), and used to keep that text for good.
          const interim = await this.db.from("notification_delivery_attempts").update(final).eq("id", row.delivery_attempt_id)
            .in("status", ["failed", "suppressed"]).or('error_message.like."*; queued for retry",error_message.eq.push_tokens_unreadable');
          if (attemptErr || interim.error) logger.warn({ err: attemptErr ?? interim.error, id: row.id }, "push retry: could not write the attempt of a safety push whose alarm was owed");
        }
        if (!await this.alarmReported(row.id)) logger.warn({ id: row.id }, "push retry: the owed mark of a reported alarm could not be taken off; the alarm is raised once more after two minutes");
      }
    } catch (err) { logger.warn({ err }, "push retry: could not look for owed alarms"); }
  }

  /** After a final write with no usable reply: does the row hold this worker's final state? */
  private async finalStateStored(queueId: string, claim: string, outcome: FinalState): Promise<"stored" | "unfinished" | "other" | "unreadable"> {
    try {
      const { data, error } = await this.db.from("push_retry_queue").select("status, claim_nonce").eq("id", queueId);
      if (error || !Array.isArray(data)) return "unreadable";
      const row = (data[0] ?? null) as { status?: unknown; claim_nonce?: unknown } | null;
      if (!row || row.claim_nonce !== claim) return "other";
      return row.status === outcome ? "stored" : row.status === "processing" ? "unfinished" : "other";
    } catch { return "unreadable"; }
  }

  /**
   * Mark the retry queue row as terminal (sent/failed) and update the
   * corresponding notification_delivery_attempts row. True when this worker's
   * final write was confirmed; false when another worker holds the row;
   * "unconfirmed" when the write had no usable reply and the row could not be
   * read back, twice: it may or may not be final; "unfinished" when the row was
   * read back still in processing under this claim after a second write.
   */
  private async finalise(
    queueId: string,
    claim: string,
    outcome: FinalState,
    deliveryAttemptId: string | null,
    attemptCount: number,
    errorMessage?: string,
    evidence: ReturnType<typeof pushEvidence> | { pushOutcome: "unknown" } | { ticketsMissing?: number } = {},
    attemptStatus: FinalState = outcome,
    /** Further columns of the same final write (the owed-alarm mark of a lost safety push). */
    extra: Record<string, unknown> = {},
    /** A started claim whose dispatch wrote no attempt: whose attempt to record with this result. */
    attemptFor: { notificationId: string; userId: string } | null = null,
  ): Promise<boolean | "unconfirmed" | "unfinished"> {
    const now = new Date().toISOString();

    const completion = await this.db
      .from("push_retry_queue")
      .update({
        status:        outcome,
        attempt_count: attemptCount,
        last_error:    errorMessage ?? null,
        updated_at:    now,
        ...extra,
      })
      .eq("id", queueId).eq("status", "processing").eq("claim_nonce", claim).select("id");

    if (outcome === ACCEPTED_UNCONFIRMED && (completion.error as { code?: string } | null)?.code === "23514") {
      // Migration 4400 is not applied here (or was rolled back). The attempt table has no such
      // limit, so the attempt still says accepted_unconfirmed; the queue row ends as failed.
      return this.finalise(queueId, claim, "failed", deliveryAttemptId, attemptCount, NO_STATUS_YET, evidence, ACCEPTED_UNCONFIRMED, extra, attemptFor);
    }
    if (completion.error || !completion.data?.length) {
      // The write may be stored although its reply was lost. Read the row back: when it holds
      // this worker's final state the completion stands, and the attempt and the alarm follow.
      // Still claimed by this worker and unfinished: the write is made once more.
      let stored = await this.finalStateStored(queueId, claim, outcome);
      if (stored === "unreadable") stored = await this.finalStateStored(queueId, claim, outcome);
      if (stored === "unfinished") {
        const again = await this.db.from("push_retry_queue")
          .update({ status: outcome, attempt_count: attemptCount, last_error: errorMessage ?? null, updated_at: now, ...extra })
          .eq("id", queueId).eq("status", "processing").eq("claim_nonce", claim).select("id");
        if (outcome === ACCEPTED_UNCONFIRMED && (again.error as { code?: string } | null)?.code === "23514") {
          // The first write failed for another reason, and this one shows that the database has no such status (no migration 4400).
          return this.finalise(queueId, claim, "failed", deliveryAttemptId, attemptCount, NO_STATUS_YET, evidence, ACCEPTED_UNCONFIRMED, extra, attemptFor);
        }
        stored = !again.error && again.data?.length ? "stored" : await this.finalStateStored(queueId, claim, outcome);
      }
      if (stored !== "stored") {
        logger.warn({ queueId, readBack: stored }, "push retry: completion unconfirmed or claim superseded");
        return stored === "other" ? false : stored === "unfinished" ? "unfinished" : "unconfirmed";
      }
    }

    if (!deliveryAttemptId && attemptFor && errorMessage !== FIRST_DISPATCH_RECORDED) {
      // A started claim whose dispatch wrote no attempt: the record of this push is written here.
      const of = attemptFor;
      const { error } = await this.db.from("notification_delivery_attempts").insert({
        notification_id: of.notificationId, user_id: of.userId, channel: "push", status: attemptStatus,
        error_message: errorMessage ?? null, metadata: { retryAttempts: attemptCount, firstDispatchDied: true, ...evidence },
      });
      if (error) logger.warn({ err: error, queueId }, "push retry: could not record the attempt of a first dispatch that died");
    }
    if (deliveryAttemptId) {
      // RH7: the queue row is final from here on and no later pass comes back to it, so an attempt whose update fails
      // kept its interim text ("...; queued for retry") for good. The write is safe to repeat and is made once more.
      const write = async () => {
        try {
          return (await this.db.from("notification_delivery_attempts")
            .update({
              status:        attemptStatus,
              error_message: errorMessage ?? null,
              metadata:      { retryAttempts: attemptCount, ...evidence },
            })
            .eq("id", deliveryAttemptId)).error;
        } catch (err) { return err; }
      };
      const error = await write() && await write();

      if (error) {
        logger.warn(
          { err: error, deliveryAttemptId },
          "push retry: failed to update delivery attempt status",
        );
      }
    }
    return true;
  }
}

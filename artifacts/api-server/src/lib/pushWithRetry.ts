/**
 * sendPushWithRetry — shared wrapper around sendPushNotification that
 * enqueues on the PushRetryQueue when Expo returns a transient
 * (retryable) failure, instead of silently dropping the alert.
 *
 * Callers pass one or more recipients ({ userId, tokens }) so retry-queue
 * rows can be attributed to the right user. Invalid/missing tokens are
 * filtered the same way sendPushNotification does. Words given for each language reach every recipient in theirs.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "./logger.js";
import { addressIsGone, mergePushResults, sendPushNotification, type PushPayload, type PushResult } from "./push.js"; import { SERVER_LOCALES, SOURCE_LOCALE, type ServerLocale } from "../i18n/index.js"; import { noticeLocales, textIn, type LocalText } from "../services/notifications/noticeLanguage.js";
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
  notificationId?: string; /** The language of `userId`, where the caller has read it already. */ locale?: ServerLocale;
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
  words: NoticePayload,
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
    .map((r) => ({ userId: r.userId, notificationId: r.notificationId, tokens: validTokens(r.tokens), locale: r.locale }))
    .filter((r) => r.tokens.length > 0);

  if (list.length === 0) return { sent: 0, errors: [] };
  const languages = languagesOf(db, list, words); const payload = inWords(words, SOURCE_LOCALE); // read beside the preferences below; what they ask of a push is not its language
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

  const locales = await languages; const localeOf = (r: PushRecipient) => locales.get(r.userId) ?? SOURCE_LOCALE;
  // Repair 2: the provider keeps the push only for its useful time (owner decision E), counted from now: this is its event.
  const ttl = payload.ttl ?? pushTtlSeconds(payload, undefined, Date.now(), list.some((r) => pushIsBacked(r.notificationId ?? null, payload)), about.eventType ?? undefined);
  const result = await sendInEachLanguage(list.map((r) => ({ tokens: r.tokens, locale: localeOf(r) })), words, ttl, sendAgain);
  // Owner decision F: a push sent this way has no attempt row, so the log line is its only record.
  if (result.unconfirmed) logger.warn({ users: list.length, ticketsMissing: result.ticketsMissing }, "push: MONITOR — the provider answered with success and no ticket; accepted_unconfirmed, not sent again");

  async function sendAgain(sent: LanguageGroup, result: PushResult): Promise<void> { // each request's own answer decides for the people it was sent to, as soon as it is there
    if (!result.retryable) return; if (!db) {
      logger.warn(
        { users: list.length },
        "push retry: transient failure but no db client — alert dropped",
      );
      return;
    }
    const queue = new PushRetryQueue(db);
    // A send split into several requests retries only the requests that asked for it.
    const again = new Set(result.retryTokens ?? sent.tokens);
    for (const r of list) {
      const tokens = localeOf(r) === sent.locale ? r.tokens.filter((t) => again.has(t)) : [];
      if (!tokens.length) continue;
      await queue.enqueue({
        notificationId: r.notificationId ?? null,
        userId: r.userId,
        tokens,
        payload: inWords(words, sent.locale),
        deliveryAttemptId: null, retryAfterMs: result.retryAfterMs, outcomeUnknown: result.outcomeUnknown, acceptancePossible: result.acceptancePossible,
        lastError: "transient failure on initial attempt",
        category: about.category, priority: about.priority, eventType: about.eventType,
      });
    }
    // Each enqueue reports its own confirmation or failure. The requests
    // that did get an answer may still have named dead addresses to clear, below.
  } if (result.retryable && !db) return result;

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

/** A push whose words may differ by the language of whoever gets it. */
export type NoticePayload = Omit<PushPayload, "title" | "body"> & { title: LocalText; body: LocalText };

const inWords = (words: NoticePayload, locale: ServerLocale): PushPayload => ({ ...words, title: textIn(locale, words.title), body: textIn(locale, words.body) });

/** Everybody's language in one read, and none when the words are the same for all. Never rejects. */
async function languagesOf(db: SupabaseClient | null, list: readonly PushRecipient[], words: NoticePayload): Promise<Map<string, ServerLocale>> {
  if (typeof words.title !== "function" && typeof words.body !== "function") return new Map();
  const read = await noticeLocales(db, list.filter((r) => !r.locale).map((r) => r.userId));
  return new Map(list.map((r) => [r.userId, r.locale ?? read.get(r.userId) ?? SOURCE_LOCALE]));
}

/** The addresses of one request: everybody who reads this language. */
interface LanguageGroup { locale: ServerLocale; tokens: string[] }

/** One send for each language, side by side: nobody waits for the others, and `answered` hears of each as it comes in. An address two people share still gets one push. */
async function sendInEachLanguage(list: ReadonlyArray<{ tokens: (string | null | undefined)[]; locale: ServerLocale }>, words: NoticePayload, ttl: number, answered: (sent: LanguageGroup, result: PushResult) => Promise<void>): Promise<PushResult> {
  const taken = new Set<string>();
  const groups = SERVER_LOCALES.map((locale): LanguageGroup => ({
    locale,
    tokens: list.filter((r) => r.locale === locale).flatMap((r) => r.tokens).filter((t): t is string => !!t && !taken.has(t) && !!taken.add(t)),
  })).filter((group) => group.tokens.length > 0);
  const parts = await Promise.all(groups.map(async (group) => {
    const result = await sendPushNotification(group.tokens, { ...inWords(words, group.locale), ttl });
    await answered(group, result);
    return { tokens: group.tokens, result };
  }));
  return parts.length === 1 ? parts[0]!.result : mergePushResults(parts);
}

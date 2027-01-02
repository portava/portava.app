/**
 * NotificationRouter
 *
 * Decides delivery channels for a notification record, dispatches via each
 * active channel, and logs every attempt to notification_delivery_attempts.
 *
 * Channel dispatch:
 *   in_app   — persisted in notifications table (already done by NotificationService)
 *   push     — via existing push.ts helper (Expo Push API)
 *   email    — stub (logs attempt as 'suppressed'; real provider wired separately)
 *   sms      — stub (logs attempt as 'suppressed'; real provider out of scope)
 *   telegraph — Telegraph system-message for telegraph-category events
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { addressIsGone, isExpoPushAddress, pushEvidence, retryClassFor, sendPushNotification } from "../../lib/push.js";
import { PushRetryQueue, takePushClaim, type StartedDispatch, acceptedAddresses, noticeEventAt, noticePushExpired, noticePushTtlSeconds, providerWaitTooLong, LOST_ALERT_RECORD, REFUSED_AUDIENCE, SINGLE_ATTEMPT, SINGLE_ATTEMPT_KIND, TOO_OLD, WAIT_TOO_LONG } from "../../lib/pushRetryQueue.js"; import { noticeAudienceAllowed } from "./noticeAudience.js"; import { endedSessionAddressesOf } from "../../lib/pushSessionGate.js";
import { isFlagEnabled, readFlagState } from "../../lib/featureFlags.js"; import { ALLOWANCE_UNAVAILABLE, allowanceOutcome, giveBackUnanswered, noticeDeliveryKey, settleAllowance, takeAllowance, type AllowanceHold } from "../../lib/notificationAllowance.js";
import { NotificationPreferenceService } from "./NotificationPreferenceService.js";
import { NotificationPrivacyGuard } from "./NotificationPrivacyGuard.js";
import { TEMPLATES } from "./NotificationTemplateService.js";
import type { NotificationRow } from "./NotificationService.js"; import { iosTimeSensitiveRolloutEnabled, returnActionIsEssential, returnReminderAudience, returnWarningActionOf, returnWarningPushDelivery } from "../airport/LayoverReturnEscalation.js"; import { returnReminderAddresses, timeSensitiveCapableTokens } from "../../lib/pushDeviceCapability.js";
import type { NotificationPriority, NotificationChannel } from "./NotificationTemplateService.js"; import { bandFor } from "../../domain/telegraph/policies/attentionLadder.js";
import {
  evaluateNotification,
  type NotificationType,
  type NotificationPayload,
} from "../../compass/CompassNotificationEngine.js";

const logger = rootLogger.child({ service: "NotificationRouter" });

// ── Cleanup failure tracking ──────────────────────────────────────────────────
// Counts consecutive cleanup failures so the log level can escalate from warn
// to error after repeated problems — making zombie-token accumulation visible
// to monitoring even when individual failures look transient.
let _consecutiveCleanupFailures = 0;
const CLEANUP_ERROR_THRESHOLD = 3; // escalate to error after this many in a row

/** Exported for unit tests to reset between cases. */
export function _resetCleanupFailureCount(): void {
  _consecutiveCleanupFailures = 0;
}

/** Exported for unit tests to inspect current value. */
export function _getCleanupFailureCount(): number {
  return _consecutiveCleanupFailures;
}

/** Exported for unit tests to spy on logger calls (e.g. info-level success log). */
export { logger as _notificationRouterLogger };

/**
 * Map a NotificationRow's category/eventType to a CompassNotificationType
 * priority level. Safety-related events are always treated as highest priority
 * so they bypass quiet hours and other suppression rules.
 */
export function mapToCompassNotificationType(n: Pick<NotificationRow, 'category' | 'eventType'>): NotificationType {
  const cat = (n.category ?? "").toLowerCase();
  const evt = (n.eventType ?? "").toLowerCase(); const returnAction = returnWarningActionOf(n.eventType); if (returnAction) return returnActionIsEssential(returnAction) ? "emergency_safety" : "trip_critical"; // OD-1012-LAY-1: a layover return warning is about the traveller's OWN flight, never a world change the Attention Engine may budget away; "leave now" is the ladder's urgent rung

  if (bandFor(n.eventType) === "P0_SAFETY" || cat === "safety" || evt.includes("sos") || evt.includes("safe_return") || evt.includes("danger")) { // census-telegraph T254 (2026-10-17): a §19 P0 SAFETY event (attentionLadder's EVENT_BAND) is emergency_safety by its BAND, not its name — circle.need_help_host_alert matched "circle" (activity_social) and was held in quiet hours even with the recipient's safety_override on
    return "emergency_safety";
  }
  if (cat === "moderation" || evt.includes("block") || evt.includes("suspend") || evt.includes("report_confirmed")) {
    return "safety_alert";
  }
  if (cat === "trip" && (evt.includes("cancel") || evt.includes("critical") || evt.includes("flight"))) {
    return "trip_critical";
  }
  if (cat === "booking" || evt.includes("booking")) return "booking_update";
  if (evt.includes("urgent") && (cat === "message" || evt.includes("message"))) return "message_urgent";
  if (cat === "message" || evt.includes("message") || evt.includes("chat")) return "message_normal";
  if (cat === "social" || evt.includes("follow") || evt.includes("like") || evt.includes("meetup") || evt.includes("circle")) {
    return "activity_social";
  }
  if (cat === "compass" || evt.includes("recommend") || evt.includes("suggestion")) return "recommendation";
  if (cat === "discovery" || evt.includes("discover") || evt.includes("nearby") || evt.includes("event")) {
    return "discovery";
  }
  return "general";
}

class UnconfirmedPushRetry extends Error {}
/** Thrown by a dispatch's start check when nothing was started for certain (as opposed to a start whose answer never came). */
export class DispatchNotStarted extends Error {}

/** The claim a dispatch holds in the retry queue. `settled`: turned into the started claim or the retry, or lost to a worker; route() then leaves it alone. */
interface PushClaim { started: StartedDispatch | null; settled: boolean }

/** "Message previews" is off: the alert on the lock screen does not say who wrote. The notice inside the app keeps its words. */
const CHAT_ALERTS: ReadonlySet<string> = new Set(['telegraph.message', 'telegraph.message_request', 'telegraph.mention', 'telegraph.announcement', 'telegraph.location', 'telegraph.coordination']);
function withoutSender(notification: NotificationRow): NotificationRow {
  return CHAT_ALERTS.has(notification.eventType) ? { ...notification, title: 'New message', body: 'Open the app to see who wrote.' } : notification;
}

export class NotificationRouter {
  private readonly prefService: NotificationPreferenceService;

  constructor(private readonly db: SupabaseClient) {
    this.prefService = new NotificationPreferenceService(db);
  }

  /**
   * Route a notification to all appropriate channels.
   * Assumes the notification row has already been persisted by NotificationService.
   */
  async route(notification: NotificationRow, beforeDispatch?: (claim: StartedDispatch | null) => Promise<boolean>, claimIn?: StartedDispatch, pushOnly = false): Promise<void> {
    const { userId } = notification;
    // The claim comes first (review of 2026-12-19): a safety notice that will be pushed holds a claimed row of the retry queue before anything is read. See PushRetryQueue.startEarlyClaim.
    const given = claimIn ?? takePushClaim(notification);
    const claim: PushClaim = { started: given ?? await this.claimFirst(notification), settled: false };
    // Whether the start check said no: nothing was sent, and nothing may have been recorded.
    let unsent = false;
    const before = beforeDispatch && (async (): Promise<boolean> => { const go = await beforeDispatch(claim.started); unsent = !go; return go; });
    try { await this.routeUnderClaim(notification, before, claim, pushOnly); }
    catch (err) {
      // Independent tests of 2026-12-22, N3: a dispatch that could not start used to leave its claim behind at every
      // recovery pass, twelve a minute for each waiting alert. The notice still waits in the handoff table, and ONE claim
      // is enough to end it with its alarm if it grows too old: the claim made here is removed when the notice has another.
      if (err instanceof DispatchNotStarted && !given && claim.started && !claim.settled) await new PushRetryQueue(this.db).endSpareFirstDispatch(claim.started, notification.id, userId).catch(() => {});
      throw err;
    }
    // Reached only when nothing threw: the push was decided against, or its outcome is recorded. A claim turned into the retry, or lost to a worker, is `settled` and stays.
    if (!claim.started || claim.settled) return;
    // Review of 010a4601c (N8, N10, N11): a dispatch that did not send ends its claim only if the notice has a recorded
    // push outcome or another live claim. Three orders ended it with neither, and the alert was lost without a trace:
    // a worker refused at the start because the stalled dispatch woke up and then left the push to that worker; a
    // worker told to stop before its start call; and a dispatch refused by a recovery pass that held no claim and died.
    if (unsent) await new PushRetryQueue(this.db).endUnsentDispatch(claim.started, notification.id, userId);
    else await new PushRetryQueue(this.db).endFirstDispatch(claim.started);
  }

  /** Only the push of a notice whose dispatch died under an early claim (PushRetryQueue.resumeEarlyClaim). `context`: the /send handoff's, whose text check is made again. */
  async resumePush(notification: NotificationRow, claim: StartedDispatch, context: { senderId?: string; tripId?: string; isLiveShare?: boolean } | null): Promise<void> {
    if (context) {
      const safe = await new NotificationPrivacyGuard(this.db).sanitise(notification.title, notification.body, {
        recipientId: notification.userId, category: notification.category, eventType: notification.eventType, ...context, isPushPreview: true,
      });
      // N30: the audience is asked again with the handoff's context (a restricted account; a block of a sender who is
      // not the actor). The worker's own check has no context. Unreadable: thrown, as for the setting below.
      let allowed: boolean;
      try { allowed = await noticeAudienceAllowed(this.db, notification, context); }
      catch { throw new UnconfirmedPushRetry("The audience could not be read when a dispatch was carried out"); }
      if (!allowed) {
        if (!await this.recordPushRefused(notification, REFUSED_AUDIENCE)) throw new UnconfirmedPushRetry("A refusal could not be recorded when a dispatch was carried out");
        await new PushRetryQueue(this.db).endFirstDispatch(claim); return;
      }
      // N20: unreadable is no refusal. Thrown: the worker puts the claim back and looks again; nothing is sent meanwhile.
      if (safe.blocked && safe.unreadable) throw new UnconfirmedPushRetry("The sender's Ghost Mode setting could not be read when a dispatch was carried out");
      // N23: the claim (here) and the started handoff (carryOutDispatch) end only if the refusal is stored. Thrown: both stay.
      if (safe.blocked && !await this.recordPushRefused(notification, 'blocked by the privacy guard when its dispatch was carried out')) throw new UnconfirmedPushRetry("A refusal could not be recorded when a dispatch was carried out");
      if (safe.blocked) { await new PushRetryQueue(this.db).endFirstDispatch(claim); return; }
      notification.title = safe.title; notification.body = safe.body;
    }
    await this.route(notification, undefined, claim, true);
  }

  private async claimFirst(notification: NotificationRow): Promise<StartedDispatch | null> {
    if (retryClassFor({ category: notification.category, eventType: notification.eventType }) !== "safety") return null;
    const channels = (TEMPLATES.find((t) => t.eventType === notification.eventType)?.defaultChannels as string[] | undefined) ?? ['in_app', 'push'];
    if (!channels.includes('push')) return null;
    return new PushRetryQueue(this.db).startEarlyClaim({
      notificationId: notification.id, userId: notification.userId, title: notification.title, body: notification.body, eventType: notification.eventType,
      category: notification.category, priority: notification.priority, actionUrl: notification.actionUrl, eventAt: noticeEventAt(notification), noticeStored: true,
    });
  }

  private async routeUnderClaim(notification: NotificationRow, beforeDispatch: (() => Promise<boolean>) | undefined, claim: PushClaim, pushOnly: boolean): Promise<void> {
    const { userId } = notification;

    // ── Load user preferences, and find out whether we actually LOADED them ──
    //
    // Both reads used to discard `{ error }`. supabase-js resolves on a
    // database error, so an unreadable notification_preferences row produced
    // the DEFAULTS — pushEnabled: true, inAppEnabled: true, no category mutes —
    // and the router delivered on every channel. "We could not read your
    // choices" was silently rendered as "you consented to all of them", which
    // is the one direction a consent lookup must never fail in.
    //
    // ── THE DECISION, AND WHY IT IS NOT SYMMETRIC ────────────────────────────
    // Failing closed on everything is also wrong: it would silently drop a
    // safe_return alert because a preferences table blinked. So the rule is:
    //
    //   * The notification ROW is already persisted by NotificationService, so
    //     the in-app Activity Center entry exists no matter what happens here.
    //     Nothing durable is lost by declining the optional channels.
    //   * urgent priority and the `admin` category deliver REGARDLESS of
    //     preferences (see filterChannels' safety override). Preferences cannot
    //     change that answer, so an unreadable preferences row cannot either:
    //     these still go out. No safety-relevant notification is dropped.
    //   * Everything else loses push / email / telegraph until consent can be
    //     established again.
    //   * And it is never SILENT. The declined channels are logged as
    //     'failed' with 'preferences_unreadable', not 'suppressed' — the status
    //     that means "the user asked us not to". Conflating an outage with an
    //     opt-out is how this class of failure stays invisible.
    const { prefs, readFailed: prefsUnreadable } = await this.prefService.getPreferencesResult(userId);
    const { categoryPrefs, readFailed: catUnreadable } =
      await this.prefService.getCategoryPreferencesResult(userId);
    const preferencesUnreadable = prefsUnreadable || catUnreadable;
    const catPrefs = categoryPrefs.find((c) => c.category === notification.category);

    // Derive channels from the template definition; fall back to ['in_app','push']
    const template = TEMPLATES.find((t) => t.eventType === notification.eventType);
    const wantedChannels: NotificationChannel[] = (template?.defaultChannels as NotificationChannel[]) ?? ['in_app', 'push'];
    let activeChannels = this.prefService.filterChannels(
      wantedChannels,
      prefs,
      catPrefs,
      notification.priority as NotificationPriority,
      notification.category,
    );

    // Channels the safety override would have carried through on its own.
    const safetyCritical =
      notification.priority === 'urgent' || notification.category === 'admin';
    let unreadableReason: string | undefined;
    if (preferencesUnreadable && !safetyCritical) {
      unreadableReason = 'preferences_unreadable';
      activeChannels = activeChannels.filter((ch) => ch === 'in_app');
      logger.warn(
        { notificationId: notification.id, userId, priority: notification.priority, category: notification.category },
        'NotificationRouter: preferences unreadable — declining push/email/telegraph rather than assuming consent',
      );
    }

    // 'failed' (not 'suppressed') when we declined because we could not read
    // consent: an outage must never be filed under "the user opted out".
    const declinedStatus: 'failed' | 'suppressed' = unreadableReason ? 'failed' : 'suppressed';

    // Preference reads are side-effect free. An interrupted send stays recoverable
    // until the winning worker is about to start channel work.
    if (beforeDispatch && !(await beforeDispatch())) return;
    // Review of 2026-12-22, B10: a safety-class push that is not urgent (ALL CLEAR, "they are safe") used to end here on one
    // failed preference read, with no retry and no alarm. Consent is still not assumed: the push goes to the retry queue,
    // whose worker reads the preferences again before it sends anything, and waits while they stay unreadable.
    const deferForPreferences = unreadableReason !== undefined && wantedChannels.includes('push')
      && retryClassFor({ category: notification.category, eventType: notification.eventType }) === "safety";
    const push = (): Promise<void> => activeChannels.includes('push') || deferForPreferences
      ? this.sendPush(prefs.messagePreviews ? notification : withoutSender(notification), userId, beforeDispatch !== undefined, claim, deferForPreferences ? PREFERENCES_UNREADABLE : null)
      : this.recordDecision(notification, userId, claim, declinedStatus, unreadableReason);
    if (pushOnly) { await push(); return; }
    const results = await Promise.allSettled([
      // in_app is already persisted — just log
      this.logAttempt(notification.id, userId, 'in_app', activeChannels.includes('in_app') ? 'sent' : 'suppressed'),
      // push
      push(),
      // telegraph — only dispatched when the channel is active after preference filtering
      activeChannels.includes('telegraph')
        ? this.sendTelegraphSystemMsg(notification, userId)
        : (notification.category === 'telegraph'
            ? this.logAttempt(notification.id, userId, 'telegraph', declinedStatus, unreadableReason ?? 'telegraph channel suppressed by preferences')
            : Promise.resolve()),
      // email stub
      this.logAttempt(notification.id, userId, 'email', 'suppressed', 'email provider not configured'),
      // sms stub — logged for audit trail completeness; real provider out of scope
      this.logAttempt(notification.id, userId, 'sms', 'suppressed', 'sms provider not configured'),
    ]);
    // Preserve a started claim when the push retry handoff is uncertain.
    for (const result of results) if (result.status === 'rejected' && result.reason instanceof UnconfirmedPushRetry) throw result.reason;
  }

  private async sendPush(notification: NotificationRow, userId: string, audienceChecked = false, claim: PushClaim = { started: null, settled: false }, deferFor: string | null = null): Promise<void> {
    const safetyPush = retryClassFor({ category: notification.category, eventType: notification.eventType }) === "safety"; // the notice's own fields: one place decides the class
    let held: AllowanceHold | null = null, asked = false; try { // 4508: the unit of the shared allowance this push holds, and whether the provider was asked under it
      // ── Admin kill switch ──────────────────────────────────────────────────
      // push_notifications_enabled is a CAPABILITY gate: true = push on. Off suppresses the
      // push. A switch that cannot be read is not recorded as off: the attempt is recorded as
      // suppressed with its own reason, and a safety push goes to the retry queue instead of the
      // provider (`deferred`); the retry worker reads the switch again before it sends anything.
      const pushSwitch = await pushSwitchState(this.db);
      let deferred: string | null = pushSwitch === "unreadable" && safetyPush ? SWITCH_UNREADABLE : pushSwitch === "on" ? deferFor : null; // a switch that is off still ends the push
      if (pushSwitch !== "on" && !deferred) {
        (pushSwitch === "off" ? logger.debug : logger.error).call(logger, { notificationId: notification.id }, `NotificationRouter: push not sent — push_notifications_enabled ${pushSwitch === "off" ? "=false" : "unreadable"}`);
        await this.recordDecision(
          notification, userId, claim, "suppressed", // also when unreadable: notificationRouterPushKillSwitch.test.ts pins the status; the reason tells the two apart
          pushSwitch === "off" ? "push_notifications_enabled=false" : "push switch unreadable",
        );
        return;
      }
      // ── Compass intelligence gate ──────────────────────────────────────────
      // Evaluate priority, quiet hours, category mute, safety filter, and
      // private-location redaction before dispatching the push.
      const compassPayload: NotificationPayload = {
        type:     mapToCompassNotificationType(notification),
        title:    notification.title,
        body:     notification.body,
        category: notification.category ?? undefined,
        data:     {
          notificationId: notification.id,
          category:       notification.category,
          eventType:      notification.eventType,
          // The row's priority is the Attention Engine's urgency fallback for
          // a world change whose producer declared none (CompassNotificationEngine).
          priority:       notification.priority,
          actionUrl:      notification.actionUrl ?? undefined,
          ...(notification.metadata ?? {}),
        },
      };

      const decision = await evaluateNotification(this.db, userId, compassPayload); const flagUnread = decision.stateUnknown === "category_block" && safetyPush; if (flagUnread) deferred ??= CATEGORY_FLAG_UNREADABLE; // review of 2026-12-19, repair 4: one failed flag read does not drop a safety notice (ALL CLEAR); it goes to the retry queue, whose gate reads the flag again

      if (decision.outcome === "wall" || decision.outcome === "silent" || decision.outcome === "ignore") {
        // Sensing §15: the Attention Engine routed a world change AWAY from a
        // push. WALL — the notification row already persisted by
        // NotificationService IS the durable in-app surface, so the change
        // stays visible there and nothing interrupts. SILENT / IGNORE — the
        // same row exists and is not pushed. The push attempt is logged with
        // the route and the engine's reasons, so an audit can tell "deferred
        // to the in-app surface" from "the user asked us not to".
        logger.debug(
          { notificationId: notification.id, outcome: decision.outcome, reasons: decision.attention?.reasons ?? [] },
          "NotificationRouter: world change routed by the Attention Engine — not pushed",
        );
        await this.recordDecision(
          notification, userId, claim, "suppressed",
          decision.suppressionReason ?? `attention:${decision.outcome}`,
        );
        return;
      }

      if (decision.outcome !== "sent" && !flagUnread) {
        logger.debug(
          { notificationId: notification.id, outcome: decision.outcome },
          "NotificationRouter: push suppressed by Compass intelligence",
        );
        await this.recordDecision(
          notification, userId, claim, "suppressed",
          (decision.suppressionReason ?? decision.outcome) + (decision.stateUnknown ? "; the switch could not be read" : ""),
        );
        return;
      }
      // ── End Compass gate ───────────────────────────────────────────────────

      // Gather all push tokens registered for this user
      const { data: devices, error: devicesErr } = deferred ? NOT_READ : await this.db
        .from('notification_devices')
        .select('push_token')
        .eq('user_id', userId);

      // Also check legacy expo_push_token on profiles
      const { data: profile, error: profileErr } = deferred ? NOT_READ : await this.db
        .from('profiles')
        .select('expo_push_token')
        .eq('id', userId)
        .maybeSingle(); const endedSessions = deferred ? new Set<string>() : await endedSessionAddressesOf(this.db, userId); // D38-1: not to a phone whose sign-in has ended

      // Deduped: the legacy profiles.expo_push_token was populated from the same
      // Expo token that later landed in devices.push_token, so for most users
      // the two sources return the SAME string and every routed push was
      // delivered twice.
      const returnTo = returnReminderAudience(notification.metadata as Record<string, unknown> | null); let tokens = [ // roadmap 342: a timed layover reminder goes only to phones whose app knows it
        ...new Set(
          [
            ...((devices ?? []) as any[]).map((d: any) => d.push_token as string),
            (profile as any)?.expo_push_token ?? null,
          ].filter((t) => Boolean(t) && !endedSessions.has(t)),
        ),
      ]; if (returnTo.to !== "all" && tokens.length > 0) tokens = await returnReminderAddresses(this.db, userId, returnTo.to, tokens);

      // ── "THIS USER HAS NO DEVICE" vs "WE COULD NOT READ THEIR DEVICES" ──────
      // Both reads above used to discard `{ error }`. supabase-js RESOLVES on a
      // database error, so an unreadable notification_devices came back as
      // `data: null` — an EMPTY token list — and the very next branch wrote
      // `status: 'suppressed', error_message: 'no push tokens'` into
      // notification_delivery_attempts. That is the SAME ledger row a user who
      // has never installed the app produces. notification_delivery_attempts is
      // the table an operator reads to answer "why did this alert not arrive?",
      // and it answered "that person has no device registered" for an outage —
      // a terminal, action-closing answer for a condition that was transient and
      // retryable. Nothing else records the difference.
      //
      // route() above was already fixed to log 'failed' with
      // 'preferences_unreadable' rather than 'suppressed' when consent could not
      // be read, on the reasoning that conflating an outage with an opt-out is
      // how this class of failure stays invisible. The token registry is the
      // other half of the same claim and must agree: 'suppressed' is reserved
      // for a decision about the user, 'failed' is what an outage gets.
      //
      // The two reads are not symmetric. A notification_devices failure is
      // decisive: the token set is unknown, so pushing to whatever the legacy
      // column happened to return would under-deliver AND record a 'sent' that
      // overstates it. A profiles failure only matters when it leaves us with
      // nothing to send to — when device tokens came back, the legacy column is
      // a duplicate of one of them for almost every user.
      if (devicesErr || (profileErr && tokens.length === 0)) {
        const readErr = devicesErr ?? profileErr;
        logger.error(
          { err: readErr, notificationId: notification.id, userId, source: devicesErr ? 'notification_devices' : 'profiles' },
          'NotificationRouter: push token registry unreadable — recording a FAILED attempt, not "no push tokens"',
        );
        // A safety push is not lost to one failed read: it goes to the retry queue, whose worker
        // reads the registry again. Anything else ends here, as before.
        deferred ??= safetyPush ? "push_tokens_unreadable" : null;
        if (!deferred) {
          await this.logAttempt(
            notification.id, userId, 'push', 'failed', 'push_tokens_unreadable',
          );
          return;
        }
      }
      if (profileErr) {
        logger.warn(
          { err: profileErr, notificationId: notification.id, userId },
          'NotificationRouter: legacy profiles.expo_push_token unreadable — sending to the device tokens that were readable',
        );
      }

      if (!deferred && safetyPush && endedSessions.size > 0 && !tokens.some(isExpoPushAddress)) deferred = ADDRESS_SESSION_ENDED; /* review N47 */ if (!deferred && !tokens.some(isExpoPushAddress)) { // none at all, or none the provider client would send to: that reached nobody, and is not "sent"
        // The alarm comes before the record here and below: a recorded loss ends every other claim of the notice, so it must prove that the alarm was raised.
        if (safetyPush) routerAlarm({ notificationId: notification.id, userId }, 'NotificationRouter: ALARM — a safety push has no address to go to; only the in-app notice exists');
        await this.logAttempt(notification.id, userId, 'push', 'suppressed', 'no push tokens', safetyPush ? LOST_ALERT_RECORD : {});
        return;
      }

      // Use the stripped payload (private location redacted from body/data)
      const { strippedPayload } = decision;

      // Incoming-call notifications must use "high" priority so FCM wakes a
      // backgrounded Android device and APNs delivers immediately on iOS.
      // Other "important"-priority events keep the Expo default so we don't
      // over-use high-priority quota (FCM limits aggressive callers).
      const returnDelivery = returnWarningPushDelivery(notification.eventType, { timeSensitiveRolloutEnabled: iosTimeSensitiveRolloutEnabled() }); const pushPriority: "high" | undefined = // OD-1012-LAY-4: an actionable return warning is high priority on the layover_return channel; iOS time-sensitive only for devices that REPORTED the capability (LAY-4a; unknown → ordinary)
        notification.eventType === "call.incoming" ? "high" : returnDelivery.priority; const timeSensitiveTokens = returnDelivery.timeSensitiveEligible ? await timeSensitiveCapableTokens(this.db, userId, notification.id) : [];

      // Incoming-call notifications must target the app's call channel
      // (travel-buddy-standalone/src/lib/callNotificationChannel.ts, MAX
      // importance) so FCM surfaces them as a heads-up overlay on Android 8+.
      const pushChannelId: string | undefined =
        notification.eventType === "call.incoming" ? "incoming_calls_v2" : undefined; // NOT "incoming_calls": earlier builds created that id at DEFAULT importance and Android never raises it

      const pushPayload = {
        title:    strippedPayload.title,
        body:     strippedPayload.body,
        data:     strippedPayload.data ?? {},
        ...(pushPriority   !== undefined ? { priority:  pushPriority  } : {}),
        ...((pushChannelId ?? returnDelivery.channelId) !== undefined ? { channelId: pushChannelId ?? returnDelivery.channelId } : {}), ...(timeSensitiveTokens.length > 0 ? { timeSensitiveTokens } : {}), ...(returnTo.to === "timed" && returnTo.replaceId ? { replaceId: returnTo.replaceId } : {}),
      };

      // Owner decision E holds for the first dispatch and for its recovery pass too: a notice
      // past its lifetime is not pushed (a recovered dispatch can be hours old). A safety alert
      // that ends this way leaves the failure record and the alarm, as an expired retry does.
      if (noticePushExpired(notification, routerNow())) {
        if (safetyPush) routerAlarm({ notificationId: notification.id, userId }, 'NotificationRouter: ALARM — a safety push was past its lifetime before it could be sent, and was not sent');
        await this.logAttempt(notification.id, userId, 'push', 'failed', TOO_OLD, { tokenCount: tokens.length, ...(safetyPush ? LOST_ALERT_RECORD : {}) });
        return;
      }

      // A safety push leaves a trace before the provider is asked: a server that dies from here
      // on leaves a claimed queue row, and the retry worker takes it like a dead worker's claim.
      const firstDispatch = new PushRetryQueue(this.db);
      const claimFields = {
        notificationId: notification.id, userId, tokens: tokens as string[], payload: pushPayload, audienceChecked,
        eventType: notification.eventType, category: notification.category, priority: notification.priority, eventAt: noticeEventAt(notification),
      };
      let started: StartedDispatch | null = null;
      if (safetyPush && !deferred && claim.started) {
        // The early claim becomes the started claim. Lost: stale recovery gave it to a worker, which carries this dispatch out; this one sends nothing.
        const held = await firstDispatch.upgradeEarlyClaim(claim.started, claimFields);
        // "Lost" does not prove that a worker has it: the row may be gone (review of 010a4601c). Then, with no other claim
        // and no outcome, this dispatch sends under a new started claim. Unreadable: as for no acknowledgement below.
        let taken = false;
        if (held === "lost") {
          let heldElsewhere: boolean;
          try { heldElsewhere = await firstDispatch.lostClaimIsHeld(claim.started, notification.id, userId); }
          catch { claim.settled = true; await this.claimAgain(firstDispatch, notification); throw new UnconfirmedPushRetry("A lost safety push claim could not be read"); }
          if (heldElsewhere) { claim.settled = true; logger.warn({ notificationId: notification.id }, 'NotificationRouter: the early claim of a safety push was taken over before the provider was asked; the worker that has it sends'); return; }
          // N18, and N17 rest: the claim also goes when the recipient's account is erased, and the notice with it; and the
          // claim this one gave way to may have been ended for a dismissal or a check-in. Then nothing is sent.
          let stopped: string | null;
          try { stopped = await firstDispatch.alertStopped(notification.id, audienceChecked); } // N38: the account state only where the first dispatch asked it
          catch { claim.settled = true; await this.claimAgain(firstDispatch, notification); throw new UnconfirmedPushRetry("The notice of a lost safety push claim could not be read"); }
          if (stopped) {
            claim.settled = true;
            logger.warn({ notificationId: notification.id, stopped }, 'NotificationRouter: the early claim of a safety push is gone and its alert no longer stands; nothing is sent');
            await this.logAttempt(notification.id, userId, 'push', 'suppressed', stopped, { tokenCount: tokens.length }); // N29: the decision leaves a record
            return;
          }
          logger.warn({ notificationId: notification.id }, 'NotificationRouter: the early claim of a safety push is gone and nobody else has the push; this dispatch sends under a new claim');
          taken = true;
        }
        // No acknowledgement might mean stale recovery owns the row now.
        // Leave its claim intact for the worker. A send here could duplicate it.
        if (held === "unknown") {
          claim.settled = true;
          throw new UnconfirmedPushRetry("Safety push claim renewal was not confirmed");
        }
        started = taken ? await firstDispatch.startFirstDispatch(claimFields) : claim.started;
        if (taken) claim.settled = true; // the early row is gone; there is nothing of it to end
      } else if (safetyPush && !deferred) started = await firstDispatch.startFirstDispatch(claimFields);
      // A deferred push stores its retry as its own row, as before; route() then removes the early claim. A worker that finds both drops the claim.
      if (started) claim.settled = true; // from here the existing code ends it, or turns it into the retry
      if (!deferred) { const allowed = await takeAllowance(this.db, { recipient: userId, kind: notification.eventType, category: notification.category, key: noticeDeliveryKey(notification.id) }); if (!allowed.go && allowed.reason === ALLOWANCE_UNAVAILABLE) { deferred = ALLOWANCE_UNAVAILABLE; held = allowed.hold ?? null; } else if (!allowed.go) { await this.recordDecision(notification, userId, claim, 'suppressed', allowed.reason); if (started) await firstDispatch.endFirstDispatch(started); return; } else { held = allowed.hold; asked = true; } } // 4508: asked last, so a push that any check above ends costs nothing; the in-app notice stays. Unreadable: queued like the other unread checks, and the worker asks again. A deferred safety push (a read above failed) asks the provider nothing now and is queued.
      const pushResult: Awaited<ReturnType<typeof sendPushNotification>> = deferred
        ? { sent: 0, errors: [], retryable: true }
        : await sendPushNotification(tokens, { ...pushPayload, ttl: noticePushTtlSeconds(notification, routerNow()) }); // repair 2: the provider keeps it only for what is left of its useful time; the stored retry payload carries no ttl, the worker counts it again

      // ── Retry queue for transient failures ─────────────────────────────────
      if (pushResult.retryable) {
        // An incoming call is a single attempt (owner decisions C and E): it is never queued.
        if (notification.eventType === SINGLE_ATTEMPT_KIND) {
          await this.logAttempt(notification.id, userId, 'push', 'failed', SINGLE_ATTEMPT, { tokenCount: tokens.length });
          return;
        }
        // Owner decision D: a wait the provider may not ask for ends the push here. No row is
        // stored for it, so a worker of an older server finds nothing to send early.
        if (!deferred && providerWaitTooLong(pushResult.retryAfterMs, pushPayload, routerNow(), { eventAt: noticeEventAt(notification), notificationId: notification.id, eventType: notification.eventType })) {
          if (safetyPush) routerAlarm({ notificationId: notification.id, userId }, 'NotificationRouter: ALARM — a safety push expired at its first dispatch (the provider asked to wait longer than allowed) and is not retried');
          await this.logAttempt(notification.id, userId, 'push', 'failed', WAIT_TOO_LONG, {
            tokenCount: tokens.length, ...(pushResult.outcomeUnknown || pushResult.acceptancePossible ? { pushOutcome: 'unknown' } : {}), ...(safetyPush ? LOST_ALERT_RECORD : {}),
          });
          if (started) await firstDispatch.endFirstDispatch(started); await settleAllowance(this.db, held, allowanceOutcome(tokens as string[], pushResult));
          return;
        }
        // Create a 'pending' delivery attempt — the retry queue will update it
        // to 'sent' or 'failed' once the delivery is resolved.
        // A deferred push keeps the status its failed read had before it was queued (pinned by
        // the kill-switch and registry tests); the retry worker writes the final one.
        const attemptId = await this.logAttemptReturnId(
          notification.id, userId, 'push', deferred === SWITCH_UNREADABLE || deferred === CATEGORY_FLAG_UNREADABLE || deferred === ALLOWANCE_UNAVAILABLE ? 'suppressed' : deferred ? 'failed' : 'pending',
          deferred === SWITCH_UNREADABLE || deferred === CATEGORY_FLAG_UNREADABLE || deferred === ALLOWANCE_UNAVAILABLE || deferred === PREFERENCES_UNREADABLE || deferred === ADDRESS_SESSION_ENDED /* review N62: an interim record, not an outcome */ ? `${deferred}; queued for retry` : deferred ?? 'transient failure — retry requested', // the registry reason is pinned exactly
          { tokenCount: tokens.length },
        );

        const retryQueue = new PushRetryQueue(this.db);
        const queued = await retryQueue.enqueue({
          notificationId:     notification.id,
          userId,
          tokens:             pushResult.retryTokens ?? (tokens as string[]),
          payload:            pushPayload,
          audienceChecked, outcomeUnknown: pushResult.outcomeUnknown, acceptancePossible: pushResult.acceptancePossible,
          deliveryAttemptId:  attemptId, started, retryAfterMs: pushResult.retryAfterMs, eventAt: noticeEventAt(notification), eventType: notification.eventType, category: notification.category, priority: notification.priority,
          lastError:          deferred ?? 'transient failure on initial attempt', allowance: held, // the retry sends under the unit this dispatch holds, and settles it
          // What the provider took on this dispatch, so a safety retry that reads the current
          // addresses does not send to them a second time.
          accepted:           acceptedAddresses(tokens as string[], pushResult),
        });
        if (!queued) {
          if (safetyPush) {
            routerAlarm({ notificationId: notification.id, userId },
              started
                ? 'NotificationRouter: ALARM — the retry of a safety push was not confirmed; its started claim remains and the retry worker sends it again after the stale-claim time'
                : 'NotificationRouter: ALARM — a safety push may not be queued for retry (the queue write was not confirmed); if it is not, its attempt stays pending and nothing sends it');
          }
          if (deferred === ALLOWANCE_UNAVAILABLE) await giveBackUnanswered(this.db, held); throw new UnconfirmedPushRetry('Push retry enqueue unconfirmed');
        }
        // A send split into several requests can name dead addresses in the requests that were
        // answered. They are cleared now, not left for a retry that no longer carries them.
        const deadBeforeRetry = pushResult.errors
          .filter((e) => addressIsGone(e.error)).map((e) => e.token); // InvalidCredentials is not the address's fault (decision J): kept
        if (deadBeforeRetry.length > 0) {
          await this.cleanupStaleTokens(userId, deadBeforeRetry, (profile as any)?.expo_push_token ?? null);
        }

        logger.info(
          { notificationId: notification.id, userId },
          'NotificationRouter: push queued for retry after transient failure',
        );
        return;
      }
      // ── End retry queue ────────────────────────────────────────────────────

      // ── Token error triage ─────────────────────────────────────────────────
      // DeviceNotRegistered  — device is permanently gone; delete the token.
      // InvalidCredentials   — push credentials are wrong for this token (always
      //                        undeliverable); treat the same as DeviceNotRegistered
      //                        and delete so the token doesn't accumulate.
      // MessageRateExceeded  — the token is still valid but the send rate is too
      //                        high right now.  Do NOT delete; log a warning so
      //                        operators can see the pressure.  The retry queue
      //                        handles re-dispatch for transient failures; a
      //                        separate rate-limit back-off strategy can be added
      //                        on top without touching the token registry.
      const staleTokens = pushResult.errors
        .filter((e) => addressIsGone(e.error)) // InvalidCredentials: wrong project credentials, paged (decision J); the address is kept
        .map((e) => e.token);

      const rateLimitedTokens = pushResult.errors
        .filter((e) => e.error === "MessageRateExceeded")
        .map((e) => e.token);

      if (rateLimitedTokens.length > 0) {
        logger.warn(
          { userId, rateLimitedCount: rateLimitedTokens.length },
          "NotificationRouter: MessageRateExceeded — tokens are valid but rate-limited; not removed",
        );
      }

      if (staleTokens.length > 0) {
        await this.cleanupStaleTokens(
          userId,
          staleTokens,
          (profile as any)?.expo_push_token ?? null,
        );
      }

      // A request Expo refused outright, or one in which every address was
      // rejected, reached nobody. Recording it as sent would tell an operator
      // (and the dispatch reconciliation) that a delivery happened.
      if (pushResult.sent === 0 && (pushResult.refusedStatus !== undefined || pushResult.errors.length > 0)) {
        // No retry follows a 4xx or an all-refused send. For a safety push that is a lost alert.
        if (safetyPush) {
          routerAlarm(
            { notificationId: notification.id, userId, refusedStatus: pushResult.refusedStatus },
            'NotificationRouter: ALARM — a safety push reached nobody on its first dispatch and is not retried',
          );
        }
        await this.logAttempt(notification.id, userId, 'push', 'failed',
          pushResult.refusedStatus !== undefined
            ? `push provider refused the request (HTTP ${pushResult.refusedStatus})`
            : 'no address accepted the push', { tokenCount: tokens.length, ...(safetyPush ? LOST_ALERT_RECORD : {}) });
      } else {
        await this.logAttempt(notification.id, userId, 'push', pushResult.unconfirmed ? 'accepted_unconfirmed' : 'sent', undefined, {
          tokenCount: tokens.length, ...pushEvidence(pushResult), ...(pushResult.ticketsMissing ? { ticketsMissing: pushResult.ticketsMissing } : {}),
        });
        // Owner decision F: success without a ticket is recorded apart from `sent`, not sent again, and counted here.
        if (pushResult.unconfirmed) logger.warn({ notificationId: notification.id, userId, ticketsMissing: pushResult.ticketsMissing }, 'NotificationRouter: MONITOR — the provider answered with success and no ticket; recorded as accepted_unconfirmed');
      }
      // The outcome is recorded: the started claim has done its work.
      if (started) await firstDispatch.endFirstDispatch(started); await settleAllowance(this.db, held, allowanceOutcome(tokens as string[], pushResult));
    } catch (err) {
      if (err instanceof UnconfirmedPushRetry) {
        logger.error({ notificationId: notification.id }, 'NotificationRouter: reconcile unconfirmed push retry');
        throw err;
      }
      logger.warn({ err, notificationId: notification.id }, 'NotificationRouter: push failed'); await settleAllowance(this.db, held, asked ? "uncertain" : "not_delivered"); // no effect on a unit already settled
      if (safetyPush) {
        routerAlarm({ notificationId: notification.id, userId }, 'NotificationRouter: ALARM — a safety push failed on its first dispatch with an error and is not retried');
      }
      await this.logAttempt(notification.id, userId, 'push', 'failed', String(err));
    }
  }

  /**
   * Delete stale push tokens from the DB after Expo reports DeviceNotRegistered.
   * Clears matching rows from notification_devices and, if the legacy
   * profiles.expo_push_token column holds one of the stale tokens, nulls it out.
   *
   * Each DB operation is wrapped in its own try/catch so a failure in one step
   * is independently logged with a structured event (operation, staleCount,
   * consecutiveFailures). After CLEANUP_ERROR_THRESHOLD consecutive failures the
   * log level escalates from warn to error so monitoring can alert on zombie-token
   * accumulation.
   */
  private async cleanupStaleTokens(
    userId: string,
    staleTokens: string[],
    legacyToken: string | null,
  ): Promise<void> {
    const staleCount = staleTokens.length;
    let anyFailure = false;

    // ── Step 1: remove from notification_devices ──────────────────────────────
    try {
      const { error } = await this.db
        .from('notification_devices')
        .delete()
        .eq('user_id', userId)
        .in('push_token', staleTokens);

      if (error) throw error;
    } catch (err) {
      anyFailure = true;
      _consecutiveCleanupFailures += 1;
      const logFields = {
        err,
        userId,
        staleCount,
        operation: 'delete_notification_devices',
        consecutiveFailures: _consecutiveCleanupFailures,
      };
      if (_consecutiveCleanupFailures >= CLEANUP_ERROR_THRESHOLD) {
        logger.error(logFields, 'NotificationRouter: stale-token cleanup failed — zombie tokens may accumulate');
      } else {
        logger.warn(logFields, 'NotificationRouter: failed to delete stale tokens from notification_devices');
      }
    }

    // ── Step 2: null out legacy expo_push_token on profiles ───────────────────
    if (legacyToken && staleTokens.includes(legacyToken)) {
      try {
        const { error } = await this.db
          .from('profiles')
          .update({ expo_push_token: null })
          .eq('id', userId);

        if (error) throw error;
      } catch (err) {
        anyFailure = true;
        _consecutiveCleanupFailures += 1;
        const logFields = {
          err,
          userId,
          staleCount,
          operation: 'null_legacy_expo_push_token',
          consecutiveFailures: _consecutiveCleanupFailures,
        };
        if (_consecutiveCleanupFailures >= CLEANUP_ERROR_THRESHOLD) {
          logger.error(logFields, 'NotificationRouter: stale-token cleanup failed — zombie tokens may accumulate');
        } else {
          logger.warn(logFields, 'NotificationRouter: failed to null legacy expo_push_token on profile');
        }
      }
    }

    // ── Step 3: null out expo_push_token on rent_buddy_profiles ──────────────
    try {
      const { error } = await this.db
        .from('rent_buddy_profiles')
        .update({ expo_push_token: null })
        .in('expo_push_token', staleTokens);

      if (error) throw error;
    } catch (err) {
      anyFailure = true;
      _consecutiveCleanupFailures += 1;
      const logFields = {
        err,
        userId,
        staleCount,
        operation: 'null_rent_buddy_expo_push_token',
        consecutiveFailures: _consecutiveCleanupFailures,
      };
      if (_consecutiveCleanupFailures >= CLEANUP_ERROR_THRESHOLD) {
        logger.error(logFields, 'NotificationRouter: stale-token cleanup failed — zombie tokens may accumulate');
      } else {
        logger.warn(logFields, 'NotificationRouter: failed to null expo_push_token on rent_buddy_profiles');
      }
    }

    if (!anyFailure) {
      _consecutiveCleanupFailures = 0;
      logger.info(
        { userId, staleCount },
        'NotificationRouter: removed stale push tokens',
      );
    }
  }

  private async sendTelegraphSystemMsg(notification: NotificationRow, userId: string): Promise<void> {
    try {
      // Find the telegraph thread for this user (if sourceId is a threadId)
      const threadId = notification.sourceId;
      if (!threadId) {
        await this.logAttempt(notification.id, userId, 'telegraph', 'suppressed', 'no thread id');
        return;
      }

      // Insert a system message into the thread.
      //
      // The `{ error }` here used to be discarded. supabase-js RESOLVES on a
      // database error, so the surrounding catch could not fire for it, and the
      // very next line wrote a delivery attempt of 'sent' for a message that
      // was never inserted. The delivery ledger — the thing an operator reads
      // to answer "did it go out?" — asserted a send that did not happen.
      const { error } = await this.db.from('messages').insert({
        thread_id:  threadId,
        sender_id:  userId, // system message attributed to recipient
        body:       notification.body,
        msg_type:   'system',
        subtype:    notification.eventType,
      });
      if (error) {
        logger.warn({ err: error, notificationId: notification.id, threadId }, 'NotificationRouter: telegraph system message insert failed');
        await this.logAttempt(notification.id, userId, 'telegraph', 'failed', error.message);
        return;
      }

      await this.logAttempt(notification.id, userId, 'telegraph', 'sent');
    } catch (err) {
      logger.warn({ err, notificationId: notification.id }, 'NotificationRouter: telegraph msg failed');
      await this.logAttempt(notification.id, userId, 'telegraph', 'failed', String(err));
    }
  }

  /** Review of 2026-12-22, A3: a dispatch that was refused (a block, a restricted account, Ghost Mode) leaves a record of
   *  that decision, so a claim another process left behind does not send what was just refused. */
  /** True only when the record is known to be stored (review of 945d9a31f, N16 rest): callers remove a handoff or a
   *  claim only then. A refusal recorded by an earlier pass counts and is not written twice (N24); if that cannot be
   *  read, it is written again. */
  async recordPushRefused(notification: NotificationRow, reason: string): Promise<boolean> {
    try {
      const had = await this.db.from('notification_delivery_attempts').select('id').eq('notification_id', notification.id).eq('channel', 'push').eq('status', 'suppressed').eq('error_message', reason).limit(1);
      if (!had.error && Array.isArray(had.data) && had.data.length > 0) return true;
    } catch { /* written again */ }
    return this.decisionStored(notification.id, notification.userId, 'suppressed', reason);
  }

  /**
   * Writes the record of a decision not to push, and answers whether it is KNOWN to be stored. An insert with no
   * answer may be stored all the same (N32, N39): it is read back. Read and not there: written once more (N40), and
   * read back again. A read that fails answers "not known", and nothing is written twice on a guess.
   */
  private async decisionStored(notificationId: string, userId: string, status: 'failed' | 'suppressed', reason: string | undefined): Promise<boolean> {
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (await this.logAttemptReturnId(notificationId, userId, 'push', status, reason) !== null) return true;
      try {
        const base = this.db.from('notification_delivery_attempts').select('id').eq('notification_id', notificationId).eq('channel', 'push').eq('status', status);
        const there = await (reason === undefined ? base.is('error_message', null) : base.eq('error_message', reason)).limit(1);
        if (there.error || !Array.isArray(there.data)) return false;
        if (there.data.length > 0) return true;
      } catch { return false; }
    }
    return false;
  }

  /**
   * A decision NOT to push (review of ec99d466e, N33). Under a claim that is still this dispatch's, the decision must
   * leave its record: route() removes the claim afterwards, and with no record nothing would be left of the push.
   * Not stored: the claim is kept for a worker, which decides again, and the dispatch says so.
   */
  private async recordDecision(notification: NotificationRow, userId: string, claim: PushClaim | undefined, status: 'failed' | 'suppressed', reason?: string): Promise<void> {
    // With no claim of its own nothing depends on the record: written once, as before, and never twice.
    if (!claim?.started || claim.settled) { await this.logAttempt(notification.id, userId, 'push', status, reason); return; }
    const stored = await this.decisionStored(notification.id, userId, status, reason);
    if (!stored) { claim.settled = true; throw new UnconfirmedPushRetry("A decision not to push could not be recorded"); }
  }

  /**
   * N28: this dispatch's claim row is gone and what became of the push could not be read. A fresh early claim is
   * stored, so that a worker looks at the notice again; without one only a log line would remain. Best effort.
   */
  private async claimAgain(queue: PushRetryQueue, notification: NotificationRow): Promise<void> {
    // startEarlyClaim answers null when the claim could not be stored; it does not throw.
    const again = await queue.startEarlyClaim({
      notificationId: notification.id, userId: notification.userId, title: notification.title, body: notification.body, eventType: notification.eventType,
      category: notification.category, priority: notification.priority, actionUrl: notification.actionUrl, eventAt: noticeEventAt(notification), noticeStored: true,
    }).catch(() => null);
    if (!again) logger.error({ notificationId: notification.id }, 'NotificationRouter: a lost safety push claim could not be replaced; nothing holds this push');
  }

  private async logAttempt(
    notificationId: string,
    userId: string,
    channel: string,
    status: 'pending' | 'sent' | 'delivered' | 'failed' | 'suppressed' | 'accepted_unconfirmed',
    errorMessage?: string,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await this.logAttemptReturnId(notificationId, userId, channel, status, errorMessage, metadata);
  }

  /**
   * Insert a delivery attempt row and return its generated UUID.
   * Returns null if the insert fails so callers can degrade gracefully.
   */
  private async logAttemptReturnId(
    notificationId: string,
    userId: string,
    channel: string,
    status: 'pending' | 'sent' | 'delivered' | 'failed' | 'suppressed' | 'accepted_unconfirmed',
    errorMessage?: string,
    metadata: Record<string, unknown> = {},
  ): Promise<string | null> {
    try {
      const { data, error } = await this.db
        .from('notification_delivery_attempts')
        .insert({
          notification_id: notificationId,
          user_id:         userId,
          channel,
          status,
          error_message:   errorMessage ?? null,
          metadata,
        })
        .select('id')
        .single();

      if (error) {
        logger.warn({ err: error }, 'NotificationRouter: failed to log delivery attempt');
        return null;
      }

      return (data as any)?.id ?? null;
    } catch (err) {
      logger.warn({ err }, 'NotificationRouter: failed to log delivery attempt');
      return null;
    }
  }
}

/**
 * The push switch in three states. `isFlagEnabled` answers false both for "off" and for "could
 * not be read"; the shared three-state reader tells the two apart.
 */
async function pushSwitchState(db: SupabaseClient): Promise<"on" | "off" | "unreadable"> {
  const state = await readFlagState(db, "push_notifications_enabled");
  return state === "unknown" ? "unreadable" : state;
}

const SWITCH_UNREADABLE = "push switch unreadable";
const PREFERENCES_UNREADABLE = "preferences_unreadable";
/** A safety notice whose category kill switch (COMPASS_<CATEGORY>_SAFETY_BLOCK) could not be read at its first dispatch: queued, not dropped. */
export const CATEGORY_FLAG_UNREADABLE = "category safety switch unreadable";
/**
 * Review N47. A safety push whose only addresses belong to phones whose sign-in has ended (D38-1) is not recorded as
 * lost at once: a phone that signs in again registers within seconds. It is queued with this reason, and the retry
 * worker waits for an address while the alert is still useful, then ends it as "no current destination", as it does
 * for a safety retry that finds no address.
 */
const ADDRESS_SESSION_ENDED = "push_address_session_ended";
/** Stands in for the two address reads of a push that is already deferred: the retry worker reads the addresses itself. */
const NOT_READ: { data: any; error: any } = { data: null, error: null };

let _testRouterNow: (() => number) | null = null;
/** @internal Only call from tests whose notices carry a fixed date. Pass null to restore the clock. */
export function _setTestRouterNow(fn: (() => number) | null): (() => number) | null { const before = _testRouterNow; _testRouterNow = fn; return before; }
function routerNow(): number { return (_testRouterNow ?? Date.now)(); }

let _testRouterAlarm: ((fields: Record<string, unknown>, message: string) => void) | null = null;
/** @internal Only call from tests. Pass null to restore the log line. */
export function _setTestRouterAlarm(fn: typeof _testRouterAlarm): void { _testRouterAlarm = fn; }
function routerAlarm(fields: Record<string, unknown>, message: string): void {
  (_testRouterAlarm ?? logger.error.bind(logger))(fields, message);
}

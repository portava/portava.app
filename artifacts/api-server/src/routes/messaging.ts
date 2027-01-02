import { createHash } from 'node:crypto';
import { legacyCardSendRefusal, prepareLegacyCardWrite } from '../services/telegraph/legacyCardWrite.js';
import { sequenceStateEnabled, applySequenceWindow, withinSequenceWindow } from '../services/telegraph/sequenceState.js';
import { parseSequenceCursor } from '../services/telegraphMessageKernel.js';
/**
 * Messaging routes
 *
 * GET  /api/me/message-settings
 * PATCH /api/me/message-settings
 * GET  /api/me/language-settings
 * PATCH /api/me/language-settings
 * GET  /api/users/:userId/message-permission
 * POST /api/users/:userId/message-request
 * GET  /api/me/message-requests
 * POST /api/message-requests/:requestId/accept
 * POST /api/message-requests/:requestId/decline
 * POST /api/message-requests/:requestId/cancel
 * POST /api/users/:userId/open-thread
 * GET  /api/me/threads
 * GET  /api/threads/:threadId/messages
 * POST /api/threads/:threadId/messages
 * POST /api/messages/:messageId/translate/retry
 *
 * Privacy guarantee: no private posts, trips, live location, exact GPS,
 * circle memberships, or trip memberships are exposed through any of these
 * endpoints. Thread access is gated ONLY by message_thread_members rows.
 */

import { Router } from 'express'; import { decoratePlatformReads, negotiateStoredMessageRows } from '../services/telegraph/platformReadDecorations.js'; import { notifyNewMessage, messageCausalEventId } from '../services/telegraph/messageNotifications.js'; // census-telegraph T256 (wave 5): the MESSAGE notification
import { isBlockedBetween } from '../lib/blockGuard.js'; import { alertOffAppCase, offAppWarningId } from '../services/notifications/offAppCaseNotifier.js';
// Telegraph §22 — the six travel-scam families and link reputation, computed
// for the recipient at read time. Pure; no I/O, no clock.
import { messageSafetySignals } from '../domain/telegraph/policies/travelScamSignals.js';
// Telegraph §13.2 safety.reported — reporter-only, audience decided once.
import { emitSafetyReported } from '../lib/telegraphEvents.js';
// Telegraph §22 — the send step's adaptive rate limit (T279's missing half).
import { checkSendRateLimit } from '../domain/telegraph/policies/sendRateLimit.js'; import { parseIdempotencyKey, idempotentSendEnabled, findIdempotentReplay, isIdempotencyConflict, replayDecision, replayResponseBody, openSequenceRead, dropBlockedSenders, resumeSummary, RESUME_PAGE_MAX, type ReplayRow } from '../services/telegraphReliability.js'; import { publishMessageCreated, publishMessageMutation } from '../lib/telegraphOutboxDrainScheduler.js'; // census-telegraph T231/T233/T376 (migration 3654), T154 (3655)
// Telegraph §19 — "12 unread · 1 needs action". The second half.
import { resolveNeedsAction } from '../domain/telegraph/policies/needsAction.js'; import { circleMeetupsClosedTo, readMeetupTripPeople } from '../lib/meetupTripAccess.js';
// Telegraph §22 — restricted moderation storage for reported content.
import { captureMessageEvidence, captureThreadEvidence } from '../services/telegraphReportEvidence.js';  import { refuseUnlessReporterSees } from '../lib/reportTargetAccess.js';  // a conversation report needs a reporter who can see it
// Telegraph §22 — why a stranger is reaching out, and whether we can prove it.
import {
  parseOriginClaim, resolveRequestOrigin, requestOriginEnabled,
  originInsertColumns, originSelect, originForWire,
} from '../domain/telegraph/policies/requestOrigin.js';
// Telegraph §22 — "stranger media ... until accepted": the server decides who
// is a stranger; the client renders the shield.
import { resolveSenderConnectedness } from '../domain/telegraph/policies/senderConnectedness.js'; import { identityWithheldAcrossBlocks } from '../services/telegraph/identityAcrossBlocks.js'; // census-telegraph §45d.3: no identity across a block on the inbox or the thread
// Telegraph §24 — `ConversationProjection` is "a renderable ordered thread WITH
// CURRENT PERMISSIONS". The permissions half is §14.1's ConversationCapabilities
// and it already exists, resolved and tested, behind its own route. It is
// imported rather than re-derived so the projection cannot disagree with the
// gate: two implementations of "may this person call" is the defect §30A.1
// names, not a redundancy.
import { resolveConversationCapabilities } from '../domain/telegraph/policies/conversationCapabilityPolicy.js'; import { redactForWire } from '../domain/telegraph/contracts/telegraphReasonCodes.js'; // §11.1: the block is not told (wire redaction, used by the page's permissions block) — on this line so no cited line moves
import { z } from 'zod';
import { requireUser, requireTripMember, sendError } from '../lib/http';
import { canMessage } from '../lib/messagingPermissions';
import { nameVisibilitySet, sanitizeIdentity, resolveHandle, presentedName, actorHandleFrom } from '../lib/publicIdentity';
import { getServiceClient } from '../lib/supabase';
import { resolveInteractionPermissions } from '../services/interactionPermissions.js';
import { isKillSwitchEngaged } from '../lib/featureFlags.js';
import { appStorageUrlInfo } from '../lib/mediaUrl.js'; import { readAllByIdKeyset } from '../lib/keysetRead.js'; import { whoLetsOthersSee } from '../services/location/locationSharingAllowed.js'; import { insideOwnProtectedPlaces } from '../lib/mapPersonalProtection.js';
import { findEarlierMedia, storedMediaAnswer } from '../services/telegraph/messageIdentity.js'; import { classifyMemoryMediaUrl } from '../services/memory/memoryMediaOrigin.js'; import { namesAnotherPersonsFile, storedFileAddress } from '../lib/mediaPathOwnership.js'; import { ONLY_AS_VOICE_MESSAGE, recordingOf, refuseRecordingByEdit } from '../services/telegraph/voiceRecordings.js';
import { messagingStopUnknownRefusal, refuseSendOverRate, refuseRestrictedSend, refuseRetainedTripThreadSend, resolveClientDiscriminator, refuseByGroupControls, threadAcceptsWrites, THREAD_ARCHIVED_MESSAGE } from '../lib/telegraphThreadWrite.js';
import { isUuid } from '../lib/followDecisions'; import { REPORT_REASON_CODES, reportSeverityFor, type ReportReasonCode } from '../lib/reportReasons'; import { refuseEditByWriteRules, refuseEditOnEncryptedThread } from '../services/telegraph/editE2eeGate';
import {
  translateMessageForThread,
  markTranslationsPending,
  buildDisplayFields, readRecipientTranslations,
  retranslateForUser,
  senderLanguageFrom,
  type TranslationStatusValue,
} from '../services/messageTranslation';
import { shouldRetranslateOnLanguageChange } from '../lib/retranslateGate';
import {
  EDIT_HISTORY_UNAVAILABLE,
  isEditHistorySchemaAbsent,
  nextEditVersion,
  orderEditsNewestFirst,
} from '../services/telegraph/messageEdits.js';
import {
  syncTripChatMembers,
  syncCircleChatMembers,
} from '../services/groupChatSync';
import {
  applyHistoryWindow,
  historyBoundEnabled,
  membershipSelect,
  visibleFromOf,
  withinWindow,
} from '../services/groupChatHistoryBound';
import { publishToThread, publishToUsers } from '../lib/telegraphEvents';
import { invalidate as invalidateCompassCache } from '../compass/CompassCacheEngine.js';
import { recordTrustEvent } from '../services/trust/TrustEventService.js';
import { getRestrictionState, DegradedPermissionCheckError } from '../services/trust/TrustRestrictionService.js';
import { processTagging } from '../services/tagging/TaggingService.js';
import { enrichSpans } from '../lib/enrichSpans'; import { BOOKING_CHAT_WORDS } from '../lib/rentaBuddyScanner.js';
import { circleTitleFor } from '../lib/displayName'; import { readRecentMessages, readRosterPaged, selectByIdsChunked, asSupabaseResult, asPageResult, sortByActivityDesc, nameVisibilitySetChunked, catchUpInbox, readNewestVisibleMessage, mapLimit, INBOX_CATCHUP_CONCURRENCY } from '../services/telegraph/inboxReads.js'; // past db-max-rows (TELEGRAPH lane 2026-10-03)
import { NotificationService } from '../services/notifications/NotificationService.js'; import { readThreadNotificationStates, NO_THREAD_CHOICE, writeThreadNotificationChoice } from '../services/telegraph/threadNotificationState.js'; import { decideThreadNotification } from '../domain/telegraph/policies/threadNotificationPolicy.js'; // §30A.6, census T398 — on this line so no cited line moves
import { NotificationRouter } from '../services/notifications/NotificationRouter.js';
import { readBlockExclusions, isExcluded } from '../lib/exclusionSet.js'; import { askOwners } from '../lib/contentOwnerAccounts.js'; import { canViewHighlight, type HighlightRecord } from '../lib/highlightPermissions.js'; import { filterProjectable, readProjectionInputs } from '../services/highlights/highlightPublicProjection.js'; import { readResurfacingSuppressionsForOwners } from '../services/highlights/highlightResurfacing.js'; import { withholdLocationAcrossBlocks, isLocationWithheld } from '../services/telegraph/locationAcrossBlocks.js'; import { applySharedCardTruth, withheldCardBody, isSharedCardRow } from '../services/telegraph/sharedCardTruth.js'; // census-telegraph T448/T359/T445 (lane w-tg-cardtruth): a shared card is served as its source is NOW, for this viewer — PR-TREL-5 (§76): a location never crosses a block on the read path

const router = Router();

const PROFILE_PUBLIC = 'id, handle, name, display_name, username, full_name, avatar_url';

const MESSAGE_PRIVACY_VALUES = [
  'everyone',
  'followers',
  'following',
  'friends',
  'trip_members',
  'no_one',
] as const;

const LANGUAGE_CODES = [
  'en', 'es', 'fr', 'de', 'ja', 'ko', 'zh', 'zh-TW', 'pt', 'it', 'ru', // zh-TW: profile.ts and the translator support it; missing here, choosing Chinese (Traditional) for messages was a 400
  'ar', 'th', 'vi', 'id', 'tl', 'sv', 'nl', 'pl', 'tr', 'hi',
] as const;

const MessageSettingsPatchSchema = z.object({
  message_privacy: z.enum(MESSAGE_PRIVACY_VALUES).optional(),
  allow_message_requests: z.boolean().optional(),
  allow_trip_member_messages: z.boolean().optional(),
  allow_circle_member_messages: z.boolean().optional(),
});

const LanguageSettingsPatchSchema = z.object({
  preferred_message_language: z.enum(LANGUAGE_CODES).optional(),
  preferred_language: z.enum(LANGUAGE_CODES).nullable().optional(),
  auto_translate_messages: z.boolean().optional(),
  show_original_messages: z.boolean().optional(),
});

/* ---------------------------------------------------------------------------
 * Off-app solicitation control — tunables
 * ---------------------------------------------------------------------------
 */

/**
 * Hard cap on how many of a buddy's bookings are pulled when computing the
 * booking-scoped offense count.
 *
 * PostgREST caps every unbounded collection response at `db-max-rows` (Supabase
 * ships 1000). A `.select('id')` with no `.limit()` therefore returns a
 * TRUNCATED list, and the `.in(...)` count built from it silently under-counts —
 * the more bookings a buddy has, the more offenses go missing. Naming our own
 * bound makes the truncation point ours, deterministic and testable, rather than
 * a server-side default nobody in this process can observe.
 */
export const BUDDY_BOOKING_SCAN_CAP = 1000;

/** Default number of cumulative offenses (including the current one) at which an administrator is alerted and decides. */
export const OFF_APP_ALERT_THRESHOLD_DEFAULT = 3;

/**
 * ── AN UNREADABLE AUTHORIZATION TABLE IS NOT A SETTLED REFUSAL ───────────────
 * census §20.7, named there and declined; executed for `routes/telegraphChat.ts`
 * and `routes/telegraphStream.ts` by §22.3 and for this file here.
 *
 * supabase-js RESOLVES on a database failure, so `const { data: membership } =
 * await …` arrived as `data: null` — byte-identical to a genuine non-member —
 * and nine gates in this file answered 403 "Not a member of this thread". That
 * is SAFE (it denies rather than admits) and it is FALSE: the server did not
 * perform the check and says it did, by name, to a person looking at their own
 * conversation. A 403 is the refusal a client acts on by GIVING UP; it will not
 * recover when the table does.
 *
 * §20.7's stated hesitation was that `degraded_unavailable` is the only code
 * `lib/http.ts` marks retryable, so the change alters the retry behaviour of
 * live routes. That is true, and it is the same contract change this file
 * ALREADY made for the ten dropped-error reads §18 closed and for the roster
 * read at the send step. A genuine non-member still receives the identical 403
 * with the identical words — every case in
 * `src/test/telegraphMembershipHonesty.test.ts` asserts both halves.
 *
 * One refusal, so nine call sites cannot drift apart.
 */
function refuseUnreadableAccess(
  req: any,
  res: any,
  table: string,
  ctx: Record<string, unknown>,
): void {
  req.log.error(
    { ...ctx, table },
    `${table} read failed — refusing rather than asserting the caller is not entitled`,
  );
  sendError(
    res,
    'degraded_unavailable',
    'We could not check your access to this conversation right now. Please try again shortly.',
  );
}

interface ThresholdLogger { error: (obj: unknown, msg: string) => void }

/**
 * Resolve OFF_APP_ALERT_THRESHOLD (OFF_APP_SUSPENSION_THRESHOLD, its name while the third message suspended
 * the Buddy, is still read where the new one is not set). A malformed value used to become NaN, and `n >= NaN`
 * is false for every n — a typo in an env var switched the control off for good with no error anywhere. A value
 * that cannot be read as a positive integer is reported and the default is used instead.
 */
export function offAppAlertThreshold(log?: ThresholdLogger): number {
  const raw = process.env['OFF_APP_ALERT_THRESHOLD'] || process.env['OFF_APP_SUSPENSION_THRESHOLD'];
  if (raw === undefined || raw === '') return OFF_APP_ALERT_THRESHOLD_DEFAULT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    log?.error(
      { raw, fallback: OFF_APP_ALERT_THRESHOLD_DEFAULT },
      'OFF_APP_ALERT_THRESHOLD is not a positive integer — falling back to the default instead of disabling the alert',
    );
    return OFF_APP_ALERT_THRESHOLD_DEFAULT;
  }
  return parsed;
}

import { findDirectThreadBetween, TOO_MANY_CONVERSATIONS, ensureDirectPair, provenRejection, chatDespiteMessageSetting, type DedupeLogger } from '../services/telegraph/directConversation.js'; import { ownCircleChatWithoutSync, seatErrorCode, withoutBlockedSeats } from '../lib/circleSeat.js'; import { countPendingCircleInvites } from '../lib/circleStanding.js';
export { findDirectThreadBetween };

/* ---------------------------------------------------------------------------
 * GET /api/me/message-settings
 * ---------------------------------------------------------------------------
 */
router.get('/me/message-settings', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { data, error } = await client
    .from('user_message_settings')
    .select('message_privacy, allow_message_requests, allow_trip_member_messages, allow_circle_member_messages, updated_at')
    .eq('user_id', user.id)
    .maybeSingle();

  if (error) {
    req.log.error({ err: error }, 'message settings select failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  res.status(200).json(
    data ?? {
      message_privacy: 'everyone',
      allow_message_requests: true,
      allow_trip_member_messages: true,
      allow_circle_member_messages: true,
      updated_at: null,
    },
  );
});

/* ---------------------------------------------------------------------------
 * PATCH /api/me/message-settings
 * ---------------------------------------------------------------------------
 */
router.patch('/me/message-settings', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const parsed = MessageSettingsPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 'invalid_payload', parsed.error.issues.map((i) => i.message).join('; '));
    return;
  }

  const patch = { ...parsed.data, user_id: user.id, updated_at: new Date().toISOString() };

  const { data, error } = await client
    .from('user_message_settings')
    .upsert(patch, { onConflict: 'user_id' })
    .select('message_privacy, allow_message_requests, allow_trip_member_messages, allow_circle_member_messages, updated_at')
    .single();

  if (error) {
    req.log.error({ err: error }, 'message settings upsert failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  res.status(200).json(data);
});

/* ---------------------------------------------------------------------------
 * GET /api/me/language-settings
 * ---------------------------------------------------------------------------
 * Returns the current user's translation / language preferences.
 */
router.get('/me/language-settings', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { data, error } = await client
    .from('profiles')
    .select('preferred_message_language, preferred_language, auto_translate_messages, show_original_messages, translation_updated_at')
    .eq('id', user.id)
    .maybeSingle();

  if (error) {
    req.log.error({ err: error }, 'language settings select failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  res.status(200).json(
    data ?? {
      preferred_message_language: 'en',
      preferred_language: null,
      auto_translate_messages: true,
      show_original_messages: false,
      translation_updated_at: null,
    },
  );
});

/* ---------------------------------------------------------------------------
 * PATCH /api/me/language-settings
 * ---------------------------------------------------------------------------
 */
router.patch('/me/language-settings', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const parsed = LanguageSettingsPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 'invalid_payload', parsed.error.issues.map((i) => i.message).join('; '));
    return;
  }

  const patch: Record<string, unknown> = { ...parsed.data, translation_updated_at: new Date().toISOString() };

  // Capture the current preferred_language before updating so we can detect a change.
  const { data: before, error: beforeErr } = await client.from('profiles').select('preferred_language').eq('id', user.id).single();
  // T344: this error was DISCARDED. supabase-js RESOLVES on a database failure, so an unreadable `profiles` arrived as `before: null`,
  // the retranslate gate below read `oldLanguage: null` — A CHANGE from whatever the language really was — and EVERY FAILING SAVE billed
  // a sweep of up to 200 messages through the PAID translation provider for a change nobody had made. Bound, logged, and gated on below.
  if (beforeErr) req.log.warn({ err: beforeErr }, 'language-settings: prior preferred_language unreadable — saving the settings, firing no retranslation sweep');

  const { data, error } = await client
    .from('profiles')
    .update(patch)
    .eq('id', user.id)
    .select('preferred_message_language, preferred_language, auto_translate_messages, show_original_messages, translation_updated_at')
    .single();

  if (error) {
    req.log.error({ err: error }, 'language settings update failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  // Fire-and-forget re-translation sweep when the translation target changes.
  const newLang = (data as any).preferred_language as string | null;
  const oldLang = (before as any)?.preferred_language as string | null;
  // Gated on auto_translate_messages — ungated, changing the DISPLAY language fired a sweep of up to 200 messages at the translation
  // provider for users who had never asked for message translation at all — and, since T344, on the prior language having actually been
  // READ. An unreadable prior language is not evidence of a change, and `beforeErr` is the only thing that tells it from a real null.
  if (newLang && !beforeErr && shouldRetranslateOnLanguageChange({
    newLanguage: newLang,
    oldLanguage: oldLang,
    autoTranslateMessages: (data as any).auto_translate_messages,
  })) {
    const sc = getServiceClient();
    if (sc) {
      retranslateForUser(sc, user.id, newLang, req.log).catch(() => {});
    }
  }

  res.status(200).json(data);
});

/* ---------------------------------------------------------------------------
 * GET /api/users/:userId/message-permission
 * ---------------------------------------------------------------------------
 */
router.get('/users/:userId/message-permission', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const targetId = req.params.userId;
  if (!isUuid(targetId)) {
    sendError(res, 'invalid_payload', 'Invalid user id');
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  const verdict = await canMessage(sc, user.id, targetId);

  res.status(200).json({
    verdict: verdict.verdict,
    allowed: verdict.allowed,
    reason: verdict.reason ?? null,
    relationship_context: verdict.relationship_context,
    // `relationship_context` is a floor, not the truth, when a relationship read
    // failed. The client renders this context as statements about a person ("you
    // are not connected"), so it needs to be able to tell "false" from "we could
    // not find out" and stay silent rather than assert something untrue.
    degraded: verdict.degraded === true,
  });
});

/* ---------------------------------------------------------------------------
 * POST /api/users/:userId/open-thread
 * ---------------------------------------------------------------------------
 */
router.post('/users/:userId/open-thread', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const recipientId = req.params.userId;
  if (!isUuid(recipientId)) { sendError(res, 'invalid_payload', 'Invalid user id'); return; }
  if (recipientId === user.id) { sendError(res, 'invalid_payload', 'Cannot open a thread with yourself'); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  // Phase 4 permission engine gate — primary authorization check (fail-closed)
  try {
    const msgPerms = await resolveInteractionPermissions(sc, user.id, recipientId);
    if (!msgPerms.canMessage) { const existing = await chatDespiteMessageSetting(sc, req.log, msgPerms, user.id, recipientId); if (existing) { res.status(200).json({ threadId: existing, created: false }); return; }
      if (msgPerms.canSendMessageRequest) {
        sendError(res, 'forbidden', 'This user requires a message request first. Use POST /api/users/:userId/message-request.');
      } else {
        sendError(res, 'forbidden', 'Cannot message this user');
      }
      return;
    }
  } catch (err) {
    req.log.error({ err }, 'permission engine failed for open-thread');
    sendError(res, 'db_error', 'Permission check failed');
    return;
  }

  const openedAt = new Date().toISOString(), lookup = await findDirectThreadBetween(sc, user.id, recipientId, req.log);
  if ('undecided' in lookup) {
    sendError(res, 'degraded_unavailable', 'We could not open this conversation right now. Please try again shortly.');
    return;
  }
  const existingThreadId: string | null = lookup.threadId;

  if (existingThreadId) {
    // Reusing a thread one (or both) parties previously left: reset left_at so
    // the conversation is usable again for both sides.
    //
    // ── THIS WRITE IS THE DIFFERENCE BETWEEN A THREAD AND A 403 ───────────────
    // It was issued blind: no `{ error }`. supabase-js RESOLVES on a database
    // error, so a rejoin that never landed answered exactly like one that did,
    // and the handler replied 200 `{ threadId, created: false }`. The client
    // then opens a thread in which every send and every media upload is refused
    // — `left_at !== null` is checked explicitly in those handlers and answers
    // 403 "You no longer have access to this thread". The endpoint's whole
    // contract is "here is a conversation you can use", so a failure here has to
    // be reported rather than papered over with the thread id.
    const pair = await ensureDirectPair(sc, req.log, existingThreadId, user.id, recipientId, undefined, openedAt);
    if (pair !== 'ready') {
      sendOpenRefusal(res, pair);
      return;
    }

    res.status(200).json({ threadId: existingThreadId, created: false });
    return;
  }

  const now = openedAt;
  const { data: thread, error: tErr } = await sc
    .from('message_threads')
    .insert({ created_at: now, updated_at: now })
    .select('id')
    .single();

  if (tErr || !thread) {
    req.log.error({ err: tErr }, 'thread creation failed');
    sendError(res, 'db_error', tErr?.message ?? 'Failed to create thread');
    return;
  }

  const opened = await openDirectPair(sc, req.log, (thread as any).id, user.id, recipientId, now, now);
  const pair = opened.pair, threadId = opened.threadId, created = threadId === (thread as any).id;
  if (pair !== 'ready') {
    sendOpenRefusal(res, pair);
    return;
  }

  res.status(created ? 201 : 200).json({ threadId, created });
});

/* ---------------------------------------------------------------------------
 * GET /api/users/:userId/outgoing-request
 * Returns whether the current user has a pending message request to :userId.
 * ---------------------------------------------------------------------------
 */
router.get('/users/:userId/outgoing-request', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const recipientId = req.params.userId;
  if (!isUuid(recipientId)) { sendError(res, 'invalid_payload', 'Invalid user id'); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  const { data, error } = await sc
    .from('message_requests')
    .select('id, status')
    .eq('sender_id', user.id)
    .eq('recipient_id', recipientId)
    .eq('status', 'pending')
    .maybeSingle();

  if (error) {
    req.log.error({ err: error }, 'outgoing-request check failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  res.status(200).json({ pending: data !== null, requestId: (data as any)?.id ?? null });
});

/* ---------------------------------------------------------------------------
 * POST /api/users/:userId/message-request
 * ---------------------------------------------------------------------------
 */
router.post('/users/:userId/message-request', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const recipientId = req.params.userId;
  if (!isUuid(recipientId)) { sendError(res, 'invalid_payload', 'Invalid user id'); return; }
  if (recipientId === user.id) { sendError(res, 'invalid_payload', 'You cannot send a message request to yourself'); return; }

  const { data: profile, error: profileErr } = await client.from('profiles').select('id').eq('id', recipientId).maybeSingle();

  // T344/T363, §17.8. supabase-js RESOLVES on a database failure, so a dropped
  // error arrived here as `data: null` — indistinguishable from a user who does not exist — and
  // this route answered a confident 404. A 404 is the one refusal a caller acts
  // on by GIVING UP; an outage is not a deletion. `degraded_unavailable` is this
  // codebase's own code for "the check was NOT PERFORMED" and the only code
  // marked retryable (lib/http.ts RETRYABLE_CODES). A genuinely absent user
  // still gets the 404 it deserves, one line below.
  if (profileErr) {
    req.log.error({ err: profileErr, recipientId },
      'profiles read failed — refusing rather than reporting the recipient as nonexistent');
    sendError(res, 'degraded_unavailable', 'We could not check that account right now. Please try again shortly.');
    return;
  }
  if (!profile) { sendError(res, 'not_found', 'User not found'); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  // Emergency stop: disable_unknown_message_requests — fail-CLOSED on DB error
  if (await isKillSwitchEngaged(sc, 'disable_unknown_message_requests')) {
    sendError(res, 'feature_disabled', 'New message requests are temporarily disabled');
    return;
  }

  // Phase 4 permission engine gate — deny when blocked or suspended.
  // resolveInteractionPermissions' own trust-restriction check is
  // fail-CLOSED and throws DegradedPermissionCheckError when the check
  // itself couldn't run (not when it ran and found a restriction) — that
  // must show the same retryable "try again" message TrustRestrictionService's
  // direct callers show, never the generic 500 below, which is for every
  // OTHER reason this permission engine can fail (e.g. the blocks check).
  try {
    const reqPerms = await resolveInteractionPermissions(sc, user.id, recipientId);
    if (!reqPerms.canMessage && !reqPerms.canSendMessageRequest) {
      sendError(res, 'forbidden', 'Cannot send a message request to this user');
      return;
    }
  } catch (err) {
    if (err instanceof DegradedPermissionCheckError && err.degradedReason === 'fail_closed') {
      sendError(
        res,
        'degraded_unavailable',
        'We could not verify your permissions right now. Please try again shortly.',
      );
      return;
    }
    req.log.error({ err }, 'permission engine failed for message-request');
    sendError(res, 'db_error', 'Permission check failed');
    return;
  }

  // Trust Engine: check if sender is restricted from messaging.
  // canMessage=false means either a real restriction or a degraded read that
  // failed CLOSED (the check itself could not be performed) — those must
  // show different messages. A fail-OPEN degraded read never reaches here:
  // canMessage is true in that case, same as a clean allowed read.
  const senderRestrictions = await getRestrictionState(sc, user.id);
  if (!senderRestrictions.canMessage) {
    if (senderRestrictions.degradedReason === 'fail_closed') {
      sendError(
        res,
        'degraded_unavailable',
        'We could not verify your permissions right now. Please try again shortly.',
      );
      return;
    }
    sendError(res, 'forbidden', 'Your account is currently restricted from sending messages.');
    return;
  }

  const verdict = await canMessage(sc, user.id, recipientId);
  if (verdict.verdict === 'denied') {
    sendError(res, 'forbidden', `Cannot message this user: ${verdict.reason ?? 'denied'}`);
    return;
  }

  // One request per (sender, recipient) is the anti-harassment property of this
  // endpoint: a pending or accepted row short-circuits to a 200 instead of
  // delivering another request to the recipient. supabase-js resolves on a DB
  // error, so an unreadable message_requests returns the same `null` a
  // first-ever request does, and the INSERT below then delivers a SECOND
  // unsolicited request from the same sender. That reaches another person and
  // cannot be recalled, so an unreadable table refuses the send.
  const { data: earlier, error: existingErr } = await sc
    .from('message_requests') // there can be several: a closed request does not stop a new one
    .select('id, status, created_at')
    .eq('sender_id', user.id)
    .eq('recipient_id', recipientId);
  const existing = openRequest(earlier);

  if (existingErr) {
    req.log.error({ err: existingErr, recipientId }, 'message-request: existing-request check unavailable');
    sendError(
      res,
      'degraded_unavailable',
      'We could not check your existing requests right now. Please try again shortly.',
    );
    return;
  }

  if (existing) {
    const ex = existing as any;
    if (ex.status === 'pending') {
      res.status(200).json({ requestId: ex.id, status: 'pending', idempotent: true });
      return;
    }
    if (ex.status === 'accepted') {
      res.status(200).json({ requestId: ex.id, status: 'accepted' });
      return;
    }
  } const end = noMoreRequests(earlier); if (end) { sendError(res, end.code, end.message); return; }

  const previewText = typeof req.body?.previewText === 'string'
    ? req.body.previewText.slice(0, 280)
    : null;

  // Telegraph §22: record WHY this person is reaching out, and record separately
  // whether the server established it. The sender asserts the origin; a sender
  // who wants to look safe asserts "Trip". Only `trip` can be checked today
  // (both parties accepted members), and everything else is stored as a claim.
  //
  // The flag gates the COLUMNS, not just the feature: 2813 is on no database,
  // and PostgREST answers an unknown column with 42703 and fails the whole
  // insert — which would lose the message request, not just its origin.
  const originOn = await requestOriginEnabled(sc);
  const resolvedOrigin = originOn
    ? await resolveRequestOrigin(sc, {
        senderId: user.id,
        recipientId,
        claim: parseOriginClaim(req.body),
      })
    : null;

  const { data: newReq, error } = await sc
    .from('message_requests')
    .insert({
      sender_id: user.id,
      recipient_id: recipientId,
      preview_text: previewText,
      ...originInsertColumns(resolvedOrigin, originOn),
    })
    .select('id')
    .single();

  if (error) { const open = (error as { code?: string }).code === '23505' ? await sc.from('message_requests').select('id, status').eq('sender_id', user.id).eq('recipient_id', recipientId).eq('status', 'pending').limit(1) : null; if (open?.data?.length) { res.status(200).json({ requestId: (open.data[0] as any).id, status: 'pending', idempotent: true }); return; } // a double tap: the other one was stored
    req.log.error({ err: error }, 'message_requests insert failed');
    sendError(res, 'db_error', error.message);
    return;
  } const over = await takenBackAsTooMany(sc, user.id, recipientId, (newReq as any).id); if (over) { sendError(res, over.code, over.message); return; }

  res.status(201).json({ requestId: (newReq as any).id, status: 'pending' });

  // Realtime: notify the recipient a new message request arrived.
  void publishToUsers([recipientId], {
    type: 'request.created',
    payload: { requestId: (newReq as any).id, senderId: user.id },
  });
});

/* ---------------------------------------------------------------------------
 * GET /api/me/message-requests
 * ---------------------------------------------------------------------------
 */
router.get('/me/message-requests', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  // §22's origin, under the same flag as the write. No-op while OFF: the select
  // list is then exactly the one that ran before 2813.
  const originOn = await requestOriginEnabled(sc);

  const { data, error } = await sc
    .from('message_requests')
    .select(originSelect('id, sender_id, preview_text, created_at', originOn))
    .eq('recipient_id', user.id)
    .eq('status', 'pending')
    .order('created_at', { ascending: false });

  if (error) {
    req.log.error({ err: error }, 'message_requests query failed');
    sendError(res, 'db_error', error.message);
    return;
  }
  const unfinished = await unfinishedAccepts(sc, req.log, user.id, originSelect('id, sender_id, preview_text, created_at', originOn)), listed = unfinished.rows.length ? [...(data ?? []) as any[], ...unfinished.rows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)) : data;
  const senderIds = [...new Set((listed ?? []).map((r: any) => r.sender_id))];
  let profileMap: Record<string, any> = {};
  let locationMap: Record<string, string | null> = {};
  if (senderIds.length > 0) {
    /*
      T344. An unreadable `profiles` made every pending request render with
      `sender: null` — a request list that names nobody, which reads as a
      corrupt inbox rather than as a failure. It refuses instead.
    */
    const { data: profiles, error: profilesErr } = await sc
      .from('profiles')
      .select('id, handle, name, username, full_name, avatar_url, default_language')
      .in('id', senderIds);
    if (profilesErr) {
      req.log.error({ err: profilesErr },
        'me/message-requests: sender profiles unreadable — refusing rather than listing requests from nobody');
      sendError(res, 'db_error', profilesErr.message);
      return;
    }
    for (const p of profiles ?? []) profileMap[(p as any).id] = p;

    // The city is decoration on the same row and its absence is already a
    // normal state (a sender with no location). Logged, not refused — but no
    // longer dropped.
    const { data: locations, error: locationsErr } = await sc
      .from('user_location_state')
      .select('user_id, city, lat, lng')
      .in('user_id', senderIds);
    if (locationsErr) {
      req.log.warn({ err: locationsErr }, 'me/message-requests: sender cities unreadable — omitted');
    }
    const shown = await whoLetsOthersSee(sc, senderIds, "strangers"), atOwnPlace = await insideOwnProtectedPlaces(sc, (locations ?? []) as any[]), accounts = await askOwners(sc, user.id, senderIds, req.log, 'the city beside a message request'); for (const l of locations ?? []) if (accounts.isOpen((l as any).user_id) && atOwnPlace && shown?.has((l as any).user_id) && !atOwnPlace.has((l as any).user_id)) locationMap[(l as any).user_id] = (l as any).city ?? null; // a pause in Settings, being inside a place they protected, or an account that is closed hides the city here too; what cannot be read is not sent
  }

  // Block changes may have landed while we were reading profiles and locations.
  const blocked = await identityWithheldAcrossBlocks(sc, user.id, senderIds);
  if (blocked.unreadable) {
    sendError(res, 'degraded_unavailable', 'Could not verify message request visibility');
    return;
  }
  const named = await nameVisibilitySet(sc, senderIds); const requests = (listed ?? []).filter((row: unknown) => !!row && typeof row === 'object' && 'sender_id' in row && typeof row.sender_id === 'string' && !blocked.withhold(row.sender_id)).map((r: any) => {
    const p = profileMap[r.sender_id];
    return {
      requestId: r.id, ...(unfinished.rows.includes(r) ? { acceptUnfinished: true as const } : {}), // already accepted: accepting again finishes it, declining it ends it
      previewText: r.preview_text ?? null,
      createdAt: r.created_at,
      // §22's origin. `verified` travels to the client because the client has
      // to render two different sentences — "they are in your trip crew" and
      // "they say they found you nearby" — and flattening it here would move
      // the decision somewhere with less information. null while the flag is
      // off, which the client renders as it always did: nothing.
      origin: originForWire(r, originOn),
      sender: p
        ? {
            id: p.id,
            handle: resolveHandle(p),
            name: named.has(p.id) ? p.name ?? p.full_name ?? null : null, // only of somebody who shows it
            avatarUrl: p.avatar_url ?? null,
            city: locationMap[p.id] ?? null,
            language: p.default_language ?? null,
          }
        : null,
    };
  });

  res.status(200).json({ requests, ...(unfinished.whole ? {} : { degraded: ['unfinished_accepts'] }) });
});

/* ---------------------------------------------------------------------------
 * POST /api/message-requests/:requestId/accept
 * ---------------------------------------------------------------------------
 */
router.post('/message-requests/:requestId/accept', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { requestId } = req.params;
  if (!isUuid(requestId)) { sendError(res, 'invalid_payload', 'Invalid request id'); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  const { data: mr, error: mrErr } = await sc
    .from('message_requests')
    .select('id, sender_id, recipient_id, status, preview_text')
    .eq('id', requestId)
    .maybeSingle();

  // T344/T363, §17.8. supabase-js RESOLVES on a database failure, so a dropped
  // error arrived here as `data: null` — indistinguishable from a request that does not exist — and
  // this route answered a confident 404. A 404 is the one refusal a caller acts
  // on by GIVING UP; an outage is not a deletion. `degraded_unavailable` is this
  // codebase's own code for "the check was NOT PERFORMED" and the only code
  // marked retryable (lib/http.ts RETRYABLE_CODES). A genuinely absent request
  // still gets the 404 it deserves, one line below.
  if (mrErr) {
    req.log.error({ err: mrErr, requestId },
      'message_requests read failed on accept — refusing rather than reporting the request as nonexistent');
    sendError(res, 'degraded_unavailable', 'We could not open that message request right now. Please try again shortly.');
    return;
  }
  if (!mr) { sendError(res, 'not_found', 'Message request not found'); return; }
  const req_ = mr as any;
  if (req_.recipient_id !== user.id) { sendError(res, 'forbidden', 'Only the recipient can accept this request'); return; }
  if (req_.status === 'cancelled') { refuseWithdrawn(res); return; } if (req_.status !== 'pending' && req_.status !== 'accepted') { sendError(res, 'invalid_payload', `Request is already ${req_.status}`); return; }

  const now = new Date(Date.now()).toISOString(); // the clock the later lease below is read from as well

  const blocked = await identityWithheldAcrossBlocks(sc, user.id, [req_.sender_id]);
  if (blocked.unreadable || blocked.withhold(req_.sender_id)) {
    sendError(res, blocked.unreadable ? 'degraded_unavailable' : 'forbidden', 'Cannot accept this message request');
    return;
  }

  // An accepted request is one that finished, or one whose process stopped
  // between two of the writes below. Only what is stored can tell them apart;
  // readAcceptProgress (end of this file) reads it.
  const progress = req_.status === 'accepted' ? await readAcceptProgress(sc, req.log, req_) : null;
  if (progress?.state === 'answered') { sendError(res, 'invalid_payload', 'Request is already accepted', progress.met ? ALREADY_ACCEPTED : undefined); return; }
  if (progress?.state === 'wait') { sendError(res, 'degraded_unavailable', ACCEPT_UNFINISHED_MESSAGE); return; }
  if (progress?.state === 'finished') { await finishAccept(sc, req, res, { ...req_, responded_at: progress.decidedAt }, progress.threadId, 'again'); return; }

  // Compare-and-swap the status transition FIRST so a double-submit (or two
  // concurrent accepts) can only win once. Only the request that flips
  // pending → accepted proceeds with thread creation / preview message.
  // Taking over an abandoned accept is the same swap, from the decision that was
  // read to this one, so the old process's restore below can no longer match.
  const swap = sc
    .from('message_requests')
    .update({ status: 'accepted', responded_at: progress ? progress.decidedAt : now, updated_at: now })
    .eq('id', requestId)
    .eq('recipient_id', user.id)
    .eq('sender_id', req_.sender_id)
    .eq('status', req_.status);
  // Recovery renews the lease only. The decision time governs replay, departures and disclosure.
  if (progress) swap.eq('updated_at', progress.leaseAt);
  const { data: casRows, error: casErr } = await (!progress ? swap
    : progress.decidedAt == null ? swap.is('responded_at', null) : swap.eq('responded_at', progress.decidedAt)).select('id');

  if (casErr) {
    req.log.error({ err: casErr }, 'message_requests accept update failed');
    // Without a refusal from the database itself the decision may be stored.
    if (provenRejection(casErr)) sendError(res, 'db_error', casErr.message);
    else sendError(res, 'degraded_unavailable', 'Could not confirm the request status. Refresh your conversations and requests.');
    return;
  }

  if (progress && casRows?.length !== 1) { sendError(res, 'degraded_unavailable', ACCEPT_UNFINISHED_MESSAGE); return; }
  if (progress) req.log.warn({ requestId, previousRespondedAt: progress.decidedAt }, 'message-request accept: finishing an accept that was cut short');
  if (!casRows || (casRows as any[]).length === 0) {
    // Lost the race — another submit already transitioned this request. T344/T363:
    const { data: current, error: currentErr } = await sc.from('message_requests').select('status').eq('id', requestId).maybeSingle();
    // supabase-js RESOLVES on a database failure, so the old `?? 'accepted'` asserted THE OTHER PARTY'S DECISION out of a read that never happened — and `declined` is one of the two ways a request leaves 'pending', so the guess was wrong about a refusal roughly as often as it was right. Telling someone their request was accepted when it was refused is not a degraded answer, it is a false one.
    // THE 4xx CONTRACT IS DELIBERATELY KEPT for the case it was written for: the status WAS read, so it is named, and that stays a 400. An unreadable status is a different case and gets `degraded_unavailable` — the one code lib/http.ts marks retryable — because the true sentence is "this was already answered and we cannot tell you how", and a retry re-runs the guard at the top of this handler, which names the real status the moment the table is back. A 500 would be wrong for the same reason: it is not retryable and the caller would give up. A row that has VANISHED is absent rather than accepted, and gets the same 404 the pre-read above gives.
    if (currentErr) { req.log.error({ err: currentErr, requestId }, 'message-request accept: lost the swap and the status is unreadable — refusing to name a status'); sendError(res, 'degraded_unavailable', 'This request has already been answered, but we could not read how. Please open it again in a moment.'); return; }
    if (!current) { sendError(res, 'not_found', 'Message request not found'); return; } if ((current as any).status === 'cancelled') { refuseWithdrawn(res); return; }
    sendError(res, 'invalid_payload', `Request is already ${(current as any).status}`, await acceptedForGood(sc, req.log, req_) ? ALREADY_ACCEPTED : undefined);
    return;
  }

  // Restore only our decision after a proven setup failure. Never overwrite
  // a later response or promise the user a retry until the restore is confirmed. `leases`: what this process wrote as updated_at. A write that was not confirmed may or may not be stored.
  const leases = [now], restoreRequest = async () => {
    // A failed recovery cannot retract a prior decision or restart the preview window.
    if (progress) {
      sendError(res, 'degraded_unavailable', ACCEPT_UNFINISHED_MESSAGE);
      return false;
    }
    const restored = await sc.from('message_requests')
      .update({ status: 'pending', responded_at: null })
      .eq('id', requestId).eq('recipient_id', user.id).eq('sender_id', req_.sender_id)
      .eq('status', 'accepted').eq('responded_at', now).in('updated_at', leases).select('id');
    if (!restored.error && restored.data?.length === 1 && restored.data[0]?.id === requestId) return true;
    req.log.error({ requestId }, 'message-request accept: restore not confirmed');
    sendError(res, 'degraded_unavailable', 'Could not confirm the request status. Refresh your conversations and requests.');
    return false;
  };

  const acceptLookup = await findDirectThreadBetween(sc, req_.sender_id, req_.recipient_id, req.log);
  if ('undecided' in acceptLookup) {
    if (await restoreRequest()) sendError(res, 'degraded_unavailable', 'We could not accept this request right now. Please try again shortly.');
    return;
  }
  const existingDirectThreadId: string | null = acceptLookup.threadId;

  // A block that landed since the first check is newer than this decision. Nobody
  // is added or put back across one. The request ends when the block is lifted (endUnfinishedAccepts), so it is not offered again.
  const blockedSince = await identityWithheldAcrossBlocks(sc, user.id, [req_.sender_id]);
  if (blockedSince.unreadable || blockedSince.withhold(req_.sender_id)) {
    if (!blockedSince.unreadable) sendError(res, 'forbidden', 'Cannot accept this message request');
    else if (await restoreRequest()) sendError(res, 'degraded_unavailable', 'Cannot accept this message request');
    return;
  }

  let threadId: string;

  if (existingDirectThreadId) {
    threadId = existingDirectThreadId;
  } else {
    const { data: thread, error: tErr } = await sc
      .from('message_threads')
      .insert({ created_at: now, updated_at: now })
      .select('id')
      .single();

    if (tErr || !thread) {
      req.log.error({ requestId }, 'thread creation failed');
      if (await restoreRequest()) sendError(res, 'db_error', 'Failed to create thread');
      return;
    }

    threadId = (thread as any).id;
  }
  // Held up for long enough, another process takes the accept over, or the request is declined or ended by a block. Only the holder of the decision adds people or
  // puts them back; a new thread with no members was never seen, an old one stays. This check stores a later lease, so an answer that read the request before it matches no row.
  const lease = new Date(Math.max(Date.now(), Date.parse(now) + 1)).toISOString(); leases.push(lease); const held = await sc.from('message_requests').update({ updated_at: lease })
    .eq('id', requestId).eq('status', 'accepted').eq('updated_at', now).select('id');
  if (held.error || held.data?.length !== 1) {
    const cleanup = existingDirectThreadId ? null : await sc.from('message_threads').delete().eq('id', threadId);
    if (cleanup?.error) req.log.error({ threadId }, 'message-request accept: unused empty thread could not be removed');
    if (await restoreRequest()) sendError(res, 'degraded_unavailable', 'We could not accept this request right now. Please try again shortly.');
    return;
  }

  const decision = progress?.decidedAt ?? now;
  const opened = await openDirectPair(sc, req.log, threadId, req_.sender_id, user.id, existingDirectThreadId ? undefined : decision, decision, { requestId, lease });
  const pair = opened.pair;
  threadId = opened.threadId;
  if (pair === 'blocked') { sendError(res, 'forbidden', 'Cannot accept this message request'); return; }
  if (pair === 'departed') { sendError(res, 'invalid_payload', 'Request is already accepted'); return; }
  if (pair === 'unknown') {
    sendError(res, 'degraded_unavailable', 'Could not confirm the conversation. Refresh your conversations and requests.');
    return;
  }
  if (pair === 'rejected') {
    if (await restoreRequest()) sendError(res, 'db_error', 'Failed to open this conversation');
    return;
  }

  await finishAccept(sc, req, res, { ...req_, responded_at: progress ? progress.decidedAt : now }, threadId, progress ? 'resumed' : 'accepted');
});

/**
 * The end of an accept, and all that is left of one that stopped after both
 * people were in the conversation. What the reply promises is stored before it
 * is sent. What follows happens once, for the process that made the decision: an
 * award or announcement lost to a crash stays lost, because nothing stored says
 * whether it went out.
 *
 *   accepted — this process took the request from pending
 *   resumed  — this process finished an accept another one abandoned
 *   again    — the accept had finished; the caller did not hear, or asked twice
 */
async function finishAccept(
  sc: NonNullable<ReturnType<typeof getServiceClient>>, req: Request, res: Response,
  req_: any, threadId: string, step: 'accepted' | 'resumed' | 'again',
): Promise<void> {
  const requestId = req_.id as string, recipientId = req_.recipient_id as string;

  const blocked = await identityWithheldAcrossBlocks(sc, recipientId, [req_.sender_id]);
  if (blocked.unreadable || blocked.withhold(req_.sender_id)) {
    sendError(res, blocked.unreadable ? 'degraded_unavailable' : 'forbidden', 'Cannot accept this message request');
    return;
  }

  const translate = await writeIntroduction(sc, req.log, req_, threadId, step);
  if (translate === 'blocked') { sendError(res, 'forbidden', 'Cannot accept this message request'); return; }
  if (translate === 'changed') { sendError(res, 'invalid_payload', 'Request is already accepted'); return; }
  if (translate === 'unconfirmed') { sendError(res, 'degraded_unavailable', ACCEPT_UNFINISHED_MESSAGE); return; }
  res.status(200).json({ status: 'accepted', threadId, requestId, ...(step === 'again' ? { alreadyAccepted: true } : {}) });

  if (step === 'accepted') {
    // Feed connection event into Trust Engine for both parties (fire-and-forget; flag-gated)
    void recordTrustEvent(sc, {
      userId: recipientId,
      eventType: "telegraph_connection_accepted",
      category: "communication",
      delta: 1,
      severity: "minor",
      sourceType: "message_request",
      sourceId: requestId,
      // Each side's counterpart is the other side — this is the reciprocal shape
      // a connection ring farms, so the mutual-ring scan needs to see the pair.
      counterpartyUserId: req_.sender_id,
      dedupWindowHours: 72,
    });
    void recordTrustEvent(sc, {
      userId: req_.sender_id,
      eventType: "telegraph_connection_accepted",
      category: "communication",
      delta: 1,
      severity: "minor",
      sourceType: "message_request",
      sourceId: requestId,
      counterpartyUserId: recipientId,
      dedupWindowHours: 72,
    });

    // Realtime: tell the original sender that their request was accepted, and the recipient's
    // other devices, which still offer it. Members of the (possibly new) thread get a thread.updated.
    void publishToUsers([req_.sender_id, recipientId], {
      type: 'request.accepted',
      threadId,
      payload: { requestId, threadId, byUserId: recipientId },
    });
  }
  if (step !== 'again' || translate) void publishToThread(sc, threadId, { type: 'thread.updated', payload: { threadId } });
  translate?.();
}

/* ---------------------------------------------------------------------------
 * POST /api/message-requests/:requestId/decline
 * ---------------------------------------------------------------------------
 */
router.post('/message-requests/:requestId/decline', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { requestId } = req.params;
  if (!isUuid(requestId)) { sendError(res, 'invalid_payload', 'Invalid request id'); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  const { data: mr, error: mrErr } = await sc
    .from('message_requests')
    .select('id, sender_id, recipient_id, status')
    .eq('id', requestId)
    .maybeSingle();

  // T344/T363, §17.8. supabase-js RESOLVES on a database failure, so a dropped
  // error arrived here as `data: null` — indistinguishable from a request that does not exist — and
  // this route answered a confident 404. A 404 is the one refusal a caller acts
  // on by GIVING UP; an outage is not a deletion. `degraded_unavailable` is this
  // codebase's own code for "the check was NOT PERFORMED" and the only code
  // marked retryable (lib/http.ts RETRYABLE_CODES). A genuinely absent request
  // still gets the 404 it deserves, one line below.
  if (mrErr) {
    req.log.error({ err: mrErr, requestId },
      'message_requests read failed on decline — refusing rather than reporting the request as nonexistent');
    sendError(res, 'degraded_unavailable', 'We could not open that message request right now. Please try again shortly.');
    return;
  }
  if (!mr) { sendError(res, 'not_found', 'Message request not found'); return; }
  const req_ = mr as any;
  if (req_.recipient_id !== user.id) { sendError(res, 'forbidden', 'Only the recipient can decline this request'); return; } if (req_.status === 'accepted') { await declineUnfinishedAccept(sc, req, res, req_); return; } const again = () => res.status(200).json({ status: 'declined', requestId });
  if (req_.status === 'declined') { again(); return; } if (req_.status === 'cancelled') { refuseWithdrawn(res); return; } if (req_.status !== 'pending') { sendError(res, 'invalid_payload', `Request is already ${req_.status}`); return; }

  const now = new Date().toISOString();

  // ── THE DECLINE IS THE WHOLE ENDPOINT, AND IT WAS ISSUED BLIND ──────────────
  // This used to be a bare `await sc.from(...).update(...).eq('id', requestId)`
  // — no `.select()`, no `{ error }`. supabase-js RESOLVES on a database error,
  // so an UPDATE that never landed returned exactly what a successful one
  // returns, and the handler went on to answer HTTP 200 `{ status: 'declined' }`
  // AND publish a `request.declined` realtime event to the sender — for a
  // request still sitting at `pending` in the table. Three parties then disagree
  // about one fact: the recipient's client drops the card, the sender is told
  // they were turned down, and the next GET /message-requests hands the
  // recipient the very same request back. Nothing retries, because nothing
  // observed a failure.
  //
  // The `status !== 'pending'` check above is a READ, and the write below used to
  // trust it. Between the two, a second decline — or an accept — can land, and
  // both requests then answer 200 for a transition only one of them made. The
  // transition is now a COMPARE-AND-SWAP: `.eq('status','pending')` moves the
  // test into the write itself, and `.select('id')` is what makes the outcome
  // observable, because without it PostgREST returns data: null and a caller
  // cannot tell one affected row from none.
  //
  // This is the fix Lane Y measured and then had to withdraw, because the fake
  // in telegraphStreamEndpoints.test.ts answered {data: null} for EVERY update
  // and read the swap as "matched nothing". The fake was taught the client's
  // actual behaviour in the same change; a double that cannot express a client
  // behaviour will otherwise veto the repair of a real defect.
  const { data: declined, error: declineErr } = await sc
    .from('message_requests')
    .update({ status: 'declined', responded_at: now })
    .eq('id', requestId)
    .eq('status', 'pending')
    .select('id');

  if (declineErr) {
    req.log.error({ err: declineErr, requestId }, 'message_requests decline update failed');
    sendError(res, 'db_error', declineErr.message);
    return;
  }

  if (!Array.isArray(declined) || declined.length === 0) {
    // Zero rows means the request stopped being `pending` between the read and
    // the write. Nothing was changed, so nothing may be reported as changed —
    // and in particular the realtime `request.declined` below must not fire.
    req.log.warn({ requestId }, 'message_requests decline lost a race — no longer pending');
    if (await requestStatusIs(sc, requestId, 'declined')) again(); else if (await acceptedForGood(sc, req.log, req_)) sendError(res, 'invalid_payload', 'Request is already accepted', ALREADY_ACCEPTED); else if (await requestStatusIs(sc, requestId, 'cancelled')) refuseWithdrawn(res); else sendError(res, 'invalid_payload', 'Request is no longer pending');
    return;
  }

  res.status(200).json({ status: 'declined', requestId });

  // Realtime: notify the original sender their request was declined.
  // Reached only on a decline this handler WATCHED land, so the event can no
  // longer announce a state change the table does not carry.
  if (req_.sender_id) {
    void publishToUsers([req_.sender_id], {
      type: 'request.declined',
      payload: { requestId },
    });
  }
});

/* ---------------------------------------------------------------------------
 * POST /api/message-requests/:requestId/cancel
 * ---------------------------------------------------------------------------
 */
router.post('/message-requests/:requestId/cancel', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { requestId } = req.params;
  if (!isUuid(requestId)) { sendError(res, 'invalid_payload', 'Invalid request id'); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  const { data: mr, error: mrErr } = await sc
    .from('message_requests')
    .select('id, sender_id, recipient_id, status')
    .eq('id', requestId)
    .maybeSingle();

  // T344/T363, §17.8. supabase-js RESOLVES on a database failure, so a dropped
  // error arrived here as `data: null` — indistinguishable from a request that does not exist — and
  // this route answered a confident 404. A 404 is the one refusal a caller acts
  // on by GIVING UP; an outage is not a deletion. `degraded_unavailable` is this
  // codebase's own code for "the check was NOT PERFORMED" and the only code
  // marked retryable (lib/http.ts RETRYABLE_CODES). A genuinely absent request
  // still gets the 404 it deserves, one line below.
  if (mrErr) {
    req.log.error({ err: mrErr, requestId },
      'message_requests read failed on cancel — refusing rather than reporting the request as nonexistent');
    sendError(res, 'degraded_unavailable', 'We could not open that message request right now. Please try again shortly.');
    return;
  }
  if (!mr) { sendError(res, 'not_found', 'Message request not found'); return; }
  const req_ = mr as any;
  if (req_.sender_id !== user.id) { sendError(res, 'forbidden', 'Only the sender can cancel this request'); return; } const again = () => res.status(200).json({ status: 'cancelled', requestId });
  if (req_.status === 'cancelled') { again(); return; } if (req_.status !== 'pending') { sendError(res, 'invalid_payload', `Request is already ${req_.status}`, await acceptedForGood(sc, req.log, req_) ? ALREADY_ACCEPTED : undefined); return; }

  // Same blind write as decline had: no `{ error }`. A failed UPDATE was
  // reported to the sender as HTTP 200 `{ status: 'cancelled' }` while the
  // request stayed `pending` and kept sitting in the recipient's inbox — a
  // withdrawal the recipient never saw withdrawn.
  // Compare-and-swap, for the same reason as decline: the `status !== 'pending'`
  // test above is a READ, and an accept or decline can land between it and this
  // write. `.eq('status','pending')` moves the test into the write;
  // `.select('id')` is what makes the outcome observable at all, since PostgREST
  // returns data: null without it.
  const { data: cancelled, error: cancelErr } = await sc
    .from('message_requests')
    .update({ status: 'cancelled' })
    .eq('id', requestId)
    .eq('status', 'pending')
    .select('id');

  if (cancelErr) {
    req.log.error({ err: cancelErr, requestId }, 'message_requests cancel update failed');
    sendError(res, 'db_error', cancelErr.message);
    return;
  }

  if (!Array.isArray(cancelled) || cancelled.length === 0) {
    req.log.warn({ requestId }, 'message_requests cancel lost a race — no longer pending');
    if (await requestStatusIs(sc, requestId, 'cancelled')) again(); else if (await acceptedForGood(sc, req.log, req_)) sendError(res, 'invalid_payload', 'Request is already accepted', ALREADY_ACCEPTED); else sendError(res, 'invalid_payload', 'Request is no longer pending');
    return;
  }

  res.status(200).json({ status: 'cancelled', requestId });
  publishToUsers([user.id], { type: 'request.cancelled', payload: { requestId: cancelled[0].id } }); void tellRecipientWithdrawn(sc, req.log, requestId, user.id, req_.recipient_id);
});
/* ---------------------------------------------------------------------------
 * GET /api/me/unread-counts
 * ---------------------------------------------------------------------------
 * Returns { messages: number; notifications: number; meetups: number; newHighlights: number }
 *   messages       — threads with at least one unread message not sent by the caller
 *   notifications  — pending inbox items (friend requests, circle invites, trip
 *                    invites, message requests) created after the caller last
 *                    viewed their Inbox (profiles.notifications_inbox_viewed_at).
 *   newHighlights  — active highlights from circle members posted since the
 *                    caller last opened the highlights viewer
 *                    (profiles.highlights_last_viewed_at).
 */
router.get('/me/unread-counts', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  // Telegraph §14.3: the unread badge counts only messages inside the caller's
  // per-thread window (2400, with mandatory trip returns under 4329).
  const boundOn = await historyBoundEnabled(sc);

  // ── Run messages query and notifications queries in parallel ──────────────
  const [membershipsResult, profileResult] = await Promise.all([
    withoutBlockedSeats(sc, { userId: user.id, partly: true }, sc
      .from('message_thread_members')
      .select(membershipSelect('thread_id, last_read_at', boundOn))
      .eq('user_id', user.id)
      .is('left_at', null)),
    sc
      .from('profiles')
      .select('notifications_inbox_viewed_at, highlights_last_viewed_at')
      .eq('id', user.id)
      .maybeSingle(),
  ]);

  // The membership select is built by membershipSelect() (a runtime string),
  // so supabase-js cannot infer the row type; the rows are the same shape
  // they always were.
  let memberships: any[] | null = (membershipsResult.data as any[] | null);
  let mErr: any = membershipsResult.error; let leftOut = membershipsResult.leftOut;

  // Migration 0016 adds last_read_at to message_thread_members. If it hasn't
  // been applied yet (pg error 42703 = undefined column), fall back to a query
  // without it — every thread is treated as potentially unread.
  if (mErr && (mErr as any).code === '42703') {
    const fallback = await withoutBlockedSeats(sc, { userId: user.id, partly: true }, sc
      .from('message_thread_members')
      .select('thread_id')
      .eq('user_id', user.id)
      .is('left_at', null));
    leftOut = fallback.leftOut; if (fallback.error && !leftOut) {
      req.log.error({ err: fallback.error }, 'unread-counts membership query failed');
      sendError(res, seatErrorCode(fallback.error), fallback.error.message);
      return;
    }
    memberships = (fallback.data ?? []).map((r) => ({ ...r, last_read_at: null }));
    mErr = null;
  }

  if (mErr && !leftOut) { // a circle's chat that could not be checked costs the number of messages only, named in `degraded` below
    req.log.error({ err: mErr }, 'unread-counts membership query failed');
    sendError(res, seatErrorCode(mErr), mErr.message);
    return;
  }

  const inboxViewedAt: string | null = (profileResult.data as any)?.notifications_inbox_viewed_at ?? null;
  const highlightsViewedAt: string | null = (profileResult.data as any)?.highlights_last_viewed_at ?? null;

  // ── Message unread count ──────────────────────────────────────────────────
  const threadIds = (memberships ?? []).map((m: any) => m.thread_id as string);
  let messageCount = 0;

  if (threadIds.length > 0) {
    const readAtByThread: Record<string, string | null> = {};
    const visibleFromByThread: Record<string, string | null> = {};
    for (const m of memberships ?? []) {
      // last_read_at may be absent if migration 0016 is pending; default null
      readAtByThread[(m as any).thread_id] = (m as any).last_read_at ?? null;
      visibleFromByThread[(m as any).thread_id] = visibleFromOf(m as any, boundOn);
    }

    const { data: threads, error: tErr } = await readByIds(threadIds, (part) => sc
      .from('message_threads')
      .select('id, last_message_at')
      .in('id', part)
      .not('last_message_at', 'is', null));

    if (tErr) {
      req.log.error({ err: tErr }, 'unread-counts thread query failed');
      sendError(res, 'db_error', tErr.message);
      return;
    }

    const potentiallyUnreadThreadIds = (threads ?? [])
      .filter((t: any) => {
        const lastReadAt = readAtByThread[t.id];
        if (!lastReadAt) return true;
        return new Date(t.last_message_at) > new Date(lastReadAt);
      })
      .map((t: any) => t.id as string);

    if (potentiallyUnreadThreadIds.length > 0) {
      // Bounded and complete past db-max-rows: the newest-first page, then a direct read for any
      // thread a FULL page did not reach (services/telegraph/inboxReads.ts). Was range-less: cut at 1,000.
      const pageRead = await readRecentMessages(sc, potentiallyUnreadThreadIds, 'thread_id, sender_id, created_at');
      const lastMsgs = pageRead.ok ? pageRead.value.rows : null;
      const lmErr: any = pageRead.ok ? null : pageRead.error;
      const truncatedPage = pageRead.ok && pageRead.value.truncated;

      if (lmErr) {
        req.log.error({ err: lmErr }, 'unread-counts messages query failed');
        sendError(res, 'db_error', lmErr.message);
        return;
      }

      const lastMsgByThread: Record<string, any> = {};
      for (const m of lastMsgs ?? []) {
        // §14.3 window per thread (no-op while the flag is OFF). Q6 is passed so the badge and the preview agree on
        // one set; the count below skips the caller's own messages anyway — a person's own message is never unread.
        if (!withinWindow((m as any).created_at, visibleFromByThread[(m as any).thread_id] ?? null,
                          { senderId: (m as any).sender_id, viewerId: user.id })) continue;
        if (!lastMsgByThread[(m as any).thread_id]) lastMsgByThread[(m as any).thread_id] = m;
      }
      const missing = truncatedPage ? potentiallyUnreadThreadIds.filter((id) => !lastMsgByThread[id]) : [];
      const caught = await mapLimit(missing, INBOX_CATCHUP_CONCURRENCY, (threadId) => readNewestVisibleMessage(sc,
        { threadId, columns: 'thread_id, sender_id, created_at', viewerId: user.id, visibleFrom: visibleFromByThread[threadId] ?? null }));
      const caughtErr = caught.find((c) => !c.ok);
      if (caughtErr && !caughtErr.ok) { req.log.error({ err: caughtErr.error }, 'unread-counts catch-up read failed'); sendError(res, 'db_error', 'messages unreadable'); return; }
      caught.forEach((c, i) => { if (c.ok && c.value) lastMsgByThread[missing[i]!] = c.value; });

      for (const threadId of potentiallyUnreadThreadIds) {
        const lm = lastMsgByThread[threadId];
        if (!lm) continue;
        if ((lm as any).sender_id === user.id) continue;
        const lastReadAt = readAtByThread[threadId];
        if (!lastReadAt || new Date((lm as any).created_at) > new Date(lastReadAt)) {
          messageCount++;
        }
      }
    }
  }

  // ── Notification unread count ─────────────────────────────────────────────
  // Count pending inbox items created after the user last viewed the Inbox.
  // Covers: friend requests, circle invites, trip invites, message requests.
  function pendingSince(table: string, filterCol: string) {
    let q = (sc as any).from(table).select('id', { count: 'exact', head: true })
      .eq(filterCol, user.id).eq('status', 'pending');
    if (inboxViewedAt) q = q.gt('created_at', inboxViewedAt);
    return q as Promise<{ count: number | null; error: any }>;
  }

  let tiQ = (sc as any).from('trip_members').select('user_id', { count: 'exact', head: true })
    .eq('user_id', user.id).eq('role', 'invited');
  if (inboxViewedAt) tiQ = tiQ.gt('created_at', inboxViewedAt);

  // availability nudge count
  let anQ = (sc as any).from('availability_nudges')
    .select('id', { count: 'exact', head: true })
    .eq('recipient_id', user.id);
  if (inboxViewedAt) anQ = anQ.gt('created_at', inboxViewedAt);

  // Upcoming confirmed meetups where user RSVP'd going/maybe — runs in parallel
  const meetupCountPromise = (async (): Promise<number | null> => {
    const now = new Date().toISOString();
    // T344: an unreadable `meetups` used to report "no upcoming meetups", which
    // is a number a person acts on. It is logged and returned as UNKNOWN (null);
    // the field still says 0 for an older client, and `degraded` names it so a
    // newer one keeps what it last measured rather than drawing a false zero.
    // (TELEGRAPH lane 2026-10-03; it used to be reported as a plain zero.)
    const { data: mine, error: inviteErr } = await sc.from('meetup_invites').select('meetup_id').eq('user_id', user.id).in('status', ['going', 'maybe']);
    if (inviteErr) { req.log.warn({ err: inviteErr }, 'unread-counts: meetup invites unreadable — named in degraded'); return null; } if (!mine?.length) return 0;
    const { data: upcoming, error: upcomingErr } = await readByIds(mine.map((i: any) => i.meetup_id as string), (part) => sc
      .from('meetups').select('id, trip_id, circle_owner_id, creator_id').in('id', part)
      .eq('status', 'confirmed').gt('starts_at', now));
    if (upcomingErr) {
      req.log.warn({ err: upcomingErr }, 'unread-counts: meetups unreadable — badge under-reports');
      return null;
    }
    // As in GET /me/meetups: one of a trip counts only while the caller is on that trip, one of a circle only while they are in it.
    const rows = (upcoming ?? []) as Array<{ trip_id: string | null; circle_owner_id: string | null; creator_id: string | null }>;
    const people = await readMeetupTripPeople(sc, rows.map((m) => m.trip_id), [user.id]);
    if (!people.readable) {
      req.log.warn('unread-counts: trip membership unreadable — meetups named in degraded');
      return null;
    }
    const closed = await circleMeetupsClosedTo(sc, rows.map((m) => [m, user.id] as const)); if (!closed) { req.log.warn('unread-counts: blocks with circle owners unreadable — meetups named in degraded'); return null; }
    return rows.filter((m) => people.admits(m.trip_id, user.id) && !closed(m, user.id)).length;
  })();

  const [frResult, ciResult, tiResult, mrResult, anResult] = await Promise.all([
    pendingSince('friend_requests', 'recipient_id'),
    countPendingCircleInvites(sc, user.id, inboxViewedAt),
    tiQ as Promise<{ count: number | null; error: any }>,
    pendingSince('message_requests', 'recipient_id'),
    anQ as Promise<{ count: number | null; error: any }>,
  ]);

  const meetupsRaw = await meetupCountPromise.catch(() => null); const meetups = meetupsRaw ?? 0;

  // A count that could not be read is not a zero: it is left out of the sum AND named in `degraded`, so a client
  // can keep what it last measured instead of drawing a false "nothing new" (TELEGRAPH lane 2026-10-03).
  const countParts = [frResult, ciResult, tiResult, mrResult, anResult]; const degraded: string[] = leftOut ? ['messages'] : []; if (leftOut) req.log.warn({ leftOut: leftOut.length }, 'unread-counts: blocks unreadable — circle chats of others are not counted, messages named in degraded');
  if (countParts.some((r) => r.error || typeof r.count !== 'number')) { degraded.push('notifications'); req.log.warn({ errs: countParts.map((r) => r.error?.message ?? null) }, 'unread-counts: a notification count was unreadable — named in degraded'); }
  const notifCount = countParts.reduce((n, r) => n + (r.error ? 0 : (r.count ?? 0)), 0);
  if (meetupsRaw === null) degraded.push('meetups');

  // ── New highlights count ──────────────────────────────────────────────────
  // Count active highlights from users in the caller's circle that were posted
  // after the caller last opened the highlights viewer. Blocks are excluded.
  let newHighlights = 0;
  try {
    const now = new Date().toISOString();

    // 1. Get IDs of users blocked in either direction.
    //
    // FAIL-CLOSED, shape 2 (lib/exclusionSet.ts): the block set scopes ONE of
    // the four numbers this endpoint returns. `messages`, `notifications` and
    // `meetups` asked their own blocks and are already computed above, so the
    // narrow honest answer is to leave `newHighlights` at its 0 default rather
    // than 503 the whole badge endpoint. `isExcluded` returns true for every id
    // when the set is unreadable, so `circleIds` empties, the highlights count
    // is skipped, and the badge under-reports instead of surfacing a highlight
    // from someone the caller blocked. Previously `(x.data ?? [])` turned a
    // resolved DB error into an empty block set and the count included them.
    const blockSet = await readBlockExclusions(sc, user.id);
    if (!blockSet.ok) {
      req.log.warn(
        { reason: blockSet.reason },
        'unread-counts: block list unreadable — newHighlights reported as 0',
      ); degraded.push('newHighlights');
    }

    // 2. Get IDs of users in the caller's circle.
    // T344: same class as the block-set read above, same narrow answer — an
    // unreadable circle is reported as zero new highlights, and said so.
    const { data: circleRows, error: circleErr } = await sc
      .from('circle_memberships')
      .select('other_id')
      .eq('user_id', user.id);
    if (circleErr) {
      req.log.warn({ err: circleErr }, 'unread-counts: circle membership unreadable — newHighlights reported as 0'); degraded.push('newHighlights');
    }
    const circleIds = (circleRows ?? [])
      .map((r: any) => r.other_id as string)
      .filter((id: string) => !isExcluded(blockSet, id));

    if (circleIds.length > 0) {
      // 3. Count active highlights from circle members posted after last view.
      // The newest come with the number of all, in one query. Nothing new asks nothing more: the app polls this route.
      const q = (sc as any).from('highlights').select('id, owner_id, visibility, expires_at, deleted_at, archived_at', { count: 'exact' }).in('owner_id', circleIds)
        .in('visibility', ['public', 'travelers_nearby', 'circle_only'])
        .is('deleted_at', null).is('archived_at', null) // an archived one is in no list
        .or(`expires_at.is.null,expires_at.gt.${now}`) // census H98: NULL is a §4 PERMANENT Highlight (2975) and is live; `.gt` alone dropped it
        .order('created_at', { ascending: false }).limit(NEW_HIGHLIGHTS_LOOKED_AT);
      const { data: newest, count: hCount, error: hCountErr } = await (highlightsViewedAt ? q.gt('created_at', highlightsViewedAt) : q); // T344: the last unbound read in this block; its two neighbours above already log.

      // What the caller is not shown is taken off again (withheldHighlights, at the foot).
      const withheld = newest?.length ? await withheldHighlights(sc, user.id, newest, req.log) : { number: 0, whole: true };
      if (!withheld.whole) degraded.push('newHighlights');
      if (hCountErr) req.log.warn({ err: hCountErr }, 'unread-counts: highlights count unreadable — newHighlights reported as 0'); else newHighlights = Math.max(0, (hCount ?? 0) - withheld.number); if (hCountErr) degraded.push('newHighlights');
    }
  } catch (e) {
    req.log.warn({ err: e }, 'unread-counts newHighlights query failed — defaulting to 0'); degraded.push('newHighlights');
  }

  res.status(200).json({ messages: messageCount, notifications: notifCount, meetups, newHighlights, ...(degraded.length > 0 ? { degraded: [...new Set(degraded)] } : {}) });
});

/* ---------------------------------------------------------------------------
 * POST /api/me/messaging/inbox-viewed
 * ---------------------------------------------------------------------------
 * Records that the current user has viewed their Inbox by setting
 * profiles.notifications_inbox_viewed_at = now(). The unread-counts endpoint
 * uses this timestamp to compute the notification badge count.
 * (Renamed from /me/notifications/read-all, which shadowed the real
 * mark-all-read handler in notifications.ts.)
 */
router.post('/me/messaging/inbox-viewed', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  const now = new Date().toISOString();
  const { error } = await sc
    .from('profiles')
    .update({ notifications_inbox_viewed_at: now })
    .eq('id', user.id);

  if (error) {
    req.log.error({ err: error }, 'mark notifications read failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  res.status(200).json({ ok: true, viewedAt: now });
});

/* ---------------------------------------------------------------------------
 * POST /api/me/highlights/mark-viewed
 * ---------------------------------------------------------------------------
 * Records that the current user has opened the highlights viewer by setting
 * profiles.highlights_last_viewed_at = now(). The unread-counts endpoint
 * uses this timestamp to compute the newHighlights badge count.
 */
router.post('/me/highlights/mark-viewed', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  const now = new Date().toISOString();
  const { error } = await sc
    .from('profiles')
    .update({ highlights_last_viewed_at: now })
    .eq('id', user.id);

  if (error) {
    req.log.error({ err: error }, 'mark highlights viewed failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  res.status(200).json({ ok: true, viewedAt: now });
});

/* ---------------------------------------------------------------------------
 * POST /api/threads/:threadId/read
 * ---------------------------------------------------------------------------
 * Marks the thread as read for the current user, up to a THRESHOLD the server
 * can check. Idempotent — safe to call on every thread open.
 *
 * ── §7.2 / census T70: `now()` IS NOT A THRESHOLD ───────────────────────────
 * This handler used to write `last_read_at = new Date()` for any authenticated
 * caller, with no membership check at all. T70's verdict quoted that line
 * directly — *"seen is whatever the client asserts"* — and §21.5 recorded it as
 * the ONE half of the row still open after `POST /threads/:id/seen` was built:
 *
 *   > "while both paths exist, seen is still whatever the client asserts on the
 *   > one that is wired into the app."
 *
 * This is the path the app calls (`markThreadRead`). Three things were wrong
 * with a clock reading, and they are different from each other:
 *
 *  1. It claims the caller saw messages that DO NOT EXIST. `now()` is later
 *     than every message in the thread, so the marker asserts a position past
 *     the end of the conversation. Every consumer of the marker — the unread
 *     count, the group "seen by" row — reads it as a fact about messages.
 *  2. It ignores §14.3. A member added yesterday, whose window starts
 *     yesterday, was marked as having read a month of history they cannot load.
 *  3. It answered `{ ok: true }` to a stranger. The update matched zero rows,
 *     so nothing was written — but the caller was told it was, and the thread
 *     got a `read.updated` broadcast naming a person who is not in it.
 *
 * The threshold is now the newest NON-DELETED message inside the caller's own
 * §14.3 window, which is the only value whose existence the server can verify,
 * and it NEVER moves backwards. Those are `routes/telegraphLifecycle.ts`'s two
 * rules, taken from there rather than invented here, so the two paths cannot
 * disagree about what "seen" means.
 *
 * "Active foreground conversation" is T71 and remains unanswerable: the server
 * cannot observe foreground and nothing here pretends to.
 *
 * Every read binds its error. An unreadable membership is not a non-member and
 * an unreadable `messages` is not an empty conversation — §20.7.
 */
router.post('/threads/:threadId/read', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { threadId } = req.params;
  if (!isUuid(threadId)) { sendError(res, 'invalid_payload', 'Invalid thread id'); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  const boundOn = await historyBoundEnabled(sc);

  const { data: membership, error: membershipErr } = await withoutBlockedSeats(sc, { threadId, userId: user.id }, sc
    .from('message_thread_members')
    .select(membershipSelect('user_id, left_at, last_read_at', boundOn))
    .eq('thread_id', threadId)
    .eq('user_id', user.id)
    .maybeSingle());

  if (membershipErr) { refuseUnreadableAccess(req, res, 'message_thread_members', { err: membershipErr, threadId, userId: user.id }); return; }
  if (!membership) { sendError(res, 'forbidden', 'Not a member of this thread'); return; }
  if ((membership as any).left_at !== null) { sendError(res, 'forbidden', 'You no longer have access to this thread'); return; }

  const visibleFrom = visibleFromOf(membership as any, boundOn);
  const previous = ((membership as any).last_read_at ?? null) as string | null;

  // The threshold: the newest message this member is entitled to have loaded.
  let newestQuery = sc
    .from('messages')
    .select('id, sender_id, created_at')
    .eq('thread_id', threadId)
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(1);
  // Q6 in the QUERY, not only in a filter: this read has no JavaScript window
  // check at all — it takes the newest row and trusts the bound. Left as a
  // plain `.gte`, a rejoined member whose only visible message is one they sent
  // themselves would be told `nothing_visible_to_mark` for a conversation they
  // can see. The threshold can only move FORWARD (the caller compares it
  // against `last_read_at` below), so admitting older own rows cannot rewind a
  // marker.
  newestQuery = applyHistoryWindow(newestQuery, visibleFrom, user.id);
  const { data: newestRows, error: newestErr } = await newestQuery;

  // An unreadable `messages` must NOT collapse to "there is nothing to mark
  // read" — that is silent, and the caller is told `ok: true` for a read that
  // never happened.
  if (newestErr) {
    req.log.error({ err: newestErr, threadId, userId: user.id },
      'read marker: messages read failed — refusing rather than reporting an empty conversation');
    sendError(res, 'degraded_unavailable', 'We could not update your place in this conversation right now. Please try again shortly.');
    return;
  }

  // The second layer for the threshold read. A row of the caller's own with a
  // damaged `created_at` must not become the marker; `withinWindow` refuses it
  // before the Q6 exception is consulted, and `Number.isNaN` below is the
  // belt-and-braces the route already had.
  const newestWindowed = ((newestRows ?? []) as any[]).filter((m) =>
    withinWindow(m.created_at, visibleFrom, { senderId: m.sender_id, viewerId: user.id }));
  const threshold = (newestWindowed[0] as any)?.created_at as string | undefined;
  if (!threshold) {
    res.status(200).json({ ok: true, threadId, lastReadAt: previous, advanced: false, reason: 'nothing_visible_to_mark' });
    return;
  }

  const thresholdMs = Date.parse(String(threshold));
  const previousMs = previous ? Date.parse(previous) : null;
  if (Number.isNaN(thresholdMs)) {
    req.log.error({ threadId, threshold }, 'read marker: unparseable message timestamp — leaving the marker alone');
    res.status(200).json({ ok: true, threadId, lastReadAt: previous, advanced: false, reason: 'nothing_visible_to_mark' });
    return;
  }
  if (previousMs !== null && !Number.isNaN(previousMs) && previousMs >= thresholdMs) {
    res.status(200).json({ ok: true, threadId, lastReadAt: previous, advanced: false, reason: 'already_past_this_message' });
    return;
  }

  const { error } = await sc
    .from('message_thread_members')
    .update({ last_read_at: threshold })
    .eq('thread_id', threadId)
    .eq('user_id', user.id);

  if (error) {
    req.log.error({ err: error }, 'mark thread read failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  res.status(200).json({ ok: true, threadId, lastReadAt: threshold, advanced: true });

  // Realtime: let other members update read receipts for this user. The
  // THRESHOLD is broadcast, not the wall clock — a receipt that named `now()`
  // told every other member the caller had read past the end of the thread.
  void publishToThread(
    sc,
    threadId,
    { type: 'read.updated', payload: { userId: user.id, lastReadAt: threshold } },
    { excludeUserId: user.id },
  );
});

/* ---------------------------------------------------------------------------
 * POST /api/threads/:threadId/e2ee
 * ---------------------------------------------------------------------------
 * Mark a 1:1 thread end-to-end encrypted.
 *
 * ORDERING IS ENFORCED HERE, NOT TRUSTED.
 *
 * An MLS Welcome must already exist in the thread before it can be flagged.
 * The send handler refuses a plaintext body on an E2EE thread, and the Welcome
 * IS a plaintext system message — so flipping the flag first makes the Welcome
 * permanently undeliverable and strands a thread that nobody, including its
 * members, can ever read.
 *
 * The client sequences this correctly, but the client is not the only possible
 * caller and a retry or a crash between steps could invert it. Checking the
 * precondition server-side makes the wrong order impossible rather than merely
 * tested.
 *
 * Idempotent, direct threads only, members only. Never un-sets the flag: going
 * back to plaintext on a thread users were shown a lock on is not a transition
 * this endpoint should be able to make.
 */
router.post('/threads/:threadId/e2ee', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { threadId } = req.params;
  if (!isUuid(threadId)) { sendError(res, 'invalid_payload', 'Invalid thread id'); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  // Membership — thread access is gated only by message_thread_members.
  // `.is('left_at', null)` is load-bearing, not decoration. Leaving a thread KEEPS
  // the row and stamps left_at (see the leave handler below), so a read that matches
  // only on (thread_id, user_id) matches a departed member too and hands them a
  // state change in a thread they walked out of. RLS does not catch this: 2402's
  // mtm_select admits `auth.uid() = user_id` whatever left_at says, and this path
  // reads through a client that bypasses RLS anyway.
  const { data: member, error: memberErr } = await withoutBlockedSeats(sc, { threadId, userId: user.id }, sc
    .from('message_thread_members')
    .select('user_id')
    .eq('thread_id', threadId)
    .eq('user_id', user.id)
    .is('left_at', null)
    .maybeSingle());

  // T344/T363, §17.8. supabase-js RESOLVES on a database failure, so a dropped
  // error arrived here as `data: null` — indistinguishable from a caller who is not a member — and
  // this route answered a confident 404. A 404 is the one refusal a caller acts
  // on by GIVING UP; an outage is not a deletion. `degraded_unavailable` is this
  // codebase's own code for "the check was NOT PERFORMED" and the only code
  // marked retryable (lib/http.ts RETRYABLE_CODES). A genuinely absent membership
  // still gets the 404 it deserves, one line below.
  if (memberErr) {
    req.log.error({ err: memberErr, threadId, userId: user.id },
      'message_thread_members read failed — refusing rather than reporting the thread as nonexistent');
    sendError(res, 'degraded_unavailable', 'We could not open this conversation right now. Please try again shortly.');
    return;
  }
  if (!member) { sendError(res, 'not_found', 'Thread not found'); return; }

  const { data: thread, error: threadErr } = await sc
    .from('message_threads')
    .select('id, thread_type, is_e2ee')
    .eq('id', threadId)
    .maybeSingle();

  // T344/T363, §17.8. supabase-js RESOLVES on a database failure, so a dropped
  // error arrived here as `data: null` — indistinguishable from a thread that does not exist — and
  // this route answered a confident 404. A 404 is the one refusal a caller acts
  // on by GIVING UP; an outage is not a deletion. `degraded_unavailable` is this
  // codebase's own code for "the check was NOT PERFORMED" and the only code
  // marked retryable (lib/http.ts RETRYABLE_CODES). A genuinely absent thread
  // still gets the 404 it deserves, one line below.
  if (threadErr) {
    req.log.error({ err: threadErr, threadId },
      'message_threads read failed — refusing rather than reporting the thread as nonexistent');
    sendError(res, 'degraded_unavailable', 'We could not open this conversation right now. Please try again shortly.');
    return;
  }
  if (!thread) { sendError(res, 'not_found', 'Thread not found'); return; }

  // Already encrypted — idempotent success so a retry is safe.
  if ((thread as any).is_e2ee === true) {
    res.status(200).json({ ok: true, threadId, isE2ee: true });
    return;
  }

  if ((thread as any).thread_type !== 'direct') {
    sendError(res, 'invalid_payload', 'Only 1:1 threads can be end-to-end encrypted');
    return;
  }

  // THE PRECONDITION. No Welcome, no flag.
  const { data: welcome, error: welcomeErr } = await sc
    .from('messages')
    .select('id')
    .eq('thread_id', threadId)
    .eq('msg_type', 'system')
    .eq('subtype', 'e2ee_welcome')
    .limit(1)
    .maybeSingle();

  // §20.7. This precondition exists to stop a thread being stranded — the flag
  // is never un-set, so flipping it before the Welcome lands makes the thread
  // permanently unreadable. An unreadable `messages` used to ASSERT that the
  // Welcome had not been delivered, refusing a person's own key exchange on
  // evidence nobody has. Refusing retryably keeps the ordering guarantee and
  // stops claiming to know why.
  if (welcomeErr) { refuseUnreadableAccess(req, res, 'messages', { err: welcomeErr, threadId, userId: user.id }); return; }
  if (!welcome) {
    sendError(
      res,
      'invalid_payload',
      'Cannot enable encryption before the key-exchange message has been delivered',
    );
    return;
  }

  const { error } = await sc
    .from('message_threads')
    .update({ is_e2ee: true })
    .eq('id', threadId);

  if (error) {
    req.log.error({ err: error }, 'mark thread e2ee failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  res.status(200).json({ ok: true, threadId, isE2ee: true });
});

/* ---------------------------------------------------------------------------
 * GET /api/me/threads
 * ---------------------------------------------------------------------------
 */
router.get('/me/threads', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  // Telegraph §14.3: the inbox preview and unread count are reads of message
  // history too, so they honour the same per-membership bound as the thread
  // read (2400 and the mandatory 4329 trip return floor).
  const boundOn = await historyBoundEnabled(client);

  const { data: memberships, error: mErr, leftOut } = await withoutBlockedSeats(client, { userId: user.id, partly: true }, client
    .from('message_thread_members')
    .select(membershipSelect('thread_id, muted_at, archived_at, left_at, last_read_at', boundOn))
    .eq('user_id', user.id)
    .is('left_at', null));

  if (mErr) {
    req.log.error({ err: mErr }, 'thread membership query failed');
    sendError(res, seatErrorCode(mErr), mErr.message);
    return;
  }

  const threadIds = (memberships ?? []).map((m: any) => m.thread_id);
  if (threadIds.length === 0) {
    res.status(200).json({ threads: [] });
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  // Bounded and complete past PostgREST's db-max-rows (services/telegraph/inboxReads.ts): these
  // three reads were range-less, so past 1,000 rows a thread's preview, its unread count and its
  // other person silently fell off. Threads are read in id chunks and re-sorted (activity first),
  // messages as bounded newest-first pages that state their own truncation (caught up below),
  // and the roster paged to the end. A failure in any of them is still the refusal below.
  const [threadsRes, lastMsgRes, allMembersRes] = await Promise.all([
    selectByIdsChunked(
      sc, 'message_threads',
      'id, thread_type, trip_id, circle_owner_id, title, created_at, updated_at, last_message_at, status, is_e2ee',
      'id', threadIds,
    ).then((r) => asSupabaseResult(r.ok ? { ok: true as const, value: sortByActivityDesc(r.value) } : r)),

    readRecentMessages(
      sc, threadIds,
      'id, thread_id, body, content_ref, sender_id, created_at, deleted_at, original_language, msg_type, subtype',
    ).then(asPageResult),

    readRosterPaged(sc, threadIds).then(asSupabaseResult),
  ]);

  /*
    Telegraph §30A / census T344, T363, T438: "schema/permission failures must
    never be swallowed into plausible empty inboxes."

    THESE THREE READS ARE THE WORST INSTANCE OF THAT CLASS IN THE FILE and the
    census did not name them — it named four `const { data: x } = await` reads,
    and the ratchet that measures the defect
    (test/telegraphRlsAuthorizationMatrix.test.ts, LDB-05) counts that exact
    destructuring shape, which `threadsRes.data` is not. supabase-js RESOLVES
    on a database error, so before this change `threadsRes.data ?? []` turned
    an unreadable `message_threads` into AN INBOX WITH NO CONVERSATIONS, and an
    unreadable `messages` into every thread reporting zero unread. Both are
    indistinguishable from the truth and both are wrong.

    A refusal is not a plausible empty state, so all three refuse. These are the
    inbox's own core tables read through the service client; if one is
    unreadable the endpoint cannot build an inbox, and saying so is the only
    honest answer available.
  */
  for (const [label, r] of [
    ['message_threads', threadsRes],
    ['messages', lastMsgRes],
    ['message_thread_members', allMembersRes],
  ] as const) {
    const e = (r as any).error;
    if (e) {
      req.log.error({ err: e, table: label }, 'me/threads: inbox read failed — refusing rather than reporting an empty inbox');
      sendError(res, 'db_error', e.message ?? `${label} unreadable`);
      return;
    }
  }

  // Universal display-name rule: member names show only when opted in.
  // Profiles are fetched as a separate batched query (not an embedded FK
  // join) so a schema/alias drift on the join can't silently return every
  // member with no profile at all — it surfaces as a hard fetch error for the
  // offending profile ids instead. That sentence described an INTENT rather
  // than the code until census T344 was executed: the error was destructured
  // away, and a drift really did return every member with no profile. It is
  // now the refusal the comment always claimed.
  const circleTitles: Record<string, string> = {}; { // owner id → the title of their circle's chat, by the rule of the conversation header
    const memberRows = ((allMembersRes as any).data ?? []) as any[]; const circleOwnerIds = ((threadsRes.data ?? []) as any[]).filter((t) => t.thread_type === 'circle').map((t) => t.circle_owner_id);
    const memberUserIds = Array.from(new Set([...memberRows.map((m: any) => m.user_id), ...circleOwnerIds].filter(Boolean))); // an owner is read with the members, seated or not
    let profilesById: Record<string, any> = {};
    if (memberUserIds.length > 0) {
      const profileRead = await selectByIdsChunked(sc, 'profiles', PROFILE_PUBLIC, 'id', memberUserIds);
      // In id chunks: one `.in()` over every member of every thread was cut at 1,000 profiles.
      const profileRows = profileRead.ok ? profileRead.value : null;
      const profileErr: any = profileRead.ok ? null : profileRead.error;
      if (profileErr) {
        req.log.error({ err: profileErr }, 'me/threads: member profiles unreadable — refusing rather than returning an anonymous inbox');
        sendError(res, 'db_error', profileErr.message);
        return;
      }
      for (const p of (profileRows ?? []) as any[]) profilesById[p.id] = p;
    }
    const allowedMemberNames = await nameVisibilitySetChunked(sc, memberUserIds); const acrossBlocks = await identityWithheldAcrossBlocks(sc, user.id, memberUserIds); if (acrossBlocks.unreadable) req.log.warn('me/threads: block state unreadable — every other member is shown without a handle, name or avatar (census-telegraph §45d.3)');
    for (const m of memberRows) {
      const p = profilesById[m.user_id];
      m.profile = p ? (acrossBlocks.withhold(m.user_id) ? { id: p.id } : sanitizeIdentity(p, allowedMemberNames, user.id)) : null; // a block either way: the id stays, the identity does not
    } for (const id of circleOwnerIds) if (profilesById[id] && !acrossBlocks.withhold(id)) circleTitles[id] = circleTitleFor(profilesById[id], allowedMemberNames, user.id);
  }

  // §14.3 window per thread: a message created before the caller's
  // visible_from_at for that thread is not the caller's to preview or count.
  // Applied once here so the preview (lastMsgByThread) and the unread count
  // (msgsByThread, below) agree. No-op while the flag is OFF (visibleFrom null).
  const visibleFromByThread: Record<string, string | null> = {};
  for (const m of memberships ?? []) {
    visibleFromByThread[(m as any).thread_id] = visibleFromOf(m as any, boundOn);
  }
  // Q6: the caller's OWN earlier messages are theirs to preview — sender-scoped, so never ANOTHER sender's pre-window row.
  const windowedMsgs = ((lastMsgRes.data ?? []) as any[]).filter((m) =>
    withinWindow(m.created_at, visibleFromByThread[m.thread_id] ?? null, { senderId: m.sender_id, viewerId: user.id }));
  // Last message per thread — from the page, then (for a FULL page) read directly for the threads it did not reach,
  // with an exact unread count wherever a thread's unread set reaches past the page's cutoff.
  const lastMsgByThread: Record<string, any> = {};
  for (const m of windowedMsgs) if (!lastMsgByThread[m.thread_id]) lastMsgByThread[m.thread_id] = m;
  const catchUp = await catchUpInbox(sc, {
    page: (lastMsgRes as any).page, threadIds, viewerId: user.id, visibleFromByThread, lastMsgByThread,
    columns: 'id, thread_id, body, content_ref, sender_id, created_at, deleted_at, original_language, msg_type, subtype',
    lastReadByThread: Object.fromEntries((memberships ?? []).map((m: any) => [m.thread_id, m.last_read_at ?? null])),
    lastMessageAtByThread: Object.fromEntries(((threadsRes.data ?? []) as any[]).map((t) => [t.id, t.last_message_at ?? null])) });
  if (!catchUp.ok) { req.log.error({ err: catchUp.error }, 'me/threads: catch-up read failed — refusing rather than showing a thread empty or read');
    sendError(res, 'db_error', (catchUp.error as any)?.message ?? 'messages unreadable'); return; }
  { const wl = await withholdLocationAcrossBlocks(sc, user.id, Object.values(lastMsgByThread)); for (const r of wl.rows) lastMsgByThread[(r as any).thread_id] = r; for (const [tid, r] of Object.entries(lastMsgByThread)) { const w = withheldCardBody(r); if (w !== null) lastMsgByThread[tid] = { ...r, body: w, shared_card: true }; } } // census-telegraph T448: a shared card's preview carries nothing from its source (the client labels it by kind) — PR-TREL-5: the inbox preview of a location across a block is the placeholder
  for (const row of await negotiateStoredMessageRows(sc, Object.values(lastMsgByThread), req.headers)) lastMsgByThread[row.thread_id] = row;
  // Fetch translations for last messages (for recipient preview).
  const lastMsgIds = Object.values(lastMsgByThread)
    .filter((m) => m.sender_id !== user.id && !isLocationWithheld(m))
    .map((m) => m.id)
    .filter(Boolean);

  let translationsByMsgId: Record<string, any> = {};
  /*
    T344/T363/T438, the secondary half. An unreadable `message_translations` is
    NOT grounds to refuse the whole inbox — the conversations are real and the
    caller can still use them — but it must not silently look like "nothing
    needed translating" either. The preview then carries
    `previewTranslationStatus: 'failed'`, which is the SAME vocabulary the
    per-message path already uses for a translation that did not happen, so the
    client has one thing to render rather than two.
  */
  let previewTranslationsDegraded = false;
  if (lastMsgIds.length > 0) {
    const { data: tRows, error: tErr } = await readByIds(lastMsgIds, (part) => sc
      .from('message_translations')
      .select('message_id, translated_body, status, source_language, target_language') // §18.2 T242: the full row buildDisplayFields reads; never `confidence` (2991 is applied nowhere)
      .in('message_id', part)
      .eq('recipient_id', user.id));

    if (tErr) {
      previewTranslationsDegraded = true;
      req.log.warn({ err: tErr }, 'me/threads: preview translations unreadable — previews marked failed, not silently original');
    }
    for (const t of tRows ?? []) {
      translationsByMsgId[(t as any).message_id] = t;
    }
  }

  const membersByThread: Record<string, any[]> = {};
  for (const m of (allMembersRes.data ?? []) as any[]) {
    if (m.user_id === user.id) continue;
    if (!membersByThread[m.thread_id]) membersByThread[m.thread_id] = [];
    const p = m.profile ?? {};
    membersByThread[m.thread_id].push({
      id: p.id,
      handle: resolveHandle(p),
      name: p.display_name ?? p.name ?? p.full_name ?? null,
      avatarUrl: p.avatar_url ?? null,
    });
  }

  const membershipMap: Record<string, any> = {};
  for (const m of memberships ?? []) membershipMap[(m as any).thread_id] = m;

  // Group all messages by thread for unread counts (inside the §14.3 window).
  const msgsByThread: Record<string, any[]> = {};
  for (const m of windowedMsgs) {
    if (!msgsByThread[m.thread_id]) msgsByThread[m.thread_id] = [];
    msgsByThread[m.thread_id].push(m);
  }

  // Fetch trip cities for trip-type threads.
  const tripIds = (threadsRes.data ?? [])
    .filter((t: any) => t.thread_type === 'trip' && t.trip_id)
    .map((t: any) => t.trip_id as string);

  const tripCityMap: Record<string, string | null> = {};
  // T344: `undefined` (omitted from JSON) means "not known", which is a
  // different statement from `null` ("this trip has no city") and must stay
  // different on the wire — the same rule `needsActionCount` follows below.
  let tripCityDegraded = false;
  if (tripIds.length > 0) {
    const { data: tripRows, error: tripErr } = await readByIds(tripIds, (part) => sc
      .from('trips')
      .select('id, destination_city')
      .in('id', part));
    if (tripErr) {
      tripCityDegraded = true;
      req.log.warn({ err: tripErr }, 'me/threads: trip context unreadable — omitting tripCity rather than reporting none');
    }
    for (const tr of tripRows ?? []) {
      tripCityMap[(tr as any).id] = (tr as any).destination_city ?? null;
    }
  }

  // Fetch bookingId for rent_buddy_booking threads so inbox can pass contextId on navigation
  const rentBuddyThreadIds = (threadsRes.data ?? [])
    .filter((t: any) => t.thread_type === 'rent_buddy_booking')
    .map((t: any) => t.id as string);

  const bookingIdByThread: Record<string, string> = {};
  let bookingIdDegraded = false;
  if (rentBuddyThreadIds.length > 0) {
    const { data: bookingRows, error: bookingErr } = await readByIds(rentBuddyThreadIds, (part) => sc
      .from('rent_buddy_bookings')
      .select('id, telegraph_thread_id')
      .in('telegraph_thread_id', part));
    if (bookingErr) {
      bookingIdDegraded = true;
      req.log.warn({ err: bookingErr }, 'me/threads: booking context unreadable — omitting bookingId rather than reporting none');
    }
    for (const bk of bookingRows ?? []) {
      if ((bk as any).telegraph_thread_id) {
        bookingIdByThread[(bk as any).telegraph_thread_id] = (bk as any).id;
      }
    }
  }

  // Telegraph §19's inbox line is "12 unread · 1 needs action". The unread half
  // is below; this is the other half, and it is deliberately NOT derived from
  // messages: it counts meetups in these threads that are waiting on an answer
  // from the caller (a pending RSVP, or a time poll they have not voted in).
  // A failed read comes back `degraded`, and the field is then OMITTED rather
  // than sent as 0 — see the header of needsAction.ts for why zero is the one
  // answer that must never be guessed here.
  const needsAction = await resolveNeedsAction(sc, { viewerId: user.id, threadIds });
  if (needsAction.degraded) {
    req.log.warn({ userId: user.id }, 'me/threads: needs-action inputs unreadable — omitting the count rather than reporting zero');
  }

  const threads = (threadsRes.data ?? []).map((t: any) => {
    const lm = lastMsgByThread[t.id];
    const mem = membershipMap[t.id] ?? {};
    const lastReadAt: string | null = mem.last_read_at ?? null;

    // Unread count: messages newer than last_read_at not sent by the user.
    const threadMsgs = msgsByThread[t.id] ?? [];
    let unreadCount = catchUp.value.exactUnread[t.id] ?? 0; // exact, read directly, where the page could not answer
    if (catchUp.value.exactUnread[t.id] !== undefined) { /* see catchUpInbox */ } else if (lastReadAt) {
      const lastReadTs = new Date(lastReadAt).getTime();
      unreadCount = threadMsgs.filter(
        (m) => m.sender_id !== user.id && new Date(m.created_at).getTime() > lastReadTs
      ).length;
    } else {
      unreadCount = threadMsgs.filter((m) => m.sender_id !== user.id).length;
    }

    let lastMessagePreview: any = null;
    if (lm) {
      const tRow = lm.sender_id !== user.id && !isSharedCardRow(lm) && !lm.shared_card && !lm.structured_fallback ? translationsByMsgId[lm.id] : undefined; /* T448: never a card's translated snapshot; unsupported schemas also carry only their fallback. */
      const display = buildDisplayFields( // decides exactly as the thread reader does, from the same row and the same helper
        { body: lm.body ?? null, deleted: false, senderId: lm.sender_id },
        user.id,
        tRow ? { source_language: tRow.source_language, target_language: tRow.target_language, translated_body: tRow.translated_body, status: tRow.status } : null,
      ); // no `confidence` is read or passed: the helper treats "no reading" as not-high, so a translated preview shows its original
      const displayBody = (display.displayBody ?? lm.body ?? '').slice(0, 80);
      lastMessagePreview = {
        body: lm.body?.slice(0, 80) ?? '',
        displayBody,
        senderId: lm.sender_id,
        createdAt: lm.created_at,
        msgType: lm.msg_type ?? 'text',
        subtype: lm.subtype ?? null, translated: display.translated, showOriginalAlongside: display.showOriginalAlongside, // §18.2 T242
        // T344: present ONLY when the translations table could not be read, so
        // an untranslated preview is a stated failure rather than a silent one.
        // Omitted in the normal case — a field that is always there says
        // nothing.
        ...(previewTranslationsDegraded && lm.sender_id !== user.id
          ? { previewTranslationStatus: 'failed' as const }
          : {}),
      };
    }

    const isAiLastMessage = lm?.msg_type === 'ai_recommendation';
    const tripCity = t.thread_type === 'trip' && t.trip_id ? (tripCityMap[t.trip_id] ?? null) : null;

    return {
      id: t.id,
      threadType: (t.thread_type ?? 'direct') as 'direct' | 'trip' | 'circle' | 'group' | 'rent_buddy_booking',
      isE2ee: t.is_e2ee === true,
      tripId: t.trip_id ?? null,
      circleOwnerId: t.circle_owner_id ?? null,
      title: t.thread_type === 'circle' ? (circleTitles[t.circle_owner_id] ?? null) : (t.title ?? null), // never a circle's stored title: it can hold an older or a hidden name
      status: t.status,
      lastMessageAt: t.last_message_at ?? null,
      createdAt: t.created_at,
      mutedAt: mem.muted_at ?? null,
      archivedAt: mem.archived_at ?? null,
      otherMembers: membersByThread[t.id] ?? [],
      lastMessagePreview,
      unreadCount,
      // undefined (omitted from JSON) means "not known", which is a different
      // statement from 0 and must stay different on the wire.
      needsActionCount: needsAction.degraded ? undefined : (needsAction.byThread.get(t.id)?.count ?? 0),
      needsActionReasons: needsAction.degraded ? undefined : (needsAction.byThread.get(t.id)?.reasons ?? []),
      tripCity: tripCityDegraded ? undefined : tripCity,
      isAiLastMessage,
      bookingId: bookingIdDegraded ? undefined : (bookingIdByThread[t.id] ?? null),
    };
  });

  if (leftOut) req.log.warn({ leftOut: leftOut.length }, 'me/threads: blocks unreadable — circle chats of others are left out and named in degraded'); res.status(200).json({ threads, ...(leftOut ? { degraded: ['circle_chats'] } : {}) });
});

/* ---------------------------------------------------------------------------
 * GET /api/threads/:threadId/messages
 * ---------------------------------------------------------------------------
 * Thread members only. Paginated. Extended with translation display fields.
 */
router.get('/threads/:threadId/messages', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { threadId } = req.params;
  if (!isUuid(threadId)) { sendError(res, 'invalid_payload', 'Invalid thread id'); return; }
  // census-telegraph T233/T376 (§17.2, migration 3654, flags seeded FALSE): `afterSequence=N` pages the conversation forward from the caller's last acknowledged sequence; `withSequence=1` labels an ordinary page with sequences so the client has a cursor. Absent params or flags OFF ⇒ null, and the route below is the one it always was. Over budget / shed ⇒ 429 + Retry-After.
  const seqRead = await openSequenceRead(client, user.id, req.query as Record<string, unknown>); if (seqRead && !seqRead.ok) { if (seqRead.retryAfterMs !== null) res.setHeader('Retry-After', String(Math.max(1, Math.ceil(seqRead.retryAfterMs / 1000)))); sendError(res, seqRead.code, seqRead.message); return; } const resumeAfter = seqRead?.ok ? seqRead.afterSequence : null; if (seqRead?.ok) { res.on('finish', seqRead.release); res.on('close', seqRead.release); }

  // Telegraph §14.3 / §26: "New member reads pre-membership history without
  // policy → DENY". The bound lives on the caller's OWN membership row
  // (visible_from_at with the general switch on, trip_return_from_at
  // otherwise). Both are applied in the paginated query, including after
  // a flag rollback.
  const boundOn = await historyBoundEnabled(client);
  const canonicalSequence = await sequenceStateEnabled(client);
  const beforeSequence = parseSequenceCursor(req.query.beforeSequence);
  if (req.query.beforeSequence !== undefined && beforeSequence === null) { sendError(res, "invalid_payload", "Invalid message cursor"); return; }

  const { data: membership, error: membershipErr } = await withoutBlockedSeats(client, { threadId, userId: user.id }, client
    .from('message_thread_members')
    .select(membershipSelect(canonicalSequence ? 'user_id, left_at, visible_from_sequence, visible_until_sequence' : 'user_id, left_at', boundOn))
    .eq('thread_id', threadId)
    .eq('user_id', user.id)
    .is('left_at', null)
    .maybeSingle());

  if (membershipErr) { refuseUnreadableAccess(req, res, 'message_thread_members', { err: membershipErr, threadId, userId: user.id }); return; }
  if (!membership) { if (resumeAfter !== null) { sendError(res, 'not_found', 'Conversation not found'); return; } sendError(res, 'forbidden', 'Not a member of this thread'); return; } // T233: a resume answers a foreign, unknown or left thread with ONE uniform 404
  if ((membership as any).left_at !== null) { sendError(res, 'forbidden', 'You no longer have access to this thread'); return; }
  if (req.query.accessOnly === '1') { res.set('Cache-Control', 'private, no-store').json({ active: true }); return; }
  const visibleFrom = visibleFromOf(membership as any, boundOn);
  // Capture primitives before the page is read. The revision lets a mounted client
  // distinguish a changed history window from an ordinary, incomplete page.
  const revisionFor = (floor: string | null, member: import('../services/telegraph/sequenceState.js').SequenceMembership) =>
    createHash('sha256').update(JSON.stringify([user.id, threadId, floor, canonicalSequence,
      canonicalSequence ? member.visible_from_sequence : null,
      canonicalSequence ? member.visible_until_sequence : null])).digest('hex');
  const historyRevision = revisionFor(visibleFrom, membership as any);

  const before = req.query.before as string | undefined;
  const requestedLimit = Number(req.query.limit ?? 50);
  const limit = Number.isSafeInteger(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, 100) : 50;

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  // Telegraph §22 stranger-media input: a trip or circle roster is itself the
  // acceptance, so the thread's own type decides whether the social graph has
  // to be consulted at all. An unreadable thread row leaves `thread_type`
  // undefined, which the resolver reads as 'direct' — the side that shields.
  const { data: threadMetaForShield, error: threadMetaShieldErr } = await sc
    .from('message_threads')
    .select('thread_type')
    .eq('id', threadId)
    .maybeSingle();
  if (threadMetaShieldErr) {
    req.log.warn({ err: threadMetaShieldErr, threadId },
      'thread type unreadable — stranger-media shielding will treat this thread as direct');
  }

  const threadRows = (): any => seqRead?.ok || canonicalSequence
    ? sc.from('messages').select(`id, thread_id, sender_id, body, ciphertext, deleted_at, created_at, edited_at, original_language, msg_type, subtype, content_ref, media_url, media_type, media_thumbnail_url, media_duration_seconds, sequence, client_message_id, profile:profiles!messages_sender_id_fkey(${PROFILE_PUBLIC})`).eq('thread_id', threadId) // T233: the same columns plus the sequence (2810), only with the capability ON
    : sc
    .from('messages')
    .select(`id, thread_id, sender_id, body, ciphertext, deleted_at, created_at, edited_at, original_language, msg_type, subtype, content_ref, media_url, media_type, media_thumbnail_url, media_duration_seconds, profile:profiles!messages_sender_id_fkey(${PROFILE_PUBLIC})`)
    .eq('thread_id', threadId); const bySequence = canonicalSequence && (beforeSequence !== null || (!before && (req.query.withSequence === '1' || req.query.withSequence === 'true'))), byTime = resumeAfter === null && !bySequence; let query = threadRows(); // two messages can share a time, never a sequence. An app that names only a time goes back by time, also while the sequence switch is on
  if (resumeAfter !== null) query = query.gt('sequence', resumeAfter).order('sequence', { ascending: true }).limit(RESUME_PAGE_MAX + 1); // T233: forward from the cursor, oldest first; one extra row says whether there is more
  else query = query.order(bySequence ? 'sequence' : 'created_at', { ascending: false }).limit(byTime ? limit + 1 : limit); // one extra row says whether the page ends within one time

  if (resumeAfter === null) {
    if (canonicalSequence && beforeSequence !== null) query = query.lt('sequence', beforeSequence);
    else if (before) query = query.lt('created_at', before);
  }
  const inSequenceWindow = (q: any) => canonicalSequence ? applySequenceWindow(q, membership as any, user.id) : q; query = inSequenceWindow(query);
  // The §14.3 window, applied in the query so pagination cannot walk past it.
  //
  // Q6 lives HERE, not only in a filter: this query carries `.limit(limit)` and
  // `?before`, so PostgREST decides the page. A carve-out written only in
  // `withinWindow` would leave this surface — the pagination surface — exactly
  // as it is. The relaxed clause is `created_at >= bound OR sender_id = caller`;
  // `thread_id`, the cursor and the ordering stay AND-ed outside it.
  query = applyHistoryWindow(query, visibleFrom, user.id);

  let { data, error } = await query; if (!error && byTime && data?.length > limit) ({ data, error } = await wholeTimes(data, limit, (at) => applyHistoryWindow(inSequenceWindow(threadRows().eq('created_at', at)), visibleFrom, user.id)));
  if (error) {
    req.log.error({ err: error }, 'messages query failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  // THE SECOND LAYER, which this read did not have and now needs.
  //
  // Every other windowed read in this tree re-checks the bound in JavaScript
  // beside the query, for the reason `routes/groupChat.ts` spells out: `gte`
  // and the filter must agree on the boundary instant across the two ISO
  // spellings Postgres and Node produce. Q6 adds a second reason, and it is a
  // FAIL-CLOSED one: `created_at >= bound` is NULL — and therefore not true —
  // for a row with no timestamp, so the single-clause bound excluded a damaged
  // row on its own. `sender_id.eq.<caller>` has no such property, so without
  // this line a row of the caller's own carrying a NULL `created_at` would be
  // admitted by the OR. `withinWindow` refuses an absent or unparseable
  // `created_at` BEFORE it consults the exception, which is exactly the rule
  // that has to survive.
  const resumeInfo = resumeAfter !== null ? resumeSummary((data ?? []) as any[], resumeAfter, RESUME_PAGE_MAX) : null; // T233: decided on the RAW read, before any filter (telegraphStream's rule)
  let rows = (await withholdLocationAcrossBlocks(sc, user.id, ((data ?? []) as any[]).slice(0, resumeInfo ? RESUME_PAGE_MAX : undefined).filter((m) =>
    withinWindow(m.created_at, visibleFrom, { senderId: m.sender_id, viewerId: user.id }) && (!canonicalSequence || withinSequenceWindow(m, membership as any, user.id))))).rows; // PR-TREL-5: a LOCATION from someone in a block with the viewer is a placeholder (unreadable blocks ⇒ withheld)
  if (resumeInfo) { const kept = await dropBlockedSenders(sc, user.id, rows); if (!kept.ok) { req.log.error({ threadId }, 'resume: block state unreadable — refusing rather than serving a page that may cross a block'); sendError(res, 'degraded_unavailable', 'We could not check this conversation right now. Please try again shortly.'); return; } rows = kept.rows; } const sharedCards = await applySharedCardTruth(sc, user.id, rows, { threadId, log: req.log }); rows = sharedCards.rows; // census-telegraph T448/T359/T445: every shared card re-resolved for THIS viewer in one batch, its stored snapshot never served (sharedCardTruth.ts). T233: a resume never carries a message across a block, either direction

  const senderIdentity = await identityWithheldAcrossBlocks(sc, user.id, rows.map((r: any) => r.sender_id)); // census-telegraph §45d.3: no sender identity across a block, either way (unreadable withholds every other sender's); then the universal display-name rule
  {
    const allowedSenderNames = await nameVisibilitySet(sc, rows.map((r: any) => r.sender_id));
    for (const r of rows) {
      if (r.profile) r.profile = senderIdentity.withhold(r.sender_id) ? null : sanitizeIdentity(r.profile, allowedSenderNames, user.id);
    }
  }

  // Fetch translations for messages where current user is recipient (sender_id != user.id).
  const incomingMsgIds = rows
    .filter((m) => m.sender_id !== user.id && !m.deleted_at && !isLocationWithheld(m) && !sharedCards.truth.has(m.id)) // PR-TREL-5: no translation read for a withheld location
    .map((m) => m.id);

  let translationMap: Record<string, any> = {};
  if (incomingMsgIds.length > 0) {
    // §18.2 T242: one reader for both thread routes, carrying `confidence` (2991)
    // and falling back by name when this database does not have the column yet.
    const { rows: tRows, error: tErr } = await readRecipientTranslations(
      sc, incomingMsgIds, user.id,
    );

    if (tErr) {
      /*
        T344/T363/T438. An unreadable `message_translations` used to be
        indistinguishable from "no translation exists": every incoming message
        rendered as its original with `translationStatus: null`, which is the
        same payload a same-language thread produces. §18 already has a word
        for "we did not translate this" — `failed` — and it already reaches the
        client with a retry affordance, so the honest answer is to say that
        word rather than to invent a monolingual thread. The message is still
        delivered; only the claim about translation changes.
      */
      req.log.warn({ err: tErr, threadId },
        'thread read: translations unreadable — reporting failed rather than untranslated');
      for (const id of incomingMsgIds) {
        const row = rows.find((m) => m.id === id);
        translationMap[id] = {
          message_id: id,
          source_language: (row?.original_language as string | null) ?? 'und',
          target_language: 'und',
          translated_body: null,
          status: 'failed' as TranslationStatusValue,
        };
      }
    }
    for (const t of tRows ?? []) {
      translationMap[(t as any).message_id] = t;
    }
  }

  // Enrich non-deleted messages with positioned @mention + #hashtag spans
  const nonDeletedMsgItems = rows
    .filter((m) => !m.deleted_at)
    .map((m) => ({ id: m.id as string, content: (m.body ?? '') as string }));
  const msgSpansMap = nonDeletedMsgItems.length > 0
    ? await enrichSpans(sc, 'message', nonDeletedMsgItems, user.id)
    : {};

  // Telegraph §22 — "Stranger media can be blurred / no autoplay until
  // accepted." Resolved ONCE for the page over the distinct non-self senders
  // (the answer is the same for every message from the same person), and
  // fail-closed: an unreadable relationship table shields everyone rather than
  // silently switching the control off. The thread's own type is passed in
  // because a trip or circle roster IS the acceptance.
  const senderConnectedness = await resolveSenderConnectedness(
    sc,
    user.id,
    rows.map((r: any) => String(r.sender_id)),
    String((threadMetaForShield as any)?.thread_type ?? 'direct'),
  );

  // Fetch reply_to_id values and quoted context.
  // Wrapped in try/catch: silently skipped if migration 0057 is not yet applied.
  //
  // ── THE HALF §14 LEFT ON THE WIRE ────────────────────────────────────────
  // census T344/T363. §14 made both reads below LOG, and §14.6 recorded the
  // limit of that in the same breath: "a reply whose quote could not be read is
  // still indistinguishable on the wire from a message that quoted nothing".
  // The log is for us; the payload is what the client acts on, and the payload
  // said the same thing in both worlds. These two flags are what carries the
  // difference out to the caller.
  //
  // They are kept apart because they degrade different claims. `reply_to_id`
  // unreadable means we do not know WHICH messages are replies, so `replyToId`
  // itself may not be reported. The quoted bodies unreadable means we know the
  // linkage and cannot show the quote.
  let replyLinkageUnreadable = false;
  let replyQuotesUnreadable = false;
  let replyToIdMap: Record<string, string | null> = {};
  let replyContextMap: Record<string, { body: string; senderName: string | null }> = {};
  try {
    const allIds = rows.map((m) => m.id as string);
    if (allIds.length > 0) {
      const { data: replyIdRows, error: replyIdErr } = await sc
        .from('messages')
        .select('id, reply_to_id')
        .in('id', allIds);
      if (replyIdErr) {
        // T344: still skipped — reply threading genuinely predates migration
        // 0057 on some deployments and an absent column is a legitimate state
        // — but no longer SILENTLY. A reply whose quote vanished and a message
        // that was never a reply look identical on the wire, so the only place
        // the difference can survive is the log.
        req.log.warn({ err: replyIdErr, threadId },
          'thread read: reply_to_id unreadable — replies will render without their quote');
        replyLinkageUnreadable = true;
      }
      if (!replyIdErr && replyIdRows) {
        for (const r of replyIdRows as any[]) {
          if (r.reply_to_id) replyToIdMap[r.id] = r.reply_to_id;
        }
        const replyIds = Object.values(replyToIdMap).filter(Boolean) as string[];
        if (replyIds.length > 0) {
          // A reply to a message outside the caller's §14.3 window must not
          // quote it back in — the quoted body is retrieval by another name.
          //
          // `thread_id` is the SECOND lock on the same door and it is here
          // deliberately. Every send path checks that a reply reference lives in
          // the thread being written to, so a foreign `reply_to_id` should not be
          // storable at all — but this query runs on `sc`, the service client,
          // which is BYPASSRLS, and what it returns is a message BODY attributed
          // to its ORIGINAL AUTHOR. A single missed write-side check, now or in
          // a send path written later, would turn that into a way to make a named
          // third party appear to have spoken in a room they never wrote in.
          // The predicate costs nothing and makes the read incapable of it
          // regardless of what is in the column.
          let quotedQuery = sc
            .from('messages')
            .select(`id, body, sender_id, created_at, msg_type, subtype, profile:profiles!messages_sender_id_fkey(name, handle, username, full_name)`)
            .eq('thread_id', threadId)
            .in('id', replyIds);
          // Q6, AND THE LIMIT OF Q6. The quoted row is judged on ITS OWN
          // sender, not on the sender of the message that quotes it: my reply
          // being visible to me does not make the message it quotes visible.
          // So a pre-window quote of MY OWN earlier message comes back (it is
          // mine), and a pre-window quote of ANOTHER member's message does not
          // — the `or` admits only `sender_id = caller`, and a row failing both
          // clauses is never returned, so `replyContextMap` has no entry and
          // the reply renders with `replyToBody: null` exactly as today.
          quotedQuery = applyHistoryWindow(quotedQuery, visibleFrom, user.id);
          const { data: quotedRows, error: quotedErr } = await quotedQuery;
          if (quotedErr) {
            req.log.warn({ err: quotedErr, threadId },
              'thread read: quoted reply context unreadable — quotes omitted, not invented');
            replyQuotesUnreadable = true;
          }
          // The second layer for the quote read, for the same fail-closed
          // reason as the page read above. `created_at` is selected here only
          // so the predicate can refuse a damaged row; it is never returned.
          const quotedWindowed = (await applySharedCardTruth(sc, user.id, (await withholdLocationAcrossBlocks(sc, user.id, ((quotedRows as any[]) ?? []).filter((qr: any) =>
            withinWindow(qr.created_at, visibleFrom, { senderId: qr.sender_id, viewerId: user.id })))).rows, { threadId, log: req.log })).rows; // a quoted shared card is the card as it is NOW (T448) — PR-TREL-5: a quoted location obeys the same rule
          // Universal display-name rule: quoted sender shows @handle unless opted in.
          const qAllowed = await nameVisibilitySet(sc, quotedWindowed.map((q: any) => q.sender_id)); const qIdentity = await identityWithheldAcrossBlocks(sc, user.id, quotedWindowed.map((q: any) => q.sender_id)); // §45d.3: a quoted sender's name does not cross a block either
          for (const qr of quotedWindowed) {
            const nameOk = !qIdentity.withhold(qr.sender_id) && (qr.sender_id === user.id || qAllowed.has(qr.sender_id as string));
            const qHandle = qIdentity.withhold(qr.sender_id) ? null : resolveHandle(qr.profile);
            replyContextMap[qr.id] = {
              body: qr.body ?? '',
              senderName: nameOk
                ? (qr.profile?.name ?? qr.profile?.full_name ?? null)
                : (qHandle ? `@${qHandle}` : null),
            };
          }
        }
      }
    }
  } catch (replyCtxErr) {
    // Migration 0057 not applied is the case this catch was written for, and it
    // is a legitimate deploy state. Anything else reaching here is not, and the
    // block swallowed both without distinction: the caller could not tell a
    // thread with no replies from a thread whose reply context threw.
    req.log.warn({ err: replyCtxErr, threadId },
      'thread read: reply context unavailable — replies will render without their quote');
    replyLinkageUnreadable = true;
  }

  const messages = rows.map((m) => {
    const p = m.profile ?? {};
    const isDeleted = Boolean(m.deleted_at);
    const tRow = translationMap[m.id] ?? null;
    const spans = !isDeleted ? ((msgSpansMap as any)[m.id] ?? { tags: [], hashtagUsages: [] }) : null;

    const display = buildDisplayFields(
      {
        body: isDeleted ? null : m.body,
        deleted: isDeleted,
        senderId: m.sender_id,
        originalLanguage: m.original_language,
      },
      user.id,
      tRow
        ? {
            source_language: tRow.source_language,
            target_language: tRow.target_language,
            translated_body: tRow.translated_body,
            status: tRow.status as TranslationStatusValue, confidence: tRow.confidence ?? null,
          }
        : null,
    );

    return {
      id: m.id,
      threadId: m.thread_id,
      senderId: m.sender_id,
      senderHandle: resolveHandle(p),
      senderName: p.name ?? p.full_name ?? null,
      senderAvatarUrl: p.avatar_url ?? null,
      body: isDeleted || (m.ciphertext && !m.body) ? null : m.body,
      ciphertext: isDeleted ? null : (m.ciphertext ?? null),
      ...((seqRead?.ok || canonicalSequence) ? { clientId: m.client_message_id ?? null } : {}),
      deleted: isDeleted,
      createdAt: m.created_at,
      editedAt: m.edited_at ?? null,
      // Translation display fields
      displayBody: display.displayBody,
      originalBody: display.originalBody,
      originalLanguage: display.originalLanguage,
      translated: display.translated,
      translationStatus: display.translationStatus,
      translationLabel: display.translationLabel,
      canShowOriginal: display.canShowOriginal, translationConfidence: display.translationConfidence, showOriginalAlongside: display.showOriginalAlongside, // §18.2 T242
      msgType: (m.msg_type as string) ?? 'text',
      subtype: (m.subtype as string | null) ?? null, ...(sharedCards.truth.has(m.id) ? { card: sharedCards.truth.get(m.id) } : {}), // T448: a shared card's truth for this viewer — live projection, or unavailable/withheld with nothing from the source
      // Rich-text span metadata (absent for deleted messages)
      ...(spans ? { tags: spans.tags, hashtagUsages: spans.hashtagUsages } : {}),
      // Reply threading (populated after migration 0057_reply_to_messages.sql)
      //
      // census T344/T363. The three fields below are OMITTED rather than sent
      // as null whenever the read that would have filled them failed, and are
      // replaced by `replyContext: 'unavailable'`. §14 drew this line for
      // `tripCity` and the reason is the same: `undefined` is "not known" and
      // `null` is a positive claim — here, "this message quoted nothing" and
      // "there is no quoted body to show you". A `null` quote is a REAL state
      // (the quoted message is deleted, or sits outside this member's §14.3
      // history window) and must stay distinguishable from a failed read.
      //
      // `replyContext` is additive and absent in the normal case, the same
      // posture §14 took with `previewTranslationStatus`: a marker that is
      // always present says nothing.
      ...(replyLinkageUnreadable
        ? { replyContext: 'unavailable' as const }
        : replyToIdMap[m.id] && replyQuotesUnreadable
          ? { replyToId: replyToIdMap[m.id], replyContext: 'unavailable' as const }
          : {
              replyToId: replyToIdMap[m.id] ?? null,
              replyToBody: replyToIdMap[m.id] ? (replyContextMap[replyToIdMap[m.id]!]?.body ?? null) : null,
              replyToSenderName: replyToIdMap[m.id] ? (replyContextMap[replyToIdMap[m.id]!]?.senderName ?? null) : null,
            }),
      // Media fields (migration 0152_messages_media.sql).
      //
      // Telegraph §7.2, census T79: a deleted message is removed from NORMAL
      // RETRIEVAL. `body` above is already nulled on `deleted_at`; these four
      // were not, so deleting a photo redacted the caption and left the asset
      // addressable — the URL is a live, directly fetchable object. The
      // tombstone still says a message was here (deleted: true) and still
      // carries its time and its sender, which is what a tombstone is for; it
      // carries no route to the content. `mediaType` goes with the rest
      // deliberately: "this was a video" is a fact about the deleted content,
      // and the renderer needs no type for a message with no media.
      mediaUrl: isDeleted ? null : ((m as any).media_url ?? null),
      mediaType: isDeleted ? null : ((m as any).media_type ?? null),
      mediaThumbnailUrl: isDeleted ? null : ((m as any).media_thumbnail_url ?? null),
      mediaDurationSeconds: isDeleted ? null : ((m as any).media_duration_seconds ?? null),
      // Telegraph §22 — travel scam signals and link reputation, for the
      // RECIPIENT only. A sender who could see their own signals would tune
      // their wording against the detector; a recipient gets the second
      // opinion a scam depends on them not having. Nothing is blocked and
      // nothing is hidden: the annotation is advisory, and deleted messages
      // carry no body to scan.
      ...(!isDeleted && m.sender_id !== user.id
        ? (() => {
            const sig = messageSafetySignals(m.body as string | null);
            return sig ? { safetySignals: sig } : {};
          })()
        : {}),
      // Telegraph §22 — the stranger-media shield. The client renders this; it
      // does not decide it. `true` for the caller's own messages, because a
      // person is not a stranger to themselves.
      senderConnected: m.sender_id === user.id || senderConnectedness.connected.has(m.sender_id as string),
      senderConnectednessDegraded: senderConnectedness.degraded, deliveryAcknowledgementRequired: canonicalSequence, ...((seqRead?.ok || canonicalSequence) ? { sequence: (m as any).sequence ?? null } : {}), // T233: only with the capability ON
    };
  });

  // ── §24's second half: WITH CURRENT PERMISSIONS ────────────────────────────
  //
  // §24 asks for "a renderable ordered thread with current permissions" and
  // this endpoint carried only the first clause. A client that renders a Call
  // button, a Create Plan button and a Share Location button has to decide
  // whether to show them, and with no permissions block it had three choices:
  // show everything and let the action fail, hide everything, or re-derive the
  // rules client-side from membership and block state. The third is the one
  // §30A.1 names as the anti-pattern, and it is what a client with no answer
  // eventually does.
  //
  // THIS BLOCK IS NOT A GATE, AND THAT IS LOAD-BEARING. §14.1's last sentence
  // is that capabilities are computed, never assumed, and every capability is
  // separately enforced where the operation lives —
  // `CAPABILITY_ENFORCEMENT_SITES` names each site. Sending this block does not
  // move any refusal here; a client that ignores it still cannot call, and a
  // client that trusts it still gets refused if the answer went stale between
  // the read and the act.
  //
  // `degraded` travels with it for the reason the contract states: a capability
  // set computed over an unreadable `blocks` table is a FLOOR, not the truth.
  // Shipping the booleans without it would hand a client a confident false and
  // recreate, one layer up, the exact defect §30A.16 forbids.
  let windowChanged = false;
  await decoratePlatformReads(sc, rows, messages as Array<Record<string, any>>, req.headers as Record<string, unknown>, req.log); const resolvedCapabilities = await resolveConversationCapabilities(sc, { // census-telegraph T429/T431 + T406/T407 (3665 flags, both seeded FALSE: OFF = page unchanged)
    viewerId: user.id,
    conversationId: threadId,
    historyCheck: {
      sequence: canonicalSequence,
      observe: (floor, current) => { windowChanged = !current || revisionFor(floor, current) !== historyRevision; },
    },
  });

  if (windowChanged) {
    sendError(res, resumeAfter !== null ? 'not_found' : 'forbidden', 'Conversation access changed');
    return;
  }
  if (resolvedCapabilities.degradedReasons.includes('TELEGRAPH_DEGRADED_MEMBERSHIP_UNREADABLE')) {
    sendError(res, 'degraded_unavailable', 'Could not recheck conversation access');
    return;
  }

  res.status(200).json({
    messages, historyRevision,
    threadId, ...(resumeInfo ? { resume: { afterSequence: resumeAfter, nextSequence: resumeInfo.nextSequence, hasMore: resumeInfo.hasMore } } : {}), // T233
    permissions: {
      capabilities: resolvedCapabilities.capabilities,
      reasons: Object.fromEntries(Object.entries(resolvedCapabilities.reasons).map(([name, raw]) => [name, raw === null ? null : redactForWire(raw)])), // §11.1 / census W5.2: the block is not told — the map GET /capabilities applies (server/telegraph/capabilityRoute.ts), so a blocked member reads a stranger's reasons
      inputsRead: resolvedCapabilities.reasons.canSendMessage === "TELEGRAPH_AUTH_BLOCKED" ? [] : resolvedCapabilities.inputsRead, // census-telegraph §99: a stranger's GET /capabilities reads nothing, so a blocked member's page says the same
      degraded: resolvedCapabilities.degraded,
      degradedReasons: resolvedCapabilities.degradedReasons.map(redactForWire), // the same redaction, as GET /capabilities
    },
  });
});

/* ---------------------------------------------------------------------------
 * POST /api/threads/:threadId/messages
 * ---------------------------------------------------------------------------
 * Thread members only. Saves message, then runs translation pipeline.
 */
router.post('/threads/:threadId/messages', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { threadId } = req.params;
  if (!isUuid(threadId)) { sendError(res, 'invalid_payload', 'Invalid thread id'); return; }

  const bodyRaw = typeof req.body?.body === 'string' ? req.body.body.trim() : null;
  // E-2: ciphertext is accepted for E2EE threads (body must be null in that case).
  const ciphertext = typeof req.body?.ciphertext === 'string' ? req.body.ciphertext.trim() : null;
  if (!bodyRaw && !ciphertext) { sendError(res, 'invalid_payload', 'body is required'); return; }
  if (bodyRaw && bodyRaw.length > 4000) { sendError(res, 'invalid_payload', 'body must be 4000 characters or fewer'); return; }
  if (ciphertext && ciphertext.length > 65536) { sendError(res, 'invalid_payload', 'ciphertext too large'); return; }
  // body assignment deferred — E2EE threads force body=null (resolved after is_e2ee check below)
  let body = bodyRaw;

  // Emergency kill switch: disable_messaging — fail-CLOSED on DB error AND on
  // an absent service client. Guarding the stop read behind a truthiness test on
  // the client READ as fail-closed and was not: both operands of that `&&` are the same
  // fact — the stop's state could not be established — and only one was treated
  // that way. An unreadable feature_flags engaged the stop; a null client
  // skipped the check and WROTE THE MESSAGE, returning 201, with nothing logged
  // and nothing returned. This is the highest-traffic door in Telegraph.
  const flagSc = getServiceClient();
  {
    const unknown = messagingStopUnknownRefusal(flagSc);
    if (unknown) { sendError(res, unknown.code, unknown.message); return; }
  }
  if (await isKillSwitchEngaged(flagSc!, 'disable_messaging')) {
    sendError(res, 'feature_disabled', 'Messaging is temporarily disabled');
    return;
  }

  const discriminator = resolveClientDiscriminator(req.body?.msgType, req.body?.subtype); // a `system` row renders as platform chrome: only the subtypes the app itself authors
  if (!discriminator.ok) { req.log.warn({ userId: user.id, threadId, reason: discriminator.reason }, 'message refused: client-supplied msg_type / subtype'); sendError(res, 'invalid_payload', discriminator.message); return; }
  const { msgType, subtype } = discriminator;
  const legacyCardWrite = prepareLegacyCardWrite({ body, msg_type: msgType, subtype });
  body = legacyCardWrite.body;
  // Optional client-generated id used to correlate optimistic sends with the
  // server message (echoed in the response and in the realtime event).
  const clientId = typeof req.body?.clientId === 'string' ? req.body.clientId.slice(0, 64) : null;

  const { data: membership, error: membershipErr } = await withoutBlockedSeats(client, { threadId, userId: user.id }, client
    .from('message_thread_members')
    .select('user_id, left_at')
    .eq('thread_id', threadId)
    .eq('user_id', user.id)
    .is('left_at', null)
    .maybeSingle());

  if (membershipErr) { refuseUnreadableAccess(req, res, 'message_thread_members', { err: membershipErr, threadId, userId: user.id }); return; }
  if (!membership) { sendError(res, 'forbidden', 'Not a member of this thread'); return; }
  if ((membership as any).left_at !== null) { sendError(res, 'forbidden', 'You no longer have access to this thread'); return; }
  // census-telegraph T231 (§17.2, migration 3654, flag seeded FALSE): a resend carrying the key of the caller's OWN earlier message in THIS thread answers with that message. Keyed on (thread, caller, key) only, after membership — it cannot find anyone else's message. Unreadable ⇒ 503, never "no earlier send".
  const idemKey = parseIdempotencyKey(req.body?.idempotencyKey ?? clientId); const idemOn = idemKey !== null && await idempotentSendEnabled(getServiceClient() ?? client); const idem = idemOn ? await findIdempotentReplay(client, threadId, user.id, idemKey!) : null; if (idem?.kind === 'failed') { req.log.error({ err: idem.err, threadId }, 'idempotent replay lookup failed — refusing rather than risking a duplicate'); sendError(res, 'degraded_unavailable', 'We could not check whether this message was already sent. Please try again shortly.'); return; } let replay: ReplayRow | null = idem?.kind === 'found' ? idem.row : null;

  // Telegraph §22 — the send step's adaptive rate limit. census T279: "Message
  // sending has no rate limit at all." It is placed AFTER membership so a
  // non-member cannot spend a member's bucket, and BEFORE every other read so
  // a burst costs one cached tier lookup rather than the whole send pipeline.
  // The tier falls to the strictest on an unreadable input, which is a pause
  // and never a block — see the module header for why that direction is safe.
  if (!replay) { // T231: a replayed send is not a new message and spends no budget — a retry storm cannot rate-limit the person out of their own resend
    const limiterSc = getServiceClient() ?? client;
    const decision = await checkSendRateLimit(limiterSc, user.id);
    if (!decision.allowed) {
      req.log.warn(
        { userId: user.id, threadId, tier: decision.tier, limit: decision.limit, reasons: decision.reasons },
        'telegraph send rate limit reached',
      );
      res.setHeader('Retry-After', String(Math.ceil(decision.retryAfterMs / 1000)));
      sendError(res, 'rate_limited', 'You are sending messages very quickly. Please wait a moment.');
      return;
    }
  }

  // Block guard for 1:1 threads. Blocking (blocks.ts) tears down follow/friend
  // edges and pending message-requests but never closes an EXISTING thread, so
  // without this a blocked user could keep DMing through a pre-existing thread.
  // Applies to a thread with exactly one other active member; group threads are
  // governed by group membership, not pairwise blocks. Fail-closed via
  // isBlockedBetween (a blocks-table error is treated as blocked).
  {
    const blockSc = getServiceClient() ?? client;
    const { data: otherMembers, error: otherMembersErr } = await withoutBlockedSeats(client, { threadId }, client
      .from('message_thread_members')
      .select('user_id')
      .eq('thread_id', threadId)
      .is('left_at', null)
      .neq('user_id', user.id));
    // isBlockedBetween IS fail-closed — but it is only REACHED when the roster
    // read produced exactly one other member. supabase-js resolves on a database
    // error, so an unreadable message_thread_members gave `data: null`, an empty
    // roster, and the guard was skipped entirely: the fail-closed block check
    // was never called, and the message went to someone who may have blocked the
    // sender. A guard's posture is worth nothing if its INPUT can silently make
    // it unreachable. Whether this is a 1:1 thread is now something we must
    // KNOW, not something we assume from an empty result.
    if (otherMembersErr) {
      req.log.error({ err: otherMembersErr, threadId },
        'thread roster read failed — cannot determine whether this is a blocked 1:1 thread; refusing the send');
      sendError(res, 'degraded_unavailable', 'We could not verify this conversation right now. Please try again shortly.');
      return;
    }
    const others = ((otherMembers as any[]) ?? []).map((m) => m.user_id as string);
    if (others.length === 1 && others[0] && await isBlockedBetween(blockSc, user.id, others[0])) {
      sendError(res, 'forbidden', 'You cannot message this user'); return;
    }
  }

  // E-2: check thread E2EE flag.
  // This flag decides whether the server is allowed to STORE PLAINTEXT. An
  // unchecked `.error` made an unreadable message_threads read as
  // `is_e2ee: false`, and the handler below then demanded a plaintext body and
  // wrote it into a thread whose whole promise is that the server never sees
  // one. "We could not read the flag" is not "the flag is false".
  const { data: threadMeta, error: threadMetaErr } = await client
    .from('message_threads')
    .select('is_e2ee, status')
    .eq('id', threadId)
    .maybeSingle();
  if (threadMetaErr) {
    req.log.error({ err: threadMetaErr, threadId },
      'thread E2EE flag read failed — refusing rather than risking plaintext storage in an E2EE thread');
    sendError(res, 'degraded_unavailable', 'We could not verify this conversation right now. Please try again shortly.');
    return;
  }
  if (!threadAcceptsWrites(threadMeta as { status?: unknown } | null)) { sendError(res, 'forbidden', THREAD_ARCHIVED_MESSAGE, { reason: 'TELEGRAPH_POLICY_THREAD_ARCHIVED' }); return; } const isE2ee = (threadMeta as any)?.is_e2ee === true; if (await refuseRestrictedSend(req, res, getServiceClient() ?? client, threadId, user.id)) return; if (await refuseRetainedTripThreadSend(res, getServiceClient() ?? client, threadId, user.id)) return; if (await refuseByGroupControls(res, client, getServiceClient() ?? client, threadId, user.id, { contribution: 'post', text: isE2ee ? null : bodyRaw }, async () => replay !== null)) return; // OD-TRUST-5: the restriction gate, the guard's own decision; census-trips §86: a retained-record-only member writes nothing into the trip's thread; §30A.12: a host's group controls (lane T-GRP)

  if (isE2ee) {
    // E2EE thread: ciphertext required, body must be absent.
    if (!ciphertext) { sendError(res, 'invalid_payload', 'E2EE thread requires ciphertext; plaintext body not accepted'); return; }
    body = null; // server NEVER stores plaintext for E2EE messages
  } else {
    if (!body) { sendError(res, 'invalid_payload', 'body is required'); return; }
  }

  // Use the authenticated client (= service client in production, fake in tests).
  const sc = client;

  // Fetch sender's language preference (for detection fallback).
  const { data: senderProfile, error: senderProfileErr } = await sc
    .from('profiles')
    .select('preferred_language, preferred_message_language')
    .eq('id', user.id)
    .maybeSingle();
  // T344/T363 — the error is BOUND. supabase-js RESOLVES on a database
  // failure, so the old `?? 'en'` turned an unreadable `profiles` into a
  // durable stored claim that this sender had chosen English. One shared
  // interpreter now decides what the read actually established.
  const senderLanguage = senderLanguageFrom(senderProfile, senderProfileErr);

  const now = new Date().toISOString();

  const replyToIdRaw = typeof req.body?.replyToId === 'string' ? req.body.replyToId.trim() : null;
  const replyToId = replyToIdRaw && isUuid(replyToIdRaw) ? replyToIdRaw.toLowerCase() : null;

  // Validate reply reference belongs to the same thread (prevents cross-thread metadata exposure).
  if (replyToId) {
    // An unreadable `messages` resolves as `{ data: null }`, which is also what
    // a genuinely cross-thread replyToId returns. The refusal is right either
    // way — the reply reference must never be persisted unverified — but the
    // two must not wear the same clothes: telling the sender their message
    // reference is invalid, when in truth the check could not run, makes them
    // edit a message that was fine. 503 + retryable says "try again"; 400 says
    // "this is wrong".
    const { data: refMsg, error: refMsgErr } = await sc
      .from('messages')
      .select('id')
      .eq('id', replyToId)
      .eq('thread_id', threadId)
      .maybeSingle();
    if (refMsgErr) {
      req.log.error({ err: refMsgErr, threadId, replyToId }, 'reply-reference check unavailable');
      sendError(
        res,
        'degraded_unavailable',
        'We could not verify the message you are replying to. Please try again shortly.',
      );
      return;
    }
    if (!refMsg) {
      sendError(res, 'invalid_payload', 'Referenced message does not belong to this thread');
      return;
    }
  }
  if (!replay && !isE2ee) { const refusal = await legacyCardSendRefusal(sc, user.id, { body, msg_type: msgType, subtype }, legacyCardWrite.contentRef, { log: req.log, conversationId: threadId }); if (refusal) { sendError(res, refusal.code, refusal.message, { reason: refusal.reason }); return; } } // D35-2: before the write; a resend of a stored card is still answered below
  // T231: every gate above ran for the replay too (stop, block, restriction, E2EE), so a resend is answered exactly when a fresh send would be allowed. A key reused for a DIFFERENT payload is refused, never answered with the original.
  if (replay) { if (replayDecision(replay, { body: isE2ee ? null : body, ciphertext: isE2ee ? ciphertext : null, msgType, subtype, replyToId }, isE2ee) === 'conflict') { sendError(res, 'conflict', 'This message id was already used for a different message.'); return; } res.status(200).json(replayResponseBody(replay, clientId)); return; }
  const { data: msg, error: msgErr } = await sc
    .from('messages')
    .insert({
      thread_id: threadId,
      sender_id: user.id,
      // E-2: the text is empty for E2EE messages (the column takes no null); ciphertext carries the opaque blob.
      body: isE2ee ? '' : body,
      ciphertext: isE2ee ? ciphertext : null,
      ...(!isE2ee && legacyCardWrite.contentRef ? { content_ref: legacyCardWrite.contentRef } : {}),
      created_at: now,
      msg_type: msgType,
      subtype, ...(idemOn ? { idempotency_key: idemKey, client_message_id: clientId } : {}),
      ...(replyToId ? { reply_to_id: replyToId } : {}),
    })
    .select('id, thread_id, sender_id, body, ciphertext, created_at, msg_type, subtype')
    .single();

  // T231: two concurrent sends with one key — the index lets exactly one win; the loser answers with the winner's message, not an error and not a second row.
  if (msgErr && idemOn && isIdempotencyConflict(msgErr)) { const again = await findIdempotentReplay(client, threadId, user.id, idemKey!); if (again.kind === 'found') { replay = again.row; if (replayDecision(replay, { body: isE2ee ? null : body, ciphertext: isE2ee ? ciphertext : null, msgType, subtype, replyToId }, isE2ee) === 'conflict') { sendError(res, 'conflict', 'This message id was already used for a different message.'); return; } res.status(200).json(replayResponseBody(replay, clientId)); return; } }
  if (replyToId && msgErr?.code === '23503' && msgErr.message?.includes('messages_reply_to_id_fkey')) {
    sendError(res, 'invalid_payload', 'Referenced message does not belong to this thread');
    return;
  }
  if (msgErr || !msg) {
    req.log.error({ err: msgErr }, 'message insert failed');
    sendError(res, 'db_error', msgErr?.message ?? 'Failed to insert message');
    return;
  }

  // Off-app solicitation detection for buddy booking threads: not awaited, and nothing in the answer
  // below tells of it. What it looks for and what follows is written at checkForOffAppWords, below
  // this route. The edit route calls the same function, and so does the older edit route in
  // routes/groupChat.ts: a text that is edited in reaches the other person like one that is sent.
  // E-2: skip for E2EE threads — server cannot read ciphertext.
  checkForOffAppWords(req.log, { threadId, messageId: (msg as any).id, senderId: user.id, body: isE2ee ? null : body, edited: false });

  // Bump thread last_message_at.
  await sc
    .from('message_threads')
    .update({ last_message_at: now, updated_at: now })
    .eq('id', threadId);

  const m = msg as any;

  // Write-time tagging: extract @mentions, enforce permissions, write rows, dispatch
  // notifications via NotificationService (privacy guard + dedup) + NotificationRouter.
  // Non-fatal — must not block the message write.
  // body is null for E2EE threads (server never sees plaintext) — skip tagging entirely.
  if (body && body.trim().length > 0) {
    try {
      const taggedIds = await processTagging({
        db: sc,
        authorId: user.id,
        sourceType: 'message',
        sourceId: m.id,
        content: body,
        logger: req.log,
      });
      if (taggedIds.length > 0) {
        // census T344/T363, the third of §15.2's named consequences and the one
        // §16.4 declined with its reason written down: this read used
        // `.single()`, which errors when NO ROW MATCHES as well as when the
        // table is unreadable, so binding its error would have moved the
        // conflation one step along instead of removing it. `.maybeSingle()`
        // separates the two, and `actorHandleFrom` is the one place the three
        // worlds are told apart — the same shape as `senderLanguageFrom`.
        //
        // WHAT EACH WORLD NOW SAYS, and why the third needs its own sentence.
        // The template renders `@${taggerHandle ?? 'someone'} mentioned you`,
        // so simply passing nothing would have printed `@someone` — the same
        // claim, made by the template instead of the route. `'someone'` is TRUE
        // of a tagger who has no handle and FALSE of a `profiles` outage, where
        // the tagger may well have one and we did not read it. The unreadable
        // arm therefore supplies its own title, which names nobody and asserts
        // only what is in evidence: a mention happened, in a message.
        //
        // NOT TAKEN, and left open deliberately: whether the product wants the
        // unreadable case to look different to the user at all, or to carry a
        // retry. `taggerHandleUnreadable` goes in `metadata` — which is what
        // `NotificationService.create` PERSISTS; `params` only feeds the
        // template and is not stored — so that decision can later be made from
        // data rather than from memory.
        const { data: taggerProfile, error: taggerProfileErr } = await sc
          .from('profiles')
          .select('handle, username')
          .eq('id', user.id)
          .maybeSingle();
        const tagger = actorHandleFrom(taggerProfile as any, taggerProfileErr);
        if (tagger.unreadable) {
          req.log.warn({ err: taggerProfileErr, messageId: m.id },
            'mention notification: tagger profile unreadable — naming nobody rather than @someone');
        }
        // §30A.6 (census T398): each tagged MEMBER's thread choice decides the
        // notification. muted_at used to be stored and never consulted here, so
        // a muted thread notified exactly like an unmuted one. A failed read of
        // that choice suppresses (it is not "not muted"); a tagged person with
        // no active membership has no thread choice to apply.
        const notifyStates = await readThreadNotificationStates(sc, threadId, taggedIds);
        const notifyNowMs = Date.parse(now); // the send's own clock read (`now`, above) — one clock per handler
        const deliverTo = taggedIds.filter((taggedId) => {
          const decision = decideThreadNotification({
            cause: 'MENTION',
            state: notifyStates.ok ? (notifyStates.states.get(taggedId) ?? NO_THREAD_CHOICE) : null,
            nowMs: notifyNowMs,
          });
          if (!decision.deliver) req.log.info({ threadId, messageId: m.id, reason: decision.reason }, 'mention notification withheld by the member\'s thread notification policy');
          return decision.deliver;
        });
        const notifSvc    = new NotificationService(sc);
        const notifRouter  = new NotificationRouter(sc);
        await Promise.allSettled(
          deliverTo.map(async (taggedId) => {
            const row = await notifSvc.create({
              userId: taggedId,
              eventType: 'pulse.user_tagged',
              actorId: user.id,
              sourceType: 'message',
              sourceId: m.id, causalEventId: messageCausalEventId(m.id), // census-telegraph T397/T256: the message is the event — a tagged member is not told twice by the MESSAGE producer
              ...(tagger.unreadable
                ? {
                    title: 'You were mentioned in a message',
                    metadata: { taggerHandleUnreadable: true },
                  }
                : {}),
              params: tagger.unreadable
                ? { context: 'You were mentioned in a message.' }
                : {
                    taggerHandle: tagger.handle ?? 'someone',
                    context: `@${tagger.handle ?? 'someone'} mentioned you in a message.`,
                  },
            });
            if (row) await notifRouter.route(row);
          }),
        );
      }
    } catch (err) {
      req.log.warn({ err }, 'message tagging side-effect failed (non-fatal)');
    }
  }

  // Respond after tagging side-effects; translation and realtime dispatch remain background.
  res.status(201).json({
    id: m.id,
    threadId: m.thread_id,
    senderId: m.sender_id,
    body: isE2ee ? null : m.body,
    deleted: false,
    createdAt: m.created_at,
    editedAt: null,
    displayBody: isE2ee ? null : m.body,
    originalBody: isE2ee ? null : m.body,
    originalLanguage: null,
    translated: false,
    translationStatus: null,
    translationLabel: null,
    canShowOriginal: false,
    msgType: m.msg_type ?? 'text',
    subtype: m.subtype ?? null,
    clientId,
    replyToId: replyToId ?? null, ...(replyToId ? await replyQuoteForSender(sc, { threadId, viewerId: user.id, replyToId, log: req.log, clientHeaders: req.headers }) : {}), // A quoted structured message follows the sender's declared renderer capabilities too.
  });

  // Realtime: notify other active members a new message landed, and bump the
  // thread for inbox ordering. Fire-and-forget — delivery must never affect the
  // write path (clients keep polling as a fallback).
  void publishMessageCreated( // T154 (3655): with outbox fan-out in force the drainer publishes message.created from the outbox row written in this insert's transaction; OFF ⇒ published directly, as always
    sc,
    threadId,
    {
      type: 'message.created',
      payload: {
        messageId: m.id,
        senderId: m.sender_id,
        msgType: m.msg_type ?? 'text',
        subtype: m.subtype ?? null,
        createdAt: m.created_at,
        clientId,
      },
    },
    { excludeUserId: user.id },
  );
  void notifyNewMessage(getServiceClient() ?? sc, { threadId, senderId: user.id, messageId: m.id, msgType: m.msg_type ?? 'text', subtype: m.subtype ?? null, nowMs: Date.parse(now) }, { log: req.log }); /* census-telegraph T256: one notification per other member, after the answer */ void publishToThread(sc, threadId, {
    type: 'thread.updated',
    payload: { lastMessageAt: now },
  });

  // Fire-and-forget: translate in background (does not block the response).
  translateMessageForThread(sc, {
    messageId: m.id,
    body,
    senderId: user.id,
    threadId,
    senderPreferredLanguage: senderLanguage.preferredLanguage,
    senderPreferenceUnreadable: senderLanguage.unreadable,
    logger: req.log,
  }).catch(() => {
    // Outer safety net — translateMessageForThread already catches internally.
  });
});

const OFF_APP_PATTERNS: Array<{ test(text: string): boolean }> = [
  /\boff[-\s]?app\b/i, /\bpay\s+outside\b/i, /\bcash\s+only\b.*\boutside\b/i,
  /\bvenmo\s+me\b/i, /\bpaypal\s+me\b/i, /\bcashapp\b/i, /\bzelle\s+me\b/i,
  /\bbank\s+transfer\s+only\b/i, /\bno\s+app\s+payment\b/i,
  /\bpay\s+me\s+directly\b/i, /\bcontact\s+me\s+outside\b/i,
  /\bmy\s+whatsapp\b/i, /\bmy\s+telegram\b/i, /\binstagram\s+dm\b/i, ...BOOKING_CHAT_WORDS, // the same in Vietnamese and Arabic
];
/** `body` is null for an encrypted message. `edited`: the text replaces that of a message sent before. */
interface WrittenText { threadId: string; messageId: string; senderId: string; body: string | null; edited: boolean }

/**
 * Off-app solicitation detection for buddy booking threads, for a message that was sent or edited.
 * Not awaited and never throws: the answer to the sender neither waits for it nor tells of it.
 * Normal travel phrases do not trigger (the patterns require explicit off-platform wording). On match:
 *   1. Logs a buddy_booking_events row (event=off_app_solicitation_warning, admin_only), ONE per message:
 *      its id is made from the message's, so no edit of a message counts it a second time.
 *   2. Counts the buddy's CUMULATIVE offenses INCLUDING the one being handled, and at
 *      OFF_APP_ALERT_THRESHOLD (default 3) opens ONE case for the administrators and tells
 *      them (services/notifications/offAppCaseNotifier.ts). Owner, 2026-12-19: an administrator
 *      is alerted and decides. Nothing here changes rent_buddy_profiles; until that day the third
 *      message suspended the buddy at once. Those who were suspended then stay so: status
 *      'suspended' with admin_status 'under_review', and a buddy_auto_suspended booking event.
 * Neither person in the chat learns of the warning, of the count or of the case.
 */
export function checkForOffAppWords(log: { error: (o: object, m: string) => void; warn: (o: object, m: string) => void }, { threadId, messageId, senderId, body, edited }: WrittenText): void {
  if (!body || !OFF_APP_PATTERNS.some((p) => p.test(body))) return;
  void (async () => {
    try {
      const svcClient = getServiceClient();
      if (!svcClient) return;
      // Every read below is an input to whether an administrator is ALERTED. supabase-js RESOLVES on a
      // database error, so an unchecked `.error` reads as "no booking / no profile / no offenses" and
      // silently switches the whole control off. Each one is checked, and each failure is logged with
      // what was lost: nobody knows that a control stopped which turns itself off in a bad minute.
      const { data: booking, error: bookingErr } = await svcClient
        .from('rent_buddy_bookings')
        .select('id, buddy_id')
        .eq('telegraph_thread_id', threadId)
        .maybeSingle();
      if (bookingErr) {
        log.error({ err: bookingErr, threadId, messageId },
          'off-app solicitation: booking lookup FAILED — flagged message not attributed to any buddy');
        return;
      }
      if (!booking) return;
      const bookingId = (booking as any).id as string;
      const buddyProfileId = (booking as any).buddy_id as string;
      // Only attribute the offense when the sender IS the buddy account.
      // A traveler can write off-app phrases without it counting against the buddy.
      const { data: buddySenderProfile, error: buddyProfErr } = await svcClient
        .from('rent_buddy_profiles')
        .select('id, user_id')
        .eq('id', buddyProfileId)
        .maybeSingle();
      if (buddyProfErr) {
        log.error({ err: buddyProfErr, buddyProfileId, bookingId },
          'off-app solicitation: buddy profile lookup FAILED — offense not attributed');
        return;
      }
      if (!buddySenderProfile || (buddySenderProfile as any).user_id !== senderId) return;
      if (edited) { // a closed chat takes no new message, so an edit there is not one either; and a warning from before 2026-12-19 has an id of its own
        const [thread, counted] = await Promise.all([
          svcClient.from('message_threads').select('status').eq('id', threadId).maybeSingle(),
          svcClient.from('buddy_booking_events').select('id').eq('event', 'off_app_solicitation_warning').eq('metadata->>message_id', messageId).limit(1),
        ]);
        if (thread.error || counted.error) {
          log.error({ err: thread.error ?? counted.error, bookingId, buddyProfileId, messageId },
            'off-app solicitation: it could not be read whether the edited message counts — offense not attributed');
          return;
        }
        if (!threadAcceptsWrites(thread.data) || (counted.data ?? []).length > 0) return;
      }
      const { error: warnErr } = await svcClient.from('buddy_booking_events').insert({
        id: offAppWarningId(messageId), booking_id: bookingId,
        actor_user_id: senderId,
        event: 'off_app_solicitation_warning',
        metadata: { message_id: messageId, thread_id: threadId, excerpt: body.slice(0, 120), visibility: 'admin_only' },
      });
      if (warnErr?.code === '23505') return; // counted already, and whoever counted it goes on from here
      if (warnErr) {
        log.error({ err: warnErr, bookingId, buddyProfileId, messageId },
          'off-app solicitation warning insert FAILED — offense unaudited');
      }

      const threshold = offAppAlertThreshold(log);

      // OFFENSE COUNT — two independent counts, neither of which may silently under-report.
      // (A) actor-scoped: every off_app_solicitation_warning this user has ever accrued. One equality
      //     filter, no id list, so PostgREST's row cap cannot touch it. This is the authoritative count.
      // (B) booking-scoped: the historical shape (warnings on any booking held by this buddy PROFILE).
      //     It needs a booking-id list, and that list was UNBOUNDED — PostgREST applies a default row
      //     cap (Supabase ships db-max-rows = 1000), so a busy buddy's older bookings fell off the end:
      //     the more bookings the buddy had, the fewer offenses were counted. The cap is now OURS and
      //     explicit, and hitting it is reported; when it is hit, (B) is a floor and (A) is the answer.
      // The decision uses max(A, B): (A) also aggregates across multiple buddy profiles owned by one
      // user, and (B) still counts any legacy warning row whose actor was cleared (actor_user_id is ON
      // DELETE SET NULL). The max can only count more offenses, so neither leg makes the alert easier to escape.
      const { count: actorOffenses, error: actorCountErr } = await svcClient
        .from('buddy_booking_events')
        .select('id', { count: 'exact', head: true })
        .eq('event', 'off_app_solicitation_warning')
        .eq('actor_user_id', senderId);
      if (actorCountErr || actorOffenses == null) {
        log.error({ err: actorCountErr, buddyProfileId, threshold },
          'off-app solicitation: offense count read FAILED — no administrator is alerted by this message; the next one counts again');
        return;
      }

      const { data: buddyBookings, error: bookingsErr } = await svcClient
        .from('rent_buddy_bookings')
        .select('id')
        .eq('buddy_id', buddyProfileId)
        .limit(BUDDY_BOOKING_SCAN_CAP);
      if (bookingsErr) {
        log.error({ err: bookingsErr, buddyProfileId },
          'off-app solicitation: buddy booking list read FAILED — booking-scoped offense count unavailable, using actor-scoped count only');
      }
      const buddyBookingIds = (buddyBookings ?? []).map((r: any) => r.id as string);
      if (buddyBookingIds.length >= BUDDY_BOOKING_SCAN_CAP) {
        log.warn({ buddyProfileId, cap: BUDDY_BOOKING_SCAN_CAP },
          'off-app solicitation: buddy booking list hit the scan cap — booking-scoped offense count is a LOWER BOUND');
      }
      let bookingOffenses = 0;
      if (buddyBookingIds.length > 0) {
        const { count: scoped, error: scopedErr } = await svcClient
          .from('buddy_booking_events')
          .select('id', { count: 'exact', head: true })
          .eq('event', 'off_app_solicitation_warning')
          .in('booking_id', buddyBookingIds);
        if (scopedErr) {
          log.error({ err: scopedErr, buddyProfileId },
            'off-app solicitation: booking-scoped offense count FAILED — using actor-scoped count only');
        } else {
          bookingOffenses = scoped ?? 0;
        }
      }

      // Cumulative offenses INCLUDING this message. The warning row was inserted above, so a successful
      // insert is already in the count; when the insert failed the offense still happened and is added
      // back explicitly, so a broken audit write cannot buy a repeat offender an extra strike. The third
      // flagged message is the one that alerts; re-basing the comparison would make it four strikes.
      const offenseCount = Math.max(actorOffenses, bookingOffenses) + (warnErr ? 1 : 0);

      // At the threshold, and with every such message after it: make sure that there is one open case for
      // this buddy and that the administrators know of it. The notifier does only what is missing, so the
      // messages after the third add to the count in the case and alert nobody again. After an administrator
      // closed the case, the next message opens a new one and alerts with the number until then.
      //
      // NOT a suspension: the row in rent_buddy_profiles is an administrator's to change, with the Suspend
      // step that exists (POST /rent-a-buddy/admin/buddies/:buddyId/suspend). And it is confidential: an
      // administrator who is this buddy, or who is on a booking with such a message, is neither told nor
      // shown the case (the notifier, and lib/adminOwnCases.ts for every list).
      if (offenseCount >= threshold) {
        await alertOffAppCase(svcClient, log, { buddyUserId: senderId, bookingId, messageId, excerpt: body.slice(0, 120), offenceCount: offenseCount });
      }
    } catch (err) {
      log.error({ err }, 'off-app solicitation post-processing threw');
    }
  })();
}

/* ---------------------------------------------------------------------------
 * POST /api/threads/:threadId/media
 * ---------------------------------------------------------------------------
 * Create a media message in a thread.
 * The client has already uploaded the file via POST /api/media/upload and
 * passes back the returned URL.  This route inserts the message row with
 * the media fields (migration 0152_messages_media.sql) and returns the
 * full message object.
 */
router.post('/threads/:threadId/media', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { threadId } = req.params;
  if (!isUuid(threadId)) { sendError(res, 'invalid_payload', 'Invalid thread id'); return; }

  const mediaUrl = typeof req.body?.mediaUrl === 'string' ? req.body.mediaUrl.trim() : '';
  if (!mediaUrl) { sendError(res, 'invalid_payload', 'mediaUrl is required'); return; }

  const mediaTypeRaw = typeof req.body?.mediaType === 'string' ? req.body.mediaType : null;
  if (mediaTypeRaw !== 'image' && mediaTypeRaw !== 'video') {
    sendError(res, 'invalid_payload', "mediaType must be 'image' or 'video'");
    return;
  }

  const thumbnailUrl = typeof req.body?.thumbnailUrl === 'string' ? req.body.thumbnailUrl.trim() : null;
  const durationSecondsRaw = req.body?.durationSeconds;
  const durationSeconds =
    typeof durationSecondsRaw === 'number' && Number.isFinite(durationSecondsRaw) && durationSecondsRaw >= 0
      ? Math.round(durationSecondsRaw)
      : null;

  // Optional caption
  const body = typeof req.body?.body === 'string' ? req.body.body.trim().slice(0, 4000) : null;

  const clientId = typeof req.body?.clientId === 'string' ? req.body.clientId.slice(0, 64) : null;

  // Emergency kill switches (media one previously ignored here — audit).
  // Fail-CLOSED: an unreadable stop engages, AND a service client we do not have
  // is the same unknown rather than a pass. See the note on the text-send door
  // above; `degraded_unavailable` and not `feature_disabled`, because nobody
  // engaged a stop — we could not look.
  const flagSc = getServiceClient();
  {
    const unknown = messagingStopUnknownRefusal(flagSc);
    if (unknown) { sendError(res, unknown.code, unknown.message); return; }
  }
  if (await isKillSwitchEngaged(flagSc!, 'disable_messaging')) {
    sendError(res, 'feature_disabled', 'Messaging is temporarily disabled');
    return;
  }
  if (await isKillSwitchEngaged(flagSc!, 'disable_media_uploads')) {
    sendError(res, 'feature_disabled', 'Media uploads are temporarily disabled');
    return;
  }

  // Audit security fix: previously ANY external URL was accepted (hotlink/
  // tracker/other-user-object injection). Media must live in our own storage.
  if (!appStorageUrlInfo(mediaUrl)) {
    sendError(res, 'invalid_payload', 'mediaUrl must be an uploaded app media URL (use /api/media/upload first)');
    return;
  }
  if (thumbnailUrl && !appStorageUrlInfo(thumbnailUrl)) {
    sendError(res, 'invalid_payload', 'thumbnailUrl must be an uploaded app media URL');
    return;
  }

  // Verify thread membership
  const { data: membership, error: membershipErr } = await withoutBlockedSeats(client, { threadId, userId: user.id }, client
    .from('message_thread_members')
    .select('user_id, left_at')
    .eq('thread_id', threadId)
    .eq('user_id', user.id)
    .is('left_at', null)
    .maybeSingle());

  if (membershipErr) { refuseUnreadableAccess(req, res, 'message_thread_members', { err: membershipErr, threadId, userId: user.id }); return; }
  if (!membership) { sendError(res, 'forbidden', 'Not a member of this thread'); return; }
  if ((membership as any).left_at !== null) { sendError(res, 'forbidden', 'You no longer have access to this thread'); return; }

  // Block guard for 1:1 threads — same as the text-send handler (audit MSG-1).
  // Without it a blocked user could keep sending photos/videos through a
  // pre-existing thread, since blocking never closes an existing thread.
  // Fail-closed via isBlockedBetween.
  {
    const blockSc = getServiceClient() ?? client;
    const { data: otherMembers, error: otherMembersErr } = await withoutBlockedSeats(client, { threadId }, client
      .from('message_thread_members')
      .select('user_id')
      .eq('thread_id', threadId)
      .is('left_at', null)
      .neq('user_id', user.id));
    // isBlockedBetween IS fail-closed — but it is only REACHED when the roster
    // read produced exactly one other member. supabase-js resolves on a database
    // error, so an unreadable message_thread_members gave `data: null`, an empty
    // roster, and the guard was skipped entirely: the fail-closed block check
    // was never called, and the message went to someone who may have blocked the
    // sender. A guard's posture is worth nothing if its INPUT can silently make
    // it unreachable. Whether this is a 1:1 thread is now something we must
    // KNOW, not something we assume from an empty result.
    if (otherMembersErr) {
      req.log.error({ err: otherMembersErr, threadId },
        'thread roster read failed — cannot determine whether this is a blocked 1:1 thread; refusing the send');
      sendError(res, 'degraded_unavailable', 'We could not verify this conversation right now. Please try again shortly.');
      return;
    }
    const others = ((otherMembers as any[]) ?? []).map((m) => m.user_id as string);
    if (others.length === 1 && others[0] && await isBlockedBetween(blockSc, user.id, others[0])) {
      sendError(res, 'forbidden', 'You cannot message this user'); return;
    }
  }

  // Finding #14 fix: E2EE threads must never accept plaintext media messages.
  // This endpoint has no attachment-encryption path yet, so fail closed —
  // same posture as the text handler's ciphertext-required guard above.
  // ORDERING: AUTHORIZATION FIRST, PAYLOAD SEMANTICS AFTER.
  //
  // This block sat ABOVE the membership check when it was written, and
  // src/test/telegraphMembershipHonesty.test.ts caught it: a genuine non-member
  // sending a foreign storage key got `400 invalid_payload` where every other
  // site in that fourteen-site table answers `403 forbidden`. Two things were
  // wrong with that. The refusal a stranger sees must not depend on what they
  // sent — §20.7's control asserts exactly that, "refused with the same words" —
  // and answering "that upload belongs to someone else" to a caller who may not
  // write to this thread at all tells them something about an object they have
  // no standing to ask about. A member who sends a foreign key still gets the
  // 400 below; a non-member never reaches it.

  // OUR HOST IS NOT YOUR OBJECT. `appStorageUrlInfo` answers only the first
  // question, and the comment above named "other-user-object injection" as
  // something it had closed — it had not. A sender could store ANOTHER user's
  // private storage key here, and `lib/mediaAccess.ts` branch 3c then resolved
  // the object BY media_url and authorised every member of this thread. Since
  // `post-media` is a PRIVATE bucket, that composed into a read of someone
  // else's bytes, not merely a misleading preview.
  //
  // `accountDeletionOrphanedMedia.test.ts` has described this write in exactly
  // those terms for as long as the deletion collector has had to defend against
  // it: "a sender can store a key belonging to somebody else and the row is
  // entirely legitimate". It is no longer legitimate.
  //
  // THREE VERDICTS, and only one of them refuses.
  //   foreign_storage        — a uuid segment that is not the sender. REFUSED.
  //   unattributable_storage — no uuid segment at all (`dm/photo.jpg` and every
  //                            other non-uuid prefix). ACCEPTED: it names no
  //                            victim, and refusing it would break objects this
  //                            product has always written.
  //   own_storage / external — accepted; `external` cannot reach here because
  //                            appStorageUrlInfo has refused it above.
  // The refusal names no other user's id, so it is not an ownership oracle.
  for (const [field, url] of [['mediaUrl', mediaUrl], ['thumbnailUrl', thumbnailUrl]] as const) {
    if (!url) continue; if (recordingOf(url)) { sendError(res, 'invalid_payload', ONLY_AS_VOICE_MESSAGE); return; }
    const origin = classifyMemoryMediaUrl(storedFileAddress(url), user.id); // every address form of our storage, as one path
    if (origin.verdict === 'foreign_storage' || namesAnotherPersonsFile(url, user.id)) { // also an image the server made for a trip, event or place
      req.log.warn(
        { field, threadId, senderId: user.id, bucket: origin.verdict === 'external' ? null : origin.bucket },
        'thread media send refused: the storage key belongs to another user',
      );
      sendError(res, 'invalid_payload', `${field} is someone else's upload. Upload your own file first.`);
      return;
    }
  }

  const { data: threadMetaForMedia, error: threadMetaForMediaErr } = await client
    .from('message_threads')
    .select('is_e2ee, status')
    .eq('id', threadId)
    .maybeSingle();
  if (threadMetaForMediaErr) {
    // An unreadable flag read as `is_e2ee: false` and let a plaintext media
    // message through the one gate that exists to stop it.
    req.log.error({ err: threadMetaForMediaErr, threadId },
      'thread E2EE flag read failed on the media path — refusing rather than admitting plaintext media to an E2EE thread');
    sendError(res, 'degraded_unavailable', 'We could not verify this conversation right now. Please try again shortly.');
    return;
  }
  if (!threadAcceptsWrites(threadMetaForMedia as { status?: unknown } | null)) { sendError(res, 'forbidden', THREAD_ARCHIVED_MESSAGE, { reason: 'TELEGRAPH_POLICY_THREAD_ARCHIVED' }); return; } if ((threadMetaForMedia as any)?.is_e2ee === true) {
    sendError(res, 'e2ee_thread', 'Media messages are not supported on end-to-end encrypted threads');
    return;
  }

  const sc = client; if (await refuseRestrictedSend(req, res, getServiceClient() ?? client, threadId, user.id)) return; if (await refuseRetainedTripThreadSend(res, getServiceClient() ?? client, threadId, user.id)) return; const again = () => findEarlierMedia(sc, { threadId, senderId: user.id, clientId }, { mediaUrl, mediaType: mediaTypeRaw, body }); let looked: ReturnType<typeof again> | undefined; const look = () => (looked ??= again()); if (await refuseByGroupControls(res, client, getServiceClient() ?? client, threadId, user.id, { contribution: 'post', media: true, text: body }, async () => (await look()).kind !== 'none')) return; const earlier = await look(); if (earlier.kind === 'found') { res.status(200).json(storedMediaAnswer(earlier.row, clientId)); return; } if (earlier.kind === 'refused') { req.log.warn({ err: earlier.err, threadId, code: earlier.code }, 'repeated media message not answered'); sendError(res, earlier.code, earlier.message, { reason: earlier.reason }); return; } /* the app repeats a photo or video whose answer was lost under the same clientId; it gets the first message, and spends no allowance */ if (await refuseSendOverRate(req, res, getServiceClient() ?? client, user.id, threadId)) return; // §22: the burst limit was on the text door alone; census-trips §86: the trip's record, before the allowance is spent; §30A.12: a host's group controls before the allowance (lane T-GRP)
  const now = new Date().toISOString();

  const { data: msg, error: msgErr } = await sc
    .from('messages')
    .insert({
      thread_id: threadId,
      sender_id: user.id,
      body: body ?? '',
      created_at: now,
      msg_type: 'media',
      media_url: mediaUrl,
      media_type: mediaTypeRaw,
      media_thumbnail_url: thumbnailUrl,
      media_duration_seconds: durationSeconds, ...(earlier.key ? { idempotency_key: earlier.key } : {}),
    })
    .select('id, thread_id, sender_id, body, created_at, msg_type, media_url, media_type, media_thumbnail_url, media_duration_seconds')
    .single();

  if (msgErr && earlier.key && isIdempotencyConflict(msgErr)) { const won = await again(); if (won.kind === 'found') { res.status(200).json(storedMediaAnswer(won.row, clientId)); return; } if (won.kind === 'refused' && won.code === 'conflict') { sendError(res, won.code, won.message, { reason: won.reason }); return; } } if (msgErr || !msg) { // two at once: the index lets one win, and the other is answered with it. If that one cannot be read, the 500 below says "not known", since it is in the chat
    req.log.error({ err: msgErr }, 'media message insert failed');
    sendError(res, 'db_error', msgErr?.message ?? 'Failed to insert media message');
    return;
  }

  // Update thread last_message_at (best-effort)
  try {
    await sc
      .from('message_threads')
      .update({ last_message_at: now })
      .eq('id', threadId);
  } catch { /* non-fatal */ }

  void notifyNewMessage(getServiceClient() ?? sc, { threadId, senderId: user.id, messageId: msg.id, msgType: 'media', nowMs: Date.parse(now) }, { log: req.log }); // census-telegraph T256 (the media door) · Publish real-time event to thread members
  try {
    await publishMessageCreated(sc, threadId, { // T154 (V-TR F1): one publisher for every door — the drainer owns message.created when fan-out is in force
      type: 'message.created',
      payload: {
        id: msg.id,
        threadId: msg.thread_id,
        senderId: msg.sender_id,
        body: msg.body ?? '',
        msgType: 'media',
        mediaUrl: (msg as any).media_url,
        mediaType: (msg as any).media_type,
        mediaThumbnailUrl: (msg as any).media_thumbnail_url ?? null,
        mediaDurationSeconds: (msg as any).media_duration_seconds ?? null,
        createdAt: msg.created_at,
        clientId,
      },
    });
  } catch (err) {
    req.log.warn({ err }, 'media message realtime publish failed (non-fatal)');
  }

  res.status(201).json({
    id: msg.id,
    threadId: msg.thread_id,
    senderId: msg.sender_id,
    body: msg.body ?? '',
    deleted: false,
    createdAt: msg.created_at,
    editedAt: null,
    displayBody: msg.body ?? '',
    originalBody: msg.body ?? '',
    originalLanguage: null,
    translated: false,
    translationStatus: null,
    translationLabel: null,
    canShowOriginal: false,
    msgType: 'media',
    subtype: null,
    clientId,
    replyToId: null,
    mediaUrl: (msg as any).media_url,
    mediaType: (msg as any).media_type,
    mediaThumbnailUrl: (msg as any).media_thumbnail_url ?? null,
    mediaDurationSeconds: (msg as any).media_duration_seconds ?? null,
  });
});

/* ---------------------------------------------------------------------------
 * POST /api/messages/:messageId/translate/retry
 * ---------------------------------------------------------------------------
 * Re-triggers translation for a message where status = 'failed'.
 * Only the thread members can trigger this.
 */
router.post('/messages/:messageId/translate/retry', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const { messageId } = req.params;
  if (!isUuid(messageId)) { sendError(res, 'invalid_payload', 'Invalid message id'); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  // Fetch message + verify membership.
  const sequenceOn = await sequenceStateEnabled(sc);
  const { data: msgRow, error: msgErr } = await sc
    .from('messages')
    .select(sequenceOn
      ? 'id, thread_id, sender_id, body, deleted_at, original_language, created_at, sequence'
      : 'id, thread_id, sender_id, body, deleted_at, original_language, created_at')
    .eq('id', messageId)
    .maybeSingle();

  // T344/T363, §17.8. supabase-js RESOLVES on a database failure, so a dropped
  // error arrived here as `data: null` — indistinguishable from a message that does not exist — and
  // this route answered a confident 404. A 404 is the one refusal a caller acts
  // on by GIVING UP; an outage is not a deletion. `degraded_unavailable` is this
  // codebase's own code for "the check was NOT PERFORMED" and the only code
  // marked retryable (lib/http.ts RETRYABLE_CODES). A genuinely absent message
  // still gets the 404 it deserves, one line below.
  if (msgErr) {
    req.log.error({ err: msgErr, messageId },
      'messages read failed on translate retry — refusing rather than reporting the message as nonexistent');
    sendError(res, 'degraded_unavailable', 'We could not read that message right now. Please try again shortly.');
    return;
  }
  if (!msgRow) { sendError(res, 'not_found', 'Message not found'); return; }
  const m = msgRow as any;
  if (m.deleted_at) { sendError(res, 'invalid_payload', 'Cannot retry translation on a deleted message'); return; }

  // E-2: refuse translation for E2EE threads — server cannot read ciphertext.
  // Third instance of the same shape as the two send paths: an unchecked
  // `.error` made an unreadable message_threads read as `is_e2ee: false` and
  // the gate was skipped, running the translation pipeline over a message from
  // a thread whose contract is that the server never processes its contents.
  // That the ciphertext column would probably yield nothing useful is not the
  // guarantee; the gate is.
  const { data: threadMetaForTranslate, error: threadMetaForTranslateErr } = await sc
    .from('message_threads')
    .select('is_e2ee')
    .eq('id', m.thread_id)
    .maybeSingle();
  if (threadMetaForTranslateErr) {
    req.log.error({ err: threadMetaForTranslateErr, threadId: m.thread_id, messageId },
      'thread E2EE flag read failed on the translate path — refusing rather than translating a possibly E2EE message');
    sendError(res, 'degraded_unavailable', 'We could not verify this conversation right now. Please try again shortly.');
    return;
  }
  if ((threadMetaForTranslate as any)?.is_e2ee === true) {
    sendError(res, 'e2ee_thread', 'Translation is unavailable for end-to-end encrypted messages');
    return;
  }

  if (!threadMetaForTranslate || threadMetaForTranslate.is_e2ee !== false) {
    sendError(res, 'forbidden', 'Conversation unavailable');
    return;
  }
  const boundOn = await historyBoundEnabled(sc);
  const member = client.from('message_thread_members');
  const { data: mem, error: memErr } = await withoutBlockedSeats(client, { threadId: m.thread_id, userId: user.id }, (sequenceOn
    ? member.select(boundOn
      ? 'user_id, visible_from_at, visible_from_sequence, visible_until_sequence'
      : 'user_id, trip_return_from_at, visible_from_sequence, visible_until_sequence')
    : member.select(boundOn ? 'user_id, visible_from_at' : 'user_id, trip_return_from_at'))
    .eq('thread_id', m.thread_id)
    .eq('user_id', user.id)
    .is('left_at', null)
    .maybeSingle());

  if (memErr) { refuseUnreadableAccess(req, res, 'message_thread_members', { err: memErr, threadId: m.thread_id, userId: user.id }); return; }
  if (!mem || !withinWindow(m.created_at, visibleFromOf(mem, boundOn), { senderId: m.sender_id, viewerId: user.id })
    || (sequenceOn && !withinSequenceWindow(m, mem as any, user.id))
    || await isBlockedBetween(sc, user.id, m.sender_id)) {
    sendError(res, 'forbidden', 'Message unavailable');
    return;
  }

  // Check this user has a failed translation row.
  const { data: tRow, error: tRowErr } = await sc
    .from('message_translations')
    .select('id, status')
    .eq('message_id', messageId)
    .eq('recipient_id', user.id)
    .maybeSingle();

  // §20.7. "No failed translation to retry" is a statement about what exists. An
  // unreadable `message_translations` used to make it, and the caller — whose
  // message really did fail to translate — was told there was nothing to retry.
  if (tRowErr) { refuseUnreadableAccess(req, res, 'message_translations', { err: tRowErr, messageId, userId: user.id }); return; }
  if (!tRow || tRow.status !== 'failed') {
    sendError(res, 'invalid_payload', 'No failed translation to retry');
    return;
  }

  // An edit invalidates the whole thread. A retry claims only one failed receipt.
  const { data: claim, error: claimError } = await sc.from('message_translations')
    .update({ status: 'pending', translated_body: null, error_message: null, updated_at: new Date().toISOString() })
    .eq('id', tRow.id).eq('message_id', messageId).eq('recipient_id', user.id).eq('status', 'failed')
    .select('id, updated_at').maybeSingle();
  if (claimError) { refuseUnreadableAccess(req, res, 'message_translations', { err: claimError, messageId }); return; }
  if (!claim || claim.id !== tRow.id) {
    sendError(res, 'invalid_payload', 'No failed translation to retry');
    return;
  }
  res.status(202).json({ status: 'retry_queued', messageId });

  try {
    const { data: senderProfile, error: senderProfileErr } = await sc
      .from('profiles')
      .select('preferred_language, preferred_message_language')
      .eq('id', m.sender_id)
      .maybeSingle();
    const senderLanguage = senderLanguageFrom(senderProfile, senderProfileErr);
    await translateMessageForThread(sc, {
      messageId, body: m.body, senderId: m.sender_id, threadId: m.thread_id,
      retryRecipientId: user.id,
      senderPreferredLanguage: senderLanguage.preferredLanguage,
      senderPreferenceUnreadable: senderLanguage.unreadable,
      logger: req.log,
    });
  } finally {
    // If a check retired this attempt without writing an outcome, leave it retryable.
    // The database timestamp fences edits and any newly delivered translation.
    const { error } = await sc.from('message_translations')
      .update({ status: 'failed', error_message: 'retry_incomplete' })
      .eq('id', claim.id).eq('recipient_id', user.id).eq('message_id', messageId)
      .eq('status', 'pending').eq('updated_at', claim.updated_at);
    if (error) req.log.warn({ code: error.code }, 'translation retry cleanup unavailable');
  }
});

/* ---------------------------------------------------------------------------
 * PATCH /api/threads/:threadId/messages/:messageId
 * ---------------------------------------------------------------------------
 * Sender only. Updates message body, sets edited_at, invalidates + regenerates
 * translations.
 */
router.patch('/threads/:threadId/messages/:messageId', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const { threadId, messageId } = req.params;
  if (!isUuid(threadId)) { sendError(res, 'invalid_payload', 'Invalid thread id'); return; }
  if (!isUuid(messageId)) { sendError(res, 'invalid_payload', 'Invalid message id'); return; }

  const newBody = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  if (!newBody) { sendError(res, 'invalid_payload', 'body is required'); return; }
  if (newBody.length > 4000) { sendError(res, 'invalid_payload', 'body must be 4000 characters or fewer'); return; }

  // Verify thread membership.
  // Departed members keep their row with left_at stamped, so this gate must
  // exclude them explicitly — see the POST /threads/:threadId/e2ee gate above.
  const { data: mem, error: memErr } = await withoutBlockedSeats(client, { threadId, userId: user.id }, client
    .from('message_thread_members')
    .select('user_id')
    .eq('thread_id', threadId)
    .eq('user_id', user.id)
    .is('left_at', null)
    .maybeSingle());
  if (memErr) { refuseUnreadableAccess(req, res, 'message_thread_members', { err: memErr, threadId, userId: user.id }); return; }
  if (!mem) { sendError(res, 'forbidden', 'Not a member of this thread'); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  // Fetch message — must exist, belong to this thread, not deleted, and be owned by caller.
  const { data: msgRow, error: msgErr } = await sc
    .from('messages')
    .select('id, thread_id, sender_id, body, deleted_at')
    .eq('id', messageId)
    .eq('thread_id', threadId)
    .maybeSingle();

  // T344/T363, §17.8. supabase-js RESOLVES on a database failure, so a dropped
  // error arrived here as `data: null` — indistinguishable from a message that does not exist — and
  // this route answered a confident 404. A 404 is the one refusal a caller acts
  // on by GIVING UP; an outage is not a deletion. `degraded_unavailable` is this
  // codebase's own code for "the check was NOT PERFORMED" and the only code
  // marked retryable (lib/http.ts RETRYABLE_CODES). A genuinely absent message
  // still gets the 404 it deserves, one line below.
  if (msgErr) {
    req.log.error({ err: msgErr, messageId, threadId },
      'messages read failed on edit — refusing rather than reporting the message as nonexistent');
    sendError(res, 'degraded_unavailable', 'We could not read that message right now. Please try again shortly.');
    return;
  }
  if (!msgRow) { sendError(res, 'not_found', 'Message not found'); return; }
  const m = msgRow as any;
  if (m.deleted_at) { sendError(res, 'invalid_payload', 'Cannot edit a deleted message'); return; }
  if (m.sender_id !== user.id) { sendError(res, 'forbidden', 'Only the sender can edit this message'); return; } if (await refuseEditOnEncryptedThread(sc, req, res, threadId, messageId)) return; if (await refuseEditByWriteRules(client, res, threadId, user.id, newBody)) return; // WP-08: never write an edit in the clear on an E2EE thread. And an edited text reaches the others like a new one, so it asks the same rules
  if (refuseRecordingByEdit(res, newBody, m.body)) return;
  const now = new Date().toISOString();

  // ── §7.5 version history (T80) ────────────────────────────────────────────
  // The previous body is recorded BEFORE `messages.body` is overwritten, and
  // the ordering is the guarantee, not a style choice: overwrite-then-record
  // loses the old text for good the first time the record fails. See
  // `services/telegraph/messageEdits.ts` for why the absent-table branch is
  // narrow and why it degrades loudly instead of refusing.
  const previousBody = (m.body as string | null) ?? null;
  let recordedVersion: number | null = null;
  let historyUnavailable = false;

  const { data: existingEdits, error: existingEditsErr } = await sc
    .from('message_edits')
    .select('version')
    .eq('message_id', messageId);

  if (existingEditsErr && isEditHistorySchemaAbsent(existingEditsErr)) {
    // Migration 2811 is unapplied on this deployment. Let the edit through,
    // but do not pretend a version was kept.
    historyUnavailable = true;
    req.log.warn({ messageId, err: existingEditsErr },
      'message_edits absent — editing without version history (migration 2811 unapplied)');
  } else if (existingEditsErr) {
    // NOT the schema gap: an unreadable history means the next version number
    // is unknown, and writing the body now would lose `previousBody` with
    // nothing recording it.
    req.log.error({ err: existingEditsErr, messageId },
      'message_edits read failed on edit — refusing rather than overwriting the body unrecorded');
    sendError(res, 'degraded_unavailable', 'We could not record this edit right now. Please try again shortly.');
    return;
  } else {
    const version = nextEditVersion(((existingEdits ?? []) as any[]).map((e) => ({ version: Number(e.version) })));
    // The columns are named HERE rather than built by a helper. A payload the
    // checker cannot resolve statically is a write it cannot verify against the
    // live schema at all — a whole row of unverified column names, which is the
    // worst kind of blind spot for a table this new. There is one call site, so
    // the helper was buying nothing but that blindness.
    const { error: insertEditErr } = await sc
      .from('message_edits')
      .insert({
        message_id: messageId,
        editor_id: user.id,
        version,
        previous_body: previousBody,
        edited_at: now,
      });

    if (insertEditErr && isEditHistorySchemaAbsent(insertEditErr)) {
      historyUnavailable = true;
      req.log.warn({ messageId, err: insertEditErr },
        'message_edits absent on insert — editing without version history');
    } else if (insertEditErr) {
      req.log.error({ err: insertEditErr, messageId, version },
        'message_edits insert failed — refusing the edit so the previous body survives');
      sendError(res, 'degraded_unavailable', 'We could not record this edit right now. Please try again shortly.');
      return;
    } else {
      recordedVersion = version;
    }
  }

  const { data: edited, error: updateErr } = await sc
    .from('messages')
    .update({ body: newBody, edited_at: now })
    .eq('id', messageId).is('deleted_at', null).select('id');

  if (updateErr || !edited?.length) {
    // Compensate the version row we already wrote. Left behind it would claim
    // an edit that never happened AND burn that version number under
    // UNIQUE (message_id, version), so the next real edit would collide.
    if (recordedVersion !== null) {
      const { error: rollbackErr } = await sc
        .from('message_edits')
        .delete()
        .eq('message_id', messageId)
        .eq('version', recordedVersion);
      if (rollbackErr) {
        req.log.error({ err: rollbackErr, messageId, version: recordedVersion },
          'message_edits compensation failed — an orphan version row remains for this message');
      }
    }
    if (!updateErr) { sendError(res, 'invalid_payload', 'Cannot edit a deleted message'); return; } req.log.error({ err: updateErr }, 'message edit failed'); // no row: it was withdrawn since it was read above
    sendError(res, 'db_error', updateErr.message);
    return;
  }

  res.status(200).json({
    id: messageId,
    threadId,
    senderId: user.id,
    body: newBody,
    deleted: false,
    editedAt: now,
    // §7.5's second noun, and an honest report when it could not be kept. A
    // client must not offer "view edit history" off an edit that recorded none.
    versionHistory: historyUnavailable
      ? { recorded: false, version: null, reason: EDIT_HISTORY_UNAVAILABLE }
      : { recorded: true, version: recordedVersion },
  });
  checkForOffAppWords(req.log, { threadId, messageId, senderId: user.id, body: newBody, edited: true }); // as for a message that is sent, once per message
  // Durable invalidation when the kernel is active; direct otherwise.
  void publishMessageMutation(
    sc,
    threadId,
    { type: 'message.updated', payload: { messageId, editedAt: now } },
    { excludeUserId: user.id },
  );

  // Invalidate existing translations and regenerate for updated body.
  await markTranslationsPending(sc, messageId);

  const { data: senderProfile, error: senderProfileErr } = await sc
    .from('profiles')
    .select('preferred_language, preferred_message_language')
    .eq('id', user.id)
    .maybeSingle();
  // T344/T363 — the error is BOUND. supabase-js RESOLVES on a database
  // failure, so the old `?? 'en'` turned an unreadable `profiles` into a
  // durable stored claim that this sender had chosen English. One shared
  // interpreter now decides what the read actually established.
  const senderLanguage = senderLanguageFrom(senderProfile, senderProfileErr);

  translateMessageForThread(sc, {
    messageId,
    body: newBody,
    senderId: user.id,
    threadId,
    senderPreferredLanguage: senderLanguage.preferredLanguage,
    senderPreferenceUnreadable: senderLanguage.unreadable,
    logger: req.log,
  }).catch(() => {});
});

/* ---------------------------------------------------------------------------
 * GET /api/threads/:threadId/messages/:messageId/edits
 * ---------------------------------------------------------------------------
 * Telegraph §7.5 / census T80 — the READ half of version history. Without it
 * the PATCH writer above would be another write-only table, which is exactly
 * the shape T119 recorded against `saved_messages`.
 *
 * A previous body IS message content, so it is authorized like message content
 * and RE-AUTHORIZED at read time (§14.2 "read authorization is dynamic"):
 *   - the caller is an ACTIVE member of the message's thread;
 *   - the message is not deleted/unsent — §7.4 says an unsent message leaves
 *     normal retrieval, and its drafts must not outlive it;
 *   - the message is inside the caller's §14.3 history window when the bound
 *     is on, so a member who joined later cannot read back through it.
 *
 * FAILS CLOSED. supabase-js RESOLVES a PostgREST refusal as `{data: null,
 * error}`, so every read here is error-checked and an unreadable table becomes
 * a named 503 — never `{ versions: [] }`, which would assert to the caller that
 * this message has never been edited.
 *
 * CALLED by the client's Edit history sheet since WP-08 (census-telegraph §38).
 */
router.get('/threads/:threadId/messages/:messageId/edits', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { threadId, messageId } = req.params;
  if (!isUuid(threadId)) { sendError(res, 'invalid_payload', 'Invalid thread id'); return; }
  if (!isUuid(messageId)) { sendError(res, 'invalid_payload', 'Invalid message id'); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  const boundOn = await historyBoundEnabled(sc);
  // Literal projections keep both the general window and the required
  // 4329 return floor visible to check:write-path-columns.
  const membershipQuery = boundOn
    ? sc.from('message_thread_members').select('user_id, left_at, visible_from_at')
    : sc.from('message_thread_members').select('user_id, left_at, trip_return_from_at');
  const { data: membership, error: membershipErr } = await withoutBlockedSeats(sc, { threadId, userId: user.id }, membershipQuery
    .eq('thread_id', threadId)
    .eq('user_id', user.id)
    .maybeSingle());

  if (membershipErr) { refuseUnreadableAccess(req, res, 'message_thread_members', { err: membershipErr, threadId, userId: user.id }); return; }
  if (!membership) { sendError(res, 'forbidden', 'Not a member of this thread'); return; }
  if ((membership as any).left_at !== null && (membership as any).left_at !== undefined) {
    sendError(res, 'forbidden', 'You no longer have access to this thread');
    return;
  }

  const { data: msgRow, error: msgErr } = await sc
    .from('messages')
    .select('id, thread_id, sender_id, body, deleted_at, edited_at, created_at, msg_type, subtype')
    .eq('id', messageId)
    .eq('thread_id', threadId)
    .maybeSingle();

  if (msgErr) {
    req.log.error({ err: msgErr, messageId, threadId },
      'edit history: messages read failed — refusing rather than reporting the message as nonexistent');
    sendError(res, 'degraded_unavailable', 'We could not read that message right now. Please try again shortly.');
    return;
  }
  if (!msgRow) { sendError(res, 'not_found', 'Message not found'); return; }
  const msg = msgRow as any;
  // §7.4: an unsent/deleted message is out of normal retrieval, and so are the
  // bodies it used to have. Returning them here would make the edit history a
  // way to read back exactly what deletion was meant to take away.
  if (msg.deleted_at) { sendError(res, 'not_found', 'Message not found'); return; }

  const visibleFrom = visibleFromOf(membership as any, boundOn);
  // Q6, on DIRECT RETRIEVAL. The edit history of a message is the bodies that
  // message used to have; for the caller's own message those are the caller's
  // own words, and §14.3 was never about withholding a person's own history
  // from them. Active membership (checked above) and the §7.4 tombstone rule
  // (checked above) both still refuse first.
  if (!withinWindow(msg.created_at, visibleFrom, { senderId: msg.sender_id, viewerId: user.id })) {
    sendError(res, 'forbidden', 'That message is outside the part of this conversation you can see');
    return;
  }

  const { data: editRows, error: editErr } = await sc
    .from('message_edits')
    .select('version, previous_body, editor_id, edited_at')
    .eq('message_id', messageId);

  if (editErr) {
    // Both branches refuse; they differ only in what the log says. An absent
    // table is a deployment fact (migration 2811) and an unreadable one is an
    // outage, and NEITHER is "this message has never been edited".
    if (isEditHistorySchemaAbsent(editErr)) {
      req.log.warn({ messageId, err: editErr }, 'edit history unavailable: message_edits absent (migration 2811 unapplied)');
      sendError(res, 'degraded_unavailable', EDIT_HISTORY_UNAVAILABLE);
      return;
    }
    req.log.error({ err: editErr, messageId }, 'message_edits read failed — refusing rather than reporting no edit history');
    sendError(res, 'degraded_unavailable', 'We could not load this message’s edit history right now. Please try again shortly.');
    return;
  }

  res.status(200).json({
    messageId,
    threadId,
    senderId: (msg.sender_id as string | null) ?? null,
    ...(await (async () => { const wl = await withholdLocationAcrossBlocks(sc, user.id, [msg]); const hide = wl.withheld.size > 0, held = wl.rows[0].body; /* a place, or a crew call line that names its starter */ const now = (await applySharedCardTruth(sc, user.id, [msg], { threadId, log: req.log })).rows[0]; return { /* census-telegraph T448: a card's current body is its source NOW; its old versions carry nothing from the source */ // PR-TREL-5: a location's history across a block is the placeholder, every version
    currentBody: hide ? held : ((now.body as string | null) ?? null),
    editedAt: (msg.edited_at as string | null) ?? null,
    versions: orderEditsNewestFirst(((editRows ?? []) as any[]).map((e) => (hide ? { ...e, previous_body: held } : isSharedCardRow(msg) ? { ...e, previous_body: withheldCardBody({ ...msg, body: e.previous_body }) } : e))) }; })()),
  });
});

/* ---------------------------------------------------------------------------
 * GET /api/trips/:tripId/chat
 * ---------------------------------------------------------------------------
 * Returns the group chat thread for a trip (creates it on first call).
 * Caller must be an accepted trip member, in any role but `invited`.
 * Also syncs current accepted members into the thread.
 */
router.get('/trips/:tripId/chat', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;

  const { tripId } = req.params;
  if (!isUuid(tripId)) { sendError(res, 'invalid_payload', 'Invalid trip id'); return; }

  // Membership status matters even if the role was retained after departure.
  // The shared policy also recognizes trips created without an owner row.
  const crew = await requireTripMember(sc, tripId, user.id);
  if (!crew) {
    const {data:invited,error} = await sc.from('trip_members').select('role, status')
      .eq('trip_id',tripId).eq('user_id',user.id).eq('role','invited').maybeSingle();
    if (error) { refuseUnreadableAccess(req,res,'trip_members',{err:error,tripId,userId:user.id}); return; }
    if (invited && !['left','removed','declined'].includes(invited.status)) {
      res.status(403).json({error:'forbidden',reason:'pending_invite',message:'Your invite is pending. Accept the invite to join this chat.'});
      return;
    }
    sendError(res,'forbidden','You must be an accepted trip member to access the trip chat');
    return;
  }

  // Get trip metadata for response.
  const { data: trip, error: tripErr } = await sc
    .from('trips')
    .select('id, title, destination_city')
    .eq('id', tripId)
    .maybeSingle();

  // T344/T363, §17.8. supabase-js RESOLVES on a database failure, so a dropped
  // error arrived here as `data: null` — indistinguishable from a trip that does not exist — and
  // this route answered a confident 404. A 404 is the one refusal a caller acts
  // on by GIVING UP; an outage is not a deletion. `degraded_unavailable` is this
  // codebase's own code for "the check was NOT PERFORMED" and the only code
  // marked retryable (lib/http.ts RETRYABLE_CODES). A genuinely absent trip
  // still gets the 404 it deserves, one line below.
  if (tripErr) {
    req.log.error({ err: tripErr, tripId },
      'trips read failed — refusing rather than reporting the trip as nonexistent');
    sendError(res, 'degraded_unavailable', 'We could not open this trip chat right now. Please try again shortly.');
    return;
  }
  if (!trip) { sendError(res, 'not_found', 'Trip not found'); return; }

  try {
    const threadId = await syncTripChatMembers(sc, tripId);
    // An accepted traveler can separately leave chat. Never present a
    // thread as open until the caller's own active interval is confirmed.
    const {data:active,error} = await sc.from('message_thread_members').select('user_id')
      .eq('thread_id',threadId).eq('user_id',user.id).is('left_at',null).maybeSingle();
    if (error) { refuseUnreadableAccess(req,res,'message_thread_members',{err:error,threadId,userId:user.id}); return; }
    if (!active) { sendError(res,'forbidden','You are no longer in this trip chat.'); return; }
    const threadTitle = (trip as any).title ?? (trip as any).destination_city ?? 'Trip Chat';

    res.status(200).json({
      threadId,
      threadType: 'trip',
      title: threadTitle,
      tripId,
      circleOwnerId: null,
    });
  } catch (e) {
    req.log.error({ err: e }, 'syncTripChatMembers failed in GET /trips/:tripId/chat');
    sendError(res, 'db_error', 'Failed to open trip chat');
  }
});

/* ---------------------------------------------------------------------------
 * GET /api/circles/:circleOwnerId/chat
 * ---------------------------------------------------------------------------
 * Returns the group chat thread for a trusted circle (creates it on first call).
 * Caller must be the circle owner OR an accepted circle member.
 * Also syncs current circle members into the thread.
 */
router.get('/circles/:circleOwnerId/chat', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;

  const { circleOwnerId } = req.params;
  if (!isUuid(circleOwnerId)) { sendError(res, 'invalid_payload', 'Invalid circle owner id'); return; }

  // Verify caller is the owner or an accepted member of this circle.
  const isOwner = user.id === circleOwnerId;
  if (!isOwner) {
    const { data: circleMembership, error: circleMembershipErr } = await sc
      .from('circle_memberships')
      .select('other_id')
      .eq('user_id', circleOwnerId)
      .eq('other_id', user.id)
      .maybeSingle();

    if (circleMembershipErr) { refuseUnreadableAccess(req, res, 'circle_memberships', { err: circleMembershipErr, circleOwnerId, userId: user.id }); return; } const blocked = await readBlockExclusions(sc, user.id, { among: [circleOwnerId] }); if (!blocked.ok) { refuseUnreadableAccess(req, res, 'block list', { err: blocked.reason, circleOwnerId, userId: user.id }); return; }
    if (isExcluded(blocked, circleOwnerId)) { sendError(res, 'forbidden', 'You must be a member of this circle to access the circle chat'); return; } if (!circleMembership) { // CB111: across a block, the answer of somebody who is not in the circle
      const { data: invited, error: invitedErr } = await sc.from('circle_invites').select('id').eq('owner_id', circleOwnerId).eq('recipient_id', user.id).eq('status', 'pending').maybeSingle(); if (invitedErr) { refuseUnreadableAccess(req, res, 'circle_invites', { err: invitedErr, circleOwnerId, userId: user.id }); return; } if (invited) { res.status(403).json({ error: 'forbidden', reason: 'pending_invite', message: 'Your invite is pending. Accept the invite to join this chat.' }); return; } sendError(res, 'forbidden', 'You must be a member of this circle to access the circle chat'); // §20.7, as the trip chat above
      return;
    }
  }

  // Get owner profile for title.
  //
  // T344/T363, the second of §15.2's named consequences. The error was dropped,
  // and supabase-js RESOLVES on a database failure, so an unreadable `profiles`
  // arrived here as `data: null` — indistinguishable from a circle owner who
  // does not exist — and this route answered "Circle owner not found". That is
  // a confident statement about the world made from a read that never happened,
  // and the caller acts on it: a 404 tells them the circle is gone, so they stop
  // asking. A `profiles` outage is not the deletion of a circle.
  //
  // `degraded_unavailable` is this codebase's own code for "the check was NOT
  // PERFORMED" and the only code marked retryable (lib/http.ts RETRYABLE_CODES);
  // the same posture the E2EE-flag and thread-roster reads in this file already
  // take. A genuinely absent owner still gets the 404 it deserves.
  const { data: ownerProfile, error: ownerProfileErr } = await sc
    .from('profiles')
    .select('id, name, handle, username, full_name')
    .eq('id', circleOwnerId)
    .maybeSingle();

  if (ownerProfileErr) {
    req.log.error({ err: ownerProfileErr, circleOwnerId },
      'circle owner profile read failed — refusing rather than reporting the circle owner as nonexistent');
    sendError(res, 'degraded_unavailable', 'We could not open this circle chat right now. Please try again shortly.');
    return;
  }
  if (!ownerProfile) { sendError(res, 'not_found', 'Circle owner not found'); return; }

  try { // CB111: while blocks cannot be read nobody can be seated, but the owner still opens the chat they sit in
    const threadId = await syncCircleChatMembers(sc, circleOwnerId, user.id).catch(async (err) => { const own = isOwner ? await ownCircleChatWithoutSync(sc, circleOwnerId) : null; if (!own) throw err; req.log.warn({ err, circleOwnerId }, 'circle chat opened by its owner without a sync: blocks unreadable'); return own; }); // who opens the chat themselves may come back to it
    // The rule of the conversation header and the inbox: a name that the owner hides, or whose choice cannot be read, is
    // not sent to a member. The owner sees their own.
    const threadTitle = circleTitleFor(ownerProfile, await nameVisibilitySet(sc, [circleOwnerId]), user.id);

    res.status(200).json({
      threadId,
      threadType: 'circle',
      title: threadTitle,
      tripId: null,
      circleOwnerId,
    });
  } catch (e) {
    req.log.error({ err: e }, 'syncCircleChatMembers failed in GET /circles/:circleOwnerId/chat');
    sendError(res, 'degraded_unavailable', 'We could not open this circle chat right now. Please try again shortly.');
  }
});

// ── Mute / unmute thread ──────────────────────────────────────────────────────

/**
 * PATCH /api/threads/:threadId/mute
 * Body: { muted: boolean }
 * Toggles muted_at on message_thread_members for the caller.
 */
router.patch('/threads/:threadId/mute', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }
  const { threadId } = req.params;
  const muted = req.body?.muted === true;
  const nowMs = Date.now(); // §45c verifier finding 3: the toggle writes through the ONE notification-choice writer below

  const { data: member, error: memberErr } = await withoutBlockedSeats(sc, { threadId, userId: user.id }, sc
    .from('message_thread_members')
    .select('user_id')
    .eq('thread_id', threadId)
    .eq('user_id', user.id)
    .is('left_at', null)
    .maybeSingle());

  if (memberErr) { refuseUnreadableAccess(req, res, 'message_thread_members', { err: memberErr, threadId, userId: user.id }); return; }
  if (!member) { sendError(res, 'forbidden', 'Not a member of this thread'); return; }

  // MUTED / ALL through writeThreadNotificationChoice, exactly as PUT /notification-policy writes
  // them: with 3760's flag ON that also sets notification_level and clears a temporary mute, so
  // the header icon and the level cannot disagree; with it OFF it is muted_at alone, as before.
  const written = await writeThreadNotificationChoice(sc, threadId, user.id, { level: muted ? 'MUTED' : 'ALL', muteForMinutes: null }, nowMs);

  if (!written.ok) { req.log.error({ threadId, code: written.code }, 'mute thread failed'); sendError(res, 'db_error', 'Your notification setting was not saved. Please try again.'); return; }
  // The answer is the READ-BACK — muted whenever muted_at is set, the policy route's own rule.
  // A toggle that answered what was ASKED is how the icon said "unmuted" over a muted level.
  res.status(200).json({ ok: true, muted: written.state.mutedAt !== null });
});

// ── Leave thread ──────────────────────────────────────────────────────────────

/**
 * POST /api/threads/:threadId/leave
 * Sets left_at for the current user in message_thread_members.
 */
router.post('/threads/:threadId/leave', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }
  const { threadId } = req.params;
  const now = new Date().toISOString();

  const { error: markedError } = await sc
    .from('message_thread_members')
    // If trip withdrawal won the row lock first, the explicit choice
    // still wins. 4329 keeps the original time of closure in that case.
    .update({ left_at: now, trip_access_ended_at: null })
    .eq('thread_id', threadId)
    .eq('user_id', user.id)
    .or('left_at.is.null,trip_access_ended_at.not.is.null');

  const error = tripExitMarkerMissing(markedError) ? await leaveWithoutTripExitMarker(sc, threadId, user.id, now) : markedError; if (error) { req.log.error({ err: error }, 'leave thread failed'); sendError(res, 'db_error', error.message); return; }

  // Invalidate compass cache before response so feed reflects membership change
  await invalidateCompassCache(sc, user.id, "group_leave");

  res.status(200).json({ ok: true });

  publishToUsers([user.id], { type: 'member.left', threadId, payload: { userId: user.id } }); // the person's own devices, which still keep the conversation; below, the remaining members
  void publishToThread(
    sc,
    threadId,
    { type: 'member.left', payload: { userId: user.id } },
    { excludeUserId: user.id },
  );
});

// ── Report thread ─────────────────────────────────────────────────────────────

/**
 * POST /api/threads/:threadId/report
 * Body: { reason: string }
 * Records a user report against a conversation in the unified reports table.
 */
router.post('/threads/:threadId/report', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }
  const { threadId } = req.params;
  if (!isUuid(threadId)) { sendError(res, 'invalid_payload', 'Invalid thread id'); return; }
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
  if (!reason) { sendError(res, 'invalid_payload', 'reason is required'); return; }  if (!(await refuseUnlessReporterSees(sc, req, res, { type: 'thread', id: threadId, userId: user.id }))) return;  // non-members may not report (or snapshot) this thread

  const { data: filedThreadReport, error } = await sc
    .from('reports')
    .insert({
      reporter_id: user.id,
      target_type: 'thread',
      target_id: threadId,
      reason_code: 'other',
      reason_detail: reason,
      severity: 'normal',
    })
    .select('id')
    .maybeSingle();

  if (error) {
    req.log.warn({ err: error }, 'thread report insert failed');
    sendError(res, 'db_error', 'Could not file report');
    return;
  }

  // Telegraph §22: snapshot the reported conversation into restricted
  // moderation storage BEFORE responding, because the content can be deleted
  // the moment the reported party notices. T284 measured what happens without
  // this: deletion blanks `messages.body` in place, so reported content is
  // destroyed rather than restricted.
  //
  // Awaited, but never fatal: a person who has just reported harassment must
  // not be told "could not file report" because a snapshot table was slow. The
  // report is already written; evidence improves it and does not gate it.
  try {
    await captureThreadEvidence(sc, {
      reportId: (filedThreadReport as any)?.id ?? null,
      threadId,
      log: req.log,
    });
  } catch (err) {
    req.log.error({ err, threadId }, 'report evidence: thread capture threw — the report stands without content');
  }

  // Compass: reporter's cache should no longer surface content from this thread
  await invalidateCompassCache(sc, user.id, "thread_report");

  res.status(201).json({ ok: true });

  // Telegraph §13.2 `safety.reported`, to the REPORTER ONLY. census T194:
  // "Not in the union; reports write a row and emit nothing."
  //
  // Not published to the thread, and that is the point. Telling the reported
  // party is the fastest way to get a reporter hurt; telling a group turns a
  // safety action into a public accusation. The reporter gets it because a
  // report whose only feedback is a toast that has already gone is a report
  // people file twice. The payload carries no target identity.
  emitSafetyReported(user.id, {
    reportId: (filedThreadReport as any)?.id ?? null,
    targetType: 'thread',
    filedAt: new Date().toISOString(),
  });
});

// ── Saved messages ─────────────────────────────────────────────────────────────

/**
 * GET /api/me/saved-messages?limit=50
 *
 * The READ half of saved_messages. Until this route existed the table was
 * write-only: both client surfaces offer "Save", the handler below persists it,
 * and nothing anywhere read it back (Telegraph census T119, "persists into a
 * hole"). This is not yet §10.2's "private Memory draft" — it is the projection
 * that makes the save observable at all; promoting a save into a Memory is an
 * owner decision this route does not make.
 *
 * §14.2 "Read authorization is dynamic": a save is not a permanent grant. Every
 * item is RE-AUTHORIZED at read time, against the same rules the thread read
 * applies —
 *   - the caller is still an ACTIVE member of the message's thread
 *     (a departed member's saves stay in the table and stop being returned);
 *   - the message is not deleted / unsent (§7.4 "remove from normal
 *     retrieval/search/projections");
 *   - the message is inside the caller's §14.3 window when the history bound
 *     is enabled.
 * Every read is error-checked and fails CLOSED: supabase-js resolves rather
 * than throws, and a failed read must never be reported as an empty collection
 * (§29 "No silent schema failures that become plausible empty state").
 *
 * CALLED by the client's Saved messages screen since WP-08 (census-telegraph §38).
 */
router.get('/me/saved-messages', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  const limitRaw = Number(req.query.limit ?? 50);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 200) : 50;

  const { data: savedRows, error: savedErr } = await sc
    .from('saved_messages')
    .select('message_id, saved_at')
    .eq('user_id', user.id)
    .order('saved_at', { ascending: false })
    .limit(limit);

  if (savedErr) {
    req.log.error({ err: savedErr }, 'saved_messages read failed');
    sendError(res, 'db_error', savedErr.message);
    return;
  }

  const saved = ((savedRows ?? []) as any[]);
  if (saved.length === 0) { res.status(200).json({ saved: [] }); return; }

  const savedAtById: Record<string, string> = {};
  for (const s of saved) savedAtById[s.message_id as string] = s.saved_at as string;

  const { data: msgRows, error: msgErr } = await sc
    .from('messages')
    .select('id, thread_id, sender_id, body, ciphertext, deleted_at, created_at, msg_type, subtype, content_ref, media_url, media_type, media_thumbnail_url')
    .in('id', Object.keys(savedAtById))
    .is('deleted_at', null);

  if (msgErr) {
    req.log.error({ err: msgErr }, 'saved_messages: messages read failed');
    sendError(res, 'db_error', msgErr.message);
    return;
  }

  const msgs = (await withholdLocationAcrossBlocks(sc, user.id, ((msgRows ?? []) as any[]))).rows; // PR-TREL-5: a saved location from someone now in a block is the placeholder
  if (msgs.length === 0) { res.status(200).json({ saved: [] }); return; }

  const threadIds = Array.from(new Set(msgs.map((m) => m.thread_id as string)));

  const boundOn = await historyBoundEnabled(sc);
  const { data: memRows, error: memErr, leftOut } = await withoutBlockedSeats(sc, { userId: user.id, partly: true }, sc
    .from('message_thread_members')
    .select(membershipSelect('thread_id', boundOn))
    .eq('user_id', user.id)
    .in('thread_id', threadIds)
    .is('left_at', null));

  if (memErr) {
    req.log.error({ err: memErr }, 'saved_messages: membership read failed');
    sendError(res, seatErrorCode(memErr), memErr.message);
    return;
  }

  const visibleFromByThread: Record<string, string | null> = {};
  const activeThreads = new Set<string>();
  for (const m of ((memRows ?? []) as any[])) {
    activeThreads.add(m.thread_id as string);
    visibleFromByThread[m.thread_id as string] = visibleFromOf(m, boundOn);
  }

  const savedCards = await applySharedCardTruth(sc, user.id, msgs.filter((m) => activeThreads.has(m.thread_id as string)), { log: req.log }); /* census-telegraph T448: a saved card is the card as its source is NOW, for this viewer */ const items = (await negotiateStoredMessageRows(sc, savedCards.rows, req.headers))
    .filter((m) => activeThreads.has(m.thread_id as string))
    // Q6: a save of the caller's OWN earlier message survives the rejoin. The
    // `activeThreads` filter above is the §14.2 re-authorization and runs
    // FIRST — a save in a thread the caller has left is still withheld.
    .filter((m) => withinWindow(m.created_at, visibleFromByThread[m.thread_id as string] ?? null,
                                { senderId: m.sender_id, viewerId: user.id }))
    .map((m) => ({
      messageId: m.id as string,
      threadId: m.thread_id as string,
      senderId: (m.sender_id as string | null) ?? null,
      body: m.ciphertext && !m.body ? null : ((m.body as string | null) ?? null), // null: encrypted, to be read in the chat (as the thread read answers it)
      createdAt: m.created_at as string,
      savedAt: savedAtById[m.id as string],
      msgType: (m.msg_type as string) ?? 'text',
      subtype: (m.subtype as string | null) ?? null, ...(!m.structured_fallback && savedCards.truth.has(m.id as string) ? { card: savedCards.truth.get(m.id as string) } : {}),
      mediaUrl: (m.media_url as string | null) ?? null,
      mediaType: (m.media_type as string | null) ?? null,
      mediaThumbnailUrl: (m.media_thumbnail_url as string | null) ?? null,
    }))
    .sort((a, b) => (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0));

  if (leftOut) { req.log.warn({ leftOut: leftOut.length }, 'saved_messages: blocks unreadable — saves in circle chats of others are left out and named in degraded'); if (items.length === 0) { sendError(res, 'degraded_unavailable', 'We could not load your saved messages right now. Please try again shortly.'); return; } } res.status(200).json({ saved: items, ...(leftOut ? { degraded: ['circle_chats'] } : {}) });
});

// ── Report message ────────────────────────────────────────────────────────────

/**
 * POST /api/threads/:threadId/messages/:messageId/save
 * Saves a message to the caller's personal collection (requires migration 0057).
 */
router.post('/threads/:threadId/messages/:messageId/save', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { threadId, messageId } = req.params;
  if (!isUuid(threadId) || !isUuid(messageId)) { sendError(res, 'invalid_payload', 'Invalid id'); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  const { data: membership, error: membershipErr } = await withoutBlockedSeats(sc, { threadId, userId: user.id }, sc
    .from('message_thread_members').select('user_id')
    .eq('thread_id', threadId).eq('user_id', user.id).is('left_at', null).maybeSingle());
  if (membershipErr) { refuseUnreadableAccess(req, res, 'message_thread_members', { err: membershipErr, threadId, userId: user.id }); return; }
  if (!membership) { sendError(res, 'forbidden', 'Not a member of this thread'); return; }

  // Verify message belongs to this thread (prevents cross-thread saves).
  const { data: msgRow, error: msgErr } = await sc
    .from('messages')
    .select('id')
    .eq('id', messageId)
    .eq('thread_id', threadId)
    .maybeSingle();

  // T344/T363, §17.8. supabase-js RESOLVES on a database failure, so a dropped
  // error arrived here as `data: null` — indistinguishable from a message that is not in this thread — and
  // this route answered a confident 404. A 404 is the one refusal a caller acts
  // on by GIVING UP; an outage is not a deletion. `degraded_unavailable` is this
  // codebase's own code for "the check was NOT PERFORMED" and the only code
  // marked retryable (lib/http.ts RETRYABLE_CODES). A genuinely absent message
  // still gets the 404 it deserves, one line below.
  if (msgErr) {
    req.log.error({ err: msgErr, messageId, threadId },
      'messages read failed on save — refusing rather than reporting the message as nonexistent');
    sendError(res, 'degraded_unavailable', 'We could not save that message right now. Please try again shortly.');
    return;
  }
  if (!msgRow) { sendError(res, 'not_found', 'Message not found in this thread'); return; }

  const now = new Date().toISOString();
  const { error } = await sc.from('saved_messages').upsert(
    { user_id: user.id, message_id: messageId, saved_at: now },
    { onConflict: 'user_id,message_id' },
  );

  if (error) {
    req.log.warn({ err: error }, 'saved_messages upsert failed (migration 0057 may not be applied)');
    res.json({ ok: false, reason: 'unavailable' });
    return;
  }
  res.status(201).json({ ok: true, savedAt: now });
});

/**
 * POST /api/messages/:messageId/report
 * Body: { reason: string }
 * Records a user report against a message in the unified reports table.
 */
router.post('/messages/:messageId/report', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }
  const { messageId } = req.params;
  if (!isUuid(messageId)) { sendError(res, 'invalid_payload', 'Invalid message id'); return; }
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
  if (!reason) { sendError(res, 'invalid_payload', 'reason is required'); return; } const reasonCode = messageReportReasonCode(req.body?.reason_code); if (reasonCode === null) { sendError(res, 'invalid_payload', 'reason_code is not a known report reason'); return; } if (!(await refuseUnlessReporterSees(sc, req, res, { type: 'message', id: messageId, userId: user.id }))) return; // WP-08 TEL-F09; TM-admin: non-members may not report (or snapshot) this message

  const { data: filedMessageReport, error } = await sc
    .from('reports')
    .insert({
      reporter_id: user.id,
      target_type: 'message',
      target_id: messageId,
      reason_code: reasonCode,
      reason_detail: reason,
      severity: reportSeverityFor(reasonCode),
    })
    .select('id')
    .maybeSingle();

  if (error) {
    req.log.warn({ err: error }, 'message report insert failed');
    sendError(res, 'db_error', 'Could not file report');
    return;
  }

  // Telegraph §22 — see the thread-report handler above for why this is awaited
  // before the response and why it can never fail the report.
  try {
    await captureMessageEvidence(sc, {
      reportId: (filedMessageReport as any)?.id ?? null,
      messageId,
      log: req.log,
    });
  } catch (err) {
    req.log.error({ err, messageId }, 'report evidence: message capture threw — the report stands without content');
  }

  // Compass: reporter's cache should no longer surface content from this message author
  await invalidateCompassCache(sc, user.id, "message_report");

  res.status(201).json({ ok: true });

  // Telegraph §13.2 `safety.reported` — reporter only. See the thread-report
  // handler above for why the audience is one person.
  emitSafetyReported(user.id, {
    reportId: (filedMessageReport as any)?.id ?? null,
    targetType: 'message',
    filedAt: new Date().toISOString(),
  });
});

export default router;

/* ---------------------------------------------------------------------------
 * WP-08 (lane tm-telegraph) — the reason a per-message report carries.
 * ---------------------------------------------------------------------------
 * POST /messages/:messageId/report used to write `reason_code: 'other'` and
 * `severity: 'normal'` for every report, so a harassment report filed from a
 * thread queued behind spam (lib/reportReasons.ts: a `reports` writer that does
 * not compute severity "leaves the reporter unprotected by omission"). The
 * client now sends the same vocabulary /api/reports takes.
 *
 *   absent / null / ''  → 'other'  (an older client keeps the old contract)
 *   a known code        → that code
 *   anything else       → null     (the caller refuses 400; a typo must not
 *                                    silently become 'other')
 */
function messageReportReasonCode(raw: unknown): ReportReasonCode | null {
  if (raw === undefined || raw === null || raw === '') return 'other';
  if (typeof raw !== 'string') return null;
  return (REPORT_REASON_CODES as readonly string[]).includes(raw) ? (raw as ReportReasonCode) : null;
}

// POST /threads/:threadId/messages — the reply quote in the sender's own 201,
// built under the thread reader's rules. Declared at the tail so no cited line moves.
import { replyQuoteForSender } from '../services/telegraph/replyQuote.js';

// The accept handler's helpers. Declared at the tail so no cited line moves.
import type { Request, Response } from 'express';

/** How long an accept may be unfinished before another process takes it over. updated_at is the lease. responded_at remains the decision. */
const ACCEPT_LEASE_MS = 120_000;
/** How long after the decision a missing introduction is still put in. Past it, absence says nothing: messages are also erased with their sender's account. */
const INTRODUCTION_WINDOW_MS = 24 * 60 * 60_000;
const ACCEPT_UNFINISHED_MESSAGE = 'We could not confirm this conversation yet. Please try again in a moment.';

/** A uuid made from the request, so every process writes the one introduction under the one id. */
function introductionId(requestId: string): string {
  const h = createHash('sha256').update(`message-request:introduction:${requestId}`).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  return h.toString('hex', 0, 16).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/**
 * How far an accepted request got, read from what is stored.
 *
 *   finished   both people are in their conversation
 *   answered   a newer decision stands: someone left the conversation since, or
 *              another request between the two was declined or withdrawn since; `met` when both were in the conversation
 *   wait       unfinished, and its process may still be running; or it cannot be told, `unread` when a read failed
 *   abandoned  unfinished for longer than any running accept takes (`leaseMs`)
 */
async function readAcceptProgress(sc: any, log: DedupeLogger, req_: any, leaseMs = ACCEPT_LEASE_MS): Promise<
  { state: 'finished'; threadId: string; decidedAt: string | null } | { state: 'abandoned'; decidedAt: string; leaseAt: string } | { state: 'answered'; met: boolean } | { state: 'wait'; unread?: boolean }
> {
  const { data: request, error: requestErr } = await sc.from('message_requests').select('status, responded_at, updated_at').eq('id', req_.id).maybeSingle();
  if (requestErr || request?.status !== 'accepted') {
    if (requestErr) log.error({ err: requestErr, requestId: req_.id }, 'message-request accept: cannot read when the request was accepted');
    return { state: 'wait', unread: Boolean(requestErr) };
  }
  const decidedAt = (request.responded_at ?? null) as string | null, decided = Date.parse(decidedAt ?? '');
  const leaseAt = request.updated_at;
  if (!decidedAt || !Number.isFinite(decided) || !Number.isFinite(Date.parse(leaseAt))) return { state: 'wait' };
  let finishedId: string | undefined;
  const lookup = await findDirectThreadBetween(sc, req_.sender_id, req_.recipient_id, log);
  if ('undecided' in lookup) return { state: 'wait', unread: lookup !== TOO_MANY_CONVERSATIONS };
  if (lookup.threadId) {
    const { data, error } = await sc.from('message_thread_members').select('user_id, left_at').eq('thread_id', lookup.threadId).limit(3);
    if (error || data?.length !== 2) {
      log.error({ err: error, threadId: lookup.threadId }, 'message-request accept: cannot read who is in the conversation');
      return { state: 'wait', unread: Boolean(error) };
    }
    const left = (data as any[]).filter((m) => m.left_at != null), since = left.filter((m) => !(Date.parse(m.left_at) < decided));
    if (left.length === 0) finishedId = lookup.threadId;
    if (since.length > 0) return { state: 'answered', met: since.length === left.length };
  }
  if (!finishedId && Date.now() - Math.max(decided, Date.parse(leaseAt)) < leaseMs) return { state: 'wait' };
  const pair = [req_.sender_id, req_.recipient_id];
  const { data: others, error: othersErr } = await sc.from('message_requests').select('id, created_at, responded_at')
    .in('sender_id', pair).in('recipient_id', pair).in('status', ['declined', 'cancelled']).neq('id', req_.id)
    .order('created_at', { ascending: false }).limit(100);
  if (othersErr || !Array.isArray(others) || others.length >= 100) {
    log.error({ err: othersErr, requestId: req_.id }, 'message-request accept: cannot read whether a newer request was refused');
    return { state: 'wait', unread: Boolean(othersErr) };
  }
  // A withdrawal stores no time of its own, so only its request's can date it.
  const newer = ((others ?? []) as any[]).some((o) => !(Date.parse(o.responded_at ?? o.created_at) < decided));
  if (newer) return { state: 'answered', met: !!finishedId };
  if (finishedId) return { state: 'finished', threadId: finishedId, decidedAt };
  return { state: 'abandoned', decidedAt, leaseAt };
}

/**
 * The sender's introduction becomes the conversation's first real message. Run
 * before the reply, so an accept that was reported carries it. Returns the
 * translation to start afterwards when this call is the one that wrote it, and
 * null when there was nothing to write or it is already there.
 */
async function writeIntroduction(
  sc: NonNullable<ReturnType<typeof getServiceClient>>, log: DedupeLogger,
  req_: any, threadId: string, step: 'accepted' | 'resumed' | 'again',
): Promise<(() => void) | 'blocked' | 'changed' | 'unconfirmed' | null> {
  const requestId = req_.id as string, decidedAt = req_.responded_at as string;
  const previewBody = typeof req_.preview_text === 'string' ? req_.preview_text.trim() : '';
  // Never persist server-readable plaintext into an e2ee thread. A message
  // request can be accepted into a reused existing direct thread that is e2ee;
  // inserting the plaintext preview_text there would break the E2EE invariant
  // (audit MSG-3). Skip the preview insert for e2ee threads.
  //
  // The E2EE invariant makes this read a WRITE PRECONDITION, and the unsafe
  // direction is the permissive one: supabase-js resolves on a DB error, so an
  // unreadable message_threads yields `{ data: null }`, `?.is_e2ee === true`
  // evaluates to FALSE, and the plaintext preview is inserted into what may
  // well be an e2ee thread — server-readable plaintext persisted into an
  // end-to-end-encrypted conversation, exactly the breach MSG-3 forbids, and
  // not undoable once written. Treat "cannot prove this thread is not e2ee" as
  // e2ee and skip the preview; the accept itself has already succeeded, so nothing
  // else is lost.
  const { data: acceptThreadMeta, error: acceptThreadMetaErr } = await sc
    .from('message_threads')
    .select('is_e2ee')
    .eq('id', threadId)
    .maybeSingle();
  if (acceptThreadMetaErr) {
    log.error(
      { err: acceptThreadMetaErr, threadId },
      'message-request accept: could not read thread e2ee flag; skipping preview insert',
    );
    return null;
  }
  if (!previewBody || (acceptThreadMeta as any)?.is_e2ee !== false) return null;
  if (step === 'accepted' ? !(Date.now() - Date.parse(decidedAt) < INTRODUCTION_WINDOW_MS) : !(await introductionMissing(sc, log, req_, threadId))) return null;

  const { data: senderProfile, error: senderProfileErr } = await sc
    .from('profiles')
    .select('account_status, preferred_language, preferred_message_language')
    .eq('id', req_.sender_id)
    .maybeSingle();
  // Account deletion removes the sender's messages and leaves this request, text
  // included. Nothing is written in the name of an account that is gone.
  if (senderProfileErr || !senderProfile || (senderProfile as any)?.account_status === 'deleted') return null;
  // T344/T363 — the error is BOUND. supabase-js RESOLVES on a database
  // failure, so the old `?? 'en'` turned an unreadable `profiles` into a
  // durable stored claim that this sender had chosen English. One shared
  // interpreter now decides what the read actually established.
  const senderLanguage = senderLanguageFrom(senderProfile, senderProfileErr);

  // Recheck the decision and both people's authority in the transaction
  // that persists the text. Never fall back to a plaintext table insert.
  const messageId = introductionId(requestId);
  const { data: outcome, error: previewErr } = await sc.rpc('telegraph_request_introduction', {
    p_request: requestId, p_thread: threadId, p_decided: decidedAt,
    p_sender: req_.sender_id, p_recipient: req_.recipient_id, p_message: messageId, p_body: previewBody,
  });
  if (previewErr) {
    log.error({ code: previewErr.code, threadId, requestId }, 'message-request accept: preview not confirmed');
    // A definitive SQL refusal only loses the optional first message. Preserve
    // the stored acceptance if the recipient can still see the conversation.
    if (!provenRejection(previewErr)) return 'unconfirmed';
    const blocked = await identityWithheldAcrossBlocks(sc, req_.recipient_id, [req_.sender_id]);
    return blocked.unreadable ? 'unconfirmed' : blocked.withhold(req_.sender_id) ? 'blocked' : null;
  }
  if (outcome === 'blocked' || outcome === 'changed') return outcome;
  if (outcome === 'already' || outcome === 'withheld') return null;
  if (outcome !== 'written') return 'unconfirmed';

  await sc
    .from('message_threads')
    .update({ last_message_at: decidedAt, updated_at: decidedAt })
    .eq('id', threadId)
    .or(`last_message_at.is.null,last_message_at.lt.${decidedAt}`); // never back past a message sent since

  return () => {
    translateMessageForThread(sc, {
      messageId,
      body: previewBody,
      senderId: req_.sender_id,
      threadId,
      senderPreferredLanguage: senderLanguage.preferredLanguage,
      senderPreferenceUnreadable: senderLanguage.unreadable,
      logger: log as any,
    }).catch(() => {});
  };
}

/** Only asked when an accept is repeated. A message by the sender stamped with
 * the decision's own time is the introduction, whatever id an older server gave
 * it. Unreadable is not missing. */
async function introductionMissing(sc: any, log: DedupeLogger, req_: any, threadId: string): Promise<boolean> {
  if (!(Date.now() - Date.parse(req_.responded_at ?? '') < INTRODUCTION_WINDOW_MS)) return false;
  const { data, error } = await sc.from('messages').select('id')
    .eq('thread_id', threadId).eq('sender_id', req_.sender_id).eq('created_at', req_.responded_at).limit(1);
  if (error) log.error({ err: error, threadId }, 'message-request accept: cannot read whether the introduction is there');
  return !error && Array.isArray(data) && data.length === 0;
}

/**
 * ensureDirectPair, and when the guard says the two already have a conversation,
 * that conversation, rejoined only as far as `leftBy` allows: a departure stored
 * after the decision stands. A winner that cannot be read or named is 'unknown',
 * never 'rejected': the two have a conversation, so the request is not offered again.
 */
async function openDirectPair(
  sc: NonNullable<ReturnType<typeof getServiceClient>>, log: DedupeLogger,
  threadId: string, first: string, second: string, createdAt: string | undefined, leftBy: string,
  acceptance?: { requestId: string; lease: string },
): Promise<{ pair: 'ready' | 'rejected' | 'unknown' | 'blocked' | 'departed'; threadId: string }> {
  // 4352 guards inserts. A request that reuses existing rows must recheck its decision
  // in the transaction that opens them, including when another process won the insert.
  async function rejoin(id: string): ReturnType<typeof ensureDirectPair> {
    if (!acceptance) return ensureDirectPair(sc, log, id, first, second, undefined, leftBy);
    const { requestId, lease } = acceptance;
    const { data, error } = await sc.rpc('telegraph_rejoin_accepted_pair', {
      p_request: requestId, p_thread: id, p_sender: first, p_recipient: second, p_decided: leftBy, p_lease: lease,
    });
    if (!error) {
      if (data === 'ready' || data === 'blocked' || data === 'departed') return data;
      return 'unknown';
    }
    if (provenRejection(error)) return 'rejected';
    // A missing command or a lost answer must never fall back to a plain membership update.
    if (error.code) return 'unknown';
    const progress = await readAcceptProgress(sc, log, { id: requestId, sender_id: first, recipient_id: second });
    return progress.state === 'finished' && progress.threadId === id && progress.decidedAt &&
      Date.parse(progress.decidedAt) === Date.parse(leftBy) ? 'ready' : 'unknown';
  }
  const pair = createdAt
    ? await ensureDirectPair(sc, log, threadId, first, second, createdAt, leftBy)
    : await rejoin(threadId);
  if (pair !== 'taken') return { pair, threadId };
  const winner = await findDirectThreadBetween(sc, first, second, log);
  if ('undecided' in winner || !winner.threadId) {
    log.warn({ threadId }, 'direct thread: refused as taken, and the conversation that took it cannot be named');
    return { pair: 'unknown', threadId };
  }
  const joined = await rejoin(winner.threadId);
  return { pair: joined === 'ready' || joined === 'departed' ? joined : 'unknown', threadId: winner.threadId };
}

/** open-thread's answer when no conversation can be handed over. A decision newer
 * than this open is not undone by it, and is not retryable: opening again is a new decision. */
function sendOpenRefusal(res: Response, pair: 'rejected' | 'unknown' | 'departed' | 'blocked' | 'taken'): void {
  if (pair === 'blocked') { sendError(res, 'forbidden', 'Cannot open this conversation'); return; }
  if (pair === 'departed') { sendError(res, 'conflict', 'This conversation changed while it was being opened. Open it again to continue.'); return; }
  sendError(res, pair === 'rejected' ? 'db_error' : 'degraded_unavailable', 'Could not confirm this conversation');
}

/** 4329's marker column is absent (its rollback drops it): the database says so, or our own check of the ledger, which names no column. Any other failure stays a failure. */
function tripExitMarkerMissing(err: any): boolean {
  return err?.code === 'SCHEMA_MISSING' || (['42703', 'PGRST204'].includes(String(err?.code ?? '')) && String(err?.message ?? '').includes('trip_access_ended_at'));
}

/** Leaving a chat on a database without the marker: only an open interval can be closed, so an earlier exit keeps its time. */
async function leaveWithoutTripExitMarker(sc: any, threadId: string, userId: string, at: string): Promise<any> {
  const { error } = await sc.from('message_thread_members').update({ left_at: at })
    .eq('thread_id', threadId).eq('user_id', userId).is('left_at', null);
  return error;
}

/** How many new highlights are looked at one by one, newest first. What lies beyond is counted unseen: the app writes "9+" above nine. */
const NEW_HIGHLIGHTS_LOOKED_AT = 100;

/**
 * How many of these new highlights the caller is not shown. The blocks are not
 * asked here: the caller of this function has left those people out.
 *
 * The number stands above the feed that Rumazi puts together, and nobody asked
 * for it, so it follows the rule of that feed (GET /highlights/active): the
 * account of the owner, the audience, and what the owner and the caller decided
 * under §10/§11, which is how one that is kept private or not shared stays out.
 *
 * A circle has a direction. These are highlights of people the caller let in; a
 * `circle_only` one is open to the people its OWNER let in.
 *
 * What cannot be read is withheld, and `whole` is false. One broken account is
 * withheld alone: the app keeps its old number while this one is not whole.
 */
async function withheldHighlights(
  sc: any, viewerId: string, rows: HighlightRecord[], log: { error: (obj: unknown, msg: string) => void },
): Promise<{ number: number; whole: boolean }> {
  const where = 'GET /me/unread-counts';
  const owners = [...new Set(rows.map((h) => h.owner_id))];
  const [accounts, circles, decided, viewerControls] = await Promise.all([
    askOwners(sc, viewerId, owners, log, where),
    rows.some((h) => h.visibility === 'circle_only')
      ? sc.from('circle_memberships').select('user_id').eq('other_id', viewerId).in('user_id', owners)
      : { data: [], error: null },
    readProjectionInputs(sc, owners, rows.map((h) => h.id)),
    readResurfacingSuppressionsForOwners(sc, [viewerId]),
  ]);
  if (circles.error) log.error({ err: circles.error, where }, 'highlights: whose circle the caller is in is unreadable — highlights for a circle are withheld');
  if (viewerControls.state === 'unreadable') log.error({ reason: viewerControls.reason, where }, 'highlights: §11 viewer controls UNREADABLE — all are withheld');

  const letIn = new Set<string>((circles.data ?? []).map((r: { user_id: string }) => r.user_id));
  const open = rows.filter((h) => accounts.isOpen(h.owner_id) && canViewHighlight(viewerId, h, { viewerFollowsOwner: letIn.has(h.owner_id) }));
  const shown = filterProjectable(open, viewerId, 'proactive_resurfacing', { ...decided, viewerControls }, log, where);
  const unread = Boolean(circles.error) || accounts.unreadable
    || [decided.controls, decided.policies, viewerControls].some((read) => read.state === 'unreadable');
  return { number: rows.length - shown.length, whole: !unread };
}

import { readByIds } from '../lib/idParts.js';

/** How many accepted requests are looked at for an unfinished one, the latest first, and how many of those without a conversation are then read one by one. */
const ACCEPTED_LOOKED_AT = 200, WITHOUT_CONVERSATION_LOOKED_AT = 20;

/**
 * The accepts of this person whose process stopped before there was a conversation.
 *
 * The request has left the pending ones, and no conversation takes its place, so
 * without this the recipient sees neither, although accepting again finishes it.
 * readAcceptProgress decides, as it does for that second accept: what it calls
 * abandoned is listed, and an accept that may still be running is not.
 *
 * Nearly every accepted request has its conversation. Those are set aside with a
 * few reads for all of them together. What cannot be read is left out and `whole`
 * is false: the pending requests do not wait for it.
 */
async function unfinishedAccepts(sc: any, log: DedupeLogger, recipientId: string, columns: string): Promise<{ rows: any[]; whole: boolean }> {
  const unread = (err: unknown, what: string) => {
    log.warn({ err }, `me/message-requests: ${what} unreadable — unfinished accepts are left out and named in degraded`);
    return { rows: [], whole: false };
  };
  const { data: accepted, error: acceptedErr } = await sc.from('message_requests').select(`${columns}, recipient_id, status, responded_at, updated_at`)
    .eq('recipient_id', recipientId).eq('status', 'accepted').order('updated_at', { ascending: false }).limit(ACCEPTED_LOOKED_AT);
  if (acceptedErr) return unread(acceptedErr, 'accepted requests');
  const stopped = ((accepted ?? []) as any[]).filter((r) => r?.status === 'accepted'
    && Date.now() - Math.max(Date.parse(r.responded_at ?? ''), Date.parse(r.updated_at ?? '')) >= ACCEPT_LEASE_MS);
  if (stopped.length === 0) return { rows: [], whole: true };

  const { data: seats, error: seatsErr } = await sc.from('message_thread_members').select('thread_id, left_at').eq('user_id', recipientId).limit(1000);
  if (seatsErr) return unread(seatsErr, 'conversations');
  const own = new Map(((seats ?? []) as any[]).map((m) => [m.thread_id as string, m.left_at ?? null]));
  const { data: threads, error: threadsErr } = await readByIds(own.keys(), (part) => sc.from('message_threads').select('id, thread_type, status').in('id', part));
  if (threadsErr) return unread(threadsErr, 'conversations');
  // The same conversations as findDirectThreadBetween: a trip's, a circle's or an event's chat is not theirs.
  const direct = (threads ?? []).filter((t) => (t.thread_type ?? 'direct') === 'direct' && (t.status ?? 'active') === 'active').map((t) => t.id as string);
  const { data: chats, error: chatsErr } = await readByIds(direct, (part) => sc.from('events').select('chat_thread_id').in('chat_thread_id', part));
  if (chatsErr) return unread(chatsErr, 'event chats');
  const eventChats = new Set((chats ?? []).map((e) => e.chat_thread_id));
  const { data: others, error: othersErr } = await readByIds(direct.filter((id) => !eventChats.has(id)), (part) => sc.from('message_thread_members').select('thread_id, user_id, left_at').in('thread_id', part).neq('user_id', recipientId));
  if (othersErr) return unread(othersErr, 'conversations');
  // Both are in it, or someone left it after the decision. Either way the accept is over.
  const over = (r: any) => (others ?? []).some((m) => {
    if (m.user_id !== r.sender_id) return false;
    const left = [m.left_at ?? null, own.get(m.thread_id) ?? null].filter((at) => at !== null);
    return left.length === 0 || left.some((at) => !(Date.parse(at) < Date.parse(r.responded_at)));
  });
  const open = stopped.filter((r) => !over(r)), looked = open.slice(0, WITHOUT_CONVERSATION_LOOKED_AT);
  const states = await Promise.all(looked.map((r) => readAcceptProgress(sc, log, r).then((p) => p.state)));
  const abandoned = looked.filter((_, i) => states[i] === 'abandoned');
  const whole = looked.length === open.length && !states.includes('wait');
  if (abandoned.length === 0) return { rows: [], whole };

  // The request stays when its sender's account goes to its end; there is nobody left to talk to.
  const { data: senders, error: sendersErr } = await readByIds(abandoned.map((r) => r.sender_id as string), (part) => sc.from('profiles').select('id, account_status').in('id', part));
  if (sendersErr) return unread(sendersErr, 'senders');
  const gone = (id: string) => ((senders ?? []).find((p) => p.id === id)?.account_status ?? 'active') === 'deleted';
  return { rows: abandoned.filter((r) => !gone(r.sender_id)), whole };
}

/**
 * Declining a request that this person accepted, when the accept stopped before there was a conversation. One that
 * finished stays, and so does one whose process may still be running.
 *
 * A decline must still own the version it read. The rejoin command changes that version
 * with the memberships. If decline commits first, the command refuses the old lease.
 */
async function declineUnfinishedAccept(sc: any, req: Request, res: Response, req_: any): Promise<void> {
  const requestId = req_.id as string, now = new Date().toISOString();
  const progress = await readAcceptProgress(sc, req.log, req_);
  if (progress.state === 'finished' || progress.state === 'answered') { sendError(res, 'invalid_payload', 'Request is already accepted', progress.state === 'finished' || progress.met ? ALREADY_ACCEPTED : undefined); return; }
  if (progress.state === 'wait') { sendError(res, 'degraded_unavailable', ACCEPT_UNFINISHED_MESSAGE); return; }
  const { data: declined, error } = await sc.from('message_requests').update({ status: 'declined', responded_at: now, updated_at: now })
    .eq('id', requestId).eq('recipient_id', req_.recipient_id).eq('status', 'accepted').eq('responded_at', progress.decidedAt).eq('updated_at', progress.leaseAt).select('id');
  if (error || declined?.length !== 1) {
    if (error) req.log.error({ err: error, requestId }, 'message-request decline: an unfinished accept could not be declined');
    sendError(res, 'degraded_unavailable', ACCEPT_UNFINISHED_MESSAGE);
    return;
  }
  res.status(200).json({ status: 'declined', requestId });
  // The app declines right after a block too. The person who was blocked is told nothing.
  const blocked = await identityWithheldAcrossBlocks(sc, req_.recipient_id, [req_.sender_id]);
  if (!blocked.unreadable && !blocked.withhold(req_.sender_id)) publishToUsers([req_.sender_id], { type: 'request.declined', payload: { requestId } });
}

/**
 * Before a block between these two is removed: the accepts that never led to a conversation end with it. While the block
 * stands nobody is offered them; afterwards the next list would carry them as if nothing had been decided since. An accept
 * that finished stays. With an error the block has to stay as well, and everything here may be repeated. More
 * conversations than the lookup reads are no error: such a request is never offered either.
 */
export async function endUnfinishedAccepts(sc: any, log: DedupeLogger, first: string, second: string): Promise<{ error: unknown }> {
  const pair = [first, second];
  const { data: accepted, error } = await sc.from('message_requests').select('id, sender_id, recipient_id')
    .in('sender_id', pair).in('recipient_id', pair).eq('status', 'accepted').limit(100);
  if (error) return { error };
  for (const r of (accepted ?? []) as any[]) {
    const progress = await readAcceptProgress(sc, log, r, 0); // also one that is still running: the block came after it
    if (progress.state === 'wait' && progress.unread) return { error: 'an accepted request could not be read' };
    if (progress.state !== 'abandoned') continue;
    const ended = await sc.from('message_requests').update({ status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('id', r.id).eq('status', 'accepted').eq('responded_at', progress.decidedAt).eq('updated_at', progress.leaseAt).select('id');
    if (ended.error || ended.data?.length !== 1) return { error: ended.error ?? 'an unfinished accept changed meanwhile' };
  }
  return { error: null };
}

/**
 * What a second phone of the same person, or the sender who withdraws too late, is told: the accept is finished, so the
 * app may say "Already accepted". The status alone does not say that much. It is written first, and an accept that has
 * not led to a conversation yet may still be taken back.
 */
const ALREADY_ACCEPTED = { reason: 'already_accepted' };

/** Both people have been in the conversation since this request was accepted. False when it is not accepted, or cannot be read. */
async function acceptedForGood(sc: any, log: DedupeLogger, req_: { id: string }): Promise<boolean> {
  const { data: request } = await sc.from('message_requests').select('id, sender_id, recipient_id').eq('id', req_.id).eq('status', 'accepted').maybeSingle();
  if (!request) return false;
  const progress = await readAcceptProgress(sc, log, request);
  return progress.state === 'finished' || (progress.state === 'answered' && progress.met);
}

type EarlierRequest = { id: string; status: string; created_at?: string };
/** This many requests that ended without a yes, to one person within a day, are enough for that day. */
const CLOSED_REQUESTS_A_DAY = 3;

/**
 * Every request reaches the other person at once, also one that is taken back a moment later. So after their first no only
 * one more reaches them, whatever becomes of it, and without a no there is an end for the day. Null: another one may go out.
 */
function noMoreRequests(earlier: unknown): { code: 'forbidden' | 'rate_limited'; message: string } | null {
  const closed = ((earlier ?? []) as EarlierRequest[]).filter((r) => r.status === 'declined' || r.status === 'cancelled')
    .sort((a, b) => Date.parse(a.created_at ?? '') - Date.parse(b.created_at ?? ''));
  const firstNo = closed.findIndex((r) => r.status === 'declined');
  if (firstNo >= 0 && firstNo < closed.length - 1) return { code: 'forbidden', message: 'You cannot send this person another message request.' };
  const today = closed.filter((r) => Date.parse(r.created_at ?? '') > Date.now() - 24 * 60 * 60_000);
  return today.length >= CLOSED_REQUESTS_A_DAY ? { code: 'rate_limited', message: 'You sent this person several requests today. Please try again tomorrow.' } : null;
}

/**
 * Asked once more when the new request is stored and before anybody hears of it. Two requests are never open at the same
 * time, so by then every earlier one can be read, also one that was sent and taken back while this one was on its way. The
 * first request between two people is asked about too: when it looked there may have been none, and several since.
 */
async function takenBackAsTooMany(sc: any, senderId: string, recipientId: string, requestId: string): Promise<ReturnType<typeof noMoreRequests>> {
  const { data, error } = await sc.from('message_requests').select('id, status, created_at').eq('sender_id', senderId).eq('recipient_id', recipientId).neq('id', requestId);
  const end = error ? null : noMoreRequests(data);
  if (!end) return null;
  const taken = await sc.from('message_requests').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', requestId).eq('status', 'pending').select('id');
  return taken.data?.length ? end : null; // not taken back: it stands, and that is what is said
}

/** The request that is still open between two people, or the accepted one. */
function openRequest(earlier: unknown): { id: string; status: string } | null {
  const rows = (earlier ?? []) as Array<{ id: string; status: string }>;
  return rows.find((r) => r.status === 'pending') ?? rows.find((r) => r.status === 'accepted') ?? null;
}

/** What a request that stopped being pending has become. An unreadable one is not known to be `status`. */
async function requestStatusIs(sc: any, requestId: string, status: string): Promise<boolean> {
  const { data, error } = await sc.from('message_requests').select('status').eq('id', requestId).maybeSingle();
  return !error && data?.status === status;
}

/**
 * The first `limit` of `rows` (newest first, one more than that), ended where a time ends. The app asks for the next page
 * with the time of the oldest message it has, so of several messages with one time either all are on a page or none. Those
 * that do not fit wait for the next page, where they come first; a page is only longer than `limit` when all of it has one
 * time. `at` asks for the messages of one time.
 */
async function wholeTimes(rows: any[], limit: number, at: (time: string) => any): Promise<{ data: any[] | null; error: any }> {
  const next = rows[limit].created_at;
  const page = rows.slice(0, limit);
  if (page[limit - 1].created_at !== next) return { data: page, error: null };
  const whole = page.filter((m) => m.created_at !== next);
  if (whole.length > 0) return { data: whole, error: null };
  const same = await readAllByIdKeyset(() => at(next), 10_000);
  if (!same.ok) return { data: null, error: same.error };
  return same.truncated ? { data: null, error: new Error('more messages of one time than can be read') } : { data: same.rows, error: null };
}

/** A request that its sender took back. The other person learns only that it is no longer available, not that it was withdrawn (owner decision, 2026-12-22). */
function refuseWithdrawn(res: Response): void {
  sendError(res, 'invalid_payload', 'This request is no longer available', { reason: 'no_longer_available' });
}

/**
 * A request that was taken back leaves the other person's open list at once (the same decision). Their app is told the
 * number of a request that it already lists, and nothing else: no push and no name. Across a block the request was never on
 * that list, so nothing is said then, nor when the blocks cannot be read: the next read of the list leaves it out.
 */
async function tellRecipientWithdrawn(sc: any, log: DedupeLogger, requestId: string, senderId: string, recipientId: unknown): Promise<void> {
  if (typeof recipientId !== 'string' || !recipientId) return;
  try {
    const blocked = await identityWithheldAcrossBlocks(sc, recipientId, [senderId]);
    if (!blocked.unreadable && !blocked.withhold(senderId)) publishToUsers([recipientId], { type: 'request.cancelled', payload: { requestId } });
  } catch (err) { log.warn({ err, requestId }, 'message-request cancel: the recipient could not be told'); }
}

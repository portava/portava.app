/**
 * Notifications routes
 *
 * User-facing:
 *   GET    /me/notifications                — list (paginated, filterable)
 *   GET    /me/notifications/unread-count   — badge count
 *   POST   /me/notifications/:id/read       — mark single read
 *   POST   /me/notifications/read-all       — mark all read
 *   POST   /me/notifications/:id/dismiss    — dismiss
 *   GET    /me/notification-preferences     — get prefs
 *   PUT    /me/notification-preferences     — update prefs
 *   POST   /me/devices                      — register push token
 *   DELETE /me/devices/:id                  — unregister push token
 *   GET    /me/notifications/stream         — SSE stream for realtime updates
 *
 * Internal (service-role secret header):
 *   POST   /internal/notifications           — create a notification
 *   POST   /internal/notifications/send      — create + route (push, etc.)
 *   POST   /internal/notifications/digest    — trigger digest for a user
 *   POST   /internal/activity-events         — log an activity event
 *   POST   /internal/notifications/expire    — expire old notifications
 *
 * Admin:
 *   GET    /admin/notification-templates            — list all templates
 *   POST   /admin/notifications/account-notice      — send account notice to a user
 *   GET    /admin/notification-delivery-attempts    — list delivery attempts (status can be 'pending' for retry-queued attempts)
 *   PUT    /admin/notification-defaults             — update default prefs
 *   GET    /admin/push-retry-health                 — push_retry_queue snapshot (queued/failed counts + timestamps)
 */
import { Router } from "express"; import { linkPushTokenToDevice } from "../lib/deviceRevocation.js"; import { recordPushDeviceCapabilities } from "../lib/pushDeviceCapability.js"; import { presentedDeviceId } from "../lib/preciseLocationDevice.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { requireUser, sendError, safeSecretEquals } from "../lib/http.js";
import { getGatedUser, isAccountGateRefusal, watchAccountRestriction } from "../lib/accountStateGate.js"; import { tokenExpiryMs } from "../lib/hotPathCache.js";
import { bearerToken } from "../lib/deviceRevocation.js"; import { nextPushRegistrationAt, registerWithSession } from "../lib/pushSessionGate.js"; import { pushRemovalKey, removeRegistrationByKey, removalAttemptAllowed } from "../lib/pushDeviceRemoval.js";
import { getServiceClient } from "../lib/supabase.js";
import { dispatchStoredNotice } from "../services/notifications/NotificationDispatch.js";
import { NotificationService, type NotificationCreateRefusal } from "../services/notifications/NotificationService.js";
import { NotificationPreferenceService, isValidTimezone } from "../services/notifications/NotificationPreferenceService.js";
import { NotificationRouter as NotifRouter } from "../services/notifications/NotificationRouter.js";
import { NotificationDigestService } from "../services/notifications/NotificationDigestService.js";
import { RealtimeActivityService } from "../services/notifications/RealtimeActivityService.js";
import { TEMPLATES } from "../services/notifications/NotificationTemplateService.js";
import type { NotificationCategory } from "../services/notifications/NotificationTemplateService.js";
import { apiShutdown } from "../lib/apiShutdown.js";
import { requireAdmin } from "../lib/requireAdmin.js"; import { leaveOutOwnAlertNotices } from "../lib/adminOwnCases.js"; import { withoutClosedReminders } from "../compass/CompassEventAccess.js"; import { withClosedMoments } from "../lib/places/sharedMoments.js"; import { withEndedLiveShares } from "../services/safeReturn/SafeReturnLiveShareNotifier.js";

const router = Router();

const NOTIFICATION_CATEGORIES = [
  'plans','trips','telegraph','safe_return','location','trip_crew',
  'compass','pulse','passport','hidden_gems','trust','airport','admin',
  'rent_buddy',
] as const;

// ── Internal secret guard ─────────────────────────────────────────────────────

/**
 * Fail-closed guard for internal (service-to-service) endpoints.
 * If INTERNAL_API_SECRET is not set the route is disabled — returns 503.
 * This prevents accidental open exposure when the env var is misconfigured.
 */
function requireInternalSecret(req: any, res: any): boolean {
  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) {
    res.status(503).json({
      error: 'misconfigured',
      message: 'INTERNAL_API_SECRET is not set; internal endpoints are disabled',
    });
    return false;
  }
  const provided = req.headers['x-internal-secret'];
  // Constant-time compare — a plain !== leaks how many leading characters
  // matched through response timing, which is enough to recover
  // INTERNAL_API_SECRET byte by byte, and that secret gates endpoints which
  // bypass user auth entirely. See safeSecretEquals in lib/http.ts.
  if (!safeSecretEquals(provided, secret)) {
    res.status(401).json({ error: 'unauthorized', message: 'Missing or invalid internal secret' });
    return false;
  }
  return true;
}

// ═══════════════════════════════════════════════════════════════════════════════
// USER-FACING ROUTES
// ═══════════════════════════════════════════════════════════════════════════════

// Preserve PostgreSQL's fractional seconds. A JS Date would collapse distinct
// notices onto the same millisecond and break (created_at, id) ordering.
const inboxPosition = z.tuple([
  z.literal(1), z.string(), z.string().datetime({ offset: true }),
  z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i),
]);

function readInboxPosition(value: unknown, scope: string) {
  if (typeof value !== 'string' || value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.toString('base64url') !== value) return null;
    const parsed = inboxPosition.safeParse(JSON.parse(bytes.toString('utf8')));
    if (parsed.success && parsed.data[1] === scope) {
      return { createdAt: parsed.data[2], id: parsed.data[3] };
    }
  } catch { /* A malformed continuation cannot start another walk. */ }
  return null;
}

// The app signs out through Auth directly. Each worker must check current
// access before serving private inbox data, opening a stream or changing a
// delivery address, even when another request warmed this worker's cache.
/** GET /me/notifications */
router.get('/me/notifications', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const auth = await requireUser(req, res, 'current');
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient() ?? client;
  const svc = new NotificationService(sc);
  const { category, priority, since, unread, cursor } = req.query;
  const size = Number(req.query.limit ?? 20);
  const offset = Number(req.query.offset ?? 0);
  if ((category !== undefined && typeof category !== 'string') ||
      (priority !== undefined && typeof priority !== 'string') ||
      (since !== undefined && typeof since !== 'string') ||
      (unread !== undefined && typeof unread !== 'string') ||
      !Number.isSafeInteger(size) || size < 1 || !Number.isSafeInteger(offset) || offset < 0 ||
      (cursor !== undefined && req.query.offset !== undefined)) {
    sendError(res, 'invalid_payload', 'Invalid notification page');
    return;
  }

  const limit = Math.min(size, 100);
  const unreadOnly = unread === 'true';
  // The fingerprint detects a changed inbox. Every read still uses the
  // authenticated viewer and the current filters, never identity from a cursor.
  const scope = createHash('sha256')
    .update(JSON.stringify([user.id, category, priority, unreadOnly, since])).digest('base64url');
  const before = readInboxPosition(cursor, scope);
  if (cursor !== undefined && !before) {
    sendError(res, 'invalid_payload', 'Invalid notification cursor');
    return;
  }

  try {
    const { notifications, total, hasMore } = await svc.list({
      userId: user.id, category, priority, unreadOnly, limit, offset, since, before,
    });
    // A walk started on an older API can reach an all-retired offset page.
    // Omit the cursor to keep offset paging alive. Null means end of inbox.
    const emptyMiddle = offset > 0 && !notifications.length && offset + limit < total;
    let nextCursor: string | null | undefined = emptyMiddle ? undefined : null;
    if (hasMore) {
      const last = notifications.at(-1);
      const position = inboxPosition.parse([1, scope, last?.createdAt, last?.id]);
      nextCursor = Buffer.from(JSON.stringify(position)).toString('base64url');
    }
    res.json({ notifications: await withClosedMoments(sc, user.id, await withEndedLiveShares(sc, user.id, await withoutClosedReminders(sc, user.id, notifications, (n) => n.eventType))), total, nextCursor });
  } catch (err: any) {
    sendError(res, 'db_error', err.message);
  }
});

/** GET /me/notifications/unread-count */
router.get('/me/notifications/unread-count', async (req, res) => {
  const auth = await requireUser(req, res, 'current');
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient() ?? client;
  const svc = new NotificationService(sc);

  const count = await svc.getUnreadCount(user.id);
  res.json({ unreadCount: count });
});

/** POST /me/notifications/read-all  (must come before /:id/read) */
router.post('/me/notifications/read-all', async (req, res) => {
  const auth = await requireUser(req, res, 'current');
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient() ?? client;
  const svc = new NotificationService(sc);
  const realtimeSvc = new RealtimeActivityService(sc);

  const category = req.body?.category as string | undefined;
  const count = await svc.markAllRead(user.id, category);
  if (count == null) { sendError(res, 'db_error', 'Could not mark notifications read'); return; }
  void realtimeSvc.emitUnreadUpdate(user.id, { readAllChanged: count > 0 });
  res.json({ marked: count });
});

/** POST /me/notifications/:id/read */
router.post('/me/notifications/:id/read', async (req, res) => {
  const auth = await requireUser(req, res, 'current');
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient() ?? client;
  const svc = new NotificationService(sc);
  const realtimeSvc = new RealtimeActivityService(sc);

  const outcome = await svc.recordReceipt(user.id, req.params.id, "read");
  if (outcome === "unavailable") return sendError(res, "degraded_unavailable", "We couldn't confirm this update. Please try again.");
  if (outcome === "missing") return sendError(res, "not_found", "Notification not found");
  if (outcome === "changed") realtimeSvc.emitRead(user.id, req.params.id);
  res.json({ ok: true });
});

/** POST /me/notifications/:id/dismiss */
router.post('/me/notifications/:id/dismiss', async (req, res) => {
  const auth = await requireUser(req, res, 'current');
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient() ?? client;
  const svc = new NotificationService(sc);
  const realtimeSvc = new RealtimeActivityService(sc);

  const outcome = await svc.recordReceipt(user.id, req.params.id, "dismiss");
  if (outcome === "unavailable") return sendError(res, "degraded_unavailable", "We couldn't confirm this update. Please try again.");
  if (outcome === "missing") return sendError(res, "not_found", "Notification not found");
  // `notification.dismissed` was a declared realtime event with no producer;
  // other open sessions kept showing a card the user had already dismissed
  // until the next poll.
  if (outcome === "changed") realtimeSvc.emitDismissed(user.id, req.params.id);
  res.json({ ok: true });
});

/** GET /me/notification-preferences */
router.get('/me/notification-preferences', async (req, res) => {
  const auth = await requireUser(req, res, 'current');
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient() ?? client;
  const prefSvc = new NotificationPreferenceService(sc);

  const [prefs, catPrefs] = await Promise.all([
    prefSvc.getPreferencesResult(user.id),
    prefSvc.getCategoryPreferencesResult(user.id),
  ]);
  if (prefs.readFailed || catPrefs.readFailed) {
    sendError(res, 'db_error', 'Could not read notification settings');
    return;
  }
  res.json({ preferences: prefs.prefs, categoryPreferences: catPrefs.categoryPrefs });
});

const UpdatePrefsSchema = z.object({
  pushEnabled:       z.boolean().optional(),
  emailEnabled:      z.boolean().optional(),
  inAppEnabled:      z.boolean().optional(),
  digestsEnabled:    z.boolean().optional(),
  safetyOverride:    z.boolean().optional(),
  quietHoursEnabled: z.boolean().optional(),
  quietStart:        z.string().regex(/^\d{2}:\d{2}$/).optional(),
  quietEnd:          z.string().regex(/^\d{2}:\d{2}$/).optional(),
  timezone:          z.string().max(64).nullable().optional()
                       .refine((tz) => tz == null || isValidTimezone(tz), 'Invalid IANA timezone'),
  messagePreviews:   z.boolean().optional(),
  locationPreviews:  z.boolean().optional(),
  categoryPreferences: z.array(z.object({
    category:      z.enum(NOTIFICATION_CATEGORIES),
    inAppEnabled:  z.boolean().optional(),
    pushEnabled:   z.boolean().optional(),
    emailEnabled:  z.boolean().optional(),
    digestEnabled: z.boolean().optional(),
  })).optional(),
});

/** PUT /me/notification-preferences */
router.put('/me/notification-preferences', async (req, res) => {
  const auth = await requireUser(req, res, 'current');
  if (!auth) return;
  const { client, user } = auth;

  const parsed = UpdatePrefsSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 'invalid_payload', parsed.error.issues[0]?.message ?? 'Invalid body');
    return;
  }

  const sc = getServiceClient() ?? client;
  const prefSvc = new NotificationPreferenceService(sc);

  const { categoryPreferences, ...globalPatch } = parsed.data;
  const prefs = await prefSvc.upsertPreferences(user.id, globalPatch);

  if (categoryPreferences && categoryPreferences.length > 0) {
    // upsertCategoryPreferences used to discard its `{ error }` and return
    // void, so a failed write reached this handler as a success and the user
    // was told `ok: true` for a mute that was never stored — then kept getting
    // the notifications they had just switched off. It now throws; a caller
    // muting a category must hear about a failure to record it.
    try {
      await Promise.all(
        categoryPreferences.map((cp) =>
          prefSvc.upsertCategoryPreferences(user.id, cp.category as NotificationCategory, cp),
        ),
      );
    } catch (err: any) {
      req.log.error({ err, userId: user.id }, 'notification category preference write failed');
      sendError(res, 'db_error', err?.message ?? 'category preference write failed');
      return;
    }
  }

  res.json({ ok: true, preferences: prefs });
});

const RegisterDeviceSchema = z.object({
  pushToken: z.string().min(10),
  platform:  z.enum(['expo', 'apns', 'fcm']).optional().default('expo'),
  label:     z.string().max(100).optional(), capabilities: z.object({ iosTimeSensitive: z.boolean().optional(), layoverReturnReminders: z.boolean().optional() }).optional(), // OD-1012-LAY-4a: what THIS build can do (absent = an older build: unknown, ordinary delivery)
});

/** POST /me/devices */
router.post('/me/devices', async (req, res) => {
  const auth = await requireUser(req, res, 'current');
  if (!auth) return;
  const { client, user } = auth;

  const parsed = RegisterDeviceSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 'invalid_payload', parsed.error.issues[0]?.message ?? 'Invalid body');
    return;
  }

  const sc = getServiceClient() ?? client; const registeredAt = nextPushRegistrationAt(parsed.data.pushToken, new Date().toISOString());

  // Bind the removal key to this registration, including its write time.
  const registration = (session: Record<string, unknown>) => sc
    .from('notification_devices')
    .upsert({
      user_id:      user.id,
      push_token:   parsed.data.pushToken,
      platform:     parsed.data.platform,
      label:        parsed.data.label ?? null,
      last_used_at: registeredAt, ...('auth_session_id' in session ? { auth_session_id: session.auth_session_id, auth_session_at: session.auth_session_at } : {}),
    }, { onConflict: 'user_id,push_token' })
    .select('id')
    .single(); const { data, error } = await registerWithSession(registration, bearerToken(req.headers.authorization), registeredAt);

  if (error) { sendError(res, 'db_error', error.message); return; }
  const settledAs = await settlePushToken(sc, user.id, parsed.data.pushToken, registeredAt, parsed.data.platform === 'expo', (req as any).log);
  if (settledAs === 'unavailable') { sendError(res, 'degraded_unavailable', 'Could not confirm the registration of this phone. Please try again.'); return; }
  // Other phones remain registered until revocation, transfer or a permanent provider rejection.
  // Claim this push token EXCLUSIVELY. An Expo/APNs token is tied to the device
  // + app install, not the account, so on a shared or re-logged-in device a
  // prior user's row for the SAME token survives — and a push aimed at that user
  // is then delivered to whoever holds the device now. Remove every OTHER user's
  // row for this token so a token maps to at most one user (the latest to claim).
  const { error: claimErr } = settledAs === null ? await sc
    .from('notification_devices')
    .delete()
    .eq('push_token', parsed.data.pushToken)
    .neq('user_id', user.id).lt('last_used_at', registeredAt) : { error: null };
  if (claimErr) {
    (req as any).log?.warn({ err: claimErr, userId: user.id }, 'devices: exclusive-token claim failed — token may deliver to the wrong user');
  }

  if (settledAs === 'newer' || (settledAs === null && await tokenTakenLater(sc, user.id, parsed.data.pushToken, registeredAt))) { sendError(res, 'conflict', 'This phone was signed out, or belongs to another account by now, so it was not registered.'); return; }
  // Backfill legacy expo_push_token on profiles (keep for SafeReturn compat)
  if (settledAs === null && parsed.data.platform === 'expo') {
    // Detach this token from any OTHER account that still carries it on the
    // legacy profile / buddy fields — the same cross-user delivery hazard as
    // notification_devices, on the SafeReturn / rent-a-buddy push paths.
    // These three writes were issued but their `{ error }` was discarded, and
    // supabase-js resolves rather than throws on a failure — so a detach that
    // did not happen looked exactly like one that did. The first two are the
    // cross-user delivery hazard the comment above describes: if they fail
    // silently, a push aimed at the previous holder of this token is still
    // delivered to whoever holds the device now. That is worth a log line.
    const { error: detachProfileErr } = await sc.from('profiles').update({ expo_push_token: null })
      .eq('expo_push_token', parsed.data.pushToken).neq('id', user.id);
    if (detachProfileErr) {
      (req as any).log?.warn({ err: detachProfileErr, userId: user.id }, 'devices: legacy profile token detach failed — token may still deliver to the previous account');
    }
    const { error: detachBuddyErr } = await sc.from('rent_buddy_profiles').update({ expo_push_token: null })
      .eq('expo_push_token', parsed.data.pushToken).neq('user_id', user.id);
    if (detachBuddyErr) {
      (req as any).log?.warn({ err: detachBuddyErr, userId: user.id }, 'devices: buddy-profile token detach failed — token may still deliver to the previous account');
    }

    const { error: profileTokenErr } = await sc.from('profiles').update({ expo_push_token: parsed.data.pushToken }).eq('id', user.id);
    if (profileTokenErr) {
      (req as any).log?.warn({ err: profileTokenErr, userId: user.id }, 'devices: profile token backfill failed — SafeReturn push may have no token for this user');
    }
    // Also store on the buddy profile (if the user is a Buddy) so
    // rent-a-buddy request alerts can be delivered to their device.
    const { error: buddyTokenErr } = await sc
      .from('rent_buddy_profiles')
      .update({ expo_push_token: parsed.data.pushToken })
      .eq('user_id', user.id);
    if (buddyTokenErr) {
      (req as any).log?.warn({ err: buddyTokenErr, userId: user.id }, 'devices: rent_buddy_profiles token backfill failed');
    }
  }

  await linkPushTokenToDevice(sc, user.id, (data as any).id, presentedDeviceId(req.headers as unknown as Record<string, unknown>), (req as any).log); await recordPushDeviceCapabilities(sc, user.id, (data as any).id, parsed.data.capabilities); res.status(201).json({ ok: true, deviceId: (data as any).id, removalKey: pushRemovalKey({ id: (data as any).id, user_id: user.id, last_used_at: registeredAt }) ?? undefined }); // §30A.7 T401: revoking that device drops this token
});

/** DELETE /me/devices/:id */
router.delete('/me/devices/:id', async (req, res) => {
  const auth = await requireUser(req, res, 'current');
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient() ?? client;
  const unavailable = () => sendError(res, "degraded_unavailable", "We couldn't confirm device removal. Please try again.");
  const ownedDevice = () => sc.from('notification_devices')
    .select('push_token, last_used_at')
    .eq('id', req.params.id)
    .eq('user_id', user.id)
    .maybeSingle();
  const { data: device, error: lookupError } = await ownedDevice();
  if (lookupError) return unavailable();
  if (!device) { res.json({ ok: true }); return; }
  // Clear both copies before deleting the device so a retry can still find its address.
  const { error: legacyError } = await sc.from('profiles').update({ expo_push_token: null })
    .eq('id', user.id).in('expo_push_token', [device.push_token]);
  if (legacyError) return unavailable();
  const { error: buddyError } = await sc.from('rent_buddy_profiles').update({ expo_push_token: null })
    .eq('user_id', user.id).in('expo_push_token', [device.push_token]);
  if (buddyError) return unavailable();
  // A registration renewed during this request belongs to a later sign-in.
  const { data: removed, error } = await sc.from('notification_devices')
    .delete()
    .eq('id', req.params.id)
    .eq('user_id', user.id)
    .eq('push_token', device.push_token)
    .eq('last_used_at', device.last_used_at)
    .select('id');
  if (error) return unavailable();
  if (!removed?.length) {
    const { data: current, error: checkError } = await ownedDevice();
    if (checkError || current) return unavailable();
  }
  res.json({ ok: true });
});

/**
 * GET /me/notifications/stream — SSE realtime stream
 * Client should reconnect on connection drop (standard SSE behaviour).
 */
router.get('/me/notifications/stream', async (req, res) => {
  const auth = await requireUser(req, res, 'current');
  if (!auth) return;
  const { client, user } = auth;

  const token = bearerToken(req.headers.authorization);
  if (!token) return sendError(res, 'unauthenticated', 'Please sign in again.');
  const sc = getServiceClient() ?? client;
  const realtimeSvc = new RealtimeActivityService(sc);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'private, no-store, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  // Send a heartbeat comment every 30s to keep the connection alive
  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch {}
  }, 30_000);

  // A connection can outlive its session. Check each burst once and serialize
  // delivery. Frames arriving during an outstanding read wait for a fresh one.
  let pending = '';
  let draining = false;
  let closed = false;
  const finished = () => closed || res.writableEnded || res.destroyed;
  function revoke(end: {status: number; code: string; reason?: string; message: string}) {
    if (finished()) return;
    const payload = { type: "access.revoked", status: end.status, error: end.code, reason: end.reason ?? null, message: end.message };
    res.end(`event: access.revoked\ndata: ${JSON.stringify(payload)}\n\n`);
  }
  const drain = async () => {
    try {
      while (pending && !finished()) {
        const batch = pending;
        pending = ''; if ((tokenExpiryMs(token) ?? Infinity) <= Date.now()) { res.end(); return; } // only this token ran out: the app comes back with a fresh one and reads what it missed
        const { data, error } = await getGatedUser(client, token, { freshness: "current", log: req.log });
        if (finished()) return;
        if (error || data.user?.id !== user.id) {
          if (error && error.status !== 401 && error.status !== 403) res.end();
          else revoke({ status: 401, code: "unauthenticated", message: "Please sign in again." });
          return;
        }
        if (!res.write(batch)) {
          // A slow socket can reconnect and read the authoritative inbox.
          res.end();
          return;
        }
      }
    } catch (error) {
      // Once headers are sent, a confirmed restriction gets a refusal frame.
      // End transient failures without a denial so the client can reconnect.
      if (isAccountGateRefusal(error) && error.status === 403) revoke(error);
      else if (!finished()) res.end();
    } finally {
      draining = false;
    }
  };
  const cleanup = realtimeSvc.registerSSEStream(user.id, data => {
    if (finished()) return;
    // Bound queued content to the mobile stream reader's frame limit.
    if (pending.length + data.length > 65536) {
      res.end();
      return;
    }
    pending += data;
    if (!draining) {
      draining = true;
      queueMicrotask(drain);
    }
  });
  const stopWatch = watchAccountRestriction(client, user.id, revoke, { log: req.log });
  res.once('close', () => {
    closed = true;
    pending = '';
    clearInterval(heartbeat);
    cleanup();
    stopWatch();
  });
  apiShutdown.subscription(res);
});

// ═══════════════════════════════════════════════════════════════════════════════
// INTERNAL ROUTES
// ═══════════════════════════════════════════════════════════════════════════════

const CreateNotificationSchema = z.object({
  userId:     z.string().uuid(),
  eventType:  z.string().min(1),
  params:     z.record(z.string()).optional(),
  title:      z.string().optional(),
  body:       z.string().optional(),
  category:   z.enum(NOTIFICATION_CATEGORIES).optional(),
  priority:   z.enum(['urgent','important','normal','low']).optional(),
  channels:   z.array(z.string()).optional(),
  actionUrl:  z.string().optional(),
  imageUrl:   z.string().optional(),
  sourceType: z.string().optional(),
  sourceId:   z.string().optional(),
  actorId:    z.string().uuid().optional(),
  metadata:   z.record(z.unknown()).optional(),
  expiresAt:  z.string().optional(),
  tripId:     z.string().uuid().optional(),
  senderId:   z.string().uuid().optional(),
  isLiveShare: z.boolean().optional(),
});

// A failed privacy read must not acknowledge a safety notice as intentionally suppressed.
function creationRefusal(res: import("express").Response, refusal: NotificationCreateRefusal) {
  if (refusal === "insert_failed" || refusal === "privacy_unreadable") {
    res.status(503).json({ ok: false, created: false, error: "notification_unconfirmed", retryable: true });
  } else {
    res.status(200).json({ ok: true, created: false, reason: "blocked_or_deduped", refusal });
  }
}

/** POST /internal/notifications — create a notification (store only, no routing) */
router.post('/internal/notifications', async (req, res) => {
  if (!requireInternalSecret(req, res)) return;

  const parsed = CreateNotificationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_payload', message: parsed.error.issues[0]?.message });
    return;
  }

  const sc = getServiceClient();
  if (!sc) { res.status(503).json({ error: 'server_not_configured' }); return; }

  const svc = new NotificationService(sc);
  const { row: notification, refusal } = await svc.createDetailed(parsed.data);

  if (!notification) return creationRefusal(res, refusal);

  res.status(201).json({ ok: true, created: true, notification });
});

/** POST /internal/notifications/send — create + route (push etc.) */
router.post('/internal/notifications/send', async (req, res) => {
  if (!requireInternalSecret(req, res)) return;

  const parsed = CreateNotificationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_payload', message: parsed.error.issues[0]?.message });
    return;
  }

  const sc = getServiceClient();
  if (!sc) { res.status(503).json({ error: 'server_not_configured' }); return; }

  const svc = new NotificationService(sc);
  const result = await svc.createDetailed(parsed.data, 'send');
  const { row: notification, refusal } = result;
  if (!notification) return creationRefusal(res, refusal);

  // Route asynchronously (push etc.) — don't block the HTTP response
  if (result.row && result.dispatchQueued) {
    void dispatchStoredNotice(sc, { ...notification }, parsed.data);
  } else {
    // Pre-migration compatibility only. No pending row exists on the old schema.
    void new NotifRouter(sc).route(notification).catch(() => {});
    new RealtimeActivityService(sc).emitCreated(notification);
  }

  res.status(201).json({ ok: true, created: true, notification });
});

/** POST /internal/notifications/digest — trigger daily digest for a user */
router.post('/internal/notifications/digest', async (req, res) => {
  if (!requireInternalSecret(req, res)) return;

  const { userId } = req.body ?? {};
  const sc = getServiceClient();
  if (!sc) { res.status(503).json({ error: 'server_not_configured' }); return; }

  const digestSvc = new NotificationDigestService(sc);

  if (userId) {
    await digestSvc.sendDailyDigest(userId as string);
    res.json({ ok: true, mode: 'single', userId });
  } else {
    const { usersProcessed, recipientsUnreadable } = await digestSvc.runForAllUsers();
    if (recipientsUnreadable) {
      // `usersProcessed: 0` used to be returned with HTTP 200 `ok: true` both
      // when no user had digests enabled AND when the recipient list could not
      // be read at all. A scheduler cannot retry a run it was told succeeded.
      req.log.error({}, 'internal digest run: recipient list unreadable');
      res.status(503).json({
        error: 'db_error',
        message: 'digest recipient list could not be read; no digests were sent',
        usersProcessed: 0,
      });
      return;
    }
    res.json({ ok: true, mode: 'all', usersProcessed });
  }
});

/** POST /internal/activity-events — log a raw activity event */
router.post('/internal/activity-events', async (req, res) => {
  if (!requireInternalSecret(req, res)) return;

  const schema = z.object({
    userId:    z.string().uuid(),
    eventType: z.string().min(1),
    category:  z.string().min(1),
    actorId:   z.string().uuid().optional(),
    sourceType: z.string().optional(),
    sourceId:  z.string().optional(),
    metadata:  z.record(z.unknown()).optional(),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_payload', message: parsed.error.issues[0]?.message });
    return;
  }

  const sc = getServiceClient();
  if (!sc) { res.status(503).json({ error: 'server_not_configured' }); return; }

  const { error } = await sc.from('activity_events').insert({
    user_id:    parsed.data.userId,
    event_type: parsed.data.eventType,
    category:   parsed.data.category,
    actor_id:   parsed.data.actorId ?? null,
    source_type: parsed.data.sourceType ?? null,
    source_id:  parsed.data.sourceId ?? null,
    metadata:   parsed.data.metadata ?? {},
  });

  if (error) { req.log.error({ err: error }, 'internal activity-event insert failed'); sendError(res, 'db_error', error.message); return; }
  res.status(201).json({ ok: true });
});

/** POST /internal/notifications/expire — hard-delete expired rows */
router.post('/internal/notifications/expire', async (req, res) => {
  if (!requireInternalSecret(req, res)) return;

  const sc = getServiceClient();
  if (!sc) { res.status(503).json({ error: 'server_not_configured' }); return; }

  const svc = new NotificationService(sc);
  const deleted = await svc.expireOldNotifications();
  res.json({ ok: true, deleted });
});

// ═══════════════════════════════════════════════════════════════════════════════
// ADMIN ROUTES
// ═══════════════════════════════════════════════════════════════════════════════

/** GET /admin/notification-templates */
router.get('/admin/notification-templates', async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;

  const templates = TEMPLATES.map((t) => ({
    eventType:       t.eventType,
    category:        t.category,
    defaultPriority: t.defaultPriority,
    defaultChannels: t.defaultChannels,
  }));
  res.json({ templates, total: templates.length });
});

/** POST /admin/notifications/account-notice */
router.post('/admin/notifications/account-notice', async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;

  const schema = z.object({
    userId:  z.string().uuid(),
    subject: z.string().min(1).max(200),
    body:    z.string().min(1).max(2000),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 'invalid_payload', parsed.error.issues[0]?.message ?? 'Invalid body');
    return;
  }

  const svc = new NotificationService(admin.sc);
  const notifRouter = new NotifRouter(admin.sc);

  const notice = { sourceType: 'admin', sourceId: accountNoticeId(parsed.data) }; // of this notice, so that another one is not taken for it
  const { row: notification, refusal } = await svc.createDetailed({
    userId:    parsed.data.userId,
    eventType: 'admin.account_notice',
    params:    { subject: parsed.data.subject, body: parsed.data.body },
    priority:  'urgent',
    metadata:  { sentBy: admin.userId },
    ...notice,
  });

  if (!notification) {
    const stored = refusal === 'duplicate' ? await storedAccountNotice(admin.sc, parsed.data.userId, notice) : null;
    if (stored) { res.json({ ok: true, notification: stored, duplicate: true }); return; }
    res.json({ ok: false, reason: 'blocked_or_deduped' });
    return;
  }

  void notifRouter.route(notification).catch(() => {});
  res.status(201).json({ ok: true, notification });
});

/**
 * GET /admin/push-retry-health
 *
 * Returns a snapshot of push_retry_queue health:
 *   queued_count      — rows still awaiting retry (non-zero means retries are pending)
 *   failed_count      — rows that exhausted all attempts (non-zero signals delivery loss)
 *   oldest_queued_at  — created_at of the oldest queued row; null if the queue is empty
 *   last_succeeded_at — updated_at of the most recently sent row; null if none yet; accepted_unconfirmed_24h — push attempts of the last 24 hours the provider answered with success and no ticket (owner decision F; not counted as sent)
 *
 * A stale oldest_queued_at (e.g. > 2 minutes old with queued_count > 0) may indicate
 * the push retry worker has stalled.
 */
router.get('/admin/push-retry-health', async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;

  const [
    { count: queuedCount, error: e1 },
    { count: failedCount, error: e2 },
    { data: oldestRows,   error: e3 },
    { data: lastSentRows, error: e4 },
    { count: unconfirmedCount, error: e5 },
  ] = await Promise.all([
    admin.sc.from('push_retry_queue').select('*', { count: 'exact', head: true }).eq('status', 'queued') as any,
    admin.sc.from('push_retry_queue').select('*', { count: 'exact', head: true }).eq('status', 'failed') as any,
    admin.sc.from('push_retry_queue').select('created_at').eq('status', 'queued').order('created_at', { ascending: true }).limit(1) as any,
    admin.sc.from('push_retry_queue').select('updated_at').eq('status', 'sent').order('updated_at', { ascending: false }).limit(1) as any,
    // Owner decision F: pushes the provider answered with success and no ticket, first dispatches and retries, in the last 24 hours.
    admin.sc.from('notification_delivery_attempts').select('*', { count: 'exact', head: true }).eq('channel', 'push').eq('status', 'accepted_unconfirmed').gte('created_at', new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString()) as any,
  ]);

  const firstError = e1 ?? e2 ?? e3 ?? e4 ?? e5;
  if (firstError) { sendError(res, 'db_error', firstError.message); return; }

  res.json({
    queued_count:      queuedCount ?? 0,
    failed_count:      failedCount ?? 0,
    oldest_queued_at:  (oldestRows  as any[])?.[0]?.created_at  ?? null,
    last_succeeded_at: (lastSentRows as any[])?.[0]?.updated_at ?? null,
    accepted_unconfirmed_24h: unconfirmedCount ?? 0,
  });
});

/** GET /admin/notification-delivery-attempts
 *
 * Lists delivery attempt records (paginated, filterable by status and channel).
 * Attempts created by the push retry queue have status='pending' until the queue
 * worker resolves them to 'sent' or 'failed'.
 */
router.get('/admin/notification-delivery-attempts', async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;

  const limit  = Math.min(Number(req.query.limit ?? 50), 200);
  const offset = Number(req.query.offset ?? 0);
  const status = req.query.status as string | undefined;
  const channel = req.query.channel as string | undefined;

  let query = admin.sc
    .from('notification_delivery_attempts')
    .select('*', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (status)  query = (query as any).eq('status', status);
  if (channel) query = (query as any).eq('channel', channel); const visible = await leaveOutOwnAlertNotices(req, res, admin.sc, admin.userId, query, { from: offset, limit }, (q) => [['status', status], ['channel', channel]].reduce((n, [column, value]) => (value ? n.eq(column, value) : n), q)); if (!visible) return;

  const { data, error, count } = await (visible.query as any);
  if (error) { sendError(res, 'db_error', error.message); return; }
  res.json({ attempts: data ?? [], total: count ?? 0 });
});

/**
 * PUT /admin/notification-defaults — toggle the notification feature flags.
 *
 * ONLY pushNotificationsEnabled REMAINS, AND THAT IS THE WHOLE POINT.
 * ==================================================================
 *
 * This handler used to accept five fields and write five flag rows. Four of
 * those rows were read by nothing: `notifications_enabled` (described in 0062
 * as the "Master switch for the in-app notification system"),
 * `notification_digests_enabled`, `realtime_activity_enabled` and
 * `safety_notifications_enabled`. An admin could set any of them, receive
 * `ok: true`, and change no code path — the surface each one named ran exactly
 * as before, in either position. They were retired on 2026-08-12 by
 * 2080_retire_inert_seeded_flags.sql after a wire-or-drop pass found no live
 * reader for any of them.
 *
 * `push_notifications_enabled` is genuinely wired and stays: it is read in
 * lib/pushWithRetry.ts, lib/pushRetryQueue.ts,
 * services/notifications/NotificationRouter.ts and
 * services/passport/StampAwardEngine.ts. So push delivery keeps a working
 * operator kill switch, which is the capability the four removed fields
 * appeared to offer and did not.
 *
 * The four fields are now rejected rather than silently ignored. Zod's default
 * strip behaviour would accept and discard them, which would preserve the exact
 * defect being removed: a caller sending `safetyNotificationsEnabled: false`
 * would still get `ok: true` back and still change nothing. `.strict()` makes
 * that a 400 naming the field.
 */
router.put('/admin/notification-defaults', async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;

  const schema = z.object({
    pushNotificationsEnabled: z.boolean().optional(),
  }).strict();

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 'invalid_payload', parsed.error.issues[0]?.message ?? 'Invalid body');
    return;
  }

  const flagMap: Record<string, string> = {
    pushNotificationsEnabled: 'push_notifications_enabled',
  };

  const updated: Record<string, boolean> = {};
  for (const [key, flagName] of Object.entries(flagMap)) {
    const val = (parsed.data as any)[key];
    if (val === undefined) continue;
    // Route through the audited RPC rather than a raw .update():
    //  - FLAG-1: this writes feature_flag_audit_log so the dashboard's
    //    last-change is accurate; a raw update left the audit trail stale.
    //  - FLAG-2: the raw update discarded { error } and matched zero rows
    //    silently, so toggling the push kill switch OFF could return ok:true
    //    while nothing changed. We now check the RPC result and rowcount.
    const { data: rows, error: rpcErr } = await admin.sc.rpc('toggle_feature_flag_with_audit', {
      p_flag:          flagName,
      p_new_enabled:   val,
      p_changed_by_id: admin.userId,
    }); invalidateFeatureFlagCache(); // whatever the outcome (an errored write may still have committed): lib/hotPathCache.ts
    if (rpcErr) {
      if (rpcErr.code === '42883') {
        req.log.error({ flag: flagName, pgCode: rpcErr.code }, 'toggle_feature_flag_with_audit missing — apply migration 0119');
        res.status(503).json({
          error: 'server_not_configured',
          message: 'toggle_feature_flag_with_audit function is missing — apply migration 0119 to the database',
        });
        return;
      }
      if (rpcErr.message?.includes('Flag not found') || rpcErr.code === 'P0002') {
        sendError(res, 'not_found', `Flag '${flagName}' not found`);
      } else {
        sendError(res, 'db_error', rpcErr.message);
      }
      return;
    }
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row) { sendError(res, 'not_found', `Flag '${flagName}' not found`); return; }
    updated[key] = val;
  }

  res.json({ ok: true, updated });
});

/**
 * POST /devices/:id/unregister  { removalKey }
 *
 * D38-1: a phone finishes removing its own push registration after sign-out. No session: the key that the
 * registration answered with is the authority, and it can only remove that one registration (lib/pushDeviceRemoval.ts).
 * It has its own small limit per caller address (review N59): the app-wide limit for public routes only observes by default.
 */
router.post('/devices/:id/unregister', async (req, res) => {
  const may = removalAttemptAllowed(req.ip ?? 'unknown'); if (may !== true) { res.setHeader('Retry-After', String(may)); sendError(res, 'rate_limited', 'Too many requests. Please try again later.'); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'The server is not configured'); return; }
  const id = String(req.params.id ?? ''); const presented = (req.body as { removalKey?: unknown } | undefined)?.removalKey;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) || typeof presented !== 'string' || !presented) {
    sendError(res, 'invalid_payload', 'A device id and its removal key are required'); return;
  }
  const outcome = await removeRegistrationByKey(sc, id, presented);
  if (outcome === 'unavailable') { sendError(res, 'degraded_unavailable', "We couldn't confirm device removal. Please try again."); return; }
  if (outcome === 'refused') { sendError(res, 'forbidden', 'This key does not remove this device'); return; }
  res.json({ ok: true });
});

export default router;

// lib/hotPathCache.ts: every flag write above ends this instance's remembered flag rows (other instances: within 15s). At the foot so no cited line moves.
import { invalidateFeatureFlagCache } from "../lib/hotPathCache.js";

/**
 * Two accounts can register one phone at the same moment. The later registration keeps it (4484). `null`: this database
 * cannot decide it in one step, and the route goes on one step after another.
 */
async function settlePushToken(sc: any, userId: string, pushToken: string, registeredAt: string, profile: boolean, log: any): Promise<'claimed' | 'newer' | 'unavailable' | null> {
  // A timestamp from another worker can match ours exactly. Neither 4484 nor
  // the legacy path can infer which request arrived later from that value.
  // Check after the upsert so a delayed insert sees a completed registration.
  // Never let that insert displace the incumbent, even when the read fails.
  const { data: peers, error } = await sc.from('notification_devices').select('user_id')
    .eq('push_token', pushToken).neq('user_id', userId).eq('last_used_at', registeredAt).limit(1);
  if (error || !Array.isArray(peers) || peers.length) {
    const { error: cleanupError } = await sc.from('notification_devices').delete()
      .eq('user_id', userId).eq('push_token', pushToken).eq('last_used_at', registeredAt);
    return error || cleanupError || !Array.isArray(peers) ? 'unavailable' : 'newer';
  }
  const held = await callDecision(sc, 'settle_push_token', { p_user_id: userId, p_push_token: pushToken, p_registered_at: registeredAt, p_profile: profile });
  if (held?.error) log?.warn({ err: held.error, userId }, 'devices: push token not settled in one step, going on step by step');
  return held?.data === 'claimed' || held?.data === 'newer' ? held.data : null;
}
/** Another account registered this address after `registeredAt`. This account then gives up its own copies of it. */
async function tokenTakenLater(sc: any, userId: string, pushToken: string, registeredAt: string): Promise<boolean> {
  const { data, error } = await sc.from('notification_devices').select('user_id').eq('push_token', pushToken).neq('user_id', userId).gt('last_used_at', registeredAt).limit(1);
  if (error || !Array.isArray(data) || data.length === 0) return false;
  await sc.from('notification_devices').delete().eq('push_token', pushToken).eq('user_id', userId).lte('last_used_at', registeredAt);
  await sc.from('profiles').update({ expo_push_token: null }).eq('id', userId).eq('expo_push_token', pushToken);
  await sc.from('rent_buddy_profiles').update({ expo_push_token: null }).eq('user_id', userId).eq('expo_push_token', pushToken);
  return true;
}

/** Names one account notice by what it says to whom: the same one sent twice is one, another one is another. */
function accountNoticeId(notice: { userId: string; subject: string; body: string }): string {
  return createHash('sha256').update(JSON.stringify([notice.userId, notice.subject, notice.body])).digest('hex');
}
/** The notice that is stored already, in the shape in which it was answered the first time. */
async function storedAccountNotice(sc: any, userId: string, notice: { sourceType: string; sourceId: string }): Promise<unknown | null> {
  const { data, error } = await sc.from('notifications').select('*').eq('user_id', userId).eq('event_type', 'admin.account_notice')
    .eq('source_type', notice.sourceType).eq('source_id', notice.sourceId).order('created_at', { ascending: false }).limit(1).maybeSingle();
  return error || !data ? null : rowToDto(data);
}
import { callDecision } from "../lib/decisionFunction.js"; import { rowToDto } from "../services/notifications/NotificationService.js";

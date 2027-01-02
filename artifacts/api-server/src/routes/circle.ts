/**
 * Find Your Circle — API routes.
 *
 * Mounted at /api/circle (via index.ts → router.use(circleRouter)).
 *
 * All routes:
 *   - Require authentication via requireUser
 *   - Gate on `find_your_circle_enabled` feature flag (fail-open: disabled if
 *     flag row missing)
 *   - Validate context type strictly (trip | event); unknown types → 400
 *   - Never expose: email, phone, GPS, needs_help bool, admin notes,
 *     emergency data, or private trip/event fields
 *
 * precise_live visibility mode is deferred to V2; any request specifying it
 * returns 403.
 */

import { circlePresenceExpired, UNDATED_PRESENCE_MS, withoutEndedPlace } from "../lib/circlePresenceExpiry.js";
import { Router } from "express";
import { z } from "zod";
import { requireUser, sendError, safeSecretEquals, type ApiErrorCode } from "../lib/http.js";
import { requireAdmin } from "../lib/requireAdmin.js";
import { getServiceClient } from "../lib/supabase.js";
import { errorText, logger } from "../lib/logger.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
import {
  canViewCirclePresence,
  canViewCirclePresenceBatch,
  canBeSeenByViewersBatch, whoIsSeenThere, whoIsStillInCircle,
  CURRENT_CONSENT_VERSION,
  type ContextType,
} from "../lib/circleAccessGuard.js";
import {
  shapePresence,
  revokeCirclePresence,
  revokeCircleContext,
  revokeAllCirclePresence,
  revokeEveryCirclePresence,
  type CircleProfileSnippet,
} from "../lib/circleResponseShaper.js";
import { checkRateLimit } from "../lib/rateLimit.js"; import { needHelpDeadline, needHelpLeft, needHelpReach, needHelpWithin } from "../lib/needHelpReach.js";
import { NotificationService, rowToDto } from "../services/notifications/NotificationService.js";
import { NotificationRouter as NotifRouter } from "../services/notifications/NotificationRouter.js";
import { nameVisibilitySet, nameVisibleFor } from "../lib/publicIdentity.js"; import { identityWithheldAcrossBlocks } from "../services/telegraph/identityAcrossBlocks.js"; import { refuseRetainedTripWrite, retainedAccessOf } from "../lib/tripRetainedRecordGuard.js"; const isLiveSeat = (row: { permissions?: unknown }): boolean => retainedAccessOf(row) !== "retained_record_only";

const router = Router();

// ── Constants ─────────────────────────────────────────────────────────────────

const VALID_CONTEXT_TYPES = new Set<string>(["trip", "event"]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Presence stale threshold defaults
const TRIP_PRESENCE_TTL_HOURS  = 24; // 24h after trip end
const EVENT_PRESENCE_TTL_HOURS = 2;  // 2h after event end

// Rate-limit windows (configurable via env)
const CIRCLE_MEMBERS_RL_LIMIT  = parseInt(process.env.CIRCLE_MEMBERS_RL_LIMIT  ?? "60",  10);
const CIRCLE_MEMBERS_RL_WIN_MS  = 60_000;           // 60 calls/min (scrape prevention)
const CIRCLE_PRESENCE_RL_LIMIT  = parseInt(process.env.CIRCLE_PRESENCE_RL_LIMIT ?? "30", 10);
const CIRCLE_PRESENCE_RL_WIN_MS = 5 * 60_000;       // 30 updates/5 min (spam prevention)
const CIRCLE_NEED_HELP_RL_LIMIT = parseInt(process.env["CIRCLE_NEED_HELP_RL_LIMIT"] ?? "20", 10); // set to 0 to disable
const CIRCLE_NEED_HELP_RL_WIN_MS = 60_000;

// ── Helpers ───────────────────────────────────────────────────────────────────

function validateContextType(
  res: any,
  type: string,
): type is ContextType {
  if (!VALID_CONTEXT_TYPES.has(type)) {
    sendError(res, "invalid_payload", `Unknown context type '${type}'. Must be 'trip' or 'event'.`);
    return false;
  }
  return true;
}

function validateContextId(res: any, id: string): boolean {
  if (!UUID_RE.test(id)) {
    sendError(res, "invalid_payload", "Invalid context id");
    return false;
  }
  return true;
}

/** Require the find_your_circle_enabled flag (NOT the kill-switch). */
async function requireFeatureEnabled(res: any, sc: any): Promise<boolean> {
  const enabled = await isFlagEnabled(sc, "find_your_circle_enabled");
  if (!enabled) {
    sendError(res, "feature_disabled", "Find Your Circle is not available yet");
    return false;
  }
  return true;
}

/** Check whether userId is the host of the given context. */
/**
 * A CIRCLE AUTHORIZATION INPUT COULD NOT BE READ.
 *
 * Deliberately distinct from "the input is empty", because those two used to be
 * the same observation and the difference decides whether an access answer may
 * be given at all. Same device, and the same `status`/`code` contract, as
 * `TripAccessUnavailableError` in lib/http.ts: the global error handler
 * (lib/errorEnvelope.ts, mounted in app.ts) reads `status` and `code` off the
 * thrown object, so an uncaught one becomes exactly the response a route would
 * have written by hand — 503 `degraded_unavailable`, retryable. Express 5
 * forwards a rejected async handler there automatically, so no handler here
 * needs a try/catch for this to arrive correctly.
 *
 * It has to be an exception rather than a wider return type for the same
 * structural reason it did there: `isAcceptedMember` returns a bare boolean and
 * `getAcceptedMemberIds` a bare array, and neither has anywhere to put a third
 * state. Widening them would rewrite the twenty-odd call sites in this file.
 */
class CircleAccessUnavailableError extends Error {
  readonly input: string;
  readonly status: number = 503;
  readonly code = "degraded_unavailable";
  constructor(input: string, detail: string) {
    super(`circle access input ${input} unavailable — refusing to answer: ${detail}`);
    this.name = "CircleAccessUnavailableError";
    this.input = input;
  }
}

function describeCircleReadError(error: any): string {
  return String(error?.message ?? error?.code ?? "db_error");
}

async function isContextHost(
  sc: any,
  userId: string,
  contextType: ContextType,
  contextId: string,
): Promise<boolean> {
  // WAS: `const { data } = await …; return data?.owner_id === userId`.
  // supabase-js RESOLVES on a database error, so an unreadable `trips` or
  // `events` row made `data` null and the comparison `undefined === userId`
  // false — reporting the CONTEXT'S OWN HOST as not the host, and denying them
  // the meeting-point create/update/delete this gate protects, with nothing
  // logged and no way for them to tell an outage from a permission.
  if (contextType === "trip") {
    const { data, error } = await sc
      .from("trips")
      .select("owner_id")
      .eq("id", contextId)
      .maybeSingle();
    if (error) throw new CircleAccessUnavailableError("trips", describeCircleReadError(error));
    return (data as any)?.owner_id === userId;
  }
  const { data, error } = await sc
    .from("events")
    .select("host_id")
    .eq("id", contextId)
    .maybeSingle();
  if (error) throw new CircleAccessUnavailableError("events", describeCircleReadError(error));
  return (data as any)?.host_id === userId;
}

/** Is userId an accepted member, and is the context still open to them (whoIsStillInCircle)? "own": for what is theirs alone (their settings, their row, asking for help) the row is enough, also one that is only the record of an ended trip: neither that nor a block may keep anybody from switching sharing off. */
async function isAcceptedMember(
  sc: any,
  userId: string,
  contextType: ContextType,
  contextId: string, what: "circle" | "own" = "circle",
): Promise<boolean> {
  // `error || !data` FOLDED AN OUTAGE INTO A MEMBERSHIP VERDICT. The error was
  // bound here, and then spent on the same `return false` as a genuinely absent
  // row — so "you are not on this trip" and "we could not look" were the same
  // answer, and GET .../is-member served the first of those with a 200 while
  // GET .../members answered 403 "Not a member of this context". Both are
  // confident claims about a person's standing in a group, and neither may be
  // assembled out of a query that did not answer.
  if (contextType === "trip") {
    const { data, error } = await sc
      .from("trip_members")
      .select("role, status")
      .eq("trip_id", contextId)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw new CircleAccessUnavailableError("trip_members", describeCircleReadError(error));
    if (!data) return false;
    const row = data as { role: string; status?: string | null };
    const acceptedRoles = new Set(["owner", "co_host", "member", "viewer"]);
    if (!acceptedRoles.has(row.role)) return false;
    if (row.status != null && row.status !== "accepted") return false;
    return what === "own" || (await whoIsStillInCircle(sc, contextType, contextId, [userId])).has(userId);
  }
  // Event: require both RSVP going AND a confirmed event_attendees row. BOTH
  // are required, so an unreadable EITHER of them is an unanswerable question,
  // not a "no".
  const [rsvpResult, attendeeResult] = await Promise.all([
    sc.from("event_rsvps").select("status").eq("event_id", contextId).eq("user_id", userId).maybeSingle(),
    sc.from("event_attendees").select("user_id").eq("event_id", contextId).eq("user_id", userId).maybeSingle(),
  ]);
  if (rsvpResult.error) throw new CircleAccessUnavailableError("event_rsvps", describeCircleReadError(rsvpResult.error));
  if (attendeeResult.error) throw new CircleAccessUnavailableError("event_attendees", describeCircleReadError(attendeeResult.error));
  if (!rsvpResult.data) return false;
  if ((rsvpResult.data as any).status !== "going") return false;
  if (!attendeeResult.data) return false;
  return what === "own" || (await whoIsStillInCircle(sc, contextType, contextId, [userId])).has(userId);
}

/** Fetch accepted member user_ids for a context. */
async function getAcceptedMemberIds(
  sc: any,
  contextType: ContextType,
  contextId: string,
): Promise<string[]> {
  // AN EMPTY ROSTER IS A STATEMENT: "this circle has no members". Read without
  // its `.error` — supabase-js resolves on a database error — an unreadable
  // membership table produced exactly that, and every caller acted on it:
  // GET .../members and .../who-can-see-me served `[]` with a 200, every
  // circle notification went to nobody, and the ADMIN disable-context action
  // disabled Circle for zero people and reported success. None of that is a
  // safe degradation; it is a wrong answer delivered confidently.
  if (contextType === "trip") {
    const { data, error } = await sc
      .from("trip_members")
      .select("user_id, role, status")
      .eq("trip_id", contextId)
      .in("role", ["owner", "co_host", "member", "viewer"]);
    if (error) throw new CircleAccessUnavailableError("trip_members", describeCircleReadError(error));
    return ((data ?? []) as any[])
      .filter((r) => r.status == null || r.status === "accepted")
      .map((r) => r.user_id as string);
  }
  // Event: intersection of going RSVPs and event_attendees (both required). An
  // unreadable half silently SHRINKS the intersection, which is the same lie in
  // partial form — a roster missing people with nothing marking it partial.
  const [rsvpResult, attendeeResult] = await Promise.all([
    sc.from("event_rsvps").select("user_id").eq("event_id", contextId).eq("status", "going"),
    sc.from("event_attendees").select("user_id").eq("event_id", contextId),
  ]);
  if (rsvpResult.error) throw new CircleAccessUnavailableError("event_rsvps", describeCircleReadError(rsvpResult.error));
  if (attendeeResult.error) throw new CircleAccessUnavailableError("event_attendees", describeCircleReadError(attendeeResult.error));
  const goingIds = new Set(((rsvpResult.data ?? []) as any[]).map((r) => r.user_id as string));
  const attendeeIds = new Set(((attendeeResult.data ?? []) as any[]).map((r) => r.user_id as string));
  return [...goingIds].filter((id) => attendeeIds.has(id));
}

/**
 * A CIRCLE FAN-OUT THAT REACHED NOBODY MUST NOT DO SO IN SILENCE.
 *
 * Every notification/Telegraph fan-out in this file runs detached from the
 * response (`void (async () => …)()`) behind a bare `catch {}`. That was correct
 * about one thing — a notification failure must never fail the request that
 * triggered it — and wrong about another: the commonest failure was invisible.
 * An unreadable membership table resolved to an empty roster, the fan-out
 * "succeeded" against zero recipients, and nothing was recorded. Now that
 * getAcceptedMemberIds throws on an unreadable roster, these catches are where
 * that lands, so they log instead of discarding.
 *
 * Still swallowed on purpose: the response has already been sent by the time
 * this runs, so there is nothing to fail and nowhere to report it but the log.
 */
function logCircleFanoutFailure(req: any, err: unknown, what: string): void {
  const msg = `${what} failed — recipients may not have been notified`;
  // The request logger when there is one (route fan-outs), the module logger
  // otherwise (the shared notification helper has no request in scope).
  if (req?.log?.warn) req.log.warn({ err }, msg);
  else logger.warn({ err }, msg);
}

/** Write a circle_audit_events row. Non-fatal — swallows errors. */
async function writeAuditEvent(
  sc: any,
  opts: {
    actorUserId?: string | null;
    targetUserId?: string | null;
    contextType?: string | null;
    contextId?: string | null;
    eventType: string;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    const { error } = await sc.from("circle_audit_events").insert({
      actor_user_id:  opts.actorUserId  ?? null,
      target_user_id: opts.targetUserId ?? null,
      context_type:   opts.contextType  ?? null,
      context_id:     opts.contextId    ?? null,
      event_type:     opts.eventType,
      metadata:       opts.metadata     ?? null,
    });
    if (error) console.warn("circle audit insert failed (non-fatal):", errorText(error));
  } catch (err) {
    console.warn("circle audit insert threw (non-fatal):", errorText(err));
  }
}

/**
 * Send Circle push notifications to a set of users (fire-and-forget).
 * Swallows all errors — notification failure must never block Circle operations.
 * Caps at 50 recipients to avoid overloading the notification pipeline.
 */
async function sendCircleNotifications(
  sc: any,
  recipientIds: string[],
  eventType: string,
  params: Record<string, string>, actorId: string, // the person `params.actor` names
): Promise<void> {
  if (recipientIds.length === 0) return; const across = await identityWithheldAcrossBlocks(sc, actorId, recipientIds), still = await whoIsStillInCircle(sc, params.contextType as ContextType, params.contextId!, [actorId, ...recipientIds]); // told is who is still in the circle and has no block with the actor; unreadable throws, and the caller logs that nobody was told
  try { // The actor and the trip or event are stored with the notice: a late retry asks both again.
    const svc    = new NotificationService(sc);
    const router = new NotifRouter(sc);
    await Promise.all(
      recipientIds.filter((uid) => still.has(actorId) && still.has(uid) && !across.withhold(uid)).slice(0, 50).map(async (uid) => {
        try {
          const row = await svc.create({ userId: uid, eventType, params, actorId, metadata: { context_type: params.contextType, context_id: params.contextId }, claimPush: true });
          if (row) await router.route(row);
        } catch (err) { logCircleFanoutFailure(null, err, `circle notification ${eventType}`); }
      }),
    );
  } catch (err) { logCircleFanoutFailure(null, err, `circle notification ${eventType}`); }
}

/**
 * Post a Circle status card to the trip/event Telegraph thread (fire-and-forget).
 * - Finds the thread via trip_id (trips) or events.chat_thread_id (events).
 * - Inserts a message with msg_type='circle_status_card'.
 * - PRIVACY: the message body intentionally stores ONLY the card subtype — no
 *   status labels, venue names, GPS, or needs_help data.  Any member of the
 *   thread (whether or not they are a Circle member for this context) can read
 *   stored message bodies, so all Circle-specific details MUST remain behind the
 *   authorized Circle API endpoints (GET /circle/contexts/:type/:id/presence,
 *   GET /circle/contexts/:type/:id/meeting-points, etc.).  The mobile app deep-
 *   links to those endpoints on card tap; the server never stores details here.
 * - No-op if no thread exists for this context.
 */
async function postCircleStatusCard(
  sc: any,
  contextType: ContextType,
  contextId: string,
  actorId: string,
  cardSubtype: string,
  // No place: the chat also holds people who are not in this circle, or not any more.
): Promise<void> {
  try {
    let threadId: string | null = null;

    if (contextType === "trip") {
      const { data } = await sc
        .from("message_threads")
        .select("id")
        .eq("thread_type", "trip")
        .eq("trip_id", contextId)
        .maybeSingle();
      threadId = (data as any)?.id ?? null;
    } else {
      // Events store their chat thread id on the events row itself.
      const { data } = await sc
        .from("events")
        .select("chat_thread_id")
        .eq("id", contextId)
        .maybeSingle();
      threadId = (data as any)?.chat_thread_id ?? null;
    }

    if (!threadId) return; // No Telegraph thread for this context — no-op.

    // The body stores the subtype and nothing of the place, not even the label the host chose.
    // Every reader of a chat leaves such a label out of this card (services/telegraph/
    // sharedCardTruth.ts), so storing it served nobody, and the row is readable by everybody in
    // the chat, also across a block with the host. The place itself is at GET .../meeting-point,
    // which asks who is reading.
    const bodyObj: Record<string, unknown> = { subtype: cardSubtype, cardSchemaVersion: 1 };

    const { error: cardErr } = await sc.from("messages").insert({
      thread_id: threadId,
      sender_id: actorId,
      msg_type:  "circle_status_card",
      subtype:   cardSubtype,
      body:      JSON.stringify(bodyObj),
    });
    if (cardErr) console.warn("circle status card insert failed (non-fatal):", errorText(cardErr));
  } catch { /* non-fatal — card delivery must never block Circle operations */ }
}

/**
 * Resolve the actor's notification-facing name honoring the universal display-name
 * rule. The actor is the acting user; recipients are OTHER users, so their real
 * name may only appear if the actor opted in — otherwise fall back to @handle.
 * Non-fatal — always returns a usable string.
 */
async function resolveActorName(sc: any, userId: string, fallback = "Someone"): Promise<string> {
  try {
    const { data } = await sc
      .from("profiles")
      .select("display_name, name, handle")
      .eq("id", userId)
      .maybeSingle();
    const handle = (data as any)?.handle as string | null;
    const allowed = await nameVisibleFor(sc, userId);
    if (allowed) {
      const n = (data as any)?.display_name ?? (data as any)?.name;
      if (n) return n as string;
    }
    return handle ? `@${handle}` : fallback;
  } catch {
    return fallback;
  }
}

/** Resolve the display name for a context (trip title or event name). Non-fatal. */
async function resolveContextTitle(
  sc: any,
  contextType: ContextType,
  contextId: string,
): Promise<string> {
  try {
    if (contextType === "trip") {
      const { data } = await sc
        .from("trips")
        .select("title, destination_city")
        .eq("id", contextId)
        .maybeSingle();
      return (data as any)?.title ?? (data as any)?.destination_city ?? "";
    }
    const { data } = await sc
      .from("events")
      .select("title")
      .eq("id", contextId)
      .maybeSingle();
    return (data as any)?.title ?? "";
  } catch {
    return "";
  }
}

// ── GET /circle/settings ──────────────────────────────────────────────────────

router.get("/circle/settings", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // ── "YOUR LOCATION SHARING IS OFF" MUST NOT BE ASSEMBLED OUT OF DEFAULTS ──
  // `.error` was never bound. supabase-js RESOLVES on a database error, so an
  // unreadable circle_visibility_settings row arrived as `data: null` and every
  // `?? false` below turned into a confident privacy claim: sharing OFF, not
  // paused, no consent on record, mode status_only. This is the screen a person
  // opens to check whether they are broadcasting their location. Being shown
  // "off" while sharing is in fact ON, and being shown "not paused" while it is
  // running, are the two answers that stop someone acting -- the reassuring
  // reading is the false one, so emptiness is not a safe default here.
  //
  // The absent row is a REAL state (a user who has never touched Circle) and
  // still answers with the defaults below; only a read that FAILED refuses.
  const { data, error: settingsErr } = await sc
    .from("circle_visibility_settings")
    .select("global_enabled, visibility_mode, trip_sharing_default, event_sharing_default, is_paused, paused_until, consent_version, consented_at, updated_at")
    .eq("user_id", user.id)
    .maybeSingle();

  if (settingsErr) {
    req.log?.error?.(
      { err: settingsErr, userId: user.id },
      "circle settings read failed — refusing to report 'sharing is off' from a read that did not answer",
    );
    sendError(res, "degraded_unavailable", "Your Circle settings are temporarily unavailable. Please try again.");
    return;
  }

  res.status(200).json({
    globalEnabled:        (data as any)?.global_enabled         ?? false,
    visibilityMode:       (data as any)?.visibility_mode        ?? "status_only",
    tripSharingDefault:   (data as any)?.trip_sharing_default   ?? "status_only",
    eventSharingDefault:  (data as any)?.event_sharing_default  ?? "status_only",
    isPaused:             (data as any)?.is_paused              ?? false,
    pausedUntil:          (data as any)?.paused_until           ?? null,
    consentVersion:       (data as any)?.consent_version        ?? null,
    consentedAt:          (data as any)?.consented_at           ?? null,
    updatedAt:            (data as any)?.updated_at             ?? null,
    currentConsentVersion: CURRENT_CONSENT_VERSION,
  });
});

// ── PATCH /circle/settings ────────────────────────────────────────────────────

// Accept precise_live so we can return 403 (not supported) rather than 400 (invalid payload)
const PatchSettingsSchema = z.object({
  globalEnabled:       z.boolean().optional(),
  visibilityMode:      z.enum(["status_only", "approximate_area", "venue_checkin", "precise_live"]).optional(),
  tripSharingDefault:  z.enum(["off", "status_only", "approximate_area", "venue_checkin"]).optional(),
  eventSharingDefault: z.enum(["off", "status_only", "approximate_area", "venue_checkin"]).optional(),
  isPaused:            z.boolean().optional(),
  consentVersion:      z.string().optional(),
});

router.patch("/circle/settings", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const parsed = PatchSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  const { globalEnabled, visibilityMode, tripSharingDefault, eventSharingDefault, isPaused, consentVersion } = parsed.data;

  // Fetch current state to detect enable transition.
  // supabase-js RESOLVES on a DB error, so an unbound `error` made an
  // unreadable circle_visibility_settings row look like "sharing has never been
  // enabled": isEnabling would be true for a user who ALREADY consented, and
  // the upsert below would then overwrite their consent_version /consented_at
  // with today's date — destroying the original location-sharing consent
  // timestamp, which is the record that proves when consent was given.
  const { data: existing, error: existingErr } = await sc
    .from("circle_visibility_settings")
    .select("global_enabled, consented_at")
    .eq("user_id", user.id)
    .maybeSingle();

  if (existingErr) {
    req.log?.error({ err: existingErr, userId: user.id }, "circle settings read failed — refusing to rewrite location-sharing consent");
    sendError(res, "db_error", existingErr.message);
    return;
  }

  const wasDisabled = !((existing as any)?.global_enabled);
  const isEnabling  = globalEnabled === true && wasDisabled;

  // Consent required when enabling for the first time
  if (isEnabling) {
    if (!consentVersion) {
      res.status(409).json({
        error: "consent_required",
        message: "You must accept the Find Your Circle consent to enable sharing.",
        currentConsentVersion: CURRENT_CONSENT_VERSION,
      });
      return;
    }
    if (consentVersion !== CURRENT_CONSENT_VERSION) {
      res.status(409).json({
        error: "consent_version_mismatch",
        message: `Consent version mismatch. Expected ${CURRENT_CONSENT_VERSION}.`,
        currentConsentVersion: CURRENT_CONSENT_VERSION,
      });
      return;
    }
  }

  if (visibilityMode === "precise_live") {
    res.status(403).json({ error: "not_supported", message: "Precise live mode is not available in V1." });
    return;
  }

  const upsertPayload: Record<string, unknown> = {
    user_id:    user.id,
    updated_at: new Date().toISOString(),
  };
  if (globalEnabled !== undefined)       upsertPayload["global_enabled"]        = globalEnabled;
  if (visibilityMode !== undefined)      upsertPayload["visibility_mode"]       = visibilityMode;
  if (tripSharingDefault !== undefined)  upsertPayload["trip_sharing_default"]  = tripSharingDefault;
  if (eventSharingDefault !== undefined) upsertPayload["event_sharing_default"] = eventSharingDefault;
  if (isPaused !== undefined) {
    upsertPayload["is_paused"]    = isPaused;
    upsertPayload["paused_until"] = null; // V1: no timed pause; always cleared when toggling
  }
  if (isEnabling && consentVersion) {
    upsertPayload["consent_version"] = consentVersion;
    upsertPayload["consented_at"]    = new Date().toISOString();
  }

  const { data, error } = await sc
    .from("circle_visibility_settings")
    .upsert(upsertPayload, { onConflict: "user_id" })
    .select("global_enabled, visibility_mode, trip_sharing_default, event_sharing_default, is_paused, paused_until, consent_version, consented_at, updated_at")
    .maybeSingle();

  if (error) {
    sendError(res, "db_error", error.message);
    return;
  }

  // Audit events (fire-and-forget)
  if (isEnabling) {
    void writeAuditEvent(sc, {
      actorUserId: user.id,
      eventType:   "consent_accepted",
      metadata:    { consentVersion },
    });
    void writeAuditEvent(sc, {
      actorUserId: user.id,
      eventType:   "sharing_enabled",
    });
  } else if (globalEnabled === false) {
    void writeAuditEvent(sc, { actorUserId: user.id, eventType: "sharing_disabled" });
  }
  if (visibilityMode) {
    void writeAuditEvent(sc, {
      actorUserId: user.id,
      eventType:   "visibility_mode_changed",
      metadata:    { visibilityMode },
    });
  }

  // When enabling Circle globally, notify members of every active context (fire-and-forget).
  // This is the send path for the `circle.sharing_enabled` template.
  if (isEnabling) {
    void (async () => {
      try {
        // Discover caller's contexts using canonical membership tables — no circle_members.
        // Events require BOTH going RSVP AND event_attendees row (same gate as getAcceptedMemberIds).
        const [tripMemberRes, eventRsvpRes, eventAttendeeRes, actorName] = await Promise.all([
          sc.from("trip_members").select("trip_id, permissions").eq("user_id", user.id).eq("status", "accepted").neq("role", "invited"),
          sc.from("event_rsvps").select("event_id").eq("user_id", user.id).eq("status", "going"),
          sc.from("event_attendees").select("event_id").eq("user_id", user.id),
          resolveActorName(sc, user.id),
        ]);
        // Intersect event_rsvps × event_attendees for canonical eligibility.
        const rsvpEids     = new Set(((eventRsvpRes.data     ?? []) as any[]).map((r) => r.event_id as string));
        const attendeeEids = new Set(((eventAttendeeRes.data  ?? []) as any[]).map((r) => r.event_id as string));
        const eligibleEids = [...rsvpEids].filter((eid) => attendeeEids.has(eid));
        const contexts: { context_type: ContextType; context_id: string }[] = [
          ...((tripMemberRes.data  ?? []) as any[]).filter(isLiveSeat).map((r) => ({ context_type: "trip"  as ContextType, context_id: r.trip_id  as string })),
          ...eligibleEids.map((eid) => ({ context_type: "event" as ContextType, context_id: eid })),
        ];
        await Promise.all(
          contexts.map(async ({ context_type, context_id }) => {
            try {
              const [memberIds, contextTitle] = await Promise.all([
                getAcceptedMemberIds(sc, context_type, context_id),
                resolveContextTitle(sc, context_type, context_id),
              ]);
              const recipients = memberIds.filter((m) => m !== user.id);
              await sendCircleNotifications(sc, recipients, "circle.sharing_enabled", {
                actor: actorName, contextTitle, contextType: context_type, contextId: context_id,
              }, user.id);
            } catch (err) { logCircleFanoutFailure(req, err, "per-context circle fan-out"); }
          }),
        );
      } catch (err) { logCircleFanoutFailure(req, err, "circle fan-out"); }
    })();
  }

  res.status(200).json({
    globalEnabled:       (data as any)?.global_enabled         ?? false,
    visibilityMode:      (data as any)?.visibility_mode        ?? "status_only",
    tripSharingDefault:  (data as any)?.trip_sharing_default   ?? "status_only",
    eventSharingDefault: (data as any)?.event_sharing_default  ?? "status_only",
    isPaused:            (data as any)?.is_paused              ?? false,
    pausedUntil:         (data as any)?.paused_until           ?? null,
    consentVersion:        (data as any)?.consent_version        ?? null,
    consentedAt:           (data as any)?.consented_at           ?? null,
    updatedAt:             (data as any)?.updated_at             ?? null,
    currentConsentVersion: CURRENT_CONSENT_VERSION,
  });
});

// ── POST /circle/pause-all ────────────────────────────────────────────────────

router.post("/circle/pause-all", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data, error } = await sc
    .from("circle_visibility_settings")
    .upsert(
      { user_id: user.id, is_paused: true, updated_at: new Date().toISOString() },
      { onConflict: "user_id" },
    )
    .select("global_enabled, visibility_mode, trip_sharing_default, event_sharing_default, is_paused, paused_until, consent_version, consented_at, updated_at")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }

  // Owner decision A: every context's retained estimate for this member.
  revokeAllCirclePresence(user.id);

  void writeAuditEvent(sc, { actorUserId: user.id, eventType: "presence_paused", metadata: { scope: "pause_all" } });

  // Notify members of all active contexts that this user paused Circle (fire-and-forget).
  void (async () => {
    try {
      const [tripMemberRes, eventRsvpRes, eventAttendeeRes, actorName] = await Promise.all([
        sc.from("trip_members").select("trip_id, permissions").eq("user_id", user.id).eq("status", "accepted").neq("role", "invited"),
        sc.from("event_rsvps").select("event_id").eq("user_id", user.id).eq("status", "going"),
        sc.from("event_attendees").select("event_id").eq("user_id", user.id),
        resolveActorName(sc, user.id),
      ]);
      const rsvpEids     = new Set(((eventRsvpRes.data     ?? []) as any[]).map((r) => r.event_id as string));
      const attendeeEids = new Set(((eventAttendeeRes.data  ?? []) as any[]).map((r) => r.event_id as string));
      const eligibleEids = [...rsvpEids].filter((eid) => attendeeEids.has(eid));
      const contexts: { context_type: ContextType; context_id: string }[] = [
        ...((tripMemberRes.data ?? []) as any[]).filter(isLiveSeat).map((r) => ({ context_type: "trip"  as ContextType, context_id: r.trip_id  as string })),
        ...eligibleEids.map((eid) => ({ context_type: "event" as ContextType, context_id: eid })),
      ];
      await Promise.all(
        contexts.map(async ({ context_type, context_id }) => {
          try {
            const [memberIds, contextTitle] = await Promise.all([
              getAcceptedMemberIds(sc, context_type, context_id),
              resolveContextTitle(sc, context_type, context_id),
            ]);
            const recipients = memberIds.filter((m) => m !== user.id);
            await sendCircleNotifications(sc, recipients, "circle.sharing_paused", {
              actor: actorName, contextTitle, contextType: context_type, contextId: context_id,
            }, user.id);
          } catch (err) { logCircleFanoutFailure(req, err, "per-context circle fan-out"); }
        }),
      );
    } catch (err) { logCircleFanoutFailure(req, err, "circle fan-out"); }
  })();

  res.status(200).json({
    globalEnabled:       (data as any)?.global_enabled         ?? false,
    visibilityMode:      (data as any)?.visibility_mode        ?? "status_only",
    tripSharingDefault:  (data as any)?.trip_sharing_default   ?? "status_only",
    eventSharingDefault: (data as any)?.event_sharing_default  ?? "status_only",
    isPaused:            (data as any)?.is_paused              ?? true,
    pausedUntil:         (data as any)?.paused_until           ?? null,
    consentVersion:      (data as any)?.consent_version        ?? null,
    consentedAt:         (data as any)?.consented_at           ?? null,
    updatedAt:           (data as any)?.updated_at             ?? null,
    currentConsentVersion: CURRENT_CONSENT_VERSION,
  });
});

// ── GET /circle/contexts/:type/:id/settings ───────────────────────────────────

router.get("/circle/contexts/:type/:id/settings", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;

  const { data } = await sc
    .from("circle_context_settings")
    .select("enabled, visibility_mode_override, paused, paused_until, updated_at")
    .eq("user_id", user.id)
    .eq("context_type", type)
    .eq("context_id", id)
    .maybeSingle();

  res.status(200).json({
    enabled:                 (data as any)?.enabled                   ?? true,
    visibilityModeOverride:  (data as any)?.visibility_mode_override  ?? null,
    paused:                  (data as any)?.paused                    ?? false,
    pausedUntil:             (data as any)?.paused_until              ?? null,
    updatedAt:               (data as any)?.updated_at                ?? null,
  });
});

// ── PATCH /circle/contexts/:type/:id/settings ─────────────────────────────────

// Include precise_live so the schema accepts it and we can return 403 (not 400)
const PatchContextSettingsSchema = z.object({
  enabled:               z.boolean().optional(),
  visibilityModeOverride: z.enum(["status_only", "approximate_area", "venue_checkin", "precise_live"]).nullable().optional(),
  pausedUntil:           z.string().nullable().optional(),
});

router.patch("/circle/contexts/:type/:id/settings", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;

  const parsed = PatchContextSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const member = await isAcceptedMember(sc, user.id, type as ContextType, id, "own");
  if (!member) { sendError(res, "forbidden", "Not a member of this context"); return; }

  const payload: Record<string, unknown> = {
    user_id:      user.id,
    context_type: type,
    context_id:   id,
    updated_at:   new Date().toISOString(),
  };
  if (parsed.data.enabled !== undefined) payload["enabled"] = parsed.data.enabled;
  if (parsed.data.visibilityModeOverride !== undefined) {
    if (parsed.data.visibilityModeOverride === "precise_live") {
      res.status(403).json({ error: "not_supported", message: "Precise live mode is not available in V1." });
      return;
    }
    payload["visibility_mode_override"] = parsed.data.visibilityModeOverride;
  }
  if (parsed.data.pausedUntil !== undefined) payload["paused_until"] = parsed.data.pausedUntil;

  const { data, error } = await sc
    .from("circle_context_settings")
    .upsert(payload, { onConflict: "user_id,context_type,context_id" })
    .select("enabled, visibility_mode_override, paused, paused_until, updated_at")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }

  res.status(200).json({
    enabled:                (data as any)?.enabled                   ?? true,
    visibilityModeOverride: (data as any)?.visibility_mode_override  ?? null,
    paused:                 (data as any)?.paused                    ?? false,
    pausedUntil:            (data as any)?.paused_until              ?? null,
    updatedAt:              (data as any)?.updated_at                ?? null,
  });
});

// ── GET /circle/contexts/:type/:id/members ────────────────────────────────────

router.get("/circle/contexts/:type/:id/members", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Rate limit: prevent member-graph scraping (60 req/min per user)
  const rl = checkRateLimit("circle_members", user.id, CIRCLE_MEMBERS_RL_LIMIT, CIRCLE_MEMBERS_RL_WIN_MS);
  if (!rl.allowed) {
    res.setHeader("Retry-After", String(Math.ceil(rl.retryAfterMs / 1000)));
    sendError(res, "rate_limited", "Too many requests. Please slow down.");
    return;
  }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;
  if (!await requireFeatureEnabled(res, sc)) return;

  const viewerIsMember = await isAcceptedMember(sc, user.id, type as ContextType, id);
  if (!viewerIsMember) { sendError(res, "forbidden", "Not a member of this context"); return; }

  const memberIds = await getAcceptedMemberIds(sc, type as ContextType, id);

  if (memberIds.length === 0) {
    res.status(200).json({ members: [] });
    return;
  }

  // Load profiles
  const { data: profileRows } = await sc
    .from("profiles")
    .select("id, handle, display_name, name, avatar_url")
    .in("id", memberIds);

  const profileMap = new Map<string, any>();
  for (const p of (profileRows ?? []) as any[]) {
    profileMap.set(p.id as string, p);
  }

  // Universal display-name rule: only subjects who opted in expose their real name.
  const allowedNames = await nameVisibilitySet(sc, memberIds);

  const limitParam  = Math.min(Math.max(Number((req.query as any).limit  ?? 50), 1), 200);
  const offsetParam = Math.max(Number((req.query as any).offset ?? 0), 0);

  // Run access guard for all members in one batched pass (self excluded by the batch gate)
  const results: any[] = [];
  const guardResults = await canViewCirclePresenceBatch(
    sc,
    user.id,
    memberIds.filter((mid) => mid !== user.id),
    type as ContextType,
    id,
  );
  for (const [targetId, guardResult] of guardResults) {
    if (!guardResult.allowed) continue;

    // Defensive: precise_live is not supported in V1 — skip this member
    // rather than exposing an unsupported mode.
    if (guardResult.visibilityMode === "precise_live") continue;

    const prof = profileMap.get(targetId);
    const nameAllowed = targetId === user.id || allowedNames.has(targetId);
    const snippet: CircleProfileSnippet = {
      userId:      targetId,
      avatarUrl:   (prof?.avatar_url as string | null)                                    ?? null,
      displayName: nameAllowed
        ? ((prof?.display_name as string | null) ?? (prof?.name as string | null) ?? "")
        : "",
      username:    (prof?.handle as string | null)                                         ?? "",
    };

    results.push(
      shapePresence(
        snippet,
        guardResult.presenceRow ?? null,
        guardResult.visibilityMode ?? "status_only",
        guardResult.isStale ?? false,
        { type, id },
      ),
    );
  }

  // Sort deterministically (displayName asc) then apply offset/limit
  results.sort((a, b) =>
    (a.displayName as string).localeCompare(b.displayName as string),
  );
  const totalCount  = results.length;
  const pageResults = results.slice(offsetParam, offsetParam + limitParam);

  res.status(200).json({
    members:    pageResults,
    totalCount,
    limit:      limitParam,
    offset:     offsetParam,
    hasMore:    offsetParam + limitParam < totalCount,
  });
});

// ── GET /circle/contexts/:type/:id/is-member ──────────────────────────────────
// Lightweight membership check — returns { isMember: boolean } without exposing
// member lists or presence data.  Safe to call from any authenticated user.

router.get("/circle/contexts/:type/:id/is-member", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;

  const isMember = await isAcceptedMember(sc, user.id, type as ContextType, id);
  res.status(200).json({ isMember });
});

// ── GET /circle/contexts/:type/:id/who-can-see-me ─────────────────────────────

router.get("/circle/contexts/:type/:id/who-can-see-me", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;
  if (!await requireFeatureEnabled(res, sc)) return;

  const viewerIsMember = await isAcceptedMember(sc, user.id, type as ContextType, id);
  if (!viewerIsMember) { sendError(res, "forbidden", "Not a member of this context"); return; }

  const memberIds = await getAcceptedMemberIds(sc, type as ContextType, id);
  const others = memberIds.filter((m) => m !== user.id);

  // Check which of the other members (as viewers) can see user.id (as target)
  // — batched inverse-shape gate, identical privacy semantics.
  const gateResults = await canBeSeenByViewersBatch(sc, user.id, others, type as ContextType, id);
  const canSeeMeIds = others.filter((otherId) => gateResults.get(otherId)?.allowed === true);

  // Load profiles for canSeeMeIds
  const { data: profileRows } = canSeeMeIds.length > 0
    ? await sc.from("profiles").select("id, handle, display_name, name, avatar_url").in("id", canSeeMeIds)
    : { data: [] };

  const allowedNames = await nameVisibilitySet(sc, canSeeMeIds);

  const members = ((profileRows ?? []) as any[]).map((p) => ({
    userId:      p.id as string,
    username:    (p.handle as string | null) ?? "",
    displayName: (p.id as string) === user.id || allowedNames.has(p.id as string)
      ? ((p.display_name as string | null) ?? (p.name as string | null) ?? "")
      : "",
    avatarUrl:   (p.avatar_url as string | null) ?? null,
  }));

  res.status(200).json({ members });
});

// ── GET /circle/contexts/:type/:id/my-presence ────────────────────────────────
// Returns the viewer's own presence row, shaped the same way as member rows.
// Self is excluded from the /members list, so callers use this endpoint to
// render the pinned viewer row at the top of the Circle screen.

router.get("/circle/contexts/:type/:id/my-presence", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;
  if (!await requireFeatureEnabled(res, sc)) return;

  const viewerIsMember = await isAcceptedMember(sc, user.id, type as ContextType, id, "own");
  if (!viewerIsMember) { sendError(res, "forbidden", "Not a member of this context"); return; }

  // Fetch viewer's own profile
  const { data: profData } = await sc
    .from("profiles")
    .select("id, handle, display_name, name, avatar_url")
    .eq("id", user.id)
    .maybeSingle();

  const prof = profData as any;
  const snippet: CircleProfileSnippet = {
    userId:      user.id,
    avatarUrl:   (prof?.avatar_url as string | null) ?? null,
    displayName: (prof?.display_name as string | null) ?? (prof?.name as string | null) ?? "",
    username:    (prof?.handle as string | null) ?? "",
  };

  // Fetch viewer's own presence row from this context.
  // NOTE: circle_presence (migration 0117) has no visibility_mode column —
  // do not select it or Supabase will return a query error.
  // The viewer always sees their own row at "status_only" equivalent (full status,
  // no foreign-visibility filtering needed for the self-view).
  const { data: presenceData, error: presenceError } = await sc
    .from("circle_presence")
    .select("id, status, status_label, approximate_label, venue_label, checked_in, last_seen_at, updated_at, is_stale, expires_at")
    .eq("user_id", user.id)
    .eq("context_type", type)
    .eq("context_id", id)
    .maybeSingle();

  if (presenceError) {
    req.log.error({ presenceError }, "my-presence query failed");
    sendError(res, "db_error", presenceError.message);
    return;
  }

  const presence = presenceData as any;
  const isExpired = presence && circlePresenceExpired(presence);
  const effectivePresence = !presence || isExpired ? null : withoutEndedPlace(presence);
  const isStale = Boolean(effectivePresence?.is_stale);

  // Viewer always sees their own row without foreign-visibility filtering.
  // circle_presence has no visibility_mode column (migration 0117), so this is
  // "status_only": the status and its own words, never the venue or the area.
  const visibilityMode = "status_only";

  const shaped = shapePresence(snippet, effectivePresence, visibilityMode, isStale, { type, id });
  // Override: viewer always has full access to their own row
  shaped.canMessage = false;
  shaped.canViewProfile = true; if (effectivePresence?.status) { shaped.status = effectivePresence.status as string; shaped.statusLabel = effectivePresence.status_label ?? null; } // their own call for help too, which others never read

  res.status(200).json(shaped);
});

// ── POST /circle/contexts/:type/:id/presence ──────────────────────────────────

const PostPresenceSchema = z.object({
  status:           z.enum(["active", "arrived", "with_group", "leaving", "safe"]).optional(),
  statusLabel:      z.string().max(100).nullable().optional(),
  approximateLabel: z.string().max(200).nullable().optional(),
  venueLabel:       z.string().max(200).nullable().optional(),
  visibilityMode:   z.enum(["status_only", "approximate_area", "venue_checkin"]).optional(),
});

router.post("/circle/contexts/:type/:id/presence", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Rate limit: throttle presence update spam (30 updates per 5 minutes per user)
  const rl = checkRateLimit("circle_presence", user.id, CIRCLE_PRESENCE_RL_LIMIT, CIRCLE_PRESENCE_RL_WIN_MS);
  if (!rl.allowed) {
    res.setHeader("Retry-After", String(Math.ceil(rl.retryAfterMs / 1000)));
    sendError(res, "rate_limited", "Presence updates are too frequent. Please try again shortly.");
    return;
  }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;
  if (!await requireFeatureEnabled(res, sc)) return;

  if ((req.body as any).visibilityMode === "precise_live") {
    res.status(403).json({ error: "not_supported", message: "Precise live mode is not available in V1." });
    return;
  }

  const parsed = PostPresenceSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const memberOk = await isAcceptedMember(sc, user.id, type as ContextType, id);
  if (!memberOk) { sendError(res, "forbidden", "Not a member of this context"); return; }

  const ends = await presenceEnd(sc, type as ContextType, id);
  if (!ends.expires_at) { sendError(res, "db_error", "Could not check the end of this context"); return; }
  if (ends.undated && parsed.data.status === undefined) {
    sendError(res, "invalid_payload", "Choose a status to share for the next 24 hours");
    return;
  }
  const upsertPayload: Record<string, unknown> = {
    user_id:      user.id,
    context_type: type,
    context_id:   id,
    // Renewing a status never republishes a previous location by omission.
    ...(ends.undated ? { status_label: null, approximate_label: null, venue_label: null, checked_in: false } : {}),
    expires_at:   ends.expires_at,
    last_seen_at: new Date().toISOString(),
    updated_at:   new Date().toISOString(),
    is_stale:     false,
  };
  if (parsed.data.status !== undefined)           upsertPayload["status"]            = parsed.data.status;
  if (parsed.data.statusLabel !== undefined)      upsertPayload["status_label"]      = parsed.data.statusLabel;
  if (parsed.data.approximateLabel !== undefined) upsertPayload["approximate_label"] = parsed.data.approximateLabel;
  if (parsed.data.venueLabel !== undefined)       upsertPayload["venue_label"]       = parsed.data.venueLabel;

  const { data, error } = await sc
    .from("circle_presence")
    .upsert(upsertPayload, { onConflict: "user_id,context_type,context_id" })
    .select("id, status, status_label, last_seen_at, expires_at, updated_at")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }

  // Fire circle.context_active when this is the first active sharer in the context (fire-and-forget).
  // Only fires when status transitions to active; skips if others are already sharing.
  const requestedStatus = parsed.data.status ?? "active";
  if (requestedStatus === "active") {
    void (async () => {
      try {
        const [memberIds, actorName, contextTitle, otherActiveRes] = await Promise.all([
          getAcceptedMemberIds(sc, type as ContextType, id),
          resolveActorName(sc, user.id),
          resolveContextTitle(sc, type as ContextType, id),
          sc.from("circle_presence")
            .select("user_id, expires_at, last_seen_at, updated_at")
            .eq("context_type", type)
            .eq("context_id", id)
            .eq("status", "active")
            .neq("user_id", user.id),
        ]);
        const otherActive = ((otherActiveRes.data ?? []) as any[]).filter(row => !circlePresenceExpired(row));
        if (otherActive.length === 0) {
          // Caller is the first one sharing — notify all other members.
          const recipients = memberIds.filter((m) => m !== user.id);
          await sendCircleNotifications(sc, recipients, "circle.context_active", {
            actor: actorName, contextTitle, contextType: type, contextId: id,
          }, user.id);
        }
      } catch (err) { logCircleFanoutFailure(req, err, "circle fan-out"); }
    })();
  }

  res.status(200).json({
    id:           (data as any)?.id          ?? null,
    status:       (data as any)?.status      ?? "active",
    statusLabel:  (data as any)?.status_label ?? null,
    lastSeenAt:   (data as any)?.last_seen_at ?? null,
    expiresAt:    (data as any)?.expires_at   ?? null,
    updatedAt:    (data as any)?.updated_at   ?? null,
  });
});

// ── POST /circle/contexts/:type/:id/check-in ──────────────────────────────────

const PostCheckinSchema = z.object({
  checkinType:      z.enum(["arrived", "with_group", "leaving", "safe"]),
  note:             z.string().max(300).nullable().optional(),
  venueLabel:       z.string().max(200).nullable().optional(),
  approximateLabel: z.string().max(200).nullable().optional(),
});

router.post("/circle/contexts/:type/:id/check-in", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;
  if (!await requireFeatureEnabled(res, sc)) return;

  const parsed = PostCheckinSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const memberOk = await isAcceptedMember(sc, user.id, type as ContextType, id);
  if (!memberOk) { sendError(res, "forbidden", "Not a member of this context"); return; }

  const checkinPayload = {
    user_id:          user.id,
    context_type:     type,
    context_id:       id,
    checkin_type:     parsed.data.checkinType,
    note:             parsed.data.note             ?? null,
    venue_label:      parsed.data.venueLabel        ?? null,
    approximate_label: parsed.data.approximateLabel ?? null,
  };

  // ── THE SECOND WRITE WAS DESTRUCTURED AWAY ────────────────────────────────
  // This was `const [checkinResult] = await Promise.all([...])`: the presence
  // upsert's result was dropped on the floor by the array pattern, so its
  // `.error` could not be observed even in principle. supabase-js resolves a
  // failed write as `{ error }`, so a `circle_presence` upsert that never landed
  // produced a 201 that named a check-in id.
  //
  // circle_presence is the row the CIRCLE reads (lib/circleAccessGuard.ts step 8,
  // GET .../my-presence, the compass-suggestions "circle_active" card). The
  // check-in log is the private audit trail; the presence row is the part other
  // people see. So a silent failure here means the member's circle keeps seeing
  // the PREVIOUS venue_label and approximate_label -- a stale location, presented
  // as current, for someone who believes they have just told everyone where they
  // moved to. Nothing about that is a safe degradation.
  //
  // Direction: NOT fatal. The check-in row is written and is the durable record,
  // and refusing after it has committed would invite a duplicate on retry. The
  // failure is stated instead -- ERROR log plus `presenceUpdated` in the body,
  // the same shape routes/blocks.ts uses for its `cleanup` residue.
  const ends = await presenceEnd(sc, type as ContextType, id);
  if (!ends.expires_at) { sendError(res, "db_error", "Could not check the end of this context"); return; }
  const presence: Record<string, unknown> = {
    user_id:          user.id,
    context_type:     type,
    context_id:       id,
    status:           parsed.data.checkinType,
    status_label:     null,
    expires_at:       ends.expires_at,
    venue_label:      parsed.data.venueLabel        ?? null,
    approximate_label: parsed.data.approximateLabel ?? null,
    checked_in:       true,
    last_seen_at:     new Date().toISOString(),
    updated_at:       new Date().toISOString(),
    is_stale:         false,
  };
  const [checkinResult, presenceResult] = await Promise.all([
    sc.from("circle_checkins").insert(checkinPayload).select("id, checkin_type, created_at").maybeSingle(),
    // Update presence snapshot
    sc.from("circle_presence").upsert(presence, { onConflict: "user_id,context_type,context_id" }),
  ]);

  if (checkinResult.error) { sendError(res, "db_error", checkinResult.error.message); return; }

  const presenceErr = (presenceResult as any)?.error ?? null;
  if (presenceErr) {
    req.log?.error?.(
      { err: presenceErr, userId: user.id, contextType: type, contextId: id },
      "circle check-in recorded, but the circle_presence snapshot was NOT updated — " +
        "the member's circle is still being shown their previous status/venue",
    );
  }

  void writeAuditEvent(sc, {
    actorUserId:  user.id,
    contextType:  type,
    contextId:    id,
    eventType:    "checkin_created",
    metadata:     { checkinType: parsed.data.checkinType },
  });

  // Fire notifications + Telegraph card (all fire-and-forget, never block the 201 response).
  void (async () => {
    try {
      const [memberIds, actorName, contextTitle] = await Promise.all([
        getAcceptedMemberIds(sc, type as ContextType, id),
        resolveActorName(sc, user.id),
        resolveContextTitle(sc, type as ContextType, id),
      ]);
      const recipients = memberIds.filter((m) => m !== user.id);
      // Notifications: status label is user-supplied — safe to include. Venue is not.
      await sendCircleNotifications(sc, recipients, "circle.checkin", {
        actor:        actorName,
        statusLabel:  parsed.data.checkinType,  // e.g. "arrived", "with_group"
        contextTitle,
        contextType:  type,
        contextId:    id,
      }, user.id);
      // Telegraph status card: preserve checkinType subtype for distinct card variants
      // (e.g. "arrived" vs "with_group") — body still contains only { subtype } for privacy.
      void postCircleStatusCard(sc, type as ContextType, id, user.id, parsed.data.checkinType);
    } catch (err) { logCircleFanoutFailure(req, err, "circle fan-out"); }
  })();

  res.status(201).json({
    id:          (checkinResult.data as any)?.id           ?? null,
    checkinType: (checkinResult.data as any)?.checkin_type ?? null,
    createdAt:   (checkinResult.data as any)?.created_at   ?? null,
    presenceUpdated: !presenceErr && !isOver(ends), // after the trip or event nobody sees it
  });
});

// ── POST /circle/contexts/:type/:id/pause ─────────────────────────────────────

router.post("/circle/contexts/:type/:id/pause", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;

  const pauseUntil = (req.body as any)?.pauseUntil ?? null;

  const { error } = await sc
    .from("circle_context_settings")
    .upsert(
      {
        user_id:      user.id,
        context_type: type,
        context_id:   id,
        paused:       true,
        paused_until: pauseUntil,
        updated_at:   new Date().toISOString(),
      },
      { onConflict: "user_id,context_type,context_id" },
    );

  if (error) { sendError(res, "db_error", error.message); return; }

  // Owner decision A: the fusion store's retained estimate for this member in
  // this context goes with the pause, not with its TTL.
  revokeCirclePresence(user.id, type, id);

  void writeAuditEvent(sc, {
    actorUserId: user.id,
    contextType: type,
    contextId:   id,
    eventType:   "presence_paused",
    metadata:    { pauseUntil },
  });

  res.status(200).json({ paused: true, pausedUntil: pauseUntil });
});

// ── POST /circle/contexts/:type/:id/resume ────────────────────────────────────

router.post("/circle/contexts/:type/:id/resume", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;

  const { error } = await sc
    .from("circle_context_settings")
    .upsert(
      {
        user_id:      user.id,
        context_type: type,
        context_id:   id,
        paused:       false,
        paused_until: null,
        updated_at:   new Date().toISOString(),
      },
      { onConflict: "user_id,context_type,context_id" },
    );

  if (error) { sendError(res, "db_error", error.message); return; }

  void writeAuditEvent(sc, {
    actorUserId: user.id,
    contextType: type,
    contextId:   id,
    eventType:   "presence_resumed",
  });

  res.status(200).json({ paused: false });
});

// ── GET /circle/contexts/:type/:id/meeting-point ──────────────────────────────

router.get("/circle/contexts/:type/:id/meeting-point", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;

  const memberOk = await isAcceptedMember(sc, user.id, type as ContextType, id);
  if (!memberOk) { sendError(res, "forbidden", "Not a member of this context"); return; }

  const { data, error } = await sc
    .from("circle_meeting_points")
    .select("id, venue_label, approximate_label, description, created_at, updated_at")
    .eq("context_type", type)
    .eq("context_id", id)
    .eq("is_active", true)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle(); if (error) { sendError(res, "db_error", error.message); return; } // not read is not "there is none"

  if (!data) {
    res.status(200).json({ meetingPoint: null });
    return;
  }

  const row = data as any;
  res.status(200).json({
    meetingPoint: {
      id:               row.id,
      venueLabel:       row.venue_label       ?? null,
      approximateLabel: row.approximate_label ?? null,
      description:      row.description       ?? null,
      // V1: public_lat / public_lng columns not yet in schema — always null.
      // V2 will expose these once the DB migration adds them.
      lat:              (row.public_lat  as number | null) ?? null,
      lng:              (row.public_lng  as number | null) ?? null,
      createdAt:        row.created_at,
      updatedAt:        row.updated_at,
    },
  });
});

// ── POST /circle/contexts/:type/:id/meeting-point (host only) ─────────────────

const MeetingPointSchema = z.object({
  venueLabel:       z.string().max(200).nullable().optional(),
  approximateLabel: z.string().max(200).nullable().optional(),
  description:      z.string().max(500).nullable().optional(),
});

router.post("/circle/contexts/:type/:id/meeting-point", async (req, res) => {
  const askedAt = new Date().toISOString(); const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;

  const hostOk = await isContextHost(sc, user.id, type as ContextType, id);
  if (!hostOk) { sendError(res, "forbidden", "Only the host can set meeting points"); return; } if (type === "trip" && await refuseRetainedTripWrite(res, sc, id, user.id)) return; // owning the trip is not enough with only its record; taking the point away stays possible

  const parsed = MeetingPointSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  // The one that was there goes and the new one comes in one step; of two at once, the one that was asked last stands.
  const { outcome, point: data, error } = await decideMeetingPoint(sc, "set", type, id, user.id, askedAt, {
    venue_label: parsed.data.venueLabel ?? null, approximate_label: parsed.data.approximateLabel ?? null, description: parsed.data.description ?? null });
  if (error) { sendError(res, "db_error", error.message); return; }
  if (outcome === "overtaken") { sendError(res, "conflict", MEETING_POINT_CHANGED); return; }

  // The same point again (a second tap, or a lost reply) is there already, and nobody hears of it twice.
  const news = outcome !== "same";
  if (news) void writeAuditEvent(sc, {
    actorUserId: user.id,
    contextType: type,
    contextId:   id,
    eventType:   "host_changed_meeting_point",
  });

  // Notifications + Telegraph card (fire-and-forget)
  if (news) void (async () => {
    try {
      const [memberIds, actorName, contextTitle] = await Promise.all([
        getAcceptedMemberIds(sc, type as ContextType, id),
        resolveActorName(sc, user.id, "The host"),
        resolveContextTitle(sc, type as ContextType, id),
      ]);
      const recipients = memberIds.filter((m) => m !== user.id);
      // Privacy: no venue/location fields in notification params — status + deep-link only.
      await sendCircleNotifications(sc, recipients, "circle.meeting_point_updated", {
        actor: actorName, contextTitle, contextType: type, contextId: id,
      }, user.id);
      // Telegraph status card: only that there is a new meeting point, not where. Whoever may
      // know the place reads it at GET .../meeting-point; in the chat there may be people who
      // are not in this circle.
      //
      void postCircleStatusCard(sc, type as ContextType, id, user.id, "meeting_point");
    } catch (err) { logCircleFanoutFailure(req, err, "circle fan-out"); }
  })();

  const row = data as any;
  res.status(201).json({
    id:               row?.id,
    venueLabel:       row?.venue_label       ?? null,
    approximateLabel: row?.approximate_label ?? null,
    description:      row?.description       ?? null,
    // V1: coordinate columns not yet in schema — always null; V2 will populate.
    lat:              null,
    lng:              null,
    createdAt:        row?.created_at,
    updatedAt:        row?.updated_at,
  });
});

// ── PATCH /circle/contexts/:type/:id/meeting-point (host only) ────────────────

router.patch("/circle/contexts/:type/:id/meeting-point", async (req, res) => {
  const askedAt = new Date().toISOString(); const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;

  const hostOk = await isContextHost(sc, user.id, type as ContextType, id);
  if (!hostOk) { sendError(res, "forbidden", "Only the host can update meeting points"); return; } if (type === "trip" && await refuseRetainedTripWrite(res, sc, id, user.id)) return; // as for a new one

  const parsed = MeetingPointSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const fields: Record<string, string | null> = {};
  if (parsed.data.venueLabel !== undefined)       fields["venue_label"]       = parsed.data.venueLabel;
  if (parsed.data.approximateLabel !== undefined) fields["approximate_label"] = parsed.data.approximateLabel;
  if (parsed.data.description !== undefined)      fields["description"]       = parsed.data.description;

  const { outcome, point: data, error } = await decideMeetingPoint(sc, "change", type, id, user.id, askedAt, fields);
  if (error) { sendError(res, "db_error", error.message); return; }
  if (outcome === "overtaken") { sendError(res, "conflict", MEETING_POINT_CHANGED); return; }
  if (!data) { sendError(res, "not_found", "No active meeting point found"); return; } const news = outcome !== "same"; // as for a new one

  if (news) void writeAuditEvent(sc, {
    actorUserId: user.id,
    contextType: type,
    contextId:   id,
    eventType:   "host_changed_meeting_point",
  });

  // Notifications + Telegraph card (fire-and-forget) — same pattern as POST /meeting-point
  if (news) void (async () => {
    try {
      const [memberIds, actorName, contextTitle] = await Promise.all([
        getAcceptedMemberIds(sc, type as ContextType, id),
        resolveActorName(sc, user.id, "The host"),
        resolveContextTitle(sc, type as ContextType, id),
      ]);
      const recipients = memberIds.filter((m) => m !== user.id);
      // Privacy: no venue/location fields in notification params — status + deep-link only.
      await sendCircleNotifications(sc, recipients, "circle.meeting_point_updated", {
        actor: actorName, contextTitle, contextType: type, contextId: id,
      }, user.id);
      // The card says that the meeting point changed, not where it is (as after POST): whoever
      // may know the place reads it at GET .../meeting-point.
      //
      void postCircleStatusCard(sc, type as ContextType, id, user.id, "meeting_point");
    } catch (err) { logCircleFanoutFailure(req, err, "circle fan-out"); }
  })();

  const row = data as any;
  res.status(200).json({
    id:               row?.id,
    venueLabel:       row?.venue_label       ?? null,
    approximateLabel: row?.approximate_label ?? null,
    description:      row?.description       ?? null,
    // V1: coordinate columns not yet in schema — always null; V2 will populate.
    lat:              null,
    lng:              null,
    createdAt:        row?.created_at ?? null,
    updatedAt:        row?.updated_at,
  });
});

// ── DELETE /circle/contexts/:type/:id/meeting-point (host only) ───────────────

router.delete("/circle/contexts/:type/:id/meeting-point", async (req, res) => {
  const askedAt = new Date().toISOString(); const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;

  const hostOk = await isContextHost(sc, user.id, type as ContextType, id);
  if (!hostOk) { sendError(res, "forbidden", "Only the host can remove meeting points"); return; }

  const { outcome, error: removeErr } = await decideMeetingPoint(sc, "remove", type, id, user.id, askedAt, {});
  if (removeErr) { sendError(res, "db_error", removeErr.message); return; }
  if (outcome === "overtaken") { sendError(res, "conflict", MEETING_POINT_CHANGED); return; }
  const news = outcome === "removed"; // there was none any more: the wanted state is there

  if (news) void writeAuditEvent(sc, {
    actorUserId: user.id,
    contextType: type,
    contextId:   id,
    eventType:   "host_changed_meeting_point",
    metadata:    { action: "removed" },
  });

  // Notify members that the meeting point was cleared (fire-and-forget)
  if (news) void (async () => {
    try {
      const [memberIds, actorName, contextTitle] = await Promise.all([
        getAcceptedMemberIds(sc, type as ContextType, id),
        resolveActorName(sc, user.id, "The host"),
        resolveContextTitle(sc, type as ContextType, id),
      ]);
      const recipients = memberIds.filter((m) => m !== user.id);
      // Privacy: no venue/location fields — status + deep-link only.
      await sendCircleNotifications(sc, recipients, "circle.meeting_point_updated", {
        actor: actorName, contextTitle, contextType: type, contextId: id,
      }, user.id);
    } catch (err) { logCircleFanoutFailure(req, err, "circle fan-out"); }
  })();

  res.status(200).json({ removed: true });
});

// ── POST /circle/contexts/:type/:id/need-help ─────────────────────────────────

router.post("/circle/contexts/:type/:id/need-help", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { type, id } = req.params;
  if (!validateContextType(res, type)) return;
  if (!validateContextId(res, id)) return;

  const memberOk = await isAcceptedMember(sc, user.id, type as ContextType, id, "own");
  if (!memberOk) { sendError(res, "forbidden", "Not a member of this context"); return; }

  // Rate limit: generous — prioritises genuine emergencies over spam prevention.
  // 20/min per user; admin-override is possible via env (CIRCLE_NEED_HELP_RL_LIMIT=0 disables).
  if (CIRCLE_NEED_HELP_RL_LIMIT > 0) {
    const needHelpRl = checkRateLimit("circle_need_help", user.id, CIRCLE_NEED_HELP_RL_LIMIT, CIRCLE_NEED_HELP_RL_WIN_MS);
    if (!needHelpRl.allowed) {
      res.setHeader("Retry-After", String(Math.ceil(needHelpRl.retryAfterMs / 1000)));
      sendError(res, "rate_limited", "Too many requests. Please slow down.");
      return;
    }
  }

  // Update presence with needs_help=true (upsert). It ends with the trip or event, and has no end when that is over already,
  // has no date or cannot be read: whoever asked for help keeps seeing that they did. last_seen_at stays that of the last share:
  // the place beside the call is counted from there. The call does not wait long for either step; when one fails, it goes without the place.
  const waits = needHelpDeadline(NEED_HELP_CONFIRM.waitMs);
  const [ends, endedPlaceGone] = await Promise.all([
    needHelpWithin(waits, presenceEnd(sc, type as ContextType, id)).catch((): PresenceEnd => ({})),
    needHelpWithin(waits, sc.from("circle_presence").update({ status_label: null, approximate_label: null, venue_label: null, checked_in: false })
      .eq("user_id", user.id).eq("context_type", type).eq("context_id", id).or(`status.eq.paused,${sharingIsOver(new Date(), "")}`)).then((r: any) => !r?.error, () => false), // whoever had paused was no longer sharing it
  ]); const endsWith = ends.expires_at && !isOver(ends) ? ends : null;
  const presence: Record<string, unknown> = {
    user_id:      user.id,
    context_type: type,
    context_id:   id,
    status:       "needs_help",
    needs_help:   true,
    expires_at:   endsWith && !endsWith.undated ? endsWith.expires_at : null,
    updated_at:   new Date().toISOString(),
    is_stale:     false,
    ...(endedPlaceGone && endsWith ? {} : { status_label: null, approximate_label: null, venue_label: null, checked_in: false }),
  };
  const { error: presenceErr } = await sc
    .from("circle_presence")
    .upsert(presence, { onConflict: "user_id,context_type,context_id" });
  if (presenceErr) { sendError(res, "db_error", presenceErr.message); return; }

  // Append check-in log (best-effort: presence is already updated — log only)
  const { error: checkinErr } = await sc.from("circle_checkins").insert({
    user_id:      user.id,
    context_type: type,
    context_id:   id,
    checkin_type: "needs_help",
    note:         (req.body as any)?.note ?? null,
  });
  if (checkinErr) console.warn("needs-help check-in insert failed (non-fatal):", errorText(checkinErr));

  // Audit event
  void writeAuditEvent(sc, {
    actorUserId: user.id,
    contextType: type,
    contextId:   id,
    eventType:   "needs_help_triggered",
  });

  // Alert the context host only (fire-and-forget).
  // Members other than the host are intentionally excluded — this is a
  // host-action alert, not a broadcast. Do NOT include GPS, needs_help bool,
  // or any emergency detail in notification params. Only the PUSH is detached: the host's notice is stored (three tries) before the response, which says so.
  let hostAlert: NeedHelpHostAlert = "nobody"; {
    try {
      const stepEnds = needHelpDeadline(NEED_HELP_CONFIRM.stepLimitMs); const [actorName, contextTitle] = await needHelpWithin(stepEnds, Promise.all([
        resolveActorName(sc, user.id),
        resolveContextTitle(sc, type as ContextType, id),
      ]));

      // Resolve the host for this context using canonical owner columns.
      // trips: owner_id  — events: host_id  (consistent with trips.ts / admin.ts)
      // AN UNREADABLE HOST IS NOT "THERE IS NO HOST". Both reads bound only
      // `data`, and supabase-js RESOLVES on a database error -- so a `trips` or
      // `events` blip produced `hostId = null`, the `if (hostId && ...)` below
      // skipped the alert entirely, and the bare `catch {}` this block used to
      // end with recorded nothing (it could not: nothing was thrown). The
      // emergency alert for a member who pressed "I need help" reached NOBODY,
      // and the only trace of it was a 200 saying "Your circle has been
      // notified".
      //
      // The presence row (needs_help = true) IS written and checked before the
      // response, but no other member ever reads the call there (statusForOthers):
      // the alert to the host is all there is. Its failure is now stated at ERROR,
      // which is what this file's own logCircleFanoutFailure exists for.
      let hostId: string | null = null;
      if (type === "trip") {
        const { data: trip, error: tripErr } = await needHelpWithin(stepEnds, sc
          .from("trips")
          .select("owner_id")
          .eq("id", id)
          .maybeSingle());
        if (tripErr) throw new Error(`need-help host lookup failed (trips): ${tripErr.message ?? tripErr.code ?? "unknown"}`);
        hostId = (trip as any)?.owner_id ?? null;
      } else {
        const { data: ev, error: evErr } = await needHelpWithin(stepEnds, sc
          .from("events")
          .select("host_id")
          .eq("id", id)
          .maybeSingle());
        if (evErr) throw new Error(`need-help host lookup failed (events): ${evErr.message ?? evErr.code ?? "unknown"}`);
        hostId = (ev as any)?.host_id ?? null;
      }

      // Only notify if there is a host and they are not the caller themselves.
      if (hostId && hostId !== user.id) {
        const push = (row: any) => void new NotifRouter(sc).route(row).catch((err: unknown) => req.log?.error?.({ err, contextType: type, contextId: id }, "need-help: routing the stored host notice failed"));
        await storeNeedHelpHostAlert(sc, hostId, { actor: actorName, contextTitle, contextType: type, contextId: id }, user.id, push, Math.min(NEED_HELP_CONFIRM.limitMs, needHelpLeft(stepEnds)));
        hostAlert = await needHelpWithin(stepEnds, needHelpReach(sc, hostId)).catch(() => "uncertain" as const); // the notice is stored; "stored" only when a push can reach the host at all
      } else if (!hostId) { hostAlert = "no_host";
        req.log?.warn?.(
          { contextType: type, contextId: id, userId: user.id },
          "need-help: no host on record for this context — no host alert was sent",
        );
      } else hostAlert = "self";
    } catch (err) { hostAlert = needHelpFailure(err);
      // Was a bare `catch {}` whose comment claimed the alert "must never
      // silently break the response". It did not break the response; it broke
      // silently. It now goes to the log here and to the honest message in the
      // response below, which is sent after this block.
      //
      // Logged at ERROR here rather than through logCircleFanoutFailure, which
      // logs at WARN. That level is right for the eleven other fan-outs in this
      // file (somebody paused sharing, somebody checked in); it is not right for
      // an emergency alert that reached nobody. The helper is left alone rather
      // than re-levelled, because raising it would re-level all eleven.
      req.log?.error?.(
        { err, contextType: type, contextId: id, userId: user.id },
        (err as { unconfirmed?: boolean } | null)?.unconfirmed ? NEED_HELP_UNCONFIRMED_LOG : (err as { stillTrying?: boolean } | null)?.stillTrying ? NEED_HELP_LIMIT_LOG : "need-help host alert FAILED — the emergency alert reached NOBODY, and the caller is told so",
      );
    }
  }

  // IMPORTANT: response MUST NOT expose needs_help bool, GPS, or emergency details.
  res.status(200).json({
    acknowledged: hostAlert === "stored", hostAlerted: hostAlert === "stored", reason: NEED_HELP_REASON[hostAlert],
    message: NEED_HELP_MESSAGE[hostAlert], // TM-create: the block above alerts the HOST only
  });
});

// ── GET /circle/compass-suggestions ──────────────────────────────────────────
//
// Returns Circle-state suggestion cards for the caller's active Circle contexts.
// Each card represents an actionable prompt the Compass feed can surface.
//
// Card types:
//   "circle_active"       — At least one other member is actively sharing in a
//                           context the caller is part of.  Shows activity count.
//   "turn_on_circle"      — Caller has an accepted Circle membership in a context
//                           but has not yet enabled sharing (no active presence row).
//   "set_meeting_point"   — Caller is the host of a context with no active meeting
//                           point set.  Prompts them to add one.
//
// Privacy rules:
//   - Never include GPS, needs_help, or member identities in cards.
//   - `activeCount` is a plain integer — no user IDs.
//   - Contexts where the caller doesn't have accepted membership are excluded.
//
// Response shape:
//   { cards: CompassCircleCard[] }
//
// Capped at 5 cards.  Rate-limited via the members limiter (same window).

router.get("/circle/compass-suggestions", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await requireFeatureEnabled(res, sc)) return;

  const rl = checkRateLimit("circle_members", user.id, CIRCLE_MEMBERS_RL_LIMIT, CIRCLE_MEMBERS_RL_WIN_MS);
  if (!rl.allowed) {
    res.setHeader("Retry-After", String(Math.ceil(rl.retryAfterMs / 1000)));
    sendError(res, "rate_limited", "Too many requests. Please slow down.");
    return;
  }

  // Step 1: discover caller's contexts using canonical membership tables.
  // circle_members has no migration — trip_members / event_rsvps + event_attendees are the source of truth.
  // Events require BOTH an accepted RSVP (going) AND an event_attendees row — same gate as isAcceptedMember.
  const [tripMemberRes, eventRsvpRes, eventAttendeeRes] = await Promise.all([
    sc.from("trip_members").select("trip_id, permissions").eq("user_id", user.id).eq("status", "accepted").neq("role", "invited").limit(20),
    sc.from("event_rsvps").select("event_id").eq("user_id", user.id).eq("status", "going").limit(20),
    sc.from("event_attendees").select("event_id").eq("user_id", user.id).limit(20),
  ]);
  // Intersect: only include events where the caller appears in both tables (canonical check).
  const rsvpEventIds   = new Set(((eventRsvpRes.data     ?? []) as any[]).map((r) => r.event_id as string));
  const attendeeEventIds = new Set(((eventAttendeeRes.data ?? []) as any[]).map((r) => r.event_id as string));
  const eligibleEventIds = [...rsvpEventIds].filter((id) => attendeeEventIds.has(id));

  const myContexts: { context_type: string; context_id: string }[] = [
    ...((tripMemberRes.data  ?? []) as any[]).filter(isLiveSeat).map((r) => ({ context_type: "trip",  context_id: r.trip_id  as string })),
    ...eligibleEventIds.map((eid) => ({ context_type: "event", context_id: eid })),
  ];

  if (myContexts.length === 0) {
    res.json({ cards: [] });
    return;
  }

  // Step 2: determine the caller's current sharing state and presence activity
  // per context — batch DB calls in parallel for all contexts.
  const cards: Array<{
    cardType:     "circle_active" | "turn_on_circle" | "set_meeting_point";
    contextType:  string;
    contextId:    string;
    contextTitle: string;
    metadata:     Record<string, unknown>;
  }> = [];

  await Promise.all(
    myContexts.map(async ({ context_type, context_id }) => {
      try {
        const ct = context_type as ContextType; if (!(await whoIsStillInCircle(sc, ct, context_id, [user.id])).has(user.id)) return; // no card, and no title, of what is closed to them

        // Parallel: context title + caller's own presence row + all member presence + meeting points (if host)
        const [contextTitle, callerPresenceRes, allPresenceRes, isHost] = await Promise.all([
          resolveContextTitle(sc, ct, context_id),

          // Caller's own active presence row
          sc.from("circle_presence")
            .select("status, is_stale, last_seen_at, updated_at, expires_at")
            .eq("user_id", user.id)
            .eq("context_type", ct)
            .eq("context_id", context_id)
            .maybeSingle(),

          // All non-stale active presence rows for this context (any member)
          sc.from("circle_presence")
            .select("user_id, status, is_stale, last_seen_at, updated_at, expires_at")
            .eq("context_type", ct)
            .eq("context_id", context_id)
            .eq("status", "active"),

          // Determine if caller is host (trip: owner_id, event: host_id)
          (async (): Promise<boolean> => {
            if (ct === "trip") {
              const { data } = await sc.from("trips").select("owner_id").eq("id", context_id).maybeSingle();
              return (data as any)?.owner_id === user.id;
            }
            const { data } = await sc.from("events").select("host_id").eq("id", context_id).maybeSingle();
            return (data as any)?.host_id === user.id;
          })(),
        ]);

        const callerPresence  = callerPresenceRes.data as any;
        const allActive       = ((allPresenceRes.data ?? []) as any[]).filter((r) => !r.is_stale && !circlePresenceExpired(r));
        const othersActive    = await whoIsSeenThere(sc, user.id, allActive.map((r) => r.user_id).filter((other) => other !== user.id), ct, context_id); // as in the list of who is there
        const callerIsSharing = callerPresence && callerPresence.status === "active" && !callerPresence.is_stale && !circlePresenceExpired(callerPresence);

        // Card: circle_active — caller is sharing and others are too.
        // Does NOT early-return — set_meeting_point can co-exist for the same context.
        if (callerIsSharing && othersActive.length > 0) {
          cards.push({
            cardType: "circle_active",
            contextType: context_type,
            contextId: context_id,
            contextTitle,
            metadata: { activeCount: othersActive.length },
          });
        }

        // Card: turn_on_circle — caller is a member but not actively sharing.
        // Mutually exclusive with circle_active and set_meeting_point.
        if (!callerIsSharing) {
          cards.push({
            cardType: "turn_on_circle",
            contextType: context_type,
            contextId: context_id,
            contextTitle,
            metadata: { othersActiveCount: othersActive.length },
          });
          return; // nothing else relevant for this context while caller isn't sharing
        }

        // Card: set_meeting_point — caller is the host, is sharing, and no active
        // meeting point is set yet.  Independent of circle_active — both can appear.
        if (isHost) {
          const { data: mpData } = await sc
            .from("circle_meeting_points")
            .select("id")
            .eq("context_type", ct)
            .eq("context_id", context_id)
            .eq("is_active", true)
            .maybeSingle();
          if (!mpData) {
            cards.push({
              cardType: "set_meeting_point",
              contextType: context_type,
              contextId: context_id,
              contextTitle,
              metadata: {},
            });
          }
        }
      } catch (err) { logCircleFanoutFailure(req, err, "per-context circle fan-out"); }
    }),
  );

  // Return at most 5 cards, prioritising circle_active > turn_on_circle > set_meeting_point.
  const ORDER: Record<string, number> = { circle_active: 0, turn_on_circle: 1, set_meeting_point: 2 };
  const place = (c: { contextType: string; contextId: string }) => myContexts.findIndex((m) => m.context_type === c.contextType && m.context_id === c.contextId); cards.sort((a, b) => (ORDER[a.cardType] ?? 9) - (ORDER[b.cardType] ?? 9) || place(a) - place(b)); // not by which read was answered first

  res.json({ cards: cards.slice(0, 3) });
});

// ── POST /circle/pause-on-session-end ─────────────────────────────────────────
//
// Called by the mobile app (AppState "background"/"inactive" transition) to
// gracefully pause the caller's Circle presence across ALL active contexts
// before the session ends.  This prevents stale "active" badges lingering
// after the user closes the app.
//
// - Pauses the caller's LIVE presence (status "active") in every context. A
//   check-in, or a call for help, is something they told their circle: it stays.
// - A pause that comes late leaves what was renewed since it was asked for.
// - Notifies other members of each affected context (fire-and-forget).
// - Does NOT delete presence.
//
// Idempotent: calling it while already paused is a no-op (returns 200).

router.post("/circle/pause-on-session-end", async (req, res) => {
  const askedAt = new Date().toISOString(); const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await requireFeatureEnabled(res, sc)) return;

  // One write decides, and what it changed is what is told: a row that a newer
  // check-in renewed is neither paused nor announced as paused. ("paused" is
  // admitted by circle_presence_status_check since migration 2298.)
  const { data: presenceRows, error: updateErr } = await sc
    .from("circle_presence")
    .update({ status: "paused", updated_at: new Date().toISOString() })
    .eq("user_id", user.id)
    .eq("status", "active")
    .lte("updated_at", askedAt)
    .select("context_type, context_id");

  if (updateErr) { sendError(res, "db_error", updateErr.message); return; }

  if (!presenceRows || presenceRows.length === 0) {
    // Already paused, checked in, or not sharing in any context — idempotent OK.
    res.status(200).json({ paused: 0 });
    return;
  }

  // Owner decision A: the store's copies go with the rows' status.
  for (const row of presenceRows as any[]) revokeCirclePresence(user.id, row.context_type, row.context_id);

  // Audit one entry per affected context (fire-and-forget).
  for (const row of presenceRows as any[]) {
    void writeAuditEvent(sc, {
      actorUserId: user.id,
      contextType: row.context_type,
      contextId:   row.context_id,
      eventType:   "presence_paused", metadata: { reason: "session_end" },
    });
  }

  // Notify members of each affected context (fire-and-forget — never block 200).
  void (async () => {
    try {
      const actorName = await resolveActorName(sc, user.id);

      await Promise.all(
        (presenceRows as any[]).map(async (row) => {
          try {
            const [memberIds, contextTitle] = await Promise.all([
              getAcceptedMemberIds(sc, row.context_type as ContextType, row.context_id),
              resolveContextTitle(sc, row.context_type as ContextType, row.context_id),
            ]);
            const recipients = memberIds.filter((m) => m !== user.id);
            await sendCircleNotifications(sc, recipients, "circle.sharing_paused", {
              actor: actorName, contextTitle,
              contextType: row.context_type, contextId: row.context_id,
            }, user.id);
          } catch (err) { logCircleFanoutFailure(req, err, "per-context circle fan-out"); }
        }),
      );
    } catch (err) { logCircleFanoutFailure(req, err, "circle fan-out"); }
  })();

  res.status(200).json({ paused: presenceRows.length });
});

// ── Admin: GET /admin/circle/reports ─────────────────────────────────────────

router.get("/admin/circle/reports", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const limit = Math.min(Number((req.query as any).limit ?? 50), 200);

  const { data, error } = await sc
    .from("circle_audit_events")
    .select("id, actor_user_id, target_user_id, context_type, context_id, event_type, metadata, created_at")
    .in("event_type", [
      "needs_help_triggered",
      "admin_disabled_context",
      "admin_kill_switch_toggled",
      "sharing_disabled",
    ])
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) { sendError(res, "db_error", error.message); return; }

  res.status(200).json({ reports: data ?? [] });
});

// ── Admin: POST /admin/circle/disable-context ─────────────────────────────────

router.post("/admin/circle/disable-context", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;

  const { contextType, contextId, reason } = req.body as {
    contextType?: string;
    contextId?: string;
    reason?: string;
  };

  if (!contextType || !VALID_CONTEXT_TYPES.has(contextType)) {
    sendError(res, "invalid_payload", "contextType must be 'trip' or 'event'");
    return;
  }
  if (!contextId || !UUID_RE.test(contextId)) {
    sendError(res, "invalid_payload", "contextId must be a valid UUID");
    return;
  }

  // Get all members and disable context settings for each
  const memberIds = await getAcceptedMemberIds(sc, contextType as ContextType, contextId);

  if (memberIds.length > 0) {
    const rows = memberIds.map((uid) => ({
      user_id:      uid,
      context_type: contextType,
      context_id:   contextId,
      enabled:      false,
      updated_at:   new Date().toISOString(),
    }));
    const { error: disableErr } = await sc
      .from("circle_context_settings")
      .upsert(rows, { onConflict: "user_id,context_type,context_id" });
    if (disableErr) { sendError(res, "db_error", disableErr.message); return; }
  }

  // Owner decision A: a disabled context's retained estimates go with it.
  revokeCircleContext(contextType, contextId);

  void writeAuditEvent(sc, {
    actorUserId:  adminUserId,
    contextType,
    contextId,
    eventType:    "admin_disabled_context",
    metadata:     { reason: reason ?? null, affectedUsers: memberIds.length },
  });

  res.status(200).json({ disabled: true, affectedUsers: memberIds.length });
});

// ── Admin: POST /admin/circle/kill-switch ────────────────────────────────────

router.post("/admin/circle/kill-switch", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;

  const { enabled } = req.body as { enabled?: boolean };
  if (typeof enabled !== "boolean") {
    sendError(res, "invalid_payload", "enabled must be a boolean");
    return;
  }

  // enabled=true means the kill switch is ACTIVE (feature is DISABLED for users)
  // tm-followups A4: through the audited toggle (migration 0119), the path
  // PATCH /admin/feature-flags/:flag uses, so every flip leaves a
  // feature_flag_audit_log row. 0108 seeds the flag row; it is not invented here.
  const { data: toggled, error } = await sc.rpc("toggle_feature_flag_with_audit", {
    p_flag:          "find_your_circle_disabled",
    p_new_enabled:   enabled,
    p_changed_by_id: adminUserId,
  }); invalidateFeatureFlagCache(); // whatever the outcome (an errored write may still have committed): lib/hotPathCache.ts
  if (error?.code === "42883") { req.log?.error?.({ pgCode: error.code }, "toggle_feature_flag_with_audit missing — apply migration 0119"); res.status(503).json({ error: "server_not_configured", message: "toggle_feature_flag_with_audit function is missing — apply migration 0119 to the database" }); return; }
  if (error && (error.code === "P0002" || error.message?.includes("Flag not found"))) { sendError(res, "not_found", "Flag 'find_your_circle_disabled' not found"); return; }
  if (error) { req.log?.error?.({ err: error }, "circle kill-switch toggle failed"); sendError(res, "db_error", error.message); return; }
  const toggledRow = Array.isArray(toggled) ? toggled[0] : toggled;
  if (!toggledRow) { sendError(res, "not_found", "Flag 'find_your_circle_disabled' not found"); return; }

  // Owner decision A: engaging the kill switch empties the store of every
  // circle estimate, so a fused read cannot outlive the feature by a TTL.
  if (enabled) revokeEveryCirclePresence();

  void writeAuditEvent(sc, {
    actorUserId: adminUserId,
    eventType:   "admin_kill_switch_toggled",
    metadata:    { killSwitchEnabled: enabled },
  });

  res.status(200).json({ killSwitchEnabled: enabled });
});

// ── POST /circle/internal/cleanup-presence (cron-safe, not user-facing) ──────

router.post("/circle/internal/cleanup-presence", async (req, res) => {
  const secret = process.env.INTERNAL_API_SECRET;
  const provided = req.headers["x-internal-secret"];
  // Constant-time compare — a plain !== leaks how many leading characters
  // matched through response timing, which is enough to recover
  // INTERNAL_API_SECRET byte by byte. See safeSecretEquals in lib/http.ts.
  if (!secret || !safeSecretEquals(provided, secret)) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const now = new Date();

  // 1. Mark stale: last_seen_at + stale_after_secs < now
  //    Supabase client can't do column arithmetic, so we fetch candidates first.
  const { data: staleRows } = await sc
    .from("circle_presence")
    .select("id, last_seen_at, stale_after_secs")
    .eq("is_stale", false);

  const staleIds = ((staleRows ?? []) as any[])
    .filter((r) => {
      const threshold = new Date(r.last_seen_at as string).getTime() + (r.stale_after_secs as number) * 1000;
      return threshold < now.getTime();
    })
    .map((r) => r.id as string);

  let markedStale = 0;
  if (staleIds.length > 0) {
    const { error: staleErr } = await sc.from("circle_presence").update({ is_stale: true }).in("id", staleIds);
    if (staleErr) { sendError(res, "db_error", staleErr.message); return; }
    markedStale = staleIds.length;
  }

  // 2. Delete what is over at the moment of the write: a new check-in can reuse the same row meanwhile. A row without an
  //    end is over a day after it was shared, and a call for help without an end is not (lib/circlePresenceExpiry.ts).
  const { data: expiredRows, error: expireDelErr } = await sc.from("circle_presence").delete()
    .or(sharingIsOver(now, "status.neq.needs_help,"))
    .select("user_id, context_type, context_id");
  if (expireDelErr) { sendError(res, "db_error", expireDelErr.message); return; }
  const deleted = expiredRows?.length ?? 0;
  for (const r of (expiredRows ?? []) as any[]) {
    revokeCirclePresence(String(r.user_id ?? ""), String(r.context_type ?? ""), String(r.context_id ?? ""));
  }

  // 3. Trip-ended expiry — trips ended more than 24h ago
  const tripCutoff = new Date(now.getTime() - TRIP_PRESENCE_TTL_HOURS * 3_600_000).toISOString();
  const { data: endedTrips } = await sc
    .from("trips")
    .select("id")
    .not("end_date", "is", null)
    .lte("end_date", tripCutoff.slice(0, 10)); // date comparison

  const endedTripIds = ((endedTrips ?? []) as any[]).map((t) => t.id as string);
  let tripDeleted = 0;
  if (endedTripIds.length > 0) {
    const { error: tripDelErr } = await sc
      .from("circle_presence")
      .delete()
      .eq("context_type", "trip")
      .in("context_id", endedTripIds);
    if (tripDelErr) { sendError(res, "db_error", tripDelErr.message); return; }
    tripDeleted = endedTripIds.length;
    for (const tid of endedTripIds) revokeCircleContext("trip", tid);
  }

  // 4. Event-ended expiry — events ended more than 2h ago
  const eventCutoff = new Date(now.getTime() - EVENT_PRESENCE_TTL_HOURS * 3_600_000).toISOString();
  const { data: endedEvents } = await sc
    .from("events")
    .select("id")
    .not("ends_at", "is", null)
    .lte("ends_at", eventCutoff);

  const endedEventIds = ((endedEvents ?? []) as any[]).map((e) => e.id as string);
  let eventDeleted = 0;
  if (endedEventIds.length > 0) {
    const { error: eventDelErr } = await sc
      .from("circle_presence")
      .delete()
      .eq("context_type", "event")
      .in("context_id", endedEventIds);
    if (eventDelErr) { sendError(res, "db_error", eventDelErr.message); return; }
    eventDeleted = endedEventIds.length;
    for (const eid of endedEventIds) revokeCircleContext("event", eid);
  }

  res.status(200).json({
    markedStale,
    deleted,
    tripContextsSwept:  endedTripIds.length,
    eventContextsSwept: endedEventIds.length,
    tripPresenceDeleted:  tripDeleted,
    eventPresenceDeleted: eventDeleted,
  });
});

export default router;

// lib/hotPathCache.ts: every flag write above ends this instance's remembered flag rows (other instances: within 15s). At the foot so no cited line moves.
import { invalidateFeatureFlagCache } from "../lib/hotPathCache.js";

/** What the asker is told when no host alert could be stored. Wording is provisional: the owner has not seen it. */
const NEED_HELP_NOBODY_ALERTED = "Your request for help is saved, but we could not alert your host. Please contact them directly.";
const NEED_HELP_STORE_TRIES = 3;
const NEED_HELP_STORE_WAIT_MS = 150;
/** The wait before the last read of a notice nobody could confirm, and the store step's time limit. Tests shorten them. */
export const NEED_HELP_CONFIRM = { waitMs: 1_000, limitMs: 5_000, /** The whole host step: lookups, store and the reach check. */ stepLimitMs: 8_000 };
const NEED_HELP_LIMIT_LOG = "need-help host alert was not confirmed within its time limit — the store step is still trying, and the caller is told the host was not alerted; the late result is logged when it arrives";
const NEED_HELP_UNCONFIRMED_LOG = "need-help host alert could not be confirmed — the host's notice may be stored without a push, and the caller is told the host was not alerted";
/** The longest the asker waits for the store step. A notice stored later is still pushed. */
export const NEED_HELP_STORE_LIMIT_MS = NEED_HELP_CONFIRM.limitMs;

/**
 * Stores the host's need-help notice and hands it to `onStored` (the push). Throws when it could
 * not be stored, or not within `limitMs`: sendCircleNotifications treats "no row" as nothing to
 * do, which for this alert lost it without a notice, a push, a retry or a log line. The asker is
 * stored as the actor, so a late push retry can see a block against them.
 *
 * Every try writes the SAME notice id. This event has no dedupe window, so a write that was
 * stored while its reply was lost would otherwise be stored again by the next try. After a try
 * with no usable answer the notice is read by that id, and a notice found there is the answer.
 * That holds for a "duplicate" answer too: it counts as stored only when the notice is there.
 * When a read-back failed and no try gave a row, the notice is read once more after a short
 * wait: found, it is pushed; still unreadable, the error says the store could not be confirmed
 * (`unconfirmed`), because the host may hold a notice that was never pushed.
 * The limit covers this store step only, not the host lookup before it. A store that finishes
 * after the limit still reaches `onStored`; the asker was told by then that the host could not
 * be alerted, which a second press repeats harmlessly.
 */
export async function storeNeedHelpHostAlert(
  sc: any, hostId: string, params: Record<string, string>, actorId: string,
  onStored: (row: NonNullable<Awaited<ReturnType<NotificationService["create"]>>>) => void, limitMs: number = NEED_HELP_CONFIRM.limitMs,
): Promise<void> {
  const svc = new NotificationService(sc);
  const noticeId = globalThis.crypto.randomUUID();
  const readBack = async (): Promise<NonNullable<Awaited<ReturnType<NotificationService["create"]>>> | null | "unreadable"> => {
    try {
      const { data, error } = await sc.from("notifications").select("*").eq("id", noticeId).maybeSingle();
      if (error) return "unreadable";
      return data && (data as any).id === noticeId && (data as any).user_id === hostId ? rowToDto(data) : null;
    } catch { return "unreadable"; }
  };
  const store = async (): Promise<void> => {
    let refusal = "unknown";
    let unreadable = false;
    for (let attempt = 1; attempt <= NEED_HELP_STORE_TRIES; attempt++) {
      try {
        const made = await svc.createDetailed({ userId: hostId, eventType: "circle.need_help_host_alert", params, actorId, idempotentId: noticeId, claimPush: true });
        if (made.row) return onStored(made.row);
        refusal = made.refusal;
      } catch (err) { refusal = err instanceof Error ? err.message : String(err); }
      const found = await readBack();
      if (found === "unreadable") unreadable = true;
      else if (found) return onStored(found);
      if (attempt < NEED_HELP_STORE_TRIES) await new Promise((resolve) => setTimeout(resolve, NEED_HELP_STORE_WAIT_MS * attempt));
    }
    if (unreadable) {
      await new Promise((resolve) => setTimeout(resolve, NEED_HELP_CONFIRM.waitMs));
      const found = await readBack();
      if (found === "unreadable") throw Object.assign(new Error(`need-help host notice could not be confirmed after ${NEED_HELP_STORE_TRIES} tries (${refusal}); it may be stored`), { unconfirmed: true });
      if (found) return onStored(found);
    }
    throw new Error(`need-help host notice could not be stored after ${NEED_HELP_STORE_TRIES} tries (${refusal})`);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stored = store().then(() => "stored" as const);
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), limitMs); });
  try {
    if (await Promise.race([stored, late]) === "stored") return;
  } finally { clearTimeout(timer); }
  // The store step goes on. Its result is logged when it arrives: the route has answered by then.
  stored.then(
    () => logger.warn({ hostId, noticeId, actorId }, "need-help host alert: the notice was stored after the time limit and handed to the push; the caller had been told the host was not alerted"),
    (err) => logger.error({ err, hostId, noticeId, actorId }, (err as { unconfirmed?: boolean } | null)?.unconfirmed ? NEED_HELP_UNCONFIRMED_LOG : "need-help host alert FAILED after its time limit — the emergency alert reached NOBODY"),
  );
  throw Object.assign(new Error(`need-help host notice was not stored within ${limitMs} ms`), { stillTrying: true });
}

/**
 * Owner decision K (2026-12-18): why a Need Help alert did not reach the host, for the app to
 * word. `null` when it was stored. The app shows "Try Again" for `not_sent` only: there a
 * second press can succeed. `delivery_uncertain` must never be worded as "not sent".
 */
type NeedHelpHostAlert = "stored" | "self" | "nobody" | "no_host" | "uncertain" | "unreachable";
export const NEED_HELP_REASON: Readonly<Record<NeedHelpHostAlert, string | null>> = {
  stored: null, self: "requester_is_host", no_host: "no_host", nobody: "not_sent", uncertain: "delivery_uncertain", unreachable: "host_unreachable",
};
function needHelpFailure(err: unknown): NeedHelpHostAlert {
  const e = err as { unconfirmed?: boolean; stillTrying?: boolean } | null;
  // Not confirmed, or still being stored when the time limit ran out: the host may hold the alert.
  return e?.unconfirmed || e?.stillTrying ? "uncertain" : "nobody";
}
/** One sentence per outcome, for a client that shows `message`. It never contradicts `reason`, and never says that the circle sees the call: only the host is told. */
const NEED_HELP_MESSAGE: Readonly<Record<NeedHelpHostAlert, string>> = {
  stored: "We're alerting your host. Only the host is notified, not the rest of your circle. Stay safe.",
  self: "You are the host here, so no host alert was sent. Open Safe Return or contact someone you trust directly.",
  no_host: "No host is linked here, so no host alert was sent. Open Safe Return or contact someone you trust directly.",
  nobody: NEED_HELP_NOBODY_ALERTED,
  uncertain: "Your request for help is saved, but we could not confirm whether your host was alerted. Please contact them directly.",
  unreachable: "Your request for help is saved, but your host can't receive alerts right now. Please contact them directly.",
};

type PresenceEnd = { expires_at?: string; undated?: boolean };
/** When a presence in this context stops being shown: a while after the trip or event, or a day from now when that has no end. Empty when it cannot be read: then nothing new is shared. */
async function presenceEnd(sc: any, type: ContextType, id: string): Promise<PresenceEnd> {
  const { data, error } = type === "trip" ? await sc.from("trips").select("end_date").eq("id", id).maybeSingle() : await sc.from("events").select("ends_at").eq("id", id).maybeSingle();
  if (error || !data) return {};
  const at = type === "trip" ? data.end_date && `${data.end_date}T23:59:59Z` : data.ends_at;
  if (at == null) return { expires_at: new Date(Date.now() + UNDATED_PRESENCE_MS).toISOString(), undated: true };
  const end = new Date(at);
  if (Number.isNaN(end.getTime())) return {};
  end.setUTCHours(end.getUTCHours() + (type === "trip" ? TRIP_PRESENCE_TTL_HOURS : EVENT_PRESENCE_TTL_HOURS));
  return { expires_at: end.toISOString() };
}

/** As a PostgREST filter: the rows whose end has passed, and those without an end that were shared a day ago or longer. */
const sharingIsOver = (now: Date, also: string): string =>
  `expires_at.lte.${now.toISOString()},and(expires_at.is.null,${also}last_seen_at.lte.${new Date(now.getTime() - UNDATED_PRESENCE_MS).toISOString()})`;

const isOver = (ends: PresenceEnd): boolean => !!ends.expires_at && Date.parse(ends.expires_at) <= Date.now();

const MEETING_POINT_CHANGED = "The meeting point was changed just now, so this was not saved. Take a look at it first.";
const MEETING_POINT_COLUMNS = "id, venue_label, approximate_label, description, created_at, updated_at";
type MeetingPointDecision = { outcome: "set" | "changed" | "same" | "removed" | "none" | "overtaken"; point?: any; error?: { message: string } };

/**
 * Sets, changes or removes the one meeting point of a context: circle_meeting_point_decide (4479). `same` when that very
 * point is there, `overtaken` when something that was asked later is stored already. Without the function the newest
 * active point counts and the others are taken away.
 */
async function decideMeetingPoint(sc: any, action: "set" | "change" | "remove", type: string, id: string, hostId: string, askedAt: string, fields: Record<string, string | null>): Promise<MeetingPointDecision> {
  const { data, error } = await sc.rpc("circle_meeting_point_decide", { p_action: action, p_context_type: type, p_context_id: id, p_host: hostId, p_asked: askedAt, p_fields: fields });
  if (!error) return data?.outcome ? data : { outcome: "none", error: { message: "circle_meeting_point_decide gave no answer" } };
  if (error.code !== "PGRST202" && error.code !== "42883") return { outcome: "none", error };

  const active = () => sc.from("circle_meeting_points").select(MEETING_POINT_COLUMNS).eq("context_type", type).eq("context_id", id).eq("is_active", true).order("created_at", { ascending: false }).order("id", { ascending: false });
  const takeAway = () => sc.from("circle_meeting_points").update({ is_active: false, updated_at: new Date().toISOString() }).eq("context_type", type).eq("context_id", id).eq("is_active", true);
  if (action === "remove") {
    const gone = await takeAway().select("id");
    return gone.error ? { outcome: "none", error: gone.error } : { outcome: Array.isArray(gone.data) && gone.data.length === 0 ? "none" : "removed" };
  }
  const says = (p: any) => Object.entries(fields).every(([name, value]) => (p[name] ?? null) === value);
  const before = await active();
  if (before.error) return { outcome: "none", error: before.error };
  const [newest, ...others] = (before.data ?? []) as any[];
  if (newest && others.length === 0 && says(newest)) return { outcome: "same", point: newest };
  if (action === "change") {
    if (!newest) return { outcome: "none" };
    const { data: point, error: notStored } = await sc.from("circle_meeting_points").update({ ...fields, updated_at: new Date().toISOString() }).eq("id", newest.id).eq("is_active", true).select(MEETING_POINT_COLUMNS).maybeSingle();
    if (notStored) return { outcome: "none", error: notStored };
    if (!point) return { outcome: "overtaken" };
    if (others.length > 0) await takeAway().neq("id", newest.id);
    return { outcome: "changed", point };
  }
  const { error: notTaken } = await takeAway();
  if (notTaken) return { outcome: "none", error: notTaken };
  const { data: point, error: notStored } = await sc.from("circle_meeting_points").insert({ context_type: type, context_id: id, host_user_id: hostId, ...fields, is_active: true }).select(MEETING_POINT_COLUMNS).maybeSingle();
  if (notStored) return { outcome: "none", error: notStored };
  // Another one may have been set meanwhile. The newest stays; when all say the same, the oldest, which is announced already.
  const after = await active();
  if (after.error || !Array.isArray(after.data) || after.data.length === 0) return { outcome: "set", point };
  const stays = after.data.every(says) ? after.data.at(-1) : after.data[0], go = after.data.filter((p: any) => p !== stays).map((p: any) => p.id);
  if (go.length > 0) await takeAway().in("id", go);
  return stays.id === point?.id ? { outcome: "set", point } : says(stays) ? { outcome: "same", point: stays } : { outcome: "overtaken" };
}

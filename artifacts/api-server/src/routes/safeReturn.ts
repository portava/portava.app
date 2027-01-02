/**
 * Safe Return routes
 *
 * All user-facing routes are gated by the 'safe_return_enabled' feature flag.
 * Live-share routes additionally require 'safe_return_live_share_enabled'.
 *
 * Endpoint set:
 *   GET  /api/me/safe-return/suggest/:planItemId
 *   POST /api/me/safe-return/sessions
 *   POST /api/me/safe-return/sessions/:id/start
 *   GET  /api/me/safe-return/sessions/active
 *   POST /api/me/safe-return/sessions/:id/extend
 *   POST /api/me/safe-return/sessions/:id/confirm
 *   POST /api/me/safe-return/sessions/:id/cancel
 *   POST /api/me/safe-return/sessions/:id/trigger-missed
 *   POST /api/me/safe-return/sessions/:id/live-share/start
 *   POST /api/me/safe-return/sessions/:id/live-share/stop
 *   GET  /api/safe-return/live-share/:shareId
 *   GET  /api/me/safe-return/history
 *   GET  /api/me/safe-return/trusted-contacts
 *
 * Privacy: exact coords never appear in API responses (enforced by toPublicSession).
 */
import { Router, type Response } from "express";
import { z } from "zod";
import { requireUser, sendError } from "../lib/http"; import { cautionZoneBox, cautionZoneCovers } from "../lib/cautionZones.js";
import { canManageSafety } from "../domain/trips/policies/tripPolicy.js";
import { tripOperationalProjectionsGate } from "../domain/trips/policies/tripOperationalProjections.js"; import { takesPartInTrip } from "../domain/trips/invariants/tripMembership.js";
import { sendTripRefusal } from "../domain/trips/contracts/tripReasonCodes.js";
import { getServiceClient } from "../lib/supabase";
import { nameVisibilitySet } from "../lib/publicIdentity";
import { buildConsumerProjection } from "../services/passport/PassportConsumerProjections.js";
import { allowSafetyContext } from "../services/passport/PassportConsumerAccess.js";
import { createStamp } from "../services/passport/PassportStampService.js";
import { recordContributionIfEnabled } from "../services/passport/PassportContributionService.js";
import { awardStamp } from "../services/passport/StampAwardEngine.js";
import { createSuggestedMemory } from "../services/passport/PassportMemoryService.js";
import { invalidateCompassProfile } from "../compass/CompassProfileService.js";
import {
  createSession,
  startSession,
  extendTimer,
  confirmSafe,
  cancelSession,
  markMissed,
  getActiveSession,
  getSessionById,
  listHistory,
} from "../services/safeReturn/SafeReturnService"; import type { SafeReturnStart } from "../services/safeReturn/SafeReturnService"; import { awardSafeReturnStart } from "../services/safeReturn/SafeReturnStartAward.js";
import {
  shouldSuggest,
  getSuggestionReason,
} from "../services/safeReturn/SafeReturnTriggerService";
import { alertFellShort } from "../services/safeReturn/SafeReturnNotificationService";
import { deliverMissedAlerts } from "../services/safeReturn/MissedAlertRecovery.js";
import {
  startShare, startShareWithReceipt, shareReceiptsReady,
  stopShareSettled, readCurrentGrant, sessionCarriesLiveShare, listSenderShares, sharedAreaState,
  getRecipientView,
} from "../services/safeReturn/SafeReturnLiveShareService";
import {
  toPublicSession,
  toPublicContact,
  requireSafeReturnRecipient, refuseEndedShare,
} from "../services/safeReturn/SafeReturnPrivacyGuard";

const router = Router();

// ── Feature flag helpers ──────────────────────────────────────────────────────

/**
 * Is a Safe Return flag on?
 *
 * ── "OFF" AND "WE DO NOT KNOW" ARE DIFFERENT ANSWERS ────────────────────────
 * supabase-js RESOLVES on a database error, so `const { data } = await …;
 * Boolean(data?.enabled)` returned FALSE for a flag row that could not be read,
 * and every caller renders false as "Safe Return is not yet enabled". Telling
 * someone who is about to walk home alone that the feature does not exist —
 * when it does, and a retry would have started their timer — is not a graceful
 * degradation. `unknown` is a third value so the callers can refuse with a
 * retryable 503 instead of a flat, false "off".
 *
 * A missing ROW is still a real `false`: an unseeded flag is off by design.
 */
type FlagState = "on" | "off" | "unknown";

/**
 * NAME KEPT DELIBERATELY. `scripts/check-flag-polarity.mjs` resolves which
 * flags this router reads by finding the string literals passed to a helper
 * called `isFlagEnabled` (this file has a declared SHADOW_READERS entry for it).
 * Renaming it made `safe_return_live_share_enabled` and
 * `safe_return_trusted_circle_alerts_enabled` report as SEEDED BUT NEVER READ —
 * i.e. the guard could no longer see that these gates exist. What changed is
 * the RETURN TYPE, not the name or the arguments.
 */
async function isFlagEnabled(db: ReturnType<typeof getServiceClient>, flag: string): Promise<FlagState> {
  if (!db) return "unknown";
  try {
    const { data, error } = await db
      .from("feature_flags")
      .select("enabled")
      .eq("flag", flag)
      .maybeSingle();
    if (error) return "unknown";
    return (data as any)?.enabled ? "on" : "off";
  } catch {
    return "unknown";
  }
}

/**
 * Answer a request when a flag could not be read.
 * 503 + retryable, never a 404 "feature_disabled" that reads as "this does not
 * exist for you".
 */
function sendFlagUnknown(res: Parameters<typeof sendError>[1] extends never ? never : any, flag: string): void {
  sendError(
    res,
    "degraded_unavailable",
    `Safe Return availability could not be confirmed right now (${flag}). Please try again.`,
  );
}

// ── Schemas ───────────────────────────────────────────────────────────────────

const contactSchema = z.object({
  contactUserId:          z.string().uuid(),
  contactName:            z.string().max(200).optional().nullable(),
  contactPhone:           z.string().max(30).optional().nullable(),
  contactEmail:           z.string().email().max(200).optional().nullable(),
  contactMethod:          z.literal("in_app"),
  canReceiveLiveLocation: z.boolean().optional().default(false),
});

const createSessionSchema = z.object({
  planItemId:           z.string().uuid().optional().nullable(), layoverSessionId: z.string().uuid().optional(),
  tripId:               z.string().uuid().optional().nullable(),
  // §17.4 (2794): attach to a subgroup execution context (needs tripId; the caller must be a current member).
  subgroupId:           z.string().uuid().optional().nullable(),
  triggerReason:        z.string().max(500).optional().nullable(),
  escalationLevel:      z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).optional().default(0),
  timerMinutes:         z.number().int().min(5).max(480).optional().nullable(),
  trustedCircleEnabled: z.boolean().optional().default(false),
  liveShareEnabled:     z.boolean().optional().default(false),
  notifyHostEnabled:    z.boolean().optional().default(false),
  notifyTripCrewEnabled:z.boolean().optional().default(false),
  emergencyNote:        z.string().max(1000).optional().nullable(),
  contacts:             z.array(contactSchema).max(10).optional().default([]),
});

// Pulse decisions name the exact timer the traveler saw. Older session
// controls can still act on a manual or already missed timer.
const timerReview = z.object({
  status: z.enum(["active", "pending"]),
  endsAt: z.string().datetime({ offset: true }),
}).strict();
// Only interrupted setup sends a review. Existing start/cancel clients keep their contracts.
const startSchema = z.object({
  reviewedSetup: z.object({
    updatedAt: z.string().datetime({ offset: true }),
    timerEndAt: z.string().datetime({ offset: true }).nullable(),
    tripId: z.string().uuid().nullable(),
    planItemId: z.string().uuid().nullable(),
    escalationLevel: z.number().int().min(0).max(3),
    trustedCircleEnabled: z.boolean(),
    liveShareEnabled: z.boolean(),
    notifyHostEnabled: z.boolean(),
    notifyTripCrewEnabled: z.boolean(),
    contacts: z.array(z.object({ id: z.string().uuid(), canReceiveLiveLocation: z.boolean() }).strict()).max(10),
  }).strict().optional(),
});
const cancelSchema = z.object({ reviewedStatus: z.literal("pending").optional() });
const confirmSchema = z.object({ reviewedTimer: timerReview.optional() });
const extendSchema = z.object({
  minutes: z.number().int().min(5).max(240),
  reviewedTimer: timerReview.optional(),
});

// ── GET /api/me/safe-return/suggest/:planItemId ───────────────────────────────

router.get("/me/safe-return/suggest/:planItemId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const db = getServiceClient() ?? client;
  const flag = await isFlagEnabled(db, "safe_return_enabled");
  if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
  if (flag === "off") {
    res.status(200).json({ suggest: false, featureEnabled: false });
    return;
  }

  const { planItemId } = req.params;

  // Fetch plan item via user-scoped client (RLS filters non-member rows).
  // Belt-and-suspenders: we also explicitly verify trip membership below.
  const { data: readItem, error: readItemErr } = await client
    .from("trip_plan_items")
    .select("id, category, source_type, source_id, starts_at, ends_at, day_date, location_name, lat, lng, trip_id, creator_id, location_is_private, privacy_scope")
    .eq("id", planItemId)
    .maybeSingle();

  if (readItemErr) { sendError(res, "degraded_unavailable", "We could not read this plan right now. Please try again shortly."); return; } const itemAccess = readItem ? await planItemAccessFor(db, String((readItem as { trip_id?: unknown }).trip_id ?? ""), user.id) : null; if (itemAccess && gemsUndecided(itemAccess, [readItem as Record<string, unknown>])) { sendError(res, "degraded_unavailable", "We could not read this plan right now. Please try again shortly."); return; } const item = readItem && itemAccess ? withholdPrivatePlanItems([await withPlanTime(db, String((readItem as { trip_id?: unknown }).trip_id ?? ""), readItem as Record<string, unknown>)], itemAccess)[0] ?? null : null; if (!item) { // OD-TRIP-3: a crewmate's private place is the slot, not the place — no name, no coordinates, no caution lookup off them
    sendError(res, "not_found", "Plan item not found");
    return;
  }

  // Explicit membership check — ensure caller is a member or owner of the trip.
  const tripId = (item as any).trip_id as string | null;
  if (tripId) {
    const { data: membership } = await client
      .from("trip_members")
      .select("user_id, permissions")
      .eq("trip_id", tripId).eq("status", "accepted").neq("role", "invited")
      .eq("user_id", user.id)
      .maybeSingle();
    if (!membership || (membership as any).permissions?.access === "retained_record_only") {
      sendError(res, "forbidden", "You are not a member of this trip");
      return;
    }
  }

  // Fetch user location context (best-effort)
  let homeCity: string | null = null;
  let currentCity: string | null = null;
  try {
    const { data: profile } = await client
      .from("profiles")
      .select("home_city")
      .eq("id", user.id)
      .maybeSingle();
    homeCity = (profile as any)?.home_city ?? null;

    const { data: locState } = await client
      .from("user_location_state")
      .select("city")
      .eq("user_id", user.id)
      .maybeSingle();
    currentCity = (locState as any)?.city ?? null;
  } catch { /* non-fatal */ }

  // Fetch trip member count for solo-activity signal
  let attendeeCount: number | undefined;
  try {
    if ((item as any).trip_id) {
      const { data: seats, error } = await client
        .from("trip_members")
        .select("user_id, role, status, permissions")
        .eq("trip_id", (item as any).trip_id);
      attendeeCount = error || !seats ? undefined : seats.filter(takesPartInTrip).length;
    }
  } catch { /* non-fatal */ }

  // Check for location caution flag via geo_zones (safety_rating = caution | avoid)
  //
  // THIS IS A SAFETY VERDICT, so it fails CLOSED. supabase-js RESOLVES
  // `{ data, error }` — it does not throw — so `error` was never bound, the
  // enclosing `catch` never fired, and a failed read collapsed to
  // `zones === undefined -> false`: a plan item sitting inside a zone rated
  // `avoid` was reported to the traveller as carrying no caution, in the exact
  // voice of a table that had been read and found clean.
  //
  // `null` is the third value the verdict needs and previously did not have:
  // not "no caution", but "we could not tell". shouldSuggest() treats it as a
  // reason in its own right, and the response says so out loud.
  let hasLocationCautionFlag: boolean | null = false;
  try {
    const lat = (item as any).lat as number | null;
    const lng = (item as any).lng as number | null;
    if (lat != null && lng != null) {
      // A box around the plan first, then each zone by its own radius
      const box = cautionZoneBox(lat, lng);
      const { data: zones, error: zonesErr } = await db
        .from("geo_zones")
        .select("center_lat, center_lng, radius_meters")
        .in("safety_rating", ["caution", "avoid"])
        .gte("center_lat", box.minLat)
        .lte("center_lat", box.maxLat)
        .gte("center_lng", box.minLng)
        .lte("center_lng", box.maxLng)
        .order("id");
      if (zonesErr) {
        req.log?.warn(
          { err: zonesErr.message, planItemId },
          "safe_return geo_zones caution lookup failed — reporting caution as unknown",
        );
        hasLocationCautionFlag = null;
      } else {
        hasLocationCautionFlag = (zones ?? []).some((zone) => cautionZoneCovers(zone, lat, lng));
      }
    }
  } catch (e) {
    // A genuine throw (network/transport) is the same epistemic state as an
    // error result: unknown, never "clean".
    req.log?.warn(
      { err: (e as Error).message, planItemId },
      "safe_return geo_zones caution lookup threw — reporting caution as unknown",
    );
    hasLocationCautionFlag = null;
  }

  const planItemCtx = {
    id: (item as any).id,
    category: (item as any).category ?? "other",
    startsAt: (item as any).starts_at ?? null, localHour: localHourOf((item as any).plan_time), // read before the source was withheld
    dayDate: (item as any).day_date ?? null,
    locationName: (item as any).location_name ?? null,
    attendeeCount,
    hasLocationCautionFlag,
  };

  const result = shouldSuggest(planItemCtx, user.id, { homeCity, currentCity }); if (!result.shouldSuggest && planItemCtx.startsAt && planItemCtx.localHour === null && (item as any).plan_time?.unread) { sendError(res, "degraded_unavailable", "We could not check when this plan takes place right now. Please try again shortly."); return; } // "nothing to suggest" would be a guess: the hour is unknown only because a read failed

  res.status(200).json({
    suggest: result.shouldSuggest,
    reasons: result.reasons,
    confidence: result.confidence,
    // Explicit, not inferable from `reasons` alone by a client that does not
    // know the enum: the caution input to this assessment could not be read.
    cautionUnknown: result.cautionUnknown,
    reasonText: result.shouldSuggest ? getSuggestionReason(result.reasons) : null,
    planItemId,
  });
});

// ── POST /api/me/safe-return/sessions ────────────────────────────────────────

async function checkSetupMembership(
  db: NonNullable<ReturnType<typeof getServiceClient>>, res: Response, user: { id: string },
  source: { tripId?: string | null; subgroupId?: string | null },
): Promise<boolean> {
  // §6.1 canManageSafety / §17.4: a session that names a trip is a statement
  // that its owner is ON that trip — `notify_trip_crew_enabled` then notifies
  // that trip's crew. Until 2026-09-12 `trip_id` was written from the body
  // with no membership check, so any signed-in user could attach a session to
  // any trip id. Only accepted crew may. (An unreadable membership table
  // throws TripAccessUnavailableError → 503 via the global handler, never a
  // silent "no" and never a silent "yes".)
  if (source.tripId) {
    const safety = await canManageSafety(db, { userId: user.id }, source.tripId);
    if (!safety.allowed) { sendTripRefusal(res, "forbidden", safety.reason, safety.message); return false; }
  }
  if (source.subgroupId) {
    // §17.4 (2794): a subgroup context is one the caller is currently in, on the trip named.
    if (!source.tripId) { sendError(res, "invalid_payload", "subgroupId needs tripId"); return false; }
    const gate = await tripOperationalProjectionsGate(db);
    if (!gate.enabled) { sendError(res, "feature_disabled", "Subgroup execution contexts need trip_operational_projections_enabled"); return false; }
    const { data: g, error: gErr } = await db.from("trip_subgroups").select("id, state").eq("id", source.subgroupId).eq("trip_id", source.tripId).maybeSingle();
    if (gErr) { sendError(res, "degraded_unavailable", "The subgroup could not be read"); return false; }
    if (!g || (g as any).state !== "active") { sendError(res, "not_found", "No active subgroup by that id on this trip (TRIP_SUBGROUP_NOT_FOUND)"); return false; }
    const { data: m, error: mErr } = await db.from("trip_subgroup_members").select("user_id").eq("subgroup_id", source.subgroupId).eq("user_id", user.id).is("left_at", null).maybeSingle();
    if (mErr) { sendError(res, "degraded_unavailable", "The subgroup's members could not be read"); return false; }
    if (!m) { sendError(res, "forbidden", "You are not a current member of that subgroup (TRIP_SUBGROUP_NOT_MEMBER)"); return false; }
  }

  return true;
}

router.post("/me/safe-return/sessions", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const db = getServiceClient() ?? client;
  {
    const flag = await isFlagEnabled(db, "safe_return_enabled");
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
    if (flag === "off") { sendError(res, "feature_disabled", "Safe Return is not yet enabled"); return; }
  }

  const parsed = createSessionSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  if (!await checkSetupMembership(db, res, user, parsed.data)) return;

  // Reject if the user already has an active session — prevents double-sessions
  // when the setup sheet is opened from two different screens concurrently.
  const existing = await getActiveSession(db, user.id);
  if (!existing.ok) {
    // The duplicate-session pre-check could not run. Creating anyway risks a
    // second session; refusing costs one retry. Refuse — and say why.
    req.log.error({ reason: existing.reason, userId: user.id }, "safe-return create: active-session pre-check failed");
    sendError(res, "degraded_unavailable", "We could not start Safe Return right now. Please try again.");
    return;
  }
  if (existing.value) {
    sendError(res, "conflict", "You already have an active Safe Return session");
    return;
  }

  const layover = parsed.data.layoverSessionId ? await prepareLayoverSafeReturn(db,user.id,parsed.data.layoverSessionId) : null; if (layover && !layover.ok) { res.status(layover.status).json({error:layover.reason}); return; } const created = await createSession(db, { userId: user.id, ...parsed.data, ...(layover?.ok ? {certifiedDeadline:layover.deadline} : {}) });
  if (!created) {
    // Could be a true DB error, or the partial unique index fired for a concurrent
    // request that slipped past the pre-check above.  Re-check so we can return a
    // meaningful 409 instead of a generic 500.
    const stillActive = await getActiveSession(db, user.id);
    if (stillActive.ok && stillActive.value) {
      sendError(res, "conflict", "You already have an active Safe Return session");
    } else {
      sendError(res, "db_error", "Failed to create session", { exposeDetail: true });
    }
    return;
  }

  const session = created.session; if (layover?.ok) { const bound=await bindLayoverSafeReturn(db,{userId:user.id,safeReturnId:session.id,context:layover}); if (!bound.ok) { const cancelled=await cancelSession(db,session.id,user.id); res.status(bound.status).json({error:bound.reason,pendingCleanupRequired:cancelled.outcome!=="ok"}); return; } }

  // Evict Compass profile cache — safeReturnActive signal changes immediately.
  invalidateCompassProfile(user.id);

  // THE CONTACTS ARE REPORTED, NOT ASSUMED.
  //
  // `contactsSaved` is what `safe_return_contacts` actually holds. When it is
  // short of `contactsRequested`, the people the user nominated will NOT be
  // alerted if this timer runs out, and the response says so in the same breath
  // as the 201 rather than letting a green check mark stand for a write that
  // did not happen. The session itself is still real and still worth having:
  // the timer runs and the traveller's own missed-check-in alert works.
  const contactsIncomplete = created.contactsSaved < created.contactsRequested;
  if (contactsIncomplete) {
    req.log.error(
      {
        sessionId: session.id,
        userId: user.id,
        contactsRequested: created.contactsRequested,
        contactsSaved: created.contactsSaved,
        reason: created.contactsError,
      },
      "safe-return create: trusted contacts were NOT stored — this session cannot alert them",
    );
  }

  res.status(201).json({
    ok: true,
    session: toPublicSession(session),
    contacts: { requested: created.contactsRequested, saved: created.contactsSaved },
    ...(contactsIncomplete
      ? {
          degraded: true,
          warnings: ["trusted_contacts_not_saved"],
          message:
            "Your timer is saved. Monitoring has not started. We could not save your trusted contacts. They will not be alerted — please add them again.",
        }
      : {}),
  });
  // No stamp here: this timer is only saved. "Safety First" belongs to a timer that runs (awardStart).
});

/**
 * "Safety First" is given when a timer starts to run, not when its setup is saved:
 * somebody who saves a timer and never starts it has nobody watching over them.
 *
 * Only the request that really started the timer comes here. A replay (a lost
 * answer, a second press, another server) got the receipt of an earlier start.
 *
 * The answer never waits for the stamp. When this process stops in between, the
 * scheduler finishes the award (safeReturnScheduler.ts, finishSafeReturnAwards).
 */
function awardStart(
  userId: string,
  start: Extract<SafeReturnStart, { outcome: "ok" }>,
): void {
  const { id, status, timerStartAt } = start.session;
  if (start.replayed || status !== "active" || !timerStartAt) return;

  const sc = getServiceClient();
  if (!sc) return;

  // It never throws, and says in the log what is left to do.
  void awardSafeReturnStart(sc, {
    userId,
    sessionId: id,
  });
}

// ── POST /api/me/safe-return/sessions/:id/start ───────────────────────────────

router.post("/me/safe-return/sessions/:id/start", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const db = getServiceClient() ?? client;
  {
    const flag = await isFlagEnabled(db, "safe_return_enabled");
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
    if (flag === "off") { sendError(res, "feature_disabled"); return; }
  }

  const parsed = startSchema.safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", "Invalid timer review"); return; }
  const review = parsed.data.reviewedSetup;
  // Only pass a source checked on this request. A running timer can only replay.
  let scope: Parameters<typeof startSession>[4];
  const startGuard = await guardLayoverSafeReturnMutation(db, user.id, req.params.id, "start");
  if (!startGuard.ok) { res.status(startGuard.status).json({ error: startGuard.reason }); return; }
  if (review) {
    const current = await getSessionById(db, req.params.id, user.id);
    if (!current.ok) { sendError(res, "degraded_unavailable", "Could not verify this timer."); return; }
    if (!current.value) { sendError(res, "not_found", "Session not found"); return; }
    if (current.value.status === "pending") {
      const { planItemId, tripId, subgroupId } = current.value;
      // Earlier setup clients can attach just a plan item. Resolve its actual
      // trip and current audience without fetching the place or its coordinates.
      if (planItemId) {
        const { data: item, error } = await client.from("trip_plan_items")
          .select("id, trip_id, creator_id, privacy_scope").eq("id", planItemId).is("removed_at", null).maybeSingle();
        if (error) { sendError(res, "degraded_unavailable", "Could not verify this plan item."); return; }
        if (!item?.trip_id || (tripId && item.trip_id !== tripId)) {
          sendError(res, "not_found", "Plan item not found"); return;
        }
        if (!await checkSetupMembership(db, res, user, { tripId: item.trip_id, subgroupId })) return;
        if (!planScopeAdmitsViewer(await planItemAccessFor(db, item.trip_id, user.id), item)) {
          sendError(res, "not_found", "Plan item not found"); return;
        }
        scope = { tripId: item.trip_id, subgroupId: subgroupId ?? null, creatorId: item.creator_id, privacy: item.privacy_scope };
      } else {
        if (!await checkSetupMembership(db, res, user, current.value)) return;
        scope = { tripId, subgroupId: subgroupId ?? null };
      }
    }
  }
  const started = await startSession(db, req.params.id, user.id, review, scope);
  if (started.outcome === "unavailable") {
    req.log.error({ reason: started.reason, sessionId: req.params.id }, "safe-return start: update failed");
    sendError(res, "degraded_unavailable", "We could not start your Safe Return timer. Please try again.");
    return;
  }
  if (started.outcome === "no_match" && review) {
    res.status(409).json({ error: "setup_review_required" });
    return;
  }
  if (started.outcome === "no_match") {
    sendError(res, "not_found", "Session not found or cannot be started");
    return;
  }

  // Evict Compass profile cache — session is now active.
  invalidateCompassProfile(user.id);

  // `replayed`: the timer was already running; this is its original receipt.
  res.status(200).json({ ok: true, session: toPublicSession(started.session), ...(started.replayed ? { replayed: true } : {}) }); awardStart(user.id, started);
});

// ── GET /api/me/safe-return/sessions/active ───────────────────────────────────

router.get("/me/safe-return/sessions/active", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const db = getServiceClient() ?? client;
  {
    const flag = await isFlagEnabled(db, "safe_return_enabled");
    // NOT `{ session: null }`. "You have no Safe Return running" is the whole
    // answer this endpoint gives, and it must never be assembled from a flag
    // read that failed.
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
    if (flag === "off") { res.status(200).json({ session: null, featureEnabled: false }); return; }
  }

  const active = await getActiveSession(db, user.id);
  if (!active.ok) {
    req.log.error({ reason: active.reason, userId: user.id }, "safe-return: active-session read failed");
    sendError(
      res,
      "degraded_unavailable",
      "We could not check whether you have a Safe Return running. Please try again.",
    );
    return;
  }
  res.status(200).json({ session: active.value ? { ...toPublicSession(active.value), ...await readTimerLayover(db, user.id, active.value.id) } : null });
});

// ── POST /api/me/safe-return/sessions/:id/extend ─────────────────────────────

router.post("/me/safe-return/sessions/:id/extend", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const db = getServiceClient() ?? client;
  {
    const flag = await isFlagEnabled(db, "safe_return_enabled");
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
    if (flag === "off") { sendError(res, "feature_disabled"); return; }
  }

  const parsed = extendSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid minutes");
    return;
  }

  const extendGuard = await guardLayoverSafeReturnMutation(db, user.id, req.params.id, "extend");
  if (!extendGuard.ok) {
    refuseForLayover(res, extendGuard);
    return;
  }
  const extended = await extendTimer(db, req.params.id, user.id, parsed.data.minutes, parsed.data.reviewedTimer);
  if (extended.outcome === "unavailable") {
    // A 404 here would tell someone whose timer is about to expire that their
    // session does not exist. It does; the write failed and a retry may work.
    req.log.error({ reason: extended.reason, sessionId: req.params.id }, "safe-return extend: failed");
    sendError(res, "degraded_unavailable", "We could not extend your timer. Please try again.");
    return;
  }
  if (extended.outcome === "no_match") {
    sendError(res, "not_found", "Session not found or cannot be extended");
    return;
  }

  res.status(200).json({ ok: true, session: toPublicSession(extended.session) });
});

// ── POST /api/me/safe-return/sessions/:id/confirm ────────────────────────────

router.post("/me/safe-return/sessions/:id/confirm", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const db = getServiceClient() ?? client;
  {
    const flag = await isFlagEnabled(db, "safe_return_enabled");
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
    if (flag === "off") { sendError(res, "feature_disabled"); return; }
  }

  const parsed = confirmSchema.safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload"); return; }
  const confirmGuard = await guardLayoverSafeReturnMutation(db, user.id, req.params.id, "confirm");
  if (!confirmGuard.ok) {
    refuseForLayover(res, confirmGuard);
    return;
  }
  const confirmed = await confirmSafe(db, req.params.id, user.id, parsed.data.reviewedTimer);
  if (confirmed.outcome === "unavailable") {
    // "Already closed" would tell someone who just got home that they are done.
    // They are not: the session is still active and will alert their contacts.
    req.log.error({ reason: confirmed.reason, sessionId: req.params.id }, "safe-return confirm: failed");
    sendError(res, "degraded_unavailable", "We could not record that you are safe. Please try again.");
    return;
  }
  if (confirmed.outcome === "no_match") {
    sendError(res, "not_found", "Session not found or already closed");
    return;
  }
  const session = confirmed.session;

  // Fire-and-forget: award a Safe Return stamp + suggested memory behind feature flag. A timer that was only saved never ran: closing it earns nothing
  if (session.timerStartAt) void (async () => {
    try {
      const sc = getServiceClient();
      if (!sc) return;
      const { data: flagRow } = await sc
        .from("feature_flags")
        .select("enabled")
        .eq("flag", "passport_stamps_enabled")
        .maybeSingle();
      if (!(flagRow as any)?.enabled) return;
      const result = await createStamp(sc, {
        userId: user.id,
        stampType: "safe_return",
        tripId: (session as any).trip_id ?? null,
        verificationLevel: "safe_return",
        sourceType: "safe_return_confirm",
        visibility: "private",
      });
      // §20 ledger (TABLE 21). DELIBERATELY NO CITY: a Safe Return says where
      // someone was alone and when they got back, and the reputation projection
      // would turn a city here into a public "Knows <city> well" claim derived
      // from that. This event counts toward the level only — the stamp itself
      // is already forced to visibility 'private' above for the same reason.
      void recordContributionIfEnabled(sc, {
        userId: user.id,
        eventType: "safe_return_completed",
        sourceType: "safe_return_confirm",
        sourceId: req.params.id,
        verificationLevel: "safe_return",
        metadata: { category: "safe_return" },
      });
      if (result?.isNew) {
        const { data: memFlagRow } = await sc
          .from("feature_flags")
          .select("enabled")
          .eq("flag", "passport_memories_enabled")
          .maybeSingle();
        if ((memFlagRow as any)?.enabled) {
          await createSuggestedMemory(sc, {
            userId: user.id,
            title: "Safe return confirmed",
            category: "safe_return",
            tripId: (session as any).trip_id ?? null,
            sourceType: "safe_return_confirm",
            verificationLevel: "safe_return",
            suggestionReason: "You confirmed a Safe Return",
          });
        }
      }

      // Also award via StampAwardEngine (idempotent) so safe_return_completed
      // participates in the stamp system v2 award/revoke/audit flow.
      const engineResult = await awardStamp(sc, {
        userId:        user.id,
        definitionSlug: "safe_return_completed",
        sourceType:    "safe_return",
        sourceId:      (session as any).id,
      });
      if (engineResult.awarded) {
        const { NotificationService } = await import("../services/notifications/NotificationService.js");
        const { NotificationRouter }  = await import("../services/notifications/NotificationRouter.js");
        const notifSvc    = new NotificationService(sc);
        const notifRouter = new NotificationRouter(sc);
        const row = await notifSvc.create({
          userId:     user.id,
          eventType:  "passport.stamp_earned",
          sourceType: "safe_return",
          sourceId:   (session as any).id,
          params:     { location: "Safe Return" },
        });
        if (row) await notifRouter.route(row);
      }
    } catch (err) { req.log.error({ err, sessionId: req.params.id }, "safe-return confirm: the completion award was not finished"); }
  })();

  // Evict Compass profile cache — session confirmed/closed, safeReturnActive changes.
  invalidateCompassProfile(user.id);

  res.status(200).json({ ok: true, session: toPublicSession(session) });
});

// ── POST /api/me/safe-return/sessions/:id/cancel ─────────────────────────────

router.post("/me/safe-return/sessions/:id/cancel", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const db = getServiceClient() ?? client;
  {
    const flag = await isFlagEnabled(db, "safe_return_enabled");
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
    if (flag === "off") { sendError(res, "feature_disabled"); return; }
  }

  const parsed = cancelSchema.safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", "Invalid cancellation review"); return; }
  const pendingOnly = parsed.data.reviewedStatus === "pending";
  const cancelled = await cancelSession(db, req.params.id, user.id, pendingOnly);
  if (cancelled.outcome === "no_match" && pendingOnly) {
    res.status(409).json({ error: "setup_review_required" });
    return;
  }
  if (cancelled.outcome === "unavailable") {
    // A cancel that failed must not display as cancelled: the session is still
    // running and will escalate to this person's contacts at the timer.
    req.log.error({ reason: cancelled.reason, sessionId: req.params.id }, "safe-return cancel: failed");
    sendError(res, "degraded_unavailable", "We could not cancel this Safe Return. It may still be running — please try again.");
    return;
  }
  if (cancelled.outcome === "no_match") {
    sendError(res, "not_found", "Session not found or already closed");
    return;
  }

  // Evict Compass profile cache — session cancelled, safeReturnActive changes.
  invalidateCompassProfile(user.id);

  res.status(200).json({ ok: true, session: toPublicSession(cancelled.session) });
});

// ── POST /api/me/safe-return/sessions/:id/trigger-missed ─────────────────────
// Marks a session as missed and escalates. Timer must have already expired.

router.post("/me/safe-return/sessions/:id/trigger-missed", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const db = getServiceClient() ?? client;
  {
    const flag = await isFlagEnabled(db, "safe_return_enabled");
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
    if (flag === "off") { sendError(res, "feature_disabled"); return; }
  }

  // Fetch session first to get escalation level and options
  const existingRead = await getSessionById(db, req.params.id, user.id);
  if (!existingRead.ok) {
    req.log.error({ reason: existingRead.reason, sessionId: req.params.id }, "safe-return trigger-missed: session read failed");
    sendError(res, "degraded_unavailable", "We could not start the escalation. Please try again.");
    return;
  }
  const existing = existingRead.value;
  if (!existing || existing.status !== "active") {
    sendError(res, "not_found", "Active session not found");
    return;
  }

  // Timer must have already expired — reject premature triggers
  if (existing.timerEndAt && new Date(existing.timerEndAt) > new Date()) {
    sendError(res, "forbidden", "Timer has not yet expired");
    return;
  }

  const missed = await markMissed(db, req.params.id, user.id);
  if (missed.outcome === "unavailable") {
    req.log.error({ reason: missed.reason, sessionId: req.params.id }, "safe-return trigger-missed: markMissed failed");
    sendError(res, "degraded_unavailable", "We could not start the escalation. Please try again.");
    return;
  }
  if (missed.outcome === "no_match") {
    sendError(res, "not_found", "Active session not found");
    return;
  }
  const session = missed.session;

  // ── ESCALATION ─────────────────────────────────────────────────────────────
  //
  // Level 0 = notify only the user
  // Level 1 = user + TC (if enabled)
  // Level 2 = user + TC + live share prompt
  // Level 3 = user + TC + host + crew
  //
  // WHAT CHANGED, AND WHY IT IS THE POINT OF THIS ENDPOINT. Every call below
  // used to return `void`, so the handler answered `{ ok: true, escalationLevel
  // }` no matter what happened — including the case where `listContacts` hit an
  // unreadable table, handed back `[]`, and "alert the trusted circle" quietly
  // became "alert nobody". The response now carries what was actually achieved,
  // and `alertsIncomplete` is true whenever anyone who should have been told
  // was not. The escalation is NEVER abandoned because one channel failed —
  // reaching two of three people beats reaching none — so this is a 200 with an
  // honest body, not a refusal.
  const flagTc = session.escalationLevel >= 1
    ? await isFlagEnabled(db, "safe_return_trusted_circle_alerts_enabled") : "off";
  if (flagTc === "unknown") req.log.error({ sessionId: session.id }, "Trusted circle flag unreadable, attempting the alert");
  const outcomes = await deliverMissedAlerts(db, session, flagTc !== "off");
  const alertsIncomplete = Object.values(outcomes).some(alertFellShort);
  if (alertsIncomplete) {
    req.log.error({ sessionId: session.id, outcomes }, "safe-return escalation: NOT everyone who should have been alerted was");
  }

  res.status(200).json({
    ok: true,
    session: toPublicSession(session),
    escalationLevel: session.escalationLevel,
    alerts: outcomes,
    alertsIncomplete,
    ...(alertsIncomplete
      ? { message: "We could not confirm that everyone was alerted. Please contact someone directly if you can." }
      : {}),
  });
});

// ── POST /api/me/safe-return/sessions/:id/live-share/start ───────────────────

router.post("/me/safe-return/sessions/:id/live-share/start", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const db = getServiceClient() ?? client;
  {
    const flag = await isFlagEnabled(db, "safe_return_enabled");
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
    if (flag === "off") { sendError(res, "feature_disabled"); return; }
  }
  {
    const flag = await isFlagEnabled(db, "safe_return_live_share_enabled");
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_live_share_enabled"); return; }
    if (flag === "off") { sendError(res, "feature_disabled", "Live location sharing is not yet enabled"); return; }
  }

  const sessionRead = await getSessionById(db, req.params.id, user.id);
  if (!sessionRead.ok) {
    req.log.error({ reason: sessionRead.reason, sessionId: req.params.id }, "safe-return live-share start: session read failed");
    sendError(res, "degraded_unavailable", "We could not start live sharing. Please try again.");
    return;
  }
  const session = sessionRead.value;
  if (!session || !sessionCarriesLiveShare(session.status)) {
    sendError(res, "not_found", "Session not found or already closed"); return;
  }
  if (!session.liveShareEnabled) {
    sendError(res, "forbidden", "Live share was not enabled for this session"); return;
  }

  const schema = z.object({
    recipientContactId: z.string().uuid(),
    reviewedRecipientUserId: z.string().uuid().nullable().optional(), requestId: z.never().optional(), recoverOnly: z.never().optional(),
    durationMinutes:    z.number().int().min(5).max(240).optional().default(60),
  });

  const parsed = req.body && typeof req.body === "object" && "reviewedShare" in req.body ? keyedShareStart.safeParse(req.body) : schema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "recipientContactId (uuid) is required");
    return;
  }

  // Verify the contact belongs to this session and has live-location permission.
  //
  // FAIL CLOSED, AND SAY WHICH FAILURE IT WAS. `can_receive_live_location` is
  // the consent that decides whether a person's live position may be handed to
  // someone, so an unreadable row can never be treated as a grant. It was also
  // never distinguished from "no such contact": `const { data: contact }` made
  // a read error look like a contact the user had not added, and the sharer got
  // a flat 404 for a share that would have worked on retry. Both refuse; only
  // one of them is retryable, and only one of them is true.
  const { data: contact, error: contactErr } = await db
    .from("safe_return_contacts")
    .select("id, contact_user_id, can_receive_live_location")
    .eq("id", parsed.data.recipientContactId)
    .eq("session_id", session.id)
    .maybeSingle();

  if (contactErr) {
    req.log.error({ err: contactErr, sessionId: session.id }, "safe-return live-share start: contact permission read failed");
    sendError(res, "degraded_unavailable", "We could not confirm this contact's permissions. Please try again.");
    return;
  }
  if (!contact) {
    sendError(res, "not_found", "Contact not found on this session"); return;
  }
  if (!(contact as any).can_receive_live_location) {
    sendError(res, "forbidden", "This contact has not been granted live location access"); return;
  }

  // The picker may still be open when a contact row is reassigned. Null
  // explicitly identifies a contact without an app user. Older callers omit it.
  const reviewed = parsed.data.reviewedRecipientUserId;
  if (reviewed !== undefined && reviewed !== contact.contact_user_id) {
    sendError(res, "conflict", "The contact changed. Choose a contact again.", { reason: "contact_changed" }); return;
  }
  const requestId = parsed.data.requestId;
  if (requestId && reviewed === undefined) {
    sendError(res, "invalid_payload", "Review the recipient before starting a share."); return;
  }
  const receipt = requestId && reviewed !== undefined ? await startShareWithReceipt(db, {
    sessionId: session.id, userId: user.id, recipientContactId: parsed.data.recipientContactId,
    reviewedRecipientUserId: reviewed, durationMinutes: parsed.data.durationMinutes, requestId, recoverOnly: parsed.data.recoverOnly,
  }) : null;
  if (receipt && !("share" in receipt)) {
    if (receipt.outcome === "unknown") {
      sendError(res, "degraded_unavailable", "Sharing and notification are unconfirmed. Check your live shares before trying again.");
    } else {
      sendError(res, "conflict", receipt.reason === "ended"
        ? "This share has ended. Check your current shares." : "Review the session and contact before sharing again.", { reason: receipt.reason });
    }
    return;
  }
  const share = receipt ? receipt.share : await startShare(
    db,
    session.id,
    user.id,
    (contact as any).contact_user_id ?? null,
    (contact as any).id,
    parsed.data.durationMinutes,
  );

  if (share === "refused") { sendError(res, "conflict", "This session or contact changed, so sharing did not start."); return; } if (!share) {
    sendError(res, "degraded_unavailable", UNCONFIRMED_START); return; // no answer is not a refusal: the share may be stored
  }
  if (reviewed !== undefined && (share.sessionId !== session.id || share.userId !== user.id ||
      share.recipientContactId !== parsed.data.recipientContactId || share.recipientUserId !== reviewed)) {
    sendError(res, "degraded_unavailable", UNCONFIRMED_START); return;
  }
  if (!await confirmStartedShare(db, req, res, share, receipt?.outcome === "replayed")) return;
  const replayed = receipt?.outcome === "replayed";
  const recipientNotice = replayedNotice(replayed, await noticeLiveShareRecipient(db, req, { shareId: share.id, sharerId: user.id, recipientUserId: share.recipientUserId, expiresAt: share.expiresAt ?? null }));
  res.status(replayed ? 200 : 201).json({ ...(receipt && { requestId, replayed }), recipientNotified: recipientNotice.notified, ...(recipientNotice.reason ? { recipientNoticeReason: recipientNotice.reason } : {}),
    ok: true,
    share: {
      id: share.id,
      ...(reviewed !== undefined && { sessionId: share.sessionId,
        recipientContactId: share.recipientContactId, recipientUserId: share.recipientUserId }),
      status: share.status,
      startedAt: share.startedAt,
      expiresAt: share.expiresAt,
      // No GPS in response
    },
  });
});

// ── POST /api/me/safe-return/sessions/:id/live-share/stop ────────────────────

router.post("/me/safe-return/sessions/:id/live-share/stop", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const db = getServiceClient() ?? client;
  {
    const flag = await isFlagEnabled(db, "safe_return_enabled");
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
    if (flag === "off") { sendError(res, "feature_disabled"); return; }
  }

  const { shareId } = req.body ?? {};
  if (!z.string().uuid().safeParse(shareId).success) {
    sendError(res, "invalid_payload", "shareId (uuid) is required"); return;
  }

  const stopped = await stopShareSettled(db, shareId, user.id, req.params.id);
  if (stopped.outcome === "unavailable") {
    // A stop that was not written must not read as "already stopped": the
    // contact can still open the share.
    req.log.error({ reason: stopped.reason, sessionId: req.params.id, shareId }, "safe-return live-share stop: failed");
    sendError(res, "degraded_unavailable", "We could not confirm that sharing stopped. Your contact may still see your area — please try again.");
    return;
  }
  if (stopped.outcome === "no_match") {
    sendError(res, "not_found", "Live share not found on this session, or already stopped"); return;
  }
  const { share } = stopped;

  res.status(200).json({ ok: true, share: { id: share.id, status: share.status, stoppedAt: share.stoppedAt } });
});

// ── GET /api/safe-return/live-share/:shareId ──────────────────────────────────
// Recipient view — requireSafeReturnRecipient middleware enforces strict
// recipient-only access before the handler runs.

router.get(
  "/safe-return/live-share/:shareId",
  (_req, res, next) => { res.setHeader("Cache-Control", "private, no-store"); next(); }, requireSafeReturnRecipient,
  async (req, res) => {
    const { db, callerUserId } = (req as any).safeReturnRecipient as {
      db: NonNullable<ReturnType<typeof getServiceClient>>;
      callerUserId: string;
      shareId: string;
      share: any;
    };

    {
      const flag = await isFlagEnabled(db, "safe_return_enabled");
      if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
      if (flag === "off") { sendError(res, "feature_disabled", "Safe Return is not yet enabled"); return; }
    }
    {
      const flag = await isFlagEnabled(db, "safe_return_live_share_enabled");
      if (flag === "unknown") { sendFlagUnknown(res, "safe_return_live_share_enabled"); return; }
      if (flag === "off") { sendError(res, "feature_disabled", "Live location sharing is not yet enabled"); return; }
    }

    const { shareId, share } = (req as any).safeReturnRecipient as { shareId: string; share: any };
    const result = await getRecipientView(db, shareId, callerUserId);

    if ("error" in result) {
      // `unavailable` is 503-and-retryable, NOT one of the three 404s. "Expired",
      // "stopped" and "not found" all tell a worried contact that there is
      // nothing more to look at; only one of those may be said about a read
      // that failed, and it is none of them.
      if (result.error === "unavailable") {
        sendError(res, "degraded_unavailable", "This live share could not be loaded. Please try again.");
        return;
      }
      if (result.error === "not_found") { sendError(res, "not_found", "Live share not found"); return; }
      if (result.error === "expired")   { await refuseEndedShare(res, db, share, callerUserId, "Live share has expired"); return; }
      if (result.error === "stopped")   { await refuseEndedShare(res, db, share, callerUserId, "Live share has been stopped"); return; } // perhaps replaced since the gate read it
      if (result.error === "forbidden") { sendError(res, "forbidden", "You are not authorized to view this share"); return; }
    }

    if ("view" in result) {
      res.status(200).json({ ok: true, share: result.view });
      return;
    }

    sendError(res, "not_found");
  },
);

// ── GET /api/me/safe-return/history ──────────────────────────────────────────

router.get("/me/safe-return/history", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const db = getServiceClient() ?? client;
  {
    const flag = await isFlagEnabled(db, "safe_return_enabled");
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
    if (flag === "off") { res.status(200).json({ sessions: [], featureEnabled: false }); return; }
  }

  const limit = Math.min(50, parseInt(String(req.query.limit ?? "20"), 10) || 20);
  const historyRead = await listHistory(db, user.id, limit);
  if (!historyRead.ok) {
    // An empty history reads as "you have never used Safe Return". That is a
    // claim about the record, and a failed read cannot make it.
    req.log.error({ reason: historyRead.reason, userId: user.id }, "safe-return history: read failed");
    sendError(res, "degraded_unavailable", "Your Safe Return history could not be loaded. Please try again.");
    return;
  }
  const sessions = historyRead.value;

  // Fetch per-session event aggregates in one query
  const sessionIds = sessions.map((s) => s.id);
  let eventsBySession: Record<string, { alertsSent: number; missedCount: number; liveShareStarted: number; liveShareStopped: number }> = {};
  // Set when the events read failed: the per-session counts below are then
  // NOT zero-because-nothing-happened, they are unknown, and "0 alerts sent"
  // is the single most misleading number this endpoint can print.
  let eventsUnavailable = false;
  try {
    if (sessionIds.length > 0) {
      const { data: events, error: eventsErr } = await db
        .from("safe_return_events")
        .select("session_id, event_type")
        .in("session_id", sessionIds);
      if (eventsErr) {
        eventsUnavailable = true;
        req.log.error({ err: eventsErr, userId: user.id }, "safe-return history: event aggregates unreadable");
      }

      for (const ev of (events as any[]) ?? []) {
        const sid = ev.session_id as string;
        if (!eventsBySession[sid]) {
          eventsBySession[sid] = { alertsSent: 0, missedCount: 0, liveShareStarted: 0, liveShareStopped: 0 };
        }
        const agg = eventsBySession[sid]!;
        const t = ev.event_type as string;
        // Count all alert-family events as "alertsSent" — trusted circle,
        // host, and crew notifications are the actual alert event types;
        // "alert_sent" is kept as an alias for any legacy rows.
        if (t === "alert_sent" || t === "trusted_circle_notified" || t === "host_notified" || t === "crew_notified") agg.alertsSent++;
        if (t === "check_in_missed")     agg.missedCount++;
        if (t === "live_share_started")  agg.liveShareStarted++;
        if (t === "live_share_stopped" || t === "live_share_expired") agg.liveShareStopped++;
      }
    }
  } catch (err) {
    eventsUnavailable = true;
    req.log.error({ err, userId: user.id }, "safe-return history: event aggregates threw");
  }

  res.status(200).json({
    sessions: sessions.map((s) => ({
      ...toPublicSession(s),
      // `null`, not a row of zeros, when the aggregates could not be read.
      events: eventsUnavailable
        ? null
        : (eventsBySession[s.id] ?? { alertsSent: 0, missedCount: 0, liveShareStarted: 0, liveShareStopped: 0 }),
    })),
    ...(eventsUnavailable ? { eventsUnavailable: true } : {}),
  });
});

// ── GET /api/me/safe-return/trusted-contacts ──────────────────────────────────
// List the user's Trusted Circle members (for contact selection in setup)

router.get("/me/safe-return/trusted-contacts", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client } = auth;

  const db = getServiceClient() ?? client;
  {
    const flag = await isFlagEnabled(db, "safe_return_enabled");
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
    if (flag === "off") { res.status(200).json({ contacts: [], featureEnabled: false }); return; }
  }

  // Trusted Circle = mutual follows (following each other) or circle members
  //
  // The `catch { res.json({ contacts: [] }) }` this replaces is the same defect
  // in its most direct form: the ONE screen where a person picks who to alert
  // if they do not come back would have rendered "you have nobody" out of a
  // failed read, and they would have set up a Safe Return with an empty circle.
  try {
    const { data: following, error: followErr } = await client
      .from("user_follows")
      .select("following_id, profiles!user_follows_following_id_fkey(id, display_name, handle, avatar_url)")
      .eq("follower_id", auth.user.id);

    if (followErr) {
      req.log.error({ err: followErr, userId: auth.user.id }, "safe-return trusted-contacts: read failed");
      sendError(res, "degraded_unavailable", "Your contacts could not be loaded. Please try again.");
      return;
    }

    // Universal display-name rule: contacts show @handle unless opted in.
    const rows = ((following as any[]) ?? []);
    const allowedContactNames = await nameVisibilitySet(db, rows.map((f: any) => f.following_id));
    const contacts = rows.map((f: any) => ({
      userId:      f.following_id,
      displayName: allowedContactNames.has(f.following_id as string) ? (f.profiles?.display_name ?? null) : null,
      handle:      f.profiles?.handle ?? null,
      avatarUrl:   f.profiles?.avatar_url ?? null,
    }));

    res.status(200).json({ contacts });
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "safe-return trusted-contacts: threw");
    sendError(res, "degraded_unavailable", "Your contacts could not be loaded. Please try again.");
  }
});

// ── GET /api/me/safe-return/sessions/:id/contacts ─────────────────────────────
// List contacts attached to a session (supports "Share Location Now" picker)

router.get("/me/safe-return/sessions/:id/contacts", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const db = getServiceClient() ?? client;
  {
    const flag = await isFlagEnabled(db, "safe_return_enabled");
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
    if (flag === "off") { res.status(200).json({ contacts: [], featureEnabled: false }); return; }
  }

  const sessionRead = await getSessionById(db, req.params.id, user.id);
  if (!sessionRead.ok) {
    req.log.error({ reason: sessionRead.reason, sessionId: req.params.id }, "safe-return session contacts: session read failed");
    sendError(res, "degraded_unavailable", "We could not load this session. Please try again.");
    return;
  }
  const session = sessionRead.value;
  if (!session) {
    sendError(res, "not_found", "Session not found"); return;
  }

  // This is the "Share Location Now" picker. An empty list means "you nominated
  // nobody"; the `catch`/`?? []` pair used to produce that same empty list from
  // an unreadable table, so a user looking for someone to send their location to
  // was shown a screen saying they had no one.
  try {
    const { data: rows, error } = await db
      .from("safe_return_contacts")
      .select("id, contact_user_id, contact_method, contact_name, can_receive_live_location")
      .eq("session_id", session.id);

    if (error) {
      req.log.error({ err: error, sessionId: session.id }, "safe-return session contacts: read failed");
      sendError(res, "degraded_unavailable", "Your contacts could not be loaded. Please try again.");
      return;
    }

    const contacts = ((rows as any[]) ?? []).map((r: any) => ({
      id:                    r.id,
      contactUserId:         r.contact_method === "in_app" ? r.contact_user_id ?? null : null,
      contactName:           r.contact_name ?? null,
      canReceiveLiveLocation: r.contact_method === "in_app" && !!r.contact_user_id && !!r.can_receive_live_location,
    }));

    res.status(200).json({ ok: true, contacts, ...(await shareReceiptsReady(db) && { shareReceipts: true }) }); // the phone then asks for a receipt of its start
  } catch (err) {
    req.log.error({ err, sessionId: session.id }, "safe-return session contacts: threw");
    sendError(res, "degraded_unavailable", "Your contacts could not be loaded. Please try again.");
  }
});

// ── GET /api/me/safe-return/contacts/:userId/passport ─────────────────────────
//
// §21 TABLE 22, Safety row: "restricted purpose-specific context only". The
// `safety` variant is the narrowest projection in the system — handle,
// verification, and whether §24 marks this relationship blocked/unavailable.
// Deliberately no name, no avatar, no location, no trust, no availability: a
// safety surface needs to identify a person and know the relationship is
// intact, and nothing else.
//
// The PURPOSE is the authorisation (`allowSafetyContext`): a safe-return
// contact link in either direction. Without one there is no safety question to
// answer, and the route refuses rather than projecting the restricted shape —
// the restricted shape is what a permitted viewer sees of a blocked person, not
// a consolation prize for an unrelated one.
router.get("/me/safe-return/contacts/:userId/passport", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const db = getServiceClient() ?? client;
  {
    const flag = await isFlagEnabled(db, "safe_return_enabled");
    if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
    if (flag === "off") { res.status(200).json({ passport: null, featureEnabled: false }); return; }
  }

  const { userId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(userId)) { sendError(res, "invalid_payload", "Invalid user id"); return; }

  const gate = await allowSafetyContext(db, user.id, userId);
  if (!gate.allowed) { sendError(res, "forbidden", "No safety relationship with this user"); return; }

  try {
    // OWNERSHIP, NOT A FLAG CHECK. Safe Return does not depend on Locate My
    // Friends (Map spec §23 lists them as two SEPARATE purpose-bound location
    // scopes: "Locate My Friends: temporary group-scoped approximate/precise"
    // and "Safe Return: purpose-bound precise location"), and the `safety`
    // variant projects handle / verified / blocked and no traveler state at
    // all. Until this argument existed, the shared Passport assembler still
    // SELECTed `locate_friends_members` and `locate_friends_sessions` on this
    // request and threw the answer away — a cross-feature read of a disabled
    // feature's storage, ungated, on a safety surface.
    //
    // `crewSignal: "excluded"` states the contract instead of inheriting
    // whatever `locate_friends_enabled` happens to be set to, so turning that
    // flag on can never quietly hand this read back to Safe Return.
    const passport = await buildConsumerProjection(db, "safety", userId, user.id, {
      crewSignal: "excluded",
    });
    if (!passport) { sendError(res, "not_found", "User not found"); return; }
    // Recheck after assembly. The traveler can close the session while we read.
    if (!(await allowSafetyContext(db, user.id, userId)).allowed) {
      sendError(res, "forbidden", "No safety relationship with this user");
      return;
    }
    res.status(200).json({ passport });
  } catch (err) {
    req.log.error({ err, userId }, "safe-return contact passport projection failed");
    sendError(res, "db_error", "Could not load contact passport");
  }
});

// Restore the traveler's stop controls after a restart or an uncertain write.
// Like stop, this remains available when new starts have been switched off.
router.get("/me/safe-return/sessions/:id/live-shares", async (req, res) => {
  res.set("Cache-Control","private, no-store");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = getServiceClient() ?? auth.client;
  const flag = await isFlagEnabled(db, "safe_return_enabled");
  if (flag === "unknown") { sendFlagUnknown(res, "safe_return_enabled"); return; }
  if (flag === "off") { sendError(res, "feature_disabled"); return; }
  const sessionId = req.params.id;
  const cursor = z.string().uuid().optional().safeParse(req.query.after);
  if (!z.string().uuid().safeParse(sessionId).success || !cursor.success) {
    sendError(res, "invalid_payload", "Invalid session or share cursor"); return;
  }
  const page = await listSenderShares(db, sessionId, auth.user.id, cursor.data);
  // The page itself is filtered by BOTH owner and session. Check that the
  // session is still open after reading, even when the page would be empty.
  const session = await getSessionById(db, sessionId, auth.user.id);
  if (!session.ok || !page) {
    sendError(res,"degraded_unavailable","Could not check location shares. Please retry."); return;
  }
  if (!session.value || !sessionCarriesLiveShare(session.value.status)) {
    sendError(res,"not_found","No open Safe Return session"); return;
  }
  const now = Date.now();
  const shares = page.shares.filter(row => Date.parse(row.expiresAt) > now);
  res.json({ sessionId, shares, next: page.next, ...(shares.length > 0 && { seen: await sharedAreaState(db, auth.user.id) }) }); // `seen`: whether those contacts are shown an area, never which
});

export default router;

// ── Live share recipient notice (WP-04, lane tm-events) ───────────────────────
// Appended at the foot so the census-cited lines above keep their numbers; the
// service is imported lazily for the same reason (the import block is cited).
async function noticeLiveShareRecipient(
  db: any,
  req: any,
  input: { shareId: string; sharerId: string; recipientUserId: string | null; expiresAt: string | null },
): Promise<{ notified: boolean; reason?: string }> {
  try {
    const { notifyLiveShareRecipient } = await import("../services/safeReturn/SafeReturnLiveShareNotifier.js");
    return await notifyLiveShareRecipient(db, input);
  } catch (err) {
    // The share itself started; say the contact may not know, never that they do.
    req.log?.error({ err, shareId: input.shareId }, "safe-return live-share: recipient notice failed");
    return { notified: false, reason: "notice_failed" };
  }
}

import { planScopeAdmitsViewer, gemsUndecided } from "../domain/trips/policies/privateAnchorAccess.js";
import { planItemAccessFor, withholdPrivatePlanItems } from "../services/safeReturn/safeReturnPlanItemAccess.js"; import { withPlanTime } from "../server/trips/planItemTimes.js"; import { localHourOf } from "../domain/trips/services/PlanItemTime.js";
import { prepareLayoverSafeReturn, bindLayoverSafeReturn, guardLayoverSafeReturnMutation, readTimerLayover } from "../services/airport/LayoverSafeReturnService.js";

/**
 * The session and the contact were read before the share was inserted, so either
 * can have been closed or withdrawn since. Read the whole grant again before the
 * traveller or the contact hears of it. A share that is no longer allowed is
 * stopped and nobody is notified. A stop that found nothing active means that it
 * was ended or replaced from another device, so a newer share may be open.
 *
 * No answer is not a refusal. Starting a share may already have ended the earlier
 * one to the same contact, so this one can be all they have: it stays open, and
 * the traveller hears that it is not confirmed and that the contact was not told.
 * It shows nobody more than it may, because each look at it reads the grant again.
 */
async function confirmStartedShare(db: any, req: any, res: any, share: { id: string; userId: string; sessionId: string }, replayed = false): Promise<boolean> {
  const read = () => readCurrentGrant(db, share.id, share.userId).catch(() => ({ error: "unavailable" as const }));
  let grant = await read();
  for (const wait of [100, 300]) {
    if (!("error" in grant) || grant.error !== "unavailable") break;
    await new Promise((resolve) => setTimeout(resolve, wait));
    grant = await read();
  }
  if (!("error" in grant)) return true;
  if (grant.error === "unavailable") {
    req.log.warn({ shareId: share.id }, "safe-return live-share start: the share could not be read back; it stays open");
    sendError(res, "degraded_unavailable", replayed ? "Sharing and notification are unconfirmed. Check your live shares before trying again." : UNCONFIRMED_START);
    return false;
  }
  const stopped = await stopShareSettled(db, share.id, share.userId, share.sessionId);
  req.log.warn({ shareId: share.id, reason: grant.error, stop: stopped.outcome }, "safe-return live-share start: grant not current after insert");
  if (stopped.outcome !== "ok") {
    sendError(res, "degraded_unavailable", "We could not confirm that sharing started. Your earlier share may have ended too. Check your live shares.");
  } else {
    sendError(res, "conflict", "This session or contact changed, so sharing did not start.", { reason: "not_started" });
  }
  return false;
}

/** What the traveller hears when a start may have been stored. It must not read as "sharing failed": they check, and never start blindly again. */
const UNCONFIRMED_START = "We could not confirm that sharing started. It may be on, but your contact has not been told. Your earlier share may have ended too. Check your live shares.";

// A keyed phone sends only the nested form. Old servers require a top-level
// contact ID, so a rolling downgrade cannot silently turn a retry into an insert.
const keyedShareStart = z.object({
  reviewedShare: z.object({
    recipientContactId: z.string().uuid(), reviewedRecipientUserId: z.string().uuid().nullable(),
    durationMinutes: z.number().int().min(5).max(240), requestId: z.string().uuid(), recoverOnly: z.boolean(),
  }).strict(),
}).strict().transform(value => value.reviewedShare);

/**
 * A retry asks for the notice as the first attempt did: that one may have stopped
 * after the share was stored and before the contact was told. The notice has one id
 * per share and person, so they are told once. If it is not there now, an earlier
 * attempt may still have told them, and the traveller hears that it is not known.
 */
function replayedNotice(replayed: boolean, notice: { notified: boolean; reason?: string }): { notified: boolean | null; reason?: string } {
  return !replayed || notice.notified || notice.reason === "recipient_not_on_portava" ? notice : { notified: null, reason: "previous_delivery_unknown" };
}

/** A layover's timer has its own rules. `error` stays the code that older apps know; `reason` and `message` say why. */
function refuseForLayover(res: any, refusal: { status: number; reason: string }): void {
  const { status, reason } = refusal;
  const message = reason === "layover_deadline_cannot_extend"
    ? "This timer ends when you need to be back at the airport, so it cannot be extended."
    : reason === "record_airport_arrival_on_layover"
      ? "This timer belongs to your layover. Open the layover and report that you are back at the airport to close it."
      : "We could not check the layover of this timer, so nothing was changed. Please try again.";
  res.status(status).json({ error: reason, reason, message, ...(status === 503 ? { retryable: true } : {}) });
}

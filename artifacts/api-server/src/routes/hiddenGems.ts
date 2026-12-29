import { readCountryScope } from "../lib/destinationScope.js";
import { readCanonicalPlaceVisibility } from '../lib/places/placeGovernance.js';
import { isCanonicalPlaceAdmissionError } from '../lib/discoveryPlaceGovernance.js';
/**
 * Hidden Gems routes
 *
 * POST   /api/hidden-gems              — submit a new gem
 * GET    /api/hidden-gems              — list/filter/rank
 * GET    /api/hidden-gems/saved        — caller's saved gems
 * GET    /api/hidden-gems/layover-safe — layover-safe gems filtered by time window
 * GET    /api/hidden-gems/trip-city/:tripId — gems for a trip's destination city
 * GET    /api/hidden-gems/:id          — single gem detail
 * PATCH  /api/hidden-gems/:id          — owner/guide edit
 * POST   /api/hidden-gems/:id/save     — save a gem
 * DELETE /api/hidden-gems/:id/save     — unsave a gem
 * POST   /api/hidden-gems/:id/verify-visit  — GPS check-in
 * POST   /api/hidden-gems/:id/report   — report a gem
 * GET    /api/hidden-gems/nearby        — proximity-ranked gems
 * POST   /api/hidden-gems/:id/share-telegraph — share to Telegraph
 * POST   /api/hidden-gems/:id/plan     — add to trip plan
 *
 * Admin (requires profiles.role = 'admin'):
 * GET    /api/admin/hidden-gems/pending          — pending queue
 * GET    /api/admin/hidden-gems/reported         — reported gems
 * GET    /api/admin/hidden-gems/guide-applications — guide applications
 * POST   /api/admin/hidden-gems/:id/verify       — admin verify/hide gem
 * POST   /api/admin/hidden-gems/:id/sensitive    — mark sensitive
 * POST   /api/admin/hidden-gems/:id/merge        — merge duplicate
 * POST   /api/admin/local-guides/:userId/status  — approve/demote guide
 *
 * Privacy: HiddenGemPrivacyGuard is called on every response before serialising.
 *          Protected gems: exact coords NEVER returned.
 *          LLM calls (Compass): protected gems excluded entirely.
 */
import { Router } from "express";
import { randomUUID } from "node:crypto"; import { recordGemContributionSignal, recordGemAcceptedSignal, recordGemArrivalIfAttributable } from "../lib/mediaAnalytics.js"; import { notifyGemApproved } from "../services/notifications/gemApprovalNotifier.js";
import { z } from "zod"; import { gemVisitWords, heldColumns, holdsNewPosts } from "../lib/delayedPosting.js"; import { wordForNewPost } from "../lib/postPlaceWordRead.js";
import { requireUser, sendError, canEditPlan, optionalUserFromToken } from "../lib/http.js"; import { guardTelegraphThreadWrite, sendThreadWriteRefusal } from "../lib/telegraphThreadWrite.js"; import { textOfPayload } from "../domain/telegraph/policies/groupControlsPolicy.js";
import { getServiceClient } from "../lib/supabase.js"; import { canSeePlanItemLocation, gemsUndecided, planScopeAdmitsViewer, PLAN_ITEM_PRIVACY_COLUMNS, type PlanItemAccess, type PlanRowLike } from "../domain/trips/policies/privateAnchorAccess.js"; import { planItemAccessFor, findVisibleSourcedPlanItem, readAcceptedTripMembers } from "../server/trips/privateAnchorShares.js"; import { refuseIfTrustRestricted } from "../lib/discoveryTrustGate.js"; import { refuseTripActionIfRestricted } from "../lib/tripTrustGate.js";
import {
  tripKernelClient,
  readCommandEnvelope,
  executeTripCommand,
  sendKernelRejection,
  setTripVersionHeader,
} from "../domain/trips/commands/tripKernel.js";
import {
  submitGem,
  getGem,
  listGems,
  updateGem,
  updateGemAsGuide,
  saveGem,
  unsaveGem,
  listSavedGems,
} from "../services/hiddenGems/HiddenGemService.js";
import { findNearbyGems } from "../services/hiddenGems/HiddenGemDiscoveryService.js"; import { openGemSubmission, replayGemSubmission } from "../services/hiddenGems/gemSubmissionReplay.js";
import {
  applyGemPrivacy,
  applyGemPrivacyBatch, gemVisibleTo, newestFirst, readVisibleGems, mayDiscloseGemIdentity, mayOpenGem, gemSharedByItsSubmitter, GEM_PLAN_SOURCE, GEM_PLAN_SOURCE_BESIDE, GEM_PLAN_SOURCES, NEIGHBORHOOD_SHOWN_LEVELS,
} from "../services/hiddenGems/HiddenGemPrivacyGuard.js"; import { CIRCLE_UNREADABLE, gemViewerAmongOwners, gemViewerFor, type GemReader, type GemViewer } from "../services/hiddenGems/gemViewer.js";
import {
  recordGpsCheckin,
  recordGuideVerification,
  recordAdminVerification,
} from "../services/hiddenGems/HiddenGemVerificationService.js";
import {
  reportGem,
  markSensitive,
  hideGem,
  mergeDuplicate,
  resolveGemReport,
  getPendingQueue,
  getReportedGems,
  getGuideApplications,
  getSensitiveGems,
  getDuplicateCandidates,
} from "../services/hiddenGems/HiddenGemModerationService.js";
import {
  applyForGuide,
  getGuideProfile,
  recordContribution,
  setGuideStatus,
} from "../services/hiddenGems/LocalGuideService.js";
import {
  recordGemContribution,
  batchDeriveGemProjections,
  deriveGemProjection,
} from "../services/hiddenGems/HiddenGemContributionService.js";
import { visibleGemDistanceKm } from "../lib/mapSearch.js"; import { GEM_CONTRIBUTION_TYPES } from "../lib/hiddenGemState.js"; import { storedMediaRef } from "../lib/storedMediaRef.js"; import { namesAnotherPersonsFile, OTHER_PERSONS_FILE_REFUSAL } from "../lib/mediaPathOwnership.js";
import { logDiscoveryServe, DiscoveryServePoint } from "../lib/discoveryServeLog.js";  import { stampServedRecommendations, exposureForResponse, serveClockOf } from "../lib/discoveryRecommendationRecord.js";  // census-discovery §48 — serve point 11's response carries the ids its serve-log rows do

import { fetchBlockedSet } from "../lib/blocks.js"; import { isExcluded, readPairExclusion } from "../lib/exclusionSet.js"; import { gemIdAsStored, gemPageDoor, gemRefusal, type GemRefusal } from "../services/hiddenGems/gemDoor.js"; import { isAdmin, RoleUnreadableError } from "../lib/requireAdmin.js"; import { GemLevelError } from "../services/hiddenGems/gemAdminLevel.js"; import { gemWithdrawn } from "../services/hiddenGems/gemWithdrawal.js";  import { layoverGemWindow, gemsUnderLayoverMode, certifiedWindowKeys, LAYOVER_WINDOW_UNREADABLE_MESSAGE } from "../lib/discoveryLayoverGems.js";  // census-discovery §56 (A13/A14): the layover window is the certified snapshot's

const router = Router(); router.param("id", (req, _res, next, id: string) => { req.params.id = gemIdAsStored(id); next(); }); // every ":id" here is a gem's

// ── Feature flag helper ───────────────────────────────────────────────────────

async function isFlagEnabled(db: any, flag: string): Promise<boolean> {
  try {
    const { data } = await db
      .from("feature_flags")
      .select("enabled")
      .eq("flag", flag)
      .maybeSingle();
    return !!(data as any)?.enabled;
  } catch {
    return false;
  }
}

// ── Validation schemas ─────────────────────────────────────────────────────────

const VALID_CATEGORIES = [
  "food", "drink", "nature", "culture", "adventure", "nightlife",
  "wellness", "local_secret", "market", "viewpoint", "transport", "other",
] as const;

const VALID_SENSITIVITY = [
  "public", "approximate", "reveal_after_save",
  "reveal_after_acceptance", "protected",
] as const;

const VALID_REPORT_REASONS = [
  "inaccurate", "unsafe", "outdated", "duplicate", "spam", "offensive", "other",
] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VALID_CROWD_LEVELS = ["quiet", "moderate", "busy", "very_busy"] as const;
const VALID_VISIBILITIES = ["public", "circle_only", "private"] as const;

export const submitSchema = z.object({
  name: z.string().min(1).max(200),
  category: z.enum(VALID_CATEGORIES),
  city: z.string().min(1).max(100),
  country: z.string().max(100).optional().nullable(),
  neighborhood: z.string().max(100).optional().nullable(),
  description: z.string().max(2000).optional().nullable(),
  latitude: z.number().min(-90).max(90).optional().nullable(),
  longitude: z.number().min(-180).max(180).optional().nullable(),
  approxLatitude: z.number().min(-90).max(90).optional().nullable(),
  approxLongitude: z.number().min(-180).max(180).optional().nullable(),
  vibeTags: z.array(z.string().max(50)).max(10).optional(),
  priceRange: z.enum(["free", "$", "$$", "$$$", "$$$$"]).optional().nullable(),
  safetyNotes: z.string().max(1000).optional().nullable(),
  bestTimeToGo: z.string().max(300).optional().nullable(),
  layoverSafe: z.boolean().optional(),
  minimumLayoverMinutes: z.number().int().min(0).max(1440).optional().nullable(),
  sensitivityLevel: z.enum(VALID_SENSITIVITY).optional(),
  imageUrl: storedMediaRef.optional().nullable(), // the bare post-media/<path> POST /media/upload returns: z.url() refused it, so a picked photo 400'd the whole save
  // ── Fields required by the dedicated "Add a Gem" creation flow ──────────────
  /**
   * canonicalPlaceId — UUID of the verified place from the places table.
   * Required when sourceConfirmation is provided (dedicated gem creation flow).
   * Must be a valid UUID; raw coordinates or free-text names are rejected.
   */
  canonicalPlaceId: z.string().uuid().optional().nullable(),
  /**
   * sourceConfirmation — the submitter's explicit attestation that the
   * submitted media actually depicts the selected place. Must be true when
   * present; submitting false or omitting it while providing canonicalPlaceId
   * is rejected with 422.
   */
  sourceConfirmation: z.boolean().optional(),
  /** Visibility for the gem (defaults to 'public' when omitted). */
  visibility: z.enum(VALID_VISIBILITIES).optional().nullable(),
  /** Accessibility information (optional). */
  accessibility: z.string().max(500).optional().nullable(),
  /** Crowd level estimate (optional). */
  crowdLevel: z.enum(VALID_CROWD_LEVELS).optional().nullable(),
  /** UUID of the trip to attach this gem to at submission time (optional). */
  tripId: z.string().uuid().optional().nullable(),
});

const updateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional().nullable(),
  safetyNotes: z.string().max(1000).optional().nullable(),
  bestTimeToGo: z.string().max(300).optional().nullable(),
  localEtiquette: z.string().max(500).optional().nullable(),
  vibeTags: z.array(z.string().max(50)).max(10).optional(),
  priceRange: z.enum(["free", "$", "$$", "$$$", "$$$$"]).optional().nullable(),
  sensitivityLevel: z.enum(VALID_SENSITIVITY).optional(),
  layoverSafe: z.boolean().optional(),
  minimumLayoverMinutes: z.number().int().min(0).max(1440).optional().nullable(),
});

const reportSchema = z.object({
  reason: z.enum(VALID_REPORT_REASONS),
  notes: z.string().max(500).optional(),
});

const checkinSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  tripId: z.string().uuid().optional().nullable(),
});

// §16.3 structured gem contribution — an observation, never a canonical flip.
const contributionSchema = z.object({
  contributionType: z.enum(GEM_CONTRIBUTION_TYPES),
  notes: z.string().max(500).optional().nullable(), originMediaId: z.string().uuid().optional().nullable(),
});

// ── Helper: resolve caller ID from bearer token (optional auth) ───────────────

// ── Vote + review aggregate batch enrichment (gems) ──────────────────────────

type GemAgg = { worthItCount: number; avgRating: number | null; reviewCount: number };

async function batchFetchGemAggregates(
  sc: ReturnType<typeof getServiceClient>,
  gemIds: string[],
): Promise<Map<string, GemAgg>> {
  const result = new Map<string, GemAgg>();
  if (!sc || gemIds.length === 0) return result;
  try {
    const [votesRes, reviewsRes] = await Promise.all([
      sc
        .from("place_votes")
        .select("entity_id, vote")
        .eq("entity_type", "gem")
        .in("entity_id", gemIds),
      sc
        .from("reviews")
        .select("entity_id, rating")
        .eq("entity_type", "place")
        .in("entity_id", gemIds)
        .eq("state", "published"),
    ]);
    for (const row of (votesRes.data ?? []) as any[]) {
      const id = row.entity_id as string;
      if (!result.has(id)) result.set(id, { worthItCount: 0, avgRating: null, reviewCount: 0 });
      if (row.vote === "worth_it") result.get(id)!.worthItCount++;
    }
    const reviewsByGem = new Map<string, number[]>();
    for (const row of (reviewsRes.data ?? []) as any[]) {
      const id = row.entity_id as string;
      if (!reviewsByGem.has(id)) reviewsByGem.set(id, []);
      if (row.rating != null) reviewsByGem.get(id)!.push(parseFloat(String(row.rating)));
    }
    for (const [id, ratings] of reviewsByGem) {
      if (!result.has(id)) result.set(id, { worthItCount: 0, avgRating: null, reviewCount: 0 });
      const entry = result.get(id)!;
      entry.reviewCount = ratings.length;
      if (ratings.length > 0) {
        entry.avgRating =
          Math.round((ratings.reduce((s, r) => s + r, 0) / ratings.length) * 10) / 10;
      }
    }
  } catch { /* non-fatal */ }
  return result;
}

async function resolveCallerId(req: any, sc: any): Promise<string | null> {
  const authHeader = req.headers.authorization ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token) return null;
  // optionalUserFromToken (lib/accountStateGate.ts), not a bare auth.getUser, which
  // skipped the ban gate: a banned or suspended token kept its caller standing here.
  // It THROWS 403 (restricted) / 503 (state unreadable) to the global handler; an
  // Auth call that itself throws is still anonymous, as the old catch made it.
  const user = await optionalUserFromToken(sc, token.trim(), { log: req.log, authThrowIsAnonymous: true });
  return user?.id ?? null;
}

// ── POST /api/hidden-gems — submit a new gem ───────────────────────────────────

router.post("/hidden-gems", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return; if (await refuseIfTrustRestricted(res, getServiceClient(), auth.user.id, "messaging")) return; // census-discovery §84 / TRV2-08: messaging (lane C reading)
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }

  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const parsed = submitSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const submission = await openGemSubmission(req, res, sc, user.id, parsed.data); if (!submission) return; if (namesAnotherPersonsFile(parsed.data.imageUrl, user.id)) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; } // Idempotency-Key: a retry gets the gem it already made; a new gem takes no photo that names another person
  // ── Dedicated "Add a Gem" flow validation ─────────────────────────────────
  // When canonicalPlaceId OR sourceConfirmation is present in the payload (i.e.
  // the request came from the dedicated gem-creation UI, not a legacy path),
  // enforce the full set of required gem-creation fields:
  //   1. sourceConfirmation must be exactly true (not false, not omitted).
  //   2. canonicalPlaceId must be a non-empty, well-formed UUID that resolves
  //      to a live, non-duplicate place row.
  //
  // Callers cannot bypass the attestation requirement by omitting sourceConfirmation
  // while providing canonicalPlaceId — the presence of either field triggers
  // the full validation gate.
  // Free-text names, raw coordinates, hashtags, or unconfirmed media are blocked.
  const isGemCreationFlow =
    parsed.data.canonicalPlaceId !== undefined ||
    parsed.data.sourceConfirmation !== undefined;

  if (isGemCreationFlow) {
    if (parsed.data.sourceConfirmation !== true) {
      res.status(422).json({
        error: "invalid_payload",
        message:
          "You must confirm that the submitted media actually depicts the selected place. " +
          "Illustrative images and unrelated media are not accepted.",
      });
      return;
    }

    // canonicalPlaceId is optional — a freehand gem (no linked place) may omit
    // it and still submit. Only validate when the caller actually supplies one.
    const cpid = parsed.data.canonicalPlaceId;
    if (cpid !== null && cpid !== undefined) {
      if (!UUID_RE.test(cpid)) {
        res.status(422).json({
          error: "invalid_payload",
          message:
            "The linked place ID is not a valid UUID. " +
            "Please select a place from the autocomplete list.",
        });
        return;
      }

      // Verify the canonicalPlaceId actually exists in the places table.
      const { data: placeRow } = await sc
        .from("places")
        .select("id, status")
        .eq("id", cpid)
        .maybeSingle();

      const governance = await readCanonicalPlaceVisibility(sc, [cpid]);
      if (!governance.ok) { sendError(res, "degraded_unavailable", "Linked place could not be checked"); return; }
      if (!placeRow || !governance.visibleIds.has(cpid)) {
        res.status(422).json({
          error: "invalid_payload",
          message: "The selected place could not be verified. Please search and select the location again.",
        });
        return;
      }

      if ((placeRow as any).status === "duplicate") {
        res.status(422).json({
          error: "invalid_payload",
          message: "The selected place has been merged into another record. Please search and select the location again.",
        });
        return;
      }
    }
  }

  // ── tripId validation ────────────────────────────────────────────────────────
  // When the caller provides a tripId, verify:
  //   1. The trip exists and is active or upcoming.
  //   2. The caller is on it (readAcceptedTripMembers, as at every other gem door).
  //   3. The caller may edit its plan, because attaching writes to it.
  // Client-side filtering is not sufficient; enforce this server-side. What cannot
  // be read is answered as such, before anything is stored: 503 and not "no such trip".
  if (parsed.data.tripId) {
    const [tripRes, members] = await Promise.all([
      sc
        .from("trips")
        .select("id, status")
        .eq("id", parsed.data.tripId)
        .maybeSingle(),
      readAcceptedTripMembers(sc, parsed.data.tripId),
    ]);
    if (tripRes.error || !members) {
      sendError(res, "degraded_unavailable", TRIP_UNREADABLE);
      return;
    }
    const tripRow = tripRes.data as any;
    if (!tripRow) {
      res.status(422).json({ error: "invalid_payload", message: "Trip not found." });
      return;
    }

    const allowedStatuses = ["active", "upcoming"];
    if (!allowedStatuses.includes(tripRow.status)) {
      res.status(422).json({
        error: "invalid_payload",
        message: "Gems can only be attached to active or upcoming trips.",
      });
      return;
    }

    if (!members.has(user.id)) {
      res.status(403).json({
        error: "forbidden",
        message: "You are not a member of this trip.",
      });
      return;
    }
    if (!await mayAttachToPlan(res, sc, parsed.data.tripId, user.id)) {
      return;
    }
  }

  try {
    const gem = await submitGem(sc, { ...parsed.data, submittedBy: user.id, id: submission.id });
    const safe = await applyGemPrivacy(gem, sc, user.id);
    if (!safe) { sendError(res, "not_found", "Gem not found"); return; }
    res.status(201).json({ ok: true, gem: safe }); recordGemContributionSignal(sc, { userId: user.id, gemId: String((gem as any).id), kind: "gem_submission" });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    if (submission.id && err?.code === "23505" && await replayGemSubmission(res, sc, user.id, submission.id, parsed.data)) return; sendError(res, "db_error", err.message);
  }
});

// ── GET /api/hidden-gems — list/filter ────────────────────────────────────────

router.get("/hidden-gems", async (req, res) => {
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const callerId = await resolveCallerId(req, sc);
  const callerTripId = (req.query.tripId as string) || null;

  const opts: any = {
    limit: Math.min(parseInt(req.query.limit as string) || 40, 100),
  };
  if (req.query.city) opts.city = req.query.city as string;
  const countryScope = readCountryScope(req.query.countryCode); // opt-in destination scope; a malformed code is refused, never ignored (that would widen it)
  if (!countryScope.ok) { sendError(res, "invalid_payload", "countryCode must be an ISO 3166-1 alpha-2 code"); return; }
  if (countryScope.code) opts.countryCode = countryScope.code;
  if (req.query.neighborhood) opts.neighborhood = req.query.neighborhood as string;
  if (req.query.category) opts.category = req.query.category as string;
  const layoverWindow = req.query.layoverSafe === "1" ? await layoverGemWindow(sc, callerId) : null;  // §56 (A14): see GET /hidden-gems/layover-safe below
  if (layoverWindow?.kind === "refused") { sendError(res, "degraded_unavailable", LAYOVER_WINDOW_UNREADABLE_MESSAGE); return; }
  if (layoverWindow) { opts.layoverSafe = true; if (layoverWindow.kind === "certified") opts.minLayoverMinutes = layoverWindow.minutes;
    else if (req.query.availableMinutes) opts.minLayoverMinutes = parseInt(req.query.availableMinutes as string); }  // not in a layover: the caller's hypothetical, as before
  if (req.query.verificationLevel) opts.verificationLevel = req.query.verificationLevel as string;
  if (req.query.submittedBy)       opts.submittedBy = req.query.submittedBy as string;

  // tripId filter: return gems explicitly attached to this trip.
  // Requires auth + the caller must be on the trip (its owner or accepted, whatever the role).
  if (callerTripId && UUID_RE.test(callerTripId) && !opts.submittedBy) {
    // Auth is required for this filtered view.
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { user } = auth;

    // Verify the trip exists and the caller is on it. The detail door asks the same
    // (resolveGemCoords), so the two agree about a co-host and a viewer. A read
    // that failed says nothing about the trip or the caller, and is
    // answered as a failure.
    const [tripRes, members] = await Promise.all([
      sc
        .from("trips")
        .select("id")
        .eq("id", callerTripId)
        .maybeSingle(),
      readAcceptedTripMembers(sc, callerTripId),
    ]);
    if (tripRes.error || !members) {
      sendError(res, "degraded_unavailable", TRIP_UNREADABLE);
      return;
    }
    if (!tripRes.data) {
      sendError(res, "not_found", "Trip not found");
      return;
    }

    if (!members.has(user.id)) {
      res.status(403).json({ error: "forbidden", message: "You are not a member of this trip." });
      return;
    }

    try {
      // hidden_gems has no trip_id column — a gem's attachment to a trip is
      // recorded in trip_plan_items (source_type in GEM_PLAN_SOURCES, source_id =
      // gem id), the same table /:id/plan writes to. Resolve the gem ids via
      // that join table first, then fetch the gems themselves.
      const { data: planItems, error: planItemsErr } = await sc
        .from("trip_plan_items")
        .select("id, source_id, removed_at, creator_id, location_is_private, privacy_scope" satisfies `${string}, ${typeof PLAN_ITEM_PRIVACY_COLUMNS}`) // census-trips §81: another member's PRIVATE plan item names its place by source_id — the gem IS the location
        .eq("trip_id", callerTripId)
        .in("source_type", [...GEM_PLAN_SOURCES]); if (planItemsErr) return sendError(res, "degraded_unavailable", "We could not read this trip's plan right now. Please try again shortly."); const planAccess = await planItemAccessFor(sc, callerTripId, user.id); if (gemsUndecided(planAccess, planItems as PlanRowLike[])) return sendError(res, "degraded_unavailable", TRIP_UNREADABLE);
      const gemIdsForTrip = await gemIdsShownInTrip(sc, (planItems ?? []) as PlanRowLike[], planAccess); if (!gemIdsForTrip) return sendError(res, "degraded_unavailable", TRIP_UNREADABLE);
      const reader = await listReader(res, sc, user.id); if (!reader) return; const { blocked, viewer } = reader; const { data: tripGems, error: tripGemsErr } = gemIdsForTrip.length
        ? await readVisibleGems(viewer, (visible) => visible(sc
            .from("hidden_gems")
            .select("*")
            .in("id", gemIdsForTrip)
            .eq("status", "active"))
            .order("created_at", { ascending: false })
            .limit(opts.limit), { order: newestFirst("created_at"), limit: opts.limit })
        : { data: [] as any[], error: null }; if (tripGemsErr) return sendError(res, "db_error", tripGemsErr.message);
      const open = await ofOpenSubmitters(req, res, sc, user.id, withoutBlocked(tripGems, blocked)); if (!open) return; const safe = await applyGemPrivacyBatch(open, sc, viewer, callerTripId);
      const gemIds = (safe as any[]).map((g: any) => g.id as string);
      const agg = await batchFetchGemAggregates(sc, gemIds);
      const enriched = (safe as any[]).map((g: any) => {
        const a = agg.get(g.id);
        return a ? { ...g, worthItCount: a.worthItCount, avgRating: a.avgRating, reviewCount: a.reviewCount } : g;
      });
      return res.json({ gems: enriched, total: enriched.length });
    } catch (err: any) {
      return sendError(res, "db_error", err.message);
    }
  }

  // submittedBy: return gems submitted by a specific user (public guide profile queries)
  if (opts.submittedBy) {
    try {
      const reader = await listReader(res, sc, callerId, [opts.submittedBy]); if (!reader) return; const { blocked, viewer } = reader; const { data: userGems, error: userGemsErr } = await readVisibleGems(viewer, (visible) => visible(sc
        .from("hidden_gems")
        .select("*")
        .eq("submitted_by", opts.submittedBy)
        .eq("status", "active"))
        .order("created_at", { ascending: false })
        .limit(opts.limit)); if (userGemsErr) return sendError(res, "db_error", userGemsErr.message);
      const open = await ofOpenSubmitters(req, res, sc, callerId, withoutBlocked(userGems, blocked)); if (!open) return; const safe = await applyGemPrivacyBatch(open, sc, viewer, callerTripId);
      const gemIds2 = (safe as any[]).map((g: any) => g.id as string);
      const agg2 = await batchFetchGemAggregates(sc, gemIds2);
      const enriched2 = (safe as any[]).map((g: any) => {
        const a = agg2.get(g.id);
        return a ? { ...g, worthItCount: a.worthItCount, avgRating: a.avgRating, reviewCount: a.reviewCount } : g;
      });
      return res.json({ gems: enriched2, total: enriched2.length });
    } catch (err: any) {
      return sendError(res, "db_error", err.message);
    }
  }
  if (layoverWindow?.kind === "certified" && layoverWindow.minutes < 1) { res.json({ gems: [], total: 0 }); return; }  // §56: a certified window with no usable minutes admits nothing — never "no filter"
  try {
    // Use weighted discovery ranking (verif weight + saves + visits + vibe-tag match)
    const { discoverGems } = await import("../services/hiddenGems/HiddenGemDiscoveryService.js");
    const reader = await listReader(res, sc, callerId); if (!reader) return; const { blocked, viewer } = reader; const ranked = await discoverGems(sc, { viewer, blockedIds: blocked,
      city: opts.city,
      countryCode: opts.countryCode,
      neighborhood: opts.neighborhood,
      category: opts.category,
      layoverSafe: opts.layoverSafe,
      availableMinutes: opts.minLayoverMinutes,
      limit: opts.limit,
    });
    const open = await ofOpenSubmitters(req, res, sc, callerId, ranked.map((r) => r.gem as any)); if (!open) return; const rawGems = await keepRecommendations(sc, callerId, open, recommendedGem);
    const gatedGems = await gemsUnderLayoverMode(sc, callerId, layoverWindow, await applyGemPrivacyBatch(rawGems, sc, viewer, callerTripId), "GET /hidden-gems"); if (!gatedGems.ok) { sendError(res, "degraded_unavailable", gatedGems.message); return; } const safe = gatedGems.gems;  // §56 (A14): in Layover mode, only the certified action universe
    const gemIds3 = (safe as any[]).map((g: any) => g.id as string);
    const [agg3, projections3] = await Promise.all([
      batchFetchGemAggregates(sc, gemIds3),
      batchDeriveGemProjections(sc, rawGems),
    ]);
    const enriched3 = (safe as any[]).map((g: any) => {
      const a = agg3.get(g.id);
      const p = projections3.get(g.id);
      const base = a ? { ...g, worthItCount: a.worthItCount, avgRating: a.avgRating, reviewCount: a.reviewCount } : { ...g };
      if (p) { base.gemState = p.gemState; base.gemConfidence = p.gemConfidence; }
      return base;
    });
    res.json({ gems: stampServedRecommendations(enriched3, exposureForResponse(res, callerId ?? null)), total: enriched3.length, ...certifiedWindowKeys(layoverWindow, gatedGems.summary) });  // §48 DV-40 — every served gem carries its exposure id, anonymous included

    // Serve point 11 — this route ranks (discoverGems: verification weight +
    // saves + visits + vibe-tag match) and served its results to users while
    // writing no rank_events row of any kind, so Discovery analytics could not
    // see hidden gems at all — not the impressions, and therefore not the
    // outcomes either, because POST /rank-events/outcome resolves an outcome by
    // finding the impression row it upgrades.
    //
    // AFTER res.json and un-awaited: logDiscoveryServe never throws and is
    // itself gated on discovery_serve_log_enabled, so this adds no latency and
    // cannot fail the request. It no-ops for anonymous callers, because
    // rank_events.user_id is NOT NULL.
    void logDiscoveryServe(sc, {
      userId:     callerId ?? "",
      servePoint: DiscoveryServePoint.HIDDEN_GEMS,
      route:      "GET /hidden-gems", ...serveClockOf(exposureForResponse(res, callerId ?? null)),  // §48 — the SAME exposure the response carries
      items:      enriched3.map((g: any) => ({ id: String(g.id), kind: "gem" as const })),
      context:    {
        city:         opts.city ?? null,
        neighborhood: opts.neighborhood ?? null,
        category:     opts.category ?? null,
        layoverSafe:  opts.layoverSafe === true,
      },
    });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── GET /api/hidden-gems/saved — caller's saved gems ─────────────────────────

router.get("/hidden-gems/saved", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  try {
    const reader = await listReader(res, sc, user.id); if (!reader) return; const { blocked, viewer } = reader; const gems = await ofOpenSubmitters(req, res, sc, user.id, withoutBlocked(await listSavedGems(sc, viewer), blocked)); if (!gems) return;
    const safe = await applyGemPrivacyBatch(gems, sc, viewer);
    const gemIds = (safe as any[]).map((g: any) => g.id as string);
    const agg = await batchFetchGemAggregates(sc, gemIds);
    const enriched = (safe as any[]).map((g: any) => {
      const a = agg.get(g.id);
      return a ? { ...g, worthItCount: a.worthItCount, avgRating: a.avgRating, reviewCount: a.reviewCount } : g;
    });
    res.json({ gems: enriched, total: enriched.length });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── GET /api/hidden-gems/layover-safe — time-window filtered ─────────────────

router.get("/hidden-gems/layover-safe", async (req, res) => {
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }
  if (!await isFlagEnabled(sc, "hidden_gems_layover_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  // census-discovery §56 (A13/A14): in a LIVE layover the window is the certified snapshot's `usableMinutes` and the
  // query figure is ignored — it can neither widen nor narrow it; only a caller who is in no layover states a hypothetical.
  const callerId = await resolveCallerId(req, sc);
  const window = await layoverGemWindow(sc, callerId);
  if (window.kind === "refused") { sendError(res, "degraded_unavailable", LAYOVER_WINDOW_UNREADABLE_MESSAGE); return; }
  const availableMinutes = window.kind === "certified" ? window.minutes : parseInt(req.query.availableMinutes as string);
  if (window.kind === "stated" && (!Number.isFinite(availableMinutes) || availableMinutes < 1)) {
    sendError(res, "invalid_payload", "availableMinutes must be a positive integer");
    return;
  }
  const city = req.query.city as string | undefined;
  try {
    // A certified window with no usable minutes admits nothing — never "no filter", and never a 400 about the client.
    const reader = await listReader(res, sc, callerId); if (!reader) return; const { blocked, viewer } = reader; const open = await ofOpenSubmitters(req, res, sc, callerId, availableMinutes < 1 ? [] : await listGems(sc, { viewer, blockedIds: blocked, city, layoverSafe: true, minLayoverMinutes: availableMinutes })); if (!open) return; const gems = await keepRecommendations(sc, callerId, open, recommendedGem);
    const safe = await applyGemPrivacyBatch(gems, sc, viewer);
    const gated = await gemsUnderLayoverMode(sc, callerId, window, safe, "GET /hidden-gems/layover-safe"); if (!gated.ok) { sendError(res, "degraded_unavailable", gated.message); return; }
    res.json({ gems: gated.gems, total: gated.gems.length, availableMinutes, ...certifiedWindowKeys(window, gated.summary) });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── GET /api/hidden-gems/trip-city/:tripId — gems for a trip's city ───────────

router.get("/hidden-gems/trip-city/:tripId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const tripId = req.params.tripId;

  // Only for people on the trip: its destination is in the answer
  const members = await readAcceptedTripMembers(sc, tripId); if (!members) { sendError(res, "degraded_unavailable", TRIP_UNREADABLE); return; } if (!members.has(user.id)) { sendError(res, "not_found", "Trip not found"); return; } const { data: trip, error: tripErr } = await client
    .from("trips")
    .select("id, destination_city")
    .eq("id", tripId)
    .maybeSingle(); if (tripErr) { sendError(res, "degraded_unavailable", TRIP_UNREADABLE); return; }

  if (!trip) {
    sendError(res, "not_found", "Trip not found");
    return;
  }

  const city = (trip as any).destination_city?.split(",")[0]?.trim();
  if (!city) {
    res.json({ gems: [], total: 0 });
    return;
  }

  try {
    const reader = await listReader(res, sc, user.id); if (!reader) return; const { blocked, viewer } = reader; const open = await ofOpenSubmitters(req, res, sc, user.id, await listGems(sc, { viewer, blockedIds: blocked, city, limit: 30 })); if (!open) return; const gems = await keepRecommendations(sc, user.id, open, recommendedGem);
    const safe = await applyGemPrivacyBatch(gems, sc, viewer, tripId);
    const gemIds = (safe as any[]).map((g: any) => g.id as string);
    const agg = await batchFetchGemAggregates(sc, gemIds);
    const enriched = (safe as any[]).map((g: any) => {
      const a = agg.get(g.id);
      return a ? { ...g, worthItCount: a.worthItCount, avgRating: a.avgRating, reviewCount: a.reviewCount } : g;
    });
    res.json({ gems: enriched, total: enriched.length, city });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── GET /api/hidden-gems/nearby — proximity-ranked gems ──────────────────────
// NOTE: registered here (before /:id) so Express doesn't swallow "nearby" as an id.

const nearbySchema = z.object({
  lat:      z.coerce.number().min(-90).max(90),
  lng:      z.coerce.number().min(-180).max(180),
  radiusKm: z.coerce.number().min(0.1).max(100).optional().default(5),
  category: z.string().optional(),
  limit:    z.coerce.number().int().min(1).max(50).optional().default(30),
});

router.get("/hidden-gems/nearby", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const parsed = nearbySchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid query");
    return;
  }

  try {
    const reader = await listReader(res, sc, user.id); if (!reader) return; const { blocked, viewer } = reader; const near = await findNearbyGems(sc, parsed.data.lat, parsed.data.lng, parsed.data.radiusKm, { viewer, blockedIds: blocked, // read before ranking: a blocked person's gem is neither ranked, served nor logged
      category: parsed.data.category,
      limit: parsed.data.limit,
    });

    const open = await ofOpenSubmitters(req, res, sc, user.id, near, (r) => r.gem as any); if (!open) return; const ranked = await keepRecommendations(sc, user.id, open, (r) => recommendedGem(r.gem as any)); const projections = await batchDeriveGemProjections(sc, ranked.map((r) => r.gem));
    const projected = await Promise.all(
      ranked.map(async ({ gem }) => {
        const safe = await applyGemPrivacy(gem, sc, viewer);
        if (!safe) return null;
        const p = projections.get((gem as any).id);
        return {
          ...safe,
          distanceKm: visibleGemDistanceKm(safe, parsed.data.lat, parsed.data.lng),
          ...(p ? { gemState: p.gemState, gemConfidence: p.gemConfidence } : {}),
        };
      }),
    );
    const gems = projected.filter(gem => gem !== null); // Response and impression positions must match.
    res.json({ ok: true, gems: stampServedRecommendations(gems, exposureForResponse(res, user.id)) });  // §48 DV-40 — every served gem carries its exposure id

    // Serve point 11 — same reasoning as GET /hidden-gems above; the `route`
    // field is what separates the two in the corpus. findNearbyGems ranks by
    // proximity, so this is also a ranked-in-request serve.
    void logDiscoveryServe(sc, {
      userId:     user.id,
      servePoint: DiscoveryServePoint.HIDDEN_GEMS,
      route:      "GET /hidden-gems/nearby", ...serveClockOf(exposureForResponse(res, user.id)),  // §48 — the SAME exposure the response carries
      items:      gems.map((g: any) => ({ id: String(g.id), kind: "gem" as const })),
      // Never the caller's coordinates — spec §8: precise GPS is not logged.
      context:    { radiusKm: parsed.data.radiusKm, category: parsed.data.category ?? null },
    });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── GET /api/hidden-gems/:id — detail ─────────────────────────────────────────

router.get("/hidden-gems/:id", async (req, res) => {
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const callerId = await resolveCallerId(req, sc);
  const callerTripId = (req.query.tripId as string) || null;

  try {
    const gem = await getGem(sc, req.params.id);
    if (!gem) { sendError(res, "not_found", "Gem not found"); return; }
    let adminView = false; // Non-active gems (pending / hidden / merged) are only visible to owner or admin, "Only me" too, and "My circle" to the people in the submitter's circle besides,
    const { refusal, viewer } = await gemPageDoor(sc, gem, callerId); if (refusal) { // and so is a gem behind a block: an administrator has to be able to read what was reported. The role is read only when the answer would be a refusal
      // Renamed from `isAdmin` when the shared predicate arrived: a local
      // `const isAdmin` would shadow the import inside this block and make
      // its own initialiser a TDZ ReferenceError.
      const callerIsAdmin = callerId && callerId !== (gem as any).submitted_by ? await isAdmin(sc, callerId) : false; // on their own gem, which is refused only when they removed it, they are its submitter
      // 404, not 403 — this branch is reached while composing a response for
      // a caller who may not know the gem exists, and saying "forbidden"
      // would confirm that it does.
      if (!callerIsAdmin) { sendGemRefusal(res, refusal); return; } adminView = true;
    } else if (callerId && (gem as any).submitted_by !== callerId && !NEIGHBORHOOD_SHOWN_LEVELS.includes((gem as any).sensitivity_level)) adminView = await isAdmin(sc, callerId).catch(() => false); // whoever reviews it reads the neighbourhood that everybody else is not shown; a role that cannot be read shows nothing more
    // Everybody else has passed the rule of the page and of the actions on it (gemPageDoor).
    const safe = await applyGemPrivacy(gem, sc, viewer, callerTripId, { adminView });
    if (!safe) { sendError(res, "not_found", "Gem not found"); return; } Object.assign(safe, mayReactInPublic(gem, callerId));

    // Derive the §16 semantic state + numeric confidence at read time from the
    // gem's existing signals + structured contributions (never stored). Reads no
    // coordinate values beyond presence, so it is privacy-neutral.
    const projection = await deriveGemProjection(sc, gem);
    (safe as any).gemState = projection.gemState;
    (safe as any).gemConfidence = projection.gemConfidence; (safe as any).visitOutcomes = await import("../services/hiddenGems/HiddenGemOutcomeService.js").then((m) => m.readGemOutcomeSummary(sc, String((gem as any).id))).catch(() => ({ determined: false, reason: "unreadable" })); // §16.1 OUTCOME: verified visits linked to what the visitor reported (census-media §21)

    // Attach guide profile if gem has guide_verified_by
    let guideProfile: any = null;
    if ((gem as any).guide_verified_by) {
      guideProfile = await guideCardFor(sc, String((gem as any).guide_verified_by), callerId);
    }

    // Attach saved state for authenticated callers
    let savedByMe = false;
    if (callerId) {
      const { data: saveRow } = await sc
        .from("hidden_gem_saves")
        .select("gem_id")
        .eq("gem_id", req.params.id)
        .eq("user_id", callerId)
        .maybeSingle();
      savedByMe = !!saveRow;
    }

    res.json({ gem: safe, guideProfile, savedByMe });
  } catch (err: any) { if (err instanceof RoleUnreadableError) throw err; // 503: whether the caller may see it is not known
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── PATCH /api/hidden-gems/:id — owner/guide edit ─────────────────────────────

router.patch("/hidden-gems/:id", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  } if (await refuseIfTrustRestricted(res, sc, user.id, "messaging")) return; // census-discovery (lead ruling D-24): editing a gem is submitting public content

  try {
    const rawPatch = Object.fromEntries(
      Object.entries(parsed.data).filter(([, v]) => v !== null),
    ) as Parameters<typeof updateGem>[3];

    // Determine if caller is an active guide (but not the owner)
    const guide = await getGuideProfile(sc, user.id);
    const isActiveGuide = guide && (guide as any).status === "active";

    // Fetch gem to check ownership
    const existing = await getGem(sc, req.params.id);
    if (!existing) { sendError(res, "not_found", "Gem not found"); return; } if (await refuseHiddenGem(res, sc, existing, user.id)) return;
    const isOwner = (existing as any).submitted_by === user.id;

    let updated: any;
    if (isOwner) {
      // Owners may change all fields
      updated = await updateGem(sc, req.params.id, user.id, rawPatch);
    } else if (isActiveGuide) {
      // Guides may only touch community-knowledge fields
      const guidePatch: Parameters<typeof updateGemAsGuide>[3] = {};
      if (rawPatch.safetyNotes    !== undefined) guidePatch.safetyNotes    = rawPatch.safetyNotes;
      if (rawPatch.bestTimeToGo   !== undefined) guidePatch.bestTimeToGo   = rawPatch.bestTimeToGo;
      if (rawPatch.localEtiquette !== undefined) guidePatch.localEtiquette = rawPatch.localEtiquette;
      if (rawPatch.vibeTags       !== undefined) guidePatch.vibeTags       = rawPatch.vibeTags;
      updated = await updateGemAsGuide(sc, req.params.id, user.id, guidePatch);
    } else {
      sendError(res, "forbidden", "Only the gem owner or an active local guide can edit this gem");
      return;
    }

    const safe = await applyGemPrivacy(updated, sc, user.id);
    if (!safe) { sendError(res, "not_found", "Gem not found"); return; }

    // Record guide contribution for any active guide (including owner-guides)
    if (isActiveGuide) {
      const ct = parsed.data.safetyNotes ? "safety_notes"
        : parsed.data.bestTimeToGo ? "best_time"
        : parsed.data.localEtiquette ? "etiquette"
        : "gem_submitted";
      await recordContribution(sc, user.id, req.params.id, ct).catch(() => {});
    }

    res.json({ ok: true, gem: safe });
  } catch (err: any) {
    if ((err as any).code === "not_a_guide") {
      sendError(res, "forbidden", err.message); return;
    } if (err instanceof GemLevelError) { sendError(res, GEM_LEVEL_ANSWERS[err.code], err.message); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── POST /api/hidden-gems/:id/save ────────────────────────────────────────────

router.post("/hidden-gems/:id/save", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  try {
    const gem = await getGem(sc, req.params.id); if (!gem) { sendError(res, "not_found", "Gem not found"); return; } if (!await pageReader(res, sc, gem, user.id)) return; const result = await saveGem(sc, req.params.id, user.id); // a save reveals a reveal_after_save place, so it takes the detail screen's rule
    // `saveCountIncremented` is reported, not inferred. The save row is durable
    // either way (that is what `ok`/`alreadySaved` claim); the counter is a
    // separate fact, and a false here means hidden_gems.save_count is now
    // behind hidden_gem_saves for this gem. See saveGem() for why that matters.
    res.json({
      ok: true,
      alreadySaved: result.alreadySaved,
      saveCountIncremented: result.saveCountIncremented,
    });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── DELETE /api/hidden-gems/:id/save ─────────────────────────────────────────

router.delete("/hidden-gems/:id/save", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  try {
    const result = await unsaveGem(sc, req.params.id, user.id);
    res.json({ ok: true, removed: result.removed });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── POST /api/hidden-gems/:id/verify-visit — GPS check-in ─────────────────────

router.post("/hidden-gems/:id/verify-visit", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }
  if (!await isFlagEnabled(sc, "hidden_gem_verification_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const parsed = checkinSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const { latitude, longitude, tripId } = parsed.data;

  try {
    const known = await getGem(sc, req.params.id); if (!known) { sendError(res, "not_found", "Gem not found"); return; } const reader = await pageReader(res, sc, known, user.id); if (!reader) return; const result = await recordGpsCheckin(sc, req.params.id, user.id, latitude, longitude, tripId, reader.viewer);

    if (result.error === "gem_not_found") { sendError(res, "not_found", "Gem not found"); return; }
    if (result.error === "gem_not_active") { sendError(res, "invalid_payload", "Gem is not active"); return; } const noPoint = CHECKIN_WITHOUT_A_POINT[result.error ?? ""]; if (noPoint) { sendError(res, "invalid_payload", noPoint); return; } if (!result.repeated) if (result.ok && !result.isSuspicious) recordGemArrivalIfAttributable(sc, { userId: user.id, gemId: req.params.id });

    // Fire-and-forget: Passport stamp + suggested memory after verified visit
    if (!result.repeated) if (result.ok && !result.isSuspicious) {
      void (async () => {
        try {
          const { data: passportFlag } = await sc
            .from("feature_flags").select("enabled").eq("flag", "hidden_gems_passport_enabled").maybeSingle();
          if (!(passportFlag as any)?.enabled) return;

          const { createStamp } = await import("../services/passport/PassportStampService.js"); const { awardPlaceStampForCheckin } = await import("../services/passport/PlaceStampService.js"); // census-passport P61, lead ruling D-84
          const { createSuggestedMemory } = await import("../services/passport/PassportMemoryService.js");

          // Load gem for city/country context (we need it for the stamp)
          const gem = await getGem(sc, req.params.id);
          if (!gem) return; void awardPlaceStampForCheckin(sc, { userId: user.id, placeId: (gem as any).canonical_place_id ?? null, lat: latitude, lng: longitude, city: (gem as any).city ?? null, country: (gem as any).country ?? null, tripId: tripId ?? null, sourceType: "hidden_gem_visit" }); // census-passport P61 (D-84): this GPS-verified, non-suspicious visit is a check-in at the gem's canonical place; the service gates on passport_place_stamps_enabled and the protected-zone policy, and never throws

          const stampResult = await createStamp(sc, {
            userId: user.id,
            stampType: "city",
            country: (gem as any).country ?? null,
            city: (gem as any).city ?? null,
            tripId: tripId ?? null,
            verificationLevel: "checkin",
            sourceType: "hidden_gem_visit",
          });

          // §20 ledger (TABLE 21): this is the ONLY producer of
          // `hidden_gem_verified`, the sole type behind the projection's
          // `hiddenGems` headline count — which was structurally zero for every
          // traveller until now. Only reached when the check-in is
          // GPS-verified and not flagged suspicious (see the guard above).
          const { recordContributionIfEnabled } = await import(
            "../services/passport/PassportContributionService.js"
          );
          void recordContributionIfEnabled(sc, {
            userId: user.id,
            eventType: "hidden_gem_verified",
            sourceType: "hidden_gem_visit",
            sourceId: req.params.id,
            verificationLevel: "checkin",
            metadata: {
              city: (gem as any).city ?? null,
              country: (gem as any).country ?? null,
              category: "hidden_gem",
            },
          });

          if (stampResult?.isNew) {
            const { data: memFlag } = await sc
              .from("feature_flags").select("enabled").eq("flag", "passport_memories_enabled").maybeSingle();
            if ((memFlag as any)?.enabled) {
              await createSuggestedMemory(sc, {
                userId: user.id,
                title: gemVisibleTo(gem as any, null) ? `Hidden Gem: ${(gem as any).name}` : "Visited a hidden gem", // accepting it can publish it, and it outlives the circle
                country: (gem as any).country ?? null,
                city: (gem as any).city ?? null,
                neighborhood: gemVisibleTo(gem as any, null) ? (gem as any).neighborhood ?? null : null,
                category: "hidden_gem",
                tripId: tripId ?? null,
                sourceType: "hidden_gem_visit",
                verificationLevel: "checkin",
                suggestionReason: "You visited a hidden gem",
              } as any);
            }
          }
        } catch { /* non-fatal */ }
      })();
    }

    // Fire-and-forget: Pulse post after verified non-suspicious GPS check-in
    if (!result.repeated) if (result.ok && !result.isSuspicious) {
      void (async () => {
        try {
          const { data: pulseFlag } = await sc
            .from("feature_flags").select("enabled").eq("flag", "hidden_gems_pulse_enabled").maybeSingle();
          if (!(pulseFlag as any)?.enabled) return;

          const gem = await getGem(sc, req.params.id);
          if (!gem || !mayDiscloseGemIdentity(gem as any, null)) return; // the post is public, so it names only a gem everybody may be told about: no owner exception

          // Insert a Pulse post tagged to the gem's city — no exact coords.
          //
          // supabase-js resolves on a database error, so the `catch` below was
          // dead code for a refused insert. The cost is user-visible and was
          // invisible to us: the traveller checked in, the response said the
          // check-in succeeded (it did), and the post they expect to see on
          // Pulse simply never exists. Non-fatal by design — the check-in is the
          // action, the post is a side effect, and failing the request over it
          // would be worse — but no longer silent.
          const { error: postErr } = await sc.from("posts").insert({
            author_id: user.id,
            content: gemVisitWords((gem as any).name, (gem as any).city, await wordForNewPost(sc, user.id)),
            visibility: "public",
            category: "hidden_gem_checkin", ...((await holdsNewPosts(sc, user.id)) ? { ...heldColumns(null, { lat: latitude, lng: longitude }), location_privacy_mode: "city_only", location_city: (gem as any).city ?? null, location_country: (gem as any).country ?? null, location_lat: latitude, location_lng: longitude, location_source: "gps" } : {}), // written by Rumazi on the spot, so it waits like any other post with a place
          });
          if (postErr) {
            req.log?.warn(
              { err: postErr, gemId: req.params.id, userId: user.id, code: "gem_checkin_pulse_post_failed" },
              "hiddenGems: check-in Pulse post not written — the check-in itself still stands",
            );
          }
        } catch (err) {
          req.log?.warn(
            { err, gemId: req.params.id, userId: user.id, code: "gem_checkin_pulse_post_failed" },
            "hiddenGems: check-in Pulse post threw — the check-in itself still stands",
          );
        }
      })();
    }

    res.json({
      ok: result.ok,
      visitId: result.visitId,
      distanceM: result.distanceM,
      withinRange: result.withinRange,
      trustLevel: result.trustLevel,
      isSuspicious: result.isSuspicious,
      verificationUpgraded: result.verificationUpgraded,
      ...(result.error ? { error: result.error } : {}),
    });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── POST /api/hidden-gems/:id/report — no block test: who was blocked may still report ──

router.post("/hidden-gems/:id/report", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const parsed = reportSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  try {
    const known = await getGem(sc, req.params.id); const viewer = known && await gemViewerAmongOwners(sc, user.id, (known as any).visibility === "circle_only" ? [(known as any).submitted_by] : []); if (known && !viewer) { sendError(res, "degraded_unavailable", CIRCLE_UNREADABLE); return; } if (!known || !mayOpenGem(known as any, viewer)) { sendError(res, "not_found", "Gem not found"); return; } const result = await reportGem(sc, req.params.id, user.id, parsed.data.reason, parsed.data.notes);
    res.json({ ok: true, alreadyReported: result.alreadyReported });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── POST /api/hidden-gems/:id/contribute — §16.3 structured contribution ──────
// Records one of the nine structured contribution types as an OBSERVATION. It
// feeds gem confidence and the derived state; it NEVER flips canonical status on
// its own (§16.3). Returns the freshly-derived projection so the client can show
// the updated (still community-derived, not canonically-flipped) state.

router.post("/hidden-gems/:id/contribute", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return; if (await refuseIfTrustRestricted(res, getServiceClient(), auth.user.id, "messaging")) return; // census-discovery §84 / TRV2-08: messaging (lane C reading)
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const parsed = contributionSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  try {
    const known = await getGem(sc, req.params.id); if (!known) { sendError(res, "not_found", "Gem not found"); return; } const reader = await pageReader(res, sc, known, user.id); if (!reader) return; const result = await recordGemContribution(
      sc, req.params.id, user.id, parsed.data.contributionType, parsed.data.notes ?? null, reader.viewer,
    );

    if (result.error === "gem_not_found") { sendError(res, "not_found", "Gem not found"); return; }
    if (result.error === "gem_not_active") { sendError(res, "invalid_payload", "Gem is not active"); return; }
    if (result.error === "invalid_contribution_type") { sendError(res, "invalid_payload", "Invalid contribution type"); return; }
    if (!result.ok) { sendError(res, "db_error", "Failed to record contribution"); return; } if (!result.alreadyObserved) recordGemContributionSignal(sc, { userId: user.id, gemId: req.params.id, kind: parsed.data.contributionType, originMediaId: parsed.data.originMediaId ?? null });

    // Re-derive the projection so the caller sees the state as it now reads.
    const gem = await getGem(sc, req.params.id);
    const projection = gem ? await deriveGemProjection(sc, gem) : null;

    res.json({
      ok: true,
      contributionId: result.contributionId,
      alreadyObserved: result.alreadyObserved,
      gemState: projection?.gemState ?? null,
      gemConfidence: projection?.gemConfidence ?? null,
    });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── POST /api/hidden-gems/:id/share-telegraph — share to Telegraph ────────────

router.post("/hidden-gems/:id/share-telegraph", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const threadId = req.body?.threadId;
  if (!threadId || typeof threadId !== "string") { sendError(res, "invalid_payload", "threadId is required"); return; }

  // The shared Telegraph send guard — the five gates every other door into
  // `messages` holds (census-telegraph §42): the messaging stop, membership (with
  // its read error BOUND, so an outage is 503 and not "not a member"), the 1:1
  // block, the end-to-end-encryption refusal (this card is plaintext JSON and
  // must not be written into an E2EE thread), and the burst limit. This door
  // used to check membership only, with the read's error dropped. Before even
  // that, threadId came straight from the body and any authenticated user could
  // post into ANY thread id they could guess.
  const guard = await guardTelegraphThreadWrite(client, threadId, user.id, { groupSend: { text: textOfPayload(req.body) } });
  if (!guard.ok) {
    sendThreadWriteRefusal(res, guard);
    return;
  }
  // `messages_thread_id_fkey` only proves the thread exists; the guard above is
  // what proves the sender belongs to it and may write there now. The insert
  // below checks its own result: a refused write is not a share.
  // (census-telegraph §42.2 named this door KNOWN WEAK.)

  try {
    const gem = await getGem(sc, req.params.id);
    if (!gem) { sendError(res, "not_found", "Gem not found"); return; }
    // Active only, for its owner too: the card is read by the others in the chat
    if (!await pageReader(res, sc, gem, user.id)) return; if ((gem as any).status !== "active") {
      sendError(res, "forbidden", "Only a published gem can be shared to a chat."); return;
    }
    if (!gemVisibleTo(gem as any, null)) { sendError(res, "forbidden", "Only a public gem can be shared to a chat."); return; } // the card is read by the others in the chat, so the owner exception does not apply (services/telegraph/shareables.ts)
    // Run through the privacy guard — single choke-point for all coord/neighborhood disclosure
    const safe = await applyGemPrivacy(gem, sc, user.id);
    if (!safe) { sendError(res, "not_found", "Gem not found"); return; }

    const sensitivityLevel = (safe as any).sensitivity_level ?? (safe as any).sensitivityLabel;
    const isProtected = sensitivityLevel === "protected";

    const card: Record<string, unknown> = {
      type: "hidden_gem",
      gemId: (safe as any).id,
      name: (safe as any).name,
      category: (safe as any).category,
      city: (safe as any).city,
      country: (safe as any).country ?? null,
      // Protected gems: strip neighborhood — exact location must never leak via Telegraph
      neighborhood: isProtected ? null : ((safe as any).neighborhood ?? null),
      sensitivityLabel: sensitivityLevel,
      verificationLevel: (safe as any).verificationLevel ?? (safe as any).verification_level,
      priceRange: (safe as any).priceRange ?? (safe as any).price_range ?? null,
      vibeTags: (safe as any).vibeTags ?? (safe as any).vibe_tags ?? [],
    };

    // Insert Telegraph message with the gem card embedded as JSON in body
    // (messages has body — not content — and no metadata column).
    const { error: insertErr } = await client
      .from("messages")
      .insert({
        thread_id: threadId,
        sender_id: user.id,
        body: JSON.stringify({
          ...card,
          text: `📍 Shared a hidden gem: ${(gem as any).name} in ${(gem as any).city}`,
        }),
        msg_type: "card",
        subtype: "hidden_gem",
      });

    if (insertErr) { req.log?.warn?.({ err: insertErr, threadId }, "hidden gem share: message insert refused"); sendError(res, "db_error", "The gem could not be shared. Please try again."); return; } res.json({ ok: true, card });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── POST /api/hidden-gems/:id/plan — add to trip plan ────────────────────────

router.post("/hidden-gems/:id/plan", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "hidden_gems_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const tripId = req.body?.tripId;
  if (!tripId) { sendError(res, "invalid_payload", "tripId is required"); return; }

  // tripId is caller-supplied and was previously written straight through with
  // no membership or plan-edit check at all, so any authenticated user could
  // add an item to any trip id they could guess. Same shape as
  // routes/compassAutopilot.ts: null means the trip does not exist, false means
  // it does but this user may not edit its plan.
  const permitted = await canEditPlan(sc, tripId, user.id);
  if (permitted === null) { sendError(res, "not_found", "Trip not found"); return; }
  if (!permitted) { sendError(res, "forbidden", "You don't have permission to edit this trip's plan"); return; } if (await refuseTripActionIfRestricted(res, sc, tripId, user.id, "change_shared_plan")) return; // census-trips §84 / TRV2-08 (lane C reading)

  try {
    const gem = await getGem(sc, req.params.id);
    if (!gem) { sendError(res, "not_found", "Gem not found"); return; } if (!await pageReader(res, sc, gem, user.id)) return;

    // Duplicate guard, mirroring routes/plan.ts. trip_plan_items_source_uniq
    // (trip_id, source_type, source_id) means a second tap raises 23505, which
    // becomes a db_error and is then SANITIZED to "A database error occurred" —
    // so the client cannot tell a duplicate from a real failure. Return the
    // established 409 shape instead.
    // supabase-js RESOLVES on a DB error, so an unbound `error` read an
    // unreadable trip_plan_items as "not in the plan yet" and fell through to
    // the ADD_PLAN below — which is exactly the 23505-sanitized-to-
    // "A database error occurred" outcome the 409 above exists to prevent, and
    // on the kernel path a genuine duplicate gem row in the trip plan.
    // Lead ruling D-65 (census-trips §87.3): only an item this caller may see is a duplicate — another member's
    // PRIVATE item for this gem is theirs alone, and a 409 naming it would say where they privately plan to be.
    const { item: existing, error: existingErr } = await findOwnOrVisibleGemItem(client, tripId, user.id, gem);
    if (existingErr) {
      req.log.error({ err: existingErr, tripId }, "hidden gem plan duplicate check failed — refusing to add");
      sendError(res, "db_error", existingErr.message);
      return;
    }
    if (existing) {
      res.status(409).json({ error: "duplicate", message: "This gem is already in your trip plan" });
      return;
    } const beside = await needsItemBeside(sc, tripId, user.id, gem);

    // Location reveal follows sensitivity rules
    const coords = await (async () => {
      const { resolveGemCoords } = await import("../services/hiddenGems/HiddenGemPrivacyGuard.js");
      return resolveGemCoords(gem as any, sc, user.id, (gem as any).submitted_by ?? null, tripId);
    })();

    const planItem = {
      trip_id: tripId,
      // creator_id is NOT NULL and required by the generated Insert type
      // (database.types.ts: `creator_id: string`), while added_by is optional
      // (`added_by?: string | null`). This insert set only added_by, so every
      // call violated NOT NULL and this endpoint has never once added a gem to
      // a plan — which is also why the missing authorization check above was
      // latent rather than exploited. routes/plan.ts sets creator_id likewise.
      creator_id: user.id,
      added_by: user.id,
      source_type: beside ? GEM_PLAN_SOURCE_BESIDE : GEM_PLAN_SOURCE,
      source_id: (gem as any).id,
      title: (gem as any).name,
      description: (gem as any).description ?? null,
      location_name: (gem as any).name,
      city: (gem as any).city,
      country: (gem as any).country ?? null,
      // Only what this caller may see (resolveGemCoords); a point that is not exact is not stored
      lat: coords.coordsPrecision === "exact" ? coords.lat : null,
      lng: coords.coordsPrecision === "exact" ? coords.lng : null,
      category: (gem as any).category,
    };

    // Trip Kernel path (§4.1 ADD_PLAN, capability crew). canEditPlan above is
    // the authorization; the kernel re-checks crew. This is the ONE writer whose
    // row needs migration 2590: added_by / description / city / country are
    // not in a 2500 function's ADD_PLAN column list (it drops them silently),
    // so the flag must not be flipped ahead of 2590 where this route matters.
    // creator_id is not sent — the kernel stamps the actor, which is what the
    // insert sends. location_is_private is the table default the insert relies
    // on, sent explicitly. Off => the insert below.
    const kernel = await tripKernelClient(sc);
    let kernelPlanItemId: string | null = null;
    if (kernel) {
      const env = readCommandEnvelope(req);
      if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
      const { trip_id: _tripId, creator_id: _creatorId, ...rest } = planItem;
      const r = await executeTripCommand(kernel, {
        commandId: randomUUID(),
        tripId,
        actorUserId: user.id,   // always from token
        expectedTripVersion: env.expectedTripVersion,
        idempotencyKey: env.idempotencyKey,
        type: "ADD_PLAN",
        payload: { ...rest, location_is_private: true },
      });
      if (!r.ok) { if (await inPlanMeanwhile(client, r.code, tripId, user.id, gem)) { res.status(409).json({ error: "duplicate", message: "This gem is already in your trip plan" }); return; } sendKernelRejection(res, r, req.log); return; }
      setTripVersionHeader(res, r.version);
      kernelPlanItemId = r.result.id;
    }

    // trip-kernel:legacy-path — flag-off twin of ADD_PLAN above.
    const { data, error } = kernelPlanItemId
      ? { data: { id: kernelPlanItemId }, error: null }
      : await client
      .from("trip_plan_items")
      .insert(planItem)
      .select("id")
      .single();

    if (error) { if (await inPlanMeanwhile(client, error.code, tripId, user.id, gem)) { res.status(409).json({ error: "duplicate", message: "This gem is already in your trip plan" }); return; } sendError(res, "db_error", error.message); return; }

    res.status(201).json({ ok: true, planItemId: (data as any).id });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── Local Guide profile ───────────────────────────────────────────────────────

router.get("/hidden-gems/guides/:userId", async (req, res) => {
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "local_guides_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  try {
    const guide = await getGuideProfile(sc, req.params.userId);
    if (!guide || (guide as any).status !== "active") {
      sendError(res, "not_found", "Guide not found");
      return;
    }
    res.json({ guide });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

router.post("/hidden-gems/guides/apply", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isFlagEnabled(sc, "local_guides_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const bio = typeof req.body?.bio === "string" ? req.body.bio.slice(0, 500) : undefined;
  const cityExpertise = Array.isArray(req.body?.cityExpertise) ? req.body.cityExpertise.slice(0, 10) : [];

  try {
    const profile = await applyForGuide(sc, user.id, bio, cityExpertise);
    res.status(201).json({ ok: true, guide: profile });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// ── Admin routes ──────────────────────────────────────────────────────────────

router.get("/admin/hidden-gems/pending", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }

  if (!await isAdmin(sc, user.id)) {
    sendError(res, "forbidden", "Admin access required"); return;
  }

  try {
    const queue = await getPendingQueue(sc, user.id);
    res.json({ queue });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

router.get("/admin/hidden-gems/reported", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }

  if (!await isAdmin(sc, user.id)) {
    sendError(res, "forbidden", "Admin access required"); return;
  }

  try {
    const gems = await getReportedGems(sc, user.id);
    res.json({ gems });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

router.get("/admin/hidden-gems/guide-applications", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }

  if (!await isAdmin(sc, user.id)) {
    sendError(res, "forbidden", "Admin access required"); return;
  }

  try {
    const applications = await getGuideApplications(sc);
    res.json({ applications });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

const adminVerifySchema = z.object({
  result: z.enum(["approved", "rejected", "hidden"]),
  notes: z.string().max(500).optional(),
});

router.get("/admin/hidden-gems/sensitive-gems", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isAdmin(sc, user.id)) { sendError(res, "forbidden", "Admin access required"); return; }
  try {
    const gems = await getSensitiveGems(sc, user.id);
    res.json({ gems });
  } catch (err: any) { sendError(res, "db_error", err.message); }
});

router.get("/admin/hidden-gems/duplicate-candidates", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!await isAdmin(sc, user.id)) { sendError(res, "forbidden", "Admin access required"); return; }
  try {
    const gems = await getDuplicateCandidates(sc, user.id);
    res.json({ gems });
  } catch (err: any) { sendError(res, "db_error", err.message); }
});

router.post("/admin/hidden-gems/:id/verify", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }

  if (!await isAdmin(sc, user.id)) {
    sendError(res, "forbidden", "Admin access required"); return;
  }

  if (await refusedOwnContent(req, res, sc, user.id, "hidden_gems", req.params.id)) return; const parsed = adminVerifySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  // Fetch gem's submitter before recording the verification (needed for stamp award).
  const { data: gemRow } = await sc
    .from("hidden_gems")
    .select("submitted_by, city, country, status, name, moderation_status")
    .eq("id", req.params.id)
    .maybeSingle(); if (gemWithdrawn(gemRow as any)) { sendError(res, "not_found", "Gem not found"); return; } // removed by its submitter: nothing to approve, and no audit row that says so

  try {
    const gemFound = await recordAdminVerification(sc, req.params.id, user.id, parsed.data.result, parsed.data.notes);  if (!gemFound) { sendError(res, "not_found", "Gem not found"); return; }  // WP-21: a missing gem is not an approval
    res.json({ ok: true });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
    return;
  }

  // census-media §21 — §44 "Contribution … accepted", attributed to the submitter.
  if (parsed.data.result === "approved" && gemRow && (gemRow as any).submitted_by) {
    recordGemAcceptedSignal(sc, { submitterId: String((gemRow as any).submitted_by), gemId: req.params.id }); if ((gemRow as any).status === "pending") void notifyGemApproved(sc, String((gemRow as any).submitted_by), req.params.id, (gemRow as any).name ?? null, req.log); // the submitter was told "it'll appear once approved", and then never told
  }

  // Fire-and-forget: award hidden_gem_explorer stamp to the submitter on approval.
  if (parsed.data.result === "approved" && gemRow && (gemRow as any).submitted_by) {
    const submitterId: string = (gemRow as any).submitted_by;
    void (async () => {
      try {
        const { awardStamp } = await import("../services/passport/StampAwardEngine.js");
        const { placelessAward, GEM_APPROVAL_STAMP_LOCATION_TEXT } = await import("../services/passport/nonPresenceStampAwards.js");
        // Approving a gem vouches for the GEM, not for where the submitter has
        // been (census-highlights-memories H4/H239): the stamp carries no city.
        const result = await awardStamp(sc, placelessAward({
          userId:        submitterId,
          definitionSlug: "hidden_gem_explorer",
          sourceType:    "hidden_gems",
          sourceId:      req.params.id,
        }));
        if (result.awarded) {
          const { NotificationService } = await import("../services/notifications/NotificationService.js");
          const { NotificationRouter }  = await import("../services/notifications/NotificationRouter.js");
          const notifSvc    = new NotificationService(sc);
          const notifRouter = new NotificationRouter(sc);
          const row = await notifSvc.create({
            userId:     submitterId,
            eventType:  "passport.stamp_earned",
            sourceType: "hidden_gems",
            sourceId:   req.params.id,
            params:     { location: GEM_APPROVAL_STAMP_LOCATION_TEXT },
          });
          if (row) await notifRouter.route(row);
        }
      } catch {}
    })();
  }
});

router.post("/admin/hidden-gems/:id/sensitive", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }

  if (!await isAdmin(sc, user.id)) {
    sendError(res, "forbidden", "Admin access required"); return;
  }

  const sensitivityLevel = req.body?.sensitivityLevel;
  if (!VALID_SENSITIVITY.includes(sensitivityLevel)) {
    sendError(res, "invalid_payload", "Invalid sensitivityLevel");
    return;
  }

  try {
    const gemFound = await markSensitive(sc, req.params.id, sensitivityLevel, user.id);  if (!gemFound) { sendError(res, "not_found", "Gem not found"); return; }  // tm-followups A2: a missing gem is not a success
    res.json({ ok: true });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; } if (err instanceof GemLevelError) { sendError(res, GEM_LEVEL_ANSWERS[err.code], err.message); return; } // their own gem: an administrator is its submitter there
    sendError(res, "db_error", err.message);
  }
});

router.post("/admin/hidden-gems/:id/merge", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }

  if (!await isAdmin(sc, user.id)) {
    sendError(res, "forbidden", "Admin access required"); return;
  }

  const canonicalGemId = req.body?.canonicalGemId;
  if (!canonicalGemId) { sendError(res, "invalid_payload", "canonicalGemId is required"); return; }  if (typeof canonicalGemId !== "string") { sendError(res, "invalid_payload", "canonicalGemId must be a gem id"); return; }  if (gemIdAsStored(canonicalGemId) === req.params.id) { sendError(res, "invalid_payload", "A gem cannot be merged into itself"); return; }

  try {
    if (await refusedOwnContent(req, res, sc, user.id, "hidden_gems", req.params.id) || await refusedOwnContent(req, res, sc, user.id, "hidden_gems", canonicalGemId)) return; const merge = await mergeDuplicate(sc, req.params.id, canonicalGemId);  if (merge !== "merged") { sendError(res, "not_found", merge === "canonical_not_found" ? "Canonical gem not found" : "Gem not found"); return; }  // tm-followups A2
    res.json({ ok: true });
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

// Resolve the reports against a gem. This is the exit from the reported-gems
// queue, which previously had none: reports accumulated and `hideGem` was
// imported but never called from any route, so nothing could ever act on them.
//
// The outcome is explicit rather than inferred from report_count, because this
// is also the only place a contribution costs its author trust. Upholding a
// report charges the author GEM_DISPUTED against guide_accuracy; dismissing one
// costs them nothing and restores the gem. Being reported is not a finding.
router.post("/admin/hidden-gems/:id/resolve-report", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }

  if (!await isAdmin(sc, user.id)) {
    sendError(res, "forbidden", "Admin access required"); return;
  }

  const outcome = req.body?.outcome;
  if (outcome !== "upheld" && outcome !== "dismissed") {
    sendError(res, "invalid_payload", "outcome must be 'upheld' or 'dismissed'"); return;
  }
  const note = typeof req.body?.note === "string" ? req.body.note : undefined;

  try {
    const result = await resolveGemReport(sc, req.params.id, user.id, outcome, note);
    if (!result.ok) { sendError(res, "not_found", "Gem not found"); return; }
    res.json(result);
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

router.post("/admin/local-guides/:userId/status", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }

  if (!await isAdmin(sc, user.id)) {
    sendError(res, "forbidden", "Admin access required"); return;
  }

  const status = req.body?.status;
  if (!["active", "suspended", "demoted"].includes(status)) {
    sendError(res, "invalid_payload", "status must be active | suspended | demoted");
    return;
  }

  try {
    const guide = await setGuideStatus(sc, req.params.userId, status);  if (!guide) { sendError(res, "not_found", "This user has no local guide profile"); return; }
    req.log?.info?.({ adminId: user.id, guideUserId: req.params.userId, status, verifiedAt: guide.verified_at }, "local guide status set via admin surface");  res.json({ ok: true, guide });  // the audit record of an admin guide decision (WP-21)
  } catch (err: any) {
    if (isCanonicalPlaceAdmissionError(err)) { sendError(res, "not_found", "Place not found"); return; }
    sendError(res, "db_error", err.message);
  }
});

export default router;

// ── Who may see a gem: visibility and blocks, for every door above ────────────
// The rule itself is HiddenGemPrivacyGuard.gemVisibleTo; blocks are both ways.
// Declared down here because docs/architecture cites lines of this file.

const BLOCKS_UNREADABLE = "We could not check your block list right now. Please try again shortly.";

/**
 * A check-in that cannot be measured. An HTTP refusal and not a 200 with a new
 * `error`: installed apps show any error they do not know as "flagged for review".
 */
const CHECKIN_WITHOUT_A_POINT: Readonly<Record<string, string | undefined>> = {
  place_not_exact: "This gem's exact place is hidden from you, so a visit cannot be verified by GPS.",
  place_unknown: "This gem has no exact place, so a visit cannot be verified by GPS.",
};

/** Everybody this caller blocked or was blocked by. Null: could not be read. Nobody, when signed out. */
async function callerBlocks(sc: any, callerId: string | null): Promise<Set<string> | null> {
  return callerId ? fetchBlockedSet(sc, callerId) : new Set<string>();
}

function withoutBlocked(gems: any[] | null | undefined, blocked: ReadonlySet<string>): any[] {
  return (gems ?? []).filter((gem) => !gem.submitted_by || !blocked.has(gem.submitted_by));
}

/** How the refusals of a level an administrator set are answered (services/hiddenGems/gemAdminLevel.ts). */
const GEM_LEVEL_ANSWERS = {
  gem_level_set_by_admin: "forbidden", gem_level_unreadable: "degraded_unavailable", gem_level_changed: "conflict",
} as const;

/**
 * Who asks for a list: their blocks and their circles, read for this answer and kept
 * nowhere. `ownerIds`: the only submitters the list can hold. Null: the answer has
 * been sent, because a list without the gems that could not be decided would look whole.
 */
async function listReader(res: any, sc: any, callerId: string | null, ownerIds?: string[]): Promise<{ blocked: Set<string>; viewer: GemViewer } | null> {
  const [blocked, viewer] = await Promise.all([
    callerBlocks(sc, callerId),
    ownerIds ? gemViewerAmongOwners(sc, callerId, ownerIds.filter((id) => UUID_RE.test(id))) : gemViewerFor(sc, callerId),
  ]);
  if (blocked && viewer) return { blocked, viewer };
  sendError(res, "degraded_unavailable", blocked ? CIRCLE_UNREADABLE : BLOCKS_UNREADABLE);
  return null;
}

/** 404 and not 403, so the answer does not confirm that the gem exists. The rule is gemRefusal (services/hiddenGems/gemDoor.ts). */
function sendGemRefusal(res: any, refusal: GemRefusal): void {
  if (refusal === "absent") sendError(res, "not_found", "Gem not found");
  else sendError(res, "degraded_unavailable", refusal === "circle_unreadable" ? CIRCLE_UNREADABLE : refusal === "account_unreadable" ? "We could not check who shared this gem right now. Please try again shortly." : BLOCKS_UNREADABLE);
}

/**
 * Who asks for one gem, at its page's own doors: what this person sees and does there
 * for themself, so the submitter's circle has it too. Null: the answer has been sent.
 */
async function pageReader(res: any, sc: any, gem: any, callerId: string): Promise<{ viewer: GemReader } | null> {
  const { refusal, viewer } = await gemPageDoor(sc, gem, callerId);
  if (!refusal) return { viewer };
  sendGemRefusal(res, refusal);
  return null;
}

/**
 * May the page offer a public stamp, vote or review? The same rule as at those doors, so
 * that it shows no button that only ends in a refusal. The answer does not say why.
 * Whether it may be shared stands in every answer about a gem (canShare, applyGemPrivacy).
 */
function mayReactInPublic(gem: any, callerId: string | null): { canReact: boolean } {
  return { canReact: mayOpenGem(gem, callerId) };
}

/** Answer for one gem this caller may not have. Not for a "My circle" gem of somebody else. True: the answer has been sent. */
async function refuseHiddenGem(res: any, sc: any, gem: any, callerId: string | null): Promise<boolean> {
  const refusal = await gemRefusal(sc, gem, callerId);
  if (refusal) sendGemRefusal(res, refusal);
  return refusal !== null;
}

// ── A gem in a trip's plan ────────────────────────────────────────────────────

const TRIP_UNREADABLE = "We could not check this trip right now. Please try again shortly.";

/** May this caller write to the trip's plan? False: the answer has been sent. */
async function mayAttachToPlan(res: any, sc: any, tripId: string, userId: string): Promise<boolean> {
  try {
    if (await canEditPlan(sc, tripId, userId)) return true;
    sendError(res, "forbidden", "You don't have permission to edit this trip's plan");
  } catch {
    sendError(res, "degraded_unavailable", TRIP_UNREADABLE);
  }
  return false;
}

/**
 * The gems of a trip's plan that this viewer finds in its list: those whose plan
 * item shows them its place, and a "Trip Members Only" gem its submitter put there
 * themself. Null: the gems could not be read.
 */
async function gemIdsShownInTrip(sc: any, items: PlanRowLike[], access: PlanItemAccess): Promise<string[] | null> {
  const live = items.filter((item) => item.removed_at == null && typeof item.source_id === "string");
  const shown = new Set(live.filter((item) => canSeePlanItemLocation(access, item)).map((item) => item.source_id as string));
  const asked = live.filter((item) => !shown.has(item.source_id as string) && item.creator_id != null && planScopeAdmitsViewer(access, item));
  if (asked.length) {
    const { data, error } = await sc.from("hidden_gems").select("id, submitted_by, sensitivity_level").in("id", [...new Set(asked.map((item) => item.source_id))]);
    if (error) return null;
    const gems = new Map(((data ?? []) as any[]).map((gem) => [gem.id, gem]));
    for (const item of asked) {
      const gem = gems.get(item.source_id);
      if (gem && gemSharedByItsSubmitter(access, item, gem)) shown.add(gem.id);
    }
  }
  return [...shown];
}

/** Only for the submitter of a "Trip Members Only" gem is their own plan item more than an entry: it shows the trip the place. */
const itemIsConsent = (gem: any, userId: string): boolean =>
  gem.submitted_by === userId && gem.sensitivity_level === "reveal_after_acceptance";

/**
 * Is this gem already in the plan for this caller? For a submitter whose own item
 * is the consent, only their own one counts: somebody else's is not theirs to give.
 */
async function findOwnOrVisibleGemItem(
  client: any, tripId: string, userId: string, gem: any,
): Promise<{ item: { id: string } | null; error: { message: string } | null }> {
  if (!itemIsConsent(gem, userId)) return findVisibleSourcedPlanItem(client, tripId, userId, GEM_PLAN_SOURCE, String(gem.id));
  const { data, error } = await client.from("trip_plan_items").select("id")
    .eq("trip_id", tripId).in("source_type", [...GEM_PLAN_SOURCES]).eq("source_id", gem.id).eq("creator_id", userId).is("removed_at", null).limit(1);
  return { item: error ? null : (data ?? [])[0] ?? null, error };
}

/**
 * Does the submitter's own item have to stand beside another one? Without 4480 the
 * unique index allows one live item per source for the whole trip, and what is there
 * is somebody else's, or an old one that does not say who made it. Asked after findOwnOrVisibleGemItem found none
 * of their own. Throws when it cannot be read.
 */
async function needsItemBeside(sc: any, tripId: string, userId: string, gem: any): Promise<boolean> {
  if (!itemIsConsent(gem, userId)) return false;
  const { data, error } = await sc.from("trip_plan_items").select("id")
    .eq("trip_id", tripId).eq("source_type", GEM_PLAN_SOURCE).eq("source_id", gem.id).is("removed_at", null).limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

// Declared below so that no cited line above moves; ESM hoists imports.
import { keepRecommendations, recommendedGem } from "../lib/recommendationChoices.js";
import { refusedOwnContent } from "../lib/adminOwnCases.js";

/** The card of the guide who verified a gem, as on the guide's own page: only while they are a guide, and never across a block. */
async function guideCardFor(sc: any, guideId: string, readerId: string | null | undefined): Promise<any> {
  const guide = await getGuideProfile(sc, guideId);
  if (guide?.status !== "active") return null;
  if (!readerId || readerId === guideId) return guide;
  return isExcluded(await readPairExclusion(sc, readerId, guideId), guideId) ? null : guide;
}

/**
 * The gems of a list whose submitter is not suspended, banned or otherwise closed; one's
 * own stay, and so do gems nobody is named on. Null: the accounts could not be read and the
 * answer has been sent, as for the blocks and the circles of the reader (listReader).
 */
async function ofOpenSubmitters<T extends object>(
  req: any, res: any, sc: any, callerId: string | null, rows: T[], gemOf: (row: T) => { submitted_by?: unknown } = (row) => row,
): Promise<T[] | null> {
  const submitterOf = (row: T) => { const by = gemOf(row).submitted_by; return typeof by === "string" && by ? by : null; };
  const accounts = await askOwners(sc, callerId, rows.flatMap((row) => submitterOf(row) ?? []), req.log, "gem lists");
  if (accounts.unreadable) { sendError(res, "degraded_unavailable", "We could not check who shared these gems right now. Please try again shortly."); return null; }
  return rows.filter((row) => { const by = submitterOf(row); return !by || accounts.isOpen(by); });
}
import { askOwners } from "../lib/contentOwnerAccounts.js";

/** The insert met the unique index: was the gem added at the same moment, by this person or as an item they may see? */
async function inPlanMeanwhile(client: any, code: string | undefined, tripId: string, userId: string, gem: any): Promise<boolean> {
  return code === "23505" && (await findOwnOrVisibleGemItem(client, tripId, userId, gem)).item !== null;
}

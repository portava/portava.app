import { bookingChangeRefusal } from "../lib/bookingChangeRefusal.js";
import { z } from "zod";
/**
 * Rent a Buddy — Marketplace Layer
 *
 * Endpoints added in this file (all under /api/rent-a-buddy/):
 *
 * Match & Discovery
 *   POST   /match/preferences          — save quiz answers
 *   POST   /match                      — run compatibility + return ranked list
 *   GET    /sections                   — 13 discovery sections in one call
 *   GET    /available-now              — Available Now Buddies
 *   GET    /cities/:city/top           — top Buddies in a city
 *
 * Availability
 *   GET    /me/availability-settings   — full availability settings
 *   PATCH  /me/availability-settings   — update all availability fields
 *   POST   /me/available-now           — toggle Available Now ON (with duration)
 *   DELETE /me/available-now           — toggle Available Now OFF
 *
 * Requests & Offers
 *   POST   /requests                   — create open request
 *   GET    /requests/:requestId        — get request
 *   GET    /me/matching-requests       — Buddy inbox of matching open requests
 *   POST   /requests/:requestId/offers — Buddy submits offer
 *   POST   /offers/:offerId/accept     — convert offer → booking
 *   POST   /offers/:offerId/decline    — decline offer (traveler)
 *   POST   /offers/:offerId/withdraw   — withdraw offer (buddy)
 *   GET    /me/offers                  — Buddy's sent offers
 *   GET    /requests/:requestId/offers — traveler view of offers on a request
 *
 * Enhanced Packages
 *   POST   /me/packages/v2             — create package with stops + admin review
 *   PATCH  /me/packages/v2/:packageId  — update package
 *   GET    /buddies/:buddyId/packages  — packages for a buddy
 *   GET    /packages/:packageId        — single package
 *   POST   /packages/:packageId/book   — book a package
 *
 * Add-ons & Tips
 *   GET    /buddies/:buddyId/addons    — buddy's active addons
 *   POST   /me/addons                  — create addon
 *   PATCH  /me/addons/:addonId         — update addon
 *   POST   /bookings/:bookingId/addons — attach addons at checkout
 *   POST   /bookings/:bookingId/tip    — post-completion tip
 *
 * Saved Buddies & Waitlist
 *   POST   /buddies/:buddyId/save      — save with notes
 *   DELETE /buddies/:buddyId/save      — unsave
 *   GET    /me/saved-buddies           — list saved + notes
 *   POST   /buddies/:buddyId/book-again— shortcut to create booking
 *   POST   /waitlist/v2                — join waitlist (full fields)
 *   GET    /me/waitlist/v2             — list waitlist entries
 *   DELETE /waitlist/:waitlistId       — leave waitlist entry
 *
 * Earnings Ledger
 *   GET    /me/earnings/summary        — aggregated summary
 *   GET    /me/earnings/ledger         — per-booking fee breakdowns
 *
 * Pricing helpers
 *   GET    /pricing/suggestion         — suggested range for Buddy
 *
 * Admin Marketplace
 *   GET    /admin/marketplace/analytics  — full analytics
 *   GET    /admin/marketplace/cities     — city supply/demand
 *   POST   /admin/profiles/:id/feature
 *   DELETE /admin/profiles/:id/feature
 *   POST   /admin/profiles/:id/city-ambassador
 *   POST   /admin/packages/:id/approve
 *   POST   /admin/packages/:id/disable
 *   GET    /admin/pricing/outliers
 *   PATCH  /admin/fee-rules
 *   POST   /admin/users/:userId/force-public-meetup
 *   POST   /admin/users/:userId/force-full-in-app
 *   POST   /admin/restrictions/city-category — disable deposit_plus_cash for city/category
 */

import {checkoutOptions} from "../services/rentBuddy/AppointmentInventory.js";
import {readMarketOffer} from "../services/rentBuddy/MarketOffer.js";
import { Router } from "express";
import { appointmentProof, buddiesWithOpenAccounts, exactMatches, laterBuddyTimes, laterTimesQuery, providerPublication, inventoryPublication } from "../services/rentBuddy/AppointmentInventory.js";
import { civilAppointment } from "../services/rentBuddy/AppointmentClock.js";
import { appointmentTerms, requestDigest } from "../services/rentBuddy/AppointmentMatcher.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { logger } from "../lib/logger.js";
import { createEarningsLedgerEntry } from "../lib/rentBuddyEarningsLedger.js";
import { collectedInAppUsd, NOTHING_COLLECTED_WARNING, readCreditedBookings, SOME_COLLECTED_WARNING } from "../lib/rentBuddyCollectedMoney.js";
// The ONE reader of rent_buddy_fee_rules. The dashboard used to carry its own
// `defaultFeePercent = 22`; see lib/rentBuddyFeeSchedule.ts for why a numeric
// fallback was the defect rather than the safety net (M1 / M10).
import {
  BASIS_POINTS_PER_UNIT,
  FLAT_COMMISSION_BASIS_POINTS,
  basisPointsToPercent,
  describeFeeScheduleFailure, FEE_SCHEDULE_NOT_DEPLOYED, FEE_SCHEDULE_NOT_DEPLOYED_ADMIN, isFeeScheduleSchemaAbsent,
  platformFeeUsdFor,
  resolveFeeSchedule,
  roundUsd,
} from "../lib/rentBuddyFeeSchedule.js";
import { isNonNumericCoord } from "../lib/coords.js";
import { sendPushWithRetry } from "../lib/pushWithRetry.js"; import { readAvailabilitySettings, saveAvailabilitySettings } from "../lib/buddyAvailabilitySettings.js";
import { invalidate as invalidateCompassCache } from "../compass/CompassCacheEngine.js";
import { invalidateSuggestedCityCache, checkRentBuddyAccess, CANCELLED_BOOKING_STATUSES } from "./rentABuddyRollout.js";
import { requireBookingKyc, MARKET_DECIDED_LATER } from "../lib/rentBuddyKycGate.js";
import { isKillSwitchEngaged, engagedRabBookingKillSwitch } from "../lib/featureFlags.js";
// requireRentBuddyEnabled is the lane's ONE master-switch guard, defined in
// rentABuddy.ts (which already gates its own 70 handlers with it). Imported
// rather than re-implemented so this router cannot drift from the meaning of
// `rent_buddy_enabled`. See its doc comment for why admin routes are exempt.
import { accumulateBookingTip, getUserLimits, enforceBookingCreationGates, deriveServiceCountry, fetchAllBuddyBookingRows, fetchAllBuddyTipRows, requireRentBuddyEnabled, findBlockingAvailabilityException, sendBuddyUnavailable, changeMayBeMade, travelerLimitRefusal } from "./rentABuddy.js";
import {
  calculateCompatibilityScore,
  rankBuddies,
  type BuddyScoringData,
  type MatchPreferences,
} from "../services/rentBuddy/CompatibilityScoreService.js";
import { NotificationPreferenceService } from "../services/notifications/NotificationPreferenceService.js";
import { notifyWaitlistedTravelers, tellBuddyPerson } from "../services/notifications/buddyNotices.js";
import { syncFavoritesCount } from "../services/rentBuddy/ReliabilityCounters.js"; import { repeatWhenEnded } from "../services/rentBuddy/ChangeRequests.js";
import { ADDON_ALLOWED_STATUSES, UPCOMING_STATUSES } from "../lib/rentBuddyBookingStatus.js"; import { REQUEST_NOTE_WORDS } from "../lib/rentaBuddyScanner.js";
import {
  getPricingSuggestion,
  calculateDeposit, splitBookingPayment,
  getBookingExpiresAt,
} from "../services/rentBuddy/PricingService.js";
import {
  BUDDY_PUBLIC_COLUMNS,
  mapBuddyPublicProfile,
  stripBuddyPrivateFields,
} from "../lib/buddyMapRead.js";
// The ONE bidirectional, fail-closed block resolver — the same one the map
// reader and POST /rent-a-buddy/search consume.
import { fetchBlockedSet } from "../lib/blocks.js"; import { onlySuggestable, withoutLift } from "../lib/chosenVisibility.js"; import { choicesForRecommendations, keepRecommendations, recommendedBuddy } from "../lib/recommendationChoices.js"; import type { CompassChoices } from "../lib/compassChoices.js";
import { requireAdmin } from "../lib/requireAdmin.js"; import { FLAG_PEOPLE, isOwnCase, ownCasesOr500, refusedOwnAccount, refusedOwnAmong, refusedOwnBuddy } from "../lib/adminOwnCases.js";

import { getDisplayTrustScores, getTrustProfileResult } from "../services/trust/TrustScoreService.js";
import products from "./rentBuddyProducts.js";
import {gapPlan} from "../services/rentBuddy/MarketplaceForms.js";
const router = Router();
router.use("/rent-a-buddy/products",products);

// ── Helpers ────────────────────────────────────────────────────────────────────

function sc() {
  return getServiceClient();
}

async function requireBuddyProfile(client: any, userId: string): Promise<any | null> {
  const { data } = await client
    .from("rent_buddy_profiles")
    .select("*")
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();
  return data ?? null;
}

async function emitAnalyticsEvent(
  svc: any,
  eventType: string,
  payload: {
    userId?: string | null;
    buddyId?: string | null;
    city?: string | null;
    category?: string | null;
    amountUsd?: number | null;
    metadata?: Record<string, unknown>;
  },
) {
  const { error } = await svc.from("rent_buddy_marketplace_analytics_events").insert({
    event_type: eventType,
    user_id: payload.userId ?? null,
    buddy_id: payload.buddyId ?? null,
    city: payload.city ?? null,
    category: payload.category ?? null,
    amount_usd: payload.amountUsd ?? null,
    metadata: payload.metadata ?? {},
  });
  if (error) {
    logger.error({ err: error, eventType }, "analytics event emit failed");
  }
}

function mapPackage(row: any) {
  if (!row) return null;
  return {
    id: row.id,
    buddyId: row.buddy_id,
    title: row.title,
    description: row.description,
    category: row.category,
    city: row.city,
    durationH: Number(row.duration_h ?? 0),
    durationMinutes: row.duration_minutes ?? 0,
    priceUsd: Number(row.price_usd ?? 0),
    basePrice: row.base_price ? Number(row.base_price) : null,
    maxGroup: row.max_group ?? 1,
    maxGroupSize: row.max_group ?? 1,
    isActive: row.is_active,
    depositRequired: false, // no booking takes a deposit, whatever an older row or
    depositPercent: 0, // the default of the column (20) says; neither was ever charged
    paymentModesAllowed: row.payment_modes_allowed ?? ['full_in_app'],
    includedStops: row.included_stops ?? [],
    includedServices: row.included_services ?? [],
    addonIds: row.addon_ids ?? [],
    adminReviewStatus: row.admin_review_status ?? 'pending',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapOffer(row: any) {
  if (!row) return null;
  return {
    id: row.id,
    requestId: row.request_id,
    buddyProfileId: row.buddy_profile_id,
    buddyUserId: row.buddy_user_id,
    proposedPriceUsd: Number(row.proposed_price_usd ?? 0),
    depositAmountUsd: 0, // an accepted offer is paid whole, in the app or in cash, also one written when a deposit could be asked for
    cashBalanceUsd: splitBookingPayment(Number(row.proposed_price_usd ?? 0), row.payment_mode === "deposit_plus_cash" ? "none" : "full").cashBalanceUsd,
    proposedStart: row.proposed_start,
    proposedEnd: row.proposed_end,
    meetupLocation: row.meetup_location,
    message: row.message,
    includedServices: row.included_services ?? [],
    addonsOffered: row.addons_offered ?? [],
    gapPlan:row.rab_gap_plan??null,
    paymentMode: row.payment_mode,
    expiresAt: row.expires_at,
    status: offerStatus(row),
    acceptedBookingId: row.accepted_booking_id,
    createdAt: row.created_at,
  };
}

function mapRequest(row: any) {
  if (!row) return null;
  return {
    id: row.id,
    travelerId: row.traveler_id,
    city: row.city,
    lat: row.lat ?? null,
    lng: row.lng ?? null,
    category: row.category,
    desiredDate: row.desired_date,
    desiredTime: row.desired_time,
    durationMinutes: row.duration_minutes,
    groupSize: row.group_size,
    budgetMinUsd: row.budget_min_usd ? Number(row.budget_min_usd) : null,
    budgetMaxUsd: row.budget_max_usd ? Number(row.budget_max_usd) : null,
    languageNeeded: row.language_needed,
    energyType: row.energy_type,
    paymentModePref: row.payment_mode_pref,
    notes: row.notes,
    status: row.status,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

/**
 * THE marketplace buddy card — every buddy this router puts on the wire.
 *
 * It is the CANONICAL public buddy DTO (lib/buddyMapRead: BUDDY_PUBLIC_COLUMNS
 * on the select → stripBuddyPrivateFields → mapBuddyPublicProfile), so a private
 * column is actively STRIPPED here rather than merely never mapped. The local
 * `mapProfile` this replaced emitted no private field either, but only by
 * omission: a field added to it later would have leaked silently, and it had
 * already drifted from the canonical DTO in both directions.
 *
 * MINUS the meetup base. `mapBuddyPublicProfile` emits meetupBaseLat/Lng, and
 * NONE of these endpoints has ever emitted them. They are a person's real (if
 * area-rounded) location, so adding them because "the canonical DTO has them"
 * would be a NEW disclosure on browsable lists of people — a widening dressed
 * up as consolidation. Consolidating a DTO may narrow exposure; it may not
 * widen it. No client reads them from any endpoint here; the ONE surface that
 * legitimately serves a buddy's pin is the map reader, which is not this file.
 */
function mapMarketplaceBuddy(row: any) {
  const dto = mapBuddyPublicProfile(stripBuddyPrivateFields(row, false));
  if (!dto) return null;
  const { meetupBaseLat, meetupBaseLng, ...withoutMeetupBase } = dto;
  return withoutMeetupBase;
}

/**
 * Drop everyone in `blocked` from a people-bearing list.
 *
 * `blocked` is `fetchBlockedSet`'s BIDIRECTIONAL set, so this removes both "I
 * blocked them" and "they blocked me". Callers resolve the set once per request
 * and must treat a `null` from fetchBlockedSet as expose-NOBODY before calling
 * this — never as "no blocks".
 */
function withoutBlocked<T>(rows: T[], blocked: Set<string>, userIdOf: (row: T) => unknown): T[] {
  if (blocked.size === 0) return rows;
  return rows.filter((row) => {
    const uid = userIdOf(row);
    return !(uid != null && blocked.has(String(uid)));
  });
}

// ── Build BuddyScoringData from DB row ────────────────────────────────────────

function toBuddyScoringData(row: any, trustScore: number | null): BuddyScoringData {
  return {
    buddyProfileId: row.id,
    buddyUserId: row.user_id,
    city: row.city,
    categories: row.categories ?? [],
    languages: row.languages ?? [],
    vibeTagsList: row.vibe_tags ?? [],
    energyType: row.energy_type ?? null,
    buddyLevel: row.buddy_level ?? 'new',
    averageRating: row.average_rating ? Number(row.average_rating) : null,
    reviewCount: row.review_count ?? 0,
    completedBookings: row.completed_count ?? row.completed_bookings ?? 0,
    responseTimeH: row.response_time_h ? Number(row.response_time_h) : null,
    verified: row.verified ?? false,
    featured: row.featured ?? false,
    cityAmbassador: row.city_ambassador ?? false,
    availableNow: isAvailableNow(row),
    femaleOnlyService: row.female_only_service ?? false,
    publicMeetupOnly: row.public_meetup_only ?? false,
    groupApproved: row.group_approved ?? false,
    // `nightlife_admin_approved`, NOT `nightlife_approved`. Both columns exist
    // on rent_buddy_profiles, both are `boolean DEFAULT false NOT NULL`, and
    // only one has a writer: POST /rent-a-buddy/admin/buddies/:buddyId/
    // nightlife-approve writes `nightlife_admin_approved` (rentABuddy.ts), and
    // the booking gate reads that same column. `nightlife_approved` is a
    // stranded duplicate nothing has ever written, so reading it here pinned
    // every buddy's nightlife category score to 0 — including buddies an admin
    // HAD approved, who could be booked for nightlife but never ranked for it.
    nightlifeApproved: row.nightlife_admin_approved ?? false,
    arrivalApproved: row.arrival_approved ?? false,
    categoryApprovals: row.category_approvals ?? {},
    trustScore,
    maxGroupSize: row.max_group_size ?? 4,
    newBuddyPublicOnly: row.new_buddy_public_only ?? true,
    newBuddyDaytimeOnly: row.new_buddy_daytime_only ?? true,
    riskHold: row.risk_hold ?? false,
    adminStatus: row.admin_status ?? 'active',
    status: row.status ?? 'active',
  };
}

// ── Match preferences ─────────────────────────────────────────────────────────

router.post("/rent-a-buddy/match/preferences", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;

  const {
    need, vibe, energy, language,
    budgetMinUsd, budgetMaxUsd, bookingLength,
    safetyPrefs, groupSize, femaleOnly, publicOnly, rawAnswers,
  } = req.body ?? {};

  const { error } = await svc
    .from("rent_buddy_match_preferences")
    .upsert({
      user_id: user.id,
      need: need ?? null,
      vibe: vibe ?? null,
      energy: energy ?? null,
      language: language ?? null,
      budget_min_usd: budgetMinUsd ?? null,
      budget_max_usd: budgetMaxUsd ?? null,
      booking_length: bookingLength ?? null,
      safety_prefs: safetyPrefs ?? {},
      group_size: groupSize ?? 1,
      female_only: femaleOnly ?? false,
      public_only: publicOnly ?? false,
      raw_answers: rawAnswers ?? {},
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" });

  if (error) return sendError(res, 'db_error', error.message);
  res.json({ ok: true });
});

// ── Run match ─────────────────────────────────────────────────────────────────

router.post("/rent-a-buddy/admin/turnover-policy", async (req, res) => {
  const admin = await requireAdmin(req, res, { roles: ["admin", "owner"] });
  if (!admin) return;
  const { buddyId, sourceVersion, beforeSeconds, afterSeconds } = req.body ?? {};
  if (
    typeof buddyId !== "string" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(buddyId) ||
    !Number.isSafeInteger(sourceVersion) ||
    sourceVersion < 1 ||
    ![beforeSeconds, afterSeconds].every(
      (value) => Number.isSafeInteger(value) && value >= 0 && value <= 2147483647,
    )
  )
    return res.status(400).json({ error: "invalid_turnover" }); if (await refusedOwnBuddy(req, res, admin.sc, admin.userId, "rent_buddy_profiles", buddyId)) return;
  const { error } = await repeatWhenEnded(() => admin.sc.rpc("rab_set_turnover", {
    p_buddy: buddyId,
    p_version: sourceVersion,
    p_before: beforeSeconds,
    p_after: afterSeconds,
  }));
  if (error?.message === "inventory_revision_conflict") return res.status(409).json({ error: error.message });
  if (error) return sendError(res, "degraded_unavailable", "The turnover policy could not be saved.");
  return res.json({ sourceVersion });
});

router.post("/rent-a-buddy/sources/:kind/publications",async(req,res)=>{
  const auth=await requireUser(req,res);
  if(!auth)return;
  const kind=String(req.params.kind);
  if(kind!=="provider" && kind!=="inventory")return res.status(400).json({error:"invalid_source"});
  const doc=kind==="provider"?providerPublication.safeParse(req.body):inventoryPublication.safeParse(req.body);
  if(!doc.success)return res.status(400).json({error:"invalid_publication"}); if(!await requireRentBuddyEnabled(sc()??auth.client,res))return;
  const out=await (sc()??auth.client).rpc("rab_publish_from_source",{p_actor:auth.user.id,p_kind:kind,p_doc:doc.data,
    p_digest:"appointment" in doc.data ? requestDigest(doc.data.appointment) : null});
  res.set("Cache-Control","private, no-store");
  if(out.error?.message==="source_not_authorized")return res.status(403).json({error:"source_not_authorized"});
  if(out.error?.code==="P0001")return res.status(409).json({error:out.error.message});
  if(out.error)return sendError(res,"degraded_unavailable","The publication could not be recorded.");
  return res.json(out.data);
});

router.post("/rent-a-buddy/admin/provider-evidence", async (req, res) => {
  const admin = await requireAdmin(req, res, { roles: ["admin", "owner"] });
  if (!admin) return;
  const parsed = providerPublication.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_provider_evidence" });
  const s = parsed.data; if (await refusedOwnBuddy(req, res, admin.sc, admin.userId, "rent_buddy_profiles", s.buddyId)) return;
  const { error } = await admin.sc.rpc("rab_publish_provider", {
    p_buddy: s.buddyId,
    p_version: s.sourceVersion,
    p_issued: s.issuedAt,
    p_expires: s.expiresAt,
    p_facts: s.facts,
  });
  if (error?.message === "inventory_revision_conflict") return res.status(409).json({ error: error.message });
  if (error) return sendError(res, "degraded_unavailable", "Provider evidence could not be recorded.");
  return res.json({ sourceVersion: s.sourceVersion });
});

router.post("/rent-a-buddy/admin/appointment-inventory", async (req, res) => {
  const admin = await requireAdmin(req, res, { roles: ["admin", "owner"] });
  if (!admin) return;
  const parsed = inventoryPublication.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_inventory" });
  const s = parsed.data; if (await refusedOwnAmong(req, res, admin.sc, admin.userId, s.candidates.map((c) => c.id))) return;
  const digest = requestDigest(s.appointment);
  const { error } = await admin.sc.rpc("rab_ingest_inventory", {
    p_viewer: s.viewerId,
    p_digest: digest,
    p_version: s.sourceVersion,
    p_issued: s.issuedAt,
    p_expires: s.expiresAt,
    p_terms: s.appointment,
    p_candidates: s.candidates,
  });
  if (error?.message === "unapproved_criterion") return res.status(400).json({ error: error.message });
  if (error?.message === "inventory_revision_conflict") return res.status(409).json({ error: error.message });
  if (error) return sendError(res, "degraded_unavailable", "Inventory could not be recorded.");
  return res.json({ termsDigest: digest, sourceVersion: s.sourceVersion });
});

router.get("/rent-a-buddy/appointment-criteria", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = sc() ?? auth.client;
  if (!(await requireRentBuddyEnabled(db, res))) return;
  const { data, error } = await db
    .from("rab_criteria_catalog")
    .select("key,label")
    .eq("active", true)
    .order("key");
  if (error) return sendError(res, "degraded_unavailable", "The appointment criteria could not be read.");
  return res.json({ criteria: data ?? [] });
});

router.post("/rent-a-buddy/appointment-requests", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = sc() ?? auth.client;
  if (!(await requireRentBuddyEnabled(db, res))) return;
  const { bookingDate, startTime, timeZone, fold, durationSeconds, meetingPlace, appointment } = req.body ?? {};
  if (!await bookingCouldFollow(db, res, { userId: auth.user.id, city: appointment?.market, category: appointment?.service, groupSize: appointment?.party, durationH: storedHours(Number(durationSeconds) / 3600) || 0, by: "appointment" })) return; // as in POST /rent-a-buddy/bookings
  if (
    typeof timeZone !== "string" ||
    (fold !== undefined && fold !== 0 && fold !== 1) ||
    typeof meetingPlace !== "string" ||
    !meetingPlace.trim() ||
    meetingPlace.length > 160 ||
    !Number.isSafeInteger(durationSeconds) ||
    durationSeconds <= 0
  )
    return res.status(400).json({ error: "invalid_appointment" });
  const instant = civilAppointment(bookingDate, startTime, timeZone, fold);
  if (!instant || Date.parse(instant) < Date.now())
    return res.status(409).json({ error: "invalid_appointment_time" });
  const start = Date.parse(instant) / 1000;
  const parsed = appointmentTerms.safeParse({ ...appointment, start, end: start + durationSeconds });
  if (!parsed.success) return res.status(400).json({ error: "invalid_appointment" });
  if (req.body.flexible !== undefined) {
    const window = req.body.flexible;
    if (!window || !Number.isInteger(window.minutes) || !Number.isInteger(window.stepMinutes) ||
        window.minutes < 1 || window.minutes > 7 * 1440 || window.stepMinutes < 1 ||
        window.stepMinutes > window.minutes || Math.floor(window.minutes / window.stepMinutes) >= 48)
      return res.status(400).json({ error: "invalid_flexible_window" });
    const occurrences = [];
    for (let offset = 0; offset <= window.minutes; offset += window.stepMinutes) {
      const at = start + offset * 60;
      if (!Number.isSafeInteger(at + durationSeconds)) return res.status(400).json({error:"invalid_appointment"});
      const terms = { ...parsed.data, start: at, end: at + durationSeconds };
      occurrences.push({ terms, digest: requestDigest(terms) });
    }
    const { error } = await db.rpc("rab_request_flexible_times", {
      p_viewer: auth.user.id, p_rows: occurrences, p_zone: timeZone, p_label: meetingPlace.trim(),
    });
    if (error?.message === "unapproved_criterion") return res.status(400).json({ error: error.message });
    if (error?.message === "meeting_details_changed") return res.status(409).json({ error: error.message });
    if (error) return sendError(res, "degraded_unavailable", "Flexible appointment times could not be saved.");
    return res.json({ termsDigest: occurrences[0]!.digest, occurrences: occurrences.map(row => row.digest) });
  }
  const digest = requestDigest(parsed.data);
  const { error } = await db
    .from("rab_inventory_requests")
    .insert({
      viewer_id: auth.user.id,
      terms_digest: digest,
      terms: parsed.data,
      zone: timeZone,
      meeting_label: meetingPlace.trim(),
    });
  if (error?.message === "unapproved_criterion") return res.status(400).json({ error: error.message });
  if (error?.code === "23505") {
    const previous = await db
      .from("rab_inventory_requests")
      .select("zone,meeting_label")
      .eq("viewer_id", auth.user.id)
      .eq("terms_digest", digest)
      .maybeSingle();
    if (previous.error || !previous.data)
      return sendError(res, "degraded_unavailable", "The appointment request could not be read.");
    if (previous.data.zone !== timeZone || previous.data.meeting_label !== meetingPlace.trim())
      return res.status(409).json({ error: "meeting_details_changed" });
    return res.json({ termsDigest: digest });
  }
  if (error) return sendError(res, "degraded_unavailable", "The appointment request could not be saved.");
  return res.status(201).json({ termsDigest: digest });
});

router.get("/rent-a-buddy/admin/appointment-requests", async (req, res) => {
  const admin = await requireAdmin(req, res, { roles: ["admin", "owner"] });
  if (!admin) return;
  const { data, error } = await admin.sc.rpc("rab_pending_inventory", {
    p_after: req.query.after ?? "",
    p_limit: 100,
  });
  if (error) return sendError(res, "degraded_unavailable", "Pending appointment requests could not be read.");
  return res.json({ requests: data ?? [] });
});

router.get("/rent-a-buddy/appointments", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = sc() ?? auth.client;
  if (!(await requireRentBuddyEnabled(db, res))) return;
  const after = req.query.after;
  if (after !== undefined && (typeof after !== "string" || !/^[a-f0-9]{64}$/.test(after)))
    return res.status(400).json({ error: "invalid_cursor" });
  const now = Math.floor(Date.now() / 1000);
  let q = db
    .from("rab_inventory_batches")
    .select("terms_digest,terms,source_version")
    .eq("viewer_id", auth.user.id)
    .lte("issued_at", now)
    .gt("expires_at", now)
    .gt("terms_digest", after ?? "")
    .order("terms_digest")
    .limit(51);
  if (typeof req.query.market === "string" && req.query.market) q = q.eq("terms->>market", req.query.market);
  const { data, error } = await q;
  if (error) return sendError(res, "degraded_unavailable", "Appointment requests could not be read.");
  const rows = data ?? [];
  return res.json({
    appointments: rows
      .slice(0, 50)
      .map((row) => ({
        termsDigest: row.terms_digest,
        appointment: row.terms,
        sourceVersion: row.source_version,
      })),
    next: rows.length > 50 ? rows[49].terms_digest : null,
  });
});

router.post("/rent-a-buddy/appointments/slot-alert", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = sc() ?? auth.client;
  if (!(await requireRentBuddyEnabled(db, res))) return;
  res.set("Cache-Control", "private, no-store");
  const query = z
    .object({
      action: z.enum(["watch", "cancel", "status"]),
      buddyId: z.string().uuid(),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
      sourceVersion: z.number().int().positive().optional(),
    })
    .strict()
    .refine((q) => q.action !== "watch" || q.sourceVersion !== undefined)
    .safeParse(req.body);
  if (!query.success) return sendError(res, "invalid_payload");
  const q = query.data;
  const { data, error } = await db.rpc("rab_watch_slot", {
    p_viewer: auth.user.id,
    p_digest: q.digest,
    p_buddy: q.buddyId,
    p_version: q.sourceVersion ?? null,
    p_action: q.action,
  });
  if (error?.message === "inventory_refresh_required") return res.status(409).json({ error: error.message });
  if (error) return sendError(res, "degraded_unavailable", "Slot alert could not be updated.");
  return res.json({ watchId: data });
});
router.get("/rent-a-buddy/appointments/slot-alerts", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = sc() ?? auth.client;
  if (!(await requireRentBuddyEnabled(db, res))) return;
  res.set("Cache-Control", "private, no-store");
  let query = db
    .from("rab_slot_watches")
    .select("id,buddy_id,digest,starts_at,notified_at")
    .eq("viewer_id", auth.user.id)
    .gt("starts_at", new Date().toISOString())
    .order("id")
    .limit(51);
  if (req.query.after !== undefined) {
    const cursor = z.string().uuid().safeParse(req.query.after);
    if (!cursor.success) return sendError(res, "invalid_payload");
    query = query.gt("id", cursor.data);
  }
  const { data, error } = await query;
  if (error) return sendError(res, "degraded_unavailable", "Slot alerts could not be read.");
  const rows = data ?? [];
  return res.json({ watches: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null });
});
router.get("/rent-a-buddy/appointments/slot-alert/:id", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = sc() ?? auth.client;
  if (!(await requireRentBuddyEnabled(db, res))) return;
  res.set("Cache-Control", "private, no-store");
  if (!z.string().uuid().safeParse(req.params.id).success) return sendError(res, "invalid_payload");
  const { data, error } = await db
    .from("rab_slot_watches")
    .select("buddy_id,digest")
    .eq("id", req.params.id)
    .eq("viewer_id", auth.user.id)
    .gt("starts_at", new Date().toISOString())
    .maybeSingle();
  if (error) return sendError(res, "degraded_unavailable", "Slot alert could not be read.");
  if (!data) return res.status(404).json({ error: "slot_alert_unavailable" });
  const proof = await appointmentProof(db, auth.user.id, data.digest, data.buddy_id);
  if (!proof) return res.status(409).json({ error: "inventory_refresh_required" }); const open = await buddiesWithOpenAccounts(db, auth.user.id, [data.buddy_id]).catch(() => null);
  if (!open) return sendError(res, "degraded_unavailable", "Slot alert could not be read."); if (!open.has(data.buddy_id)) return res.status(404).json({ error: "slot_alert_unavailable" }); return res.json({ // the account of the Buddy may have closed since the notice
    request: { termsDigest: data.digest, sourceVersion: proof.sourceVersion, appointment: proof.terms },
    match: proof.match,
    validUntil: proof.validUntil,
  });
});

router.post("/rent-a-buddy/appointments/later-times", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(db, res)) return;
  const input = laterTimesQuery.safeParse(req.body);
  if (!input.success) return sendError(res, "invalid_payload");
  res.set("Cache-Control", "private, no-store");
  try {
    const result = await laterBuddyTimes(db, auth.user.id, input.data);
    if (!result) return res.status(409).json({ error: "inventory_refresh_required" });
    return res.json(result);
  } catch {
    return sendError(res, "degraded_unavailable", "Later appointment times could not be read.");
  }
});

router.post("/rent-a-buddy/match", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;

  if (req.body && typeof req.body === "object" && "appointment" in req.body) {
    const result = await exactMatches(svc, user.id, req.body);
    return res.status(result.status).json(result.body);
  }

  const { city, preferences: prefOverride, limit = 20 } = req.body ?? {};

  // Load stored preferences (merge with any overrides in body)
  const { data: storedPrefs } = await svc
    .from("rent_buddy_match_preferences")
    .select("*")
    .eq("user_id", user.id)
    .maybeSingle();

  const prefs: MatchPreferences = {
    need: prefOverride?.need ?? (storedPrefs as any)?.need,
    vibe: prefOverride?.vibe ?? (storedPrefs as any)?.vibe,
    energy: prefOverride?.energy ?? (storedPrefs as any)?.energy,
    language: prefOverride?.language ?? (storedPrefs as any)?.language,
    // budgetMinUsd / budgetMaxUsd deliberately NOT passed: the owner ruled on
    // 2026-10-04 that a buddy's list price must not influence the compatibility
    // score or the default order. The traveller's stated budget is still stored
    // and still theirs to filter or sort by on a separate surface.
    bookingLength: prefOverride?.bookingLength ?? (storedPrefs as any)?.booking_length,
    safetyPrefs: prefOverride?.safetyPrefs ?? (storedPrefs as any)?.safety_prefs ?? {},
    groupSize: prefOverride?.groupSize ?? (storedPrefs as any)?.group_size ?? 1,
    femaleOnly: prefOverride?.femaleOnly ?? (storedPrefs as any)?.female_only ?? false,
    publicOnly: prefOverride?.publicOnly ?? (storedPrefs as any)?.public_only ?? false,
  };

  // ── Block filter ────────────────────────────────────────────────────────────
  // The match result is a browsable, ranked list of people to hire, so it gets
  // the same treatment POST /rent-a-buddy/search does: lib/blocks.fetchBlockedSet,
  // the one bidirectional resolver, FAIL-CLOSED. This endpoint is requireUser,
  // so there is always a viewer and `null` (block state unreadable) can only
  // mean expose NOBODY. Resolved BEFORE the profile read so an outage costs no
  // scoring work, and well before the score/search-event writes below, so a
  // blocked buddy never lands in the cached match scores either.
  const blockedSet = await fetchBlockedSet(svc as any, user.id);
  if (blockedSet === null) { res.json({ results: [], total: 0 }); return; }

  // Load eligible Buddies in city.
  //
  // `select("*")` STAYS, deliberately. The ranker below (toBuddyScoringData →
  // calculateCompatibilityScore) reads eleven columns that BUDDY_PUBLIC_COLUMNS
  // does not carry — risk_hold, admin_status, female_only_service,
  // public_meetup_only, group_approved, nightlife_approved, arrival_approved,
  // energy_type, city_ambassador, half_day_rate_usd, full_day_rate_usd — and
  // two of them gate ELIGIBILITY, not ordering: CompatibilityScoreService
  // excludes a buddy when `riskHold || adminStatus !== 'active'`. Narrowing this
  // select to the public allow-list would leave risk_hold undefined, default it
  // to false, and quietly make risk-held buddies matchable. That is a widening,
  // so the allow-list is not widened and the select is not narrowed; what is
  // fixed here is the EMISSION, which now strips before mapping.
  // Read each active profile once in ID order. A response limit is meaningful
  // only after every eligible candidate has been scored.
  const rows: Record<string, any>[] = [];
  const trustMap = new Map<string, number>();
  const batchSize = 100;
  let afterId: string | undefined;
  for (;;) {
    const query = svc.from("rent_buddy_profiles").select("*")
      .eq("status", "active").eq("admin_status", "active").order("id", { ascending: true });
    if (city) query.eq("city", city);
    if (afterId) query.gt("id", afterId);
    const { data: page, error } = await query.limit(batchSize);
    if (error || !page) return sendError(res, "degraded_unavailable", "Buddy profiles could not be read.");
    const visible = await onlySuggestable(svc, user.id, withoutBlocked(page, blockedSet, (row) => row.user_id), (row) => ({ type: "buddy", personId: row.user_id }));
    const trustRead = await getDisplayTrustScores(svc, visible.map(row => row.user_id));
    if (trustRead.state === "unavailable") {
      return sendError(res, "degraded_unavailable", "Buddy ranking is temporarily unavailable. Please try again.");
    }
    for (const [userId, score] of trustRead.scores) trustMap.set(userId, score);
    rows.push(...visible);
    if (page.length < batchSize) break;
    const nextId: string = page[page.length - 1].id;
    if (!nextId || (afterId && nextId <= afterId)) {
      return sendError(res, "degraded_unavailable", "Buddy profiles could not be read consistently.");
    }
    afterId = nextId;
  }

  // Score + rank. A Buddy the map lacks has no measured trust value, which is a
  // real state and not an outage. Null says so; no value is made up (Q1 of 2026-09-22).
  const unlifted = await withoutLift(svc, rows.map((r) => ({ id: r.id, type: "buddy", personId: r.user_id }))); const scoringDataList = rows.map((r) => (unlifted.has(r.id) ? withoutBuddyLift(r) : r)).map((r: any) =>
    toBuddyScoringData(r, trustMap.get(r.user_id) ?? null)
  );
  const scoringMap = new Map(scoringDataList.map((s) => [s.buddyProfileId, s]));
  const scored = scoringDataList.map((bd) =>
    calculateCompatibilityScore(bd, prefs, city ?? null)
  );
  const ranked = rankBuddies(scored, scoringMap);
  const top = ranked.slice(0, Math.max(0, Math.min(Number.isSafeInteger(limit) ? limit : 20, 200)));

  // Persist scores for caching
  const scoreInserts = top.map((s) => ({
    user_id: user.id,
    buddy_id: s.buddyProfileId,
    score: s.score,
    expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    inputs: { prefs, breakdown: s.scoreBreakdown },
  }));
  if (scoreInserts.length > 0) {
    await Promise.resolve(await svc.from("rent_buddy_match_scores").upsert(scoreInserts, { onConflict: "user_id,buddy_id" })).catch(() => {});
  }

  // Log search event
  await Promise.resolve(await svc.from("rent_buddy_search_events").insert({
    user_id: user.id,
    city: city ?? null,
    category: prefs.need ?? null,
    filters: prefs,
    result_count: top.length,
  })).catch(() => {});

  const rowMap = new Map(rows.map((r: any) => [r.id, r]));
  const results = top.map((s) => ({
    ...mapMarketplaceBuddy(rowMap.get(s.buddyProfileId)),
    compatibilityScore: s.score,
    scoreBreakdown: s.scoreBreakdown,
  }));

  emitAnalyticsEvent(svc, "search", { userId: user.id, city, category: prefs.need ?? null, metadata: { resultCount: top.length } });

  res.json({ results, total: ranked.length });
});

// ── Discovery sections ────────────────────────────────────────────────────────

router.get("/rent-a-buddy/sections", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const svc = sc() ?? auth.client;

  const city = (req.query.city as string) ?? null;

  // ── Block filter ────────────────────────────────────────────────────────────
  // Thirteen browsable lists of people to hire had no block filter at all: a
  // buddy the viewer blocked, or who blocked the viewer, still appeared in every
  // one of them. Same defect POST /rent-a-buddy/search carried, same fix —
  // lib/blocks.fetchBlockedSet, the one bidirectional resolver, FAIL-CLOSED.
  //
  // Unlike search, this endpoint is requireUser (see above), so there is always
  // a viewer and `null` can only mean "we could not read block state" — which
  // means expose NOBODY, never "no blocks". Resolved ONCE here rather than per
  // section, and BEFORE the thirteen profile reads fan out, so an unreadable
  // block table costs no query work.
  const blockedSet = await fetchBlockedSet(svc as any, user.id);
  if (blockedSet === null) { res.json({ sections: [], city }); return; }
  // Narrowed alias: TypeScript resets `blockedSet`'s narrowing inside the nested
  // `section` helper below, and this keeps the fail-closed guard the single
  // place null is handled.
  const blocked: Set<string> = blockedSet; const choices = await choicesForRecommendations(svc as any, user.id); // once for all thirteen

  // Helper to run a filtered query.
  //
  // BUDDY_PUBLIC_COLUMNS, not `*`: the section filters below narrow on columns
  // that are deliberately NOT public (female_only_service,
  // nightlife_admin_approved, arrival_approved, group_approved,
  // city_ambassador…), and PostgREST filters on columns whether or not they are
  // selected — so the filters keep working while the rows that come back carry
  // only public columns.
  //
  // ── FOUR OF THESE SECTIONS ARE STRUCTURALLY EMPTY ──────────────────────────
  // Four filter columns have NO writer anywhere in src/ or in any migration, so
  // they sit at their `DEFAULT false NOT NULL` forever and the section returns
  // zero rows for every city, permanently:
  //
  //   female_favorites -> female_only_service  (no writer; no producer designed)
  //   arrival_help     -> arrival_approved     (no writer)
  //   group            -> group_approved       (no writer; see the booking gate
  //                                             in POST /packages/:id/book)
  //   new_verified     -> rent_buddy_profiles.verified  (no writer — POST
  //                        /admin/users/:userId/verify writes `profiles`, a
  //                        DIFFERENT table)
  //
  // They are NOT "fixed" by pointing them at some other column: unlike the
  // nightlife pair below there is no already-written twin to switch to, and
  // choosing what earns a buddy `group_approved` or `female_only_service` is a
  // product decision, not a defect. Left as-is, named here so the next reader
  // does not spend an afternoon proving the query is correct — it is; the data
  // behind it has never existed.
  //
  // The block filter is applied HERE, to every section's rows, so no section can
  // be added later that forgets it. These shelves recommend, unlike the lists: only who wants to be recommended.
  async function section(filter: (q: any) => any, limit: number): Promise<any[]> {
    const q = svc.from("rent_buddy_profiles").select(BUDDY_PUBLIC_COLUMNS).eq("status", "active").eq("admin_status", "active").eq("risk_hold", false); // not one that was stopped for safety
    const rows = (await filter(q).limit(limit * SHELF_READS)).data;
    return shelf(svc, user.id, rows, blocked, limit, choices);
  }

  const cityFilter = (q: any) => city ? q.eq("city", city) : q;

  const [
    availableNowRows,
    topCityRows,
    femaleRows,
    nightlifeRows,
    languageRows,
    arrivalRows,
    contentRows,
    budgetRows,
    luxuryRows,
    groupRows,
    newVerifiedRows,
    ambassadorRows,
    requestRows,
  ] = await Promise.all([
    section((q) => whereAvailableNow(cityFilter(q)), 10),
    section((q) => cityFilter(q).order("completed_count", { ascending: false }), 10),
    section((q) => cityFilter(q).eq("female_only_service", true), 10),
    // nightlife_admin_approved — the column the admin approval endpoint writes
    // and the booking gate reads. This filter used `nightlife_approved`, its
    // never-written twin, so "Nightlife Guides" was structurally empty: an
    // admin could approve a buddy for nightlife, that buddy could be booked for
    // nightlife, and they still never appeared in the nightlife section.
    section((q) => cityFilter(q).eq("nightlife_admin_approved", true).contains("categories", ["nightlife"]), 10),
    section((q) => cityFilter(q).contains("categories", ["language"]), 10),
    section((q) => cityFilter(q).eq("arrival_approved", true).contains("categories", ["arrival"]), 10),
    section((q) => cityFilter(q).contains("categories", ["content"]), 10),
    section((q) => cityFilter(q).lte("hourly_rate_usd", 25).order("hourly_rate_usd", { ascending: true }), 10),
    section((q) => cityFilter(q).gte("hourly_rate_usd", 60).order("average_rating", { ascending: false }), 10),
    section((q) => cityFilter(q).eq("group_approved", true), 10),
    section((q) => cityFilter(q).eq("verified", true).eq("buddy_level", "new").order("created_at", { ascending: false }), 10),
    section((q) => cityFilter(q).eq("city_ambassador", true), 10),
    section((q) => cityFilter(q).order("created_at", { ascending: false }), 5),
  ]);

  emitAnalyticsEvent(svc, "search", { userId: user.id, city, metadata: { type: "sections" } });

  res.json({
    sections: [
      { key: "available_now",       title: "Available Now",              buddies: availableNowRows.map(mapMarketplaceBuddy) },
      { key: "top_in_city",         title: "Top Buddies in This City",   buddies: topCityRows.map(mapMarketplaceBuddy) },
      { key: "female_favorites",    title: "Female Traveler Favorites",  buddies: femaleRows.map(mapMarketplaceBuddy) },
      { key: "nightlife",           title: "Nightlife Guides",           buddies: nightlifeRows.map(mapMarketplaceBuddy) },
      { key: "language_help",       title: "Language Help",              buddies: languageRows.map(mapMarketplaceBuddy) },
      { key: "arrival_help",        title: "Arrival Support",            buddies: arrivalRows.map(mapMarketplaceBuddy) },
      { key: "content_photo",       title: "Content & Photo",            buddies: contentRows.map(mapMarketplaceBuddy) },
      { key: "budget_friendly",     title: "Budget-Friendly Picks",      buddies: budgetRows.map(mapMarketplaceBuddy) },
      { key: "luxury",              title: "Luxury Experiences",         buddies: luxuryRows.map(mapMarketplaceBuddy) },
      { key: "group",               title: "Group Experiences",          buddies: groupRows.map(mapMarketplaceBuddy) },
      { key: "new_verified",        title: "New Verified Buddies",       buddies: newVerifiedRows.map(mapMarketplaceBuddy) },
      { key: "city_ambassadors",    title: "City Ambassadors",           buddies: ambassadorRows.map(mapMarketplaceBuddy) },
      { key: "request_a_buddy",     title: "Request a Buddy",            buddies: requestRows.map(mapMarketplaceBuddy), isCtaSection: true },
    ],
    city,
  });
});

// ── Available Now ─────────────────────────────────────────────────────────────

router.get("/rent-a-buddy/available-now", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  const city = req.query.city as string | undefined;

  // Fail-closed bidirectional block filter — see GET /sections. requireUser, so
  // `null` means expose nobody. Resolved before the profile read.
  const blockedSet = await fetchBlockedSet(svc as any, auth.user.id);
  if (blockedSet === null) { res.json({ buddies: [] }); return; }

  // BUDDY_PUBLIC_COLUMNS, not `*`: this list is served straight to a browsable
  // card, and nothing in this handler reads a non-public column.
  let q = whereAvailableNow(svc
    .from("rent_buddy_profiles")
    .select(BUDDY_PUBLIC_COLUMNS)
    .eq("status", "active")
    .eq("admin_status", "active").eq("risk_hold", false)
  );

  // Case/whitespace-insensitive match — must agree with /rent-buddy/launch-status'
  // availableNowCount, which uses the same ilike-on-trimmed-city comparison. An
  // exact `.eq` here previously let this list silently disagree with the count
  // used to decide whether to show a "buddies available" claim elsewhere.
  if (city) q = q.ilike("city", city.trim());

  const { data, error } = await q.limit(20 * SHELF_READS);
  if (error) return sendError(res, 'db_error', error.message);
  const rows = await shelf(svc, auth.user.id, data, blockedSet, 20);
  res.json({ buddies: rows.map(mapMarketplaceBuddy) });
});

// ── Top in city ───────────────────────────────────────────────────────────────

router.get("/rent-a-buddy/cities/:city/top", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  const { city } = req.params;

  // Fail-closed bidirectional block filter — see GET /sections. requireUser, so
  // `null` means expose nobody.
  const blockedSet = await fetchBlockedSet(svc as any, auth.user.id);
  if (blockedSet === null) { res.json({ buddies: [] }); return; }

  // BUDDY_PUBLIC_COLUMNS, not `*`: `completed_count` is in the allow-list, so
  // the ordering below is unaffected, and nothing here reads a non-public column.
  const { data, error } = await svc
    .from("rent_buddy_profiles")
    .select(BUDDY_PUBLIC_COLUMNS)
    .eq("status", "active")
    .eq("admin_status", "active").eq("risk_hold", false)
    .eq("city", city)
    .order("completed_count", { ascending: false })
    .limit(20 * SHELF_READS);

  if (error) return sendError(res, 'db_error', error.message);
  const rows = await shelf(svc, auth.user.id, data, blockedSet, 20, await choicesForRecommendations(svc as any, auth.user.id));
  res.json({ buddies: rows.map(mapMarketplaceBuddy) });
});

// ── Availability settings ─────────────────────────────────────────────────────
//
// They live in two places (lib/buddyAvailabilitySettings.ts). The notice, the buffer
// and the limit are on the profile, so this page and the dashboard cannot give two
// answers. The rest is one row that is no day, and every reader of days leaves it out.
// Vacation is not among them: it is set on the dashboard, where a booking looks for it.

router.get("/rent-a-buddy/me/availability-settings", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  const buddyProfile = await requireBuddyProfile(svc, auth.user.id);
  if (!buddyProfile) return sendError(res, 'not_found', "Buddy profile not found.");

  const read = await readAvailabilitySettings(svc, buddyProfile.id);
  if (!read.ok) return sendError(res, read.kind, read.message);

  const { row } = read;
  res.json({
    settings: {
      minNoticeHours: buddyProfile.min_notice_hours ?? null,
      bufferMinutes: buddyProfile.buffer_minutes ?? null,
      maxBookingsPerDay: buddyProfile.max_bookings_per_day ?? null,
      vacationDates: [], // for older apps; see lib/buddyAvailabilitySettings.ts
      weeklyBlocks: row?.weekly_blocks ?? [],
      oneTimeBlocks: row?.one_time_blocks ?? [],
      // Before the first save: what the columns say for a new row.
      nightlifeAvailable: row?.nightlife_available ?? false,
      arrivalAvailable: row?.arrival_available ?? false,
      groupAvailable: row?.group_available ?? false,
      customAvailable: row?.custom_available ?? true,
    },
  });
});

router.patch("/rent-a-buddy/me/availability-settings", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;
  const buddyProfile = await requireBuddyProfile(svc, auth.user.id);
  if (!buddyProfile) return sendError(res, 'not_found', "Buddy profile not found.");

  // Only what was sent is stored. A form that was open for a while must not put back
  // what was changed on another page in the meantime, so the app sends what it shows.
  // The same call again gives the same settings.
  const sent: Record<string, unknown> = req.body ?? {};
  const saved = await saveAvailabilitySettings(svc, buddyProfile.id, sent);
  if (!saved.ok) return sendError(res, saved.kind, saved.message);

  res.json({ ok: true });
});

// ── Available Now toggle ──────────────────────────────────────────────────────

router.post("/rent-a-buddy/me/available-now", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;
  const buddyProfile = await requireBuddyProfile(svc, auth.user.id);
  if (!buddyProfile) return sendError(res, 'not_found', "Buddy profile not found."); if (!await requireBuddyPaymentReadyToPublish(svc, res, auth.user.id)) return; // OD-PAY-10: payment-provider verification before publishing (foot of file)

  const durationMinutes = Number(req.body?.durationMinutes ?? 60);
  const nowMs = Date.now();
  const until = new Date(nowMs + durationMinutes * 60 * 1000).toISOString();

  const { error } = await svc
    .from("rent_buddy_profiles")
    .update({ available_now: true, available_now_until: until, updated_at: new Date(nowMs).toISOString() })
    .eq("id", buddyProfile.id);

  if (error) return sendError(res, 'db_error', error.message);

  // Invalidate the suggested-city cache — buddy availability just changed
  invalidateSuggestedCityCache();

  // Notify waitlisted travelers
  void notifyWaitlistedTravelers(svc, buddyProfile);

  res.json({ ok: true, availableUntil: until });
});

router.delete("/rent-a-buddy/me/available-now", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;
  const buddyProfile = await requireBuddyProfile(svc, auth.user.id);
  if (!buddyProfile) return sendError(res, 'not_found', "Buddy profile not found.");

  const { error } = await svc
    .from("rent_buddy_profiles")
    .update({ available_now: false, available_now_until: null, updated_at: new Date().toISOString() })
    .eq("id", buddyProfile.id);

  if (error) return sendError(res, 'db_error', error.message);

  // Invalidate the suggested-city cache — buddy availability just changed
  invalidateSuggestedCityCache();

  res.json({ ok: true });
});

// ── Request a Buddy ───────────────────────────────────────────────────────────

router.post("/rent-a-buddy/requests", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;
  if (!await bookingCouldFollow(svc, res, { userId: user.id, city: req.body?.city, category: req.body?.category, groupSize: req.body?.groupSize, durationH: storedHours(Number(req.body?.durationMinutes ?? 120) / 60) || 0, by: "offer" })) return; // as in POST /rent-a-buddy/bookings
  const {
    city, lat, lng, category, desiredDate, desiredTime,
    durationMinutes, groupSize, budgetMinUsd, budgetMaxUsd,
    languageNeeded, energyType, safetyPrefs, paymentModePref, notes,
  } = req.body ?? {};

  if (!city || !category) return sendError(res, 'invalid_payload', "city and category are required.");

  // Reject any non-numeric (but present) coord value — string, boolean, object, etc.
  if (isNonNumericCoord(lat) || isNonNumericCoord(lng)) {
    return sendError(res, 'invalid_payload', "lat and lng must be finite numbers.");
  }
  const latPresent = typeof lat === "number" && Number.isFinite(lat);
  const lngPresent = typeof lng === "number" && Number.isFinite(lng);
  if (latPresent !== lngPresent) {
    return sendError(res, 'invalid_payload', "lat and lng must both be provided together.");
  }

  // Policy scan on notes
  let policyFlag = false;
  let policyFlagReason: string | null = null;
  if (notes && typeof notes === "string") {
    const BLOCKED = [/\bescort\b/i, /\bsex\b/i, /\bprostitut/i, /\bgfe\b/i, /\bhappy.ending/i, /\boff.app\b/i, ...REQUEST_NOTE_WORDS];
    for (const re of BLOCKED) {
      if (re.test(notes)) {
        policyFlag = true;
        policyFlagReason = "policy_violation_in_notes";
        break;
      }
    }
  }

  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  // Snapshot the service country onto the request so the policy that applies is
  // frozen at request-creation time (offer-accept reads this as authoritative).
  // An open request targets no specific buddy yet, so the service location IS the
  // requested city; derive the country server-side from the admin-curated
  // rent_buddy_city_rollouts mapping (same free-text country convention as the
  // rest of Rent-a-Buddy). Best-effort: a city with no rollout row leaves the
  // snapshot null, and offer-accept then re-derives from the offering buddy.
  let requestCountry: string | null = null;
  {
    const { data: rollout } = await svc
      .from("rent_buddy_city_rollouts")
      .select("country")
      .eq("city", city)
      .maybeSingle();
    const rc = (rollout as any)?.country;
    if (typeof rc === "string" && rc.trim().length > 0) requestCountry = rc.trim();
  }

  const { data, error } = await svc
    .from("rent_buddy_requests")
    .insert({
      traveler_id: user.id,
      city,
      country_code: requestCountry,
      lat: typeof lat === "number" && Number.isFinite(lat) ? lat : null,
      lng: typeof lng === "number" && Number.isFinite(lng) ? lng : null,
      category,
      desired_date: desiredDate ?? null,
      desired_time: desiredTime ?? null,
      duration_minutes: durationMinutes ?? 120,
      group_size: groupSize ?? 1,
      budget_min_usd: budgetMinUsd ?? null,
      budget_max_usd: budgetMaxUsd ?? null,
      language_needed: languageNeeded ?? null,
      energy_type: energyType ?? null,
      safety_prefs: safetyPrefs ?? {},
      payment_mode_pref: paymentModePref ?? "any",
      notes: notes ?? null,
      policy_flag: policyFlag,
      policy_flag_reason: policyFlagReason,
      status: "open",
      expires_at: expiresAt,
    })
    .select()
    .single();

  if (error) return sendError(res, 'db_error', error.message);

  // Find and notify eligible Buddies
  notifyEligibleBuddies(svc, data as any).catch(() => {});
  emitAnalyticsEvent(svc, "request", { userId: user.id, city, category });

  res.status(201).json({ request: mapRequest(data) });
});

/** Exported for testing. */
export async function notifyEligibleBuddies(svc: any, request: any) {
  const {data:buddies,error}=await svc.rpc("rab_radar_claim",{p_request:request.id});
  if (error) {
    logger.warn({ err: error, requestId: request.id }, "RAB Radar eligibility could not be read");
    return;
  }
  if (!buddies) return;

  // Never notify the traveler about their own request.
  const candidates = (buddies as any[]).filter((b: any) => b.user_id !== request.traveler_id);

  // Respect notification preferences: skip buddies who muted push globally or
  // turned off the rent_buddy category. Uses the shared preference system so
  // quiet hours / global mute / category toggles all apply.
  const prefService = new NotificationPreferenceService(svc);
  const candidateUserIds = candidates.map((b: any) => b.user_id);
  const [prefsByUser, catPrefsByUser] = await Promise.all([
    prefService.getPreferencesForUsers(candidateUserIds),
    prefService.getCategoryPreferenceForUsers(candidateUserIds, "rent_buddy"),
  ]);
  const eligible = candidates.filter((b: any) => {
    const prefs = prefsByUser.get(b.user_id);
    if (!prefs) return true;
    const channels = prefService.filterChannels(
      ["push"],
      prefs,
      catPrefsByUser.get(b.user_id),
      "normal",
      "rent_buddy",
    );
    return channels.includes("push");
  });
  const optedOut = candidates.length - eligible.length;
  if (optedOut > 0) {
    logger.info(
      { requestId: request.id, optedOut },
      "buddy request: buddies skipped by notification preferences",
    );
  }

  const buddyIds = eligible.map((b: any) => b.id);
  if (buddyIds.length > 0) {
    const { error: notifiedErr } = await svc
      .from("rent_buddy_requests")
      .update({ notified_buddy_ids: buddyIds })
      .eq("id", request.id);
    if (notifiedErr) logger.error({ err: notifiedErr, requestId: request.id }, "notified_buddy_ids update failed (best-effort)");
  }

  // Collect push tokens. Buddies who registered their device before the
  // rent_buddy_profiles token backfill existed only have a token on the
  // legacy profiles.expo_push_token column — fall back to it.
  // Track which user each token belongs to so retry-queue rows can be
  // attributed to the right buddy.
  const tokensByUser = new Map<string, string[]>();
  function addToken(userId: string, token: string) {
    const list = tokensByUser.get(userId) ?? [];
    list.push(token);
    tokensByUser.set(userId, list);
  }
  for (const b of eligible) {
    if (b.expo_push_token) addToken(b.user_id, b.expo_push_token);
  }
  const missingUserIds = eligible
    .filter((b: any) => !b.expo_push_token)
    .map((b: any) => b.user_id);
  if (missingUserIds.length > 0) {
    const { data: legacyRows } = await svc
      .from("profiles")
      .select("id, expo_push_token")
      .in("id", missingUserIds);
    for (const p of (legacyRows as any[]) ?? []) {
      if (p.expo_push_token) addToken(p.id, p.expo_push_token);
    }
  }

  if (tokensByUser.size === 0) {
    logger.info({ requestId: request.id, eligible: eligible.length }, "buddy request: no push tokens to notify");
    return;
  }

  const payload = {
    title: `New buddy request in ${request.city}`,
    body: `A traveler is looking for a ${request.category} buddy in ${request.city}. Open the app to send an offer.`,
    data: {
      type: "rent_buddy_request",
      requestId: request.id,
      city: request.city,
      category: request.category,
    },
  };

  const recipients = [...tokensByUser.entries()].map(([userId, tokens]) => ({ userId, tokens }));
  const result = await sendPushWithRetry(svc, recipients, payload);

  logger.info(
    { requestId: request.id, eligible: eligible.length, sent: result.sent },
    "buddy request: push notifications dispatched",
  );
}

function radarCard(row:any) {
  const {id,city,category,desiredDate,desiredTime,durationMinutes,groupSize,budgetMinUsd,budgetMaxUsd,languageNeeded,status,expiresAt}=mapRequest(row)!;
  return {id,city,category,desiredDate,desiredTime,durationMinutes,groupSize,budgetMinUsd,budgetMaxUsd,languageNeeded,status,expiresAt};
}

router.get("/rent-a-buddy/requests/:requestId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  const { requestId } = req.params;

  const { data, error } = await svc
    .from("rent_buddy_requests")
    .select("*")
    .eq("id", requestId)
    .maybeSingle();

  if (error) return sendError(res, 'db_error', error.message);
  if (!data) return sendError(res, 'not_found', "Request not found.");

  const req_ = data as any;
  if (req_.traveler_id !== auth.user.id) {
    const buddy=await requireBuddyProfile(svc,auth.user.id);
    if(!buddy)return sendError(res,'not_found',"Request unavailable.");
    const visible=await svc.rpc("rab_radar_visible",{p_buddy:buddy.id,p_request:requestId});
    if(visible.error)return sendError(res,'degraded_unavailable',"Radar unavailable.");
    if(!visible.data?.length)return sendError(res,'not_found',"Request unavailable.");
    const gap=await svc.from("rab_gap_briefs").select("shared,opens_at,return_by").eq("request_id",requestId).maybeSingle();
    if(gap.error)return sendError(res,'degraded_unavailable',"Brief unavailable.");
    return res.json({request:{...radarCard(data),gap:gap.data}});

  }

  res.json({ request: mapRequest(data) });
});

router.get("/rent-a-buddy/me/matching-requests", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  const buddyProfile = await requireBuddyProfile(svc, auth.user.id);
  if (!buddyProfile) return sendError(res, 'not_found', "Buddy profile not found.");

  const {data,error}=await svc.rpc("rab_radar_visible",{p_buddy:buddyProfile.id,p_request:null}).limit(50);
  if(error)return sendError(res,'degraded_unavailable',"Radar unavailable.");
  res.set("Cache-Control","private, no-store").json({requests:(data??[]).map(radarCard)});
});

// ── Offers ────────────────────────────────────────────────────────────────────

router.post("/rent-a-buddy/requests/:requestId/offers", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;

  const buddyProfile = await requireBuddyProfile(svc, user.id);
  if (!buddyProfile) return sendError(res, 'forbidden', "Active Buddy profile required."); if (!await requireBuddyPaymentReadyToPublish(svc, res, user.id)) return; // OD-PAY-10: payment-provider verification before publishing (foot of file)

  const { requestId } = req.params;
  const { data: requestRow } = await svc
    .from("rent_buddy_requests")
    .select("*")
    .eq("id", requestId)
    .eq("status", "open")
    .maybeSingle();

  if (!requestRow) return sendError(res, 'not_found', "Request not found or no longer open.");

  const visible=await svc.rpc("rab_radar_visible",{p_buddy:buddyProfile.id,p_request:requestId});
  if(visible.error)return sendError(res,'degraded_unavailable',"Request eligibility unavailable.");
  if(!visible.data?.length)return sendError(res,'not_found',"Request unavailable.");
  const pilot=req.body?.gapPlan==null?null:gapPlan.safeParse(req.body.gapPlan);
  if(pilot&&!pilot.success)return sendError(res,'invalid_payload',"Invalid outing plan.");
  const req_ = requestRow as any;
  if (req_.traveler_id === user.id) return sendError(res, 'invalid_payload', "Cannot offer on your own request.");

  const {
    proposedPriceUsd, depositAmountUsd,
    proposedStart, proposedEnd, meetupLocation, message,
    includedServices, addonsOffered, paymentMode, expiresInHours,
  } = req.body ?? {};

  if (!proposedPriceUsd) return sendError(res, 'invalid_payload', "proposedPriceUsd is required.");
  if (asksForDeposit(depositAmountUsd)) return sendError(res, 'invalid_payload', NO_DEPOSIT);
  const expiresAt = new Date(
    Date.now() + (expiresInHours ?? 12) * 60 * 60 * 1000
  ).toISOString();

  const { data, error } = await svc
    .from("rent_buddy_offers")
    .insert({
      request_id: requestId,
      ...(pilot ? { rab_gap_plan: pilot.data } : {}),
      buddy_profile_id: buddyProfile.id,
      buddy_user_id: user.id,
      proposed_price_usd: proposedPriceUsd,
      deposit_amount_usd: 0,
      cash_balance_usd: splitBookingPayment(proposedPriceUsd, paymentMode === "deposit_plus_cash" ? "none" : "full").cashBalanceUsd,
      proposed_start: proposedStart ?? null,
      proposed_end: proposedEnd ?? null,
      meetup_location: meetupLocation ?? null,
      message: message ?? null,
      included_services: includedServices ?? [],
      addons_offered: addonsOffered ?? [],
      payment_mode: paymentMode ?? "full_in_app",
      expires_at: expiresAt,
      status: "pending",
    })
    .select()
    .single();

  if (error) return sendError(res, 'db_error', error.message);
  emitAnalyticsEvent(svc, "offer_sent", { userId: user.id, buddyId: buddyProfile.id, city: req_.city, category: req_.category, amountUsd: Number(proposedPriceUsd) });
  void tellBuddyPerson(svc, req_.traveler_id, "offer_received", (data as any).id, { requestId, ...(req_.city ? { city: String(req_.city) } : {}) });
  res.status(201).json({ offer: mapOffer(data) });
});

router.get("/rent-a-buddy/requests/:requestId/offers", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  const { requestId } = req.params;

  // Only traveler who owns the request can view all offers
  const { data: requestRow, error: requestErr } = await svc
    .from("rent_buddy_requests")
    .select("traveler_id")
    .eq("id", requestId)
    .maybeSingle();

  if (requestErr) return sendError(res, 'degraded_unavailable', "Offers unavailable."); if (!requestRow || (requestRow as any).traveler_id !== auth.user.id) {
    return sendError(res, 'forbidden', "Not authorized to view offers for this request.");
  }

  // Fail-closed bidirectional block filter. Nothing stops a buddy the traveler
  // has blocked from offering on their open request — POST …/offers has no block
  // check — so without this the blocked person arrives on the traveller's screen
  // with their name, photo and rating. The offer row is left alone rather than
  // rejected: it simply is not shown, and expires on its own `expires_at`.
  const blockedSet = await fetchBlockedSet(svc as any, auth.user.id);
  if (blockedSet === null) { res.json({ offers: [], unavailable: true }); return; } // still nobody exposed; the flag keeps the app from reading it as "no offers yet"

  // The buddy embed is an EXPLICIT column list, already narrower than
  // BUDDY_PUBLIC_COLUMNS — no private column is read here, so this endpoint
  // never had the select("*") half of the defect. It is left narrow (reading
  // less is the right direction) and only the mapping is consolidated; the
  // resulting card is the canonical DTO over the columns actually fetched.
  // `user_id` is the one addition, and it is not a new disclosure: mapOffer
  // already puts the same value on the wire as `buddyUserId`.
  const { data, error } = await svc
    .from("rent_buddy_offers")
    .select("*, buddy:rent_buddy_profiles(id, user_id, display_name, tagline, average_rating, verified, buddy_level, cover_photo_url, status, admin_status, risk_hold)")
    .eq("request_id", requestId)
    .order("created_at", { ascending: false });

  if (error) return sendError(res, 'db_error', error.message);

  const all = withoutBlocked((data as any[]) ?? [], blockedSet, (o: any) => o.buddy_user_id), open = await ofOpenAccounts<any>(svc as any, auth.user.id, all.filter((o) => isLiveOffer(o.buddy)), "offers for a request", (o) => o.buddy_user_id);
  if (!open) return sendError(res, 'degraded_unavailable', "Offers unavailable."); // nobody new gets the offer of a stopped Buddy, or of a closed account
  const offers = all.filter((o) => o.accepted_booking_id || open.includes(o)).map((o: any) => ({
    ...mapOffer(o),
    buddy: o.buddy ? mapMarketplaceBuddy({ ...o.buddy, status: undefined }) : null, // read for the rule above, not for the card
  }));

  res.json({ offers });
});

router.get("/rent-a-buddy/me/offers", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;

  const { data, error } = await svc
    .from("rent_buddy_offers")
    .select("*")
    .eq("buddy_user_id", auth.user.id)
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) return sendError(res, 'db_error', error.message);
  res.json({ offers: (data ?? []).map(mapOffer) });
});

router.post("/rent-a-buddy/offers/:offerId/accept", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const svc = sc() ?? auth.client;

  // Booking-creation gate stack. Accepting an offer INSERTs a
  // rent_buddy_bookings row, so this is a creation path and takes the same
  // gates as POST /rent-a-buddy/bookings — it previously had none of them, not
  // even the admin user-limits check its package-book sibling performs.
  // Wiring action "offer-accept" also revives the rollout branch at
  // rentABuddyRollout.ts:270-280, which was dead because no caller passed it,
  // so RENT_BUDDY_OFFERS_ENABLED gated nothing.
  if (!await requireBookingKyc(svc, res, MARKET_DECIDED_LATER)) return; // identity half now; coverage for the service country below (P-1)
  if (await isKillSwitchEngaged(svc, 'disable_rent_buddy_booking')
      || await isKillSwitchEngaged(svc, 'disable_rab_bookings')) {
    return res.status(404).json({ error: 'feature_disabled', gate: await engagedRabBookingKillSwitch(svc), message: 'Rent-a-Buddy bookings are temporarily disabled' });
  }

  const { offerId } = req.params;
  const { data: offer, error: offerErr } = await svc
    .from("rent_buddy_offers")
    .select("*, request:rent_buddy_requests(*)")
    .eq("id", offerId)
    .maybeSingle();

  if (offerErr) return sendError(res, 'degraded_unavailable', "The offer could not be read."); if (!offer) return sendError(res, 'not_found', "Offer not found.");
  const o = offer as any;
  if (o.status !== "pending") return sendError(res, 'invalid_payload', `Offer is already ${o.status}.`);
  if (o.request.traveler_id !== user.id) return sendError(res, 'forbidden', "Only the traveler can accept offers.");

  // City/category rollout + admin user limits. Deferred to here rather than the
  // top of the handler because both values live on the offer's parent request,
  // so they are not knowable until the offer has been loaded.
  const offerAccess = await checkRentBuddyAccess({
    sc: svc, userId: user.id,
    city: o.request.city, category: o.request.category,
    action: "offer-accept",
  });
  if (!offerAccess.allowed) {
    return res.status(offerAccess.httpStatus).json({ error: offerAccess.code, message: offerAccess.message });
  }

  const offerLimits = await getUserLimits(svc, user.id);
  if (offerLimits?.rent_buddy_disabled || offerLimits?.traveler_booking_disabled) {
    return res.status(403).json({
      error: "access_limited",
      message: "Rent a Buddy access is limited while your account is under review.",
    });
  }

  // Shared booking-CREATION safety gates (audit RAB-2). Accepting an offer INSERTs
  // a booking, so it must clear the same launch-control (age/DOB/ID/phone), block
  // table, self-booking, nightlife category/admin approval + public-meetup, and
  // high-risk two-sided verification gates as POST /rent-a-buddy/bookings. Run
  // BEFORE the offer is claimed so a blocked/under-age/unverified traveler cannot
  // mutate offer state. Kill switch + limits already ran above; the rollout piece
  // runs here with action:"book" so the MVP unverified-user block fires (the
  // action:"offer-accept" call above only gates the RENT_BUDDY_OFFERS_ENABLED flag).
  const { data: offerBuddyProfile } = await svc
    .from("rent_buddy_profiles")
    .select("*")
    .eq("id", o.buddy_profile_id)
    .maybeSingle();
  if (!offerBuddyProfile) return sendError(res, 'not_found', "Buddy not found.");
  // Governing country: prefer the REQUEST's snapshot (authoritative — it froze
  // the country at request-creation time, so later buddy-location edits can't
  // move the goalposts). Only when the request has no snapshot (legacy rows) do
  // we re-derive from the offering buddy. If still unresolved with launch
  // controls present, enforceBookingCreationGates fails closed.
  const acceptCountry = ((o.request as any).country_code ?? null) ?? deriveServiceCountry(offerBuddyProfile); if (!await requireBookingKyc(svc, res, acceptCountry)) return; // P-1: identity coverage for the booking's service country, before the offer is claimed
  if (!await enforceBookingCreationGates({
    sc: svc, res, userId: user.id, buddyProfile: offerBuddyProfile,
    city: o.request.city,
    countryCode: acceptCountry,
    category: o.request.category,
    groupSize: o.request.group_size,
    paymentMode: o.payment_mode,
    applyRollout: true,
  })) return;

  if(req.body?.appointmentProtocol!==1)
    return res.status(409).json({error:"appointment_review_required",message:"Open this proposal in appointment checkout to review its exact terms."});
  try {
    const proposal=await readMarketOffer(svc,user.id,String(offerId));
    if(!proposal)return res.status(409).json({error:"market_offer_changed"});
    res.set("Cache-Control","private, no-store");
    const t=proposal.terms;
    let zone=null;
    if(t.startsAt && t.endsAt && t.meetingPlace){
      const options=await checkoutOptions(svc,user.id,{buddyId:t.buddy,market:t.city,service:t.category,meetingPlace:t.meetingPlace.trim(),
        party:t.party??1,start:Date.parse(t.startsAt)/1000,end:Date.parse(t.endsAt)/1000,totalMinor:t.totalMinor,zone:null});
      const zones=new Set(options.map(o=>o.zone));
      if(zones.size===1)zone=options[0].zone;
    }
    let previousOuting=null;
    if(t.gap){const link=await svc.from("rab_gap_recovery_consents").select("booking_id").eq("request_id",t.request).eq("traveler",user.id).maybeSingle();
      if(link.error)throw link.error;
      if(link.data){const old=await svc.from("rent_buddy_bookings").select("rab_gap_receipt,reviewed_total_minor").eq("id",link.data.booking_id).eq("traveler_id",user.id).single();
        if(old.error)throw old.error;previousOuting={...old.data.rab_gap_receipt,feeMinor:old.data.reviewed_total_minor};}}
    return res.json({...proposal,zone,previousOuting});
  } catch {
    return sendError(res,"degraded_unavailable","The proposal could not be checked.");
  }
});

router.post("/rent-a-buddy/offers/:offerId/decline", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;
  const { offerId } = req.params;

  const { data: offer, error: offerErr } = await svc.from("rent_buddy_offers").select("*, request:rent_buddy_requests(traveler_id)").eq("id", offerId).maybeSingle();
  if (offerErr) return sendError(res, 'degraded_unavailable', "The offer could not be read."); if (!offer) return sendError(res, 'not_found', "Offer not found.");
  const o = offer as any;
  if (o.request.traveler_id !== auth.user.id) return sendError(res, 'forbidden', "Only the traveler can decline offers.");

  const { data: declinedRows, error: declineErr } = await svc.from("rent_buddy_offers").update({ status: "declined", updated_at: new Date().toISOString() }).eq("id", offerId).eq("status", "pending").select("id"); // compare-and-set like /withdraw: another device may have accepted it into a booking
  if (declineErr) return sendError(res, 'db_error', declineErr.message); if (!declinedRows?.length) return sendOfferSettled(svc, res, offerId, "declined");
  emitAnalyticsEvent(svc, "offer_declined", { userId: auth.user.id });
  res.json({ ok: true });
});

router.post("/rent-a-buddy/offers/:offerId/withdraw", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;
  const { offerId } = req.params;

  const { data: offer, error: offerErr } = await svc.from("rent_buddy_offers").select("buddy_user_id, status").eq("id", offerId).maybeSingle();
  if (offerErr) return sendError(res, 'degraded_unavailable', "The offer could not be read."); if (!offer) return sendError(res, 'not_found', "Offer not found.");
  if ((offer as any).buddy_user_id !== auth.user.id) return sendError(res, 'forbidden', "Only the Buddy can withdraw their offer.");
  // Compare-and-set on `pending` (testing-mode lane tm-rab): an ACCEPTED offer has a live booking behind it, and withdrawing it used to flip it to `withdrawn` anyway.
  const { data: withdrawnRows, error: withdrawErr } = await svc.from("rent_buddy_offers").update({ status: "withdrawn", updated_at: new Date().toISOString() }).eq("id", offerId).eq("status", "pending").select("id");
  if (withdrawErr) return sendError(res, 'db_error', withdrawErr.message);
  return (Array.isArray(withdrawnRows) && withdrawnRows.length > 0) ? res.json({ ok: true }) : sendOfferSettled(svc, res, offerId, "withdrawn");
});

// ── Packages (v2) ─────────────────────────────────────────────────────────────

router.post("/rent-a-buddy/me/packages/v2", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;
  const buddyProfile = await requireBuddyProfile(svc, auth.user.id);
  if (!buddyProfile) return sendError(res, 'forbidden', "Active Buddy profile required."); if (req.body?.isActive !== false && !await requireBuddyPaymentReadyToPublish(svc, res, auth.user.id)) return; // OD-PAY-10: payment-provider verification before publishing (foot of file)

  const {
    title, description, category, city, durationH, priceUsd,
    maxGroup, depositRequired, depositPercent, paymentModesAllowed,
    includedStops, includedServices, addonIds, isActive,
  } = req.body ?? {};

  if (!title || !category || !priceUsd) return sendError(res, 'invalid_payload', "title, category, priceUsd required."); if (asksForDeposit(depositRequired) || asksForDeposit(depositPercent)) return sendError(res, 'invalid_payload', NO_DEPOSIT);
  { const p = Number(priceUsd); if (!Number.isFinite(p) || p <= 0 || p > 100000) return sendError(res, 'invalid_payload', "priceUsd must be a positive number up to 100000."); }  // API-07

  if (!isGroupSize(maxGroup ?? 1)) return sendError(res, 'invalid_payload', NO_GROUP_SIZE);
  const needsAdminReview = category === "nightlife" || category === "arrival" || (maxGroup ?? 1) > 4;
  const adminStatus = needsAdminReview ? "pending" : "approved";

  const { data, error } = await svc
    .from("rent_buddy_packages")
    .insert({
      buddy_id: buddyProfile.id,
      title,
      description: description ?? null,
      category,
      city: city ?? buddyProfile.city,
      duration_h: durationH ?? 2,
      price_usd: priceUsd,
      max_group: maxGroup ?? 1,
      is_active: isActive ?? true,
      // No deposit is taken on any booking path (owner decision 2026-10-04),
      // so an experience created without naming a deposit does not advertise
      // one. These defaults used to be `true` / 20, which told a traveller a
      // 20 % deposit was required on a booking that then charged none —
      // `calculateDeposit` has never read these columns.
      deposit_required: depositRequired ?? false,
      deposit_percent: depositPercent ?? 0,
      payment_modes_allowed: paymentModesAllowed ?? ["full_in_app"],
      included_stops: includedStops ?? [],
      included_services: includedServices ?? [],
      addon_ids: addonIds ?? [],
      admin_review_status: adminStatus,
    })
    .select()
    .single();

  if (error) return sendError(res, 'db_error', error.message);
  res.status(201).json({ pkg: mapPackage(data), requiresAdminReview: needsAdminReview });
});

router.patch("/rent-a-buddy/me/packages/v2/:packageId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;
  const buddyProfile = await requireBuddyProfile(svc, auth.user.id);
  if (!buddyProfile) return sendError(res, 'forbidden', "Active Buddy profile required."); if (req.body?.isActive === true && !await requireBuddyPaymentReadyToPublish(svc, res, auth.user.id)) return; // OD-PAY-10: payment-provider verification before publishing (foot of file)

  const { packageId } = req.params;
  const { data: existing } = await svc
    .from("rent_buddy_packages")
    .select("id, buddy_id")
    .eq("id", packageId)
    .eq("buddy_id", buddyProfile.id)
    .maybeSingle();

  if (!existing) return sendError(res, 'not_found', "Package not found.");

  const {
    title, description, priceUsd, maxGroup, isActive,
    depositRequired, depositPercent, paymentModesAllowed,
    includedStops, includedServices, addonIds,
  } = req.body ?? {};

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }; if (asksForDeposit(depositRequired) || asksForDeposit(depositPercent)) return sendError(res, 'invalid_payload', NO_DEPOSIT);
  if (title !== undefined) patch.title = title;
  if (description !== undefined) patch.description = description;
  if (priceUsd !== undefined) patch.price_usd = priceUsd;
  if (maxGroup !== undefined) { if (!isGroupSize(maxGroup)) return sendError(res, 'invalid_payload', NO_GROUP_SIZE); patch.max_group = maxGroup; }
  if (isActive !== undefined) patch.is_active = isActive;
  if (depositRequired !== undefined) patch.deposit_required = depositRequired;
  if (depositPercent !== undefined) patch.deposit_percent = depositPercent;
  if (paymentModesAllowed !== undefined) patch.payment_modes_allowed = paymentModesAllowed;
  if (includedStops !== undefined) patch.included_stops = includedStops;
  if (includedServices !== undefined) patch.included_services = includedServices;
  if (addonIds !== undefined) patch.addon_ids = addonIds;

  // An approval for a small group does not cover a large
  // one: raised above four people the package waits for
  // a review, as a new one does (lib/buddyPackageEdit.ts).

  const { data, error } = await changePackage(patch, (more) => svc.from("rent_buddy_packages").update(more.admin_review_status ? { ...patch, admin_review_status: more.admin_review_status } : patch).eq("id", packageId).eq("buddy_id", buddyProfile.id));
  if (error) return sendError(res, 'db_error', error.message);

  if (!data) return sendError(res, 'not_found', "Package not found.");
  res.json({ pkg: mapPackage(data) });
});

router.get("/rent-a-buddy/buddies/:buddyId/packages", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  const audience = await offerAudience(svc as any, req.params.buddyId, auth.user.id); if (audience === "unavailable") return sendError(res, "degraded_unavailable", "The packages could not be loaded. Please try again."); if (audience === "closed") { res.json({ packages: [] }); return; }
  const { data, error } = await svc
    .from("rent_buddy_packages")
    .select("*")
    .eq("buddy_id", req.params.buddyId)
    .eq("is_active", true)
    .eq("admin_review_status", "approved");

  if (error) return sendError(res, 'db_error', error.message);
  res.json({ packages: (data ?? []).map(mapPackage) });
});

router.get("/rent-a-buddy/packages/:packageId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;

  const { data, error } = await svc
    .from("rent_buddy_packages")
    .select("*, stops:rent_buddy_package_stops(*)")
    .eq("id", req.params.packageId)
    .maybeSingle();

  if (error || !data || !await packageOpenTo(svc, data, auth.user.id)) return sendError(res, 'not_found', "Package not found.");
  res.json({ pkg: { ...mapPackage(data), stops: (data as any).stops ?? [] } });
});

router.post("/rent-a-buddy/packages/:packageId/book", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const svc = sc() ?? auth.client; const wanted = { traveler: user.id, packageId: req.params.packageId, day: req.body?.bookingDate ?? new Date().toISOString().slice(0, 10), sentDay: req.body?.bookingDate, groupSize: req.body?.groupSize, notes: req.body?.notes, paymentMode: req.body?.paymentMode, operationId: req.body?.operationId };
  const asked = await packageRequestState(svc, wanted); if (asked.kind !== "new") return answerPackageRequest(res, asked); // asked for before: the same booking
  // Booking-creation gate stack — see the offer-accept handler above. This path
  // checked rent_buddy_user_limits but nothing else: no KYC, no kill switches,
  // no rollout. Wiring action "package-book" also revives the dead branch at
  // rentABuddyRollout.ts:257-267, so RENT_BUDDY_PACKAGES_ENABLED (seeded false
  // in migrations/0090) finally gates something.
  if (!await requireBookingKyc(svc, res, MARKET_DECIDED_LATER)) return; // identity half now; coverage for the service country below (P-1)
  if (await isKillSwitchEngaged(svc, 'disable_rent_buddy_booking')
      || await isKillSwitchEngaged(svc, 'disable_rab_bookings')) {
    return res.status(404).json({ error: 'feature_disabled', gate: await engagedRabBookingKillSwitch(svc), message: 'Rent-a-Buddy bookings are temporarily disabled' });
  }

  const { data: pkg } = await svc
    .from("rent_buddy_packages")
    .select("*, buddy:rent_buddy_profiles(*)")
    .eq("id", req.params.packageId)
    .eq("is_active", true)
    .maybeSingle();

  if (!pkg) return sendError(res, 'not_found', "Package not found.");
  const p = pkg as any;
  if (p.admin_review_status !== "approved") return sendError(res, 'forbidden', "Package is pending admin review.");

  const { groupSize = 1, bookingDate, notes, paymentMode } = req.body ?? {};

  // Group size check
  if (!isGroupSize(groupSize)) return sendError(res, 'invalid_payload', NO_PARTY_SIZE); if (groupSize > (p.max_group ?? 1)) return sendError(res, 'invalid_payload', `Max group size for this package is ${p.max_group}.`);

  const buddy = p.buddy;
  if (!isLiveOffer(buddy)) return sendError(res, 'invalid_payload', "Buddy is not available."); // stopped for safety too, as in POST /rent-a-buddy/bookings
  // SILENT GATE — FAIL DIRECTION: ALWAYS-DENY. `group_approved` is
  // `boolean DEFAULT false NOT NULL` and has no writer anywhere: not in src/,
  // not in a migration, not in a trigger, and `rb_adjust_buddy_counter` is
  // hard-restricted to the three reliability counters. So this line refuses
  // EVERY package booking with groupSize > 1, for every buddy, permanently.
  //
  // Deliberately not "fixed" here: denial is the safe direction, and deciding
  // what grants group approval (admin review, like nightlife? a training item?
  // automatic above some completed_count?) is a product decision. The group
  // path is gated three times over and `max_group_size` — DEFAULT 4, written by
  // PATCH /rent-a-buddy/me/profile — is the one of the three that works, so the
  // capability is not unguarded, only unreachable.
  // See also CompatibilityScoreService's 'group_not_approved' exclusion, which
  // empties /rent-a-buddy/match for any traveller whose stored group_size > 1;
  // src/test/rentBuddyWriterlessGateDirection.test.ts proves both directions.
  if (groupSize > 1 && !buddy.group_approved) return sendError(res, 'invalid_payload', "This Buddy is not approved for group bookings.");

  // City/category rollout. Placed here because both values come off the loaded
  // package and its buddy, so they are not knowable at the top of the handler.
  // The existing user-limits check below is left as-is: it already performs the
  // same restriction lookup inline, and duplicating it via getUserLimits would
  // add a query without changing behaviour.
  const pkgAccess = await checkRentBuddyAccess({
    sc: svc, userId: user.id,
    city: buddy.city, category: p.category,
    action: "package-book", groupSize,
  });
  if (!pkgAccess.allowed) {
    return res.status(pkgAccess.httpStatus).json({ error: pkgAccess.code, message: pkgAccess.message });
  }

  // User limits
  const { data: limits } = await svc.from("rent_buddy_user_limits").select("*").eq("user_id", user.id).maybeSingle();
  const l = limits as any;
  if (l?.rent_buddy_disabled || l?.traveler_booking_disabled) return sendError(res, 'forbidden', "Booking is currently disabled for your account."); const beyondLimits = travelerLimitRefusal(l, { category: p.category, durationH: Number(p.duration_h), paymentMode: "full_in_app" }); if (beyondLimits) return res.status(403).json({ error: "access_limited", message: beyondLimits }); // how it is paid is settled below

  // Shared booking-CREATION safety gates (audit RAB-2). Booking a package INSERTs
  // a booking, so it must clear the same launch-control (age/DOB/ID/phone), block
  // table, self-booking, nightlife category/admin approval + public-meetup, and
  // high-risk two-sided verification gates as POST /rent-a-buddy/bookings. Kill
  // switch + limits already ran above; the rollout piece runs here with
  // action:"book" so the MVP unverified-user block fires (the action:"package-book"
  // call above only gates the RENT_BUDDY_PACKAGES_ENABLED flag).
  // Service country derived from the package's buddy (authoritative). Previously
  // this read `buddy.country_code`, a column that does NOT exist on
  // rent_buddy_profiles (the column is `country`), so it was ALWAYS null and the
  // country gate silently no-op'd for package bookings. deriveServiceCountry
  // reads the correct column.
  const packageCountry = deriveServiceCountry(buddy); if (!await requireBookingKyc(svc, res, packageCountry)) return; // P-1: identity coverage for the booking's service country
  if (!await enforceBookingCreationGates({
    sc: svc, res, userId: user.id, buddyProfile: buddy,
    city: buddy.city,
    countryCode: packageCountry,
    category: p.category,
    paymentMode,
    groupSize,
    applyRollout: true,
  })) return;

  // The in-app / cash split. No deposit is taken (owner decision 2026-10-04;
  // see PricingService's header), so there is nothing here that depends on the
  // traveller's booking history — the completed-bookings count this handler
  // used to fetch fed the deleted deposit ladder and nothing else, so the
  // unpaginated select that fetched it is gone with it.
  const depositResult = calculateDeposit({
    cashBalanceDisabled: l?.cash_balance_disabled ?? false,
    fullInAppRequired: l?.full_in_app_payment_required ?? false,
    disableDepositCash: buddy.disable_deposit_cash ?? false,
    buddyCashBalanceAccepted: buddy.cash_balance_accepted ?? true,
    riskHold: buddy.risk_hold ?? false,
    totalUsd: Number(p.price_usd),
  });
  const day = bookingDate ?? new Date().toISOString().slice(0, 10); if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return sendError(res, 'invalid_payload', "bookingDate must be a date (YYYY-MM-DD)."); const blocked = await findBlockingAvailabilityException(svc, buddy.id, day); if (blocked) return sendBuddyUnavailable(res, blocked.exception_type); // as in POST /rent-a-buddy/bookings
  const expiresAt = getBookingExpiresAt(day, isAvailableNow(buddy));

  const { data: booking, error: bkErr } = await svc
    .from("rent_buddy_bookings")
    .insert({
      buddy_id: buddy.id,
      traveler_id: user.id,
      package_id: p.id,
      booking_date: day,
      duration_h: p.duration_h,
      group_size: groupSize,
      city: buddy.city,
      country_code: packageCountry,
      category: p.category,
      notes: notes ?? null,
      payment_mode: depositResult.paymentMode,
      total_usd: p.price_usd,
      deposit_usd: depositResult.depositUsd,
      cash_balance_usd: depositResult.cashBalanceDue,
      pricing_type: "package",
      deposit_rule_applied: depositResult.depositRuleApplied,
      deposit_percent: depositResult.depositPercent,
      deposit_reason: depositResult.depositReason,
      is_group_booking: groupSize > 1,
      expires_at: expiresAt.toISOString(),
      status: "pending", ...(asked.columns.rab_open_key ? { rab_open_key: asked.columns.rab_open_key, rab_open_digest: asked.columns.rab_open_digest } : {}),
    })
    .select()
    .single();

  if (bkErr?.code === "23505") { const now = await packageRequestState(svc, wanted); if (now.kind !== "new") return answerPackageRequest(res, now); } if (bkErr) return sendError(res, 'db_error', bkErr.message);
  await createEarningsLedgerEntry(svc, booking as any, buddy.id).catch(() => {});
  emitAnalyticsEvent(svc, "booking", { userId: user.id, buddyId: buddy.id, city: buddy.city, category: p.category, amountUsd: Number(p.price_usd) });

  res.status(201).json({ booking: packageBookingForTraveler(booking) });
});

// ── Add-ons ───────────────────────────────────────────────────────────────────

router.get("/rent-a-buddy/buddies/:buddyId/addons", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  const audience = await offerAudience(svc as any, req.params.buddyId, auth.user.id); if (audience === "unavailable") return sendError(res, "degraded_unavailable", "The add-ons could not be loaded. Please try again."); if (audience === "closed") { res.json({ addons: [] }); return; }
  const { data, error } = await svc
    .from("rent_buddy_addons")
    .select("*")
    .eq("buddy_id", req.params.buddyId)
    .eq("is_active", true)
    .eq("admin_approved", true);

  if (error) return sendError(res, 'db_error', error.message);
  res.json({ addons: data ?? [] });
});

router.post("/rent-a-buddy/me/addons", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;
  const buddyProfile = await requireBuddyProfile(svc, auth.user.id);
  if (!buddyProfile) return sendError(res, 'forbidden', "Active Buddy profile required.");

  const { title, description, priceUsd, category } = req.body ?? {};
  if (!title || priceUsd == null) return sendError(res, 'invalid_payload', "title and priceUsd required.");

  // Add-ons follow the auto-approve moderation model (product decision 2026-08-25):
  // there is NO admin review workflow for add-ons — nothing ever flips
  // admin_approved after creation and requires_admin_approval is read nowhere.
  // Honouring a client requiresAdminApproval flag (the previous behaviour) would
  // set admin_approved=false and hide the add-on from the marketplace
  // (GET .../addons filters admin_approved=true) with no path to ever approve it —
  // a self-inflicted permanent invisibility trap. So the flag is ignored and every
  // add-on is auto-approved. admin_approved / requires_admin_approval are
  // server-owned (migration 2156); the client cannot set them directly either.
  const { data, error } = await svc
    .from("rent_buddy_addons")
    .insert({
      buddy_id: buddyProfile.id,
      title,
      description: description ?? null,
      price_usd: priceUsd,
      category: category ?? null,
      is_active: true,
      requires_admin_approval: false,
      admin_approved: true,
    })
    .select()
    .single();

  if (error) return sendError(res, 'db_error', error.message);
  res.status(201).json({ addon: data });
});

router.patch("/rent-a-buddy/me/addons/:addonId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;
  const buddyProfile = await requireBuddyProfile(svc, auth.user.id);
  if (!buddyProfile) return sendError(res, 'forbidden', "Active Buddy profile required.");

  const { addonId } = req.params;
  const patch: Record<string, unknown> = {};
  const { title, description, priceUsd, isActive } = req.body ?? {};
  if (title !== undefined) patch.title = title;
  if (description !== undefined) patch.description = description;
  if (priceUsd !== undefined) patch.price_usd = priceUsd;
  if (isActive !== undefined) patch.is_active = isActive;

  const { data, error } = await svc
    .from("rent_buddy_addons")
    .update(patch)
    .eq("id", addonId)
    .eq("buddy_id", buddyProfile.id)
    .select()
    .single();

  if (error) return sendError(res, 'db_error', error.message);
  res.json({ addon: data });
});

router.post("/rent-a-buddy/bookings/:bookingId/addons", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const svc = sc();
  if (!svc) return sendError(res, "degraded_unavailable", "Booking add-ons are temporarily unavailable.");
  if (!await requireRentBuddyEnabled(svc, res)) return;

  const { bookingId } = req.params;
  const { data: booking } = await svc
    .from("rent_buddy_bookings")
    .select("*")
    .eq("id", bookingId)
    .maybeSingle();

  if (!booking) return sendError(res, 'not_found', "Booking not found.");
  const bk = booking as any;
  if (bk.traveler_id !== user.id) return sendError(res, 'forbidden', "Only the traveler can attach add-ons.");
  // Was ["pending","confirmed"], which admitted only "pending" in practice: it
  // omitted "requested" (canonical creation) AND "scheduled" (accept), while
  // listing "confirmed", which nothing writes. Add-ons were unattachable at
  // every point in a canonical booking's life.
  if (!(ADDON_ALLOWED_STATUSES as readonly string[]).includes(bk.status)) {
    return sendError(res, 'invalid_payload', "Add-ons can only be attached to a booking that has not started yet.");
  }

  const ids = z.array(z.string().uuid()).min(1).safeParse(req.body?.addonIds);
  if (!ids.success) return sendError(res, "invalid_payload", "Select valid add-ons."); if (!await changeMayBeMade(svc, res, user.id, bookingId, [{ field: "addons", proposed: { ids: ids.data } }])) return; // it costs more with them

  // Never fall back to separate writes. An acceptance or retry must see both
  // the line items and the new price, or neither.
  const { data, error } = await svc.rpc("rab_attach_booking_addons", {
    p_booking: bookingId, p_traveler: user.id, p_addons: [...new Set(ids.data)],
  });
  if (error) {
    if (["SCHEMA_MISSING", "SCHEMA_UNKNOWN", "PGRST202", "42883"].includes(error.code)) {
      return sendError(res, "degraded_unavailable", "Booking add-ons are temporarily unavailable.");
    }
    const refusal = bookingChangeRefusal(error, "addons");
    if (refusal) return res.status(409).json(refusal);
    if (error.code === "P0001" && error.message === "booking_addons_invalid")
      return sendError(res, "invalid_payload", "One or more add-ons are unavailable for this Buddy.");
    if (error.code === "P0001" && error.message === "booking_addons_changed")
      return res.status(409).json({ error: "booking_addons_changed", message: "Refresh the booking before adding extras." });
    return sendError(res, "db_error", "Could not attach add-ons.");
  }
  if (data?.ok !== true) return sendError(res, "db_error", "Could not confirm add-ons.");
  if (data.alreadyAttached) return res.json(data);
  const { addedUsd, ...result } = data;
  emitAnalyticsEvent(svc, "addon_attached", { userId: user.id, city: bk.city, category: bk.category, amountUsd: addedUsd });
  return res.json(result);
});

// ── Tips ──────────────────────────────────────────────────────────────────────

router.post("/rent-a-buddy/bookings/:bookingId/tip", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;

  const { bookingId } = req.params;
  const { data: booking } = await svc
    .from("rent_buddy_bookings")
    .select("*, buddy:rent_buddy_profiles(user_id, city, buddy_level)")
    .eq("id", bookingId)
    .maybeSingle();

  if (!booking) return sendError(res, 'not_found', "Booking not found.");
  const bk = booking as any;
  if (bk.traveler_id !== user.id) return sendError(res, 'forbidden', "Only the traveler can leave a tip.");
  if (bk.status !== "completed") return sendError(res, 'invalid_payload', "Tips are only allowed after a completed booking.");

  const { amountUsd, note, operationId } = req.body ?? {}; if (operationId !== undefined && (typeof operationId !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(operationId))) return sendError(res, 'invalid_payload', "operationId must be 8 to 128 letters, digits, dots, colons or dashes.");
  if (!amountUsd || Number(amountUsd) <= 0) return sendError(res, 'invalid_payload', "amountUsd must be positive.");
  if (![5, 10, 20].includes(Number(amountUsd)) && Number(amountUsd) > 200) {
    return sendError(res, 'invalid_payload', "Maximum tip amount is $200.");
  }

  // M8 — ONE call, and it ACCUMULATES.
  //
  // THE DEFECT THIS REPLACES. Three unrelated writes used to happen here with
  // no transaction: an upsert into rent_buddy_tips on conflict target
  // `booking_id` carrying the single `amountUsd`, then two explicitly
  // best-effort UPDATEs of the ledger's and the booking's `tip_usd`. The table
  // is UNIQUE on booking_id, so a traveller's second tip REPLACED the first —
  // there is no other copy of the destroyed amount and no reconciliation that
  // could recover it, which is why 12 §4 orders M8 ahead of the rest of Stage
  // 1B. The two trailing updates then wrote the single amount rather than the
  // running total, so the three copies could disagree even without a second tip.
  //
  // WHY A FAILURE IS NOW A 500 AND NOT A LOG LINE. The two UPDATEs were
  // best-effort by construction: they logged and the request still answered
  // `{ ok: true }`. A silently dropped money write reported as a success is
  // exactly the defect, so this is a DELIBERATE semantic change — the tip
  // either lands in all three places or the traveller is told it did not.
  //
  // `buddy_user_id` is no longer passed from here: the payee is derived
  // DB-side from the booking, so a caller cannot name someone else as the
  // recipient of a tip.
  const tip = await accumulateBookingTip(svc, bookingId, user.id, Number(amountUsd), note ?? null, operationId);
  if (!tip) {
    logger.error({ bookingId, userId: user.id }, "tip could not be applied");
    return sendError(res, 'db_error', "The tip could not be recorded. Please try again.");
  }

  if (tip.repeated === "other_amount") return res.status(409).json({ error: "action_key_conflict", message: "This request was already used for another tip." }); if (!tip.repeated) emitAnalyticsEvent(svc, "tip_sent", { userId: user.id, buddyId: bk.buddy_id, city: bk.buddy?.city, category: bk.category, amountUsd: Number(amountUsd) });

  // totalTipUsd is the RUNNING TOTAL on this booking, not the amount just
  // added — a second tip adds to the first rather than replacing it.
  res.json({ ok: true, totalTipUsd: tip.totalTipUsd, atomic: tip.atomic });
});

// ── Saved Buddies (enhanced) ──────────────────────────────────────────────────

router.post("/rent-a-buddy/buddies/:buddyId/save", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;
  const { notes } = req.body ?? {};

  const { error } = await svc
    .from("rent_buddy_saved")
    .upsert({
      user_id: auth.user.id,
      buddy_id: req.params.buddyId,
      notes: notes ?? null,
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id,buddy_id" });

  if (error) return sendError(res, 'db_error', error.message);
  await syncFavoritesCount(svc, req.params.buddyId);
  res.json({ ok: true });
});

router.delete("/rent-a-buddy/buddies/:buddyId/save", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;

  const { error: unsaveErr } = await svc.from("rent_buddy_saved").delete().eq("user_id", auth.user.id).eq("buddy_id", req.params.buddyId);
  if (unsaveErr) return sendError(res, 'db_error', unsaveErr.message);
  await syncFavoritesCount(svc, req.params.buddyId);
  res.json({ ok: true });
});

router.get("/rent-a-buddy/me/saved-buddies", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;

  // Fail-closed bidirectional block filter. Blocking someone you had already
  // saved must remove them from your own saved list too — a saved card carries
  // their name and photo exactly like a search result does.
  const blockedSet = await fetchBlockedSet(svc as any, auth.user.id);
  if (blockedSet === null) { res.json({ saved: [] }); return; }

  // BUDDY_PUBLIC_COLUMNS on the embed, not `*`: `rent_buddy_profiles(*)` pulled
  // legal_name, phone_number, exact_address, home_address and
  // id_verification_ref into memory on every saved card, and only the old local
  // mapper's happening not to emit them kept them off the wire.
  const { data, error } = await svc
    .from("rent_buddy_saved")
    .select(`*, buddy:rent_buddy_profiles(${BUDDY_PUBLIC_COLUMNS}, admin_status, risk_hold)`)
    .eq("user_id", auth.user.id)
    .order("updated_at", { ascending: false });

  if (error) return sendError(res, 'db_error', error.message);

  const visible = await ofOpenAccounts<any>(svc as any, auth.user.id, withoutBlocked(
    ((data as any[]) ?? []).filter((row) => isLiveOffer(row.buddy)), // an offer that was stopped has no card either; it stays saved
    blockedSet,
    (row: any) => row.buddy?.user_id,
  ), "saved Buddies", (row) => row.buddy.user_id); if (!visible) return sendError(res, 'degraded_unavailable', "Your saved Buddies could not be loaded. Please try again.");

  const results = visible.map((row: any) => ({
    buddyId: row.buddy_id,
    notes: row.notes,
    savedAt: row.created_at,
    updatedAt: row.updated_at,
    buddy: mapMarketplaceBuddy(row.buddy),
  }));

  res.json({ saved: results });
});

router.post("/rent-a-buddy/buddies/:buddyId/book-again", async (req, res) => {
  // Forward to /bookings creation with buddy pre-filled
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  const { buddyId } = req.params;

  const { data: buddyRow } = await svc
    .from("rent_buddy_profiles")
    .select("*")
    .eq("id", buddyId)
    .eq("status", "active")
    .maybeSingle();

  if (!isLiveOffer(buddyRow as any) || !["anybody", "buddy"].includes(await offerAudience(svc as any, buddyId, auth.user.id))) return sendError(res, 'not_found', "Buddy not found or unavailable.");

  const { category, durationH, bookingDate, notes } = req.body ?? {};
  const bud = buddyRow as any;

  res.json({
    suggestion: {
      buddyId: bud.id,
      buddyName: bud.display_name,
      city: bud.city,
      suggestedCategory: category ?? (bud.categories ?? [])[0] ?? "city",
      suggestedDurationH: durationH ?? 2,
      bookingDate: bookingDate ?? null,
      notes: notes ?? null,
      hourlyRateUsd: bud.hourly_rate_usd ? Number(bud.hourly_rate_usd) : null,
    },
    message: "Ready to book. Submit to /api/rent-a-buddy/bookings to confirm.",
  });
});

// ── Waitlist (v2) ─────────────────────────────────────────────────────────────

router.post("/rent-a-buddy/waitlist/v2", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  if (!await requireRentBuddyEnabled(svc, res)) return;

  const {
    city, lat, lng, category, language, budgetMaxUsd,
    desiredDate, desiredTime, notes, groupSize, expiryDays,
  } = req.body ?? {};

  if (!city) return sendError(res, 'invalid_payload', "city is required.");

  // Reject any non-numeric (but present) coord value — string, boolean, object, etc.
  if (isNonNumericCoord(lat) || isNonNumericCoord(lng)) {
    return sendError(res, 'invalid_payload', "lat and lng must be finite numbers.");
  }
  const latPresent = typeof lat === "number" && Number.isFinite(lat);
  const lngPresent = typeof lng === "number" && Number.isFinite(lng);
  if (latPresent !== lngPresent) {
    return sendError(res, 'invalid_payload', "lat and lng must both be provided together.");
  }

  const expires = expiryDays
    ? new Date(Date.now() + Number(expiryDays) * 24 * 60 * 60 * 1000).toISOString()
    : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  const { data, error } = await svc
    .from("rent_buddy_waitlist")
    .upsert({
      user_id: auth.user.id,
      city,
      lat: typeof lat === "number" && Number.isFinite(lat) ? lat : null,
      lng: typeof lng === "number" && Number.isFinite(lng) ? lng : null,
      category: category ?? null,
      language: language ?? null,
      budget_max_usd: budgetMaxUsd ?? null,
      desired_date: desiredDate ?? null,
      desired_time: desiredTime ?? null,
      notes: notes ?? null,
      group_size: groupSize ?? 1,
      status: "active",
      expires_at: expires,
    }, { onConflict: "user_id,city" })
    .select()
    .single();

  if (error) return sendError(res, 'db_error', error.message);
  emitAnalyticsEvent(svc, "waitlist_join", { userId: auth.user.id, city, category: category ?? null });
  res.status(201).json({ entry: data });
});

router.get("/rent-a-buddy/me/waitlist/v2", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;

  // Cancelled entries are excluded for the same reason as the v1 list in
  // rentABuddy.ts: the sibling DELETE below is a soft cancel, and a list that
  // still shows the entry makes the cancel look like it did nothing.
  const { data, error } = await svc
    .from("rent_buddy_waitlist")
    .select("*")
    .eq("user_id", auth.user.id)
    .neq("status", "cancelled")
    .order("created_at", { ascending: false });

  if (error) return sendError(res, 'db_error', error.message);
  res.json({ waitlist: data ?? [] });
});

router.delete("/rent-a-buddy/waitlist/:waitlistId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;

  const { error: waitlistErr } = await svc
    .from("rent_buddy_waitlist")
    .update({ status: "cancelled" })
    .eq("id", req.params.waitlistId)
    .eq("user_id", auth.user.id);
  if (waitlistErr) return sendError(res, 'db_error', waitlistErr.message);

  res.json({ ok: true });
});

// ── Pricing suggestion ────────────────────────────────────────────────────────

router.get("/rent-a-buddy/pricing/suggestion", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const {
    city = "Unknown",
    category = "city",
    durationMinutes = "120",
    buddyLevel = "new",
    groupSize = "1",
    pricingType = "hourly",
  } = req.query as Record<string, string>;

  const result = getPricingSuggestion(
    city, category, Number(durationMinutes), buddyLevel, Number(groupSize), pricingType
  );
  res.json(result);
});

// ── Earnings ──────────────────────────────────────────────────────────────────

/**
 * The booking columns this dashboard reads. Wider than the earnings fold's set
 * in rentABuddy.ts, because this handler also renders today's and upcoming
 * bookings to the client.
 */
const EARNINGS_DASHBOARD_BOOKING_COLUMNS =
  "id, status, total_usd, deposit_usd, cash_balance_usd, cash_balance_confirmed_by_buddy, booking_date, category, city, duration_h, tip_usd, pricing_type";

router.get("/rent-a-buddy/me/earnings/summary", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;

  const buddyProfile = await requireBuddyProfile(svc, auth.user.id);
  if (!buddyProfile) return sendError(res, 'not_found', "Buddy profile not found.");

  const today = new Date().toISOString().slice(0, 10);

  // The take rate comes from rent_buddy_fee_rules keyed on THIS buddy's level —
  // the same resolver the ledger writer uses (M1). It used to come from
  // `ledger[0].platform_fee_percent`: an arbitrary row's rate applied to every
  // completed booking, defaulting to a hard-coded 22 %. That select is gone
  // with it; nothing else in this handler read the ledger.
  //
  // M7 — both money reads are EXHAUSTIVE, and both can say "I could not read".
  //
  // THE DEFECT (09 §1.3.4). Both of these were a single unpaginated select
  // whose rows were then summed in JavaScript. PostgREST caps a select at its
  // configured max-rows and says nothing when it truncates — no error, no
  // header, just a shorter array — so a buddy past that cap was shown an
  // earnings total and a tip total that were silently too low, and the more
  // they had earned the more was missing. Worse, `(res.data ?? [])` turned a
  // FAILED read into an empty array, so an outage published a confident $0.
  // Both now page to exhaustion and return null on failure, and null is a 500.
  const [bookingRows, tipRows, feeSchedule, trustRes, credited] = await Promise.all([
    fetchAllBuddyBookingRows(svc, buddyProfile.id, EARNINGS_DASHBOARD_BOOKING_COLUMNS),
    fetchAllBuddyTipRows(svc, auth.user.id),
    resolveFeeSchedule(svc, buddyProfile.buddy_level),
    // Through the canonical seam (census-trust A17).
    getTrustProfileResult(svc, auth.user.id),
    readCreditedBookings(svc, auth.user.id),
  ]);

  // A buddy is told a take rate or told nothing. Quoting a fee the operator did
  // not configure is the defect (`08` §2.3); an error the client can surface is
  // the honest alternative to a fabricated 22 %.
  if (feeSchedule.status === "no_such_level") {
    logger.error(
      { userId: auth.user.id, buddyProfileId: buddyProfile.id, buddyLevel: feeSchedule.buddyLevel },
      "earnings summary refused: buddy_level has no rent_buddy_fee_rules row",
    );
    // Operator-neutral text: the log above carries the table and the level.
    return sendError(res, 'conflict',
      "Your buddy level has no fee schedule entry, so earnings cannot be estimated.");
  }
  if (feeSchedule.status === "read_failed") {
    logger.error(
      { userId: auth.user.id, buddyProfileId: buddyProfile.id, detail: feeSchedule.message, schemaAbsent: feeSchedule.schemaAbsent === true },
      "earnings summary refused: rent_buddy_fee_rules unreadable",
    ); // 3601 not run on this database (held for production) is a stated 503, not a 500 — lib/rentBuddyFeeSchedule.ts foot
    return feeSchedule.schemaAbsent ? sendError(res, 'degraded_unavailable', FEE_SCHEDULE_NOT_DEPLOYED) : sendError(res, 'db_error', describeFeeScheduleFailure(feeSchedule));
  }

  // A partial total is worse than no total on a buddy's own money screen: the
  // buddy cannot tell one from the other, and neither can an operator.
  if (bookingRows === null || tipRows === null || credited === null) {
    logger.error(
      { userId: auth.user.id, buddyProfileId: buddyProfile.id, bookingsFailed: bookingRows === null, tipsFailed: tipRows === null, journalFailed: credited === null },
      "earnings summary refused: booking/tip rows could not be read in full",
    );
    return sendError(res, 'db_error', "Earnings could not be totalled. Please try again.");
  }

  const bookings = bookingRows as any[];
  const tips = tipRows as any[];

  const todayBkgs = bookings.filter((b) => b.booking_date === today);
  // Same two-value blind spot as GET /me/requests, in JS rather than SQL: the
  // buddy's expected-earnings figure omitted every canonically-created booking
  // and every accepted one.
  const upcoming = bookings.filter((b) => b.booking_date > today && (UPCOMING_STATUSES as readonly string[]).includes(b.status));
  const completed = bookings.filter((b) => b.status === "completed");
  const disputed = bookings.filter((b) => b.status === "disputed");
  // THE SAME TWO-VALUE BLIND SPOT, on the other side of the lifecycle.
  // `cancelled` is written ONLY by admin dispute resolution. Every user-initiated
  // cancellation writes `cancelled_by_traveler` or `cancelled_by_buddy` (the
  // cancel route in rentABuddy.ts), so `b.status === "cancelled"` counted almost
  // every real cancellation as zero and the buddy's statusBreakdown reported a
  // cancellation history they did not have. This is the identical undercount
  // CANCELLED_BOOKING_STATUSES was created for in rentABuddyRollout.ts, where it
  // had made the city graduation gate falsely lenient; the set is imported
  // rather than re-listed so the two cannot drift apart again.
  const cancelled = bookings.filter((b) => CANCELLED_BOOKING_STATUSES.has(b.status));

  const sum = (arr: any[], key: string) => arr.reduce((s, r) => s + Number(r[key] ?? 0), 0);

  const totalTips = sum(tips, "amount_usd");
  const completedTotal = sum(completed, "total_usd");
  // M5 / `09` §1.3.1, the aggregate half. This was `depositCollected = sum(…,
  // "deposit_usd")`, published as BOTH `depositCollected` and
  // `inAppAmountCollected` — a buddy's own money screen told them a deposit had
  // been taken, and for a `full_in_app` booking `deposit_usd` is the whole
  // total, so it told them the entire booking value had been charged. The
  // ledger writer was fixed to record 0 and this was not, so the two surfaces
  // disagreed about the same bookings. The scheduled sum is still computed —
  // what a booking is worth is not the false claim — but what it is NAMED now
  // distinguishes "would be charged" from "was charged".
  const depositScheduled = sum(completed, "deposit_usd");
  const cashBalanceDue = completed
    .filter((b) => b.cash_balance_confirmed_by_buddy !== true)
    .reduce((s, b) => s + Number(b.cash_balance_usd ?? 0), 0);
  const cashBalanceConfirmed = completed
    .filter((b) => b.cash_balance_confirmed_by_buddy === true)
    .reduce((s, b) => s + Number(b.cash_balance_usd ?? 0), 0);

  // Platform fee estimate — one take rate, from the schedule of record, in
  // basis points (3601), rounded by the one rule in `applyBasisPoints`.
  const feeBasisPoints = feeSchedule.rule.platformFeeBasisPoints;
  // A booking paid in app is not estimated: the journal says what was credited.
  const creditedCompleted = completed.filter((b) => credited.bookings.has(String(b.id)));
  const creditedUsd = creditedCompleted.reduce((s, b) => s + credited.bookings.get(String(b.id))!, 0) / 100;
  const estimatedTotal = creditedCompleted.length === 0 ? completedTotal : completedTotal - sum(creditedCompleted, "total_usd");
  const estimatedPlatformFee = platformFeeUsdFor(estimatedTotal, feeSchedule.rule);
  const estimatedBuddyEarnings =
    estimatedPlatformFee === null ? null : roundUsd(estimatedTotal - estimatedPlatformFee + creditedUsd);

  // `null` means the completed total could not be priced. It is not a zero fee
  // and must not be published as one on a buddy's own money screen — the same
  // reasoning as the refusal two branches above, which is why it is the same
  // refusal.
  if (estimatedPlatformFee === null || estimatedBuddyEarnings === null) {
    logger.error(
      { userId: auth.user.id, buddyProfileId: buddyProfile.id, completedTotal, feeBasisPoints },
      "earnings summary refused: the completed total could not be priced",
    );
    return sendError(res, 'db_error', "Earnings could not be totalled. Please try again.");
  }

  res.json({
    isEstimated: true,
    // The warning used to stop one clause short of the truth: it said the CASH
    // balance was not charged and that payouts were not connected, and said
    // nothing about the in-app side — which is how it could sit directly above
    // a non-zero "Deposit collected".
    warning: credited.bookings.size > 0 ? SOME_COLLECTED_WARNING + " Cash balance is tracked but not charged." :
      "All figures are estimates. " + NOTHING_COLLECTED_WARNING + " Cash balance is tracked but not charged. Payout system not connected.",
    today: {
      bookingCount: todayBkgs.length,
      bookings: todayBkgs,
    },
    upcoming: {
      bookingCount: upcoming.length,
      bookings: upcoming,
    },
    completed: {
      count: completed.length,
      totalUsd: completedTotal,
      // What the bookings say WOULD be charged in app, under a name that does
      // not assert it happened — the ledger row's `deposit_amount`, aggregated.
      depositScheduled,
      // What the payment journal credited for these bookings; 0 until one is paid in app.
      depositCollected: creditedUsd,
      cashBalanceDue,
      cashBalanceConfirmed,
      inAppAmountCollected: creditedUsd,
    },
    /** Credited and not yet paid out. Negative when a refund or dispute took back money already paid out. */
    awaitingPayoutUsd: credited.unpaidMinor / 100,
    tips: { total: totalTips, count: tips.length },
    // The rate and the level it came from, published together so a buddy can
    // see WHICH schedule row priced them. Previously the percentage was never
    // returned at all, which is how three different rates coexisted unnoticed.
    // The basis points are the rate; `platformFeePercent` is published beside
    // them, derived, for the screens that still render a percentage.
    buddyLevel: feeSchedule.buddyLevel,
    platformFeeBasisPoints: feeBasisPoints,
    platformFeePercent: basisPointsToPercent(feeBasisPoints),
    estimatedPlatformFeeUsd: estimatedPlatformFee,
    estimatedBuddyEarningsUsd: estimatedBuddyEarnings,
    statusBreakdown: {
      completed: completed.length,
      disputed: disputed.length,
      cancelled: cancelled.length,
    },
    // null for "no profile", null for "unreadable" — the earnings summary has no
    // third state to render and inventing one here would be scope. What changed
    // is that the unreadable case is now LOGGED by the service instead of
    // vanishing into an unbound `.error`.
    trustScore: trustRes.state === "ok" ? (trustRes.profile.overall_score ?? null) : null,
    trustLevel: trustRes.state === "ok" ? (trustRes.profile.public_level ?? null) : null,
    profileViews: buddyProfile.profile_views ?? 0,
    searchAppearances: buddyProfile.search_appearances ?? 0,
    repeatClientCount: buddyProfile.repeat_client_count ?? 0,
    cityRanking: buddyProfile.city_ranking ?? null,
    averageRating: buddyProfile.average_rating ?? null,
    reviewCount: buddyProfile.review_count ?? 0,
  });
});

/**
 * One `rent_buddy_earnings_ledger` row → the camelCase shape the app's
 * `LedgerEntry` type declares. Exported so the mapping is unit-testable without
 * a database; the route below is the only caller.
 *
 * This used to be `{ ...row, isEstimated }` inline — a RAW spread — so every
 * field except `isEstimated` reached the app in snake_case while the app's type
 * said camelCase. `earnings-ledger.tsx` then called
 * `entry.buddyNetEstimatedAmount.toFixed(2)` on undefined and the screen threw
 * on its FIRST row. The type asserted the mapping had happened; nothing checked
 * that it had. GET /me/earnings/summary, directly above, always mapped properly.
 *
 * ── THE WARNING IS UNCONDITIONAL, AND THAT IS THE HONEST NAME (M6) ──────────
 * This used to read `row.is_estimated ? "Estimated — payout not processed"
 * : undefined`, and the `undefined` arm was UNREACHABLE.
 * `createEarningsLedgerEntry` is the only writer of `rent_buddy_earnings_ledger`
 * in this tree; it writes `is_estimated: true` and `cash_balance_confirmed:
 * false` at creation and nothing anywhere clears either one. There is no
 * settlement writer, no payout insert (`rent_buddy_payouts` has no INSERT
 * anywhere — `09` §1.4) and no payment path (`pay-deposit` / `pay-full` return
 * 503). A branch on a flag that can never be false is not a branch; it is a
 * claim that settlement exists, made by code that cannot settle anything.
 *
 * So the branch is gone and the warning always renders. `isEstimated` and
 * `cashBalanceConfirmed` are still reported, because they are what the row
 * actually says — but nothing DECIDES on them here any more.
 *
 * A booking paid in app is different: the payment journal holds its settled
 * amount, so the row shows that and says so (test: db/paidDayViews.db.test.ts).
 */
export const LEDGER_NOT_SETTLED_WARNING = "Estimated — payout not processed";
export const LEDGER_CREDITED_NOTE = "Paid in app — credited after commission, refunds and disputes";

/** `creditedMinor`: what the payment journal credited for this booking, when it was paid in app. */
export function toLedgerEntryView(row: any, creditedMinor?: number) {
  const credited = creditedMinor === undefined ? null : creditedMinor / 100;
  return {
    id: row.id,
    bookingId: row.booking_id,
    pricingType: row.pricing_type ?? null,
    totalBookingUsd: row.total_booking_usd,
    addonsUsd: row.addons_usd,
    tipUsd: row.tip_usd,
    // The rate this row was priced at, in basis points (3601). `null` on rows
    // written before 3601 — which is a fact about the row, not a rate — and the
    // percentage is published beside it, DERIVED from the basis points when
    // they exist and falling back to the row's own legacy mirror only when they
    // do not. Neither is ever a number this function made up: see the mobile
    // ledger screen, which used to render `platformFeePercent ?? 22`.
    platformFeeBasisPoints: row.platform_fee_basis_points ?? null,
    platformFeePercent:
      row.platform_fee_basis_points != null
        ? basisPointsToPercent(Number(row.platform_fee_basis_points))
        : (row.platform_fee_percent ?? null),
    platformFeeAmount: row.platform_fee_amount,
    travelerServiceFeeAmount: row.traveler_service_fee_amount,
    buddyGrossAmount: row.buddy_gross_amount,
    buddyNetEstimatedAmount: credited ?? row.buddy_net_estimated_amount,
    depositAmount: row.deposit_amount,
    inAppAmountCollected: credited ?? row.in_app_amount_collected,
    cashBalanceDue: row.cash_balance_due,
    cashBalanceConfirmed: row.cash_balance_confirmed,
    isEstimated: credited === null ? row.is_estimated : false,
    createdAt: row.created_at,
    warning: credited === null ? LEDGER_NOT_SETTLED_WARNING : LEDGER_CREDITED_NOTE,
  };
}

router.get("/rent-a-buddy/me/earnings/ledger", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;

  const limit = Math.min(Number(req.query.limit ?? 50), 200);
  const offset = Number(req.query.offset ?? 0);

  const { data, error, count } = await svc
    .from("rent_buddy_earnings_ledger")
    .select("*", { count: "exact" })
    .eq("buddy_user_id", auth.user.id)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) return sendError(res, 'db_error', error.message);
  const credited = await readCreditedBookings(svc, auth.user.id);
  if (credited === null) return sendError(res, 'db_error', "Earnings could not be read. Please try again.");

  const entries = (data ?? []).map((row: any) => toLedgerEntryView(row, credited.bookings.get(String(row.booking_id))));

  res.json({ ledger: entries, total: count ?? 0 });
});

// The earnings-ledger writer moved to lib/rentBuddyEarningsLedger.ts so the
// three booking-creation paths in rentABuddy.ts and rentABuddySpec.ts can share
// it. It was module-private here, which is exactly why they never wrote a row.

// ── Admin Marketplace ─────────────────────────────────────────────────────────

router.get("/rent-a-buddy/admin/marketplace/analytics", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: svc } = admin;

  const nowMs = Date.now();
  const since = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();

  const [bookingsRes, analyticsRes, waitlistRes, buddiesRes, feeRulesRes] = await Promise.all([
    svc.from("rent_buddy_bookings").select("id, city, category, status, total_usd, deposit_usd, cash_balance_usd, payment_mode, created_at, buddy_id").gte("created_at", since).order("id"), // a fixed order: the lists below follow the rows
    svc.from("rent_buddy_marketplace_analytics_events").select("*").gte("created_at", since),
    svc.from("rent_buddy_waitlist").select("city, category, status").order("id"),
    svc.from("rent_buddy_profiles").select("id, city, status, buddy_level, featured, city_ambassador, available_now, available_now_until").order("id"),
    svc.from("rent_buddy_fee_rules").select("*").order("id"),
  ]);

  const bookings = (bookingsRes.data ?? []) as any[];
  const events = (analyticsRes.data ?? []) as any[];
  const waitlist = (waitlistRes.data ?? []) as any[];
  const buddies = (buddiesRes.data ?? []) as any[];

  // By city.
  //
  // M5 / `09` §1.3.1, the operator-facing half. `inApp` summed
  // `full_in_app ? total_usd : deposit_usd` — the clearest statement of the
  // defect anywhere in the tree, since it spells out that a full-in-app
  // booking's ENTIRE value was being counted as money taken in app. Nothing is
  // charged, so the collected figure is 0 and the booked figure keeps the
  // number under `inAppScheduled`. An operator reading a launch decision off
  // this screen was reading booked volume labelled as collected cash.
  const cityStats: Record<string, {
    bookings: number; revenue: number; deposit: number; cash: number;
    inApp: number; inAppScheduled: number;
  }> = {};
  for (const b of bookings) {
    if (!cityStats[b.city]) {
      cityStats[b.city] = { bookings: 0, revenue: 0, deposit: 0, cash: 0, inApp: 0, inAppScheduled: 0 };
    }
    cityStats[b.city].bookings++;
    cityStats[b.city].revenue += Number(b.total_usd ?? 0);
    cityStats[b.city].deposit += Number(b.deposit_usd ?? 0);
    cityStats[b.city].cash += Number(b.cash_balance_usd ?? 0);
    cityStats[b.city].inAppScheduled +=
      b.payment_mode === "full_in_app" ? Number(b.total_usd ?? 0) : Number(b.deposit_usd ?? 0);
    cityStats[b.city].inApp = collectedInAppUsd(cityStats[b.city].inAppScheduled);
  }

  // By category
  const catStats: Record<string, { count: number; revenue: number }> = {};
  for (const b of bookings) {
    if (!catStats[b.category]) catStats[b.category] = { count: 0, revenue: 0 };
    catStats[b.category].count++;
    catStats[b.category].revenue += Number(b.total_usd ?? 0);
  }

  // Status counts
  const statusCounts: Record<string, number> = {};
  for (const b of bookings) {
    statusCounts[b.status] = (statusCounts[b.status] ?? 0) + 1;
  }

  // Waitlist demand
  const waitlistDemand: Record<string, number> = {};
  for (const w of waitlist) {
    const key = `${w.city}:${w.category ?? "any"}`;
    waitlistDemand[key] = (waitlistDemand[key] ?? 0) + 1;
  }

  // Supply by city
  const supply: Record<string, { total: number; active: number; availableNow: number }> = {};
  for (const b of buddies) {
    if (!supply[b.city]) supply[b.city] = { total: 0, active: 0, availableNow: 0 };
    supply[b.city].total++;
    if (b.status === "active") supply[b.city].active++;
    if (isAvailableNow(b)) supply[b.city].availableNow++;
  }

  // Summed once: the booked deposit total is reported BOTH as `deposit` and as
  // the input to the collected answer, and two reduces over the same rows is
  // how two figures over one set come to disagree.
  const depositBooked = bookings.reduce((s, b) => s + Number(b.deposit_usd ?? 0), 0);

  // Conversion
  const searches = events.filter((e) => e.event_type === "search").length;
  const completedCount = bookings.filter((b) => b.status === "completed").length;
  const conversionRate = searches > 0 ? Math.round((completedCount / searches) * 10000) / 100 : 0;

  // Policy flags
  const own = await ownCasesOr500(req, res, svc, admin.userId, "rent_buddy_policy_flags"); if (!own) return; const { data: flagsData } = await svc.from("rent_buddy_policy_flags").select("id, severity, status, booking_id, flagged_user_id, reporter_user_id").gte("created_at", since);
  const flags = ((flagsData ?? []) as any[]).filter((f) => !isOwnCase(f, own, FLAG_PEOPLE));
  const openFlags = flags.filter((f) => f.status === "open").length;
  const criticalFlags = flags.filter((f) => f.severity === "critical").length;

  res.json({
    period: { since, until: new Date(nowMs).toISOString() },
    bookings: {
      total: bookings.length,
      byStatus: statusCounts,
      byCity: cityStats,
      byCategory: catStats,
    },
    // `revenue` here is BOOKED VALUE, never money received, and that is now
    // said rather than implied. `admin/marketplace.tsx` rendered `deposit`
    // under the label "Deposit collected", so this block was the fourth surface
    // claiming a collection; `depositCollected` is published explicitly at 0 so
    // that a consumer asking the collected question gets the honest answer
    // instead of reading it off `deposit`.
    revenue: {
      total: bookings.reduce((s, b) => s + Number(b.total_usd ?? 0), 0),
      deposit: depositBooked,
      depositCollected: collectedInAppUsd(depositBooked),
      cashBalance: bookings.reduce((s, b) => s + Number(b.cash_balance_usd ?? 0), 0),
    },
    isEstimated: true,
    warning: NOTHING_COLLECTED_WARNING +
      " Every figure here is booked value over the period, not money received.",
    conversion: { searches, completedBookings: completedCount, conversionRate },
    supply,
    waitlistDemand,
    policyFlags: { total: flags.length, open: openFlags, critical: criticalFlags },
    feeRules: feeRulesRes.data ?? [],
  });
});

router.get("/rent-a-buddy/admin/marketplace/cities", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: svc } = admin;

  const { data } = await svc
    .from("rent_buddy_profiles")
    .select("city, status, available_now, available_now_until, buddy_level")
    .eq("status", "active");

  const cityMap: Record<string, { total: number; available: number; byLevel: Record<string, number> }> = {};
  for (const b of (data ?? []) as any[]) {
    if (!cityMap[b.city]) cityMap[b.city] = { total: 0, available: 0, byLevel: {} };
    cityMap[b.city].total++;
    if (isAvailableNow(b)) cityMap[b.city].available++;
    cityMap[b.city].byLevel[b.buddy_level] = (cityMap[b.city].byLevel[b.buddy_level] ?? 0) + 1;
  }

  res.json({ cities: cityMap });
});

router.post("/rent-a-buddy/admin/profiles/:id/feature", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: svc } = admin; if (await refusedOwnBuddy(req, res, svc, admin.userId, "rent_buddy_profiles", req.params.id)) return;

  const { error } = await svc
    .from("rent_buddy_profiles")
    .update({ featured: true, featured_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", req.params.id);

  if (error) return sendError(res, 'db_error', error.message);

  const { error: auditErr } = await svc.from("rent_buddy_admin_actions").insert({
    admin_id: admin.userId,
    target_type: "profile",
    target_id: req.params.id,
    action: "feature",
    notes: req.body?.reason ?? null,
  });
  if (auditErr) logger.error({ err: auditErr }, "admin action audit insert failed (best-effort)");

  res.json({ ok: true });
});

router.delete("/rent-a-buddy/admin/profiles/:id/feature", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: svc } = admin; if (await refusedOwnBuddy(req, res, svc, admin.userId, "rent_buddy_profiles", req.params.id)) return;

  const { error: unfeatureErr } = await svc.from("rent_buddy_profiles")
    .update({ featured: false, featured_at: null, updated_at: new Date().toISOString() })
    .eq("id", req.params.id);
  if (unfeatureErr) return sendError(res, 'db_error', unfeatureErr.message);

  const { error: auditErr } = await svc.from("rent_buddy_admin_actions").insert({
    admin_id: admin.userId, target_type: "profile", target_id: req.params.id, action: "unfeature", notes: null,
  });
  if (auditErr) logger.error({ err: auditErr }, "admin action audit insert failed (best-effort)");

  res.json({ ok: true });
});

router.post("/rent-a-buddy/admin/profiles/:id/city-ambassador", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: svc } = admin; if (await refusedOwnBuddy(req, res, svc, admin.userId, "rent_buddy_profiles", req.params.id)) return;

  const enable = req.body?.enable !== false;
  const { error: ambassadorErr } = await svc.from("rent_buddy_profiles")
    .update({
      city_ambassador: enable,
      city_ambassador_at: enable ? new Date().toISOString() : null,
      buddy_level: enable ? "city_ambassador" : "elite",
      updated_at: new Date().toISOString(),
    })
    .eq("id", req.params.id);
  if (ambassadorErr) return sendError(res, 'db_error', ambassadorErr.message);

  const { error: auditErr } = await svc.from("rent_buddy_admin_actions").insert({
    admin_id: admin.userId, target_type: "profile", target_id: req.params.id,
    action: enable ? "city_ambassador_grant" : "city_ambassador_revoke", notes: req.body?.reason ?? null,
  });
  if (auditErr) logger.error({ err: auditErr }, "admin action audit insert failed (best-effort)");

  res.json({ ok: true });
});

router.post("/rent-a-buddy/admin/packages/:id/approve", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: svc } = admin; if (await refusedOwnBuddy(req, res, svc, admin.userId, "rent_buddy_packages", req.params.id)) return;

  const at = new Date().toISOString(), { data: approvedRows, error: approveErr } = await svc.from("rent_buddy_packages")
    .update({
      admin_review_status: "approved",
      admin_reviewed_by: admin.userId,
      admin_reviewed_at: at,
      updated_at: new Date().toISOString(),
    })
    .eq("id", req.params.id).eq("admin_review_status", "pending").select("id"); // a decision that somebody made before stands
  if (approveErr) return sendError(res, 'db_error', approveErr.message); if (affectedRows(approvedRows) === 0) return answerPackageDecided(res, svc, req.params.id, "approved", admin.userId);

  const { error: auditErr } = await recordDecision(svc, {
    admin_id: admin.userId, target_type: "package", target_id: req.params.id, action: "package_approve", notes: req.body?.reason ?? null,
  }, at);
  if (auditErr) logger.error({ err: auditErr }, "admin action audit insert failed (best-effort)");

  // Compass: buddy's approved package changes their feed ranking — invalidate their cache
  const { data: pkg } = await svc
    .from("rent_buddy_packages")
    .select("buddy_id")
    .eq("id", req.params.id)
    .maybeSingle();
  if (pkg?.buddy_id) {
    await invalidateCompassCache(svc, pkg.buddy_id as string, "package_approved");
  }

  res.json({ ok: true });
});

router.post("/rent-a-buddy/admin/packages/:id/disable", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: svc } = admin; if (await refusedOwnBuddy(req, res, svc, admin.userId, "rent_buddy_packages", req.params.id)) return;

  const at = new Date().toISOString(), { data: disabledRows, error: disableErr } = await svc.from("rent_buddy_packages")
    .update({
      admin_review_status: "disabled",
      is_active: false,
      admin_reviewed_by: admin.userId,
      admin_reviewed_at: at,
      updated_at: new Date().toISOString(),
    })
    .eq("id", req.params.id).neq("admin_review_status", "disabled").select("id"); // from whatever it is: the stricter decision holds
  if (disableErr) return sendError(res, 'db_error', disableErr.message); if (affectedRows(disabledRows) === 0) return answerPackageDecided(res, svc, req.params.id, "disabled", admin.userId);

  const { error: auditErr } = await recordDecision(svc, {
    admin_id: admin.userId, target_type: "package", target_id: req.params.id, action: "package_disable", notes: req.body?.reason ?? null,
  }, at);
  if (auditErr) logger.error({ err: auditErr }, "admin action audit insert failed (best-effort)");

  // Compass: buddy's package was revoked — their ranking/availability changes
  const { data: disabledPkg } = await svc
    .from("rent_buddy_packages")
    .select("buddy_id")
    .eq("id", req.params.id)
    .maybeSingle();
  if (disabledPkg?.buddy_id) {
    await invalidateCompassCache(svc, disabledPkg.buddy_id as string, "package_disabled");
  }

  res.json({ ok: true });
});

router.get("/rent-a-buddy/admin/pricing/outliers", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: svc } = admin;

  // Buddies with rates more than 3x the city/category average
  const { data } = await svc
    .from("rent_buddy_profiles")
    .select("id, display_name, city, categories, hourly_rate_usd, buddy_level, verified")
    .eq("status", "active")
    .not("hourly_rate_usd", "is", null)
    .order("hourly_rate_usd", { ascending: false })
    .limit(50);

  res.json({ outliers: data ?? [] });
});

/**
 * Whether one entry of the admin fee-rules payload may be written, and at what
 * rate. Exported and pure so the rule is TESTABLE rather than only reachable
 * through an authenticated HTTP round trip — a guard that is asserted by
 * reading the handler's source survives being short-circuited, which is exactly
 * what a mutation test found.
 *
 * The three refusals, in order:
 *   1. no `platformFeeBasisPoints` — the percent field is NOT accepted, because
 *      silently converting a percent would keep the rate editable through the
 *      lossy integer unit that migration 3601 removed.
 *   2. not a whole number of basis points in 0–10000.
 *   3. not the flat rate. A level row carries no approval (lead ruling P-6,
 *      2026-10-08): a market override, when separately approved, is set by
 *      product and market in the charge's commission policy, and the fee
 *      resolver refuses any level row whose rate the charge does not take, so
 *      writing one here would only break every estimate for that level.
 */
export type FeeRuleUpdateVerdict =
  | { ok: true; basisPoints: number }
  | { ok: false; code: "invalid_payload" | "conflict"; message: string };

export function judgeFeeRuleUpdate(upd: any): FeeRuleUpdateVerdict {
  const level = String(upd?.buddyLevel ?? "");

  if (upd?.platformFeeBasisPoints === undefined || upd?.platformFeeBasisPoints === null) {
    return {
      ok: false, code: "invalid_payload",
      message:
        `platformFeeBasisPoints is required for '${level}' (10% = 1000). ` +
        "The percent field is no longer accepted: an integer percent cannot " +
        "express a fractional rate, which is why the schedule stores basis points.",
    };
  }

  const basisPoints = Number(upd.platformFeeBasisPoints);
  if (!Number.isInteger(basisPoints) || basisPoints < 0 || basisPoints > BASIS_POINTS_PER_UNIT) {
    return {
      ok: false, code: "invalid_payload",
      message:
        `platformFeeBasisPoints for '${level}' must be a whole number ` +
        `of basis points between 0 and ${BASIS_POINTS_PER_UNIT} (10% = 1000).`,
    };
  }

  if (basisPoints !== FLAT_COMMISSION_BASIS_POINTS) {
    return {
      ok: false, code: "conflict",
      message:
        `The platform commission is a flat ${FLAT_COMMISSION_BASIS_POINTS} basis ` +
        `points (${basisPointsToPercent(FLAT_COMMISSION_BASIS_POINTS)}%) across all ` +
        "Buddy levels. A market override requires separate approval and is " +
        "set by product and market in the commission policy, not by this screen.",
    };
  }

  return { ok: true, basisPoints };
}

/**
 * The operator's editor for the schedule of record.
 *
 * ── IT TAKES BASIS POINTS, AND IT REFUSES AN UNAPPROVED OVERRIDE ────────────
 * The commission is a flat 10 % — 1000 basis points — across every buddy level
 * (owner decision 2026-10-04), and a departure from it is permitted only when
 * SEPARATELY APPROVED — by product and market, in the checkout's commission
 * policy (services/payments/bookingPayments/commissionPolicy.ts), a reviewed
 * code change. The per-level row is a mirror of that policy and has no approval
 * of its own (lead ruling P-6 removed 3601's inert approval column and CHECK),
 * so this editor refuses any rate but the flat one with a stated reason, and
 * the resolver refuses any row the charge does not share.
 *
 * The explicit refusal below exists so the rule is legible at the surface an
 * operator actually touches, rather than surfacing later as every estimate for
 * the level failing.
 *
 * `platformFeePercent` is deliberately NOT accepted. Silently converting a
 * percent to basis points would mean a client that still speaks the old field
 * keeps editing the rate through a lossy integer, which is the expressibility
 * defect 3601 removed. An ambiguous payload is rejected rather than guessed.
 */
router.patch("/rent-a-buddy/admin/fee-rules", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: svc } = admin;

  const { updates } = req.body ?? {};
  if (!Array.isArray(updates)) return sendError(res, 'invalid_payload', "updates array required.");

  for (const upd of updates) {
    if (!upd.buddyLevel) continue;

    const verdict = judgeFeeRuleUpdate(upd);
    if (!verdict.ok) return sendError(res, verdict.code, verdict.message);

    const { error: feeErr } = await svc.from("rent_buddy_fee_rules")
      .upsert({
        buddy_level: upd.buddyLevel,
        platform_fee_basis_points: verdict.basisPoints,
        // The legacy mirror, rounded here rather than by the integer column it
        // lands in. Nothing prices from it (3601).
        platform_fee_percent: Math.round(basisPointsToPercent(verdict.basisPoints)),
        traveler_service_fee_usd: upd.travelerServiceFeeUsd ?? 0,
        traveler_service_fee_pct: upd.travelerServiceFeePct ?? 0,
        updated_at: new Date().toISOString(),
      }, { onConflict: "buddy_level" });
    if (feeErr) return isFeeScheduleSchemaAbsent(feeErr) ? sendError(res, 'degraded_unavailable', FEE_SCHEDULE_NOT_DEPLOYED_ADMIN) : sendError(res, 'db_error', feeErr.message); // 3601 absent: nothing was written (the first row already fails)
  }

  const { error: auditErr } = await svc.from("rent_buddy_admin_actions").insert({
    admin_id: admin.userId, target_type: "fee_rules", target_id: admin.userId, action: "fee_rules_update", notes: null,
  });
  if (auditErr) logger.error({ err: auditErr }, "admin action audit insert failed (best-effort)");

  res.json({ ok: true });
});

router.post("/rent-a-buddy/admin/users/:userId/force-public-meetup", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: svc } = admin; if (refusedOwnAccount(res, admin.userId, req.params.userId)) return;

  const { error: limitErr } = await saveUserLimits(svc, req.params.userId, {
    public_meetup_required: true,
  }, {
    reason: req.body?.reason ?? "Admin restriction",
    adminId: admin.userId,

  });
  if (limitErr) return sendError(res, 'db_error', limitErr.message);

  const { error: auditErr } = await svc.from("rent_buddy_admin_actions").insert({
    admin_id: admin.userId, target_type: "user", target_id: req.params.userId, action: "force_public_meetup", notes: req.body?.reason ?? null,
  });
  if (auditErr) logger.error({ err: auditErr }, "admin action audit insert failed (best-effort)");

  res.json({ ok: true });
});

router.post("/rent-a-buddy/admin/users/:userId/force-full-in-app", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: svc } = admin; if (refusedOwnAccount(res, admin.userId, req.params.userId)) return;

  const { error: limitErr } = await saveUserLimits(svc, req.params.userId, {
    full_in_app_payment_required: true,
    cash_balance_disabled: true,
  }, {
    reason: req.body?.reason ?? "Admin restriction",
    adminId: admin.userId,

  });
  if (limitErr) return sendError(res, 'db_error', limitErr.message);

  const { error: auditErr } = await svc.from("rent_buddy_admin_actions").insert({
    admin_id: admin.userId, target_type: "user", target_id: req.params.userId, action: "force_full_in_app", notes: req.body?.reason ?? null,
  });
  if (auditErr) logger.error({ err: auditErr }, "admin action audit insert failed (best-effort)");

  res.json({ ok: true });
});

router.post("/rent-a-buddy/admin/restrictions/city-category", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: svc } = admin;

  const { city, category, disableDepositCash, requirePublicMeetup, requireFullInApp, reason } = req.body ?? {};
  if (!city) return sendError(res, 'invalid_payload', "city is required.");

  const { error: restrictionErr } = await saveCityRestriction(svc, {
    city,
    category: category || null,
    disable_deposit_cash: disableDepositCash ?? false,
    require_public_meetup: requirePublicMeetup ?? false,
    require_full_in_app: requireFullInApp ?? false,
    reason: reason ?? null,
    created_by: admin.userId,
  });
  if (restrictionErr) return sendError(res, 'db_error', restrictionErr.message);

  // Compass: city/category restriction immediately invalidates all affected buddy caches.
  // Enumerate buddies in the city (and optionally in the given category) and fan out
  // synchronously. Capped at 200 users to keep the request latency bounded.
  {
    let q = svc
      .from("rent_buddy_profiles")
      .select("user_id")
      .eq("city", city)
      .eq("status", "active")
      .limit(200);
    if (category) q = (q as any).contains("categories", [category]);
    const { data: affectedBuddies } = await q;
    if (affectedBuddies?.length) {
      await Promise.allSettled(
        (affectedBuddies as Array<{ user_id: string }>).map(b =>
          invalidateCompassCache(svc, b.user_id, "city_category_restriction"),
        ),
      );
    }
  }

  res.json({ ok: true });
});

export default router;

// OD-PAY-10 (second half): a buddy publishes an offer, a package or "available
// now" only while their payment-provider verification holds. Imported at the
// foot so every cited line above keeps its number.
import { requireBuddyPaymentReadyToPublish } from "../services/payments/bookingPayments/recipientReadiness.js"; import { stopPaymentsOf } from "../services/payments/bookingPayments/cancelledBookingPayment.js";

const rescueRouteSeconds = z.number().int().min(0).max(86400);
const rescueRoute = z.object({
  receipt:z.string().trim().min(1).max(240), generation:z.number().int().positive(), quote:z.number().int().positive(),
  digest:z.string().regex(/^[a-f0-9]{64}$/), party:z.number().int().positive(),
  origin:z.string().trim().min(1).max(200), meeting:z.string().trim().min(1).max(200), returnPlace:z.string().trim().min(1).max(200),
  adultParty:z.literal(true), walkingOnly:z.literal(true), accessibilityVerified:z.literal(true),
  outboundSeconds:rescueRouteSeconds, meetupSeconds:rescueRouteSeconds, returnSeconds:rescueRouteSeconds, bufferSeconds:rescueRouteSeconds,
  observedAt:z.string().datetime({offset:true}), validUntil:z.string().datetime({offset:true}), returnBy:z.string().datetime({offset:true}),
}).strict();
router.post("/rent-a-buddy/sources/bookings/:id/:event",async(req,res)=>{
  const auth=await requireUser(req,res);
  if(!auth)return;
  const booking=z.string().uuid().safeParse(req.params.id);
  if(!booking.success)return res.status(400).json({error:"invalid_booking"});
  const db=sc()??auth.client;
  let result;
  if(req.params.event==="reviewed-rescue-route"){
    const plan=rescueRoute.safeParse(req.body);
    if(!plan.success)return res.status(400).json({error:"invalid_rescue_route"}); if(!await requireRentBuddyEnabled(db,res))return;
    result=await db.rpc("rab_publish_rescue_route",{actor:auth.user.id,booking:booking.data,plan:plan.data});
  }else if(req.params.event==="assignment-unavailable"){
    const loss=z.object({generation:z.number().int().positive()}).strict().safeParse(req.body);
    if(!loss.success)return res.status(400).json({error:"invalid_publication"});
    result=await db.rpc("rab_assignment_unavailable",{actor:auth.user.id,booking:booking.data,generation:loss.data.generation}); if(!result.error) void stopPaymentsOf(db,[booking.data]); // it cancels the booking
  }else return res.status(404).json({error:"not_found"});
  if(result.error?.message==="source_not_authorized")return res.status(403).json({error:"source_not_authorized"});
  if(result.error?.message==="rescue_changed")return res.status(409).json({error:"rescue_changed"});
  if(result.error)return res.status(503).json({error:"rescue_unavailable"});
  return res.json({ok:true});
});

// ── Offers open on more than one device ───────────────────────────────────────
// At the foot of the file so the cited lines above keep their numbers.

/**
 * The status an offer has NOW. The sweeper writes `expired` on its own schedule
 * (and only while the master flag is on), so a row can still say `pending` after
 * its deadline. Checkout already refuses it there (rab_market_offer_terms:
 * `expires_at > now`); the two lists use the same boundary and never write.
 */
function offerStatus(row: any): string {
  return row.status === "pending" && row.expires_at && Date.parse(row.expires_at) <= Date.now() ? "expired" : row.status;
}

/**
 * A decline or withdraw found the offer no longer pending. Re-read it: the row
 * loaded before the write may be the state that just lost. When the answer asked
 * for is already recorded this is a retry whose first reply was lost, so confirm
 * it; otherwise refuse with the state that won.
 */
async function sendOfferSettled(svc: any, res: any, offerId: string, wanted: "declined" | "withdrawn") {
  const { data, error } = await svc.from("rent_buddy_offers").select("status").eq("id", offerId).maybeSingle();
  if (error) return sendError(res, "degraded_unavailable", "The offer could not be read.");
  if (!data) return sendError(res, "not_found", "Offer not found.");
  if (data.status === wanted) return res.json({ ok: true });
  return res.status(409).json({ error: "invalid_transition", message: "Only a pending offer can be answered or withdrawn.", currentStatus: data.status });
}

/**
 * The traveller's own newest requests, whatever became of them. The app asks this when the reply to POST /requests was lost,
 * before it lets the person send one again. One that was matched or has expired meanwhile did arrive, so it is listed too.
 */
router.get("/rent-a-buddy/me/sent-requests", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const svc = sc() ?? auth.client;
  const { data, error } = await svc.from("rent_buddy_requests").select("*")
    .eq("traveler_id", auth.user.id)
    .order("created_at", { ascending: false }).limit(50);
  if (error) return sendError(res, "db_error", error.message);
  res.set("Cache-Control", "private, no-store").json({ requests: (data ?? []).map(mapRequest) });
});

/** So many times as many rows are read as a shelf shows: who is left out must not leave a hole. */
const SHELF_READS = 5;

/** A shelf that recommends: nobody across a block, nobody who does not want to be recommended, and then the first `limit`. With `choices` also
 * nobody whom the viewer left out; "available now" goes without, so that it shows as many as are announced. */
async function shelf(svc: Parameters<typeof onlySuggestable>[0], viewerId: string, rows: unknown, blocked: Set<string>, limit: number, choices?: CompassChoices): Promise<any[]> {
  const all = withoutBlocked((rows as any[] | null) ?? [], blocked, (r) => r.user_id);
  const open = choices ? await keepRecommendations(svc, viewerId, all, recommendedBuddy, { choices }) : all;
  return (await onlySuggestable(svc, viewerId, open, (r) => ({ type: "buddy", personId: r.user_id }))).slice(0, limit);
}

import { isLiveOffer, ofOpenAccounts, offerAudience } from "../lib/buddyOfferAudience.js"; import { bookingCouldFollow, recordDecision, saveCityRestriction, saveUserLimits, storedHours } from "./rentABuddy.js"; import { affectedRows } from "../lib/affectedRows.js";
/** One package by its id: while the offer is open to the reader and staff approved the package; the Buddy, administrators and whoever booked it always. */
async function packageOpenTo(svc: any, pkg: any, viewerId: string): Promise<boolean> {
  const audience = await offerAudience(svc, pkg.buddy_id, viewerId);
  if (audience === "buddy" || audience === "admin") return true;
  if (audience === "anybody" && pkg.is_active === true && pkg.admin_review_status === "approved") return true;
  if (audience !== "anybody" && audience !== "guest") return false;
  const { data: booked, error } = await svc.from("rent_buddy_bookings").select("id").eq("package_id", pkg.id).eq("traveler_id", viewerId).limit(1);
  return !error && !!booked?.length;
}

/** "Show my Buddy profile more often" off: ranked as if not featured and no ambassador (whose level below that is elite). */
function withoutBuddyLift(row: any) {
  return { ...row, featured: false, city_ambassador: false, buddy_level: row.buddy_level === "city_ambassador" ? "elite" : row.buddy_level };
}

/** Nothing was stored about this package: it is decided already. The same decision is an answer. */
async function answerPackageDecided(res: any, svc: any, id: string, wanted: "approved" | "disabled", adminId: string) {
  const { data, error } = await svc.from("rent_buddy_packages").select("admin_review_status, admin_reviewed_by, admin_reviewed_at").eq("id", id).maybeSingle();
  if (error) return sendError(res, "db_error", error.message);
  if (!data) return sendError(res, "not_found", "There is no such package.");
  if (data.admin_review_status === wanted) {
    await recordDecision(svc, { admin_id: data.admin_reviewed_by ?? adminId, target_type: "package", target_id: id, action: wanted === "approved" ? "package_approve" : "package_disable", notes: null }, data.admin_reviewed_at, ["package_approve", "package_disable"]);
    return res.json({ ok: true });
  }
  return sendError(res, "conflict", `This package is ${data.admin_review_status === "pending" ? "waiting for a decision" : data.admin_review_status} by now, so nothing was changed. Look at it again before you decide.`);
}

import { isAvailableNow, whereAvailableNow } from "../lib/buddyAvailableNow.js"; import { changePackage, isGroupSize, NO_GROUP_SIZE, NO_PARTY_SIZE } from "../lib/buddyPackageEdit.js"; import { packageBookingForTraveler, packageRequestState, type PackageRequestState } from "../services/rentBuddy/PackageBookingRepeats.js";

/** A package that was asked for before: the booking as it is now, with the answer of the first time. */
function answerPackageRequest(res: any, state: Exclude<PackageRequestState, { kind: "new" }>) {
  if (state.kind === "booked") return res.status(201).json({ booking: packageBookingForTraveler(state.booking) });
  if (state.kind === "other_terms") return res.status(409).json({ error: "action_key_conflict", message: "This request was already used for another booking." });
  if (state.kind === "invalid") return sendError(res, "invalid_payload", "operationId must be 8 to 100 letters, digits, dots, colons or dashes.");
  logger.error({ err: state.error }, "package booking: an earlier request could not be looked up");
  return sendError(res, "degraded_unavailable", "The booking could not be made. Please try again.");
}

/** The first release takes no deposit (owner decision 2026-10-04): an offer is paid in the app or in cash, always the whole price. */
const NO_DEPOSIT = "Offers and packages can't ask for a deposit. Take the whole price in the app, or all of it in cash.";
const asksForDeposit = (sent: unknown): boolean => sent !== undefined && sent !== null && Number(sent) !== 0;

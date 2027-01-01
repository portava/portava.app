import { bookingChangeRefusal } from "../lib/bookingChangeRefusal.js";
import { z } from "zod";
import {readMarketOffer} from "../services/rentBuddy/MarketOffer.js";
import { createHash } from "node:crypto";
/**
 * Rent a Buddy — full implementation
 *
 * All non-admin routes are gated by requireRentBuddyEnabled (feature flag).
 * Admin routes intentionally bypass the flag so admins can manage the feature
 * even while it is disabled (e.g. review applications, handle flags).
 *
 * IDENTITY CONTRACT
 * ─────────────────
 * rent_buddy_profiles.id       → "buddyProfileId"  (used as buddy_id in bookings)
 * rent_buddy_profiles.user_id  → "buddyUserId"     (= profiles.id, used in FKs to profiles)
 * rent_buddy_bookings.traveler_id                  (= profiles.id, user ID)
 *
 * When writing to tables with FK → profiles(id), always use the *user_id*, never
 * the buddy profile id.
 */

import { Router, type Request, type Response } from "express";
import { civilAppointment } from "../services/rentBuddy/AppointmentClock.js";
import { deliverAppointmentNotices } from "../services/rentBuddy/AppointmentNotices.js";
import { appointmentProof, checkoutIntent, checkoutOptions, recoveryOffers, lateRescueView, refreshPrestartSignals } from "../services/rentBuddy/AppointmentInventory.js";
import { tellDecision, tellReopened } from "../services/notifications/buddyDecisionNotice.js";
import { requireUser, optionalUser, sendError, safeSecretEquals } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isFlagEnabled, isKillSwitchEngaged, engagedRabBookingKillSwitch } from "../lib/featureFlags.js";
import { recordTrustEvent } from "../services/trust/TrustEventService.js";
import { computeTrustScore } from "../lib/trustScore.js";
// §21/§33: the buddy card requests its Passport consumer projection (identity,
// verification, reputation summary, availability, §24 block/unavailable
// propagation) from the ONE assembler instead of re-deriving privacy locally.
import { buildConsumerProjection } from "../services/passport/PassportConsumerProjections.js";
import {
  adjustBuddyCounter,
  syncFavoritesCount,
  recordBuddyResponseTime,
  hoursSince,
} from "../services/rentBuddy/ReliabilityCounters.js";
import { recordActivityEvent } from "../compass/CompassActiveUserRewardEngine.js";
import { endFairExposure } from "../compass/CompassFairExposureEngine.js";
import { invalidate as invalidateCompassCache } from "../compass/CompassCacheEngine.js";
import { checkRentBuddyAccess, invalidateSuggestedCityCache } from "./rentABuddyRollout.js";
import { requireBookingKyc, MARKET_DECIDED_LATER } from "../lib/rentBuddyKycGate.js";
import { notifyBookingParty } from "../lib/bookingNotify.js";
import { loadTravelerIdentity } from "../lib/travelerVerification.js";
import {
  AWAITING_BUDDY_STATUSES, ACCEPTED_STATUSES,
  CANCELLABLE_STATUSES, CHANGE_ALLOWED_STATUSES, THREAD_ALLOWED_STATUSES,
  isOneOf, BOOKING_STATUSES, PAYMENT_MODES, CANCELLATION_TERMS,
} from "../lib/rentBuddyBookingStatus.js"; import { keptOutByABlock, openBookingChat } from "../lib/rentBuddyBookingChat.js"; import { answerWindowClosesAt, answerWindowOpen, awaitingBuddyAnswer } from "../lib/rentBuddyAnswerWindow.js";
import { runBuddyRequestSweep } from "../lib/rentBuddyRequestSweeper.js";
import { createEarningsLedgerEntry } from "../lib/rentBuddyEarningsLedger.js";
import { readSlotFit, type SlotFit } from "../domain/trips/services/TripFreedomConsumers.js";
// The ONE reader of rent_buddy_fee_rules. The earnings-summary route used to
// carry its own level-blind 0.15; see lib/rentBuddyFeeSchedule.ts for why a
// numeric fallback was the defect rather than the safety net (M1 / M10).
import {
  applyBasisPoints,
  basisPointsAsRateFraction,
  basisPointsToPercent,
  describeFeeScheduleFailure,
  FEE_SCHEDULE_NOT_DEPLOYED,
  resolveFeeSchedule,
} from "../lib/rentBuddyFeeSchedule.js";
// The ONE place a booking's in-app / cash split is decided. The deposit rate is
// zero (owner decision 2026-10-04) and that module's header says what was
// deleted to make it so.
import { splitBookingPayment } from "../services/rentBuddy/PricingService.js"; import { cancelledBookingMoneyBack, cancelledBookingPayment, stopPaymentsOf } from "../services/payments/bookingPayments/cancelledBookingPayment.js";
import {
  NOTHING_COLLECTED_WARNING,
  readCreditedBookings,
  SOME_COLLECTED_WARNING,
  withNothingCollected,
  type EarningsMonthAgg,
} from "../lib/rentBuddyCollectedMoney.js";
import {
  findLaunchControlRow,
  normalizeLaunchControlKey,
  upsertLaunchControlRow,
} from "../lib/rentBuddyLaunchControls.js";
// The ONE bidirectional, fail-closed block resolver. Marketplace search filters
// against the same set the map layer does.
import { fetchBlockedSet } from "../lib/blocks.js"; import { withoutLift } from "../lib/chosenVisibility.js";
import { affectedRows } from "../lib/affectedRows.js";
import { haversineKm } from "../lib/canonicalLocations.js";
import { isNonNumericCoord } from "../lib/coords.js";
import { SEED_CITIES } from "../lib/popularCities.js";
import {
  POLICY_TEXT,
  CATEGORY_RISK_LEVELS,
  getCategoryRiskLevel,
  type PolicyMatch,
  scanText,
  worstSeverity, consequenceOf,
} from "../lib/rentaBuddyScanner.js";
import { privatePlaceRefusal } from "../lib/rentBuddyPublicPlace.js";
import {
  // The public buddy field-exposure rules live in lib/buddyMapRead.ts so the
  // Map Intelligence Gateway (§19) and this marketplace read through ONE
  // definition. They moved out of this file unchanged; `mapProfile` keeps its
  // local name here so every call site below is byte-identical to before.
  BUDDY_PUBLIC_COLUMNS,
  hasMeetupBase,
  mapBuddyPublicProfile as mapProfile,
  stripBuddyPrivateFields,
} from "../lib/buddyMapRead.js"; import { meetupArea, roundMeetupCoord } from "../lib/buddyMeetupArea.js"; import { buddyEarningsEstimates } from "../lib/rentBuddyEarningsEstimate.js";

import { flagsForAdministrators } from "../lib/rentBuddyOffAppCases.js";
import { refuseOthersBuddyMedia } from "../lib/buddyProfileMedia.js"; import { isAdmin, requireAdmin } from "../lib/requireAdmin.js"; import { randomUUID } from "node:crypto"; import { SAFETY_ALERT_STATUSES, listSafetyAlerts, logSafetyAlertAccess, parseAlertCursor, type SafetyAlertStatus } from "../lib/rentBuddySafetyAlerts.js"; import { exitAlertId, storeSafetyAlert, tellAdministratorsLater } from "../services/notifications/buddySafetyAlertNotifier.js"; import { alertOnDistress, storable } from "../lib/rentBuddyDistress.js"; import { FLAG_PEOPLE, SUPPORT_PEOPLE, isOwnCase, leaveOutOwnCases, logOwnCasesNobodyReads, logIfOnlyAdministrator, anotherAdministrator, ownBookingIds, ownBookingsOr500, ownCasesOr500, refusedAsOwnBooking, refusedOwnRow, refusedOwnAccount, refusedOwnBuddy } from "../lib/adminOwnCases.js"; import { readReviewNotes } from "../lib/rentBuddyReviewNotes.js"; import { answerAbout, buddySafetyBookings, placeAlert, saidBy, unreadOf, wasGuessed, type AlertPlace } from "../lib/rentBuddySessionNow.js";
import { isBlockedBetween } from "../lib/blockGuard.js"; import { SETTINGS_DATE } from "../lib/buddyAvailabilitySettings.js";
// The module logger, for the two Telegraph emitters below. They are called
// without a `req.log` (see RouteLog) and their failures must still be visible;
// lib/telegraphEvents.ts reaches for the same one for the same reason.
import { logger } from "../lib/logger.js";

export { POLICY_TEXT, CATEGORY_RISK_LEVELS, getCategoryRiskLevel };

/** The booking columns the window reads. Select these wherever it is applied. */
const ANSWER_WINDOW_COLUMNS =
  "status, expires_at, rab_starts_at, booking_date, rab_quote_version, rab_accepted_version, rab_quote_retired";

const router = Router();

/** The subset of `req.log` this file uses. Optional everywhere — some callers
 *  (and some test shims) do not carry a logger. */
type RouteLog = { error?: (...args: any[]) => void } | undefined;

/**
 * Append a row to `buddy_booking_events` — the booking's evidence log.
 *
 * ── WHY THIS IS A FUNCTION AND NOT `void …insert(…)` ─────────────────────────
 * `PostgrestBuilder` is a THENABLE, not a promise: it builds its headers and
 * calls `_fetch` inside `then()`. So the shape this file used everywhere,
 *
 *     void serviceClient.from("buddy_booking_events").insert({ … });
 *
 * constructed a request object and threw it away — no HTTP call, no row, ever.
 * Not a lost error and not an unawaited race: the write did not happen. Every
 * booking transition in this file (request_created, accepted, declined,
 * started, buddy_marked_complete, dispute_opened, no_show_reported, …) was
 * silently absent from the log that
 *   • GET /rent-a-buddy/bookings/:bookingId/events serves to both parties,
 *   • rentABuddySpec's dispute resolution reads to decide whether to
 *     compensate `completed_count` (it looks for `buddy_marked_complete`), and
 *   • rentBuddyRequestSweeper reads to attribute a no-show dispute's
 *     `raised_by` (it looks for `no_show_reported`).
 *
 * The write stays fire-and-forget — an audit failure must never fail the
 * transition that is already committed — but it is now ISSUED, and a failure is
 * LOGGED rather than swallowed: a booking event that silently does not land is
 * exactly the defect this replaces.
 */
/**
 * The only booking states a no-show can be reported from.
 *
 * A session that never started cannot have a no-show (that is what /cancel is
 * for, and writing one would fabricate an incident), and every later state is
 * terminal or already under adjudication. Exported because
 * rentABuddySpec's POST /bookings/:id/report-no-show is the SAME action reached
 * through the mobile alias, and it carried a hand-written DENYLIST instead —
 * `no_show_pending | disputed | completed | cancelled` — which admitted
 * `requested`, `pending`, `expired`, `declined`, `cancelled_by_traveler`,
 * `cancelled_by_buddy` and `completed_pending_traveler_confirmation`. A
 * denylist that names bare `cancelled` while the cancel route writes
 * `cancelled_by_traveler` is a denylist with a hole in it.
 */
export const NO_SHOW_REPORTABLE_STATUSES = ["confirmed", "scheduled", "in_progress"] as const;

export { recordBookingEvent };

function recordBookingEvent(
  serviceClient: any,
  log: RouteLog,
  row: Record<string, unknown>,
): void {
  void serviceClient
    .from("buddy_booking_events")
    .insert(row)
    .then(
      (res: { error?: unknown } | null | undefined) => {
        if (res?.error) {
          log?.error?.(
            { err: res.error, bookingId: row.booking_id, event: row.event },
            "buddy_booking_events insert failed — booking event unaudited",
          );
        }
      },
      (err: unknown) => {
        log?.error?.(
          { err, bookingId: row.booking_id, event: row.event },
          "buddy_booking_events insert threw — booking event unaudited",
        );
      },
    );
}

export async function scanForPolicyViolations(opts: {
  sc: any;
  text: string;
  sourceType: string;
  sourceId?: string | null;
  bookingId?: string | null;
  flaggedUserId?: string | null;
  reporterUserId?: string | null;
}): Promise<PolicyMatch[]> {
  const { sc, text, sourceType, sourceId, bookingId, flaggedUserId, reporterUserId } = opts;
  const matches = scanText(text);
  if (matches.length === 0) return [];

  const worst = worstSeverity(matches)!;

  { const { error: refused } = await sc.from("rent_buddy_policy_flags").insert({
    booking_id: bookingId ?? null,
    reporter_user_id: reporterUserId ?? null,
    flagged_user_id: flaggedUserId ?? null,
    source_type: sourceType,
    source_id: sourceId ?? null,
    category: worst.category,
    severity: worst.severity,
    matched_text_excerpt: worst.excerpt,
    status: "open",
  }); if (refused) logger.error({ err: refused }, "policy flag could not be saved: staff will not see this text"); }

  return matches;
}

/**
 * Apply policy severity ONLY for automated scanner context (pre-submission
 * gating). Trust Score penalties are applied when admin CONFIRMS a flag,
 * not when the scanner runs.
 */
export async function applyPolicySeverity(opts: {
  sc: any;
  userId: string;
  matches: PolicyMatch[];
}): Promise<void> {
  if (opts.matches.length === 0) return;
  const { sc, userId, matches } = opts;

  const worst = worstSeverity(matches)!, consequence = consequenceOf(matches);

  if (consequence === "disable") {
    // Disable profile immediately for critical — high-risk content
    { const { error: refused } = await sc
      .from("rent_buddy_profiles")
      .update({ admin_status: "disabled", risk_hold: true })
      .eq("user_id", userId); if (refused) logger.error({ err: refused }, "a profile with critical text could not be disabled"); }
  } else if (consequence === "limit") {
    // Apply access limits; Trust Score penalty deferred to admin confirmation
    { const { error: refused } = await saveUserLimits(
        sc,
        userId,
        {
          nightlife_disabled: true,
          public_meetup_required: true,
          full_in_app_payment_required: true,
        },
        {
          reason:
            `Auto-restricted: policy flag (${worst.category})`,
        },
      ); if (refused) logger.error({ err: refused }, "limits after a policy flag could not be saved"); }
  }
  // medium and low: flag created, no immediate action — admin reviews
}

// ── Feature flag guard ─────────────────────────────────────────────────────────

async function checkRentBuddyEnabled(sc: any): Promise<boolean> {
  const { data } = await sc
    .from("feature_flags")
    .select("enabled")
    .eq("flag", "rent_buddy_enabled")
    .maybeSingle();
  return !!data && !!(data as any).enabled;
}

/**
 * THE Rent-a-Buddy master-switch guard. Every non-admin handler that MUTATES
 * Rent-a-Buddy state must clear this before it writes.
 *
 * ── WHY IT IS EXPORTED ──────────────────────────────────────────────────────
 * It used to be module-private, and the file header's claim — "All non-admin
 * routes are gated by requireRentBuddyEnabled" — was true of THIS file and of
 * nothing else. The lane's four routers are:
 *
 *   rentABuddy.ts             70 call sites   (the honest one)
 *   rentABuddyMarketplace.ts   0 call sites
 *   rentABuddySpec.ts          0 call sites
 *   rentABuddyRollout.ts       0 call sites   (admin + checkRentBuddyAccess)
 *
 * so 41 non-admin write handlers in the other three routers wrote
 * rent_buddy_* rows without ever reading `rent_buddy_enabled`. "The master
 * flag is off in production" therefore did NOT mean the lane was inert: a
 * signed-in user could still create requests and offers, publish packages and
 * add-ons, flip `available_now`, tip, save, join the waitlist, submit and
 * resume a buddy profile, and open/close availability — all on a product the
 * flag says does not exist yet.
 *
 * The gate is not new and is not re-implemented per file: this ONE function is
 * imported by the other routers. It is also step 1 of checkRentBuddyAccess
 * (rentABuddyRollout.ts), so a handler that calls checkRentBuddyAccess already
 * satisfies it and does not need both.
 *
 * FAIL-CLOSED: checkRentBuddyEnabled returns `!!data && !!data.enabled`, so a
 * missing flag row, a null client and a failed read all deny.
 *
 * ── ADMIN AND MODERATION ARE DELIBERATELY EXEMPT ────────────────────────────
 * Admin/moderation handlers do NOT take this gate, and that is the rule, not
 * an oversight:
 *
 *   • an admin queue that hides its rows cannot moderate them — applications,
 *     policy flags, disputes, support reports and payouts all outlive a flag
 *     flip and must stay triageable while the lane is dark;
 *   • the flag is administered THROUGH admin endpoints, so gating them on the
 *     switch they exist to operate is a lockout;
 *   • those handlers are not ungoverned — they carry a `profiles.role`
 *     check, and src/test/rentBuddyHandlerGating.test.ts fails if any admin
 *     RAB write handler loses it.
 *
 * The exemption is scoped to ADMIN, never to "an ordinary user acting on their
 * own row".
 */
export async function requireRentBuddyEnabled(sc: any, res: any, unread: "refuses" | "goes on" = "refuses"): Promise<boolean> { // "goes on": only for a call for help
  const enabled = unread === "goes on" ? !await wasReadAsOff(sc, res.req?.log) : await checkRentBuddyEnabled(sc);
  if (!enabled) {
    res.status(403).json({ error: "feature_disabled", gate: "rent_buddy_enabled", message: "Rent a Buddy is not available yet." });
    return false;
  }
  return true;
}

// ── Get service client (with fallback) ────────────────────────────────────────

function sc(fallback?: any) {
  return getServiceClient() ?? fallback;
}

// ── Atomic money primitives (migration 2330) ──────────────────────────────────
//
// The rent-a-buddy money record has three places where a write can be lost or
// inflated under concurrency. Each is repaired by moving the read-decide-write
// sequence into ONE database statement, created by
// src/migrations/2330_rent_buddy_money_atomicity.sql:
//
//   rb_accumulate_booking_tip   M8  — a second tip ADDS instead of replacing
//   rb_confirm_booking_cash     M13 — cash confirmation is one locked write,
//                                     and refuses an inflated amount
//   rb_buddy_earnings_summary   M7  — the earnings total is aggregated DB-side
//                                     so no row cap can truncate it
//
// Every call site keeps a fallback for the case where the function is not
// there: an un-applied migration (12 §5.2 — migrations are applied out of band
// BEFORE the PR that adds one can go green, so this file must be correct on
// both sides of that apply) or a partial test client with no `.rpc`. The
// fallbacks are documented individually; none of them silently reintroduces
// the defect the RPC exists to fix.

/**
 * Call a SQL function, distinguishing "the function answered" from "there is no
 * function here". supabase-js RESOLVES on a rejected query, so a failure is in
 * `res.error` and never thrown — see .agents/memory/api-server-testing.md.
 *
 * Returns `{ ok: false }` when the RPC could not be used at all, so the caller
 * can take its documented fallback instead of reporting a false success.
 */
async function rbRpc(client: any, fn: string, args: Record<string, unknown>): Promise<{ ok: boolean; data?: any }> {
  if (typeof client?.rpc !== "function") return { ok: false };
  try {
    const res: any = await client.rpc(fn, args);
    if (res?.error) return { ok: false };
    return { ok: true, data: res?.data };
  } catch {
    // Partial/fake clients may throw on a method they do not implement.
    return { ok: false };
  }
}

/**
 * M8 — add `amountUsd` to the tip on a booking, atomically.
 *
 * THE DEFECT THIS REPLACES. The tip path in routes/rentABuddyMarketplace.ts
 * (POST /rent-a-buddy/bookings/:bookingId/tip) upserts rent_buddy_tips on
 * conflict target `booking_id` with a bare `amount_usd: amountUsd`. The table
 * carries UNIQUE (booking_id), so the second tip a traveller leaves REPLACES
 * the first rather than adding to it. There is no other copy of the first tip
 * and no reconciliation that could recover it — which is why 12 §4 orders M8
 * ahead of the rest of Stage 1B: "a destroyed money record is not recoverable
 * later." It then issues two more UPDATEs (the ledger's tip_usd and the
 * booking's tip_usd) with no transaction and explicitly best-effort, each
 * carrying the SINGLE amount rather than the running total, so the three copies
 * can and do disagree.
 *
 * This helper is the correct primitive: one RPC, one transaction, GREATEST(0,
 * col + delta) accumulation in rent_buddy_tips, and both denormalised copies
 * written from the accumulated total.
 *
 * Returns the new running total, or null when it could not be applied. A null
 * is a REAL FAILURE the caller must surface — the fallback below is not
 * atomic, and pretending a lost tip succeeded is the defect this repairs.
 *
 * Exported because the only call site today is in rentABuddyMarketplace.ts,
 * which already imports from this module.
 */
export async function accumulateBookingTip(
  client: any,
  bookingId: string,
  travelerId: string,
  amountUsd: number,
  note?: string | null, operationId?: string, // one tip: the same again adds nothing (tipOnce, foot of file)
): Promise<{ totalTipUsd: number; atomic: boolean; repeated?: "same" | "other_amount" } | null> {
  if (!client || !bookingId || !travelerId) return null;
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) return null; const once = operationId ? await tipOnce(client, bookingId, travelerId, amountUsd, note, operationId) : undefined; if (once !== undefined) return once;

  const rpc = await rbRpc(client, "rb_accumulate_booking_tip", {
    p_booking_id: bookingId,
    p_traveler_id: travelerId,
    p_amount_usd: amountUsd,
    p_note: note ?? null,
  });
  if (rpc.ok) {
    // RETURNS TABLE surfaces as an array of one row through PostgREST.
    const row = Array.isArray(rpc.data) ? rpc.data[0] : rpc.data;
    const total = Number(row?.total_tip_usd ?? row?.totalTipUsd ?? NaN);
    if (Number.isFinite(total)) return { totalTipUsd: total, atomic: true };
  }

  // FALLBACK — read-modify-write, used only where the RPC is unavailable.
  // It is NOT atomic and says so in its return value, but it still ACCUMULATES:
  // even here a second tip must never destroy the first. Two concurrent tips on
  // this path can lose one increment; before 2330 a second tip lost the whole
  // first tip on every path, concurrent or not.
  try {
    const readRes: any = await client
      .from("rent_buddy_tips")
      .select("id, amount_usd")
      .eq("booking_id", bookingId)
      .maybeSingle();
    if (readRes?.error) return null; // never write a total derived from a failed read

    const existing = readRes?.data ? Number((readRes.data as any).amount_usd ?? 0) : 0;
    const total = Math.max(0, Math.round(((Number.isFinite(existing) ? existing : 0) + amountUsd) * 100) / 100);

    // buddy_user_id is derived, never taken from the caller: the tips row names
    // who is owed the money.
    const bookingRes: any = await client
      .from("rent_buddy_bookings")
      .select("id, traveler_id, buddy_id")
      .eq("id", bookingId)
      .maybeSingle();
    if (bookingRes?.error || !bookingRes?.data) return null;
    if ((bookingRes.data as any).traveler_id !== travelerId) return null;

    const bpRes: any = await client
      .from("rent_buddy_profiles")
      .select("id, user_id")
      .eq("id", (bookingRes.data as any).buddy_id)
      .maybeSingle();
    if (bpRes?.error || !bpRes?.data) return null;

    const upsertRes: any = await client
      .from("rent_buddy_tips")
      .upsert({
        booking_id: bookingId,
        traveler_id: travelerId,
        buddy_user_id: (bpRes.data as any).user_id,
        amount_usd: total,
        note: note ?? null,
      }, { onConflict: "booking_id" });
    if (upsertRes?.error) return null;

    { const { error: refused } = await client
      .from("rent_buddy_earnings_ledger")
      .update({ tip_usd: total, updated_at: new Date().toISOString() })
      .eq("booking_id", bookingId); if (refused) logger.error({ err: refused }, "tip total not saved in the earnings"); }
    { const { error: refused } = await client
      .from("rent_buddy_bookings")
      .update({ tip_usd: total, updated_at: new Date().toISOString() })
      .eq("id", bookingId); if (refused) logger.error({ err: refused }, "tip total not saved on the booking"); }

    return { totalTipUsd: total, atomic: false };
  } catch {
    return null;
  }
}

/** The verdict rb_confirm_booking_cash returns, plus the post-write state. */
export interface CashConfirmationResult {
  /**
   * 'confirmed'          the write happened
   * 'not_found'          no such booking
   * 'not_party'          caller is neither the traveller nor the buddy
   * 'amount_exceeds_due' a positive confirmation claimed more cash than the
   *                      booking says is owed; NOTHING was written
   * 'unavailable'        the confirmation could not be attempted at all
   */
  outcome: "confirmed" | "not_found" | "not_party" | "amount_exceeds_due" | "unavailable";
  actedAsTraveler: boolean;
  actedAsBuddy: boolean;
  /** Post-write confirmation flags. Null means "not yet answered". */
  travelerConfirmed: boolean | null;
  buddyConfirmed: boolean | null;
  travelerUserId: string | null;
  bookingStatus: string | null;
  cashDueUsd: number | null;
  disputeExpiresAt: string | null;
  /** False when the non-atomic fallback ran (no RPC available). */
  atomic: boolean;
}

function normaliseConfirmRow(row: any): CashConfirmationResult {
  const bool = (v: any): boolean | null => (v === true || v === false ? v : null);
  return {
    outcome: row?.outcome ?? "unavailable",
    actedAsTraveler: row?.acted_as_traveler === true,
    actedAsBuddy: row?.acted_as_buddy === true,
    travelerConfirmed: bool(row?.traveler_confirmed),
    buddyConfirmed: bool(row?.buddy_confirmed),
    travelerUserId: row?.traveler_user_id ?? null,
    bookingStatus: row?.booking_status ?? null,
    cashDueUsd: row?.cash_due_usd === null || row?.cash_due_usd === undefined ? null : Number(row.cash_due_usd),
    disputeExpiresAt: row?.dispute_expires_at ?? null,
    atomic: true,
  };
}

/**
 * M13 — record one party's cash-balance confirmation atomically, refusing an
 * inflated amount.
 *
 * THE DEFECT THIS REPLACES. The confirm-cash route read the booking, decided
 * which column to set, and wrote it in a SEPARATE statement. Two simultaneous
 * confirmations — the traveller's and the buddy's, which is the NORMAL case for
 * a hand-to-hand cash settlement — each read the other's column as it was
 * before the other write, and the later write reinstated the stale value. One
 * party's confirmation silently disappeared, and the pair is the only evidence
 * that the cash changed hands. 09 §9.2 names both halves; the second is
 * docs/rent-buddy-audit.md:397, "A buddy could confirm an inflated cash
 * amount."
 *
 * `amountUsd` is the sum the caller claims changed hands. It is OPTIONAL — the
 * route has never required it and callers that omit it behave exactly as
 * before — but when it IS supplied it is bounded, database-side, by the
 * booking's own `cash_balance_usd`. A claim above what the booking says is owed
 * is refused, not written and not clamped: clamping would record a settlement
 * that neither party agreed to.
 */
export async function confirmBookingCash(
  client: any,
  bookingId: string,
  actorUserId: string,
  confirmed: boolean,
  amountUsd?: number | null,
): Promise<CashConfirmationResult> {
  const unavailable: CashConfirmationResult = {
    outcome: "unavailable",
    actedAsTraveler: false, actedAsBuddy: false,
    travelerConfirmed: null, buddyConfirmed: null, travelerUserId: null,
    bookingStatus: null, cashDueUsd: null, disputeExpiresAt: null, atomic: false,
  };
  if (!client || !bookingId || !actorUserId) return unavailable;

  const rpc = await rbRpc(client, "rb_confirm_booking_cash", {
    p_booking_id: bookingId,
    p_actor_id: actorUserId,
    p_confirmed: confirmed,
    p_amount_usd: amountUsd ?? null,
  });
  if (rpc.ok) {
    const row = Array.isArray(rpc.data) ? rpc.data[0] : rpc.data;
    if (row?.outcome) return normaliseConfirmRow(row);
  }

  // FALLBACK — read-then-write, for a client with no `.rpc` or a database where
  // 2330 is not applied yet. It is NOT race-free and reports `atomic: false`,
  // but it DOES enforce the amount bound, because that half of M13 is a
  // validation rule rather than a concurrency property and must hold on every
  // path.
  try {
    const bookingRes: any = await client
      .from("rent_buddy_bookings")
      .select("*")
      .eq("id", bookingId)
      .maybeSingle();
    if (bookingRes?.error) return unavailable;
    const b: any = bookingRes?.data;
    if (!b) return { ...unavailable, outcome: "not_found" };

    const bpRes: any = await client
      .from("rent_buddy_profiles")
      .select("id, user_id")
      .eq("id", b.buddy_id)
      .maybeSingle();
    if (bpRes?.error) return unavailable;
    const buddyUserId: string | null = bpRes?.data ? (bpRes.data as any).user_id : null;

    const isTraveler = b.traveler_id === actorUserId;
    const isBuddy = !!buddyUserId && buddyUserId === actorUserId;
    if (!isTraveler && !isBuddy) return { ...unavailable, outcome: "not_party" };

    const due = Number(b.cash_balance_usd ?? 0);
    if (confirmed === true && amountUsd !== null && amountUsd !== undefined
        && Number(amountUsd) > (Number.isFinite(due) ? due : 0) + 0.005) {
      return { ...unavailable, outcome: "amount_exceeds_due", actedAsTraveler: isTraveler, actedAsBuddy: isBuddy, cashDueUsd: due };
    }

    const patch: Record<string, any> = { updated_at: new Date().toISOString() };
    if (isTraveler) patch.cash_balance_confirmed_by_traveler = confirmed;
    if (isBuddy) patch.cash_balance_confirmed_by_buddy = confirmed;
    const updRes: any = await client.from("rent_buddy_bookings").update(patch).eq("id", bookingId);
    if (updRes?.error) return unavailable;

    const bool = (v: any): boolean | null => (v === true || v === false ? v : null);
    return {
      outcome: "confirmed",
      actedAsTraveler: isTraveler,
      actedAsBuddy: isBuddy,
      travelerConfirmed: isTraveler ? confirmed : bool(b.cash_balance_confirmed_by_traveler),
      buddyConfirmed: isBuddy ? confirmed : bool(b.cash_balance_confirmed_by_buddy),
      travelerUserId: b.traveler_id ?? null,
      bookingStatus: b.status ?? null,
      cashDueUsd: Number.isFinite(due) ? due : null,
      disputeExpiresAt: b.dispute_window_expires_at ?? null,
      atomic: false,
    };
  } catch {
    return unavailable;
  }
}

// ── User limits helper ─────────────────────────────────────────────────────────

// Exported so every booking-CREATION path applies the same account-level
// restrictions. There are five such paths and only this file's two were gated;
// rentABuddySpec and rentABuddyMarketplace now import this rather than
// re-querying rent_buddy_user_limits ad hoc (or, as before, not at all).
export async function getUserLimits(client: any, userId: string): Promise<any | null> {
  const { data } = await client
    .from("rent_buddy_user_limits")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();
  return data ?? null;
}

// ── Buddy blocked-dates (availability exceptions) helper ─────────────────────
const DAYS_UNREADABLE = "unreadable"; // no value of buddy_exception_type
/**
 * Returns the availability exception (vacation/blocked range) covering
 * `isoDate` for the given buddy profile, or null when the date is free.
 * An exception blocks the date if:
 *   exception_date <= isoDate AND (end_date IS NULL → exception_date == isoDate,
 *   OR end_date >= isoDate).
 * Used by booking creation, reschedule/suggest-changes, and rebook so a
 * booking can never land on a Buddy's blocked dates.
 */
export async function findBlockingAvailabilityException(
  serviceClient: any,
  buddyProfileId: string,
  isoDate: string,
): Promise<{ id: string; exception_type: string } | null> {
  const { data: availExceptions, error } = await serviceClient
    .from("buddy_availability_exceptions")
    .select("id, exception_type, exception_date, end_date")
    .eq("buddy_id", buddyProfileId)
    .lte("exception_date", isoDate)
    .or(`end_date.is.null,end_date.gte.${isoDate}`);
  if (error) return { id: "", exception_type: DAYS_UNREADABLE }; // not known to be free: nobody is booked on it
  return (
    (availExceptions ?? []).find((ex: any) => {
      if (ex.end_date == null) return ex.exception_date === isoDate;
      return ex.end_date >= isoDate;
    }) ?? null
  );
}

/** Standard 409 payload when a date falls inside a buddy's blocked range. */
export function sendBuddyUnavailable(res: any, exceptionType: string | null | undefined): void {
  const isVacation = exceptionType === "vacation"; if (exceptionType === DAYS_UNREADABLE) { sendError(res, "degraded_unavailable", "This Buddy's calendar could not be read. Please try again."); return; }
  res.status(409).json({
    error: "buddy_unavailable",
    message: isVacation
      ? "This Buddy is on vacation and not accepting bookings on that date."
      : "This Buddy is not available on the requested date.",
  });
}

// ── Booking-party auth check ──────────────────────────────────────────────────

/**
 * Returns { isTraveler, isBuddy, buddyUserId } or null if the caller has no
 * relationship to this booking. Sends 403 if not a party.
 */
async function requireBookingParty(
  client: any,
  booking: any,
  callerUserId: string,
  res: any,
): Promise<{ isTraveler: boolean; isBuddy: boolean; buddyUserId: string } | null> {
  const isTraveler = booking.traveler_id === callerUserId;
  const { data: bp, error: unread } = await client
    .from("rent_buddy_profiles")
    .select("id, user_id")
    .eq("id", booking.buddy_id)
    .maybeSingle();
  if (unread) { sendPreconditionUnavailable(res, "We could not read this booking. Please try again shortly."); return null; }
  const buddyUserId: string = bp ? (bp as any).user_id : "";
  const isBuddy = !!bp && buddyUserId === callerUserId;

  if (!isTraveler && !isBuddy) {
    res.status(403).json({ error: "forbidden" });
    return null;
  }
  return { isTraveler, isBuddy, buddyUserId };
}

// ── Row mapper helpers ─────────────────────────────────────────────────────────

function mapBooking(row: any) {
  if (!row) return null;
  return {
    id: row.id,
    buddyId: row.buddy_id,
    travelerId: row.traveler_id,
    ...(row.rab_settlement_terms ? {settlementTerms:row.rab_settlement_terms} : {}),
    ...(row.rab_quote_version != null ? { requestId: row.rab_request_id, quoteExpiresAt:row.expires_at, quoteRetired: row.rab_quote_retired, quoteVersion: row.rab_quote_version, generation: row.rab_generation,
      buddyAccepted: row.rab_accepted_version === row.rab_quote_version,
      timeZone: row.rab_zone, startsAt: row.rab_starts_at, totalMinor: row.reviewed_total_minor } : {}),
    packageId: row.package_id, meetingPlace: placeOf(row),
    experienceReceipt:row.rab_experience_receipt??null, gapReceipt:row.rab_gap_receipt??null,
    tripId: row.trip_id,
    bookingDate: row.booking_date,
    startTime: row.start_time,
    durationH: row.duration_h ? Number(row.duration_h) : 0,
    groupSize: row.group_size,
    city: row.city,
    category: row.category,
    notes: row.notes,
    routePlan: row.route_plan ?? [],
    paymentMode: row.payment_mode,
    totalUsd: Number(row.total_usd ?? 0),
    depositUsd: Number(row.deposit_usd ?? 0),
    cashBalanceUsd: Number(row.cash_balance_usd ?? 0),
    cashBalanceConfirmedByBuddy: row.cash_balance_confirmed_by_buddy,
    cashBalanceConfirmedByTraveler: row.cash_balance_confirmed_by_traveler,
    status: row.status, ...(isOneOf(AWAITING_BUDDY_STATUSES, row.status) ? { answerBy: answerWindowClosesAt(row) } : {}), // when an answer stops being possible (lib/rentBuddyAnswerWindow.ts); a client rechecks a displayed request against it
    // safety_status is for administrators only: mapAdminBooking, at the foot.
    cancelledAt: row.cancelled_at,
    confirmedAt: row.confirmed_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    settlementHold: row.rab_settlement_hold === true,
    telegraphThreadId: row.rab_assignment_ended_at ? null : row.telegraph_thread_id,
    stayConnectedTraveler: !!row.stay_connected_traveler,
    stayConnectedBuddy: !!row.stay_connected_buddy,
    isTest: !!row.is_test_booking,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// `profile` is the applicant's rent_buddy_profiles row (if any). Wizard-collected
// fields (displayName, bio, hourlyRateUsd, availability, zones) are persisted there
// at apply time, so we surface them on the application shape for admin review.
function mapApplication(row: any, profile?: any, age?: GateAge) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    status: row.status,
    city: row.city,
    country: row.country,
    categories: row.categories ?? [], ...(age && { ageOnRecord: ageOnRecord(age) }), // for staff alone, and never the date
    languages: row.languages ?? [],
    motivation: row.motivation,
    displayName: profile?.display_name ?? null,
    bio: profile?.bio ?? null,
    hourlyRateUsd: profile?.hourly_rate_usd != null ? Number(profile.hourly_rate_usd) : null,
    availability: profile?.availability_blocks ?? [],
    zones: profile?.preferred_meetup_zones ?? [],
    idVerificationRef: row.id_verification_ref,
    socialLinks: row.social_links ?? {},
    policyAccepted: row.policy_accepted,
    reviewNotes: row.review_notes,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ── Booking system message helper ─────────────────────────────────────────────
// Fire-and-forget: inserts a system message into the booking's Telegraph thread.
// Called after key booking state transitions. Silent no-op if no thread exists.
//
// FIRE-AND-FORGET IS NOT FIRE-AND-FORGET-ABOUT. Until 2026-09-08 both emitters
// below dropped every failure on the floor: the `rent_buddy_bookings` read did
// not bind `.error`, the `messages` insert did not bind `.error`, and the
// enclosing `catch {}` named nothing. That was MEASURED rather than inferred —
// a harness ran verbatim copies of both bodies against an instrumented client:
//
//   healthy (control)          requests=2   observable outputs=0
//   bookings read → DB error   requests=1   observable outputs=0
//   messages INSERT → DB error requests=2   observable outputs=0
//   client throws              requests=1   observable outputs=0
//
// So the writes ARE issued — this is not the un-awaited-thenable defect; these
// are real async functions and `void f()` runs their bodies. What was missing is
// any way to know a milestone was lost. A booking that silently never gets its
// "Buddy accepted" card leaves the two people looking at a thread that does not
// say what happened, and nothing anywhere records that it should have.
//
// The failure is still non-fatal to the request — that part was right, and a
// system message must not fail a booking transition. It is now LOUD instead of
// silent, which is a different property from being fatal.

// Exported for src/test/rentABuddyMilestoneSignal.test.ts, which drives both
// emitters directly: their ONLY output is a log line, so the test has to hold
// the function, not a route response.
export async function emitBookingMilestone(
  client: any,
  bookingId: string,
  actorId: string,
  subtype: string,
  body: string, id?: string, // a fixed id, so that a delivery that is tried again cannot write it twice (lib/rentBuddyEndingNotices.ts)
): Promise<void> {
  try {
    const { data: bk, error: readErr } = await client
      .from("rent_buddy_bookings")
      .select("telegraph_thread_id")
      .eq("id", bookingId)
      .maybeSingle();
    if (readErr) {
      logger.error(
        { err: readErr, bookingId, subtype },
        "emitBookingMilestone: could not read the booking's thread id — milestone LOST, not skipped",
      );
      return;
    }
    const threadId: string | null = (bk as any)?.telegraph_thread_id ?? null;
    // Genuinely absent: this booking has no thread, so there is nowhere to put
    // the message. Distinct from the read failure above, which is why the two
    // are separated rather than sharing one `if (!threadId)`.
    if (!threadId) return;
    const { error: insertErr } = await client.from("messages").insert({
      ...(id ? { id } : {}), thread_id: threadId,
      sender_id: actorId,
      body,
      msg_type: "system",
      subtype,
    });
    if (insertErr) {
      logger.error(
        { err: insertErr, bookingId, threadId, subtype },
        "emitBookingMilestone: system message INSERT refused — milestone LOST",
      );
    }
  } catch (err) {
    logger.error({ err, bookingId, subtype }, "emitBookingMilestone threw — milestone LOST");
  }
}

// Sends a structured booking card message into the thread.
// Called on acceptance (initial card) and on each major status transition so
// the UI always has a current card. The card body is a JSON string.
export async function emitBookingCard(
  client: any,
  bookingId: string,
  actorId: string,
  newStatus: string, id?: string,
): Promise<void> {
  try {
    const { data: bk, error: readErr } = await client
      .from("rent_buddy_bookings")
      .select("telegraph_thread_id, booking_date, start_time, duration_h, city, category, total_usd")
      .eq("id", bookingId)
      .maybeSingle();
    if (readErr) {
      logger.error(
        { err: readErr, bookingId, newStatus },
        "emitBookingCard: could not read the booking — card LOST, not skipped. The thread keeps showing " +
          "the PREVIOUS status card, which is a wrong statement about the booking rather than an absent one.",
      );
      return;
    }
    const threadId: string | null = (bk as any)?.telegraph_thread_id ?? null;
    if (!threadId) return;
    const cardBody = JSON.stringify({
      booking_id: bookingId,
      status: newStatus,
      booking_date: (bk as any)?.booking_date ?? null,
      start_time: (bk as any)?.start_time ?? null,
      duration_h: (bk as any)?.duration_h ?? null,
      city: (bk as any)?.city ?? null,
      category: (bk as any)?.category ?? null,
      total_usd: (bk as any)?.total_usd ?? null,
      cancellation_policy: CANCELLATION_TERMS,
      safety_reminder: "Always meet in public places. Share your itinerary with someone you trust.",
    });
    const { error: insertErr } = await client.from("messages").insert({
      ...(id ? { id } : {}), thread_id: threadId,
      sender_id: actorId,
      body: cardBody,
      msg_type: "booking_card",
      subtype: `booking_status_${newStatus}`,
    });
    if (insertErr) {
      logger.error(
        { err: insertErr, bookingId, threadId, newStatus },
        "emitBookingCard: booking card INSERT refused — card LOST, thread still shows the previous status",
      );
    }
  } catch (err) {
    logger.error({ err, bookingId, newStatus }, "emitBookingCard threw — card LOST");
  }
}

// ── Booking push notification helper ──────────────────────────────────────────
// Fire-and-forget: sends a push notification to one party of a booking.
// eventType is a free-form string; the NotificationTemplateService renders title/body.
// Silent no-op on any error — never fails the main request.

// notifyBookingParty now lives in lib/bookingNotify.ts so background jobs can
// reuse it without importing from routes/ (which would create an import cycle).

// ── City availability (public, no auth) ──────────────────────────────────────
// GET /api/rent-a-buddy/cities/:city/available
// Returns { available: boolean, code?: string } based on the city rollout table.
// Does NOT require authentication — used by Event Detail to gate the "Find a Buddy" CTA.
router.get("/rent-a-buddy/cities/:city/available", async (req, res) => {
  const serviceClient = sc();
  if (!serviceClient) return res.json({ available: false, code: "service_unavailable" });

  const rentBuddyEnabled = await isFlagEnabled(serviceClient, "rent_buddy_enabled").catch(() => false);
  if (!rentBuddyEnabled) return res.json({ available: false, code: "feature_disabled" });

  const city = req.params.city?.trim();
  if (!city) return res.json({ available: false, code: "invalid_city" });

  const { data: rollout } = await serviceClient
    .from("rent_buddy_city_rollouts")
    .select("status")
    .ilike("city", city)
    .maybeSingle();

  const cityStatus: string = rollout ? (rollout as any).status : "disabled";

  if (cityStatus === "disabled" || cityStatus === "suspended") {
    return res.json({ available: false, code: "city_not_available" });
  }

  return res.json({ available: true, status: cityStatus });
});

// ── Search ────────────────────────────────────────────────────────────────────

// City → coordinates resolver used for proximity ranking / distance labels.
// Buddy profiles carry only a city name (no coordinates), so distance is
// measured from the queried point to the buddy's city centre.
// Seed-city lookup first (no network), then Nominatim with an in-memory cache.
// Failures are cached briefly so a geocoder outage cannot flood it with retries.
const GEOCODE_OK_TTL_MS   = 24 * 60 * 60 * 1000;
const GEOCODE_FAIL_TTL_MS = 10 * 60 * 1000;
const cityCoordsCache = new Map<string, { coords: { lat: number; lng: number } | null; expiresAt: number }>();

async function geocodeBuddyCity(city: string, country: string | null): Promise<{ lat: number; lng: number } | null> {
  const key = `${city.trim().toLowerCase()}|${(country ?? "").trim().toLowerCase()}`;
  const hit = cityCoordsCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.coords;

  const seed = SEED_CITIES.find((s) => s.name.toLowerCase() === city.trim().toLowerCase());
  if (seed) {
    const coords = { lat: seed.lat, lng: seed.lng };
    cityCoordsCache.set(key, { coords, expiresAt: Date.now() + GEOCODE_OK_TTL_MS });
    return coords;
  }

  let coords: { lat: number; lng: number } | null = null;
  try {
    const q = country ? `${city}, ${country}` : city;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const resp = await fetch(
      `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=1`,
      { headers: { "User-Agent": "TravelBuddy/1.0 (travel-buddy app)" }, signal: ctrl.signal },
    ).finally(() => clearTimeout(t));
    if (resp.ok) {
      const rows = await resp.json() as Array<{ lat: string; lon: string }>;
      const r = rows?.[0];
      if (r) coords = { lat: parseFloat(r.lat), lng: parseFloat(r.lon) };
    }
  } catch { /* treated as a miss; cached below with short TTL */ }

  cityCoordsCache.set(key, {
    coords,
    expiresAt: Date.now() + (coords ? GEOCODE_OK_TTL_MS : GEOCODE_FAIL_TTL_MS),
  });
  return coords;
}

/** The orders a traveller can choose. "Best match" is none of them: nearness, then reviews. */
const SEARCH_ORDERS: ReadonlySet<unknown> = new Set(["highest_rated", "available_soon", "price_low", "price_high", "response_time", "newest"]);

router.post("/rent-a-buddy/search", async (req, res) => {
  const serviceClient = sc();
  if (!serviceClient) return res.json({ buddies: [], total: 0, page: 1, perPage: 20 });
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const {
    city, category, language, maxBudgetUsd, buddyLevel, sortBy, verifiedOnly, minRating,
    nightlifeAvailable, publicMeetupOnly, lat, lng, page = 1, perPage = 20,
  } = req.body ?? {};
  const wantedOrder = SEARCH_ORDERS.has(sortBy), suggested = req.body?.suggested === true; // a page shows them although nobody asked for them (suggestedTo, at the end)

  // Reject any non-numeric (but present) coord value — string, boolean, object, etc.
  if (isNonNumericCoord(lat) || isNonNumericCoord(lng)) {
    return sendError(res, "invalid_payload", "lat and lng must be finite numbers.");
  }
  const latPresent = typeof lat === "number" && Number.isFinite(lat);
  const lngPresent = typeof lng === "number" && Number.isFinite(lng);
  if (latPresent !== lngPresent) {
    return sendError(res, "invalid_payload", "lat and lng must both be provided together.");
  }

  const origin = latPresent && lngPresent ? { lat: lat as number, lng: lng as number } : null;

  // ── Block filter ────────────────────────────────────────────────────────────
  // Blocking is a safety feature: a viewer who blocked someone must not then be
  // offered them in a browsable list of people to hire, and neither must the
  // person who blocked the viewer.
  //
  // This is the SAME path the map layer applies to buddy pins (lib/buddyMapRead
  // step 2): lib/blocks.fetchBlockedSet, the one bidirectional block resolver in
  // the server. It ORs `blocker_id.eq.<viewer>` with `blocked_id.eq.<viewer>`
  // and adds the COUNTER-PARTY of each row, so "I blocked them" and "they
  // blocked me" both land in the set.
  //
  // FAIL-CLOSED, on the same contract: fetchBlockedSet returns null when the
  // block state could not be read, and null means expose NOBODY — never "no
  // blocks". A block filter that fails open is worse than no filter, because it
  // looks like it works.
  //
  // Auth stays OPTIONAL (optionalUser, not requireUser) so this endpoint remains
  // public exactly as it is today. An anonymous caller has no block
  // relationships to resolve, so there is nothing that could be unknown and
  // nothing to fail closed about.
  const viewerId = (await optionalUser(req))?.user.id ?? null;
  let blockedSet: Set<string> | null = null;
  if (viewerId) {
    blockedSet = await fetchBlockedSet(serviceClient as any, viewerId);
    if (blockedSet === null) {
      return suggested ? sendError(res, "degraded_unavailable", "The list could not be loaded. Please try again.") : res.json({ buddies: [], total: 0, page, perPage });
    }
  }

  let query = serviceClient
    .from("rent_buddy_profiles")
    .select(BUDDY_PUBLIC_COLUMNS, { count: "exact" })
    .eq("status", "active")
    .eq("admin_status", "active").eq("risk_hold", false); // not one that was stopped for safety (lib/buddyOfferAudience.ts)
  // Each name written out: the check of the columns production has reads them here.
  const up = { ascending: true, nullsFirst: false }, down = { ascending: false, nullsFirst: false };
  if (sortBy === "highest_rated") query = query.order("average_rating", down);
  if (sortBy === "available_soon") query = query.order("available_now", down);
  if (sortBy === "available_soon" || sortBy === "response_time") query = query.order("response_time_h", up);
  if (sortBy === "price_low") query = query.order("hourly_rate_usd", up);
  if (sortBy === "price_high") query = query.order("hourly_rate_usd", down);
  if (sortBy === "newest") query = query.order("created_at", down);
  query = query.order("review_count", { ascending: false });

  // With an origin point, proximity ranking happens in JS across the whole
  // candidate pool, so pagination must also happen after sorting. An order that was asked for goes before nearness.
  const byNearness = origin !== null && !wantedOrder;
  query = byNearness || suggested // who is not suggested goes before the page is cut, too
    ? query.limit(500)
    : query.range((page - 1) * perPage, page * perPage - 1);

  if (city)          query = query.ilike("city", `%${city}%`);
  if (category)      query = query.contains("categories", [category]);
  if (language)      query = query.contains("languages", [language]);
  if (maxBudgetUsd)  query = query.lte("hourly_rate_usd", maxBudgetUsd);
  if (buddyLevel)    query = query.eq("buddy_level", buddyLevel);
  if (nightlifeAvailable) query = query.contains("categories", ["nightlife"]);
  if (publicMeetupOnly)   query = query.eq("new_buddy_public_only", true);
  if (verifiedOnly === true) query = query.eq("verification_status", "verified");
  if (Number(minRating) > 0) query = query.gte("average_rating", Number(minRating));

  const { data, count, error } = await query;
  if (error) return sendError(res, "db_error", error.message);

  const open = await ofOpenAccounts<Record<string, unknown>>(serviceClient, viewerId, data ?? [], "Buddy search"); if (!open) return sendError(res, "degraded_unavailable", "The list could not be loaded. Please try again.");
  let rows = open; // without a Buddy whose account is closed
  // Drop blocked people BEFORE ranking and before the city geocode below, so a
  // blocked buddy never costs an outbound Nominatim lookup and cannot reach the
  // response shaping at the bottom of this handler.
  let blockedRemoved = (data ?? []).length - rows.length;
  if (blockedSet !== null && blockedSet.size > 0) {
    const blocked = blockedSet;
    const before = rows.length;
    rows = rows.filter((r) => !(r.user_id != null && blocked.has(String(r.user_id))));
    blockedRemoved += before - rows.length;
  }
  if (suggested) { const left = await suggestedTo(serviceClient, viewerId, rows); if (!left) return sendError(res, "degraded_unavailable", "The list could not be loaded. Please try again."); rows = byNearness ? left : left.slice((page - 1) * perPage, page * perPage); }
  const distanceById = new Map<string, number | null>();

  if (origin) {
    // Resolve a coordinate for each buddy: the buddy's own approximate
    // meetup-base pin when set (neighbourhood-level precision), otherwise the
    // buddy's city centre (cached geocode). Unresolvable buddies sort last,
    // keeping their review-count order.
    const distinctCities = new Map<string, { city: string; country: string | null }>();
    for (const r of rows) {
      if (hasMeetupBase(r)) continue; // no city geocode needed for pinned buddies
      const c = String(r.city ?? "").trim();
      if (!c) continue;
      const k = `${c.toLowerCase()}|${String(r.country ?? "").trim().toLowerCase()}`;
      if (!distinctCities.has(k)) distinctCities.set(k, { city: c, country: (r.country as string | null) ?? null });
    }
    const coordsByKey = new Map<string, { lat: number; lng: number } | null>();
    await Promise.all([...distinctCities.entries()].map(async ([k, v]) => {
      coordsByKey.set(k, await geocodeBuddyCity(v.city, v.country));
    }));

    for (const r of rows) {
      let coords: { lat: number; lng: number } | null = null;
      if (hasMeetupBase(r)) {
        coords = meetupArea(r); // rounded: many exact distances would give the point away
      } else {
        const c = String(r.city ?? "").trim();
        const k = `${c.toLowerCase()}|${String(r.country ?? "").trim().toLowerCase()}`;
        coords = c ? coordsByKey.get(k) ?? null : null;
      }
      distanceById.set(
        String(r.id),
        coords ? Math.round(haversineKm(origin.lat, origin.lng, coords.lat, coords.lng) * 10) / 10 : null,
      );
    }

    if (byNearness) rows = [...rows].sort((a, b) => {
      const da = distanceById.get(String(a.id));
      const db = distanceById.get(String(b.id));
      if (da == null && db == null) return 0;
      if (da == null) return 1;
      if (db == null) return -1;
      return da - db;
    });
    if (byNearness) rows = rows.slice((page - 1) * perPage, page * perPage);
  }

  const badges = await readVerifiedBadges(serviceClient, rows.map((p: Record<string, unknown>) => p.user_id as string)); // census-trust TV-2c (flag seeded OFF → none)
  return res.json({
    buddies: rows.map((p: Record<string, unknown>) => ({
      ...mapProfile(stripBuddyPrivateFields(p, false)),
      distanceKm: distanceById.get(String(p.id)) ?? null, ...identityBadgeField(badges, p.user_id),
    })),
    // `count` is the DB's pre-block total, so it is reduced by the blocked rows
    // we actually saw. It can still over-report when a blocked buddy sits
    // outside the fetched window — the number is a pagination hint, and erring
    // high there never exposes anybody.
    total: Math.max(0, (count ?? 0) - blockedRemoved),
    page,
    perPage,
  });
});

// ── GET /api/buddies — public RESTful buddy listing with SQL-level filtering ──
// Canonical public-facing endpoint.  All filter params are query-string so
// the URL is bookmarkable / cache-friendly without a request body.

router.get("/buddies", async (req, res) => {
  const serviceClient = sc();
  if (!serviceClient) return res.json({ buddies: [], total: 0, page: 1, perPage: 20 });
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const {
    city,
    country,
    category,
    language,
    minBudgetUsd,
    maxBudgetUsd,
    minRating,
    buddyLevel,
    available,
    availableDate,
    featured,
    verified,
    q,
    page: rawPage = "1",
    perPage: rawPerPage = "20",
  } = req.query as Record<string, string | undefined>;

  const page = Math.max(1, parseInt(rawPage ?? "1", 10) || 1);
  const perPage = Math.min(100, Math.max(1, parseInt(rawPerPage ?? "20", 10) || 20)); const reader = (await optionalUser(req))?.user.id, parted = reader ? await fetchBlockedSet(serviceClient as any, reader) : new Set<string>();
  if (!parted) return sendError(res, "degraded_unavailable", "The list could not be loaded. Please try again."); // a block parts the two here as in search
  // If availableDate is supplied, pre-fetch buddy IDs available on that date
  let buddyIdsFilter: string[] | null = null;
  if (availableDate && /^\d{4}-\d{2}-\d{2}$/.test(availableDate)) {
    const { data: avRows } = await serviceClient
      .from("rent_buddy_availability")
      .select("buddy_id")
      .eq("date", availableDate)
      .eq("is_available", true);
    const ids: string[] = (avRows ?? []).map((r: any) => r.buddy_id as string);
    if (ids.length === 0) {
      return res.json({ buddies: [], total: 0, page, perPage, totalPages: 0 });
    }
    buddyIdsFilter = ids;
  }

  // Weighted best-match ranking.
  //
  // Strategy: fetch up to CANDIDATE_LIMIT rows (pre-sorted by featured/rating at DB
  // level for efficient candidate selection), apply weighted scoring across the full
  // pool in JS (BEFORE pagination), then slice the requested page from the sorted
  // results.  A separate head-only count query reports the accurate total across all
  // matching rows so pagination controls are always correct.
  //
  // Scoring weights (safety signals outweigh engagement per spec):
  //   featured          +20   (admin-surfaced)
  //   verified          +20   (trust/safety — highest priority)
  //   category match    +15   (relevance: buddy supports the requested category)
  //   language match    +15   (relevance: buddy speaks the requested language)
  //   rating+count      ≤20   (avg_rating×3 + log(completed_count+1)×2)
  //   new_buddy         +5    (0 reviews → fair-exposure boost)
  //   cancel_count      –15/ea (reliability penalty)
  //   no_show_count     –10/ea (severe trust penalty)
  //   favorites         +5 max (weak popularity tiebreak)
  const unlifted = new Set<string>(); const scoreProfile = (p: Record<string, unknown>): number => {
    const lifted = !unlifted.has(String(p.id)); const featPts     = lifted && (p.featured as boolean) ? 20 : 0;
    const verPts      = (p.verification_status as string) === "verified" ? 20 : 0;
    const catPts      = category && Array.isArray(p.categories) && (p.categories as string[]).includes(category) ? 15 : 0;
    const langPts     = language && Array.isArray(p.languages) && (p.languages as string[]).includes(language) ? 15 : 0;
    const ratingScore = Math.min(20, Number(p.average_rating ?? 0) * 3 + Math.log(Number((p as any).completed_count ?? p.review_count ?? 0) + 1) * 2);
    const newBuddy    = lifted && Number(p.review_count ?? 0) === 0 ? 5 : 0;
    const cancelPen   = Number((p as any).cancel_count ?? 0) * -15;
    const noShowPen   = Number((p as any).no_show_count ?? 0) * -10;
    const favPts      = Math.min(5, Number((p as any).favorites_count ?? 0));
    // Response-time signal: quicker reply = higher trust (column: response_time_h in decimal hours)
    const rtH         = Number((p as any).response_time_h ?? Infinity);
    const responsePts = rtH <= 0.5 ? 15 : rtH <= 1 ? 10 : rtH <= 4 ? 5 : 0;
    // Availability-match signal: proactively scheduled availability boosts relevance.
    // When an explicit date filter pre-selected these candidates, all share the bonus (+10).
    // When a real-time "available now" filter was requested, available_now drives the signal.
    const availPts    = buddyIdsFilter !== null ? 10 : (isAvailableNow(p) ? 5 : 0);
    return featPts + verPts + catPts + langPts + ratingScore + newBuddy + cancelPen + noShowPen + favPts + responsePts + availPts;
  };

  // Shared filter helper — closes over all filter params from req.query.
  // Applies the same predicates to both the count query and the data query so
  // results and totals are always consistent.
  function applyBuddyFilters(qb: any): any {
    if (city)                    qb = qb.ilike("city", `%${city}%`);
    if (country)                 qb = qb.ilike("country", `%${country}%`);
    if (category)                qb = qb.contains("categories", [category]);
    if (language)                qb = qb.contains("languages", [language]);
    if (minBudgetUsd)            qb = qb.gte("hourly_rate_usd", Number(minBudgetUsd));
    if (maxBudgetUsd)            qb = qb.lte("hourly_rate_usd", Number(maxBudgetUsd));
    if (minRating)               qb = qb.gte("average_rating", Number(minRating));
    if (buddyLevel)              qb = qb.eq("buddy_level", buddyLevel);
    if (available === "now")     qb = whereAvailableNow(qb);
    if (featured === "true")     qb = qb.eq("featured", true);
    // Use verification_status enum (migration 0109) — avoids legacy boolean divergence.
    if (verified === "true")     qb = qb.eq("verification_status", "verified");
    if (buddyIdsFilter !== null) qb = qb.in("id", buddyIdsFilter); qb = qb.eq("risk_hold", false); // not one that was stopped for safety (lib/buddyOfferAudience.ts)
    // Free-text search across display_name, tagline, bio, city.
    if (q) {
      const safe = q.replace(/[%_,.'"\s]+/g, " ").trim().slice(0, 120);
      if (safe) {
        const term = `%${safe}%`;
        qb = qb.or(
          [`display_name.ilike.${term}`, `tagline.ilike.${term}`, `bio.ilike.${term}`, `city.ilike.${term}`].join(","),
        );
      }
    }
    return qb;
  }

  // Count query — accurate total across all matching rows (no data transfer).
  const { count: totalCount, error: countError } = await applyBuddyFilters(
    serviceClient
      .from("rent_buddy_profiles")
      .select("id", { count: "exact", head: true })
      .eq("status", "active")
      .eq("admin_status", "active"),
  );
  if (countError) return sendError(res, "db_error", countError.message);

  // Scoring pool — size adapts to totalCount so scored.length ≈ totalCount for
  // realistic datasets (< 2000 buddies per city), keeping totalPages consistent.
  // Hard cap of 2000 prevents excessive memory use on large global result sets.
  const fetchLimit = Math.min(Math.max(totalCount ?? 0, perPage), 2000);
  const { data, error } = await applyBuddyFilters(
    serviceClient
      .from("rent_buddy_profiles")
      .select(BUDDY_PUBLIC_COLUMNS)
      .eq("status", "active")
      .eq("admin_status", "active")
      .order("featured", { ascending: false })
      .order("average_rating", { ascending: false })
      .order("review_count", { ascending: false })
      .limit(fetchLimit),
  );
  if (error) return sendError(res, "db_error", error.message);
  const open = await ofOpenAccounts(serviceClient, reader ?? null, (data ?? []) as Record<string, unknown>[], "the list of Buddies"); if (!open) return sendError(res, "degraded_unavailable", "The list could not be loaded. Please try again.");
  const shown = open.filter((p) => !parted.has(p.user_id as string)); for (const id of await withoutLift(serviceClient, likelyLifted(shown))) unlifted.add(id); // Apply weighted scoring across the full fetched pool, THEN paginate.
  const scored = shown.sort(
    (a: Record<string, unknown>, b: Record<string, unknown>) => scoreProfile(b) - scoreProfile(a),
  );
  const pageStart = (page - 1) * perPage;
  const pageData  = scored.slice(pageStart, pageStart + perPage); const badges = await readVerifiedBadges(serviceClient, pageData.map((p: Record<string, unknown>) => p.user_id as string)); // census-trust TV-2c

  return res.json({
    buddies: pageData.map((p: Record<string, unknown>) => ({ ...mapProfile(stripBuddyPrivateFields(p, false)), ...identityBadgeField(badges, p.user_id) })), // census-trust TV-2c
    total: Math.max(0, (totalCount ?? 0) - ((data ?? []).length - shown.length)),
    page,
    perPage,
    // totalPages is based on scored.length (the pool we can actually serve weighted) so
    // pagination controls are always consistent with the data returned by each page.
    totalPages: Math.ceil(scored.length / perPage),
  });
});

// ── Buddy profile ─────────────────────────────────────────────────────────────

router.get("/rent-a-buddy/buddies/:buddyId", async (req, res) => {
  const serviceClient = sc();
  if (!serviceClient) return res.json({ buddy: null, packages: [], addons: [], reviews: [], availability: [], savedByMe: false });
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  // optionalUser, not requireUser. This route treats auth as OPTIONAL — it
  // immediately does `auth?.user.id ?? null` and serves anonymous callers a
  // public buddy profile. But requireUser SENDS a 401 before returning null, so
  // for every signed-out visitor the handler wrote a 401 and then kept running
  // to write a second, 200 response on the same request. optionalUser exists in
  // lib/http.ts for exactly this shape: it returns null without touching `res`.
  const auth = await optionalUser(req);
  const userId = auth?.user.id ?? null;
  const { buddyId } = req.params;

  const [profileRes, packagesRes, addonsRes, availRes] = await Promise.all([
    serviceClient.from("rent_buddy_profiles").select(BUDDY_PUBLIC_COLUMNS).eq("id", buddyId).maybeSingle(),
    serviceClient.from("rent_buddy_packages").select("*").eq("buddy_id", buddyId).eq("is_active", true).eq("admin_review_status", "approved"),
    serviceClient.from("rent_buddy_addons").select("*").eq("buddy_id", buddyId).eq("is_active", true),
    serviceClient.from("rent_buddy_availability")
      .select("*")
      .eq("buddy_id", buddyId)
      .gte("date", new Date().toISOString().slice(0, 10))
      .limit(30),
  ]);

  // Whom a block parts finds no page here, as in search: it carries a name, photos and reviews. Unreadable is not "not there".
  const audience = profileRes.error ? "unavailable" : await offerAudience(serviceClient as any, buddyId, userId); // nor a stranger the page of an offer that was stopped
  if (audience === "unavailable") return sendError(res, "degraded_unavailable", "This profile could not be loaded. Please try again.");
  if (audience === "closed") return res.json({ buddy: null, packages: [], addons: [], reviews: [], availability: [], savedByMe: false });

  // reviewee_id references profiles.id (user_id), not rent_buddy_profiles.id
  const buddyOwnerId: string = profileRes.data ? (profileRes.data as any).user_id : "";

  // Profile-view counter. `rent_buddy_profiles.profile_views` is surfaced to the
  // buddy on GET /rent-a-buddy/me/dashboard (`profileViews`) and NOTHING in src/
  // ever incremented it, so every buddy saw a hard 0 no matter the traffic. (The
  // `profile_views` TABLE that routes/profile.ts writes is a different object and
  // does not touch this column.) This detail route is the one place a buddy's
  // marketplace card is actually opened.
  //
  // A buddy opening their own card is not a view. Anonymous viewers are counted —
  // they are real traffic — so the guard is on identity, not on being signed in.
  // Fire-and-forget through the service-role RPC: profile_views is one of the
  // authority/derived columns migration 2145 withholds from `authenticated`, and
  // routing the only writer through rb_adjust_buddy_counter keeps it that way.
  // A suspended profile does not accrue views: the counter is shown to the buddy
  // as marketplace interest, and interest in a listing that should not be live is
  // not interest. The sibling route GET /rent-a-buddy/by-user/:userId already
  // filters on status === "active".
  //
  // `status` only — NOT admin_status. admin_status is not in BUDDY_PUBLIC_COLUMNS
  // (lib/buddyMapRead.ts), so it is `undefined` on this row and a condition on it
  // would be permanently false: the increment would never fire and the test
  // covering it would pass anyway against a fake that ignores the projection.
  if (
    profileRes.data
    && userId !== (profileRes.data as any).user_id
    && (profileRes.data as any).status === "active"
  ) {
    void adjustBuddyCounter(serviceClient, buddyId, "profile_views", 1);
  }
  // Once the viewer and profile are known, these reads are independent.
  // Keep the viewer-specific projection scoped to this request. A failed
  // enrichment must not hide the guide, or trigger a second profile fetch.
  const [reviewsRes, savedRes, trust, passport] = await Promise.all([
    buddyOwnerId
      ? serviceClient
        .from("rent_buddy_reviews")
        .select("*")
        .eq("reviewee_id", buddyOwnerId)
        .eq("is_public", true)
        .eq("role", "traveler")
        .lte("blind_until", new Date().toISOString())
        .in("moderation_status", ["approved", "auto_approved"])
        .order("created_at", { ascending: false })
        .limit(5)
      : { data: [] },
    userId && profileRes.data
      ? serviceClient
        .from("rent_buddy_saved")
        .select("buddy_id")
        .eq("user_id", userId)
        .eq("buddy_id", buddyId)
        .maybeSingle()
      : { data: null },
    buddyOwnerId
      ? computeTrustScore(buddyOwnerId, serviceClient).catch(() => null)
      : null,
    buddyOwnerId
      ? buildConsumerProjection(serviceClient, "buddy", buddyOwnerId, userId).catch(() => null)
      : null,
  ]);
  const savedByMe = !!savedRes.data;
  const trustScore = trust?.score ?? null;
  const trustLabel = trust?.label ?? null;
  // The hint is for the owner only. Never expose it on a marketplace page.
  const trustScoreBreakdown = trust ? {
    factors: trust.breakdown.factors.map(f => ({ ...f, hint: null })),
  } : null;

  return res.json({
    buddy: mapProfile(profileRes.data)
      ? { ...mapProfile(profileRes.data), trustScore, trustLabel, trustScoreBreakdown, passport }
      : null,
    packages: (packagesRes.data ?? []).map((p: any) => ({
      id: p.id, buddyId: p.buddy_id, title: p.title, description: p.description,
      category: p.category, durationH: Number(p.duration_h), priceUsd: Number(p.price_usd),
      maxGroup: p.max_group, isActive: p.is_active, studioEdition:p.rab_studio_edition,studioContent:p.rab_studio_content,
    })),
    addons: (addonsRes.data ?? []).map((a: any) => ({
      id: a.id, buddyId: a.buddy_id, title: a.title, description: a.description,
      priceUsd: Number(a.price_usd), isActive: a.is_active,
    })),
    reviews: ((reviewsRes.data ?? []) as any[]).map(toPublicBuddyReview), // the sibling /reviews route's allowlist: never private_admin_note or moderation_status to a profile viewer (D-B-RESNOTE)
    availability: (availRes.data ?? []).map((av: any) => ({
      id: av.id, buddyId: av.buddy_id, date: av.date,
      timeSlots: av.time_slots ?? [], isAvailable: av.is_available, notes: audience === "buddy" ? av.notes : null, // written for themselves
    })),
    savedByMe,
  });
});

router.get("/rent-a-buddy/by-user/:userId", async (req, res) => {
  const serviceClient = sc();
  if (!serviceClient) return res.json({ buddy: null });

  const enabled = await checkRentBuddyEnabled(serviceClient);
  if (!enabled) return res.json({ buddy: null });

  const { userId } = req.params;

  const { data, error } = await serviceClient
    .from("rent_buddy_profiles")
    .select(BUDDY_PUBLIC_COLUMNS)  // API-05: was select("*") — restrict to public columns like the sibling routes
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();

  if (!error && !data) return res.json({ buddy: null });
  const viewer = (await optionalUser(req))?.user.id ?? null, audience = error ? "unavailable" : await offerAudience(serviceClient as any, (data as any).id, viewer);
  if (audience === "unavailable") return sendError(res, "degraded_unavailable", "This profile could not be loaded. Please try again."); if (audience === "closed") return res.json({ buddy: null });

  return res.json({ buddy: mapProfile(data) });
});

router.get("/rent-a-buddy/buddies/:buddyId/availability", async (req, res) => {
  const serviceClient = sc();
  if (!serviceClient) return res.json({ availability: [] });
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { buddyId } = req.params; if (!await offerOpen(req, res, serviceClient, { availability: [] })) return;
  const month = (req.query.month as string) ?? "";
  let query = serviceClient.from("rent_buddy_availability").select("*").eq("buddy_id", buddyId).neq("date", SETTINGS_DATE);
  if (month) query = query.like("date", `${month}%`);

  const { data } = await query.order("date");
  return res.json({
    availability: (data ?? []).map((av: any) => ({
      id: av.id, date: av.date, timeSlots: av.time_slots ?? [], isAvailable: av.is_available,
    })),
  });
});

// ── Blocked dates (public) ────────────────────────────────────────────────────
// GET /api/rent-a-buddy/buddies/:buddyId/blocked-dates
// Returns upcoming availability exceptions (vacation/blocked ranges) for a buddy
// so the booking date picker can disable those dates before the traveller submits.
// Only exposes date-range + type — no reasons or private details.
router.get("/rent-a-buddy/buddies/:buddyId/blocked-dates", async (req, res) => {
  const serviceClient = sc();
  if (!serviceClient) return res.json({ blocked: [] });
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { buddyId } = req.params; if (!await offerOpen(req, res, serviceClient, { blocked: [] })) return;
  const today = new Date().toISOString().slice(0, 10);

  // Upcoming exceptions: single-day rows on/after today, or ranges that end on/after today.
  const { data, error } = await serviceClient
    .from("buddy_availability_exceptions")
    .select("id, exception_type, exception_date, end_date")
    .eq("buddy_id", buddyId)
    .or(`and(end_date.is.null,exception_date.gte.${today}),end_date.gte.${today}`)
    .order("exception_date");

  if (error) return sendError(res, "db_error", error.message);

  return res.json({
    blocked: (data ?? []).map((ex: any) => ({
      id: ex.id,
      type: ex.exception_type,
      startDate: ex.exception_date,
      endDate: ex.end_date ?? ex.exception_date,
    })),
  });
});

/**
 * One `rent_buddy_reviews` row → the camelCase shape the app's `BuddyReview`
 * type declares. Exported so the mapping is unit-testable without a database.
 *
 * The route used to return `data` straight from `select("*")`. Two consequences:
 * `r.createdAt` was undefined, so every review on a buddy profile rendered its
 * date as "Invalid Date"; and the raw row carried `private_admin_note`,
 * `moderation_status` and the per-dimension scores out to anyone who could see
 * the public profile. Both are closed by listing the fields explicitly — an
 * allowlist, not a redaction, so a column added to the table cannot leak by
 * default.
 */
export function toPublicBuddyReview(r: any) {
  return {
    id: r.id,
    bookingId: null, // whose booking it was, and which, is between the two of them: the keys stay for the app's type, which reads neither
    reviewerId: null,
    buddyId: r.reviewee_id,
    rating: r.rating,
    body: r.body ?? null,
    photos: Array.isArray(r.photos) ? r.photos : [],
    isPublic: r.is_public,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

router.get("/rent-a-buddy/buddies/:buddyId/reviews", async (req, res) => {
  const serviceClient = sc();
  if (!serviceClient) return res.json({ reviews: [], total: 0 });
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { buddyId } = req.params; if (!await offerOpen(req, res, serviceClient, { reviews: [], total: 0 })) return;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = 10;

  // reviewee_id references profiles.id (user_id), not rent_buddy_profiles.id
  const { data: bpRow } = await serviceClient
    .from("rent_buddy_profiles")
    .select("user_id")
    .eq("id", buddyId)
    .maybeSingle();

  if (!bpRow) return res.json({ reviews: [], total: 0 });

  const buddyUserId: string = (bpRow as any).user_id;

  const { data, count } = await serviceClient
    .from("rent_buddy_reviews")
    .select("*", { count: "exact" })
    .eq("reviewee_id", buddyUserId)
    .eq("is_public", true)
        .eq("role", "traveler")
        .lte("blind_until", new Date().toISOString())
    .in("moderation_status", ["approved", "auto_approved"])
    .order("created_at", { ascending: false })
    .range((page - 1) * limit, page * limit - 1);

  const reviews = (data ?? []).map(toPublicBuddyReview);

  return res.json({ reviews, total: count ?? 0 });
});

// ── City/category restriction loader ────────────────────────────────────────────

/**
 * Load the applicable rent_buddy_city_restrictions row for a booking's city +
 * category, most-specific first: an exact (city, category) row wins over a
 * city-wide (city, category = NULL) row. Returns `{ error: true }` when a lookup
 * FAILS — the caller must fail closed (reject the booking) on that, because a
 * restriction we cannot read might be one that should block this booking.
 *
 * This table was write-only until now: POST /admin/restrictions/city-category
 * upserts it, but no booking path read it, so `require_public_meetup`,
 * `disable_deposit_cash` and `require_full_in_app` were unenforced. Reading it
 * here — inside the single shared creation gate — enforces it uniformly on every
 * creation path with no way for an ordinary user to bypass.
 */
async function loadCityRestriction(
  sc: any,
  city: string | null | undefined,
  category: string | null | undefined,
): Promise<{ row: any | null; error: boolean }> {
  if (!city) return { row: null, error: false };
  const lookups: Array<{ category: string | null }> = [];
  if (category) lookups.push({ category });
  lookups.push({ category: null });

  for (const q of lookups) {
    let query = sc.from("rent_buddy_city_restrictions").select("*").eq("city", city);
    query = q.category === null ? query.is("category", null) : query.eq("category", q.category);
    const { data, error } = await query.limit(50); // before 4482 a whole city can have several rows: the one decided last applies
    if (error) return { row: null, error: true };
    const row = lastRestriction(Array.isArray(data) ? data : data ? [data] : []); if (row) return { row, error: false };
  }
  return { row: null, error: false };
}

// ── Shared booking-CREATION safety gate ────────────────────────────────────────

/**
 * Refuse ONE booking because the launch-control table could not be read.
 *
 * 503 + `retryable`, not 500 and not a silent pass: nothing is wrong with the
 * request, an admin-policy table was momentarily unreadable, and the client
 * should offer a retry. Shape 1 of lib/exclusionSet.ts — the gate covers this
 * one booking, so the refusal covers this one booking and nothing else. The
 * PostgREST message is never echoed to the caller (it names tables/columns).
 */
function sendLaunchControlsUnavailable(res: any): void {
  res.status(503).json({
    error: "restrictions_unavailable",
    retryable: true,
    message: "Booking availability for this location could not be verified right now. Please try again shortly.",
  });
}

/**
 * Refuse ONE mutation because the row it is meant to be idempotent against
 * could not be read.
 *
 * Same shape and reasoning as sendLaunchControlsUnavailable: 503 + `retryable`,
 * never 500 and never a silent pass. supabase-js RESOLVES on a DB error, so
 * every "does a row already exist?" guard in this file gets `{ data: null }` —
 * byte-identical to "no such row" — when its table is unreadable, and each of
 * those guards is the last thing standing between a retry and a second
 * irreversible row (a duplicate review, a re-asked tag consent, a second open
 * change request). The PostgREST message is never echoed: it names tables.
 */
function sendPreconditionUnavailable(res: any, message: string): void {
  res.status(503).json({ error: "precondition_unavailable", retryable: true, message });
}


/**
 * Enforce the `rent_buddy_city_restrictions` row for one booking's city and
 * category. Sends the matching refusal and returns false when a restriction
 * blocks; returns true when nothing applies.
 *
 * Extracted from enforceBookingCreationGates when ONE booking-creation path
 * did not run that gate stack (it does now) — rentABuddySpec's
 * POST /rent-a-buddy/buddies/:buddyId/request, the shorthand the mobile client
 * reaches as /api/buddies/:buddyId/request — to have the SAME restrictions
 * from the SAME code. That path did not read this table at all, so
 * `require_public_meetup`, `disable_deposit_cash` and `require_full_in_app`
 * were admin policy that one booking route honoured and another ignored: a
 * traveller refused a private meetup by POST /rent-a-buddy/bookings could seat
 * exactly that booking through the alias.
 *
 * FAIL CLOSED on a load error, unchanged: a restriction we cannot read might be
 * one that should block this booking, so the refusal covers this one booking
 * and nothing else (shape 1 of lib/exclusionSet.ts).
 */
export async function enforceCityRestrictions(opts: {
  sc: any;
  res: any;
  city: string | null | undefined;
  category: string | null | undefined;
  meetupLocation?: any;
  meetupType?: string | null;
  paymentMode?: string | null;
}): Promise<boolean> {
  const { sc: serviceClient, res, city, category, meetupLocation, meetupType, paymentMode } = opts;

  const restriction = await loadCityRestriction(serviceClient, city, category);
  if (restriction.error) {
    res.status(503).json({ error: "restrictions_unavailable", message: "Booking restrictions for this location could not be verified right now. Please try again shortly." });
    return false;
  }
  if (!restriction.row) return true;

  const r = restriction.row as any;
  const meetupIsPrivate =
    isPrivatePlace(meetupLocation) ||
    (meetupType === "private");
  if (r.require_public_meetup && meetupIsPrivate) {
    res.status(400).json({ error: "public_meetup_required", message: "Bookings in this location must start at a public meeting place (venue entrance, hotel lobby, landmark, etc.). Private rooms and homes are not allowed." });
    return false;
  }
  const effectivePaymentMode = paymentMode ?? "full_in_app";
  if (r.disable_deposit_cash && effectivePaymentMode === "deposit_plus_cash") {
    res.status(403).json({ error: "cash_payment_unavailable", message: "Cash / off-platform payment is not available for bookings in this location. Full in-app payment is required." });
    return false;
  }
  if (r.require_full_in_app && effectivePaymentMode !== "full_in_app") {
    res.status(403).json({ error: "full_payment_required", message: "Full in-app payment is required for bookings in this location." });
    return false;
  }
  return true;
}

/**
 * Refuse a booking when a provider result on file, or the date of birth on record, says the traveller is a minor.
 *
 * ── WHAT THIS IS FOR (IDF-25 / IDF-27) ──────────────────────────────────────
 * `profiles.date_of_birth` is typed by the user. `identity_verifications.
 * is_over_18` is a government document's answer to the same question, written
 * on every provider result state by `routes/verification.ts`. Until this check
 * existed nothing in the product read the second one as a gate, so a traveller
 * whose document proved they were a minor kept the adult birthday they had
 * typed and booked a stranger for an in-person meeting.
 *
 * ── THREE ANSWERS, NOT TWO ─────────────────────────────────────────────────
 *   known minor         → 403 `age_requirement`. An AGE refusal, not a
 *                         "verify your ID" nudge the user could go satisfy, and
 *                         deliberately not the missing-DOB message either: the
 *                         date of birth is on file and is contradicted.
 *   check unreadable    → 503 `age_verification_unavailable`. An unknown answer
 *                         is an outage, not a verdict about this person, and it
 *                         refuses THIS booking exactly as the unreadable
 *                         launch-control and city-restriction reads already do.
 *   anything else       → true (also an unknown date of birth), and the gate stack continues unchanged.
 *
 * Nothing beyond the refusal happens here — no suspension, no age restriction,
 * no rewrite of the contradicted date of birth. Those are a separate owner
 * decision; this function is the refusal only.
 */
export async function refuseKnownMinorTraveler(serviceClient: any, res: any, userId: string, known?: GateAge): Promise<boolean> {
  const age = known ?? await resolveGateAge(serviceClient, userId);
  if (age.state === "unreadable") {
    res.status(503).json({
      error: "age_verification_unavailable",
      message: "Your age could not be verified right now. Please try again shortly.",
    });
    return false;
  }
  if (isKnownMinor(age)) {
    res.status(403).json({
      error: "age_requirement",
      message: "Rent a Buddy bookings are only available to users aged 18 and over.",
    });
    return false;
  }
  return true;
}

/**
 * The SINGLE implementation of the gate stack that POST /rent-a-buddy/bookings
 * runs once the buddy, city and category are known. Extracted (audit RAB-1 /
 * RAB-2) so every other creation path — rebook, package-book, offer-accept —
 * enforces EXACTLY the same launch-control (age / DOB / ID / phone), block-table,
 * self-booking, nightlife category-approval + admin-approval + public-meetup, and
 * high-risk two-sided verification gates, and so those paths cannot drift from the
 * canonical one. Invariant: no creation path may seat a booking that
 * POST /rent-a-buddy/bookings would refuse.
 *
 * Follows the requireBookingKyc(...) convention — sends the matching error
 * response and returns false when a gate blocks, returns true when every gate
 * passes:  `if (!await enforceBookingCreationGates(...)) return;`
 *
 * `applyKillSwitch` / `applyRollout` / `applyLimits` cover the kill-switch,
 * rollout and account-limit pieces a caller has NOT already run inline (rebook
 * lacks all three; the marketplace paths run kill-switch + limits + their own
 * action-specific checkRentBuddyAccess themselves). The rollout check here always
 * uses action:"book" so the MVP unverified-user block (rentABuddyRollout.ts) —
 * which only fires for action:"book" — is enforced on every creation path.
 */
export async function enforceBookingCreationGates(opts: {
  sc: any;
  res: any;
  userId: string;
  /** Already-loaded rent_buddy_profiles row for the buddy being booked. */
  buddyProfile: any;
  city: string;
  countryCode?: string | null;
  category: string;
  meetupLocation?: any;
  paymentMode?: string | null;
  groupSize?: number | null;
  meetupType?: string | null;
  applyKillSwitch?: boolean;
  applyRollout?: boolean;
  applyLimits?: boolean; layoverContext?: LayoverBuddyBookingContext | null; /** A layover booking that is made already gets other terms: it has its certificate from the change. */ change?: boolean;
}): Promise<boolean> {
  const {
    sc: serviceClient, res, userId, buddyProfile,
    city, countryCode, category, meetupLocation,
    paymentMode = "full_in_app", groupSize, meetupType,
    applyKillSwitch = false, applyRollout = false, applyLimits = false,
  } = opts;

  if (category === 'layover' && !opts.layoverContext && !opts.change) { res.status(409).json({ error: 'layover_checkout_required', message: 'Choose a specialist from your active layover to check the current return deadline.' }); return false; }
  if (applyKillSwitch) {
    if (await isKillSwitchEngaged(serviceClient, 'disable_rent_buddy_booking')
        || await isKillSwitchEngaged(serviceClient, 'disable_rab_bookings')) {
      res.status(404).json({ error: 'feature_disabled', gate: await engagedRabBookingKillSwitch(serviceClient), message: 'Rent-a-Buddy bookings are temporarily disabled' });
      return false;
    }
  }

  // ── Rollout / launch-phase access — always action:"book" (see doc above) ────
  if (applyRollout) {
    const rolloutAccess = await checkRentBuddyAccess({
      sc: serviceClient, userId,
      city, category, action: "book",
      groupSize: groupSize ?? undefined,
      paymentMode: paymentMode ?? "full_in_app",
      meetupType: meetupType ?? (meetupLocation?.type),
    });
    if (!rolloutAccess.allowed) {
      res.status(rolloutAccess.httpStatus).json({ error: rolloutAccess.code, message: rolloutAccess.message });
      return false;
    }
  }

  // ── Account-level limits (only where the caller has not already checked) ────
  if (applyLimits) {
    const limits = await getUserLimits(serviceClient, userId);
    if (limits?.rent_buddy_disabled || limits?.traveler_booking_disabled) {
      res.status(403).json({ error: "access_limited", message: "Rent a Buddy access is limited while your account is under review." });
      return false;
    }
  }

  // ── Verified-minor refusal (IDF-25 / IDF-27) ───────────────────────────────
  // BEFORE the launch-control branch, deliberately. Every age check in this
  // function lives inside `if (launchCtrl)`, so a rule placed there would fire
  // only where an admin has configured a control for this location, and could
  // additionally be sidestepped by turning `requireIdVerification` off — that
  // flag is the only other identity condition in the block. A government
  // document stating the traveller is a minor is not a location policy, and
  // this is the booking path that pairs strangers in person.
  if (!await refuseKnownMinorTraveler(serviceClient, res, userId)) return false; if (!await requireVerifiedBookingParties(serviceClient, res, { travelerId: userId, buddyUserId: (buddyProfile as any)?.user_id })) return false; // both people: current REAL identity, adult, not restricted — see the foot of this file

  // ── Launch control gating (age / DOB / ID / phone) ──────────────────────────
  // countryCode must be provided whenever launch controls are configured —
  // without it we cannot enforce country-level policy, so fail closed.
  //
  // The `error` on this count is load-bearing, not decoration. supabase-js
  // RESOLVES on a DB error, so `const { count } = await …` yields `count:
  // undefined` for BOTH "no launch controls are configured anywhere" and "the
  // launch-control table could not be read" — and `(ctrlCount ?? 0) > 0` reads
  // the second as the first. That is the permissive answer at an admin policy
  // gate: an unreadable table would waive the countryCode requirement, and the
  // deny-by-default branch below would likewise wave the booking through into a
  // region/category an admin may have gated on age, ID or phone verification.
  // An unknown gate refuses THIS booking, exactly as the city-restriction load
  // sixty lines down already does.
  if (!countryCode) {
    const { count: ctrlCount, error: ctrlErr } = await serviceClient
      .from("rent_buddy_launch_controls")
      .select("id", { count: "exact" })
      .limit(1);
    if (ctrlErr) {
      sendLaunchControlsUnavailable(res);
      return false;
    }
    if ((ctrlCount ?? 0) > 0) {
      res.status(400).json({
        error: "invalid_payload",
        message: "countryCode is required when booking in a region with active launch controls.",
      });
      return false;
    }
  }

  const launchCtrl = await getLaunchControl(serviceClient, {
    city, countryCode: countryCode ?? undefined, category,
  });
  if (launchCtrl) {
    if (!launchCtrl.enabled) {
      if (launchCtrl.waitlistOnly) {
        res.status(403).json({ error: "waitlist_only", message: "Rent a Buddy bookings for this location are currently waitlist-only. Join the waitlist to be notified when it opens." });
      } else {
        res.status(403).json({ error: "location_unavailable", message: "Rent a Buddy is not yet available in this location or category." });
      }
      return false;
    }
    // Traveller identity comes from `profiles`, NOT from rent_buddy_profiles.
    const travIdentity = await loadTravelerIdentity(serviceClient, userId);
    if (launchCtrl.requireIdVerification && !travIdentity.idVerified) {
      res.status(403).json({ error: "verification_required", message: "ID verification is required to book in this location. Please verify your ID to continue." });
      return false;
    }
    if (launchCtrl.requirePhoneVerification && !travIdentity.phoneVerified) {
      res.status(403).json({ error: "verification_required", message: "Phone verification is required to book in this location. Please verify your phone number to continue." });
      return false;
    }
    // Missing DOB is an explicit block — age cannot be verified without it
    if (travIdentity.age === null) {
      res.status(403).json({ error: "age_verification_required", message: "Date of birth verification is required to make a booking in this location." });
      return false;
    }
    const minAge = category === "nightlife" ? launchCtrl.nightlifeMinAge : launchCtrl.minAge;
    if (travIdentity.age < minAge) {
      res.status(403).json({
        error: "age_requirement",
        message: category === "nightlife"
          ? `Nightlife bookings require you to be at least ${minAge} years old.`
          : `You must be at least ${minAge} years old to book in this location.`,
      });
      return false;
    }
    if (launchCtrl.fullPaymentRequired && (paymentMode ?? "full_in_app") !== "full_in_app") {
      res.status(403).json({ error: "payment_mode_required", message: "Full in-app payment is required for this location." });
      return false;
    }
  } else {
    // Deny-by-default: launch controls configured but none match this booking.
    // Same read, same trap (see the comment on the countryCode check above): an
    // unreadable table must not be reported as "no launch controls exist".
    const { count: ctrlCount, error: ctrlErr } = await serviceClient
      .from("rent_buddy_launch_controls")
      .select("id", { count: "exact" })
      .limit(1);
    if (ctrlErr) {
      sendLaunchControlsUnavailable(res);
      return false;
    }
    if ((ctrlCount ?? 0) > 0) {
      res.status(403).json({
        error: "location_unavailable",
        message: "Rent a Buddy is not yet available in this location or category.",
      });
      return false;
    }
  }

  // ── City/category restrictions (admin policy — fail CLOSED) ─────────────────
  if (!await enforceCityRestrictions({
    sc: serviceClient, res, city, category, meetupLocation, meetupType, paymentMode,
  })) return false;

  // ── Self-booking block — a buddy cannot book themselves ─────────────────────
  const buddyUserId = (buddyProfile as any)?.user_id;
  if (buddyUserId && buddyUserId === userId) {
    res.status(409).json({ error: "self_booking", message: "You cannot book yourself as a Buddy." });
    return false;
  }

  // ── Block-table enforcement ─────────────────────────────────────────────────
  // Traveler must not be blocked by, or have blocked, the buddy's user.
  //
  // FAIL-CLOSED, shape 1 (lib/exclusionSet.ts): this gates ONE booking between
  // ONE pair, so an unreadable `blocks` table refuses that booking and nothing
  // else. It matches how this same function already treats an unreadable city
  // restriction thirty lines above ("A load error rejects THIS booking rather
  // than allowing it") — the block table had simply never been given the same
  // treatment. `if (blockedByBuddy.data || blockedByTraveler.data)` read a
  // resolved DB error as "no block row" and let a blocked traveler book.
  if (buddyUserId && (await isBlockedBetween(serviceClient, userId, buddyUserId))) {
    res.status(403).json({ error: "blocked", message: "You cannot book this Buddy." });
    return false;
  }
  if (buddyUserId && !await buddyAccountOpen(serviceClient, res, userId, buddyUserId)) return false; // banned, suspended or being deleted: the offer itself does not say so
  // ── Nightlife / group category approvals ────────────────────────────────────
  if (category === "nightlife" || category === "group") {
    const approvals: Record<string, boolean> = (buddyProfile as any)?.category_approvals ?? {};
    if (!approvals[category]) {
      res.status(403).json({ error: "category_not_approved", message: `This Buddy is not approved for ${category} bookings yet.` });
      return false;
    }
  }

  // ── Nightlife bookings additionally require explicit admin sign-off ──────────
  if (category === "nightlife" && !(buddyProfile as any)?.nightlife_admin_approved) {
    res.status(403).json({ error: "nightlife_not_approved", message: "This Buddy has not received admin approval for nightlife bookings." });
    return false;
  }

  // ── The meeting place has to be public ──────────────────────────────────────
  // For nightlife, and with every Buddy under `new_buddy_public_only`. An admin's
  // city restriction above has its own answer and does not depend on the Buddy.
  const privatePlace = privatePlaceRefusal(buddyProfile, category, meetupLocation, meetupType);
  if (privatePlace) {
    res.status(400).json({ error: "invalid_location", message: privatePlace });
    return false;
  }

  // ── High-risk category verification gate ────────────────────────────────────
  // arrival and nightlife require BOTH sides to be verified.
  if (getCategoryRiskLevel(category) === 'high') {
    const buddyVerified = (buddyProfile as any)?.verification_status === 'verified'
      || ((buddyProfile as any)?.id_verified && (buddyProfile as any)?.phone_verified);

    const { data: travProf } = await serviceClient
      .from("rent_buddy_profiles")
      .select("verification_status, id_verified, phone_verified")
      .eq("user_id", userId)
      .maybeSingle();
    const travelerVerified = (travProf as any)?.verification_status === 'verified'
      || ((travProf as any)?.id_verified && (travProf as any)?.phone_verified);

    if (!buddyVerified && !travelerVerified) {
      res.status(403).json({ error: "verification_required", side: "both", message: `${category} bookings require both you and the Buddy to be verified. Please complete identity verification.` });
      return false;
    }
    if (!buddyVerified) {
      res.status(403).json({ error: "verification_required", side: "buddy", message: `${category} bookings require the Buddy to be verified. This Buddy has not completed identity verification.` });
      return false;
    }
    if (!travelerVerified) {
      res.status(403).json({ error: "verification_required", side: "traveler", message: `${category} bookings require your account to be verified. Please complete identity verification to continue.` });
      return false;
    }
  }

  return true;
}

// ── Bookings — Create ──────────────────────────────────────────────────────────

router.post("/rent-a-buddy/appointment-options", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = sc(auth.client);
  if (!(await requireRentBuddyEnabled(db, res))) return;
  const { bookingDate, startTime, timeZone, fold, durationH, ...rest } = req.body ?? {};
  if (
    typeof timeZone !== "string" ||
    !Number.isFinite(durationH) ||
    durationH <= 0 ||
    (fold !== undefined && fold !== 0 && fold !== 1)
  )
    return res.status(400).json({ error: "invalid_appointment" });
  const startsAt = civilAppointment(bookingDate, startTime, timeZone, fold);
  if (!startsAt) return res.status(409).json({ error: "invalid_appointment_time" });
  const start = Date.parse(startsAt) / 1000;
  const parsed = checkoutIntent.safeParse({ ...rest, zone: timeZone, start, end: start + durationH * 3600 });
  if (!parsed.success) return res.status(400).json({ error: "invalid_appointment" });
  try {
    return res.json({ options: await checkoutOptions(db, auth.user.id, parsed.data) });
  } catch {
    return sendError(res, "degraded_unavailable", "Appointment offers could not be read.");
  }
});

const reviewedSettlement = z.object({
  currency: z.literal("USD"), buddyId: z.string().uuid(), serviceMinor: z.number().int().nonnegative().safe(),
  tipMinor: z.number().int().min(0).max(999999999),
  milestones: z.array(z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), label: z.string().trim().min(1).max(120),
    amountMinor: z.number().int().min(0).max(999999999),
  }).strict()).max(32),
}).strict();

router.post("/rent-a-buddy/bookings", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const nowMs = Date.now();
  const serviceClient = sc(auth.client);
  const openKey=req.body?.appointmentProtocol===1 ? req.body.openKey : undefined;
  if (req.body?.appointmentProtocol===1 && (typeof openKey!=="string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(openKey)))
    return res.status(400).json({error:"invalid_appointment_key"});
  const body=req.body ?? {};
  const terms = reviewedSettlement.optional().safeParse(body.settlementTerms);
  if (!terms.success) return res.status(400).json({error:"invalid_settlement_terms"});
  const settlement = terms.data;
  if (settlement && (!openKey || settlement.buddyId !== body.buddyId || settlement.serviceMinor !== body.reviewedTotalMinor ||
      (body.paymentMode ?? "full_in_app") !== "full_in_app" || (settlement.milestones.length > 0 &&
      ((!body.packageId && !body.marketOffer) || new Set(settlement.milestones.map(m => m.id)).size !== settlement.milestones.length ||
        settlement.milestones.reduce((sum,m) => sum+m.amountMinor,0) !== settlement.serviceMinor)))) {
    return res.status(400).json({error:"invalid_settlement_terms"});
  }
  const openDigest=openKey ? createHash("sha256").update(JSON.stringify([body.buddyId,body.packageId,body.termsDigest,body.placeId,
    body.bookingDate,body.startTime,body.durationH,body.groupSize,body.category,body.city,body.meetupLocation,
    body.timeZone,body.fold,body.reviewedTotalMinor,body.paymentMode,body.tripId,body.notes,!!body.is_test_booking,body.replaces?.offerId,
    body.replaces?.quoteVersion,body.replaces?.generation,...(body.lateRescue ? [body.lateRescue.offerId,body.lateRescue.revision] : []),...(body.marketOffer ? [body.marketOffer.id,body.marketOffer.version] : []),...(settlement ? [settlement] : [])])).digest("hex") : null;
  const replayOpen=async()=>{
    const previous=await serviceClient.from("rent_buddy_bookings").select("*").eq("traveler_id",user.id).eq("rab_open_key",openKey).maybeSingle();
    if(previous.error) { sendError(res,"degraded_unavailable","The appointment receipt could not be read."); return true; }
    if(!previous.data) return false;
    if(previous.data.rab_open_digest!==openDigest) res.status(409).json({error:"action_key_conflict"});
    else res.json({booking:mapBooking(previous.data),replayed:true,...await keepSafeReturnChoice(serviceClient,req.log,previous.data.id,user.id,body.safeReturnEnabled)});
    return true;
  };
  if(openKey && await replayOpen()) return;
  let initialFence=null;
  if (openKey) {
    if (typeof body.buddyId!=="string" || !UUID_RE.test(body.buddyId)) return res.status(400).json({error:"invalid_appointment"});
    const fence=await serviceClient.rpc("rab_read_party_fence",{p_viewer:user.id,p_buddy:body.buddyId});
    if(fence.error || !fence.data) return sendError(res,"degraded_unavailable","Appointment eligibility could not be checked.");
    initialFence=fence.data;
  }

  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  // KYC gate (audit P1 item 8): no working identity verification means no new
  // bookings between strangers. Fails closed and is independent of the
  // launch-control config below, which is admin-editable.
  if (!await requireBookingKyc(serviceClient, res, MARKET_DECIDED_LATER)) return; // identity half now; coverage for the service country below (P-1)

  // Emergency flags: honor BOTH admin kill-switch names (FL-06 — `disable_rab_bookings`
  // was an orphan with no reader, so that admin toggle was a silent no-op). Fail-CLOSED on DB error.
  if (await isKillSwitchEngaged(serviceClient, 'disable_rent_buddy_booking')
      || await isKillSwitchEngaged(serviceClient, 'disable_rab_bookings')) {
    return res.status(404).json({ error: 'feature_disabled', gate: await engagedRabBookingKillSwitch(serviceClient), message: 'Rent-a-Buddy bookings are temporarily disabled' });
  } if (body.groupSize !== undefined && !isGroupSize(body.groupSize)) return sendError(res, "invalid_payload", NO_PARTY_SIZE); // before it is compared with a limit

  const rolloutAccess = await checkRentBuddyAccess({
    sc: serviceClient, userId: user.id,
    city: req.body?.city, category: req.body?.category,
    action: "book",
    groupSize: req.body?.groupSize,
    paymentMode: req.body?.paymentMode ?? "full_in_app",
    meetupType: req.body?.meetupLocation?.type,
  });
  if (!rolloutAccess.allowed) {
    return res.status(rolloutAccess.httpStatus).json({ error: rolloutAccess.code, message: rolloutAccess.message });
  }

  // Test booking guard — only admins can create test bookings
  if (req.body?.is_test_booking) {
    // The role and the state of the account, read together by the shared
    // predicate (lib/requireAdmin.ts): a deleted, deactivated or
    // pending-deletion administrator is refused, and one whose account cannot
    // be read gets the 503 of the error handler.
    //
    const callerIsAdmin = await isAdmin(serviceClient, user.id, ["admin", "owner"]);
    if (!callerIsAdmin) {
      return res.status(403).json({
        error: "forbidden",
        message: "Only admins can create test bookings.",
      });
    }
  }

  const limits = await getUserLimits(serviceClient, user.id);
  if (limits?.rent_buddy_disabled || limits?.traveler_booking_disabled) {
    return res.status(403).json({
      error: "access_limited",
      message: "Rent a Buddy access is limited while your account is under review.",
    });
  }

  const {
    buddyId, packageId, tripId, bookingDate, startTime,
    durationH: askedLength, groupSize = 1, city, meetupLocation, category, notes,
    paymentMode = "full_in_app",
  } = req.body ?? {}, durationH = storedHours(askedLength); // it is compared, priced and stored as this
  // NOTE: `countryCode` is intentionally NOT read from the request body. The
  // service country is derived server-side from the buddy being booked (below),
  // so a client cannot assert a false country to dodge that country's controls.

  if (!buddyId || !bookingDate || !askedLength || !city || !category) {
    return res.status(400).json({ error: "invalid_payload", message: "buddyId, bookingDate, durationH, city, category are required." });
  } if (!isLength(askedLength)) return res.status(400).json({ error: "invalid_payload", message: NO_LENGTH }); if ((placeIn(meetupLocation)?.length ?? 0) > LONGEST_PLACE) return res.status(400).json({ error: "invalid_appointment", message: `The meeting place can have ${LONGEST_PLACE} characters at most.` });

  // What this account may book: its ways to pay, nightlife, and the longest
  // booking. The same function holds for a change of a booking that is made
  // (changeMayBeMade, at the foot of this file). It answers null, or why not
  // in words for the owner of the account. The first limit that is passed is
  // the one that is named.
  const beyondLimits = travelerLimitRefusal(limits, {
    category,
    durationH,
    paymentMode,
  });
  if (beyondLimits) {
    return res.status(403).json({
      error: "access_limited",
      message: beyondLimits,
    });
  }

  const { data: buddyProfile } = await serviceClient
    .from("rent_buddy_profiles")
    .select("*")
    .eq("id", buddyId)
    .maybeSingle();

  if (!buddyProfile) return res.status(404).json({ error: "not_found", message: "Buddy not found." });

  if (buddyProfile.status !== "active" || buddyProfile.admin_status !== "active") {
    return res.status(400).json({ error: "buddy_unavailable", message: "This Buddy is not accepting bookings." });
  }

  let marketTerms=null;
  if(body.marketOffer!==undefined){
    const proposal=body.marketOffer;
    if(!openKey || !proposal || !UUID_RE.test(String(proposal.id)) || !/^[a-f0-9]{64}$/.test(String(proposal.version))
        || packageId || body.replaces || body.lateRescue || body.layoverSessionId)
      return res.status(400).json({error:"invalid_market_offer"});
    try {
      const current=await readMarketOffer(serviceClient,user.id,proposal.id);
      if(!current || current.version!==proposal.version || current.terms.buddy!==buddyId || current.terms.city!==city ||
        current.terms.category!==category || current.terms.paymentMode!==paymentMode)
        return res.status(409).json({error:"market_offer_changed"});
      marketTerms=current.terms;
    }catch {return sendError(res,"degraded_unavailable","The proposal could not be checked.");}
    const access=await checkRentBuddyAccess({sc:serviceClient,userId:user.id,city,category,action:"offer-accept"});
    if(!access.allowed)return res.status(access.httpStatus).json({error:access.code,message:access.message});
  }
  const buddyUserId = (buddyProfile as any).user_id;

  // Service country is derived from the buddy's registered location — the buddy
  // IS the selected service, so their profile is the authoritative source. This
  // value (never the client body) both drives the gate and is snapshotted onto
  // the booking below so later buddy-location edits can't change the rules that
  // applied at creation time.
  const serviceCountry = marketTerms?.country ?? deriveServiceCountry(buddyProfile); if (!await requireBookingKyc(serviceClient, res, serviceCountry)) return; let layoverContext: LayoverBuddyBookingContext | null = null; if (category === 'layover' || req.body?.layoverSessionId) { if (category !== 'layover') return res.status(400).json({ error: 'layover_specialist_required' }); if (typeof meetupLocation !== 'string' || !meetupLocation.trim() || isPrivatePlace(meetupLocation, 'layover')) return res.status(400).json({ error: 'layover_public_meetup_required' }); const prepared = await prepareLayoverBuddyBooking(serviceClient, { userId: user.id, sessionId: req.body?.layoverSessionId, buddy: buddyProfile, bookingDate, startTime, durationH }); if (!prepared.ok) return res.status(prepared.status).json({ error: prepared.reason }); layoverContext = prepared; }

  // Launch controls (age/DOB/ID/phone), blocks, self-booking, nightlife
  // category-approval + admin-approval + public-meetup, and high-risk two-sided
  // verification — the shared creation-gate stack. Kill-switch, rollout and
  // account-limits were already run at the top of this handler, so they are not
  // re-applied here (applyKillSwitch/applyRollout/applyLimits = false).
  if (!await enforceBookingCreationGates({
    sc: serviceClient, res, userId: user.id, buddyProfile,
    city, countryCode: serviceCountry, category, meetupLocation, paymentMode, groupSize, layoverContext,
  })) return;

  // New Buddy restrictions
  //
  // SILENT GATE — FAIL DIRECTION: RESTRICTIVE BRANCH ALWAYS TAKEN.
  // `new_buddy_public_only` is `boolean DEFAULT true NOT NULL` and
  // `new_buddy_max_hours` is `integer DEFAULT 2 NOT NULL`; NEITHER has a writer
  // in src/, in a migration, or in a trigger (only the dev seed script sets
  // them). `buddy_level` DOES have two writers — PATCH /admin/buddies/:id/level
  // and POST /admin/profiles/:id/city-ambassador — and neither touches these
  // columns, so promoting a buddy to elite or city_ambassador does not lift
  // anything: EVERY buddy on the platform is permanently inside this branch and
  // permanently capped at 2 hours per booking.
  //
  // Left in place, not relaxed. Denial is the safe direction, and the promotion
  // rule ("which level clears which restriction") is a product decision this
  // change is not entitled to invent. Two consequences worth knowing:
  //   • rentABuddy.ts's `publicMeetupOnly` search filter
  //     (`.eq("new_buddy_public_only", true)`) matches everyone and so filters
  //     nothing; and
  //   • CompatibilityScoreService's `publicOnly` exclusion is a no-op for the
  //     same reason. What protects the traveller is enforceBookingCreationGates
  //     above, which refuses a private meeting place; here only `city` is read.
  // src/test/rentBuddyWriterlessGateDirection.test.ts pins both directions.
  if (buddyProfile.new_buddy_public_only) {
    if (isPrivatePlace(city)) {
      return res.status(400).json({
        error: "invalid_location",
        message: "First meetup must be at a public location (hotel lobby, airport, coffee shop, landmark, etc.). Private rooms and private homes are not allowed.",
      });
    }

    const approvals: Record<string, boolean> = buddyProfile.category_approvals ?? {};
    if ((category === "nightlife" || category === "group") && !approvals[category]) {
      return res.status(403).json({ error: "category_not_approved", message: `This Buddy is not approved for ${category} bookings yet.` });
    }

    if (durationH > buddyProfile.new_buddy_max_hours) {
      return res.status(400).json({ error: "duration_exceeded", message: `New Buddies can accept a maximum of ${buddyProfile.new_buddy_max_hours} hours per booking.` });
    }
  }

  // A package selection is a different price agreement from an hourly booking.
  // Use the catalog owned by this Buddy and compare the terms the traveler saw.
  let packagePriceUsd: number | undefined;
  if (packageId != null) {
    const access = await checkRentBuddyAccess({
      sc: serviceClient, userId: user.id, city: buddyProfile.city, category,
      action: "package-book", groupSize,
    });
    if (!access.allowed) return res.status(access.httpStatus).json({ error: access.code, message: access.message });
    const { data: pkg, error } = await serviceClient.from("rent_buddy_packages")
      .select("id, category, duration_h, max_group, price_usd")
      .eq("id", packageId).eq("buddy_id", buddyId)
      .eq("is_active", true).eq("admin_review_status", "approved").maybeSingle();
    if (error) return sendError(res, "degraded_unavailable", "Package details could not be read.");
    if (!pkg || pkg.category !== category || Number(pkg.duration_h) !== durationH ||
        city !== buddyProfile.city || layoverContext) {
      return res.status(409).json({ error: "booking_terms_changed" });
    }
    if (!Number.isSafeInteger(groupSize) || groupSize < 1 || groupSize > (pkg.max_group ?? 1) ||
        groupSize > buddyProfile.max_group_size || (groupSize > 1 && !buddyProfile.group_approved)) {
      return res.status(400).json({ error: "invalid_group_size" });
    }
    packagePriceUsd = Number(pkg.price_usd);
    if (pkg.price_usd == null || !Number.isFinite(packagePriceUsd) || packagePriceUsd < 0) {
      return sendError(res, "degraded_unavailable", "Package pricing is unavailable.");
    }
  }

  // Policy scan on traveler notes
  if (notes) {
    const matches = await scanForPolicyViolations({
      sc: serviceClient, text: notes, sourceType: "booking_note", flaggedUserId: user.id,
    });
    await applyPolicySeverity({ sc: serviceClient, userId: user.id, matches });
    const isBlockable = matches.some((m) => m.severity === "critical" || m.severity === "high");
    if (isBlockable) {
      return res.status(400).json({
        error: "policy_violation",
        message: "Your booking note contains content that violates Rent a Buddy policy. Please review our policy and try again.",
      });
    }
  }

  const rateUsd = buddyProfile.hourly_rate_usd ? Number(buddyProfile.hourly_rate_usd) : 0;
  const totalUsd = marketTerms ? marketTerms.totalMinor/100 : packagePriceUsd ?? Math.round(rateUsd * durationH * 100) / 100;
  const reviewedMinor = req.body?.reviewedTotalMinor;
  if ((packageId != null || reviewedMinor !== undefined) &&
      (!Number.isSafeInteger(reviewedMinor) || reviewedMinor !== Math.round(totalUsd * 100))) {
    return res.status(409).json({ error: "booking_terms_changed" });
  }
  // NO DEPOSIT. Owner decision 2026-10-04; the reasoning and the list of what
  // was deleted are in services/rentBuddy/PricingService.ts' header. This line
  // used to hold a hard-coded deposit fraction of the total that ignored every
  // deposit_percent column in the schema. The split is now computed in the one
  // place that computes it for every booking-creation path.
  const { depositUsd, cashBalanceUsd } = splitBookingPayment(
    totalUsd,
    paymentMode === "deposit_plus_cash" ? "none" : "full",
  );

  // Availability exception / vacation-mode block — check before insert
  const blockingException = await findBlockingAvailabilityException(serviceClient, buddyId, bookingDate);
  if (blockingException) {
    return sendBuddyUnavailable(res, blockingException.exception_type);
  }

  // Trips §7.3 (census-trips TR133): a booking placed on a trip is judged
  // against the trip's freedom windows — the same windows Compass and Saved
  // Ideas consume — never against a second idea of free time computed here.
  // A slot that runs into a commitment is refused with the commitment named.
  // Windows that cannot be read (the operational-projections gate is closed
  // on every deployment today; or the traveller is not on that trip) let the
  // booking through, and the response says they were not consulted.
  let tripFit: SlotFit | null = null;
  const exactStart = req.body.appointmentProtocol === 1
    ? civilAppointment(bookingDate, startTime, req.body.timeZone, req.body.fold)
    : null;
  if (req.body.appointmentProtocol === 1) {
    if (!exactStart) return res.status(409).json({ error: "invalid_appointment_time" });
    if (tripId != null && (typeof tripId !== "string" || !UUID_RE.test(tripId)))
      return res.status(400).json({ error: "invalid_appointment" });
  }
  if (typeof tripId === "string" && UUID_RE.test(tripId)) {
    tripFit = await readSlotFit(serviceClient, {
      tripId, viewerId: user.id, date: String(bookingDate),
      startTime: typeof startTime === "string" && startTime.length > 0 ? startTime : null,
      durationHours: Number(durationH),
      appointmentStartsAt: exactStart ?? undefined,
    });
    if (req.body.appointmentProtocol===1 && tripFit.verdict!=="FITS")
      return res.status(409).json({error:"trip_fit_unverified",tripFit});
    if (tripFit.verdict === "CONFLICT") {
      return res.status(409).json({
        error: "trip_time_conflict", reason: tripFit.reason,
        message: `This booking overlaps a commitment on your trip: ${tripFit.info}.`,
        tripFit,
      });
    }
  }

  let appointment: { digest: string; proof: NonNullable<Awaited<ReturnType<typeof appointmentProof>>> } | undefined;
  if (req.body?.appointmentProtocol === 1) {
    const zone = req.body.timeZone;
    const fold = req.body.fold;
    if (typeof zone !== "string" || (fold !== undefined && fold !== 0 && fold !== 1) ||
        typeof meetupLocation !== "string" || !meetupLocation.trim() || meetupLocation.length > 400 ||
        !Number.isSafeInteger(reviewedMinor) || layoverContext || !Number.isSafeInteger(groupSize) || groupSize < 1 ||
        !Number.isFinite(askedLength) || durationH <= 0 || !Number.isInteger(askedLength*10)) {
      return res.status(400).json({ error: "invalid_appointment" });
    }
    const startsAt = exactStart;
    if (!startsAt || Date.parse(startsAt)/1000 < Math.floor(nowMs/1000)) return res.status(409).json({ error: "invalid_appointment_time" });
    const digest = req.body.termsDigest;
    if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) return res.status(400).json({ error: "invalid_appointment" });
    const proof = await appointmentProof(serviceClient,user.id,digest,buddyId);
    if (!proof || proof.sourceVersion !== req.body.sourceVersion || proof.zone !== zone || proof.meetingLabel !== meetupLocation.trim() ||
        proof.terms.market !== city || proof.terms.service !== category || proof.terms.party !== groupSize ||
        proof.terms.place_id !== req.body.placeId || proof.terms.start !== Date.parse(startsAt)/1000 ||
        proof.terms.end-proof.terms.start !== durationH*3600 || proof.terms.currency !== "USD" ||
        proof.match.quoteMinor !== reviewedMinor) return res.status(409).json({ error: "inventory_refresh_required" });
    appointment = { digest, proof };
  }

  const rescue=req.body?.lateRescue;
  if (rescue!==undefined) {
    if (req.body.appointmentProtocol!==1 || req.body.replaces || !rescue || !UUID_RE.test(String(rescue.offerId)) ||
      !Number.isSafeInteger(rescue.revision) || rescue.revision<1) return res.status(400).json({error:"invalid_appointment"});
  }
  const replaces = req.body?.replaces;
  if (replaces !== undefined) {
    if (req.body.appointmentProtocol !== 1 || !replaces || typeof replaces.offerId !== "string" ||
        !UUID_RE.test(replaces.offerId) || !Number.isSafeInteger(replaces.quoteVersion) || !Number.isSafeInteger(replaces.generation))
      return res.status(400).json({error:"invalid_appointment"});
    const {data: prior,error} = await serviceClient.from("rent_buddy_bookings").select("id")
      .eq("id",replaces.offerId).eq("traveler_id",user.id).maybeSingle();
    if (error) return sendError(res,"degraded_unavailable","The original offer could not be checked.");
    if (!prior) return res.status(404).json({error:"not_found"});
  }

  const bookingPayload = {
    // Both booking paths share the validated appointment, replacement and payment fields.
      buddy_id: buddyId, traveler_id: user.id,
      package_id: packageId ?? null,
      ...(appointment ? {
        rab_open_key: openKey, rab_open_digest: openDigest, rab_party_fence: initialFence, rab_quote_version: 1,
        rab_meeting_label: appointment.proof.meetingLabel, rab_zone: appointment.proof.zone, rab_starts_at: exactStart,
        rab_terms_digest: appointment.digest, rab_source_version: appointment.proof.sourceVersion,
        rab_proof_expires: appointment.proof.validUntil, rab_provider_version: appointment.proof.providerVersion,
      } : {}),
      ...(rescue !== undefined ? { rab_rescue_of: rescue.offerId, rab_rescue_revision: rescue.revision } : {}),
      ...(replaces !== undefined ? { rab_supersedes: replaces.offerId, rab_expected_quote: replaces.quoteVersion, rab_expected_generation: replaces.generation } : {}),
      ...(openKey && paymentMode === "full_in_app" ? {rab_settlement_terms:settlement ?? {
        currency:"USD", buddyId, serviceMinor:reviewedMinor, tipMinor:0, milestones:[],
      }} : {}),
      ...(marketTerms ? {offer_id:marketTerms.offer,request_id:marketTerms.request,rab_market_offer_terms:marketTerms} : {}),
      ...(reviewedMinor !== undefined ? { reviewed_total_minor: reviewedMinor } : {}),
      ...(packagePriceUsd !== undefined ? { pricing_type: "package" } : {}),
      trip_id: tripId ?? null,
      booking_date: bookingDate, start_time: startTime ?? null,
      duration_h: durationH, group_size: groupSize,
      city, country_code: serviceCountry, category,
      notes: layoverContext ? layoverNotes(placeIn(meetupLocation), notes) : notes ?? null,
      payment_mode: paymentMode,
      total_usd: totalUsd, deposit_usd: depositUsd, cash_balance_usd: cashBalanceUsd,
      is_test_booking: !!(req.body?.is_test_booking),
      expires_at: new Date(nowMs + 48 * 3600 * 1000).toISOString(),
      status: "requested",
      safety_status: "normal",
      route_plan: [], updated_at: new Date(nowMs).toISOString(),
    };
  const create = async () => layoverContext
    ? await createLayoverBuddyBooking(serviceClient, layoverContext, bookingPayload)
    : await insertWithPlace(req.body.appointmentProtocol === 1 ? null : placeIn(meetupLocation), (place) =>
        serviceClient.from("rent_buddy_bookings").insert({
          ...bookingPayload,
          ...(place.rab_meeting_label !== undefined ? { rab_meeting_label: place.rab_meeting_label } : {}),
        }).select().maybeSingle());
  let { data: booking, error } = await create();
  if (replaces && error?.message === "prior_payment_reconciliation_required" && await endAttemptsOwedBefore(serviceClient, user.id, replaces.offerId)) ({ data: booking, error } = await create());
  if (openKey && (error?.code==="23505" || error?.message==="prior_payment_reconciliation_required") && await replayOpen()) return;
  if(marketTerms && (error?.message==="market_offer_changed" || error?.code==="23505"))return res.status(409).json({error:"market_offer_changed"});
  if (replaces && error?.code === "23505") {
    const {data:successor,error:successorError} = await serviceClient.from("rent_buddy_bookings").select("*")
      .eq("traveler_id",user.id).eq("rab_supersedes",replaces.offerId).maybeSingle();
    if (successorError) return sendError(res, "degraded_unavailable", "The replacement receipt could not be checked.");
    if (successor && (!settlement && !successor.rab_settlement_terms || successor.rab_open_digest===openDigest) && successor.buddy_id===buddyId && successor.rab_terms_digest===appointment?.digest &&
        successor.reviewed_total_minor===reviewedMinor && successor.package_id===(packageId ?? null) &&
        successor.rab_expected_quote===replaces.quoteVersion && successor.rab_expected_generation===replaces.generation)
      return res.json({booking:mapBooking(successor),replayed:true,...await keepSafeReturnChoice(serviceClient,req.log,successor.id,user.id,body.safeReturnEnabled)});
    return res.status(409).json({error:"offer_already_replaced"});
  }
  if (error?.message==="rescue_changed" || error?.message==="booking_party_unavailable" || error?.message==="party_eligibility_changed" || error?.message==="cannot_reissue_quote" || error?.message==="appointment_review_required" || error?.message==="prior_payment_reconciliation_required") return res.status(409).json({error:error.message});
  // Recheck catalog terms under a database lock at insert.
  if (error?.code === "P0001" && error.message === "inventory_refresh_required") return res.status(409).json({error:error.message});
  if (error?.code === "P0001" && error.message === "booking_terms_changed") {
    return res.status(409).json({ error: "booking_terms_changed" });
  }
  // The private binding is never included in the booking wire response.

  if (error) return sendError(res, "db_error", error.message); const safeReturn = await keepSafeReturnChoice(serviceClient, req.log, (booking as any)?.id, user.id, body.safeReturnEnabled);

  if (booking) {
    // Estimated earnings-ledger row. GET /rent-a-buddy/me/earnings/ledger reads
    // this table and nothing else, and the writer was module-private inside
    // rentABuddyMarketplace.ts — so the CANONICAL booking route never wrote one
    // and a buddy booked the ordinary way saw a permanently empty ledger.
    // Best-effort: the booking is already committed.
    await createEarningsLedgerEntry(serviceClient, booking, buddyId).catch(() => {});

    recordBookingEvent(serviceClient, req.log, {
      booking_id: (booking as any).id,
      actor_user_id: user.id,
      event: "request_created",
      from_status: null,
      to_status: "requested",
      metadata: { city, category, durationH },
    });
    await notifyBookingParty(getServiceClient(), buddyUserId, "rent_buddy.booking_requested", (booking as any).id);
  }

  return res.status(201).json({ booking: mapBooking(booking), policyText: POLICY_TEXT, ...safeReturn, ...(tripFit ? { tripFit } : {}) });
});

router.get("/rent-a-buddy/bookings", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data, error } = await serviceClient
    .from("rent_buddy_bookings")
    .select("*")
    .eq("traveler_id", auth.user.id)
    .order("created_at", { ascending: false });
  if (error) return sendError(res, "db_error", error.message); // never "no bookings": the app looks here for one whose reply was lost
  return res.json({ bookings: (data ?? []).map(mapBooking) });
});
import { sendDueCancellations } from '../lib/rentBuddyEndingNotices.js'; import { canStillRemind, keepSafeReturnChoice, mayChangeTo, readSafeReturnChoice } from '../lib/rentBuddySafeReturn.js'; import { LONGEST_PLACE, insertWithPlace, isPrivatePlace, layoverNotes, otherPlace, placeChange, placeIn, placeOf } from '../lib/rentBuddyMeetingPlace.js';
import { cancellationPreview, cancelReviewedBooking, reviewedCancellationEnabled } from '../services/payments/bookingPayments/reviewedCancellation.js';
router.get("/rent-a-buddy/bookings/:bookingId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { data } = await serviceClient
    .from("rent_buddy_bookings")
    .select("*")
    .eq("id", bookingId)
    .maybeSingle();

  if (!data) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, data, auth.user.id, res);
  if (!party) return;

  // Strip private fields: traveler details hidden from buddy until booking is confirmed;
  // buddy details stripped if not confirmed (first meetup/pending)
  const isConfirmed = ["confirmed", "scheduled", "in_progress", "completed"].includes((data as any).status);
  let pilotFeedbackEligible=false; const cancelledPayment = party.isTraveler ? await cancelledBookingPayment(serviceClient, data) : null, moneyBack = await cancelledBookingMoneyBack(serviceClient, data, cancelledPayment); // the payer's own
  if(party.isTraveler&&data.status==="completed"&&data.rab_quote_version){
    const pilot=await serviceClient.from("rab_trial_booking_outcomes").select("booking_id").eq("booking_id",data.id).eq("traveler_id",auth.user.id).limit(1);
    pilotFeedbackEligible=!pilot.error&&!!pilot.data?.length;
  }
  const cancelTerms = party.isTraveler && reviewedCancellationEnabled() && CANCELLABLE_STATUSES.includes(data.status)
    ? await cancellationPreview(serviceClient, bookingId, auth.user.id) : undefined;
  return res.json({
    booking: { ...mapBooking(stripTravelerPrivateFields(data)), ...(cancelTerms ? { cancelTerms } : {}), viewerIsTraveler: party.isTraveler, ...(party.isTraveler ? { ...await readSafeReturnChoice(serviceClient, req.log, bookingId, auth.user.id), safeReturnToCome: canStillRemind(data) } : {}), meetingCardViewerId:auth.user.id,pilotFeedbackEligible, ...(cancelledPayment ? { cancelledPayment } : {}), ...(moneyBack ? { moneyBack } : {}) },
    buddyPrivateVisible: isConfirmed,
    policyText: POLICY_TEXT,
  });
});

// ── Bookings — Payment ────────────────────────────────────────────────────────

router.post("/rent-a-buddy/bookings/:bookingId/pay-deposit", async (req, res) => {
  // Payment module not yet implemented. Return 503 so no booking is ever
  // marked "paid" and no false milestone notification is sent to the traveler.
  return res.status(503).json({
    error: "payment_not_available",
    payment_stub: true,
    message: "In-app payment is not yet available. Payment arrangements are agreed directly with your Buddy after booking confirmation — no charge is made through the app.",
  });
});

router.post("/rent-a-buddy/bookings/:bookingId/pay-full", async (req, res) => {
  // Payment module not yet implemented. Return 503 so no booking is ever
  // marked "paid" and no false milestone notification is sent to the traveler.
  return res.status(503).json({
    error: "payment_not_available",
    payment_stub: true,
    message: "In-app payment is not yet available. Payment arrangements are agreed directly with your Buddy after booking confirmation — no charge is made through the app.",
  });
});

// ── Bookings — Cancel ─────────────────────────────────────────────────────────

router.post("/rent-a-buddy/bookings/:bookingId/cancel", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("*")
    .eq("id", bookingId)
    .maybeSingle();

  if (!booking) return res.status(404).json({ error: "not_found" });

  const b = booking as any;
  // Resolve the buddy's user_id so both traveler and buddy can cancel
  const { data: buddyProfForCancel } = await serviceClient
    .from("rent_buddy_profiles")
    .select("user_id")
    .eq("id", b.buddy_id)
    .maybeSingle();
  const buddyUserIdForCancel: string = (buddyProfForCancel as any)?.user_id ?? "";
  const isTravelerCancel = b.traveler_id === auth.user.id;
  const isBuddyCancel   = !!buddyUserIdForCancel && buddyUserIdForCancel === auth.user.id;
  if (!isTravelerCancel && !isBuddyCancel) {
    return res.status(403).json({ error: "forbidden" });
  }

  if (isBuddyCancel && b.rab_quote_version != null) return res.status(409).json({error:"appointment_action_required"});

  // Was ["pending","confirmed","scheduled"] — omitting "requested", which is what
  // the canonical route writes, so the booking the normal flow creates could not
  // be cancelled by either party until the buddy accepted it.
  const cancellableStatuses = CANCELLABLE_STATUSES;
  if (!cancellableStatuses.includes(b.status)) { if (await doneBefore(serviceClient, bookingId, auth.user.id, isTravelerCancel ? "cancelled_by_traveler" : "cancelled_by_buddy")) return res.json(await cancelledAnswer(serviceClient, b, isTravelerCancel));
    return res.status(409).json({
      error: "invalid_transition",
      message: `Cannot cancel a booking in status '${b.status}'. Only pending or confirmed bookings can be cancelled.`,
      currentStatus: b.status,
    });
  }

  // Older phones sent reason. An explicit cancellation_reason, even null, wins.
  const rawReason = req.body?.cancellation_reason === undefined ? req.body?.reason : req.body.cancellation_reason;
  const cancellation_reason = typeof rawReason === 'string' ? rawReason.trim() || null : null;
  const cancelStatus = isTravelerCancel ? "cancelled_by_traveler" : "cancelled_by_buddy";
  const now = new Date();
  const bookingDt = new Date(b.rab_starts_at ?? `${b.booking_date}T${b.start_time ?? "12:00"}Z`);
  const hoursUntil = (bookingDt.getTime() - now.getTime()) / 3600000;
  const trustEventType = isTravelerCancel
    ? (hoursUntil < 2 ? "rent_buddy_late_cancel" : "rent_buddy_abandoned_booking")
    : "rent_buddy_buddy_cancel";

  // ── COMPARE-AND-SET, so cancel_count counts cancellations, not requests ────
  //
  // THE DEFECT. This was `.update({…}).eq("id", bookingId)` with no status
  // predicate, no `.select()` and no error check, and everything below it — the
  // booking event, the buddy's cancel_count, the Trust penalty, the 200 — was
  // driven by the `cancellableStatuses.includes(b.status)` READ taken above
  // rather than by what this write actually did. That is the same shape as the
  // sweeper defect: a counter moved by a READ SET instead of by the write's
  // affected rows.
  //
  // Concurrent callers can both read scheduled. Only the winner should
  // record an event or change reliability counters.
  // Re-asserting the cancellable statuses inside the same statement makes the
  // check and the write inseparable; `.select("id")` makes it RETURNING so zero
  // rows is visible. Zero rows means somebody else moved the booking first, so
  // this request cancelled nothing and must not be counted as a cancellation.
  const reviewed = reviewedCancellationEnabled();
  if (isTravelerCancel && (reviewed || req.body?.cancelTerms !== undefined)) {
    if (!reviewed) return res.status(409).json({ error: 'terms_changed' });
    const outcome = await cancelReviewedBooking(serviceClient, bookingId, auth.user.id, req.body?.cancelTerms, cancellation_reason);
    if (outcome !== 'cancelled') { if (outcome === 'invalid_transition' && await doneBefore(serviceClient, bookingId, auth.user.id, cancelStatus)) return res.json(await cancelledAnswer(serviceClient, b, true));
      return res.status(outcome === 'forbidden' ? 403 : outcome === 'cancel_unconfirmed' ? 503 : 409).json({ error: outcome });
    }
  } else {
    const { data: cancelledRows, error: cancelErr } = await serviceClient
      .from("rent_buddy_bookings")
      .update({
        status: cancelStatus,
        cancelled_at: now.toISOString(),
        cancellation_reason: cancellation_reason ?? null,
        updated_at: now.toISOString(),
      })
      .eq("id", bookingId)
      .in("status", [...cancellableStatuses])
      .select("id");

    if (cancelErr) {
      req.log?.error?.({ err: cancelErr, bookingId }, "cancel: booking update failed");
      return res.status(500).json({ error: "update_failed", message: "The booking could not be cancelled." });
    }
    if (affectedRows(cancelledRows) === 0) { if (await doneBefore(serviceClient, bookingId, auth.user.id, cancelStatus)) return res.json(await cancelledAnswer(serviceClient, b, isTravelerCancel));
      return res.status(409).json({
        error: "invalid_transition",
        message: "The booking changed state before this cancellation was applied. Refresh and try again.",
      });
    }
  }

  const stopped = stopPaymentsOf(serviceClient, [bookingId]);
  const queued = reviewed && isTravelerCancel;
  // The reviewed RPC writes the audit event under the booking lock.
  if (!queued) recordBookingEvent(serviceClient, req.log, { // asked at once, and the payer's answer waits for it below
    booking_id: bookingId, actor_user_id: auth.user.id, event: cancelStatus,
    from_status: b.status, to_status: cancelStatus,
    metadata: { hoursUntil: Math.round(hoursUntil * 10) / 10, cancellation_reason: cancellation_reason ?? null },
  });

  // Buddy-initiated cancellations count against the buddy's reliability. Reached
  // only when the compare-and-set above actually moved this booking.
  if (isBuddyCancel) {
    await adjustBuddyCounter(serviceClient, b.buddy_id, "cancel_count", 1);
  }

  void recordTrustEvent(serviceClient, {
    userId: auth.user.id,
    eventType: trustEventType,
    category: "communication",
    delta: hoursUntil < 2 ? -5 : -2,
    severity: "minor",
    sourceType: "booking",
    sourceId: bookingId,
  });

  if (queued) {
    // The scheduler can recover even if the request never gets this far.
    void sendDueCancellations(serviceClient, bookingId).catch(err =>
      req.log.warn({ err, bookingId }, "Cancellation delivery will retry"));
  } else {
    void emitBookingMilestone(serviceClient, bookingId, auth.user.id, "rent_buddy_cancelled", "Booking cancelled.");
    void emitBookingCard(serviceClient, bookingId, auth.user.id, "cancelled");

    // Notify the other party
    const notifyUserId = isTravelerCancel ? buddyUserIdForCancel : b.traveler_id as string;
    const notifyEvent  = isTravelerCancel ? "rent_buddy.booking_cancelled_by_traveler" : "rent_buddy.booking_cancelled_by_buddy";
    if (notifyUserId) {
      await notifyBookingParty(getServiceClient(), notifyUserId, notifyEvent, bookingId);
    }
  }
  // Calls policy: an active call on this booking's thread deliberately rides
  // out the cancellation (we do NOT terminate the call session here). Only
  // the next call START is denied (rab_context_ineligible) once this booking
  // leaves the call-eligible statuses. See lib/calls/callGatewayAdapter.ts.

  // Invalidate compass cache before response so caller sees fresh active_booking state
  await invalidateCompassCache(getServiceClient(), auth.user.id, "booking_cancel");
  if (isTravelerCancel) await stopped; // read after the cancellation; only the payer hears it
  return res.json(await cancelledAnswer(serviceClient, b, isTravelerCancel));
});

// ── Bookings — Buddy lifecycle (accept / decline / start / complete) ───────────

router.route("/rent-a-buddy/rescue-alerts").get(rescueInbox).post(rescueInbox);
async function rescueInbox(req: Request,res: Response) {
  const auth=await requireUser(req,res);
  if(!auth)return;
  const input=req.body;
  if(req.method==="POST" && (!UUID_RE.test(String(input?.offer)) || !/^[a-f0-9]{64}$/.test(String(input?.proof)) || typeof input?.accept!=="boolean"))
    return res.status(400).json({error:"invalid_payload"}); if(req.method==="POST" && input.accept && !await requireRentBuddyEnabled(sc(auth.client),res))return; // to say no goes on
  const {data,error}=await sc(auth.client).rpc("rab_rescue_inbox",{p_actor:auth.user.id,p_offer:req.method==="POST"?input.offer:null,
    p_proof:req.method==="POST"?input.proof:null,accept:req.method==="POST"?input.accept:null});
  if(error)return res.status(error.message==="rescue_changed"?409:503).json({error:"rescue_unavailable"});
  return res.set("Cache-Control","private, no-store").json({alerts:data});
}

router.get("/rent-a-buddy/bookings/:bookingId/late-rescue", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const id = String(req.params.bookingId);
  if (!UUID_RE.test(id)) return res.status(404).json({ error: "not_found" });
  try {
    const db = sc(auth.client);
    const result = await lateRescueView(db, auth.user.id, id);
    if (!result) return res.status(404).json({ error: "not_found" });
    const meetup = await db.rpc("rab_meetup_summary", { p_actor: auth.user.id, p_offer: id });
    if (meetup.error) throw meetup.error;
    res.set("Cache-Control", "private, no-store");
    return res.json({ ...result, meetup: meetup.data });
  } catch {
    return res.status(503).json({ error: "inventory_refresh_required" });
  }
});

router.post("/rent-a-buddy/bookings/:bookingId/late-rescue", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const id = String(req.params.bookingId);
  if (!UUID_RE.test(id)) return res.status(404).json({ error: "not_found" });
  const { action, generation, revision, eta, returnBy } = req.body ?? {};
  if (
    !["report", "close", "withdraw", "shorten","wait","elect"].includes(action) ||
    (action==="wait" && (!Number.isInteger(req.body.minutes) || req.body.minutes<1 || req.body.minutes>1440)) ||
    !Number.isSafeInteger(generation) ||
    generation < 0 ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    (action === "shorten" && (typeof returnBy !== "string" || !Number.isFinite(Date.parse(returnBy)))) ||
    (action === "report" && eta !== null && (typeof eta !== "string" || !Number.isFinite(Date.parse(eta))))
  )
    return res.status(400).json({ error: "invalid_payload" });
  const args = { p_actor: auth.user.id, p_offer: id, p_generation: generation, p_revision: revision };
  const db = sc(auth.client); if (action === "elect" && !await requireRentBuddyEnabled(db, res)) return; // another Buddy is a new meeting; the rest settles this one
  const result =
    action === "elect" ? await db.rpc("rab_elect_replacement",args) : action === "wait" ? await db.rpc("rab_prestart_wait",{...args,minutes:req.body.minutes}) : action === "report"
      ? await db.rpc("rab_report_delay", { ...args, p_eta: eta })
      : action === "shorten"
        ? await db.rpc("rab_shorten_rescue", { ...args, p_return: returnBy })
        : await db.rpc(action === "withdraw" ? "rab_withdraw_unserved" : "rab_close_late_rescue", args);
  if (result.error) {
    const reason = result.error.message;
    if (reason === "not_found") return res.status(404).json({ error: reason });
    if (["rescue_changed", "invalid_eta", "rescue_policy_unavailable"].includes(reason))
      return res.status(409).json({ error: reason });
    return res.status(503).json({ error: "rescue_unavailable" });
  }
  void stopPaymentsOf(db, [id]); if (action!=="close") await refreshPrestartSignals(db,id).catch(()=>req.log?.warn("Rescue offer delivery queued for retry"));
  return res.json({ ok: true });
});

function rabDevice(request: {get:(name:string)=>string|undefined}) {
  const device=request.get("x-portava-device-id"), key=request.get("x-rab-device-key");
  if(!device||!UUID_RE.test(device)||!key||!(/^[0-9a-f]{64}$/).test(key)) return null;
  return {p_device:device,p_key:createHash("sha256").update(key).digest("hex")};
}

router.post("/rent-a-buddy/bookings/:bookingId/approach",async(req,res)=>{
  const auth=await requireUser(req,res); if(!auth)return;
  const id=String(req.params.bookingId),{action,data}=req.body??{};
  if(!UUID_RE.test(id)||!["offer","accept","publish","read","stop"].includes(action)||!data||typeof data!=="object"||Array.isArray(data))
    return res.status(400).json({error:"invalid_grant"});
  const validTime=(value:unknown)=>typeof value==="string" && value.length<=40 && Number.isFinite(Date.parse(value));
  const validNumber=(value:unknown,min:number,max:number)=>typeof value==="number" && Number.isFinite(value) && value>=min && value<=max;
  if((action==="offer" && (!UUID_RE.test(String(data.viewer)) || data.purpose!=="meetup" || !validTime(data.expiresAt) ||
      !Number.isInteger(data.staleSeconds) || data.staleSeconds<1 || data.staleSeconds>900 || (data.grant!=null && !UUID_RE.test(String(data.grant))))) ||
    (["stop","accept","publish"].includes(action) && !UUID_RE.test(String(data.grant))) ||
    (action==="publish" && (!validTime(data.measuredAt) || !validNumber(data.latitude,-90,90) || !validNumber(data.longitude,-180,180) ||
      !validNumber(data.accuracy,0,100000) || (data.eta!=null && !validTime(data.eta)))))
    return res.status(400).json({error:"invalid_grant"});
  const device=rabDevice(req);
  if(!device&&action!=="stop")return res.status(409).json({error:"registered_device_required"}); if((action==="offer"||action==="accept")&&!await requireRentBuddyEnabled(sc(auth.client),res))return; // one that runs goes on until its own end, a few minutes later
  const answer=await sc(auth.client).rpc("rab_approach",{p_actor:auth.user.id,...(device??{p_device:null,p_key:null}),p_booking:id,p_action:action,p_data:data}); return planReply(res,answer.error||!answer.data?.expiresAt?answer:{...answer,data:{...answer.data,secondsRemaining:Math.max(0,Math.ceil((Date.parse(answer.data.expiresAt)-Date.now())/1000))}}); // the phone's clock may be wrong
});

router.post("/rent-a-buddy/bookings/:bookingId/rescue-meetup", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const id = String(req.params.bookingId);
  if (!UUID_RE.test(id)) return res.status(404).json({ error: "not_found" });
  const device=rabDevice(req);
  if(!device)return res.status(409).json({error:"registered_device_required"});
  const { generation, revision, seconds, totalMinor, code } = req.body ?? {};
  if (
    ![generation, revision, seconds, totalMinor].every((x) => Number.isSafeInteger(x) && x >= 0) ||
    seconds <= 0 ||
    seconds > 2147483647 ||
    (code !== null && (typeof code !== "string" || !/^[0-9A-F]{12}$/.test(code)))
  )
    return res.status(400).json({ error: "invalid_payload" });
  res.set("Cache-Control", "private, no-store"); if (!await requireRentBuddyEnabled(sc(auth.client), res)) return; // it begins the service, like /start
  const { data, error } = await sc(auth.client).rpc("rab_device_meetup", {
    ...device,p_prepare:req.body?.prepare===true,
    p_actor: auth.user.id,
    p_offer: id,
    p_generation: generation,
    p_revision: revision,
    p_seconds: seconds,
    p_total: totalMinor,
    p_code: code,
  });
  if (error) {
    if (error.message === "not_found") return res.status(404).json({ error: "not_found" });
    return error.code === "P0001"
      ? res.status(409).json({ error: error.message })
      : res.status(503).json({ error: "meetup_unavailable" });
  }
  return data.error ? res.status(409).json({ error: data.error }) : res.json(data);
});

router.get("/rent-a-buddy/bookings/:bookingId/recovery", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = sc(auth.client);
  if (!(await requireRentBuddyEnabled(db, res))) return;
  const offerId = String(req.params.bookingId);
  if (!UUID_RE.test(offerId)) return res.status(404).json({ error: "not_found" });
  try {
    const result = await recoveryOffers(db, auth.user.id, offerId);
    return res.status(result.status).json(result.body);
  } catch {
    return sendError(res, "degraded_unavailable", "Replacement offers could not be read.");
  }
});

async function positiveAppointmentProof(db: ReturnType<typeof sc>, b: any, buddyId: string, res: Response) {
  let currentFence = null;
  let version: number | null = null,
    validUntil: number | null = null,
    providerVersion: number | null = null;

  if (!(await requireRentBuddyEnabled(db, res))) return;
  const fence = await db.rpc("rab_read_party_fence", { p_viewer: b.traveler_id, p_buddy: buddyId });
  if (fence.error || !fence.data)
    return void sendError(res, "degraded_unavailable", "Appointment eligibility could not be checked.");
  currentFence = fence.data;
  const { data: bp, error } = await db
    .from("rent_buddy_profiles")
    .select("*")
    .eq("id", buddyId)
    .maybeSingle();
  if (error || !bp || bp.id !== b.buddy_id) return void res.status(409).json({ error: "buddy_unavailable" });
  if (!(await requireBookingKyc(db, res, b.country_code))) return;
  if (
    !(await enforceBookingCreationGates({
      sc: db,
      res,
      userId: b.traveler_id,
      buddyProfile: bp,
      city: b.city,
      countryCode: b.country_code,
      category: b.category,
      meetupLocation: b.rab_meeting_label,
      paymentMode: b.payment_mode,
      groupSize: b.group_size,
      applyRollout: true,
      applyKillSwitch: true,
      applyLimits: true,
    }))
  )
    return;
  const blockedDay = await findBlockingAvailabilityException(db, buddyId, b.booking_date);
  if (blockedDay) return void sendBuddyUnavailable(res, blockedDay.exception_type);
  if (b.trip_id) {
    const fit = await readSlotFit(db, {
      tripId: b.trip_id,
      viewerId: b.traveler_id,
      date: b.booking_date,
      startTime: b.start_time,
      appointmentStartsAt: b.rab_starts_at,
      durationHours: Number(b.duration_h),
    });
    if (fit.verdict !== "FITS" || (b.rab_market_offer_terms?.gap && fit.windowId!==b.rab_market_offer_terms.gap.windowId)) return void res.status(409).json({ error: "trip_fit_unverified" });
  }
  if (b.rab_terms_digest) {
    const proof = await appointmentProof(db, b.traveler_id, b.rab_terms_digest, buddyId);
    if (
      !proof ||
      proof.match.currency !== "USD" ||
      proof.match.quoteMinor !== Number(b.reviewed_total_minor)
    ) {
      return void res.status(409).json({ error: "inventory_refresh_required" });
    }
    version = proof.sourceVersion;
    validUntil = proof.validUntil;
    providerVersion = proof.providerVersion;
  }

  return { version, validUntil, provider: providerVersion, party: currentFence };
}

function planReply(res: Response, result: { data: any; error: any }) {
  res.set("Cache-Control", "private, no-store");
  if (!result.error) return res.json(result.data);
  const { message, code } = result.error;
  if (message === "plan_unavailable") return res.status(404).json({ error: message });
  if (code === "23P01") return res.status(409).json({ error: "schedule_conflict" });
  if (code === "23505" || code === "55P03" || code === "40P01")
    return res.status(409).json({ error: "plan_changed" });
  if (code === "P0001") return res.status(409).json({ error: message });
  return sendError(res, "degraded_unavailable", "The service plan could not be checked.");
}

const payerReservation = z.object({
  operation: z.string().uuid(), coordinator: z.string().uuid(), payer: z.string().uuid(),
  effect: z.string().trim().min(1).max(160), review: z.string().regex(/^[a-f0-9]{64}$/),
  reservation: z.string().trim().min(1).max(160), approval: z.string().trim().min(1).max(160),
  amountMinor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), currency: z.literal("USD"),
  validUntil: z.string().datetime({offset: true}), collectionOwner: z.literal("rab_booking_payments"),
}).strict();

router.post("/rent-a-buddy/coordination/:bookingId/payer-reservation", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const bookingId = String(req.params.bookingId);
  if (req.body?.action === 'withdraw_unsubmitted') {
    const withdrawal = z.object({action:z.literal('withdraw_unsubmitted'),operation:z.string().uuid(),
      approval:z.string().trim().min(1).max(160),review:z.string().regex(/^[0-9a-f]{64}$/)}).strict().safeParse(req.body);
    if(!UUID_RE.test(bookingId) || !withdrawal.success) return res.status(400).json({error:'invalid_reservation'});
    const {operation,approval,review}=withdrawal.data;
    const result=await sc(auth.client).rpc('rab_withdraw_unsubmitted',{p_actor:auth.user.id,p_booking:bookingId,
      p_operation:operation,p_approval:approval,p_review:review});
    if(result.error?.message==='payer_source_not_authorized') return res.status(403).json({error:result.error.message});
    return planReply(res,result);
  }
  const parsed = payerReservation.safeParse(req.body);
  if (!UUID_RE.test(bookingId) || !parsed.success) return res.status(400).json({error: "invalid_reservation"});
  const r = parsed.data; if (!await requireRentBuddyEnabled(sc(auth.client), res)) return;
  const result = await sc(auth.client).rpc("rab_attest_payer_reservation", {
    p_actor: auth.user.id, p_booking: bookingId, p_operation: r.operation, p_coordinator: r.coordinator,
    p_payer: r.payer, p_effect: r.effect, p_review: r.review, p_reservation: r.reservation, p_approval: r.approval,
    p_amount: r.amountMinor, p_currency: r.currency, p_until: r.validUntil,
  });
  if (result.error?.message === "payer_source_not_authorized") return res.status(403).json({error: result.error.message});
  return planReply(res, result);
});

// Authenticated coordinator principal. Scope and exclusive external reservation
// are checked again under the same database lock that confirms the RAB booking.
router.post("/rent-a-buddy/coordination/:bookingId",async(req,res)=>{
  const auth=await requireUser(req,res);
  if(!auth)return;
  const db=sc(auth.client), bookingId=String(req.params.bookingId), body=req.body??{};
  const action=body.action;
  if(!UUID_RE.test(bookingId)||!["review","reserve","execute","read","fence","reconcile"].includes(action) ||
    (action!=="review" && !UUID_RE.test(String(body.operation))))return res.status(400).json({error:"invalid_operation"});
  const base={p_issuer:auth.user.id,p_booking:bookingId};
  const view=await db.rpc("rab_owner_review",base);
  if(view.error?.message==="source_not_authorized")return res.status(403).json({error:"source_not_authorized"});
  if(view.error||action==="review")return planReply(res,view);
  if(action==="reserve"){
    if(![body.effect,body.approval,body.reservation].every(v=>typeof v==="string" && v.trim() && v.length<=160) ||
      typeof body.review!=="string" || !/^[a-f0-9]{64}$/.test(body.review) || !Number.isSafeInteger(body.amountMinor)||body.amountMinor<0 ||
      body.currency!=="USD"||typeof body.validUntil!=="string"||!Number.isFinite(Date.parse(body.validUntil)))return res.status(400).json({error:"invalid_reservation"}); if(!await requireRentBuddyEnabled(db,res))return;
    return planReply(res,await db.rpc("rab_owner_reserve",{...base,p_id:body.operation,p_effect:body.effect,p_review:body.review,
      p_reservation:body.reservation,p_approval:body.approval,p_amount:body.amountMinor,p_currency:body.currency,p_until:body.validUntil}));
  }
  if (action === "reconcile") return planReply(res, await db.rpc("rab_reconcile_owner_operation", {
    ...base, p_operation: body.operation,
  }));
  const op={...base,p_id:body.operation,p_action:action,p_proof:null};
  if(action!=="execute")return planReply(res,await db.rpc("rab_owner_action",op));
  const current=await db.rpc("rab_owner_action",{...op,p_action:"read"});
  if(current.error||current.data?.state!=="held")return planReply(res,current);
  const row=await db.from("rent_buddy_bookings").select("*").eq("id",bookingId).maybeSingle();
  if(row.error||!row.data)return sendPreconditionUnavailable(res,"The current assignment could not be checked.");
  const proof=await positiveAppointmentProof(db,row.data,row.data.buddy_id,res);
  if(!proof)return;
  const result=await db.rpc("rab_owner_action",{...op,p_proof:proof});
  if(!result.error && result.data?.state==="confirmed")await deliverAppointmentNotices(db,bookingId).catch(()=>{});
  return planReply(res,result);
});

router.get("/rent-a-buddy/bookings/:bookingId/service-plans", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  if (!UUID_RE.test(String(req.params.bookingId))) return res.status(400).json({ error: "invalid_plan" });
  return planReply(
    res,
    await sc(auth.client).rpc("rab_plan_list", { p_actor: auth.user.id, p_booking: req.params.bookingId }),
  );
});
router.post("/rent-a-buddy/service-plans", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = sc(auth.client);
  if (!(await requireRentBuddyEnabled(db, res))) return;
  const { kind, anchor, others, retainedMinor,roles } = req.body ?? {};
  if (
    !["series", "handoff","team"].includes(kind) ||
    !UUID_RE.test(String(anchor)) ||
    !Array.isArray(others) ||
    !others.length ||
    others.length > 31 ||
    !others.every((v) => typeof v === "string" && UUID_RE.test(v)) ||
    (kind === "handoff" && (!Number.isSafeInteger(retainedMinor) || retainedMinor < 0 || others.length !== 1))
  )
    return res.status(400).json({ error: "invalid_plan" });
  let positions: Record<string,{name:string;essential:boolean}>|null=null;
  if(kind==="team" || roles!==undefined){
    const ids=[anchor,...others].sort();
    if(kind==="handoff" || !roles || typeof roles!=="object" || Object.keys(roles).length!==ids.length ||
        ids.some(id=>typeof roles[id]?.name!=="string" || !roles[id].name.trim() || roles[id].name.length>80 || typeof roles[id].essential!=="boolean"))
      return res.status(400).json({error:"invalid_roles"});
    positions=Object.fromEntries(ids.map(id=>[id,{name:roles[id].name.trim(),essential:roles[id].essential}]));
  }
  const hash = createHash("sha256")
    .update(
      JSON.stringify([
        auth.user.id,
        kind,
        anchor,
        [...others].sort(),
        kind === "handoff" ? retainedMinor : null,
        ...(positions?[positions]:[]),
      ]),
    )
    .digest("hex");
  const id = [
    hash.slice(0, 8),
    hash.slice(8, 12),
    "5" + hash.slice(13, 16),
    "a" + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join("-");
  return planReply(
    res,
    await db.rpc(positions?"rab_plan_create_roles":"rab_plan_create", {
      ...(positions?{p_roles:positions}:{}),
      p_actor: auth.user.id,
      p_id: id,
      p_kind: kind,
      p_anchor: anchor,
      p_others: others,
      p_retained: kind === "handoff" ? retainedMinor : null,
    }),
  );
});

router.post("/rent-a-buddy/service-plans/:planId/decisions", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = sc(auth.client),
    id = String(req.params.planId);
  const { action, token, keep, totalMinor } = req.body ?? {};
  if (
    !UUID_RE.test(id) ||
    !["agreeOutgoing", "acceptRemainder", "acceptTeamRole","confirm", "discard"].includes(action) ||
    typeof token !== "string" ||
    !/^[a-f0-9]{64}$/.test(token)
  )
    return res.status(400).json({ error: "invalid_plan" });
  const args = { p_actor: auth.user.id, p_id: id, p_token: token };
  if (action === "discard") { const gone = await db.rpc("rab_plan_discard", args); if (!gone.error) void stopPaymentsOf(db, { planId: id }); return planReply(res, gone); }
  if (!(await requireRentBuddyEnabled(db, res))) return;
  if(action==="acceptTeamRole"){
    const b=req.body?.bookingId;
    if(!UUID_RE.test(String(b)))return res.status(400).json({error:"invalid_booking"});
    return planReply(res,await db.rpc("rab_accept_team_role",{p_actor:auth.user.id,p_plan:id,p_booking:b,p_token:token}));
  }
  const partial=req.body?.partialConsent===true;
  if (action === "agreeOutgoing") return planReply(res, await db.rpc("rab_plan_outgoing_agree", args));
  const view = await db.rpc("rab_plan_view", { p_actor: auth.user.id, p_id: id });
  if (view.error) return planReply(res, view);
  if (!view.data) return res.status(404).json({ error: "plan_unavailable" });
  type Member = { id: string; role: string; mine: boolean; status: string; ready: boolean };
  const members: Member[] = view.data.occurrences;
  let targets: Member[];
  if (action === "confirm") {
    if (!view.data.traveler) return res.status(403).json({ error: "traveler_required" });
    if (
      !Array.isArray(keep) ||
      keep.length > 32 ||
      !keep.every((v) => typeof v === "string" && UUID_RE.test(v)) ||
      !Number.isSafeInteger(totalMinor) ||
      totalMinor < 0
    )
      return res.status(400).json({ error: "invalid_selection" });
    if (view.data.token !== token) {
      // Only an existing receipt may succeed with an old token. An empty proof
      // cannot open a new decision in the booking authority.
      return planReply(
        res,
        await db.rpc(partial?"rab_plan_confirm_selection":"rab_plan_confirm", { ...args,...(partial?{p_partial:true}:{}), p_keep: keep, p_total: totalMinor, p_proofs: {} }),
      );
    }
    targets = members.filter((m) => keep.includes(m.id) && m.status === "requested");
  } else {
    targets = members.filter((m) => m.mine && m.role === "incoming");
    if (targets.length !== 1) return res.status(403).json({ error: "incoming_buddy_required" });
    if (view.data.token !== token)
      return planReply(res, await db.rpc("rab_plan_accept", { ...args, p_proof: {} }));
  }
  const proofs: Record<string, NonNullable<Awaited<ReturnType<typeof positiveAppointmentProof>>>> = {};
  for (const target of targets) {
    const row = await db.from("rent_buddy_bookings").select("*").eq("id", target.id).maybeSingle();
    if (row.error || !row.data)
      return sendError(res, "degraded_unavailable", "An occurrence could not be checked.");
    const proof = await positiveAppointmentProof(db, row.data, row.data.buddy_id, res);
    if (!proof) return;
    proofs[target.id] = proof;
  }
  const result =
    action === "acceptRemainder"
      ? await db.rpc("rab_plan_accept", { ...args, p_proof: proofs[targets[0]!.id] })
      : await db.rpc(partial?"rab_plan_confirm_selection":"rab_plan_confirm", { ...args,...(partial?{p_partial:true}:{}), p_keep: keep, p_total: totalMinor, p_proofs: proofs });
  if (!result.error)
    for (const target of targets) await deliverAppointmentNotices(db, target.id).catch(() => {});
  return planReply(res, result);
});

router.post("/rent-a-buddy/bookings/:bookingId/appointment-actions", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = sc(auth.client);
  const bookingId = String(req.params.bookingId);
  const { action, actionKey, buddyId, quoteVersion, generation } = req.body ?? {};
  if (
    !["accept", "confirm", "withdraw", "release"].includes(action) ||
    typeof actionKey !== "string" ||
    !actionKey.length ||
    actionKey.length > 160 ||
    typeof buddyId !== "string" ||
    !UUID_RE.test(buddyId) ||
    !Number.isSafeInteger(quoteVersion) ||
    quoteVersion < 1 ||
    !Number.isSafeInteger(generation) ||
    generation < 0
  ) {
    return res.status(400).json({ error: "invalid_appointment_command" });
  }
  if (!UUID_RE.test(bookingId)) return res.status(400).json({ error: "invalid_appointment_command" });
  const command = {
    p_actor: auth.user.id,
    p_booking: bookingId,
    p_buddy: buddyId,
    p_quote: quoteVersion,
    p_generation: generation,
    p_action: action,
    p_key: actionKey,
  };
  const replay = await db.rpc("rab_replay_quote_action", command);
  if (replay.error?.message === "action_key_conflict")
    return res.status(409).json({ error: replay.error.message });
  if (replay.error) return sendError(res, "degraded_unavailable", "The receipt could not be read.");
  if (replay.data) return res.json(replay.data);
  const { data: b, error: readError } = await db
    .from("rent_buddy_bookings")
    .select("*")
    .eq("id", bookingId)
    .maybeSingle();
  if (readError) return sendError(res, "degraded_unavailable", "The booking could not be read.");
  if (!b || b.rab_quote_version == null) return sendError(res, "not_found", "Booking unavailable.");
  const party = await requireBookingParty(db, b, auth.user.id, res);
  if (!party) return;
  if (action === "confirm" ? !party.isTraveler : !party.isBuddy)
    return res.status(403).json({ error: "booking_party_required" });
  const positive = action === "accept" || action === "confirm";
  const proof = positive ? await positiveAppointmentProof(db,b,buddyId,res) : null;
  if (positive && !proof) return;
  const { data, error } = await repeatWhenEnded(() => db.rpc("rab_quote_action", {
    ...command,
    p_version: proof?.version ?? null,
    p_valid_until: proof?.validUntil ?? null,
    p_provider: proof?.provider ?? null,
    p_party: proof?.party ?? null,
  }));
  if (error) {
    if (error.code === "23P01") return res.status(409).json({ error: "schedule_conflict" });
    if (error.code === "P0001") return res.status(409).json({ error: error.message });
    return sendError(res, "degraded_unavailable", "The booking decision could not be recorded.");
  }
  if (!data.replayed) {
    await deliverAppointmentNotices(db, bookingId).catch((err) =>
      req.log.warn({ err, bookingId }, "Appointment notice queued for retry"),
    );
    if (action === "release") void stopPaymentsOf(db, [bookingId]); if (action === "release") await refreshPrestartSignals(db,bookingId).catch(err=>req.log.warn({err,bookingId},"Cash search queued for retry"));
    if (action === "confirm" || action === "release") {
      if (b.trip_id) await db.rpc("rab_repair_trip_projection", { p_request: b.rab_request_id });
      await Promise.allSettled(
        [party.buddyUserId, b.traveler_id].map((id) => invalidateCompassCache(db, id, "booking_accept")),
      );
    }
  }
  return res.json(data);
});

/**
 * The answer an unquoted Accept, Decline or Suggest gives when its SQL write owner
 * (rab_answer_open_request, rab_suggest_booking_changes; RAB-05) refused, or null when
 * it wrote. Every refusal wrote nothing, so the caller emits no success effect. The
 * codes are the ones these routes already answered; no client contract changes.
 */
function answerOwnerRefusal(decision: any, action: "accept" | "decline" | "suggest"): { status: number; body: Record<string, unknown> } | null {
  const outcome = decision?.outcome;
  if (outcome === "ok") return null;
  if (outcome === "request_expired") {
    return { status: 422, body: { error: "request_expired", message: action === "suggest"
      ? "This booking request has expired; changes can no longer be suggested."
      : `This booking request has expired and can no longer be ${action === "accept" ? "accepted" : "declined"}.` } };
  }
  if (outcome === "not_found") return { status: 404, body: { error: "not_found" } };
  if (outcome === "forbidden") return { status: 403, body: { error: "forbidden", message: "Your Buddy profile is not active." } };
  if (outcome === "quote_owned") return { status: 409, body: { error: action === "accept" ? "quote_review_required" : "appointment_action_required" } };
  if (action === "suggest" && outcome === "invalid_transition") {
    return { status: 409, body: { error: "invalid_transition", message: "Changes can only be suggested before the session starts.", currentStatus: decision?.status } };
  }
  return { status: 409, body: { error: "invalid_transition", currentStatus: decision?.status, message: action === "suggest"
    ? "The booking changed before this suggestion was recorded. Refresh and try again."
    : `The booking changed state before this ${action === "accept" ? "acceptance" : "decline"} was applied. Refresh and try again.` } };
}

router.post("/rent-a-buddy/bookings/:bookingId/accept", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp } = await serviceClient
    .from("rent_buddy_profiles")
    .select("id, status, admin_status")
    .eq("user_id", auth.user.id)
    .maybeSingle();

  if (!bp || (bp as any).status !== "active" || (bp as any).admin_status !== "active") {
    return res.status(403).json({ error: "forbidden", message: "Your Buddy profile is not active." });
  }

  const limits = await getUserLimits(serviceClient, auth.user.id);
  if (limits?.rent_buddy_disabled || limits?.buddy_disabled) {
    return res.status(403).json({ error: "access_limited", message: "Rent a Buddy access is limited while your account is under review." });
  }

  const { bookingId } = req.params;
  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("*")
    .eq("id", bookingId)
    .eq("buddy_id", (bp as any).id)
    .maybeSingle();

  if (!booking) return res.status(404).json({ error: "not_found" });
  if (booking.rab_quote_version != null) return res.status(409).json({ error: "quote_review_required" });
  if (!["pending", "requested"].includes((booking as any).status)) { if (await doneBefore(serviceClient, bookingId, auth.user.id, "scheduled", "accepted")) return res.json({ ok: true });
    return res.status(409).json({
      error: "invalid_transition",
      message: `Cannot accept a booking in status '${(booking as any).status}'. Only requested (or pending) bookings can be accepted.`,
      currentStatus: (booking as any).status,
    });
  }

  // Guard: reject expired requests — buddy cannot accept after the 48-hour window
  if (!answerWindowOpen(booking as any, Date.now())) { // lib/rentBuddyAnswerWindow.ts: closed at the deadline itself (the quoted path's SQL rule) and once the service date has ended everywhere
    return res.status(422).json({
      error: "request_expired",
      message: "This booking request has expired and can no longer be accepted.",
    });
  }

  if (!await requireBookingKyc(serviceClient, res, (booking as any).country_code ?? null)) return; if (!await requireVerifiedBookingParties(serviceClient, res, { travelerId: (booking as any).traveler_id, buddyUserId: auth.user.id })) return; if ((booking as any).category === 'layover') { const checked = await revalidateLayoverBuddyBooking(serviceClient, booking); if (!checked.ok) return res.status(checked.status).json({ error: checked.reason }); } // Acceptance must still fit the current certified layover.
  const { data: existingBookings, error: calendarError } = await serviceClient
    .from("rent_buddy_bookings")
    .select("id, booking_date, start_time, duration_h")
    .eq("buddy_id", (bp as any).id)
    .in("status", ["scheduled", "confirmed", "in_progress"])
    .neq("id", bookingId);

  if (calendarError || !existingBookings) {
    return sendError(res, "degraded_unavailable", "The Buddy calendar could not be verified.");
  }
  const newStart = new Date(`${(booking as any).booking_date}T${(booking as any).start_time ?? "00:00"}Z`);
  const newEnd   = new Date(newStart.getTime() + Number((booking as any).duration_h ?? 1) * 3600 * 1000);
  const hasConflict = (existingBookings ?? []).some((cb: any) => {
    const cbStart = new Date(`${cb.booking_date}T${cb.start_time ?? "00:00"}Z`);
    const cbEnd   = new Date(cbStart.getTime() + Number(cb.duration_h ?? 1) * 3600 * 1000);
    return newStart < cbEnd && newEnd > cbStart;
  });
  if (hasConflict) {
    return res.status(409).json({
      error: "schedule_conflict",
      message: "This booking overlaps with an existing confirmed or in-progress session. Please decline and suggest an alternative time.",
    });
  }

  if (!answerWindowOpen(booking as any, Date.now())) return res.status(422).json({ error: "request_expired", message: "This booking request has expired and can no longer be accepted." }); // preliminary recheck after the KYC, party and calendar reads above; the write below decides
  // The write decides (RAB-05). rab_answer_open_request locks the Buddy profile
  // and the booking, rechecks the actor, the traveller, quote ownership, the
  // source status and the window, writes, and reads PostgreSQL's clock AGAIN
  // after the write: an accept whose write waited past the close is rolled back
  // and refused. A timestamp taken here, before the write, cannot establish
  // eligibility. The status still rides in the write (it is locked), so an
  // accept landing after the sweeper's expiry cannot resurrect the booking.
  const { data: decision, error: acceptErr } = await serviceClient.rpc("rab_answer_open_request", {
    p_actor: auth.user.id, p_booking: bookingId, p_buddy: (bp as any).id,
    p_traveler: (booking as any).traveler_id, p_action: "accept", p_decline_reason: null,
  });

  if (acceptErr?.code === "23P01") {
    return res.status(409).json({ error: "schedule_conflict", message: "Another session occupies this time." });
  } if (acceptErr?.message === "booking_party_unavailable") return res.status(409).json({ error: "booking_party_unavailable", message: "This booking can no longer be accepted." });
  if (acceptErr || !(decision as any)?.outcome) {
    req.log?.error?.({ err: acceptErr, bookingId }, "accept: booking update failed");
    return res.status(500).json({ error: "update_failed", message: "The booking could not be accepted." });
  }
  const refusedAccept = answerOwnerRefusal(decision, "accept");
  if (refusedAccept && (decision as any).outcome === "invalid_transition" && await doneBefore(serviceClient, bookingId, auth.user.id, "scheduled")) return res.json({ ok: true }); if (refusedAccept) return res.status(refusedAccept.status).json(refusedAccept.body);

  recordBookingEvent(serviceClient, req.log, {
    booking_id: bookingId, actor_user_id: auth.user.id, event: "accepted",
    from_status: (decision as any).fromStatus ?? (booking as any).status, to_status: "scheduled", metadata: {},
  });

  // Responsiveness signal. rent_buddy_profiles.response_time_h feeds the
  // buddy-search ranker (+15/+10/+5) and had NO writer in src/ — every buddy
  // scored 0 on it forever. Accept and decline are the two moments a buddy
  // answers a request, so they are the two moments the latency exists.
  // Fire-and-forget: the write is best-effort and must not fail the accept.
  {
    const elapsed = hoursSince((booking as any).created_at);
    if (elapsed !== null) void recordBuddyResponseTime(serviceClient, (bp as any).id, elapsed);
  }

  // Positive trust event: buddy accepted and committed to the booking
  void recordTrustEvent(serviceClient, {
    userId: auth.user.id,
    eventType: "rent_buddy_booking_accepted",
    category: "community_value",
    delta: 3,
    severity: "minor",
    sourceType: "booking",
    sourceId: bookingId,
  });

  // The chat of this booking, then the two milestones and the card that belong in
  // it. Nothing here is awaited: the booking is already accepted, and a chat that
  // could not be created must neither fail nor delay that answer.
  //
  // A failure is logged as an error, because nobody else would notice it. The
  // chat route below then creates the chat when one of the two people opens it.
  // The milestones and the card are not sent again in that case; they are lost,
  // as they are whenever a booking has no chat.
  //
  // emitBookingMilestone and emitBookingCard read the chat from the booking, so
  // they have to wait for it. Both log their own failures.
  void (async () => {
    const chat = await openBookingChat(serviceClient, bookingId, auth.user.id);
    if (chat.kind !== "ok") {
      req.log?.error?.(
        { bookingId, ...(chat.kind === "failed" ? { err: chat.error } : { outcome: chat.reason }) },
        "accept: the booking chat was not created; opening it will try again");
    }
    void emitBookingMilestone(serviceClient, bookingId, auth.user.id, "rent_buddy_accepted", "Buddy accepted — your booking is confirmed!");
    void emitBookingMilestone(serviceClient, bookingId, auth.user.id, "rent_buddy_confirmed", "Booking confirmed — your Buddy accepted the request.");
    void emitBookingCard(serviceClient, bookingId, auth.user.id, "scheduled");
  })();

  // Await invalidation for both parties before response — same-request guarantee
  const sc_ = getServiceClient();
  await Promise.allSettled([
    invalidateCompassCache(sc_, auth.user.id, "booking_accept"),
    invalidateCompassCache(sc_, (booking as any).traveler_id as string, "booking_accept"),
  ]);

  // Push notification to traveler
  await notifyBookingParty(sc_, (booking as any).traveler_id as string, "rent_buddy.booking_accepted", bookingId);

  return res.json({ ok: true });
});

router.post("/rent-a-buddy/bookings/:bookingId/decline", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp } = await serviceClient
    .from("rent_buddy_profiles")
    .select("id")
    .eq("user_id", auth.user.id)
    .maybeSingle();

  if (!bp) return res.status(403).json({ error: "forbidden" });

  // created_at is selected for the responsiveness signal below — a decline is
  // just as much an answer to the traveller's request as an accept is.
  const { data: booking, error: bookingError } = await serviceClient
    .from("rent_buddy_bookings")
    .select("id, traveler_id, created_at, " + ANSWER_WINDOW_COLUMNS)
    .eq("id", req.params.bookingId)
    .eq("buddy_id", (bp as any).id)
    .maybeSingle();

  if (bookingError) return sendError(res, "degraded_unavailable", "Appointment terms could not be checked.");
  if (!booking) return res.status(404).json({ error: "not_found" });
  if (booking.rab_quote_version != null) return res.status(409).json({error:"appointment_action_required"});
  if (!["pending", "requested"].includes((booking as any).status)) { if (await doneBefore(serviceClient, req.params.bookingId, auth.user.id, "declined")) return res.json({ ok: true });
    return res.status(409).json({
      error: "invalid_transition",
      message: `Cannot decline a booking in status '${(booking as any).status}'. Only requested (or pending) bookings can be declined.`,
      currentStatus: (booking as any).status,
    });
  }

  const { decline_reason } = req.body ?? {}; if (!answerWindowOpen(booking as any, Date.now())) return res.status(422).json({ error: "request_expired", message: "This booking request has expired and can no longer be declined." }); // same window as accept and the quoted path's withdraw; after it the sweeper's expiry is the outcome. Preliminary: the write below decides
  // The write decides (RAB-05): the same owner as accept, under the booking
  // lock and PostgreSQL's clock read after the write. A decline whose write
  // waited past the close is rolled back and refused; the request stays
  // waiting for the sweeper's expiry.
  const { data: decision, error: declineErr } = await serviceClient.rpc("rab_answer_open_request", {
    p_actor: auth.user.id, p_booking: req.params.bookingId, p_buddy: (bp as any).id,
    p_traveler: (booking as any).traveler_id, p_action: "decline", p_decline_reason: decline_reason ?? null,
  });

  if (declineErr || !(decision as any)?.outcome) {
    req.log?.error?.({ err: declineErr, bookingId: req.params.bookingId }, "decline: booking update failed");
    return res.status(500).json({ error: "update_failed", message: "The booking could not be declined." });
  }
  const refusedDecline = answerOwnerRefusal(decision, "decline");
  if (refusedDecline && (decision as any).outcome === "invalid_transition" && await doneBefore(serviceClient, req.params.bookingId, auth.user.id, "declined")) return res.json({ ok: true }); if (refusedDecline) return res.status(refusedDecline.status).json(refusedDecline.body);

  recordBookingEvent(serviceClient, req.log, {
    booking_id: req.params.bookingId, actor_user_id: auth.user.id, event: "declined",
    from_status: (decision as any).fromStatus ?? (booking as any).status, to_status: "declined", metadata: { decline_reason: decline_reason ?? null },
  });

  // Responsiveness signal — see the accept handler. Best-effort.
  {
    const elapsed = hoursSince((booking as any).created_at);
    if (elapsed !== null) void recordBuddyResponseTime(serviceClient, (bp as any).id, elapsed);
  }

  // Push notification to traveler
  const travelerId: string = (booking as any).traveler_id ?? "";
  if (travelerId) {
    await notifyBookingParty(getServiceClient(), travelerId, "rent_buddy.booking_declined", req.params.bookingId);
  }

  return res.json({ ok: true });
});

// ── Suggest changes (reschedule) ──────────────────────────────────────────────
// POST /api/rent-a-buddy/bookings/:bookingId/suggest
// Buddy (or traveler) proposes alternative details for a requested booking.
// Creates buddy_booking_change_requests rows (one per changed field) that the
// other party accepts/declines via respond-change-request.
// A proposed date must not fall inside the buddy's blocked/vacation ranges.
router.post("/rent-a-buddy/bookings/:bookingId/suggest", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { proposedDate, proposedTime, proposedDurationH, proposedLocation, message } = req.body ?? {};

  if (!proposedDate && !proposedTime && proposedDurationH === undefined && !proposedLocation) {
    return res.status(400).json({ error: "invalid_payload", message: "At least one proposed change is required." });
  }

  const { data: booking, error: unread } = await serviceClient
    .from("rent_buddy_bookings")
    .select("id, traveler_id, buddy_id, start_time, duration_h, category, city, notes, rab_meeting_label, " + ANSWER_WINDOW_COLUMNS)
    .eq("id", bookingId)
    .maybeSingle();
  if (unread && unread.code !== "22P02") return sendPreconditionUnavailable(res, "We could not read this booking. Please try again shortly."); if (!booking) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, booking, auth.user.id, res);
  if (!party) return; if (await mayNotWriteTo(serviceClient, res, booking, party)) return; if (isOneOf(AWAITING_BUDDY_STATUSES, (booking as any).status) && !answerWindowOpen(booking as any, Date.now())) return res.status(422).json({ error: "request_expired", message: "This booking request has expired; changes can no longer be suggested." }); // a suggestion is an answer too: same window as accept and decline (lib/rentBuddyAnswerWindow.ts)

  const suggestAllowedStatuses = ["pending", "requested", "confirmed", "scheduled"];
  if (!suggestAllowedStatuses.includes((booking as any).status)) {
    return res.status(409).json({
      error: "invalid_transition",
      message: "Changes can only be suggested before the session starts.",
      currentStatus: (booking as any).status,
    });
  }

  if (proposedDate !== undefined) {
    if (typeof proposedDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(proposedDate)) {
      return res.status(400).json({ error: "invalid_payload", message: "proposedDate must be an ISO date (YYYY-MM-DD)." });
    }
  }

  const changes: Array<{ field: string; current: Record<string, unknown>; proposed: Record<string, unknown> }> = [];
  if (proposedDate) changes.push({ field: "date", current: { date: (booking as any).booking_date }, proposed: { date: proposedDate } });
  if (proposedTime) changes.push({ field: "start_time", current: { start_time: (booking as any).start_time }, proposed: { start_time: proposedTime } });
  if (proposedDurationH !== undefined && Number.isFinite(Number(proposedDurationH))) {
    changes.push({ field: "duration_h", current: { duration_h: (booking as any).duration_h }, proposed: { duration_h: storedHours(proposedDurationH) } });
  } const place = otherPlace(booking as any, proposedLocation); if (place && isPrivatePlace(place, (booking as any).category)) return res.status(400).json({ error: "invalid_location", message: "The meeting place must be public (hotel lobby, airport, coffee shop, landmark, etc.). Private rooms and private homes are not allowed." }); if (place && place.length > LONGEST_PLACE) return res.status(400).json({ error: "invalid_appointment", message: `The meeting place can have ${LONGEST_PLACE} characters at most.` }); /* no `current`: the place of the traveller stands on the booking alone, where an account deletion empties it */ if (place && await refusedForItsWords(serviceClient, res, bookingId, auth.user.id, place)) return; if (place) changes.push({ field: "meeting_place", current: {}, proposed: { meeting_place: place } }); if (changes.length === 0) return res.status(400).json({ error: "invalid_payload", message: "At least one proposed change is required." }); if (!await changeMayBeMade(serviceClient, res, auth.user.id, bookingId, changes)) return;
  // A proposed date must not land on the buddy's blocked/vacation dates
  const blocking = proposedDate ? await findBlockingAvailabilityException(serviceClient, (booking as any).buddy_id, proposedDate) : null;
  if (blocking) return sendBuddyUnavailable(res, blocking.exception_type);

  // The write decides (RAB-05). rab_suggest_booking_changes stores every
  // changed field in ONE statement (all or none), under a lock on the booking
  // that rechecks the actor, both parties, the quote revision, the status and
  // the new values. A suggestion whose insert waited past the close is rolled
  // back and refused, and the request stays waiting for the sweeper. When the
  // reply is lost, it is read whether the suggestion was filed.
  const { decision, error: crErr } = await suggestBookingChanges(serviceClient, {
    actor: auth.user.id, bookingId, buddy: (booking as any).buddy_id, traveler: (booking as any).traveler_id,
    quote: (booking as any).rab_quote_version ?? null, changes, reason: message,
  });
  if (replyLost(crErr)) { req.log?.error({ err: crErr, bookingId }, "suggest: no reply, it may be stored"); return res.status(noAnswer.status).json(noAnswer.body); } if (crErr || !decision?.outcome) return sendError(res, "db_error", crErr?.message ?? "The suggestion could not be recorded.");
  const refusedSuggestion = changeNotPossible(decision.outcome) ?? answerOwnerRefusal(decision, "suggest");
  if (refusedSuggestion) return res.status(refusedSuggestion.status).json(refusedSuggestion.body);

  if (!decision.recorded) recordBookingEvent(serviceClient, req.log, {
    booking_id: bookingId, actor_user_id: auth.user.id, event: "changes_suggested",
    from_status: decision.status ?? (booking as any).status, to_status: decision.status ?? (booking as any).status, // 4467 writes this line itself
    metadata: {
      proposed_date: proposedDate ?? null,
      proposed_time: proposedTime ?? null,
      proposed_duration_h: proposedDurationH ?? null,
      // A suggested place stands in the change request alone: it goes when one of the two leaves, and a copy here would stay.
      message: message ?? null,
    },
  });

  const notifyTargetId = party.isTraveler ? party.buddyUserId : (booking as any).traveler_id as string;
  if (notifyTargetId) { // one notice for suggestions in a row, but one that follows an answer is told, however soon
    const { data: answered } = await serviceClient.from("buddy_booking_change_requests").select("responded_at").eq("booking_id", bookingId).order("responded_at", { ascending: false, nullsFirst: false }).limit(1).maybeSingle(); await notifyBookingParty(getServiceClient(), notifyTargetId, "rent_buddy.change_request_raised", bookingId, {}, { dedupNotBefore: (answered as any)?.responded_at ?? undefined });
  }

  return res.status(201).json({ ok: true });
});

router.post("/rent-a-buddy/bookings/:bookingId/start", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  // The buddy confirms the meetup has started (spec: buddy-triggered action)
  const { data: buddyProfile } = await serviceClient
    .from("rent_buddy_profiles")
    .select("id")
    .eq("user_id", auth.user.id)
    .maybeSingle();
  if (!buddyProfile) return res.status(403).json({ error: "not_a_buddy" });

  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("*")
    .eq("id", bookingId)
    .eq("buddy_id", (buddyProfile as any).id)
    .maybeSingle();

  if (!booking) return res.status(404).json({ error: "not_found" });
  if (!["confirmed", "scheduled"].includes((booking as any).status)) {
    return res.status(409).json({
      error: "invalid_transition",
      message: `Cannot start a booking in status '${(booking as any).status}'. Only confirmed or scheduled bookings can be started.`,
      currentStatus: (booking as any).status,
    });
  }

  const now = new Date().toISOString(); if ((booking as any).category === 'layover') { const checked = await revalidateLayoverBuddyBooking(serviceClient, booking); if (!checked.ok) return res.status(checked.status).json({ error: checked.reason }); }
  // Compare-and-set. Same rule as /cancel and /complete: the required source
  // status rides in the SAME statement as the write, and `.select("id")` makes
  // it RETURNING so a zero-row match is visible. Checking the status in JS and
  // then writing unconditionally lets a concurrent transition be stomped —
  // and, because supabase-js RESOLVES on a DB error, let a failed write answer
  // 200.
  // A booking the traveller cancelled between the read and this write would
  // otherwise be resurrected into `in_progress`, and every safety and
  // completion path downstream treats in_progress as a session that is
  // happening.
  const { data: startedRows, error: startErr } = await serviceClient
    .from("rent_buddy_bookings")
    .update({ status: "in_progress", started_at: now, updated_at: now })
    .eq("id", bookingId)
    .in("status", ["confirmed", "scheduled"])
    .select("id");

  if (startErr) {
    const refusal = bookingChangeRefusal(startErr, "start");
    if (refusal) return res.status(409).json(refusal);
    if (["rescue_review_required","meetup_review_required"].includes(startErr.message))
      return res.status(409).json({error:startErr.message,message:"Review the meetup terms and verify the traveler’s code to start service."});
    req.log?.error?.({ err: startErr, bookingId }, "start: booking update failed");
    return res.status(500).json({ error: "update_failed", message: "The booking could not be started." });
  }
  if (affectedRows(startedRows) === 0) {
    return res.status(409).json({
      error: "invalid_transition",
      message: "The booking changed state before this start was applied. Refresh and try again.",
    });
  }

  recordBookingEvent(serviceClient, req.log, {
    booking_id: bookingId, actor_user_id: auth.user.id, event: "started",
    from_status: (booking as any).status, to_status: "in_progress", metadata: {},
  });

  await serviceClient.from("rent_buddy_emergency_contacts_snapshot").insert({
    booking_id: bookingId,
    user_id: auth.user.id,
    trusted_circle_shared: req.body?.trustedCircleShared ?? false,
    safe_return_enabled: req.body?.safeReturnEnabled ?? false,
    emergency_contact_count: req.body?.emergencyContactCount ?? 0,
  });

  void emitBookingMilestone(serviceClient, bookingId, auth.user.id, "rent_buddy_started", "Meetup started — enjoy your time together!");
  void emitBookingCard(serviceClient, bookingId, auth.user.id, "in_progress");

  return res.json({ ok: true });
});

router.post("/rent-a-buddy/bookings/:bookingId/complete", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("*")
    .eq("id", bookingId)
    .maybeSingle();

  if (!booking) return res.status(404).json({ error: "not_found" });

  // Either the traveler OR the buddy can mark the session complete (spec: mutual confirmation)
  const { data: completingBP } = await serviceClient
    .from("rent_buddy_profiles")
    .select("id")
    .eq("user_id", auth.user.id)
    .maybeSingle();

  const isCompletingParty =
    (booking as any).traveler_id === auth.user.id ||
    (completingBP && (booking as any).buddy_id === (completingBP as any).id);
  if (!isCompletingParty) return res.status(403).json({ error: "forbidden" });

  if ((booking as any).status !== "in_progress") { if (await completedBefore(serviceClient, booking, auth.user.id)) return res.json({ ok: true, status: (booking as any).status });
    return res.status(409).json({
      error: "invalid_transition",
      message: `Cannot complete a booking in status '${(booking as any).status}'. Only in-progress bookings can be completed.`,
      currentStatus: (booking as any).status,
    });
  }

  // Buddy completing → pending traveler confirmation with a 24h dispute window.
  // Traveler completing directly → completed (backward-compatible path).
  const isBuddyCompleting = completingBP && (booking as any).buddy_id === (completingBP as any).id;
  const nowMs = Date.now();
  const disputeWindowH = 24;
  const disputeWindowExpiresAt = isBuddyCompleting
    ? new Date(nowMs + disputeWindowH * 3600 * 1000).toISOString()
    : null;
  const finalStatus = isBuddyCompleting ? "completed_pending_traveler_confirmation" : "completed";

  const now = new Date(nowMs).toISOString();
  // ── COMPARE-AND-SET, so completed_count counts completions ─────────────────
  //
  // Same defect and same fix as /cancel above, on the counter that matters most:
  // completed_count is the number on the public buddy profile, a term in the
  // search ranker, and the threshold for the buddy_veteran stamp. The write had
  // no status predicate, no `.select()` and no error check, so two concurrent
  // /complete calls that both read `in_progress` both applied — +2 on
  // completed_count, two `buddy_marked_complete` rows in the evidence log, and a
  // stamp evaluation run twice — for one session. A failed write was invisible
  // for the same reason: supabase-js resolves, so the handler awarded the
  // counter, the Trust events and the stamps for a completion the database
  // never recorded, and answered 200.
  //
  // `.eq("status", "in_progress")` rides in the same statement as the write, so
  // exactly one of two racing requests can win it, and the loser gets a 409
  // instead of a second increment. The duplicate `buddy_marked_complete` matters
  // beyond the count: rentABuddySpec's dispute resolution reads that event to
  // decide whether to compensate completed_count, and compensates by exactly -1.
  const { data: completedRows, error: completeErr } = await serviceClient
    .from("rent_buddy_bookings")
    .update({
      status: finalStatus,
      completed_at: now,
      ...(disputeWindowExpiresAt ? { dispute_window_expires_at: disputeWindowExpiresAt } : {}),
      updated_at: now,
    })
    .eq("id", bookingId)
    .eq("status", "in_progress")
    .select("id");

  if (completeErr) {
    req.log?.error?.({ err: completeErr, bookingId }, "complete: booking update failed");
    return res.status(500).json({ error: "update_failed", message: "The booking could not be completed." });
  }
  if (affectedRows(completedRows) === 0) { if (await completedBefore(serviceClient, { ...(booking as any), status: finalStatus }, auth.user.id)) return res.json({ ok: true, status: finalStatus });
    return res.status(409).json({
      error: "invalid_transition",
      message: "The booking changed state before this completion was applied. Refresh and try again.",
    });
  }

  recordBookingEvent(serviceClient, req.log, {
    booking_id: bookingId, actor_user_id: auth.user.id,
    event: isBuddyCompleting ? "buddy_marked_complete" : "completed",
    from_status: "in_progress", to_status: finalStatus,
    metadata: isBuddyCompleting ? { disputeWindowH, disputeWindowExpiresAt } : {},
  });
  await settleEndedSession({
    serviceClient, booking, bookingId, auth, isBuddyCompleting: !!isBuddyCompleting, disputeWindowH, finalStatus,
  });
  return res.json({ ok: true, status: finalStatus });
});

/**
 * Everything that follows a session's end at once, for /complete and for the
 * safety exit alike: one copy, so the other person cannot tell the two apart.
 *
 * It must never learn how the session ended. `EndedSession` has no such field,
 * and the one difference between its callers is that /complete waits for it.
 * What is sent to the two people is not here: it waits 15 minutes, see below.
 *
 * Not affected by that wait, because they keep somebody safe or answer the person
 * who pressed the button: the alert to the administrators (storeSafetyAlert, before
 * this is called), Safe Return, and the response of the route.
 *
 * Every step is safe to lose on its own. None of them may fail the booking.
 */
async function settleEndedSession({ serviceClient, booking, bookingId, auth }: EndedSession): Promise<void> {
  // Fetch buddy user_id and current canonical counter for badge threshold checks.
  const { data: profRow, error: profRowError } = await serviceClient
    .from("rent_buddy_profiles")
    .select("user_id, completed_count")
    .eq("id", (booking as any).buddy_id)
    .maybeSingle();
  if (profRowError) logger.error({ err: profRowError, bookingId }, "session ended: the Buddy's profile could not be read — no completion stamps, trust event or notice for the Buddy");
  const buddyUserId: string = (profRow as any)?.user_id ?? "";
  // Pre-increment value — used below to decide which stamps to award.
  const currentCount: number = (profRow as any)?.completed_count ?? 0;

  // Canonical counter — atomic DB-side increment via ReliabilityCounters.
  // completed_bookings is the legacy column; completed_count is the single
  // source of truth exposed on public profiles and used for ranking.
  await adjustBuddyCounter(serviceClient, (booking as any).buddy_id, "completed_count", 1);

  void recordTrustEvent(serviceClient, {
    userId: auth.user.id,
    eventType: "rent_buddy_completed",
    category: "community_value",
    delta: 5,
    severity: "minor",
    sourceType: "booking",
    sourceId: bookingId,
  });

  if (buddyUserId) {
    void recordTrustEvent(serviceClient, {
      userId: buddyUserId,
      eventType: "rent_buddy_completed",
      category: "community_value",
      delta: 5,
      severity: "minor",
      sourceType: "booking",
      sourceId: bookingId,
    });
  }

  // NOTHING IS SENT HERE. A message or a push that arrives in the second the
  // session ends tells the other person that somebody just pressed a button, and
  // they may still be standing next to each other. The database has written a row
  // in rab_ending_notices in the transaction that ended the session (4406), and
  // lib/rentBuddyEndingNotices.ts sends from it when it is 15 minutes old:
  //
  //   how it ends                         status it reaches     told after 15 minutes
  //   traveller: /complete or safety exit completed             the Buddy; chat archived
  //   Buddy: /complete or safety exit     waits for traveller   the traveller
  //   /traveler-confirm                   completed             the Buddy; chat archived
  //   the sweep, after 24 hours           completed             both
  //
  // The row says which status was reached and never how, so the sending cannot
  // treat a safety exit differently. Do not send from this function, and do not
  // send from the routes that call it.
  //
  // What the two can see at once when they open the app themselves is the same
  // after every ending: the status, the time, the count on the Buddy's profile,
  // the booking's event log, and the stamps below.

  // Await invalidation before response — active_booking state changed for both parties
  const scComplete = getServiceClient();
  await Promise.allSettled([
    invalidateCompassCache(scComplete, auth.user.id, "booking_complete"),
    buddyUserId ? invalidateCompassCache(scComplete, buddyUserId, "booking_complete") : Promise.resolve(),
  ]);

  // Compass activity ingestion — both traveler and buddy get credit
  recordActivityEvent(serviceClient, auth.user.id, "booking_completed", { category: "buddy_session" });
  if (buddyUserId) {
    recordActivityEvent(serviceClient, buddyUserId, "buddy_session_completed", { category: "buddy_session" });
  }

  // Fire-and-forget: award first_buddy_booking (traveler) and first_buddy_hosted (buddy).
  // The notices about them wait with everything else.
  //
  // The stamps themselves are on the passport at once, after every ending alike.
  // The person who ENDS the session gets first_buddy_booking, also when that is
  // the Buddy, and then the traveller gets none. That was so before and is the
  // same for both endings; it is not decided here.
  //
  // A server that stops in this moment loses the stamps, as before. Awarding is
  // safe to repeat (one live stamp for each person, definition and booking), but
  // nothing repeats it.
  void (async () => {
    try {
      const { awardStamp } = await import("../services/passport/StampAwardEngine.js");
      const sc = getServiceClient();
      if (!sc) return;

      await awardStamp(sc, {
        userId:        auth.user.id,
        definitionSlug: "first_buddy_booking",
        sourceType:    "rent_buddy",
        sourceId:      bookingId,
      });

      if (buddyUserId) {
        const bookingCategory: string = (booking as any).category ?? "";

        // Build all buddy stamp candidates for this completion
        const buddyAwards: Array<{ slug: string }> = [
          { slug: "first_buddy_hosted" },
        ];
        // buddy_veteran: 5+ completed sessions
        if ((currentCount + 1) >= 5) buddyAwards.push({ slug: "buddy_veteran" });
        // nightlife_guide: completed a nightlife session
        if (bookingCategory === "nightlife") buddyAwards.push({ slug: "nightlife_guide" });
        // food_guide: completed a food & dining session
        if (bookingCategory === "food" || bookingCategory === "food_dining") buddyAwards.push({ slug: "food_guide" });

        await Promise.allSettled(
          buddyAwards.map(({ slug }) =>
            awardStamp(sc, {
              userId:        buddyUserId,
              definitionSlug: slug,
              sourceType:    "rent_buddy",
              sourceId:      bookingId,
            }),
          ),
        );
      }
    } catch (err) {
      // The session has ended all the same. Without this line a lost stamp left no trace.
      logger.warn({ err, bookingId }, "the stamps of a completed booking were not all awarded");
    }
  })();

  // The chat is archived with the notice, for both at the same moment, and only
  // when the booking is fully completed: while the traveller may still confirm or
  // dispute, it stays open. Archiving it here moved the chat out of the other
  // person's inbox in the second somebody left.
  //
  // A booking in a service plan has three more effects. They belong to the
  // database, in the same transaction (rab_plan_end_segment, 4209 and 4406):
  //   - the served time is recorded in rab_served_segments;
  //   - a session that ended before its booked time is put under review, and the
  //     Buddy leaves the plan's chat. This follows from the time alone;
  //   - money that is held because of a safety exit is recorded in
  //     rab_internal_holds, for administrators. Nobody else may read it.
  // /complete waits for this and then answers; /safety/end-early answers without waiting.
}

// ── Bookings — Telegraph thread ───────────────────────────────────────────────
// POST /api/rent-a-buddy/bookings/:bookingId/thread
// Gets or creates the Telegraph thread for a rent-a-buddy booking.
// Both the traveler and the buddy can call this to get the thread ID.

// POST /api/rent-a-buddy/bookings/:bookingId/add-time
// Traveler or buddy adds extra hours to an in-progress or confirmed booking, where a longer
// booking could be asked for and agreed on now (changeMayBeMade), and emits a rent_buddy_extra_time system milestone on the thread.
router.post("/rent-a-buddy/bookings/:bookingId/add-time", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { hours, seenDurationH } = req.body ?? {}; // seenDurationH: the length the person saw when they added to it. Sent again it is not the length any more, so the hours are added once.
  if (!hours || typeof hours !== "number" || hours <= 0) {
    return res.status(400).json({ error: "invalid_payload", message: "hours must be a positive number." });
  }

  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("id, traveler_id, buddy_id, category, duration_h, status, rab_quote_version")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });

  const { data: bProf } = await serviceClient
    .from("rent_buddy_profiles")
    .select("user_id")
    .eq("id", (booking as any).buddy_id)
    .maybeSingle();
  const buddyUserId: string = (bProf as any)?.user_id ?? "";
  const isTraveler = (booking as any).traveler_id === auth.user.id;
  const isBuddy = buddyUserId === auth.user.id;
  if (!isTraveler && !isBuddy) return res.status(403).json({ error: "forbidden" });

  // Add-time is only valid while the booking is active; reject all other states.
  const addTimeAllowedStatuses = ["confirmed", "scheduled", "in_progress"];
  if (!addTimeAllowedStatuses.includes((booking as any).status)) {
    return res.status(409).json({
      error: "invalid_booking_status",
      message: "Extra time can only be added to confirmed or in-progress bookings.",
    });
  }

  // The time and price of a reviewed appointment are agreed together (4202); a longer one is a new offer.
  if ((booking as any).rab_quote_version != null) return res.status(409).json({ error: "appointment_review_required" });
  // Added to the length that was read, or not at all: of two people adding an hour at once, neither is told of one that was lost.
  const newDurationH = storedHours(Number((booking as any).duration_h) + hours); if (newDurationH <= Number((booking as any).duration_h)) return res.status(400).json({ error: "invalid_payload", message: "hours must be a positive number." }); if (seenDurationH !== undefined && Number(seenDurationH) !== Number((booking as any).duration_h)) return res.status(409).json({ error: "booking_changed", message: "The booking has another length by now. Check it and try again.", durationH: Number((booking as any).duration_h) });
  const longer = { duration_h: newDurationH }; if ((booking as any).category === "layover") { const checked = await revalidateLayoverBuddyBooking(serviceClient, booking as any, { field: "duration_h", value: longer }); if (!checked.ok) return res.status(checked.status).json({ error: checked.reason }); } if (!await changeMayBeMade(serviceClient, res, auth.user.id, bookingId, [{ field: "duration_h", proposed: longer }])) return;
  const { data: added, error: addError } = await serviceClient
    .from("rent_buddy_bookings")
    .update({ duration_h: newDurationH, updated_at: new Date().toISOString() })
    .eq("id", bookingId).eq("duration_h", (booking as any).duration_h).in("status", addTimeAllowedStatuses)
    .select("id");
  if (addError?.code === "23P01") return res.status(409).json({ error: "schedule_conflict", message: "The Buddy has another booking then, so no time was added." }); if (addError) return sendError(res, "db_error", addError.message);
  if (affectedRows(added) === 0) return res.status(409).json({ error: "booking_changed", message: "The booking changed before the time was added. Check it and try again." });

  await emitBookingMilestone(
    serviceClient,
    bookingId,
    auth.user.id,
    "rent_buddy_extra_time",
    `${hours} extra hour${hours !== 1 ? 's' : ''} added — new total: ${newDurationH}h`,
  );

  return res.json({ ok: true, newDurationH });
});

// POST /api/rent-a-buddy/bookings/:bookingId/stay-connected
// Either party (traveler or buddy) calls this to opt into keeping the thread open after completion.
// Both parties must call before completion fires for the thread to remain open.
router.post("/rent-a-buddy/bookings/:bookingId/stay-connected", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("id, traveler_id, buddy_id, status")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });

  // Resolve buddy user_id
  const { data: bProf } = await serviceClient
    .from("rent_buddy_profiles")
    .select("user_id")
    .eq("id", (booking as any).buddy_id)
    .maybeSingle();
  const buddyUserId: string = (bProf as any)?.user_id ?? "";
  const isTraveler = (booking as any).traveler_id === auth.user.id;
  const isBuddy = buddyUserId === auth.user.id;
  if (!isTraveler && !isBuddy) return res.status(403).json({ error: "forbidden" });

  // Persist opt-in to DB so it survives server restarts and works across instances.
  { const { error: refused } = await serviceClient
    .from("rent_buddy_bookings")
    .update(isTraveler ? { stay_connected_traveler: true, updated_at: new Date().toISOString() } : { stay_connected_buddy: true, updated_at: new Date().toISOString() })
    .eq("id", bookingId); if (refused) return sendError(res, "db_error", refused.message); }

  return res.json({ ok: true, optedIn: true });
});

router.post("/rent-a-buddy/bookings/:bookingId/thread", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;

  // Fetch the booking — user must be the traveler or the buddy's user
  const { data: booking, error: bookingError } = await serviceClient
    .from("rent_buddy_bookings")
    .select("id, traveler_id, buddy_id, telegraph_thread_id, status, rab_assignment_ended_at")
    .eq("id", bookingId)
    .maybeSingle();

  if (bookingError) return sendError(res, "degraded_unavailable", "Booking thread access could not be checked.");
  if (!booking) return res.status(404).json({ error: "not_found" });

  // Resolve the buddy's user_id so either party can access
  const { data: buddyProfile, error: buddyProfileError } = await serviceClient
    .from("rent_buddy_profiles")
    .select("user_id")
    .eq("id", (booking as any).buddy_id)
    .maybeSingle();
  if (buddyProfileError) return sendError(res, "degraded_unavailable", "Booking thread access could not be checked.");
  const buddyUserId: string = (buddyProfile as any)?.user_id ?? "";
  const isTraveler = (booking as any).traveler_id === auth.user.id;
  const isBuddy = buddyUserId === auth.user.id;

  if (!isTraveler && !isBuddy) {
    return res.status(403).json({ error: "forbidden" });
  }

  if ((booking as any).rab_assignment_ended_at) return res.status(409).json({error:'assignment_ended'});

  // An existing thread is never subject to the lifecycle guard below.
  //
  // The guard used to come first, so a booking whose thread already existed still
  // had to satisfy it — and 409'd if its status had moved on. Accept auto-creates
  // the thread, so that was the common path: the parties would be told "the chat
  // thread opens once the Buddy confirms" about a thread they were already using.
  // Fetching something that exists cannot depend on whether you would be allowed
  // to create it now.
  //
  // It still goes through the database function: a person who used 'Delete for me'
  // comes back by opening the chat, and this address is their only way in. Handing
  // out the id alone would show them a chat that refuses them. Nobody comes back
  // after the end of an assignment, or past a removal somebody else made: the
  // function answers assignment_ended.
  const existing = Boolean((booking as any).telegraph_thread_id); const keptOut = existing ? await keptOutByABlock(serviceClient, (booking as any).telegraph_thread_id, auth.user.id, isTraveler ? (buddyProfile as any)?.user_id : (booking as any).traveler_id) : "no";
  if (keptOut !== "no") return keptOut === "yes" ? sendError(res, "forbidden", "Cannot message this user") : sendError(res, "degraded_unavailable", "Booking thread access could not be checked."); // the words of a direct chat (open-thread in routes/messaging.ts)
  // Lifecycle guard for CREATING a thread. Widened via the shared set: the inline
  // list omitted completed_pending_traveler_confirmation and no_show_pending,
  // both of which the code writes and both of which are moments the parties most
  // need to talk. This path is now only reached when the auto-create at accept
  // failed, so refusing it there left them with no recovery at all.
  if (!existing && !isOneOf(THREAD_ALLOWED_STATUSES, (booking as any).status)) {
    return res.status(409).json({
      error: "thread_not_available",
      message: "The chat thread opens once the Buddy accepts the booking.",
    });
  }

  // The database decides again and writes, under the booking's lock: the chat,
  // both members and the link on the booking come into being together or not at
  // all (lib/rentBuddyBookingChat.ts, migration 4405). Accept uses the same door,
  // so a second press, or an accept at the same moment, gets the same chat.
  const chat = await openBookingChat(serviceClient, bookingId, auth.user.id);

  if (chat.kind === "failed") {
    req.log?.error({ err: chat.error, bookingId }, "Failed to create booking thread");
    return res.status(500).json({ error: "thread_creation_failed" });
  }

  if (chat.kind === "refused") {
    // The booking changed between the reads above and the lock, or the other
    // account no longer exists.
    switch (chat.reason) {
      case "not_found":
        return res.status(404).json({ error: "not_found" });
      case "forbidden":
        return res.status(403).json({ error: "forbidden" });
      case "assignment_ended":
        return res.status(409).json({ error: "assignment_ended" });
      default:
        return res.status(409).json({
          error: "thread_not_available",
          message: chat.reason === "counterpart_missing"
            ? "The other person in this booking is no longer available."
            : "The chat thread opens once the Buddy accepts the booking.",
        });
    }
  }

  return res.json({
    threadId: chat.threadId, bookingId,
    isNew: chat.created, // false when the other request created it first
  });
});

// ── Bookings — Cash balance confirmation ──────────────────────────────────────

router.post("/rent-a-buddy/bookings/:bookingId/confirm-cash", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { confirmed, amountUsd } = req.body ?? {};

  // `confirmed` used to be written through unvalidated: anything that was not a
  // boolean landed in the update patch as-is (or, being `undefined`, was
  // dropped by JSON serialisation and wrote nothing) and the dispute branch
  // below then compared it against `false`. A cash settlement is a yes/no, so
  // an unparseable answer is refused rather than half-recorded.
  if (typeof confirmed !== "boolean") {
    return res.status(400).json({ error: "invalid_payload", message: "confirmed must be true or false." });
  }

  // OPTIONAL. When present it is the sum the caller says changed hands, and it
  // is bounded below by what the booking says is owed — the second half of M13
  // (docs/rent-buddy-audit.md:397). Omitting it preserves the previous request
  // contract exactly.
  let claimedAmountUsd: number | null = null;
  if (amountUsd !== undefined && amountUsd !== null) {
    const n = Number(amountUsd);
    if (!Number.isFinite(n) || n < 0) {
      return res.status(400).json({ error: "invalid_payload", message: "amountUsd must be a non-negative number." });
    }
    claimedAmountUsd = n;
  }

  if(confirmed){
    const current=await serviceClient.from("rent_buddy_bookings").select("id,rab_quote_version,buddy_id,traveler_id").eq("id",bookingId).maybeSingle();
    if(current.error)return sendPreconditionUnavailable(res,"The booking could not be checked.");
    if(current.data?.rab_quote_version){
      if(!await requireBookingParty(serviceClient,current.data,auth.user.id,res))return;
      return res.status(409).json({error:"cash_report_required",message:"Record the amount, currency and direction on the booking receipt."});
    }
  }
  const result = await confirmBookingCash(serviceClient, bookingId, auth.user.id, confirmed, claimedAmountUsd);

  if (result.outcome === "not_found") return res.status(404).json({ error: "not_found" });
  if (result.outcome === "not_party") return res.status(403).json({ error: "forbidden" });
  if (result.outcome === "amount_exceeds_due") {
    // Refused, not clamped: recording a smaller settlement than the caller
    // asserted would invent an agreement neither party made.
    return res.status(409).json({
      error: "amount_exceeds_due",
      message: "The confirmed cash amount is higher than the balance this booking says is owed.",
      cashBalanceDueUsd: result.cashDueUsd,
    });
  }
  if (result.outcome !== "confirmed") {
    return res.status(503).json({ error: "db_error", message: "Cash confirmation could not be recorded. Please try again." });
  }

  // Post-write state, read out of the same statement that wrote it. The old
  // code recomputed these from the row it had read BEFORE its own write, which
  // is exactly how a concurrent confirmation by the other party disappeared.
  const tConf = result.travelerConfirmed;
  const bConf = result.buddyConfirmed;
  const b = {
    traveler_id: result.travelerUserId,
    status: result.bookingStatus,
    dispute_window_expires_at: result.disputeExpiresAt,
  } as any;

  if (tConf === false || bConf === false) {
    // Only open a cash dispute when the booking is actually DISPUTABLE — the same
    // guard the dedicated dispute endpoint enforces. Previously this forced
    // status='disputed' from ANY status (a completed/cancelled/refunded booking,
    // or one past its dispute window), corrupting terminal bookings and
    // bypassing the dispute state machine + TTL. If not disputable, the cash
    // confirmation is still recorded (above) but the status is left untouched.
    const disputableStatuses = ["in_progress", "completed_pending_traveler_confirmation"];
    const windowExpiry = b.dispute_window_expires_at;
    const withinWindow =
      b.status !== "completed_pending_traveler_confirmation" ||
      !windowExpiry || new Date(windowExpiry) >= new Date();
    if (!disputableStatuses.includes(b.status) || !withinWindow) {
      return res.json({ ok: true, disputed: false, notDisputable: true, currentStatus: b.status });
    }

    // COMPARE-AND-SET, and the dispute row is only written for a transition
    // that really happened. The old order wrote `disputed` unguarded and then
    // inserted unconditionally, so a booking that had left the disputable set
    // between the read and the write was stomped, and a booking that already
    // had an open dispute gained a SECOND one — which makes resolve-dispute's
    // `.maybeSingle()` raise and the booking unresolvable through the API.
    const { data: cashDisputedRows, error: cashDisputeErr } = await serviceClient
      .from("rent_buddy_bookings")
      .update({ status: "disputed", updated_at: new Date().toISOString() })
      .eq("id", bookingId)
      .in("status", disputableStatuses)
      .select("id");

    if (cashDisputeErr) {
      req.log?.error?.({ err: cashDisputeErr, bookingId }, "confirm-cash: dispute transition failed");
      return res.status(500).json({ error: "update_failed", message: "The cash dispute could not be opened." });
    }
    if (affectedRows(cashDisputedRows) === 0) {
      // Lost the race. The cash confirmation itself is already recorded.
      return res.json({ ok: true, disputed: false, notDisputable: true, currentStatus: b.status });
    }

    const { data: cashDispute, error: cashDisputeInsertErr } = await serviceClient.from("rent_buddy_disputes").insert({
      booking_id: bookingId,
      raised_by: auth.user.id,
      reason: "cash_balance_disagreement",
      status: "open",
    }).select("id").maybeSingle();
    if (cashDisputeInsertErr) {
      // The booking IS disputed now; an admin must still be able to find the
      // case. Reported loudly rather than swallowed, which is what a resolved
      // supabase-js error would otherwise be.
      req.log?.error?.({ err: cashDisputeInsertErr, bookingId },
        "confirm-cash: booking moved to disputed but the rent_buddy_disputes row was not written");
    }

    // Every other transition in this file writes a booking event; this one did
    // not, so a cash-balance dispute appeared nowhere in the evidence log
    // GET /rent-a-buddy/bookings/:bookingId/events serves to both parties —
    // the one record either side could point at to show a dispute was opened.
    recordBookingEvent(serviceClient, req.log, {
      booking_id: bookingId, actor_user_id: auth.user.id, event: "dispute_opened",
      from_status: b.status, to_status: "disputed",
      metadata: { reason: "cash_balance_disagreement", source: "confirm_cash", dispute_id: (cashDispute as any)?.id ?? null },
    });

    return res.json({ ok: true, disputed: true });
  }

  if (tConf && bConf) {
    void recordTrustEvent(serviceClient, {
      userId: b.traveler_id,
      eventType: "rent_buddy_cash_balance_confirmed",
      category: "community_value",
      delta: 2,
      severity: "minor",
      sourceType: "booking",
      sourceId: bookingId,
    });
  }

  return res.json({ ok: true, disputed: false });
});

// ── Bookings — Route management ───────────────────────────────────────────────

router.post("/rent-a-buddy/bookings/:bookingId/route", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { stops } = req.body ?? {};
  if (!Array.isArray(stops)) return res.status(400).json({ error: "invalid_payload", message: "stops array required." });

  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("buddy_id, traveler_id, rab_quote_version, status, rab_agenda_revision, rab_generation")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });


  const { data: bp } = await serviceClient
    .from("rent_buddy_profiles").select("id, user_id").eq("id", (booking as any).buddy_id).maybeSingle();
  if (!bp || (bp as any).user_id !== auth.user.id) return res.status(403).json({ error: "forbidden" }); if (await mayNotWriteTo(serviceClient, res, booking, { buddyUserId: auth.user.id })) return;

  if (booking.rab_agenda_revision != null) {
    if(booking.rab_quote_version != null || !["pending","requested"].includes(booking.status))
      return res.status(409).json({error:"use_versioned_agenda"});
    const draft=z.array(agendaStop).max(24).safeParse(stops);
    if(!draft.success)return res.status(400).json({error:"invalid_agenda"});
    const {error}=await serviceClient.rpc("rab_session_agenda",{p_actor:auth.user.id,p_booking:bookingId,p_action:"initial",
      p_revision:booking.rab_agenda_revision,p_generation:booking.rab_generation,p_stops:draft.data,p_change:null});
    if(error)return agendaError(res,error.message);
    return res.json({ok:true});
  }
  { const { error: refused } = await serviceClient.from("rent_buddy_route_stops").delete().eq("booking_id", bookingId); if (refused) return sendError(res, "db_error", refused.message); }
  const inserts = stops.map((s: any, i: number) => ({
    booking_id: bookingId,
    stop_order: i + 1,
    name: s.name ?? `Stop ${i + 1}`,
    notes: s.notes ?? null,
    eta: s.eta ?? null,
    lat: s.lat ?? null,
    lng: s.lng ?? null,
  }));
  if (inserts.length > 0) { const { error: refused } = await serviceClient.from("rent_buddy_route_stops").insert(inserts); if (refused) return sendError(res, "db_error", refused.message); }
  { const { error: refused } = await serviceClient.from("rent_buddy_bookings").update({ route_plan: stops, updated_at: new Date().toISOString() }).eq("id", bookingId); if (refused) return sendError(res, "db_error", refused.message); }

  return res.json({ ok: true });
});

router.post("/rent-a-buddy/bookings/:bookingId/route-change", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { newStops, reason } = req.body ?? {};

  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("*")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });


  const party = await requireBookingParty(serviceClient, booking, auth.user.id, res);
  if (!party || await mayNotWriteTo(serviceClient, res, booking, party)) return; // the stops and the reason are words to the other one

  const versioned=booking.rab_agenda_revision != null;
  if (versioned && !z.array(agendaStop).min(1).max(24).safeParse(newStops).success)
    return res.status(400).json({error:"invalid_agenda"});
  // Scan new stops for policy violations
  const stopText = (newStops ?? []).map((s: any) => s.name ?? "").join(" ");
  if (stopText) {
    // Names of places: the staff see the flag, and nothing happens to the account by itself.
    await scanForPolicyViolations({
      sc: serviceClient, text: stopText, sourceType: "route_change",
      bookingId, flaggedUserId: auth.user.id,
    });
  }

  // If buddy is unilaterally proposing a route change, log it as safety event
  if (party.isBuddy) {
    await serviceClient.from("rent_buddy_safety_events").insert({
      booking_id: bookingId,
      actor_user_id: auth.user.id,
      target_user_id: (booking as any).traveler_id,
      event_type: "route_change_unapproved",
      event_status: "open",
      metadata: { new_stops: newStops, reason },
    });
  }

  if (versioned) {
    const {data,error}=await serviceClient.rpc("rab_session_agenda",{p_booking:bookingId,p_actor:auth.user.id,p_action:"propose",
      p_revision:booking.rab_agenda_revision,p_generation:booking.rab_generation,p_stops:newStops,p_change:null,p_reason:reason??null});
    if(error)return agendaError(res,error.message);
    const saved=await serviceClient.from("rent_buddy_route_change_requests").select("*").eq("booking_id",bookingId).eq("id",data.changeId).maybeSingle();
    if(saved.error || !saved.data)return res.status(503).json({error:"agenda_unavailable"});
    return res.status(201).json({routeChangeRequest:saved.data});
  }
  const { data: changeReq, error: changeErr } = await serviceClient
    .from("rent_buddy_route_change_requests")
    .insert({
      booking_id: bookingId,
      requested_by: auth.user.id,
      old_stops_json: (booking as any).route_plan ?? [],
      new_stops_json: newStops ?? [],
      reason: reason ?? null,
    })
    .select()
    .maybeSingle(); if (changeErr) return sendError(res, "db_error", changeErr.message);

  return res.status(201).json({ routeChangeRequest: changeReq });
});

router.post("/rent-a-buddy/bookings/:bookingId/route-change/:changeId/approve", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId, changeId } = req.params;
  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("traveler_id, buddy_id, rab_quote_version, status, rab_agenda_revision, rab_generation")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });


  // Only the traveler can approve a buddy-proposed route change
  if ((booking as any).traveler_id !== auth.user.id) {
    return res.status(403).json({ error: "forbidden", message: "Only the traveler can approve route changes." });
  }

  if (booking.rab_agenda_revision != null) {
    const {error}=await serviceClient.rpc("rab_session_agenda",{p_booking:bookingId,p_actor:auth.user.id,p_action:"approve",
      p_revision:booking.rab_agenda_revision,p_generation:booking.rab_generation,p_stops:null,p_change:changeId});
    if(error)return agendaError(res,error.message);
  } else {
  const { data: changeReq } = await serviceClient
    .from("rent_buddy_route_change_requests")
    .select("*")
    .eq("id", changeId)
    .eq("booking_id", bookingId)
    .maybeSingle();
  if (!changeReq) return res.status(404).json({ error: "not_found" });

  { const { error: refused } = await serviceClient.from("rent_buddy_route_change_requests")
    .update({ traveler_response: "approved", responded_at: new Date().toISOString() })
    .eq("id", changeId); if (refused) return sendError(res, "db_error", refused.message); }

  // Apply the new route plan to the booking
  const newStops = (changeReq as any).new_stops_json ?? [];
  { const { error: refused } = await serviceClient.from("rent_buddy_bookings")
    .update({ route_plan: newStops, updated_at: new Date().toISOString() })
    .eq("id", bookingId); if (refused) return sendError(res, "db_error", refused.message); }

  }
  // Resolve any open safety event created for this unapproved change
  await serviceClient.from("rent_buddy_safety_events")
    .update({ event_status: "resolved" })
    .eq("booking_id", bookingId)
    .eq("event_type", "route_change_unapproved")
    .eq("event_status", "open");

  void emitBookingMilestone(serviceClient, bookingId, auth.user.id, "rent_buddy_route_approved", "Route change approved — your itinerary has been updated.");
  return res.json({ ok: true });
});

router.post("/rent-a-buddy/bookings/:bookingId/route-change/:changeId/decline", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId, changeId } = req.params;
  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("traveler_id, buddy_id, rab_quote_version, status, rab_agenda_revision, rab_generation")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });


  if ((booking as any).traveler_id !== auth.user.id) {
    return res.status(403).json({ error: "forbidden", message: "Only the traveler can decline route changes." });
  }

  const { data: changeReq } = await serviceClient
    .from("rent_buddy_route_change_requests")
    .select("requested_by")
    .eq("id", changeId)
    .eq("booking_id", bookingId)
    .maybeSingle();
  if (!changeReq) return res.status(404).json({ error: "not_found" });

  if (booking.rab_agenda_revision != null) {
    const {error}=await serviceClient.rpc("rab_session_agenda",{p_booking:bookingId,p_actor:auth.user.id,p_action:"decline",
      p_revision:booking.rab_agenda_revision,p_generation:booking.rab_generation,p_stops:null,p_change:changeId});
    if(error)return agendaError(res,error.message);
  } else {
  { const { error: refused } = await serviceClient.from("rent_buddy_route_change_requests")
    .update({ traveler_response: "declined", responded_at: new Date().toISOString() })
    .eq("id", changeId); if (refused) return sendError(res, "db_error", refused.message); }

  }
  // Trust penalty: buddy proposed an unauthorized route deviation, traveler declined
  const buddyWhoRequested: string = (changeReq as any).requested_by ?? "";
  if (buddyWhoRequested && buddyWhoRequested !== auth.user.id) {
    void recordTrustEvent(serviceClient, {
      userId: buddyWhoRequested,
      eventType: "rent_buddy_route_change_declined",
      category: "respect_safety",
      delta: -5,
      severity: "minor",
      sourceType: "booking",
      sourceId: bookingId,
    });
  }

  return res.json({ ok: true });
});


function agendaError(res: import("express").Response, message: string) {
  const statuses: Record<string, number> = {
    agenda_not_found: 404,
    agenda_forbidden: 403,
    agenda_changed: 409,
    agenda_closed: 409,
    invalid_agenda: 400,
  };
  return res
    .status(statuses[message] ?? 503)
    .json({ error: statuses[message] ? message : "agenda_unavailable" });
}
const agendaStop = z
  .object({
    lat: z.number().min(-90).max(90).nullish(),
    lng: z.number().min(-180).max(180).nullish(),
    name: z.string().trim().min(1).max(120),
    notes: z.string().trim().max(300).nullish(),
    eta: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/)
      .nullish(),
  })
  .strict();
// Older booking routes stored the stop label as location and the notes as description.
function displayAgendaStops(stops: unknown) {
  if (!Array.isArray(stops)) return [];
  return stops.map((s) => ({
    name: s.name ?? s.location ?? "",
    notes: s.notes ?? s.description ?? undefined,
    eta: s.eta ?? undefined,
    lat: s.lat ?? undefined,
    lng: s.lng ?? undefined,
  }));
}
const agendaCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read") }).strict(),
  z
    .object({
      action: z.literal("propose"),
      revision: z.number().int().nonnegative(),
      generation: z.number().int().nonnegative(),
      stops: z.array(agendaStop).min(1).max(24),
    })
    .strict(),
  z
    .object({
      action: z.enum(["approve", "decline"]),
      revision: z.number().int().nonnegative(),
      generation: z.number().int().nonnegative(),
      changeId: z.string().uuid(),
    })
    .strict(),
]);
router.post("/rent-a-buddy/bookings/:bookingId/agenda", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const db = sc(auth.client);
  if (!(await requireRentBuddyEnabled(db, res))) return;
  const input = agendaCommand.safeParse(req.body);
  if (!input.success || !z.string().uuid().safeParse(req.params.bookingId).success)
    return res.status(400).json({ error: "invalid_agenda" });
  const a = input.data;
  if (a.action === "propose") {
    const { data: booking, error } = await db
      .from("rent_buddy_bookings")
      .select("buddy_id,traveler_id")
      .eq("id", req.params.bookingId)
      .maybeSingle();
    if (error) return res.status(503).json({ error: "agenda_unavailable" });
    if (!booking) return res.status(404).json({ error: "agenda_not_found" });
    const party = await requireBookingParty(db, booking, auth.user.id, res); if (!party || await mayNotWriteTo(db, res, booking, party)) return;
    await scanForPolicyViolations({
      sc: db,
      text: a.stops.map((s) => [s.name, s.notes].join(" ")).join(" "),
      sourceType: "route_change",
      bookingId: req.params.bookingId,
      flaggedUserId: auth.user.id,
    }); // The name of a place is not what a person offers ("Gun Hill Road station"): only what they wrote beside it counts for the account.
    await applyPolicySeverity({ sc: db, userId: auth.user.id, matches: scanText(a.stops.map((s) => s.notes ?? "").join(" ")) });
  }
  const { data, error } = await db.rpc("rab_session_agenda", {
    p_actor: auth.user.id,
    p_booking: req.params.bookingId,
    p_action: a.action,
    p_revision: a.action === "read" ? null : a.revision,
    p_generation: a.action === "read" ? null : a.generation,
    p_stops: a.action === "propose" ? a.stops : null,
    p_change: "changeId" in a ? a.changeId : null,
  });
  res.set("Cache-Control", "private, no-store");
  if (error) return agendaError(res, error.message);
  return res.json({
    ...data,
    stops: displayAgendaStops(data.stops),
    proposals: data.proposals.map((p: { id: string; stops: unknown }) => ({
      id: p.id,
      stops: displayAgendaStops(p.stops),
    })),
  });
});

// ── Bookings — Reviews ────────────────────────────────────────────────────────

router.get("/rent-a-buddy/bookings/:bookingId/segment-settlement",async(req,res)=>{
  const auth=await requireUser(req,res); if(!auth)return;
  const db=sc(auth.client), id=String(req.params.bookingId);
  if(!UUID_RE.test(id)) return res.status(400).json({error:"invalid_booking"});
  const row=await db.from("rent_buddy_bookings").select("id,buddy_id,traveler_id").eq("id",id).maybeSingle();
  if(row.error) return sendPreconditionUnavailable(res,"Settlement could not be read.");
  if(!row.data) return res.status(404).json({error:"not_found"});
  if(!await requireBookingParty(db,row.data,auth.user.id,res)) return;
  const result=await db.rpc("rab_party_segment_status",{p_booking:id});
  if(result.error)return planReply(res,result);
  // The internal Finance reference is only visible to staff.
  const {reference,...statement}=result.data??{};
  const reports=await db.from("rab_cash_reports").select("transfer_id,revision,actor,amount_minor,currency,direction").eq("booking_id",id).order("revision",{ascending:false});
  if(reports.error)return planReply(res,reports);
  res.set("Cache-Control","private, no-store");
  const transfers = new Map<string, {transferId:string; mine:Record<string,unknown>|null}>();
  for (const report of reports.data ?? []) {
    const transfer = transfers.get(report.transfer_id) ?? {transferId:report.transfer_id,mine:null};
    if (report.actor===auth.user.id && !transfer.mine) {
      transfer.mine={revision:report.revision,amountMinor:report.amount_minor,currency:report.currency,direction:report.direction};
    }
    transfers.set(report.transfer_id,transfer);
  }
  return res.json({statement:result.data?statement:null,transfers:[...transfers.values()]});
});
router.post("/rent-a-buddy/bookings/:bookingId/cash-reports",async(req,res)=>{
  const auth=await requireUser(req,res); if(!auth)return;
  const {transferId,revision,amountMinor,currency,direction}=req.body??{};
  if(!UUID_RE.test(String(req.params.bookingId))||!UUID_RE.test(String(transferId))||!Number.isSafeInteger(revision)||revision<1||
    !Number.isSafeInteger(amountMinor)||amountMinor<0||typeof currency!=="string"||!(/^[A-Z]{3}$/).test(currency)||!["to_buddy","to_traveler"].includes(direction))
    return res.status(400).json({error:"invalid_cash_report"});
  return planReply(res,await sc(auth.client).rpc("rab_record_cash",{p_actor:auth.user.id,p_booking:req.params.bookingId,p_transfer:transferId,p_revision:revision,
    p_amount:amountMinor,p_currency:currency,p_direction:direction}));
});
router.get("/rent-a-buddy/admin/segment-settlements",async(req,res)=>{
  const admin=await requireAdmin(req,res); if(!admin)return; const own=await ownBookingsOr500(req,res,admin.sc,admin.userId); if(!own)return; void logIfOnlyAdministrator(req.log,admin.sc,admin.userId,own);
  const {data,error}=await admin.sc.rpc("rab_finance_queue"); return planReply(res,{error,data:Array.isArray(data)?data.filter((c:any)=>!own.has(c.id)).slice(0,100):data});
}); router.get("/rent-a-buddy/admin/segment-settlements/readers",async(req,res)=>{ const admin=await requireAdmin(req,res); if(!admin)return; try{ res.set("Cache-Control","private, no-store").json({otherAdministrator:await anotherAdministrator(admin.sc,admin.userId)}); } catch(err){ req.log.error({err},"the other administrators could not be read"); sendError(res,"degraded_unavailable","The other administrators could not be read."); } }); // the same answer with and without a case
router.post("/rent-a-buddy/admin/segment-settlements/:id/followup",async(req,res)=>{
  const admin=await requireAdmin(req,res);if(!admin)return;
  const id=String(req.params.id),{nextUpdate,transactionId}=req.body??{};
  if(!UUID_RE.test(id)||(transactionId!=null&&!UUID_RE.test(String(transactionId)))||
    (transactionId==null&&(typeof nextUpdate!=="string"||!Number.isFinite(Date.parse(nextUpdate)))))return res.status(400).json({error:"invalid_finance_followup"}); if(await refusedAsOwnBooking(req,res,admin.sc,admin.userId,id))return;
  return planReply(res,await admin.sc.rpc("rab_finance_followup",{p_actor:admin.userId,p_booking:id,p_next:transactionId?null:nextUpdate,p_transaction:transactionId??null}));
});
router.post("/rent-a-buddy/admin/segment-settlements/:id/payout-responsibility", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const input = z.object({
    paymentId: z.string().uuid(), payoutId: z.string().uuid(), revision: z.number().int().positive().max(2147483647),
    disposition: z.enum(["unresolved", "platform_funded", "provider_responsibility"]),
    reference: z.string().trim().min(1).max(500),
  }).strict().safeParse(req.body);
  if (!input.success || !UUID_RE.test(String(req.params.id))) return res.status(400).json({error: "invalid_decision"});
  const {paymentId, payoutId, revision, disposition, reference} = input.data; if (await refusedAsOwnBooking(req, res, admin.sc, admin.userId, req.params.id)) return;
  return planReply(res, await admin.sc.rpc("rab_record_payout_responsibility", {
    p_actor: admin.userId, p_booking: req.params.id, p_payment: paymentId, p_payout: payoutId,
    p_revision: revision, p_disposition: disposition, p_reference: reference,
  }));
});

router.get("/rent-a-buddy/admin/segment-settlements/:id/evidence",async(req,res)=>{
  const admin=await requireAdmin(req,res);if(!admin)return;
  if(!UUID_RE.test(String(req.params.id)))return res.status(400).json({error:"invalid_booking"}); if(await refusedAsOwnBooking(req,res,admin.sc,admin.userId,req.params.id))return;
  return planReply(res,await admin.sc.rpc("rab_payment_case_evidence",{p_booking:req.params.id}));
});
router.post("/rent-a-buddy/admin/segment-settlements/:id",async(req,res)=>{
  const admin=await requireAdmin(req,res); if(!admin)return;
  const id=String(req.params.id),{dueMinor,reference}=req.body??{};
  if(!UUID_RE.test(id)||!Number.isSafeInteger(dueMinor)||dueMinor<0||typeof reference!=="string"||!reference.trim()||reference.length>500)
    return res.status(400).json({error:"invalid_segment_decision"});
  const args={p_admin:admin.userId,p_booking:id,p_due:dueMinor,p_reference:reference.trim()};
  const correction = z.object({
    paymentId:z.string().uuid(), deliveredMilestones:z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).max(32),
    taxCreditMinor:z.number().int().nonnegative().safe(), taxReference:z.string().trim().min(1).max(500).nullable(),
  }).strict().optional().safeParse(req.body?.correction);
  if (!correction.success) return res.status(400).json({error:"invalid_correction"}); if(await refusedAsOwnBooking(req,res,admin.sc,admin.userId,id))return;
  const evidence=correction.data;
  const decide=()=>evidence ? admin.sc.rpc("rab_review_segment_correction",{...args,p_payment:evidence.paymentId,
    p_delivered:evidence.deliveredMilestones,p_tax_credit:evidence.taxCreditMinor,p_tax_reference:evidence.taxReference}) :
    admin.sc.rpc("rab_decide_segment",args);
  const decision=await decide();
  // A refund that is owed is sent; one that was interrupted is picked up where it stopped.
  if(decision.error||!["refund_due","refund_pending","finance_reconciliation"].includes(decision.data?.state))return planReply(res,decision);
  if(!await requireRentBuddyEnabled(admin.sc,res))return;
  const {productionPaymentDeps}=await import("./rentABuddyPayments.js");
  const {settleReviewedSegment}=await import("../services/payments/bookingPayments/refunds.js");
  const refund=await settleReviewedSegment(productionPaymentDeps(admin.sc),{bookingId:id,adminUserId:admin.userId},decision.data);
  if(!refund)return planReply(res,decision);
  if(refund.httpStatus>=400)return res.status(refund.httpStatus).json(refund.body);
  return planReply(res,await decide());
});

/** Whether this person may review this booking: the rule of the database trigger that stores a review. Null: it could not be read. */
async function hasReviewRight(db: any, actor: string, booking: string): Promise<boolean | null> {
  const right = await db.rpc("rab_review_right", { p_actor: actor, p_booking: booking }); return right.error ? null : !!right.data?.length;
} const aboutReviews = (log: RouteLog): RouteLog => ({ error: (about) => log?.error?.(about, "review: the switch of Rent a Buddy could not be read") });
router.get("/rent-a-buddy/bookings/:bookingId/review-right", async (req,res) => {
  const auth=await requireUser(req,res); if(!auth) return;
  const db=sc(auth.client), id=String(req.params.bookingId);
  if(!UUID_RE.test(id)) return res.status(400).json({error:"invalid_booking"});
  const [right,open,receipts]=await Promise.all([hasReviewRight(db,auth.user.id,id),checkRentBuddyEnabled(db),db.rpc("rab_review_receipts",{p_actor:auth.user.id,p_booking:id})]);
  // While the switch is off a review would be refused, so none is offered. A switch that cannot be read says neither.
  if(right===null || right && !open && !await wasReadAsOff(db,aboutReviews(req.log))) return sendPreconditionUnavailable(res,"Review eligibility could not be checked.");
  res.set("Cache-Control","private, no-store"); if (receipts.error) return sendPreconditionUnavailable(res,"Review receipts could not be read.");
  return res.json({eligible:right && open && !receipts.data?.some((r:{authored:boolean})=>r.authored), reviews:receipts.data??[]});
});

router.post("/rent-a-buddy/reviews/:reviewId/appeal", async(req,res)=>{
  const auth=await requireUser(req,res);
  if(!auth) return;
  const {reason}=req.body??{};
  if(!UUID_RE.test(String(req.params.reviewId))||typeof reason!=="string"||!reason.trim()||reason.length>2000)
    return res.status(400).json({error:"invalid_appeal"});
  const out=await againAfterDeadlock(()=>sc(auth.client).rpc("rab_appeal_review",{p_actor:auth.user.id,p_review:req.params.reviewId,p_reason:reason.trim()}));
  if(out.error) return planReply(res,out);
  return res.json({id:out.data});
});

router.get("/rent-a-buddy/admin/review-appeals",async(req,res)=>{
  const admin=await requireAdmin(req,res); if(!admin) return;
  return planReply(res, await admin.sc.from("rab_review_appeals").select("id,review_id,reason,hold_basis,opened_at").is("decided_at",null).order("opened_at").limit(100));
});

router.post("/rent-a-buddy/admin/reviews/:id/eligibility-hold", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { basis, reason } = req.body ?? {};
  if (!UUID_RE.test(String(req.params.id)) || !["attendance", "delivered_segment", "eligibility"].includes(basis)
      || typeof reason !== "string" || !reason.trim() || reason.length > 2000) {
    return res.status(400).json({ error: "invalid_decision" });
  }
  if (await refusedOwnRow(req, res, admin.sc, admin.userId, "rent_buddy_reviews", req.params.id)) return;
  return planReply(res, await againAfterDeadlock(() => admin.sc.rpc("rab_hold_review", {
    p_actor: admin.userId, p_review: req.params.id, p_basis: basis, p_reason: reason.trim(),
  })));
});

router.post("/rent-a-buddy/admin/review-appeals/:id",async(req,res)=>{
  const admin=await requireAdmin(req,res); if(!admin) return;
  const {uphold,reason}=req.body??{};
  if(!UUID_RE.test(String(req.params.id))||typeof uphold!=="boolean"||typeof reason!=="string"||!reason.trim()||reason.length>2000)
    return res.status(400).json({error:"invalid_decision"});
  const appeal=await admin.sc.from("rab_review_appeals").select("review_id").eq("id",req.params.id).maybeSingle();
  if(appeal.error) return sendPreconditionUnavailable(res,"Whose review this is could not be read. Nothing was changed.");
  if(appeal.data&&await refusedOwnRow(req,res,admin.sc,admin.userId,"rent_buddy_reviews",appeal.data.review_id)) return;
  return planReply(res,await againAfterDeadlock(()=>admin.sc.rpc("rab_decide_review_appeal",{p_actor:admin.userId,p_appeal:req.params.id,p_keep:uphold,p_reason:reason.trim()})));
});

router.post("/rent-a-buddy/bookings/:bookingId/review", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  const unread = () => sendPreconditionUnavailable(res, "We could not check whether this booking can be reviewed. Please try again shortly.");
  const open = await checkRentBuddyEnabled(serviceClient); // "not available" is only said of a switch that was read
  if (!open && !await wasReadAsOff(serviceClient, aboutReviews(req.log))) return unread();
  if (!open && !await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { rating, privateNote } = req.body ?? {};
  if (typeof rating !== "number" || !Number.isFinite(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: "invalid_payload", message: "Choose a rating from one to five." }); if (req.body.isPublic === false) return res.status(409).json({ error: "review_not_anonymous", message: "Reviews are not anonymous: the other person on the booking can see whose review it is. Nothing was saved. Choose Public to send it." }); // older apps still offer the choice
  const details = buddyReviewDetails.safeParse(req.body); if (!details.success) return res.status(400).json({ error: "invalid_payload", message: details.error.issues.map((i) => i.message).join("; ") }); const { body: reviewBody, safetyScore, communicationScore, punctualityScore, categoryRatings } = details.data;
  const { data: booking, error: bookingErr } = await serviceClient.from("rent_buddy_bookings").select("*").eq("id", bookingId).maybeSingle();
  if (bookingErr && bookingErr.code !== "22P02") { // 22P02: no id at all, so there is no such booking
    req.log?.error({ err: bookingErr, bookingId }, "review: the booking could not be read");
    return unread();
  }
  if (!booking) return res.status(404).json({ error: "not_found" });

  // Not requireBookingParty: it answers "not yours" for a profile that could not be read.
  const b = booking as any;
  const { data: buddy, error: buddyErr } = await serviceClient.from("rent_buddy_profiles").select("user_id").eq("id", b.buddy_id).maybeSingle();
  if (buddyErr) {
    req.log?.error({ err: buddyErr, bookingId }, "review: the Buddy of the booking could not be read");
    return unread();
  }
  const isTraveler = b.traveler_id === auth.user.id, buddyUserId: string = buddy?.user_id ?? "";
  if (!isTraveler && buddyUserId !== auth.user.id) return res.status(403).json({ error: "forbidden" });
  const role = isTraveler ? "traveler" : "buddy";
  // reviewee must be a profiles.id (user ID), NOT a rent_buddy_profiles.id
  const revieweeId: string = isTraveler ? buddyUserId : b.traveler_id;

  // One review of each person for a booking (the database also has a unique constraint). A list that
  // could not be read looks like "not yet reviewed", so its error is an answer of its own.
  const { data: existingReview, error: existingReviewErr } = await serviceClient
    .from("rent_buddy_reviews")
    .select("id")
    .eq("booking_id", bookingId)
    .eq("reviewer_id", auth.user.id)
    .maybeSingle();
  if (existingReviewErr) {
    req.log?.error({ err: existingReviewErr, bookingId }, "review: duplicate-review check unavailable");
    return sendPreconditionUnavailable(res, "We could not check whether you have already reviewed this booking. Please try again shortly.");
  }
  if (existingReview) return res.status(409).json({ error: "already_reviewed", message: "You have already submitted a review for this booking." });
  const right = await hasReviewRight(serviceClient, auth.user.id, bookingId); if (right === null) return unread();
  if (!right) return res.status(409).json({ error: "verified_segment_required", message: "A review needs a meeting that was confirmed and a service that took place." });
  const { data: review, error } = await againAfterDeadlock(() => serviceClient // it can meet a decision about the other review; nothing of it is stored then
    .from("rent_buddy_reviews")
    .insert({
      booking_id: bookingId,
      reviewer_id: auth.user.id,
      reviewee_id: revieweeId,
      role,
      rating,
      safety_score: safetyScore ?? null,
      communication_score: communicationScore ?? null,
      punctuality_score: punctualityScore ?? null,
      category_ratings: categoryRatings ?? null,
      body: reviewBody ?? null,
      photos: [],
      is_public: false,
      // The database binds the actual segment and effective disclosure policy.
      moderation_status: "pending_moderation",
      updated_at: new Date().toISOString(),
    })
    .select()
    .maybeSingle());

  if(error?.message==="verified_segment_required") return res.status(409).json({error:"verified_segment_required"}); // it changed since it was asked
  if(error?.code==="23505") return res.status(409).json({error:"already_reviewed"});
  if (error) return sendError(res, "db_error", error.message);

  if (typeof privateNote === "string" && privateNote.trim()) {
    // Fire-and-forget, but ISSUED: a bare `void …insert(…)` on a PostgrestBuilder
    // never calls `then()`, so the request was built and discarded and the
    // reviewer's private note was silently thrown away on every submission.
    // The review itself is already committed, so a failed note must not fail the
    // request — but it is logged rather than lost without trace, because this
    // row is content the reviewer typed and nothing else records it.
    void serviceClient
      .from("rent_buddy_review_notes")
      .insert({
        review_id: (review as any)?.id ?? null,
        booking_id: bookingId,
        author_id: auth.user.id,
        note: privateNote.trim().slice(0, 4000),
      })
      .then(
        (res: { error?: unknown } | null | undefined) => {
          if (res?.error) {
            req.log?.error?.(
              { err: res.error, bookingId },
              "rent_buddy_review_notes insert failed — reviewer's private note not stored",
            );
          }
        },
        (err: unknown) => {
          req.log?.error?.(
            { err, bookingId },
            "rent_buddy_review_notes insert threw — reviewer's private note not stored",
          );
        },
      );
  }

  // The authored review receipt records participation. Blind submissions must not change a public activity badge.

  // Publication and subject reputation are derived from moderated, released reviews.
  return res.status(201).json({review,unblinded:review?.is_public===true});
});

// ── Bookings — Report (no immediate trust penalty; admin reviews) ─────────────

router.post("/rent-a-buddy/bookings/:bookingId/report", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { reason = "other", details } = req.body ?? {};

  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("traveler_id, buddy_id")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, booking, auth.user.id, res);
  if (!party) return;

  const { error: reportErr } = await serviceClient.from("rent_buddy_support_reports").insert({ // confidential: never a rent_buddy_disputes row, which both people can read
    booking_id: bookingId,
    reporter_id: auth.user.id,
    ...confidentialReportContent(reason, details, party.isTraveler),
    status: "open",
  }); if (reportErr) return sendError(res, "db_error", reportErr.message); // never ok:true over a report that did not land

  if (typeof details === "string" && details) {
    await scanForPolicyViolations({
      sc: serviceClient,
      text: storable(details),
      sourceType: "report",
      bookingId,
      reporterUserId: auth.user.id,
      // The reported party is whoever is NOT the reporter
      flaggedUserId: party.isTraveler ? party.buddyUserId : (booking as any).traveler_id,
    });
  }

  // Trust Score penalty deferred until admin confirms the report —
  // do NOT emit here to avoid false penalties.

  // Invalidate compass cache for the reporter: dispute state changed
  await invalidateCompassCache(getServiceClient(), auth.user.id, "booking_report");

  return res.status(201).json({ ok: true });
});

// ── Dispute / payment stubs (payment module not yet implemented) ─────────────
// NOTE: POST /api/rent-a-buddy/bookings/:bookingId/cancel is FULLY IMPLEMENTED
//       above (handles status transition to "cancelled" + emit + compass invalidation).
//       The routes below are stubs for features pending payment-module integration.

router.post("/rent-a-buddy/bookings/:bookingId/reschedule", async (req, res) => {
  res.status(501).json({
    error:  "pending_implementation",
    message: "Reschedule requests are not yet implemented. Please contact support.",
  });
});

// POST /api/rent-a-buddy/bookings/:bookingId/dispute
// Either party files a dispute. Opens a rent_buddy_disputes row and moves booking to 'disputed'.
// Allowed statuses: in_progress, completed_pending_traveler_confirmation, completed.
// For completed_pending_traveler_confirmation, must be within dispute_window_expires_at.
router.post("/rent-a-buddy/bookings/:bookingId/dispute", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { reason } = req.body ?? {};

  const VALID_REASONS = ["cash_balance_disagreement", "no_show", "harassment", "policy_violation", "route_violation", "other"];
  if (!reason || !VALID_REASONS.includes(reason)) {
    return res.status(400).json({
      error: "invalid_payload",
      message: `reason must be one of: ${VALID_REASONS.join(", ")}.`,
    });
  }

  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("traveler_id, buddy_id, status, dispute_window_expires_at")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, booking, auth.user.id, res);
  if (!party) return;

  // Already disputed — give a dedicated code so clients can show a targeted message.
  if ((booking as any).status === "disputed") { const opened = await disputeOpenedBy(serviceClient, bookingId, auth.user.id, reason); if (opened) return res.json({ ok: true, disputeId: opened });
    return res.status(409).json({
      error: "already_disputed",
      currentStatus: "disputed",
    });
  }

  // A no-show report is already open — it escalates to a dispute automatically
  // after the grace period. Dedicated code so clients can distinguish
  // "already in process" from "wrong state".
  if ((booking as any).status === "no_show_pending") {
    return res.status(409).json({
      error: "no_show_in_progress",
      currentStatus: "no_show_pending",
    });
  }

  // completed and cancelled are terminal — disputing them would corrupt the final state.
  const disputableStatuses = ["in_progress", "completed_pending_traveler_confirmation"];
  if (!disputableStatuses.includes((booking as any).status)) {
    return res.status(409).json({
      error: "invalid_transition",
      message: `Cannot dispute a booking in status '${(booking as any).status}'.`,
      currentStatus: (booking as any).status,
    });
  }

  // Enforce dispute window for completed_pending_traveler_confirmation
  if ((booking as any).status === "completed_pending_traveler_confirmation") {
    const windowExpiry = (booking as any).dispute_window_expires_at;
    if (windowExpiry && new Date(windowExpiry) < new Date()) {
      return res.status(409).json({
        error: "dispute_window_expired",
        message: "The dispute window has closed. The booking has been automatically completed.",
      });
    }
  }

  const { data: dispute, error: disputeErr } = await serviceClient
    .from("rent_buddy_disputes")
    .insert({ booking_id: bookingId, raised_by: auth.user.id, reason, status: "open" })
    .select("id")
    .maybeSingle();

  if (disputeErr) return sendError(res, "db_error", disputeErr.message);

  const now = new Date().toISOString();
  // ── COMPARE-AND-SET, with the orphan dispute cleaned up ────────────────────
  //
  // The dispute row is inserted first (above) so a booking can never reach
  // `disputed` with nothing to resolve it. That leaves the reverse hole, which
  // this closes: the transition was `.update({status}).eq("id", …)` with no
  // predicate, no `.select()` and no error check, so two concurrent /dispute
  // calls both passed the JS status check and both INSERTED, leaving TWO open
  // disputes on one booking. rentABuddySpec's resolve-dispute reads the open
  // dispute with `.in("status", ["open","reviewing"]).maybeSingle()`, and
  // maybeSingle RAISES on more than one row — so the second dispute made the
  // booking permanently unresolvable through the API, and a failed transition
  // left an open dispute attached to a booking that was never disputed.
  //
  // Zero rows or an error means this request disputed nothing, so the row it
  // just created is deleted (it has been visible to nobody) and the caller is
  // told.
  const { data: disputedRows, error: disputeUpdErr } = await serviceClient
    .from("rent_buddy_bookings")
    .update({ status: "disputed", updated_at: now })
    .eq("id", bookingId)
    .in("status", disputableStatuses)
    .select("id");

  if (disputeUpdErr || affectedRows(disputedRows) === 0) {
    const orphanId = (dispute as any)?.id ?? null;
    if (orphanId) {
      const { error: cleanupErr } = await serviceClient
        .from("rent_buddy_disputes")
        .delete()
        .eq("id", orphanId)
        .eq("status", "open");
      if (cleanupErr) {
        req.log?.error?.({ err: cleanupErr, bookingId, disputeId: orphanId },
          "dispute: transition failed and the orphan dispute row could not be removed — a second open dispute on this booking will break resolve-dispute");
      }
    }
    if (disputeUpdErr) {
      req.log?.error?.({ err: disputeUpdErr, bookingId }, "dispute: booking update failed");
      return res.status(500).json({ error: "update_failed", message: "The dispute could not be opened." });
    }
    const opened = await disputeOpenedBy(serviceClient, bookingId, auth.user.id, reason, orphanId); return opened ? res.json({ ok: true, disputeId: opened }) : res.status(409).json({
      error: "invalid_transition",
      message: "The booking changed state before this dispute was opened. Refresh and try again.",
    });
  }

  recordBookingEvent(serviceClient, req.log, {
    booking_id: bookingId, actor_user_id: auth.user.id, event: "dispute_opened",
    from_status: (booking as any).status, to_status: "disputed",
    metadata: { reason, dispute_id: (dispute as any)?.id ?? null },
  });

  void emitBookingMilestone(serviceClient, bookingId, auth.user.id, "rent_buddy_disputed",
    "A dispute has been opened. Our team will review and reach out within 24 hours.");
  void emitBookingCard(serviceClient, bookingId, auth.user.id, "disputed");

  const notifyTargetId = party.isTraveler
    ? party.buddyUserId
    : (booking as any).traveler_id as string;
  if (notifyTargetId) {
    await notifyBookingParty(getServiceClient(), notifyTargetId, "rent_buddy.dispute_opened", bookingId);
  }

  return res.json({ ok: true, disputeId: (dispute as any)?.id ?? null });
});

// GET /api/rent-a-buddy/bookings/:bookingId/dispute
// Returns the open dispute for a booking, if any.
router.get("/rent-a-buddy/bookings/:bookingId/dispute", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("traveler_id, buddy_id, status")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, booking, auth.user.id, res);
  if (!party) return;

  // Every dispute row of the booking, and the events that say which of them
  // moved it. Taking the newest row first and asking afterwards whether the
  // caller may see it let a report of an earlier release hide a real dispute.
  // A failed read is an error, never "there is no dispute".
  const [rows, moves] = await readDisputeEvidence(serviceClient, bookingId);
  const disputeReadErr = rows.error ?? moves.error;
  if (disputeReadErr) return sendError(res, "db_error", disputeReadErr.message);

  return res.json({ dispute: partyDispute(rows.data ?? [], moves.data ?? [], (booking as any).status, auth.user.id) });
});

router.get("/rent-a-buddy/bookings/:bookingId/refund-eligibility", async (req, res) => {
  res.status(501).json({
    error:  "pending_implementation",
    message: "Refund eligibility check is not yet implemented. See cancellation policy for manual refund guidance.",
  });
});

// POST /api/rent-a-buddy/bookings/:bookingId/no-show
// Either party reports the other did not appear. Creates a safety checkin, opens a dispute,
// and moves the booking to 'disputed'. Works for confirmed or in_progress bookings.
router.post("/rent-a-buddy/bookings/:bookingId/no-show", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { note } = req.body ?? {};

  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("traveler_id, buddy_id, status")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, booking, auth.user.id, res);
  if (!party) return;

  // Reject duplicates: if the booking is already in a no-show or disputed state,
  // return a specific 409 so callers can distinguish idempotency conflicts from
  // genuinely invalid transitions. Mirrors the same guard in rentABuddySpec.ts.
  if ((booking as any).status === "no_show_pending" || (booking as any).status === "disputed") {
    return res.status(409).json({ error: "already_reported", status: (booking as any).status });
  }

  const noShowAllowedStatuses = NO_SHOW_REPORTABLE_STATUSES;
  if (!noShowAllowedStatuses.includes((booking as any).status as any)) {
    return res.status(409).json({
      error: "invalid_transition",
      message: "No-show can only be reported for confirmed or in-progress bookings.",
      currentStatus: (booking as any).status,
    });
  }

  // Record the no-show as a safety checkin using the spec-required 'could_not_find' value.
  // Fail closed: return an error if the row is not created.
  const { error: noShowCheckinErr } = await serviceClient.from("rent_buddy_safety_checkins").insert({
    booking_id: bookingId,
    user_id: auth.user.id,
    checkin_type: "could_not_find",
    response: note ?? null,
  });
  if (noShowCheckinErr) return sendError(res, "db_error", noShowCheckinErr.message);

  // Enter a 2-hour grace period instead of opening a dispute immediately.
  // The other party has this window to submit their account.
  // The expiry sweeper escalates no_show_pending → disputed after the grace period.
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const graceExpiry = new Date(nowMs + 2 * 3600 * 1000).toISOString();

  // Compare-and-set. Same rule as /cancel and /complete: the required source
  // status rides in the SAME statement as the write, and `.select("id")` makes
  // it RETURNING so a zero-row match is visible. Checking the status in JS and
  // then writing unconditionally lets a concurrent transition be stomped —
  // and, because supabase-js RESOLVES on a DB error, let a failed write answer
  // 200.
  const { data: pendingRows, error: noShowUpdErr } = await serviceClient
    .from("rent_buddy_bookings")
    .update({ status: "no_show_pending", no_show_grace_expires_at: graceExpiry, updated_at: now })
    .eq("id", bookingId)
    .in("status", [...noShowAllowedStatuses])
    .select("id");

  if (noShowUpdErr) {
    const refusal = bookingChangeRefusal(noShowUpdErr, "checkin");
    if (refusal) return res.status(409).json(refusal);
    req.log?.error?.({ err: noShowUpdErr, bookingId }, "no-show: booking update failed");
    return res.status(500).json({ error: "update_failed", message: "The no-show report could not be applied." });
  }
  if (affectedRows(pendingRows) === 0) {
    // The safety check-in above stands — it is a report, and it happened — but
    // no transition did, so no grace period is claimed and the sweeper is not
    // handed a booking it should escalate.
    return res.status(409).json({
      error: "invalid_transition",
      message: "The booking changed state before this no-show report was applied. Refresh and try again.",
      currentStatus: (booking as any).status,
    });
  }

  recordBookingEvent(serviceClient, req.log, {
    booking_id: bookingId, actor_user_id: auth.user.id, event: "no_show_reported",
    from_status: (booking as any).status, to_status: "no_show_pending",
    metadata: {
      reported_by: party.isTraveler ? "traveler" : "buddy",
      grace_expires_at: graceExpiry,
    },
  });

  void emitBookingMilestone(serviceClient, bookingId, auth.user.id, "rent_buddy_no_show",
    "A no-show was reported. The other party has 2 hours to respond before a dispute is opened.");

  const notifyTargetId = party.isTraveler
    ? party.buddyUserId
    : (booking as any).traveler_id as string;
  if (notifyTargetId) {
    await notifyBookingParty(getServiceClient(), notifyTargetId, "rent_buddy.no_show_reported", bookingId);
  }

  return res.json({ ok: true, disputeId: null, gracePeriodExpiresAt: graceExpiry });
});

// ── Safety routes ─────────────────────────────────────────────────────────────

router.post("/rent-a-buddy/bookings/:bookingId/safety/checkin", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { checkinType, response: checkinResponse } = req.body ?? {};
  if (!checkinType) return res.status(400).json({ error: "invalid_payload", message: "checkinType required." });  if (!RENT_BUDDY_CHECKIN_TYPES.includes(checkinType)) return res.status(400).json({ error: "invalid_payload", message: "checkinType is not a known check-in type." });  // tm-followups: the enum refuses anything else, and that refusal was discarded below

  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("traveler_id, buddy_id")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, booking, auth.user.id, res);
  if (!party) return;

  const { error: checkinErr } = await serviceClient.from("rent_buddy_safety_checkins").insert({
    booking_id: bookingId,
    user_id: auth.user.id,
    checkin_type: checkinType,
    response: storable(checkinResponse ?? null),
  }); if (checkinErr) { req.log?.error?.({ err: checkinErr, bookingId, checkinType }, "rent_buddy_safety_checkins insert failed"); return res.status(500).json({ error: "db_error", message: "Could not record the check-in." }); }  // never ok:true over a check-in that did not land

  // Which check-ins mean distress, and the alert they make, is one list for this
  // route and POST …/check-in (lib/rentBuddyDistress.ts).
  //
  // target_user_id is what the repeat-abuse scanner counts by
  // (run-risk-scan skips every row whose target is falsy), so without it the
  // `repeated_distress_checkins` threshold could never fire. The target is the
  // COUNTER-PARTY: the person raising distress is not the subject of it.
  //
  // EXCEPT for an "end_early" signal, which stays untargeted for the same
  // reason the end-early endpoint does — finishing early is ambiguous
  // (illness, weather, a changed schedule) and naming the other party would
  // manufacture an accusation out of a often-blameless event. Better an
  // uncounted signal than a wrong one.
  //
  // The answer is about the check-in, which is stored. An alert that could not
  // be stored does not change it: the server logs that loudly and tries again
  // from memory every few seconds (storeSafetyAlert), because the person has no
  // button that would send the alert alone.
  //
  // The other route made no alert at all until 2026-12-18, whatever the person
  // had said there. Both keep the answer they always gave: this one ok:true, the
  // other one the stored check-in. Neither waits longer than three seconds for
  // the alert.
  await alertOnDistress(serviceClient, req.log, {
    bookingId,
    booking,
    actorId: auth.user.id, buddyUserId: party.buddyUserId,
    type: checkinType,
    response: checkinResponse,
  });

  return res.json({ ok: true });
});

// For installed apps. The new app sends every alert to POST /rent-a-buddy/safety/alert
// (at the foot of this file) and comes here only when a server does not know that
// route yet. Both find the booking with the same function (placeAlert) and store the
// alert with the same one (storeCallForHelp). The difference is that this route has a
// booking in its address: a booking that does not exist, or that is not theirs, is
// refused as before.
//
// A booking that could NOT BE READ is something else. It was answered "not found"
// until 2026-12-23, and the alert was lost. Now the alert is stored with that id
// marked as not verified, and it is looked at again before anybody is told. It is the
// same with the switch: only one that was really read as off refuses the person.
router.post("/rent-a-buddy/bookings/:bookingId/safety/feel-unsafe", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res, "goes on")) return;

  const { bookingId } = req.params;
  const place = await placeAlert(
    serviceClient, req.log, auth.user.id,
    { id: bookingId, chosen: !wasGuessed(req.body) }, // a booking that a person chose stays; one that the app only guessed gives way to the meeting of now
    { offset: req.body?.tzOffsetMinutes },
  );
  if (place.named === "missing") return res.status(404).json({ error: "not_found" });
  if (place.named === "foreign") return res.status(403).json({ error: "forbidden" });

  // The safety event is written FIRST and its failure is fatal: this row is the
  // alert. Administrators read it in GET /admin/safety/events?status=open, and
  // the notice that tells them to look is made from it (buddySafetyAlertNotifier). If
  // it does not land, nobody has been told, and answering {ok:true} would tell a
  // traveller who has just said they feel unsafe that the safety team is on it.
  // It is tried again from memory all the same.
  //
  // Secondary, in the same function: a mark on the booking. The alert is stored and
  // names its booking, so a mark that fails is only logged: an error would say that
  // nobody was told.
  if (!await storeCallForHelp(serviceClient, req.log, auth.user.id, req.body, place)) {
    return sendError(res, "db_error", "The alert could not be stored yet.");
  }

  // The app is told when the alert is not about the booking it named.
  return res.json({
    ok: true,
    ...(place.moved || (place.unread && !place.certain) ? { about: await answerAbout(serviceClient, place, auth.user.id) } : {}),
  });
});

router.post("/rent-a-buddy/bookings/:bookingId/safety/end-early", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  // `status` was NOT selected here, which is the root of the defect below: a
  // guard is impossible without reading the column.
  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("traveler_id, buddy_id, status, category, telegraph_thread_id, stay_connected_traveler, stay_connected_buddy")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, booking, auth.user.id, res);
  if (!party) return;

  // ── Status guard ────────────────────────────────────────────────────────────
  // This handler previously wrote status:"completed" unconditionally, from ANY
  // state. That let either party end a booking that had never started, and —
  // the serious case — let a party close a booking that was `disputed`, taking
  // the outcome away from the admin resolution route. Someone losing a dispute
  // could simply end it themselves, and the write also stamped
  // safety_status:"emergency", injecting a false safety signal into the record.
  //
  // in_progress is the ONLY legitimate source state:
  //   requested/pending/scheduled — never started; /cancel already covers these,
  //     and writing "completed" would fabricate a session that did not happen
  //     (and open a review window for it).
  //   completed / cancelled_by_* / declined / expired — terminal.
  //   completed_pending_traveler_confirmation — ending it would destroy the
  //     traveller's dispute window.
  //   disputed / no_show_pending — an adjudication is in flight and the admin
  //     route and the sweeper own the outcome.
  if ((booking as any).status !== "in_progress") {
    const kept = await keptReasonAfterTheEnd({ serviceClient, bookingId, actorId: auth.user.id, status: (booking as any).status, words: req.body, log: req.log, res }); if (kept === "answered") return; return res.status(409).json({ ...kept,
      error: "invalid_transition",
      message: `Cannot end a booking in status '${(booking as any).status}'. Only an in-progress session can be ended early.`,
      currentStatus: (booking as any).status,
    });
  }

  // Mirror the canonical completion route: a buddy ending the session leaves the
  // traveller a 24h dispute window rather than closing it outright. Without this
  // the guard would still leave the buddy-side dispute-window bypass open. The
  // request sweeper closes the window automatically, so nothing gets stuck.
  const nowMs = Date.now();
  const disputeWindowH = 24;
  const disputeWindowExpiresAt = party.isBuddy
    ? new Date(nowMs + disputeWindowH * 3600 * 1000).toISOString()
    : null;
  const finalStatus = party.isBuddy ? "completed_pending_traveler_confirmation" : "completed";
  const now = new Date(nowMs).toISOString();

  // Conditional write: re-asserting the status makes this a compare-and-set, so
  // a dispute opened between the read above and this write cannot be clobbered.
  const { data: updated, error: updateErr } = await serviceClient
    .from("rent_buddy_bookings")
    .update({
      status: finalStatus,
      completed_at: now,
      ...(disputeWindowExpiresAt ? { dispute_window_expires_at: disputeWindowExpiresAt } : {}),
      safety_status: "emergency",
      updated_at: now,
    })
    .eq("id", bookingId)
    .eq("status", "in_progress")
    .select("id");

  if (updateErr) {
    req.log?.error({ err: updateErr, bookingId }, "end-early: booking update failed");
    return res.status(500).json({ error: "update_failed" });
  }
  if (!updated || (updated as any[]).length === 0) {
    // Lost the race — something else moved the booking after our read. What the person says is kept all the same.
    const kept = await keptReasonAfterTheEnd({ serviceClient, bookingId, actorId: auth.user.id, status: null, words: req.body, log: req.log, res }); if (kept === "answered") return; return res.status(409).json({ ...kept,
      error: "invalid_transition",
      message: "The booking changed state. Refresh and try again.",
    });
  } const alertId = exitAlertId(bookingId, auth.user.id); exitsBeingStored.add(alertId); recordSafetyExit({ serviceClient, booking, bookingId, auth, isBuddyCompleting: party.isBuddy, disputeWindowH, finalStatus }, disputeWindowExpiresAt, req.log); // not awaited: the exit never waits for what the other person is told

  // The safety event is the point of this endpoint, so it is written even if the
  // audit row fails.
  //
  // target_user_id is deliberately left NULL. Ending early is genuinely
  // ambiguous — illness, weather, a changed schedule, or the counter-party's
  // conduct — and the handler cannot tell which. `end_early` is not one of the
  // risk-scan threshold types, so nothing is made inert by omitting it, whereas
  // populating it would manufacture an accusation against the other party out of
  // what is often a blameless early finish.
  // "Written even if the audit row below fails" was the intent, but the write was
  // never checked, so a failure of THIS row was silent too — the endpoint's whole
  // point vanishing while it answered {ok:true}. supabase-js resolves on a
  // rejected write, so the check has to be explicit.
  // The session is over either way. An alert that is refused, or not stored within
  // three seconds, is tried again from memory, and the person may press again:
  // keptReasonAfterTheEnd (at the foot) then stores it.
  const alert = await storeSafetyAlert(serviceClient, req.log, {
    id: alertId,
    booking_id: bookingId,
    actor_user_id: auth.user.id,
    event_type: "end_early", metadata: saidBy(req.body),
  }).finally(() => exitsBeingStored.delete(alertId));
  if (alert === "kept") return exitReportNotStored(res, finalStatus);

  // The booking event, and the message, card, notification and counters that an
  // ordinary completion has, were started right after the status changed
  // (recordSafetyExit, at the foot), also when the safety event above failed:
  // the other person sees the new status either way, and a completion without
  // its usual signs would tell them that the safety exit was used. Owner,
  // 2026-12-18: reports are confidential. Nothing here waits for them, and
  // their failure is logged, because a safety exit must never be delayed or
  // refused over a notice. The stored event keeps its own name, "ended_early",
  // for administrators and for the person who left; toPartyBookingEvent shows
  // the other person the ordinary completion. The other person is not told that
  // anybody used a safety button, in any answer of this file.

  return res.json({ ok: true, status: finalStatus });
});

router.post("/rent-a-buddy/bookings/:bookingId/safety/emergency-phrase", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res, "goes on")) return;

  // The same rule as feel-unsafe: only what was really read as wrong is refused. A
  // booking that could not be read, or not in time, is noted as not verified, and it
  // is looked at again before anybody is told. The other meetings of now are noted too.
  const { bookingId } = req.params;
  const place = await placeAlert(serviceClient, req.log, auth.user.id,
    { id: bookingId, chosen: true }, { offset: req.body?.tzOffsetMinutes });
  if (place.named === "missing") return res.status(404).json({ error: "not_found" });

  // Emergency phrase is traveler-ONLY — buddy cannot trigger it
  const booking = place.first?.row;
  if (place.named === "foreign" || (booking && booking.traveler_id !== auth.user.id)) {
    return res.status(403).json({ error: "forbidden" });
  }

  // This is the highest-consequence threshold in the risk scan (2 events in 30
  // days -> under_review), and it could never fire: the event was written with
  // no target_user_id, and the scan counts strictly by that column.
  //
  // The endpoint is traveller-only, so the target is unambiguously the buddy —
  // no judgement call, unlike the end-early case. Resolved through
  // rent_buddy_profiles because buddy_id is a profile id; coerced to null rather
  // than "" because target_user_id is an FK to profiles.id. Without the Buddy the
  // event still records that this happened, so it waits only a moment for them.
  let emergencyTargetUserId: string | null = null;
  if (booking) {
    const { data: bp, error } = await within<{ data: any; error: unknown }>(TARGET_MS, "the Buddy of the booking", Promise.resolve(serviceClient
      .from("rent_buddy_profiles")
      .select("user_id")
      .eq("id", booking.buddy_id)
      .maybeSingle())).catch((err: unknown) => ({ data: null, error: err }));
    if (error) req.log?.error?.({ err: error, bookingId }, "emergency-phrase: the Buddy could not be read — the alert is stored without them");
    emergencyTargetUserId = (bp?.user_id as string | undefined) || null;
  }

  // Emergency phrase — the highest-stakes write in this file. It is the only
  // record that a traveller used the duress phrase, and it is checked for the
  // same reason as feel-unsafe: a discarded error meant the phrase was triggered,
  // nothing was recorded, and the traveller still saw the reassuring prompt.
  // One that is refused, or not answered, is tried again from memory.
  const alertId = randomUUID();
  const alert = await storeSafetyAlert(serviceClient, req.log, {
    id: alertId,
    booking_id: booking?.id ?? null,
    actor_user_id: auth.user.id,
    target_user_id: emergencyTargetUserId,
    event_type: "emergency_phrase_triggered",
    metadata: { phrase: "I need to check my passport", about: place.about },
  });
  if (alert === "kept") return sendError(res, "db_error", "The alert could not be stored yet.");

  if (booking) { // secondary, as in feel-unsafe
    const { error: checkRequestedError } = await within(MARK_MS, "marking the booking", Promise.resolve(serviceClient.from("rent_buddy_bookings")
      .update({ safety_status: "check_requested" }) // not updated_at: both people can read it
      .eq("id", bookingId).neq("safety_status", "emergency"))).catch((err: unknown) => ({ error: err })); // the stronger flag stays
    if (checkRequestedError) req.log?.error?.({ err: checkRequestedError, bookingId, alertId }, "emergency-phrase: the alert is stored, but the booking could not be marked");
  }

  // Private prompt — returned to traveler ONLY. Buddy is never informed.
  return res.json({
    travelerOnly: true,
    prompt: "Are you okay? Only you can see this message.",
    options: [
      { id: "ok",             label: "I am okay" },
      { id: "end_booking",    label: "End booking now" },
      { id: "share_location", label: "Share location with Trusted Circle" },
      { id: "safe_return",    label: "Start Safe Return" },
      { id: "contact_support",label: "Contact support" },
      { id: "emergency",      label: "Use emergency button" },
    ],
  });
});

// ── Application ───────────────────────────────────────────────────────────────

router.get("/rent-a-buddy/apply", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const [{ data }, { data: profileRow }] = await Promise.all([
    serviceClient
      .from("rent_buddy_applications")
      .select("*")
      .eq("user_id", auth.user.id)
      .maybeSingle(),
    serviceClient
      .from("rent_buddy_profiles")
      .select("display_name, bio, hourly_rate_usd, availability_blocks, preferred_meetup_zones")
      .eq("user_id", auth.user.id)
      .maybeSingle(),
  ]);

  return res.json({ application: mapApplication(data, profileRow) });
});

router.post("/rent-a-buddy/apply", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const applyRollout = await checkRentBuddyAccess({
    sc: serviceClient, userId: auth.user.id, city: req.body?.city, action: "apply",
  });
  if (!applyRollout.allowed) {
    return res.status(applyRollout.httpStatus).json({ error: applyRollout.code, message: applyRollout.message });
  }

  const {
    city, country, categories = [], languages = [], motivation, socialLinks = {},
    displayName, bio, hourlyRateUsd, availability, zones, photos,
  } = req.body ?? {};
  if (!city) return res.status(400).json({ error: "invalid_payload", message: "city required." }); if (await refuseMinorAsBuddy(serviceClient, res, auth.user.id, "them")) return; if(!await requireLayoverSpecialistDeclaration(serviceClient,res,auth.user.id,categories))return; if (await refuseOthersBuddyMedia(res, serviceClient, auth.user.id, [photos])) return;
  const sent = await readOwnApplication(serviceClient, auth.user.id, req.body); if (sent.error) return sendError(res, "db_error", sent.error.message); if (sent.repeated) return res.status(201).json(applicationAnswer(sent.stored, sent.page)); const start = await readBuddyPage(serviceClient, auth.user.id), at = timeAfter(sent.stored?.updated_at, sent.stored?.reviewed_at, start.row?.updated_at); if (start.error) return sendError(res, "db_error", start.error.message);
  if (motivation) {
    const matches = await scanForPolicyViolations({
      sc: serviceClient, text: motivation, sourceType: "profile", flaggedUserId: auth.user.id,
    });
    await applyPolicySeverity({ sc: serviceClient, userId: auth.user.id, matches });
  }

  if (bio && typeof bio === "string") {
    const bioMatches = await scanForPolicyViolations({
      sc: serviceClient, text: bio, sourceType: "profile", flaggedUserId: auth.user.id,
    });
    await applyPolicySeverity({ sc: serviceClient, userId: auth.user.id, matches: bioMatches });
  }

  const application = {
        user_id: auth.user.id,
        city,
        country: country ?? null,
        categories,
        languages,
        motivation: motivation ?? null,
        social_links: socialLinks,
        policy_accepted: true,
        policy_accepted_at: at,
        status: "pending",
        updated_at: at,
  };
  // Over the state that was read, so that a decision made in between stands.
  // The same application again is not written a second time.
  const { data, error } = sent.same && sent.stands
    ? { data: sent.stored, error: null }
    : !sent.stored
      ? await serviceClient.from("rent_buddy_applications")
        .upsert(application, { onConflict: "user_id", ignoreDuplicates: true }).select().maybeSingle()
      : await serviceClient.from("rent_buddy_applications").update(application)
        .eq("id", sent.stored.id).eq("status", sent.stored.status).select().maybeSingle();
  if (error) return sendError(res, "db_error", error.message);
  if (!data) return answerAppliedMeanwhile(res, serviceClient, auth.user.id, req.body);

  // Persist wizard-collected profile fields atomically with the application
  // so admin review has complete data without requiring a separate profile-patch call.
  const profilePatch: Record<string, any> = {
    user_id: auth.user.id,
    city,
    country: country ?? null,
    languages,
    updated_at: at,
  };
  if (typeof displayName === "string")                              profilePatch.display_name         = displayName;
  if (typeof bio === "string")                                      profilePatch.bio                  = bio;
  if (typeof hourlyRateUsd === "number" && Number.isFinite(hourlyRateUsd)) profilePatch.hourly_rate_usd = hourlyRateUsd;
  if (Array.isArray(availability))                                  profilePatch.availability_blocks  = availability;
  if (Array.isArray(zones))                                         profilePatch.preferred_meetup_zones = zones;
  if (Array.isArray(photos) && photos.length > 0)                   profilePatch.gallery_urls           = photos;

  const againError = await endRejection(serviceClient, start.row, at); if (againError) return sendError(res, "db_error", againError.message); const { data: profileRow, error: profileError } = await serviceClient
    .from("rent_buddy_profiles")
    .upsert(profilePatch, { onConflict: "user_id" })
    .select("display_name, bio, hourly_rate_usd, availability_blocks, preferred_meetup_zones")
    .maybeSingle();

  if (profileError) return sendError(res, "db_error", profileError.message);
  // The categories of a page that is live are the ones that were approved: the next approval writes the new ones.
  // Applied again after a rejection: the page waits for a decision again (endRejection), and gets them as well.
  const { error: waitingError } = await serviceClient.from("rent_buddy_profiles").update({ categories }).eq("user_id", auth.user.id).eq("status", "pending");
  if (waitingError) return sendError(res, "db_error", waitingError.message);

  return res.status(201).json(
    applicationAnswer(data, profileRow),
  );
});

// ── Buddy me profile ──────────────────────────────────────────────────────────

router.get("/rent-a-buddy/me/profile", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data } = await serviceClient
    .from("rent_buddy_profiles")
    .select("*")
    .eq("user_id", auth.user.id)
    .maybeSingle();

  return res.json({ profile: mapProfile(data) });
});

router.patch("/rent-a-buddy/me/profile", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const meProfileRollout = await checkRentBuddyAccess({ sc: serviceClient, userId: auth.user.id, action: "read" });
  if (!meProfileRollout.allowed) return res.status(meProfileRollout.httpStatus).json({ error: meProfileRollout.code, message: meProfileRollout.message });

  const body = req.body ?? {}; if (await refuseOthersBuddyMedia(res, serviceClient, auth.user.id, [body.introVideoUrl, body.coverPhotoUrl, body.galleryUrls])) return;
  const patch: Record<string, any> = { updated_at: new Date().toISOString() };
  if (body.displayName !== undefined)  patch.display_name   = body.displayName;
  if (body.tagline !== undefined)       patch.tagline        = body.tagline;
  if (body.bio !== undefined)           patch.bio            = body.bio;
  if (body.introVideoUrl !== undefined) patch.intro_video_url = body.introVideoUrl;
  if (body.languages !== undefined)     patch.languages      = body.languages;
  if (body.coverPhotoUrl !== undefined) patch.cover_photo_url = body.coverPhotoUrl;
  if (body.galleryUrls !== undefined)   patch.gallery_urls   = body.galleryUrls;
  if (body.vibeTags !== undefined)      patch.vibe_tags      = body.vibeTags;
  if (body.maxGroupSize !== undefined)  patch.max_group_size = body.maxGroupSize;
  if (body.preferredMeetupZones !== undefined) patch.preferred_meetup_zones = body.preferredMeetupZones;

  // Approximate meetup-base pin (privacy-safe, neighbourhood-level — never a
  // home address). Both coordinates must be set together; null clears the pin.
  if (body.meetupBaseLat !== undefined || body.meetupBaseLng !== undefined) {
    const latRaw = body.meetupBaseLat;
    const lngRaw = body.meetupBaseLng;
    if (latRaw === null && lngRaw === null) {
      patch.meetup_base_lat = null;
      patch.meetup_base_lng = null;
    } else if (
      typeof latRaw === "number" && Number.isFinite(latRaw) && latRaw >= -90 && latRaw <= 90 &&
      typeof lngRaw === "number" && Number.isFinite(lngRaw) && lngRaw >= -180 && lngRaw <= 180
    ) {
      patch.meetup_base_lat = roundMeetupCoord(latRaw); // about 100 m, as the page promises, whoever sends it
      patch.meetup_base_lng = roundMeetupCoord(lngRaw);
    } else {
      return res.status(400).json({
        error: "invalid_meetup_base",
        message: "meetupBaseLat and meetupBaseLng must both be valid coordinates, or both null to clear.",
      });
    }
  }

  if (body.bio) {
    const matches = await scanForPolicyViolations({
      sc: serviceClient, text: body.bio, sourceType: "profile", flaggedUserId: auth.user.id,
    });
    await applyPolicySeverity({ sc: serviceClient, userId: auth.user.id, matches });
  }

  { const { error: refused } = await serviceClient.from("rent_buddy_profiles").update(patch).eq("user_id", auth.user.id); if (refused) return sendError(res, "db_error", refused.message); }
  return res.json({ ok: true });
});

router.patch("/rent-a-buddy/me/availability", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp } = await serviceClient
    .from("rent_buddy_profiles")
    .select("id")
    .eq("user_id", auth.user.id)
    .maybeSingle();
  if (!bp) return res.status(404).json({ error: "profile_not_found" });

  const { entries = [] } = req.body ?? {};
  for (const e of entries as any[]) {
    { const { error: refused } = await serviceClient.from("rent_buddy_availability").upsert(
      {
        buddy_id: (bp as any).id, date: e.date,
        time_slots: e.timeSlots ?? [], is_available: e.isAvailable ?? true, notes: e.notes ?? null,
      },
      { onConflict: "buddy_id,date" },
    ); if (refused) return sendError(res, "db_error", refused.message); }
  }
  return res.json({ ok: true });
});

router.get("/rent-a-buddy/me/requests", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp, error: profileErr } = await serviceClient
    .from("rent_buddy_profiles")
    .select("id")
    .eq("user_id", auth.user.id)
    .maybeSingle();
  if (profileErr) return sendError(res, "db_error", profileErr.message); if (!bp) return res.json({ requests: [] });

  // What has not begun, the meeting of now FIRST, and sessions that ended a moment
  // ago (the rule in lib/rentBuddySessionNow.ts). The Buddy's Safety Tools find here whom an
  // emergency alert, a report and a cash flag are about. Until 2026-12-23 a running
  // session was missing, so they found no booking, or the meeting of another day.
  // Installed older apps look for "in_progress" first, then "scheduled", and pass
  // over every other status, so they find the right one without an update.
  const { data, error, names, starts } = await buddySafetyBookings(serviceClient, req.log, (bp as any).id, req.query.old === "1"); // an app that asks for old open sessions knows the rule
  // Never "no booking" when it could not be read.
  if (error) return sendError(res, "db_error", error.message);
  return res.json({ requests: data.map((row) => ({ ...mapBooking(row), ...(starts.has(row.id) ? { startsAt: starts.get(row.id) } : {}), travelerName: names.get(row.id) ?? null })) });
});

// ── Saved ─────────────────────────────────────────────────────────────────────

router.get("/rent-a-buddy/saved", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  // Whom a block parts is not on this list either, as in search and in /me/saved-buddies: a card carries a name and a photo.
  const { data, error } = await serviceClient
    .from("rent_buddy_saved")
    .select(`buddy_id, rent_buddy_profiles(${BUDDY_PUBLIC_COLUMNS}, admin_status, risk_hold)`)
    .eq("user_id", auth.user.id);
  const blocked = await fetchBlockedSet(serviceClient as any, auth.user.id);
  const live = (data ?? []).map((row: any) => row.rent_buddy_profiles).filter((buddy: any) => isLiveOffer(buddy) && !blocked?.has(buddy.user_id)), cards = await ofOpenAccounts<any>(serviceClient, auth.user.id, live, "saved Buddies");
  if (error || !blocked || !cards) return sendError(res, "degraded_unavailable", "Your saved Buddies could not be loaded. Please try again."); // never "none saved"
  // An offer that was stopped, or whose Buddy's account is closed, has no card; it stays saved.
  return res.json({ saved: cards.map((buddy: any) => mapProfile(buddy)) });
});

router.post("/rent-a-buddy/saved/:buddyId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  { const { error: refused } = await serviceClient.from("rent_buddy_saved").upsert({ user_id: auth.user.id, buddy_id: req.params.buddyId }); if (refused) return sendError(res, "db_error", refused.message); }
  await syncFavoritesCount(serviceClient, req.params.buddyId);
  return res.json({ ok: true });
});

router.delete("/rent-a-buddy/saved/:buddyId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  { const { error: refused } = await serviceClient.from("rent_buddy_saved").delete().eq("user_id", auth.user.id).eq("buddy_id", req.params.buddyId); if (refused) return sendError(res, "db_error", refused.message); }
  await syncFavoritesCount(serviceClient, req.params.buddyId);
  return res.json({ ok: true });
});

// ── Waitlist ──────────────────────────────────────────────────────────────────

router.get("/rent-a-buddy/waitlist", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  // `.neq("status","cancelled")`: DELETE /rent-a-buddy/waitlist/:waitlistId is a
  // SOFT cancel (status = 'cancelled'), so without this filter a cancelled entry
  // kept coming back in this list and the cancel read as a no-op. 'cancelled' is
  // a real label of rent_buddy_waitlist_status_check
  // (active | matched | expired | cancelled — baseline:rent_buddy_waitlist).
  const { data, error } = await serviceClient
    .from("rent_buddy_waitlist")
    .select("id, city, category, created_at")
    .eq("user_id", auth.user.id)
    .neq("status", "cancelled")
    .order("created_at", { ascending: false });
  if (error) return sendError(res, "db_error", error.message); // never "on no waitlist"

  return res.json({ waitlist: (data ?? []).map((r: any) => ({ id: r.id, city: r.city, category: r.category, createdAt: r.created_at })) });
});

router.post("/rent-a-buddy/waitlist", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { city, category, lat, lng, desiredDate, desiredTime, budgetUsd, notes } = req.body ?? {};
  if (!city) return res.status(400).json({ error: "invalid_payload", message: "city required." });

  const latPresent = typeof lat === "number" && Number.isFinite(lat);
  const lngPresent = typeof lng === "number" && Number.isFinite(lng);
  if (latPresent !== lngPresent) {
    return res.status(400).json({ error: "invalid_payload", message: "lat and lng must both be provided together." });
  }

  const waitlistRollout = await checkRentBuddyAccess({
    sc: serviceClient, userId: auth.user.id,
    city, category, action: "waitlist",
  });
  if (!waitlistRollout.allowed) {
    return res.status(waitlistRollout.httpStatus).json({ error: waitlistRollout.code, message: waitlistRollout.message });
  }

  // `status`, `notified_at` and `expires_at` too: the row may be left from an earlier wait in this city, cancelled or over.
  const { error: joinError } = await serviceClient.from("rent_buddy_waitlist").upsert(
    {
      user_id: auth.user.id, city, category: category ?? null, status: "active", notified_at: null, expires_at: null,
      lat: typeof lat === "number" && Number.isFinite(lat) ? lat : null,
      lng: typeof lng === "number" && Number.isFinite(lng) ? lng : null,
      desired_date: typeof desiredDate === "string" && desiredDate ? desiredDate.slice(0, 32) : null,
      desired_time: typeof desiredTime === "string" && desiredTime ? desiredTime.slice(0, 32) : null,
      budget_usd: typeof budgetUsd === "number" && Number.isFinite(budgetUsd) ? budgetUsd : null,
      notes: typeof notes === "string" && notes ? notes.slice(0, 2000) : null,
    },
    { onConflict: "user_id,city" },
  );
  if (joinError) return sendError(res, "db_error", joinError.message); // "You're on the list" only when it is so

  return res.status(201).json({ ok: true });
});

/**
 * DELETE /rent-a-buddy/waitlist/:city — leave the waitlist for a CITY.
 *
 * ROUTE SHADOWING. rentABuddyMarketplace.ts also declares
 * `DELETE /rent-a-buddy/waitlist/:waitlistId`, which cancels ONE waitlist entry
 * by its id. routes/index.ts mounts rentABuddy BEFORE rentABuddyMarketplace, so
 * this handler matched first and swallowed every id-shaped request:
 * `GET /rent-a-buddy/waitlist` hands the client `{ id, city, category }` rows,
 * the client deleted by `id`, and this handler compared that uuid against the
 * `city` column, deleted 0 rows and answered `{ ok: true }` — silent success,
 * the entry still on the waitlist.
 *
 * A uuid is not a city name, so the two paths are unambiguous in practice. When
 * the parameter is a uuid this handler hands the request on with next(), and the
 * marketplace handler — which owns the by-id semantics (soft cancel, ownership
 * scoped by user_id) — serves it. Anything else is a city and is served here.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.delete("/rent-a-buddy/waitlist/:city", async (req, res, next) => {
  const raw = decodeURIComponent(req.params.city);
  if (UUID_RE.test(raw)) return next();

  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { error: leaveError } = await serviceClient.from("rent_buddy_waitlist")
    .delete()
    .eq("user_id", auth.user.id)
    .eq("city", raw);
  if (leaveError) return sendError(res, "db_error", leaveError.message);

  return res.json({ ok: true });
});

// ── Buddy Dashboard ───────────────────────────────────────────────────────────

router.get("/rent-a-buddy/dashboard", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: profile } = await serviceClient
    .from("rent_buddy_profiles")
    .select("*")
    .eq("user_id", auth.user.id)
    .maybeSingle();

  if (!profile) {
    return res.json({ profile: null, upcomingBookings: 0, pendingRequests: 0, totalEarningsUsd: 0, averageRating: null, reviewCount: 0 });
  }

  const nowDate = new Date(), nowMs = nowDate.getTime(), today = nowDate.toISOString().slice(0, 10);
  const [upcomingRes, pendingRes, earned] = await Promise.all([
    // .eq("status","confirmed") pinned this counter at 0 — nothing writes "confirmed".
    serviceClient.from("rent_buddy_bookings").select("id", { count: "exact" }).eq("buddy_id", (profile as any).id).in("status", ACCEPTED_STATUSES as unknown as string[]).gte("booking_date", today),
    // "pending" alone dropped every booking made through the canonical route.
    serviceClient.from("rent_buddy_bookings").select("id, " + ANSWER_WINDOW_COLUMNS).eq("buddy_id", (profile as any).id).in("status", AWAITING_BUDDY_STATUSES as unknown as string[]), // counted below: only what the request list lets the Buddy answer now
    completedEarnings(serviceClient, profile, auth.user.id),
  ]);

  return res.json({
    profile: mapProfile(profile),
    upcomingBookings: upcomingRes.count ?? 0,
    pendingRequests: (pendingRes.data ?? []).filter((r: any) => awaitingBuddyAnswer(r, nowMs)).length,
    // The earnings screen's own total, or null: the rest of this screen is still worth showing without it.
    totalEarningsUsd: "refuse" in earned ? null : earned.totalUsd,
    averageRating: (profile as any).average_rating ? Number((profile as any).average_rating) : null,
    reviewCount: (profile as any).review_count ?? 0,
  });
});

router.get("/rent-a-buddy/dashboard/requests", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp, error: profileErr } = await serviceClient.from("rent_buddy_profiles").select("id, buddy_level").eq("user_id", auth.user.id).maybeSingle();
  if (profileErr) return sendError(res, "db_error", profileErr.message); if (!bp) return res.json({ requests: [] });

  const { data, error } = await serviceClient
    .from("rent_buddy_bookings")
    .select("*")
    .eq("buddy_id", (bp as any).id)
    // The list a buddy accepts from. With "pending" only, a canonically-created
    // booking never appeared here at all — it just expired unseen.
    .in("status", AWAITING_BUDDY_STATUSES as unknown as string[])
    .order("created_at", { ascending: false });
  if (error) return sendError(res, "db_error", error.message); // never "nobody is waiting for an answer"
  const nowMs = Date.now(), open = (data ?? []).filter((row: any) => answerWindowOpen(row, nowMs)), shares = await buddyEarningsEstimates(serviceClient, { userId: auth.user.id, level: (bp as any).buddy_level }, open); return res.json({ requests: open.map((row: any, i: number) => ({ ...mapBooking(row), earningsEstimateUsd: shares[i] ?? null })) }); // withhold a request whose window has closed, before the sweeper changes its status (lib/rentBuddyAnswerWindow.ts)
});

router.patch("/rent-a-buddy/dashboard/offer", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const offerRollout = await checkRentBuddyAccess({ sc: serviceClient, userId: auth.user.id, action: "read" });
  if (!offerRollout.allowed) return res.status(offerRollout.httpStatus).json({ error: offerRollout.code, message: offerRollout.message });

  const body = req.body ?? {};
  const patch: Record<string, any> = { updated_at: new Date().toISOString() };
  if (body.displayName !== undefined)  patch.display_name   = body.displayName;
  if (body.tagline !== undefined)       patch.tagline        = body.tagline;
  if (body.bio !== undefined)           patch.bio            = body.bio;
  if (body.languages !== undefined)     patch.languages      = body.languages;
  if (body.categories !== undefined) {if(!await requireLayoverSpecialistDeclaration(serviceClient,res,auth.user.id,body.categories))return;patch.categories=body.categories;}
  if (body.hourlyRateUsd !== undefined) patch.hourly_rate_usd = body.hourlyRateUsd;

  { const { error: refused } = await serviceClient.from("rent_buddy_profiles").update(patch).eq("user_id", auth.user.id); if (refused) return sendError(res, "db_error", refused.message); }
  return res.json({ ok: true });
});

router.get("/rent-a-buddy/dashboard/availability", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;
  const unread = (error: { message: string }) => { req.log?.error({ err: error }, "dashboard availability: read failed"); return sendError(res, "db_error", error.message); }; // saving sends the whole form back, so what was not read must not look empty
  const { data: bp, error: profileError } = await serviceClient
    .from("rent_buddy_profiles")
    .select("id, available_now, available_now_until, min_notice_hours, buffer_minutes, max_bookings_per_day")
    .eq("user_id", auth.user.id)
    .maybeSingle();
  if (profileError) return unread(profileError); if (!bp) return res.json({ availability: [], settings: null });

  const today = new Date().toISOString().slice(0, 10);
  const { data, error: daysError } = await serviceClient
    .from("rent_buddy_availability")
    .select("*")
    .eq("buddy_id", (bp as any).id)
    .gte("date", today)
    .order("date");
  if (daysError) return unread(daysError);
  // Current/future vacation block (single range surfaced to the dashboard UI)
  const { data: vacations, error: vacationError } = await serviceClient
    .from("buddy_availability_exceptions")
    .select("exception_date, end_date")
    .eq("buddy_id", (bp as any).id)
    .eq("exception_type", "vacation")
    .or(`end_date.gte.${today},and(end_date.is.null,exception_date.gte.${today})`)
    .order("exception_date")
    .limit(1);
  if (vacationError) return unread(vacationError); const vacation = (vacations ?? [])[0] as any | undefined;

  return res.json({
    availability: (data ?? []).map((av: any) => ({
      id: av.id, date: av.date, timeSlots: av.time_slots ?? [], isAvailable: av.is_available, notes: av.notes,
    })),
    settings: {
      availableNow: isAvailableNow(bp as any),
      minNoticeHours: (bp as any).min_notice_hours ?? null,
      bufferMinutes: (bp as any).buffer_minutes ?? null,
      maxBookingsPerDay: (bp as any).max_bookings_per_day ?? null,
      blockedFrom: vacation?.exception_date ?? null,
      blockedTo: vacation?.end_date ?? vacation?.exception_date ?? null,
    },
  });
});

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

router.patch("/rent-a-buddy/dashboard/availability/settings", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp } = await serviceClient.from("rent_buddy_profiles").select("id").eq("user_id", auth.user.id).maybeSingle();
  if (!bp) return res.status(404).json({ error: "profile_not_found" });

  const body = req.body ?? {};
  const { availableNow, minNoticeHours, bufferMinutes, maxBookingsPerDay, blockedFrom, blockedTo } = body;

  // Validate blocked range when provided (empty string = clear)
  const hasBlockedInput = blockedFrom !== undefined || blockedTo !== undefined;
  const from = typeof blockedFrom === "string" && blockedFrom.trim() ? blockedFrom.trim() : null;
  const to = typeof blockedTo === "string" && blockedTo.trim() ? blockedTo.trim() : null;
  if (from && !ISO_DATE_RE.test(from)) return res.status(400).json({ error: "invalid_blocked_from", message: "blockedFrom must be YYYY-MM-DD." });
  if (to && !ISO_DATE_RE.test(to)) return res.status(400).json({ error: "invalid_blocked_to", message: "blockedTo must be YYYY-MM-DD." });
  if (!from && to) return res.status(400).json({ error: "invalid_blocked_range", message: "blockedTo requires blockedFrom." });
  if (from && to && to < from) return res.status(400).json({ error: "invalid_blocked_range", message: "blockedTo must be on or after blockedFrom." });

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (availableNow !== undefined && !availableNow) { patch.available_now = false; patch.available_now_until = null; }
  if (minNoticeHours !== undefined) patch.min_notice_hours = minNoticeHours == null ? null : Number(minNoticeHours);
  if (bufferMinutes !== undefined) patch.buffer_minutes = bufferMinutes == null ? null : Number(bufferMinutes);
  if (maxBookingsPerDay !== undefined) patch.max_bookings_per_day = maxBookingsPerDay == null ? null : Number(maxBookingsPerDay);

  if (availableNow && !await requireBuddyPaymentReadyToPublish(serviceClient, res, auth.user.id)) return; /* as the button asks: POST /me/available-now */ if (Object.keys(patch).length > 1 || availableNow) { const write = (more: { available_now?: true }) => serviceClient.from("rent_buddy_profiles").update("available_now" in more ? { ...patch, available_now: true, available_now_until: null } : patch).eq("id", (bp as any).id);
    const { error } = availableNow ? await switchOnAvailableNow(write) : await write({}); // on and the other settings: both or neither
    if (error) return sendError(res, "db_error", error.message);
    // Invalidate the suggested-city cache when available_now changes
    if (availableNow !== undefined) invalidateSuggestedCityCache();
  }

  if (hasBlockedInput) {
    // Replace the buddy's vacation block with the new range (or just clear it)
    const { error: delError } = await serviceClient
      .from("buddy_availability_exceptions")
      .delete()
      .eq("buddy_id", (bp as any).id)
      .eq("exception_type", "vacation");
    if (delError) return sendError(res, "db_error", delError.message);

    if (from) {
      const { error: insError } = await serviceClient
        .from("buddy_availability_exceptions")
        .insert({
          buddy_id: (bp as any).id,
          exception_date: from,
          end_date: to ?? from,
          exception_type: "vacation",
          reason: "Vacation / blocked dates",
        });
      if (insError) return sendError(res, "db_error", insError.message);
    }
  }

  // With the switch as it is now: a chosen time can end while the page is open. Saved is saved, also when it cannot be read.
  const { data: now } = await serviceClient.from("rent_buddy_profiles").select("available_now, available_now_until").eq("id", (bp as any).id).maybeSingle();
  return res.json({ ok: true, ...(now ? { availableNow: isAvailableNow(now) } : {}) });
});

router.post("/rent-a-buddy/dashboard/availability", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp } = await serviceClient.from("rent_buddy_profiles").select("id").eq("user_id", auth.user.id).maybeSingle();
  if (!bp) return res.status(404).json({ error: "profile_not_found" });

  const availRollout = await checkRentBuddyAccess({ sc: serviceClient, userId: auth.user.id, action: "read" });
  if (!availRollout.allowed) return res.status(availRollout.httpStatus).json({ error: availRollout.code, message: availRollout.message });

  const { entries = [] } = req.body ?? {};
  const failures: string[] = [];
  for (const e of entries as any[]) {
    const { error } = await serviceClient.from("rent_buddy_availability").upsert(
      { buddy_id: (bp as any).id, date: e.date, time_slots: e.timeSlots ?? [], is_available: e.isAvailable ?? true, notes: e.notes ?? null },
      { onConflict: "buddy_id,date" },
    );
    if (error) {
      // Log the raw DB error for operators; the client only learns WHICH dates
      // failed, never the underlying Postgres/PostgREST text.
      req.log?.error({ err: error, date: e.date }, "rent_buddy_availability upsert failed");
      failures.push(String(e.date));
    }
  }
  if (failures.length > 0) {
    return sendError(
      res,
      "db_error",
      `Failed to save ${failures.length} of ${(entries as any[]).length} availability rows. Dates not saved: ${failures.join(", ")}.`,
      { exposeDetail: true },
    );
  }
  return res.json({ ok: true });
});

// ── Dashboard — Packages ──────────────────────────────────────────────────────

/** A package and an extra as the Buddy's own pages read them. */
const ownPackage = (row: any) => row && ({
  id: row.id, buddyId: row.buddy_id, title: row.title, description: row.description ?? null, category: row.category,
  durationH: Number(row.duration_h ?? 0), priceUsd: Number(row.price_usd ?? 0), maxGroup: row.max_group ?? 1, isActive: row.is_active,
  stops: row.stops ?? [], meetupRules: row.meetup_rules ?? null, adminReviewStatus: row.admin_review_status ?? "pending",
  createdAt: row.created_at, updatedAt: row.updated_at,
});
const ownAddon = (row: any) => row && ({
  id: row.id, buddyId: row.buddy_id, title: row.title, description: row.description ?? null, priceUsd: Number(row.price_usd ?? 0),
  isActive: row.is_active, createdAt: row.created_at,
});

router.get("/rent-a-buddy/dashboard/packages", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp, error: profileError } = await serviceClient.from("rent_buddy_profiles").select("id").eq("user_id", auth.user.id).maybeSingle();
  if (profileError) return sendError(res, "db_error", profileError.message);
  if (!bp) return res.json({ packages: [] });
  const { data, error } = await serviceClient.from("rent_buddy_packages").select("*").eq("buddy_id", (bp as any).id).order("created_at");
  if (error) return sendError(res, "db_error", error.message);
  return res.json({ packages: (data ?? []).map(ownPackage) });
});

router.post("/rent-a-buddy/dashboard/packages", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp } = await serviceClient.from("rent_buddy_profiles").select("id").eq("user_id", auth.user.id).maybeSingle();
  if (!bp) return res.status(404).json({ error: "profile_not_found" }); if (!await requireBuddyPaymentReadyToPublish(serviceClient, res, auth.user.id)) return; // OD-PAY-10: payment-provider verification before publishing (foot of file)

  const pkgCreateRollout = await checkRentBuddyAccess({ sc: serviceClient, userId: auth.user.id, action: "read" });
  if (!pkgCreateRollout.allowed) return res.status(pkgCreateRollout.httpStatus).json({ error: pkgCreateRollout.code, message: pkgCreateRollout.message });

  const { title, description, category, durationH, priceUsd, maxGroup = 1, stops, meetupRules } = req.body ?? {};
  if (!title || !category || !durationH || !priceUsd) {
    return res.status(400).json({ error: "invalid_payload", message: "title, category, durationH, priceUsd required." });
  }

  const { data, error } = await serviceClient.from("rent_buddy_packages").insert({
    buddy_id: (bp as any).id, title, description: description ?? null, category,
    duration_h: durationH, price_usd: priceUsd, max_group: maxGroup, is_active: true, deposit_required: false, deposit_percent: 0, // named, because the columns' own defaults ask for 20 percent
    stops: Array.isArray(stops) ? stops.filter((s: unknown) => typeof s === "string" && s).slice(0, 20) : [],
    meetup_rules: typeof meetupRules === "string" && meetupRules ? meetupRules.slice(0, 2000) : null,
    updated_at: new Date().toISOString(),
  }).select().maybeSingle();
  if (error) return sendError(res, "db_error", error.message);

  return res.status(201).json({ pkg: ownPackage(data) });
});

router.patch("/rent-a-buddy/dashboard/packages/:packageId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp } = await serviceClient.from("rent_buddy_profiles").select("id").eq("user_id", auth.user.id).maybeSingle();
  if (!bp) return res.status(404).json({ error: "profile_not_found" }); if (req.body?.isActive === true && !await requireBuddyPaymentReadyToPublish(serviceClient, res, auth.user.id)) return; // OD-PAY-10: payment-provider verification before publishing (foot of file)

  const body = req.body ?? {};
  const patch: Record<string, any> = { updated_at: new Date().toISOString() };
  if (body.title !== undefined)       patch.title       = body.title;
  if (body.description !== undefined) patch.description = body.description;
  if (body.durationH !== undefined)   patch.duration_h  = body.durationH;
  if (body.priceUsd !== undefined)    patch.price_usd   = body.priceUsd;
  if (body.maxGroup !== undefined)    { if (!isGroupSize(body.maxGroup)) return sendError(res, "invalid_payload", NO_GROUP_SIZE); patch.max_group = body.maxGroup; }
  if (body.isActive !== undefined)    patch.is_active   = body.isActive;
  if (body.stops !== undefined)       patch.stops       = Array.isArray(body.stops) ? body.stops.filter((s: unknown) => typeof s === "string" && s).slice(0, 20) : [];
  if (body.meetupRules !== undefined) patch.meetup_rules = typeof body.meetupRules === "string" && body.meetupRules ? body.meetupRules.slice(0, 2000) : null;
  if (body.category !== undefined) {
    if (typeof body.category !== "string" || !body.category.trim()) return sendError(res, "invalid_payload", "category must be a service.");
    const { data: now, error: unread } = await serviceClient.from("rent_buddy_packages").select("category, admin_review_status").eq("id", req.params.packageId).eq("buddy_id", (bp as any).id).maybeSingle();
    if (unread) return sendError(res, "db_error", unread.message);
    if (now && (now as any).category !== body.category) {
      patch.category = body.category;
      if ((now as any).admin_review_status === "approved") patch.admin_review_status = "pending"; // it was approved as another service
    }
  }

  const write=await changePackage(patch, (more) => serviceClient.from("rent_buddy_packages").update(more.admin_review_status ? { ...patch, admin_review_status: more.admin_review_status } : patch).eq("id", req.params.packageId).eq("buddy_id", (bp as any).id)); // more than four people: looked at again
  if(write.error)return res.status(write.error.message==="purchased_edition_immutable"?409:503).json({error:write.error.message==="purchased_edition_immutable"?"edit_in_experience_studio":"package_write_unavailable"});
  if (!write.data) return res.status(404).json({ error: "not_found" }); return res.json({ ok: true, ...(write.data.admin_review_status && write.data.admin_review_status !== "approved" ? { adminReviewStatus: write.data.admin_review_status } : {}) }); // what is stored, so that a repeat says it too
});

router.delete("/rent-a-buddy/dashboard/packages/:packageId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp } = await serviceClient.from("rent_buddy_profiles").select("id").eq("user_id", auth.user.id).maybeSingle();
  if (!bp) return res.status(404).json({ error: "profile_not_found" });
  const write=await serviceClient.from("rent_buddy_packages").delete().eq("id", req.params.packageId).eq("buddy_id", (bp as any).id);
  if(write.error)return res.status(write.error.message==="purchased_edition_immutable"?409:503).json({error:write.error.message==="purchased_edition_immutable"?"edit_in_experience_studio":"package_write_unavailable"});
  return res.json({ ok: true });
});

// ── Dashboard — Addons ────────────────────────────────────────────────────────

router.get("/rent-a-buddy/dashboard/addons", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp, error: profileError } = await serviceClient.from("rent_buddy_profiles").select("id").eq("user_id", auth.user.id).maybeSingle();
  if (profileError) return sendError(res, "db_error", profileError.message);
  if (!bp) return res.json({ addons: [] });
  const { data, error } = await serviceClient.from("rent_buddy_addons").select("*").eq("buddy_id", (bp as any).id).order("created_at");
  if (error) return sendError(res, "db_error", error.message);
  return res.json({ addons: (data ?? []).map(ownAddon) });
});

router.post("/rent-a-buddy/dashboard/addons", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp } = await serviceClient.from("rent_buddy_profiles").select("id").eq("user_id", auth.user.id).maybeSingle();
  if (!bp) return res.status(404).json({ error: "profile_not_found" });

  const { title, description, priceUsd } = req.body ?? {};
  if (!title || !priceUsd) return res.status(400).json({ error: "invalid_payload", message: "title, priceUsd required." });

  const { data, error } = await serviceClient.from("rent_buddy_addons").insert({
    buddy_id: (bp as any).id, title, description: description ?? null, price_usd: priceUsd, is_active: true,
  }).select().maybeSingle();
  if (error) return sendError(res, "db_error", error.message);

  return res.status(201).json({ addon: ownAddon(data) });
});

router.patch("/rent-a-buddy/dashboard/addons/:addonId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp } = await serviceClient.from("rent_buddy_profiles").select("id").eq("user_id", auth.user.id).maybeSingle();
  if (!bp) return res.status(404).json({ error: "profile_not_found" });

  const body = req.body ?? {};
  const patch: Record<string, any> = {};
  if (body.title !== undefined)       patch.title       = body.title;
  if (body.description !== undefined) patch.description = body.description;
  if (body.priceUsd !== undefined)    patch.price_usd   = body.priceUsd;
  if (body.isActive !== undefined)    patch.is_active   = body.isActive;

  { const { error: refused } = await serviceClient.from("rent_buddy_addons").update(patch).eq("id", req.params.addonId).eq("buddy_id", (bp as any).id); if (refused) return sendError(res, "db_error", refused.message); }
  return res.json({ ok: true });
});

router.delete("/rent-a-buddy/dashboard/addons/:addonId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp } = await serviceClient.from("rent_buddy_profiles").select("id").eq("user_id", auth.user.id).maybeSingle();
  if (!bp) return res.status(404).json({ error: "profile_not_found" });
  { const { error: refused } = await serviceClient.from("rent_buddy_addons").delete().eq("id", req.params.addonId).eq("buddy_id", (bp as any).id); if (refused) return sendError(res, "db_error", refused.message); }
  return res.json({ ok: true });
});

// ── Dashboard — Earnings ──────────────────────────────────────────────────────

/**
 * What a Buddy keeps from their completed bookings, or how to refuse. The same
 * rows, rate and journal as /dashboard/earnings/summary below. The screens used
 * to total the booked price, so they showed a Buddy more than the summary did
 * for the same bookings, and $0 when the read failed.
 */
async function completedEarnings(serviceClient: any, bp: any, userId: string) {
  const unread = { refuse: (res: any) => res.status(503).json({ error: "db_error", message: "Earnings could not be totalled. Please try again." }) };
  const [all, credited] = await Promise.all([fetchAllBuddyEarningsRows(serviceClient, bp.id), readCreditedBookings(serviceClient, userId)]);
  if (all === null || credited === null) return unread;
  const rows = all.filter((r) => r.status === "completed");
  if (rows.length === 0) return { totalUsd: 0, thisMonthUsd: 0, completedBookings: 0, breakdown: [], bookings: [] };

  const feeSchedule = await resolveFeeSchedule(serviceClient, bp.buddy_level);
  if (feeSchedule.status === "no_such_level")
    return { refuse: (res: any) => sendError(res, "conflict", "Your buddy level has no fee schedule entry, so earnings cannot be estimated.") };
  if (feeSchedule.status === "read_failed")
    return { refuse: (res: any) => feeSchedule.schemaAbsent ? sendError(res, "degraded_unavailable", FEE_SCHEDULE_NOT_DEPLOYED) : sendError(res, "db_error", describeFeeScheduleFailure(feeSchedule)) };
  const fold = (some: any[]) => foldEarningsRows(some, feeSchedule.rule.platformFeeBasisPoints, new Date(), credited.bookings);
  const folded = fold(rows), months = folded.monthlyBreakdown;
  if (folded.unpriceableBookingIds.length > 0) return unread;
  return {
    totalUsd: Math.round(months.reduce((sum, m) => sum + m.totalUsd, 0) * 100) / 100,
    thisMonthUsd: months.find((m) => m.month === new Date().toISOString().slice(0, 7))?.totalUsd ?? 0,
    completedBookings: rows.length,
    breakdown: months.map(({ month, totalUsd, bookingCount }) => ({ month, totalUsd, bookingCount })),
    bookings: rows.map((r) => ({ bookingId: String(r.id), netUsd: fold([r]).monthlyBreakdown[0]!.totalUsd })),
  };
}

router.get("/rent-a-buddy/dashboard/earnings", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp, error: bpError } = await serviceClient.from("rent_buddy_profiles").select("id, buddy_level").eq("user_id", auth.user.id).maybeSingle();
  if (bpError) return res.status(503).json({ error: "db_error", message: "Earnings could not be totalled. Please try again." });
  if (!bp) return res.json({ totalUsd: 0, thisMonthUsd: 0, completedBookings: 0, breakdown: [], bookings: [] });
  const earned = await completedEarnings(serviceClient, bp, auth.user.id);
  return "refuse" in earned ? earned.refuse(res) : res.json(earned);
});

// ── Admin — Applications ──────────────────────────────────────────────────────

router.get("/rent-a-buddy/admin/applications", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient } = admin;

  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = 50;
  const status = (req.query.status as string) ?? undefined;

  let query = serviceClient
    .from("rent_buddy_applications")
    .select("*", { count: "exact" })
    .order("created_at", { ascending: false })
    .range((page - 1) * limit, page * limit - 1);

  if (status) query = query.eq("status", status);

  const { data, count } = await query;
  const rows = data ?? [];

  // Enrich with wizard-collected profile fields so the review page shows
  // everything in one place (no separate profile-tab lookup needed).
  const userIds = Array.from(new Set(rows.map((r: any) => r.user_id).filter(Boolean)));
  const profilesByUserId = new Map<string, any>(), ages = await resolveGateAges(serviceClient, userIds as string[]);
  if (userIds.length > 0) {
    const { data: profileRows } = await serviceClient
      .from("rent_buddy_profiles")
      .select("user_id, display_name, bio, hourly_rate_usd, availability_blocks, preferred_meetup_zones")
      .in("user_id", userIds);
    for (const p of profileRows ?? []) profilesByUserId.set((p as any).user_id, p);
  }

  return res.json({
    applications: rows.map((r: any) => mapApplication(r, profilesByUserId.get(r.user_id), ages.get(r.user_id) ?? { state: "unreadable" })),
    total: count ?? 0,
  });
});

router.patch("/rent-a-buddy/admin/applications/:appId", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin; if (await refusedOwnBuddy(req, res, serviceClient, userId, "rent_buddy_applications", req.params.appId)) return;

  const { appId } = req.params;
  const { status, reviewNotes, approvedCategories } = req.body ?? {};

  const { adminStatus } = req.body ?? {};
  // Handle adminStatus-only updates (limit/suspend) separately from status workflow changes
  if (adminStatus !== undefined && status === undefined) {
    if (!["limited", "suspended"].includes(adminStatus)) {
      return res.status(400).json({ error: "invalid_payload" });
    }
    const suspended = adminStatus === "suspended" ? await suspendApplicant(serviceClient, res, userId, appId) : null;
    if (adminStatus === "suspended" && !suspended) return; // answered
    { const { data: marked, error: refused } = await serviceClient.from("rent_buddy_applications").update({ admin_status: adminStatus, updated_at: new Date().toISOString(),
    }).eq("id", appId).select("id"); if (refused) return sendError(res, "db_error", refused.message); if (affectedRows(marked) === 0) return res.status(404).json({ error: "not_found" }); }
    if (suspended !== "already") await serviceClient.from("rent_buddy_admin_actions").insert({
      admin_id: userId, target_type: "application", target_id: appId,
      action: `admin_status_${adminStatus}`, notes: null,
    });
    return res.json(suspended ? { ok: true } : { ok: true, message: "This is only noted on the application and does not limit anything. To limit this person, use Risk review." });
  }

  if (!["approved", "rejected", "under_review"].includes(status)) {
    return res.status(400).json({ error: "invalid_payload", message: "status must be approved|rejected|under_review." });
  }

  const { data: app } = await serviceClient
    .from("rent_buddy_applications")
    .select("user_id, city, categories, languages, status, review_notes, reviewed_by, reviewed_at, updated_at")
    .eq("id", appId)
    .maybeSingle();
  if (!app) return res.status(404).json({ error: "not_found" }); const late = seenOtherwise(req.body?.seenStatus, (app as any).status); if ((app as any).status !== status && (late || changedSince(req.body?.seenUpdatedAt, (app as any).updated_at))) return answerDecidedMeanwhile(res, serviceClient, "rent_buddy_applications", appId, status);

  // Training must be completed before a buddy can be approved.
  // Source of truth: rent_buddy_training_checklist (where training route writes),
  // keyed by application_id so no profile needs to exist yet.
  if (status === "approved") {if (await refuseMinorAsBuddy(serviceClient, res, (app as any).user_id, "staff")) return; if(!await requireLayoverSpecialistDeclaration(serviceClient,res,(app as any).user_id,Array.isArray(approvedCategories)&&approvedCategories.length?approvedCategories:(app as any).categories))return;
    const { count: trainedCount } = await serviceClient
      .from("rent_buddy_training_checklist")
      .select("id", { count: "exact" })
      .eq("application_id", appId)
      .eq("completed", true);
    if ((trainedCount ?? 0) < TRAINING_CHECKLIST_ITEMS.length) {
      return res.status(400).json({
        error: "training_incomplete",
        message: "Applicant must complete all required training before being approved as a Buddy.",
      });
    }
  }
  if (await decideInOneStep(res, serviceClient, userId, appId, app, req.body)) return; // answered. What follows is the way of a database without 4485
  // An approval opens a page that waits or was rejected. A page that somebody suspended or put on hold stays as it is.
  const finished = status === "approved" && req.body?.seenStatus !== "approved" ? await approvalOnRecord(serviceClient, appId, app) : null, page = status === "approved" ? await readBuddyPage(serviceClient, (app as any).user_id) : null; if (finished?.error) return sendError(res, "db_error", finished.error.message);
  if (page?.error) return sendError(res, "db_error", page.error.message);
  const closed = page?.row ? pageClosedBy(page.row) : null, chosen = namedCategories(approvedCategories), standing = (app as any).status === "approved" && isStanding(page?.row) ? page!.row.categories ?? [] : null;
  if (closed && closed !== "paused") {
    return sendError(res, "conflict", `This Buddy's page is ${closed}, so nothing was changed. If it should be open, use Reactivate under Buddies.`);
  } if (late && standing && chosen && !sameList(standing, chosen)) return sendError(res, "conflict", APPROVED_OTHERWISE); if (finished && rejectedSince(page?.row, app, finished.found)) return sendError(res, "conflict", REJECTED_SINCE); if (status === "approved" && rejectedWaiting(page?.row, app)) return sendError(res, "conflict", REJECTED_WAITING); if (status === "approved" && noneTicked(approvedCategories, standing, app)) return sendError(res, "invalid_payload", NO_CATEGORY);
  // The same decision again is one decision, with one record.
  const { at: decidedAt, error: noTime } = await decisionTime(serviceClient, (app as any).user_id), again = (app as any).status === status; if (noTime) return sendError(res, "db_error", noTime.message); let moved = false, changed = !again || (!late && reviewNotes != null && reviewNotes !== (app as any).review_notes);
  let tells = !again || await toldNobody(serviceClient, appId, app); // read before anything is written
  const { data: decided, error: decisionError } = !changed ? { data: [{ id: appId }], error: null } : await onlyThisVersion(serviceClient.from("rent_buddy_applications").update({
    status,
    review_notes: reviewNotes ?? null,
    // A note on a decision that stands leaves alone who made it, and when.
    ...(again ? {} : { reviewed_by: userId, reviewed_at: decidedAt }),
    updated_at: decidedAt,
  }).eq("id", appId).eq("status", (app as any).status), app).select("id"); // only what this administrator has seen
  if (decisionError) return sendError(res, "db_error", decisionError.message); if (affectedRows(decided) === 0) return answerDecidedMeanwhile(res, serviceClient, "rent_buddy_applications", appId, status, status !== "approved" ? undefined : chosen ?? (app as any).categories ?? []); // nobody is told of a decision that was not saved
  // The dashboard reads the profile, not the application. Somebody who is a Buddy already stays one.
  if (status !== "approved") {
    const [shown, now] = status === "rejected" ? ["pending", "rejected"] : ["rejected", "pending"];
    const write = serviceClient.from("rent_buddy_profiles").update({ status: now, updated_at: decidedAt }).eq("user_id", (app as any).user_id).eq("status", shown);
    const { data: changedPage, error: shownError } = await (status === "under_review" ? write.neq("admin_status", "rejected") : write).select("user_id");
    if (shownError) return sendError(res, "db_error", shownError.message); // decided, and still shown as before: pressing again repairs it
    if (changedPage?.length) changed = tells = moved = true;
  }
  if (status === "rejected") await tellDecision(serviceClient, (app as any).user_id, "rejected", appId, { isNew: tells, moved, found: app as any });
  let note: { message?: string } = status === "under_review" && rejectedUnderBuddies((await readBuddyPage(serviceClient, (app as any).user_id)).row) ? { message: STAYS_REJECTED } : {}, stopped: string | undefined;
  if (status === "approved") {
    // Use admin-selected subset of categories if provided; fall back to the ones that were
    // approved before, and at the first approval to all application categories
    const categoriesToApprove: string[] = (
      chosen ?? standing
        ?? (app as any).categories ?? []
    );
    const opened = await openBuddyPage(serviceClient, app as any, categoriesToApprove, page!.row);

    if (opened.error) return sendError(res, "db_error", opened.error.message); // approved, and no Buddy page: pressing again repairs it
    stopped = opened.refusal; // answered below: the approval itself is stored, and goes on record
    if (opened.changed) changed = true;
    note = opened.paused
      ? { message: "The application is approved. This Buddy paused their own page, so it stays closed until they open it again." }
      : await openedNote(serviceClient, (app as any).user_id, page!.row);

    // They hear of it when their page is open: when this press opened it, or an earlier one did and nobody was told.
    // An active Buddy whose categories are saved again has heard it, or has been one for long.
    if (!stopped && !opened.paused) {
      await approvalStands(
        serviceClient,
        (app as any).user_id,
        appId, !!opened.now || tells,
      );
    }
  }

  await recordDecision(serviceClient, {
    admin_id: changed ? userId : (app as any).reviewed_by ?? userId,
    target_type: "application",
    target_id: appId,
    action: `status_changed_to_${status}`,
    notes: reviewNotes ?? null,
  }, changed ? decidedAt : (app as any).reviewed_at, changed ? undefined : ["status_changed_to_approved", "status_changed_to_rejected", "status_changed_to_under_review"]);
  if (stopped) return sendError(res, "conflict", stopped);
  return res.json({ ok: true, ...note });
});

// ── Admin — Buddies & Bookings ────────────────────────────────────────────────

router.get("/rent-a-buddy/admin/buddies", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient } = admin;

  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = 50;
  const { city, status, category, level } = req.query as Record<string, string | undefined>;

  let query = serviceClient
    .from("rent_buddy_profiles")
    .select("*", { count: "exact" })
    .order("created_at", { ascending: false });

  if (city) query = (query as any).ilike("city", `%${city}%`);
  if (status && status !== "all") query = (query as any).eq("status", status);
  if (category) query = (query as any).contains("categories", [category]);
  if (level) query = (query as any).eq("buddy_level", level);

  const { data, count } = await (query as any).range((page - 1) * limit, page * limit - 1);

  return res.json({ buddies: (data ?? []).map(mapProfile), total: count ?? 0 });
});

router.post("/rent-a-buddy/admin/buddies/:buddyId/suspend", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin; if (await refusedOwnBuddy(req, res, serviceClient, userId, "rent_buddy_profiles", req.params.buddyId)) return;
  const { buddyId } = req.params;
  const { reason } = req.body ?? {};
  const { data: buddy } = await serviceClient.from("rent_buddy_profiles").select("id, user_id").eq("id", buddyId).maybeSingle();
  if (!buddy) return res.status(404).json({ error: "not_found" });
  const { error: notSuspended } = await serviceClient.from("rent_buddy_profiles").update({ admin_status: "disabled", status: "suspended", updated_at: new Date().toISOString() }).eq("id", buddyId); if (notSuspended) return sendError(res, "db_error", notSuspended.message); // nobody else suspends this Buddy: a step that failed must say so
  await serviceClient.from("rent_buddy_admin_actions").insert({ admin_id: userId, target_type: "buddy", target_id: buddyId, action: "suspended", notes: reason ?? null });
  // Await before response so suspended buddy's cache is evicted before 200
  if ((buddy as any).user_id) await invalidateCompassCache(serviceClient, (buddy as any).user_id as string, "buddy_suspend");
  return res.json({ ok: true });
});

router.post("/rent-a-buddy/admin/buddies/:buddyId/reactivate", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin; if (await refusedOwnBuddy(req, res, serviceClient, userId, "rent_buddy_profiles", req.params.buddyId)) return;
  const { buddyId } = req.params;
  const { data: buddy, error: unread } = await serviceClient.from("rent_buddy_profiles").select("id,user_id,status,admin_status,risk_hold,updated_at").eq("id", buddyId).maybeSingle(), hold = (buddy as any)?.risk_hold === true;
  if (unread) return sendError(res, "db_error", unread.message); if (!buddy) return res.status(404).json({ error: "not_found" }); if (!(buddy as any).user_id) return sendError(res, "conflict", "This Buddy deleted their account, so the page can't be activated. Nothing was changed."); if (await refuseMinorAsBuddy(serviceClient, res, (buddy as any).user_id, "staff")) return; // it only stays for old bookings
  const unseen = holdNotSeen(req.body?.riskHold, buddy); if (unseen) return sendError(res, "conflict", unseen); const { at, error: noTime } = await decisionTime(serviceClient, (buddy as any).user_id); if (noTime) return sendError(res, "db_error", noTime.message); const opens = (buddy as any).status !== "active" || (buddy as any).admin_status !== "active" || hold; // the same press again leaves one record
  { const { data: stored, error: refused } = await serviceClient.from("rent_buddy_profiles").update({ admin_status: "active", status: "active", risk_hold: false, updated_at: at }).eq("id", buddyId).eq("user_id", (buddy as any).user_id).eq("status", (buddy as any).status).eq("admin_status", (buddy as any).admin_status).neq("risk_hold", !hold).select("id"); if (refused) return sendError(res, "db_error", refused.message); if (affectedRows(stored) === 0) return answerNotReactivated(res, serviceClient, buddyId); } // nor one whose Buddy leaves, or that is put on hold, at this moment
  await recordDecision(serviceClient, { admin_id: userId, target_type: "buddy", target_id: buddyId, action: "reactivated", notes: hold ? HOLD_LIFTED : null, created_at: opens ? at : (buddy as any).updated_at }, opens ? at : (buddy as any).updated_at, opens ? undefined : ["reactivated", "suspended", "rejected"]); await tellReopened(serviceClient, (buddy as any).user_id, buddyId); return res.json({ ok: true, ...await stillClosedNote(serviceClient, (buddy as any).user_id) });
});

router.post("/rent-a-buddy/admin/buddies/:buddyId/feature", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin; if (await refusedOwnBuddy(req, res, serviceClient, userId, "rent_buddy_profiles", req.params.buddyId)) return;
  const { buddyId } = req.params;
  const { data: buddy } = await serviceClient.from("rent_buddy_profiles").select("id").eq("id", buddyId).maybeSingle();
  if (!buddy) return res.status(404).json({ error: "not_found" });
  { const { error: refused } = await serviceClient.from("rent_buddy_profiles").update({ featured: true, updated_at: new Date().toISOString() }).eq("id", buddyId); if (refused) return sendError(res, "db_error", refused.message); }
  await serviceClient.from("rent_buddy_admin_actions").insert({ admin_id: userId, target_type: "buddy", target_id: buddyId, action: "featured", notes: null });
  return res.json({ ok: true });
});

router.post("/rent-a-buddy/admin/buddies/:buddyId/unfeature", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin; if (await refusedOwnBuddy(req, res, serviceClient, userId, "rent_buddy_profiles", req.params.buddyId)) return;
  const { buddyId } = req.params;
  const { data: buddy } = await serviceClient.from("rent_buddy_profiles").select("id").eq("id", buddyId).maybeSingle();
  if (!buddy) return res.status(404).json({ error: "not_found" });
  { const { error: refused } = await serviceClient.from("rent_buddy_profiles").update({ featured: false, updated_at: new Date().toISOString() }).eq("id", buddyId); if (refused) return sendError(res, "db_error", refused.message); }
  await serviceClient.from("rent_buddy_admin_actions").insert({ admin_id: userId, target_type: "buddy", target_id: buddyId, action: "unfeatured", notes: null });
  return res.json({ ok: true });
});

router.patch("/rent-a-buddy/admin/buddies/:buddyId/level", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin; if (await refusedOwnBuddy(req, res, serviceClient, userId, "rent_buddy_profiles", req.params.buddyId)) return;
  const { buddyId } = req.params;
  const { level } = req.body as { level: string };
  if (!['standard', 'pro', 'elite'].includes(level)) return res.status(400).json({ error: "invalid_level" });
  const saved = await serviceClient.from("rent_buddy_profiles").update({ buddy_level: level, updated_at: new Date().toISOString() }).eq("id", buddyId).select("id");
  if (saved.error || !saved.data) return res.status(503).json({ error: "update_unconfirmed", message: "We could not confirm the level change. Refresh the profile." });
  if (saved.data.length !== 1) return res.status(404).json({ error: "not_found" });
  await serviceClient.from("rent_buddy_admin_actions").insert({ admin_id: userId, target_type: "buddy", target_id: buddyId, action: `level_set_${level}`, notes: null });
  return res.json({ ok: true });
});

router.patch("/rent-a-buddy/admin/buddies/:buddyId/categories", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin; if (await refusedOwnBuddy(req, res, serviceClient, userId, "rent_buddy_profiles", req.params.buddyId)) return;
  const { buddyId } = req.params;
  const { categories } = req.body as { categories: string[] };
  if (!Array.isArray(categories)) return res.status(400).json({ error: "invalid_payload" });
  const { data: buddy, error: readError } = await serviceClient.from("rent_buddy_profiles").select("id, user_id").eq("id", buddyId).maybeSingle();
  if (readError) return res.status(503).json({ error: "degraded_unavailable" });
  if (!buddy) return res.status(404).json({ error: "not_found" });
  if (!await requireLayoverSpecialistDeclaration(serviceClient, res, buddy.user_id, categories)) return;
  const saved = await serviceClient.from("rent_buddy_profiles").update({ categories, updated_at: new Date().toISOString() }).eq("id", buddyId).eq("user_id", buddy.user_id).select("id");
  if (saved.error || !saved.data) return res.status(503).json({ error: "update_unconfirmed", message: "We could not confirm the category change. Refresh the profile." });
  if (saved.data.length !== 1) return res.status(409).json({ error: "profile_changed" });
  await serviceClient.from("rent_buddy_admin_actions").insert({ admin_id: userId, target_type: "buddy", target_id: buddyId, action: "categories_updated", notes: JSON.stringify(categories) });
  return res.json({ ok: true });
});

// rab_claim_review_effects rechecks eligibility and tracks trust and stamp
// effects independently. Both effects have stable deduplication keys.
// A failed stage retries with backoff without repeating a completed stage.
export interface ReleasedReviewClaim {
  reviewId: string; bookingId: string; role: string; reviewerId: string | null; revieweeId: string | null; // reviewerId: null once whoever wrote it deleted the account
  rating: number; submittedAt: string; trustDone: boolean; passportDone: boolean;
}
// A stamp owner answer that settles the stage: awarded, a confirmed duplicate,
// or the owner's own policy. Every other answer is retried: an intentional off
// switch (feature_disabled) or missing slug (definition_not_found) as much as an
// outage (switch_unreadable, definition_unavailable, eligibility_unavailable,
// *_failed). The receipt's outcome label keeps the two apart for monitoring.
const STAMP_SETTLED = new Set(["already_awarded", "already_earned", "definition_inactive", "criteria_not_met", "max_awards_reached"]);
const outcomeToken = (reason: unknown) => (/^[a-z_]{1,40}/.exec(String(reason ?? "")) ?? ["unavailable"])[0];
type ServiceDb = NonNullable<ReturnType<typeof getServiceClient>>;

/** One notice per (buddy, booking) award: the id a retry reuses, so a second attempt finds the first. */
export function topRatedNoticeId(userId: string, bookingId: string): string {
  const h = createHash("sha256").update(`rab-top-rated-stamp-notice:${userId}:${bookingId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Tell the buddy about the stamp this booking's award earned. Idempotent: the
 * notice row has a fixed id per (buddy, booking), so a retry after a lost reply
 * answers "duplicate" instead of notifying twice. Throws when the notice could
 * not be stored, so the receipt keeps the passport stage owed and retries it.
 * Delivery to channels follows the stored row; a routing failure is logged and
 * not retried, because the in-app notice already exists.
 */
export async function notifyTopRatedStamp(serviceClient: ServiceDb, userId: string, bookingId: string): Promise<"sent" | "duplicate" | "skipped"> {
  const { NotificationService } = await import("../services/notifications/NotificationService.js");
  const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
  const id = topRatedNoticeId(userId, bookingId);
  const stored = async () => {
    const r = await serviceClient.from("notifications").select("id").eq("id", id).maybeSingle();
    if (r.error) throw new Error("Stamp notice state unavailable");
    return r.data != null;
  };
  if (await stored()) return "duplicate";
  const out = await new NotificationService(serviceClient).createDetailed({
    idempotentId: id, userId, eventType: "passport.stamp_earned", sourceType: "rent_buddy", sourceId: bookingId,
    params: { stamps: "top_rated_buddy", count: "1" },
  });
  if (out.row) {
    await new NotificationRouter(serviceClient).route(out.row)
      .catch((err: unknown) => logger.warn({ err }, "RAB stamp-earned notice stored but not routed"));
    return "sent";
  }
  if (out.refusal === "duplicate") return "duplicate";
  if (out.refusal === "insert_failed") {
    if (await stored()) return "duplicate"; // a concurrent delivery stored it first
    throw new Error("Stamp notice unavailable");
  }
  return "skipped"; // the notification owner's own policy (privacy, template)
}

type StampNotifier = (serviceClient: ServiceDb, userId: string, bookingId: string) => Promise<unknown>;

export async function deliverReleasedReviewEffect(
  serviceClient: ServiceDb, claim: ReleasedReviewClaim, notify: StampNotifier = notifyTopRatedStamp,
): Promise<"settled" | "deferred"> {
  const settle = async (stage: "trust" | "passport" | "retry", outcome: string) => {
    const r = await serviceClient.rpc("rab_settle_review_effect", { p_review: claim.reviewId, p_stage: stage, p_outcome: outcome });
    if (r.error) throw new Error("Review effect receipt unavailable");
  };
  try {
    if (!claim.trustDone) {
      // Publication is re-read at the last moment: a review hidden, rejected or
      // held since its claim is not credited. It stays owed and is delivered
      // only if it is disclosed again.
      const due = await serviceClient.rpc("rab_review_effect_due", { p_review: claim.reviewId });
      if (due.error || due.data !== true) {
        await settle("retry", due.error ? "eligibility_unavailable" : "trust_withdrawn");
        return "deferred";
      }
      const result = claim.reviewerId === null ? null : await recordTrustEvent(serviceClient, { // null: nobody is left to credit, so the stage is done and the stamp goes on
        userId: claim.reviewerId,
        eventType: "rent_buddy_positive_review",
        category: "community_value",
        delta: Number(claim.rating) >= 4 ? 4 : 2,
        severity: "minor",
        sourceType: "review",
        sourceId: claim.reviewId,
        // A replay can come days after submission. Deduplicate back through it.
        dedupWindowHours: Math.max(24, Math.ceil((Date.now() - Date.parse(claim.submittedAt)) / 3_600_000) + 1),
        counterpartyUserId: claim.revieweeId ?? undefined,
      });
      // Every skip but a confirmed duplicate delays this credit and never
      // cancels it. The label tells an intentional off switch or a reached cap
      // (flag_off, daily_cap) from an outage (flag_unreadable, cap_unreadable,
      // dedup_unverifiable).
      if (result && !result.ok && result.skipReason !== "dedup") {
        await settle("retry", `trust_${outcomeToken(result.skipReason)}`);
        return "deferred";
      }
      await settle("trust", !result ? "trust_reviewer_gone" : result.ok ? "trust_applied" : "trust_duplicate");
    }
    if (!claim.passportDone) {
      let outcome = "passport_not_applicable";
      if (claim.role === "traveler" && claim.revieweeId) {
        const summary = await serviceClient.rpc("rab_passport_service_reviews", { p_subject: claim.revieweeId });
        if (summary.error || !summary.data) {
          await settle("retry", "passport_summary_unavailable");
          return "deferred";
        }
        if (Number(summary.data.averageAsBuddy) >= 4.8 && Number(summary.data.asBuddy) >= 3) {
          const { awardStamp } = await import("../services/passport/StampAwardEngine.js");
          const award = await awardStamp(serviceClient, {
            userId: claim.revieweeId, definitionSlug: "top_rated_buddy",
            sourceType: "rent_buddy", sourceId: claim.bookingId,
          });
          const token = award.awarded ? "awarded" : outcomeToken(award.reason);
          if (!award.awarded && !STAMP_SETTLED.has(token)) {
            await settle("retry", `passport_${token}`);
            return "deferred";
          }
          outcome = `passport_${token}`;
          // This booking's award notifies: a new award, or already_awarded (the
          // award for this booking exists, so an earlier attempt may have lost
          // its notice). The notice is idempotent per booking, so a retry never
          // notifies twice; already_earned (held from another booking) stays
          // silent. A notice that could not be stored keeps the stage owed;
          // the retry finds already_awarded and never re-awards.
          if (award.awarded || token === "already_awarded") {
            try {
              await notify(serviceClient, claim.revieweeId, claim.bookingId);
            } catch {
              await settle("retry", "passport_notice_unavailable");
              return "deferred";
            }
          }
        } else outcome = "passport_below_threshold";
      }
      await settle("passport", outcome);
    }
    return "settled";
  } catch (err) {
    // The lease (or this backoff, if it can be recorded) returns the review to
    // the queue; the next claim re-reads eligibility and the completed stages.
    // 4380's insert guard refusing the credit is a policy outcome (the review
    // stopped being creditable after the last read), not an outage.
    const withdrawn = /rab_review_not_creditable/.test(String((err as Error)?.message ?? ""));
    await settle("retry", withdrawn ? "trust_withdrawn" : "effect_unavailable").catch(() => undefined);
    return "deferred";
  }
}

/** Deliver due released-review effects, on one booking or (null) all of them. */
export async function applyReleasedBuddyReviews(
  serviceClient: ServiceDb, bookingId: string | null, limit = 50, notify: StampNotifier = notifyTopRatedStamp,
) {
  let settled = 0, deferred = 0;
  for (let i = 0; i < limit; i++) {
    const claim = await serviceClient.rpc("rab_claim_review_effects", { p_booking: bookingId });
    if (claim.error) throw new Error("Review disclosure unavailable");
    if (!claim.data) break;
    if (await deliverReleasedReviewEffect(serviceClient, claim.data as ReleasedReviewClaim, notify) === "settled") settled++;
    else deferred++;
  }
  return { settled, deferred };
}

// ── Admin — review moderation ─────────────────────────────────────────────────
/** A decision can meet the release or the decision about the other review: PostgreSQL then undoes one of them whole (40P01), and that one is made again, twice at most. */
async function againAfterDeadlock(write: () => PromiseLike<{ data: any; error: any }>): Promise<{ data: any; error: any }> {
  for (let left = 2; ; left--) { const answer = await write(); if (answer.error?.code !== "40P01" || left === 0) return answer; }
}
router.post("/rent-a-buddy/admin/reviews/:reviewId/approve", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin;
  const { reviewId } = req.params;
  if (await refusedOwnRow(req, res, serviceClient, userId, "rent_buddy_reviews", reviewId)) return;

  const { data: review } = await serviceClient.from("rent_buddy_reviews").select("*").eq("id", reviewId).maybeSingle();
  if (!review) return res.status(404).json({ error: "not_found" });
  const standing = reviewStands(req.body?.seenStatus, review.moderation_status, "approved"); if (standing === "otherwise") return answerReviewDecided(res, serviceClient, reviewId, "approved");
  const at = standing === "already" ? review.updated_at : new Date().toISOString(), { data: approved, error: approveErr } = standing === "already" ? { data: [review], error: null } : await againAfterDeadlock(() => serviceClient
    .from("rent_buddy_reviews")
    .update({ moderation_status: "approved", updated_at: at })
    .eq("id", reviewId).eq("moderation_status", review.moderation_status).select("id"));
  if (approveErr) return sendError(res, "db_error", approveErr.message); if (affectedRows(approved) === 0) return answerReviewDecided(res, serviceClient, reviewId, "approved");
  const { error: unrecorded } = await recordDecision(serviceClient, {
    admin_id: userId, target_type: "review", target_id: reviewId,
    action: "review_approved", notes: null,
  }, at, standing === "already" ? REVIEW_DECISIONS : undefined);
  if (unrecorded) req.log?.error?.({ err: unrecorded, reviewId, adminId: userId }, "a Buddy review was approved, but the record of the decision could not be written");

  // Approval may release both reviews, or neither. Only the database's
  // post-trigger disclosure decision can authorize visible reputation. What is
  // not delivered here stays owed on its receipt and the sweeper delivers it.
  if (review.booking_id) await applyReleasedBuddyReviews(serviceClient, review.booking_id)
    .catch(() => req.log?.warn?.("Released Buddy review effects await retry"));

  return res.json({ ok: true });
});

router.post("/rent-a-buddy/admin/reviews/:reviewId/reject", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin;
  const { reviewId } = req.params;
  const { reason } = req.body ?? {};
  if (await refusedOwnRow(req, res, serviceClient, userId, "rent_buddy_reviews", reviewId)) return;

  const { data: review } = await serviceClient
    .from("rent_buddy_reviews")
    .select("id, reviewee_id, moderation_status, updated_at")
    .eq("id", reviewId)
    .maybeSingle();
  if (!review) return res.status(404).json({ error: "not_found" });
  const standing = reviewStands(req.body?.seenStatus, review.moderation_status, "rejected"); if (standing === "otherwise") return answerReviewDecided(res, serviceClient, reviewId, "rejected");
  const at = standing === "already" ? review.updated_at : new Date().toISOString(), { data: rejected, error: rejectErr } = standing === "already" ? { data: [review], error: null } : await againAfterDeadlock(() => serviceClient
    .from("rent_buddy_reviews")
    .update({ is_public: false, moderation_status: "rejected", updated_at: at })
    .eq("id", reviewId).eq("moderation_status", review.moderation_status).select("id"));
  if (rejectErr) return sendError(res, "db_error", rejectErr.message); if (affectedRows(rejected) === 0) return answerReviewDecided(res, serviceClient, reviewId, "rejected");
  const { error: unrecorded } = await recordDecision(serviceClient, {
    admin_id: userId, target_type: "review", target_id: reviewId,
    action: "review_rejected", notes: reason ?? null,
  }, at, standing === "already" ? REVIEW_DECISIONS : undefined);
  if (unrecorded) req.log?.error?.({ err: unrecorded, reviewId, adminId: userId }, "a Buddy review was rejected, but the record of the decision could not be written");
  return res.json({ ok: true });
});

router.get("/rent-a-buddy/admin/reviews", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient } = admin;
  const moderationStatus = (req.query.moderationStatus as string) ?? "pending_moderation";
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = 50;

  const { data, count, error } = await serviceClient
    .from("rent_buddy_reviews")
    .select("*,releasePolicy:rab_review_policies(version)", { count: "exact" })
    .eq("moderation_status", moderationStatus)
    .order("created_at", { ascending: false })
    .range((page - 1) * limit, page * limit - 1);

  if (error) return sendError(res, "db_error", error.message); const notes = await readReviewNotes(serviceClient, data ?? [], admin.userId); if (!notes) return sendError(res, "db_error", "The private notes of these reviews could not be read.", { exposeDetail: true });
  return res.json({ reviews: notes, total: count ?? 0, page });
});

router.get("/rent-a-buddy/admin/bookings", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient } = admin;

  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = 50;
  const status = (req.query.status as string) ?? undefined;
  const city = (req.query.city as string) ?? undefined;
  const category = (req.query.category as string) ?? undefined;
  const paymentMode = (req.query.paymentMode as string) ?? undefined;
  const dateFrom = (req.query.dateFrom as string) ?? undefined;
  const dateTo = (req.query.dateTo as string) ?? undefined;
  if ((status && !isOneOf(BOOKING_STATUSES, status)) || (paymentMode && !isOneOf(PAYMENT_MODES, paymentMode))) return sendError(res, "invalid_payload", "Unknown booking status or payment.");
  let query = serviceClient
    .from("rent_buddy_bookings")
    .select("*", { count: "exact" })
    .order("created_at", { ascending: false })
    .range((page - 1) * limit, page * limit - 1);
  if (status) query = query.eq("status", status);
  if (city) query = query.ilike("city", `%${city}%`);
  if (category) query = query.eq("category", category);
  if (paymentMode) query = query.eq("payment_mode", paymentMode);
  if (dateFrom) query = query.gte("booking_date", dateFrom);
  if (dateTo) query = query.lte("booking_date", dateTo);

  const [{ data, count, error }, own] = await Promise.all([query, ownBookingIds(req, serviceClient, admin.userId)]); if (error) return sendError(res, "db_error", error.message);
  return res.json({ bookings: (data ?? []).map((b: any) => mapAdminBooking(b, own)), total: count ?? 0 });
});

router.get("/rent-a-buddy/admin/analytics", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient } = admin;

  // Bookings are those made in the last `days` days; Buddies, applications and flags are how things stand now.
  const days = Number(req.query.days);
  const since = Number.isFinite(days) && days > 0 ? new Date(Date.now() - Math.min(days, 3650) * 86_400_000).toISOString() : null;
  const made = (query: any) => (since ? query.gte("created_at", since) : query);
  const own = await ownCasesOr500(req, res, serviceClient, admin.userId, "rent_buddy_policy_flags"); if (!own) return;
  const reads = await Promise.all([
    serviceClient.from("rent_buddy_profiles").select("id", { count: "exact" }),
    serviceClient.from("rent_buddy_profiles").select("id", { count: "exact" }).eq("status", "active"),
    made(serviceClient.from("rent_buddy_bookings").select("id", { count: "exact" })),
    made(serviceClient.from("rent_buddy_bookings").select("id", { count: "exact" }).eq("status", "completed")),
    serviceClient.from("rent_buddy_applications").select("id", { count: "exact" }).eq("status", "pending"),
    made(serviceClient.from("rent_buddy_bookings").select("total_usd").eq("status", "completed")),
    made(serviceClient.from("rent_buddy_bookings").select("status, city, category")).order("id"), // as stored, a row moves when anything on it changes, and the lists below with it
    leaveOutOwnCases(serviceClient.from("rent_buddy_policy_flags").select("id", { count: "exact" }).eq("status", "open"), own, FLAG_PEOPLE),
  ]);
  const unread = reads.find((read: any) => read.error);
  if (unread) return sendError(res, "db_error", (unread as any).error.message); // a figure that was not read is not 0
  const [totalBuddies, activeBuddies, totalBookings, completedBookings, pendingApps, { data: revenueData }, { data: bookingsForBreakdown }, { count: openFlagsCount }] = reads as any[];

  const totalRevenueUsd = (revenueData ?? []).reduce((s: number, r: any) => s + Number(r.total_usd ?? 0), 0);

  const statusMap: Record<string, number> = {};
  const cityMap: Record<string, number> = {};
  const categoryMap: Record<string, number> = {};
  for (const bk of bookingsForBreakdown ?? []) {
    const b = bk as any;
    statusMap[b.status] = (statusMap[b.status] ?? 0) + 1;
    if (b.city) cityMap[b.city] = (cityMap[b.city] ?? 0) + 1;
    if (b.category) categoryMap[b.category] = (categoryMap[b.category] ?? 0) + 1;
  }
  const bookingsByStatus = Object.entries(statusMap).map(([status, count]) => ({ status, count }));
  const bookingsByCity = Object.entries(cityMap).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([city, count]) => ({ city, count }));
  const bookingsByCategory = Object.entries(categoryMap).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([category, count]) => ({ category, count }));

  return res.json({
    totalBuddies: totalBuddies.count ?? 0,
    activeBuddies: activeBuddies.count ?? 0,
    totalBookings: totalBookings.count ?? 0,
    completedBookings: completedBookings.count ?? 0,
    totalRevenue: totalRevenueUsd,
    totalRevenueUsd,
    pendingApplications: pendingApps.count ?? 0,
    openFlags: openFlagsCount ?? 0,
    bookingsByStatus,
    bookingsByCity,
    bookingsByCategory,
  });
});

// ── Admin — Safety flags ──────────────────────────────────────────────────────

router.get("/rent-a-buddy/admin/safety/flags", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient } = admin;

  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = 50;
  const severity = (req.query.severity as string) ?? undefined;
  const status = (req.query.status as string) ?? "open";

  let query = serviceClient
    .from("rent_buddy_policy_flags")
    .select("*", { count: "exact" })
    .order("created_at", { ascending: false })
    .range((page - 1) * limit, page * limit - 1);

  if (severity) query = query.eq("severity", severity);
  if (status)   query = query.eq("status", status); const own = await ownCasesOr500(req, res, serviceClient, admin.userId, "rent_buddy_policy_flags"); if (!own) return;

  const { data, count, error } = await leaveOutOwnCases(query, own, FLAG_PEOPLE); if (error) return sendError(res, "db_error", error.message); void logOwnCasesNobodyReads(req.log, serviceClient, own, "rent_buddy_policy_flags", "reporter_user_id", (q) => q.eq("status", "open"));
  return res.json({ flags: await flagsForAdministrators(serviceClient, req.log, data ?? []), total: count ?? 0 });
});

router.post("/rent-a-buddy/admin/safety/flags/:flagId/dismiss", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin;

  const { flagId } = req.params;
  const { data: flag } = await serviceClient
    .from("rent_buddy_policy_flags")
    .select("id, booking_id, flagged_user_id, reporter_user_id, status")
    .eq("id", flagId)
    .maybeSingle(); const own = await ownCasesOr500(req, res, serviceClient, userId, "rent_buddy_policy_flags"); if (!own) return;
  if (!flag || isOwnCase(flag, own, FLAG_PEOPLE)) return res.status(404).json({ error: "not_found" });
  const gone = flag.flagged_user_id === null, notes = gone ? null : req.body?.notes ?? null; // whoever it was about deleted the account: the quoted words and a note would be kept against nobody
  const { data: stored, error: notStored } = await decideFlag(serviceClient, flag, "dismissed", notes); if (notStored) return sendError(res, "db_error", notStored.message); if (affectedRows(stored) === 0) return answerDecidedMeanwhile(res, serviceClient, "rent_buddy_policy_flags", flagId, "dismissed");

  await serviceClient.from("rent_buddy_admin_actions").insert({
    admin_id: userId,
    target_type: "flag",
    target_id: flagId,
    action: "dismissed",
    notes,
  });

  return res.json({ ok: true });
});

router.post("/rent-a-buddy/admin/safety/flags/:flagId/confirm", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin;

  const { flagId } = req.params;
  const { data: flag } = await serviceClient
    .from("rent_buddy_policy_flags")
    .select("*")
    .eq("id", flagId)
    .maybeSingle(); const own = await ownCasesOr500(req, res, serviceClient, userId, "rent_buddy_policy_flags"); if (!own) return;
  if (!flag || isOwnCase(flag, own, FLAG_PEOPLE)) return res.status(404).json({ error: "not_found" });

  const f = flag as any, gone = f.flagged_user_id === null, notes = gone ? null : req.body?.notes ?? null; // gone: as in dismiss, above

  // "applied"           the buddy profile really is on risk hold
  // "no_buddy_profile"  the flagged user has no buddy profile to hold
  // "failed"            the hold errored — the control is NOT on
  // "not_applicable"    the flag is not critical, so no hold is called for
  let riskHold: "applied" | "no_buddy_profile" | "failed" | "not_applicable" = "not_applicable";

  const { data: stored, error: notStored } = await decideFlag(serviceClient, f, "resolved", notes); if (notStored) return sendError(res, "db_error", notStored.message); if (affectedRows(stored) === 0 && !await decidedAs(serviceClient, "rent_buddy_policy_flags", flagId, "resolved")) return answerDecidedMeanwhile(res, serviceClient, "rent_buddy_policy_flags", flagId, "resolved");

  // Trust Score penalty emitted HERE (admin confirms), not at scan time, and once for a flag, however often and however late it is confirmed, so that one that was lost can be made good. The hold below is set again by each confirmation: the first one may have failed.
  let penalty: "recorded" | "failed" | "not_applicable" = "not_applicable"; if (f.flagged_user_id) {
    const severityDelta: Record<string, number> = { critical: -30, high: -15, medium: -8, low: -3 };
    const trustSeverity: Record<string, "severe" | "serious" | "moderate" | "minor"> = {
      critical: "severe", high: "serious", medium: "moderate", low: "minor",
    };
    penalty = penaltyOutcome(req, flagId, await recordTrustEvent(serviceClient, { eventId: flagPenaltyId(flagId), dedupWindowHours: 24 * 365 * 100, // always, not only for a day
      userId: f.flagged_user_id,
      eventType: "rent_buddy_policy_flag_confirmed",
      category: "respect_safety",
      delta: severityDelta[f.severity] ?? -5,
      severity: trustSeverity[f.severity] ?? "minor",
      sourceType: "admin",
      sourceId: flagId,
    }).catch((err: unknown) => ({ ok: false, err })));

    // Risk hold for critical flags.
    //
    // The statement's ONLY predicate is user_id, so zero matched rows has
    // exactly one meaning: the flagged user has no rent_buddy_profiles row —
    // a flagged TRAVELER, who never applied to be a buddy. That is legitimate
    // and must not be reported as a failure. But it is also indistinguishable,
    // to code that reads neither `error` nor the affected-row count, from a
    // hold that FAILED to land on a buddy who does have a profile: supabase-js
    // resolves a zero-row UPDATE as `{ data: null, error: null }`, the same
    // shape a successful one returns, and this call discarded even that. The
    // route then answered {ok:true} for a critical safety flag whose hold was
    // never applied.
    //
    // All three outcomes are now distinguished and reported in the response,
    // and the two that are not "the hold is on" are logged with the flag and
    // user ids so an operator can act on them.
    if (f.severity === "critical") {
      const { data: held, error: holdErr } = await serviceClient.from("rent_buddy_profiles")
        .update({ risk_hold: true, admin_status: "disabled" })
        .eq("user_id", f.flagged_user_id)
        .select("user_id");
      if (holdErr) {
        // A critical hold that errored is a safety control that is NOT on.
        riskHold = "failed";
        req.log?.error?.(
          { err: holdErr, flagId, flaggedUserId: f.flagged_user_id },
          "rent-a-buddy: critical-flag risk hold FAILED — the buddy is not disabled",
        );
      } else if (affectedRows(held) === 0) {
        // OPEN POLICY QUESTION (RAB_CRITICAL_HOLD_WITHOUT_PROFILE): a critical
        // flag against a user with no buddy profile currently holds NOTHING,
        // and nothing carries the hold forward if that user later applies to
        // become a buddy. Whether the hold should be pre-created (a
        // rent_buddy_user_limits row, an application block, or a profile row
        // in `disabled` state) is an owner decision about the buddy-onboarding
        // funnel, not one this handler may make on a moderator's behalf. Until
        // it is decided, the truthful state is reported rather than assumed.
        riskHold = "no_buddy_profile";
        req.log?.warn?.(
          { flagId, flaggedUserId: f.flagged_user_id },
          "rent-a-buddy: critical-flag risk hold matched no rent_buddy_profiles row " +
          "(flagged user is not a buddy) — no hold exists to carry into a future application",
        );
      } else {
        riskHold = "applied";
      }
    }
  }

  await serviceClient.from("rent_buddy_admin_actions").insert({
    admin_id: userId,
    target_type: "flag",
    target_id: flagId,
    action: "confirmed",
    notes,
    // No column carries riskHold here: 0047 defines rent_buddy_admin_actions
    // with (id, admin_id, target_type, target_id, action, notes, created_at)
    // and 0107 adds only `details`, so which shape is live depends on which
    // migration created the table. Writing an unknown column would make this
    // (unchecked) audit insert fail silently and lose the row entirely, so the
    // hold outcome travels in the response and the log instead.
  });

  // riskHold is reported to the admin who confirmed the flag. `ok` still
  // describes the confirmation (which did happen); it never again stands in
  // for a critical hold that did not. A penalty that is missing is an error: the form stays open, and the same confirmation again records it.
  return penalty === "failed" ? res.status(503).json({ error: "degraded_unavailable", message: "The report is confirmed, but its effect on the trust score could not be saved. Please confirm it again.", retryable: true, riskHold, penalty }) : res.json({ ok: true, riskHold, penalty });
});

router.post("/rent-a-buddy/admin/safety/flags/:flagId/escalate", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin;

  const { flagId } = req.params;
  const { data: flag } = await serviceClient
    .from("rent_buddy_policy_flags")
    .select("id, booking_id, flagged_user_id, reporter_user_id, status")
    .eq("id", flagId)
    .maybeSingle(); const own = await ownCasesOr500(req, res, serviceClient, userId, "rent_buddy_policy_flags"); if (!own) return;
  if (!flag || isOwnCase(flag, own, FLAG_PEOPLE)) return res.status(404).json({ error: "not_found" });

  const { data: stored, error: notStored } = await decideFlag(serviceClient, flag, "escalated", req.body?.notes ? `[ESCALATED] ${req.body.notes}` : "[ESCALATED TO SUPPORT]"); if (notStored) return sendError(res, "db_error", notStored.message); if (affectedRows(stored) === 0) return answerDecidedMeanwhile(res, serviceClient, "rent_buddy_policy_flags", flagId, "escalated");

  await serviceClient.from("rent_buddy_admin_actions").insert({
    admin_id: userId,
    target_type: "flag",
    target_id: flagId,
    action: "escalated",
    notes: req.body?.notes ?? null,
  });

  return res.json({ ok: true });
});

// ── Admin — Safety events ─────────────────────────────────────────────────────

router.get("/rent-a-buddy/admin/safety/events", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId: adminId } = admin;

  // The most urgent kind first, then the newest; a page goes on from the last
  // alert shown (lib/rentBuddySafetyAlerts.ts). Taking and closing an alert, and
  // the number of open ones, are in routes/rentABuddySafetyAlerts.ts.
  const status = ((req.query.status as string) || "open") as SafetyAlertStatus;
  const after = parseAlertCursor(req.query.after);
  if (!SAFETY_ALERT_STATUSES.includes(status)) {
    return sendError(res, "invalid_payload", `status must be one of: ${SAFETY_ALERT_STATUSES.join(", ")}.`);
  }
  if (req.query.after && !after) return sendError(res, "invalid_payload", "after must be a cursor this list gave.");

  // FAIL LOUD. This is the queue an admin works emergencies out of. With the
  // error unbound, an unreadable rent_buddy_safety_events resolved to
  // `data === undefined` and rendered "no open safety events" — an empty queue
  // is exactly what a healthy queue looks like, so nobody would go looking, and
  // triggered emergency phrases would sit unread behind a reassuring screen.
  // An empty list must mean the table was read and is empty.
  try {
    const { own, ...page } = await listSafetyAlerts(serviceClient, { status, adminId, after }); void logOwnCasesNobodyReads(req.log, serviceClient, own, "rent_buddy_safety_events", "actor_user_id", (q) => q.neq("event_status", "resolved"));
    await logSafetyAlertAccess(serviceClient, req.log, adminId, page.events.map((e) => e.id), "read");
    return res.json(page);
  } catch (err) {
    req.log?.error(
      { err: (err as any)?.cause ?? err, status },
      "rent_buddy_safety_events queue read failed — refusing to render an empty queue",
    );
    return sendError(res, "db_error", "Safety event queue is unavailable", { exposeDetail: true });
  }
});

// ── Admin — User limits ───────────────────────────────────────────────────────

router.post("/rent-a-buddy/admin/users/:userId/limits", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId: adminId } = admin; if (refusedOwnAccount(res, adminId, req.params.userId)) return;

  const { userId } = req.params;
  const {
    rentBuddyDisabled,
    buddyDisabled,
    travelerBookingDisabled,
    nightlifeDisabled,
    cashBalanceDisabled,
    maxBookingDurationMinutes,
    publicMeetupRequired,
    fullInAppPaymentRequired,
    reason,
  } = req.body ?? {};

  // Only what is named is changed: one more limit does not take away one that somebody else set. A first row
  // starts without any other limit, by the defaults of the table.
  const { data, error } = await saveUserLimits(
    serviceClient,
    userId,
    {
      rent_buddy_disabled: rentBuddyDisabled ?? undefined,
      buddy_disabled: buddyDisabled ?? undefined,
      traveler_booking_disabled: travelerBookingDisabled ?? undefined,
      nightlife_disabled: nightlifeDisabled ?? undefined,
      cash_balance_disabled: cashBalanceDisabled ?? undefined,
      max_booking_duration_minutes: maxBookingDurationMinutes,
      public_meetup_required: publicMeetupRequired ?? undefined,
      full_in_app_payment_required: fullInAppPaymentRequired ?? undefined,
    },
    { reason, adminId },
  );

  if (error) return sendError(res, "db_error", error.message);

  await serviceClient.from("rent_buddy_admin_actions").insert({
    admin_id: adminId,
    target_type: "user",
    target_id: userId,
    action: "limits_applied",
    notes: reason ?? null,
  });

  return res.status(201).json({ limits: data });
});

router.patch("/rent-a-buddy/admin/users/:userId/limits", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId: adminId } = admin; if (refusedOwnAccount(res, adminId, req.params.userId)) return;

  const { userId } = req.params;
  const body = req.body ?? {};
  const patch: Record<string, any> = { updated_at: new Date().toISOString() };

  if (body.rentBuddyDisabled !== undefined)          patch.rent_buddy_disabled            = body.rentBuddyDisabled;
  if (body.buddyDisabled !== undefined)               patch.buddy_disabled                 = body.buddyDisabled;
  if (body.travelerBookingDisabled !== undefined)     patch.traveler_booking_disabled      = body.travelerBookingDisabled;
  if (body.nightlifeDisabled !== undefined)           patch.nightlife_disabled             = body.nightlifeDisabled;
  if (body.cashBalanceDisabled !== undefined)         patch.cash_balance_disabled          = body.cashBalanceDisabled;
  if (body.maxBookingDurationMinutes !== undefined)   patch.max_booking_duration_minutes   = body.maxBookingDurationMinutes;
  if (body.publicMeetupRequired !== undefined)        patch.public_meetup_required         = body.publicMeetupRequired;
  if (body.fullInAppPaymentRequired !== undefined)    patch.full_in_app_payment_required   = body.fullInAppPaymentRequired;
  if (body.reason !== undefined)                      patch.reason                         = body.reason;

  // These columns ARE the account restriction — rent_buddy_disabled,
  // buddy_disabled, traveler_booking_disabled, nightlife_disabled. A user with
  // no rent_buddy_user_limits row (the row is created by the sibling POST,
  // which upserts) matches zero rows here, and PostgREST reports zero matched
  // rows with no error, so this handler answered {ok:true} and wrote a
  // "limits_updated" admin-action row while the user stayed unrestricted. The
  // error was not read either. `.select()` makes the update RETURNING so the
  // rows it actually touched can be counted.
  const { reason, updated_at: _at, ...limits } = patch;
  const { data: limitRow, error: limitsErr } =
    await saveUserLimits(serviceClient, userId, limits, { reason, onlyExisting: true });

  if (limitsErr) return sendError(res, "db_error", limitsErr.message);

  if (!limitRow) {
    req.log?.error(
      { userId, adminId, patch },
      "rent-a-buddy admin limits PATCH matched no rent_buddy_user_limits row — no restriction was applied",
    );
    return sendError(
      res,
      "not_found",
      "No Rent-A-Buddy limits row exists for this user. Create one with POST /rent-a-buddy/admin/users/:userId/limits first.",
    );
  }

  await serviceClient.from("rent_buddy_admin_actions").insert({
    admin_id: adminId,
    target_type: "user",
    target_id: userId,
    action: "limits_updated",
    notes: body.reason ?? null,
  });

  return res.json({ ok: true });
});


// ══════════════════════════════════════════════════════════════════════════════
// COMPLIANCE & LAUNCH HARDENING — added in 0051 migration cycle
// ══════════════════════════════════════════════════════════════════════════════

// ── Legal disclaimer constants ─────────────────────────────────────────────────

export const DISCLAIMER_MAIN =
  "Rent a Buddy is a local guide and travel companionship service. It is not a dating, escort, adult-service, romantic, or sexual-service platform. All meetups start at public locations. Both parties are responsible for their own safety and compliance with local laws.";

export const DISCLAIMER_ADULT_SERVICE =
  "This platform strictly prohibits adult services, sexual services, escort services, or any romantic or intimate service arrangement. Any request or offer of such services will result in immediate account suspension and may be reported to authorities.";

export const DISCLAIMER_EMERGENCY =
  "In a genuine emergency, call local emergency services immediately (112 / 911 / 999). This app's safety tools are a supplement, not a replacement, for emergency services. Share your location with a trusted contact before any meetup.";

export const DISCLAIMER_TRANSPORTATION =
  "Rent a Buddy does not provide licensed transportation, licensed tour guide services, or professional driver services. Buddies who offer travel support do so as fellow community members, not as licensed professionals. Transport features are not currently available.";

// ── Nightlife prohibited-behavior patterns ────────────────────────────────────

const NIGHTLIFE_PROHIBITED_PATTERNS = [
  /\bunapproved\s+guest/i,
  /\bbringing\s+extra\s+people\b/i,
  /\bprivate\s+after\s+party/i,
  /\bafter\s+hours\s+at\s+my\s+place\b/i,
  /\bafter\s+hours\s+at\s+hotel\b/i,
];

function hasNightlifeProhibitedContent(text: string): boolean {
  return NIGHTLIFE_PROHIBITED_PATTERNS.some((p) => p.test(text));
}

// ── Privacy-strip helpers ──────────────────────────────────────────────────────

function stripTravelerPrivateFields(travelerRow: any): any {
  if (!travelerRow) return null;
  const { legal_name, id_document_ref, hotel_address, exact_location, home_address, ...safe } = travelerRow;
  return safe;
}

// ── Launch control helpers ─────────────────────────────────────────────────────

/** Resolved launch-control policy for one (country, city, category) selector. */
export interface ResolvedLaunchControl {
  enabled: boolean;
  waitlistOnly: boolean;
  minAge: number;
  nightlifeMinAge: number;
  requireIdVerification: boolean;
  requirePhoneVerification: boolean;
  fullPaymentRequired: boolean;
}

/**
 * The SINGLE precedence order for "which launch control applies", most-specific
 * first. Every path that resolves a launch control — getLaunchControl() (DB) and
 * resolveLaunchControlFromRows() (in-memory; bookingCouldFollow asks it) —
 * builds its match order from THIS function so the two cannot drift. Mirrors the
 * `country → city → category` fallthrough the product owner specified. A control for a city without its country goes before the one of the country as well, but only closes: see onlyCloses.
 */
export function launchControlPrecedence(
  { countryCode, city, category }: { countryCode?: string | null; city?: string | null; category?: string | null },
): Array<{ country_code: string | null; city: string | null; category: string | null }> {
  const specs: Array<{ country_code: string | null; city: string | null; category: string | null }> = [];
  if (category && city && countryCode) specs.push({ country_code: countryCode, city, category }); if (category && city) specs.push({ country_code: null, city, category });
  if (category && countryCode)         specs.push({ country_code: countryCode, city: null, category });
  if (city && countryCode)             specs.push({ country_code: countryCode, city, category: null }); if (city) specs.push({ country_code: null, city, category: null });
  // Country-wide catch-all (country-level gating without city/category specificity)
  if (countryCode)                     specs.push({ country_code: countryCode, city: null, category: null });
  if (category)                        specs.push({ country_code: null, city: null, category });
  specs.push({ country_code: null, city: null, category: null });
  return specs;
}

/** Map a raw rent_buddy_launch_controls row to the resolved policy shape. */
export function mapLaunchControlRow(data: any): ResolvedLaunchControl {
  return {
    enabled: data.enabled,
    waitlistOnly: data.waitlist_only,
    minAge: data.min_age ?? 18,
    nightlifeMinAge: data.nightlife_min_age ?? 21,
    requireIdVerification: data.require_id_verification ?? true,
    requirePhoneVerification: data.require_phone_verification ?? true,
    fullPaymentRequired: data.full_payment_required ?? false,
  };
}

/**
 * Pure resolver over an already-loaded set of launch-control rows, for a wish whose
 * country may not be known yet (bookingCouldFollow). The precedence + row
 * mapping are IDENTICAL to the DB-backed getLaunchControl() below.
 */
export function resolveLaunchControlFromRows(
  rows: any[],
  sel: { countryCode?: string | null; city?: string | null; category?: string | null },
): ResolvedLaunchControl | null {
  for (const s of launchControlPrecedence(sel)) {
    const m = (rows ?? []).find((c: any) =>
      ((c.country_code ?? null) === s.country_code) &&
      ((c.city ?? null) === s.city) &&
      ((c.category ?? null) === s.category));
    if (m && !(onlyCloses(s) && m.enabled)) return mapLaunchControlRow(m);
  }
  return null;
}

/**
 * Server-authoritative service country for a booking, derived from the buddy
 * being booked (their registered `country`) — NEVER from untrusted client input.
 *
 * Derivation rule (deliberate): return the buddy's `country` as-is (whitespace
 * trimmed; empty/whitespace → null). We do NOT translate names to ISO codes.
 * Throughout Rent-a-Buddy, launch controls and the buddy profile use the SAME
 * free-text country convention and are matched by exact string equality
 * (getLaunchControl's `.eq("country_code", …)`, the admin control-create path,
 * and rentABuddySpec's verification-policy matcher all compare `country_code`
 * directly against `buddy.country`). Introducing a name→code mapping here would
 * silently break that existing equality-based matching, so we mirror it instead.
 * Normalising empty/whitespace to null only makes the fail-closed path fire MORE
 * often, never less — it cannot weaken the gate.
 */
export function deriveServiceCountry(buddyProfile: any): string | null {
  const raw = (buddyProfile as any)?.country;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function getLaunchControl(
  client: any,
  { countryCode, city, category }: { countryCode?: string; city?: string; category?: string },
): Promise<ResolvedLaunchControl | null> {
  for (const q of launchControlPrecedence({ countryCode, city, category })) {
    // findLaunchControlRow, not an inline `.maybeSingle()`. Any database in which
    // an admin pressed one of the four (now fixed) onConflict upserts carries
    // duplicate rows for an all-NULL key, and `.maybeSingle()` reports those as
    // an error with `data: null` — i.e. it reads a DUPLICATED control as a
    // MISSING one, which silently sends every booking that depends on it into
    // enforceBookingCreationGates' deny-by-default branch. The list read takes
    // the first match, exactly as resolveLaunchControlFromRows' `.find()` does,
    // so the DB-backed and in-memory resolvers agree instead of diverging.
    const { row } = await findLaunchControlRow(client, q);
    if (row && !(onlyCloses(q) && row.enabled)) return mapLaunchControlRow(row);
  }
  return null;
}

// ── Eligibility check ──────────────────────────────────────────────────────────

router.get("/rent-a-buddy/me/eligibility", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const serviceClient = sc(client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const category = (req.query.category as string) ?? null;
  const city = (req.query.city as string) ?? undefined;
  const countryCode = (req.query.country as string) ?? undefined;
  const isNightlife = category === "nightlife";

  // Load launch-control requirements for this city/country/category so eligibility
  // reflects the policy-of-record rather than hardcoded constants
  // This endpoint answers "can I, the TRAVELLER, book?" — so identity, age and
  // phone come from `profiles`. It previously read them from rent_buddy_profiles
  // and so returned eligible:false with reason "age_unverified" for every user
  // who had never applied to become a buddy, i.e. for every actual traveller.
  // The buddy row is still loaded, but only for the buddy-side risk status.
  // `training_completed` was selected here and then never used — dropped rather
  // than gated on, since a traveller's eligibility to book cannot depend on
  // whether they finished BUDDY safety training.
  const [launchCtrl, travIdentity, profileRes, limits] = await Promise.all([
    getLaunchControl(serviceClient, { city, countryCode, category: category ?? undefined }),
    loadTravelerIdentity(serviceClient, user.id),
    serviceClient
      .from("rent_buddy_profiles")
      .select("id, risk_review_status")
      .eq("user_id", user.id)
      .maybeSingle(),
    getUserLimits(serviceClient, user.id),
  ]);

  const profile = profileRes.data;
  const minAge = launchCtrl?.minAge ?? 18;
  const nightlifeMinAge = launchCtrl?.nightlifeMinAge ?? 21;
  // Fail CLOSED when no launch-control row matches. getLaunchControl already
  // defaults these to true when a row EXISTS; defaulting to false when none did
  // meant "no policy of record" was the most permissive state in the system.
  const requireId = launchCtrl?.requireIdVerification ?? true;
  const requirePhone = launchCtrl?.requirePhoneVerification ?? true;

  const reasons: string[] = [];

  if (limits?.rent_buddy_disabled || limits?.traveler_booking_disabled) {
    reasons.push("account_restricted");
  }

  const riskStatus = profile ? (profile as any).risk_review_status : "normal";
  if (riskStatus === "suspended") reasons.push("account_suspended");
  if (riskStatus === "under_review") reasons.push("account_under_review");

  const phoneVerified = travIdentity.phoneVerified;
  if (requirePhone && !phoneVerified) reasons.push("phone_not_verified");

  const idVerified = travIdentity.idVerified;
  if (requireId && !idVerified) reasons.push("id_not_verified");

  // THREE REASONS, NOT ONE. `loadTravelerIdentity` collapses BOTH the verified-
  // minor contradiction and an unreadable `identity_verifications` into
  // `age === null`, and this endpoint reported all of it as `age_unverified` —
  // a statement that this user has no date of birth on file. For a verified
  // minor that is false (it is on file and contradicted), and during an outage
  // of a DIFFERENT table it is a verdict invented out of a failed read. The
  // interface already carries `verifiedMinor` and `verificationUnreadable`;
  // this reads them instead of guessing from the hole they leave behind.
  let ageOk = true;
  const age: number | null = travIdentity.age;
  if (travIdentity.verificationUnreadable) {
    reasons.push("age_check_unavailable");
    ageOk = false;
  } else if (travIdentity.verifiedMinor) {
    reasons.push("age_not_verified_adult");
    ageOk = false;
  } else if (age !== null) {
    if (age < minAge) { reasons.push(`age_under_${minAge}`); ageOk = false; }
    if (isNightlife && age < nightlifeMinAge) { reasons.push(`nightlife_requires_${nightlifeMinAge}`); ageOk = false; }
  } else {
    reasons.push("age_unverified");
    ageOk = false;
  }

  if (isNightlife && limits?.nightlife_disabled) reasons.push("nightlife_access_restricted");

  const eligible = reasons.length === 0;

  return res.json({
    eligible,
    reasons,
    age,
    ageOk,
    phoneVerified,
    idVerified,
    riskStatus: partyRiskStatus(riskStatus),
    disclaimers: {
      main: DISCLAIMER_MAIN,
      adultService: DISCLAIMER_ADULT_SERVICE,
      emergency: DISCLAIMER_EMERGENCY,
    },
  });
});

// ── Location availability & launch status ──────────────────────────────────────

router.get("/rent-a-buddy/availability/location", async (req, res) => {
  const serviceClient = sc();
  if (!serviceClient) return res.json({ available: false, waitlistOnly: false, reason: "service_unavailable" });

  const globalEnabled = await checkRentBuddyEnabled(serviceClient);
  if (!globalEnabled) return res.json({ available: false, waitlistOnly: false, reason: "feature_disabled" });
  if (await allBookingsPaused(serviceClient)) return res.json({ available: false, waitlistOnly: false, reason: "globally_paused" });
  const countryCode = (req.query.country as string) ?? undefined;
  const city = (req.query.city as string) ?? undefined;
  const category = (req.query.category as string) ?? undefined;

  const control = await getLaunchControl(serviceClient, { countryCode, city, category });

  if (!control) {
    return res.json({ available: false, waitlistOnly: true, reason: "city_not_launched" });
  }

  if (!control.enabled && !control.waitlistOnly) {
    return res.json({ available: false, waitlistOnly: false, reason: "city_disabled" });
  }

  if (!control.enabled && control.waitlistOnly) {
    return res.json({ available: false, waitlistOnly: true, reason: "waitlist_only",
      minAge: control.minAge, nightlifeMinAge: control.nightlifeMinAge });
  }

  return res.json({
    available: true,
    waitlistOnly: false,
    minAge: control.minAge,
    nightlifeMinAge: control.nightlifeMinAge,
    requireIdVerification: control.requireIdVerification,
    requirePhoneVerification: control.requirePhoneVerification,
    fullPaymentRequired: control.fullPaymentRequired,
    disclaimers: {
      main: DISCLAIMER_MAIN,
      emergency: DISCLAIMER_EMERGENCY,
    },
  });
});

router.get("/rent-a-buddy/launch-status", async (req, res) => {
  const serviceClient = sc();
  if (!serviceClient) return res.json({ enabled: false, categories: {} });

  const globalEnabled = await checkRentBuddyEnabled(serviceClient);
  if (!globalEnabled) return res.json({ enabled: false, categories: {} });

  const { data } = await serviceClient
    .from("rent_buddy_launch_controls")
    .select("category, enabled, waitlist_only, min_age, nightlife_min_age")
    .is("country_code", null)
    .is("city", null);

  const categories: Record<string, { enabled: boolean; waitlistOnly: boolean; minAge: number }> = {};
  for (const row of (data ?? []) as any[]) {
    if (row.category) {
      categories[row.category] = {
        enabled: row.enabled,
        waitlistOnly: row.waitlist_only,
        minAge: row.category === "nightlife" ? row.nightlife_min_age : row.min_age,
      };
    }
  }

  return res.json({ enabled: globalEnabled, categories });
});

// ── Admin — Launch controls CRUD ──────────────────────────────────────────────

router.get("/rent-a-buddy/admin/launch-controls", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient } = admin;

  const { data, error } = await serviceClient
    .from("rent_buddy_launch_controls")
    .select("*")
    .order("category");
  if (error) return sendError(res, "db_error", error.message);
  return res.json({ controls: data ?? [] });
});

router.post("/rent-a-buddy/admin/launch-controls", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin;

  const {
    countryCode = null, city = null, category = null, enabled = false,
    waitlistOnly = false, minAge = 18, nightlifeMinAge = 21,
    requireIdVerification = true, requirePhoneVerification = true,
    // minDepositPct defaults to 0, not 30. An admin who creates a launch
    // control without naming a deposit floor used to ship a 30 % one, which is
    // the same hard-coded deposit fraction the booking route carried and the
    // decision of 2026-10-04 removes. `min_deposit_pct` is WRITE-ONLY in this
    // tree — nothing reads the column — so no money was ever computed from it;
    // it is corrected so the admin screen stops advertising a floor that no
    // booking honours.
    fullPaymentRequired = false, minDepositPct = 0, notes,
  } = req.body ?? {};

  // PostgreSQL NULLs do not satisfy UNIQUE equality, so onConflict with nullable
  // columns is unreliable. This handler was fixed by hand with a select-then-
  // update/insert; it now shares that fix with the four rentABuddySpec.ts admin
  // writers via lib/rentBuddyLaunchControls.ts, so the five cannot drift apart.
  const controlKey = normalizeLaunchControlKey({ countryCode, city, category });

  const controlPayload: Record<string, unknown> = {
    enabled,
    waitlist_only: waitlistOnly,
    min_age: minAge,
    nightlife_min_age: nightlifeMinAge,
    require_id_verification: requireIdVerification,
    require_phone_verification: requirePhoneVerification,
    full_payment_required: fullPaymentRequired,
    min_deposit_pct: minDepositPct,
    notes: notes ?? null,
  };

  const { data, error } = await upsertLaunchControlRow(
    serviceClient, controlKey, controlPayload, userId,
  );

  if (error) return sendError(res, "db_error", String((error as any).message ?? error));

  await serviceClient.from("rent_buddy_admin_access_logs").insert({
    admin_id: userId,
    resource: "launch_control",
    resource_id: category ?? "global",
    reason: `Created/updated launch control: enabled=${enabled}`,
  });

  return res.status(201).json({ control: data, ok: true, ...opensNothing({ ...controlKey, enabled }) });
});

router.patch("/rent-a-buddy/admin/launch-controls/:controlId", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin;

  const { controlId } = req.params;
  const patch: Record<string, any> = { updated_at: new Date().toISOString() };
  const b = req.body ?? {};

  if (b.enabled !== undefined)                 patch.enabled                  = b.enabled;
  if (b.waitlistOnly !== undefined)            patch.waitlist_only            = b.waitlistOnly;
  if (b.minAge !== undefined)                  patch.min_age                  = b.minAge;
  if (b.nightlifeMinAge !== undefined)         patch.nightlife_min_age        = b.nightlifeMinAge;
  if (b.requireIdVerification !== undefined)   patch.require_id_verification  = b.requireIdVerification;
  if (b.requirePhoneVerification !== undefined)patch.require_phone_verification = b.requirePhoneVerification;
  if (b.fullPaymentRequired !== undefined)     patch.full_payment_required    = b.fullPaymentRequired;
  if (b.notes !== undefined)                   patch.notes                    = b.notes;

  const { data: patched, error: lcPatchErr } = await serviceClient.from("rent_buddy_launch_controls").update(patch).eq("id", controlId).select("country_code, city, enabled");
  if (lcPatchErr) return sendError(res, "db_error", lcPatchErr.message);
  await serviceClient.from("rent_buddy_admin_access_logs").insert({
    admin_id: userId, resource: "launch_control", resource_id: controlId,
    reason: `Patched launch control`,
  });

  return res.json({ ok: true, ...(b.enabled === true && opensNothing(patched?.[0])) });
});

// ── Mutual tagging consent ─────────────────────────────────────────────────────

router.post("/rent-a-buddy/bookings/:bookingId/tag-consent", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const serviceClient = sc(client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { targetUserId, postId } = req.body ?? {};

  if (!targetUserId) return res.status(400).json({ error: "invalid_payload", message: "targetUserId required" });

  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings").select("id, traveler_id, buddy_id, status")
    .eq("id", bookingId).maybeSingle();

  if (!booking) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, booking, user.id, res);
  if (!party) return;

  // Validate targetUserId is exactly the opposite booking party
  const validTargets = [party.buddyUserId, (booking as any).traveler_id].filter((id) => id !== user.id);
  if (!validTargets.includes(targetUserId)) {
    return res.status(400).json({
      error: "invalid_target",
      message: "Tag consent can only be requested between the two booking parties.",
    });
  }

  const bStatus = (booking as any).status;
  if (bStatus === "disputed") {
    return res.status(403).json({ error: "consent_blocked", message: TAG_CONSENT_UNAVAILABLE });
  }
  // The safety flag is deliberately not read here: any answer that depended on it
  // would tell the caller that the other person used the safety exit. The request
  // is stored like any other and stays `pending`; nothing announces it to its
  // target, and /approve refuses it when that target used the safety exit.

  // This row IS the consent record, including a `declined` one. An unreadable
  // rent_buddy_tag_consents resolves as `{ data: null }`, indistinguishable
  // from "never asked", so ignoring `error` inserts a NEW pending consent —
  // re-asking to tag someone who has already declined to be tagged, and
  // presenting the requester with a fresh pending state over a settled refusal.
  // A consent decision must never be overwritten by a failed read.
  const { data: existing, error: existingErr } = await serviceClient
    .from("rent_buddy_tag_consents")
    .select("id, consent_status, decline_reason")
    .eq("booking_id", bookingId)
    .eq("requester_id", user.id)
    .eq("target_id", targetUserId)
    .maybeSingle();

  if (existingErr) {
    req.log?.error({ err: existingErr, bookingId, targetUserId }, "tag-consent: existing-consent check unavailable");
    return sendPreconditionUnavailable(res, "We could not check the existing tagging consent for this booking. Please try again shortly.");
  }

  if (existing) { const { data: again, error: refused } = await askAgain(serviceClient, existing, postId ?? null); if (refused) return sendError(res, "db_error", refused.message); if (again) return res.status(201).json({ consent: again, ok: true });
    return res.json({ consentId: (existing as any).id, status: (existing as any).consent_status, alreadyExists: true });
  }

  const { data: consent, error: consentErr } = await serviceClient.from("rent_buddy_tag_consents").insert({
    booking_id: bookingId,
    requester_id: user.id,
    target_id: targetUserId,
    post_id: postId ?? null,
    consent_status: "pending",
  }).select().maybeSingle(); if (consentErr) return sendError(res, "db_error", consentErr.message);

  return res.status(201).json({ consent, ok: true });
});

router.post("/rent-a-buddy/tag-consents/:consentId/approve", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const serviceClient = sc(client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { consentId } = req.params;
  const { data: consent } = await serviceClient
    .from("rent_buddy_tag_consents").select("*").eq("id", consentId).maybeSingle();

  if (!consent) return res.status(404).json({ error: "not_found" });
  if ((consent as any).target_id !== user.id) return res.status(403).json({ error: "forbidden" });
  if (await refuseTagAfterSafetyExit(serviceClient, (consent as any).booking_id, user.id, res)) return;
  { const { data: stored, error: refused } = await decideConsent(serviceClient, consent, "approved"); if (refused) return sendError(res, "db_error", refused.message); if (affectedRows(stored) === 0) return answerDecidedMeanwhile(res, serviceClient, "rent_buddy_tag_consents", consentId, "approved"); }

  return res.json({ ok: true });
});

router.post("/rent-a-buddy/tag-consents/:consentId/decline", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const serviceClient = sc(client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { consentId } = req.params;
  const { data: consent } = await serviceClient
    .from("rent_buddy_tag_consents").select("*").eq("id", consentId).maybeSingle();

  if (!consent) return res.status(404).json({ error: "not_found" });
  if ((consent as any).target_id !== user.id) return res.status(403).json({ error: "forbidden" });

  { const { data: stored, error: refused } = await decideConsent(serviceClient, consent, "declined", req.body?.reason ?? null); if (refused) return sendError(res, "db_error", refused.message); if (affectedRows(stored) === 0) return answerDecidedMeanwhile(res, serviceClient, "rent_buddy_tag_consents", consentId, "declined"); }

  return res.json({ ok: true });
});

router.delete("/rent-a-buddy/tag-consents/:consentId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const serviceClient = sc(client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { consentId } = req.params;
  const { data: consent } = await serviceClient
    .from("rent_buddy_tag_consents").select("*").eq("id", consentId).maybeSingle();

  if (!consent) return res.status(404).json({ error: "not_found" });
  const c = consent as any;
  if (c.requester_id !== user.id && c.target_id !== user.id) return res.status(403).json({ error: "forbidden" });

  { const { error: refused } = await withdrawConsent(serviceClient, c, user.id); if (refused) return sendError(res, "db_error", refused.message); }

  return res.json({ ok: true });
});

// ── Support / dispute structured reports ───────────────────────────────────────

const SUPPORT_WINDOWS: Record<string, number | null> = {
  safety: null,        // safety reports always accepted
  emergency: null,
  harassment: null,
  adult_service_violation: null,
  cash_dispute: 72,    // hours
  refund_request: 72,
  buddy_no_show: 48,
  traveler_no_show: 48,
  venue_scam: 168,     // 7 days
  off_app_payment: 168,
  route_changed: 168,
  fake_profile: 168,
  other: 168,
};

router.post("/rent-a-buddy/bookings/:bookingId/support/report", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const serviceClient = sc(client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { category, details } = req.body ?? {};

  const VALID_CATEGORIES = [
    "buddy_no_show","traveler_no_show","cash_dispute","harassment",
    "adult_service_violation","off_app_payment","route_changed",
    "venue_scam","refund_request","fake_profile","emergency","other",
  ];

  if (!category || !VALID_CATEGORIES.includes(category)) {
    return res.status(400).json({ error: "invalid_payload", message: `category must be one of: ${VALID_CATEGORIES.join(", ")}` });
  }

  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings").select("id, traveler_id, buddy_id, status, completed_at")
    .eq("id", bookingId).maybeSingle();

  if (!booking) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, booking, user.id, res);
  if (!party) return;

  const windowH = SUPPORT_WINDOWS[category] ?? SUPPORT_WINDOWS.other!;
  const safetyAlwaysAllowed = ["emergency","harassment","adult_service_violation"].includes(category);

  if (!safetyAlwaysAllowed && windowH !== null && (booking as any).completed_at) {
    const completedAt = new Date((booking as any).completed_at).getTime();
    const hoursElapsed = (Date.now() - completedAt) / 3_600_000;
    if (hoursElapsed > windowH) {
      return res.status(400).json({
        error: "report_window_expired",
        message: `${category} reports must be filed within ${windowH} hours of booking completion.`,
      });
    }
  }

  const { data: templateRow } = await serviceClient
    .from("rent_buddy_admin_response_templates")
    .select("id, title, body")
    .eq("category", category)
    .eq("is_active", true)
    .maybeSingle();

  const { data: report, error } = await serviceClient.from("rent_buddy_support_reports").insert({
    booking_id: bookingId,
    reporter_id: user.id,
    category,
    details: storable(details ?? null),
    status: "open",
    template_id: templateRow ? (templateRow as any).id : null,
  }).select("id, booking_id, reporter_id, category, details, status, template_id, resolved_at, created_at, updated_at").maybeSingle(); // never admin_notes (D-B-RESNOTE)

  if (error) return sendError(res, "db_error", error.message);

  if (category === "venue_scam") {
    // Aggregate venue_scam complaints per buddy across ALL their bookings
    // to detect repeat-abuse patterns, not just reports on a single trip
    const { data: buddyBookings } = await serviceClient
      .from("rent_buddy_bookings")
      .select("id")
      .eq("buddy_id", (booking as any).buddy_id);
    const buddyBookingIds = (buddyBookings ?? []).map((b: any) => b.id);

    const { count: priorScamCount } = buddyBookingIds.length > 0
      ? await serviceClient
          .from("rent_buddy_support_reports")
          .select("id", { count: "exact" })
          .eq("category", "venue_scam")
          .in("booking_id", buddyBookingIds)
      : { count: 0 };

    const totalScams = (priorScamCount ?? 0);
    if (totalScams >= 2) {
      await serviceClient.from("rent_buddy_safety_events").insert({
        booking_id: bookingId,
        actor_user_id: user.id,
        event_type: "venue_scam_complaint",
        event_status: "open",
        metadata: { buddyId: (booking as any).buddy_id, reportCount: totalScams + 1 },
      });
    }
  }

  return res.status(201).json({
    report: report ? toPartySupportReport(report) : report,
    templateResponse: templateRow ? { title: (templateRow as any).title, body: (templateRow as any).body } : null,
    ok: true,
  });
});

router.get("/rent-a-buddy/admin/support/reports", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient } = admin;

  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = 50;
  const status = (req.query.status as string) ?? "open";

  let query = serviceClient
    .from("rent_buddy_support_reports")
    .select("*", { count: "exact" })
    .order("created_at", { ascending: false })
    .range((page - 1) * limit, page * limit - 1);

  if (status) query = query.eq("status", status); const own = await ownCasesOr500(req, res, serviceClient, admin.userId, "rent_buddy_support_reports"); if (!own) return;
  const { data, count, error } = await leaveOutOwnCases(query, own, SUPPORT_PEOPLE);
  if (error) return sendError(res, "db_error", error.message); void logOwnCasesNobodyReads(req.log, serviceClient, own, "rent_buddy_support_reports", "reporter_id", (q) => q.in("status", ["open", "in_review"]));
  return res.json({ reports: data ?? [], total: count ?? 0 });
});

router.patch("/rent-a-buddy/admin/support/reports/:reportId", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient } = admin;

  const { reportId } = req.params;
  const { status, adminNotes } = req.body ?? {};

  const VALID_STATUSES = ["open", "in_review", "resolved", "closed"];
  if (status !== undefined && !VALID_STATUSES.includes(status)) {
    return res.status(400).json({
      error: "invalid_payload",
      message: `status must be one of: ${VALID_STATUSES.join(", ")}.`,
    });
  }

  // seenUpdatedAt: the report as this administrator saw it. An earlier app does not send it.
  const seenUpdatedAt: unknown = req.body?.seenUpdatedAt ?? null;
  if (
    seenUpdatedAt !== null
    && (typeof seenUpdatedAt !== "string" || Number.isNaN(Date.parse(seenUpdatedAt)))
  ) {
    return sendError(res, "invalid_payload", "seenUpdatedAt must be the time the report has.");
  }
  if (await isOwnSupportReport(req, res, serviceClient, admin.userId, reportId)) return;
  return saveSupportReport(res, serviceClient, reportId,
    { status, adminNotes, seenUpdatedAt });
});

router.get("/rent-a-buddy/admin/support/templates", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient } = admin;

  const { data } = await serviceClient
    .from("rent_buddy_admin_response_templates")
    .select("*")
    .order("category");

  return res.json({ templates: data ?? [] });
});

// ── Risk review status ─────────────────────────────────────────────────────────

router.get("/rent-a-buddy/admin/risk-review", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient } = admin;

  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = 50;
  const status = (req.query.status as string) ?? "watch";

  const { data, count, error } = await serviceClient
    .from("rent_buddy_profiles")
    .select("id, user_id, display_name, city, risk_review_status, risk_review_note, risk_reviewed_at", { count: "exact" })
    .eq("risk_review_status", status).neq("user_id", admin.userId) // what other people's reports made of an administrator is a colleague's to judge
    .order("risk_reviewed_at", { ascending: false })
    .range((page - 1) * limit, page * limit - 1);
  if (error) return sendError(res, "db_error", error.message);
  return res.json({ profiles: data ?? [], total: count ?? 0 });
});

router.post("/rent-a-buddy/admin/users/:userId/risk-status", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId: adminId } = admin; if (refusedOwnAccount(res, adminId, req.params.userId)) return;

  const { userId } = req.params;
  const { status, note } = req.body ?? {};

  const VALID_STATUSES = ["normal","watch","limited","under_review","suspended"];
  if (!status || !VALID_STATUSES.includes(status)) {
    return res.status(400).json({ error: "invalid_payload", message: `status must be one of: ${VALID_STATUSES.join(", ")}` });
  }

  const { error: riskErr } = await serviceClient.from("rent_buddy_profiles").update({
    risk_review_status: status,
    risk_review_note: note ?? null,
    risk_reviewed_at: new Date().toISOString(),
  }).eq("user_id", userId);
  if (riskErr) return sendError(res, "db_error", riskErr.message);
  // Suspended closes Rent a Buddy for this person. Normal lifts that again, and only that; any other status leaves it as it is.
  const access = status === "suspended" ? await closeForRisk(serviceClient, userId) : status === "normal" ? await openAfterRisk(serviceClient, userId) : await leftByRisk(serviceClient, userId);
  if (access.error) return sendError(res, "db_error", access.error.message);
  if (access.closed === "suspended") return sendError(res, "conflict", "This person was set to Suspended meanwhile, so they stay closed. Look at them again before you decide."); if (access.closed === "opened") return sendError(res, "conflict", "This person was set to Normal meanwhile, so they are not Suspended. Look at them again before you decide.");
  const held = status === "suspended" ? null : await stillHeldNote(serviceClient, userId, access.closed);


  await serviceClient.from("rent_buddy_admin_actions").insert({
    admin_id: adminId,
    target_type: "user",
    target_id: userId,
    action: `risk_status_set_${status}`,
    notes: note ?? null,
  });

  await serviceClient.from("rent_buddy_admin_access_logs").insert({
    admin_id: adminId, resource: "user_risk_status", resource_id: userId,
    reason: `Risk status updated to ${status}`,
  });

  return res.status(201).json(held ? { ok: true, message: held } : { ok: true });
});

// ── Repeat-abuse pattern detector (run on-demand by admin or triggered job) ────

router.post("/rent-a-buddy/admin/run-risk-scan", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient } = admin;

  const flagged: Array<{ userId: string; reason: string; elevatedTo: string }> = [];
  const now = new Date();
  const windowDays = Number(req.body?.windowDays ?? 30);
  const since = new Date(now.getTime() - windowDays * 86400000).toISOString();

  const PATTERN_THRESHOLDS: Array<{ eventType: string; threshold: number; riskLevel: string; reason: string }> = [
    { eventType: "private_meetup_violation",  threshold: 2, riskLevel: "watch",        reason: "repeated_private_meetup_complaints" },
    { eventType: "emergency_phrase_triggered",threshold: 2, riskLevel: "under_review", reason: "repeated_nightlife_safety_events" },
    { eventType: "harassment_reported",       threshold: 2, riskLevel: "under_review", reason: "repeated_harassment_reports" },
    { eventType: "off_app_payment_attempt",   threshold: 2, riskLevel: "limited",      reason: "repeated_off_app_payment_attempts" },
    { eventType: "no_show",                   threshold: 3, riskLevel: "watch",        reason: "repeated_no_shows" },
    { eventType: "comfort_check_distress",    threshold: 3, riskLevel: "watch",        reason: "repeated_distress_checkins" },
  ];

  // Users whose current risk state could not be read. They are skipped, not
  // defaulted, and named in the response so the scan is honest about its gaps.
  const skipped: Array<{ userId: string; reason: string }> = [];

  for (const pt of PATTERN_THRESHOLDS) {
    const { data: events, error: eventsErr } = await serviceClient
      .from("rent_buddy_safety_events")
      .select("target_user_id")
      .eq("event_type", pt.eventType)
      .gte("created_at", since);

    // ABORT — do not return `{ ok: true, flagged: [] }` off an unread table.
    // With the error unbound, an unreadable rent_buddy_safety_events produced a
    // scan that measured nothing and reported it in the exact words of a scan
    // that measured everything and found nobody at risk. A partial scan is also
    // not reportable as a clean one: patterns already elevated in earlier
    // iterations stand (they were real), but the caller is told the sweep is
    // incomplete rather than being handed a false all-clear.
    if (eventsErr) {
      req.log?.error(
        { err: eventsErr.message, eventType: pt.eventType },
        "risk scan aborted — rent_buddy_safety_events unreadable",
      );
      return res.status(500).json({
        error:      "scan_incomplete",
        message:    `Risk scan aborted: safety events for "${pt.eventType}" could not be read. No clean result is implied.`,
        eventType:  pt.eventType,
        flagged, // never the administrator who runs it: their status is not raised below
        skipped: skipped.filter((s) => s.userId !== admin.userId),
        scannedAt:  now.toISOString(),
      });
    }

    const counts: Record<string, number> = {};
    for (const ev of (events ?? []) as any[]) {
      if (ev.target_user_id) counts[ev.target_user_id] = (counts[ev.target_user_id] ?? 0) + 1;
    }

    for (const [uid, cnt] of Object.entries(counts)) {
      if (cnt >= pt.threshold) {
        const { data: profile, error: profileErr } = await serviceClient
          .from("rent_buddy_profiles")
          .select("risk_review_status")
          .eq("user_id", uid)
          .maybeSingle();

        // NEVER WRITE ON AN UNREAD CURRENT STATE.
        //
        // `?? "normal"` used to serve two different situations with one value:
        // "this buddy is genuinely normal" and "the read failed". Because
        // "normal" is index 0, the ratchet `newIdx > currentIdx` was true for
        // EVERY threshold — so an unreadable profile row let a `suspended`
        // buddy be silently rewritten to `watch`. The comparison is a ratchet
        // only while the left-hand side is real; with an unknown current state
        // there is nothing to ratchet against, so the user is skipped.
        if (profileErr) {
          req.log?.warn(
            { err: profileErr.message, userId: uid },
            "risk scan: current risk state unreadable — skipping user rather than writing",
          );
          skipped.push({ userId: uid, reason: "current_risk_unreadable" });
          continue;
        }
        // No row at all is a different fact from a failed read: this user has no
        // rent_buddy_profiles row, so there is no status to elevate. Skip too —
        // an update on `.eq("user_id", uid)` would match nothing anyway, and
        // reporting them as `flagged` would claim a write that never happened.
        if (!profile) {
          skipped.push({ userId: uid, reason: "no_buddy_profile" });
          continue;
        }

        const currentRisk = (profile as any).risk_review_status ?? "normal";
        const riskOrder = ["normal","watch","limited","under_review","suspended"];
        const currentIdx = riskOrder.indexOf(currentRisk);
        const newIdx = riskOrder.indexOf(pt.riskLevel);

        // An unrecognised stored label (indexOf → -1) is also not a known
        // current state; elevating off it would be the same unread-state write.
        if (currentIdx < 0) {
          skipped.push({ userId: uid, reason: "unknown_risk_label" });
          continue;
        }

        if (newIdx > currentIdx) { if (uid === admin.userId) { req.log?.error?.({ userId: uid, reason: pt.reason, events: cnt, wouldBe: pt.riskLevel }, "risk scan: the administrator who runs it has reached a threshold — nothing was changed; a COLLEAGUE has to run the scan or set the status"); continue; } // the raised status would tell them, and it is not theirs to decide
          const { error: updateErr } = await serviceClient.from("rent_buddy_profiles").update({
            risk_review_status: pt.riskLevel,
            risk_review_note: `Auto-elevated: ${pt.reason} (${cnt} events in ${windowDays}d)`,
            risk_reviewed_at: new Date().toISOString(),
          }).eq("user_id", uid);

          // Only report an elevation that actually landed.
          if (updateErr) {
            req.log?.error(
              { err: updateErr.message, userId: uid },
              "risk scan: elevation write failed",
            );
            skipped.push({ userId: uid, reason: "elevation_write_failed" });
            continue;
          }

          flagged.push({ userId: uid, reason: pt.reason, elevatedTo: pt.riskLevel });
        }
      }
    }
  }

  return res.json({ ok: true, flagged, skipped: skipped.filter((s) => s.userId !== admin.userId), scannedAt: now.toISOString() }); // never what was reported about oneself
});

// ── Training checklist ─────────────────────────────────────────────────────────

export const TRAINING_CHECKLIST_ITEMS = [
  { key: "safety_policy",           label: "Read and understood the Safety & Conduct Policy" },
  { key: "no_adult_services",       label: "Confirmed: no adult, escort, or romantic services" },
  { key: "public_meetup_rule",      label: "Confirmed: all first meetups in public locations" },
  { key: "emergency_protocol",      label: "Completed emergency protocol training" },
  { key: "in_app_payment_only",     label: "Confirmed: all payments through the app" },
  { key: "no_off_app_contact",      label: "Confirmed: no sharing personal contact off-app before confirmation" },
  { key: "reporting_obligations",   label: "Understood: how to report policy violations" },
  { key: "trust_score_explained",   label: "Understood: how Trust Score affects your profile" },
  { key: "cancellation_policy",     label: "Read and understood the Cancellation & No-Show Policy" },
  { key: "nightlife_rules",         label: "Read the Nightlife Guide rules (public meetup required, no unapproved guests, Safe Return prompt)" },
];

router.get("/rent-a-buddy/me/training-checklist", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const serviceClient = sc(client);

  const { data: app } = await serviceClient
    .from("rent_buddy_applications")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (!app) return res.json({ checklist: TRAINING_CHECKLIST_ITEMS.map(i => ({ ...i, completed: false })), allComplete: false });

  const { data: rows } = await serviceClient
    .from("rent_buddy_training_checklist")
    .select("item_key, completed")
    .eq("application_id", (app as any).id);

  const completedSet = new Set(
    ((rows ?? []) as any[]).filter((r) => r.completed).map((r) => r.item_key),
  );

  const checklist = TRAINING_CHECKLIST_ITEMS.map((item) => ({
    ...item,
    completed: completedSet.has(item.key),
  }));

  return res.json({ checklist, allComplete: checklist.every((i) => i.completed) });
});

router.post("/rent-a-buddy/me/training-checklist/:itemKey", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const serviceClient = sc(client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { itemKey } = req.params;
  const validKeys = TRAINING_CHECKLIST_ITEMS.map((i) => i.key);
  if (!validKeys.includes(itemKey)) {
    return res.status(400).json({ error: "invalid_item", message: `Unknown checklist item: ${itemKey}` });
  }

  const { data: app } = await serviceClient
    .from("rent_buddy_applications")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (!app) return res.status(404).json({ error: "no_application", message: "No application found. Submit an application first." });

  { const { error: refused } = await serviceClient.from("rent_buddy_training_checklist").upsert(
    {
      application_id: (app as any).id,
      user_id: user.id,
      item_key: itemKey,
      completed: true,
      completed_at: new Date().toISOString(),
    },
    { onConflict: "application_id,item_key" },
  ); if (refused) return sendError(res, "db_error", refused.message); }

  const { data: allRows } = await serviceClient
    .from("rent_buddy_training_checklist")
    .select("completed")
    .eq("application_id", (app as any).id)
    .eq("completed", true);

  const completedCount = (allRows ?? []).length;
  const allComplete = completedCount >= TRAINING_CHECKLIST_ITEMS.length;

  if (allComplete) {
    { const { error: refused } = await serviceClient.from("rent_buddy_profiles")
      .update({ training_completed: true })
      .eq("user_id", user.id); if (refused) return sendError(res, "db_error", refused.message); }
  }

  return res.json({ ok: true, completedCount, allComplete });
});

// ── Admin — Nightlife buddy sign-off ──────────────────────────────────────────

router.post("/rent-a-buddy/admin/buddies/:buddyId/nightlife-approve", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId: adminId } = admin; if (await refusedOwnBuddy(req, res, serviceClient, adminId, "rent_buddy_profiles", req.params.buddyId)) return;

  const { buddyId } = req.params;
  const { approved, note } = req.body ?? {};

  const { data: bp } = await serviceClient
    .from("rent_buddy_profiles").select("user_id").eq("id", buddyId).maybeSingle();
  if (!bp) return res.status(404).json({ error: "not_found" });

  { const { error: refused } = await serviceClient.from("rent_buddy_profiles").update({
    nightlife_admin_approved: !!approved,
    ...(approved ? { category_approvals: { nightlife: true } } : {}),
  }).eq("id", buddyId); if (refused) return sendError(res, "db_error", refused.message); }

  await serviceClient.from("rent_buddy_admin_actions").insert({
    admin_id: adminId,
    target_type: "buddy",
    target_id: buddyId,
    action: approved ? "nightlife_approved" : "nightlife_rejected",
    notes: note ?? null,
  });

  return res.json({ ok: true, approved: !!approved });
});

// ── Delayed-posting default note ───────────────────────────────────────────────
// Returns whether the user has an active Rent a Buddy booking and the default posting rules.

router.get("/rent-a-buddy/me/posting-defaults", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const serviceClient = sc(client);

  const { data: activeBookings, count } = await serviceClient
    .from("rent_buddy_bookings")
    .select("id, city", { count: "exact" })
    .eq("traveler_id", user.id)
    .eq("status", "in_progress")
    .limit(1);

  const hasActiveBooking = (count ?? 0) > 0;

  return res.json({
    hasActiveRentABuddyBooking: hasActiveBooking,
    defaultDelayPost: hasActiveBooking,
    defaultLocationGranularity: hasActiveBooking ? "neighborhood" : "exact",
    suppressExactCoordinates: hasActiveBooking,
    safetyNote: hasActiveBooking
      ? "Posts made during Rent a Buddy bookings are delayed by default to protect everyone's real-time location."
      : null,
  });
});

// ── Admin — access log for sensitive booking context ───────────────────────────

router.get("/rent-a-buddy/admin/bookings/:bookingId/sensitive", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId } = admin;

  const { bookingId } = req.params;
  const reason = (req.query.reason as string) ?? null;

  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("*")
    .eq("id", bookingId)
    .maybeSingle();

  if (!booking) return res.status(404).json({ error: "not_found" }); const own = await ownBookingIds(req, serviceClient, userId);

  await serviceClient.from("rent_buddy_admin_access_logs").insert({
    admin_id: userId,
    resource: "booking_sensitive_context",
    resource_id: bookingId,
    reason: reason ?? "admin_review",
  });

  const b = booking as any;
  return res.json({
    booking: {
      id: b.id,
      buddyId: b.buddy_id,
      travelerId: b.traveler_id,
      city: b.city,
      category: b.category,
      bookingDate: b.booking_date,
      notes: b.notes,
      status: b.status,
      ...adminSafetyStatus(b, own),
      paymentMode: b.payment_mode,
      totalUsd: b.total_usd,
      cashBalanceUsd: b.cash_balance_usd,
    },
  });
});

// ── Buddy verification override (admin) ────────────────────────────────────────

router.patch("/rent-a-buddy/admin/users/:userId/verification", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc: serviceClient, userId: adminId } = admin; if (refusedOwnAccount(res, adminId, req.params.userId)) return;

  const { userId } = req.params;
  const { idVerified, phoneVerified, ageVerified, dateOfBirth, note } = req.body ?? {};

  const patch: Record<string, any> = {};
  if (idVerified !== undefined) {
    patch.id_verified = idVerified;
    // ── verification_status / verified / verified_at ────────────────────────
    // These three had NO writer anywhere in src/. `verification_status` is read
    // as a gate in five places — the search ranker's +20 (scoreProfile), the
    // `?verified=true` search filter (`.eq("verification_status","verified")`),
    // the high-risk two-sided booking check, and rentABuddySpec's
    // `needsVerification` 422 — and the legacy boolean `verified` backs a
    // marketplace section filter (`.eq("verified", true)`). With no writer,
    // every buddy sat at the column default 'unverified' forever: nobody ever
    // scored the +20, both filters returned empty, and the high-risk surface
    // refused every buddy.
    //
    // The DB trigger trg_sync_buddy_verification_status was meant to close this
    // (BEFORE UPDATE OF verified -> set verification_status), but it fires only
    // on a write to `verified`, which also never happened, so it has never run.
    //
    // This admin override is the sanctioned MANUAL verification path — it
    // already sets id_verified/phone_verified/age_verified/date_of_birth behind
    // requireAdmin on the service-role client — so it is the correct and only
    // place to move the derived status with them. No client-facing write path
    // is opened: these stay outside migration 2145's `authenticated` column
    // grants, and a buddy still cannot self-verify.
    //
    // Automated KYC remains deliberately unbuilt (see lib/rentBuddyKycGate.ts:
    // both real identity providers are stubs and mock is refused in production).
    // This does not substitute for it — it only makes the admin decision that
    // already exists actually reach the columns that read it.
    patch.verification_status = idVerified ? "verified" : "unverified";
    patch.verified = !!idVerified;
    patch.verified_at = idVerified ? new Date().toISOString() : null;
  }
  if (phoneVerified !== undefined) patch.phone_verified = phoneVerified;
  if (ageVerified !== undefined) patch.age_verified = ageVerified;
  if (dateOfBirth !== undefined) patch.date_of_birth = dateOfBirth;

  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ error: "invalid_payload", message: "No verification fields provided." });
  }

  const { error: verifyErr } = await serviceClient.from("rent_buddy_profiles").update(patch).eq("user_id", userId);
  if (verifyErr) return sendError(res, "db_error", verifyErr.message);
  await serviceClient.from("rent_buddy_admin_actions").insert({
    admin_id: adminId,
    target_type: "user",
    target_id: userId,
    action: "verification_override",
    notes: note ?? JSON.stringify(patch),
  });

  await serviceClient.from("rent_buddy_admin_access_logs").insert({
    admin_id: adminId, resource: "user_verification", resource_id: userId,
    reason: note ?? "admin_verification_override",
  });

  return res.json({ ok: true });
});

// ── Booking creation: nightlife enforcement ────────────────────────────────────
// Augment the policy scanner rules with nightlife patterns
// and enforce 21+ check + public meetup at the booking-create level.
// This is exposed as a helper called from the booking create route via the
// POLICY_RULES array and inline checks already in that route.
// We export the nightlife check function for re-use.

export function isNightlifeRequiresPublicMeetup(category: string): boolean {
  return category === "nightlife";
}

export function nightlifePublicMeetupViolation(meetupLocation: string, category: string): boolean {
  if (category !== "nightlife") return false;
  return NIGHTLIFE_PROHIBITED_PATTERNS.some((p) => p.test(meetupLocation));
}

// ── Buddy earnings summary ─────────────────────────────────────────────────────
// The /api/rent-a-buddy/dashboard/earnings route already exists in the
// main router section. We add a richer breakdown endpoint here.
//
// M7 — THE TOTAL MUST NOT BE SILENTLY TRUNCATED.
//
// THE DEFECT (09 §1.3.4, 12 §3.1 M7). This route used to `.select(...)` every
// completed/disputed booking for a buddy with NO pagination and sum them in the
// API process. PostgREST caps a select at its configured max-rows and says
// nothing when it truncates — no error, no header the client reads, just a
// shorter array. A buddy past that cap was shown an earnings total that was
// silently too low, and the more they had earned the more was missing. That is
// a wrong number on a buddy's own money screen today, which is why the register
// grades it S1 and not S2.
//
// THE FIX, in the order 12 §4 asks for it ("aggregate DB-side or paginate",
// preferring DB-side): rb_buddy_earnings_summary (migration 2330) does the
// whole aggregation in SQL and returns ONE jsonb row, so there is no row count
// left to truncate. Where that function is not available the route paginates
// EXHAUSTIVELY and folds the pages with the identical arithmetic — slower, but
// never short.
//
// THE TAKE RATE (M1), NOW CLOSED. This route used to carry its own fraction —
// applied to every buddy at every level, so a `new` buddy and an `elite` buddy
// were both shown the same deduction and only one level saw a correct number,
// by coincidence. The literal is gone and the rate is resolved through the ONE
// reader, `lib/rentBuddyFeeSchedule.ts`. There is deliberately no numeric
// fallback: when the schedule cannot answer, this route refuses rather than
// publishing a take rate nobody configured. See that module's header for why 22
// was the defect and not the safety net.
//
// The rate is now a flat 10 % across every buddy level, carried as 1000 BASIS
// POINTS (owner decision 2026-10-04, migration 3601). The per-level rates this
// comment used to quote are history; nothing in this file names a rate.
// `foldEarningsRows` takes basis points, not a fraction, so the fee is computed
// by the one rounding rule in `applyBasisPoints` instead of by a float multiply
// that is wrong on the half-cent.
//
// WHAT THIS DELIBERATELY DOES NOT CHANGE. `totalCashConfirmedUsd` keeps summing
// cash_balance_usd for every non-disputed booking, confirmed or not; see the
// note at the fold.

/** Page size for the exhaustive fallback. */
const EARNINGS_PAGE_SIZE = 500;

/** Bookings that count toward earnings. */
const EARNINGS_STATUSES = ["completed", "disputed"] as const;

type EarningsMonth = EarningsMonthAgg;

/**
 * Fold booking rows into the summary:
 *   - month key   = first 7 chars of completed_at, else booking_date, else ""
 *   - fee         = applyBasisPoints(total_usd, platformFeeBasisPoints)
 *   - disputed    → gross to totalDisputed, month's bookingCount +1, nothing else
 *   - otherwise   → deposit to inAppScheduled, cash_balance to cash, fee to
 *                   fees, (gross - fee) to the month's totalUsd
 *   - yearlyNet   = sum of the current year's monthly totalUsd
 * Exported so the concurrency/exactness tests can drive it directly.
 *
 * ── THE ONE DEPARTURE FROM "BYTE-IDENTICAL" (M5 / `09` §1.3.1) ──────────────
 * `deposit_usd` used to accumulate into `totalInAppUsd` and
 * `monthlyBreakdown[].inApp` — fields whose names assert the money reached
 * Portava. It never did: `pay-deposit` / `pay-full` are 503s. The deposit sum
 * now accumulates into `totalInAppScheduledUsd` / `inAppScheduled`, and the two
 * COLLECTED fields are 0, matching what `lib/rentBuddyEarningsLedger.ts` writes
 * for the same bookings. `lib/rentBuddyCollectedMoney.ts` owns that answer and
 * argues it in full.
 *
 * Everything else is untouched, INCLUDING every total: `totalNetUsd` still
 * derives from the scheduled amount, so the net a buddy is shown is the same
 * number as before. Deriving it from the zero would make a `full_in_app`
 * booking report a negative balance.
 *
 * ── WHY THIS TAKES BASIS POINTS AND NOT A FRACTION ─────────────────────────
 * It used to take `platformFeePct` as a decimal fraction and compute
 * `Math.round(gross * pct * 100) / 100` — float arithmetic on money, and
 * half-up where the charge floors. Taking basis points lets this call the
 * single integer rule (`applyBasisPoints`: floor, the commission the checkout
 * actually takes), which is also the rule the SQL aggregation path uses once
 * migration 3603 is applied, so the estimate, the SQL summary and the charge
 * cannot disagree by a cent.
 *
 * `null` from the rounding rule means the row's total could not be priced. It
 * is NOT treated as a zero fee: the row is counted as unpriceable and the
 * caller is told, because a fee of zero computed from an unreadable total is a
 * money figure invented from a failed read.
 */
export function foldEarningsRows(
  rows: any[],
  platformFeeBasisPoints: number,
  now: Date = new Date(),
  credited: ReadonlyMap<string, number> = new Map(),
) {
  const cents = (usd: number) => Math.round(usd * 100) / 100;
  let totalCredited = 0;
  let creditedScheduled = 0;
  let totalInAppScheduled = 0;
  let totalCashConfirmed = 0;
  let totalFees = 0;
  let totalDisputed = 0;
  const totalPending = 0;
  const unpriceableBookingIds: string[] = [];

  const monthlyMap: Record<string, Omit<EarningsMonth, "month">> = {};

  for (const b of rows) {
    const month = (b.completed_at ?? b.booking_date ?? "").slice(0, 7);
    if (!monthlyMap[month]) {
      monthlyMap[month] = { totalUsd: 0, bookingCount: 0, inApp: 0, inAppScheduled: 0, cash: 0, fees: 0 };
    }

    // Paid in app: the journal already knows the net, and no estimate is made for it.
    const creditedMinor = b.status === "disputed" ? undefined : credited.get(String(b.id));
    if (creditedMinor !== undefined) {
      const scheduled = Number(b.deposit_usd ?? 0);
      totalCredited += creditedMinor;
      creditedScheduled += scheduled;
      totalInAppScheduled += scheduled;
      monthlyMap[month].inAppScheduled += scheduled;
      monthlyMap[month].inApp = cents(monthlyMap[month].inApp + creditedMinor / 100);
      monthlyMap[month].totalUsd = cents(monthlyMap[month].totalUsd + creditedMinor / 100);
      monthlyMap[month].bookingCount += 1;
      continue;
    }

    const gross = Number(b.total_usd ?? 0);
    const feeOrNull = applyBasisPoints(gross, platformFeeBasisPoints);
    if (feeOrNull === null) {
      // The total is unreadable, so this booking has no computable fee and
      // therefore no computable net. Name it and move on; do not fold a zero.
      unpriceableBookingIds.push(String(b.id ?? "(unidentified booking)"));
      monthlyMap[month].bookingCount += 1;
      continue;
    }
    const fee = feeOrNull;
    const net = gross - fee;

    if (b.status === "disputed") {
      totalDisputed += gross;
      monthlyMap[month].totalUsd += 0;
    } else {
      const inAppScheduled = Number(b.deposit_usd ?? 0);
      const cash = Number(b.cash_balance_usd ?? 0);
      totalInAppScheduled += inAppScheduled;
      totalCashConfirmed += cash;
      totalFees += fee;
      monthlyMap[month].totalUsd += net;
      monthlyMap[month].inAppScheduled += inAppScheduled;
      monthlyMap[month].cash += cash;
      monthlyMap[month].fees += fee;
    }
    monthlyMap[month].bookingCount += 1;
  }

  const monthlyBreakdown: EarningsMonth[] = Object.entries(monthlyMap)
    .map(([month, v]) => ({ month, ...v }))
    .sort((a, b) => b.month.localeCompare(a.month));

  const currentYear = now.getFullYear().toString();
  const yearlyNetUsd = monthlyBreakdown
    .filter((m) => m.month.startsWith(currentYear))
    .reduce((sum, m) => sum + m.totalUsd, 0);

  return {
    /** Credited to the Buddy for bookings paid in app. 0 until a payment is in the journal. */
    totalInAppUsd: totalCredited / 100,
    /** What those bookings say WOULD be charged in app. */
    totalInAppScheduledUsd: totalInAppScheduled,
    totalCashConfirmedUsd: totalCashConfirmed,
    totalPlatformFeesUsd: totalFees,
    totalDisputedUsd: totalDisputed,
    totalPendingUsd: totalPending,
    // Unchanged arithmetic, now reading the renamed accumulator: the estimate
    // of what the buddy is OWED, which is not a claim that it has been paid.
    // A booking paid in app counts what was credited in place of what it scheduled.
    totalNetUsd: credited.size === 0
      ? totalInAppScheduled + totalCashConfirmed - totalFees
      : cents(totalInAppScheduled - creditedScheduled + totalCashConfirmed - totalFees + totalCredited / 100),
    yearlyNetUsd,
    monthlyBreakdown,
    /**
     * Bookings whose total could not be read, so whose fee and net are not in
     * the totals above. Empty on every ordinary fold. Non-empty means the
     * figures beside it are a SUBSET and the caller must say so rather than
     * publishing them as a total.
     */
    unpriceableBookingIds,
  };
}

/** The columns the earnings fold reads. */
const EARNINGS_BOOKING_COLUMNS =
  "id, total_usd, deposit_usd, cash_balance_usd, payment_mode, status, completed_at, booking_date, category";

/**
 * Read EVERY earnings-bearing booking for a buddy, in pages.
 *
 * Signature and behaviour unchanged; the paging itself now lives in
 * `fetchAllPagedRows` below, which the marketplace dashboard's two reads share.
 * Returns null on a failed read rather than an empty array — see the pager.
 */
export async function fetchAllBuddyEarningsRows(client: any, buddyProfileId: string): Promise<any[] | null> {
  return fetchAllPagedRows(client, "rent_buddy_bookings", EARNINGS_BOOKING_COLUMNS, {
    column: "buddy_id",
    value: buddyProfileId,
    statuses: EARNINGS_STATUSES as unknown as string[],
  });
}

/**
 * The exhaustive pager the three earnings readers share.
 *
 * One equality predicate, an optional status set, ordered by `id` so the pages
 * partition the set deterministically, de-duplicated by `id` so a client that
 * ignores `range` (a partial test fake) cannot double-count. `null` on a failed
 * read — never `[]`, because an empty array is indistinguishable from "this
 * buddy has earned nothing" and answering a money question with a confident
 * zero derived from a failed query is the defect class `11` §"The defect class"
 * is a census of.
 *
 * The page ceiling is a guard against a non-paginating client looping forever,
 * not an expected limit.
 */
async function fetchAllPagedRows(
  client: any,
  table: string,
  columns: string,
  match: { column: string; value: any; statuses?: string[] },
): Promise<any[] | null> {
  const seen = new Set<string>();
  const out: any[] = [];
  const MAX_PAGES = 400; // 200k rows; far past any real buddy

  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * EARNINGS_PAGE_SIZE;
    let q: any = client.from(table).select(columns).eq(match.column, match.value);
    if (match.statuses) q = q.in("status", match.statuses);
    const res: any = await q.order("id", { ascending: true }).range(from, from + EARNINGS_PAGE_SIZE - 1);

    if (res?.error) return null;
    const rows: any[] = Array.isArray(res?.data) ? res.data : [];
    for (const r of rows) {
      const key = String(r?.id ?? "");
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      out.push(r);
    }
    if (rows.length < EARNINGS_PAGE_SIZE) return out;
  }
  return out;
}

/**
 * EVERY booking a buddy has, in pages — M7's other site.
 *
 * `GET /rent-a-buddy/me/earnings/summary` in rentABuddyMarketplace.ts needs the
 * buddy's WHOLE booking set, not only the earnings-bearing statuses: it derives
 * today's bookings, upcoming bookings and the cancelled count from the same
 * array. So it cannot reuse `fetchAllBuddyEarningsRows`, whose
 * `.in("status", ['completed','disputed'])` would empty all three. It reuses
 * the pager instead, with its own column list and no status filter.
 *
 * Null on a failed read, for the same reason as above.
 */
export async function fetchAllBuddyBookingRows(
  client: any,
  buddyProfileId: string,
  columns: string,
): Promise<any[] | null> {
  return fetchAllPagedRows(client, "rent_buddy_bookings", columns, {
    column: "buddy_id",
    value: buddyProfileId,
  });
}

/**
 * EVERY tip row paid to a buddy, in pages.
 *
 * The same unpaginated-select defect as the bookings read, in the same
 * `Promise.all`: `select("amount_usd").eq("buddy_user_id", …)` with no range.
 * `id` is selected so the pages have a deterministic order to partition on.
 */
export async function fetchAllBuddyTipRows(client: any, buddyUserId: string): Promise<any[] | null> {
  return fetchAllPagedRows(client, "rent_buddy_tips", "id, amount_usd", {
    column: "buddy_user_id",
    value: buddyUserId,
  });
}

router.get("/rent-a-buddy/dashboard/earnings/summary", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const serviceClient = sc(client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { data: bp } = await serviceClient
    .from("rent_buddy_profiles")
    .select("id, buddy_level")
    .eq("user_id", user.id)
    .maybeSingle();

  if (!bp) return res.status(404).json({ error: "not_found", message: "No Buddy profile found." });

  // M1 — the take rate for THIS buddy's level, from the schedule of record.
  // Both failure states refuse: a buddy is told a rate the operator configured
  // or told nothing at all. Falling through to a number here is what made a
  // missing row indistinguishable from a deliberate 15 %.
  const feeSchedule = await resolveFeeSchedule(serviceClient, (bp as any).buddy_level);
  if (feeSchedule.status === "no_such_level") {
    req.log?.error(
      { userId: user.id, buddyProfileId: (bp as any).id, buddyLevel: feeSchedule.buddyLevel },
      "earnings summary refused: buddy_level has no rent_buddy_fee_rules row",
    );
    // Operator-neutral text: the log above carries the table and the level.
    return sendError(res, 'conflict',
      "Your buddy level has no fee schedule entry, so earnings cannot be estimated.");
  }
  if (feeSchedule.status === "read_failed") {
    req.log?.error(
      { userId: user.id, buddyProfileId: (bp as any).id, detail: feeSchedule.message },
      "earnings summary refused: rent_buddy_fee_rules unreadable",
    );
    return sendError(res, 'db_error', describeFeeScheduleFailure(feeSchedule));
  }
  const rule = feeSchedule.rule;

  const taxNote = "Tax documents are not available yet. Please keep your own records of earnings for tax purposes. A tax summary feature is planned for a future release.";

  // Preferred path: the whole aggregation happens in SQL and comes back as one
  // row, so there is nothing for a row cap to truncate.
  //
  // `rb_buddy_earnings_summary(uuid, numeric)` (migration 2330) is already
  // applied with that signature and takes the rate as a decimal FRACTION, so
  // the basis points are converted here rather than the function being
  // rewritten. The conversion is exact: for an integer bps ≤ 10000 the quotient
  // has at most four decimal places and the shortest round-trip JSON form of
  // the nearest double IS that decimal, so PostgreSQL parses an exact `numeric`.
  // SQL then FLOORS the per-booking fee (migration 3603; 3530/2330 rounded
  // half away from zero) — the same rule as `applyBasisPoints`, so this path
  // and the fold below agree cent for cent once 3603 is applied.
  // It knows no payments, so it answers only for a Buddy who has none.
  const credited = await readCreditedBookings(serviceClient, user.id);
  if (credited === null) return res.status(503).json({ error: "db_error", message: "Earnings could not be totalled. Please try again." });
  const rpc = credited.bookings.size > 0 ? { ok: false as const } : await rbRpc(serviceClient, "rb_buddy_earnings_summary", {
    p_buddy_id: (bp as any).id,
    p_platform_fee_pct: basisPointsAsRateFraction(rule.platformFeeBasisPoints),
  });
  const agg = rpc.ok ? (Array.isArray(rpc.data) ? rpc.data[0] : rpc.data) : null;
  if (agg && typeof agg === "object" && agg.totalNetUsd !== undefined) {
    // M5. The aggregate is re-stated rather than forwarded: migration 3530
    // replaces the function body, and until it is applied every database still
    // holds 2330's, which returns the deposit sum as `totalInAppUsd`. The
    // honest zero must not wait on a migration press. See
    // lib/rentBuddyCollectedMoney.ts:withNothingCollected.
    return res.json({
      ...withNothingCollected(agg),
      taxNote,
      buddyLevel: feeSchedule.buddyLevel,
      platformFeeBasisPoints: rule.platformFeeBasisPoints,
      platformFeePct: basisPointsToPercent(rule.platformFeeBasisPoints),
      isEstimated: true,
      warning: NOTHING_COLLECTED_WARNING,
    });
  }

  // Fallback: exhaustive pagination, same arithmetic. Not truncating either.
  const rows = await fetchAllBuddyEarningsRows(serviceClient, (bp as any).id);
  if (rows === null) {
    // A partial total is worse than no total on an earnings screen: the buddy
    // cannot tell one from the other.
    return res.status(503).json({ error: "db_error", message: "Earnings could not be totalled. Please try again." });
  }

  const folded = foldEarningsRows(rows, rule.platformFeeBasisPoints, new Date(), credited.bookings);
  if (folded.unpriceableBookingIds.length > 0) {
    // Same reasoning as the null-rows branch above, one layer in: a total that
    // silently omits bookings is indistinguishable from a smaller total.
    req.log?.error(
      {
        userId: user.id, buddyProfileId: (bp as any).id,
        unpriceableBookingIds: folded.unpriceableBookingIds,
      },
      "earnings summary refused: booking totals could not be priced",
    );
    return res.status(503).json({
      error: "db_error",
      message: "Earnings could not be totalled. Please try again.",
    });
  }

  return res.json({
    ...folded,
    taxNote,
    buddyLevel: feeSchedule.buddyLevel,
    platformFeeBasisPoints: rule.platformFeeBasisPoints,
    platformFeePct: basisPointsToPercent(rule.platformFeeBasisPoints),
    // Both paths carry the same marker, so a reader cannot tell the honest
    // total apart by which one answered — and neither path can omit it.
    isEstimated: true,
    warning: credited.bookings.size > 0 ? SOME_COLLECTED_WARNING : NOTHING_COLLECTED_WARNING,
  });
});

// ── Booking lifecycle — expiry sweeper ────────────────────────────────────────
// POST /api/internal/buddy-requests/expire
// Sweeps two sets of stale bookings:
//   1. pending requests past expires_at → expired
//   2. completed_pending_traveler_confirmation past dispute_window_expires_at → completed
// Call on a schedule (cron / Supabase pg_cron / external scheduler).
// Accessible without user auth — restrict at the infrastructure / firewall level.

router.post("/internal/buddy-requests/expire", async (req, res) => {
  // Require the internal shared secret (INTERNAL_API_SECRET) to prevent
  // unauthenticated callers from triggering mass state transitions. Callers
  // must set X-Internal-Key: <INTERNAL_API_SECRET>. Fail closed when the env
  // var is unset (route disabled) — same pattern as notifications.ts.
  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) {
    return res.status(503).json({
      error: "misconfigured",
      message: "INTERNAL_API_SECRET is not set; internal endpoints are disabled",
    });
  }
  const internalKey = req.headers["x-internal-key"];
  if (!safeSecretEquals(internalKey, secret)) {
    return res.status(401).json({ error: "unauthorized", message: "Missing or invalid internal key." });
  }

  // The sweep logic lives in lib/rentBuddyRequestSweeper.ts so that the
  // scheduler and this endpoint share ONE implementation. This route previously
  // held the only copy and had no caller — src/index.ts started ~25 schedulers
  // and this was not one of them, so nothing expired, no dispute window closed
  // and no no-show escalated. The endpoint is kept for manual replay and for an
  // external cron; it now delegates.
  const result = await runBuddyRequestSweep();
  if (result.unavailable) return res.status(503).json({ error: "service_unavailable" });

  return res.json({
    ok: true,
    expired: result.expired,
    autoCompleted: result.autoCompleted,
    noShowEscalated: result.noShowEscalated,
  });
});

// ── Traveler confirm ──────────────────────────────────────────────────────────
// POST /api/rent-a-buddy/bookings/:bookingId/traveler-confirm
// Traveler explicitly confirms the session is complete without raising a dispute.
// Only valid for completed_pending_traveler_confirmation status.
// Moves to completed, archives thread, notifies buddy.

router.post("/rent-a-buddy/bookings/:bookingId/traveler-confirm", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("traveler_id, status")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });

  if ((booking as any).traveler_id !== auth.user.id) {
    return res.status(403).json({ error: "forbidden" });
  }

  if ((booking as any).status !== "completed_pending_traveler_confirmation") {
    return res.status(409).json({
      error: "invalid_transition",
      message: `Cannot confirm a booking in status '${(booking as any).status}'.`,
      currentStatus: (booking as any).status,
    });
  }

  const now = new Date().toISOString();
  // Compare-and-set. Same rule as /cancel and /complete: the required source
  // status rides in the SAME statement as the write, and `.select("id")` makes
  // it RETURNING so a zero-row match is visible. Checking the status in JS and
  // then writing unconditionally lets a concurrent transition be stomped —
  // and, because supabase-js RESOLVES on a DB error, let a failed write answer
  // 200.
  // This one matters most of the six: without the predicate a traveller who had
  // opened a dispute (or whose no-show report had escalated) in the moment
  // between the read and the write would write `completed` straight over
  // `disputed`, taking the outcome away from the admin resolution route. That
  // is exactly the abuse /safety/end-early's status guard was added to close.
  const { data: confirmedRows, error: confirmErr } = await serviceClient
    .from("rent_buddy_bookings")
    .update({ status: "completed", updated_at: now })
    .eq("id", bookingId)
    .eq("status", "completed_pending_traveler_confirmation")
    .select("id");

  if (confirmErr) {
    req.log?.error?.({ err: confirmErr, bookingId }, "traveler-confirm: booking update failed");
    return res.status(500).json({ error: "update_failed", message: "The booking could not be confirmed." });
  }
  if (affectedRows(confirmedRows) === 0) {
    return res.status(409).json({
      error: "invalid_transition",
      message: "The booking changed state before this confirmation was applied. Refresh and try again.",
    });
  }

  recordBookingEvent(serviceClient, req.log, {
    booking_id: bookingId, actor_user_id: auth.user.id, event: "traveler_confirmed",
    from_status: "completed_pending_traveler_confirmation", to_status: "completed", metadata: {},
  });

  // NOTHING IS SENT HERE, as after every other ending (see settleEndedSession).
  // Until 4406 the message, the notice and the archiving followed at once.
  // The compare-and-set above has written a row in rab_ending_notices in its own
  // transaction (4406). Fifteen minutes later lib/rentBuddyEndingNotices.ts reads
  // the booking again and, if it is still completed:
  //
  //   - writes "Confirmed — booking complete!" in the booking's chat;
  //   - tells the Buddy that the booking is completed;
  //   - archives the chat for both, unless both chose to stay connected. That
  //     choice is read at that moment, so one made in the meantime counts.
  //
  // It recognises a confirmation by the `traveler_confirmed` event written above.
  // Without that event the booking looks as if its 24 hours had run out, and both
  // people get the plain "Booking completed" notice instead.
  //
  // If the booking is disputed, or an administrator takes the completion back,
  // within those 15 minutes, nothing is sent at all.
  //
  // The person who confirmed gets their answer now, from this response. Their own
  // copy of the chat is archived with the Buddy's, 15 minutes later, and no longer
  // at once: one moment for both, and one place that archives.
  //
  // To change what is sent or when, change that file and the 15 minutes in
  // rab_ending_notices.available_at. The test that plays every ending and compares
  // what the other person can read or receive is
  // src/test/db/rentBuddySafetyExitParity.db.test.ts.

  await invalidateCompassCache(getServiceClient(), auth.user.id, "booking_confirm");
  return res.json({ ok: true });
});

// ── Booking events (evidence log) ─────────────────────────────────────────────
// GET /api/rent-a-buddy/bookings/:bookingId/events
// Returns the public event log for a booking (admin_only events excluded).
// Both the traveler and the buddy can call this.

router.get("/rent-a-buddy/bookings/:bookingId/events", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { data: booking } = await serviceClient
    .from("rent_buddy_bookings")
    .select("traveler_id, buddy_id")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, booking, auth.user.id, res);
  if (!party) return;

  const { data: events } = await serviceClient
    .from("buddy_booking_events")
    .select("id, actor_user_id, event, from_status, to_status, metadata, created_at")
    .eq("booking_id", bookingId)
    .order("created_at", { ascending: true });

  // Exclude admin-only events from public timeline responses (spec §9)
  const publicEvents = (events ?? []).filter(
    (e: any) => !(e.metadata as any)?.visibility || (e.metadata as any).visibility !== "admin_only"
  );

  return res.json({ events: publicEvents.flatMap((e: any) => toPartyBookingEvent(e, auth.user.id)) });
});

// ── Booking change-request endpoints (time / service / price / date) ──────────
// POST /api/rent-a-buddy/bookings/:bookingId/change-request
// (the mobile client calls /api/buddy-bookings/:bookingId/change-request, which
// the specAliasRewrite middleware in app.ts rewrites to this canonical path)
// Creates a buddy_booking_change_requests row proposing a change.
// Either party can propose. Only accepted requests mutate the booking.
//
// Body: { changeField, proposedValue, reason? }
//   changeField: 'date' | 'start_time' | 'duration_h' | 'service' | 'price_usd'
//   proposedValue: JSONB (e.g. { date: "2025-09-01" } or { duration_h: 4 })

router.post("/rent-a-buddy/bookings/:bookingId/change-request", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { changeField, proposedValue, reason } = req.body ?? {};

  const validFields = ["date", "start_time", "duration_h", "service", "price_usd"];
  if (!changeField || !validFields.includes(changeField)) {
    return res.status(400).json({
      error: "invalid_payload",
      message: `changeField must be one of: ${validFields.join(", ")}`,
    });
  }
  if (proposedValue === undefined || proposedValue === null) {
    return res.status(400).json({ error: "invalid_payload", message: "proposedValue is required." });
  }

  const { data: booking, error: unread } = await serviceClient
    .from("rent_buddy_bookings")
    .select("id, traveler_id, buddy_id, status, category, booking_date, start_time, duration_h, package_id, total_usd")
    .eq("id", bookingId)
    .maybeSingle();
  if (unread && unread.code !== "22P02") return sendPreconditionUnavailable(res, "We could not read this booking. Please try again shortly."); if (!booking) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, booking, auth.user.id, res);
  if (!party || await mayNotWriteTo(serviceClient, res, booking, party)) return;

  // Same omission as the cancel guard above: "requested" was missing, so every
  // canonically-created booking 409'd here.
  const changeAllowedStatuses = CHANGE_ALLOWED_STATUSES;
  if (!changeAllowedStatuses.includes((booking as any).status)) {
    return res.status(409).json({
      error: "invalid_transition",
      message: "Change requests can only be raised before the session starts.",
      currentStatus: (booking as any).status,
    });
  }

  if (changeField === "duration_h" && typeof (proposedValue as any).duration_h === "number") (proposedValue as any).duration_h = storedHours((proposedValue as any).duration_h); if ((booking as any).category === 'layover') { const checked = await revalidateLayoverBuddyBooking(serviceClient, booking, { field: changeField, value: proposedValue }); if (!checked.ok) return res.status(checked.status).json({ error: checked.reason }); }
  if (changeField === "date") {
    const proposedDate = (proposedValue as any)?.date;
    if (typeof proposedDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(proposedDate)) {
      return res.status(400).json({ error: "invalid_payload", message: "proposedValue.date must be an ISO date (YYYY-MM-DD)." });
    }
  }

  // The database files it (migration 4467), in one transaction under the lock
  // of the booking:
  //
  //   - it looks at the people, the status and the deadline of the booking
  //     again, because what was read above may have changed since;
  //   - "respond to the open one before raising another" holds for two requests
  //     at the same moment too. A read before the insert let both of them in:
  //     two live, conflicting proposals for the same booking date or price,
  //     either of which the counterparty could accept;
  //   - a request that nobody can accept any more (past its own deadline, or
  //     its old or its new value is not possible) is closed there, and does not
  //     stand in the way of a new one;
  //   - a value that the booking cannot have is refused: a day that is over,
  //     24:00, or a service of another Buddy;
  //   - the present value is taken from the locked row. An acceptance compares
  //     the booking with it, and is refused when the booking has another value
  //     by then;
  //   - the line of the history is written with the request. When the reply is
  //     lost, the new open request is read, and the other person is still told.
  //
  // The checks here stay in front of it: the layover certification, what an
  // administrator closed and the blocked dates have answers of their own.
  if (!await changeMayBeMade(serviceClient, res, auth.user.id, bookingId, [{ field: changeField, proposed: proposedValue }])) return;
  const blocking = changeField === "date" ? await findBlockingAvailabilityException(serviceClient, (booking as any).buddy_id, (proposedValue as any).date) : null;
  if (blocking) return sendBuddyUnavailable(res, blocking.exception_type);
  // Whatever could not be read or written there has filed nothing, so the
  // answer is a 503 that may be tried again, also where the function is not
  // installed yet. There is no second way to file a request.
  const raised = await raiseBookingChange(serviceClient, {
    actor: auth.user.id,
    bookingId,
    field: changeField,
    proposed: proposedValue,
    reason,
  });
  if (!raised.ok) {
    if (raised.failure) {
      req.log?.error(
        { err: raised.failure, bookingId, changeField },
        "change-request: not filed, or its reply was lost",
      );
    }
    return res
      .status(raised.refusal.status)
      .json(raised.refusal.body);
  }

  // Nobody is told of a request that was refused. One whose reply was lost, and
  // that is on file, is told like any other, and once.
  //
  // The row is answered as the database has it, which is what this route
  // always returned: the app takes the id of the request from it, and reads
  // the list for the rest.
  const changeReq = raised.request; // the history has its line already

  const notifyTargetId = party.isTraveler ? party.buddyUserId : (booking as any).traveler_id as string;
  if (notifyTargetId) {
    await notifyBookingParty(getServiceClient(), notifyTargetId, "rent_buddy.change_request_raised", bookingId, {}, aboutChange(changeReq.id));
  }

  return res.status(201).json({ changeRequest: changeReq });
});

// POST /api/rent-a-buddy/bookings/:bookingId/respond-change-request
// (also reachable at /api/buddy-bookings/:bookingId/respond-change-request via alias)
// Accepts or declines a pending change request.
// Only the OTHER party (not the requester) can respond.
// On accept: applies the proposed value to the booking immediately.
//
// Body: { changeRequestId, decision: "accept" | "decline", responseNote? }

router.post("/rent-a-buddy/bookings/:bookingId/respond-change-request", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { changeRequestId, decision, responseNote } = req.body ?? {};

  if (!changeRequestId) return res.status(400).json({ error: "invalid_payload", message: "changeRequestId is required." });
  if (!["accept", "decline"].includes(decision)) {
    return res.status(400).json({ error: "invalid_payload", message: "decision must be 'accept' or 'decline'." });
  }

  const { data: booking, error: bookingUnread } = await serviceClient
    .from("rent_buddy_bookings")
    .select("id, traveler_id, buddy_id, status, category, booking_date, start_time, duration_h, notes")
    .eq("id", bookingId)
    .maybeSingle();
  if (bookingUnread && bookingUnread.code !== "22P02") return sendPreconditionUnavailable(res, "We could not read this booking. Please try again shortly."); if (!booking) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, booking, auth.user.id, res);
  if (!party) return;

  // Also one that is answered or expired by now: the decision below says which.
  const { data: changeReq, error: unread } = await serviceClient
    .from("buddy_booking_change_requests")
    .select("*")
    .eq("id", changeRequestId)
    .eq("booking_id", bookingId)
    .maybeSingle();
  if (unread && unread.code !== "22P02") return sendPreconditionUnavailable(res, "We could not read this change request. Please try again shortly.");
  if (!changeReq) return res.status(404).json({ error: "not_found", message: "No pending change request found." });

  // The responder must be the OTHER party — not the one who raised the request
  if ((changeReq as any).requested_by === auth.user.id) {
    return res.status(403).json({ error: "forbidden", message: "You cannot respond to your own change request." });
  }

  // What an acceptance needs is looked at here first, where the answer can say more. None of it decides.
  const accepting = decision === "accept" && changeStatusNow(changeReq as any) === "pending";
  if (accepting && !CHANGE_ALLOWED_STATUSES.includes((booking as any).status)) {
    // A date that moves after the cancellation would also change what is refunded.
    return res.status(409).json({
      error: "invalid_transition",
      message: "This booking can't be changed any more.",
      currentStatus: (booking as any).status,
    });
  }
  if (decision === "accept" && (changeReq as any).status === "pending" && !await changeMayBeMade(serviceClient, res, auth.user.id, bookingId, [{ field: (changeReq as any).change_field, proposed: (changeReq as any).proposed_value }], unusable())) return;
  // Re-check blocked dates at accept time — the buddy may have blocked the
  // range after the change request was raised.
  if (accepting && (changeReq as any).change_field === "date") {
    const proposedDate = ((changeReq as any).proposed_value ?? {}).date;
    if (typeof proposedDate === "string") {
      const blocking = await findBlockingAvailabilityException(serviceClient, (booking as any).buddy_id, proposedDate);
      if (blocking) return sendBuddyUnavailable(res, blocking.exception_type);
    }
  }

  const layover = decision === "accept" && (changeReq as any).status === "pending" && (booking as any).category === 'layover' // whatever this server's clock says of the deadline
    && (changeReq as any).change_field !== 'meeting_place' // the place is not part of the certified time
    ? await certifyLayoverBuddyChange(serviceClient, booking, changeReq) : null;
  if (accepting && layover && !layover.ok) return res.status(layover.status).json({ error: layover.reason });

  // The database decides, in one transaction (migration 4467): the booking and the request change together, or neither
  // does. Under their locks, and by its own clock after every wait, it looks again at who answers, the status, the
  // deadline, both values and the blocked dates. One answer wins, with its line of the history. Every other one is refused
  // and told why, and only the winner goes on to the notice below. When the reply is lost, the request is read to see whether this answer won.
  const note = responseNote && await isBlockedBetween(serviceClient, auth.user.id, (changeReq as any).requested_by) ? null : responseNote; const decided = await decideBookingChange(serviceClient, { // behind a block the answer goes on and its words do not
    actor: auth.user.id, bookingId, requestId: changeRequestId, decision, note, layover: layover?.ok ? layover.change : null,
  });
  if (!decided.ok) {
    if (decided.failure) req.log?.error({ err: decided.failure, bookingId, changeRequestId, decision }, "respond-change-request: not answered, or its reply was lost");
    if (decided.blockedDay) return sendBuddyUnavailable(res, decided.blockedDay);
    if (decided.refusal) return res.status(decided.refusal.status).json(decided.refusal.body);
    return sendError(res, "db_error", decided.failure?.message ?? "The answer could not be recorded.");
  }

  const notifyTargetId = (changeReq as any).requested_by as string;
  if (notifyTargetId) {
    await notifyBookingParty(getServiceClient(), notifyTargetId,
      decision === "accept" ? "rent_buddy.change_request_accepted" : "rent_buddy.change_request_declined",
      bookingId, {}, aboutChange(changeRequestId));
  }

  return res.json({ ok: true, decision, changeRequestId });
});

// ── Rebook — create a new pending booking pre-filled from a completed booking ─
// POST /api/rent-a-buddy/bookings/:bookingId/rebook
// (the mobile client calls /api/buddy-bookings/:bookingId/rebook, which the
// specAliasRewrite middleware in app.ts rewrites to this canonical path)
// Requires: bookingDate (fresh date); optional overrides: startTime, durationH, groupSize.
// Uses current buddy pricing; keeps service category, city, and notes from original.

router.post("/rent-a-buddy/bookings/:bookingId/rebook", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  // Rebook INSERTs a new rent_buddy_bookings row, so it is a booking-creation
  // path and gets the same KYC gate as POST /rent-a-buddy/bookings. Without
  // this it would be a bypass: rebook skips the kill switches, the rollout
  // check and launch controls entirely.
  if (!await requireBookingKyc(serviceClient, res, MARKET_DECIDED_LATER)) return; // identity half now; coverage for the service country below (P-1)

  const { bookingId } = req.params;
  const { bookingDate, startTime, durationH, groupSize } = req.body ?? {};

  if (!bookingDate) {
    return res.status(400).json({ error: "invalid_payload", message: "bookingDate is required to rebook." });
  } if (groupSize != null && groupSize !== 0 && !isGroupSize(groupSize)) return sendError(res, "invalid_payload", NO_PARTY_SIZE); /* a 0 is kept as it was sent */ if (durationH != null && (!isNumber(durationH) || storedHours(durationH) < 0)) return sendError(res, "invalid_payload", NO_LENGTH);
  // startTime is optional — when omitted the new booking inherits the original
  // booking's start_time (see insert below). Clients may omit it to carry the
  // same time slot forward without having to re-send it.

  // `original` is not merely looked up — every gate below reads FROM it: the
  // traveler-ownership check, the completed-status check, the buddy profile,
  // the city/country/category carried into enforceBookingCreationGates, and the
  // fields copied into the NEW booking row. An unreadable rent_buddy_bookings
  // resolves as `{ data: null }`, identical to "no such booking", and the 404
  // below then tells a traveller their completed booking does not exist. The
  // refusal direction is right; the code is not. 503 + retryable says so.
  const { data: original, error: originalErr } = await serviceClient
    .from("rent_buddy_bookings")
    .select("*")
    .eq("id", bookingId)
    .maybeSingle();
  if (originalErr) {
    req.log?.error({ err: originalErr, bookingId }, "rebook: original booking read unavailable");
    return sendPreconditionUnavailable(res, "We could not load the original booking right now. Please try again shortly.");
  }
  if (!original) return res.status(404).json({ error: "not_found", message: "Booking not found." });
  if ((original as any).traveler_id !== auth.user.id) {
    return res.status(403).json({ error: "forbidden", message: "Not your booking." });
  }
  if (original.rab_quote_version!=null) return res.status(409).json({error:"appointment_review_required"});
  if ((original as any).status !== "completed") {
    return res.status(400).json({ error: "invalid_payload", message: "You can only rebook from a completed booking." });
  }

  const buddyProfileId = (original as any).buddy_id as string;
  const { data: buddyProfile } = await serviceClient
    .from("rent_buddy_profiles")
    .select("*")
    .eq("id", buddyProfileId)
    .maybeSingle();

  if (!buddyProfile || (buddyProfile as any).status !== "active" || (buddyProfile as any).admin_status !== "active") {
    return res.status(409).json({ error: "buddy_unavailable", message: "This Buddy is no longer accepting bookings." });
  }

  // Service country: the rebook creates a NEW booking now, so derive from the
  // buddy's CURRENT registered country (authoritative), falling back to the
  // original booking's snapshot only for legacy rows where the buddy has none.
  const rebookCountry = deriveServiceCountry(buddyProfile) ?? ((original as any).country_code ?? null); if (!await requireBookingKyc(serviceClient, res, rebookCountry)) return; // P-1: identity coverage for the NEW booking's service country

  // Rebook INSERTs a new booking row, so it must pass the SAME creation-gate
  // stack as POST /rent-a-buddy/bookings — kill switches, rollout (incl. the MVP
  // unverified-user block via action:"book"), account limits, launch controls
  // (age/DOB/ID/phone), block table, self-booking, and the nightlife / high-risk
  // gates. Category, city and meeting place are those of the original booking. A
  // private place is refused, not dropped: both people would expect the old one,
  // and the app has no field for another here, so it leads to a new request.
  if (!await enforceBookingCreationGates({
    sc: serviceClient, res, userId: auth.user.id, buddyProfile,
    city: (original as any).city,
    countryCode: rebookCountry,
    category: (original as any).category, meetupLocation: placeOf(original as any),
    groupSize: groupSize ?? (original as any).group_size,
    applyKillSwitch: true, applyRollout: true, applyLimits: true,
  })) return;

  // Enforce buddy availability on the requested date
  const { data: avRow } = await serviceClient
    .from("rent_buddy_availability")
    .select("is_available")
    .eq("buddy_id", buddyProfileId)
    .eq("date", bookingDate)
    .maybeSingle();
  if (avRow && !(avRow as any).is_available) {
    return res.status(409).json({ error: "buddy_not_available", message: "This Buddy is not available on the requested date." });
  }

  // Blocked/vacation date ranges also make the buddy unavailable
  const rebookBlocking = await findBlockingAvailabilityException(serviceClient, buddyProfileId, bookingDate);
  if (rebookBlocking) return sendBuddyUnavailable(res, rebookBlocking.exception_type);

  // The limits of the account, with the length of the new booking, as for every other one. Then the price with current buddy rates.
  // Prefer explicit overrides from the request; fall back to the original's
  // values; leave null when neither the request nor the original supplies a value
  // (avoid silently substituting arbitrary defaults like 2 h / 1 person).
  const newDurationH: number | null =
    durationH != null ? storedHours(durationH)
    : (original as any).duration_h != null ? Number((original as any).duration_h)
    : null; const beyondLimits = travelerLimitRefusal(await getUserLimits(serviceClient, auth.user.id), { category: (original as any).category, durationH: newDurationH ?? 0, paymentMode: "full_in_app" }); if (beyondLimits) return res.status(403).json({ error: "access_limited", message: beyondLimits });
  const newGroupSize: number | null =
    groupSize != null ? Number(groupSize)
    : (original as any).group_size != null ? Number((original as any).group_size)
    : null;
  const rateUsd = (buddyProfile as any).hourly_rate_usd ? Number((buddyProfile as any).hourly_rate_usd) : 0;
  const totalUsd = newDurationH != null ? Math.round(rateUsd * newDurationH * 100) / 100 : 0;
  // A rebook is always full prepayment in app — the whole price, no deposit and
  // no balance due later. Through the shared split so this path cannot drift
  // from the canonical one.
  const rebookSplit = splitBookingPayment(totalUsd, "full");

  const { data: newBooking, error } = await insertWithPlace(placeOf(original as any) ?? null, (place) => serviceClient
    .from("rent_buddy_bookings")
    .insert({ ...(place.rab_meeting_label !== undefined ? { rab_meeting_label: place.rab_meeting_label } : {}),
      buddy_id: buddyProfileId,
      traveler_id: auth.user.id,
      package_id: null,
      trip_id: null,
      booking_date: bookingDate,
      start_time: startTime ?? (original as any).start_time ?? null,
      duration_h: newDurationH,
      group_size: newGroupSize,
      city: (original as any).city,
      country_code: rebookCountry,
      category: (original as any).category,
      notes: (original as any).notes ?? null,
      total_usd: totalUsd,
      deposit_usd: rebookSplit.depositUsd,
      cash_balance_usd: rebookSplit.cashBalanceUsd,
      payment_mode: "full_in_app", expires_at: new Date(new Date().getTime() + 48 * 3600 * 1000).toISOString(), // the canonical route's 48 h answer window; without it the sweeper never expires an unanswered rebook (no-arg new Date: this handler already reads that clock; splitClockGuard)
      status: "pending",
      safety_status: "normal",
      route_plan: [],
      updated_at: new Date().toISOString(),
    })
    .select()
    .maybeSingle());

  if (error) return sendError(res, "db_error", error.message);

  // Same shared estimated-ledger write as the canonical route — see above.
  // The booking event goes in the SAME guard: now that the insert is actually
  // issued, a null `newBooking` would send `booking_id: undefined` and earn a
  // not-null / foreign-key rejection on every rebook whose RETURNING row came
  // back empty. An event about a booking that does not exist is not an audit
  // row worth attempting.
  if (newBooking) {
    await createEarningsLedgerEntry(serviceClient, newBooking, buddyProfileId).catch(() => {});

    recordBookingEvent(serviceClient, req.log, {
      booking_id: (newBooking as any).id,
      actor_user_id: auth.user.id,
      event: "rebook_created",
      from_status: null,
      to_status: "pending",
      metadata: { original_booking_id: bookingId },
    });
  }

  return res.status(201).json({ bookingId: (newBooking as any)?.id, booking: newBooking });
});

// ── Change requests for a booking (read) ──────────────────────────────────────
// GET /api/rent-a-buddy/bookings/:bookingId/change-requests
//
// Testing-mode lane tm-rab (WP-01, PLAT-F43 "suggest another time"). The buddy's
// suggestion (POST /suggest, and POST /change-request) is stored as
// buddy_booking_change_requests rows, and the other party answers through
// POST /respond-change-request with a `changeRequestId`. No route ever returned
// one, so a suggestion could be made and never seen or answered. This is that
// read: party-only (requireBookingParty), behind the master switch like every
// other booking read, newest first, capped at 50. A failed read is a 500, never
// an empty list — "no suggestions" must mean there are none.
router.get("/rent-a-buddy/bookings/:bookingId/change-requests", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const { bookingId } = req.params;
  const { data: booking, error: bookingErr } = await serviceClient
    .from("rent_buddy_bookings")
    .select("id, traveler_id, buddy_id, status")
    .eq("id", bookingId)
    .maybeSingle();
  if (bookingErr) return sendError(res, "db_error", bookingErr.message);
  if (!booking) return res.status(404).json({ error: "not_found" });

  const party = await requireBookingParty(serviceClient, booking, auth.user.id, res);
  if (!party) return;

  const { data, error } = await serviceClient
    .from("buddy_booking_change_requests")
    .select("id, booking_id, requested_by, change_field, current_value, proposed_value, reason, status, response_note, responded_at, expires_at, created_at")
    .eq("booking_id", bookingId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) return sendError(res, "db_error", error.message); const other = (r: any) => r.change_field === "meeting_place" && changeStatusNow(r) === "pending", now = (data ?? []).some(other) ? (await serviceClient.from("rent_buddy_bookings").select("category, notes, rab_meeting_label").eq("id", bookingId).maybeSingle()).data : null; // the place as it is, for the suggestions of another one

  return res.json({
    bookingStatus: (booking as any).status,
    changeRequests: (data ?? []).map((r: any) => ({
      id: r.id,
      changeField: r.change_field,
      currentValue: other(r) && now ? { meeting_place: placeOf(now as any) ?? null } : r.current_value ?? {},
      proposedValue: r.proposed_value ?? {},
      reason: r.reason ?? null,
      status: changeStatusNow(r), expiresAt: r.expires_at ?? null, // past its deadline it is not open, also while nobody has written that yet
      requestedByMe: r.requested_by === auth.user.id,
      responseNote: r.response_note ?? null,
      respondedAt: r.responded_at ?? null,
      createdAt: r.created_at,
    })),
  });
});

export default router;

// ── tm-followups: the labels of rent_buddy_checkin_type (0047 + 0113) ────────
// Appended at the foot so every cited line above keeps its number. A module
// `const` is initialised at load, before any request reaches the
// safety/checkin handler that reads it.
const RENT_BUDDY_CHECKIN_TYPES: readonly string[] = [
  "arrival", "comfort_30min", "check_ok", "uncomfortable", "end_early", "contact_support", "start_safe_return", "emergency_phrase",
  "arrived", "started", "could_not_find", "no_show", "unsafe", "missed",
];

// ── Two-sided identity eligibility (appended at the foot so every cited line keeps its number) ──
//
// `enforceBookingCreationGates` now refuses unless BOTH people hold a current
// REAL identity verification, are verified adults, and carry no Trust
// restriction covering the action (lib/rentBuddyIdentityEligibility.ts). The
// owner ruled on 2026-10-04: "No unverified bookings. Require identity … before
// someone can offer or book the service", with no tester bypass and no sandbox
// verification key. Before this, the traveller's ID was required only where an
// admin-editable launch control said so and the buddy's only for two high-risk
// categories. The call sits on the verified-minor line, before launch controls,
// for the same reason that refusal does: a location policy must not be able to
// waive it. rentABuddySpec.ts (the fifth creation path) calls the same helper.
import { requireVerifiedBookingParties } from "../lib/rentBuddyIdentityEligibility.js"; import { requireBuddyPaymentReadyToPublish } from "../services/payments/bookingPayments/recipientReadiness.js"; // OD-PAY-10 publish doors

// ── Lead ruling D-B-RESNOTE (2026-10-07), appended at the foot so every cited line above keeps its number ──
// A dispute's `resolution_note` is party-facing: it is shown to both people. The
// moderator's `admin_notes` (support reports, safety events) and a review's
// `private_admin_note` never reach a party. Party-facing responses are built from
// an ALLOWLIST, so a column added to the table later cannot start leaking.
export function toPartySupportReport(r: any) {
  return {
    id: r.id,
    booking_id: r.booking_id,
    reporter_id: r.reporter_id,
    category: r.category,
    details: r.details ?? null,
    status: r.status,
    template_id: r.template_id ?? null,
    resolved_at: r.resolved_at ?? null,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}
import { readVerifiedBadges, identityBadgeField } from "../services/identityVerification/verifiedBadges.js"; // census-trust TV-2c
import {requireLayoverSpecialistDeclaration,prepareLayoverBuddyBooking,createLayoverBuddyBooking,revalidateLayoverBuddyBooking,certifyLayoverBuddyChange,type LayoverBuddyBookingContext} from '../services/airport/LayoverBuddyBooking.js'; import { aboutChange, changeNotPossible, changeStatusNow, decideBookingChange, noAnswer, raiseBookingChange, repeatWhenEnded, replyLost, suggestBookingChanges, unusable } from "../services/rentBuddy/ChangeRequests.js";

// ── Confidential safety reports (owner, 2026-12-18), appended at the foot so every cited line keeps its number ──
// "Keep safety reports confidential. Only authorized administrators may see the
// reporter's identity and report contents." What the other person on a booking
// must know in order to act (a dispute, a no-show claim, the end of a session)
// stays; everything else a party-facing answer says is built from an ALLOWLIST.

/** The administrator's booking row: what a party sees, plus the safety flag. Only behind requireAdmin. */
function mapAdminBooking(row: any, own: ReadonlySet<string> | null) {
  return { ...mapBooking(row), ...adminSafetyStatus(row, own) };
}

/** The one sentence for a booking on which tagging is closed. */
const TAG_CONSENT_UNAVAILABLE = "Tagging consent is not available for this booking right now.";

/** A risk level is shown to the person only when it stops them; `watch` and `limited` are for administrators. */
function partyRiskStatus(status: unknown): string {
  return status === "suspended" || status === "under_review" ? status : "normal";
}

/**
 * POST /bookings/:id/report as a rent_buddy_support_reports row, which only the
 * administrators' support queue reads. `category` is an enum and the app sends
 * sentences, so the reason is kept word for word in `details`.
 */
function confidentialReportContent(reason: unknown, details: unknown, byTraveler: boolean): { category: string; details: string } {
  const words = (v: unknown) => storable(v == null ? "" : typeof v === "string" ? v : JSON.stringify(v));
  const said = words(reason).trim() ? words(reason) : "other";
  const text = words(details);
  // A Map, not an object: "constructor" is a word a person may send, not a category.
  const category = new Map([
    ["harassment", "harassment"],
    ["cash_balance_disagreement", "cash_dispute"],
    ["route_violation", "route_changed"],
    ["no_show", byTraveler ? "buddy_no_show" : "traveler_no_show"],
  ]).get(said) ?? "other";
  return { category, details: text ? `[${said}] ${text}` : `[${said}]` };
}

/** Dispute reasons the other person needs in order to answer. Any other reason is an allegation: it reads "other". */
const PARTY_DISPUTE_REASONS: readonly string[] = ["cash_balance_disagreement", "no_show", "route_violation"];

function partyDisputeReason(reason: unknown, raisedBy: unknown, callerId: string): unknown {
  return raisedBy === callerId || PARTY_DISPUTE_REASONS.includes(reason as string) ? reason : "other";
}

/** All dispute rows of a booking, and the events that moved it into dispute, newest first. */
function readDisputeEvidence(client: any, bookingId: string): Promise<[any, any]> {
  return Promise.all([
    client
      .from("rent_buddy_disputes")
      .select("id, raised_by, reason, status, resolution_note, resolved_at, created_at")
      .eq("booking_id", bookingId)
      .order("created_at", { ascending: false }),
    client
      .from("buddy_booking_events")
      .select("actor_user_id, event, metadata, created_at")
      .eq("booking_id", bookingId)
      .in("event", ["dispute_opened", "no_show_escalated"])
      .order("created_at", { ascending: false }),
  ]);
}

/**
 * The booking's dispute as one party may read it. Until 2026-12-18 a report was
 * stored in the same table. Such a row never moved its booking to `disputed`,
 * and only its author may know of it.
 *
 * The dispute is the row that an event says moved the booking. A cash dispute's
 * event did not name its row before 2026-12-18, so that one is matched by who
 * raised it and why. When no event is left (it is written without waiting), the
 * caller's own rows are preferred: showing the other person's could reveal a report.
 */
function partyDispute(rows: any[], moves: any[], bookingStatus: string, callerId: string) {
  for (const move of moves) {
    const id = move.metadata?.dispute_id;
    const reason = move.event === "no_show_escalated" ? "no_show" : move.metadata?.reason;
    const moved = rows.find((d) => (id ? d.id === id : d.raised_by === move.actor_user_id && d.reason === reason));
    if (moved) return toPartyDispute(moved, callerId);
  }
  const settled = (d: any) => d.status === "resolved" || d.status === "closed";
  const mine = (d: any) => d.raised_by === callerId;
  const found = bookingStatus === "disputed"
    ? rows.find((d) => !settled(d) && mine(d)) ?? rows.find((d) => !settled(d))
    : rows.find(settled) ?? rows.find(mine);
  return found ? toPartyDispute(found, callerId) : null;
}

/** One dispute row for a party: never who raised it. */
function toPartyDispute(d: any, callerId: string) {
  return {
    id: d.id,
    reason: partyDisputeReason(d.reason, d.raised_by, callerId),
    status: d.status,
    resolution_note: d.resolution_note ?? null,
    resolved_at: d.resolved_at ?? null,
    created_at: d.created_at,
  };
}

const QUOTE_EVENT_KEYS = ["bookingId", "offerId", "buddyId", "quoteVersion", "generation", "totalMinor", "currency", "action", "expiresAt", "recordedAt"];
const COMPLETION_EVENT_KEYS = ["disputeWindowH", "disputeWindowExpiresAt"];
const CHANGE_EVENT_KEYS = ["change_request_id", "change_field", "proposed_value", "decision", "response_note"];
/**
 * Every booking event a party may read, with the metadata keys it may carry. An
 * event or a key that is not here is not shown: a new one has to be added on
 * purpose (src/test/rentBuddySafetyReportPrivacy.test.ts names the writers).
 */
export const PARTY_BOOKING_EVENTS: Readonly<Record<string, readonly string[]>> = {
  request_created: ["city", "category", "durationH"],
  request_expired: [],
  accepted: [],
  declined: ["decline_reason"],
  changes_suggested: ["proposed_date", "proposed_time", "proposed_duration_h", "proposed_location", "message"],
  change_request_raised: CHANGE_EVENT_KEYS,
  change_request_approved: CHANGE_EVENT_KEYS,
  change_request_declined: CHANGE_EVENT_KEYS,
  appointment_accept: QUOTE_EVENT_KEYS,
  appointment_confirm: QUOTE_EVENT_KEYS,
  appointment_withdraw: QUOTE_EVENT_KEYS,
  appointment_release: QUOTE_EVENT_KEYS,
  cancelled_by_traveler: ["hoursUntil", "cancellation_reason"],
  cancelled_by_buddy: ["hoursUntil", "cancellation_reason"],
  verified_meetup: ["seconds", "totalMinor", "generation"],
  started: [],
  buddy_marked_complete: COMPLETION_EVENT_KEYS,
  completed: COMPLETION_EVENT_KEYS,
  ended_early: COMPLETION_EVENT_KEYS,
  traveler_confirmed: [],
  auto_completed: ["reason"],
  rebook_created: ["original_booking_id"],
  no_show_reported: ["reported_by", "grace_expires_at"],
  no_show_escalated: ["reason"],
  dispute_opened: ["reason", "source"],
};

/** An array, so that `flatMap` drops an event that is not for a party. */
function toPartyBookingEvent(e: any, callerId: string): any[] {
  const keys = Object.hasOwn(PARTY_BOOKING_EVENTS, e.event) ? PARTY_BOOKING_EVENTS[e.event]! : null;
  if (!keys) return [];
  const metadata: Record<string, unknown> = {};
  for (const key of keys) if (e.metadata && key in e.metadata) metadata[key] = e.metadata[key];
  if (e.event === "dispute_opened") metadata.reason = partyDisputeReason(metadata.reason, e.actor_user_id, callerId);
  // `ended_early` is written by the safety exit alone, so its name says that a
  // safety report was made. The other person reads the ordinary completion.
  const event = e.event !== "ended_early" || e.actor_user_id === callerId ? e.event
    : e.to_status === "completed" ? "completed" : "buddy_marked_complete";
  return [{ id: e.id, event, from_status: e.from_status ?? null, to_status: e.to_status ?? null, metadata, created_at: e.created_at }];
}

/** What settleEndedSession needs. `auth` is the person who ended the session. */
type EndedSession = {
  serviceClient: any;
  booking: any;
  bookingId: string;
  auth: { user: { id: string } };
  isBuddyCompleting: boolean;
  disputeWindowH: number;
  finalStatus: string;
};

/**
 * The safety exit, after its compare-and-set has ended the session: the booking
 * event, then everything an ordinary completion does, in the same order. It is
 * started, not awaited, and cannot throw. The compare-and-set has exactly one
 * winner across /complete and /safety/end-early, so nothing is sent twice.
 *
 * `counted` says that this ending raised completed_count, which endings before
 * 2026-12-18 did not: resolve-dispute (rentABuddySpec.ts) takes it back.
 */
function recordSafetyExit(ended: EndedSession, disputeWindowExpiresAt: string | null, log: RouteLog): void {
  const { serviceClient, bookingId, auth, isBuddyCompleting, disputeWindowH, finalStatus } = ended;
  recordBookingEvent(serviceClient, log, {
    booking_id: bookingId, actor_user_id: auth.user.id, event: "ended_early",
    from_status: "in_progress", to_status: finalStatus,
    metadata: { counted: true, ...(isBuddyCompleting ? { disputeWindowH, disputeWindowExpiresAt } : {}) },
  });
  settleEndedSession(ended).catch((err: unknown) => {
    log?.error?.({ err, bookingId }, "end-early: the notices of the completion were not all sent");
  });
}

/**
 * Keeps a tagging request from taking effect when its target used the safety
 * exit on that booking. Only that person ever gets this answer, about their own
 * exit, so it tells the requester nothing: the request stays `pending`, as it
 * does whenever nobody answers. Declining and removing stay possible.
 */
async function refuseTagAfterSafetyExit(client: any, bookingId: string, targetId: string, res: any): Promise<boolean> {
  const { data, error } = await client
    .from("rent_buddy_safety_events")
    .select("id")
    .eq("booking_id", bookingId)
    .eq("actor_user_id", targetId)
    .eq("event_type", "end_early")
    .limit(1);
  if (error) {
    sendPreconditionUnavailable(res, "We could not check this tagging request. Please try again shortly.");
    return true;
  }
  if (!data?.length) return false;
  res.status(403).json({ error: "consent_blocked", message: TAG_CONSENT_UNAVAILABLE });
  return true;
}

/** The safety exits of this process whose alert is being stored right now: a double tap is not a missing report. */
const exitsBeingStored = new Set<string>();

/** The session has ended, and only the report is missing. The app says both, and sends it again. */
function exitReportNotStored(res: any, status: string | null): void {
  res.status(500).json({
    error: "report_not_stored", ...(status ? { status } : {}),
    message: "The session has ended. Your report could not be stored yet. Please send it again.",
  });
}

/** Sessions that took place and are over, or are being decided. */
const OVER: readonly unknown[] = ["completed", "completed_pending_traveler_confirmation", "disputed", "no_show_pending"];

/**
 * "End the session" pressed when the session is no longer running: the person
 * repeats a press whose report was not stored, or the session ended a moment
 * before. What they say is stored, once for each person and booking.
 *
 * Only the person who used the safety exit and whose report was missing gets an
 * answer of their own ("answered"). Everybody else gets the refusal the caller
 * always gave, with `reportStored` about their OWN report, whether the other
 * person completed the session normally or left through the safety exit: nothing
 * here may tell them which. So the exit is recognised by the caller's OWN `ended_early` event, and
 * never by the safety flag of the booking, which the other person can have caused.
 */
async function keptReasonAfterTheEnd(press: {
  serviceClient: any; bookingId: string; actorId: string; status: string | null; words: unknown; log: RouteLog; res: any;
}): Promise<"answered" | { reportStored?: boolean }> {
  const { serviceClient, bookingId, actorId, words, log, res } = press;
  if (press.status !== null && !OVER.includes(press.status)) return {};
  const id = exitAlertId(bookingId, actorId);
  if (exitsBeingStored.has(id)) return {};
  const { data: before, error } = await serviceClient.from("rent_buddy_safety_events").select("id, event_status, metadata")
    .eq("booking_id", bookingId).eq("actor_user_id", actorId).eq("event_type", "end_early").limit(1);
  if (error) log?.error?.({ err: error, bookingId }, "end-early: it could not be read whether this person's report is stored — it is stored again under the same id");
  else if (before?.length) return { reportStored: await addMissingWords(serviceClient, log, before[0], words) };

  const alert = await storeSafetyAlert(serviceClient, log, {
    id, booking_id: bookingId, actor_user_id: actorId, event_type: "end_early", metadata: saidBy(words),
  });
  const stored = { reportStored: alert !== "kept" };
  if (alert === "already") return stored;
  const { data: exits, error: exitError } = await serviceClient.from("buddy_booking_events").select("to_status")
    .eq("booking_id", bookingId).eq("actor_user_id", actorId).eq("event", "ended_early").limit(1);
  if (exitError) log?.error?.({ err: exitError, bookingId }, "end-early: it could not be read who ended the session — the person gets the ordinary refusal");
  if (!exits?.length) return stored;
  if (alert === "kept") exitReportNotStored(res, exits[0].to_status ?? null);
  else res.json({ ok: true, status: exits[0].to_status });
  return "answered";
}

/**
 * The safety flag as this administrator may read it. On a booking of their own it
 * would say that the other person pressed a safety button, so there it is always
 * null, with a mark that depends on whose booking it is and on nothing else.
 * `own` is null when their bookings could not be read: then every flag is left out.
 */
function adminSafetyStatus(row: any, own: ReadonlySet<string> | null): { safetyStatus: unknown; safetyStatusHidden?: true } {
  return own && !own.has(row.id) ? { safetyStatus: row.safety_status } : { safetyStatus: null, safetyStatusHidden: true };
}

/** True after an answer: this administrator is on the booking of the report, so for them it does not exist; or that is unknown. */
async function isOwnSupportReport(req: any, res: any, client: any, adminId: string, reportId: string): Promise<boolean> {
  const own = await ownCasesOr500(req, res, client, adminId, "rent_buddy_support_reports");
  if (!own) return true;
  const { data, error } = await client.from("rent_buddy_support_reports").select("id, booking_id, reporter_id").eq("id", reportId).maybeSingle();
  if (error) { sendError(res, "db_error", error.message); return true; }
  if (data && !isOwnCase(data, own, SUPPORT_PEOPLE)) return false;
  sendError(res, "not_found", "Report not found");
  return true;
}

/** The first press stored no reason and this one brings it: it is added. What is stored already is never replaced. False when it could not be stored. */
async function addMissingWords(serviceClient: any, log: RouteLog, event: any, words: unknown): Promise<boolean> {
  const empty = (v: unknown) => v == null || (typeof v === "string" && v.trim() === "");
  const stored = event.metadata ?? {};
  const news = Object.entries(saidBy(words)).filter(([key, value]) => !empty(value) && empty(stored[key]));
  if (news.length === 0) return true;
  const { error } = await serviceClient.from("rent_buddy_safety_events").update({ metadata: saidBy({ ...stored, ...Object.fromEntries(news) }) }).eq("id", event.id);
  if (error) log?.error?.({ code: error.code, eventId: event.id }, "end-early: the reason given later was NOT STORED");
  else if (event.event_status !== "open") log?.error?.({ eventId: event.id, eventStatus: event.event_status }, "end-early: a reason was added to an alert that is no longer in the open list");
  return !error;
}

/**
 * The database refused a replacement because an earlier payment is not settled (4392). Failed attempts whose end is still owed
 * are ended at the payment provider here: true when the replacement is to be asked for again. The provider is asked only now,
 * after the checks of the request, and for an offer that was already replaced it is asked nothing.
 */
async function endAttemptsOwedBefore(db: any, travelerId: string, offerId: string): Promise<boolean> {
  const prior = await db.from("rent_buddy_bookings").select("rab_request_id").eq("id", offerId).eq("traveler_id", travelerId).maybeSingle();
  if (prior.error || !prior.data?.rab_request_id) return false;
  const all = await db.from("rent_buddy_bookings").select("id,rab_supersedes").eq("rab_request_id", prior.data.rab_request_id).eq("traveler_id", travelerId);
  if (all.error || !all.data || all.data.some((b: any) => b.rab_supersedes === offerId)) return false;
  const { productionPaymentDeps } = await import("./rentABuddyPayments.js");
  const { endOwedAttempts } = await import("../services/payments/bookingPayments/openAttempts.js");
  await endOwedAttempts(productionPaymentDeps(db), all.data.map((b: any) => b.id));
  return true;
}

import { asyncHandler } from "../lib/asyncHandler.js";
import { scopedSchemaQuery } from "../lib/capability/scopedSchemaQuery.js";

router.post("/rent-a-buddy/referral-links", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;
  res.set("Cache-Control", "private, no-store");
  if (!await isFlagEnabled(serviceClient, "discovery_booking_referral_pilot")) return res.json({ links: [] });
  const { sourceType, sourceId, recommendationId } = req.body ?? {};
  if (!["buddy","trail"].includes(sourceType) || typeof sourceId !== "string" || !UUID_RE.test(sourceId)
    || typeof recommendationId !== "string" || !/^[a-zA-Z0-9_-]{22}$/.test(recommendationId)) {
    return res.status(400).json({ error: "invalid_referral_source" });
  }
  const { data, error } = await scopedSchemaQuery("bookingReferral", () => serviceClient.rpc("issue_discovery_booking_links", {
    p_actor: auth.user.id, p_recommendation: recommendationId,
    p_buddy: sourceType === "buddy" ? sourceId : null, p_trail: sourceType === "trail" ? sourceId : null,
  }));
  if (error || !Array.isArray(data)) return res.status(503).json({ error: "booking_links_unavailable" });
  return res.json({ links: data.map(link => ({ linkId: link.link_id, buddyId: link.buddy_id, label: link.display_name })) });
}));

// A trusted pilot link names the listing and recipient server-side. Views,
// saves, and bookings without a link never call this action.
router.post("/rent-a-buddy/buddies/:buddyId/booking-link-taps", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;
  if (!await isFlagEnabled(serviceClient, "discovery_booking_referral_pilot")) {
    return res.json({ ok: true });
  }
  const { linkId, packageId = null, clickId } = req.body ?? {};
  if (!UUID_RE.test(req.params.buddyId) || typeof linkId !== "string" || !UUID_RE.test(linkId)
      || (packageId !== null && (typeof packageId !== "string" || !UUID_RE.test(packageId)))
      || typeof clickId !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(clickId)) {
    return res.status(400).json({ error: "invalid_booking_link_tap" });
  }
  const { error } = await scopedSchemaQuery("bookingReferral", () => serviceClient.rpc("record_booking_referral_tap", {
    p_viewer: auth.user.id, p_link: linkId, p_buddy: req.params.buddyId, p_package: packageId, p_click: clickId,
  }));
  if (error) return res.status(503).json({ error: "booking_link_tap_unavailable" });
  return res.json({ ok: true });
}));

/**
 * POST /rent-a-buddy/safety/alert — every emergency alert of the app.
 *
 * `bookingId`: the booking it is about, if there is one. `guessed`: the app picked that
 * booking and no person did. The server checks that the person is on it, looks for the
 * meeting of now itself (the rule in lib/rentBuddySessionNow.ts), for a moment and a
 * half at most, and stores the alert whatever it found: it always names the person who
 * pressed. So there is no refusal that would need a second call, and nothing the person
 * chose is lost. `about` in the answer says which booking the alert names, whether that
 * is certain, and which others it may be about; the app says exactly that.
 *
 * A booking that is not theirs, or that does not exist, is not mentioned to anybody.
 *
 * THE PRODUCT CAN BE SWITCHED OFF. On purpose this route does NOT ask the master
 * switch (requireRentBuddyEnabled): it is a call for help. The switch closes the
 * product. It must not leave a person alone who is standing with a stranger in the
 * moment it is turned. This is the decision of 2026-12-23. What only ends or settles
 * something that runs goes on as well (test/rentBuddyHandlerGating.test.ts names each).
 */
router.post("/rent-a-buddy/safety/alert", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  const id = typeof req.body?.bookingId === "string" ? req.body.bookingId : null;
  const place = await placeAlert(serviceClient, req.log, auth.user.id, { id, chosen: !wasGuessed(req.body) }, { offset: req.body?.tzOffsetMinutes });
  if (!await storeCallForHelp(serviceClient, req.log, auth.user.id, req.body, place)) {
    return sendError(res, "db_error", "The alert could not be stored yet."); // tried again from memory, so the app says "may or may not have arrived"
  }
  return res.json({ ok: true, about: await answerAbout(serviceClient, place, auth.user.id) });
}));

/** Stores an alert and marks its booking. False: it is not stored yet. A guess that is not certain marks nobody's booking. */
async function storeCallForHelp(serviceClient: any, log: RouteLog, actorId: string, body: unknown, { first, certain, about }: AlertPlace): Promise<boolean> {
  const alertId = randomUUID(), bookingId = first?.row.id ?? null;
  const alert = await storeSafetyAlert(serviceClient, log, {
    id: alertId, booking_id: bookingId, actor_user_id: actorId, event_type: "feel_unsafe", metadata: { ...saidBy(body), about },
  });
  if (alert === "kept") return false;
  if (!certain || !bookingId) return true;
  const { error } = await within(MARK_MS, "marking the booking", Promise.resolve(serviceClient.from("rent_buddy_bookings")
    .update({ safety_status: "uncomfortable" }) // not updated_at: both people can read it
    .eq("id", bookingId).neq("safety_status", "emergency"))).catch((err: unknown) => ({ error: err })); // the stronger flag stays
  if (error) log?.error?.({ err: error, bookingId, alertId }, "feel-unsafe: the alert is stored, but the booking could not be marked");
  return true;
}
const MARK_MS = 1_500, SWITCH_MS = 1_500, TARGET_MS = 1_000;
/** True only when the switch of Rent a Buddy was really read and is off. A read that fails or takes too long is no reason to refuse an alert. */
async function wasReadAsOff(serviceClient: any, log: RouteLog): Promise<boolean> {
  const read = await within<{ data: any; error: unknown; status?: number }>(SWITCH_MS, "the switch of Rent a Buddy", Promise.resolve(serviceClient.from("feature_flags")
    .select("enabled").eq("flag", "rent_buddy_enabled").maybeSingle())).catch((err: unknown) => ({ data: null, error: err })), error = unreadOf(read);
  if (error) log?.error?.({ err: error }, "safety alert: the switch of Rent a Buddy could not be read — the alert is stored all the same");
  return !error && !read.data?.enabled;
}
import { within } from "../lib/boundedReads.js"; import { buddyAccountOpen, isLiveOffer, ofOpenAccounts, offerAudience } from "../lib/buddyOfferAudience.js";
/** For what hangs on the page of an offer (days, reviews): answers `nothing` where the page itself is closed, and false. */
async function offerOpen(req: Request, res: Response, serviceClient: any, nothing: object): Promise<boolean> {
  const audience = await offerAudience(serviceClient, req.params.buddyId as string, (await optionalUser(req))?.user.id ?? null);
  if (audience === "unavailable") sendError(res, "degraded_unavailable", "This profile could not be loaded. Please try again.");
  else if (audience === "closed") res.json(nothing);
  else return true;
  return false;
}

/** "Show my Buddy profile more often" off: no lift in the search for being featured or new. Asked only of those who would get one. */
function likelyLifted(rows: any[]) {
  return rows.filter((p) => p.featured || Number(p.review_count ?? 0) === 0).map((p) => ({ id: String(p.id), type: "buddy", personId: p.user_id as string }));
}

// The traveller's "Safe Return check-in" while the reminder can come: the same choice as
// at the checkout (lib/rentBuddySafeReturn.ts). The Buddy gets the answer of somebody who
// is not on the booking, so that they do not learn that there is such a choice.
router.put("/rent-a-buddy/bookings/:bookingId/safety/safe-return", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const serviceClient = sc(auth.client);
  if (!await requireRentBuddyEnabled(serviceClient, res)) return;

  const bookingId = String(req.params.bookingId), on = req.body?.on;
  if (typeof on !== "boolean") return res.status(400).json({ error: "invalid_payload", message: "on must be true or false." });
  if (!UUID_RE.test(bookingId)) return res.status(404).json({ error: "not_found" });
  const { data: booking, error } = await serviceClient.from("rent_buddy_bookings").select("*").eq("id", bookingId).maybeSingle();
  if (error) return sendError(res, "db_error", "The booking could not be read.");
  if (!booking || booking.traveler_id !== auth.user.id) return res.status(404).json({ error: "not_found" });
  if (!mayChangeTo(on, booking)) {
    return res.status(409).json({ error: "invalid_transition", message: "This session is over.", currentStatus: booking.status });
  }
  const { safeReturnStored } = await keepSafeReturnChoice(serviceClient, req.log, bookingId, auth.user.id, on);
  if (!safeReturnStored) return sendError(res, "db_error", "The Safe Return check-in could not be saved.");
  return res.json({ ok: true, safeReturnCheckIn: on });
}));

/**
 * The other person reads a suggested place, so its words get the policy scan of a note. True: it is refused, and answered. The
 * staff see the flag. Nothing happens to the account by itself: real places are called "Gun Hill Road station" and "Escort Coffee".
 */
async function refusedForItsWords(client: any, res: any, bookingId: string, by: string, place: string): Promise<boolean> {
  const matches = await scanForPolicyViolations({ sc: client, text: place, sourceType: "booking_note", bookingId, flaggedUserId: by });
  if (!matches.some((m) => m.severity === "critical" || m.severity === "high")) return false;
  res.status(400).json({ error: "policy_violation", message: "The meeting place contains content that violates Rent a Buddy policy. Please review our policy and try again." });
  return true;
}

type DecidedTable = "rent_buddy_applications" | "rent_buddy_policy_flags" | "rent_buddy_tag_consents";
const NOT_STORED = Promise.resolve({ data: [] as { id: string }[], error: null });

/** Stores a decision about a report that is still open, or the same one again; only over the state that was read. No row: it was decided otherwise. */
function decideFlag(serviceClient: any, flag: any, decision: "dismissed" | "resolved" | "escalated", notes: string | null): PromiseLike<{ data: { id: string }[] | null; error: { message: string } | null }> {
  if (!["open", "reviewing", "escalated", decision].includes(flag.status)) return NOT_STORED;
  // Keep every payload statically checkable. Clear excerpts only for deleted accounts.
  const now = new Date().toISOString();
  const write = decision === "escalated"
    ? serviceClient.from("rent_buddy_policy_flags").update({ status: decision, admin_notes: notes, updated_at: now })
    : flag.flagged_user_id === null
      ? serviceClient.from("rent_buddy_policy_flags").update({ status: decision, admin_notes: null, matched_text_excerpt: null, resolved_at: now })
      : serviceClient.from("rent_buddy_policy_flags").update({ status: decision, admin_notes: notes, resolved_at: now });
  return write.eq("id", flag.id).eq("status", flag.status).select("id");
}

/** The answer of the person who would be tagged, which they may change. One that was withdrawn is not given again: that takes a new request (askAgain). */
function decideConsent(serviceClient: any, consent: any, answer: "approved" | "declined", reason: string | null = null): PromiseLike<{ data: { id: string }[] | null; error: { message: string } | null }> {
  if (!["pending", "approved", "declined"].includes(consent.consent_status)) return NOT_STORED;
  const now = new Date().toISOString();
  const write = answer === "approved"
    ? serviceClient.from("rent_buddy_tag_consents").update({ consent_status: answer, resolved_at: now })
    : serviceClient.from("rent_buddy_tag_consents").update({ consent_status: answer, decline_reason: reason, resolved_at: now });
  return write.eq("id", consent.id).eq("consent_status", consent.consent_status).select("id");
}

async function readDecision(serviceClient: any, table: DecidedTable, id: string): Promise<{ state: string | null; error: { message: string } | null }> {
  const { data, error } = table === "rent_buddy_applications" ? await serviceClient.from("rent_buddy_applications").select("status").eq("id", id).maybeSingle()
    : table === "rent_buddy_policy_flags" ? await serviceClient.from("rent_buddy_policy_flags").select("status").eq("id", id).maybeSingle()
    : await serviceClient.from("rent_buddy_tag_consents").select("consent_status").eq("id", id).maybeSingle();
  return { state: data?.status ?? data?.consent_status ?? null, error };
}
const decidedAs = async (serviceClient: any, table: DecidedTable, id: string, wanted: string) => (await readDecision(serviceClient, table, id)).state === wanted;

/** Nothing was stored: somebody else decided first. The same decision is an answer, any other a refusal in words. */
async function answerDecidedMeanwhile(res: any, serviceClient: any, table: DecidedTable, id: string, wanted: string, categories?: string[]) {
  const { state, error } = await readDecision(serviceClient, table, id);
  if (error) return sendError(res, "db_error", error.message);
  if (state === null) return res.status(404).json({ error: "not_found" });
  if (state === wanted && await otherCategories(serviceClient, id, categories)) return sendError(res, "conflict", APPROVED_OTHERWISE);
  if (state === wanted) return res.json({ ok: true });
  if (table === "rent_buddy_tag_consents") return sendError(res, "conflict", state === "removed" || state === "auto_removed" ? "This tagging request was withdrawn, so nothing was changed." : "This tagging request was answered meanwhile, so nothing was changed. Look at it again before you decide.");
  const word = state === "resolved" ? "confirmed" : state.replace(/_/g, " ");
  return sendError(res, "conflict", table === "rent_buddy_applications" && state === "pending" ? "This application was changed, or answered and sent again, meanwhile, so nothing was changed. Look at it again before you decide." : table === "rent_buddy_applications" ? `This application is ${word} by now, so nothing was changed. Look at it again before you decide.` : `This report is ${word} by now, so nothing was changed.`);
}

/** In `decline_reason` of a request that the person who asked took back themselves, while nobody had refused it. Only then may they ask again. */
const WITHDRAWN_BY_REQUESTER = "withdrawn_by_requester";

async function withdrawConsent(serviceClient: any, consent: any, by: string): Promise<{ error: { message: string } | null }> {
  const now = new Date().toISOString();
  if (consent.requester_id === by && ["pending", "approved"].includes(consent.consent_status)) {
    const { data, error } = await serviceClient.from("rent_buddy_tag_consents").update({ consent_status: "removed", resolved_at: now, decline_reason: WITHDRAWN_BY_REQUESTER }).eq("id", consent.id).eq("consent_status", consent.consent_status).select("id");
    if (error || affectedRows(data) > 0) return { error };
  }
  // The other person says no with this, so it ends the right to ask again.
  const write = consent.requester_id !== by && consent.decline_reason === WITHDRAWN_BY_REQUESTER
    ? serviceClient.from("rent_buddy_tag_consents").update({ consent_status: "removed", resolved_at: now, decline_reason: null })
    : serviceClient.from("rent_buddy_tag_consents").update({ consent_status: "removed", resolved_at: now });
  return write.eq("id", consent.id);
}

/** Opens a request again that the person who asked had withdrawn. No row: it stands as the other person answered it. */
async function askAgain(serviceClient: any, existing: any, postId: string | null): Promise<{ data: any; error: { message: string } | null }> {
  if (existing.consent_status !== "removed" || existing.decline_reason !== WITHDRAWN_BY_REQUESTER) return { data: null, error: null };
  return serviceClient.from("rent_buddy_tag_consents").update({ consent_status: "pending", decline_reason: null, resolved_at: null, post_id: postId })
    .eq("id", existing.id).eq("consent_status", "removed").eq("decline_reason", WITHDRAWN_BY_REQUESTER).select().maybeSingle();
}

/** The id of the penalty for a flag, always the same: two confirmations at once cannot store two. */
function flagPenaltyId(flagId: string): string {
  const h = createHash("sha256").update(`rent_buddy_policy_flag_confirmed:${flagId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function penaltyOutcome(req: any, flagId: string, done: { ok: boolean; skipReason?: string; err?: unknown }): "recorded" | "failed" | "not_applicable" {
  if (done.ok || done.skipReason === "dedup") return "recorded";
  if (done.skipReason === "flag_off") return "not_applicable";
  req.log?.error?.({ flagId, reason: done.skipReason, err: done.err }, "rent-a-buddy: the penalty for a confirmed flag was not recorded");
  return "failed";
}

/** The page was changed after this administrator had read it, so it was not activated. Another one who activated it is an answer; a rejection or a suspension stands. */
async function answerNotReactivated(res: any, serviceClient: any, buddyId: string) {
  const { data, error } = await serviceClient.from("rent_buddy_profiles").select("status, admin_status, risk_hold").eq("id", buddyId).maybeSingle();
  if (error) return sendError(res, "db_error", error.message);
  if (!data) return res.status(404).json({ error: "not_found" });
  if (data.risk_hold === true) return sendError(res, "conflict", HOLD_NOT_SEEN);
  if (data.status === "active" && data.admin_status === "active") return res.json({ ok: true });
  return sendError(res, "conflict", `This Buddy is ${String(data.status).replace(/_/g, " ")} by now, so nothing was changed. Look at the page again before you decide.`);
}

/** What a review may hold besides its rating, which has an answer of its own. No photos: the form takes none, and the address of one would name its writer on the public page. */
const buddyReviewDetails = (() => {
  const score = z.number().int().min(1).max(5);
  return z.object({
    body: z.string().max(2000).nullish(), safetyScore: score.nullish(), communicationScore: score.nullish(), punctualityScore: score.nullish(),
    categoryRatings: z.record(z.string().max(64), score).refine((r) => Object.keys(r).length <= 20, "Too many ratings.").nullish(),
    photos: z.array(z.unknown()).max(0, "Photos cannot be added to this review.").nullish(),
  });
})();

import { isDeepStrictEqual } from "node:util"; import { allBookingsPaused } from "./rentABuddyRollout.js"; // at the foot: every cited line above keeps its number

const sameList = (a: unknown, b: unknown) => JSON.stringify([...(Array.isArray(a) ? a : [])].sort()) === JSON.stringify([...(Array.isArray(b) ? b : [])].sort());
/** A time after `before`, so that a change is always seen as one. */
export const timeAfter = (...before: (string | null | undefined)[]) => new Date(Math.max(Date.now(), ...before.map((at) => (Date.parse(at ?? "") || 0) + 1))).toISOString();
/** The time of a decision about this person: after every time that is stored with their application and their page, whichever clock wrote it. So the latest of these times always belongs to the last decision. */
export async function decisionTime(client: any, userId: string): Promise<{ at: string; sent: string | null; error: { message: string } | null }> {
  const [app, page] = await Promise.all([
    client.from("rent_buddy_applications").select("reviewed_at, policy_accepted_at, updated_at").eq("user_id", userId).maybeSingle(),
    client.from("rent_buddy_profiles").select("updated_at").eq("user_id", userId).maybeSingle(),
  ]);
  return { at: timeAfter(app.data?.reviewed_at, app.data?.policy_accepted_at, app.data?.updated_at, page.data?.updated_at), sent: app.data?.policy_accepted_at ?? null, error: app.error ?? page.error ?? null };
}

// ── Applications and pages ───────────────────────────────────────────────────

/** Why no approval opens this page, in words for an administrator, or null. "paused" alone is the Buddy's own doing. */
export function pageClosedBy(page: { status?: unknown; admin_status?: unknown; risk_hold?: unknown }): string | null {
  if (page.risk_hold === true) return "on hold after a report";
  if (page.status === "suspended") return page.status;
  if (page.admin_status === "disabled") return "switched off by an administrator";
  return page.status === "paused" ? page.status : null;
}

async function readBuddyPage(client: any, userId: string): Promise<{ row: any | null; error: { message: string } | null }> {
  const { data, error } = await client.from("rent_buddy_profiles").select("id, user_id, city, categories, languages, status, admin_status, risk_hold, updated_at").eq("user_id", userId).maybeSingle();
  return { row: data ?? null, error };
}

/**
 * Makes or opens the page of an approved application, or saves the categories of one that is open. Written only over the page that
 * was read: a suspension, a rejection or a hold that comes in between stands. A page that the Buddy paused stays paused, and gets the
 * categories. `now` is the page when this made the person a Buddy.
 */
async function openBuddyPage(client: any, app: any, categories: string[], first: any | null): Promise<{ error?: { message: string } | null; refusal?: string; now?: any; changed?: boolean; paused?: boolean }> {
  let page = first;
  for (let tries = 0; tries < 5; tries += 1) {
    const now = new Date().toISOString();
    if (!page) {
      const made = await client.from("rent_buddy_profiles").upsert({
        user_id: app.user_id, city: app.city ?? "Unknown", categories, languages: app.languages ?? [], status: "active", admin_status: "active", updated_at: now,
      }, { onConflict: "user_id", ignoreDuplicates: true }).select("id, user_id, city, categories").maybeSingle();
      if (made.error || made.data) return { error: made.error, now: made.data, changed: true };
    } else {
      const closed = pageClosedBy(page), paused = closed === "paused", open = paused || (page.status === "active" && page.admin_status === "active");
      if (closed && !paused) return { refusal: `The application is approved, but the page is ${closed} by now and stays closed. Look at it under Buddies before you decide.` };
      if (tries > 0 && rejectedMeanwhile(first, page)) {
        return { refusal: "The application is approved, but a colleague rejected the page meanwhile, so it stays closed. Look at it under Buddies before you decide." };
      }
      const moved = app.status !== "approved"; // the Buddy applied again: with another city or language as well
      if (open && sameList(page.categories, categories) && (!moved || (page.city === (app.city ?? "Unknown") && sameList(page.languages, app.languages)))) return { changed: false, paused };
      if (open && tries > 0 && !(first && sameList(first.categories, page.categories) && (paused || first.status === page.status))) {
        return { refusal: "The application is approved. A colleague opened the page meanwhile, with other categories, and those stay. Look at it under Buddies before you decide." };
      }
      let write = open && !moved
        ? client.from("rent_buddy_profiles").update({ categories, updated_at: timeAfter(page.updated_at) })
        : client.from("rent_buddy_profiles").update({ city: app.city ?? "Unknown", categories, languages: app.languages ?? [], ...(paused ? {} : { status: "active", admin_status: "active" }), updated_at: timeAfter(page.updated_at) });
      write = write.eq("id", page.id).eq("user_id", app.user_id).eq("status", page.status).neq("risk_hold", true);
      if (page.admin_status) write = write.eq("admin_status", page.admin_status);
      if (page.updated_at) write = write.eq("updated_at", page.updated_at);
      const { data, error } = await write.select("id, user_id, city, categories").maybeSingle();
      if (error || data) return { error, now: paused || page.status === "active" ? null : data, changed: true, paused };
    }
    const again = await readBuddyPage(client, app.user_id);
    if (again.error) return { error: again.error };
    page = again.row;
  }
  return { refusal: "The application is approved, but the page changes at this moment. Please approve it again." };
}

/** Whether a colleague approved the application in between, and gave the page other categories than this administrator chose. */
async function otherCategories(client: any, appId: string, categories: string[] | undefined): Promise<boolean> {
  if (!categories) return false;
  const { data: app } = await client.from("rent_buddy_applications").select("user_id").eq("id", appId).maybeSingle();
  const page = app ? (await readBuddyPage(client, app.user_id)).row : null;
  return page?.status === "active" && !sameList(page.categories, categories);
}

/** Suspend on the Applications screen is Suspend on the page: only that closes it. Null: refused, and answered. */
async function suspendApplicant(client: any, res: any, adminId: string, appId: string): Promise<"done" | "already" | null> {
  const { data: app, error } = await client.from("rent_buddy_applications").select("user_id").eq("id", appId).maybeSingle();
  const page = app ? await readBuddyPage(client, app.user_id) : null, unread = error ?? page?.error;
  if (unread) { sendError(res, "db_error", unread.message); return null; }
  if (!app) { res.status(404).json({ error: "not_found" }); return null; }
  if (!page?.row) { sendError(res, "conflict", "There is no Buddy page for this application yet, so there is nothing to suspend. Reject the application instead."); return null; }
  if (page.row.status === "suspended" && page.row.admin_status === "disabled") return "already";
  const { error: refused } = await client.from("rent_buddy_profiles").update({ admin_status: "disabled", status: "suspended", updated_at: timeAfter(page.row.updated_at) }).eq("id", page.row.id);
  if (refused) { sendError(res, "db_error", refused.message); return null; }
  await client.from("rent_buddy_admin_actions").insert({ admin_id: adminId, target_type: "buddy", target_id: page.row.id, action: "suspended", notes: null });
  await invalidateCompassCache(client, app.user_id as string, "buddy_suspend");
  return "done";
}

/**
 * The application this person has already sent. `same`: this one says the same. `stands`: it waits or is approved, and the page
 * was not rejected since; otherwise it goes to the administrators again. `repeated`: it stands approved, and nothing at all is
 * new, so it is only answered.
 */
async function readOwnApplication(client: any, userId: string, body: any): Promise<{ stored: any | null; page: any | null; same: boolean; stands: boolean; repeated: boolean; error: { message: string } | null }> {
  const { data: stored, error } = await client.from("rent_buddy_applications").select("*").eq("user_id", userId).maybeSingle();
  if (error || !stored) return { stored: null, page: null, same: false, stands: false, repeated: false, error };
  const same = stored.city === body?.city && (stored.country ?? null) === (body?.country ?? null) && (stored.motivation ?? null) === (body?.motivation ?? null)
    && sameList(stored.categories, body?.categories) && sameList(stored.languages, body?.languages) && isDeepStrictEqual(stored.social_links ?? {}, body?.socialLinks ?? {});
  if (!same || stored.status === "rejected") return { stored, page: null, same, stands: false, repeated: false, error: null };
  const { data: page, error: unread } = await client.from("rent_buddy_profiles").select("display_name, bio, hourly_rate_usd, availability_blocks, preferred_meetup_zones, gallery_urls, status").eq("user_id", userId).maybeSingle();
  const approved = stored.status === "approved", stands = approved ? isStanding(page) : page?.status !== "rejected", as = (sent: unknown, has: unknown) => sent == null || isDeepStrictEqual(sent, has);
  const repeated = approved && stands && as(body.displayName, page.display_name) && as(body.bio, page.bio) && as(body.hourlyRateUsd, page.hourly_rate_usd == null ? null : Number(page.hourly_rate_usd))
    && as(body.availability, page.availability_blocks) && as(body.zones, page.preferred_meetup_zones) && (as(body.photos, page.gallery_urls) || (Array.isArray(body.photos) && !body.photos.length));
  return { stored, page, same, stands, repeated, error: unread };
}

function applicationAnswer(application: any, page: any) {
  return {
    application: mapApplication(application, page),
    message: application.status === "approved" ? "Your application is already approved."
      : application.status === "under_review" ? "We already have your application and are looking at it."
      : application.status === "rejected" ? "We have already answered this application."
      : "Application submitted. Our team will review it soon.",
    policyText: POLICY_TEXT,
  };
}

/** The application changed while this one was on its way: decided, or sent a second time. The same one is an answer. */
async function answerAppliedMeanwhile(res: any, client: any, userId: string, body: any) {
  const now = await readOwnApplication(client, userId, body);
  if (now.error) return sendError(res, "db_error", now.error.message);
  if (now.stored && now.same) return res.status(201).json(applicationAnswer(now.stored, now.page));
  return sendError(res, "conflict", "Your application was changed or answered in the meantime, so this one was not saved. Please look at it again before you send it.");
}

export const HOLD_LIFTED = "The hold after a report was lifted with it.";
const HOLD_NOT_SEEN = "This page is on hold after a report, so nothing was changed. Look at it again before you decide.";
/** The hold that this administrator saw is not the one there is. Null: it is. An earlier app does not say what it saw, and lifts no hold: nobody was asked there. */
export function holdNotSeen(seen: unknown, page: any): string | null {
  const hold = page?.risk_hold === true;
  if (hold && typeof seen !== "boolean") return "This page is on hold after a report, so nothing was changed. To lift the hold, use the newest version of the app.";
  if (typeof seen !== "boolean" || seen === hold) return null;
  if (hold) return HOLD_NOT_SEEN;
  return page?.status === "active" && page?.admin_status === "active" ? null : "The hold on this page was lifted meanwhile, so nothing was changed. Look at it again before you decide.";
}

/** With the answer to Reactivate: the page is open, and the person may still not be. */
export async function stillClosedNote(client: any, userId: string): Promise<{ message?: string }> {
  const limits = await getUserLimits(client, userId);
  return limits?.rent_buddy_disabled || limits?.buddy_disabled
    ? { message: "The page is active, but this person is still closed for Rent a Buddy. Set them to Normal in Risk review, or lift their limit." } : {};
}

/** A page that an approval has made, whatever became of it since, short of a rejection. */
const isStanding = (page: any): boolean => !!page && !["pending", "pending_review", "rejected"].includes(page.status);
const namedCategories = (sent: unknown): string[] | null => (Array.isArray(sent) && sent.length > 0 ? sent : null);
/** The state on the administrator's screen is not the one there is. An earlier app does not say what it has seen, and decides as before. */
const seenOtherwise = (seen: unknown, state: string): boolean => typeof seen === "string" && seen !== state;
/** The same for the time of the application: rejected and sent again, it has the status from before. */
const changedSince = (seen: unknown, at: string | null | undefined): boolean => typeof seen === "string" && !!at && Date.parse(seen) !== Date.parse(at);
/** A write over the version that was read. */
const onlyThisVersion = (write: any, row: any) => (row.updated_at ? write.eq("updated_at", row.updated_at) : write);

/** A control for a city without its country. The name may mean a town elsewhere, so it closes, and never opens what is closed for the country or everywhere. */
const onlyCloses = (key: { country_code: string | null; city: string | null }): boolean => key.city !== null && key.country_code === null;
/** With the answer to whoever saved one that says "open": it closes nothing any more, and opens nothing either. */
const opensNothing = (control: any): { message?: string } => (control?.enabled && onlyCloses(control)
  ? { message: "This control opens nothing: without its country a city can only be closed. To open the city, save a control that names the country too." } : {});

// ── The record of a decision ─────────────────────────────────────────────────

const APPROVED_OTHERWISE = "A colleague approved this application meanwhile, with other categories, so nothing was changed. Look at it again before you decide.";
const REJECTED_SINCE = "The application is approved, but the page was rejected, so nothing was changed. If it should be open, use Reactivate under Buddies.";
const REVIEW_DECISIONS = ["review_approved", "review_rejected"];
/**
 * Writes down who decided what. `at` is the time that is stored with the decision: with it the record has the same id each time, so
 * that two presses at once leave one. `among`: the same press again. Then it is only written when the newest of these records is another one.
 */
export async function recordDecision(
  client: any, record: { admin_id: string; target_type: string; target_id: string; action: string; notes: string | null; created_at?: string }, at: string | null | undefined, among?: string[],
): Promise<{ error: { message: string; code?: string } | null }> {
  if (among) {
    const { data, error } = await client.from("rent_buddy_admin_actions").select("action").eq("target_type", record.target_type).eq("target_id", record.target_id)
      .in("action", among).order("created_at", { ascending: false }).limit(1);
    if (error || data?.[0]?.action === record.action) return { error };
  }
  const id = recordId(record, at);
  const { error } = await client.from("rent_buddy_admin_actions").insert({
    ...(id ? { id } : {}), admin_id: record.admin_id, target_type: record.target_type, target_id: record.target_id, action: record.action, notes: record.notes, ...(record.created_at ? { created_at: record.created_at } : {}),
  });
  return { error: error?.code === "23505" ? null : error ?? null };
}
function recordId(record: { target_type: string; target_id: string; action: string }, at: string | null | undefined): string | null {
  const moment = Date.parse(at ?? ""), h = createHash("sha256").update(`rent_buddy_admin_action:${record.target_type}:${record.target_id}:${record.action}:${moment}`).digest("hex");
  return Number.isNaN(moment) ? null : `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
/** Whether the approval that the application has now was carried through: one whose page could not be saved is not on record. Null: it is not approved. To be read before the page. */
const approvalOnRecord = async (client: any, appId: string, app: any) => (app.status === "approved" ? decisionOnRecord(client, appId, app) : null);
async function decisionOnRecord(client: any, appId: string, app: any): Promise<{ found: boolean; at?: string; error: { message: string } | null }> {
  const id = recordId({ target_type: "application", target_id: appId, action: `status_changed_to_${app.status}` }, app.reviewed_at);
  if (!id) return { found: false, error: null };
  const { data, error } = await client.from("rent_buddy_admin_actions").select("id, created_at").eq("id", id).maybeSingle();
  return { found: !!data, at: data?.created_at, error: error ?? null };
}
/** A colleague rejected the page after the approval. One that is still rejected from before it waits for the same press again, which opens it. */
const rejectedSince = (page: any, app: any, onRecord: boolean): boolean => page?.status === "rejected"
  && (onRecord || (page.admin_status === "rejected" && !(Date.parse(page.updated_at) <= Date.parse(app.reviewed_at))));

// ── Reviews ──────────────────────────────────────────────────────────────────

/** `seen` is the state on the administrator's screen. An earlier app does not say it: then a rejected review stays rejected. */
function reviewStands(seen: unknown, state: string, wanted: "approved" | "rejected"): "open" | "already" | "otherwise" {
  if (state === wanted) return "already";
  if (typeof seen === "string") return seen === state ? "open" : "otherwise";
  return wanted === "approved" && state === "rejected" ? "otherwise" : "open";
}
async function answerReviewDecided(res: any, client: any, id: string, wanted: string) {
  const { data, error } = await client.from("rent_buddy_reviews").select("moderation_status").eq("id", id).maybeSingle();
  if (error) return sendError(res, "db_error", error.message);
  if (!data) return res.status(404).json({ error: "not_found" });
  if (data.moderation_status === wanted) return res.json({ ok: true });
  return sendError(res, "conflict", `This review is ${data.moderation_status === "pending_moderation" ? "waiting for a decision" : String(data.moderation_status).replace(/_/g, " ")} by now, so nothing was changed. Look at it again before you decide.`);
}

// ── Limits and the risk status ───────────────────────────────────────────────

/** At the start of `reason` while the block comes from the risk status, and from nothing else. */
const RISK_MARK = "Risk status: suspended";
const markedByRisk = (row: any) => String(row?.reason ?? "").startsWith(RISK_MARK);
const ownReason = (row: any): string | null => (markedByRisk(row) ? String(row.reason).slice(RISK_MARK.length).replace(/^; /, "") : row?.reason) || null;
const readLimits = (client: any, userId: string) => client.from("rent_buddy_user_limits").select("*").eq("user_id", userId).maybeSingle();
const LIMITS_BUSY = { message: "The limits of this person change at this moment. Please try again." };

/** Stores the limits that are named and leaves the others. A block that the risk status set stays marked as such, until somebody names it. */
export async function saveUserLimits(
  client: any, userId: string, limits: Record<string, unknown>, opts: { reason?: string | null; adminId?: string; onlyExisting?: boolean } = {},
): Promise<{ data: any | null; error: { message: string } | null }> {
  const named: Record<string, unknown> = {}; // each limit by its name, so that no other column can be written here
  if (limits.rent_buddy_disabled !== undefined)          named.rent_buddy_disabled          = limits.rent_buddy_disabled;
  if (limits.buddy_disabled !== undefined)               named.buddy_disabled               = limits.buddy_disabled;
  if (limits.traveler_booking_disabled !== undefined)    named.traveler_booking_disabled    = limits.traveler_booking_disabled;
  if (limits.nightlife_disabled !== undefined)           named.nightlife_disabled           = limits.nightlife_disabled;
  if (limits.cash_balance_disabled !== undefined)        named.cash_balance_disabled        = limits.cash_balance_disabled;
  if (limits.max_booking_duration_minutes !== undefined) named.max_booking_duration_minutes = limits.max_booking_duration_minutes;
  if (limits.public_meetup_required !== undefined)       named.public_meetup_required       = limits.public_meetup_required;
  if (limits.full_in_app_payment_required !== undefined) named.full_in_app_payment_required = limits.full_in_app_payment_required;
  if (opts.adminId) named.created_by_admin_id = opts.adminId;
  for (let tries = 0; tries < 5; tries += 1) {
    const { data: row, error: unread } = await readLimits(client, userId);
    if (unread) return { data: null, error: unread };
    if (!row) {
      if (opts.onlyExisting) return { data: null, error: null };
      const made = await client.from("rent_buddy_user_limits").upsert({ ...named, user_id: userId, reason: opts.reason ?? null, updated_at: new Date().toISOString() }, { onConflict: "user_id", ignoreDuplicates: true }).select().maybeSingle();
      if (made.error || made.data) return made;
      continue;
    }
    const own = opts.reason === undefined ? ownReason(row) : opts.reason || null;
    const reason = markedByRisk(row) && named.rent_buddy_disabled === undefined ? [RISK_MARK, own].filter(Boolean).join("; ") : own;
    const { data, error } = await onlyThisRow(client.from("rent_buddy_user_limits").update({ ...named, reason, updated_at: timeAfter(row.updated_at) }), row).select().maybeSingle();
    if (error || data) return { data, error };
  }
  return { data: null, error: LIMITS_BUSY };
}
const onlyThisRow = (write: any, row: any) => (row.updated_at ? write.eq("user_id", row.user_id).eq("updated_at", row.updated_at) : write.eq("user_id", row.user_id));

type RiskAccess = { error: { message: string } | null; closed?: "suspended" | "limit" | "opened" | "until_normal" };
/** The risk status closes Rent a Buddy for this person. A block that an administrator set before stays theirs, and is not lifted with the status. */
async function closeForRisk(client: any, userId: string): Promise<RiskAccess> {
  for (let tries = 0; tries < 5; tries += 1) {
    const { data: row, error: unread } = await readLimits(client, userId);
    if (unread) return { error: unread };
    if (!row) {
      const { data, error } = await client.from("rent_buddy_user_limits").upsert({ user_id: userId, rent_buddy_disabled: true, reason: RISK_MARK, updated_at: new Date().toISOString() }, { onConflict: "user_id", ignoreDuplicates: true }).select("user_id");
      if (error || affectedRows(data) > 0) return error ? { error } : stillSuspended(client, userId);
      continue;
    }
    // Already closed: only touched, so that a Normal which is on its way finds that something came in between.
    const change = row.rent_buddy_disabled ? {} : { rent_buddy_disabled: true, reason: [RISK_MARK, ownReason(row)].filter(Boolean).join("; ") };
    const { data, error } = await onlyThisRow(client.from("rent_buddy_user_limits").update({ ...change, updated_at: timeAfter(row.updated_at) }), row).select("user_id");
    if (error || affectedRows(data) > 0) return error ? { error } : stillSuspended(client, userId);
  }
  return { error: LIMITS_BUSY };
}

/** After the block is stored: whoever set Normal in between did not see it yet, so it is lifted again here. "opened": that happened. */
async function stillSuspended(client: any, userId: string): Promise<RiskAccess> {
  const { data: page, error } = await client.from("rent_buddy_profiles").select("risk_review_status").eq("user_id", userId).maybeSingle();
  if (error || page?.risk_review_status !== "normal") return { error };
  const lifted = await openAfterRisk(client, userId);
  return lifted.error || lifted.closed === "suspended" ? { error: lifted.error } : { error: null, closed: "opened" };
}

/** Under review, Limited and Watch change nothing about the access. "until_normal": the block of a suspension stands. */
async function leftByRisk(client: any, userId: string): Promise<RiskAccess> {
  const { data: row, error } = await readLimits(client, userId);
  return { error, closed: error || !row?.rent_buddy_disabled ? undefined : markedByRisk(row) ? "until_normal" : "limit" };
}

/** Lifts the block that the risk status set, and no other. "suspended": somebody suspended this person meanwhile. "limit": another block stays. */
async function openAfterRisk(client: any, userId: string): Promise<RiskAccess> {
  for (let tries = 0; tries < 5; tries += 1) {
    const { data: row, error: unread } = await readLimits(client, userId);
    if (unread) return { error: unread };
    if (!row?.rent_buddy_disabled) return { error: null };
    if (!markedByRisk(row)) return { error: null, closed: "limit" };
    const { data: page, error } = await client.from("rent_buddy_profiles").select("risk_review_status").eq("user_id", userId).maybeSingle();
    if (error) return { error };
    if (page?.risk_review_status === "suspended" || (!page && tries > 0)) return { error: null, closed: "suspended" };
    const { data, error: refused } = await onlyThisRow(client.from("rent_buddy_user_limits").update({ rent_buddy_disabled: false, reason: ownReason(row), updated_at: timeAfter(row.updated_at) }), row).select("user_id");
    if (refused || affectedRows(data) > 0) return { error: refused };
  }
  return { error: LIMITS_BUSY };
}

/** What still keeps this person out after the risk status was changed. The hold on the page is lifted by Reactivate alone. */
async function stillHeldNote(client: any, userId: string, closed: string | undefined): Promise<string | null> {
  const { row } = await readBuddyPage(client, userId), stopped = row && pageClosedBy(row);
  return [
    stopped && stopped !== "paused" ? `Saved. The Buddy page is still ${stopped}. Use Reactivate under Buddies if it should be open.` : null,
    closed === "until_normal" ? "Rent a Buddy stays off for this person, as it was when they were Suspended. Set them to Normal to switch it on again." : null,
    closed === "limit" ? "A limit that was set separately still keeps this person out of Rent a Buddy." : null,
  ].filter(Boolean).join(" ") || null;
}

// ── City restrictions and support reports ────────────────────────────────────

/** Of several rows for one city and category the newest, as 4482 keeps it; from the same moment the one with more restrictions. */
function lastRestriction(rows: any[]): any | null {
  const strict = (r: any) => Number(!!r.require_public_meetup) + Number(!!r.disable_deposit_cash) + Number(!!r.require_full_in_app);
  return [...rows].sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")) || strict(b) - strict(a) || String(a.id ?? "").localeCompare(String(b.id ?? "")))[0] ?? null;
}

/** One row for a city and category, also for a whole city, whose category is empty and which ON CONFLICT does not find before 4482. */
export async function saveCityRestriction(svc: any, row: {
  city: string; category: string | null; disable_deposit_cash: boolean; require_public_meetup: boolean; require_full_in_app: boolean; reason: string | null; created_by: string;
}): Promise<{ error: { message: string; code?: string } | null }> {
  const change = async () => {
    const write = svc.from("rent_buddy_city_restrictions").update({
      disable_deposit_cash: row.disable_deposit_cash, require_public_meetup: row.require_public_meetup, require_full_in_app: row.require_full_in_app, reason: row.reason, created_by: row.created_by,
    }).eq("city", row.city);
    return (row.category === null ? write.is("category", null) : write.eq("category", row.category)).select("id");
  };
  const changed = await change();
  if (changed.error || affectedRows(changed.data) > 0) return { error: changed.error };
  const { error } = await svc.from("rent_buddy_city_restrictions").insert({
    city: row.city, category: row.category, disable_deposit_cash: row.disable_deposit_cash, require_public_meetup: row.require_public_meetup,
    require_full_in_app: row.require_full_in_app, reason: row.reason, created_by: row.created_by,
  });
  return { error: error?.code === "23505" ? (await change()).error : error }; // a colleague saved the first one at this moment
}

const isClosedReport = (status: unknown) => status === "resolved" || status === "closed";
/** Saves a report over the one the administrator saw. What a colleague did meanwhile stands, and the same save again is an answer. */
async function saveSupportReport(res: any, client: any, id: string, sent: { status?: string; adminNotes?: string | null; seenUpdatedAt: unknown }) {
  const read = () => client.from("rent_buddy_support_reports").select("id, status, admin_notes, updated_at").eq("id", id).maybeSingle();
  const saved = (r: any) => (!sent.status || r.status === sent.status) && (sent.adminNotes === undefined || (sent.adminNotes || null) === (r.admin_notes || null));
  const refuse = (r: any) => sendError(res, "conflict", `This report was changed meanwhile and is ${String(r.status).replace(/_/g, " ")} now, so nothing was saved. Look at it again before you decide.`);
  const { data: report, error: unread } = await read();
  if (unread) return sendError(res, "db_error", unread.message);
  if (!report) return res.status(404).json({ error: "not_found" });
  if (saved(report)) return res.json({ ok: true });
  // An earlier app does not say what it has seen. One whose notes for a closed report leave out what stands there has not seen it.
  if (sent.seenUpdatedAt === null && isClosedReport(report.status) && report.admin_notes && sent.adminNotes !== undefined && !(sent.adminNotes ?? "").includes(report.admin_notes.trim())) return refuse(report);
  const patch: Record<string, unknown> = { updated_at: timeAfter(report.updated_at) };
  if (sent.status) patch.status = sent.status;
  if (sent.adminNotes !== undefined) patch.admin_notes = sent.adminNotes;
  if (sent.status && isClosedReport(sent.status) !== isClosedReport(report.status)) patch.resolved_at = isClosedReport(sent.status) ? patch.updated_at : null;
  let write = client.from("rent_buddy_support_reports").update(patch).eq("id", id).eq("status", report.status);
  const seen = sent.seenUpdatedAt ?? report.updated_at;
  if (seen) write = write.eq("updated_at", seen);
  const { data: stored, error } = await write.select("id");
  if (error) return sendError(res, "db_error", error.message);
  if (affectedRows(stored) > 0) return res.json({ ok: true });
  const { data: now, error: gone } = await read();
  if (gone) return sendError(res, "db_error", gone.message);
  if (!now) return res.status(404).json({ error: "not_found" });
  return saved(now) ? res.json({ ok: true }) : refuse(now);
}

// ── The same tap again ───────────────────────────────────────────────────────

import { isAvailableNow, switchOnAvailableNow, whereAvailableNow } from "../lib/buddyAvailableNow.js"; import { changePackage, isGroupSize, NO_GROUP_SIZE, NO_PARTY_SIZE } from "../lib/buddyPackageEdit.js";

const REPEAT_LOOKS = 10, REPEAT_PAUSE_MS = 100;
/**
 * Whether this person brought the booking to `status` before: the reply was lost and the app asks again, or a button was
 * tapped twice. They get the first answer again, and nothing happens a second time. Everybody else, and everybody after a
 * newer decision, hears where the booking stands.
 *
 * Only the caller could have brought it to a status that is asked for without `events`. For the others the history has to name them.
 * It is written behind the reply of the first request, so that a tap at the same moment may have to look again.
 */
async function doneBefore(db: any, bookingId: string, actorId: string, status: string, ...events: string[]): Promise<boolean> {
  for (let look = 1; look <= REPEAT_LOOKS; look += 1) {
    const { data: now, error } = await db.from("rent_buddy_bookings").select("status, updated_at").eq("id", bookingId).maybeSingle();
    if (error || now?.status !== status) return false;
    if (events.length === 0) return true;
    const { data: lines, error: unread } = await db.from("buddy_booking_events").select("id").eq("booking_id", bookingId).eq("actor_user_id", actorId).in("event", events).limit(1);
    if (unread) return false;
    if ((lines ?? []).length > 0) return true;
    if (!(Date.now() - Date.parse(now.updated_at) < 5_000)) return false;
    await new Promise((ok) => setTimeout(ok, REPEAT_PAUSE_MS));
  }
  return false;
}

/** A Buddy's completion waits for the traveler, and nobody else brings a booking there. `completed` can also come from a confirmation, a dispute or the end of the 24 hours. However a person ended their session, this answers the same. */
function completedBefore(db: any, booking: any, actorId: string): Promise<boolean> {
  if (booking.traveler_id === actorId) return booking.status === "completed" ? doneBefore(db, booking.id, actorId, "completed", "completed", "ended_early") : Promise.resolve(false);
  return booking.status === "completed_pending_traveler_confirmation" ? doneBefore(db, booking.id, actorId, booking.status) : Promise.resolve(false);
}

/** What a cancellation answers, the first time and again. Only the payer hears of the payment. */
async function cancelledAnswer(db: any, booking: any, byTraveler: boolean) {
  const payment = byTraveler ? await cancelledBookingPayment(db, { ...booking, status: "cancelled_by_traveler" }) : null;
  return { ok: true, ...(payment ? { payment } : {}) };
}

/** The open dispute that this person opened for this reason, when it is the one the booking is in. Anything else says only that there is one. */
async function disputeOpenedBy(db: any, bookingId: string, actorId: string, reason: string, notThis?: string | null): Promise<string | null> {
  const { data: now, error } = await db.from("rent_buddy_bookings").select("status").eq("id", bookingId).maybeSingle();
  if (error || now?.status !== "disputed") return null;
  const [rows, moves] = await readDisputeEvidence(db, bookingId);
  if (rows.error || moves.error) return null;
  const known = (rows.data ?? []).filter((d: any) => d.id !== notThis), current = partyDispute(known, moves.data ?? [], "disputed", actorId);
  const mine = known.find((d: any) => d.id === current?.id && d.raised_by === actorId && d.reason === reason && (d.status === "open" || d.status === "reviewing"));
  return mine?.id ?? null;
}

/** Adds a tip once for each operation (4483). Undefined where 4483 is not installed: then it is added as before. */
async function tipOnce(client: any, bookingId: string, travelerId: string, amountUsd: number, note: string | null | undefined, operationId: string): Promise<{ totalTipUsd: number; atomic: boolean; repeated?: "same" | "other_amount" } | null | undefined> {
  const { data, error } = await client.rpc("rb_accumulate_booking_tip_once", { p_booking_id: bookingId, p_traveler_id: travelerId, p_amount_usd: amountUsd, p_note: note ?? null, p_operation: operationId });
  if (error) return ["PGRST202", "42883", "SCHEMA_MISSING"].includes(error.code) ? undefined : null; // no other way for the rest: it may have been added
  const total = Number(data?.total ?? NaN);
  if (!Number.isFinite(total)) return null;
  return { totalTipUsd: total, atomic: true, ...(data.outcome === "already" ? { repeated: "same" as const } : data.outcome === "other_tip" ? { repeated: "other_amount" as const } : {}) };
}

// ── An application is decided in one step (4485) ─────────────────────────────

const NO_CATEGORY = "No category was chosen, so nothing was changed. Open the application and choose at least one category before you approve it.";
const REJECTED_WAITING = "The page was rejected under Buddies, so nothing was changed. If it should be open, use Reactivate under Buddies, and then approve the application.";
const REJECTED_MEANWHILE = "A colleague rejected the page meanwhile, so nothing was changed. Look at it under Buddies before you decide.";
const OPENED_OTHERWISE = "A colleague gave the page other categories meanwhile, so nothing was changed. Look at it under Buddies before you decide.";
const CATEGORIES_UNKNOWN = "This application was approved before, but it is not known for which categories, and the page has other ones than were asked for. Nothing was changed. Look at the page under Buddies: if its categories are right, nothing more is needed, and otherwise set them there.";
const STAYS_REJECTED = "The application is under review. The page was rejected under Buddies and stays rejected. If it should be open, use Reactivate under Buddies.";
const WAS_REJECTED = "The page had been rejected under Buddies. This approval opened it.";
const PAGE_BUSY = "The application or the page changes at this moment, so nothing was changed. Please try again.";

/** Every category was unticked. That never means "all of them", as a request without the field does. A page that is open keeps the ones it has. */
const noneTicked = (sent: unknown, standing: unknown, app: any): boolean => Array.isArray(sent) && sent.length === 0 && !standing && (app.categories ?? []).length > 0;

/** A colleague rejected the page under Buddies. The page itself says so, whatever the application is, until it is opened or the person applies again. Another look at the application leaves it rejected. */
const rejectedUnderBuddies = (page: any): boolean => page?.status === "rejected" && page.admin_status === "rejected";
/** The approval of an application that still waits does not open such a page: whoever gives it may not know of the rejection. An application that was rejected itself can be approved after all, and the answer says what that opened. */
const rejectedWaiting = (page: any, app: any): boolean => !["approved", "rejected"].includes(app.status) && rejectedUnderBuddies(page);
/** With the answer to an approval that left the page open. `before`: the page as it was. */
async function openedNote(client: any, userId: string, before: any): Promise<{ message?: string }> {
  const { message } = await stillClosedNote(client, userId), all = [rejectedUnderBuddies(before) && WAS_REJECTED, message].filter(Boolean);
  return all.length ? { message: all.join(" ") } : {};
}
/**
 * The person applied again, at `at`: that ends the rejection that their page had when the request began (`start`), and no later one. A
 * colleague's rejection of the page that comes meanwhile changes the page, and is left alone. One of the application, whose page was
 * rejected anyway, is only seen on the application, so that is read afterwards: one that comes later still rejects the page itself.
 * When only something else was saved on the page meanwhile, the same rejection still stands, and is ended after all (`tries`).
 */
async function endRejection(client: any, start: any, at: string, tries = 0): Promise<{ message: string } | null> {
  if (start?.status !== "rejected" && !(start?.status === "pending" && start.admin_status === "rejected")) return null; // the second one is what applying again left before it ended the whole rejection
  let write = client.from("rent_buddy_profiles").update({ status: "pending", admin_status: "active", updated_at: at }).eq("id", start.id).eq("status", start.status);
  if (start.updated_at) write = write.eq("updated_at", start.updated_at);
  const { data: ended, error } = await write.select("id");
  if (error) return error;
  const { data: app, error: unread } = await client.from("rent_buddy_applications").select("id, status").eq("user_id", start.user_id).maybeSingle();
  if (!unread && affectedRows(ended) === 0) {
    const { row: page, error: notRead } = await readBuddyPage(client, start.user_id);
    if (notRead || tries > 1 || page?.status !== start.status || page.admin_status !== start.admin_status) return notRead;
    const { data: opened, error: noRecords } = await client.from("rent_buddy_admin_actions").select("id").in("target_id", [start.id, app?.id].filter(Boolean))
      .in("action", ["approved", "reactivated", "unsuspended", "status_changed_to_approved"]).gt("created_at", start.updated_at).limit(1);
    return noRecords || opened.length ? noRecords : endRejection(client, page, timeAfter(at, page.updated_at), tries + 1); // opened and rejected again: that is another rejection
  }
  if (unread || app?.status !== "rejected") return unread;
  return (await client.from("rent_buddy_profiles").update({ status: "rejected", updated_at: timeAfter(at) }).eq("id", start.id).eq("status", "pending")).error;
}
/** A colleague rejected it after this press had found the page as `before`. */
const rejectedMeanwhile = (before: any, page: any): boolean => page?.status === "rejected"
  && (before?.status !== "rejected" || (before.admin_status !== "rejected" && page.admin_status === "rejected"));

/** What 4485 read in one moment. It writes only while all of it is still so. */
type ApplicationState = { application: any; page: any | null; recorded: boolean; notice_version?: number };
/** `late`: the administrator has not seen the decision that is stored. */
type ApplicationPress = { status: string; notes: string | null; categories: unknown; seen: unknown; late: boolean };
/** What a press does: `decide` the application gets the decision, `page` what the page gets, `record` it is a decision of its own. */
type ApplicationStep = { refusal: string; invalid?: boolean } | { refusal?: undefined; decide: boolean; page: Record<string, unknown> | null; record: boolean };

/**
 * The rules, over one state. `before` is the page as this press first found it, when somebody was faster since; undefined at the first try.
 * An approval from before 4485 may be stored without its page or its record. One without its page is finished here, and stays the
 * decision of whoever made it. One without its record may have its categories from an administrator or from an earlier approval:
 * then only an administrator who has seen the approval and names categories changes them.
 */
function applicationStep({ application: app, page, recorded }: ApplicationState, press: ApplicationPress, before: any | null | undefined): ApplicationStep {
  const again = app.status === press.status, unfinished = again && !recorded && !!app.reviewed_at;
  const decide = !again || (!press.late && press.notes !== null && press.notes !== app.review_notes);
  const step = (write: Record<string, unknown> | null, finishes = unfinished) => ({ decide, page: write, record: decide || (!!write && !finishes) });
  if (press.status !== "approved") { // The dashboard reads the page, not the application. Somebody who is a Buddy already stays one.
    const [shown, now] = press.status === "rejected" ? ["pending", "rejected"] : ["rejected", "pending"];
    return step(page?.status === shown && !rejectedUnderBuddies(page) ? { status: now } : null);
  }
  const closed = page ? pageClosedBy(page) : null, paused = closed === "paused";
  if (closed && !paused) return { refusal: `This Buddy's page is ${closed}, so nothing was changed. If it should be open, use Reactivate under Buddies.` };
  const since = again ? rejectedSince(page, app, recorded) : rejectedWaiting(page, app);
  if (since && press.seen !== "approved") return { refusal: again ? REJECTED_SINCE : REJECTED_WAITING };
  if (before !== undefined && rejectedMeanwhile(before, page)) return { refusal: REJECTED_MEANWHILE };

  const standing: string[] | null = again && isStanding(page) ? page.categories ?? [] : null, chosen = namedCategories(press.categories);
  if (noneTicked(press.categories, standing, app)) return { refusal: NO_CATEGORY, invalid: true };
  const categories = chosen ?? standing ?? app.categories ?? [], full = { city: app.city ?? "Unknown", categories, languages: app.languages ?? [] };
  if (standing && unfinished && (chosen ? press.late && !sameList(standing, chosen) : !sameList(standing, app.categories))) return { refusal: CATEGORIES_UNKNOWN };
  if (standing && press.late && !sameList(standing, categories)) return { refusal: APPROVED_OTHERWISE };
  if (!paused && !(page?.status === "active" && page.admin_status === "active")) return step({ ...full, status: "active", admin_status: "active" }, unfinished && !since);
  if (sameList(page.categories, categories) && (again || (page.city === full.city && sameList(page.languages, full.languages)))) return step(null);
  if (before !== undefined && !(before && sameList(before.categories, page.categories) && (paused || before.status === page.status))) return { refusal: OPENED_OTHERWISE };
  return step(again ? { categories } : full, false);
}

/**
 * Whether the decision that an earlier press stored may have been told to nobody, because the answer to that press was lost. Then this
 * press sees to it. Such a decision was put on record when it was made or, where that failed, is from today. Any other is from before
 * the notices: somebody who has been a Buddy for long is not told now that they are one, whatever is noted down about it later.
 */
async function toldNobody(client: any, appId: string, app: any): Promise<boolean> {
  const { at, error } = await decisionOnRecord(client, appId, app);
  return !error && (at ? Date.parse(at) : Date.now()) - Date.parse(app.reviewed_at) < 24 * 3600_000;
}

/** The application is approved, and the page is open. The person is told, if that is news to them, and earns the trust for a new approval once, however often they are approved. */
async function approvalStands(client: any, userId: string, appId: string, isNew: boolean): Promise<void> {
  await tellDecision(client, userId, "approved", appId, { isNew });
  if (isNew) await recordTrustEvent(client, {
    eventId: derivedUuid("rent_buddy_application_approved", appId), dedupWindowHours: 24 * 365 * 100, // always, not only for a day
    userId, eventType: "rent_buddy_application_approved", category: "community_value", delta: 10, severity: "minor", sourceType: "admin", sourceId: appId,
  }).catch((err: unknown) => logger.warn({ err }, "RAB approval: the trust event was not recorded"));
}

/** Decides with rab_decide_application, which stores the decision, the page and the record together, and answers. False: the database does not have it, and nothing was done. */
async function decideInOneStep(res: any, client: any, adminId: string, appId: string, read: any, body: any): Promise<boolean> {
  const press: ApplicationPress = { status: body.status, notes: body.reviewNotes ?? null, categories: body.approvedCategories, seen: body.seenStatus, late: seenOtherwise(body.seenStatus, read.status) };
  let app = read, before: any | null | undefined;
  for (let tries = 0; tries < 5; tries += 1) {
    const now = await callDecision(client, "rab_decide_application", { p_application: appId });
    if (!now) return tries === 0 ? false : deferDecision(res);
    if (now.error) { sendError(res, "db_error", now.error.message); return true; }
    const state = now.data.state as ApplicationState | undefined;
    if (!state) { res.status(404).json({ error: "not_found" }); return true; }
    if (state.application.status !== app.status || Date.parse(state.application.updated_at) !== Date.parse(app.updated_at)) {
      if (state.application.status !== press.status) { await answerDecidedMeanwhile(res, client, "rent_buddy_applications", appId, press.status); return true; }
      if (app.status !== press.status && press.categories == null) press.categories = app.categories; // it was to approve all of them
      press.late = true; // a colleague decided the same at this moment
    }
    app = state.application;
    const step = applicationStep(state, press, before);
    if (step.refusal !== undefined) { sendError(res, step.invalid ? "invalid_payload" : "conflict", step.refusal); return true; }
    if (needsNoticeUpgrade(state, press, step)) return deferDecision(res);
    if (before === undefined) before = state.page;
    const tells = app.status !== press.status || await toldNobody(client, appId, app); // read before anything is written
    if (step.decide || step.page || !state.recorded) {
      const held = await callDecision(client, "rab_decide_application", { p_application: appId, p_seen: state,
        p_decision: { admin_id: adminId, status: press.status, notes: press.notes, decide: step.decide, page: step.page, record: step.record } });
      if (!held) return deferDecision(res);
      if (held.error) { sendError(res, "db_error", held.error.message); return true; }
      if (held.data.outcome !== "stored") continue; // somebody was faster: nothing was written, and it is looked at again
    }
    if (press.status === "rejected") await tellDecision(client, app.user_id, "rejected", appId, { isNew: tells || !!step.page, moved: !!step.page, found: app });
    if (press.status !== "approved") { res.json({ ok: true, ...(press.status === "under_review" && rejectedUnderBuddies(state.page) ? { message: STAYS_REJECTED } : {}) }); return true; }
    const paused = state.page?.status === "paused";
    if (!paused) await approvalStands(client, app.user_id, appId, tells || state.page?.status !== "active");
    res.json({ ok: true, ...(paused ? { message: "The application is approved. This Buddy paused their own page, so it stays closed until they open it again." } : await openedNote(client, app.user_id, state.page)) });
    return true;
  }
  sendError(res, "conflict", PAGE_BUSY);
  return true;
}

function deferDecision(res: Response): true {
  sendPreconditionUnavailable(res, "This change could not be saved during an upgrade. Please try again later.");
  return true;
}

/**
 * Original 4485 restamps an unchanged decision when saving a note. It also dates a
 * missing record at the time of repair, hiding an undelivered notice on retry.
 * The capability travels inside p_seen so a reversal before the write returns
 * "changed" and we check again. Never split one of these writes across requests.
 */
function needsNoticeUpgrade(state: ApplicationState, press: ApplicationPress, step: Extract<ApplicationStep, { decide: boolean }>): boolean {
  if (state.notice_version === 1 || state.application.status !== press.status) return false;
  const repairsPage = press.status !== "under_review" && !state.recorded && !!state.application.reviewed_at && !!step.page?.status;
  return step.decide || repairsPage;
}

import { derivedUuid } from "../services/memory/memoryIdentity.js";
import { callDecision } from "../lib/decisionFunction.js"; // at the foot: every cited line above keeps its number

// ── Changes of a booking that is made ────────────────────────────────────────

/** Why the limits of this account do not allow such a booking, in the words for its owner, or null. */
export function travelerLimitRefusal(limits: any, booking: { category: string; durationH: number; paymentMode: string }): string | null {
  if (limits?.cash_balance_disabled && booking.paymentMode === "deposit_plus_cash") return "Cash balance is unavailable. Full in-app payment is required.";
  if (limits?.full_in_app_payment_required && booking.paymentMode !== "full_in_app") return "Full in-app payment is required for your account.";
  if (limits?.nightlife_disabled && booking.category === "nightlife") return "Nightlife bookings are not available for your account.";
  const longest = limits?.max_booking_duration_minutes;
  return longest && Math.round(booking.durationH * 60) > longest ? `Max booking duration for your account is ${longest} minutes.` : null;
}

/** A number, or a text that is one here too. The database also takes one like "1_0" for 10, which is no number here and passes every comparison with a limit. */
const isNumber = (value: unknown): boolean => Number.isFinite(Number(value));
/** A length as the database stores it, with one decimal. What is compared with a limit and priced is this. 3.05 is a little less in a computer, and 3.1 in the database. */
export const storedHours = (hours: unknown): number => Math.round(Number((Number(hours) * 10).toPrecision(15))) / 10;
export const isLength = (hours: unknown): boolean => isNumber(hours) && storedHours(hours) > 0;
export const NO_LENGTH = "durationH must be a number of hours.";

/** Behind a block nobody writes to the other one through a change or the plan of the day either. The answer is the one of the chat. */
async function mayNotWriteTo(client: any, res: any, booking: any, party: { buddyUserId: string }): Promise<boolean> {
  if (!await isBlockedBetween(client, booking.traveler_id, party.buddyUserId)) return false;
  sendError(res, "forbidden", "You cannot message this user");
  return true;
}

/** What the Buddy is told of a refusal: what is about the place, the service or themselves. The rest is the traveler's own affair. */
const TOLD_TO_THE_BUDDY = new Set(["feature_disabled", "city_not_available", "waitlist_only", "not_open_for_bookings", "internal_testing", "location_unavailable", "category_not_available",
  "group_bookings_unavailable", "nightlife_disabled", "category_not_approved", "nightlife_not_approved", "public_meetup_required", "invalid_location"]);

/**
 * Whether these new terms may be asked for, suggested or accepted, or time or an extra be added. The booking as it would be then has to pass what a booking
 * has to pass when the two agree on one: the page of the Buddy, the limits of both accounts and enforceBookingCreationGates,
 * with the category of its package and of a nightlife extra as well as its own. Where one of them is new, the place that the
 * booking has must be allowed for it too; a change of the day or the length does not ask about that place again.
 * A page that the Buddy paused does not count: that stops new bookings.
 * A change that only makes the booking shorter or cheaper is always possible, and so are declining and cancelling, which do
 * not ask here. Sends the refusal and answers false otherwise. For a change `buddy_unavailable` means a blocked day, and the
 * app advises another day: a Buddy who is closed altogether has another code, and is asked for before the day.
 * `notANumber` is the answer to a length or a price that cannot be compared with anything here.
 */
export async function changeMayBeMade(client: any, res: any, callerId: string, bookingId: string, changes: { field: string; proposed: any }[], notANumber = changeNotPossible("unusable")!): Promise<boolean> {
  const unread = () => { sendPreconditionUnavailable(res, "This change could not be checked. Please try again shortly."); return false; };
  const notNow = () => { res.status(409).json({ error: "booking_party_unavailable", message: "This booking can't be changed at the moment." }); return false; };
  const { data: b, error } = await client.from("rent_buddy_bookings")
    .select("traveler_id, buddy_id, city, country_code, category, package_id, payment_mode, group_size, duration_h, total_usd, notes, rab_meeting_label").eq("id", bookingId).maybeSingle();
  if (error || !b) return unread();
  const asked = (field: string, key = field) => changes.find((c) => c.field === field)?.proposed?.[key];
  if (changes.some(({ field }) => (field === "duration_h" || field === "price_usd") && !isNumber(asked(field)))) { res.status(notANumber.status).json(notANumber.body); return false; }
  const less = ({ field }: { field: string }) => (field === "duration_h" && storedHours(asked(field)) <= Number(b.duration_h)) || (field === "price_usd" && Number(asked(field)) <= Number(b.total_usd));
  if (changes.every(less)) return true;

  const { data: page, error: noPage } = await client.from("rent_buddy_profiles").select("*").eq("id", b.buddy_id).maybeSingle();
  if (noPage) return unread();
  const byBuddy = page?.user_id === callerId;
  if (!isLiveOffer(page && { ...page, status: page.status === "paused" ? "active" : page.status })) {
    if (!byBuddy) return notNow();
    res.status(403).json({ error: "forbidden", message: "Your Buddy profile is not active." });
    return false;
  }
  const limited = { status: 403, body: { error: "access_limited", message: "Rent a Buddy access is limited while your account is under review." } };
  const own = byBuddy ? await getUserLimits(client, callerId) : null;
  if (own?.rent_buddy_disabled || own?.buddy_disabled) { res.status(limited.status).json(limited.body); return false; }

  const packageId = asked("service", "service_id") ?? b.package_id;
  const { data: service, error: noService } = packageId ? await client.from("rent_buddy_packages").select("category").eq("id", packageId).maybeSingle() : { data: null, error: null };
  const added = asked("addons", "ids"), { data: extras, error: noExtras } = added ? await client.from("rent_buddy_addons").select("category").in("id", added) : { data: [], error: null };
  if ((noService && noService.code !== "22P02") || noExtras) return unread(); // what is no package at all is refused where the change is stored
  // The Buddy writes the category of an extra in their own words, so only nightlife counts as one.
  const nightExtra = (extras ?? []).some((e: any) => String(e.category).trim().toLowerCase() === "nightlife");
  const meetupLocation = asked("meeting_place") ?? (asked("service", "service_id") || nightExtra ? placeOf(b) : undefined);

  const limits = await getUserLimits(client, b.traveler_id), durationH = storedHours(asked("duration_h") ?? b.duration_h), paymentMode = b.payment_mode ?? "full_in_app";
  let refused: { status: number; body: any } | null = limits?.rent_buddy_disabled || limits?.traveler_booking_disabled ? limited : null;
  const held = { status: (status: number) => ({ json: (body: any) => { refused = { status, body }; } }) };
  for (const category of new Set<string>([b.category, service?.category ?? b.category, ...(nightExtra ? ["nightlife"] : [])])) {
    const beyond = refused ? null : travelerLimitRefusal(limits, { category, durationH, paymentMode });
    if (beyond) refused = { status: 403, body: { error: "access_limited", message: beyond } };
    if (refused || !await enforceBookingCreationGates({
      sc: client, res: held, userId: b.traveler_id, buddyProfile: page, city: b.city, countryCode: b.country_code ?? deriveServiceCountry(page), category, meetupLocation,
      paymentMode, groupSize: b.group_size, applyKillSwitch: true, applyRollout: true, change: b.category === "layover",
    })) break;
  }
  if (!refused) return true;
  const { status, body } = refused as { status: number; body: any };
  if (body.error === "buddy_unavailable" || (byBuddy && status < 500 && !TOLD_TO_THE_BUDDY.has(body.error))) return notNow();
  res.status(status).json(body);
  return false;
}

import { AGE_CHECK_UNAVAILABLE_MESSAGE, ageOnRecord, isKnownMinor, resolveGateAge, resolveGateAges, type GateAge } from "../lib/gateAge.js";

/**
 * Nobody becomes a Buddy, by their own application or by a decision of staff, who is under 18 by what is on record: the
 * date of birth, or an identity check. Sends the refusal and answers true. An unknown date of birth refuses nobody; staff
 * see that it is not known (`ageOnRecord` of the application). What could not be read refuses, as an outage.
 */
export async function refuseMinorAsBuddy(client: any, res: any, userId: string, told: "them" | "staff"): Promise<boolean> {
  const age = await resolveGateAge(client, userId);
  if (age.state === "unreadable") {
    if (told === "staff") sendError(res, "degraded_unavailable", "This person's age could not be checked, so nothing was changed. Please try again shortly.");
    else res.status(503).json({ error: "age_verification_unavailable", message: AGE_CHECK_UNAVAILABLE_MESSAGE });
    return true;
  }
  if (!isKnownMinor(age)) return false;
  if (told === "staff") res.status(400).json({ error: "applicant_under_age", message: "What is on record says that this person is under 18, so they can't be a Buddy. Nothing was changed." });
  else res.status(403).json({ error: "age_requirement", message: "Only people aged 18 and over can become a Buddy." });
  return true;
}

/**
 * Whether a booking could follow, for a wish that names no Buddy yet: a posted request (`by: "offer"`, which is booked by
 * accepting an offer) or a search for an appointment. It is only stored when one could. The checks, the answers and their
 * order are those of POST /rent-a-buddy/bookings, as far as they can be asked without a Buddy: the identity gate, the
 * emergency stops, the size of the group, access and city, the limits of the account, the country, the age, and the control
 * of the place. Left for the booking itself: what the person can still put right (a verified identity or phone, a missing
 * date of birth) and everything about the Buddy. `requireRentBuddyEnabled` comes before this. Sends the refusal and answers false.
 *
 * The country of a posted request is the one that staff entered for the city, because accepting an offer goes by it too. An
 * appointment has the country of the Buddy, who is not chosen yet: it is refused where no country could open the place.
 */
export async function bookingCouldFollow(client: any, res: any, wish: {
  userId: string; city: unknown; category: unknown; groupSize?: unknown; durationH?: number; by: "offer" | "appointment";
}): Promise<boolean> {
  const { userId, groupSize, durationH = 0, by } = wish, city = typeof wish.city === "string" ? wish.city.trim() : "", category = typeof wish.category === "string" ? wish.category : "";
  const refuse = (status: number, error: string, message: string): false => { res.status(status).json({ error, message }); return false; };
  if (!await requireBookingKyc(client, res, MARKET_DECIDED_LATER)) return false;
  if (await isKillSwitchEngaged(client, "disable_rent_buddy_booking") || await isKillSwitchEngaged(client, "disable_rab_bookings")) {
    res.status(404).json({ error: "feature_disabled", gate: await engagedRabBookingKillSwitch(client), message: "Rent-a-Buddy bookings are temporarily disabled" });
    return false;
  }
  if (groupSize != null && !isGroupSize(groupSize)) { sendError(res, "invalid_payload", NO_PARTY_SIZE); return false; }
  const mayGo = (action: "book" | "offer-accept") => checkRentBuddyAccess({ sc: client, userId, city, category, action, groupSize: groupSize == null ? undefined : Number(groupSize), paymentMode: "full_in_app" });
  const book = await mayGo("book"), offer = by === "offer" && (book.allowed || book.code === "verification_required") ? await mayGo("offer-accept") : book;
  const access = offer.allowed ? book : offer; // nobody is sent to verify an identity while offers are closed anyway
  if (!access.allowed) return refuse(access.httpStatus, access.code, access.message);
  const limits = await getUserLimits(client, userId);
  if (limits?.rent_buddy_disabled || limits?.traveler_booking_disabled) return refuse(403, "access_limited", "Rent a Buddy access is limited while your account is under review.");
  const beyond = travelerLimitRefusal(limits, { category, durationH, paymentMode: "full_in_app" });
  if (beyond) return refuse(403, "access_limited", beyond);

  const { data: rollout, error: noCountry } = city && by === "offer" ? await client.from("rent_buddy_city_rollouts").select("country").eq("city", city).maybeSingle() : { data: null, error: null };
  if (noCountry) { sendLaunchControlsUnavailable(res); return false; }
  const country = deriveServiceCountry(rollout);
  if (country && !await requireBookingKyc(client, res, country)) return false;
  const age = await resolveGateAge(client, userId);
  if (!await refuseKnownMinorTraveler(client, res, userId, age)) return false;

  const { data: rows, error } = await client.from("rent_buddy_launch_controls").select("*");
  if (error || !Array.isArray(rows)) { sendLaunchControlsUnavailable(res); return false; }
  // What the place asks of the meeting point and the payment is still open here. Only a list that can't be read refuses.
  const placeRules = () => enforceCityRestrictions({ sc: client, res, city, category, paymentMode: "full_in_app" });
  if (rows.length === 0) return placeRules();
  const elsewhere = "any other country", countries = country ? [country] : [...new Set<string>([...rows.flatMap((row: any) => row.country_code ?? []), elsewhere])];
  const controls = countries.map((countryCode) => resolveLaunchControlFromRows(rows, { countryCode, city, category })), open = controls.flatMap((control) => control?.enabled ? [control] : []);
  if (open.length === 0) return controls.some((control) => control?.waitlistOnly)
    ? refuse(403, "waitlist_only", "Rent a Buddy bookings for this location are currently waitlist-only. Join the waitlist to be notified when it opens.")
    : refuse(403, "location_unavailable", "Rent a Buddy is not yet available in this location or category.");
  const minAge = Math.min(...open.map((control) => category === "nightlife" ? control.nightlifeMinAge : control.minAge));
  if (age.state === "ok" && age.age !== null && age.age < minAge) return refuse(403, "age_requirement", category === "nightlife"
    ? `Nightlife bookings require you to be at least ${minAge} years old.` : `You must be at least ${minAge} years old to book in this location.`);
  return placeRules();
}

import { onlySuggestable } from "../lib/chosenVisibility.js"; import { readCompassChoices } from "../lib/compassChoices.js"; import { loadCompassDismissedIds } from "../lib/discoveryDismissed.js"; import { keepRecommendations, recommendedBuddy } from "../lib/recommendationChoices.js";
/**
 * Whom of these a page may show although nobody asked for them, as the city page of Discover does: nobody who switched "Show my Buddy profile in
 * recommendations" off, not the reader, and not what the reader hid or sent away in Compass. The number beside them still counts the marketplace, where
 * all of them stay. `null`: something could not be read, and the page has to say that instead of "there is nobody". `viewerId` null: nobody signed in.
 */
async function suggestedTo(client: any, viewerId: string | null, rows: Record<string, unknown>[]): Promise<Record<string, unknown>[] | null> {
  const [mine, sentAway] = await Promise.all([viewerId ? readCompassChoices(client, viewerId) : null, loadCompassDismissedIds(client, viewerId)]);
  if (mine?.ok === false || sentAway.degraded) return null;
  let whole = true; const notRead = () => { whole = false; };
  const others = rows.filter((row) => row.user_id !== viewerId && ![row.id, row.user_id].some((id) => sentAway.ids.has(String(id))));
  const wanted = await keepRecommendations(client, viewerId, others, recommendedBuddy, { choices: mine?.choices, notRead });
  const offered = await onlySuggestable(client, viewerId ?? "", wanted, (row) => ({ type: "buddy", personId: row.user_id as string }), notRead);
  return whole ? offered : null;
}

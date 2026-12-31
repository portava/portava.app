/**
 * Airport / Layover Mode routes
 *
 * All routes gated by 'airport_mode_enabled' feature flag.
 *
 * GET    /api/airport/search                         — resolve airport by IATA, GPS, or city
 * POST   /api/airport/sessions                       — create layover session
 * PATCH  /api/airport/sessions/:id                   — update session
 * GET    /api/airport/sessions/:id/recommendations   — get rated recommendations
 * GET    /api/airport/sessions/:id/safety            — get overall safety rating
 * POST   /api/airport/sessions/:id/compass           — ask a layover Compass question
 * POST   /api/airport/sessions/:id/plan              — create a layover plan (stub)
 * POST   /api/airport/sessions/:id/return-deadline   — set return deadline reminder
 * POST   /api/airport/sessions/:id/telegraph         — send Telegraph layover suggestion
 * GET    /api/airport/sessions/:id/observations      — §10 reconciled traveller reports for this airport
 * POST   /api/airport/sessions/:id/observations      — §10 report a queue / checkpoint / closure
 * GET    /api/airport/pulse                          — Airport Pulse feed
 * DELETE /api/airport/sessions/:id                   — end session (body/query outcome: completed|cancelled, default cancelled)
 *
 * Admin routes under /api/admin/airport:
 *   POST /api/admin/airport/profiles                 — upsert airport profile
 *   PATCH /api/admin/airport/profiles/:id/buffers    — update buffer defaults
 *   GET  /api/admin/airport/profiles                 — list profiles
 *
 * Privacy: exact GPS NEVER in responses. All location info is city-level only.
 */
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireUser, sendError, isAcceptedTripMember, canEditPlan } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import {
  tripKernelClient,
  readCommandEnvelope,
  executeTripCommand,
  sendKernelRejection,
  setTripVersionHeader,
} from "../domain/trips/commands/tripKernel.js";
// Capability gates are read through the SHARED fail-closed helper. This file
// used to define its own `isFlagEnabled` under the same name that failed OPEN
// (`if (error) return true; if (data == null) return true;`) as a dev-env
// convenience — the exact inverse of the shared contract, feeding every gate in
// this router. All five flags it reads (airport_mode_enabled, layover_*,
// airport_pulse_enabled) are seeded and enabled in production, so deleting the
// shadow is behaviour-neutral there and only changes the unhealthy-DB case,
// which now stays closed like every other capability gate in the codebase.
import { isFlagEnabled } from "../lib/featureFlags.js";
import { logger } from "../lib/logger.js";
import { resolveMediaForPosts } from "../lib/postMediaResolve.js";
import { postPlainThreadMessage } from "../lib/threadMessage.js";
import { isPostPublished } from "../lib/postVisibility.js"; import { postTownWithheld } from "../lib/postSchemas.js"; import { withPlaceWords } from "../lib/postPlaceWordRead.js";
import { nameVisibilitySet, presentedName } from "../lib/publicIdentity.js";
import {
  // LAY-FIX: the clock AND the landside gate, in one function every plan surface calls.
  certifiedPlanFit, landsideStatusOf, type LandsideCaution, type LandsideStatus, // (was `planFitTotals` / `planFitVerdict` from LayoverPlanFit — the clock alone)
} from "../services/airport/LayoverConstraints.js";
import {
  resolveByIata,
  resolveByGps,
  resolveByCity,
  searchAirports,
  lookupByIata,
  lookupByGps,
  lookupByCity,
  lookupAirports,
  upsertAirportProfile,
  type AirportProfile,
} from "../services/airport/AirportProfileService.js";
import {
  createSessionWrite,
  updateSession, updateSessionTimes, sameTimes, isMissingFunction,
  endSessionWrite,
  getSession,
  getActiveSession,
  listSessions,
  setShareStatus,
  setReturnReminder,
  expireOldSessions,
  expirySweepDisclosure,
  emitLayoverEvent,
  // §14 crew: the first reader that needs OTHER travellers' sessions, because
  // `shared_return_by` is a minimum over the whole crew. Not an authorization
  // decision — see that function's own comment.
  readSessionsByIds,
  LAYOVER_LIVE_SESSION_STATUSES,
  layoverSessionIsLiveAt, // L-CL02c: the one liveness rule both Compass doors read
  type LayoverSession,
  LAYOVER_RETURNING_READERS_WIDENED,
} from "../services/airport/LayoverSessionService.js";
// §14 / §14.1 Layover Crew. The constraint solver is pure and already existed
// (census L28/L29/L131/L185/L186/L188 were never about the arithmetic); these
// two imports are the storage and the routes that finally give it members.
import {
  certifyCrewPlan,
  unsplitPlan,
  type CrewMember,
} from "../services/airport/LayoverCrewService.js";
import {
  CREW_TTL_MINUTES, activeCrewForUser, crewMembers, createCrew, joinCrew, layoverIsOver, leaveCrew, leaveCrewsOfEndedLayover, leaveHiddenCrews, markedCrews, ownedLastCrew, type MarkedIn,
} from "../services/layover/LayoverCrewStore.js";
// §14 × the block list (census-layover §48): which crews a traveller may be
// OFFERED, whether they may JOIN one, and which crewmates the solver may NAME —
// one module (its Compass crew-tool half, `compassCrewCandidates`, has had no
// caller here since L-CL02d removed the tool loop from this door).
// `readBlockExclusions` scopes the member-card block read to the crew itself.
import {
  blockAdmission,
  crewMeetDecision,
  crewMeetingPointFor,
  openCrewsVisibleTo,
  publishedCrewSolution,
  type CompassCrewMeetGate,
  type CrewMeetFacts,
} from "../services/layover/LayoverCrewVisibility.js";
import { readBlockExclusions } from "../lib/exclusionSet.js"; import { onlySuggestable } from "../lib/chosenVisibility.js"; import { filterCurrentPostAuthors } from "../lib/postAuthorAudience.js";
import { safetyLabel, isNightBandHour, type TravelTimeSource } from "../services/airport/LayoverSafetyEngine.js";
// §10 the traveller observation channel (census L82). The DECISION rules live
// in services/airport/LayoverAirportTruth.ts and are pure; this import is the
// persistence half — the handle derivation, the corpus read and the screened
// write — which is what that module deliberately does not own.
import {
  CROWD_REPORTS_CLOSED_MESSAGE,
  OBSERVATION_RATE_LIMIT,
  TRAVELLER_SUBMITTABLE_FACT_TYPES,
  crowdReportsEnabled,
  isTravellerSubmittableFactType,
  reconcileAirportFact,
  submitTravellerObservation,
} from "../services/layover/LayoverObservationService.js";
import { persistDecision } from "../services/layover/LayoverDecisionStore.js";
// §20's snapshot identity. Imported from the LEDGER rather than re-derived, so
// the id this handler publishes and the id the store writes are one function's
// output and cannot drift into two.
import { snapshotIdFor } from "../services/airport/layoverLedger.js";
import type { ReconciliationOutcome } from "../services/airport/LayoverAirportTruth.js";
// §8's outer envelope edge. Published beside the window because it is the one
// piece of envelope GEOMETRY this tree can certify, and because it is what
// `generateRecommendations` blocks landside cards on — a traveller who loses a
// card to it should be able to read the bound that removed it.
import { safeEnvelope, type RoutedSafeEnvelope } from "../services/airport/LayoverEnvelope.js";
// §24 L265 / §11.1 L99 — whether the reminder a traveller already asked for is
// still pointing at the deadline it was scheduled against. Decided in the §15
// ladder's own module, never here: "how loud" and "is this still worth saying"
// are one decision at a rung.
import { reminderDisposition, returnAlertPolicy } from "../services/airport/LayoverReturnEscalation.js"; import { serverSendsReturnReminders } from "../services/airport/LayoverReturnReminders.js";
import { airportPoint } from "../services/airport/LayoverTravelTime.js";
// The session→airport lookup itself, published by the Layover contract. This
// router had its own copy of the rule until it was collapsed into that one;
// see `resolveAirportForSession` below.
import { resolveSessionAirport, consumerLayoverRecord, consumerLayoverSnapshot } from "../services/airport/LayoverSnapshot.js"; import { upsertCuratedDwell, deleteCuratedDwell, DWELL_SOURCE_CLASSES, DWELL_CONFIDENCE, DWELL_MIN_MINUTES, DWELL_MAX_MINUTES } from "../services/airport/LayoverPlaceDwell.js"; import { declareConstraintsAtCreation, sessionPatchConstraintRefusal } from "./layoverConstraints.js"; import { BAGGAGE_MODES, baggageChargesBags, layoverStateOf } from "../services/airport/LayoverConstraints.js";
// Every feasibility number this file publishes comes from ONE call to
// `certifySessionFeasibility` per request. `assess`, `computeWindow` and
// `adviseLeaving` are deliberately NOT imported here any more: four handlers
// each assembling their own combination of the three is how the census's
// headline defect 2 happened (a buffer from one anchor published beside a
// deadline from another). See services/airport/LayoverFeasibility.ts.
// §6.1 entry permission. `adviseLeaving` cannot observe a border, so the route
// layer resolves the corridor and hands it in as a fact, exactly as it would a
// live condition. Resolved ONCE per request, beside the one certification.
import { resolveLayoverEntry, layoverAirportCountry, type EntryEligibility } from "../services/airport/layoverEntryGate.js";
import {
  certifySessionFeasibility,
  certificationHeader,
  airportIntelligence,
  type LayoverFeasibilityRecord,
  // `LandsideProbe` is deliberately NOT imported any more: census L293c deleted
  // the only probe this file built, and an import kept "for later" is how a
  // fabricated literal finds its way back into a handler.
} from "../services/airport/LayoverFeasibility.js";
import {
  wallTimeToUtc,
  formatLocalTime,
  localDayString,
  localHour,
} from "../services/airport/AirportTime.js";
import { resolveCanonicalLocation } from "../lib/canonicalLocations.js";
import {
  generateRecommendations,
  getRecommendations,
  USER_HIDDEN_RECOMMENDATION_STATUS,
} from "../services/airport/LayoverRecommendationService.js";
import { answerLayoverQuestion } from "../services/airport/LayoverCompassService.js";
// §11's pipeline had no caller outside its own test. This is the caller: a
// traveller's own flight-time edit, normalised into a canonical event and run
// through steps 1-8. See services/airport/LayoverReplanService.ts.
import {
  replanForWindowChange,
  recordReplanDecision,
  candidatesFromStops,
} from "../services/airport/LayoverReplanService.js";
import { notifyLayoverOpportunity } from "../services/airport/LayoverOpportunityNotifier.js";
import {
  evaluateSharingGate, discloseSharingGate,
  publishableUserIds, publishableInGoodStanding, withAccountStanding,
  disclosePresence,
} from "../services/airport/LayoverPrivacyGuard.js"; import { readDisclosure, matchRead, readValue, readDegraded, type LayoverRead } from "../services/layover/layoverRead.js";
// abortToAirport ships now that 2741 is APPLIED TO PRODUCTION (20260908133347),
// which is what makes its 'safe_return_aborted' ledger insert legal.
import {
  safeReturnPosture,
  abortToAirport,
  nextDisruptionState,
  recomputeForDisruption,
  type DisruptionEvent,
  type DisruptionState,
} from "../services/airport/LayoverSafeReturnService.js"; import { crewAbortNoticeRequest, crewAbortNoticeCapability } from "../services/layover/LayoverCrewAbortNotice.js"; // census-layover L144 (§74); same line, so no cited line below moves
// §15.2's state machine had no memory. `handleEvent` reads the prior state from
// `ctx.disruptionStates` (LayoverEventReplanner.ts:884) and nothing has ever
// populated it, so every request restarted at CONNECTION and the first window
// edit after a cancellation published `disruptionState: "DELAYED"` — the API
// telling a traveller whose flight is cancelled that it is merely late. The
// decision ledger is the memory; these four are the read, the write, the
// window-edit correction and the honest recovery posture.
import {
  readDisruptionState,
  recordDisruptionState, moveDepartureAndRecord, type StoredReport,
  disruptionAfterWindowEdit,
  recoveryPosture,
} from "../services/airport/layoverSafeReturnDisruption.js";
import {
  buddySafetyGateFor,
  layoverBuddyDecision,
  filterLayoverCompatible,
  applyBuddyTrustRequirement,
  isLayoverCompatibleBuddy,
} from "../services/airport/LayoverBuddyGate.js";
import { buildOfflineBundle } from "../services/airport/LayoverDegradedService.js";
import {
  shouldSuggestSafeReturn,
  suggestSafeReturn,
} from "../services/airport/LayoverNotificationService.js";
import { createStamp } from "../services/passport/PassportStampService.js";
import { declaredOccurrenceHasHappened } from "../services/memory/occurrenceGate.js";
import { detectIntent } from "../services/telegraphIntent.js";

import { requireAdmin } from "../lib/requireAdmin.js"; import { CAUTION_ZONE_WORDS, cautionZoneColumns, withChosenZoneWord } from "../lib/cautionZones.js"; import { refuseTripActionIfRestricted } from "../lib/tripTrustGate.js";

const router = Router();

// ── Airport profile resolution helper ────────────────────────────────────────
/**
 * "Which airport is this?" has three answers, not two: the profile row, the
 * manual-field fallback when there is no row, and "the table could not be
 * read". Only the first two are an airport.
 */
type AirportResolution =
  | { ok: true; airport: AirportProfile }
  | { ok: false; message: string };

/**
 * Resolves airport profile from session.airportId (real DB row with admin-
 * configured buffers), falling back to a defaults profile built from manual
 * fields. Used by safety, compass, return-deadline, and plan endpoints.
 *
 * ONE IMPLEMENTATION, AND IT IS NOT THIS ONE. The forty lines that used to sit
 * here — bind the `error`, refuse on it, map the row through
 * `airportRowToProfile`, fall back to the manual fields — were a second copy of
 * `services/airport/LayoverSnapshot.ts`'s `resolveSessionAirport`, identical
 * branch for branch and differing only in one log string. A duplicated lookup
 * that decides a hard-return deadline drifts, and the drift is invisible until
 * a traveller is handed the wrong "head back at" time; so the published
 * contract owns the rule and this router is one of its callers. The three
 * answers, the fail-closed posture on an unreadable table, and the `data ==
 * null` fallback are unchanged — `services/airport/__tests__/
 * layoverAirportResolutionParity.test.ts` pins all three against both doors.
 */
async function resolveAirportForSession(sc: any, session: any): Promise<AirportResolution> {
  return resolveSessionAirport(sc, session);
}

/**
 * `resolveAirportForSession` or 503. Every deadline-bearing surface goes
 * through this: a return time computed from default buffers, served without a
 * word, is the one failure mode this route family cannot have.
 */
async function airportOr503(sc: any, res: any, session: any): Promise<AirportProfile | null> {
  const r = await resolveAirportForSession(sc, session);
  if (!r.ok) {
    sendError(res, "degraded_unavailable", "Your airport's timings could not be loaded. Please try again.");
    return null;
  }
  return r.airport;
}

// ── Trip timeline mirror ──────────────────────────────────────────────────────
/**
 * Upsert a single trip_plan_items summary row for a trip-linked session so the
 * layover shows up in the trip timeline / Today / Next Up. Dedupe by
 * (source_type='layover_session', source_id=session.id). Best-effort.
 */
async function writeLayoverIntoTrip( // through mirrorSessionToTrip, at the end of this file
  sc: any,
  client: any,
  session: LayoverSession,
  airport: { city: string; iataCode: string; name: string; timezone: string } | null,
  userId: string, placed = false,
): Promise<void> {
  if (!session.tripId) return;
  try {
    const member = await isAcceptedTripMember(client, session.tripId, userId);
    if (!member) return;
    const city  = airport?.city && airport.city !== "Unknown" ? airport.city : session.manualCity ?? "stopover city";
    const iata  = airport?.iataCode && airport.iataCode !== "UNK" ? airport.iataCode : session.manualIata ?? "";
    const title = iata ? `Layover in ${city} (${iata})` : `Layover in ${city}`;
    const tz    = airport?.timezone ?? "UTC";
    const record: Record<string, unknown> = {
      trip_id:       session.tripId,
      creator_id:    userId,
      title,
      category:      "layover",
      status:        "confirmed",
      source_type:   "layover_session",
      source_id:     session.id,
      day_date:      localDayString(tz, new Date(session.arrivalTime)),
      starts_at:     session.arrivalTime,
      ends_at:       session.departureTime,
      location_name: airport?.name ?? session.manualAirportName ?? null,
      updated_at:    new Date().toISOString(), plan_scope: "solo", // 2770: one person's row in a shared plan, not everybody's
    };
    // This read chooses UPDATE_PLAN vs ADD_PLAN below. supabase-js RESOLVES on
    // a DB error, so an unbound `error` turned an unreadable trip_plan_items
    // into "no mirror row exists" and took the ADD branch — inserting a SECOND
    // "Layover in <city>" row into the trip timeline every time the session was
    // written while the table was unreadable (the mirror has no idempotency key
    // of its own). Skipping the mirror is the recoverable side: the next
    // session write re-runs it.
    const { data: existing, error: existingErr } = await sc
      .from("trip_plan_items")
      .select("id, status")
      .eq("trip_id", session.tripId)
      .eq("source_type", "layover_session")
      .eq("source_id", session.id)
      .is("removed_at", null)
      .maybeSingle();

    if (existingErr) {
      logger.warn(
        { err: existingErr, sessionId: session.id, tripId: session.tripId },
        "layover trip mirror: existing-row lookup failed — skipping the mirror rather than risking a duplicate timeline row",
      );
      return;
    }
    if (planStatusTransitionRefused((existing as any)?.status, "confirmed")) return; const asItWas = existing ? {} : await asItWasInThisTrip(sc, session, userId, placed); if (!asItWas) return; // the traveller finished this item in the plan themselves: §3.3 draws no arrow back, on either path
    // Trip Kernel path (§4.1 UPDATE_PLAN when the mirror row exists, ADD_PLAN
    // when it does not; capability crew — isAcceptedTripMember above). No
    // request envelope here (this is a side effect of a session write), so the
    // key is fresh per call: the mirror is not idempotent today either. The
    // UPDATE_PLAN patch names the eight columns the direct update rewrites
    // besides its identity columns (trip_id / creator_id / source_type /
    // source_id are the lookup keys and cannot differ); updated_at rides in the
    // payload. override_conflicts (2795, §7.2): a layover is a fact about where
    // one person is, not a proposal, so a confirmed stay, a crew-mate's layover
    // or a commitment across the same hours never refuses it. Off => direct.
    const kernel = await tripKernelClient(sc);
    if (kernel) {
      const r = await executeTripCommand(kernel, {
        commandId: randomUUID(),
        tripId: session.tripId,
        actorUserId: userId,
        expectedTripVersion: null,
        idempotencyKey: randomUUID(),
        type: (existing as any)?.id ? "UPDATE_PLAN" : "ADD_PLAN",
        payload: (existing as any)?.id
          ? {
              item_id: (existing as any).id, override_conflicts: true,
              patch: {
                title, category: "layover", status: "confirmed", plan_scope: "solo",
                day_date: record.day_date, starts_at: record.starts_at, ends_at: record.ends_at,
                location_name: record.location_name,
              },
              updated_at: record.updated_at,
            }
          : {
              title, category: "layover", status: "confirmed", plan_scope: "solo", override_conflicts: true,
              source_type: "layover_session", source_id: session.id,
              day_date: record.day_date, starts_at: record.starts_at, ends_at: record.ends_at,
              location_name: record.location_name,
              location_is_private: true, ...asItWas,
            },
      });
      if (!r.ok) logger.warn({ reason: r.reason, sessionId: session.id, tripId: session.tripId }, "layover trip mirror refused by the trip kernel");
      return;
    }

    if ((existing as any)?.id) {
      // Flag-off twin of UPDATE_PLAN above; the direct write is writeMirrorRow's, at the end of this file.
      await writeMirrorRow(sc, (existing as any).id, record, { sessionId: session.id, tripId: session.tripId });
    } else {
      // trip-kernel:legacy-path — flag-off twin of ADD_PLAN above, stating the same location_is_private (the table's own default).
      const { error } = await sc.from("trip_plan_items").insert({ ...record, location_is_private: true,
        ...("privacy_scope" in asItWas ? { privacy_scope: asItWas.privacy_scope, visibility: asItWas.visibility } : {}),
        ...("notes" in asItWas ? { notes: asItWas.notes, lock_type: asItWas.lock_type, sort_order: asItWas.sort_order } : {}),
      });
      if (error) logger.warn({ err: error, sessionId: session.id, tripId: session.tripId }, "layover trip mirror: the timeline row was not added");
    }
  } catch (err) {
    logger.warn({ err, sessionId: session.id, tripId: session.tripId }, "layover trip mirror write threw — the timeline row was not written");
  }
}

// ── Schemas ───────────────────────────────────────────────────────────────────

const searchSchema = z.object({
  iata:  z.string().max(4).optional(),
  lat:   z.coerce.number().min(-90).max(90).optional(),
  lng:   z.coerce.number().min(-180).max(180).optional(),
  city:  z.string().max(100).optional(),
  q:     z.string().max(100).optional(),
});

const WALL_TIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/;

const createSessionSchema = z.object({
  airportId:           z.string().uuid().optional().nullable(),
  /** Preferred airport reference: IATA code from the airport picker. */
  iata:                z.string().min(2).max(4).optional().nullable(),
  tripId:              z.string().uuid().optional().nullable(),
  /** UTC instants (legacy path). Optional when *Local wall times are sent. */
  arrivalTime:         z.string().datetime().optional(),
  departureTime:       z.string().datetime().optional(),
  boardingTime:        z.string().datetime().optional().nullable(),
  /** Airport-local wall times ("YYYY-MM-DDTHH:mm") — converted server-side. */
  arrivalLocal:        z.string().regex(WALL_TIME_RE).optional().nullable(),
  departureLocal:      z.string().regex(WALL_TIME_RE).optional().nullable(),
  boardingLocal:       z.string().regex(WALL_TIME_RE).optional().nullable(),
  flightType:          z.enum(["domestic", "international"]).optional().default("domestic"),
  immigrationRequired: z.boolean().optional().default(false),
  checkedBags:         z.boolean().optional().default(false), /** §4 the declared constraint set (census L22/L35) — see routes/layoverConstraints.ts. A `baggageMode` wins over `checkedBags`. */ baggageMode: z.enum(BAGGAGE_MODES).optional(), recheckRequired: z.boolean().nullable().optional(), airportChangeRequired: z.boolean().nullable().optional(),
  loungeAccess:        z.boolean().optional().default(false),
  wantsToLeave:        z.boolean().optional().default(true),
  comfortLevel:        z.enum(["safe_only", "moderate", "adventurous"]).optional().default("moderate"),
  vibeChips:           z.array(z.string().max(30)).max(10).optional().default([]),
  manualAirportName:   z.string().max(200).optional().nullable(),
  manualCity:          z.string().max(100).optional().nullable(),
  manualCountry:       z.string().max(100).optional().nullable(),
  manualIata:          z.string().max(4).optional().nullable(),
});

const updateSessionSchema = createSessionSchema.partial().omit({ arrivalTime: true, departureTime: true }).extend({
  arrivalTime:   z.string().datetime().optional(),
  departureTime: z.string().datetime().optional(),
});

const compassSchema = z.object({
  question: z.string().min(1).max(500),
});

const returnDeadlineSchema = z.object({
  minutesBefore: z.number().int().min(5).max(120).optional().default(30),
});

/**
 * §15.2 disruption input.
 *
 * `delayMinutes` is the TOTAL delay against the original schedule, not the slip
 * since the last report — that is what `nextDisruptionState` reads, and a
 * client sending increments would silently escalate a 90-minute delay into a
 * SEVERE_DELAY on its second report. When the caller sends a new departure and
 * no `delayMinutes`, the server derives the total itself from the ledger
 * baseline, which is the shape that cannot be got wrong from outside.
 *
 * The new departure is accepted as an airport-local wall time as well as a UTC
 * instant, because everything else on this surface is (`*Local` on POST/PATCH)
 * and a traveller reading a departure board is reading local time.
 */
const disruptionSchema = z
  .object({
    kind: z.enum(["delay", "cancellation", "rebooking_offered", "rebooking_confirmed", "on_time"]),
    delayMinutes: z.number().int().min(0).max(72 * 60).optional(),
    newDepartureTime: z.string().datetime().optional(),
    newDepartureLocal: z.string().min(1).max(40).optional(),
    newBoardingTime: z.string().datetime().nullish(),
    newBoardingLocal: z.string().min(1).max(40).optional(),
  })
  .refine((v) => !(v.newDepartureTime && v.newDepartureLocal), {
    message: "Send newDepartureTime or newDepartureLocal, not both",
  })
  .refine((v) => !(v.newBoardingTime && v.newBoardingLocal), {
    message: "Send newBoardingTime or newBoardingLocal, not both",
  })
  .refine((v) => v.kind !== "delay" || v.delayMinutes !== undefined || v.newDepartureTime !== undefined || v.newDepartureLocal !== undefined, {
    message: "A delay needs delayMinutes (total against the original schedule) or a new departure time",
  });

const telegraphLayoverSchema = z.object({
  message: z.string().min(1).max(600), /** One composed question. The same one again is not a second message. */ clientId: z.unknown().optional(),
});

const adminProfileSchema = z.object({
  iataCode:               z.string().min(2).max(4).toUpperCase(),
  name:                   z.string().max(200),
  city:                   z.string().max(100),
  country:                z.string().max(100),
  countryCode:            z.string().max(3),
  timezone:               z.string().max(50).optional(),
  lat:                    z.number().min(-90).max(90),
  lng:                    z.number().min(-180).max(180),
  domesticBufferMin:      z.number().int().min(30).max(240).optional(),
  domesticBufferMax:      z.number().int().min(30).max(240).optional(),
  internationalBufferMin: z.number().int().min(60).max(360).optional(),
  internationalBufferMax: z.number().int().min(60).max(360).optional(),
  immigrationExtraMin:    z.number().int().min(0).max(120).optional(),
  checkedBagsExtraMin:    z.number().int().min(0).max(60).optional(),
  trafficExtraMin:        z.number().int().min(0).max(60).optional(),
  verified:               z.boolean().optional(),
});

// ── GET /api/airport/search ───────────────────────────────────────────────────

router.get("/airport/search", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    res.json({ airports: [], featureEnabled: false });
    return;
  }

  const parsed = searchSchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid query");
    return;
  }
  const { iata, lat, lng, city, q } = parsed.data;

  // census L294/C2. The lookups answer a RECORD now, so an unreadable
  // `airport_profiles` is distinguishable from an airport this product has
  // never curated. Both still serve the static dataset — taking the picker away
  // would cost more than a label — but only one of them is a fault, and the
  // buffers a degraded answer carries are generic constants rather than the
  // curated figures this airport actually has.
  let results: AirportProfile[] = [];
  let degraded = false;
  let degradedReasons: string[] = [];
  if (q) {
    const r = await lookupAirports(sc, q);
    results = matchRead(r, { read: (v) => v.airports, degraded: (f) => f.airports }); ({ degraded, degradedReasons } = readDisclosure(r)); // census L294: the static fallback is served KNOWINGLY, and disclosed
  } else if (iata) {
    const r = await lookupByIata(sc, iata);
    const a = matchRead(r, { read: (v) => v.airport, degraded: (f) => f.airport }); results = a ? [a] : []; ({ degraded, degradedReasons } = readDisclosure(r)); // census L294: the static fallback is served KNOWINGLY, and disclosed
  } else if (lat != null && lng != null) {
    const r = await lookupByGps(sc, lat, lng);
    const a = matchRead(r, { read: (v) => v.airport, degraded: (f) => f.airport }); results = a ? [a] : []; ({ degraded, degradedReasons } = readDisclosure(r)); // census L294: the static fallback is served KNOWINGLY, and disclosed
  } else if (city) {
    const r = await lookupByCity(sc, city);
    const a = matchRead(r, { read: (v) => v.airport, degraded: (f) => f.airport }); results = a ? [a] : []; ({ degraded, degradedReasons } = readDisclosure(r)); // census L294: the static fallback is served KNOWINGLY, and disclosed
  }

  res.json({ airports: results, featureEnabled: true, degraded, degradedReasons });
});

// ── POST /api/airport/sessions ────────────────────────────────────────────────

router.post("/airport/sessions", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    sendError(res, "feature_disabled", "Airport / Layover Mode is not yet enabled");
    return;
  }

  const parsed = createSessionSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const p = parsed.data; { const foreign = await foreignTripRefusal(sc, p.tripId, user.id); if (foreign) { sendError(res, foreign.code, foreign.message); return; } } // census-layover §85 (audit A2): a session names only a trip its owner is an accepted member of

  // ── Resolve the airport up front (picker IATA, explicit id, or manual) ──────
  let airport: Awaited<ReturnType<typeof resolveByIata>> = null;
  if (p.airportId) {
    const resolved = await resolveAirportForSession(sc, { airportId: p.airportId });
    // Refuse rather than create the session anyway. A session created while
    // `airport_profiles` was unreadable is stored with airport_id = null, and
    // EVERY later hard-return time for it is computed from the generic buffer
    // defaults — permanently, long after the database recovers. The transient
    // failure would have been baked into the row.
    if (!resolved.ok) {
      sendError(res, "degraded_unavailable", "Airport details could not be loaded. Please try again.");
      return;
    }
    airport = resolved.airport.iataCode === "UNK" ? null : resolved.airport;
  }
  // census L294/C2 — THE SAME REFUSAL THE `airportId` BRANCH ABOVE ALREADY
  // MAKES, now made on the other two. `lookupBy*` degrades ONLY when the table
  // could not be read; an airport that is genuinely not curated reads cleanly,
  // answers from the static set, and still creates the session (the §22 L0
  // tier, which is a designed state and must not become a refusal). What is
  // refused is creating a layover whose generic default buffers came from an
  // outage — `upsertAirportProfile` below WRITES those defaults into
  // `airport_profiles` and links the session to them, so the transient failure
  // would otherwise be permanent for that traveller's whole layover.
  if (!airport && (p.iata ?? p.manualIata)) {
    const looked = await lookupByIata(sc, (p.iata ?? p.manualIata)!);
    if (looked.kind === "degraded") {
      sendError(res, "degraded_unavailable", "Airport details could not be loaded. Please try again.");
      return;
    }
    airport = looked.value.airport;
  }
  if (!airport && p.manualCity) {
    const looked = await lookupByCity(sc, p.manualCity);
    if (looked.kind === "degraded") {
      sendError(res, "degraded_unavailable", "Airport details could not be loaded. Please try again.");
      return;
    }
    airport = looked.value.airport;
  }

  // Ensure a DB profile row exists so the session can reference it (static and
  // fallback resolutions carry id=null). Best-effort: manual_* fields remain.
  if (airport && !airport.id) {
    const up = await upsertAirportProfile(sc, user.id, airport as any);
    if (up.ok && up.id) airport = { ...airport, id: up.id };
  }

  // ── Times: prefer airport-local wall times, converted in the airport's tz ───
  // Wall times without a resolved airport would silently be converted as UTC
  // and shift every downstream hard-return computation by hours — reject.
  if ((p.arrivalLocal || p.departureLocal || p.boardingLocal) && !airport) {
    sendError(res, "invalid_payload", "Pick an airport (or pass its IATA code) to use local wall times — the timezone must be known");
    return;
  }
  const tz = airport?.timezone ?? "UTC";
  let arrivalIso   = p.arrivalTime   ?? null;
  let departureIso = p.departureTime ?? null;
  let boardingIso  = p.boardingTime  ?? null;
  if (p.arrivalLocal) {
    const d = wallTimeToUtc(tz, p.arrivalLocal);
    if (!d) { sendError(res, "invalid_payload", "arrivalLocal is not a valid local time"); return; }
    arrivalIso = d.toISOString();
  }
  if (p.departureLocal) {
    const d = wallTimeToUtc(tz, p.departureLocal);
    if (!d) { sendError(res, "invalid_payload", "departureLocal is not a valid local time"); return; }
    departureIso = d.toISOString();
  }
  if (p.boardingLocal) {
    const d = wallTimeToUtc(tz, p.boardingLocal);
    if (!d) { sendError(res, "invalid_payload", "boardingLocal is not a valid local time"); return; }
    boardingIso = d.toISOString();
  }

  if (!arrivalIso || !departureIso) {
    sendError(res, "invalid_payload", "Arrival and departure times are required");
    return;
  }
  const arrivalMs   = new Date(arrivalIso).getTime();
  const departureMs = new Date(departureIso).getTime();
  if (departureMs <= arrivalMs) {
    sendError(res, "invalid_payload", "Departure must be after arrival");
    return;
  }
  if (departureMs <= Date.now()) {
    sendError(res, "invalid_payload", "This layover has already departed — set a departure time in the future");
    return;
  }
  if (departureMs - arrivalMs > 48 * 3_600_000) {
    sendError(res, "invalid_payload", "A layover window cannot exceed 48 hours");
    return;
  }
  if (boardingIso) {
    const boardingMs = new Date(boardingIso).getTime();
    if (boardingMs <= arrivalMs || boardingMs > departureMs) {
      sendError(res, "invalid_payload", "Boarding time must fall between arrival and departure");
      return;
    }
  }

  // ── Universal location bridge: canonical city row (best-effort) ─────────────
  let canonicalCityId: string | null = null;
  if (airport && airport.city && airport.city !== "Unknown") {
    try {
      const r = await resolveCanonicalLocation(sc, {
        id:          `layover-city/${airport.iataCode}`,
        type:        "city",
        name:        airport.city,
        country:     airport.country,
        countryCode: airport.countryCode,
        lat:         airport.lat,
        lng:         airport.lng,
      }, { curatedPosition: true }); // the airport dataset's, not a traveller's
      canonicalCityId = r.canonicalId ?? null;
    } catch (err) {
      // L294/C2. A missing canonical city costs city-level grouping, not the
      // session; logged so the loss is attributable.
      logger.warn({ err, city: airport?.city }, "layover canonical city resolution threw — session created without a canonical city");
    }
  }

  const created = await createSessionWrite(sc, {
    userId:              user.id,
    airportId:           airport?.id ?? null,
    tripId:              p.tripId ?? null,
    arrivalTime:         arrivalIso,
    departureTime:       departureIso,
    boardingTime:        boardingIso,
    flightType:          p.flightType,
    immigrationRequired: p.immigrationRequired,
    checkedBags:         p.baggageMode ? baggageChargesBags(p.baggageMode) : p.checkedBags, // L35: UNKNOWN is stored as the CAUTIOUS boolean, never as "no bags"
    loungeAccess:        p.loungeAccess,
    wantsToLeave:        p.wantsToLeave,
    comfortLevel:        p.comfortLevel,
    vibeChips:           p.vibeChips,
    manualAirportName:   p.manualAirportName ?? airport?.name ?? null,
    manualCity:          p.manualCity ?? airport?.city ?? null,
    manualCountry:       p.manualCountry ?? airport?.country ?? null,
    manualIata:          p.manualIata ?? airport?.iataCode ?? null,
    canonicalCityId, stated: { baggageMode: p.baggageMode, recheckRequired: p.recheckRequired, airportChangeRequired: p.airportChangeRequired, checkedBags: p.baggageMode ? baggageChargesBags(p.baggageMode) : p.checkedBags },
  });
  // L294/C2: a refused INSERT and "the insert matched nothing" are different
  // answers, and only the second is the caller's fault. A database that could
  // not take the write is retryable, so say so.
  if (!created.ok) {
    sendError(res, "degraded_unavailable", "Your layover could not be started. Please try again.");
    return;
  }
  const session = created.session;
  if (!session) {
    sendError(res, "db_error", "Failed to create layover session", { exposeDetail: true });
    return;
  }

  // Suggest Safe Return if context is risky — night check in the airport's tz.
  const localArrivalHour = localHour(tz, new Date(arrivalIso));
  const isNight = isNightBandHour(localArrivalHour); // the engine's one night band
  const { suggest, reasons } = shouldSuggestSafeReturn(session, {
    isNightLayover:    isNight,
    isLeavingAirport:  session.wantsToLeave,
    isNewCountry:      false, // would check profiles.home_country vs airport.country
  });
  if (suggest && !created.existed) {
    await suggestSafeReturn(sc, session, reasons);
  }

  // NO PASSPORT SEAM HERE (census L19, L162).
  //
  // This handler used to mint a durable `passport_stamps` row the instant a
  // traveller typed two flight times into a form — for a city they had not been
  // to, before anything had been completed, with no election of any kind and no
  // path that ever removed it. §3's requirement is *"post-session durable
  // artifacts IF THE USER CHOOSES"* and §17's is *"durable only when the user
  // elects Passport/Memory behaviour"*; a stamp at creation is neither half.
  //
  // The seam now lives on `DELETE /airport/sessions/:id`, where there is an
  // outcome to be post- and an election to be made. Deleting it here is a
  // REDUCTION a reviewer should see coming: a traveller who starts a layover
  // and never closes it out now gets no stamp at all, where before they got one
  // for turning up.
  //
  // AND IT IS ALSO GATED ON OCCURRENCE, which is not the same requirement and
  // was very nearly lost in the merge that produced this file. A sibling lane
  // fixed this seam from the Memories side, by keeping the stamp here and
  // refusing when the declared ARRIVAL was still in the future (§1: *"planned,
  // saved, or nearby must never be represented as experienced without
  // occurrence evidence or user confirmation"*). Moving the seam to
  // end-of-session answers §3 and §17 but does NOT answer §1 by itself:
  // `endSession` is not temporal, so "completed" is a claim the caller makes,
  // not something that happened. Both requirements are now enforced together,
  // at the one site — see the FOUR TERMS on `writeElectedLayoverStamp`.

  // Trip timeline mirror (best-effort)
  await mirrorSessionToTrip(sc, auth.client, session, airport, user.id);

  res.status(created.existed ? 200 : 201).json({ ok: true, session, ...(created.existed ? { existed: true } : {}), safeReturnSuggested: suggest, safeReturnReasons: reasons, ...(await declareConstraintsAtCreation(sc, session, p, created.existed)) });
});

// ── PATCH /api/airport/sessions/:id ──────────────────────────────────────────

router.patch("/airport/sessions/:id", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const parsed = updateSessionSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  // The window is validated as a WHOLE against the session it edits. This
  // route used to hand the patch straight to updateSession: departure before
  // arrival, boarding outside the window and a 3-day layover were all
  // accepted (POST refuses every one), and the *Local wall-time fields the
  // schema accepts were silently dropped, so an edit sent in airport-local
  // time changed nothing and reported ok.
  const currentRead = await getSession(sc, req.params.id, user.id);
  if (!currentRead.ok) {
    sendError(res, "degraded_unavailable", "Your layover could not be loaded. Please try again.");
    return;
  }
  const current = currentRead.session;
  if (!current || current.status !== "active") {
    sendError(res, "not_found", "Session not found or already closed");
    return;
  }
  const p = parsed.data; { const refusal = sessionPatchConstraintRefusal(p, current); if (refusal) { sendError(res, "invalid_payload", refusal); return; } } { const foreign = await foreignTripRefusal(sc, (p as { tripId?: string | null }).tripId, user.id); if (foreign) { sendError(res, foreign.code, foreign.message); return; } } // L172: constraints are edited on their own route, never accepted here and dropped; census-layover §85 (audit A2): a session names only a trip its owner is an accepted member of
  const patch: Parameters<typeof updateSession>[3] = { ...p };
  delete (patch as any).arrivalLocal;
  delete (patch as any).departureLocal;
  delete (patch as any).boardingLocal;
  delete (patch as any).iata;

  if (p.arrivalLocal || p.departureLocal || p.boardingLocal) {
    const tzAirport = await airportOr503(sc, res, current);
    if (!tzAirport) return;
    if (tzAirport.iataCode === "UNK") {
      sendError(res, "invalid_payload", "This session has no resolved airport — send UTC instants, not local wall times");
      return;
    }
    const tz = tzAirport.timezone;
    if (p.arrivalLocal) {
      const d = wallTimeToUtc(tz, p.arrivalLocal);
      if (!d) { sendError(res, "invalid_payload", "arrivalLocal is not a valid local time"); return; }
      patch.arrivalTime = d.toISOString();
    }
    if (p.departureLocal) {
      const d = wallTimeToUtc(tz, p.departureLocal);
      if (!d) { sendError(res, "invalid_payload", "departureLocal is not a valid local time"); return; }
      patch.departureTime = d.toISOString();
    }
    if (p.boardingLocal) {
      const d = wallTimeToUtc(tz, p.boardingLocal);
      if (!d) { sendError(res, "invalid_payload", "boardingLocal is not a valid local time"); return; }
      patch.boardingTime = d.toISOString();
    }
  }

  const arrivalMs   = new Date(patch.arrivalTime   ?? current.arrivalTime).getTime();
  const departureMs = new Date(patch.departureTime ?? current.departureTime).getTime();
  const boardingIso = patch.boardingTime === undefined ? current.boardingTime : patch.boardingTime;
  if (departureMs <= arrivalMs) {
    sendError(res, "invalid_payload", "Departure must be after arrival"); return;
  }
  if (departureMs <= Date.now()) {
    sendError(res, "invalid_payload", "This layover has already departed — set a departure time in the future"); return;
  }
  if (departureMs - arrivalMs > 48 * 3_600_000) {
    sendError(res, "invalid_payload", "A layover window cannot exceed 48 hours"); return;
  }
  if (boardingIso) {
    const boardingMs = new Date(boardingIso).getTime();
    if (boardingMs <= arrivalMs || boardingMs > departureMs) {
      sendError(res, "invalid_payload", "Boarding time must fall between arrival and departure"); return;
    }
  }

  const edited = await updateSessionTimes(sc, current, user.id, patch);
  // L294/C2. "Session not found or already closed" is a claim about the row.
  // A write the database refused teaches the server nothing about the row, so
  // it may not make that claim — 503 retryable, not 404.
  if (!edited.ok) {
    sendError(res, "degraded_unavailable", "Your layover could not be updated. Please try again.");
    return;
  } if (edited.refusal) { sendError(res, "invalid_payload", edited.refusal); return; }
  const session = edited.session;
  if (!session) {
    sendError(res, "not_found", "Session not found or already closed");
    return;
  }
  if (edited.before.tripId && edited.before.tripId !== session.tripId) await retireLayoverMirror(sc, session.id, edited.before.tripId, user.id, "moved"); // it is no longer in the trip it was in
  // Keep the trip timeline mirror in sync with the updated window.
  // The session update already committed. An unreadable airport profile here
  // skips the timeline mirror rather than failing the edit the traveller just
  // made; the next session write re-runs the mirror (see mirrorSessionToTrip).
  const airportForMirror = await resolveAirportForSession(sc, session);
  if (airportForMirror.ok) {
    await mirrorSessionToTrip(
      sc, auth.client, session,
      airportForMirror.airport.iataCode === "UNK" ? null : airportForMirror.airport,
      user.id, edited.before.tripId !== session.tripId,
    );
  } else {
    logger.warn({ sessionId: session.id }, "layover trip mirror skipped — airport profile unreadable");
  }

  // §11.1, driven by the one event producer that exists on this tree: the
  // traveller. An edit that moved the window IS `flight.arrival_delayed` or
  // `flight.departure_delayed`, and the replanner decides what changed rather
  // than the client re-deriving it from two overviews. Everything below is
  // ADDITIVE to the response and cannot fail the edit, which has committed.
  const replan = await replanAfterSessionEdit({
    sc, userId: user.id, before: edited.before, after: session,
    airport: airportForMirror.ok ? airportForMirror.airport : null,
  });

  res.json({ ok: true, session, replan });
});

/**
 * The §11 ingest: one traveller edit → one canonical event → steps 1-8 → a
 * decision the traveller can read and a §20 record the ledger keeps.
 *
 * Never throws and never fails the edit. Every path that cannot produce an
 * honest replan returns a NAMED refusal instead of a partial one, because the
 * client renders what it is given and "nothing changed" is a claim.
 */
export async function replanAfterSessionEdit(args: {
  sc: any;
  userId: string;
  before: LayoverSession;
  after: LayoverSession;
  airport: AirportProfile | null;
}): Promise<{ ran: false; reason: string; detail: string } | { ran: true } & Record<string, unknown>> {
  if (!args.airport) {
    return { ran: false, reason: "airport_unreadable", detail: "the airport profile could not be read" };
  }
  const stopsRead = await loadStops(args.sc, args.after.id);
  if (!stopsRead.ok) {
    return { ran: false, reason: "plan_unreadable", detail: "the plan stops could not be read" };
  }
  const result = replanForWindowChange({
    airport: args.airport,
    airportRef: args.airport.iataCode,
    before: args.before,
    after: args.after,
    status: args.after.status,
    candidates: candidatesFromStops(stopsRead.stops),
    nowMs: Date.now(), entry: await sessionEntry(args.sc, args.airport, args.after), // census-discovery §65: before/after certify with the owner's corridor
  });
  if (!result.ran) return { ran: false, reason: result.reason, detail: result.detail };

  // ── §15.2 continuity ───────────────────────────────────────────────────────
  // `replanForWindowChange` cannot see prior state: `handleEvent` reads it from
  // `ctx.disruptionStates` and nothing populates that map, so `publication.
  // disruptionState` is ALWAYS a transition out of CONNECTION. For a session
  // already in the cancellation chain that publishes "DELAYED" — the delay
  // chain re-entered from the cancellation chain, which `nextDisruptionState`
  // exists to forbid. Correct it here, from the ledger, or refuse to publish
  // it at all: an unreadable history is not a CONNECTION.
  const prior = await readDisruptionState(args.sc, args.after.id, args.userId);
  let disruptionCorrection: Record<string, unknown>;
  if (!prior.ok) {
    logger.warn(
      { sessionId: args.after.id },
      "disruption ledger unreadable during replan — publishing no state rather than CONNECTION",
    );
    (result.publication as any).disruptionState = null;
    disruptionCorrection = {
      disruptionState: null,
      disruptionStateUnavailableReason: "ledger_unreadable",
    };
  } else {
    const carried = disruptionAfterWindowEdit({
      prior: prior.state,
      baselineDepartureTime: prior.baselineDepartureTime,
      beforeDepartureTime: args.before.departureTime,
      afterDepartureTime: args.after.departureTime,
    });
    (result.publication as any).disruptionState = carried.state;
    disruptionCorrection = {
      disruptionState: carried.state,
      disruptionPreviousState: prior.state,
      disruptionPreviousStateSource: prior.source,
      disruptionTotalDelayMinutes: carried.delayMinutes,
      disruptionBaselineDepartureTime: carried.baselineDepartureTime,
    };
    // ── WHAT THIS PATH DELIBERATELY DOES NOT DO ──────────────────────────────
    // It does not RECORD the transition. A window edit is not a disruption
    // report, and writing a second `session_updated` row here would make this
    // route's ledger output depend on whether a replan ran —
    // `src/test/layoverSessionEditReplan.test.ts:262` pins that row count for
    // exactly that reason. The consequence is stated rather than hidden: with
    // no `/disruption` report ever made there is no stored baseline, so
    // successive edits each measure their delay from the PRE-EDIT departure and
    // two 90-minute slips read as DELAYED twice instead of escalating to
    // SEVERE_DELAY. Carrying a baseline across edits needs either
    // `layover_sessions.original_departure_time TIMESTAMPTZ` or a
    // `'disruption_recorded'` value added to the `layover_events.event_type`
    // CHECK — both migrations, and neither is this lane's to write.
    disruptionCorrection.disruptionStateRecorded = false;
    disruptionCorrection.disruptionStateNotRecordedReason = "no_disruption_state_storage";
  }

  await recordReplanDecision(args.sc, args.userId, result.publication, result.decision);
  // §25 / census CL-04: a notify-worthy OpportunityEvent reaches Compass as a
  // world change (services/airport/LayoverOpportunityNotifier) and is routed by
  // the Attention Engine. Best-effort; the DecisionRecord above is the fact.
  const opportunityNotification = await notifyLayoverOpportunity(args.sc, args.userId, args.after.id, result.publication);
  return { ran: true, ...result.publication, ...disruptionCorrection, opportunityNotification };
}

// ── GET /api/airport/sessions/:id/recommendations ────────────────────────────

router.get("/airport/sessions/:id/recommendations", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    res.json({ recommendations: [], featureEnabled: false }); return;
  }

  const session = await ownedSessionOr(res, sc, req.params.id, user.id);
  if (!session) return;

  // Was a byte-for-byte second copy of resolveAirportForSession — same read,
  // same field mapping, same manual-field fallback — carrying the same unbound
  // `error`, so this route had its own way of computing a hard_return_time
  // from default buffers when airport_profiles was unreadable. One helper now,
  // and it refuses instead.
  const airport = await airportOr503(sc, res, session);
  if (!airport) return;

  const isSafetyEnabled = await isFlagEnabled(sc, "layover_safety_engine_enabled");
  // Seeded FALSE (migration 2410). Off: the legacy regenerate path, which
  // deletes and re-inserts every card and returns them WITHOUT ids — so the
  // client's "Add to plan" control (gated on rec.id) never renders. On: cards
  // keep their id across regenerations and the control becomes reachable.
  const stableIds = await isFlagEnabled(sc, "layover_stable_recommendation_ids_enabled");

  // Try persisted recs first; regenerate if empty or safety engine is enabled.
  // Both reads now answer "could not look" separately from "nothing to show",
  // and this route refuses on the former. "There is nothing to do on your
  // layover" is a claim about a city, not a description of a failed query.
  const stored = await getRecommendations(sc, session.id, user.id);
  if (!stored.ok) {
    sendError(res, "degraded_unavailable", "Layover ideas could not be loaded. Please try again.");
    return;
  }
  let recs = isSafetyEnabled ? stored.recommendations : restrictToCertifiedLandside(stored.recommendations, await certifiedLandsideRecord(sc, airport, session, Date.now())); /* L48/L77/L243 (LAYOVER 165 B2-CURATE): a STORED landside card is served only while the session's certified record admits landside — the stored path is not a route around the entry or maturity gate */ let snapshotId: string | null = null; if (recs.length > 0 && !isSafetyEnabled) { const paired = await storedRecommendationPairing(sc, session.id, stored.pairingCards); if (!paired.ok) { sendError(res, "degraded_unavailable", "Layover ideas could not be loaded. Please try again."); return; } snapshotId = paired.snapshotId; } /* census L296: the stored path serves the newest generation's snapshot, and only for rows it certified as they stand */ let routedEnvelope: RoutedSafeEnvelope | null = null; /* lane B1-R1: only a generation routes; a stored set carries no routed geometry */
  let liveDisclosure: { degraded: boolean; degradedReasons: string[] } | null = null; if (recs.length === 0 || isSafetyEnabled || snapshotId === null) {
    const generated = await generateRecommendations(sc, airport, session, Date.now(), { stableIds });
    if (!generated.ok) {
      sendError(res, "degraded_unavailable", "Layover ideas could not be loaded. Please try again.");
      return;
    }
    recs = generated.recommendations; snapshotId = generated.snapshotId; routedEnvelope = generated.routedEnvelope ?? null; liveDisclosure = generated.liveDisclosure ?? null; // §8's routed union and disclosed live-read confidence under the same snapshot
  }

  const landside = await landsideSuppressionFor(sc, session.id, Date.now()); res.json({ recommendations: applyLandsideSuppression(recs, landside), featureEnabled: true, snapshotId, landsideSuppression: landsideSuppressionWire(landside), routedEnvelope: landside.state === "suppressed" ? null : routedEnvelope, ...(liveDisclosure ? { liveDisclosure } : {}) }); // census L43: after a confirmed re-entry, airport-side only; census L296 (App C5): `snapshotId` is the snapshot these cards were certified under
});

// ── GET /api/airport/sessions/:id/safety ─────────────────────────────────────

router.get("/airport/sessions/:id/safety", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    res.json({ featureEnabled: false }); return;
  }

  if (!await isFlagEnabled(sc, "layover_safety_engine_enabled")) {
    res.json({ featureEnabled: false }); return;
  }

  const session = await ownedSessionOr(res, sc, req.params.id, user.id);
  if (!session) return;

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;

  // NO PROBE (census-layover L293c). This handler used to invent a candidate —
  // `travelTimeMin: 20, activityTimeMin: 30`, the same two numbers for every
  // session at every airport on earth — purely so `assess` had something to
  // score, and published that score as the session's OVERALL safety. §7 made
  // the literal a named input of the certified record so it landed in the
  // inputHash and carried `travelTimeSource: "category_default"`; the finding
  // of L293 is that naming a fabrication and labelling its provenance does not
  // stop it being one. A traveller reading "safe" here was reading the output
  // of a twenty-minute journey nobody had ever measured, to a place that does
  // not exist.
  //
  // The question this endpoint actually answers is about the WINDOW — "given my
  // timings, can I go out at all?" — and `record.windowOnly` answers it with no
  // journey in it, against the same certified deadline as everything else in
  // this response. Its bands are `adviseLeaving`'s own, so `overallRating` and
  // `advice.verdict` below cannot contradict each other.
  const ev = await evaluateLayoverFeasibility(sc, user.id, session.id, { loaded: { session, airport } }); if (!ev.ok && ev.reason !== "session_ended") { feasibilityRefusal(res, ev.reason); return; } const record = ev.ok ? ev.record : (await consumerLayoverRecord(sc, airport, session, Date.now())) ?? certifySessionFeasibility(airport, session, {
    nowMs: Date.now(),
    entry: await sessionEntry(sc, airport, session),
  });
  const a = record.windowOnly;

  // ── §20 — RECORD WHAT THIS TRAVELLER WAS TOLD ──────────────────────────────
  // This is the one handler that publishes the session's overall certified
  // answer, so it is where the answer is written down. No second certification
  // happens here: census L175's `evaluate()` (LayoverFeasibilityService) certified the record above and stored it.
  // An ENDED session is certified the same way and never stored (`evaluate` refuses it): `endedSessionPersisted`.
  // It is a SIDE EFFECT AND MUST NOT BE ABLE TO FAIL THE RESPONSE. A traveller
  // asking whether they can leave the airport must get the answer even when the
  // ledger is unwritable — the deadline is the safety-critical output and the
  // record of it is not. So the outcome is awaited (never a floating promise)
  // and folded into the payload as a STATE, not thrown.
  //
  // `persisted` is deliberately three-valued on the wire. "stored", "off" and
  // "could not store" are different facts, and a client that showed the same
  // thing for all three would be making the §23.1 mistake one layer up.
  const persisted = ev.ok ? persistedWire(ev.storage) : await endedSessionPersisted(sc); // §20: the persistDecision call is evaluate()'s now (services/airport/LayoverFeasibilityService.ts, storeEvaluation)
  const snapshotId = snapshotIdFor(session.id, record.inputHash);

  res.json({
    featureEnabled:  true,
    overallRating:   a.rating,
    overallLabel:    safetyLabel(a.rating),
    // There is no journey in this answer, so there is no figure whose
    // provenance could be anything else. The field stays on the response
    // because the client reads it; what it now reports is the truth — nobody
    // measured a way out of this airport.
    travelTimeSource: "unmeasured" as TravelTimeSource,
    availableMinutes: a.availableMinutes,
    usableMinutes:   record.envelope.usableMinutes,
    // One computation, one buffer, one deadline: both of these come out of
    // `record.deadline`, which is the only place either was derived.
    returnBufferMin: a.returnBufferMin,
    hardReturnTime:  record.deadline.hardReturnTime.toISOString(),
    warningReason:   a.warningReason,
    breakdown:       a.breakdown,
    layoverMinutes:  session.layoverMinutes,
    tier:            record.envelope.tier,
    tierLabel:       record.envelope.tierLabel,
    advice:          {
      verdict:     record.verdict,
      reasons:     record.reasons,
      unknowns:    record.unknowns,
      reasonCodes: record.reasonCodes,
      disclaimer:  record.disclaimer,
      engineVersion: record.engineVersion,
    },
    // Spec §2.1 "versioned, explainable and replayable" — the fields that let
    // a stored answer be traced to the rules and inputs that produced it.
    certification: certificationHeader(record), landsideGate: record.landsideGate, // §5 the one landside guard, from the same record
    // Appendix C5 / census L296: *"Never certify a recommendation against a
    // snapshot other than the one returned with it."* The id travels WITH the
    // answer, so a client holding this payload can name the computation behind
    // it, and a later `POST /stops/from-recommendation` can be checked against
    // the snapshot the traveller was actually looking at rather than whatever
    // is newest.
    //
    // It is published whether or not the row was stored: the identity is a
    // function of (sessionId, inputHash) and is well-defined either way, and
    // `persisted` below says whether anything can resolve it.
    snapshotId,
    persisted,
    // ↑ census L175: the ledger outcome `evaluate()` reported, in the SAME three-valued shape as before — `{ state, unwritten }`
    //   when stored, `{ state: "not_stored", reason }` otherwise (`persistedWire`, foot of this file).
    estimates:     record.estimates,
    // §2.1 "degrades VISIBLY" / §22 "do not imply equivalent intelligence
    // globally" — census L9 and L250. `estimates` above has carried the
    // provenance per term since the certified record landed and no client has
    // ever read it; this is the same truth in the one shape a surface can say
    // out loud. Derived from the record, never from a second read of the
    // profile.
    airportIntelligence: airportIntelligence(record),
    // §15: the posture the client should take now — what this verdict MEANS for
    // getting back, rather than leaving each caller to re-derive it from the
    // envelope. Derived from the same certified record, so it cannot disagree.
    safeReturn: safeReturnPosture(record),
    // §8 — the outer edge of the safe envelope, cut from the window above.
    ...publishedSafeEnvelope(airport, record), // `safeEnvelope` + `safeEnvelopeGate`: WITHHELD under a closed landside gate, and not to be called "safe" under a cautionary one (foot of this file)
  });
});

// ── POST /api/airport/sessions/:id/compass ────────────────────────────────────

router.post("/airport/sessions/:id/compass", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    sendError(res, "feature_disabled", "Airport Mode is not enabled"); return;
  }
  if (!await isFlagEnabled(sc, "layover_compass_enabled")) {
    sendError(res, "feature_disabled", "Layover Compass is not yet enabled"); return;
  }

  const parsed = compassSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", "question is required (max 500 chars)");
    return;
  }

  const session = await ownedSessionOr(res, sc, req.params.id, user.id);
  if (!session) return;

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;

  // ── §12 on this door: owner decision 2026-10-18 (supersedes L-CL02a/c/d) ──
  //
  // The certified core answers FIRST, on every question: certified text +
  // deterministic airport facts (`answerLayoverQuestion`). Behind
  // `layover_compass_assistant_enabled` (seeded FALSE; foot of this file) the
  // model may then add wording and comparisons, with the twelve §12 tools, held
  // to the certified record (LayoverCompassAssistant). OFF, nothing else is read
  // — least data touched (L-CL02b). Read here for the CERTIFICATION: the
  // traveller's corridor (census-discovery §65) and the snapshot (§81).
  const nowMs = Date.now();
  const compassEntry = await sessionEntry(sc, airport, session); // census-discovery §65
  const snapshot = await consumerLayoverSnapshot(sc, airport, session, nowMs); const certifiedRecord = snapshot?.certifiedRecord ?? await consumerLayoverRecord(sc, airport, session, nowMs); // Live inputs remain shared when snapshot consumers are OFF; null retains the static certification only when no live producer applies.
  // ONE instant: the certification's (`certifiedRecord.inputs.nowMs`), read by
  // the answer and by the liveness recorded below.
  const certifiedAtMs = snapshot ? snapshot.certifiedRecord.inputs.nowMs : nowMs;
  const answer = await answerLayoverQuestion(sc, {
    question: parsed.data.question,
    session, snapshot, certifiedRecord, nowMs: certifiedAtMs,
    airport, entry: compassEntry, // census-discovery §65: the answer certifies with the snapshot's entry input
  }).then((base) => layoverCompassDoorAnswer(sc, user.id, base, { question: parsed.data.question, session, snapshot, certifiedRecord, nowMs: certifiedAtMs, airport, entry: compassEntry })); // §12 assistant (foot of this file): the prose and every tool consume the same live-conditioned record.

  await emitLayoverEvent(sc, session.id, user.id, "compass_question_asked", {
    involvesLeaving: answer.involvesLeaving,
    // What the traveller was shown (certified_only, or "confined" model prose
    // behind the certified text with the assistant flag ON), the assistant's
    // status, and whether they asked during a live layover (L-CL02c, fail closed).
    answerMode: answer.modelProse.mode, modelConsulted: answer.modelConsulted, assistant: answer.assistant.status, assistantFallback: answer.assistant.fallbackReason, toolsConsulted: answer.toolsConsulted,
    liveLayover: layoverSessionIsLiveAt(session, certifiedAtMs),
  });

  res.json({ ok: true, ...answer });
});

// ── POST /api/airport/sessions/:id/plan ──────────────────────────────────────

const layoverPlanSchema = z.object({
  title:        z.string().min(1).max(200),
  tripId:       z.string().uuid("tripId must be a valid UUID"),
  startsAt:     z.string().datetime().optional().nullable(),
  locationName: z.string().max(300).optional().nullable(),
  city:         z.string().max(100).optional().nullable(),
  notes:        z.string().max(1000).optional().nullable(),
});

router.post("/airport/sessions/:id/plan", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    sendError(res, "feature_disabled"); return;
  }
  if (!await isFlagEnabled(sc, "layover_plans_enabled")) {
    sendError(res, "feature_disabled", "Layover plan creation is not yet enabled"); return;
  }

  const session = await ownedSessionOr(res, sc, req.params.id, user.id);
  if (!session) return;

  const parsed = layoverPlanSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const tripId = parsed.data.tripId;

  // Caller must be an accepted trip member with plan edit permission
  const member = await isAcceptedTripMember(client, tripId, user.id);
  if (!member) { sendError(res, "not_member", "You must be an accepted trip member to add items"); return; }
  const permitted = await canEditPlan(client, tripId, user.id);
  if (permitted === null) { sendError(res, "not_found", "Trip not found"); return; }
  if (!permitted) { sendError(res, "forbidden", "You don't have permission to add items to this plan"); return; } if (await refuseTripActionIfRestricted(res, sc, tripId, user.id, "change_shared_plan")) return; // census-trips §85 (lead ruling D-24/D-24a)

  // Trip Kernel path (§4.1 ADD_PLAN, capability crew). The membership and
  // plan-edit checks above are the authorization; the kernel re-checks crew.
  // The payload is the direct insert's column set plus location_is_private =
  // true, the table default the insert relies on. Off => the insert below.
  const kernel = await tripKernelClient(sc);
  let kernelItemId: string | null = null;
  if (kernel) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernel, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,   // always from token
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "ADD_PLAN",
      payload: {
        title:               parsed.data.title,
        starts_at:           parsed.data.startsAt ?? null,
        location_name:       parsed.data.locationName ?? parsed.data.city ?? session.manualCity ?? null,
        notes:               parsed.data.notes ?? null,
        category:            "layover",
        source_type:         "layover_activity",
        source_id:           `${session.id}:${Date.now()}`,
        location_is_private: true,
      },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    setTripVersionHeader(res, r.version);
    kernelItemId = r.result.id;
  }

  // trip-kernel:legacy-path — flag-off twin of ADD_PLAN above.
  const { data: item, error } = kernelItemId ? { data: { id: kernelItemId }, error: null } : await sc.from("trip_plan_items").insert({
    trip_id:       tripId,
    creator_id:    user.id,
    title:         parsed.data.title,
    starts_at:     parsed.data.startsAt ?? null,
    location_name: parsed.data.locationName ?? parsed.data.city ?? session.manualCity ?? null,
    notes:         parsed.data.notes ?? null,
    category:      "layover",
    source_type:   "layover_activity",
    source_id:     `${session.id}:${Date.now()}`,
  }).select("id").maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }

  await emitLayoverEvent(sc, session.id, user.id, "plan_created", { planItemId: (item as any)?.id });

  res.status(201).json({ ok: true, planItemId: (item as any)?.id });
});

// ── POST /api/airport/sessions/:id/return-now ────────────────────────────────
/**
 * Spec §15.1, the one-tap abort. "Every active landside plan must expose RETURN
 * TO AIRPORT. The action cancels optional itinerary state, marks the session
 * returning, surfaces the fastest certified route, notifies relevant crew/buddy
 * flows, preserves offline route/deadline, and records the transition in the
 * decision ledger."
 *
 * ── FLAG AND CAPABILITY ARE SEPARATE QUESTIONS ───────────────────────────────
 * `statusEnabled` is the conjunction of two things that are NOT the same:
 *
 *   layover_safe_return_status_enabled   what an operator WANTS
 *   LAYOVER_RETURNING_READERS_WIDENED    what this BUILD can survive
 *
 * A flag flipped on a deployment whose readers still filter `status = 'active'`
 * would mark the session returning and then hide it from GET /sessions/active,
 * setReturnReminder and endSession — the traveller loses the countdown at the
 * exact moment they are running for a plane. So the flag alone may not reach
 * the status write. The migration is a third, independent prerequisite, and it
 * is the reason this route did not exist until 2741 was applied: the ledger
 * insert below uses event_type 'safe_return_aborted', which the CHECK on
 * layover_events rejected in full on any database without that migration.
 *
 * ── WHAT SURVIVES WHEN A PIECE IS MISSING ────────────────────────────────────
 * The abort is not all-or-nothing, and that is deliberate. With the flag off,
 * the landside stops are still cancelled and the decision ledger is still
 * written — the ledger is the only durable evidence the traveller pressed
 * abort, and it must not depend on a rollout. Only the STATUS write is gated.
 * Every effect that ran, successful or not, is reported in `effects`; nothing
 * is swallowed.
 */
router.post("/airport/sessions/:id/return-now", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  // ownedSessionOr answers 404 for someone else's session and 503 for an
  // unreadable one — an unauthorized caller and an outage must not look alike.
  const session = await ownedSessionOr(res, sc, req.params.id, user.id);
  if (!session) return;

  // Aborting a session that has already ended is not an error to retry; it is a
  // no-op the client should stop asking about. A DOUBLE TAP therefore lands
  // here on the second press only if the status write is enabled and took
  // effect; with the flag off the session stays `active` and the second press
  // repeats the abort, which is safe — cancelLandsideStops matches nothing the
  // second time and the ledger records both presses, which is the truth.
  if (session.status === "completed" || session.status === "cancelled" || session.status === "expired") {
    sendError(res, "invalid_payload", `This layover is already ${session.status}.`);
    return;
  }

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;

  const nowMs = Date.now();
  const record = (await consumerLayoverRecord(sc, airport, session, nowMs)) ?? certifySessionFeasibility(airport, session, { nowMs, entry: await sessionEntry(sc, airport, session) });

  const flagOn = await isFlagEnabled(sc, "layover_safe_return_status_enabled");
  const statusEnabled = flagOn && LAYOVER_RETURNING_READERS_WIDENED;

  const result = await abortToAirport(sc, {
    session, airport, record, userId: user.id, nowMs, statusEnabled, origin: req.body?.origin, crewNotice: await crewAbortNoticeRequest(sc, req.body), buddyNotice: await buddyAbortNoticeRequest(sc,req.body), // census-layover L144: only a literal `tellCrew: true` is consent, and the flag (3786, seeded FALSE) decides whether it is honoured
  });

  if (!result.ok) {
    // Something the abort promised did not happen. Say so, and keep the parts
    // that did in the body: the traveller still needs the return contract even
    // when the ledger write failed, and "head to the airport now" is the one
    // instruction that must survive any partial failure.
    req.log.error(
      { sessionId: session.id, effects: result.effects },
      "return-now: abort completed with failed effects",
    );
    res.status(500).json({
      ok: false,
      error: "db_error",
      message: "Your plan could not be fully cleared. Head to the airport now.",
      returnContract: result.returnContract,
      posture: result.posture,
      effects: result.effects, buddyNotifiedCount: result.buddyNotifiedCount, buddyNotifyUnavailableReason: result.buddyNotifyUnavailableReason, crewNotifiedCount: result.crewNotifiedCount, crewNotifyUnavailableReason: result.crewNotifyUnavailableReason, // census-layover L144: a partial abort still says whether the crew was told
    });
    return;
  }

  // `result.ok` is already true on this path — spreading it is the single
  // source of that field rather than restating it beside the spread.
  res.json({
    ...result, ...(await lifecycleForWrite(sc, "return_now", session.status, session.id)), // census L39: §15.1's abort as the graph's RETURN_BEGINS
    statusCapability: statusEnabled
      ? "enabled"
      : flagOn ? "flag_on_readers_not_widened" : "flag_off",
  });
});

// ── POST /api/airport/sessions/:id/disruption ────────────────────────────────

/**
 * §15.2 — the disruption input the state machine never had.
 *
 * `DISRUPTION_STATES`, `nextDisruptionState` and `recomputeForDisruption` were
 * built, swept and tested, and nothing outside `src/test/` could reach them
 * with a real disruption. This is that caller. As with §11's replanner, the
 * only event producer this tree has is the traveller — there is no flight feed
 * — and saying so on the wire (`source: "traveller"`) is the difference
 * between an honest input and a claim of detection.
 *
 * Three properties this handler has that the pre-existing window-edit path
 * does not:
 *
 *  1. **It remembers.** The prior state comes from the ledger, and a ledger
 *     that cannot be READ is a 503, not a CONNECTION. Defaulting on an outage
 *     is how a cancelled flight becomes a delayed one.
 *  2. **It recomputes, it does not append.** A moved departure goes through
 *     `recomputeForDisruption`, a full re-certification, and the response
 *     carries `recomputedNotAppended` — the §15.2 requirement as a fact about
 *     THIS request rather than a property of a function nobody called.
 *  3. **It does not record a schedule it failed to save.** The session write
 *     happens first; if it fails, no transition is recorded, because a ledger
 *     entry naming a departure the table never took is worse than no entry.
 */
router.post("/airport/sessions/:id/disruption", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const parsed = disruptionSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const body = parsed.data;

  const session = await ownedSessionOr(res, sc, req.params.id, user.id);
  if (!session) return;
  if (session.status !== "active" && session.status !== "returning") {
    sendError(res, "invalid_payload", `This layover is already ${session.status}.`);
    return;
  }

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;

  // (1) The memory. A failed read is refused, never defaulted.
  const prior = await readDisruptionState(sc, session.id, user.id);
  if (!prior.ok) {
    sendError(
      res, "degraded_unavailable",
      "We could not read this layover's disruption history, so we will not guess at it. Please try again.",
    );
    return;
  }

  // The new departure, if one was sent. Local wall times need a real timezone;
  // a session on a fallback profile has none, and converting against UTC would
  // move the traveller's flight by hours without telling them.
  let newDepartureIso: string | null = body.newDepartureTime ?? null;
  let newBoardingIso: string | null | undefined =
    body.newBoardingTime === undefined ? undefined : body.newBoardingTime;
  if (body.newDepartureLocal || body.newBoardingLocal) {
    if (airport.iataCode === "UNK") {
      sendError(res, "invalid_payload", "This session has no resolved airport — send UTC instants, not local wall times");
      return;
    }
    if (body.newDepartureLocal) {
      const d = wallTimeToUtc(airport.timezone, body.newDepartureLocal);
      if (!d) { sendError(res, "invalid_payload", "newDepartureLocal is not a valid local time"); return; }
      newDepartureIso = d.toISOString();
    }
    if (body.newBoardingLocal) {
      const d = wallTimeToUtc(airport.timezone, body.newBoardingLocal);
      if (!d) { sendError(res, "invalid_payload", "newBoardingLocal is not a valid local time"); return; }
      newBoardingIso = d.toISOString();
    }
  }

  const nowMs = Date.now();
  let from = session, stored: StoredReport | undefined, timerFollows = true; // the layover this report changes; its report, once stored; whether a running Safe Return timer has the new deadline

  if (newDepartureIso !== null) {
    // The same whole-window validation the PATCH edit applies. A disruption is
    // not a licence to store a departure before arrival.
    const arrivalMs = new Date(session.arrivalTime).getTime();
    const departureMs = new Date(newDepartureIso).getTime();
    if (!Number.isFinite(departureMs)) { sendError(res, "invalid_payload", "The new departure time is not a valid instant"); return; }
    if (departureMs <= arrivalMs) { sendError(res, "invalid_payload", "Departure must be after arrival"); return; }
    if (departureMs <= nowMs) { sendError(res, "invalid_payload", "This layover has already departed — set a departure time in the future"); return; }
    if (departureMs - arrivalMs > 48 * 3_600_000) { sendError(res, "invalid_payload", "A layover window cannot exceed 48 hours"); return; }
    const boardingIso = newBoardingIso === undefined ? session.boardingTime : newBoardingIso;
    if (boardingIso) {
      const boardingMs = new Date(boardingIso).getTime();
      if (!Number.isFinite(boardingMs) || boardingMs <= arrivalMs || boardingMs > departureMs) {
        sendError(res, "invalid_payload", "Boarding time must fall between arrival and departure"); return;
      }
    }
  }

  // The event. `delayMinutes` is a TOTAL against the baseline; when the caller
  // sent a departure instead of a number, the server derives that total rather
  // than trusting a client to subtract two timestamps consistently.
  const reported = (last: Extract<typeof prior, { ok: true }>): { state: DisruptionState; event: DisruptionEvent; baselineDepartureTime: string } => {
    const baselineDepartureTime = last.baselineDepartureTime ?? from.departureTime;
    const derivedDelay =
      newDepartureIso !== null ? Math.round((new Date(newDepartureIso).getTime() - new Date(baselineDepartureTime).getTime()) / 60_000) : null;
    const event: DisruptionEvent =
      body.kind === "delay"
        ? { kind: "delay", delayMinutes: body.delayMinutes ?? derivedDelay ?? 0 }
        : { kind: body.kind };
    return { event, baselineDepartureTime, state: nextDisruptionState(last.state, event) };
  };

  // (2) Recompute, do not append.
  let recompute: ReturnType<typeof recomputeForDisruption> | null = null;
  const snapRecord = await consumerLayoverRecord(sc, airport, session, nowMs); let record = snapRecord ?? certifySessionFeasibility(airport, session, { nowMs, entry: await sessionEntry(sc, airport, session) });

  if (newDepartureIso !== null) { const departureTime = newDepartureIso;
    recompute = recomputeForDisruption(airport, session, {
      state: reported(prior).state, ...(snapRecord ? { before: snapRecord } : {}), // census-discovery §81: the snapshot's record IS the current session's, so it is not certified twice
      newDepartureTime: newDepartureIso,
      newBoardingTime: newBoardingIso === undefined ? undefined : newBoardingIso,
      nowMs, entry: record.inputs.entry, // census-discovery §65: the SAME entry fact this request certified with, not a second read
    });
    record = recompute.after;

    const countFrom = (last: typeof prior & { ok: true }, now: typeof session) => { if (now !== from) { from = now; recompute = recomputeForDisruption(airport, now, { state: reported(last).state, newDepartureTime: departureTime, newBoardingTime: newBoardingIso, nowMs, entry: record.inputs.entry }); record = recompute.after; } }; // another edit was stored meanwhile
    const edited: Awaited<ReturnType<typeof updateSessionTimes>> & { report?: StoredReport } = await moveDepartureAndRecord(sc, session, { departureTime, boardingTime: newBoardingIso, nowMs }, prior, (last, now) => { countFrom(last, now); return { ...reported(last), certification: certificationHeader(record) }; }) ?? await updateSessionTimes(sc, session, user.id, { // (3) The schedule together with its report; a database that cannot do that yet: the schedule BEFORE the report.
      departureTime,
      ...(newBoardingIso === undefined ? {} : { boardingTime: newBoardingIso }),
    }, { live: true });
    if (!edited.ok) {
      sendError(res, "degraded_unavailable", "Your new flight time could not be saved. Please try again.");
      return;
    }
    if (edited.refusal) { sendError(res, "invalid_payload", edited.refusal); return; } if (!edited.session) {
      sendError(res, "not_found", "Session not found or already closed");
      return;
    } countFrom(prior, edited.before); stored = edited.report;
    await mirrorSessionToTrip(sc, auth.client, edited.session, airport.iataCode === "UNK" ? null : airport, user.id); timerFollows = (await syncLayoverSafeReturnDeadline(sc, session.id, record)).ok; } // the trip's plan row follows the new departure, and so does a running Safe Return timer when it is earlier
  // What is answered is what is stored.
  const report = stored ?? await recordDisruptionState(sc, {
    sessionId: session.id,
    userId: user.id,
    // What happened, from which state to which, and the departure it is counted
    // from: `reported` says it, from the last report that is stored. When
    // another one was stored since `prior` was read, it is asked again with
    // that one, so neither of the two is lost.
    departureTime: newDepartureIso,
    nowMs,
    certification: certificationHeader(record),
  }, prior, reported); const { written, state } = report;

  const flightSegment = await recordTravellerDisruption(sc, { sessionId: session.id, userId: user.id, kind: body.kind, newDepartureIso, nowMs, recompute: recompute ? { returnStateChanged: recompute.returnStateChanged, usableMinutesDelta: recompute.usableMinutesDelta } : null, returning: session.status === "returning" }); const disruption = { // 3827 / census L11 L33: the report recorded on its Trips flight, and the §5 state (undefined while layover_flight_connections_enabled is off)
    source: "traveller" as const,
    previousState: report.prior.state,
    previousStateSource: report.prior.source,
    state,
    event: report.event,
    baselineDepartureTime: report.baselineDepartureTime,
    stateRecorded: written.ok,
  };

  const payload = {
    disruption,
    recompute: recompute
      ? {
          scheduleDeltaMinutes: recompute.scheduleDeltaMinutes,
          usableMinutesDelta: recompute.usableMinutesDelta,
          recomputedNotAppended: recompute.recomputedNotAppended,
          returnStateChanged: recompute.returnStateChanged,
          before: {
            usableMinutes: recompute.before.envelope.usableMinutes,
            returnState: recompute.before.envelope.returnState,
            hardReturnTime: recompute.before.deadline.hardReturnTime.toISOString(),
          },
          after: {
            usableMinutes: recompute.after.envelope.usableMinutes,
            returnState: recompute.after.envelope.returnState,
            hardReturnTime: recompute.after.deadline.hardReturnTime.toISOString(),
            hardReturnLocal: formatLocalTime(airport.timezone, recompute.after.deadline.hardReturnTime),
          },
        }
      : null,
    recovery: recoveryPosture(state),
    safeReturn: safeReturnPosture(record),
    certification: certificationHeader(record), ...(flightSegment ? { flightSegment } : {}),
  };

  if (!written.ok) {
    // The transition happened; the memory of it did not. Saying `ok: true` here
    // would make the next request's stale read look like a server bug rather
    // than the consequence it is.
    req.log?.error?.({ sessionId: session.id, state }, "disruption transition not recorded");
    res.status(500).json({
      ok: false,
      error: "db_error",
      message: `We applied this change but could not record it. ${timerFollows ? "Check your flight status again in a moment." : TIMER_BEHIND}`,
      ...payload,
    });
    return;
  }

  const replanSnapshot = recompute ? await settleDisruptionRecompute(sc, user.id, session.id, record) : null; const reportedCancellation = body.kind === "cancellation" ? await lifecycleForReportedEvent(sc, session.id, "DEPARTURE_CANCELLED") : null; if (!timerFollows) res.status(503); res.json({ ...(timerFollows ? { ok: true } : { ok: false, error: "degraded_unavailable", retryable: true, message: `Your new flight time is saved. ${TIMER_BEHIND}` }), ...payload, ...(replanSnapshot ? { replanSnapshot } : {}), ...(reportedCancellation ? { reportedCancellation } : {}) }); // L39 cancellation is a session event even when no Trips flight is linked; L44 stores schedule recertification.
});

// ── POST /api/airport/sessions/:id/return-deadline ───────────────────────────

router.post("/airport/sessions/:id/return-deadline", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const parsed = returnDeadlineSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload"); return;
  }

  const session = await ownedSessionOr(res, sc, req.params.id, user.id);
  if (!session || refusedAsEnded(res, session)) return;

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;

  const record     = (await consumerLayoverRecord(sc, airport, session, Date.now())) ?? certifySessionFeasibility(airport, session, { nowMs: Date.now(), entry: await sessionEntry(sc, airport, session) });
  const hardReturn = record.deadline.hardReturnTime;
  const remindAt   = new Date(hardReturn.getTime() - parsed.data.minutesBefore * 60000);

  // Persist the reminder instant so the client can (re)schedule local
  // notifications after restarts, and other surfaces can render it.
  const saved = await setReturnReminder(sc, session.id, user.id, remindAt.toISOString());
  // A reminder the database refused is a reminder that will not fire. Retryable
  // and said so, rather than an opaque db_error (L294/C2).
  if (!saved.ok) { sendError(res, "degraded_unavailable", "Your reminder could not be saved. Please try again."); return; } if (!saved.saved) { sendError(res, "conflict", LAYOVER_HAS_ENDED); return; }

  await emitLayoverEvent(sc, session.id, user.id, "return_deadline_set", {
    minutesBefore: parsed.data.minutesBefore,
    hardReturnTime: hardReturn.toISOString(),
    reminderAt: remindAt.toISOString(),
    // The deadline persisted above is a certification field: record which
    // rules and which inputs produced it (spec §20 decision ledger).
    ...certificationHeader(record),
  });

  res.json({
    ok: true,
    hardReturnTime: hardReturn.toISOString(),
    hardReturnLocal: formatLocalTime(airport.timezone, hardReturn),
    reminderAt: remindAt.toISOString(),
    bufferMinutes: record.deadline.breakdown.totalBuffer,
    reminderMinutesBefore: parsed.data.minutesBefore,
    certification: certificationHeader(record),
    safeReturn: safeReturnPosture(record),
  });
});

// ── POST /api/airport/sessions/:id/telegraph ─────────────────────────────────

router.post("/airport/sessions/:id/telegraph", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  const parsed = telegraphLayoverSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload"); return;
  }

  const session = await ownedSessionOr(res, sc, req.params.id, user.id);
  if (!session) return;

  // Detect intent — layover messages get a layover_activity intent
  const intent = detectIntent(parsed.data.message);

  // Resolve a real conversation to open: the trip's chat thread when this
  // layover is linked to a trip the user belongs to.
  let threadId: string | null = null;
  if (session.tripId) {
    try {
      const member = await isAcceptedTripMember(auth.client, session.tripId, user.id);
      if (member) {
        // threadId null means "no chat to open", which the client renders as a
        // missing button rather than a wrong statement — so this one degrades
        // rather than refusing. Bound and logged so it is not silent.
        const { data: thread, error: threadErr } = await sc
          .from("message_threads")
          .select("id")
          .eq("thread_type", "trip")
          .eq("trip_id", session.tripId)
          .maybeSingle();
        if (threadErr) logger.warn({ err: threadErr, tripId: session.tripId }, "layover telegraph: trip thread unreadable — no chat offered");
        threadId = (thread as any)?.id ?? null;
      }
    } catch (err) {
      logger.warn({ err, tripId: session.tripId }, "layover telegraph: trip thread lookup threw — no chat offered");
    }
  }

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;

  // ── census-layover L271 — THE MESSAGE IS NOT DISCARDED ─────────────────────
  //
  // This route used to classify the intent, resolve `threadId`, emit an event
  // NAMING that thread, and return `ok: true` — without writing the message
  // anywhere. The client then pushed the traveller into that very chat, where
  // their own text was not. The event claimed a send; the thread was empty; the
  // thread was right.
  //
  // The write goes through lib/threadMessage.ts rather than being inlined
  // because one of its rules is a privacy rule, not a convenience: an E2EE
  // thread REFUSES a plaintext body, and an unreadable `is_e2ee` refuses too
  // rather than guessing `false`. Membership is already proved above — a
  // threadId is only non-null for an ACCEPTED member of the linked trip — so
  // the helper is asked to write, not to decide who may.
  //
  // `posted` is on the wire because the client's next move depends on it: it
  // navigates to the chat, and navigating someone to a conversation their
  // message did not reach is the defect this closes, not a lesser version of it.
  let posted = false, again = false;
  let postFailure: string | null = null;
  if (threadId) {
    const sent = await postPlainThreadMessage(sc, {
      threadId,
      senderId: user.id,
      body: parsed.data.message,
      subtype: "layover_suggestion", idempotencyKey: parsed.data.clientId,
    });
    posted = sent.ok; again = sent.ok && sent.replayed === true;
    if (!sent.ok) postFailure = sent.reason;
  }

  // Emit Telegraph suggestion event (no private location in payload).
  // `posted` travels with it: a suggestion that was composed and one that
  // reached a thread are different facts, and the event is the only durable
  // record of which happened.
  if (!again) await emitLayoverEvent(sc, session.id, user.id, "telegraph_suggestion_sent", {
    intent:   intent?.intent ?? "layover_activity",
    city:     airport.city !== "Unknown" ? airport.city : session.manualCity ?? null,
    threadId,
    posted,
    postFailure,
    // NOTE: no coords, no neighborhood — city-level only
  });

  res.json({
    ok: true,
    intent: intent?.intent ?? "layover_activity",
    confidence: intent?.confidence ?? 0.7,
    city: airport.city !== "Unknown" ? airport.city : session.manualCity ?? null,
    threadId,
    posted,
    postFailure,
  });
});

// ── Session listing, overview & dashboard support ─────────────────────────────

function publicAirport(a: any) {
  return {
    id:          a.id ?? null,
    iataCode:    a.iataCode,
    name:        a.name,
    city:        a.city,
    country:     a.country,
    countryCode: a.countryCode ?? null,
    timezone:    a.timezone ?? "UTC",
    lat:         a.lat ?? null,
    lng:         a.lng ?? null,
    verified:    Boolean(a.verified),
    // §15 pinned terminal context. The column has existed since 0127 and no
    // session route has ever published it; production holds 0 rows with a
    // value, so this is null everywhere today and says so honestly rather than
    // being absent from the contract.
    terminalInfo: a.terminalInfo ?? null, topologyGeometry: airportTopologyGeometry(a, Date.now()),
  };
}

function serializeEnvelope(record: LayoverFeasibilityRecord) {
  const w = record.envelope;
  return {
    ...w,
    hardReturnTime:  w.hardReturnTime.toISOString(),
    earliestOutTime: w.earliestOutTime.toISOString(),
  };
}

/**
 * §8 `SafeEnvelope`, for the response.
 *
 * The SAME pure function `generateRecommendations` blocks cards with, given the
 * same two arguments — the certified window's `usableMinutes` and the airport's
 * coordinate — so the bound a traveller reads here is the bound that removed
 * the card they are not seeing. It is not a second derivation of a number: the
 * window it is cut from is `record.envelope`, this request's one certification.
 *
 * `null` when the airport has no usable coordinate, which is what the fallback
 * profile's `(0, 0)` means. There is then no envelope, nothing is blocked, and
 * the response says so rather than publishing a disc centred on the ocean.
 */
function safeEnvelopeFor(airport: AirportProfile, record: LayoverFeasibilityRecord) {
  // census L63 — the third argument is the half of the row §18 left open: the
  // edge now contracts as CONFIDENCE drops as well as when return risk rises.
  // It is `record.confidence`, the weakest of the record's own §6.2 estimates,
  // so the envelope and the verdict on the same response cannot be hedged
  // against different uncertainty. It contracts the PLANNING edge only; the
  // proved outer bound (`radiusMetres`) is arithmetic and does not move.
  return safeEnvelope(record.envelope.usableMinutes, airportPoint(airport), record.confidence);
}

function stopRowToJson(row: any) {
  return {
    id:               row.id,
    title:            row.title,
    description:      row.description ?? null,
    stopOrder:        row.stop_order ?? 0,
    // 0 means NOBODY SAID, and nothing downstream may read it as a measured
    // figure. `duration_min ?? 30` used to hand a row with no duration a
    // thirty-minute one; `computePlanFit` refuses to certify a plan on either
    // of these instead (census L47). Both columns are NOT NULL today, so this
    // is the defensive half of the same rule the landside zero carries.
    durationMin:      row.duration_min != null ? Number(row.duration_min) : 0,
    travelMin:        row.travel_min   != null ? Number(row.travel_min)   : 0,
    placeId:          row.place_id ?? null,
    recommendationId: row.recommendation_id ?? null,
    lat:              row.lat != null ? Number(row.lat) : null,
    lng:              row.lng != null ? Number(row.lng) : null,
    locationLabel:    row.location_label ?? null,
    insideAirport:    Boolean(row.inside_airport),
    source:           row.source ?? "user",
  };
}

/**
 * The stops of a layover plan, or the fact that they could not be read.
 *
 * An empty list is load-bearing in FOUR places and every one of them read a
 * failed query as a genuine empty plan:
 *   1. `computePlanFit` — no stops means neededMin 0, which means
 *      `fitsWindow: true`. An unreadable table told a traveller their
 *      itinerary fits inside the window before the flight leaves. It is the
 *      one answer this surface must never guess.
 *   2. POST /stops — `existing.length` is the new row's `stop_order`, so a
 *      failed read writes a second stop at order 0.
 *   3. POST /stops — `existing.length >= MAX_STOPS` is the 12-stop cap.
 *   4. DELETE /stops/:id — the order-compaction pass.
 * supabase-js resolves on a database error, so `const { data } = await` could
 * not tell any of them apart. The try/catch it replaced was dead code.
 */
type StopsRead =
  | { ok: true; stops: any[] }
  | { ok: false; message: string };

async function loadStops(sc: any, sessionId: string): Promise<StopsRead> {
  const { data, error } = await sc
    .from("layover_plan_stops")
    .select("*")
    .eq("session_id", sessionId)
    .order("stop_order", { ascending: true })
    .order("created_at", { ascending: true });
  if (error) {
    logger.warn({ err: error, sessionId }, "layover plan stops unreadable — refusing rather than serving an empty plan that 'fits'");
    return { ok: false, message: String(error.message ?? "layover_plan_stops unreadable") };
  }
  return { ok: true, stops: (data ?? []).map(stopRowToJson) };
}

/**
 * The session this request is about, or the reply already sent.
 *
 * Three outcomes, three answers: a row (continue), no row (404 "Session not
 * found" — unchanged), and "layover_sessions could not be read" (503
 * `degraded_unavailable`, retryable). Before this, the third was reported as
 * the second on eight routes, `/safety` and `/return-deadline` among them.
 */
async function ownedSessionOr(
  res: any, sc: any, sessionId: string, userId: string,
): Promise<LayoverSession | null> {
  const r = await getSession(sc, sessionId, userId);
  if (!r.ok) {
    sendError(res, "degraded_unavailable", "Your layover could not be loaded. Please try again.");
    return null;
  }
  if (!r.session) { sendError(res, "not_found", "Session not found"); return null; }
  return r.session;
}

/** `loadStops` or 503. */
export async function stopsOr503(sc: any, res: any, sessionId: string): Promise<any[] | null> { // exported for routes/layoverSimulate.ts (census-layover L118): the SAME stops read, 503 and all
  const r = await loadStops(sc, sessionId);
  if (!r.ok) {
    sendError(res, "degraded_unavailable", "Your layover plan could not be loaded. Please try again.");
    return null;
  }
  return r.stops;
}

/**
 * Does the planned itinerary fit inside the usable window?
 *
 * §6.1's invariant is `expected_airport_return_at <= hard_return_by`, and this
 * is the only place the layover surface answers it for a whole plan. It used
 * to sum `(s.durationMin ?? 0) + (s.travelMin ?? 0)`, which charged an unstated
 * journey ZERO MINUTES — twice, because the ride back is approximated from the
 * same leg — and then reported `fitsWindow: true`. That is a certification made
 * out of a figure nobody measured, on the verdict a traveller uses to decide
 * whether a stop fits (census L47).
 *
 * The arithmetic and the three-valued answer live in `LayoverPlanFit` so that
 * this route, the Compass `simulatePlan` tool and the crew branch solver cannot
 * hold three different opinions about the same plan. `fitsWindow` is kept on
 * the wire because clients read it; it now carries the narrower claim.
 */
function computePlanFit(record: LayoverFeasibilityRecord, stops: any[]) {
  // THE GATE AS WELL AS THE CLOCK (LAY-FIX, after PR #588's verification).
  // This used to read `record.envelope.usableMinutes` and nothing else — and
  // the usable window is the same number whether or not the traveller may
  // leave the airport. A refused border, a declared airport change and an
  // unreadable constraint store all certify with hours of "usable" time, so a
  // plan through the city came back `fit: "fits"` beside `verdict: "no"`.
  //
  // `certifiedPlanFit` (services/airport/LayoverConstraints.ts) is the one
  // function this route, Compass `simulatePlan` and the crew solver now share.
  // It publishes every field this function did, with the same names, plus:
  //   fit          gains `blocked` (landside stop + CLOSED gate) and
  //                `unconfirmed` (landside stop, fits the clock, gate not OPEN)
  //   clockFit     what the clock alone says
  //   landside     { status, closedBy, cautions } — so the client can say WHY
  // `fitsWindow` stays on the wire and is TRUE only for `fit === "fits"`.
  return certifiedPlanFit(record, stops);
}

/**
 * Other travelers with an active, opted-in layover in the same city.
 * City-level only, block-filtered both directions, fail-closed to empty.
 */
/**
 * census L294/C2 — the presence answer, WITH the confidence of the reads behind
 * it.
 *
 * Every refusal below still serves nobody, which is the right direction for a
 * presence surface. What changed is that a refusal caused by an UNREADABLE
 * TABLE is now distinguishable from a measured zero: `degraded` says the count
 * is not a measurement and `degradedReasons` says which read failed. Before
 * this, an outage rendered as "nobody else is here".
 *
 * Exported for `services/airport/__tests__/layoverPresenceDegraded.test.ts`:
 * the presence query and the ownership check read the SAME table, so the route
 * double cannot fail one without failing the other, and the degradation of the
 * presence read has to be exercised here.
 */
export interface CityPresence {
  count: number;
  travelers: Array<{ id: string; handle: string | null; name: string | null; avatarUrl: string | null }>;
  /** census L294: no `degraded` beside the data — `cityPresence` answers a LayoverRead<CityPresence>, and a degraded answer is a FALLBACK. */
  /** census L129 — EVERY cleared traveller's id, for the intent counts only; never serialised (the routes pick fields). */ visibleUserIds: string[];
} export type CityPresenceRead = LayoverRead<CityPresence>;

export async function cityPresence(
  sc: any,
  userId: string,
  city: string | null,
): Promise<CityPresenceRead> {
  const empty: CityPresenceRead = readValue({ count: 0, travelers: [], visibleUserIds: [] }); // a MEASURED zero
  const refuse = (reason: string): CityPresenceRead => readDegraded<CityPresence>(// nobody published, and NOT a measurement
    { count: 0, travelers: [], visibleUserIds: [] }, [reason],
  );
  if (!city || city === "Unknown") return empty;
  try {
    const nowIso = new Date().toISOString();
    const { data: rows, error } = await sc
      .from("layover_sessions")
      .select("user_id, manual_city, airport_profiles(city)")
      .eq("status", "active")
      .eq("share_city_status", true)
      .neq("user_id", userId)
      .gt("departure_time", nowIso)
      .limit(100);
    if (error) {
      logger.warn({ err: error, city }, "layover city presence: layover_sessions unreadable — serving nobody, and saying so");
      return refuse("presence_unreadable");
    }

    const target = city.trim().toLowerCase();
    const userIds: string[] = Array.from(new Set(
      ((rows ?? []) as any[])
        .filter((r: any) => {
          const c = (r.airport_profiles?.city ?? r.manual_city ?? "").trim().toLowerCase();
          return c === target;
        })
        .map((r: any) => r.user_id as string),
    ));
    if (userIds.length === 0) return empty;

    // Exclude blocked users in both directions — fail closed on error.
    // census-telegraph T220: through the shared reader. The same whole-list
    // read; a returned error, a thrown read, a non-list answer and a row that
    // names no counter-party are all `ok: false`, and all refuse here.
    const blocks = await readBlockExclusions(sc, userId);
    if (!blocks.ok) {
      logger.warn({ err: blocks.reason, userId }, "layover city presence: blocks unreadable — serving nobody, and saying so");
      return refuse("blocks_unreadable");
    }
    // Every counter-party of a block row touching the viewer, either way: the
    // set the loop that stood here built by hand from `blocker_id` /
    // `blocked_id`.
    const excluded = blocks.ids;
    const notBlocked = userIds.filter((id) => !excluded.has(id));
    // A candidate's own sharing opt-out is checked HERE, not only at the
    // session flag. `share_city_status` on the session is what the traveller
    // chose when the session began; `location_preferences` and ghost mode are
    // what they have chosen since. Publishing on the stale one is how someone
    // who paused sharing stays on the list. An unreadable table publishes
    // NOBODY -- for a presence surface the empty answer is the safe one.
    const publishable = await publishableUserIds(sc, notBlocked);
    const visible = publishable.kind === "read" ? publishable.value.allowed : []; // census L294: a degraded read has no `value`
    // `publishableUserIds` fails CLOSED on an unreadable preferences table and
    // reports it; an empty list that came from an outage is not a measured zero.
    if (visible.length === 0) {
      return publishable.kind === "degraded" ? refuse("sharing_preferences_unreadable") : empty;
    }

    let travelers: Array<{ id: string; handle: string | null; name: string | null; avatarUrl: string | null }> = [];
    const profileDegraded: string[] = [];
    try {
      const standing = await withAccountStanding(sc, visible.slice(0, 6), []); const shown = standing.kind === "read" ? standing.value.allowed : []; if (standing.kind === "degraded") profileDegraded.push("traveller_cards_unreadable"); // census-layover §85 (A5): a card names a person, so only an account in good standing gets one; the COUNT names nobody and is kept
      // Decoration, not a claim: `count` above is the answer this endpoint
      // makes, and it is already computed. An unreadable `profiles` costs the
      // avatars and names of up to six travellers, not the number of them, so
      // this one degrades on purpose — logged, not silent.
      const { data: profiles, error: profErr } = await sc
        .from("profiles")
        .select("id, handle, name, avatar_url")
        .in("id", shown);
      if (profErr) {
        logger.warn({ err: profErr }, "layover city presence: profiles unreadable — count served without traveller cards");
        if (!profileDegraded.includes("traveller_cards_unreadable")) profileDegraded.push("traveller_cards_unreadable");
      }
      const allowedNames = await nameVisibilitySet(sc, shown);
      travelers = ((profiles ?? []) as any[]).map((p) => ({
        id: p.id,
        handle: p.handle ?? null,
        name: (p.id === userId || allowedNames.has(p.id as string)) ? (p.name ?? null) : null,
        avatarUrl: p.avatar_url ?? null,
      }));
    } catch (err) {
      logger.warn({ err }, "layover city presence: traveller cards threw — count served without them");
      if (!profileDegraded.includes("traveller_cards_unreadable")) profileDegraded.push("traveller_cards_unreadable");
    }

    const measured: CityPresence = { count: visible.length, visibleUserIds: visible, travelers };
    const why = [...profileDegraded, ...readDisclosure(publishable).degradedReasons];
    // census L294: cards that could not be read degrade the WHOLE answer. The count
    // is measured, but the answer is not the full measurement, so it is served
    // as a FALLBACK with its reasons rather than as a read.
    return why.length > 0
      ? readDegraded(measured, why as unknown as readonly [string, ...string[]])
      : readValue(measured);
    // (one return, two kinds)
  } catch (err) {
    // Not dead code the way a supabase-js catch is: `publishableUserIds` and
    // `nameVisibilitySet` are ordinary async functions and either may throw.
    logger.warn({ err, userId, city }, "layover city presence threw — serving nobody, and saying so");
    return refuse("presence_threw");
  }
}

// ── GET /api/airport/sessions ─────────────────────────────────────────────────

router.get("/airport/sessions", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    res.json({ sessions: [], featureEnabled: false }); return;
  }

  const statusParam = typeof req.query.status === "string" ? req.query.status : undefined;
  const status = ["active", "completed", "cancelled", "expired"].includes(statusParam ?? "")
    ? statusParam as "active" | "completed" | "cancelled" | "expired"
    : undefined;

  // census L294/C2. The sweep's answer is no longer discarded: `null` means it
  // could not run, and the rows it would have retired are still being listed as
  // live layovers. `swept === null` is the only case that degrades; a sweep that
  // ran and expired nothing is a measurement.
  const swept = status === "active" ? await expireOldSessions(sc) : 0;
  const listed = await listSessions(sc, user.id, status);
  // "You have no layovers" is a claim. An unreadable table cannot make it.
  if (!listed.ok) {
    sendError(res, "degraded_unavailable", "Your layovers could not be loaded. Please try again.");
    return;
  }
  const sweep = expirySweepDisclosure(swept, listed.sessions);
  res.json({
    sessions: listed.sessions,
    featureEnabled: true,
    degraded: sweep.degraded,
    degradedReasons: sweep.degradedReasons,
    possiblyExpiredSessions: sweep.possiblyExpired,
  });
});

// ── GET /api/airport/sessions/active ──────────────────────────────────────────

router.get("/airport/sessions/active", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    res.json({ session: null, featureEnabled: false }); return;
  }

  // census L294/C2 — see the `/sessions` handler above. This endpoint is the
  // one that matters most: `session` is what mounts the whole Layover surface,
  // hard-return countdown included, so a session the sweep failed to retire is
  // a countdown to a flight that has already departed.
  const swept = await expireOldSessions(sc);
  const activeRead = await getActiveSession(sc, user.id);
  // `session: null` is what the client reads as "you are not in a layover
  // right now" and it hides the whole Layover surface — hard-return countdown
  // included. An unreadable table must not produce it.
  if (!activeRead.ok) {
    sendError(res, "degraded_unavailable", "Your active layover could not be loaded. Please try again.");
    return;
  }
  const session = activeRead.session;
  const sweep = expirySweepDisclosure(swept, session ? [session] : []);
  if (!session) {
    res.json({
      session: null,
      featureEnabled: true,
      degraded: sweep.degraded,
      degradedReasons: sweep.degradedReasons,
      possiblyExpiredSessions: sweep.possiblyExpired,
    });
    return;
  }

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;
  // The session is SERVED, not withheld. Hiding a possibly-stale layover would
  // take the countdown from a traveller whose flight has not gone in every case
  // where the flag is wrong, and there is no reading of the flag that is worse
  // than the silence it replaces.
  res.json({
    session,
    airport: publicAirport(airport),
    featureEnabled: true,
    degraded: sweep.degraded,
    degradedReasons: sweep.degradedReasons,
    possiblyExpiredSessions: sweep.possiblyExpired,
  });
});

// ── GET /api/airport/sessions/:id/overview ────────────────────────────────────
// One-shot dashboard payload: session + airport + window + tier + leave advice
// + plan stops + fit + sharing/presence + localized times.

router.get("/airport/sessions/:id/overview", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    res.json({ featureEnabled: false }); return;
  }

  const session = await ownedSessionOr(res, sc, req.params.id, user.id);
  if (!session) return;

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;
  // No landside probe: nothing on this tree measures a route from the airport,
  // and the certified advice reads an absent provenance as "not measured" and
  // says so in `advice.unknowns` (fail-closed by design — see LeaveAdviceFacts).
  // ONE clock read for the whole response. The certified record is FOR an
  // instant, and `localTimes.airportNow` below must be that same instant —
  // two independent reads would let the dashboard's "now" and the deadline it
  // is measured against come from different moments (src/test/splitClockGuard).
  const nowMs   = Date.now();
  const now     = new Date(nowMs);
  const ev      = await evaluateLayoverFeasibility(sc, user.id, session.id, { nowMs, loaded: { session, airport } }); const record = ev.ok ? ev.record : (await consumerLayoverRecord(sc, airport, session, nowMs)) ?? certifySessionFeasibility(airport, session, { nowMs, entry: await sessionEntry(sc, airport, session) }); // census L175 (lane B2-RECS-A): the dashboard's main route evaluates through LayoverFeasibilityService.evaluate() like /safety; an ENDED session (evaluate refuses it) is certified by the same legacy line and never stored
  const stops   = await stopsOr503(sc, res, session.id);
  if (!stops) return;
  const planFit = computePlanFit(record, stops);
  const tz      = airport.timezone ?? "UTC"; const persisted = ev.ok ? overviewPersistOutcome(ev.storage) : await endedOverviewPersisted(sc); // §20 — THIS is the call that tells the traveller, so this is where the telling is recorded: the persistDecision call is evaluate()'s now (census L175, foot of this file); see the `persisted` field below

  // Same gate as GET /presence, for the same reason: `share_city_status` is the
  // session-time choice and the gate is the current one. The overview published
  // othersInCity off the stale flag alone.
  const overviewGate = discloseSharingGate(await evaluateSharingGate(sc, { userId: user.id, tripId: session.tripId }));
  const ladderEnabled = await isFlagEnabled(sc, "layover_presence_ladder_enabled");
  // D-PRESENCE-K-4: the SAME count door as GET /:id/presence — never `cityPresence`'s live, per-viewer count.
  const counted = overviewGate.allowed && session.shareCityStatus
    ? await presenceCountForViewer(sc, { viewerId: user.id, tripId: session.tripId ?? null, city: (airport.city !== "Unknown" ? airport.city : session.manualCity) ?? null, ladderEnabled, nowMs })
    : null;
  const presence = disclosePresence({
    gate: overviewGate,
    sessionOptedIn: session.shareCityStatus,
    ladderEnabled,
    count: counted?.ok ? counted.count : null,
    countWithheld: counted === null ? null : counted.ok ? counted.withheld : "unreadable",
    travelers: [],
  });

  res.json({
    ok: true,
    featureEnabled: true,
    session,
    airport: publicAirport(airport),
    window: serializeEnvelope(record),
    advice: {
      verdict:     record.verdict,
      reasons:     record.reasons,
      unknowns:    record.unknowns,
      reasonCodes: record.reasonCodes,
      disclaimer:  record.disclaimer,
      engineVersion: record.engineVersion,
    },
    certification: certificationHeader(record), landsideGate: record.landsideGate, layoverState: layoverStateOf(record, session.status, stops.some((s: { insideAirport?: boolean }) => s.insideAirport !== true)), ...(await overviewLifecycle(sc, session.id, session.status, record, stops.some((s: { insideAirport?: boolean }) => s.insideAirport !== true), nowMs)), // census L39/L40: the §5 graph beside the projection (shadow-logged; published only under layover_lifecycle_machine_enabled) — §5 the guard and §4.1 the state it decides, from the same record
    estimates:     record.estimates, snapshotId: snapshotIdFor(session.id, record.inputHash), snapshotComparable: canonicalOutcomeOf(record)?.canonical === true /* only a record the canonical door served or stored keeps its id across reads (both canonical flags on AND no refusal); otherwise this id is new per GET and comparing it to the routed answer's says nothing (2026-10-22: the routed map read "plan has changed" forever) */, persisted: persisted.ok ? { state: persisted.state, unwritten: persisted.unwritten } : { state: "not_stored" as const, reason: persisted.reason }, // §20 — the SAME three-valued shape GET /:id/safety publishes; "stored", "off" and "could not store" are different facts and a client showing one thing for all three repeats §23.1 a layer up
    // The dashboard's copy of the §2.1/§22 disclosure — see GET /:id/safety.
    airportIntelligence: airportIntelligence(record),
    stops: await mapBandedStops(sc, airport, record, stops), // census L67: bandPlanStops, plus the §13 map band under layover_map_bands_enabled
    planFit, ...(await mapBudgetChipsField(sc, record, stops)), // census-layover L118: `mapBudgetChips` — the time-budget chips the map may OFFER (only under layover_map_budget_chips_enabled, 3785 seeded FALSE; OFF: no key)
    share: {
      enabled: session.shareCityStatus, intentsEnabled: await isFlagEnabled(sc, "layover_presence_intents_enabled"), // census L129: whether the L1 intents surface exists here; read as a literal for check:flag-polarity
      othersInCity: presence.count, othersInCityWithheld: presence.countWithheld, // D-PRESENCE-K-4: >= k from the hourly snapshot, or null and why
    },
    // The server half of §15 and §16, which had no server half at all: the
    // posture the client should take now, and a bundle that carries its own
    // certifiedAt/staleAfter/inputHash so an offline client can say how old its
    // answer is instead of presenting a stale deadline as current.
    ...(await reentryContextFor(sc, session, record, nowMs)), safeReturn: safeReturnPosture(record), safeReturnProduct: await layoverSafeReturnProductState(sc,user.id,session.id), crewAbortNotice: await crewAbortNoticeCapability(sc, user.id, session.id, nowMs, session.tripId ?? null), buddyAbortNotice: await buddyAbortNoticeCapability(sc,user.id,session.id,nowMs), disruption: await overviewDisruption(sc, session.id, user.id), // census-layover L144: whether "tell my crew" may be OFFERED at the abort (flag + a live crew joined with this session); L148 (round 2): `disruption` is the SERVER's §15.2 memory from the ledger POST /:id/disruption writes, `unknown` when unreadable (foot of this file)
    // §8 — the same outer edge, from the same certified window. The dashboard's
    // copy: a traveller who sees fewer landside cards than a city has places
    // can read the bound that removed them.
    ...publishedSafeEnvelope(airport, record), // `safeEnvelope` + `safeEnvelopeGate`: WITHHELD under a closed landside gate, and not to be called "safe" under a cautionary one (foot of this file)
    offlineBundle: buildOfflineBundle({
      session,
      airport,
      record,
      hardReturnLocal: formatLocalTime(tz, record.deadline.hardReturnTime),
      stops, crew: await activeCrewForUser(sc, user.id, new Date(nowMs).toISOString()), flight: await readDepartureFlight(sc, session), // census L153: the onward flight's last recorded observation; §48 L154: the owner's OWN crew; a failed read is "crew_unreadable", not "no crew"
    }),
    returnReminderAt: session.returnReminderAt, returnAlertPolicy: returnAlertPolicy(await serverSendsReturnReminders(sc)), // census L18/L99/L41: the §15 rung each phone-scheduled alert fires at, and the materiality threshold, as data (additive; sends nothing)
    // §24 L265 — the material-change threshold, published on the read the
    // dashboard performs on every mount and every pull-to-refresh.
    //
    // A reminder is scheduled 30 minutes before the certified hard return and
    // then never re-examined, so a traveller who moves their flight 15 minutes
    // EARLIER keeps a notification that fires fifteen minutes into the window
    // it was meant to open — while the footer still reads "Reminder set". The
    // server stores the fire time, so the server is where the drift is visible.
    // Below the threshold this answers `keep`, which is the suppression half of
    // the same requirement.
    reminder: reminderDisposition({
      reminderAt: session.returnReminderAt,
      hardReturnTime: record.deadline.hardReturnTime,
      returnState: record.envelope.returnState,
      nowMs,
    }),
    localTimes: {
      timezone:       tz,
      airportNow:     formatLocalTime(tz, now),
      airportToday:   localDayString(tz, now),
      arrivalLocal:   formatLocalTime(tz, new Date(session.arrivalTime)),
      arrivalDay:     localDayString(tz, new Date(session.arrivalTime)),
      departureLocal: formatLocalTime(tz, new Date(session.departureTime)),
      departureDay:   localDayString(tz, new Date(session.departureTime)),
      boardingLocal:  session.boardingTime ? formatLocalTime(tz, new Date(session.boardingTime)) : null,
      hardReturnLocal: formatLocalTime(tz, record.deadline.hardReturnTime),
    },
  });
});

// ── Mini-itinerary plan stops ─────────────────────────────────────────────────

const stopCreateSchema = z.object({
  title:         z.string().min(1).max(200),
  description:   z.string().max(500).optional().nullable(),
  durationMin:   z.number().int().min(5).max(720),
  // NO `.default(0)`. That default is where a journey nobody had measured
  // became a measured zero (census L47): the column is NOT NULL, so the
  // unknown had to die somewhere, and it died here silently. It is now absent
  // until `landsideTravelRefusal` decides whether absence is allowed.
  travelMin:     z.number().int().min(0).max(240).optional(),
  locationLabel: z.string().max(300).optional().nullable(),
  insideAirport: z.boolean().optional().default(false),
  lat:           z.number().min(-90).max(90).optional().nullable(),
  lng:           z.number().min(-180).max(180).optional().nullable(),
  placeId:       z.string().uuid().optional().nullable(),
});
const stopUpdateSchema = stopCreateSchema.partial();
const MAX_STOPS = 12;

/**
 * The one rule that keeps `layover_plan_stops` free of fabricated legs: a stop
 * OUTSIDE the airport must arrive with a travel time.
 *
 * `travel_min INTEGER NOT NULL DEFAULT 0` cannot store "unstated", so the
 * choice at the write boundary is between storing a zero that later reads as a
 * measurement and refusing the write. Refusing is the honest one — the stop is
 * the traveller's own, they know roughly how far it is, and `computePlanFit`
 * would otherwise be asked to certify a plan whose journeys were never stated.
 * Airside stops need nothing: their zero is a fact.
 *
 * Returns the message to refuse with, or `null` when the write may proceed.
 */
function landsideTravelRefusal(insideAirport: boolean, travelMin: number | null | undefined): string | null {
  if (insideAirport) return null;
  if (typeof travelMin === "number" && travelMin > 0) return null;
  return "A stop outside the airport needs a travel time — how long it takes to get there.";
}

/** Shared guard: flag on, session exists & owned. Returns null after replying. */
async function requireOwnedSession(req: any, res: any): Promise<{ sc: any; user: any; session: LayoverSession } | null> {
  const auth = await requireUser(req, res);
  if (!auth) return null;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return null; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    sendError(res, "feature_disabled"); return null;
  }
  const session = await ownedSessionOr(res, sc, req.params.id, user.id);
  if (!session) return null;
  return { sc, user, session };
}

async function respondWithStops(res: any, sc: any, session: LayoverSession) {
  const airport = await airportOr503(sc, res, session);
  if (!airport) return;
  const record  = (await consumerLayoverRecord(sc, airport, session, Date.now())) ?? certifySessionFeasibility(airport, session, { nowMs: Date.now(), entry: await sessionEntry(sc, airport, session) });
  const stops   = await stopsOr503(sc, res, session.id);
  if (!stops) return;
  res.json({
    ok: true,
    stops: await mapBandedStops(sc, airport, record, stops), // census L67: bandPlanStops, plus the §13 map band under layover_map_bands_enabled
    planFit: computePlanFit(record, stops),
    certification: certificationHeader(record),
  });
}

router.get("/airport/sessions/:id/stops", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  await respondWithStops(res, ctx.sc, ctx.session);
});

router.post("/airport/sessions/:id/stops", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;
  if (!await isFlagEnabled(sc, "layover_plans_enabled")) {
    sendError(res, "feature_disabled", "Layover plans are not yet enabled"); return;
  }

  const parsed = stopCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid stop");
    return;
  }

  if (refusedAsEnded(res, session)) return; const travelRefusal = landsideTravelRefusal(parsed.data.insideAirport, parsed.data.travelMin);
  if (travelRefusal) { sendError(res, "invalid_payload", travelRefusal); return; }

  // `existing.length` is BOTH the cap check and the new row's stop_order, so an
  // unreadable read would bypass the 12-stop limit and write a duplicate order.
  const existing = await stopsOr503(sc, res, session.id);
  if (!existing) return;
  if (existing.length >= MAX_STOPS) {
    sendError(res, "invalid_payload", `A layover plan can have at most ${MAX_STOPS} stops`);
    return;
  }

  const added = await writePlanStop(res, sc, session, {
    recommendation_id: null,
    title:          parsed.data.title,
    description:    parsed.data.description ?? null,
    // No place in the order: it goes to the end.
    duration_min:   parsed.data.durationMin,
    // Airside: 0 is the fact. Landside: the refusal above guarantees a figure.
    travel_min:     parsed.data.insideAirport ? 0 : parsed.data.travelMin,
    location_label: parsed.data.locationLabel ?? null,
    inside_airport: parsed.data.insideAirport,
    lat:            parsed.data.lat ?? null,
    lng:            parsed.data.lng ?? null,
    place_id:       parsed.data.placeId ?? null,
    source:         "user",
  }, existing);
  if (!added) return;

  await emitLayoverEvent(sc, session.id, user.id, "plan_stop_added", { title: parsed.data.title });
  await respondWithStops(res, sc, session);
});

router.post("/airport/sessions/:id/stops/from-recommendation", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;
  if (!await isFlagEnabled(sc, "layover_plans_enabled")) {
    sendError(res, "feature_disabled", "Layover plans are not yet enabled"); return;
  }

  const recId = typeof req.body?.recommendationId === "string" ? req.body.recommendationId : null;
  if (!recId) { sendError(res, "invalid_payload", "recommendationId is required"); return; } if (refusedAsEnded(res, session)) return;

  // Same moderation boundary as the list read: an admin-hidden recommendation
  // must not be addable to a plan either, or the suppression is one API call
  // wide. A client holding an id from before the hide would otherwise still get
  // the row. `.error` is checked because supabase-js resolves on a DB error,
  // which would otherwise read as "not found" and mask a real fault.
  const { data: rec, error: recError } = await sc
    .from("layover_recommendations")
    .select("*")
    .eq("id", recId)
    .eq("session_id", session.id)
    .neq("status", USER_HIDDEN_RECOMMENDATION_STATUS)
    .maybeSingle();
  if (recError) { sendError(res, "db_error", recError.message); return; }
  if (!rec) { sendError(res, "not_found", "Recommendation not found for this session"); return; }
  const open = await ideasOfOpenAuthors(sc, user.id, [rec as { place_id?: string | null }]); if (!open) { sendError(res, "degraded_unavailable", "This idea could not be checked. Please try again."); return; } if (open.length === 0) { sendError(res, "not_found", "Recommendation not found for this session"); return; } // nor may it name the place of somebody the list leaves out
  // `existing.length` is BOTH the cap check and the new row's stop_order, so an
  // unreadable read would bypass the 12-stop limit and write a duplicate order.
  const existing = await stopsOr503(sc, res, session.id);
  if (!existing) return;
  if (existing.some((s) => s.recommendationId === recId)) { // a second tap, or a repeat after a lost reply
    await respondWithStops(res, sc, session);
    return;
  }
  if (existing.length >= MAX_STOPS) {
    sendError(res, "invalid_payload", `A layover plan can have at most ${MAX_STOPS} stops`);
    return;
  }

  // The card's own silence must not become the plan's measured zero. A landside
  // recommendation with no travel time is refused for the same reason a manual
  // landside stop without one is (census L47); the `?? 0` / `?? 30` here were
  // the from-recommendation copy of that laundering.
  const recInside = Boolean((rec as any).inside_airport);
  const recTravel = Number((rec as any).travel_time_min);
  const recDwell  = Number((rec as any).activity_time_min);
  const recRefusal = landsideTravelRefusal(recInside, Number.isFinite(recTravel) ? recTravel : null);
  if (recRefusal) {
    sendError(res, "invalid_payload", "This idea has no travel time yet, so it cannot be timed into a plan.");
    return;
  }
  if (!Number.isFinite(recDwell) || recDwell <= 0) {
    sendError(res, "invalid_payload", "This idea has no duration yet, so it cannot be timed into a plan.");
    return;
  }
  if (!recInside && !(await landsideAdmissionOr409(sc, res, session))) return; /* L48/L77/L243 (LAYOVER 165 B2-CURATE): a landside card enters a plan only while the certified record admits landside */ if (!await recommendationPairingOr409(sc, res, session.id, rec as Record<string, unknown>, req.body?.snapshotId)) return; /* census L296 (App C5): the WRITE below certifies this card into the plan, so it is the one step that needs the snapshot the card was returned with; the refusals above write nothing */ if (!await recommendationAvailabilityOr409(sc, res, session.id, rec as Record<string, unknown>)) return; /* census L50/L97 (lane B2-RECS-A): a BLOCKED, SUPERSEDED, EXPIRED or STALE card is never added — this route is not a way around the status (foot of file) */
  const added = await writePlanStop(res, sc, session, {
    lat: null, lng: null,
    title:             (rec as any).title,
    description:       (rec as any).description ?? null,
    // No place in the order: it goes to the end.
    duration_min:      Math.min(720, Math.max(5, recDwell)),
    travel_min:        recInside ? 0 : Math.min(240, recTravel),
    location_label:    (rec as any).location_label ?? null,
    inside_airport:    Boolean((rec as any).inside_airport),
    place_id:          (rec as any).place_id ?? null,
    recommendation_id: recId,
    source:            "recommendation",
  }, existing);
  if (!added) return;

  if (added === "added") await emitLayoverEvent(sc, session.id, user.id, "plan_stop_added", { recommendationId: recId });
  await respondWithStops(res, sc, session);
});

router.patch("/airport/sessions/:id/stops/:stopId", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;

  const parsed = stopUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid update");
    return;
  } if (refusedAsEnded(res, session)) return;

  const patch: Record<string, unknown> = {};
  const d = parsed.data;

  // The landside rule has to be checked against the MERGED row, not the patch:
  // `insideAirport: false` on its own turns a lawful airside 0 into an unstated
  // landside one, and `travelMin: 0` on its own erases a stated leg. Either
  // would put the plan-fit verdict back on a journey nobody measured (L47), so
  // the current row is read first and the rule applied to what the row WOULD
  // become. An unreadable read refuses rather than guessing at the merge.
  const existingStop = await sc
    .from("layover_plan_stops")
    .select("travel_min, inside_airport")
    .eq("id", req.params.stopId)
    .eq("session_id", session.id)
    .maybeSingle();
  if (existingStop.error) {
    sendError(res, "degraded_unavailable", "Your layover plan could not be loaded. Please try again."); return;
  }
  if (!existingStop.data) { sendError(res, "not_found", "Stop not found"); return; }
  const mergedInside = d.insideAirport !== undefined
    ? d.insideAirport : Boolean((existingStop.data as any).inside_airport);
  const mergedTravelRaw = d.travelMin !== undefined
    ? d.travelMin : Number((existingStop.data as any).travel_min);
  const patchRefusal = landsideTravelRefusal(
    mergedInside, Number.isFinite(Number(mergedTravelRaw)) ? Number(mergedTravelRaw) : null,
  );
  if (patchRefusal) { sendError(res, "invalid_payload", patchRefusal); return; }

  if (d.title         !== undefined) patch.title          = d.title;
  if (d.description   !== undefined) patch.description    = d.description;
  if (d.durationMin   !== undefined) patch.duration_min   = d.durationMin;
  if (d.travelMin     !== undefined) patch.travel_min     = d.travelMin;
  if (d.locationLabel !== undefined) patch.location_label = d.locationLabel;
  if (d.insideAirport !== undefined) patch.inside_airport = d.insideAirport;
  if (d.lat           !== undefined) patch.lat            = d.lat;
  if (d.lng           !== undefined) patch.lng            = d.lng;
  // Moving a stop airside makes its landside leg meaningless; leaving the old
  // figure would keep charging the plan for a journey that is no longer taken.
  if (d.insideAirport === true && d.travelMin === undefined) patch.travel_min = 0;

  const changed = await changePlanStop(
    res,
    sc,
    session,
    req.params.stopId,
    patch,
    !mergedInside && Boolean((existingStop.data as any).inside_airport), // it leaves the airport with this
  );
  if (!changed) return;

  await emitLayoverEvent(sc, session.id, user.id, "plan_stop_updated", { stopId: req.params.stopId });
  await respondWithStops(res, sc, session);
});

router.delete("/airport/sessions/:id/stops/:stopId", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx; if (refusedAsEnded(res, session)) return;

  const { data: removed, error } = await sc
    .from("layover_plan_stops")
    .delete()
    .eq("id", req.params.stopId)
    .eq("session_id", session.id)
    .select("id")
    .maybeSingle();
  if (error) { sendError(res, "db_error", error.message); return; }
  if (!removed) { await answerStopGone(sc, res, session, req.params.stopId); return; }

  // Compact remaining order.
  const remainingRead = await loadStops(sc, session.id);
  // The stop is already deleted. A failed compaction leaves a gap in
  // stop_order, which is cosmetic and self-heals on the next successful pass —
  // so this one logs and carries on rather than 503-ing a completed delete.
  const remaining = remainingRead.ok ? remainingRead.stops : [];
  if (!remainingRead.ok) logger.warn({ sessionId: session.id }, "stop-order compaction skipped — layover_plan_stops unreadable");
  for (let i = 0; i < remaining.length; i++) {
    if (remaining[i].stopOrder !== i) {
      await sc.from("layover_plan_stops").update({ stop_order: i }).eq("id", remaining[i].id).eq("session_id", session.id);
    }
  }

  await emitLayoverEvent(sc, session.id, user.id, "plan_stop_removed", { stopId: req.params.stopId });
  await respondWithStops(res, sc, session);
});

router.post("/airport/sessions/:id/stops/reorder", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;

  const orderedIds = Array.isArray(req.body?.orderedIds)
    ? (req.body.orderedIds as unknown[]).filter((x): x is string => typeof x === "string")
    : null;
  if (!orderedIds || orderedIds.length === 0) {
    sendError(res, "invalid_payload", "orderedIds is required"); return;
  } if (refusedAsEnded(res, session)) return;

  const current = await stopsOr503(sc, res, session.id);
  if (!current) return;
  const currentIds = new Set(current.map((s: any) => s.id));
  const sameSet = orderedIds.length === current.length && orderedIds.every((id) => currentIds.has(id));
  if (!sameSet) {
    sendError(res, "invalid_payload", "orderedIds must contain exactly the current stop ids");
    return;
  }

  for (let i = 0; i < orderedIds.length; i++) {
    { const { error: refused } = await sc.from("layover_plan_stops")
      .update({ stop_order: i, updated_at: new Date().toISOString() })
      .eq("id", orderedIds[i])
      .eq("session_id", session.id); if (refused) { sendError(res, "db_error", refused.message); return; } }
  }

  await emitLayoverEvent(sc, session.id, user.id, "plan_reordered", { count: orderedIds.length });
  await respondWithStops(res, sc, session);
});

// ── §10 TRAVELLER OBSERVATIONS ────────────────────────────────────────────────
//
// GET  /api/airport/sessions/:id/observations  — reconciled truth for this airport
// POST /api/airport/sessions/:id/observations  — report what you can see
//
// Census-layover L82 ("Traveler observation — checkpoint timing, queue report,
// closure; confidence-weighted") has read, every pass: "The class exists and is
// confidence-weighted the way the spec asks (trust × decay), with a
// corroboration floor above it. There is NO SUBMISSION SURFACE — no route, no
// screen, nothing a traveller can report from." These two routes are that
// surface, and `services/layover/LayoverObservationService.ts` is the writer
// migration 2860's ORDERING section said would come after it.
//
// ── WHY THESE HANG OFF A SESSION AND NOT OFF A BARE AIRPORT ──────────────────
// An observation is a claim about a place, and the cheapest way to make a false
// one is from an armchair. Scoping the write to the reporter's OWN LAYOVER
// SESSION means the server already knows, without asking and without a location
// permission, that this person told us they are at this airport inside this
// window. It is not proof of presence — nothing here is — but it raises the
// cost of a fabricated queue report from "send a POST" to "run a layover", and
// it costs the honest traveller nothing, because the only surface that shows
// these reports is the layover dashboard they are already on.
//
// It also supplies the airport ref without a second lookup, and it reuses
// `requireOwnedSession`, so the authorization story is the one every other
// session-scoped route in this file already has.
//
// ── WHAT A TRAVELLER MAY WRITE, AND WHAT THEY MAY NOT ────────────────────────
// `TRAVELLER_SUBMITTABLE_FACT_TYPES` is derived from the fact vocabulary as
// exactly the TRAVELER_OBSERVATION class — checkpoint timing, queue report,
// closure. A traveller cannot write a FAST_LIVE or OPERATIONAL_SEMI_LIVE fact:
// those carry a shorter TTL and a place in `liveConditionsFrom` that were
// designed for an instrumented feed, and a community reading filed under one
// would reach the safety buffer with a freshness it has not earned.
//
// `observerKind` is forced to "community" by the service and is NOT a request
// field. A client that could name its own observer kind could claim to be an
// official feed, whose trust weight is 1.0 against community's 0.3.
//
// ── WHAT THIS DELIBERATELY DOES NOT DO ───────────────────────────────────────
// It does not feed `liveConditionsFrom`, so no reported queue moves a return
// deadline today. That wiring is L81's ("Fast live … no producer"), it changes
// a SAFETY number, and it is an owner decision rather than a side effect of
// giving travellers somewhere to report. Recorded in docs/BUILD-BACKLOG.md.

const observationSubmitSchema = z.object({
  factType: z.string().min(1).max(64),
  // No `.default(...)` anywhere in here. Every field is a measurement the
  // traveller makes; a default would be this route inventing one, which is the
  // defect census L47 and L293 were both opened for.
  value: z.number().finite(),
  // The idempotency key of migration 2982. Client-supplied and REQUIRED: a
  // server-minted one would be a fresh value on every retry and would dedupe
  // nothing, which is the whole reason the column exists.
  submissionToken: z.string().min(8).max(128),
});

/**
 * The string an observation about this airport is filed under.
 *
 * 2860: "IATA code, or a profile id. Whatever it is, it must be the same
 * string." IATA first because it is the readable one and the one a second
 * producer (an operator feed) would naturally use; the profile id is the
 * fallback for a row without a code.
 *
 * `null` when the airport is the generic fallback profile — `UNK` is not an
 * airport, it is the absence of one, and pooling every unidentified airport's
 * reports under a single ref would let a queue reported in one country
 * corroborate a queue in another.
 */
function observationAirportRef(airport: AirportProfile): string | null {
  if (airport.iataCode && airport.iataCode !== "UNK") return airport.iataCode;
  if (airport.id) return airport.id;
  return null;
}

/** The shape both routes publish, so the client has one thing to parse. */
function observationFactPayload(outcome: ReconciliationOutcome) {
  return {
    factType: outcome.factType,
    factClass: outcome.factClass,
    truthVersion: outcome.truthVersion,
    // null is an HONEST ABSENCE and is rendered as one. It means either that
    // nothing unexpired exists, or that what exists sits below the
    // corroboration floor — `reconcile` does not publish a value it will not
    // stand behind, and this route does not invent one.
    truth: outcome.truth,
    corroboration: outcome.corroboration,
    conflictBetween: outcome.conflictBetween,
    rulesApplied: outcome.rulesApplied,
  };
}

/**
 * The crowd-report channel's own gate (migration 3513, seeded TRUE).
 *
 * DELIBERATELY NOT IN `requireOwnedSession`. That guard is shared by every route
 * in this router — sessions, stops, plans, crew, the dashboard — and putting
 * this check there would recreate the exact defect 3513 exists to remove: one
 * switch for "stop crowd reports" and "stop Layover". Both observation handlers
 * call this, and nothing else does.
 *
 * FAIL-CLOSED, AND THAT IS THE POINT. `crowdReportsEnabled` reads through
 * `isFlagEnabled`, which answers false for a flag that is off, for a missing
 * row, and for a `feature_flags` it could not read. A check that cannot
 * establish its result must refuse, so all three refuse. The read itself lives
 * in the service beside the flag literal, so `check:flag-polarity` can resolve
 * which flag is being read — see that function's own note.
 *
 * `degraded_unavailable` AND NOT `feature_disabled`, for a reason the collapse
 * above forces: this call site cannot tell "an operator closed the channel"
 * from "we could not look", so it must not claim either. `feature_disabled`
 * would be us asserting an operator decision on the strength of an outage. The
 * message says what the traveller needs — reports are paused, their own plan is
 * not — and makes no claim about which of the two it is.
 *
 * Returns true when the handler must stop; the refusal has already been sent.
 */
async function crowdReportsClosed(sc: any, res: any): Promise<boolean> {
  if (await crowdReportsEnabled(sc)) return false;
  sendError(res, "degraded_unavailable", CROWD_REPORTS_CLOSED_MESSAGE);
  return true;
}

router.get("/airport/sessions/:id/observations", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, session } = ctx;
  if (await crowdReportsClosed(sc, res)) return;

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;
  const airportRef = observationAirportRef(airport);
  if (!airportRef) {
    sendError(res, "degraded_unavailable", "We do not have this airport on file yet, so reports cannot be grouped for it.");
    return;
  }

  const nowMs = Date.now();
  const facts = [];
  for (const factType of TRAVELLER_SUBMITTABLE_FACT_TYPES) {
    const read = await reconcileAirportFact(sc, airportRef, factType, nowMs);
    // A FAILED READ IS A REFUSAL, NOT AN EMPTY LIST. Serving `truth: null` here
    // would tell a traveller "nobody has reported anything" on the strength of
    // an outage — the exact defect §21.4 and §23.1 of the census found four
    // times over on this domain.
    if (!read.ok) {
      sendError(res, "degraded_unavailable", "Live reports for this airport could not be loaded. Please try again.");
      return;
    }
    facts.push(observationFactPayload(read.outcome));
  }

  res.json({
    ok: true,
    airportRef,
    submittableFactTypes: TRAVELLER_SUBMITTABLE_FACT_TYPES,
    rateLimit: OBSERVATION_RATE_LIMIT,
    facts,
  });
});

router.post("/airport/sessions/:id/observations", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;
  // Before the payload is even parsed: a closed channel must not write, and must
  // not answer a validation complaint that implies it would have written.
  if (await crowdReportsClosed(sc, res)) return;

  const parsed = observationSubmitSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid report");
    return;
  }
  // Checked here rather than in the zod schema so the refusal can name the
  // types that ARE allowed; a bare enum mismatch tells the client nothing.
  if (!isTravellerSubmittableFactType(parsed.data.factType)) {
    sendError(
      res,
      "invalid_payload",
      `factType must be one of: ${TRAVELLER_SUBMITTABLE_FACT_TYPES.join(", ")}`,
    );
    return;
  }

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;
  const airportRef = observationAirportRef(airport);
  if (!airportRef) {
    sendError(res, "degraded_unavailable", "We do not have this airport on file yet, so reports cannot be grouped for it.");
    return;
  }

  const result = await submitTravellerObservation(
    sc,
    {
      userId: user.id,
      airportRef,
      factType: parsed.data.factType,
      value: parsed.data.value,
      submissionToken: parsed.data.submissionToken,
    },
    Date.now(),
  );

  if (!result.ok) {
    if (result.kind === "unavailable") {
      // Retryable and said so. The report was NOT stored — in particular it was
      // not stored unscreened, because the rate limit is a property of the
      // corpus and a write without the corpus is a write without the limit.
      sendError(res, "degraded_unavailable", "Your report could not be checked just now. Please try again.");
      return;
    }
    if (result.kind === "write_failed") {
      sendError(res, "db_error", result.message);
      return;
    }
    // A screening rejection is the traveller's answer, not a server fault, so
    // each one gets a sentence rather than a code. `rate_limited` is 429; the
    // rest are the client having sent something the channel will not hold.
    const REJECTION_MESSAGE: Record<string, string> = {
      implausible_value: "That reading is outside the range this channel accepts.",
      not_finite: "That reading is not a number.",
      unknown_fact_type: "That is not something travellers can report here.",
      bad_timestamp: "Your report could not be timed.",
      future_dated: "Your report is dated in the future.",
      expired: "Your report is older than this kind of fact stays useful for.",
      duplicate_id: "That report has already been recorded.",
      rate_limited: `You have reported this recently. This channel accepts ${OBSERVATION_RATE_LIMIT.maxPerWindow} reports of the same kind every ${OBSERVATION_RATE_LIMIT.windowMinutes} minutes.`,
    };
    const message = REJECTION_MESSAGE[result.reason] ?? "That report could not be accepted.";
    // `rate_limited` is a first-class code in lib/http (429); everything else
    // here is the client having sent something this channel will not hold.
    // Routed through sendError rather than a hand-built body so the refusal
    // envelope is the same one every other route in this file emits.
    sendError(res, result.reason === "rate_limited" ? "rate_limited" : "invalid_payload", message);
    return;
  }

  // The audit trail this file keeps for every consequential layover action. The
  // VALUE is recorded; the observer handle is NOT, because layover_events
  // carries `user_id NOT NULL` and writing the handle beside the user id would
  // reconstruct, in a second table, exactly the link migration 2860 keeps out
  // of the first one.
  await emitLayoverEvent(sc, session.id, user.id, "airport_observation_reported", {
    airportRef,
    factType: parsed.data.factType,
    value: parsed.data.value,
    duplicate: result.duplicate,
  });

  res.json({
    ok: true,
    airportRef,
    // TRUE when migration 2982's idempotency key caught a retry. The report was
    // already stored, so this is a success, not an error — a client shown an
    // error here would retry a write that had already succeeded.
    duplicate: result.duplicate,
    fact: observationFactPayload(result.outcome),
  });
});

// ── §14 LAYOVER CREW ──────────────────────────────────────────────────────────
//
// GET  /api/airport/sessions/:id/crew             — my crew + certified plan, or open crews here
// POST /api/airport/sessions/:id/crew             — form a crew
// POST /api/airport/sessions/:id/crew/:crewId/join
// POST /api/airport/sessions/:id/crew/leave
//
// census-layover L28/L29 (`layover_crews`, `layover_crew_members`) read
// "Absent."; L185/L186/L188 score `LayoverCrewService.create/join/leave`
// NOT-BUILT with the one-word reason "No crew."; L131 (§14 "L3 crew formed")
// likewise. The §14.1 CONSTRAINT SOLVER was never the missing part —
// `services/airport/LayoverCrewService.ts` has implemented `sharedReturnBy`,
// `certifyCrewPlan`, per-branch feasibility and split plans for a year of
// census passes, purely, with members as an argument. These routes give it
// members. Storage is migration 2984; the store is
// `services/layover/LayoverCrewStore.ts`.
//
// ── THE SHARED DEADLINE IS A MINIMUM, AND IT IS NOT COMPUTED HERE ────────────
// §14.1: `shared_return_by = min(member.required_return_by)`. Each member's
// `required_return_by` comes from `certifySessionFeasibility` over THEIR OWN
// session and airport — the same single canonical derivation every other
// surface in this file uses. This route assembles records and hands them to
// `certifyCrewPlan`; it does not compare a time to another time anywhere.
//
// A member whose record could not be produced is passed as `record: null`, NOT
// dropped. `sharedReturnBy` then returns null for the whole crew, deliberately:
// a minimum taken over the members we happened to be able to read is a LATER
// deadline than the truth, and that is the one direction a safety minimum must
// never move. Absent is refusable; a wrong later time is not.
//
// ── WHO A MEMBER MAY SEE ─────────────────────────────────────────────────────
// Membership is the FIRST of three gates, not the only one. Names and avatars
// go through exactly the pipeline `cityPresence` uses — blocks in both
// directions, `publishableUserIds` (sharing paused / ghost mode), and
// `nameVisibilitySet` — so a crewmate who has since paused sharing is a
// participant in the arithmetic and not a face on a card. The crew tables
// themselves carry no policy and no client grant (2984), so this route layer is
// the only answer to the question rather than the stricter of two.
//
// ── WHAT IS NOT HERE ─────────────────────────────────────────────────────────
// No chat: §14's "shared chat" belongs to Telegraph's threads, which exist and
// already handle E2EE. No location of any precision: L124 gates a crew member's
// position on an explicit temporary permission whose grant store does not
// exist, and `meeting_point_label` is a label ("Terminal 2 food court"), not a
// position. Neither table has a coordinate column and 2984 asserts it.

/**
 * The entry corridor for the traveller whose session this is.
 *
 * ONE call per request, next to the one `certifySessionFeasibility`, so the
 * entry fact a response publishes is the entry fact its verdict was computed
 * from. Two reads would be how two numbers in one response stop agreeing —
 * the same reason `liveConditions` is read once.
 */
async function sessionEntry(
  sc: any,
  airport: AirportProfile,
  session: LayoverSession,
): Promise<EntryEligibility> {
  return resolveLayoverEntry(sc, session.userId, layoverAirportCountry(airport));
}

const crewCreateSchema = z.object({
  title: z.string().min(1).max(120),
  meetingPointLabel: z.string().min(1).max(200).optional().nullable(), /** Is the meeting point inside the airport? The same question, with the same name, a plan stop answers with `insideAirport`. The label is free text nothing here can classify, so the CREATOR says; unstated is `unstated`, never guessed. NOT STORED (no column) — it is used once, to decide whether setting this meeting point needs the landside gate. */ meetingPointInsideAirport: z.boolean().optional().nullable(),
  maxMembers: z.number().int().min(2).max(12).optional(),
});

/**
 * THE CREW FEATURE'S ONE CERTIFICATION SITE.
 *
 * Both crew paths need a certified record — the founder's, to bound the crew's
 * life by their layover, and every member's, to take §14.1's minimum — and both
 * go through here rather than each calling `certifySessionFeasibility`
 * directly.
 *
 * That is not tidiness. `src/test/layoverFeasibilityRecord.test.ts` pins the
 * number of certification call sites in this file to a NAMED list of handlers,
 * and its comment says why a bare count was not enough: "it cannot tell a NEW
 * handler that certifies once from an OLD handler that started certifying
 * twice". A crew is the first thing in this file that legitimately certifies
 * more than one session in one request — once per member — so it is given ONE
 * site that the ratchet can name, instead of scattering call sites that would
 * each have to be argued for separately.
 */
/**
 * NO ENTRY FACT HERE, deliberately.
 *
 * Every other certification site in this file resolves the corridor for the
 * traveller making the request. This one certifies OTHER PEOPLE's sessions, and
 * resolving their corridors would mean reading a crewmate's `traveler_passports`
 * through the service client and publishing a verdict derived from their
 * nationality to everyone else in the crew. §14's crew surface discloses a face
 * only through the same three gates `cityPresence` uses; a passport position is
 * not something it may disclose at all.
 *
 * WHAT LEAVING IT OUT COSTS (it used to cost nothing; that stopped being true on
 * 2026-10-06): `certifyCrewPlan` now reads each member's landside GATE for a branch
 * with a stop outside the airport. With no entry fact a member's gate is never `open`
 * — at best `caution` — and a REFUSED border is not seen as `closed`. `crewPayload`
 * certifies the EMPTY plan, so nothing is published from that yet. Owner question.
 */
async function certifyCrewMemberRecord(
  airport: AirportProfile,
  session: LayoverSession,
  nowMs: number, sc: any,
): Promise<LayoverFeasibilityRecord> {
  return certifySessionFeasibility(airport, session, { nowMs, liveConditions: await resolveLayoverLiveConditions(sc, airport, session, nowMs) });
}

/** The crew's own life, bounded by the founder's layover. */
function crewExpiryFor(record: LayoverFeasibilityRecord, nowMs: number): string {
  // The founder's hard return, not `nowMs + TTL`: a crew that outlives the
  // layover that created it is discoverable by travellers who would be
  // certifying against a deadline that has passed. The TTL is only a ceiling.
  const hard = record.deadline.hardReturnTime.getTime();
  return new Date(Math.min(hard, nowMs + CREW_TTL_MINUTES * 60_000)).toISOString();
}

/**
 * Turn crew membership rows into the §14.1 solver's input.
 *
 * Returns `ok: false` when the SESSIONS could not be read at all — an
 * unreadable `layover_sessions` must not become "a crew of members with no
 * deadlines", which certifies as infeasible for a reason that is not true.
 * A session that is simply MISSING (ended, expired, deleted) is a real
 * `record: null` and is passed through as one.
 */
async function crewSolverMembers(
  sc: any,
  members: Array<{ userId: string; sessionId: string }>,
  nowMs: number,
): Promise<{ ok: true; members: CrewMember[] } | { ok: false }> {
  const read = await readSessionsByIds(sc, members.map((m) => m.sessionId));
  if (!read.ok) return { ok: false };
  const byId = new Map(read.sessions.map((s) => [s.id, s]));

  const out: CrewMember[] = [];
  for (const m of members) {
    const session = byId.get(m.sessionId);
    if (!session || !LAYOVER_LIVE_SESSION_STATUSES.includes(session.status as any)) {
      out.push({ userId: m.userId, sessionId: m.sessionId, record: null });
      continue;
    }
    const resolved = await resolveAirportForSession(sc, session);
    if (!resolved.ok) {
      // Fail closed, per member. `certifyCrewPlan` turns one null record into
      // an infeasible plan for everybody, which is the conservative answer.
      out.push({ userId: m.userId, sessionId: m.sessionId, record: null });
      continue;
    }
    out.push({
      userId: m.userId,
      sessionId: m.sessionId,
      record: await certifyCrewMemberRecord(resolved.airport, session, nowMs, sc),
    });
  }
  return { ok: true, members: out };
}

/**
 * The crew, as a traveller may see it: the certified §14.1 solution plus the
 * members they are actually entitled to see a face for.
 */
async function crewPayload(
  sc: any,
  viewerId: string,
  crew: { id: string; title: string; city: string; meetingPointLabel: string | null; status: string; maxMembers: number; expiresAt: string; createdBy: string },
  members: Array<{ userId: string; sessionId: string; role: string }>,
  nowMs: number, /** The VIEWER's own three-valued landside gate, certified WITH their own entry fact (`crewViewerLandside`). Never a crewmate's. */ viewerLandside: LandsideStatus | "unknown" = "unknown",
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false }> {
  const solver = await crewSolverMembers(sc, members, nowMs);
  if (!solver.ok) return { ok: false };

  // The crew has no itinerary of its own yet, so the plan certified here is the
  // EMPTY unsplit plan: one branch, everybody, no stops. That is not a
  // placeholder — it is the question "can this group be together at all and
  // when must they be back", which is exactly `sharedReturnBy` plus a
  // zero-minute branch, and it is the honest thing to publish before anyone has
  // proposed a stop. A crew itinerary is a further build; see BUILD-BACKLOG.
  const solution = certifyCrewPlan(unsplitPlan(solver.members, []), solver.members, { nowMs });

  const otherIds = members.map((m) => m.userId).filter((id) => id !== viewerId);
  const cardsRead = await crewMemberCards(sc, viewerId, otherIds); const cards = matchRead(cardsRead, { read: (c) => c, degraded: (fallback) => fallback }); // census L294: a degraded read's fallback (no card, no identity) is served KNOWINGLY, and disclosed below

  // §14.1 / census-layover L138 — the "meet here" gate, on the crew card as
  // well as on the Compass answer. `meetActionAvailability` decides; this route
  // only supplies inputs it has READ. A withheld label is `null` plus named
  // reasons; the crew's own facts below (deadline, feasibility, size) are
  // untouched, because those bind every member whether the meet is on or not.
  const meetingPoint = crewMeetingPointFor(
    crew.meetingPointLabel,
    crewMeetFactsFrom(viewerId, crew.id, members, solver.members, cards.blockedRelation),
  );

  return {
    ok: true,
    body: {
      crew: {
        id: crew.id,
        title: crew.title,
        city: crew.city,
        meetingPointLabel: meetingPoint.label,
        meetingPointWithheld: meetingPoint.withheld,
        status: crew.status,
        maxMembers: crew.maxMembers,
        expiresAt: crew.expiresAt,
        youAreOwner: crew.createdBy === viewerId,
        memberCount: members.length,
      },
      // §14.1, server-certified. Every field here is `certifyCrewPlan`'s,
      // published through `publishedCrewSolution`: the crew's deadline,
      // feasibility and reasons whole, and the PER-MEMBER half (user ids,
      // personal deadlines, who binds) only for the viewer and the crewmates
      // `crewMemberCards` cleared. Those ids used to be printed for every
      // member, which undid the block and sharing gates on the cards beside
      // them (census-layover §48). A binding deadline that belongs to a
      // crewmate the viewer may not see arrives as `bindingMemberHidden: true`
      // rather than as that person's id — the count and the deadline stay
      // true, the person does not become identifiable. `cards.visibleIds` is
      // `[]` on every branch that could not establish a card, so an unread
      // block list names nobody but the viewer. The solver's own fields that
      // carry ids and are NOT published (`branches`, `certifiedOver`) stay off
      // the wire, as they always were.
      solution: publishedCrewSolution(solution, viewerId, cards.visibleIds), splitPlan: await crewSplitPlanCard(sc, viewerId, crew.id, members, nowMs, cards.visibleIds),
      members: cards.cards, yourLandside: viewerLandside, landsideClearance: CREW_LANDSIDE_CLEARANCE, // the crew is NOT cleared to leave the airport as a group: each member reads their own gate, and this is the viewer's
      degraded: readDisclosure(cardsRead).degraded,
      degradedReasons: readDisclosure(cardsRead).degradedReasons,
    },
  };
}

/**
 * Names and avatars for the people in a crew, through the SAME three gates
 * `cityPresence` uses. Membership alone is not entitlement.
 *
 * A card that cannot be shown is DROPPED, and the drop is reported as degraded
 * rather than passed off as a smaller crew — `memberCount` above is taken from
 * the membership rows, so the count stays true even when the faces do not.
 */
async function crewMemberCards(
  sc: any,
  viewerId: string,
  otherIds: string[],
): Promise<LayoverRead<{ cards: Array<Record<string, unknown>>; visibleIds: string[]; /** §14.1 / L138: a block relation with a crewmate, OR a block list that could not be read. Both withhold the meeting point. */ blockedRelation: boolean }>> { // census L294: a LayoverRead, degraded with named reasons
  if (otherIds.length === 0) return readValue({ cards: [], visibleIds: [], blockedRelation: false });
  const reasons: string[] = []; const settle = <T,>(v: T): LayoverRead<T> => (reasons.length > 0 ? readDegraded(v, reasons as unknown as readonly [string, ...string[]]) : readValue(v));
  try {
    // Scoped to the crew (`among`): two `.in()` reads that can only return a
    // row involving the viewer AND a crewmate — never anybody else's block.
    const blocked = await readBlockExclusions(sc, viewerId, { among: otherIds });
    if (!blocked.ok) {
      // FAIL CLOSED. An unreadable block list served as "nobody is blocked" is
      // precisely the defect census §23.1 found on /buddies. `visibleIds: []`
      // is the same rule for the solver: no card, no identity (census §48).
      logger.warn({ reason: blocked.reason }, "layover crew: blocks unreadable — no member cards published");
      // `blockedRelation: true` for the SAME reason the cards are dropped: an
      // unreadable block list is "we could not check", and §14.1's meet gate
      // must read that as a block, never as "there is nothing to stop us".
      return readDegraded({ cards: [], visibleIds: [], blockedRelation: true }, ["blocks_unreadable"]);
    }
    const blockedRelation = otherIds.some((id) => blocked.ids.has(id));
    // `visibleIds` is what `publishedCrewSolution` scopes the solver's
    // per-member identities to: no block relation, sharing allowed, AND every
    // read that establishes a card succeeded. A branch that cannot stand
    // behind a card answers `[]`, so the solver never names that crewmate.
    const notBlocked = otherIds.filter((id) => !blocked.ids.has(id));

    const publishable = await publishableInGoodStanding(sc, notBlocked, "chosen"); // census-layover §85 (A5): a crew card names a person, so the account must be in good standing
    if (publishable.kind === "degraded") reasons.push(...publishable.reasons);
    const visible = publishable.kind === "read" ? publishable.value.allowed : [];
    if (visible.length === 0) return settle({ cards: [], visibleIds: [], blockedRelation });

    const { data: profiles, error: profErr } = await sc
      .from("profiles")
      .select("id, handle, name, avatar_url")
      .in("id", visible);
    if (profErr) {
      logger.warn({ err: profErr }, "layover crew: profiles unreadable — crew served without member cards");
      reasons.push("member_cards_unreadable"); return settle({ cards: [], visibleIds: [], blockedRelation });
    }
    const allowedNames = await nameVisibilitySet(sc, visible);
    return settle({
      cards: ((profiles ?? []) as any[]).map((p) => ({
        id: p.id,
        handle: p.handle ?? null,
        name: allowedNames.has(p.id as string) ? (p.name ?? null) : null,
        avatarUrl: p.avatar_url ?? null,
      })),
      visibleIds: visible,
      // degradation, if any, rides in the LayoverRead (census L294), not beside the cards
      blockedRelation,
    });
  } catch (err) {
    logger.warn({ err, viewerId }, "layover crew member cards threw — crew served without them");
    return readDegraded({ cards: [], visibleIds: [], blockedRelation: true }, ["member_cards_unreadable"]);
  }
}

/**
 * §15's escalation ladder, least to most escalated. Here only so that taking a
 * crew's WORST member state does not require a comparison written inline — and
 * so that `crewMeetFactsFrom` below contains no return-state LITERAL at all,
 * which is the property `layoverCrewMeetGate.test.ts` pins: both return states
 * it reports must be READ off a certified record, never asserted. That pin is
 * not decoration. `safetyGateCleared` requires NORMAL and so masks the viewer
 * half of the guard's own escalation clause on every output this surface can
 * produce, which means an output test cannot see the difference between
 * reading the viewer's state and hardcoding it.
 */
const CREW_RETURN_STATE_ORDER = ["NORMAL", "RETURN_SOON", "RETURN_NOW", "CONNECTION_AT_RISK"] as const;

/**
 * §14.1 / census-layover L138 — the facts `meetActionAvailability` needs about
 * ONE viewer and ONE crew, derived from reads this request already made.
 *
 * `solved` is `crewSolverMembers`'s output, or NULL when the member sessions
 * could not be read. Null is not "a crew with no deadlines": it leaves the
 * viewer uncertified and the crew's state unknown, and the guard reads both as
 * reasons to withhold. That is the same direction `crewSolverMembers` itself
 * takes with `sharedReturnBy`.
 */
function crewMeetFactsFrom(
  viewerId: string,
  crewId: string,
  members: Array<{ userId: string }>,
  solved: CrewMember[] | null,
  blockedRelation: boolean,
): CrewMeetFacts {
  const mine = solved?.find((m) => m.userId === viewerId)?.record ?? null;
  // The crew's MOST ESCALATED member state, over EVERY member.
  //
  // One member we cannot place on the ladder leaves the whole crew's state
  // unknown (`null`), which the guard reads as escalated. A worst taken over
  // the subset we happened to certify is a CALMER state than the truth, and
  // that is the one direction a safety maximum must never move — the same rule
  // `crewSolverMembers` applies to `sharedReturnBy`. An ended, expired or
  // deleted session arrives here as a real `record: null` and lands in exactly
  // that case.
  const states = (solved ?? []).map((m) => m.record?.envelope.returnState ?? null);
  const crewReturnState: CrewMeetFacts["crewReturnState"] =
    states.length === 0 || states.some((s) => s === null)
      ? null
      : states.reduce((worst, s) =>
          CREW_RETURN_STATE_ORDER.indexOf(s!) > CREW_RETURN_STATE_ORDER.indexOf(worst!) ? s : worst,
        );
  return {
    blocked: blockedRelation,
    // Membership is read, not assumed: a payload assembled for somebody who is
    // not in the member rows is not a member's payload.
    sameCrewId: members.some((m) => m.userId === viewerId) ? crewId : null,
    safetyGateCleared: mine ? buddySafetyGateFor(mine).passed : false,
    viewerReturnState: mine?.envelope.returnState ?? null,
    crewReturnState,
  };
}

/**
 * The §14.1 gate for the Compass door, built from the SAME helpers the crew
 * card uses — `crewSolverMembers` (the feature's single certification site) and
 * a block read scoped to the crew. `compassCrewCandidates` takes this rather
 * than deriving it, so the two doors cannot answer differently.
 */
function crewMeetGateFor(
  sc: any,
  viewerId: string,
  airport: AirportProfile,
  session: LayoverSession,
  nowMs: number,
  entry: EntryEligibility | null,
): CompassCrewMeetGate & { /** The requester's own three-valued gate, off the same certification. */ landside: LandsideStatus } {
  const { safetyGate } = layoverBuddyDecision(airport, session, nowMs, entry);
  return { landside: safetyGate.landside,
    offer: crewMeetDecision(
      {
        // The OFFER surface enforces the block list upstream, in
        // `openCrewsVisibleTo`, which REFUSES when it cannot read it (503 /
        // `layover_crew_unreadable`) rather than offering an unchecked roster.
        // So a crew that reaches this decision is already block-cleared.
        blocked: false,
        sameCrewId: null,
        safetyGateCleared: safetyGate.passed,
        viewerReturnState: safetyGate.returnState,
        crewReturnState: null,
      },
      "offer",
    ),
    memberFacts: async (crew, members) => {
      const solver = await crewSolverMembers(sc, members, nowMs);
      const otherIds = members.map((m) => m.userId).filter((id) => id !== viewerId);
      const cards = await crewMemberCards(sc, viewerId, otherIds);
      return crewMeetFactsFrom(viewerId, crew.id, members, solver.ok ? solver.members : null, matchRead(cards, { read: (c) => c.blockedRelation, degraded: (fallback) => fallback.blockedRelation }));
    },
  };
}

/** The city a crew at this session is scoped to, or null when unknown. */
function crewCityFor(airport: AirportProfile, session: LayoverSession): string | null {
  const city = airport.city && airport.city !== "Unknown" ? airport.city : session.manualCity ?? null;
  return city && city.trim() ? city : null;
}

router.get("/airport/sessions/:id/crew", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const mine = await activeCrewForUser(sc, user.id, nowIso);
  // A failed read is NOT "you are in no crew". A traveller told that walks away
  // from people who are waiting for them.
  if (!mine.ok) { sendError(res, "degraded_unavailable", "Your crew could not be loaded. Please try again."); return; }

  if (layoverEnded(session, nowMs) || (mine.value && mine.value.membership.sessionId !== session.id)) { res.json({ ok: true, inCrew: false, city: null, crews: [], reason: layoverEnded(session, nowMs) ? "layover_ended" : "crew_joined_from_another_layover" }); return; } if (mine.value) { // census-layover §85 (audit A1): the crew is read only through the LIVE session it was joined from
    const members = await crewMembers(sc, mine.value.crew.id);
    if (!members.ok) { sendError(res, "degraded_unavailable", "Your crew could not be loaded. Please try again."); return; }
    const payload = await crewPayload(sc, user.id, mine.value.crew, members.value, nowMs, await crewViewerLandside(sc, user.id, session, nowMs));
    if (!payload.ok) { sendError(res, "degraded_unavailable", "Your crew could not be certified just now. Please try again."); return; }
    res.json({ ok: true, inCrew: true, ...payload.body });
    return;
  }

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;
  const city = crewCityFor(airport, session);
  if (!city) {
    // Not an error: a crew is a CITY-level thing and we do not know the city.
    res.json({ ok: true, inCrew: false, city: null, crews: [], reason: "city_unknown" });
    return;
  }

  // §14.1 / census-layover L138 — THE SAFETY GATE, before the roster is read.
  //
  // This surface offers a traveller landside crews to go and physically meet,
  // and it asked the block list and nothing else. The sibling people-discovery
  // surface 200 lines below (`GET /:id/buddies`) refuses with
  // `safety_gate_not_passed` when the certified record says this traveller must
  // not be offered a landside meeting (census L273) — and this one did not ask.
  // A traveller whose verdict is `no` or `stay_airside`, or who is on the
  // escalation ladder, was handed crews to join by the same server that had
  // already computed that verdict for this session.
  //
  // The gate's answer is `meetActionAvailability`'s, not a second predicate:
  // see `crewMeetDecision` and `CREW_MEET_DENIALS_NOT_ENFORCED` for which of
  // its six clauses this scope can stand behind and why.
  const offerGate = crewMeetGateFor(sc, user.id, airport, session, nowMs, await sessionEntry(sc, airport, session));
  if (!offerGate.offer.allowed) {
    res.json({
      ok: true, inCrew: false, city, crews: [],
      reason: "safety_gate_not_passed",
      // Published so the card can EXPLAIN the closure rather than draw an empty
      // city, which is what a bare `crews: []` would have said.
      meetWithheld: offerGate.offer.withheld,
    });
    return;
  }

  const open = await openCrewsVisibleTo(sc, user.id, city, nowIso); // §48: block-cleared; refuses when unreadable
  if (!open.ok) { sendError(res, "degraded_unavailable", "Crews here could not be loaded. Please try again."); return; }

  res.json({
    ok: true,
    inCrew: false,
    city,
    crews: open.value.map((c) => ({
      id: c.id,
      title: c.title,
      meetingPointLabel: c.meetingPointLabel,
      maxMembers: c.maxMembers,
      expiresAt: c.expiresAt,
    })),
  });
});

router.post("/airport/sessions/:id/crew", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;

  const parsed = crewCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid crew"); return;
  }
  // A crew is formed by a traveller who is still on their layover. A completed
  // or cancelled session has no deadline to certify anyone against.
  if (layoverEnded(session, Date.now())) {
    sendError(res, "invalid_payload", "This layover has ended, so a crew cannot be formed for it."); return;
  }

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;
  const city = crewCityFor(airport, session);
  if (!city) {
    sendError(res, "invalid_payload", "We do not know which city this layover is in, so a crew cannot be formed for it.");
    return;
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const record = await certifyCrewMemberRecord(airport, session, nowMs, sc); const mineGate = crewMeetGateFor(sc, user.id, airport, session, nowMs, await sessionEntry(sc, airport, session)); const place = crewMeetingPointPlace(parsed.data); if (place === "outside_airport" && mineGate.landside === "closed") { sendError(res, "conflict", CREW_LANDSIDE_MEETING_POINT_REFUSAL, { reason: "landside_meeting_point_closed" }); return; } // ONLY what is landside is gated, on the REQUESTER's own record with their own entry fact. A crew that meets inside the airport — or has no meeting point — is nobody's landside trip, and no gate stops it.

  const created = await createCrew(sc, {
    userId: user.id,
    sessionId: session.id,
    city,
    airportRef: airport.iataCode && airport.iataCode !== "UNK" ? airport.iataCode : null,
    title: parsed.data.title,
    meetingPointLabel: parsed.data.meetingPointLabel ?? null,
    maxMembers: parsed.data.maxMembers ?? 6,
    expiresAt: crewExpiryFor(record, nowMs),
  }, nowIso);

  if (!created.ok) { if (created.stored) await emitLayoverEvent(sc, session.id, user.id, "crew_created", { crewId: created.stored, city, title: parsed.data.title }); // the same tap again changes nothing and is not told
    if (created.reason === "already_in_a_crew") {
      sendError(res, "invalid_payload", "You are already in a crew for this layover."); return;
    }
    if (created.reason === "read_failed") {
      sendError(res, "degraded_unavailable", "Your crew could not be created just now. Please try again."); return;
    } if (created.reason === "layover_over") { sendError(res, "invalid_payload", "This layover has ended, so a crew cannot be formed for it."); return; }
    sendError(res, "db_error", "Your crew could not be saved."); return;
  }

  if (created.value.changed) await emitLayoverEvent(sc, session.id, user.id, "crew_created", {
    crewId: created.value.crew.id, city, title: parsed.data.title,
  });

  const payload = await crewPayload(sc, user.id, created.value.crew, created.value.members, nowMs, mineGate.landside);
  if (!payload.ok) { sendError(res, "degraded_unavailable", "Your crew was created but could not be certified. Please refresh."); return; }
  res.json({ ok: true, inCrew: true, ...payload.body, meetingPointPlace: place });
});

router.post("/airport/sessions/:id/crew/:crewId/join", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;

  if (layoverEnded(session, Date.now())) {
    sendError(res, "invalid_payload", "This layover has ended, so you cannot join a crew from it."); return;
  }

  // The joiner's city, resolved the SAME way `GET /crew` and `POST /crew`
  // resolve it. Until this existed the join asked for no city at all, so the
  // city-scoped discovery list sat in front of an unscoped action and a crew id
  // was enough to join a crew on another continent — see `joinCrew`.
  const airport = await airportOr503(sc, res, session);
  if (!airport) return;
  const city = crewCityFor(airport, session);
  if (!city) {
    // Symmetric with `GET /crew`, which serves this traveller no crews at all,
    // and with `POST /crew`, which refuses to form one. A city we cannot name
    // is a city we cannot check a crew against.
    sendError(res, "invalid_payload", "We do not know which city this layover is in, so you cannot join a crew from it.");
    return;
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString(); const mineGate = crewMeetGateFor(sc, user.id, airport, session, nowMs, await sessionEntry(sc, airport, session)); // NOT a gate: joining a crew is not leaving the airport. `mineGate.landside` is read so the joiner's OWN view can say whether the landside part is open to THEM.

  const joined = await joinCrew(sc, { userId: user.id, sessionId: session.id, crewId: req.params.crewId, city, admit: blockAdmission(sc, user.id) }, nowIso); // §48
  if (!joined.ok) { if (joined.stored) await emitLayoverEvent(sc, session.id, user.id, "crew_joined", { crewId: joined.stored });
    if (joined.reason === "already_in_a_crew") {
      sendError(res, "invalid_payload", "You are already in another crew. Leave it first."); return;
    }
    if (joined.reason === "city_mismatch") {
      // The crew's city is deliberately NOT named: the caller has been told
      // nothing about this crew by any surface they are entitled to read, and
      // an error message is not the place to start.
      sendError(res, "invalid_payload", "That crew is in another city."); return;
    }
    if (joined.reason === "crew_full") {
      sendError(res, "invalid_payload", "That crew is full."); return;
    }
    if (joined.reason === "crew_unavailable") {
      sendError(res, "not_found", "That crew is no longer open."); return;
    } if (joined.reason === "layover_over") { sendError(res, "invalid_payload", "This layover has ended, so you cannot join a crew from it."); return; }
    if (joined.reason === "read_failed") {
      // The capacity limit is enforced from a READ, so an unreadable member
      // list is an unenforced limit. Refusing is the only safe answer.
      sendError(res, "degraded_unavailable", "That crew could not be checked just now. Please try again."); return;
    }
    sendError(res, "db_error", "You could not be added to that crew."); return;
  }

  if (joined.value.changed) await emitLayoverEvent(sc, session.id, user.id, "crew_joined", { crewId: joined.value.crew.id });

  const payload = await crewPayload(sc, user.id, joined.value.crew, joined.value.members, nowMs, mineGate.landside);
  if (!payload.ok) { sendError(res, "degraded_unavailable", "You joined, but the crew could not be certified. Please refresh."); return; }
  res.json({ ok: true, inCrew: true, ...payload.body });
});

router.post("/airport/sessions/:id/crew/leave", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;

  const nowIso = new Date().toISOString(), shown = z.string().uuid().optional().nullable().safeParse(req.body?.crewId); /* the crew on the traveller's screen; an app that does not say which means the one they are in */ if (!shown.success) { sendError(res, "invalid_payload", "crewId must be the id of a crew"); return; }
  const asked = await markedCrews(sc, user.id, shown.data ?? null), mine = await activeCrewForUser(sc, user.id, nowIso);
  if (!asked.ok || !mine.ok) { sendError(res, "degraded_unavailable", "Your crew could not be loaded. Please try again."); return; }
  const here = mine.value; if (!here || /* or they came into it after `asked` was read: it stays */ !asked.value.some((m) => m.crew_id === here.crew.id && m.joined_at === here.membership.joinedAt)) { await answerNoCrewToLeave(sc, res, user.id, session.id, asked.value, shown.data ?? null); return; }

  const left = await leaveCrew(sc, { userId: user.id, crewId: here.crew.id, joinedAt: here.membership.joinedAt }, nowIso);
  if (!left.ok) {
    if (left.reason === "crew_unavailable") { await answerNoCrewToLeave(sc, res, user.id, session.id, asked.value, shown.data ?? null); return; }
    if (left.reason === "read_failed") { sendError(res, "degraded_unavailable", "Your crew could not be loaded. Please try again."); return; }
    sendError(res, "db_error", "You could not be removed from that crew."); return;
  }

  if (left.value.changed) await emitLayoverEvent(sc, session.id, user.id, "crew_left", {
    crewId: here.crew.id, disbanded: left.value.disbanded,
  });
  res.json({ ok: true, inCrew: false, disbanded: left.value.disbanded });
});

// ── PATCH /api/airport/sessions/:id/share ─────────────────────────────────────

router.patch("/airport/sessions/:id/share", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;

  const enabled = typeof req.body?.enabled === "boolean" ? req.body.enabled : null;
  if (enabled === null) { sendError(res, "invalid_payload", "enabled (boolean) is required"); return; }

  const shared = await setShareStatus(sc, session.id, user.id, enabled);
  if (!shared.ok) { sendError(res, "degraded_unavailable", "Your sharing setting could not be saved. Please try again."); return; }
  if (!shared.session) { sendError(res, "not_found", "Session not found or already closed"); return; }

  res.json({ ok: true, session: shared.session });
});

// ── GET /api/airport/sessions/:id/presence ────────────────────────────────────
// Who else (opted in) has an active layover in the same city. City-level only.

router.get("/airport/sessions/:id/presence", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;

  // Reciprocity is only half the gate. `share_city_status` is what the
  // traveller chose when the session began; the sharing GATE is what they have
  // chosen since -- location mode, paused sharing, ghost mode. This route
  // consulted only the first, so pausing sharing did not stop the route from
  // publishing this traveller's own presence back to them as "sharing: true"
  // while cityPresence went on publishing them to others. The gate is NOT
  // behind the ladder flag: it applies the traveller's own stored opt-out, and
  // an opt-out that waits for a rollout is not an opt-out.
  const gate = discloseSharingGate(await evaluateSharingGate(sc, { userId: user.id, tripId: session.tripId }));
  const ladderEnabled = await isFlagEnabled(sc, "layover_presence_ladder_enabled");

  if (!gate.allowed || !session.shareCityStatus) {
    const d = disclosePresence({ gate, sessionOptedIn: session.shareCityStatus, ladderEnabled, count: 0, travelers: [] });
    // Byte-identical to the previous refusal for every field it used to carry;
    // level/withheld/degraded are additive.
    res.json({ ok: true, sharing: d.sharing, count: d.count, travelers: d.travelers, level: d.level, withheld: d.withheld, degraded: d.degraded, degradedReasons: d.degradedReasons });
    return;
  }

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;
  const city = airport.city !== "Unknown" ? airport.city : session.manualCity;
  // D-PRESENCE-K-4: the count is `presenceCountForViewer`'s (K-3, or withheld);
  // `cityPresence` is read ONLY for the L2 roster, and its live count is never served.
  const counted = await presenceCountForViewer(sc, { viewerId: user.id, tripId: session.tripId ?? null, city: city ?? null, ladderEnabled, nowMs: Date.now() });
  const roster = await mutualPresenceRoster(sc, user.id, session, ladderEnabled); // census L130 (LAYOVER 165, lane B2-CREW): the L2 roster is ONLY travellers with a mutual per-pair consent (3875), never the global-toggle city list
  const d = disclosePresence({
    gate, sessionOptedIn: true, ladderEnabled: ladderEnabled && roster === null,
    count: counted.ok ? counted.count : null, countWithheld: counted.ok ? counted.withheld : "unreadable",
    travelers: roster ? matchRead(roster, { read: (r) => r.travelers, degraded: (fallback) => fallback.travelers }) : [], // census L294: the roster's fallback is served KNOWINGLY; presenceRead below discloses it
    presenceRead: roster ? { degraded: readDisclosure(roster).degraded, reasons: readDisclosure(roster).degradedReasons } : counted.ok ? undefined : { degraded: true, reasons: [counted.reason] },
  });

  res.json({
    ok: true, city: city ?? null, sharing: d.sharing, count: d.count, countWithheld: d.countWithheld, countAsOf: counted.ok ? counted.asOf : null, minimumCount: PRESENCE_INTENT_MIN_K, travelers: d.travelers,
    level: d.level, degraded: d.degraded, degradedReasons: d.degradedReasons,
  });
});

// ── GET /api/airport/sessions/:id/buddies ─────────────────────────────────────
// Local buddies available during the layover window — reuses the Rent-a-Buddy
// marketplace (no separate booking path; client links to buddy profiles).

router.get("/airport/sessions/:id/buddies", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;

  const airport = await airportOr503(sc, res, session);
  if (!airport) return;
  const city = airport.city !== "Unknown" ? airport.city : session.manualCity;
  if (!city) { res.json({ ok: true, city: null, buddies: [] }); return; }

  // The marketplace's own master gate. Every other reader of
  // rent_buddy_profiles goes through `rent_buddy_enabled` (lib/buddyMapRead.ts,
  // routes/rentABuddy.ts); this route read the table behind the layover flag
  // alone and served buddy profiles while the marketplace was switched OFF in
  // production. Same fail-closed reader, same empty answer.
  if (!await isFlagEnabled(sc, "rent_buddy_enabled") || !await isFlagEnabled(sc, "layover_buddy_specialist_enabled")) {
    res.json({ ok: true, city, buddies: [], reason: "rent_buddy_not_enabled" });
    return;
  }

  // ── census L273: THE SAFETY/TIME GATE, AND IT COMES FIRST ──────────────────
  //
  // "layover-specialist services AFTER the safety/time gate". Until now this
  // endpoint asked the marketplace flag, the city and the block list, and
  // nothing about the layover itself — so a traveller whose certified window
  // said they could not leave the airport and get back in time was handed a
  // list of people to go and meet in the city, by the same server that had
  // already computed `verdict: "no"` for them in the same session.
  const buddySnapRecord = await consumerLayoverRecord(sc, airport, session, Date.now()); // census-discovery §81: the snapshot's record, or null (flag off)
  // §9.1's "HARD GATE … before any optimisation" is an ORDER as much as a rule,
  // so this runs before the profiles are read. The decision belongs to the
  // layover domain (services/airport/LayoverBuddyGate.ts) and certifies the
  // session exactly once, so this list and the countdown on the same screen
  // cannot disagree about whether leaving is possible.
  const { safetyGate, trustRequirement } = layoverBuddyDecision(airport, session, Date.now(), buddySnapRecord ? null : await sessionEntry(sc, airport, session), buddySnapRecord);
  if (!safetyGate.passed) {
    res.json({ ok: true, city, buddies: [], reason: "safety_gate_not_passed", safetyGate });
    return;
  }

  {
    const { data: buddies, error } = await sc
      .from("rent_buddy_profiles")
      .select(
        "id, user_id, display_name, tagline, city, country, categories, " +
        "hourly_rate_usd, average_rating, review_count, verified, " +
        "cover_photo_url, buddy_level, available_now, available_now_until, bio",
      )
      .eq("status", "active").eq("admin_status", "active").eq("risk_hold", false) // not one that was stopped (lib/buddyOfferAudience.ts)
      .ilike("city", `%${city}%`)
      .order("review_count", { ascending: false })
      .limit(12 * 5); // twelve are used, once those who do not want to be recommended are out
    // L294/C2: an unreadable marketplace is not "there is nobody here". The old
    // `res.json({ ok: true, city, buddies: [] })` made that claim from a read
    // that never happened.
    if (error) {
      logger.warn({ err: error, city }, "layover buddies: rent_buddy_profiles unreadable — refusing rather than reporting an empty city");
      sendError(res, "degraded_unavailable", "Local buddies could not be loaded. Please try again.");
      return;
    }

    let rows = (buddies ?? []) as any[];
    let unasked = false; rows = await onlySuggestable(sc, user.id, rows.filter((b) => b.user_id !== user.id), (b) => ({ type: "buddy", personId: b.user_id }), () => { unasked = true; }); rows = rows.slice(0, 12);

    // L294/C2, the half §21.6 of docs/architecture/census-layover.md recorded as
    // already closed on this endpoint. Two of this handler's three reads answer
    // AFTER failing rather than refusing, and until now both answered with a
    // confident sentence: an unreadable `blocks` served `buddies: []`, which is
    // "there is nobody in this city", and an unreadable
    // `rent_buddy_availability` published `availableDuringLayover: false` for
    // every person, which is a claim about each of them. Failing closed is the
    // right SAFETY posture and it is not an answer; these reasons are what make
    // the emptiness readable as unmeasured. Same shape as `cityPresence` above.
    const degradedReasons: string[] = []; if (unasked) degradedReasons.push("buddy_eligibility_unavailable"); // their choices, limits or ages

    // Exclude blocked users in both directions — fail CLOSED. supabase-js
    // resolves `{ data: null, error }` on a failed read; `?? []` on that turned
    // an outage into "nobody is blocked" and recommended meeting a blocked
    // person. Matches cityPresence above (routes/airport.ts cityPresence).
    try {
      // census-telegraph T220: the shared reader — the same whole-list read,
      // and it never rejects: every failure is `ok: false`, so the catch below
      // is a backstop for this block, not the path a failed read takes.
      const blocks = await readBlockExclusions(sc, user.id);
      if (!blocks.ok) {
        logger.warn({ err: blocks.reason, userId: user.id }, "layover buddies: blocks unreadable — serving none");
        rows = [];
        degradedReasons.push("blocks_unreadable");
      } else {
        const excluded = blocks.ids; // every counter-party of a block row
        // touching the viewer, either way — the set the loop that stood here
        // built by hand from `blocker_id` / `blocked_id`. A row that names no
        // counter-party is now `ok: false` (above), never skipped.
        rows = rows.filter((b) => !excluded.has(b.user_id));
      }
    } catch (err) {
      logger.warn({ err, userId: user.id }, "layover buddies: blocks read threw — serving none");
      rows = [];
      degradedReasons.push("blocks_unreadable");
    }

    // Availability during the layover's airport-local day(s).
    const tz = airport.timezone ?? "UTC";
    const days: string[] = [];
    const start = new Date(session.arrivalTime).getTime();
    const end   = new Date(session.departureTime).getTime();
    for (let t = start; t <= end; t += 24 * 3_600_000) {
      const day = localDayString(tz, new Date(t));
      if (!days.includes(day)) days.push(day);
    }
    const lastDay = localDayString(tz, new Date(end));
    if (!days.includes(lastDay)) days.push(lastDay);

    const availableSet = new Set<string>();
    // FALSE and UNKNOWN are different sentences about a person. A successful
    // read that found no row means this buddy is not marked available during
    // the layover; a failed read means nobody asked. The old code spelled both
    // `false`, so an outage in `rent_buddy_availability` published a negative
    // fact about every profile on the list — and `availableDuringLayover` is
    // also the sort key that chooses which six of up to twelve are served.
    let availabilityMeasured = true;
    if (rows.length > 0) {
      try {
        // An unreadable availability table leaves every buddy's availability
        // UNKNOWN. The list is still served; only the ordering hint is lost.
        // Bound so the degradation is in the log AND on the wire.
        const { data: avail, error: availErr } = await sc
          .from("rent_buddy_availability")
          .select("buddy_id, date")
          .in("buddy_id", rows.map((b) => b.id))
          .in("date", days);
        if (availErr) {
          logger.warn({ err: availErr, city }, "layover buddies: availability unreadable — availability published as unknown");
          availabilityMeasured = false;
          degradedReasons.push("buddy_availability_unreadable");
        }
        for (const a of (avail ?? []) as any[]) availableSet.add(a.buddy_id);
      } catch (err) {
        logger.warn({ err, city }, "layover buddies: availability read threw — availability published as unknown");
        availabilityMeasured = false;
        degradedReasons.push("buddy_availability_unreadable");
      }
    }

    // L273 strict boundaries, then L254's requirement. Both are defined in the
    // layover domain; this handler applies them, it does not own them.
    rows = filterLayoverCompatible(rows); rows = rows.filter((b) => !buddyOffersVisaOrEntryHelp(b)); /* lead ruling D-41 (census L274): the screen is defined at the end of this file; `bio` is read for it and never served */
    rows = applyBuddyTrustRequirement(rows, trustRequirement); const specialists=await verifiedLayoverSpecialists(sc,rows); rows=specialists.rows;if(specialists.unavailable&&!unasked)degradedReasons.push("buddy_eligibility_unavailable");

    const result = rows
      .map((b) => ({
        id:                    b.id,
        userId:                b.user_id,
        displayName:           b.display_name ?? null,
        tagline:               b.tagline ?? null,
        city:                  b.city ?? null,
        country:               b.country ?? null,
        categories:            b.categories ?? [],
        hourlyRateUsd:         b.hourly_rate_usd ?? null,
        averageRating:         b.average_rating ?? null,
        reviewCount:           b.review_count ?? 0,
        verified:              Boolean(b.verified),
        coverPhotoUrl:         b.cover_photo_url ?? null,
        buddyLevel:            b.buddy_level ?? null,
        availableNow:          isAvailableNow(b),
        availableDuringLayover: availabilityMeasured ? availableSet.has(b.id) : null,
        /**
         * TRUE when the profile positively declares a service a layover can
         * use. FALSE for a profile that declared nothing — an unknown, served
         * with the unknown visible rather than dressed as a specialism.
         */
        layoverCompatible:     isLayoverCompatibleBuddy(b),
      }))
      // Order on the availability hint ONLY when it was measured. `Number(null)`
      // is 0, so an unmeasured field would sort every buddy equal anyway — this
      // says so rather than relying on that coincidence surviving an edit.
      .sort((a, b) => (availabilityMeasured
        ? Number(b.availableDuringLayover) - Number(a.availableDuringLayover)
        : 0))
      .slice(0, 6);

    res.json({
      ok: true, city, buddies: result, safetyGate, trustRequirement,
      degraded: degradedReasons.length > 0,
      degradedReasons,
    });
  }
});

// ── GET /api/airport/pulse ────────────────────────────────────────────────────

router.get("/airport/pulse", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    res.json({ posts: [], featureEnabled: false }); return;
  }
  if (!await isFlagEnabled(sc, "airport_pulse_enabled")) {
    res.json({ posts: [], featureEnabled: false, reason: "airport_pulse_not_enabled" }); return;
  }

  const schema = z.object({
    city:   z.string().max(100).optional(),
    iata:   z.string().max(4).optional(),
    limit:  z.coerce.number().int().min(1).max(50).optional().default(20),
    before: z.string().datetime().optional(),
  });
  const q = schema.safeParse(req.query);
  if (!q.success) { sendError(res, "invalid_payload"); return; }

  const { city, limit, before } = q.data;
  if (!city) {
    sendError(res, "invalid_payload", "city is required for airport pulse");
    return;
  }

  // Delayed-publish gate (§23/§37). `status='active'` is exactly what POST
  // /posts writes for a delayed-geotag post; the publication state lives in
  // `post_status`, which this query neither selected nor read. Airport Pulse is
  // keyed on location_city, so an ungated read announced "this person is in
  // this city right now" — the one thing delayed geotagging exists to prevent.
  // Same canonical predicate as the Wall / global / Following feeds, applied at
  // the query and again in memory (lib/postVisibility.isPostPublished).
  let query = sc
    .from("posts")
    .select("id, author_id, content, media_urls, created_at, location_city, location_country, post_status, location_privacy_mode, profiles!author_id(id, username, display_name, name, full_name, avatar_url)")
    .eq("status", "active")
    .eq("visibility", "public")
    .eq("post_status", "published").neq("location_privacy_mode", "hidden") // a post that hides its town is not listed by it
    .ilike("location_city", `%${city}%`)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (before) query = query.lt("created_at", before);

  const { data, error } = await query;
  if (error) { sendError(res, "db_error", error.message); return; }

  const blockedPulse = await readBlockExclusions(sc, user.id); if (!blockedPulse.ok) { sendError(res, "degraded_unavailable", "Airport pulse could not be loaded. Please try again."); return; } const rows = await filterCurrentPostAuthors(sc, user.id, (await withPlaceWords<any>(sc, (data ?? []) as any[], user.id)).filter((r) => isPostPublished(r) && !postTownWithheld(r) && !blockedPulse.ids.has(r.author_id as string)), { throwOnUnavailable: true }).catch(() => null); if (rows === null) { sendError(res, "degraded_unavailable", "Airport pulse could not be loaded. Please try again."); return; } // census-layover §85 (audit A4): a block either way removes the author, and an unreadable block list serves nobody
  const authorIds = [...new Set(rows.map((r: any) => r.author_id as string))];
  const allowedNames = await nameVisibilitySet(sc, authorIds);

  // post_media is canonical for storage-backed media; posts.media_urls holds
  // external references only (ruled 2026-08-12). One query per page, then a
  // pure merge — see lib/postMediaResolve.ts.
  const mediaByPost = await resolveMediaForPosts(sc, rows);
  const posts = rows.map((row: any) => {
    const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
    const nameAllowed = profile && (profile.id === user.id || allowedNames.has(profile.id as string));
    return {
      id:          row.id,
      authorId:    row.author_id,
      content:     row.content,
      mediaUrls:   mediaByPost.get(row.id) ?? row.media_urls ?? [],
      createdAt:   row.created_at,
      locationCity:    row.location_city ?? null,
      locationCountry: row.location_country ?? null,
      author: profile ? {
        id: profile.id, username: profile.username,
        name: presentedName(profile, Boolean(nameAllowed)), avatarUrl: profile.avatar_url ?? null,
      } : null,
    };
  });

  res.json({ posts, total: posts.length, city, featureEnabled: true });
});

// ── DELETE /api/airport/sessions/:id ─────────────────────────────────────────

/**
 * §3 L19 · §17 L162 — the Passport seam, where the spec puts it.
 *
 * It used to fire from `POST /airport/sessions`: a durable, deduplicated
 * `passport_stamps` row for a city the traveller had not yet been to, written
 * because they had typed two flight times into a form. Nothing removed it if
 * they stayed airside, and nothing asked them first. §3 asks for *"post-session
 * durable artifacts IF THE USER CHOOSES"*; §17 for *"durable only when the user
 * elects Passport/Memory behaviour"*.
 *
 * FOUR TERMS, AND ALL FOUR ARE REQUIRED, in this order:
 *   1. the session was CLOSED AS COMPLETED — not cancelled, not expired;
 *   2. the traveller ELECTED it on the way out;
 *   3. `passport_stamps_enabled` is on — the kill switch outranks an election,
 *      because a flag that a user's choice can override is not a kill switch;
 *   4. the layover HAD ACTUALLY BEGUN. Terms 1 and 2 are things the caller
 *      SAYS; `endSession` checks neither against a clock, so without this the
 *      seam would still mint a "you were here" stamp for a city nobody had
 *      reached — the same defect, moved one route along.
 *
 * IT RETURNS A REASON RATHER THAN A BOOLEAN, and the reason is published.
 * "Nothing was written" has six different meanings here and a client that has
 * to guess which one applies will tell the traveller the wrong thing — the same
 * rule `replanAfterSessionEdit` follows for its named refusals.
 *
 * AWAITED, NOT FIRE-AND-FORGET. The creation-time seam was `void (async () => …)`,
 * which is why nobody could ever be told whether their stamp existed. A
 * response that reports the outcome has to have the outcome.
 */
type ElectedStampReason =
  | "written"
  | "already_stamped"
  | "not_elected"
  | "not_completed"
  | "not_occurred"
  | "feature_disabled"
  | "no_city"
  | "write_failed";

async function writeElectedLayoverStamp(
  sc: any,
  args: { userId: string; session: LayoverSession; outcome: "completed" | "cancelled"; elected: boolean; again?: boolean },
): Promise<{ requested: boolean; written: boolean; reason: ElectedStampReason }> {
  const requested = args.elected;
  if (!requested) return { requested, written: false, reason: "not_elected" };
  if (args.outcome !== "completed") return { requested, written: false, reason: "not_completed" };

  try {
    if (!await isFlagEnabled(sc, "passport_stamps_enabled")) {
      return { requested, written: false, reason: "feature_disabled" };
    }

    // ── THE FOURTH TERM: IT ALSO HAS TO HAVE HAPPENED ────────────────────────
    // ADDED AT INTEGRATION, because two lanes fixed this seam independently and
    // each closed a limb the other left open. Completion and election are
    // statements the CALLER makes; neither is evidence. `endSession` is not
    // temporal — it sets `status` to whatever the caller named, gated only on
    // the row still being live — so a traveller who books next Tuesday's
    // connection can close it as `completed`, elect the stamp, and be handed a
    // durable `verification_level: 'checkin'` row for a city they have never
    // been to. That is §1 of the Highlights/Memories spec verbatim: *"planned,
    // saved, or nearby must never be represented as experienced without
    // occurrence evidence or user confirmation."*
    //
    // Moving the seam from creation to completion did not fix that; it RELOCATED
    // it, and the relocation is what hid it, because each lane's tests only
    // covered its own half. Proven red before this line existed — see
    // src/test/layoverStampOccurrence.test.ts.
    //
    // It reuses `declaredOccurrenceHasHappened` rather than an inline `<`, so
    // this route and §6's candidate pipeline refuse on ONE predicate with one
    // policy version — see services/memory/occurrenceGate.ts for why it allows
    // no clock skew in this direction.
    //
    // It sits AFTER the flag read deliberately: `feature_disabled` is a kill
    // switch and outranks every other account of why nothing was written.
    const occurrence = declaredOccurrenceHasHappened(args.session.arrivalTime, Date.now());
    if (!occurrence.occurred) {
      logger.info(
        {
          sessionId: args.session.id,
          userId: args.userId,
          reason: occurrence.reason,
          detail: occurrence.detail,
          policyVersion: occurrence.policyVersion,
        },
        "layover passport stamp withheld — the layover had not begun (§1: planned is not experienced)",
      );
      return { requested, written: false, reason: "not_occurred" };
    }

    // The city is read the same way every other layover surface reads it, and
    // "Unknown" is the fallback profile's placeholder rather than a place — a
    // stamp for it would be exactly the fabricated artifact Appendix C1 forbids.
    const resolved = await resolveAirportForSession(sc, args.session);
    const airportCity = resolved.ok && resolved.airport.city !== "Unknown" ? resolved.airport.city : null;
    const city = airportCity ?? args.session.manualCity ?? null;
    if (!city) return { requested, written: false, reason: "no_city" };

    const result = await createStamp(sc, {
      userId: args.userId, stampType: "activity",
      city, tripId: args.session.tripId ?? null,
      sourceType: "layover_session", verificationLevel: "checkin",
    });
    if (!result) return { requested, written: false, reason: "write_failed" };

    if (result.isNew || !args.again) await emitLayoverEvent(sc, args.session.id, args.userId, "passport_seam_emitted", {
      type: "layover_completed",
      elected: true,
      isNew: result.isNew,
    });
    return { requested, written: true, reason: result.isNew ? "written" : "already_stamped" };
  } catch (err) {
    // A silently lost layover stamp is a product-integrity gap — it is logged,
    // and now it is also REPORTED, so the traveller is not told it worked.
    logger.warn({ err, sessionId: args.session.id, userId: args.userId }, "layover passport seam failed — stamp not emitted");
    return { requested, written: false, reason: "write_failed" };
  }
}

router.delete("/airport/sessions/:id", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) {
    sendError(res, "feature_disabled"); return;
  }

  // `completed` was unreachable: this was the only close path and it passed
  // the literal "cancelled", so a traveller who came back and boarded was
  // recorded as having abandoned the layover. The default is unchanged; a
  // caller that knows the outcome may now say so (body or query `outcome`).
  const rawOutcome = (req.body?.outcome ?? req.query?.outcome) as unknown;
  const outcome: "completed" | "cancelled" = rawOutcome === "completed" ? "completed" : "cancelled";

  // §3 L19 / §17 L162: the traveller's ELECTION to keep a durable artifact.
  // Positive-only — an absent field is not consent, and the query-string form
  // requires the literal "true" rather than any truthy string, because
  // `?passportStamp=false` arriving as the string "false" would otherwise read
  // as a yes.
  const rawElection = (req.body?.passportStamp ?? req.query?.passportStamp) as unknown;
  const electedStamp = rawElection === true || rawElection === "true";

  const owned = await ownedSessionOr(res, sc, req.params.id, user.id); if (!owned) return; const reportedBoarding = outcome === "completed" ? await lifecycleForReportedEvent(sc, owned.id, "BOARDING_STARTED") : null; const closed = await endSessionWrite(sc, req.params.id, user.id, outcome);
  // L294/C2 — and this is the worst place the old collapse landed: a traveller
  // ending a layover at the gate was told the layover did not exist because the
  // UPDATE failed.
  if (!closed.ok) {
    sendError(res, "degraded_unavailable", "Your layover could not be closed. Please try again.");
    return;
  }
  // The same end again, after a lost reply, finishes what the first one could
  // not and gets the same answer.
  const again = !closed.session;
  const session = closed.session ?? await endedTheSameWay(res, sc, owned, outcome);
  if (!session) return;
  if (session.tripId) await retireLayoverMirror(sc, session.id, session.tripId, user.id, outcome); // its row in the trip's plan ends with it
  const endedMs = Date.now(); await leaveCrewsOfEndedLayover(sc, { userId: user.id, sessionId: session.id }, new Date(endedMs).toISOString()); const passportStamp = await writeElectedLayoverStamp(sc, {
    userId: user.id,
    session,
    outcome,
    elected: electedStamp, again,
  });

  const outcomeRecord = await recordLayoverOutcome(sc, { sessionId: session.id, outcome, nowMs: again ? Date.parse(session.updatedAt) : endedMs }); res.json({ ok: true, session, outcome, passportStamp, outcomeRecord, ...(reportedBoarding ? { reportedBoarding } : {}), ...(await lifecycleForWrite(sc, outcome === "completed" ? "end_completed" : "end_cancelled", null, session.id)) }); // census L32: the close's answer stored as an OUTCOME, behind 2992's write gate — never fails the close
});

// ── Admin: POST /api/admin/airport/profiles ───────────────────────────────────

router.post("/admin/airport/profiles", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc, userId } = admin;

  const parsed = adminProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const result = await upsertAirportProfile(sc, userId, parsed.data);
  if (!result.ok) { sendError(res, "db_error", result.error); return; }

  res.status(201).json({ ok: true, id: result.id });
});

// ── Admin: GET /api/admin/airport/profiles ─────────────────────────────────

router.get("/admin/airport/profiles", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  // 3,206 rows in production. An unbound `error` here served the admin an
  // empty list, which reads as "no airport is configured" — the state an
  // operator would respond to by creating profiles that already exist.
  const { data, error } = await sc.from("airport_profiles").select("*").order("name");
  if (error) {
    // census L294/C2 has TWO clauses. The 503 below is the "degraded
    // confidence" half and was already right; the log is the "structured
    // logging" half, and without it an operator gets a refusal nobody can
    // explain — on the one screen whose job is diagnosing airport data.
    logger.warn({ err: error }, "admin airport profiles list failed — refusing rather than serving an empty configuration");
    sendError(res, "degraded_unavailable", "Airport profiles could not be listed. Please try again.");
    return;
  }
  res.json({ profiles: data ?? [] });
});

// ── Admin: PATCH /api/admin/airport/profiles/:id ────────────────────────────

const patchProfileSchema = z.object({
  name:                    z.string().min(1).max(200).optional(),
  city:                    z.string().max(100).optional(),
  country:                 z.string().max(100).optional(),
  timezone:                z.string().max(50).optional(),
  domesticBufferMin:       z.number().int().min(0).max(240).optional(),
  domesticBufferMax:       z.number().int().min(0).max(360).optional(),
  internationalBufferMin:  z.number().int().min(0).max(360).optional(),
  internationalBufferMax:  z.number().int().min(0).max(480).optional(),
  immigrationExtraMin:     z.number().int().min(0).max(120).optional(),
  checkedBagsExtraMin:     z.number().int().min(0).max(60).optional(),
  trafficExtraMin:         z.number().int().min(0).max(60).optional(),
  verified:                z.boolean().optional(),
});

router.patch("/admin/airport/profiles/:id", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const parsed = patchProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const updates: Record<string, unknown> = {};
  const d = parsed.data;
  if (d.name !== undefined)                   updates.name                    = d.name;
  if (d.city !== undefined)                   updates.city                    = d.city;
  if (d.country !== undefined)                updates.country                 = d.country;
  if (d.timezone !== undefined)               updates.timezone                = d.timezone;
  if (d.domesticBufferMin !== undefined)      updates.domestic_buffer_min     = d.domesticBufferMin;
  if (d.domesticBufferMax !== undefined)      updates.domestic_buffer_max     = d.domesticBufferMax;
  if (d.internationalBufferMin !== undefined) updates.international_buffer_min = d.internationalBufferMin;
  if (d.internationalBufferMax !== undefined) updates.international_buffer_max = d.internationalBufferMax;
  if (d.immigrationExtraMin !== undefined)    updates.immigration_extra_min   = d.immigrationExtraMin;
  if (d.checkedBagsExtraMin !== undefined)    updates.checked_bags_extra_min  = d.checkedBagsExtraMin;
  if (d.trafficExtraMin !== undefined)        updates.traffic_extra_min       = d.trafficExtraMin;
  if (d.verified !== undefined)               updates.verified                = d.verified;
  updates.updated_at = new Date().toISOString();

  if (Object.keys(updates).length === 1) {
    sendError(res, "invalid_payload", "No fields to update");
    return;
  }

  const { data, error } = await sc
    .from("airport_profiles")
    .update(updates)
    .eq("id", req.params.id)
    .select("id, iata_code, name, verified, updated_at")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }
  if (!data) { sendError(res, "not_found", "Airport profile not found"); return; }
  res.json({ ok: true, profile: data });
});

// ── Admin: DELETE /api/admin/airport/profiles/:id ───────────────────────────

router.delete("/admin/airport/profiles/:id", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const { error } = await sc
    .from("airport_profiles")
    .delete()
    .eq("id", req.params.id);

  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ ok: true });
});

// ── Admin: GET /api/admin/airport/sessions ──────────────────────────────────
// Lists active layover sessions for monitoring (city-level only, no GPS).

router.get("/admin/airport/sessions", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const limitRaw = parseInt(String(req.query.limit ?? "50"), 10);
  const limit    = isNaN(limitRaw) || limitRaw < 1 ? 50 : Math.min(limitRaw, 200);

  const { data, error } = await sc
    .from("layover_sessions")
    .select(
      "id, user_id, status, flight_type, layover_minutes, manual_city, manual_country, manual_iata, " +
      "wants_to_leave, comfort_level, created_at, arrival_time, departure_time"
    )
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ sessions: data ?? [], count: (data ?? []).length });
});

// ── Admin: GET /api/admin/airport/caution-zones ─────────────────────────────
// Lists system geo_zones associated with airports (is_system=true, airport ref in metadata).

router.get("/admin/airport/caution-zones", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const iata = req.query.iata ? String(req.query.iata).toUpperCase() : undefined;

  let q = sc
    .from("geo_zones")
    .select("id, name, zone_type, center_lat, center_lng, radius_meters, country_code, city, metadata, created_at")
    .eq("is_system", true)
    .order("created_at", { ascending: false });

  if (iata) {
    q = q.contains("metadata", { iata_code: iata });
  }

  const { data, error } = await q;
  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ zones: (data ?? []).map(withChosenZoneWord) });
});

// ── Admin: POST /api/admin/airport/caution-zones ─────────────────────────────

const cautionZoneSchema = z.object({
  iataCode:     z.string().min(3).max(4).toUpperCase(),
  name:         z.string().min(1).max(200),
  zoneType:     z.enum(CAUTION_ZONE_WORDS),
  centerLat:    z.number().min(-90).max(90),
  centerLng:    z.number().min(-180).max(180),
  radiusMeters: z.number().int().min(50).max(50000).default(1000),
  countryCode:  z.string().max(2).optional().nullable(),
  city:         z.string().max(100).optional().nullable(),
  note:         z.string().max(1000).optional().nullable(),
});

router.post("/admin/airport/caution-zones", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc, userId } = admin;

  const parsed = cautionZoneSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const d = parsed.data;

  const { data, error } = await sc.from("geo_zones").insert({
    name:          d.name,
    // The database has no word for these kinds: it keeps 'custom', and the chosen word in metadata.
    ...cautionZoneColumns(d.zoneType, { iata_code: d.iataCode, note: d.note ?? null, source: "admin" }),
    center_lat:    d.centerLat,
    center_lng:    d.centerLng,
    radius_meters: d.radiusMeters,
    country_code:  d.countryCode ?? null,
    city:          d.city ?? null,
    created_by:    userId,
    is_system:     true,
  }).select("id").maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }
  res.status(201).json({ ok: true, id: (data as any)?.id });
});

// ── Admin: DELETE /api/admin/airport/caution-zones/:id ───────────────────────

router.delete("/admin/airport/caution-zones/:id", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const { error } = await sc
    .from("geo_zones")
    .delete()
    .eq("id", req.params.id)
    .eq("is_system", true);

  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ ok: true });
});

// ── Admin: GET /api/admin/airport/verified-places ────────────────────────────
// Lists discovery_places near airports awaiting or already verified by admin.

router.get("/admin/airport/verified-places", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const statusFilter = req.query.status ? String(req.query.status) : "pending";
  const city         = req.query.city   ? String(req.query.city)   : undefined;
  const limitRaw     = parseInt(String(req.query.limit ?? "50"), 10);
  const limit        = isNaN(limitRaw) || limitRaw < 1 ? 50 : Math.min(limitRaw, 200);

  let q = sc
    .from("discovery_places")
    .select("id, city, name, place_type, category, blurb, verified, status, created_at, submitted_by")
    .eq("status", statusFilter)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (city) q = q.ilike("city", `%${city}%`);

  const { data, error } = await q;
  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ places: data ?? [] });
});

// ── Admin: PATCH /api/admin/airport/verified-places/:id ──────────────────────

const verifyPlaceSchema = z.object({
  status:   z.enum(["approved", "rejected", "pending"]).optional(),
  verified: z.boolean().optional(),
  note:     z.string().max(500).optional().nullable(),
});

router.patch("/admin/airport/verified-places/:id", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const parsed = verifyPlaceSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const updates: Record<string, unknown> = {};
  if (parsed.data.status   !== undefined) updates.status   = parsed.data.status;
  if (parsed.data.verified !== undefined) updates.verified = parsed.data.verified;
  if (parsed.data.note     !== undefined) updates.note     = parsed.data.note;

  if (Object.keys(updates).length === 0) {
    sendError(res, "invalid_payload", "No fields to update"); return;
  }

  const { data, error } = await sc
    .from("discovery_places")
    .update(updates)
    .eq("id", req.params.id)
    .select("id, status, verified")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }
  if (!data) { sendError(res, "not_found", "Place not found"); return; }
  res.json({ ok: true, place: data });
});

// ── Admin: GET /api/admin/airport/reports ────────────────────────────────────
// Lists layover_recommendations that are flagged for admin review.

router.get("/admin/airport/reports", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const limitRaw = parseInt(String(req.query.limit ?? "50"), 10);
  const limit    = isNaN(limitRaw) || limitRaw < 1 ? 50 : Math.min(limitRaw, 200);

  const { data, error } = await sc
    .from("layover_recommendations")
    .select("id, session_id, title, description, rec_type, safety_rating, source, status, created_at")
    .eq("status", "flagged")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ reports: data ?? [], count: (data ?? []).length });
});

// ── Admin: POST /api/admin/airport/reports/:id/resolve ───────────────────────

const resolveReportSchema = z.object({
  action: z.enum(["approve", "hide", "keep_flagged"]),
});

router.post("/admin/airport/reports/:id/resolve", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const parsed = resolveReportSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", "action must be one of: approve, hide, keep_flagged");
    return;
  }

  const newStatus = parsed.data.action === "approve"
    ? "active"
    : parsed.data.action === "hide"
    ? "hidden"
    : "flagged";

  const { data, error } = await sc
    .from("layover_recommendations")
    .update({ status: newStatus })
    .eq("id", req.params.id)
    .select("id, status")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }
  if (!data) { sendError(res, "not_found", "Recommendation not found"); return; }
  res.json({ ok: true, id: (data as any).id, status: (data as any).status });
});

// ── Admin: the curated per-place dwell (census-discovery §81, A14; D-W10S2-3) ─
//
// The ONE writer of `layover_place_dwell` (migration 3466). A dwell is a
// statement about one place by someone accountable for it — the venue's own
// published figure, or a curator's timed visit — with its confidence and its
// evidence in words. Never a category default. Read by Discovery's Layover
// mode only while `layover_place_dwell_enabled` is on; writing a row changes
// nothing a traveller sees until then.

const placeDwellSchema = z.object({
  activityMin: z.number().int().min(DWELL_MIN_MINUTES).max(DWELL_MAX_MINUTES),
  sourceClass: z.enum(DWELL_SOURCE_CLASSES),
  confidence:  z.enum(DWELL_CONFIDENCE),
  evidence:    z.string().trim().min(1).max(500),
});

router.put("/admin/airport/place-dwell/:placeId", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const parsed = placeDwellSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload"); return; }
  const r = await upsertCuratedDwell(admin.sc, req.params.placeId, admin.userId, parsed.data);
  if (!r.ok) {
    if (r.reason === "invalid") { sendError(res, "invalid_payload", r.message); return; }
    if (r.reason === "place_not_found") { sendError(res, "not_found", r.message); return; }
    sendError(res, "degraded_unavailable", r.message);
    return;
  }
  res.json({ ok: true, dwell: r.dwell });
});

router.delete("/admin/airport/place-dwell/:placeId", async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const r = await deleteCuratedDwell(admin.sc, req.params.placeId);
  if (!r.ok) { sendError(res, "degraded_unavailable", r.message); return; }
  res.json({ ok: true });
});

export default router;

// ─────────────────────────────────────────────────────────────────────────────
// PER-PIN FEASIBILITY ON THE TRAVELLER'S OWN PLAN — census L17 / L115 / L270
// ─────────────────────────────────────────────────────────────────────────────
/**
 * THE THREE IMPORTS THIS FUNCTION NEEDS, DECLARED HERE RATHER THAN AT THE TOP.
 *
 * An `import` declaration is legal at any top level of a module and is hoisted
 * wherever it sits, so this is a placement choice and not a trick. The reason is
 * the one the function's own comment gives below: two census documents carry
 * ANCHORED citations (`path:line#literal`) into this file as far down as line
 * 3806, `check:doc-citations` re-reads every one against the line it names, and
 * this lane may not edit either document. Adding two lines to the import block
 * would move eighteen of them. Everything this pass added therefore lives past
 * the last citation, imports included, and every call site is a line-for-line
 * substitution.
 */
import { bandCandidates } from "../services/airport/LayoverEnvelope.js";
import { placePoint } from "../services/airport/LayoverTravelTime.js";
import {
  candidateFeasibilityFrom,
  AIRSIDE_UNBANDED_REASON,
  NO_POSITION_UNBANDED_REASON,
} from "../services/airport/layoverRankingFeasibility.js";

/**
 * Band every plan stop against the certified envelope this request already cut.
 *
 * ── THE GAP THIS CLOSES ──────────────────────────────────────────────────────
 * census-layover L17 ("Map visualises the certified envelope / recommendations
 * / routes") and L115 ("Map consumes the active snapshot and envelope
 * geometry") both end on the same sentence: the map "visualises nothing the
 * requirement names: no envelope, no route, no PER-PIN FEASIBILITY". Half of
 * that is stale — `GET /:id/overview` has published `safeEnvelope`, a centre
 * and a radius, since census L63, and geometry is exactly what that is. The
 * per-pin half was true. `generateRecommendations` has banded its CANDIDATE
 * cards against that same disc for several passes
 * (`services/airport/LayoverRecommendationService.ts`), and the plan the
 * traveller actually built was the one surface that never asked: a stop came
 * back with a title, a duration, a coordinate and no statement at all about
 * whether the certified window reaches it.
 *
 * ── NO SECOND DERIVATION ─────────────────────────────────────────────────────
 * Every number here comes from the record the caller already certified. The
 * envelope is `safeEnvelopeFor(airport, record)` — the same call, with the same
 * confidence haircut, that `publishedSafeEnvelope` publishes (or withholds, under a
 * closed gate) as `safeEnvelope`, so a blocked pin lies outside the radius drawn. The band is
 * `bandCandidates`, the same function the recommendation path uses, at the same
 * default provider, so a place is judged the same way whether it arrives as a
 * card or as a stop somebody already planned. `certifySessionFeasibility` is
 * NOT called: `src/test/layoverFeasibilityRecord.test.ts` pins the
 * certification sites in this file to a named list of handlers, and adding one
 * here would be a second derivation of the very thing that list exists to
 * prevent.
 *
 * ── AN ABSENCE IS PUBLISHED AS AN ABSENCE ────────────────────────────────────
 * Two stops cannot be banded and neither is given a band that looks measured:
 * an AIRSIDE stop has no landside journey to measure, and a landside stop with
 * no coordinate could not be placed. Both come back `certified: false` with the
 * layover domain's own reason string — the same two constants the card path
 * uses — and a NULL distance. A zero here would be the defect census L47 was
 * opened for, one surface further along.
 *
 * ── WHY THIS FUNCTION IS AT THE FOOT OF THE FILE ─────────────────────────────
 * Not style. `docs/architecture/census-layover.md` and
 * `docs/architecture/census-highlights-memories.md` carry ANCHORED citations
 * (`path:line#literal`) into this file as far down as line 3806, and
 * `check:doc-citations` re-reads every one of them against the line it names.
 * An insertion anywhere above that breaks eighteen of them in two documents
 * this lane may not edit, which is the constraint §39 of census-layover
 * measured and recorded ("every edit in this pass had to be append-only past
 * the last cited line, or line-for-line"). So the call sites are line-for-line
 * substitutions and the new code lives here, past the last citation.
 */
async function bandPlanStops(
  airport: AirportProfile,
  record: LayoverFeasibilityRecord,
  stops: any[],
): Promise<any[]> {
  if (stops.length === 0) return stops;
  // The SAME envelope the response publishes, from the SAME certified record.
  const envelope = safeEnvelopeFor(airport, record);
  const placeable = stops
    .map((s) => ({ stop: s, point: s.insideAirport ? null : placePoint({ lat: s.lat, lng: s.lng }) }))
    .filter((c) => c.point !== null);
  const bands = await bandCandidates(
    envelope,
    placeable.map((c) => ({ key: c.stop.id as string, point: c.point })),
    new Date(record.inputs.nowMs),
  );
  return stops.map((s) => {
    const verdict = s.insideAirport ? undefined : bands.get(s.id as string);
    const unbandedReason = s.insideAirport ? AIRSIDE_UNBANDED_REASON : NO_POSITION_UNBANDED_REASON;
    return {
      ...s,
      envelope: {
        ...candidateFeasibilityFrom(verdict, unbandedReason),
        // The map's own three, which `CandidateFeasibility` does not carry.
        // Null when nothing was measured — never a zero, which a surface would
        // render as "next door".
        distanceMetres: verdict?.distanceMetres ?? null,
        roundTripLowerBoundMin: verdict?.roundTripLowerBoundMin ?? null,
        returnDepartsAt: verdict?.returnDepartsAt ?? null,
      },
    };
  });
}

// Imported at the TAIL so no cited line above moves; ESM hoists it.
import { recordLayoverOutcome } from "../services/layover/LayoverOutcomeStore.js";

// ─────────────────────────────────────────────────────────────────────────────
// TRAVELLER CHECKPOINTS — census-layover L30 / L173 / L43
// ─────────────────────────────────────────────────────────────────────────────
//
// Registered at the TAIL of the module, after `export default router`, so that
// no line any census cites moves. Express routes attach when this module is
// evaluated, which is before the router is mounted anywhere, so position in the
// file changes nothing about matching; the two paths overlap no other route.
//
// "I've left the airport" / "I'm back at the airport", reported by the traveller
// — the only observer this tree has (see LayoverCheckpointStore's header). A
// report FEEDS the outcome row and is published back as `airportPresence`; it
// never moves the certified deadline, verdict or return state.

router.get("/airport/sessions/:id/checkpoints", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) { sendError(res, "feature_disabled"); return; }
  const session = await ownedSessionOr(res, sc, req.params.id, auth.user.id);
  if (!session) return;

  const read = await readTravellerCheckpoints(sc, session.id, Date.now());
  if (!read.ok && read.reason === "read_failed") {
    sendError(res, "degraded_unavailable", "Your checkpoints could not be loaded. Please try again.");
    return;
  }
  if (!read.ok) {
    // OFF is not "none": `checkpoints` is null, never [], so a client cannot
    // render "you have not reported anything" for a store that does not exist.
    res.json({ ok: true, available: false, reason: read.reason, checkpoints: null, airportPresence: null });
    return;
  }
  res.json({ ok: true, available: true, checkpoints: read.checkpoints, airportPresence: airportPresenceFrom(read.checkpoints) });
});

router.post("/airport/sessions/:id/checkpoints", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const type = req.body?.type;
  const operationId = req.body?.operationId;
  if (!isTravellerCheckpointType(type)) {
    sendError(res, "invalid_payload", `type must be one of ${TRAVELLER_CHECKPOINT_TYPES.join(", ")}`);
    return;
  }
  if (!isOperationId(operationId)) {
    sendError(res, "invalid_payload", "operationId is required (1-120 characters) so a retried tap is the same checkpoint");
    return;
  }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) { sendError(res, "feature_disabled"); return; }
  const session = await ownedSessionOr(res, sc, req.params.id, auth.user.id);
  if (!session) return;
  if (!(LAYOVER_LIVE_SESSION_STATUSES as readonly string[]).includes(session.status)) {
    sendError(res, "conflict", "This layover has ended, so there is nothing to report.");
    return;
  }

  const nowMs = Date.now();
  const written = await recordTravellerCheckpoint(sc, {
    sessionId: session.id, type, operationId, nowMs, departureTime: session.departureTime,
  });
  if (!written.ok) {
    if (written.reason === "persistence_disabled") {
      sendError(res, "feature_disabled", "Checkpoints are not switched on yet.");
    } else {
      sendError(res, "degraded_unavailable", "Your checkpoint was not saved. Please try again.");
    }
    return;
  }
  // The presence AFTER this report. A failed re-read is reported as unknown,
  // never derived from the one row just written as if it were the whole story.
  const read = await readTravellerCheckpoints(sc, session.id, nowMs);
  res.status(written.duplicate ? 200 : 201).json({
    ok: true,
    checkpoint: written.checkpoint, ...(type === "AIRPORT_REENTRY" ? { safeReturn: await closeLayoverSafeReturnAtAirport(sc,auth.user.id,session.id) } : {}),
    duplicate: written.duplicate,
    airportPresence: read.ok ? airportPresenceFrom(read.checkpoints) : null, ...(await lifecycleForWrite(sc, type === "LANDSIDE_EXIT" ? "checkpoint_landside_exit" : "checkpoint_airport_reentry", session.status, session.id)), // census L43
  });
});

import {
  TRAVELLER_CHECKPOINT_TYPES,
  airportPresenceFrom,
  isOperationId,
  isTravellerCheckpointType,
  readTravellerCheckpoints,
  recordTravellerCheckpoint,
  applyLandsideSuppression,
  landsideSuppressionFor,
  landsideSuppressionWire,
} from "../services/layover/LayoverCheckpointStore.js";

// ─────────────────────────────────────────────────────────────────────────────
// PRESENCE INTENTS — census-layover L27 / L129 / L187 (§4 layover_presence, §14 L1)
// ─────────────────────────────────────────────────────────────────────────────
//
// Registered at the TAIL, like the check-in routes above, so no cited line moves.
// The traveller's own record, and the city's COUNTS per intent among the
// travellers `cityPresence` already cleared — never who. Behind
// `layover_presence_intents_enabled` (seeded FALSE by 3900).

/** The record the traveller may set, and whether they may set one at all right now. */
async function presenceIntentsPreconditions(sc: any, res: any, session: LayoverSession, userId: string): Promise<boolean> {
  if (!(LAYOVER_LIVE_SESSION_STATUSES as readonly string[]).includes(session.status)) {
    sendError(res, "conflict", "This layover has ended.");
    return false;
  }
  if (!session.shareCityStatus) {
    sendError(res, "conflict", "Turn on sharing your city first — intents are only shown to travellers who share theirs.", { exposeDetail: true, reason: "sharing_off" });
    return false;
  }
  const gate = discloseSharingGate(await evaluateSharingGate(sc, { userId, tripId: session.tripId }));
  if (!gate.allowed) {
    sendError(res, "conflict", "Your location settings keep you hidden here, so nothing about you is shown.", { exposeDetail: true, reason: gate.degraded ? "sharing_settings_unreadable" : "sharing_gate_closed" });
    return false;
  }
  return true;
}

/**
 * D-PRESENCE-K-2 (lead ruling 2026-10-07, amending D-PRESENCE-K after the third
 * verification's F1): the population an intent count measures is the SAME for
 * every viewer — the city's travellers with a live, city-shared layover whose
 * own sharing preference publishes them. NO viewer-dependent exclusion: not the
 * viewer, not a block relation, not a crew. Any of those makes the number a
 * function of something the viewer controls (join a crew, block someone), and
 * the difference between two numbers is then one named person's intents. A
 * viewer who can name anyone in this population is withheld the counts WHOLE
 * instead (the route below).
 *
 * Ordered and wide (1,000 sessions) so the same instant gives the same set to
 * every viewer; `cityPresence`'s unordered 100-row read is a presence-list
 * decoration and is not reused here. An unreadable table or preference read is
 * a refusal, never an empty city.
 */
export async function cityIntentPopulation(
  sc: any,
  city: string | null,
): Promise<{ ok: true; ids: string[] } | { ok: false; reason: "presence_unreadable" | "sharing_preferences_unreadable" }> {
  if (!city || city === "Unknown") return { ok: true, ids: [] };
  const { data: rows, error } = await sc
    .from("layover_sessions")
    .select("user_id, manual_city, airport_profiles(city)")
    .eq("status", "active")
    .eq("share_city_status", true)
    .gt("departure_time", new Date().toISOString())
    .order("id", { ascending: true })
    .limit(1000);
  if (error) {
    logger.warn({ err: error, city }, "layover intent population: layover_sessions unreadable — refusing rather than counting nobody");
    return { ok: false, reason: "presence_unreadable" };
  }
  const target = city.trim().toLowerCase();
  const ids = Array.from(new Set(
    ((rows ?? []) as any[])
      .filter((r: any) => String(r.airport_profiles?.city ?? r.manual_city ?? "").trim().toLowerCase() === target)
      .map((r: any) => String(r.user_id)),
  ));
  if (ids.length === 0) return { ok: true, ids: [] };
  const publishable = await publishableUserIds(sc, ids);
  if (publishable.kind === "degraded") return { ok: false, reason: "sharing_preferences_unreadable" };
  return { ok: true, ids: publishable.value.allowed };
}

/**
 * D-PRESENCE-K-4 (lead ruling 2026-10-08, from the fifth verification's F2):
 * EVERY presence count a client can read obeys K-3 — the L0 `GET /:id/presence`
 * count and the overview's `othersInCity` go through HERE, as the intent counts
 * go through the route below. ONE function, so the two doors cannot disagree:
 *   - ladder OFF: the presence surface names people (L2), and a count beside a
 *     roster is withheld whole (D-PRESENCE-K rule 2) — no read at all;
 *   - any of the viewer's rosters for the city non-empty (crew card, trip crew,
 *     buddy roster): withheld whole (K-3 rule 3), whoever is counted;
 *   - otherwise the hourly snapshot (K-3 rule 4) of the VIEWER-INVARIANT city
 *     population (`cityIntentPopulation`: no viewer exclusion, no block, no
 *     crew — K-2), with k applied before it is stored (rule 1).
 * Before this, both doors served `cityPresence`'s live count: blocks filtered
 * per viewer, the viewer excluded, no k, recomputed per request — a viewer
 * could block a named person and re-read to learn whether they were sharing
 * (V-R5 F2). An unreadable roster, population or snapshot is `ok: false`,
 * never a count.
 */
export type PresenceCountAnswer =
  | { ok: true; count: number | null; withheld: "roster_visible" | "below_k" | null; asOf: string | null }
  | { ok: false; reason: string };

export async function presenceCountForViewer(
  sc: any,
  args: { viewerId: string; tripId: string | null; city: string | null; ladderEnabled: boolean; nowMs: number },
): Promise<PresenceCountAnswer> {
  if (!args.ladderEnabled) return { ok: true, count: null, withheld: "roster_visible", asOf: null };
  const rosters = await viewerRosters(sc, args.viewerId, args.tripId, new Date(args.nowMs).toISOString(), args.city);
  if (!rosters.ok) return { ok: false, reason: rosters.reason };
  if (rosters.nonEmpty) return { ok: true, count: null, withheld: "roster_visible", asOf: null };
  const city = args.city;
  if (!city || city === "Unknown") return { ok: true, count: null, withheld: "below_k", asOf: null };
  const snap = await cityCountsSnapshot(sc, city);
  if (!snap.ok) return { ok: false, reason: snap.reason };
  return { ok: true, count: snap.presence, withheld: snap.presence === null ? "below_k" : null, asOf: snap.asOf };
}

/**
 * D-PRESENCE-K-5 (lead ruling 2026-10-09, from V-R6 R6-3): the ONE computation
 * behind every presence count a client can read. The city's population and
 * its per-intent counts are measured together, at one instant, into one
 * snapshot per city-hour; GET /:id/presence, the overview and GET
 * /:id/presence/intents all read it, so the total and the per-intent numbers
 * can never describe two different instants. Intents switched off at that
 * instant store `intents: null`; any unreadable read stores nothing.
 */
async function cityCountsSnapshot(sc: any, city: string) {
  return cityPopulationSnapshot(city, async (atMs) => {
    const population = await cityIntentPopulation(sc, city);
    if (!population.ok) return { ok: false, reason: population.reason };
    const counts = await intentCounts(sc, population.ids, atMs);
    if (!counts.ok) {
      return counts.reason === "intents_disabled"
        ? { ok: true, population: population.ids.length, intents: null }
        : { ok: false, reason: counts.reason };
    }
    return { ok: true, population: population.ids.length, intents: counts.counts };
  });
}

router.get("/airport/sessions/:id/presence/intents", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;
  const nowMs = Date.now();

  const own = await readOwnPresence(sc, session.id, nowMs);
  if (!own.ok && own.reason === "intents_disabled") {
    res.json({ ok: true, available: false, own: null, counts: null });
    return;
  }
  if (!own.ok) { sendError(res, "degraded_unavailable", "Your intents could not be loaded. Please try again."); return; }

  // Counts only for a traveller who is themselves sharing and whose sharing
  // gate is open — the reciprocity rule GET /:id/presence applies.
  const gate = discloseSharingGate(await evaluateSharingGate(sc, { userId: user.id, tripId: session.tripId }));
  if (!session.shareCityStatus || !gate.allowed) {
    res.json({ ok: true, available: true, own: own.record, counts: null, countsWithheld: session.shareCityStatus ? "sharing_gate_closed" : "sharing_off" });
    return;
  }
  // D-PRESENCE-K rule 2 (LayoverPresenceStore.ts): no count beside a roster.
  // With the ladder off, GET /:id/presence names the same population, so the
  // counts are withheld whole. An unreadable flag reads as off: withheld.
  if (!(await isFlagEnabled(sc, "layover_presence_ladder_enabled"))) {
    res.json({ ok: true, available: true, own: own.record, counts: null, countsWithheld: "roster_visible" });
    return;
  }
  const airport = await airportOr503(sc, res, session);
  if (!airport) return;
  const city = airport.city !== "Unknown" ? airport.city : session.manualCity;
  // D-PRESENCE-K-3 rule 3: withheld WHOLE whenever ANY of the viewer's rosters
  // for this city is non-empty — whoever is in the counted population — so the
  // withholding says nothing the viewer's own rosters do not already show.
  const rosters = await viewerRosters(sc, user.id, session.tripId ?? null, new Date(nowMs).toISOString(), city ?? null);
  if (!rosters.ok) { sendError(res, "degraded_unavailable", "Intents nearby could not be loaded. Please try again."); return; }
  if (rosters.nonEmpty) {
    res.json({ ok: true, available: true, own: own.record, counts: null, countsWithheld: "roster_visible" });
    return;
  }
  if (!city || city === "Unknown") {
    // As before: no city, no population — every intent below k, withheld.
    res.json({ ok: true, available: true, own: own.record, counts: discloseIntentCounts(emptyIntentCounts()), minimumCount: PRESENCE_INTENT_MIN_K, city: null });
    return;
  }
  // Rule 4: one snapshot per city per hour, the same for every viewer, over the
  // viewer-invariant city population (rule 3). Rule 1 (k) is applied inside it.
  // D-PRESENCE-K-5: the same city-hour snapshot as the presence count.
  const snapshot = await cityCountsSnapshot(sc, city);
  // `intents: null` = the feature was off at the snapshot's instant: no counts this hour, fail closed.
  if (!snapshot.ok || snapshot.intents === null) { sendError(res, "degraded_unavailable", "Intents nearby could not be loaded. Please try again."); return; }
  res.json({ ok: true, available: true, own: own.record, counts: snapshot.intents, countsAsOf: snapshot.asOf, refreshMinutes: PRESENCE_INTENT_SNAPSHOT_MS / 60_000, minimumCount: PRESENCE_INTENT_MIN_K, city });
});

router.put("/airport/sessions/:id/presence/intents", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;
  const nowMs = Date.now();
  const parsed = parsePresenceInput(req.body, session, nowMs);
  if (!parsed.ok) { sendError(res, "invalid_payload", PRESENCE_INPUT_MESSAGES[parsed.error], { exposeDetail: true, reason: parsed.error }); return; }
  if (!(await presenceIntentsPreconditions(sc, res, session, user.id))) return;
  const written = await setPresenceIntents(sc, { sessionId: session.id, userId: user.id, record: parsed.value, nowMs });
  if (!written.ok) {
    if (written.reason === "intents_disabled") sendError(res, "feature_disabled", "Intents are not switched on yet.");
    else sendError(res, "degraded_unavailable", "Your intents were not saved. Please try again.");
    return;
  }
  res.json({ ok: true, own: written.record });
});

router.delete("/airport/sessions/:id/presence/intents", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, session } = ctx;
  const cleared = await clearPresenceIntents(sc, session.id);
  if (!cleared.ok) {
    if (cleared.reason === "intents_disabled") sendError(res, "feature_disabled", "Intents are not switched on yet.");
    else sendError(res, "degraded_unavailable", "Your intents were not removed. Please try again.");
    return;
  }
  res.json({ ok: true, own: null });
});

const PRESENCE_INPUT_MESSAGES: Record<PresenceInputError, string> = {
  intents_invalid: `intents must be a list drawn from ${PRESENCE_INTENTS.join(", ")}`,
  available_until_invalid: "availableUntil must be an ISO time",
  available_until_past_departure: "You can't be open after your flight leaves.",
  available_until_not_in_future: "That time has already passed.",
  max_travel_invalid: `maxTravelMinutes must be a whole number from ${MAX_TRAVEL_MINUTES_RANGE.min} to ${MAX_TRAVEL_MINUTES_RANGE.max}`,
};

import {
  MAX_TRAVEL_MINUTES_RANGE,
  PRESENCE_INTENTS,
  PRESENCE_INTENT_MIN_K, discloseIntentCounts, viewerRosters, cityPopulationSnapshot, PRESENCE_INTENT_SNAPSHOT_MS, emptyIntentCounts,
  clearPresenceIntents,
  intentCounts,
  parsePresenceInput,
  readOwnPresence,
  setPresenceIntents,
  type PresenceInputError,
} from "../services/layover/LayoverPresenceStore.js";
// ═════════════════════════════════════════════════════════════════════════════
// LAY-FIX follow-ups (PR #624 verification, items 3 and 4). At the foot of the
// file for the reason `bandPlanStops` gives above: lines above are cited.
// ═════════════════════════════════════════════════════════════════════════════

/**
 * §8 `SafeEnvelope` AS PUBLISHED — through the landside gate.
 *
 * `safeEnvelopeFor` cuts the envelope from `usableMinutes`, and the usable
 * window is the same number whether or not the traveller may leave the airport.
 * So a refused border with 493 usable minutes was published a ring, and the
 * client drew it under the words "SAFE ENVELOPE" beside a verdict of "No".
 *
 *   closed   WITHHELD (`safeEnvelope: null`, `withheld: "landside_closed"`).
 *            There is no reach to draw for a traveller who is not leaving.
 *   caution  published, with `status: "caution"` and the gate's own cautions.
 *            The clock still has a reach and the verdict card still says so
 *            ("Time is fine — entry unconfirmed"); what the client may not do is
 *            call it SAFE. Same choice as the verdict card: said, in amber.
 *   open     published as it always was.
 *
 * `bandPlanStops` keeps the RAW envelope: a band can refuse a stop and can never
 * certify one, so withholding it would only un-block pins.
 */
function publishedSafeEnvelope(airport: AirportProfile, record: LayoverFeasibilityRecord): {
  safeEnvelope: ReturnType<typeof safeEnvelopeFor>;
  safeEnvelopeGate: { status: LandsideStatus; cautions: LandsideCaution[]; withheld: "landside_closed" | "no_airport_coordinate" | null };
} {
  const status = landsideStatusOf(record);
  if (status === "closed") {
    return { safeEnvelope: null, safeEnvelopeGate: { status, cautions: [], withheld: "landside_closed" } };
  }
  const envelope = safeEnvelopeFor(airport, record);
  return {
    safeEnvelope: envelope,
    safeEnvelopeGate: {
      status,
      cautions: status === "caution" ? [...(record.landsideGate.cautions ?? [])] : [],
      withheld: envelope ? null : "no_airport_coordinate",
    },
  };
}

/**
 * What a crew payload says about leaving the airport as a GROUP: nothing.
 *
 * The crew wrapper certifies crewmates without an entry fact, deliberately — a
 * crewmate's passport position is not this surface's to read or publish. So no
 * crew answer can ever mean "this group may go landside", and the payload says
 * so in a field rather than leaving a client to infer it from a deadline.
 */
const CREW_LANDSIDE_CLEARANCE = "each_member_checks_their_own" as const;

/**
 * Where a crew's meeting point is, as far as anything here can know.
 *
 * `layover_crews.meeting_point_label` is free TEXT ("Terminal 2 food court") with
 * no coordinate and no place behind it — migration 2984 asserts the absence —
 * so nothing can classify it. A plan stop answers the same question with
 * `insideAirport`, and this reuses that vocabulary rather than minting another:
 * the creator SAYS, and a meeting point nobody classified is `unstated`.
 *
 *   none             no meeting point was given.
 *   inside_airport   declared inside the airport. Not a landside trip.
 *   outside_airport  declared outside it. The ONE case the landside gate reads.
 *   unstated         a label and no declaration (every client before this one).
 *                    NOT gated: it may well be the food court, and refusing it
 *                    would stop a traveller meeting people in the terminal on
 *                    the strength of a guess. Nothing affirms it either — the
 *                    crew card says each member checks their own answer.
 */
function crewMeetingPointPlace(
  input: { meetingPointLabel?: string | null; meetingPointInsideAirport?: boolean | null },
): "none" | "inside_airport" | "outside_airport" | "unstated" {
  if (input.meetingPointLabel === null || input.meetingPointLabel === undefined) return "none";
  if (input.meetingPointInsideAirport === true) return "inside_airport";
  return input.meetingPointInsideAirport === false ? "outside_airport" : "unstated";
}

/** Why a traveller whose own landside gate is closed may not set a meeting point outside the airport. */
const CREW_LANDSIDE_MEETING_POINT_REFUSAL =
  "Your own layover does not allow leaving the airport right now, so you cannot set a meeting point outside it. " +
  "Pick somewhere inside the airport, or leave the meeting point out.";

/**
 * The VIEWER's own gate, for a crew they are already in.
 *
 * Their own session, their own passport: `layoverBuddyDecision` with their own
 * entry fact, exactly as `GET /crew`'s roster gate certifies them. `"unknown"`
 * when their airport could not be resolved — said as unknown, never as open.
 */
async function crewViewerLandside(
  sc: any,
  viewerId: string,
  session: LayoverSession,
  nowMs: number,
): Promise<LandsideStatus | "unknown"> {
  const resolved = await resolveAirportForSession(sc, session);
  if (!resolved.ok) return "unknown";
  return crewMeetGateFor(sc, viewerId, resolved.airport, session, nowMs, await sessionEntry(sc, resolved.airport, session)).landside;
}


// ─────────────────────────────────────────────────────────────────────────────
// §5 LIFECYCLE — census-layover L39 / L40 / L43 (services/airport/LayoverLifecycle.ts)
// ─────────────────────────────────────────────────────────────────────────────
//
// At the TAIL so no cited line above moves; ESM hoists the imports and function
// declarations hoist within the module. ADVISORY: nothing here refuses a write.
//
//   `layover_lifecycle_machine_enabled` OFF (the seed, migration 3632): SHADOW.
//     The graph runs beside each write and beside the overview's projection;
//     where it disagrees, one structured `layover_lifecycle_shadow` line is
//     logged. The response is byte-for-byte what it was.
//   ON: the overview publishes `lifecycle` and each transition route publishes
//     the transition it made. Still no write is refused.

import {
  airportPresenceFrom as lifecycleAirportPresence,
  readTravellerCheckpoints as lifecycleCheckpoints,
} from "../services/layover/LayoverCheckpointStore.js";
import {
  lifecycleStateFrom,
  shadowStoredOperation,
  storedStatusState,
  type StoredOperation,
} from "../services/airport/LayoverLifecycle.js";

/** One write's lifecycle: logged when the graph has no edge for it, published only when the flag is ON. */
async function lifecycleForWrite(
  sc: any,
  op: StoredOperation,
  priorStatus: string | null,
  sessionId: string,
): Promise<{ lifecycle?: { operation: StoredOperation; event: string; transition: unknown; divergent: boolean } }> {
  const v = shadowStoredOperation(op, priorStatus === null ? null : storedStatusState(priorStatus));
  if (v.divergent) {
    logger.info({ sessionId, operation: op, event: v.event, transition: v.transition }, "layover_lifecycle_shadow: write made with no graph edge");
  }
  if (!await isFlagEnabled(sc, "layover_lifecycle_machine_enabled")) return {};
  await storeLifecycleForOperation(sc, sessionId, op); return { lifecycle: { operation: v.operation, event: v.event, transition: v.transition, divergent: v.divergent } }; // census L33 (3827): a checkpoint's §5 transition, stored on the graph's word (needs layover_flight_connections_enabled too)
}

/**
 * The overview's lifecycle. OFF: the projection is compared with the graph's
 * guard on the record already certified (no extra read) and a divergence is
 * logged. ON: the traveller's latest checkpoint is read as well and the
 * evaluation is published. A checkpoint read that fails or is gated is `null`
 * — the session is placed from the record alone, never from a guess.
 */
async function overviewLifecycle(
  sc: any,
  sessionId: string,
  status: LayoverSession["status"],
  record: LayoverFeasibilityRecord,
  hasLandsidePlan: boolean,
  nowMs: number,
): Promise<{ lifecycle?: ReturnType<typeof lifecycleStateFrom> & { checkpointRead: "ok" | "unavailable" } }> {
  const projectedState = layoverStateOf(record, status, hasLandsidePlan);
  const on = await isFlagEnabled(sc, "layover_lifecycle_machine_enabled");
  let latestCheckpoint: "LANDSIDE_EXIT" | "AIRPORT_REENTRY" | null = null;
  let checkpointRead: "ok" | "unavailable" = "unavailable";
  if (on) {
    const read = await lifecycleCheckpoints(sc, sessionId, nowMs);
    if (read.ok) {
      checkpointRead = "ok";
      const presence = lifecycleAirportPresence(read.checkpoints);
      latestCheckpoint = presence === "landside" ? "LANDSIDE_EXIT" : presence === "airside" ? "AIRPORT_REENTRY" : null;
    }
  }
  const evaluation = lifecycleStateFrom({ projectedState, record, hasLandsidePlan, latestCheckpoint });
  if (evaluation.divergence.length > 0) {
    logger.info({ sessionId, divergence: evaluation.divergence, state: evaluation.state, projectedState, guardFailures: evaluation.guardFailures }, "layover_lifecycle_shadow: overview");
  }
  if (on) await storeProjectedLifecycle(sc, sessionId, evaluation.state); return on ? { lifecycle: { ...evaluation, checkpointRead } } : {}; // census L33 (3827): the placement stored, unless an observation holds the state
}

// ─────────────────────────────────────────────────────────────────────────────
// §13 MAP BANDS — census-layover L67 (services/airport/layoverMapBands.ts)
// ─────────────────────────────────────────────────────────────────────────────
// At the TAIL so no cited line above moves. `bandPlanStops` is unchanged; under
// `layover_map_bands_enabled` (migration 3633, seeded FALSE) each stop also
// carries `mapBand` — SAFE / TIGHT / BLOCKED from the certified budget and the
// landside gate the plan fit was read under. OFF: the stops are what they were.

import { withMapBands } from "../services/airport/layoverMapBands.js";

export async function mapBandedStops(sc: any, airport: AirportProfile, record: LayoverFeasibilityRecord, stops: any[]): Promise<any[]> { // exported: POST /simulate (routes/layoverSimulate.ts) runs THIS pipeline over a record narrowed to a time budget (census-layover L118)
  const banded = await bandPlanStops(airport, record, stops);
  const enabled = await isFlagEnabled(sc, "layover_map_bands_enabled");
  if (!enabled) return banded;
  const fit = computePlanFit(record, stops);
  return withMapBands(banded, {
    landside: fit.landside.status,
    closedBy: fit.landside.closedBy,
    cautions: fit.landside.cautions,
    usableMinutes: record.envelope.usableMinutes,
    planClockFit: fit.clockFit,
  }, true);
}

// DECISION DIFF — census-layover L190 (§11.1 step 6)
// ─────────────────────────────────────────────────────────────────────────────
//
// Registered at the TAIL so no cited line moves. GET
// /airport/sessions/:id/decisions/diff?from=<snapshotId>&to=<snapshotId> — the
// owner's two STORED snapshots, diffed (`diffSnapshots`). Behind
// `layover_decision_persistence_enabled`: OFF, nothing is read and the answer is
// `{ state: "not_stored" }`. A snapshot of another session is a 404, exactly
// like a missing one; an unreadable or unreplayable row is a 503, never a diff.

import { diffSnapshotsForTraveller } from "../services/layover/LayoverDecisionService.js"; // `changes`: what a traveller is told changed (the app's "since your last answer" card)

const SNAPSHOT_ID_RE = /^snap:[0-9a-f]{32}$/;

router.get("/airport/sessions/:id/decisions/diff", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) { res.json({ featureEnabled: false }); return; }

  const from = typeof req.query.from === "string" ? req.query.from : "";
  const to = typeof req.query.to === "string" ? req.query.to : "";
  if (!SNAPSHOT_ID_RE.test(from) || !SNAPSHOT_ID_RE.test(to)) {
    sendError(res, "invalid_payload", "from and to must both be snapshot ids.");
    return;
  }

  const session = await ownedSessionOr(res, sc, req.params.id, auth.user.id);
  if (!session) return;

  const out = await diffSnapshotsForTraveller(sc, session.id, from, to);
  if (out.ok) { res.json({ featureEnabled: true, state: "stored", diff: out.diff, changes: out.changes }); return; }
  if (out.reason === "persistence_disabled") { res.json({ featureEnabled: true, state: "not_stored", reason: "persistence_disabled" }); return; }
  if (out.reason === "not_found") { sendError(res, "not_found", "Snapshot not found"); return; }
  sendError(res, "degraded_unavailable", "Your layover's decision history could not be read. Please try again.");
});

// census-layover L118 (time-budget chips) — imported at the TAIL so no cited line above moves; ESM hoists it.
import { mapBudgetChipsField } from "../services/airport/layoverMapBudget.js";

// census-layover L296 (App C5) — imported at the TAIL so no cited line above moves; ESM hoists it.
import {
  checkRecommendationPairing, ideasOfOpenAuthors,
  storedRecommendationPairing,
  RECOMMENDATION_EXPIRED_MESSAGE,
} from "../services/airport/LayoverRecommendationService.js";

/**
 * census-layover L296 — Appendix C5, *"Never certify a recommendation against a
 * snapshot other than the one returned with it."*
 *
 * `POST /stops/from-recommendation` copies a card's certified numbers into the
 * traveller's plan, so it is a certification. It now requires the snapshot the
 * card was returned with (`GET /:id/recommendations` → `snapshotId`) and
 * proceeds only when that is the session's NEWEST generation and that
 * generation certified this card exactly as the row now stands
 * (`judgeRecommendationPairing`). Anything else — no snapshot, a superseded
 * one, the snapshot an overview or safety answer published, a card the newest
 * generation did not produce or has since rewritten — is 409 with Appendix A's
 * `RECOMMENDATION_EXPIRED` and its sentence. The client refetches the cards; it
 * must not retry the add with a different snapshot it did not see the card under.
 *
 * An unreadable generation event is 503 (`degraded_unavailable`, retryable):
 * "we could not check" is never "it checks out".
 *
 * Returns true when the add may proceed; otherwise it has already answered.
 */
async function recommendationPairingOr409(
  sc: any,
  res: any,
  sessionId: string,
  rec: Record<string, unknown>,
  named: unknown,
): Promise<boolean> {
  const check = await checkRecommendationPairing(sc, sessionId, rec, named);
  if (check.ok) return true;
  if (check.kind === "unreadable") {
    sendError(res, "degraded_unavailable", "We could not confirm this idea is still current. Please try again.");
    return false;
  }
  logger.info({ sessionId, why: check.why }, "recommendation add refused: RECOMMENDATION_EXPIRED");
  sendError(res, "conflict", RECOMMENDATION_EXPIRED_MESSAGE, { exposeDetail: true, reason: "RECOMMENDATION_EXPIRED" });
  return false;
}

// census-layover L274 / lead ruling D-41 — imported at the TAIL so no cited line above moves; ESM hoists it.
import { detectTravelScamSignals } from "../domain/telegraph/policies/travelScamSignals.js";

/**
 * Lead ruling D-41 (docs/ops/lead-rulings-20261007-media.md): "Visa Buddy" is
 * withdrawn — *"No Layover path through Rent-a-Buddy offers visa help."* — on
 * the ground that visa help is already a scam signal (`VISA_HELP` in
 * domain/telegraph/policies/travelScamSignals.ts).
 *
 * The layover People card is a path into Rent-a-Buddy: it lists profiles and a
 * tap opens the buddy's ordinary profile. `PATCH /rent-a-buddy/dashboard/offer`
 * writes categories, tagline and bio UNVALIDATED, and `filterLayoverCompatible`
 * admits a profile on ANY compatible category, so a buddy declaring
 * `["city", "visa_assistance"]` — or writing "guaranteed visa, fast-track" in
 * their own words — was offered to a traveller in transit, the population this
 * scam family targets. This is the screen: a profile that offers visa or entry
 * help by a declared service, or in its display name, tagline or bio, is not on
 * the layover list. It stays on the Rent-a-Buddy marketplace, whose own
 * moderation is not this route's to decide. Over-withholding is the cheap
 * error here: a buddy who mentions a visa innocently is simply not suggested
 * between two flights.
 */
const BUDDY_VISA_OR_ENTRY_HELP = /\b(e-?visas?|visas?|immigration|embass(y|ies)|consulates?|entry\s+(permits?|requirements?|paperwork|help|assistance)|border\s+(help|assistance))\b/i;

export function buddyOffersVisaOrEntryHelp(row: { categories?: unknown; display_name?: unknown; tagline?: unknown; bio?: unknown }): boolean {
  const cats = Array.isArray(row.categories) ? row.categories : [];
  if (cats.some((c) => typeof c === "string" && BUDDY_VISA_OR_ENTRY_HELP.test(c.replace(/[_-]+/g, " ")))) return true;
  for (const text of [row.display_name, row.tagline, row.bio]) {
    if (typeof text !== "string" || text.trim() === "") continue;
    if (BUDDY_VISA_OR_ENTRY_HELP.test(text)) return true;
    if (detectTravelScamSignals(text).some((s) => s.family === "VISA_HELP")) return true;
  }
  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// LAYOVER ROUND 2, LANE A — census-layover L175, L189, L191 and L148's reload
// ─────────────────────────────────────────────────────────────────────────────
//
// Registered at the TAIL so no cited line above moves; ESM hoists the imports.

import {
  evaluate as evaluateLayoverFeasibility,
  type EvaluationStorage,
  type FeasibilityEvaluationRefusal,
} from "../services/airport/LayoverFeasibilityService.js";
import { readFlagState } from "../lib/capability/schemaCapability.js";
import { explainSnapshot, replaySessionDecisions } from "../services/layover/LayoverDecisionService.js";

// ── L175 — GET /:id/safety asks `evaluate()` ─────────────────────────────────
//
// `LayoverFeasibilityService.evaluate(sessionId)` is the spec's §18 entry point:
// read the owned session, resolve its airport, certify through the house's one
// derivation and store the certified evaluation when the ledger is switched on.
// `/safety` used to do those steps inline; it now asks the service and publishes
// what it answered. The handler still reads the session and airport first,
// because its 404/503 sentences and `publishedSafeEnvelope(airport, …)` are its
// own; a refusal `evaluate` reaches on its own second read is answered with the
// SAME sentence the first read would have given.
//
// THE ONE PATH `evaluate` DOES NOT TAKE: an ENDED session. It refuses one before
// any write ("a ledger row about a layover that is over is a row about
// nothing"), and `/safety` has always answered one. So an ended session is
// certified by the same one-line derivation and never stored; `persisted` says
// why in the words it used before wherever the flag is off.

/** `evaluate`'s refusals, answered exactly as `ownedSessionOr` / `airportOr503` answer them. */
function feasibilityRefusal(res: any, reason: FeasibilityEvaluationRefusal): void {
  if (reason === "not_found") { sendError(res, "not_found", "Session not found"); return; }
  if (reason === "airport_unreadable") {
    sendError(res, "degraded_unavailable", "Your airport's timings could not be loaded. Please try again.");
    return;
  }
  sendError(res, "degraded_unavailable", "Your layover could not be loaded. Please try again.");
}

/** `/safety`'s three-valued `persisted` member, unchanged in shape. */
type SafetyPersisted =
  | { state: Extract<EvaluationStorage, { stored: true }>["state"]; unwritten: Array<"time_budget" | "return_plan"> }
  | { state: "not_stored"; reason: string };

/** `evaluate`'s ledger outcome on the wire — the same keys, in the same order, as the inline write published. */
export function persistedWire(storage: EvaluationStorage): SafetyPersisted {
  return storage.stored
    ? { state: storage.state, unwritten: storage.unwritten }
    : { state: "not_stored", reason: storage.reason };
}

/**
 * An ENDED session is never stored. Where the ledger is off — production today —
 * that is said exactly as before (`persistence_disabled`); an unreadable flag is
 * `flag_unreadable`, never "off"; with the ledger on, `session_ended`.
 */
export async function endedSessionPersisted(sc: any): Promise<SafetyPersisted> {
  const flag = await readFlagState(sc, "layover_decision_persistence_enabled");
  if (flag === "unreadable") return { state: "not_stored", reason: "flag_unreadable" };
  if (flag !== "on") return { state: "not_stored", reason: "persistence_disabled" };
  return { state: "not_stored", reason: "session_ended" };
}

// ── L148 (round 2) — the overview publishes the SERVER's disruption memory ────
//
// POST /:id/disruption records every transition on `layover_events` and reads
// it back as the prior state of the next report — but no read published it, so
// after a reload the layover screen could only show this phone's copy of the
// last answer it saw, and never a report made from another device. The overview
// now carries the ledger's state through the SAME reader the route remembers
// with (`readDisruptionState`), so the two cannot disagree.
//
// A FAILED READ IS `unknown`, NEVER "no disruption". `default` (nothing was ever
// reported) and `unknown` (the ledger could not be read) are different facts;
// collapsing the second into the first is how a cancelled flight would come back
// on the screen as an on-time one. The overview itself still answers: the
// disruption memory is not worth the traveller's deadline.

export type OverviewDisruption =
  | {
      status: "known";
      state: DisruptionState;
      /** `ledger` = a recorded report; `default` = none was ever recorded. */
      source: "ledger" | "default";
      /**
       * Who made the recorded report. The ledger's only writer is POST
       * /:id/disruption, whose source is the traveller (pinned by
       * src/test/layoverOverviewDisruptionMemory.test.ts) — so a recorded row is
       * the traveller's report, from whichever device.
       */
      reportedBy: "traveller" | null;
      /** The ledger row's own time. */
      recordedAt: string | null;
      baselineDepartureTime: string | null;
      /** §15 L145's honest posture for that state, as POST /:id/disruption publishes it. */
      recovery: ReturnType<typeof recoveryPosture>;
    }
  | { status: "unknown"; reason: "ledger_unreadable"; message: string };

export async function overviewDisruption(sc: any, sessionId: string, userId: string): Promise<OverviewDisruption> {
  const read = await readDisruptionState(sc, sessionId, userId);
  if (!read.ok) {
    return {
      status: "unknown",
      reason: "ledger_unreadable",
      message: "Rumazi could not read this flight's disruption history just now, so it cannot say whether a delay or cancellation was reported.",
    };
  }
  return {
    status: "known",
    state: read.state,
    source: read.source,
    reportedBy: read.source === "ledger" ? "traveller" : null,
    recordedAt: read.recordedAt,
    baselineDepartureTime: read.baselineDepartureTime,
    recovery: recoveryPosture(read.state),
  };
}

// ── L189 / L191 — explain one stored snapshot; replay a session's stored decisions ──
//
// Beside the L190 diff route, with its ownership boundary (the caller's own
// session; another session's snapshot is 404 exactly like a missing one) and its
// refusal to read anything while the ledger is unpressed. Production today:
// `layover_decision_persistence_enabled` is absent and 2700/2992/3792 are
// unapplied, so both answer a NAMED refusal and read nothing:
//
//   feature_disabled     the flag is off or absent          (retryable: false)
//   flag_unreadable      the flag could not be read          (retryable: true)
//   storage_unavailable  the flag is on, the tables are not  (retryable: false)
//
// as `200 { state: "unavailable", reason }` — the same "a state, not a failure"
// shape `/safety`'s `persisted` uses. Never a throw, never a fabricated
// explanation or an empty "nothing mismatched" replay. A read that FAILS is 503.

/** The ledger's three named refusals, on the wire. `persistence_disabled` is the service's name for `feature_disabled`. */
function ledgerUnavailable(reason: "persistence_disabled" | "flag_unreadable" | "storage_unavailable") {
  return {
    featureEnabled: true,
    state: "unavailable" as const,
    reason: reason === "persistence_disabled" ? ("feature_disabled" as const) : reason,
    retryable: reason === "flag_unreadable",
  };
}

const DECISION_HISTORY_UNREADABLE = "Your layover's decision history could not be read. Please try again.";

router.get("/airport/sessions/:id/decisions/:snapshotId/explain", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) { res.json({ featureEnabled: false }); return; }

  const snapshotId = String(req.params.snapshotId ?? "");
  if (!SNAPSHOT_ID_RE.test(snapshotId)) { sendError(res, "invalid_payload", "snapshotId must be a snapshot id."); return; }

  const session = await ownedSessionOr(res, sc, req.params.id, auth.user.id);
  if (!session) return;

  const out = await explainSnapshot(sc, session.id, snapshotId);
  if (out.ok) { res.json({ featureEnabled: true, state: "explained", explanation: out.explanation }); return; }
  switch (out.reason) {
    case "persistence_disabled":
    case "flag_unreadable":
    case "storage_unavailable":
      res.json(ledgerUnavailable(out.reason));
      return;
    case "not_found":
      sendError(res, "not_found", "Snapshot not found");
      return;
    case "replay_mismatch":
    case "not_replayable":
      // A stored row exists and it does not reproduce from its own inputs (or was
      // made by other arithmetic). That is an answer about the record, not an outage.
      res.json({ featureEnabled: true, state: "not_explained", reason: out.reason, detail: out.detail });
      return;
    default:
      sendError(res, "degraded_unavailable", DECISION_HISTORY_UNREADABLE);
  }
});

/** An engine version as `LAYOVER_ENGINE_VERSION` spells one (`2026.09.22-1`). Bounded, so nothing odd reaches a filter. */
const ENGINE_VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/;

router.get("/airport/sessions/:id/decisions/replay", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  if (!await isFlagEnabled(sc, "airport_mode_enabled")) { res.json({ featureEnabled: false }); return; }

  const engineVersion = typeof req.query.engineVersion === "string" ? req.query.engineVersion : "";
  if (!ENGINE_VERSION_RE.test(engineVersion)) { sendError(res, "invalid_payload", "engineVersion must name an engine version."); return; }

  const session = await ownedSessionOr(res, sc, req.params.id, auth.user.id);
  if (!session) return;

  const out = await replaySessionDecisions(sc, session.id, engineVersion);
  if (out.ok) {
    res.json({ featureEnabled: true, state: "replayed", engineVersion: out.engineVersion, summary: out.summary, truncated: out.truncated });
    return;
  }
  switch (out.reason) {
    case "persistence_disabled":
    case "flag_unreadable":
    case "storage_unavailable":
      res.json(ledgerUnavailable(out.reason));
      return;
    case "engine_version_not_running":
      // This tree runs one engine; "what would another engine say" is L241's decision diff, not a replay.
      res.json({ featureEnabled: true, state: "not_replayed", reason: out.reason, runningEngineVersion: out.runningEngineVersion });
      return;
    default:
      sendError(res, "degraded_unavailable", DECISION_HISTORY_UNREADABLE);
  }
});

// ── §12 Compass on the layover door: the assistant (owner decision 2026-10-18) ──
//
// Appended at the foot so no cited line above moves; the compass handler
// reaches it through one in-place `.then` on its `answerLayoverQuestion` call,
// so the certified core is computed on EVERY answer, flag or no flag.
//
// `layover_compass_assistant_enabled` (seeded FALSE by 3846) OFF, absent or
// unreadable (`isFlagEnabled` fails closed): the certified answer exactly as
// before, and none of the reads below runs. ON: the reads the twelve §12 tools
// need, each LAZY (run only when a tool, the comparison or §12.1's top-plan test
// asks) and each carrying its OUTCOME — a failed read is a named reason, never
// an empty list. Every read is the session owner's: the session was proven
// owned by `ownedSessionOr`, and the crew read is the crew card's own.
import { answerLayoverQuestionWithAssistant, assistantOff, readLayoverOpportunities, type CompassAssistantAnswer, type ToolRecommendation, type ToolStop } from "../services/airport/LayoverCompassAssistant.js";
import type { CompassLayoverAnswer } from "../services/airport/LayoverCompassService.js";
import type { LayoverSnapshot } from "../services/airport/LayoverSnapshot.js";
import { compassCrewCandidates as crewCandidatesForCompass } from "../services/layover/LayoverCrewVisibility.js";

export async function layoverCompassDoorAnswer(
  sc: any,
  userId: string,
  base: CompassLayoverAnswer,
  input: { question: string; session: LayoverSession; snapshot: LayoverSnapshot | null; certifiedRecord?: LayoverFeasibilityRecord | null; nowMs: number; airport: AirportProfile; entry: EntryEligibility | null },
): Promise<CompassAssistantAnswer> {
  if (!await isFlagEnabled(sc, "layover_compass_assistant_enabled")) return assistantOff(base);
  const { session, airport, nowMs, entry } = input; let replanAction: CompassReplanAction | null = null;
  const answered = await answerLayoverQuestionWithAssistant(sc, {
    ...input, userId, base, requestRecheck: async () => { if (replanAction) return; const proposal = await proposeCompassReplan(sc, userId, session.id, snapshotIdFor(session.id, base.certification.inputHash)); if (proposal.ok) replanAction = proposal.action; },
    sources: {
      recommendations: async () => {
        const read = await getRecommendations(sc, session.id, userId);
        if (!read.ok) return { ok: false, reason: "layover_recommendations_unreadable" };
        // census L43: after a confirmed re-entry, the same airport-side list the card shows.
        const shown = restrictToCertifiedLandside(applyLandsideSuppression(read.recommendations, await landsideSuppressionFor(sc, session.id, nowMs)), input.snapshot?.certifiedRecord ?? input.certifiedRecord ?? await certifiedLandsideRecord(sc, airport, session, nowMs)); // L48/L77/L243 (LAYOVER 165 B2-CURATE): the assistant's tool reads STORED cards, so it applies the certified landside gate too
        return { ok: true, value: shown.filter((r) => typeof r.id === "string" && r.id.length > 0 && (r as { available?: boolean }).available !== false).map(compassToolRecommendation) }; // lane B2-RECS-A (L50): a card served as unavailable (BLOCKED / SUPERSEDED / EXPIRED / STALE) is not a reachable experience for the assistant either
      },
      stops: async () => {
        const read = await loadStops(sc, session.id);
        return read.ok ? { ok: true, value: read.stops.map(compassToolStop) } : { ok: false, reason: "layover_plan_stops_unreadable" };
      },
      // §48 / §14.1: block-cleared, behind the crew card's meet gate, refusing when unreadable.
      crew: async () => crewCandidatesForCompass(sc, userId, crewCityFor(airport, session), new Date(nowMs).toISOString(), crewMeetGateFor(sc, userId, airport, session, nowMs, entry)),
      disruption: async () => {
        const d = await overviewDisruption(sc, session.id, userId);
        return d.status === "known" ? { ok: true, value: { ...d } } : { ok: false, reason: d.reason };
      },
      opportunities: async () => readLayoverOpportunities(sc, userId, session.id),
    },
  }); return replanAction ? { ...answered, replanAction } : answered;
}

/** A persisted card as the tools see it: no coordinates, no place id, no plan-item id. */
function compassToolRecommendation(r: { id?: string; title: string; recType: string; insideAirport: boolean; activityTimeMin: number | null; travelTimeMin: number | null; safetyLabel?: string | null; warningReason: string | null }): ToolRecommendation {
  return {
    id: String(r.id), title: r.title, recType: r.recType ?? null, insideAirport: r.insideAirport === true,
    activityTimeMin: r.activityTimeMin, travelTimeMin: r.travelTimeMin, safetyLabel: r.safetyLabel ?? null, warningReason: r.warningReason ?? null,
  };
}

/** A stored stop as the tools see it. `stopRowToJson` writes 0 for "nobody said"; it stays 0 and the plan-fit classifier reads it as unstated. */
function compassToolStop(s: any): ToolStop {
  return { id: String(s.id), title: String(s.title ?? ""), durationMin: s.durationMin ?? null, travelMin: s.travelMin ?? null, insideAirport: s.insideAirport === true };
}

// ─────────────────────────────────────────────────────────────────────────────
// FLIGHT CONNECTIONS — census-layover L11 / L33 (3826, 3827; lane B1-F)
// ─────────────────────────────────────────────────────────────────────────────
// At the TAIL so no cited line above moves; three one-line call sites above
// (the disruption route, lifecycleForWrite, overviewLifecycle). Each is a no-op
// while `layover_flight_connections_enabled` is off.
import { recordTravellerDisruption } from "../services/airport/LayoverFlightStatus.js";
import { storeLifecycleForOperation, storeProjectedLifecycle } from "../services/airport/LayoverSessionService.js";

// census L44, lane B1-P (2026-10-18) — imported at the TAIL so no cited line above moves; ESM hoists it. One
// one-line call site: the end of POST /airport/sessions/:id/disruption.
import { settleDisruptionRecompute } from "../services/airport/LayoverReplanService.js";

// ─────────────────────────────────────────────────────────────────────────────
// CREW SPLIT PLANS, L2 MUTUAL DISCOVERY, SHARED RIDES — LAYOVER 165, lane B2-CREW
// census-layover L134, L135 (3872), L130 (3875), L139 (no storage). At the TAIL so no cited line above moves; ESM
// hoists the imports and the function declarations. One-line call sites above: `crewPayload`'s `splitPlan`,
// `certifyCrewMemberRecord`'s `entry`, GET /:id/presence's `roster`.
// ─────────────────────────────────────────────────────────────────────────────
import { certifyTimedCrewPlan, LAYOVER_CREW_VERSION as CREW_PLAN_RULES_VERSION, type TimedCrewSolution } from "../services/airport/LayoverCrewService.js";
import {
  CREW_PLAN_MAX_STOPS, CREW_PLAN_REST_BRANCH, crewSplitPlansEnabled, proposeCrewPlan, readLiveCrewPlan, withdrawCrewPlan,
  type StoredCrewBranch, type StoredCrewPlan,
} from "../services/layover/LayoverCrewPlanStore.js";
import {
  answerDiscoveryRequest, endDiscoveryConsent, incomingDiscoveryRequests, mutualDiscoveryEnabled, mutualDiscoveryRoster,
  normaliseHandle, requestMutualDiscovery, withdrawDiscoveryByHandle,
} from "../services/layover/LayoverDiscoveryConsent.js";
import { sharedRideCapability } from "../services/layover/LayoverSharedRides.js";

/**
 * §14.1 / census L135 — the members of a crew, certified for a split plan: each member's OWN session and airport,
 * through the crew feature's ONE certification site (`crewSolverMembers` → `certifyCrewMemberRecord`), so the plan
 * and the crew card cannot hold two derivations of the same member. NO crewmate's entry corridor is read: the pinned
 * rule (src/test/layoverEntryGate.test.ts, "a crewmate's passport corridor is not something this surface may read or
 * publish") stands. A branch that leaves the airport is therefore certified on every member's clock and landside gate
 * as far as the server may know them — at best `caution` without their own border — and the plan publishes
 * `landsideClearance: each_member_checks_their_own`, exactly as the crew card does.
 */
async function crewPlanMembers(
  sc: any,
  members: Array<{ userId: string; sessionId: string }>,
  nowMs: number,
): Promise<{ ok: true; members: CrewMember[] } | { ok: false }> {
  return crewSolverMembers(sc, members, nowMs);
}

/** A stored plan, certified NOW against every member branch (census L135). */
function certifyStoredCrewPlan(plan: { branches: StoredCrewBranch[] }, members: CrewMember[], nowMs: number): TimedCrewSolution {
  return certifyTimedCrewPlan(
    { branches: plan.branches.map((b) => ({ branchId: b.key, memberIds: b.memberUserIds, stops: b.stops, returnByMs: Date.parse(b.returnBy) })) },
    members,
    { nowMs },
  );
}

/**
 * The plan as a traveller may see it. Branch membership names only the viewer and the crewmates `crewMemberCards`
 * cleared (the crew card's own gate, census §48); anyone else in a branch is a COUNT. Every verdict is the solver's.
 */
function publishedCrewPlan(plan: StoredCrewPlan, solution: TimedCrewSolution, viewerId: string, visibleIds: readonly string[], nowMs: number) {
  const visible = new Set([viewerId, ...visibleIds]);
  return {
    id: plan.id,
    proposedByYou: plan.proposedBy === viewerId,
    createdAt: plan.createdAt,
    certifiedAt: new Date(nowMs).toISOString(),
    crewVersion: solution.crewVersion,
    feasible: solution.feasible,
    reasons: solution.reasons,
    split: solution.split,
    landside: solution.landside,
    landsideClearance: CREW_LANDSIDE_CLEARANCE, // the plan, like the crew, is never a group clearance to leave the airport: each member reads their own gate
    sharedReturnBy: solution.sharedReturnBy,
    branches: plan.branches.map((b, i) => {
      const v = solution.branches[i]!;
      return {
        key: b.key,
        returnBy: b.returnBy,
        stops: b.stops,
        memberIds: b.memberUserIds.filter((id) => visible.has(id)),
        hiddenMemberCount: b.memberUserIds.filter((id) => !visible.has(id)).length,
        includesYou: b.memberUserIds.includes(viewerId),
        feasible: v.feasible,
        reasons: v.reasons,
        neededMinutes: v.neededMinutes,
        branchReturnBy: v.branchReturnBy,
        landside: v.landside,
        yourSlackMin: v.perMemberSlackMin.find((s) => s.userId === viewerId)?.slackMin ?? null,
      };
    }),
  };
}

/**
 * The crew card's `splitPlan` (one-line call site in `crewPayload`). Flag OFF: `undefined`, so the crew card is
 * byte-for-byte what it was. ON: the crew's live plan, certified on this read against every member branch.
 */
async function crewSplitPlanCard(
  sc: any,
  viewerId: string,
  crewId: string,
  members: Array<{ userId: string; sessionId: string }>,
  nowMs: number,
  visibleIds: readonly string[],
): Promise<Record<string, unknown> | undefined> {
  if (!(await crewSplitPlansEnabled(sc))) return undefined;
  const read = await readLiveCrewPlan(sc, crewId);
  if (!read.ok) return { available: true, plan: null, degraded: true, degradedReasons: ["crew_plan_unreadable"] };
  if (!read.plan) return { available: true, plan: null };
  const solver = await crewPlanMembers(sc, members, nowMs);
  if (!solver.ok) return { available: true, plan: null, degraded: true, degradedReasons: ["crew_sessions_unreadable"] };
  return { available: true, plan: publishedCrewPlan(read.plan, certifyStoredCrewPlan(read.plan, solver.members, nowMs), viewerId, visibleIds, nowMs) };
}

/** The live crew this traveller joined WITH THIS SESSION, and its live members. */
async function crewOfThisSession(
  sc: any,
  userId: string,
  sessionId: string,
  nowMs: number,
): Promise<{ ok: true; crew: { id: string } | null; members: Array<{ userId: string; sessionId: string; role: string }> } | { ok: false }> {
  const mine = await activeCrewForUser(sc, userId, new Date(nowMs).toISOString());
  if (!mine.ok) return { ok: false };
  if (!mine.value || mine.value.membership.sessionId !== sessionId) return { ok: true, crew: null, members: [] };
  const members = await crewMembers(sc, mine.value.crew.id);
  if (!members.ok) return { ok: false };
  return { ok: true, crew: { id: mine.value.crew.id }, members: members.value };
}

const crewPlanStopSchema = z.object({
  title: z.string().trim().min(1).max(120),
  durationMin: z.number().int().min(0).max(24 * 60),
  travelMin: z.number().int().min(0).max(12 * 60),
  insideAirport: z.boolean(),
});
const crewPlanBodySchema = z.object({
  /** The members who split off, each group with its own T (back at the airport by). */
  branches: z.array(z.object({
    memberIds: z.array(z.string().uuid()).max(12),
    /** The proposer themself, without the client having to know its own id. */
    includeMe: z.boolean().optional(),
    returnBy: z.string().min(1).max(64),
    stops: z.array(crewPlanStopSchema).max(CREW_PLAN_MAX_STOPS).optional(),
  })).min(1).max(3),
  /** Everybody the proposer did not place: when they are back, and their stops. Required when anyone is left. */
  rest: z.object({
    returnBy: z.string().min(1).max(64),
    stops: z.array(crewPlanStopSchema).max(CREW_PLAN_MAX_STOPS).optional(),
  }).optional().nullable(),
});

router.get("/airport/sessions/:id/crew/plan", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;
  if (!(await crewSplitPlansEnabled(sc))) { res.json({ ok: true, available: false }); return; }
  const nowMs = Date.now();
  const crew = await crewOfThisSession(sc, user.id, session.id, nowMs);
  if (!crew.ok) { sendError(res, "degraded_unavailable", "Your crew could not be loaded. Please try again."); return; }
  if (!crew.crew) { res.json({ ok: true, available: true, inCrew: false, plan: null }); return; }
  const cardsRead = await crewMemberCards(sc, user.id, crew.members.map((m) => m.userId).filter((id) => id !== user.id));
  const visibleIds = matchRead(cardsRead, { read: (c) => c.visibleIds, degraded: (fallback) => fallback.visibleIds }); // census L294: a degraded read names nobody (its fallback is []); disclosed below
  const card = await crewSplitPlanCard(sc, user.id, crew.crew.id, crew.members, nowMs, visibleIds);
  if (!card) { res.json({ ok: true, available: false }); return; }
  if ((card as { degraded?: boolean }).degraded) { sendError(res, "degraded_unavailable", "Your crew's plan could not be certified just now. Please try again."); return; }
  res.json({ ok: true, inCrew: true, ...card, membersDegraded: readDisclosure(cardsRead).degraded });
});

router.post("/airport/sessions/:id/crew/plan", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;
  if (!(await crewSplitPlansEnabled(sc))) { sendError(res, "feature_disabled", "Crew split plans are not switched on."); return; }
  if (!LAYOVER_LIVE_SESSION_STATUSES.includes(session.status as any)) { sendError(res, "conflict", "This layover has ended, so it cannot propose a crew plan."); return; }
  const parsed = crewPlanBodySchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid crew plan"); return; }
  const nowMs = Date.now();
  const crew = await crewOfThisSession(sc, user.id, session.id, nowMs);
  if (!crew.ok) { sendError(res, "degraded_unavailable", "Your crew could not be loaded. Please try again."); return; }
  if (!crew.crew) { sendError(res, "not_found", "You are not in a crew on this layover."); return; }

  // Who may be NAMED in a branch: the proposer and the crewmates whose card they can see. A crewmate behind a block
  // or a paused share is never named by id; they land in the `rest` branch like everyone else not placed.
  const cardsRead = await crewMemberCards(sc, user.id, crew.members.map((m) => m.userId).filter((id) => id !== user.id));
  if (cardsRead.kind === "degraded") { sendError(res, "degraded_unavailable", "Your crew could not be checked just now. Please try again."); return; }
  const nameable = new Set([user.id, ...cardsRead.value.visibleIds]);
  const placed = new Set<string>();
  const branches: StoredCrewBranch[] = [];
  for (const [i, b] of parsed.data.branches.entries()) {
    const returnByMs = Date.parse(b.returnBy);
    if (!Number.isFinite(returnByMs)) { sendError(res, "invalid_payload", "Each branch needs a valid time to be back at the airport."); return; }
    const ids = [...new Set([...b.memberIds, ...(b.includeMe ? [user.id] : [])])];
    if (ids.length === 0) { sendError(res, "invalid_payload", "Each branch needs at least one crewmate."); return; }
    for (const id of ids) {
      if (!nameable.has(id)) { sendError(res, "invalid_payload", "A branch names someone who is not a crewmate you can see."); return; }
      if (placed.has(id)) { sendError(res, "invalid_payload", "Each crewmate can be in only one branch."); return; }
      placed.add(id);
    }
    branches.push({ key: `b${i + 1}`, position: i, memberUserIds: ids, returnBy: new Date(returnByMs).toISOString(), stops: b.stops ?? [] });
  }
  const rest = crew.members.map((m) => m.userId).filter((id) => !placed.has(id));
  if (rest.length > 0) {
    if (!parsed.data.rest) { sendError(res, "invalid_payload", "Say when the rest of the crew will be back at the airport."); return; }
    const restMs = Date.parse(parsed.data.rest.returnBy);
    if (!Number.isFinite(restMs)) { sendError(res, "invalid_payload", "The rest of the crew needs a valid time to be back at the airport."); return; }
    branches.push({ key: CREW_PLAN_REST_BRANCH, position: branches.length, memberUserIds: rest, returnBy: new Date(restMs).toISOString(), stops: parsed.data.rest.stops ?? [] });
  }

  // §14.1: certified against EVERY member branch BEFORE it is stored. An uncertifiable split is refused, with why.
  const solver = await crewPlanMembers(sc, crew.members, nowMs);
  if (!solver.ok) { sendError(res, "degraded_unavailable", "Your crew could not be certified just now. Please try again."); return; }
  const solution = certifyStoredCrewPlan({ branches }, solver.members, nowMs);
  const draft: StoredCrewPlan = { id: "", crewId: crew.crew.id, proposedBy: user.id, proposedSessionId: session.id, crewVersion: CREW_PLAN_RULES_VERSION, createdAt: new Date(nowMs).toISOString(), branches };
  if (!solution.feasible) {
    res.status(409).json({
      error: "conflict",
      message: "That split does not fit everyone's layover. Nothing was saved.",
      reason: "crew_plan_not_certified",
      certification: publishedCrewPlan(draft, solution, user.id, cardsRead.value.visibleIds, nowMs),
    });
    return;
  }
  const stored = await proposeCrewPlan(sc, { crewId: crew.crew.id, userId: user.id, sessionId: session.id, crewVersion: CREW_PLAN_RULES_VERSION, branches });
  if (!stored.ok) {
    if (stored.reason === "conflict") { sendError(res, "conflict", "Someone in your crew proposed a plan at the same moment. Reload and try again."); return; }
    if (stored.reason === "refused") { sendError(res, "conflict", "Your crew changed while you were proposing. Reload and try again."); return; }
    if (stored.reason === "plans_disabled") { sendError(res, "feature_disabled", "Crew split plans are not switched on."); return; }
    sendError(res, "degraded_unavailable", "Your crew plan was not saved. Please try again."); return;
  }
  const card = await crewSplitPlanCard(sc, user.id, crew.crew.id, crew.members, nowMs, cardsRead.value.visibleIds);
  res.json({ ok: true, inCrew: true, ...(card ?? { available: false }) });
});

router.delete("/airport/sessions/:id/crew/plan", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;
  if (!(await crewSplitPlansEnabled(sc))) { sendError(res, "feature_disabled", "Crew split plans are not switched on."); return; }
  const nowMs = Date.now(), planId = z.string().uuid().optional().nullable().safeParse(req.body?.planId ?? req.query?.planId); /* the plan on the traveller's screen; an app that does not say which means the one that is live */ if (!planId.success) { sendError(res, "invalid_payload", "planId must be the id of a crew plan"); return; }
  const crew = await crewOfThisSession(sc, user.id, session.id, nowMs);
  if (!crew.ok) { sendError(res, "degraded_unavailable", "Your crew could not be loaded. Please try again."); return; }
  if (!crew.crew) { sendError(res, "not_found", "You are not in a crew on this layover."); return; }
  const w = await withdrawCrewPlan(sc, crew.crew.id, new Date(nowMs).toISOString(), planId.data ?? null);
  if (!w.ok) { sendError(res, "degraded_unavailable", "The crew plan could not be withdrawn. Please try again."); return; }
  res.json({ ok: true, withdrawn: w.withdrawn, ...(w.withdrawn === 0 && planId.data ? await livePlanOf(sc, user.id, crew.crew.id, crew.members, nowMs) : {}) });
});

// ── L2 mutual discovery (census L130, 3875) ──────────────────────────────────

/**
 * GET /:id/presence's L2 roster (one-line call site there). The ONLY travellers named are those with an accepted,
 * unexpired, per-pair consent with this session (LayoverDiscoveryConsent.ts). Ladder ON: the roster is shown only
 * when it is non-empty and measured (otherwise `null`, and the presence answer stays on the aggregate count); ladder
 * OFF: always the consent roster — never the global-toggle city list it replaces.
 */
async function mutualPresenceRoster(sc: any, viewerId: string, session: LayoverSession, ladderEnabled: boolean): Promise<LayoverRead<CityPresence> | null> {
  const r = await mutualDiscoveryRoster(sc, { viewerId, sessionId: session.id, viewerSessionLive: LAYOVER_LIVE_SESSION_STATUSES.includes(session.status as any), nowMs: Date.now() });
  if (ladderEnabled && (r.kind !== "read" || r.value.count === 0)) return null;
  return r.kind === "read"
    ? readValue<CityPresence>({ count: r.value.count, travelers: r.value.travelers, visibleUserIds: r.value.visibleUserIds })
    : readDegraded<CityPresence>({ count: 0, travelers: [], visibleUserIds: [] }, r.reasons);
}

/** Reciprocity for every discovery action: a live layover, sharing its city, through the §17 gate. */
async function discoverySharingRefusal(sc: any, userId: string, session: LayoverSession): Promise<string | null> {
  if (!LAYOVER_LIVE_SESSION_STATUSES.includes(session.status as any)) return "session_ended";
  if (!session.shareCityStatus) return "sharing_off";
  const gate = discloseSharingGate(await evaluateSharingGate(sc, { userId, tripId: session.tripId }));
  if (gate.degraded) return "sharing_settings_unreadable";
  if (!gate.allowed) return "sharing_gate_closed";
  return null;
}

const DISCOVERY_REQUEST_SENT = "If they are on a layover here and share their city, they will see your request. You will see each other only if they accept.";
const discoveryHandleSchema = z.object({ handle: z.string().min(1).max(80) });

router.get("/airport/sessions/:id/discovery", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;
  if (!(await mutualDiscoveryEnabled(sc))) { res.json({ ok: true, available: false }); return; }
  const refused = await discoverySharingRefusal(sc, user.id, session);
  if (refused) { res.json({ ok: true, available: true, sharing: false, reason: refused, incoming: [], mutual: [] }); return; }
  const nowMs = Date.now();
  const [incoming, mutual] = await Promise.all([
    incomingDiscoveryRequests(sc, { viewerId: user.id, sessionId: session.id, nowMs }),
    mutualDiscoveryRoster(sc, { viewerId: user.id, sessionId: session.id, viewerSessionLive: true, nowMs }),
  ]);
  const roster = matchRead(mutual, { read: (v) => v, degraded: (fallback) => fallback }); // census L294: the empty fallback is served knowingly and disclosed below
  const consentOf = new Map(roster.consents.map((c) => [c.userId, c]));
  res.json({
    ok: true, available: true, sharing: true,
    incoming: matchRead(incoming, { read: (v) => v, degraded: (fallback) => fallback }),
    mutual: roster.travelers.map((t) => ({ ...t, consentId: consentOf.get(t.id)?.consentId ?? null, expiresAt: consentOf.get(t.id)?.expiresAt ?? null })),
    ...readDisclosure(incoming, mutual),
  });
});

router.post("/airport/sessions/:id/discovery/requests", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;
  if (!(await mutualDiscoveryEnabled(sc))) { sendError(res, "feature_disabled", "Mutual discovery is not switched on."); return; }
  const parsed = discoveryHandleSchema.safeParse(req.body);
  const handle = parsed.success ? normaliseHandle(parsed.data.handle) : null;
  if (!handle) { sendError(res, "invalid_payload", "Enter the traveller's handle."); return; }
  const refused = await discoverySharingRefusal(sc, user.id, session);
  if (refused) { sendError(res, "conflict", "Turn on sharing your city first — you can only ask to see travellers who can see you.", { exposeDetail: true, reason: refused }); return; }
  const airport = await airportOr503(sc, res, session);
  if (!airport) return;
  const city = airport.city !== "Unknown" ? airport.city : session.manualCity ?? null;
  const out = await requestMutualDiscovery(sc, { requester: { id: session.id, userId: user.id, departureTime: session.departureTime }, city, targetHandle: handle, nowMs: Date.now() });
  if (!out.ok) {
    if (out.reason === "disabled") { sendError(res, "feature_disabled", "Mutual discovery is not switched on."); return; }
    sendError(res, "degraded_unavailable", "Your request could not be sent just now. Please try again."); return;
  }
  if (out.reason === "self") { sendError(res, "invalid_payload", "That handle is yours."); return; }
  // THE SAME WORDS whatever happened: the requester is never told whether that person is here (header of LayoverDiscoveryConsent.ts).
  res.json({ ok: true, sent: true, message: DISCOVERY_REQUEST_SENT });
});

router.post("/airport/sessions/:id/discovery/withdraw", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;
  if (!(await mutualDiscoveryEnabled(sc))) { sendError(res, "feature_disabled", "Mutual discovery is not switched on."); return; }
  const parsed = discoveryHandleSchema.safeParse(req.body);
  const handle = parsed.success ? normaliseHandle(parsed.data.handle) : null;
  if (!handle) { sendError(res, "invalid_payload", "Enter the traveller's handle."); return; }
  const out = await withdrawDiscoveryByHandle(sc, { viewerId: user.id, sessionId: session.id, targetHandle: handle, nowMs: Date.now() });
  if (!out.ok) { sendError(res, "degraded_unavailable", "That could not be withdrawn just now. Please try again."); return; }
  res.json({ ok: true, withdrawn: true });
});

async function answerDiscoveryRoute(req: any, res: any, accept: boolean): Promise<void> {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;
  if (!(await mutualDiscoveryEnabled(sc))) { sendError(res, "feature_disabled", "Mutual discovery is not switched on."); return; }
  if (accept) {
    const refused = await discoverySharingRefusal(sc, user.id, session);
    if (refused) { sendError(res, "conflict", "Turn on sharing your city first.", { exposeDetail: true, reason: refused }); return; }
  }
  const out = await answerDiscoveryRequest(sc, { viewerId: user.id, sessionId: session.id, consentId: String(req.params.consentId), accept, nowMs: Date.now() });
  if (!out.ok) {
    if (out.reason === "not_found" || out.reason === "refused") { sendError(res, "not_found", "That request is no longer open."); return; }
    if (out.reason === "disabled") { sendError(res, "feature_disabled", "Mutual discovery is not switched on."); return; }
    sendError(res, "degraded_unavailable", "Your answer was not saved. Please try again."); return;
  }
  res.json({ ok: true, status: out.status });
}

router.post("/airport/sessions/:id/discovery/:consentId/accept", async (req, res) => { await answerDiscoveryRoute(req, res, true); });
router.post("/airport/sessions/:id/discovery/:consentId/decline", async (req, res) => { await answerDiscoveryRoute(req, res, false); });

router.delete("/airport/sessions/:id/discovery/:consentId", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, user, session } = ctx;
  if (!(await mutualDiscoveryEnabled(sc))) { sendError(res, "feature_disabled", "Mutual discovery is not switched on."); return; }
  const out = await endDiscoveryConsent(sc, { viewerId: user.id, sessionId: session.id, consentId: String(req.params.consentId), nowMs: Date.now() });
  if (!out.ok) {
    if (out.reason === "not_found" || out.reason === "refused") { sendError(res, "not_found", "That is no longer open."); return; }
    sendError(res, "degraded_unavailable", "That could not be ended just now. Please try again."); return;
  }
  res.json({ ok: true, status: out.status });
});

// ── Shared rides: the explicit contract (census L139) ────────────────────────

router.get("/airport/sessions/:id/shared-rides", async (req, res) => {
  const ctx = await requireOwnedSession(req, res);
  if (!ctx) return;
  const { sc, session } = ctx;
  const airport = await airportOr503(sc, res, session);
  if (!airport) return;
  const cap = sharedRideCapability(airport.iataCode ?? session.manualIata ?? null);
  // Today the mechanism registry is empty, so this is `available: false` for every airport. Nothing is offered,
  // matched, stored or implied (LayoverSharedRides.ts).
  res.json({ ok: true, ...cap }); // `cap` carries contractVersion (SHARED_RIDE_CONTRACT_VERSION)
});

// ── LAYOVER 165 lane B2-CURATE — the certified landside gate on every card route (L48, L77, L243, L249) ──
//
// At the TAIL so no cited line above moves; three one-line call sites above (the
// stored path of GET /recommendations, the Compass assistant's recommendations
// tool, and POST /stops/from-recommendation). The record decides — entry
// (fail closed in every flag state), the §22 maturity threshold, the clock —
// and every surface that serves a card from somewhere other than a fresh
// generation asks it. See services/airport/layoverLandsideAdmission.ts.
import {
  certifiedLandsideRecord,
  landsideAdmitted,
  landsideClosuresOf,
  restrictToCertifiedLandside,
  LANDSIDE_NOT_ADMITTED_MESSAGE,
} from "../services/airport/layoverLandsideAdmission.js";

/** A landside plan-add, admitted only while the session's certified record admits landside; otherwise 409 and false. */
async function landsideAdmissionOr409(sc: any, res: any, session: LayoverSession): Promise<boolean> {
  const airport = await airportOr503(sc, res, session);
  if (!airport) return false;
  const record = await certifiedLandsideRecord(sc, airport, session, Date.now());
  if (landsideAdmitted(record)) return true;
  res.status(409).json({ error: "conflict", message: LANDSIDE_NOT_ADMITTED_MESSAGE, reason: "landside_not_admitted", closedBy: landsideClosuresOf(record) });
  return false;
}

// ═══════════════════════════════════════════════════════════════════════════
// LAYOVER 165, lane B2-RECS-A — census L175 (the dashboard's main route
// evaluates through the shared service) and L50 / L97 (no route adds an
// unavailable card).
//
// Appended at the TAIL so no cited line above moves; ESM hoists the imports.
//
// GET /:id/overview now asks `evaluate()` exactly as GET /:id/safety does, with
// the session and airport it already read (`loaded`), so the shared service is
// the one that certifies and stores. Its ledger outcome is published in the
// overview's existing `persisted` shape (`{ state, unwritten }` or
// `{ state: "not_stored", reason }`). An ENDED session is certified by the same
// legacy line and never stored — `evaluate` refuses it before any write, as on
// /safety — and `persisted` says why (persistence_disabled / flag_unreadable /
// session_ended).
//
// POST /:id/stops/from-recommendation refuses a card whose served status is not
// available (BLOCKED, SUPERSEDED, EXPIRED, STALE) with 409
// RECOMMENDATION_UNAVAILABLE, the status, its reason code and its fixed
// sentence. With status publishing off no status details are returned. A stored
// refusal still applies, and a classified card must prove current availability.
// ═══════════════════════════════════════════════════════════════════════════
import { storedStatusProjector, storedRowIsAvailable } from "../services/layover/LayoverRecommendationStatus.js";

type OverviewPersistOutcome =
  | { ok: true; state: Extract<EvaluationStorage, { stored: true }>["state"]; unwritten: Array<"time_budget" | "return_plan"> }
  | { ok: false; reason: string };

/** `evaluate()`'s ledger outcome, in the shape the overview's `persisted` member is built from. */
function overviewPersistOutcome(storage: EvaluationStorage): OverviewPersistOutcome {
  return storage.stored ? { ok: true, state: storage.state, unwritten: storage.unwritten } : { ok: false, reason: storage.reason };
}

/** An ENDED session on the overview: never stored, and the reason is /safety's. */
async function endedOverviewPersisted(sc: any): Promise<OverviewPersistOutcome> {
  const p = await endedSessionPersisted(sc);
  return { ok: false, reason: "reason" in p ? p.reason : "session_ended" };
}

/** A disabled projection cannot turn a withheld or unsafe recommendation into an addable stop. */
async function recommendationAvailabilityOr409(sc: any, res: any, sessionId: string, rec: Record<string, unknown>): Promise<boolean> {
  const served = (await storedStatusProjector(sc, sessionId, [rec]))(rec);
  if (storedRowIsAvailable(served, rec)) return true;
  logger.info({ sessionId, status: served.status, statusReason: served.statusReason }, "recommendation add refused: RECOMMENDATION_UNAVAILABLE");
  res.status(409).json({ error: "conflict", message: served.statusExplanation ?? "This idea is not available.", reason: "RECOMMENDATION_UNAVAILABLE", status: served.status, statusReason: served.statusReason ?? null });
  return false;
}

import { resolveLayoverLiveConditions } from "../services/airport/layoverLiveSignals.js"; // Crew clocks use the same live airport evidence as solo safety; no passport read is added.

import layoverExperiencesRouter from "./layoverExperiences.js";
router.use(layoverExperiencesRouter);

import layoverCompassReplanRouter from "./layoverCompassReplan.js";
import { proposeCompassReplan, type CompassReplanAction } from "../services/airport/LayoverCompassReplan.js";
router.use(layoverCompassReplanRouter);
import layoverExperiencePlansRouter from "./layoverExperiencePlans.js";
router.use(layoverExperiencePlansRouter);
import layoverObjectiveEvidenceRouter from "./layoverObjectiveEvidence.js";
router.use(layoverObjectiveEvidenceRouter);

import { closeLayoverSafeReturnAtAirport, layoverSafeReturnProductState, syncLayoverSafeReturnDeadline, inTheCityAgain } from "../services/airport/LayoverSafeReturnService.js";
router.get("/airport/sessions/:id/safe-return", async (req,res) => {
  const auth=await requireUser(req,res); if (!auth) return;
  const sc=getServiceClient(); if (!sc) {sendError(res,"server_not_configured");return;}
  if (!await isFlagEnabled(sc,"airport_mode_enabled")) {sendError(res,"feature_disabled");return;}
  const session=await ownedSessionOr(res,sc,req.params.id,auth.user.id); if (!session) return;
  res.json(await layoverSafeReturnProductState(sc,auth.user.id,session.id));
});
import {LAYOVER_SPECIALIST_FLAG,verifiedLayoverSpecialists} from '../services/airport/LayoverBuddyBooking.js';

import { advanceSessionLifecycle } from "../services/airport/LayoverSessionService.js";
/** Schema-backed, owner-authorized traveller events; optional persistence failures remain explicit. */
async function lifecycleForReportedEvent(sc: any, sessionId: string, event: "BOARDING_STARTED" | "DEPARTURE_CANCELLED") {
  if (!await isFlagEnabled(sc, "layover_lifecycle_machine_enabled") || !await isFlagEnabled(sc, "layover_flight_connections_enabled")) return null;
  try {
    const state = await advanceSessionLifecycle(sc, sessionId, event, { reportedBoarded: event === "BOARDING_STARTED" });
    if (!state.ok) logger.warn({ err: state.message, sessionId, event }, "traveller lifecycle event could not be stored");
    return { event, source: "traveller" as const, state };
  } catch (err) {
    logger.warn({ err, sessionId, event }, "traveller lifecycle event failed");
    return { event, source: "traveller" as const, state: { ok: false, reason: "write_failed" } };
  }
}

import { airportTopologyGeometry } from '../services/airport/airportTopologyGeometry.js';

import { buddyAbortNoticeRequest, buddyAbortNoticeCapability } from '../services/layover/LayoverBuddyAbortNotice.js';
import layoverCurrentPositionRouter from './layoverCurrentPosition.js';
router.use(layoverCurrentPositionRouter);

// census-layover L153 / L43 — the onward flight (offline bundle) and the re-entry gate/security refresh. Imported at the TAIL so no cited line above moves; ESM hoists it.
import { readDepartureFlight, reentryContextFor } from "../services/airport/LayoverDepartureFlight.js";
import { canonicalOutcomeOf } from "../services/layover/LayoverActiveSnapshot.js";

/**
 * census-layover §85 (lifecycle audit, 2026-10-24, A2): a layover session may name only a trip its owner is an
 * ACCEPTED member of. `tripId` was stored as sent on POST and PATCH, and the session's trip then reached the passport
 * stamp, the ghost-mode lookup and the presence roster rule (a one-bit read of another trip's crew). Absent/null names
 * no trip. An unreadable membership refuses (503), never a 403 for a member and never a pass.
 */
async function foreignTripRefusal(sc: any, tripId: string | null | undefined, userId: string): Promise<{ code: "forbidden" | "degraded_unavailable"; message: string } | null> {
  if (tripId === undefined || tripId === null) return null;
  try {
    return (await isAcceptedTripMember(sc, tripId, userId)) ? null : { code: "forbidden", message: "That trip is not one you are a member of, so this layover cannot be linked to it." };
  } catch (err) {
    logger.warn({ err, tripId, userId }, "layover session trip link: trip membership unreadable — refusing, not linking"); return { code: "degraded_unavailable", message: "Your trip could not be checked just now. Please try again." };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// The trip-timeline mirror after the session was created: ending it, leaving a
// trip, and following the flights it is linked to.
//
// Appended at the TAIL so no cited line above moves; ESM hoists the imports.
// mirrorSessionToTrip (above) writes the row; until now nothing took it back,
// so a finished layover stood in the trip's plan as "confirmed" for ever, and a
// layover moved to another trip stood in both.
// ═══════════════════════════════════════════════════════════════════════════
import { planStatusTransitionRefused } from "../domain/trips/commands/tripKernel.js";

/**
 * A layover that ended, or that is no longer in `tripId`, in that trip's plan:
 *   completed  the plan item is done        (COMPLETE_ACTIVITY)
 *   cancelled  the plan item is cancelled   (CANCEL_PLAN)
 *   moved      the plan item is removed     (REMOVE_PLAN): the layover goes on, somewhere else, so
 *              neither "done" nor "cancelled" would be true of it, and a later return to this trip
 *              adds it again (the mirror's lookup reads live rows only).
 * Best effort, like the mirror: the session write it follows has committed, so nothing here can fail
 * it, and nothing here fails unseen. An item the traveller already finished in the plan is left as they
 * left it (§3.3 draws no arrow out of done, cancelled or skipped).
 *
 * `moved` is asked of the layover itself, right before the row is removed and once more after it: when it was put back into
 * this trip meanwhile, the row stays, or is written again.
 */
export async function retireLayoverMirror(
  sc: any,
  sessionId: string,
  tripId: string,
  userId: string,
  outcome: "completed" | "cancelled" | "moved",
): Promise<void> {
  try {
    if (!await isAcceptedTripMember(sc, tripId, userId)) {
      logger.info({ sessionId, tripId, outcome }, "layover trip mirror: the traveller is no longer in this trip, so its plan is not theirs to change — the row stays");
      return;
    }
    const { data, error } = await sc
      .from("trip_plan_items")
      .select("id, status")
      .eq("trip_id", tripId)
      .eq("source_type", "layover_session")
      .eq("source_id", sessionId)
      .is("removed_at", null)
      .maybeSingle();
    if (error) {
      logger.warn({ err: error, sessionId, tripId, outcome }, "layover trip mirror: the row to retire could not be read — it stays in the trip's plan");
      return;
    }
    const row = data as { id: string; status?: string | null } | null;
    if (!row) return;
    const status = outcome === "completed" ? "done" : "cancelled";
    if (outcome !== "moved" && (row.status === status || planStatusTransitionRefused(row.status, status))) return;
    const now = new Date().toISOString();
    const kernel = await tripKernelClient(sc);
    if (outcome === "moved" && await inThisTrip(sc, sessionId, tripId)) return;
    if (kernel) {
      const r = await executeTripCommand(kernel, {
        commandId: randomUUID(),
        tripId,
        actorUserId: userId,
        expectedTripVersion: null,
        idempotencyKey: randomUUID(),
        type: outcome === "moved" ? "REMOVE_PLAN" : outcome === "completed" ? "COMPLETE_ACTIVITY" : "CANCEL_PLAN",
        payload: outcome === "moved" ? { item_id: row.id, removed_at: now } : { item_id: row.id, patch: { status }, updated_at: now },
      });
      if (!r.ok) logger.warn({ reason: r.reason, sessionId, tripId, outcome }, "layover trip mirror: the trip kernel refused to retire the row");
      else if (outcome === "moved") await putBackIfInThisTrip(sc, sessionId, tripId, userId);
      return;
    }
    const written = await writeMirrorRow(sc, row.id, outcome === "moved" ? { removed_at: now } : { status, updated_at: now }, { sessionId, tripId });
    if (written && outcome === "moved") await putBackIfInThisTrip(sc, sessionId, tripId, userId);
  } catch (err) {
    logger.warn({ err, sessionId, tripId, outcome }, "layover trip mirror: retiring the row threw — it stays in the trip's plan");
  }
}

/** The one direct write of a mirror row that exists: every flag-off twin (the mirror's update, and the three ways it is retired) goes through it. True when it was written: a row that was taken out meanwhile is not, as in the kernel. */
async function writeMirrorRow(sc: any, itemId: string, patch: Record<string, unknown>, about: { sessionId: string; tripId: string | null }): Promise<boolean> {
  // trip-kernel:legacy-path — flag-off twin of UPDATE_PLAN (mirrorSessionToTrip) and of COMPLETE_ACTIVITY / CANCEL_PLAN / REMOVE_PLAN (retireLayoverMirror).
  const { data, error } = await sc.from("trip_plan_items").update(patch).eq("id", itemId).is("removed_at", null).select("id");
  if (error) logger.warn({ err: error, itemId, ...about }, "layover trip mirror: the timeline row was not updated");
  return !error && (data ?? []).length > 0;
}

/**
 * The mirror rows of the layovers whose times a flight just moved (LayoverFlightStatus, LayoverFlightLinkSync).
 * Those services cannot import a route, so whoever calls them passes this on: as `afterSync` in ApplyOptions, or
 * with the outcome once it has it. Each row is written as its layover's owner, whoever's word moved the flight.
 */
export async function remirrorSyncedSessions(sc: any, outcome: { sessions: ReadonlyArray<{ sessionId: string; synced: boolean }> }): Promise<void> {
  const ids = outcome.sessions.filter((s) => s.synced).map((s) => s.sessionId);
  if (ids.length === 0) return;
  const read = await readSessionsByIds(sc, ids, ids.length);
  if (!read.ok) {
    logger.warn({ sessions: ids, detail: read.message }, "layover trip mirror: the layovers a flight moved could not be read — their timeline rows keep the old times");
    return;
  }
  for (const session of read.sessions) {
    if (!session.tripId) continue;
    const resolved = await resolveAirportForSession(sc, session);
    if (!resolved.ok) {
      logger.warn({ sessionId: session.id, tripId: session.tripId }, "layover trip mirror skipped — airport profile unreadable");
      continue;
    }
    await mirrorSessionToTrip(sc, sc, session, resolved.airport.iataCode === "UNK" ? null : resolved.airport, session.userId);
  }
}

/**
 * What the traveller had made of the row when it was last in this trip: who may see it, its notes, its lock and its place in
 * the order. A row that is added again is a new one, and without these the trip would be shown what had been kept from it.
 * The people chosen for a "selected people" plan are not among them. The database drops that choice with the row and lets it
 * never live again (3727), so the plan is its traveller's alone until they choose anew.
 *
 * When that cannot be read the row is its traveller's alone too. {}: it never was in this trip. Null: it is not to be added.
 * On the way back to the airport the layover can no longer be taken out of the trip, so a row that was taken out of the plan
 * stays out (server/trips/layoverPlanRow.ts), and one that may have been is not added. `placed`: see mirrorSessionToTrip.
 */
async function asItWasInThisTrip(sc: any, session: LayoverSession, userId: string, placed: boolean): Promise<Record<string, unknown> | null> {
  const returning = session.status === "returning" && !placed;
  const { data: last, error } = await sc
    .from("trip_plan_items")
    .select("privacy_scope, notes, lock_type, sort_order")
    .eq("trip_id", session.tripId)
    .eq("source_type", "layover_session")
    .eq("source_id", session.id)
    .eq("creator_id", userId)
    .not("removed_at", "is", null)
    .order("removed_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    logger.warn({ err: error, sessionId: session.id, tripId: session.tripId, returning }, "layover trip mirror: how the row was in this trip before could not be read — it is added for its traveller alone, or not at all on the way back");
    return returning ? null : { privacy_scope: "private", visibility: visibilityForPrivacyScope("private") };
  }
  if (!last) return {};
  if (returning) return null;
  const scope = isTripPlanPrivacyScope(last.privacy_scope) ? last.privacy_scope : "private";
  return { privacy_scope: scope, visibility: visibilityForPrivacyScope(scope), notes: last.notes, lock_type: last.lock_type, sort_order: last.sort_order };
}
import { isTripPlanPrivacyScope, visibilityForPrivacyScope } from "../domain/trips/policies/tripPlanPrivacy.js";

/** Is this layover behind the traveller: closed, or its flight has left although nobody has marked it yet? */
function layoverEnded(session: LayoverSession, nowMs: number): boolean {
  return !LAYOVER_LIVE_SESSION_STATUSES.includes(session.status as any) || layoverIsOver(session, nowMs);
}

/**
 * Leaving when no crew is shown. A crew that only a passed departure time hides is really left, or a corrected time would
 * bring them back into it. When there is none of those either, it is the same tap again after a lost answer: they are out.
 * `asked` holds the crews they were marked in when the request came: one they have formed or joined since is not touched.
 */
async function answerNoCrewToLeave(sc: any, res: any, userId: string, sessionId: string, asked: MarkedIn[], crewId: string | null): Promise<void> {
  const hidden = await leaveHiddenCrews(sc, userId, new Date().toISOString(), null, asked);
  if (!hidden.ok && hidden.reason === "write_failed") { sendError(res, "db_error", "You could not be removed from that crew."); return; }
  const owned = await ownedLastCrew(sc, { userId, sessionId, crewId });
  if (!hidden.ok || owned === null) { sendError(res, "degraded_unavailable", "Your crew could not be loaded. Please try again."); return; }
  for (const crew of hidden.value) await emitLayoverEvent(sc, sessionId, userId, "crew_left", { crewId: crew.crewId, disbanded: crew.disbanded });
  res.json({ ok: true, inCrew: false, disbanded: owned || hidden.value.some((crew) => crew.disbanded) });
}

/** The plan that was to be withdrawn is no longer live: the one that is, or none. */
async function livePlanOf(sc: any, userId: string, crewId: string, members: Array<{ userId: string; sessionId: string }>, nowMs: number): Promise<Record<string, unknown>> {
  const cardsRead = await crewMemberCards(sc, userId, members.map((m) => m.userId).filter((id) => id !== userId));
  const visibleIds = matchRead(cardsRead, { read: (c) => c.visibleIds, degraded: (fallback) => fallback.visibleIds }); // census L294: a degraded read names nobody; disclosed here
  return { inCrew: true, ...(await crewSplitPlanCard(sc, userId, crewId, members, nowMs, visibleIds)), membersDegraded: readDisclosure(cardsRead).degraded };
}

/**
 * Removing a stop took nothing away. When this layover's own record says that the stop was removed, it is the same tap
 * again. Any other id is "not found", whether or not a stop of somebody else has it: nobody learns that from here.
 */
async function answerStopGone(sc: any, res: any, session: LayoverSession, stopId: string): Promise<void> {
  const { data, error } = await sc.from("layover_events").select("metadata").eq("session_id", session.id).eq("event_type", "plan_stop_removed").order("created_at", { ascending: false }).limit(200);
  if (error) { logger.warn({ code: error.code, sessionId: session.id }, "layover_events unreadable: whether a stop was removed before is not known"); sendError(res, "degraded_unavailable", "Your layover plan could not be loaded. Please try again."); return; }
  if (!((data ?? []) as Array<{ metadata?: { stopId?: unknown } | null }>).some((e) => e.metadata?.stopId === stopId)) { sendError(res, "not_found", "Stop not found"); return; }
  await respondWithStops(res, sc, session);
}
import { isAvailableNow } from "../lib/buddyAvailableNow.js";

// ═══════════════════════════════════════════════════════════════════════════
// WHEN TWO REQUESTS MEET ON ONE LAYOVER
// The routes above call these. The database decides where it can (4477): it holds the layover while it looks and writes.
// ═══════════════════════════════════════════════════════════════════════════

const LAYOVER_HAS_ENDED = "This layover has ended, so it can no longer be changed.";
const NO_CITY_STOPS_NOW = "You have started your way back to the airport, so only stops inside the airport can be added.";
const runs = (session: Pick<LayoverSession, "status">): boolean => session.status === "active" || session.status === "returning";

/** True after refusing: nothing of a layover that has ended is changed any more. */
function refusedAsEnded(res: any, session: LayoverSession): boolean {
  if (runs(session)) return false;
  sendError(res, "conflict", LAYOVER_HAS_ENDED);
  return true;
}

/** The layover when it was ended before with the outcome that is asked for now; otherwise null, after answering how it stands. */
async function endedTheSameWay(res: any, sc: any, owned: LayoverSession, outcome: "completed" | "cancelled"): Promise<LayoverSession | null> {
  const session = await ownedSessionOr(res, sc, owned.id, owned.userId);
  if (!session || session.status === outcome) return session;
  if (session.status === "completed" || session.status === "cancelled") sendError(res, "not_found", `This layover was already ended as ${session.status}.`);
  else sendError(res, "not_found", "Session not found or already closed");
  return null;
}

type PlanStop = {
  title: string; description: string | null; duration_min: number; travel_min: number | null | undefined; location_label: string | null; inside_airport: boolean;
  lat: number | null; lng: number | null; place_id: string | null; recommendation_id: string | null; source: "user" | "recommendation";
};
type StopAnswer = "added" | "present" | "updated";

/** Asks 4477's function. Undefined: this database has not got it. Null: refused, and answered. */
async function decidePlanStop(res: any, sc: any, session: LayoverSession, stop: Record<string, unknown>): Promise<StopAnswer | null | undefined> {
  const { data, error } = await sc.rpc("layover_plan_stop_write", { p_session: session.id, p_user: session.userId, p_stop: stop, p_most: MAX_STOPS });
  if (error) {
    if (isMissingFunction(error)) return undefined;
    sendError(res, "db_error", error.message);
    return null;
  }
  const result = String((data as { result?: unknown } | null)?.result ?? "");
  if (result === "added" || result === "present" || result === "updated") return result;
  if (result === "full") sendError(res, "invalid_payload", `A layover plan can have at most ${MAX_STOPS} stops`);
  else if (result === "returning") sendError(res, "conflict", NO_CITY_STOPS_NOW);
  else if (result === "ended") sendError(res, "conflict", LAYOVER_HAS_ENDED);
  else sendError(res, "not_found", stop["id"] ? "Stop not found" : "Session not found");
  return null;
}

/** Why the layover does not take this change now; null when it does. For a database without the function. */
async function planClosed(sc: any, session: LayoverSession, leavesAirport: boolean): Promise<["conflict" | "degraded_unavailable", string] | null> {
  const read = await getSession(sc, session.id, session.userId);
  if (!read.ok) return ["degraded_unavailable", "Your layover could not be loaded. Please try again."];
  if (!read.session || !runs(read.session)) return ["conflict", LAYOVER_HAS_ENDED];
  return read.session.status === "returning" && leavesAirport && !await inTheCityAgain(sc, session.id) ? ["conflict", NO_CITY_STOPS_NOW] : null;
}

/** A new stop at the end of the plan. Null: not added, and answered. */
async function writePlanStop(res: any, sc: any, session: LayoverSession, stop: PlanStop, existing: any[]): Promise<StopAnswer | null> {
  const decided = await decidePlanStop(res, sc, session, stop);
  if (decided !== undefined) return decided;
  const closed = await planClosed(sc, session, !stop.inside_airport);
  if (closed) { sendError(res, ...closed); return null; }
  const { data, error } = await sc.from("layover_plan_stops").insert({
    session_id: session.id, title: stop.title, description: stop.description, stop_order: Math.max(-1, ...existing.map((s) => Number(s.stopOrder))) + 1,
    duration_min: stop.duration_min, travel_min: stop.travel_min, location_label: stop.location_label, inside_airport: stop.inside_airport,
    lat: stop.lat, lng: stop.lng, place_id: stop.place_id, recommendation_id: stop.recommendation_id, source: stop.source,
  }).select("id").maybeSingle();
  if (error) { sendError(res, "db_error", error.message); return null; }
  // It ended, or turned back, while this was being stored: that decision stands, and the stop goes again.
  const late = await planClosed(sc, session, !stop.inside_airport);
  if (!late || late[0] !== "conflict") return "added";
  const { error: kept } = await sc.from("layover_plan_stops").delete().eq("id", (data as { id?: string } | null)?.id).eq("session_id", session.id);
  if (kept) logger.warn({ err: kept, sessionId: session.id }, "a stop that came too late could not be taken out of the plan again");
  sendError(res, ...late);
  return null;
}

/** `leaves`: it was inside the airport and would not be any more. False: not changed, and answered. */
async function changePlanStop(res: any, sc: any, session: LayoverSession, stopId: string, patch: Record<string, unknown>, leaves: boolean): Promise<boolean> {
  const decided = await decidePlanStop(res, sc, session, { ...patch, id: stopId });
  if (decided !== undefined) return decided !== null;
  const closed = await planClosed(sc, session, leaves);
  if (closed) { sendError(res, ...closed); return false; }
  const { data: updated, error } = await sc
    .from("layover_plan_stops")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", stopId)
    .eq("session_id", session.id)
    .select("id")
    .maybeSingle();
  if (error) { sendError(res, "db_error", error.message); return false; }
  if (!updated) { sendError(res, "not_found", "Stop not found"); return false; }
  return true;
}

const MIRROR_TRIES = 4;
/**
 * The row of a layover in the plan of its trip, as the layover is NOW. `session` says which one, and the trip it was in for
 * the caller. It is read right before the row is written and once more after it: when it changed in between, the row is
 * written again, and when it ended or left the trip meanwhile, the row goes the way of the layover. So whichever of two
 * requests writes last, the plan shows what the traveller decided last.
 *
 * `placed`: this request has just put the layover into the trip, so its row belongs there even when the layover ended or
 * started its way back meanwhile. Whoever did that found no row to finish.
 */
export async function mirrorSessionToTrip(
  sc: any,
  client: any,
  session: LayoverSession,
  airport: { city: string; iataCode: string; name: string; timezone: string } | null,
  userId: string, placed = false,
): Promise<void> {
  const tripId = session.tripId;
  if (!tripId) return;
  const stored = async (): Promise<LayoverSession | null> => {
    const read = await readSessionsByIds(sc, [session.id], 1);
    if (!read.ok) logger.warn({ sessionId: session.id, tripId, detail: read.message }, "layover trip mirror: the layover could not be read — its timeline row is left as it is");
    return read.ok ? read.sessions[0] ?? null : null;
  };
  let now = await stored();
  for (let tries = 0; now && tries < MIRROR_TRIES; tries += 1) {
    if (now.tripId !== tripId || !runs(now) && !placed) return; // whoever took it out, or ended it, sees to the row
    const resolved = now.airportId === session.airportId ? null : await resolveAirportForSession(sc, now);
    await writeLayoverIntoTrip(sc, client, now, resolved?.ok ? (resolved.airport.iataCode === "UNK" ? null : resolved.airport) : airport, userId, placed && tries === 0);
    const later = await stored();
    if (!later) return;
    if (later.tripId !== tripId) { await retireLayoverMirror(sc, session.id, tripId, userId, "moved"); return; }
    if (later.status === "completed" || later.status === "cancelled") { await retireLayoverMirror(sc, session.id, tripId, userId, later.status); return; }
    if (sameTimes(later, now) && later.airportId === now.airportId) return;
    now = later;
  }
}

/** The layover, when it is in this trip now. Null too when that cannot be read. */
async function inThisTrip(sc: any, sessionId: string, tripId: string): Promise<LayoverSession | null> {
  const read = await readSessionsByIds(sc, [sessionId], 1);
  if (!read.ok) logger.warn({ sessionId, tripId, detail: read.message }, "layover trip mirror: whether the layover is in this trip again could not be read");
  return read.ok ? read.sessions.find((s) => s.tripId === tripId) ?? null : null;
}

/** The row was just taken out of this trip's plan. It is written again when the layover was put back into the trip meanwhile. */
async function putBackIfInThisTrip(sc: any, sessionId: string, tripId: string, userId: string): Promise<void> {
  const session = await inThisTrip(sc, sessionId, tripId);
  if (!session) return;
  const resolved = await resolveAirportForSession(sc, session);
  if (!resolved.ok) logger.warn({ sessionId, tripId }, "layover trip mirror: the row is written again without its airport, which could not be read");
  await mirrorSessionToTrip(sc, sc, session, resolved.ok && resolved.airport.iataCode !== "UNK" ? resolved.airport : null, userId, true);
}

/** Said with a new flight time when nobody knows that a running Safe Return timer has its deadline. Sent again, it is tried again. */
const TIMER_BEHIND = "Your Safe Return timer could not be checked against it. If one is running, it may end too late. Go by the return time shown here, and send the new flight time again in a moment.";

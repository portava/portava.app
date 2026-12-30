import { dayBound } from "../../../domain/trips/invariants/TripRecurrence.js";
import { localDayString } from "../../../services/airport/AirportTime.js";
/**
 * Trips spec §19.2 — the internal API's read surface, as projections.
 *
 *   GET /trips/:id/timeline   TripTimelineProjection   (§19.1)
 *   GET /trips/:id/map        TripMapProjection        (§14.1; alias of /map-projection)
 *   GET /trips/:id/crew       TripCrewProjection       (§10 cards + envelope)
 *   GET /trips/:id/context    TripCompassProjection    (§19.1; Compass consumes the same object)
 *   GET /trips/:id/safety     TripSafetyProjection     (§17.4)
 *   GET /trips/:id/freedom-windows  §7.3 windows + §7.2 conflicts (§12.1 getFreedomWindows)
 *   GET /trips/:id/health     TripHealthProjection     (§17.1 health + §3.2 phase)
 *   GET /trips/:id/today      TripTodayProjection      (§11.1)
 *   GET /trips/:id/decisions/:decisionId/explain   §21.2 ledger, §12.1 explainTripDecision
 *   GET /trips/:id/closeout   §20.2 steps + §20.3 questions for a completed trip
 *
 * The last three need kernel-era schema and sit behind
 * `trip_operational_projections_enabled` (domain/trips/policies/tripOperationalProjections.ts),
 * seeded FALSE: off, they answer `feature_disabled`.
 *
 * `/today` is §11.1's and is not here: its inputs (the Temporal Freedom
 * Engine, §7.3) do not exist yet, and a `/today` that returned the plan under
 * another name would be the "different path, same list" finding that
 * census-trips TR371/TR373 already made about `/plan/map` and `/plan`.
 *
 * WHAT MAKES THESE PROJECTIONS AND NOT ENDPOINTS
 * ==============================================
 * Every response spreads one `TripProjectionEnvelope` (services/trips/
 * TripProjectionEnvelope.ts): `projectionSchemaVersion`, `generatedAt`,
 * `sourceTripVersion`, `freshness`. The version is read BEFORE the rows —
 * server/trips/readRoutes/tripMapProjection.ts established the order — so it names the state
 * the rows were read against. When it cannot be read, `freshness` says
 * "unattributable" and the projection is served anyway; when the rows a
 * projection IS cannot be read, the request is refused with a
 * `TRIP_PROJECTION_UNAVAILABLE` reason, because a projection assembled from a
 * failed read is a claim about the trip that nobody made.
 *
 * THE OLD ENDPOINTS STAY
 * ======================
 * `/plan`, `/plan/map`, `/crew/map` and `/map-projection` keep their shapes.
 * The client that groups `/plan` into days on its own is not broken by a
 * server that also can; it is given something better to read.
 *
 * AUTHORIZATION
 * =============
 * The same gate the surface each projection is built from already applies:
 * accepted crew for the timeline, context and safety (as `/plan`); any
 * membership including invited for the crew projection (as `/crew/map`, whose
 * header explains why an invitee may see who else is coming). Refusals carry
 * Appendix B reasons (domain/trips/contracts/tripReasonCodes.ts).
 */
import { Router, type Response } from "express";

import { requireUser, requireTripMember, sendError, canEditPlan } from "../../../lib/http.js";
import { getServiceClient } from "../../../lib/supabase.js"; import { refuseTripActionIfRestricted } from "../../../lib/tripTrustGate.js";
import { isFlagEnabled } from "../../../lib/featureFlags.js";
import { logger } from "../../../lib/logger.js";
import { asyncHandler } from "../../../lib/asyncHandler.js";
import { sendTripRefusal } from "../../../domain/trips/contracts/tripReasonCodes.js";
import { toCamel, readPlanItemsInOrder } from "../../../routes/plan.js"; import { eventsBehindPlan, movedSign } from "../planSources.js";
import { isMissingColumnError } from "../../../lib/capability/schemaCapability.js";
import { computeWarnings } from "../../../routes/trips.js";
import { serveMapProjection } from "./tripMapProjection.js"; import { fetchBlockedSet } from "../../../lib/blocks.js"; import { whoLetsOthersSee } from "../../../services/location/locationSharingAllowed.js"; import { callsForHelp } from "../../../domain/trips/projections/TripSafetyProjection.js";
import { liveEnvelope, readTripVersion } from "../../../domain/trips/contracts/TripProjectionEnvelope.js";
import { proposalContractPayload } from "../../../domain/trips/contracts/TripProposalContract.js";
import { comparesAsStored, exactly, momentIn, overlapScales, storedMs } from "../../../domain/trips/services/PlanItemTime.js"; import { buildTripTimeline, withStageLocalTimes, type TimelineStage } from "../../../domain/trips/projections/TripTimelineProjection.js";
import { projectTripSafety, type SafetySessionRow } from "../../../domain/trips/projections/TripSafetyProjection.js"; import { isOnlyTheRecord } from "../../../domain/trips/services/TripCrewSharingStanding.js";
import { buildTripCompassProjection } from "../../../domain/trips/projections/TripCompassProjection.js";
import { buildTripTelegraphProjection, TELEGRAPH_PARTICIPANT_CAP } from "../../../domain/trips/projections/TripTelegraphProjection.js";
import { buildTripFreedomProjection } from "../../../domain/trips/projections/TripFreedomProjection.js";
import { buildTripRouteChainProjection } from "../../../domain/trips/projections/TripRouteChainProjection.js";
import { buildTripHealthProjection } from "../../../domain/trips/projections/TripHealthProjection.js";
import { buildTripPulseProjection } from "../../../domain/trips/projections/TripPulseProjection.js";
import { buildTripOpportunityProjection } from "../../../domain/trips/projections/TripOpportunityProjection.js";
import { loadImpactState } from "../../../domain/trips/services/TripImpactState.js"; import { sideEffectsForCrew } from "../bookingAnswer.js";
import { previewImpact, CHANGE_KINDS, type ProposedChange } from "../../../domain/trips/services/TripImpactPreview.js";
import { replanRationale, simulateChange, type ReplanConstraints } from "../../../domain/trips/services/TripReplan.js";
import { computeReplan, computeMeetingPoint } from "../../../domain/trips/services/TripReplanService.js";
import { planRescue, RESCUE_PROBLEMS, type RescueProblem } from "../../../domain/trips/services/TripRescue.js";
import { getCrewMap, CrewMapUnavailableError } from "../../../domain/trips/services/TripCrewLocationService.js";
import { executeTripCommand } from "../../../domain/trips/commands/tripKernel.js";
import { incrementTripMetric } from "../../../domain/trips/services/tripMetrics.js";
import { createHash, randomUUID } from "node:crypto";
import { recordNotificationActed } from "../../../domain/trips/policies/tripPush.js";
import { verifyTripReplay } from "../../../domain/trips/replay/tripReplayVerify.js";
import { tripOperationalProjectionsGate, describeOperationalGate } from "../../../domain/trips/policies/tripOperationalProjections.js";
import { TRIP_PUSH_EVENT_PROFILES } from "../../../domain/trips/policies/TripAttentionPolicy.js";
import { buildTripTodayProjection } from "../../../domain/trips/projections/TripTodayProjection.js";
import { explainTripDecisionFrom, DECISION_RETENTION } from "../../../domain/trips/services/TripDecisionLedger.js"; import { liveTimeFor } from "../../../domain/trips/services/TripLiveClaims.js";
import { runTripCloseout } from "../../../domain/trips/services/TripCloseoutService.js";
import { detectPlanOverlaps } from "../../../domain/trips/invariants/TripFreedomEngine.js";
import { withholdDecidedPlanItems } from "../../../domain/trips/policies/privateAnchorAccess.js"; import { layoversAmong, overlapsToTell } from "../../../domain/trips/policies/layoverInPlan.js";
import { planItemAccessFor } from "../privateAnchorShares.js"; import { crewCopyOf, opportunityCopyId, sentCopyId } from "../../../services/hiddenGems/gemPlanItems.js"; /** The plan row as the kernel gave it, with the id the app knows. */ const withSentId = (row: unknown): unknown => (row && typeof row === "object" && "source_id" in row ? { ...row, source_id: sentCopyId((row as { source_id: unknown }).source_id) } : row);

const router = Router();
const log = logger.child({ mod: "tripProjections" });
const UUID_RE = /^[0-9a-f-]{36}$/i;

/** Safe Return statuses that have a §17.4 operational state. `pending`/`cancelled` do not. */
const OPERATIONAL_SAFE_RETURN_STATUSES = ["active", "missed", "safe"];

// ── GET /trips/:tripId/timeline ───────────────────────────────────────────────

router.get("/trips/:tripId/timeline", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member to view the timeline"); return; }

  // Version and dates from ONE row, first. An unreadable trips row is refused
  // outright (as /plan does): the dates decide the warnings and the days, so
  // there is no honest timeline without them.
  const { data: trip, error: tripErr } = await sc
    .from("trips")
    .select("start_date, end_date, version, timezone")
    .eq("id", tripId)
    .maybeSingle();
  if (tripErr) {
    log.warn({ err: tripErr.message, tripId }, "timeline: trip unreadable — refusing");
    sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "We could not read this trip's dates right now, so the timeline cannot be built. Please try again shortly.");
    return;
  }
  if (!trip) { sendError(res, "not_found", "Trip not found"); return; }
  const t = trip as any;
  const tripStartDate: string | null = t.start_date ?? null;
  const tripEndDate: string | null = t.end_date ?? null;
  const sourceTripVersion: number | null = typeof t.version === "number" ? t.version : null;
  const tripTimezone: string | null = typeof t.timezone === "string" && t.timezone ? t.timezone : null;

  // §7 cross-timezone multi-city (TR424): 2760's stages carry the zone each
  // leg of the trip is lived in, so an item's wall clock is its stage's. Read
  // under the gate that owns kernel-era tables, exactly as /readiness reads
  // them; with the gate off the trip's one zone is the only zone there is, and
  // the response says which of the two it used. Unreadable stages refuse the
  // timeline like every other read here: a wrong wall clock is not a timeline.
  let stages: TimelineStage[] = [];
  let stageZoneReading: string;
  const gate = await tripOperationalProjectionsGate(sc);
  if (gate.enabled) {
    const { data: stageRows, error: stErr } = await sc.from("trip_stages").select("id, sequence, timezone, starts_at, ends_at").eq("trip_id", tripId);
    if (stErr) {
      log.warn({ err: stErr.message, tripId }, "timeline: trip_stages unreadable — refusing");
      sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "The trip's stages could not be read right now, so local times cannot be rendered. Please try again shortly.");
      return;
    }
    stages = ((stageRows ?? []) as any[]).map((st) => ({
      id: String(st.id), sequence: typeof st.sequence === "number" ? st.sequence : null,
      timezone: String(st.timezone ?? ""), startsAt: st.starts_at ?? null, endsAt: st.ends_at ?? null,
    })).filter((st) => st.timezone !== "");
    stageZoneReading = `${stages.length} stage(s) from trip_stages (2760) give each item its zone; outside every stage the trip's zone ${tripTimezone ?? "(none)"} applies`;
  } else {
    stageZoneReading = `${describeOperationalGate(gate)}; every item is rendered in the trip's zone ${tripTimezone ?? "(none)"}`;
  }

  const editAllowed = await canEditPlan(sc, tripId, user.id);

  // The same read `GET /trips/:tripId/plan` performs, through the same helper,
  // so the timeline and the plan cannot disagree about an item on a database
  // that has 2770 OR on one that does not. It is a shared function rather than
  // a copied query for two reasons: that agreement, and the column check —
  // this file imports the column constants, and check:write-path-columns
  // cannot resolve an imported identifier, so a `.select()` written here is a
  // blind spot. See readPlanItemsInOrder's header.
  const { data, error } = await readPlanItemsInOrder(sc, tripId, () => {
    log.warn({ tripId }, "timeline: privacy_scope absent — 2770_trip_plans_spec_columns.sql is not applied to this database; serving the timeline without §6.3 scopes");
  });
  if (error) {
    log.warn({ err: error.message, tripId }, "timeline: plan items unreadable — refusing");
    sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "The plan could not be read right now. Please try again shortly.");
    return;
  }
  const rows = withholdDecidedPlanItems((data ?? []) as any[], await planItemAccessFor(sc, tripId, user.id)); if (!rows) { log.warn({ tripId }, "timeline: the gems of the plan are unreadable — refusing"); sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "The plan could not be read right now. Please try again shortly."); return; } // census-trips §81: a slot, not a place

  // Cancelled source meetups, exactly as /plan: an unreadable `meetups` read
  // would leave this set empty, which is what "nothing was cancelled" looks
  // like, so it refuses rather than assumes.
  const meetupSourceIds = rows.filter((i) => i.source_type === "meetup" && i.source_id).map((i) => i.source_id as string);
  const cancelledMeetupIds = new Set<string>();
  if (meetupSourceIds.length > 0) {
    const { data: meetups, error: meetupsErr } = await sc.from("meetups").select("id, status").in("id", meetupSourceIds);
    if (meetupsErr) {
      log.warn({ err: meetupsErr.message, tripId }, "timeline: source meetups unreadable — refusing");
      sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "We could not check whether the events behind this plan are still on. Please try again shortly.");
      return;
    }
    for (const m of ((meetups ?? []) as any[])) if (m.status === "cancelled") cancelledMeetupIds.add(m.id);
  }
  const events = await eventsBehindPlan(sc, rows, user.id); if (!events) { sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "We could not check whether the events behind this plan are still on. Please try again shortly."); return; }
  const layovers = layoversAmong((data ?? []) as any[], user.id); const warnMap = computeWarnings(rows, tripStartDate, tripEndDate, new Set([...cancelledMeetupIds, ...events.calledOff]), layovers); // asked of the rows as stored: a withheld one does not say what it is
  const endAt = ({ plan_time: t }: any): string | null => { const at = exactly(t.end) ?? (t.end && t.zone && !t.journey ? momentIn(t.zone, storedMs(t.shownEnd)!) : null); return at === null ? null : new Date(at).toISOString(); }; const shownAt = (row: any): string | null => (row.plan_time.order === null ? null : new Date(row.plan_time.order).toISOString()); const sent = rows.map((row) => ({ ...toCamel(row, { warnings: warnMap.get(row.id) ?? [] }), ...movedSign(events, row.id) })); const clocks = withStageLocalTimes(rows.map((row, i) => (sent[i].timeZone === null ? { startsAt: null, endsAt: null } : { startsAt: shownAt(row), endsAt: endAt(row) })), stages, tripTimezone); const items = sent.map((item, i) => ({ ...item, local: item.timeZone === null || clocks[i].local.timezone === item.timeZone || shownAt(rows[i]) === null ? clocks[i].local : { ...withStageLocalTimes([{ startsAt: shownAt(rows[i]), endsAt: endAt(rows[i]) }], [], item.timeZone as string)[0].local, reading: "the zone in which the plan shows this item" } })); // a written hour is turned into its moment first; one nobody can place has no local time, and no item has another clock here than in the plan
  const timeline = buildTripTimeline(rows.map((row, i) => ({ id: row.id as string, dayDate: row.plan_time.day as string | null, item: items[i] })), { tripStartDate, tripEndDate });

  // §7.2: a conflict is not silently rendered as a normal itinerary. Plan
  // items that overlap on a day are returned as conflicts AND named on their
  // day, so a renderer that only reads days still sees the mark.
  const scales = overlapScales(rows.filter(comparesAsStored) as any[]); const known = new Set(scales.moments.map((i) => i.id)); const told = new Set<string>(); const conflicts = [...overlapsToTell(scales.moments, layovers), ...detectPlanOverlaps(scales.digits).filter((c) => !c.planIds.every((id) => known.has(id)))].filter(({ planIds }) => !told.has(planIds.join()) && told.add(planIds.join())); // moments where both are known, digits only between two written hours, on each day that one is shown on or runs into; two that share several days are one conflict; a layover, always a moment, by its own rule
  for (const c of conflicts) incrementTripMetric("temporal_conflict_total", { kind: c.kind });
  const conflicted = new Set(conflicts.flatMap((c) => c.planIds));
  // Instant order within a day (TR424): readPlanItemsInOrder sorted the rows by
  // when they happen, not by how they were typed, and the grouping keeps it.
  const days = timeline.days.map((d) => ({ ...d, items: d.items.map((i) => i.item), conflictIds: d.items.map((i) => i.id).filter((id) => conflicted.has(id)) }));
  // §3.3 AT_RISK, DERIVED rather than stored (§3.1: lifecycle is computed from
  // facts): a plan in a conflict is at risk. §21.1 plan_at_risk_total counts it.
  const atRiskPlanIds = [...conflicted];
  for (const id of atRiskPlanIds) incrementTripMetric("plan_at_risk_total", { plan: id });

  res.json({
    ...liveEnvelope(sourceTripVersion),
    tripId,
    tripStartDate,
    tripEndDate,
    canEdit: editAllowed === true,
    itemCount: rows.length,
    days,
    undated: timeline.undated.map((i) => i.item),
    tripDayCount: timeline.tripDayCount,
    tripTimezone,
    stages,
    stageZoneReading,
    conflicts,
    atRiskPlanIds,
    atRiskReading: "§3.3 AT_RISK is derived, not stored: a plan item in a temporal conflict. No IN_PROGRESS / MOVED state exists (TR46).",
  });
}));

// ── GET /trips/:tripId/freedom-windows — §7.3, §12.1 getFreedomWindows ───────

router.get("/trips/:tripId/freedom-windows", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member to view freedom windows"); return; }

  const built = await buildTripFreedomProjection(sc, tripId, { viewerId: user.id });
  if (!built.ok) { refuseBuild(res, built); return; }
  res.json(built.projection);
}));

// §14.2 / §25 (census-trips §62, TR437): the trip's route chain, projected from
// its own plan — not read from route_plans. Under the operational gate.
router.get("/trips/:tripId/route-chain", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member to view the route chain"); return; }

  const built = await buildTripRouteChainProjection(sc, tripId, { viewerId: user.id });
  if (!built.ok) { refuseBuild(res, built); return; }
  res.json(built.projection);
}));

/** One mapping for the three gated builders' refusals. */
function refuseBuild(res: Parameters<typeof sendError>[0], built: { reason: string; message: string }): void {
  // A named subject that is not on this trip is a 404, not a 503: the request
  // will never succeed by retrying it, and `degraded_unavailable` tells a
  // client the opposite.
  if (built.reason === "TRIP_NOT_FOUND" || built.reason === "TRIP_PLAN_NOT_FOUND") { sendError(res, "not_found", built.message); return; }
  if (built.reason === "FEATURE_DISABLED") { sendError(res, "feature_disabled", built.message); return; }
  if (built.reason === "TRIP_PROJECTION_VERSION_AHEAD" || built.reason === "TRIP_PROJECTION_STALE" || built.reason === "TRIP_PROJECTION_SCHEMA_MISMATCH") {
    sendTripRefusal(res, "degraded_unavailable", built.reason, built.message); return;
  }
  sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", built.message);
}

// ── GET /trips/:tripId/health — §17.1 health, §3.2 phase ──────────────────────

router.get("/trips/:tripId/health", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member to view trip health"); return; }

  const built = await buildTripHealthProjection(sc, tripId, user.id);
  if (!built.ok) { refuseBuild(res, built); return; }
  res.json(built.projection);
}));

// ── GET /trips/:tripId/today — §11.1 ──────────────────────────────────────────

router.get("/trips/:tripId/today", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member to view the Today projection"); return; }

  const built = await buildTripTodayProjection(sc, tripId, user.id);
  if (!built.ok) { refuseBuild(res, built); return; }
  res.json(built.projection);
}));

// ── GET /trips/:tripId/pulse — §16 Trip Pulse ────────────────────────────────

router.get("/trips/:tripId/pulse", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member to view the Trip Pulse"); return; }

  const built = await buildTripPulseProjection(sc, tripId, user.id);
  if (!built.ok) { refuseBuild(res, built); return; }
  res.json(built.projection);
}));

// ── GET /trips/:tripId/bored — §11.3 "I am bored" (census-trips TR197) ───────
//
// A short FreedomWindow — the one containing now — and the experience
// candidates §13 compiled for it, in one answer, without changing any
// commitment: nothing here writes a plan, a reservation or a commitment; the
// only kernel traffic is the opportunity projection's own §13.3 diff record,
// which is a fact about the portfolio, not a change to the timeline.
router.get("/trips/:tripId/bored", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member"); return; }

  // `at` (ISO) asks about a moment other than the server's now — a client's own
  // clock, or a reconnect replaying "I was bored at 14:00" — and is bounded to
  // the trip's span by the freedom engine itself (no window contains a moment
  // outside it). Absent, it is now.
  const atRaw = typeof req.query.at === "string" ? Date.parse(req.query.at) : NaN;
  const now = Number.isFinite(atRaw) ? new Date(atRaw) : new Date();
  const nowMs = now.getTime();
  const freedom = await buildTripFreedomProjection(sc, tripId, { now, viewerId: user.id });
  if (!freedom.ok) { refuseBuild(res, freedom); return; }
  const window = freedom.projection.windows.find((w) => Date.parse(w.beginsAt) <= nowMs && nowMs < Date.parse(w.endsAt)) ?? null;
  const next = window ? null : freedom.projection.windows.filter((w) => Date.parse(w.beginsAt) > nowMs).sort((a, b) => Date.parse(a.beginsAt) - Date.parse(b.beginsAt))[0] ?? null;
  let candidates: { windowId: string; executable: unknown[]; uncertain: unknown[]; notExecutable: number; suppressed: boolean } | null = null;
  let candidatesReading = "no free window contains now; nothing was compiled";
  if (window) {
    const opp = await buildTripOpportunityProjection(sc, tripId, user.id, { now, liveNow: liveTimeFor(now), keep: !Number.isFinite(atRaw), freedom: freedom.projection });
    if (!opp.ok) candidatesReading = `candidates unavailable: ${opp.message}`;
    else {
      const view = opp.projection.windows.find((v) => v.windowId === window.id) ?? null;
      const suppressed = opp.projection.attention.mode !== "NORMAL";
      candidates = view ? { windowId: view.windowId, executable: view.executable, uncertain: view.uncertain, notExecutable: view.notExecutable.length, suppressed } : null;
      candidatesReading = !view ? "the compiler produced no portfolio for this window"
        : suppressed ? `discovery is suppressed under ${opp.projection.attention.mode} (§17.2); the window is real, the candidates are withheld`
        : `${view.executable.length} executable, ${view.uncertain.length} uncertain, ${view.notExecutable.length} not executable — compiled for the window containing now (§13)`;
    }
  }
  res.json({
    tripId, now: now.toISOString(), timezone: freedom.projection.tripBounds?.timezone ?? null,
    window: window ? { id: window.id, beginsAt: window.beginsAt, endsAt: window.endsAt, durationMinutes: window.durationMinutes, minutesLeft: Math.max(0, Math.round((Date.parse(window.endsAt) - nowMs) / 60_000)), position: window.position, requiredDestination: window.requiredDestination, certified: window.certified, confidence: window.confidence } : null,
    nextWindow: next ? { id: next.id, beginsAt: next.beginsAt, endsAt: next.endsAt, durationMinutes: next.durationMinutes } : null,
    candidates,
    readings: {
      window: window ? `free until ${window.endsAt}${window.requiredDestination ? `, then ${window.requiredDestination.commitmentId} by ${window.requiredDestination.arriveBy}` : ""}` : next ? `not free now; the next window opens ${next.beginsAt}` : "no free window now or later on this timeline",
      candidates: candidatesReading,
      touched: "nothing: no commitment, plan or reservation was changed (§11.3)",
    },
    sourceTripVersion: freedom.projection.sourceTripVersion,
  });
}));

// ── GET /trips/:tripId/opportunities — §13 the experience compiler's portfolio per open window, and the §13.3 event

router.get("/trips/:tripId/opportunities", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member to view opportunities"); return; }

  const built = await buildTripOpportunityProjection(sc, tripId, user.id);
  if (!built.ok) { refuseBuild(res, built); return; }
  res.json(built.projection);
}));

// ── POST /trips/:tripId/opportunities/:experienceId/accept — §13.3 accepted: ADD_PLAN through the kernel
//
// An accepted opportunity is a plan item in the window it was compiled for,
// written the only way a plan item is written (§4.1): ADD_PLAN, with
// source_type 'opportunity' and source_id the experience id (and the gem it copies, to close with it: opportunityCopyId). A
// double tap is one plan, and an idea that was taken off can be added again: addIdea.
// §21.1 opportunity_accepted_total counts the first acceptance.

router.post("/trips/:tripId/opportunities/:experienceId/accept", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId, experienceId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  if (typeof experienceId !== "string" || experienceId.length === 0 || experienceId.length > 200) { sendError(res, "invalid_payload", "Invalid experience id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member"); return; }

  const built = await buildTripOpportunityProjection(sc, tripId, user.id);
  if (!built.ok) { refuseBuild(res, built); return; }
  const experience = built.projection.windows.flatMap((w) => w.executable).find((e) => e.id === experienceId) ?? null;
  if (!experience) {
    const known = built.projection.windows.flatMap((w) => [...w.uncertain, ...w.notExecutable]).find((e) => e.id === experienceId) ?? null;
    if (known) { res.status(409).json({ ok: false, error: "not_executable", reason: known.verdict, reasonCodes: known.reasonCodes, detail: known.explanation.join("; ") }); return; }
    sendError(res, "not_found", "No such opportunity in the current portfolio"); return;
  }
  const copy = await copyToAdd(res, sc, experience.placeId); if (!copy) return; const dayDate = experience.arriveAt ? localDayString(built.tripTimezone, new Date(experience.arriveAt)) : null;
  const added = await addIdea(sc, {
    tripId, userId: user.id, experienceId, source: opportunityCopyId(experienceId, copy.copyOf), besides: opportunityCopyId(ideaBesides(experienceId, user.id), copy.copyOf),
    plan: {
      title: experience.name, category: "activity", status: "tentative", day_date: dayDate,
      starts_at: experience.arriveAt, ends_at: experience.leaveBy, location_name: experience.name,
      source_type: "opportunity", notes: "Added from the ideas for your free time.",
    },
  }, (command) => executeTripCommand(sc, { ...command, type: "ADD_PLAN" }));
  if (added === "unread") { sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "The plan could not be read"); return; }
  if ("there" in added) { res.json({ ok: true, duplicate: true, version: built.projection.sourceTripVersion, eventId: null, planItem: withSentId(added.there), experienceId }); return; } const { result } = added;
  if (!result.ok) { res.status(result.reason === "TRIP_KERNEL_UNAVAILABLE" ? 503 : 409).json({ ok: false, reason: result.reason, detail: (result as any).detail ?? null }); return; }
  if (!result.duplicate) incrementTripMetric("opportunity_accepted_total", { trip: tripId, primitive: experience.primitive });
  res.status(result.duplicate ? 200 : 201).json({ ok: true, duplicate: result.duplicate, version: result.version, eventId: result.eventId, planItem: withSentId(result.result), experienceId });
}));

// ── Batch C: §9.4 preview, §12.1 simulate, §11.3 replan, §14.3 meeting point, §17.3 rescue ──

function parseChange(body: any): ProposedChange | string {
  const c = body?.change;
  if (!c || typeof c !== "object") return "change is required";
  if (!(CHANGE_KINDS as readonly string[]).includes(c.kind)) return `change.kind must be one of ${CHANGE_KINDS.join(", ")}`;
  const targetId = typeof c.targetId === "string" ? c.targetId : null;
  if (c.kind !== "add_plan" && !targetId) return "change.targetId is required for this kind";
  for (const k of ["startsAt", "endsAt"]) if (c[k] != null && (typeof c[k] !== "string" || !Number.isFinite(Date.parse(c[k])))) return `change.${k} must be an ISO instant`;
  return { kind: c.kind, targetId, startsAt: c.startsAt ?? null, endsAt: c.endsAt ?? null, title: typeof c.title === "string" ? c.title.slice(0, 200) : null };
}

async function memberContext(req: any, res: any): Promise<{ sc: any; tripId: string; userId: string } | null> {
  const auth = await requireUser(req, res);
  if (!auth) return null;
  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return null; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return null; }
  const membership = await requireTripMember(sc, tripId, auth.user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member"); return null; }
  return { sc, tripId, userId: auth.user.id };
}

// §9.4: the impact of a change, before it is proposed or accepted. Reads, never writes.
router.post("/trips/:tripId/proposals/preview", asyncHandler(async (req, res) => {
  const ctx = await memberContext(req, res); if (!ctx) return;
  const change = parseChange(req.body);
  if (typeof change === "string") { sendError(res, "invalid_payload", change); return; }
  const loaded = await loadImpactState(ctx.sc, ctx.tripId, { viewerId: ctx.userId });
  if (!loaded.ok) { refuseBuild(res, loaded as any); return; }
  const preview = previewImpact({ ...change, proposedBy: ctx.userId }, loaded.state, Date.now());
  res.json({ tripId: ctx.tripId, sourceTripVersion: loaded.sourceTripVersion, unread: loaded.unread, preview });
}));

// §12.1 simulatePlan: judge one change against the schedule it implies. Reads, never writes.
router.post("/trips/:tripId/simulate", asyncHandler(async (req, res) => {
  const ctx = await memberContext(req, res); if (!ctx) return;
  const change = parseChange(req.body);
  if (typeof change === "string") { sendError(res, "invalid_payload", change); return; }
  const loaded = await loadImpactState(ctx.sc, ctx.tripId, { viewerId: ctx.userId });
  if (!loaded.ok) { refuseBuild(res, loaded as any); return; }
  const freedom = await buildTripFreedomProjection(ctx.sc, ctx.tripId, { viewerId: ctx.userId });
  if (!freedom.ok) { refuseBuild(res, freedom as any); return; }
  const verdict = simulateChange({ ...change, proposedBy: ctx.userId }, loaded.state, freedom.projection.windows, Date.now());
  res.json({ tripId: ctx.tripId, sourceTripVersion: loaded.sourceTripVersion, unread: loaded.unread, simulation: verdict });
}));

// §11.3 "Replan today": a candidate diff; shared mutations become proposals
// (CREATE_PROPOSAL through the kernel) only when asked, and only under the
// kernel flag. Nothing else is written.
router.post("/trips/:tripId/replan", asyncHandler(async (req, res) => {
  const ctx = await memberContext(req, res); if (!ctx) return;
  const body = (req.body ?? {}) as any; if (body.createProposals === true && await refuseTripActionIfRestricted(res, ctx.sc, ctx.tripId, ctx.userId, "create_proposal")) return; // census-trips §84 / TRV2-08 (lane C reading): refused before anything is computed or recorded
  const now = new Date();
  const validDate=(value:unknown)=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
  if((body.day!==undefined && !validDate(body.day)) || (body.alternate!==undefined &&
    (!validDate(body.alternate?.day) || typeof body.alternate?.planId!=='string' || !body.alternate.planId))){
    sendError(res,"invalid_payload","Choose a valid trip date and plan.");return;
  }
  const constraints: ReplanConstraints = {
    alternate:body.alternate?{planId:body.alternate.planId,day:body.alternate.day}:undefined,
    lockedPlanIds: Array.isArray(body.lockedPlanIds) ? body.lockedPlanIds.filter((x: unknown) => typeof x === "string") : [],
    dropPlanIds: Array.isArray(body.dropPlanIds) ? body.dropPlanIds.filter((x: unknown) => typeof x === "string") : [],
    maxMoves: Number.isInteger(body.maxMoves) && body.maxMoves >= 0 ? body.maxMoves : undefined,
    preferIndoor: body.preferIndoor === true,
  };
  const r = await computeReplan(ctx.sc, ctx.tripId, ctx.userId, { day: typeof body.day === "string" ? body.day : null, constraints, now });
  if (!r.ok) { refuseBuild(res, r as any); return; }
  const { day, diff } = r;
  const reviewToken=createHash("sha256").update(JSON.stringify([ctx.tripId,ctx.userId,day,r.timezone,r.sourceTripVersion,r.unread,diff.proposals],forCrewToken)).digest("hex");

  const created: { entryIndex: number; proposalId: string | null; duplicate: boolean; reason: string | null }[] = [];
  let proposalsSkipped: string | null = null;
  if (body.createProposals === true) {
    if (!(await isFlagEnabled(ctx.sc, "trip_kernel_enabled"))) proposalsSkipped = "trip_kernel_enabled is false";
    else if (body.reviewToken!==reviewToken || r.unread.length) {
      sendError(res,"conflict","Review the current trip and its booking impacts before proposing changes."); return;
    } else {
      let expectedVersion=r.sourceTripVersion;
      for (const e of diff.proposals) {
        const idx = diff.entries.indexOf(e);
        const cmd = await executeTripCommand(ctx.sc, {
          commandId: randomUUID(), tripId: ctx.tripId, actorUserId: ctx.userId, actorRole: "user",
          expectedTripVersion:expectedVersion, idempotencyKey: `replan:${day}:${e.op}:${e.planId ?? e.experienceId ?? idx}:${reviewToken}`, type: "CREATE_PROPOSAL",
          payload: {
            proposal_type: `${e.op}_plan`, decision_rule: "unanimous", affected_version:r.sourceTripVersion, expires_at: dayBound(day,"end",r.timezone)!.toISOString(),
            // §9.3's three payload-borne contract fields, under the keys
            // TripProposalContract defines (census-trips TR153). The replan
            // already computes all three and was throwing two of them away:
            // the entry's own `reason` IS the rationale, the impact preview's
            // summary IS the impact summary, and the plan the entry moves IS
            // the affected object. Writing them means a crew member can see
            // why a machine proposed this and what it costs before voting.
            payload_json: proposalContractPayload(
              { ...(e.op==="add" ? {replacement_for:e.replacementFor,travelers:e.travelers,plan:{title:e.title,starts_at:e.to?.startsAt,ends_at:e.to?.endsAt}}
                : {plan_id:e.planId,...(e.op==="move"?{starts_at:e.to?.startsAt,ends_at:e.to?.endsAt,day_date:e.to?.startsAt ? localDayString(r.timezone,new Date(e.to.startsAt)) : null}:{})}),
                reviewToken,op: e.op, planId: e.planId, title: e.title, from: e.from, to: e.to, reason: e.reason, detail: e.detail, experienceId: e.experienceId, bookingSideEffects: e.impact ? sideEffectsForCrew(e.impact.bookingSideEffects) : null, source: "replan" },
              {
                // §9.4's affected objects, not just the plan: a crew voting on
                // a move needs to see the booking and the ride that move with
                // it. The plan is first because it is the subject.
                affectedObjects: [
                  ...(e.planId ? [e.planId] : e.replacementFor ? [e.replacementFor] : []),
                  ...(e.impact?.affectedReservations ?? []).map((r) => r.id),
                  ...(e.impact?.affectedTransport ?? []).map((t) => t.id),
                ],
                // The crew reads this before voting. `detail` holds plan ids and
                // codes, so the reason is put into a sentence of its own; the
                // payload above keeps both. A rationale a human cannot read is not one.
                rationale: replanRationale(e),
                impactSummary: e.impact?.crewSummary ?? null,
              },
            ),
          },
          clientObservedAt: now.toISOString(),
        });
        if(cmd.ok) expectedVersion=cmd.version;
        created.push({ entryIndex: idx, proposalId: cmd.ok ? String((cmd.result as any)?.id ?? cmd.eventId) : null, duplicate: cmd.ok ? cmd.duplicate : false, reason: cmd.ok ? null : cmd.reason });
      }
    }
  }
  res.json({ tripId: ctx.tripId, timezone: r.timezone, sourceTripVersion: r.sourceTripVersion, reviewToken, unread: r.unread, diff, proposals: { created, skipped: proposalsSkipped } });
}));

// §14.3: the smart meeting point. Positions come through the crew map (every §10 rule first); candidates are the crew's saved ideas and the day's plans with a public point.
router.post("/trips/:tripId/meeting-point", asyncHandler(async (req, res) => {
  const ctx = await memberContext(req, res); if (!ctx) return;
  const body = (req.body ?? {}) as any;
  const r = await computeMeetingPoint(ctx.sc, ctx.tripId, ctx.userId, {
    participantIds: Array.isArray(body.participantIds) ? body.participantIds.filter((x: unknown) => typeof x === "string") : undefined,
    // §14.3 for ONE plan's people (2771 attendance), not for the whole crew —
    // census-trips TR150. An explicit `participantIds` still wins; this is the
    // relation a caller uses when it knows the plan and not the list.
    planId: typeof body.planId === "string" ? body.planId : null,
    candidateIds: Array.isArray(body.candidateIds) ? body.candidateIds.filter((x: unknown) => typeof x === "string") : undefined,
  });
  if (!r.ok) { refuseBuild(res, r as any); return; }
  res.json({ tripId: ctx.tripId, sourceTripVersion: r.sourceTripVersion, unread: r.unread, meetingPoint: r.result, candidatesConsidered: r.candidatesConsidered });
}));

// §17.3: the rescue entry point. Declares the disruption through the kernel (§17.2's switch) when the kernel is on; returns the plan either way.
router.post("/trips/:tripId/rescue", asyncHandler(async (req, res) => {
  const ctx = await memberContext(req, res); if (!ctx) return;
  const body = (req.body ?? {}) as any;
  const problem = typeof body.problem === "string" ? body.problem : "";
  if (!(RESCUE_PROBLEMS as readonly string[]).includes(problem)) { sendError(res, "invalid_payload", `problem must be one of ${RESCUE_PROBLEMS.join(", ")}`); return; }
  const now = new Date();
  const loaded = await loadImpactState(ctx.sc, ctx.tripId, { now, viewerId: ctx.userId });
  if (!loaded.ok) { refuseBuild(res, loaded as any); return; }
  const st = loaded.state;
  const next = st.commitments.map((c) => ({ c, at: Date.parse(c.requiredArrivalAt ?? c.startsAt ?? "") })).filter((x) => Number.isFinite(x.at) && x.at > now.getTime()).sort((a, b) => a.at - b.at)[0] ?? null;
  const lodging = st.reservations.find((r) => /hotel|lodging|stay|accommodation|hostel|apartment/i.test(`${r.type ?? ""} ${r.title ?? ""}`)) ?? null;
  const transport = st.transport.filter((t) => t.state !== "completed").sort((a, b) => (a.plannedDepartureAt ?? "").localeCompare(b.plannedDepartureAt ?? ""))[0] ?? null;
  // SWALLOWED READ, RULED HARMLESS — with the reasoning, because "harmless" is
  // a claim and the next reader must be able to check it rather than trust it.
  // `destination_country` reaches `planRescue` and is read in exactly two
  // places (TripRescue.ts:117 and :135), and BOTH are guarded by a different
  // field: `ctx.homeCountry ? ... : ...` and `ctx.emergencyNumber ? ... : ...`.
  // This call site passes `homeCountry: null` and `emergencyNumber: null`
  // literally, on every request, so both guards take their false branch and the
  // country is never read. A failed read and a trip with no destination country
  // therefore produce a BYTE-IDENTICAL rescue plan, and no sentence anywhere in
  // it asserts anything about the country. The error is destructured rather
  // than discarded so that this stays checkable: if either literal above ever
  // becomes a real value, this read starts feeding a sentence and must be
  // upgraded to the degraded_unavailable shape the crew routes use.
  const { data: tripRow, error: tripRowErr } = await ctx.sc.from("trips").select("destination_country").eq("id", ctx.tripId).maybeSingle();
  void tripRowErr;
  const plan = planRescue(problem as RescueProblem, {
    now: now.getTime(), destinationCountry: (tripRow as any)?.destination_country ?? null, homeCountry: null, emergencyNumber: null,
    nextCommitment: next ? { id: next.c.id, type: next.c.type, arriveBy: new Date(next.at).toISOString() } : null,
    lodging: lodging ? { id: lodging.id, title: lodging.title, confirmationRef: null } : null,
    transport: transport ? { id: transport.id, mode: transport.mode, providerRef: null, fallbackId: null } : null,
    crewWithPosition: [], safeReturnAvailable: true,
  });
  let declared: { ok: boolean; disruptionId: string | null; duplicate: boolean; reason: string | null; skipped: string | null } = { ok: false, disruptionId: null, duplicate: false, reason: null, skipped: null };
  if (!(await isFlagEnabled(ctx.sc, "trip_kernel_enabled"))) declared.skipped = "trip_kernel_enabled is false";
  else {
    const r = await noteProblem(ctx.sc, {
      tripId: ctx.tripId, userId: ctx.userId, problem, now,
      payload: { kind: plan.declare.kind, severity: plan.declare.severity, note: plan.declare.note, affected: [next?.c.id, lodging?.id, transport?.id].filter(Boolean) },
    }, (command) => executeTripCommand(ctx.sc, { ...command, type: "DECLARE_DISRUPTION" }));
    // `duplicate`: this person or another one has noted it already, and it is not solved yet.
    declared = r.ok ? { ok: true, disruptionId: r.id, duplicate: r.duplicate, reason: null, skipped: null }
      : { ok: false, disruptionId: null, duplicate: false, reason: r.reason, skipped: null };
  }
  res.status(201).json({ tripId: ctx.tripId, unread: loaded.unread, plan, declared });
}));

// ── POST /trips/:tripId/notifications/acted — §21.1 notification_actionability_rate
//
// The acted side of the rate: the client calls this when the viewer opens a
// trip push (`data.type`). The sent side is recorded by domain/trips/policies/tripPush.ts at
// dispatch. Only kinds the attention policy knows are counted, so the rate
// cannot be inflated with a made-up kind.

router.post("/trips/:tripId/notifications/acted", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const kind = typeof (req.body as any)?.type === "string" ? String((req.body as any).type) : null;
  if (!kind || !(kind in TRIP_PUSH_EVENT_PROFILES)) { sendError(res, "invalid_payload", "type must name a known trip push kind"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member"); return; }

  recordNotificationActed(kind, user.id);
  res.status(204).end();
}));

// ── POST /trips/:tripId/replay/verify — §22.2 / §21.1 trip_event_replay_mismatch_total

router.post("/trips/:tripId/replay/verify", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const atVersion = Number((req.body as any)?.atVersion);
  if (!Number.isInteger(atVersion) || atVersion < 0) { sendError(res, "invalid_payload", "atVersion must be a non-negative integer"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member"); return; }
  const gate = await tripOperationalProjectionsGate(sc);
  if (!gate.enabled) { sendError(res, "feature_disabled", `Replay verification is not enabled: ${gate.reason}`); return; }

  const v = await verifyTripReplay(sc, tripId, atVersion);
  res.status(v.reason === "TRIP_REPLAY_UNAVAILABLE" ? 503 : 200).json(v);
}));

// ── GET /trips/:tripId/decisions/:decisionId/explain — §21.2, §12.1 ───────────

router.get("/trips/:tripId/decisions/:decisionId/explain", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId, decisionId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member to explain a decision"); return; }

  const explained = await explainTripDecisionFrom(sc, decisionId);
  // A decision for another trip is not this crew's to read, and is answered
  // exactly as one that was never retained: nothing about it leaks.
  if (!explained || explained.decision.tripId !== tripId) {
    sendError(res, "not_found", `Decision ${decisionId} is not retained. ${DECISION_RETENTION}`);
    return;
  }
  res.json(explained);
}));

// ── GET /trips/:tripId/closeout — §20.2 / §20.3 ───────────────────────────────

router.get("/trips/:tripId/closeout", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member to view the closeout"); return; }

  // The closeout PLAN for a trip, read-only: what POST /complete would do,
  // and — after completion — the §20.3 questions still open. Nothing is
  // stopped here; only POST /complete performs a step.
  const { data: trip, error: tripErr } = await sc.from("trips").select("status, timezone").eq("id", tripId).maybeSingle();
  if (tripErr) { sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "The trip could not be read"); return; }
  if (!trip) { sendError(res, "not_found", "Trip not found"); return; }
  const report = await runTripCloseout(sc, tripId, { timezone: (trip as any).timezone ?? null, dryRun: true, viewerUserId: user.id });
  res.json({ tripId, tripStatus: (trip as any).status ?? null, ...report });
}));

// ── GET /trips/:tripId/map — §19.2's path for the §14.1 projection ───────────

router.get("/trips/:tripId/map", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  await serveMapProjection(req, res, auth);
}));

// ── GET /trips/:tripId/crew ───────────────────────────────────────────────────

router.get("/trips/:tripId/crew", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Same flag, same order, same degraded shape as /crew/map — plus the
  // envelope, with `freshness: "unattributable"` because nothing was read.
  if (!await isFlagEnabled(sc, "trip_crew_map_enabled")) {
    res.status(200).json({
      ...liveEnvelope(null), tripId, featureEnabled: false, members: [], totalCount: 0,
      reading: "trip_crew_map_enabled is off; no crew was read",
    });
    return;
  }

  // Invited members may see who else is coming, not where anybody is (routes/tripCrewLocation.ts header). Who has only the trip's record may not.
  const membership = await requireTripMember(sc, tripId, user.id, { status: "any", liveAudience: true });
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "Only trip members (including invited) can view the crew projection"); return; }

  const sourceTripVersion = await readTripVersion(sc, tripId);
  try {
    const result = await getCrewMap(sc, tripId, user.id);
    res.status(200).json({ ...liveEnvelope(sourceTripVersion), tripId, featureEnabled: true, ...result });
  } catch (err) {
    // getCrewMap refuses (503, retryable) when an input it cannot answer
    // without could not be read; the global handler reads the status/code it
    // carries. Everything else stays a 500. Same as /crew/map.
    if (err instanceof CrewMapUnavailableError) {
      log.warn({ err, tripId }, "crew projection: input unavailable — refusing");
      throw err;
    }
    throw err;
  }
}));

// ── GET /trips/:tripId/context ────────────────────────────────────────────────

router.get("/trips/:tripId/context", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member to view the trip context"); return; }

  const built = await buildTripCompassProjection(sc, tripId, { viewerId: user.id });
  if (!built.ok) {
    if (built.reason === "TRIP_NOT_FOUND") { sendError(res, "not_found", built.message); return; }
    sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", built.message);
    return;
  }
  res.json(built.projection);
}));

// ── GET /trips/:tripId/telegraph-context ─────────────────────────────────────
//
// §1 / §19.1 (census-trips TR5): the trip context a CONVERSATION consumes.
// `?with=<uuid>,<uuid>` names the people in the thread; the projection returns
// the intersection with the crew and counts the rest without naming them.
//
// NOT behind the operational gate. The trip, its crew and its plan are tables
// every deployment has; only the §17.2 term is gated, and it is read softly.
router.get("/trips/:tripId/telegraph-context", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const withParam = typeof req.query.with === "string" ? req.query.with : "";
  const named = withParam.split(",").map((x: string) => x.trim()).filter((x: string) => x.length > 0);
  const bad = named.find((x: string) => !UUID_RE.test(x));
  if (bad) { sendError(res, "invalid_payload", `\`with\` must be a comma-separated list of user ids; \`${bad}\` is not one`); return; }
  if (named.length > TELEGRAPH_PARTICIPANT_CAP) {
    sendError(res, "invalid_payload", `\`with\` names ${named.length} people; the cap is ${TELEGRAPH_PARTICIPANT_CAP}`);
    return;
  }

  const built = await buildTripTelegraphProjection(sc, tripId, user.id, named);
  if (!built.ok) {
    if (built.reason === "TRIP_NOT_FOUND") { sendError(res, "not_found", built.message); return; }
    if (built.reason === "TRIP_AUTH_NOT_CREW") { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", built.message); return; }
    sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", built.message);
    return;
  }
  res.json(built.projection);
}));

// ── GET /trips/:tripId/safety ─────────────────────────────────────────────────

router.get("/trips/:tripId/safety", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendTripRefusal(res, "not_member", "TRIP_AUTH_NOT_CREW", "You must be an accepted trip member to view the safety projection"); return; }

  // Owner and version from one row, first.
  const { data: trip, error: tripErr } = await sc.from("trips").select("owner_id, version").eq("id", tripId).maybeSingle();
  if (tripErr) {
    log.warn({ err: tripErr.message, tripId }, "safety: trip unreadable — refusing");
    sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "The trip could not be read right now. Please try again shortly.");
    return;
  }
  if (!trip) { sendError(res, "not_found", "Trip not found"); return; }
  const ownerId: string | null = (trip as any).owner_id ?? null;
  const sourceTripVersion: number | null = typeof (trip as any).version === "number" ? (trip as any).version : null;

  // The roster decides whose session is this trip's. REFUSE when it cannot be
  // read — a roster of "the owner and nobody else" is a claim, not a fallback.
  const { data: members, error: membersErr } = await sc
    .from("trip_members")
    .select("user_id, status, permissions")
    .eq("trip_id", tripId)
    .in("role", ["owner", "co_host", "member", "viewer"]);
  if (membersErr) {
    log.warn({ err: membersErr.message, tripId }, "safety: trip_members unreadable — refusing");
    sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "The crew could not be read right now. Please try again shortly.");
    return;
  }
  const crewIds = new Set<string>(ownerId ? [ownerId] : []);
  for (const m of ((members ?? []) as any[])) {
    if (m.status == null || m.status === "accepted") crewIds.add(String(m.user_id));
  }

  // The safety-critical read. An unreadable table would say NOBODY is walking
  // home when the truth is "we could not look" (the crew map's reasoning,
  // domain/trips/services/TripCrewLocationService.ts) — refused, not emptied.
  const { data: sessions, error: sessionsErr } = await sc
    .from("safe_return_sessions")
    .select("id, user_id, trip_id, status, escalation_level, timer_start_at, timer_end_at, notify_trip_crew_enabled, closed_at, updated_at")
    .eq("trip_id", tripId)
    .in("status", OPERATIONAL_SAFE_RETURN_STATUSES);
  if (sessionsErr) {
    log.warn({ err: sessionsErr.message, tripId }, "safety: safe_return_sessions unreadable — refusing");
    sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "Safe Return status could not be read right now. Please try again shortly.");
    return;
  }

  // Each member's own answer to "may the crew see my Safe Return status".
  // Unreadable means the disclosure rule is unknown for everyone — refused.
  const { data: prefs, error: prefsErr } = await sc
    .from("trip_crew_location_preferences")
    .select("user_id, share_safe_return_status")
    .eq("trip_id", tripId);
  if (prefsErr) {
    log.warn({ err: prefsErr.message, tripId }, "safety: trip_crew_location_preferences unreadable — refusing");
    sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "Sharing preferences could not be read right now. Please try again shortly.");
    return;
  }
  const sharePrefs = new Map<string, boolean>();
  for (const p of ((prefs ?? []) as any[])) sharePrefs.set(String(p.user_id), p.share_safe_return_status === true);

  // Who hides in Settings. Asked for the others whose session is not a call for
  // help, so that a call for help alone never waits for this read.
  const blocked = ((sessions ?? []) as SafetySessionRow[]).some((s) => s.user_id !== user.id) ? await fetchBlockedSet(sc, user.id) : new Set<string>(); if (blocked === null) { sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "Safe Return status could not be read right now. Please try again shortly."); return; } const rows = ((sessions ?? []) as SafetySessionRow[]).filter((s) => !blocked.has(s.user_id)); // across a block nobody is named or counted, as on the crew map
  const letOthersSee = await whoLetsOthersSee(sc, rows.filter((s) => s.user_id !== user.id && !callsForHelp(s)).map((s) => s.user_id));
  if (letOthersSee === null) {
    sendTripRefusal(res, "degraded_unavailable", "TRIP_PROJECTION_UNAVAILABLE", "Sharing preferences could not be read right now. Please try again shortly.");
    return;
  }

  res.json(projectTripSafety(
    { tripId, viewerId: user.id, crewIds, sessions: rows, sharePrefs, letOthersSee, recordOnly: new Set((members ?? []).filter(isOnlyTheRecord).map((m) => String(m.user_id))) },
    liveEnvelope(sourceTripVersion),
  ));
}));

export default router;

/**
 * The review token is stored with a proposal that the whole crew reads, so it
 * must not change with a Safe Return only the caller knows of. What the caller
 * alone is told stays out of it; `crewSummary` still counts the shared ones.
 */
function forCrewToken(key: string, value: unknown): unknown {
  return key === "summary" || key === "safetyImplications" ? undefined : value;
}

/** What the plan of the crew keeps of an opportunity's place. Null: nothing may be added, and the answer has said so. */
async function copyToAdd(res: Response, sc: Parameters<typeof crewCopyOf>[0], placeId: string | null) {
  const copy = await crewCopyOf(sc, placeId);
  if (copy === "closed") sendError(res, "not_found", "No such opportunity in the current portfolio");
  else if (copy === "unread") sendError(res, "degraded_unavailable", "We could not check this place right now. Nothing was added; please try again shortly.");
  else return copy;
  return null;
}
import { canSeePlanItemLocation, gemsUndecided } from "../../../domain/trips/policies/privateAnchorAccess.js"; import { ideaBesides } from "../../../services/hiddenGems/gemPlanItems.js";

/** How often a command that met another one is looked into again. */
const LOOKS = 3;
type SendCommand = (command: Omit<Parameters<typeof executeTripCommand>[1], "type">) => ReturnType<typeof executeTripCommand>;

/**
 * Adds an idea for free time to the plan, once. Whether it is on the plan is asked of the plan, not of the receipts: one
 * that was taken off again is offered again, and can be added again.
 *
 * `there`: the item that is on the plan already and that this person may see. What somebody else holds as a private place
 * is not named to them (lead ruling D-65), and does not keep them from an item of their own beside it (`besides`): a trip
 * holds one live item per source. The key names the last item that was taken off, so a repetition counts once.
 */
async function addIdea(sc: any, idea: { tripId: string; userId: string; experienceId: string; source: string; besides: string; plan: Record<string, unknown> }, send: SendCommand): Promise<
  { there: Record<string, unknown> } | { result: Awaited<ReturnType<SendCommand>> } | "unread"
> {
  const { tripId, userId, experienceId } = idea;
  let result!: Awaited<ReturnType<SendCommand>>;
  for (let look = 0; look < LOOKS; look++) {
    const { data, error } = await sc.from("trip_plan_items").select("*").eq("trip_id", tripId).eq("source_type", "opportunity")
      .in("source_id", [experienceId, idea.source, idea.besides]).order("created_at", { ascending: false }).limit(200);
    if (error) return "unread";
    const items = (data ?? []) as Array<Record<string, any>>, live = items.filter((item) => !item.removed_at);
    if (live.length > 0) {
      const access = await planItemAccessFor(sc, tripId, userId), there = live.find((item) => canSeePlanItemLocation(access, item));
      if (there) return { there };
      if (gemsUndecided(access, live)) return "unread"; // it may be theirs to see
    }
    const source_id = live.some((item) => item.source_id !== idea.besides) ? idea.besides : idea.source, removed = items.find((item) => item.removed_at)?.id;
    const key = `opportunity:accept:${experienceId}${source_id === idea.besides ? `:${userId}` : ""}${removed ? `:after:${removed}` : ""}`;
    result = await send({
      commandId: randomUUID(), tripId, actorUserId: userId, actorRole: "user", payload: { ...idea.plan, source_id },
      idempotencyKey: key.length > 200 ? `opportunity:accept:${createHash("sha256").update(key).digest("hex")}` : key, clientObservedAt: new Date().toISOString(),
    });
    // Another request has put it there meanwhile, or the receipt is of an item that was taken off since: it is looked at once more.
    const met = result.ok ? result.duplicate && (await takenOff(sc, tripId, (result.result as any)?.id)) : result.reason === "TRIP_AUTH_IDEMPOTENCY_KEY_FOREIGN" || result.code === "23505";
    if (!met) break;
  }
  return { result };
}
/** Is this item, of which the kernel gave the receipt, off the plan again? */
async function takenOff(sc: any, tripId: string, id: unknown): Promise<boolean> {
  if (typeof id !== "string") return false;
  const { data } = await sc.from("trip_plan_items").select("removed_at").eq("id", id).eq("trip_id", tripId).maybeSingle();
  return !!data?.removed_at;
}

/** A problem that was noted this long ago is not taken for the one that somebody reports now. */
const SAME_PROBLEM_MS = 60 * 60_000;

/**
 * Notes a problem on the trip, once while it is there. The same one that somebody has noted a short time ago and nobody
 * has solved is that one; `kind` alone would take an emergency for somebody who lost the crew, so its words are compared
 * too. The key names the last one like it: two reports at the same moment are one, and one after it was solved is new.
 * One that is critical is noted for each person who reports it: two people can be in need, and help for one may be under way.
 */
async function noteProblem(sc: any, report: { tripId: string; userId: string; problem: string; now: Date; payload: { kind: string; severity: string; note: string; affected: unknown[] } }, send: SendCommand): Promise<{ ok: true; id: string; duplicate: boolean } | { ok: false; reason: string }> {
  const { tripId, payload } = report, each = payload.severity === "critical";
  for (let look = 1; ; look++) {
    const alike = sc.from("trip_disruptions").select("id, state, declared_at").eq("trip_id", tripId).eq("kind", payload.kind).eq("severity", payload.severity).eq("note", payload.note);
    const { data, error } = await (each ? alike.eq("declared_by", report.userId) : alike)
      .order("declared_at", { ascending: false }).limit(1);
    const latest = error ? null : ((data ?? [])[0] ?? null);
    if (latest?.state === "active" && report.now.getTime() - Date.parse(latest.declared_at) < SAME_PROBLEM_MS) return { ok: true, id: String(latest.id), duplicate: true };
    const own = error || look === LOOKS; // what cannot be read or settled is rather noted twice than not at all
    const r = await send({
      commandId: randomUUID(), tripId, actorUserId: report.userId, actorRole: "user", payload, clientObservedAt: report.now.toISOString(),
      idempotencyKey: `rescue:${report.problem}:${each ? `${report.userId}:` : ""}${own ? randomUUID() : latest?.id ?? "first"}`,
    });
    if (r.ok && !r.duplicate) return { ok: true, id: String((r.result as any)?.id ?? ""), duplicate: false };
    if (!r.ok && r.reason !== "TRIP_AUTH_IDEMPOTENCY_KEY_FOREIGN") return { ok: false, reason: r.reason };
    if (look === LOOKS) return r.ok ? { ok: true, id: String((r.result as any)?.id ?? ""), duplicate: true } : { ok: false, reason: r.reason };
  }
}

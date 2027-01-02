/**
 * Trips spec §11.1 — `TripTodayProjection`, and §11.2's five questions in
 * order: what is happening now, what is next, who is with me, what can I do,
 * has anything changed that requires action.
 *
 * §11.1, verbatim:
 *
 *   TripTodayProjection { tripId stageId nowState currentPlan? nextCommitment?
 *     freeWindows[] crewSummary opportunities[] risks[] unresolvedActions[]
 *     pulseSignals[] generatedAt sourceTripVersion freshness }
 *
 * WHAT EXISTED
 * ============
 * census-trips TR180: "There is no GET /trips/:id/today endpoint"; TR181-TR183:
 * `nowState`, `currentPlan`, `nextCommitment` DERIVED ON THE CLIENT from the
 * fetched plan list (TripPage.tsx "Today / Next Up") — "the shape §11.1 exists
 * to replace, and it cannot be consumed by Compass, Map or Telegraph". This is
 * the server's answer, and it is COMPOSED from the projections §40.2-§40.4
 * built rather than re-deriving any of them:
 *
 *   nowState          the §3.2 phase, from TripHealthProjection
 *   risks[]           the register plus the §17.1 reasons, from the same
 *   freeWindows[]     the §7.3 windows still open now, from TripFreedomProjection
 *   nextCommitment    the next deadline, with its LEAVE-BY from the window
 *                     that ends at it — the one number a traveller needs
 *   crewSummary       counts from the roster, and the crew map's cards when
 *                     its flag is on
 *
 * §22.4 IS CHECKED LIVE HERE
 * ==========================
 * This builder reads `trips.version` FIRST, then consumes two projections
 * generated moments later, and accepts each through `acceptTripProjection`
 * with that version as the canonical one. A command landing in between makes
 * a sub-projection's `sourceTripVersion` exceed it, and the Today projection
 * is then REFUSED with TRIP_PROJECTION_VERSION_AHEAD (retryable) rather than
 * assembled from two states of the trip. census-trips TR416 was W in §40.2
 * because no live consumer supplied a canonical version; this one does.
 *
 * TWO FIELDS HAVE NO PRODUCER, AND SAY SO
 * =======================================
 * `opportunities[]` (no opportunity object exists — TR252/TR253) and
 * `pulseSignals[]` (no Trip Pulse — §16) are three-valued layers in the
 * `no_source` state, exactly as the map projection states its missing
 * layers. A projection with nine fields must not be read as eleven with two
 * empty.
 */
import { logger } from "../../../lib/logger.js";
import { isFlagEnabled, readFlagState } from "../../../lib/featureFlags.js";
import { tripOperationalProjectionsGate, refusalForGate } from "../policies/tripOperationalProjections.js";
import { getCrewMap, CrewMapUnavailableError } from "../services/TripCrewLocationService.js";
import {
  liveEnvelope, acceptTripProjection, TRIP_PROJECTION_SCHEMA_VERSION, type TripProjectionEnvelope,
} from "../contracts/TripProjectionEnvelope.js";
import { buildTripHealthProjection, type TripHealthProjection } from "./TripHealthProjection.js";
import { buildTripFreedomProjection, type TripFreedomProjection } from "./TripFreedomProjection.js";
import { buildTripPulseProjection } from "./TripPulseProjection.js";
import { buildTripOpportunityProjection } from "./TripOpportunityProjection.js";
import { evaluateRiskTriggers, type RiskTrigger } from "../services/TripRiskTriggers.js";
import { decideSensing, type SensingPolicy } from "../policies/tripSensingPolicy.js";
import { looksWeatherSensitive } from "../services/TripSignals.js";
import type { ExecutableTripExperience } from "../services/TripExperienceCompiler.js";
import type { PulseInterpretation } from "../services/TripSignals.js";
import type { PrioritySwitch } from "../services/TripHealth.js";
import { noSource, ok as okLayer, unread, type Layer } from "./TripMapProjection.js";
import type { FreedomWindow } from "../invariants/TripFreedomEngine.js";
import { nextRoutineOccurrence } from "../services/TripRoutineContext.js";
import type { RoutineSummary } from "../invariants/TripRecurrence.js";
import { currentLayover, type PhaseDecision } from "../services/TripOperationalPhase.js"; import { isLayoverRow, isSomebodyElsesLayover } from "../policies/layoverInPlan.js";
import type { HealthReason, TripHealthLevel } from "../services/TripHealth.js";
import { recordTripDecision, persistTripDecision, TRIP_ENGINE_VERSIONS } from "../services/TripDecisionLedger.js";
import { withholdDecidedPlanItems, unreadPlanSources, PLAN_ITEM_PRIVACY_COLUMNS } from "../policies/privateAnchorAccess.js";
import { planItemAccessFor } from "../../../server/trips/privateAnchorShares.js"; import { withPlanTimes } from "../../../server/trips/planItemTimes.js"; import { momentsTold } from "../services/PlanItemTime.js";
import { readTripStageAnchors, chooseTodayStage } from "../services/tripStageAnchors.js"; import { isAcceptedStatus, isEndedMembership, isPendingTripInvite, takesPartInTrip } from "../invariants/tripMembership.js";

const log = logger.child({ mod: "tripTodayProjection" });

/**
 * 2771's attendance vocabulary that counts as "on this plan", lowercased.
 *
 * Deliberately the SAME set `TripImpactState` uses for §9.4's affected
 * participants: two readers of one relation that disagreed about whether MAYBE
 * attends would give one plan two party sizes on one screen. DECLINED and
 * anything unrecognised are out — an unknown state is not a quiet yes.
 */
const ATTENDING_STATES = new Set(["going", "maybe", "interested"]);

export interface TodayCurrentPlan {
  id: string; title: string | null; category: string | null; status: string | null;
  startsAt: string | null; endsAt: string | null; locationName: string | null; /** The session of the viewer's own layover when that is what runs now (census-trips TR425); null for every other plan, and while layovers are switched off. */ layoverSessionId: string | null;
}
export interface TodayNextCommitment {
  id: string; type: string; arriveBy: string; startsAt: string | null; placeId: string | null;
  /**
   * §23 long-stay: true when this is an OCCURRENCE of a standing rule (2797)
   * rather than a `trip_commitments` row. Its `id` is then `rec:<rule>:<date>`
   * and no command will accept it — the surface must offer "skip this one",
   * not "edit this commitment". Kept as a flag rather than a separate field so
   * that a consumer which does not care still gets the right next deadline.
   */
  routine: boolean;
  recurrenceId: string | null;
  label: string | null;
  /** From the §7.3 window that ends at this commitment; null when no window precedes it (or it is in conflict). */
  mustLeaveBy: string | null;
  windowId: string | null;
}
export interface TodayCrewSummary {
  total: number; accepted: number; invited: number;
  /** trip_crew_map_enabled. When false the three counts below are null: not read, not zero. */
  featureEnabled: boolean;
  liveSharing: number | null;
  safeReturnActive: number | null;
  withLocation: number | null;
  detail: string | null;
}
export interface TodayRisk { id: string; likelihood: string; impact: string; status: string }
export const UNRESOLVED_ACTION_KINDS = ["resolve_conflict", "check_on_member", "place_commitment", "review_risk", "regroup"] as const;
export interface TodayUnresolvedAction {
  kind: (typeof UNRESOLVED_ACTION_KINDS)[number];
  subjectIds: string[];
  detail: string;
  severity: "critical" | "normal";
}

export interface TripTodayProjection extends TripProjectionEnvelope {
  tripId: string;
  /** §21.2 ledger record; explain at GET /trips/:id/decisions/:decisionId/explain. */
  decisionId: string;
  stageId: string | null;
  stageReading: string;
  /** The trip's own zone, as the free windows state it ("UTC" when the trip has none): every time here is an instant, and the reader's phone may be in another zone. */
  timezone: string | null;
  nowState: PhaseDecision;
  health: TripHealthLevel;
  healthReasons: HealthReason[];
  currentPlan: TodayCurrentPlan | null;
  nextCommitment: TodayNextCommitment | null;
  /**
   * §23 "Long-stay 45 days" (census-trips TR427) — the routine-aware half. The
   * PATTERN in force, not its expansion: "every weekday at 09:00" said once,
   * with the hours it claims and what is habitually free around it. Null when
   * the rules could not be read, which the freedom projection's
   * `routine.rules` explains; never an empty summary standing in for an
   * unknown one.
   */
  routine: RoutineSummary | null;
  /** How the routine was read: ok / no_source (no 2797 here) / unread. Three different facts that all look like "no routine". */
  routineSource: { status: string; reason: string | null };
  freeWindows: FreedomWindow[];
  crewSummary: TodayCrewSummary;
  /** §13 — the current-or-next window's EXECUTABLE experiences, from the opportunity projection accepted against the same version. */
  opportunities: Layer<ExecutableTripExperience>;
  risks: TodayRisk[];
  /** §8.4 — the four register triggers, each fired or not with its evidence and the spec's mitigation. */
  riskTriggers: RiskTrigger[];
  unresolvedActions: TodayUnresolvedAction[];
  /** §16 — the Trip Pulse projection's kept signals, accepted against the same version. */
  pulseSignals: Layer<PulseInterpretation>;
  /** §17.2 — the priority switch this trip is under and what it suppresses. */
  attention: PrioritySwitch;
  /** §10.3 (TR172): how often a client should sample location right now, and why. */
  sensing: SensingPolicy;
  /**
   * Sources this projection could NOT read but did not refuse over, by table
   * name. Empty is the normal case and it is a claim: every optional read
   * succeeded. A name here says the projection is served on a documented
   * fallback — never that the fallback is the truth.
   */
  unreadSources: string[];
  /** §11.2's five questions, in order, each naming the field that answers it. */
  answers: { now: string; next: string; who: string; canDo: string; changed: string };
  derivedFrom: { healthSourceTripVersion: number | null; freedomSourceTripVersion: number | null };
}

export type TodayProjectionResult =
  | { ok: true; projection: TripTodayProjection }
  | { ok: false; reason: "TRIP_NOT_FOUND" | "TRIP_PROJECTION_UNAVAILABLE" | "FEATURE_DISABLED" | "TRIP_PROJECTION_VERSION_AHEAD" | "TRIP_PROJECTION_SCHEMA_MISMATCH" | "TRIP_PROJECTION_STALE"; message: string };

export const TODAY_ANSWERS = {
  now: "nowState (§3.2 phase, with the clause that produced it) and currentPlan",
  next: "nextCommitment (arriveBy and mustLeaveBy) and the first of freeWindows",
  who: "crewSummary",
  canDo: "freeWindows (what time is free) — opportunities has no producer and says so",
  changed: "health with healthReasons, risks, and unresolvedActions",
} as const;

/**
 * The crew half of `crewSummary`. Its OWN function because it reads
 * `trip_crew_map_enabled` (ON in production): in prerequisitesCore's terms it
 * is a gate boundary, so the crew map's schema belongs to that flag and the
 * Today builder's kernel-era reads do not.
 */
export async function readCrewSummary(sc: any, tripId: string, viewerId: string, memberRows: any[], nowMs: number): Promise<TodayCrewSummary> {
  const crewSummary: TodayCrewSummary = {
    total: memberRows.filter((m) => !isEndedMembership(m) && (!isAcceptedStatus(m) || isPendingTripInvite(m) || takesPartInTrip(m))).length, // a place that ended keeps its row, and a record of the trip is no place on it
    accepted: memberRows.filter(takesPartInTrip).length,
    invited: memberRows.filter((m) => m.status === "invited" || isPendingTripInvite(m)).length,
    featureEnabled: false, liveSharing: null, safeReturnActive: null, withLocation: null, detail: null,
  };
  if (await isFlagEnabled(sc, "trip_crew_map_enabled")) {
    crewSummary.featureEnabled = true;
    try {
      // The builder's own clock, not the wall clock: this summary counts who
      // is live-sharing AS OF `nowMs`, and the crew map decides that with a
      // window on `expires_at`.
      const map = await getCrewMap(sc, tripId, viewerId, nowMs); if (map.onlyTheRecord) return { ...crewSummary, detail: "presence is for who is on the trip now; counts not read" };
      crewSummary.liveSharing = map.members.filter((m) => m.liveShareActive).length;
      crewSummary.safeReturnActive = map.members.filter((m) => m.safeReturnActive).length;
      crewSummary.withLocation = map.members.filter((m) => m.areaLabel !== null).length;
      if (map.checkInsUnreadable) crewSummary.detail = "check-ins unreadable";
    } catch (err) {
      if (!(err instanceof CrewMapUnavailableError)) throw err;
      // The counts stay null — not read, not zero — and the summary says why.
      crewSummary.detail = `crew map unavailable: ${err.table}`;
    }
  } else {
    crewSummary.detail = "trip_crew_map_enabled is off; presence counts not read";
  }
  return crewSummary;
}

export async function buildTripTodayProjection(
  sc: any,
  tripId: string,
  viewerId: string,
  opts: { now?: Date } = {},
): Promise<TodayProjectionResult> {
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();

  const gate = await tripOperationalProjectionsGate(sc);
  if (!gate.enabled) return refusalForGate(gate);

  // 1. The canonical version, FIRST.
  const { data: trip, error: tripErr } = await sc.from("trips").select("id, version, owner_id").eq("id", tripId).maybeSingle();
  if (tripErr) {
    log.warn({ err: tripErr.message, tripId }, "today: trip unreadable");
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "The trip could not be read" };
  }
  if (!trip) return { ok: false, reason: "TRIP_NOT_FOUND", message: "Trip not found" };
  const canonicalVersion: number | null = typeof (trip as any).version === "number" ? (trip as any).version : null;

  // 2. The projections this composes, each accepted against that version.
  const healthBuilt = await buildTripHealthProjection(sc, tripId, viewerId, { now });
  if (!healthBuilt.ok) return healthBuilt.reason === "TRIP_PROJECTION_UNAVAILABLE" ? { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: `Health: ${healthBuilt.message}` } : healthBuilt;
  const health: TripHealthProjection = healthBuilt.projection;
  const hd = acceptTripProjection(health, { acceptedSchemaVersion: TRIP_PROJECTION_SCHEMA_VERSION, canonicalVersion, now: nowMs, metric: "TripHealthProjection" });
  if (!hd.accepted) return { ok: false, reason: hd.reason, message: `Health projection refused: ${hd.message}` };

  const freedomBuilt = await buildTripFreedomProjection(sc, tripId, { now, viewerId });
  if (!freedomBuilt.ok) return freedomBuilt.reason === "TRIP_PROJECTION_UNAVAILABLE" ? { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: `Freedom windows: ${freedomBuilt.message}` } : freedomBuilt;
  const freedom: TripFreedomProjection = freedomBuilt.projection;
  const fd = acceptTripProjection(freedom, { acceptedSchemaVersion: TRIP_PROJECTION_SCHEMA_VERSION, canonicalVersion, now: nowMs, metric: "TripFreedomProjection" });
  if (!fd.accepted) return { ok: false, reason: fd.reason, message: `Freedom projection refused: ${fd.message}` };

  // §16: the pulse composes the same health, so it is passed in rather than rebuilt.
  const pulseBuilt = await buildTripPulseProjection(sc, tripId, viewerId, { now, health });
  let pulseSignals: Layer<PulseInterpretation>;
  let pulseDecisionId: string | null = null;
  if (!pulseBuilt.ok) {
    if (pulseBuilt.reason === "TRIP_PROJECTION_VERSION_AHEAD" || pulseBuilt.reason === "TRIP_PROJECTION_SCHEMA_MISMATCH" || pulseBuilt.reason === "TRIP_PROJECTION_STALE") {
      return { ok: false, reason: pulseBuilt.reason, message: `Pulse projection refused: ${pulseBuilt.message}` };
    }
    pulseSignals = unread(`Trip Pulse unavailable (${pulseBuilt.reason}): ${pulseBuilt.message}`);
  } else {
    const pd = acceptTripProjection(pulseBuilt.projection, { acceptedSchemaVersion: TRIP_PROJECTION_SCHEMA_VERSION, canonicalVersion, now: nowMs, metric: "TripPulseProjection" });
    if (!pd.accepted) return { ok: false, reason: pd.reason, message: `Pulse projection refused: ${pd.message}` };
    pulseSignals = okLayer(pulseBuilt.projection.signals);
    pulseDecisionId = pulseBuilt.projection.decisionId;
  }

  // §13: the opportunity projection composes the same health, freedom and pulse.
  let opportunities: Layer<ExecutableTripExperience>;
  let opportunityDecisionId: string | null = null, reportsUnread = false; // the ideas are then left out, and unreadSources says why
  if (!pulseBuilt.ok) {
    opportunities = unread(`Opportunities need the Trip Pulse, which is unavailable (${pulseBuilt.reason})`);
  } else {
    const oppBuilt = await buildTripOpportunityProjection(sc, tripId, viewerId, { now, health, freedom, pulse: pulseBuilt.projection });
    if (!oppBuilt.ok) {
      if (oppBuilt.reason === "TRIP_PROJECTION_VERSION_AHEAD" || oppBuilt.reason === "TRIP_PROJECTION_SCHEMA_MISMATCH" || oppBuilt.reason === "TRIP_PROJECTION_STALE") {
        return { ok: false, reason: oppBuilt.reason, message: `Opportunity projection refused: ${oppBuilt.message}` };
      }
      opportunities = unread(`Opportunities unavailable (${oppBuilt.reason}): ${oppBuilt.message}`);
    } else {
      const od = acceptTripProjection(oppBuilt.projection, { acceptedSchemaVersion: TRIP_PROJECTION_SCHEMA_VERSION, canonicalVersion, now: nowMs, metric: "TripOpportunityProjection" });
      if (!od.accepted) return { ok: false, reason: od.reason, message: `Opportunity projection refused: ${od.message}` };
      opportunities = okLayer(oppBuilt.projection.windows[0]?.executable ?? []);
      opportunityDecisionId = oppBuilt.projection.decisionId; reportsUnread = oppBuilt.projection.sources.intelSnapshots === "unread";
    }
  }

  // 3. The reads this projection makes itself.
  const { data: stages, error: stErr } = await sc.from("trip_stages").select("id, starts_at, ends_at, sequence").eq("trip_id", tripId);
  if (stErr) {
    log.warn({ err: stErr.message, tripId }, "today: trip_stages unreadable — refusing");
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "The stages could not be read" };
  }
  const stageRows = ((stages ?? []) as any[]);
  // §5.1 trips.current_stage_id (3768, census-trips TR77): the stage the crew
  // STARTED outranks the interval rule. Where 3768 is not applied the read says
  // so and the interval rule decides, as it did before.
  const anchorsRead = await readTripStageAnchors(sc, tripId, null); // no viewer: the pointer only, never the owner's home zone
  if (!anchorsRead.ok) {
    log.warn({ err: anchorsRead.message, tripId }, "today: trip stage pointer unreadable — refusing");
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "The trip's current stage could not be read" };
  }
  const { stage, stageReading } = chooseTodayStage(stageRows, anchorsRead.anchors, nowMs);

  const { data: items, error: iErr } = await sc
    .from("trip_plan_items")
    .select("id, title, category, status, source_type, source_id, starts_at, ends_at, day_date, location_name, creator_id, location_is_private, privacy_scope" satisfies `${string}, ${typeof PLAN_ITEM_PRIVACY_COLUMNS}`)
    .eq("trip_id", tripId)
    .is("removed_at", null);
  if (iErr) {
    log.warn({ err: iErr.message, tripId }, "today: trip_plan_items unreadable — refusing");
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "The plan could not be read" };
  }
  const planAccess = await planItemAccessFor(sc, tripId, viewerId); const ofViewer = ((items ?? []) as any[]).filter((p) => !isSomebodyElsesLayover(p, viewerId)); const visibleItems = withholdDecidedPlanItems(await withPlanTimes(sc, tripId, ofViewer), planAccess); if (!visibleItems) return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "The plan could not be read" }; // census-trips §81: a slot, not a place. TR425: a layover is one person's day, so somebody else's is not in this one; asked of the rows as stored
  const running = currentLayover(ofViewer, viewerId, nowMs), handsOver = running !== null && (await readFlagState(sc, "airport_mode_enabled")) !== "off"; const activeId = handsOver ? running.id : health.phase.evidence.activePlanId; const active = visibleItems.find((p) => p.id === activeId && (!isLayoverRow(p) || p.id === running?.id)) ?? null; // while their own runs, the trip hands over to it, whatever the phase clause says. With layovers switched off there is no page to lead into: it is then a plan like any other. One that ended after the phase was judged is not the current plan
  const currentPlan: TodayCurrentPlan | null = active ? {
    id: String(active.id), title: active.title ?? null, category: active.category ?? null, status: active.status ?? null,
    ...momentsTold(active), locationName: active.location_name ?? null, layoverSessionId: handsOver && typeof active.source_id === "string" ? active.source_id : null,
  } : null;

  const { data: commitments, error: cErr } = await sc
    .from("trip_commitments")
    .select("id, type, starts_at, required_arrival_at, place_id")
    .eq("trip_id", tripId);
  if (cErr) {
    log.warn({ err: cErr.message, tripId }, "today: trip_commitments unreadable — refusing");
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "The commitments could not be read" };
  }
  const upcoming = ((commitments ?? []) as any[])
    .map((c) => ({ c, deadline: Date.parse(c.required_arrival_at ?? c.starts_at ?? "") }))
    .filter((x) => Number.isFinite(x.deadline) && x.deadline > nowMs)
    .sort((a, b) => a.deadline - b.deadline)[0] ?? null;
  // §23 long-stay: the next deadline is the earlier of the next COMMITMENT ROW
  // and the next OCCURRENCE of a standing rule. Asking the rules directly
  // (nextOccurrenceAfter walks forward to the first hit) rather than searching
  // the freedom projection's expansion, because Today wants one answer and the
  // expansion is a whole trip's worth — the bloat this subsystem exists to
  // avoid applies to a read as much as to a write.
  const routineNext = nextRoutineOccurrence(freedom.routine, new Date(nowMs));
  const rowDeadline = upcoming ? upcoming.deadline : Number.POSITIVE_INFINITY;
  const routineDeadline = routineNext ? routineNext.requiredArrivalAt.getTime() : Number.POSITIVE_INFINITY;

  let nextCommitment: TodayNextCommitment | null = null;
  if (routineNext && routineDeadline < rowDeadline) {
    const w = freedom.windows.find((x) => x.beforeCommitmentId === routineNext.id) ?? null;
    nextCommitment = {
      id: routineNext.id, type: routineNext.type, arriveBy: routineNext.requiredArrivalAt.toISOString(),
      startsAt: routineNext.startsAt.toISOString(), placeId: routineNext.placeId,
      routine: true, recurrenceId: routineNext.recurrenceId, label: routineNext.label,
      mustLeaveBy: w ? w.endsAt : null, windowId: w ? w.id : null,
    };
  } else if (upcoming) {
    const w = freedom.windows.find((x) => x.beforeCommitmentId === upcoming.c.id) ?? null;
    nextCommitment = {
      id: String(upcoming.c.id), type: String(upcoming.c.type), arriveBy: new Date(upcoming.deadline).toISOString(),
      startsAt: upcoming.c.starts_at ?? null, placeId: upcoming.c.place_id ?? null,
      routine: false, recurrenceId: null, label: null,
      mustLeaveBy: w ? w.endsAt : null, windowId: w ? w.id : null,
    };
  }

  const { data: members, error: mErr } = await sc.from("trip_members").select("user_id, role, status, permissions").eq("trip_id", tripId);
  if (mErr) {
    log.warn({ err: mErr.message, tripId }, "today: trip_members unreadable — refusing");
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "The crew could not be read" };
  }
  const memberRows = ((members ?? []) as any[]);
  const crewSummary = await readCrewSummary(sc, tripId, viewerId, memberRows, nowMs);

  const { data: riskRows, error: rErr } = await sc.from("trip_risks").select("id, likelihood, impact, status").eq("trip_id", tripId).in("status", ["open", "realised"]);
  if (rErr) {
    log.warn({ err: rErr.message, tripId }, "today: trip_risks unreadable — refusing");
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "The risk register could not be read" };
  }
  const risks: TodayRisk[] = ((riskRows ?? []) as any[]).map((r) => ({ id: String(r.id), likelihood: String(r.likelihood), impact: String(r.impact), status: String(r.status) }));

  // §8.4: the four register triggers over what this projection read, plus the
  // transport segments (2782, under the same gate) for the party-size row.
  const { data: segRows, error: segErr } = await sc.from("trip_transport_segments").select("id, mode, state, planned_departure_at, party_size").eq("trip_id", tripId);
  if (segErr) {
    log.warn({ err: segErr.message, tripId }, "today: trip_transport_segments unreadable — refusing");
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "The transport segments could not be read" };
  }
  // §8.4 (TR144): the tight-arrival mitigation is "move/cancel downstream plan;
  // ALERT AFFECTED PARTICIPANTS", and until now the trigger's participantIds
  // were empty on every input, so the second half named nobody and no alert
  // could be addressed. A commitment is a trip-level obligation: §5.1 gives
  // PLANS a participant relation (trip_plan_participants, 2771) and gives
  // commitments none, so the finest relation a commitment has is the accepted
  // crew — the same set crewSize already counts. An invited or declined member
  // is not on the trip and is not alerted. Naming a finer set for the downstream
  // PLANS is TR150's, which stays W.
  const acceptedCrewIds = memberRows
    .filter(takesPartInTrip)
    .map((m) => String(m.user_id));
  const crewSize = acceptedCrewIds.length || 1; const answering = new Set(memberRows.some((m) => m.user_id === (trip as any).owner_id) ? acceptedCrewIds : [...acceptedCrewIds, String((trip as any).owner_id)]); // an organizer without a row of their own is on the trip

  // §5.1's plan participant relation (`trip_plan_participants`, 2771), used
  // downstream rather than only stored (census-trips TR150). Until now
  // `plans[].partySize` was the literal `null` on every input this projection
  // built, so the trigger's own comment — "attendance count when known (2771),
  // else the crew size" — described a branch nothing could reach, and the
  // weather trigger fired on an outdoor plan naming nobody to tell.
  //
  // GOING and MAYBE both count. §9.4's impact preview already draws the line
  // there (`TripImpactState`), and a member who said MAYBE is someone the rain
  // concerns; DECLINED is not. The two readers use the same vocabulary on
  // purpose — a plan whose party is four in the preview and three here would
  // be two answers to one question.
  //
  // REFUSING IS WRONG HERE and the fallback is not a swallow. An unreadable
  // 2771, or a database that does not have it yet, leaves the plan on the
  // CREW — the set every other part of this projection already uses and the
  // widest honest answer — and says so in `unreadSources`, rather than
  // refusing a whole day's projection over an optional refinement or silently
  // reporting that no one is going.
  const planIds = visibleItems.map((p) => String(p.id));
  const attendanceByPlan = new Map<string, string[]>();
  let attendanceUnread = false;
  if (planIds.length > 0) {
    const { data: attRows, error: attErr } = await sc
      .from("trip_plan_participants")
      .select("plan_id, user_id, attendance_state")
      .in("plan_id", planIds);
    if (attErr) {
      attendanceUnread = true;
      log.warn({ err: attErr.message, tripId }, "today: trip_plan_participants unreadable — plan parties fall back to the crew");
    } else {
      for (const a of ((attRows ?? []) as any[])) {
        if (!ATTENDING_STATES.has(String(a.attendance_state).toLowerCase()) || !answering.has(String(a.user_id))) continue; // an answer outlives the place on the trip
        const list = attendanceByPlan.get(String(a.plan_id)) ?? [];
        list.push(String(a.user_id));
        attendanceByPlan.set(String(a.plan_id), list);
      }
    }
  }
  const riskTriggers = evaluateRiskTriggers({
    now: nowMs,
    // §8.4 (TR146): the arrival estimate is the freedom projection's per-hop
    // estimate (previous departure + travel + prep) and a lodging's desk
    // deadline is its required arrival — the two inputs the late-check-in
    // trigger had no producer for. A commitment with no hop keeps null: no
    // estimate is not "on time".
    commitments: ((commitments ?? []) as any[]).map((c) => {
      const est = freedom.arrivalEstimates.find((a) => a.commitmentId === String(c.id));
      const type = String(c.type ?? "");
      return {
        id: String(c.id), type, startsAt: c.starts_at ?? null, requiredArrivalAt: c.required_arrival_at ?? null,
        estimatedArrivalAt: est?.estimatedArrivalAt ?? null,
        checkInDeadlineAt: type === "lodging" ? (c.required_arrival_at ?? null) : null,
        participantIds: acceptedCrewIds,
      };
    }),
    plans: visibleItems.map((p) => {
      const attending = attendanceByPlan.get(String(p.id)) ?? null;
      return {
        id: String(p.id), title: p.title ?? null, ...momentsTold(p),
        weatherSensitive: looksWeatherSensitive(p.title, p.category === "activity" ? p.location_name : null),
        // A plan with no attendance ROW is not a plan nobody attends: 2771 is
        // written when someone answers, and silence on a crew-wide plan is the
        // trip's default, not a declination. So an absent relation falls back
        // to the crew, and only a plan someone has actually answered on
        // narrows.
        partySize: attending ? attending.length : crewSize,
        participantIds: attending ?? acceptedCrewIds,
      };
    }),
    transport: ((segRows ?? []) as any[]).map((t) => ({ id: String(t.id), mode: String(t.mode ?? ""), state: String(t.state ?? ""), plannedDepartureAt: t.planned_departure_at ?? null, partySize: typeof t.party_size === "number" ? t.party_size : null, capacity: null })),
    signals: pulseSignals.status === "ok" ? pulseSignals.items : [],
    crewSize,
  });

  // 4. What requires action — derived from what this projection already knows.
  const unresolvedActions: TodayUnresolvedAction[] = [];
  for (const c of freedom.conflicts) {
    unresolvedActions.push({ kind: "resolve_conflict", subjectIds: [...c.commitmentIds, ...c.planIds], detail: `${c.kind}: ${c.detail}`, severity: "critical" });
  }
  for (const r of health.reasons) {
    if (r.code === "SAFETY_NEEDS_HELP") unresolvedActions.push({ kind: "check_on_member", subjectIds: r.subjectIds, detail: r.detail, severity: "critical" });
    // §11.3 (2794): an open regroup with someone still expected is the crew's to close — the switch stays flipped until it is.
    if (r.code === "REGROUP_OPEN") unresolvedActions.push({ kind: "regroup", subjectIds: r.subjectIds, detail: r.detail, severity: r.level === "AT_RISK" ? "critical" : "normal" });
    if (r.code === "TRIP_RISK_REALISED" || r.code === "TRIP_RISK_OPEN_HIGH") unresolvedActions.push({ kind: "review_risk", subjectIds: r.subjectIds, detail: r.detail, severity: r.code === "TRIP_RISK_REALISED" ? "critical" : "normal" });
  }
  for (const id of freedom.unplacedCommitmentIds) {
    unresolvedActions.push({ kind: "place_commitment", subjectIds: [id], detail: `commitment ${id} has no start or arrival time and is not on the timeline`, severity: "normal" });
  }

  const envelope = liveEnvelope(canonicalVersion, now);
  const decision = recordTripDecision({
    tripId, type: "today_projection",
    inputs: {
      canonicalVersion, healthDecisionId: health.decisionId, freedomDecisionId: freedom.decisionId, pulseDecisionId, opportunityDecisionId,
      stageId: stage ? String(stage.id) : null, activePlanId: health.phase.evidence.activePlanId,
      nextCommitmentId: nextCommitment?.id ?? null, openWindows: freedom.windows.filter((w) => Date.parse(w.endsAt) > nowMs).length,
      crew: { total: crewSummary.total, featureEnabled: crewSummary.featureEnabled },
    },
    sources: ["trips", "TripHealthProjection", "TripFreedomProjection", "TripPulseProjection", "TripOpportunityProjection", "trip_stages", "trip_transport_segments", "trip_plan_items", "trip_plan_participants", "trip_commitments", "trip_members", "trip_risks"],
    assumptions: ["composed from the health and freedom projections accepted against trips.version read first (§22.4)"],
    constraints: [`accepted sub-projections at version ${canonicalVersion ?? "unknown"}`],
    result: { phase: health.phase.phase, health: health.health, unresolvedActions: unresolvedActions.length, freeWindows: freedom.windows.length, firedTriggers: riskTriggers.filter((t) => t.fired).map((t) => t.kind) },
    confidence: "N/A",
    engineVersions: { TripTodayProjection: TRIP_ENGINE_VERSIONS.TripTodayProjection },
    calculatedAt: envelope.generatedAt, sourceTripVersion: canonicalVersion,
  });
  // §5.3 (2781): kept for 90 days by policy where the deployment can; the projection is served either way.
  void persistTripDecision(sc, decision);

  return {
    ok: true,
    projection: {
      ...envelope,
      tripId,
      decisionId: decision.decisionId,
      stageId: stage ? String(stage.id) : null,
      stageReading,
      timezone: freedom.tripBounds?.timezone ?? null,
      nowState: health.phase,
      health: health.health,
      healthReasons: health.reasons,
      currentPlan,
      nextCommitment,
      routine: freedom.routine.summary,
      routineSource: {
        status: freedom.routine.rules.status,
        reason: freedom.routine.rules.status === "ok" ? null : freedom.routine.rules.reason,
      },
      freeWindows: freedom.windows.filter((w) => Date.parse(w.endsAt) > nowMs),
      crewSummary,
      opportunities,
      risks,
      riskTriggers,
      unresolvedActions,
      pulseSignals,
      attention: health.attention,
      sensing: decideSensing({ phase: health.phase.phase, attentionMode: health.attention.mode, mustLeaveBy: nextCommitment?.mustLeaveBy ?? null, safeReturnActive: crewSummary.safeReturnActive, now: nowMs }),
      unreadSources: [...(attendanceUnread ? ["trip_plan_participants"] : []), ...(reportsUnread ? ["intel_state_snapshots"] : []), ...unreadPlanSources(planAccess, ofViewer)],
      answers: { ...TODAY_ANSWERS },
      derivedFrom: { healthSourceTripVersion: health.sourceTripVersion, freedomSourceTripVersion: freedom.sourceTripVersion },
    },
  };
}

/**
 * Trips spec §7.3 — "Trips queries the Temporal Freedom Engine for gaps
 * between commitments", as ONE builder that the §12.1 `getFreedomWindows`
 * read (`GET /trips/:tripId/freedom-windows`) and Compass's
 * `get_freedom_windows` tool both call. Two consumers, one object, one
 * envelope (§19.1) — the same shape as TripCompassProjection.
 *
 * WHAT IT READS, AND WHAT A FAILED READ DOES
 * =========================================
 *   trips             dates and version — the envelope; refused when unreadable
 *   trip_commitments  the fixed points — refused when unreadable: a window
 *                     computed over "no commitments" is the whole trip, which
 *                     is the most confident wrong answer this file could give
 *   places            coordinates for the travel term — refused when the READ
 *                     fails; a place with no coordinates is a fact (NO_ORIGIN /
 *                     TRAVEL_UNKNOWN), not a failure
 *   trip_members      the participants — refused when unreadable
 *
 * The travel term per hop comes from domain/trips/invariants/TripFeasibilityEngine.ts
 * with the same straight-line provider routes/tripFeasibility.ts uses, so the
 * feasibility verdict and the window between the same two commitments cannot
 * disagree about the travel term. `resolvePlaces` and `intervalToMinutes` are
 * imported from that route module rather than copied; the module registers a
 * router on import, which routes/index.ts does anyway.
 *
 * §21.1 `temporal_conflict_total` is incremented here, at detection, by kind.
 */
import { afterKey, readWhole } from "../../../lib/feedReads.js";
import { logger } from "../../../lib/logger.js";
import { incrementTripMetric } from "../services/tripMetrics.js";
import { tripOperationalProjectionsGate, refusalForGate } from "../policies/tripOperationalProjections.js";
import { resolvePlaces, intervalToMinutes, feasibilityDisclosure } from "../../../routes/tripFeasibility.js";
import { evaluateFeasibility } from "../invariants/TripFeasibilityEngine.js";
import { estimateTravel, type GeoPoint, type TravelAssumption } from "../contracts/TravelTimeProvider.js"; import { withRoutesRequestBudget } from "../contracts/RoutesRequestBudget.js"; import { TRIP_TRAVEL_TIME_PROVIDER } from "../contracts/tripTravelTimeProvider.js";
import { withDepartureAssumptions } from "../services/TripDepartureAssumptions.js";
import { liveEnvelope, type TripProjectionEnvelope } from "../contracts/TripProjectionEnvelope.js";
import { recordTripDecision, persistTripDecision, TRIP_ENGINE_VERSIONS } from "../services/TripDecisionLedger.js";
import type { DerivedEventsReport } from "../events/tripDerivedEvents.js"; // recordDerivedEvents is no longer called from a read (follow-up hotfix 2026-10-24)
import {
  computeFreedomWindows, type EngineCommitment, type FreedomWindow, type HopTravel, type TemporalConflict,
} from "../invariants/TripFreedomEngine.js";
import { buildTripRoutineContext, type TripRoutineContext } from "../services/TripRoutineContext.js";

const log = logger.child({ mod: "tripFreedomProjection" });
/** The BOUND. The departure-time assumption is layered per trip, below. */
const BOUND_PROVIDER = TRIP_TRAVEL_TIME_PROVIDER; // TR128/TR341/TR412: Routes API behind a daily quota + hard budget, straight-line fallback (owner decision 2026-10-04)

export interface TripFreedomProjection extends TripProjectionEnvelope {
  tripId: string;
  /** §21.2: the ledger record this projection was computed as; explain it at GET /trips/:id/decisions/:decisionId/explain. */
  decisionId: string;
  windows: FreedomWindow[];
  /** §4.2: what the engine recorded as domain events for this read (2785), or why nothing was. */
  derivedEvents: DerivedEventsReport;
  conflicts: TemporalConflict[];
  commitmentCount: number;
  /**
   * §23 "Long-stay 45 days" (census-trips TR427): the standing RULES in force
   * and the occurrences this read expanded from them. `routine.rules.status`
   * distinguishes "this traveller has no routine" (ok, empty) from "this
   * deployment has no 2797" (no_source) from "the read failed" (unread) — three
   * facts that all produce an empty list and must never produce one sentence.
   * The occurrences below ARE in `windows`' inputs: a 09:00 class every weekday
   * closes the morning on a long stay, and a freedom window that ignored it
   * would be the confident wrong answer this projection exists not to give.
   */
  routine: TripRoutineContext;
  /** Commitments the windows were computed over: rows PLUS expanded occurrences. Never a row count alone. */
  effectiveCommitmentCount: number;
  unplacedCommitmentIds: string[];
  /** Commitment place ids that resolved to no `places` row. */
  unresolvedPlaceIds: string[];
  participants: string[];
  provider: { id: string; routed: boolean; assumptionsModel: string };
  disclosure: string;
  reading: string;
  /**
   * §8.4 (census-trips TR146): when the traveller is estimated to ARRIVE at
   * each placed commitment — the previous commitment's departure plus the
   * hop's travel term and this commitment's prep — so the late-check-in
   * trigger has a producer. Null travel (no coordinates, no provider) is a
   * null estimate, never "on time". A lower bound like everything here.
   */
  arrivalEstimates: ArrivalEstimate[];
}

export interface ArrivalEstimate {
  commitmentId: string;
  /** ISO, or null when the hop could not be estimated. The BOUND — what conflicts are judged on. */
  estimatedArrivalAt: string | null;
  travelMinutes: number | null;
  /**
   * §14.2 (census-trips TR267): the bound under the departure-time assumption
   * — the route chain's "future-time traffic/transit assumption", stated
   * beside the bound and never folded into it. null when the hop could not
   * be estimated.
   */
  expectedArrivalAt: string | null;
  expectedTravelMinutes: number | null;
  assumption: ArrivalAssumption | null;
  departFrom: string;
}

/** The assumption as the projection carries it: everything but the source refs. */
export type ArrivalAssumption = Pick<TravelAssumption,
  "band" | "factor" | "localHour" | "weekend" | "timezone" | "timezoneAssumed" | "mode" | "transitServiceLikely" | "sourceClass" | "confidence" | "detail">;

export const FREEDOM_READING =
  "§7.3: gaps between commitments, each a LOWER BOUND on free time (window ends when the traveller must leave to make the next commitment against a straight-line travel term). No window is certified without a routed provider. Conflicts are returned beside the windows, never dropped; no override path exists.";

/**
 * The reading, said from the hops actually returned (census-trips §82; verifier
 * finding 6). FREEDOM_READING above is that reading when no hop is routed, word
 * for word. Whatever the hops, the certification cap is stated, because it holds
 * even with routing on: a window is certified only on HIGH-confidence travel
 * terms (TripFreedomEngine), and a Routes API answer is MEDIUM — one number, no
 * spread (the Google Routes adapter).
 */
export function freedomReadingFor(hops: ReadonlyArray<{ routed: boolean; travelMinutes: number | null }>): string {
  const known = hops.filter((h) => h.travelMinutes !== null);
  const routed = known.filter((h) => h.routed).length;
  if (routed === 0) return FREEDOM_READING;
  const term = routed === known.length ? "a routed travel term (Routes API)" : `a routed travel term on ${routed} of ${known.length} hops and a straight-line one elsewhere`;
  return `§7.3: gaps between commitments, each a LOWER BOUND on free time (window ends when the traveller must leave to make the next commitment against ${term}). No window is certified: certification needs HIGH-confidence travel, and a routed answer is MEDIUM (one number, no spread). Conflicts are returned beside the windows, never dropped; no override path exists.`;
}

export type FreedomProjectionResult =
  | { ok: true; projection: TripFreedomProjection }
  | { ok: false; reason: "TRIP_NOT_FOUND" | "TRIP_PROJECTION_UNAVAILABLE" | "FEATURE_DISABLED"; message: string };

interface CommitmentRow {
  id: string; type: string; starts_at: string | null; required_arrival_at: string | null;
  place_id: string | null; lateness_tolerance: string | null; prep_duration: string | null; flexibility: string | null;
}

function dateOrNull(v: string | null | undefined): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** `YYYY-MM-DD` → the first instant of that day (start) or the last (end), UTC. */
function dayBound(iso: string | null, edge: "start" | "end"): Date | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(`${iso}T${edge === "start" ? "00:00:00.000" : "23:59:59.999"}Z`);
  return Number.isFinite(d.getTime()) ? d : null;
}

export async function buildTripFreedomProjection(
  sc: any,
  tripId: string,
  /** `viewerId`: whose read this is — the Routes API spend is charged to their share and the trip's (§82). Absent and no enclosing read: no paid call. */
  opts: { now?: Date; viewerId?: string | null } = {},
): Promise<FreedomProjectionResult> {
  return withRoutesRequestBudget({ userId: opts.viewerId ?? null, tripId }, () => buildFreedomInBudget(sc, tripId, opts));
}

async function buildFreedomInBudget(sc: any, tripId: string, opts: { now?: Date }): Promise<FreedomProjectionResult> {
  const now = opts.now ?? new Date();

  // The capability gate, FIRST — see domain/trips/policies/tripOperationalProjections.ts. Every
  // read below belongs to that flag's closure, not to a caller's.
  const gate = await tripOperationalProjectionsGate(sc);
  if (!gate.enabled) return refusalForGate(gate);

  const { data: trip, error: tripErr } = await sc.from("trips").select("start_date, end_date, owner_id, version, timezone").eq("id", tripId).maybeSingle();
  if (tripErr) {
    log.warn({ err: tripErr.message, tripId }, "freedom: trip unreadable");
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "The trip could not be read" };
  }
  if (!trip) return { ok: false, reason: "TRIP_NOT_FOUND", message: "Trip not found" };
  const t = trip as any;
  const envelope = liveEnvelope(typeof t.version === "number" ? t.version : null, now);
  // §14.2 (TR267): the assumption is stated in the trip's own zone; without one, UTC stands in and the assumption says so.
  const provider = withDepartureAssumptions(BOUND_PROVIDER, typeof t.timezone === "string" ? t.timezone : null);

  const commitmentQuery = () => sc.from("trip_commitments")
    .select("id, type, starts_at, required_arrival_at, place_id, lateness_tolerance, prep_duration, flexibility", { count: "exact" })
    .eq("trip_id", tripId);
  const read = await readWhole<CommitmentRow>(
    (after, size) => afterKey(commitmentQuery().order("id").limit(size), "id", after),
    row => row.id, { first: commitmentQuery },
  );
  if (!read.ok) {
    log.warn({ err: read.error.message, tripId }, "freedom: commitments unreadable — refusing");
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "This trip's commitments could not be read" };
  }
  // Preserve start-time order across database pages, including a deterministic tie for simultaneous starts.
  const commitments = read.value.sort((a, b) =>
    (a.starts_at ? Date.parse(a.starts_at) : Infinity) - (b.starts_at ? Date.parse(b.starts_at) : Infinity)
    || a.id.localeCompare(b.id));

  // §23 long-stay. The range is the TRIP's own, which is what a window is asked
  // about; a trip with no dates gets a fortnight from now rather than an
  // unbounded ask, because the expander refuses an unbounded ask by design and
  // a refusal here would be this file's bug, not the traveller's.
  const routineFrom = dayBound(t.start_date ?? null, "start") ?? now;
  const routineToRaw = dayBound(t.end_date ?? null, "end");
  const routineTo = routineToRaw && routineToRaw.getTime() > routineFrom.getTime()
    ? routineToRaw
    : new Date(routineFrom.getTime() + 14 * 86_400_000);
  const routine = await buildTripRoutineContext(sc, tripId, routineFrom, routineTo);

  const places = await resolvePlaces(sc, [
    ...commitments.map((r) => r.place_id ?? ""),
    ...routine.occurrences.map((o) => o.placeId ?? ""),
  ]);
  if (!places) {
    log.warn({ tripId }, "freedom: places unreadable — refusing");
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "The places these commitments are at could not be read" };
  }
  const pointOf = (id: string | null): GeoPoint | null => (id ? places.coords.get(id) ?? null : null);

  const { data: members, error: mErr } = await sc
    .from("trip_members")
    .select("user_id, status")
    .eq("trip_id", tripId)
    .in("role", ["owner", "co_host", "member", "viewer"]);
  if (mErr) {
    log.warn({ err: mErr.message, tripId }, "freedom: trip_members unreadable — refusing");
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", message: "The crew could not be read" };
  }
  const participants = new Set<string>(t.owner_id ? [String(t.owner_id)] : []);
  for (const m of ((members ?? []) as any[])) if (m.status == null || m.status === "accepted") participants.add(String(m.user_id));

  const engineCommitments: EngineCommitment[] = [
    ...commitments.map((r) => ({
      id: r.id, type: r.type,
      startsAt: dateOrNull(r.starts_at), requiredArrivalAt: dateOrNull(r.required_arrival_at),
      endsAt: null, // 2761: no end column
      place: { placeId: r.place_id ?? null, point: pointOf(r.place_id) },
      flexibility: r.flexibility ?? "flexible",
      prepMinutes: intervalToMinutes(r.prep_duration) ?? 0,
      latenessToleranceMinutes: intervalToMinutes(r.lateness_tolerance) ?? 0, hardConstraints: [], confidence: null, // L57: no constraint column; 2761's 0..1 confidence is not a band and none is invented
    })),
    // The expanded occurrences enter the engine as ordinary commitments —
    // deliberately, because they ARE commitments for the purposes of §7.2 and
    // §7.3, and a second code path for "the recurring kind" is how the two
    // would come to disagree. What they carry that a row does not is an id
    // (`rec:<rule>:<date>`) that no command will accept, which is the model's
    // own statement that an occurrence is computed and not stored.
    ...routine.occurrences.map((o) => ({
      id: o.id, type: o.type,
      startsAt: o.startsAt, requiredArrivalAt: o.requiredArrivalAt,
      endsAt: o.endsAt,
      place: { placeId: o.placeId, point: pointOf(o.placeId) },
      flexibility: o.flexibility,
      prepMinutes: o.prepMinutes,
      latenessToleranceMinutes: o.latenessToleranceMinutes, hardConstraints: [], confidence: null,
    })),
  ];

  // The travel term per hop, from the feasibility engine, in the engine's
  // own order (by deadline). One hop per adjacent placed pair.
  const placed = engineCommitments
    .filter((c) => (c.requiredArrivalAt ?? c.startsAt) !== null)
    .sort((a, b) => (a.requiredArrivalAt ?? a.startsAt)!.getTime() - (b.requiredArrivalAt ?? b.startsAt)!.getTime());
  const hops: HopTravel[] = [];
  const arrivalEstimates: ArrivalEstimate[] = [];
  for (let i = 1; i < placed.length; i += 1) {
    const prev = placed[i - 1]!; const next = placed[i]!;
    const departFrom = prev.endsAt ?? prev.startsAt ?? prev.requiredArrivalAt!;
    const travel = await estimateTravel(provider, { from: prev.place.point, to: next.place.point, departAt: departFrom }, now);
    const r = evaluateFeasibility({ departFrom, fromPlace: prev.place.point }, {
      toPlace: next.place.point, requiredArrivalAt: next.requiredArrivalAt, startsAt: next.startsAt,
      prepMinutes: next.prepMinutes, latenessToleranceMinutes: next.latenessToleranceMinutes,
    }, travel);
    hops.push({ travelMinutes: r.travelMinutes, confidence: r.confidence, routed: r.routed, unknownReason: r.unknownReason });
    // §14.2 (TR267): the assumption rides beside the bound. estimatedArrivalAt
    // is the bound (what the windows and conflicts above are judged on);
    // expectedArrivalAt is the bound under the departure-time assumption, and
    // the assumption says which band and why. Never below the bound.
    const assumption = travel.kind === "estimate" ? (travel.assumption ?? null) : null;
    const expectedTravel = travel.kind === "estimate" && typeof travel.expectedMinutes === "number" && r.travelMinutes !== null
      ? Math.max(r.travelMinutes, travel.expectedMinutes)
      : null;
    arrivalEstimates.push({
      commitmentId: next.id,
      estimatedArrivalAt: r.travelMinutes === null ? null : new Date(departFrom.getTime() + (r.travelMinutes + next.prepMinutes) * 60_000).toISOString(),
      travelMinutes: r.travelMinutes,
      expectedArrivalAt: expectedTravel === null ? null : new Date(departFrom.getTime() + (expectedTravel + next.prepMinutes) * 60_000).toISOString(),
      expectedTravelMinutes: expectedTravel,
      assumption: assumption ? {
        band: assumption.band, factor: assumption.factor, localHour: assumption.localHour, weekend: assumption.weekend,
        timezone: assumption.timezone, timezoneAssumed: assumption.timezoneAssumed, mode: assumption.mode,
        transitServiceLikely: assumption.transitServiceLikely, sourceClass: assumption.sourceClass, confidence: assumption.confidence, detail: assumption.detail,
      } : null,
      departFrom: departFrom.toISOString(),
    });
  }

  const result = computeFreedomWindows({
    commitments: engineCommitments, hops, participants: [...participants],
    tripStart: dayBound(t.start_date ?? null, "start"), tripEnd: dayBound(t.end_date ?? null, "end"),
  });
  for (const c of result.conflicts) incrementTripMetric("temporal_conflict_total", { kind: c.kind });

  // §4.2: the engine's judgement (commitment_at_risk per conflicting
  // commitment, free_window_created per window) is SERVED here, not recorded:
  // a kernel command appends at the next trips.version, and a read must not
  // move the version a client edits against (follow-up hotfix 2026-10-24).
  // recordDerivedEvents is kept for an engine that runs outside a read.
  const derivedEvents = derivedEventsNotIssuedFromARead(); // follow-up hotfix 2026-10-24: a read never issues recordDerivedEvents — a GET must not move trips.version (tripDerivedEvents.ts READ_PATH_NOT_ISSUED)

  // §21.2: ids, versions and counts — never a coordinate or a name.
  const decision = recordTripDecision({
    tripId, type: "freedom_windows",
    inputs: {
      sourceTripVersion: envelope.sourceTripVersion,
      commitmentIds: placed.map((c) => c.id),
      hopTravelMinutes: hops.map((h) => h.travelMinutes),
      unresolvedPlaceIds: places.unresolved,
      participants: participants.size,
      tripDates: { start: t.start_date ?? null, end: t.end_date ?? null },
    },
    sources: routine.rules.status === "ok"
      ? ["trips", "trip_commitments", "trip_commitment_recurrences", "places", "trip_members"]
      : ["trips", "trip_commitments", "places", "trip_members"],
    assumptions: [
      "a commitment has no end column (2761); a window begins at the commitment's start, never before its latest allowed arrival",
      routine.rules.status === "ok"
        ? `${routine.occurrences.length} of the fixed points are expanded recurrence occurrences (2797), computed for this range and not stored`
        : `recurring commitments were not read (${routine.rules.reason}); any standing routine is NOT reflected in these windows`,
      `travel term per hop from ${provider.id}: ${hops.filter((h) => h.routed).length} of ${hops.length} routed (MEDIUM), the rest its fastest-mode straight-line LOWER BOUND at the feasibility percentile; ${result.windows.filter((w) => w.certified).length} window(s) certified`,
      `expected arrival applies ${provider.assumptionsModel}'s factor over the bound (§14.2); the bound alone is what windows and conflicts are judged on`,
    ],
    constraints: [...new Set(result.windows.flatMap((w) => w.hardConstraints.map((h) => h.kind)))],
    result: { windows: result.windows.length, conflicts: result.conflicts.map((c) => c.kind), unplaced: result.unplacedCommitmentIds.length },
    confidence: result.windows.reduce<"HIGH" | "MEDIUM" | "LOW" | "INSUFFICIENT">((worst, w) => {
      const order = ["INSUFFICIENT", "LOW", "MEDIUM", "HIGH"]; return order.indexOf(w.confidence) < order.indexOf(worst) ? w.confidence : worst;
    }, "HIGH"),
    engineVersions: { TripFreedomEngine: TRIP_ENGINE_VERSIONS.TripFreedomEngine, TripFeasibilityEngine: TRIP_ENGINE_VERSIONS.TripFeasibilityEngine, TravelTimeProvider: TRIP_ENGINE_VERSIONS.TravelTimeProvider, TripDepartureAssumptions: TRIP_ENGINE_VERSIONS.TripDepartureAssumptions },
    calculatedAt: envelope.generatedAt, sourceTripVersion: envelope.sourceTripVersion,
  });
  // §5.3 (2781): kept for 90 days by policy where the deployment can; the projection is served either way.
  void persistTripDecision(sc, decision);

  return {
    ok: true,
    projection: {
      ...envelope,
      tripId,
      decisionId: decision.decisionId,
      windows: result.windows,
      conflicts: result.conflicts,
      derivedEvents,
      commitmentCount: commitments.length,
      routine,
      effectiveCommitmentCount: engineCommitments.length,
      unplacedCommitmentIds: result.unplacedCommitmentIds,
      unresolvedPlaceIds: places.unresolved,
      participants: [...participants],
      provider: { id: provider.id, routed: provider.routed, assumptionsModel: provider.assumptionsModel },
      disclosure: feasibilityDisclosure(hops),
      reading: freedomReadingFor(hops),
      arrivalEstimates,
    },
  };
}
import { derivedEventsNotIssuedFromARead } from "../events/tripDerivedEvents.js"; // follow-up hotfix 2026-10-24; at the foot so no cited line moves

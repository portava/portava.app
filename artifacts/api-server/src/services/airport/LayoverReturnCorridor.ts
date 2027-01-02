/**
 * The layover surface's RETURN-CORRIDOR question — census-layover L60, L68,
 * L69, L70, L71, L72, L282.
 *
 * ── WHAT THIS IS THE MISSING HALF OF ─────────────────────────────────────────
 * `lib/providers/routeCorridorProvider.ts` defines the route-shape port and
 * `lib/providers/returnRouteRisk.ts` turns a corridor into risk terms. Both
 * were complete and neither was called by anything a traveller's request
 * reaches, which on this census's precedent (L276) is NOT BUILT however good
 * the module is. `LayoverSafetyEngine.returnRiskAdjustedAdvice` is the
 * consumer. This file is the step between: it ASKS.
 *
 * ── IT ASKS FOR BOTH DIRECTIONS, AT TWO DIFFERENT INSTANTS (L60 + L72) ───────
 * `LayoverSafetyEngine` models the ride back as `travelTimeMin * 2` — symmetric
 * and time-independent, which is two wrong assumptions in one expression. The
 * correction is not a better multiplier; it is a SECOND QUERY, in the other
 * direction, for the moment the traveller must set off back.
 * `bothDirections` is that query and this file supplies the two instants.
 *
 * `returnDepartAt` is an INPUT here and never a derivation. It is the moment
 * the traveller must leave the candidate to make their deadline — a fact the
 * certified envelope already holds — not `outboundDepartAt + outbound`, which
 * would make the return corridor a function of the outbound one and quietly
 * restore the symmetry the whole exercise exists to remove.
 *
 * ── IT REFUSES A SYMMETRIC ANSWER EVEN IF A PROVIDER GIVES ONE ───────────────
 * `corridorsWereEvaluatedIndependently` exists as a diagnostic for exactly this
 * and is asked here rather than trusted: if the two corridors came back stamped
 * with the SAME departure instant, the provider answered one question twice and
 * the pair is `travelTimeMin * 2` wearing a bidirectional shape. That is
 * refused as `PROVIDER_MALFORMED` rather than assessed, because a risk term
 * read off it would be a measurement of the outbound trip presented as a
 * statement about the way home.
 *
 * ── IT SPENDS NOTHING AND ENABLES NOTHING ────────────────────────────────────
 * `LAYOVER_RETURN_CORRIDOR_PROVIDER` is a module constant for the same reason
 * `LAYOVER_TRAVEL_TIME_PROVIDER` is: wiring belongs in code and under review.
 * The provider it names refuses unless BOTH `LAYOVER_ROUTED_CORRIDOR_ENABLED`
 * is affirmative AND `GOOGLE_MAPS_API_KEY` is present, with the enablement gate
 * asked FIRST and both asked before any request is built — so on every
 * deployment this file's answer is a named refusal and no request is made.
 * `bothDirections` makes TWO billable calls per candidate when it is enabled,
 * against a vendor with no spend ceiling anywhere in this repository. Turning
 * it on is an owner's purchase decision; this file neither defaults it on nor
 * describes it as a deployment step.
 */
import {
  assessBidirectionalReturnRisk,
  corridorsWereEvaluatedIndependently,
  type ReturnRiskPolicy,
} from "../../lib/providers/returnRouteRisk.js";
import { googleRoutesCorridorProvider } from "../../lib/providers/googleRoutesCorridorProvider.js";
import { describeCorridorRefusal } from "../../lib/providers/corridorTravelTimeAdapter.js";
import type {
  BidirectionalQuery,
  BidirectionalResult,
  GeoPoint,
  RouteCorridorProvider,
} from "../../lib/providers/routeCorridorProvider.js";
import type { ProviderRefusalReason } from "../../lib/providers/providerRefusal.js";
import type { ReturnCorridorRisk } from "./LayoverSafetyEngine.js";

/**
 * The corridor provider the layover surface asks. A module constant, NOT an
 * environment lookup — see the header. Refuses on every call today.
 */
export const LAYOVER_RETURN_CORRIDOR_PROVIDER: RouteCorridorProvider = googleRoutesCorridorProvider;

/** Re-exported so a layover consumer names the port through the surface that
 *  asks it, rather than reaching into `lib/providers` for a type. */
export type { RouteCorridorProvider };

/**
 * The answer, as a risk OR as a named absence — never as a silent `null` that a
 * consumer could read as "no risk".
 *
 * Both fields are always present and exactly one of them is populated. A
 * consumer that only looks at `risk` gets the absence as `null` and, because
 * `returnRiskAdjustedAdvice` treats `null` as the identity, changes nothing —
 * which is the correct behaviour for an absent measurement and is why the
 * refusal is carried BESIDE it rather than instead of it.
 */
export interface ReturnCorridorOutcome {
  risk: ReturnCorridorRisk | null;
  /** The refusal's own reason, for an operator to branch on. */
  reason: ProviderRefusalReason | "NO_ROUTES" | null;
  /** One operator-facing line. Never shown to a traveller, never a key value. */
  detail: string | null; /** lane B1-R1 (L60/L65): BOTH measured legs — each at its own instant, its traffic-aware figure, its free-flow bound, and whether it is a forecast — whenever both directions answered and were judged. Absent otherwise. */ legs?: RoutedLegs | null;
}

export interface LayoverReturnCorridorQuery {
  /** The airport the traveller must get back to. */
  airport: GeoPoint | null;
  /** The place they are considering going to. */
  candidate: GeoPoint | null;
  /** When they would leave the airport. */
  outboundDepartAt: Date;
  /**
   * L72 — when they must set off BACK. An input, not a derivation: the
   * certified envelope already knows this moment, and computing it from the
   * outbound leg is the symmetry assumption this module exists to remove.
   */
  returnDepartAt: Date;
  mode?: BidirectionalQuery["mode"];
}

/**
 * Ask for the round trip and judge the RETURN half.
 *
 * The outbound is deliberately not judged: a fragile outbound corridor costs a
 * traveller an afternoon, a fragile return corridor costs them a flight, and
 * folding both into one signal lets the cheap direction dilute the expensive
 * one. `returnRouteRisk.ts` makes the same argument about the same asymmetry.
 *
 * `nowMs` is an ARGUMENT and this module reads no clock: staleness is decided
 * against the caller's single reading, so a request cannot compare a corridor's
 * expiry with a different moment from the one its deadline was measured
 * against (src/test/splitClockGuard.test.ts).
 */
export async function layoverReturnRisk(
  q: LayoverReturnCorridorQuery,
  nowMs: number,
  provider: RouteCorridorProvider = LAYOVER_RETURN_CORRIDOR_PROVIDER,
  policy?: ReturnRiskPolicy,
): Promise<ReturnCorridorOutcome> {
  // A provider that does not compute routes cannot answer this, and a corridor
  // synthesised from anything else would carry one route and no transfer
  // points — which L68/L69 would read as a MEASURED fragile corridor about a
  // corridor nobody looked at. Asked first, exactly as `landsideLeg` does.
  if (!provider.routed) {
    return {
      risk: null,
      reason: "PROVIDER_UNBOUND",
      detail: `${provider.id} does not compute routes, so no return corridor can be assessed`,
    };
  }

  // THE CATCH IS REACHABLE HERE, unlike the one `LayoverEnvelope.bandCandidate`
  // deliberately does without. That path goes through `estimateTravel`, which
  // already turns a throwing provider into `PROVIDER_UNAVAILABLE`; the corridor
  // port has no such wrapper, so an adapter that rejects would otherwise
  // propagate out of a traveller's request. A failure to reach the provider is
  // an ABSENCE of a risk term, never an absent risk and never an error page.
  let result: BidirectionalResult;
  try {
    result = await provider.bidirectional({
      airport: q.airport,
      candidate: q.candidate,
      outboundDepartAt: q.outboundDepartAt,
      returnDepartAt: q.returnDepartAt,
      mode: q.mode,
    });
  } catch (e) {
    return {
      risk: null,
      reason: "PROVIDER_UNAVAILABLE",
      detail: `${provider.id} threw: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`,
    };
  }
  if (!result.ok) {
    return { risk: null, reason: result.reason, detail: describeCorridorRefusal(result) };
  }

  // See "IT REFUSES A SYMMETRIC ANSWER" in the header.
  if (!corridorsWereEvaluatedIndependently(result.value)) {
    return {
      risk: null,
      reason: "PROVIDER_MALFORMED",
      detail:
        `${provider.id}: the outbound and return corridors are both stamped ` +
        `${result.value.outbound.departAt}, so the way back was not evaluated at its own instant. ` +
        `That is the travelTimeMin * 2 model in a bidirectional shape (L60, L72) and is not assessed.`,
    };
  }

  const assessment = assessBidirectionalReturnRisk(result.value, nowMs, policy);
  if (assessment === null) {
    // `returnRiskFacts` answers null only for a corridor with no routes. An
    // empty corridor is not a fragile corridor and is not a zero-minute way
    // back; it is the absence of an answer, and it is named as one.
    return {
      risk: null,
      reason: "NO_ROUTES",
      detail: `${provider.id}: the return corridor carried no routes, so there is nothing to judge`,
    };
  }
  return { risk: assessment, reason: null, detail: null, legs: routedLegsOf(result.value, q) };
}

// ═══════════════════════════════════════════════════════════════════════════
// LAYOVER 165, lane B1-R1 — the two legs as NUMBERS, not only as a risk.
//
// Appended at the TAIL so every cited line above keeps its number.
//
// `layoverReturnRisk` already asked both directions at their own instants and
// judged the way back (L68–L71, L282). What it threw away was the time each leg
// takes — and §8's feasibility formula needs exactly those two terms:
// `outbound_arrival + minimum_experience_duration + conservative_return_duration
// <= hard_return_by`. `routedLegsOf` reads them off the SAME corridors the risk
// was judged on, so the term and the judgement cannot come from two answers.
//
// `forecast` is the line between a measurement for the return INSTANT and a
// figure that merely exists. A DRIVE corridor is a forecast only when Google
// answered it traffic-aware (`sourceClass: "LIVE"`); a TRAFFIC_UNAWARE fallback
// is free-flow, and free-flow is never presented as the traffic at 18:40. A
// walk takes what it takes at any hour, and a transit corridor is the timetable
// FOR the instant asked, so both are forecasts of their own kind.
// ═══════════════════════════════════════════════════════════════════════════
import type { RouteCorridor, RouteOption, TravelMode, BidirectionalCorridor } from "../../lib/providers/routeCorridorProvider.js";
import { corridorConfidence, routeInterruptibility } from "../../lib/providers/routeCorridorProvider.js";
import type { TravelConfidence } from "../../lib/travelEstimate.js"; import { layoverRouteSubjectRef } from "../../lib/layoverRouteSubjectRef.js";

/** One measured direction. */
export interface RoutedLeg { geometry?: import('../../lib/providers/providerMapGeometry.js').ProviderRouteGeometry | null;
  /** The instant this leg was asked FOR (ISO). */
  departAt: string;
  /** The best route's own duration — traffic-aware for a DRIVE forecast — never below its free-flow bound. */
  minutes: number;
  /** The best route's free-flow figure (sum of its legs' static durations), or null when it reported no leg. */
  freeFlowMinutes: number | null;
  /** TRUE when `minutes` is a statement about `departAt` (see the block header). */
  forecast: boolean;
  confidence: TravelConfidence;
  /** Routes offered, and how many of them fail independently (L68). */
  offeredRoutes: number;
  independentRoutes: number;
  /** The best route: its changes of conveyance (L71) and whether it can be left part-way (L70). */
  transferCount: number;
  interruptibility: string;
  /** The best route's conveyances, in order: what a traveller follows back. `endsAt` is the estimated INSTANT the leg ends for a traveller who sets off at `departAt`, or null where that is not known (legEndsOf, at the foot). Never a stop. */
  conveyances: Array<{ mode: TravelMode; minutes: number; interruptibility: string; endsAt: string | null }>; routeSubjectRef?: string | null; /** L259: opaque directional dependency from this measured corridor. */
}

export interface RoutedLegs {
  /** The mode that was ASKED for (the evaluator picks walk or drive per candidate). */
  mode: TravelMode | "unspecified";
  outbound: RoutedLeg;
  returnLeg: RoutedLeg;
  /** When the earlier of the two answers stops being a statement about now. */
  expiresAt: string;
  sourceRefs: string[];
}

function freeFlowOf(route: RouteOption): number | null {
  if (route.legs.length === 0) return null;
  let total = 0;
  for (const l of route.legs) {
    if (!Number.isFinite(l.minutes) || l.minutes < 0) return null;
    total += l.minutes;
  }
  return total;
}

function isForecast(c: RouteCorridor, asked: TravelMode | undefined): boolean {
  if (c.sourceRefs.some((r) => r.includes(":fallback:FALLBACK_TRAFFIC_UNAWARE"))) return false;
  const mode = asked ?? "drive";
  if (mode === "drive" || mode === "unknown") return c.sourceClass === "LIVE";
  return true;
}

/** One direction as a measured leg (exported so the evaluator reads an outbound it asked for on its own the same way). */
export function routedLegOf(c: RouteCorridor, asked: TravelMode | undefined): RoutedLeg {
  const best = c.routes[0]!; const legEnds = legEndsOf(c, asked);
  const freeFlow = freeFlowOf(best);
  return {
    departAt: c.departAt, routeSubjectRef: layoverRouteSubjectRef(c.from, c.to, asked),
    minutes: Math.max(best.totalMinutes, freeFlow ?? 0), ...(best.geometry ? { geometry: best.geometry } : {}),
    freeFlowMinutes: freeFlow,
    forecast: isForecast(c, asked),
    confidence: corridorConfidence(c),
    offeredRoutes: c.routes.length,
    independentRoutes: c.independentRouteCount,
    transferCount: best.transferCount,
    interruptibility: routeInterruptibility(best.legs),
    conveyances: best.legs.map((l, i) => ({ mode: l.mode, minutes: l.minutes, interruptibility: l.interruptibility, endsAt: legEnds[i] ?? null })),
  };
}

/** Both legs, read off the corridors the risk was judged on. Null when either direction carried no route. */
export function routedLegsOf(c: BidirectionalCorridor, q: Pick<LayoverReturnCorridorQuery, "mode">): RoutedLegs | null {
  if (c.outbound.routes.length === 0 || c.returnLeg.routes.length === 0) return null;
  const expiries = [Date.parse(c.outbound.expiresAt), Date.parse(c.returnLeg.expiresAt)].filter(Number.isFinite);
  return {
    mode: q.mode ?? "unspecified",
    outbound: routedLegOf(c.outbound, q.mode),
    returnLeg: routedLegOf(c.returnLeg, q.mode),
    expiresAt: new Date(expiries.length === 2 ? Math.min(...expiries) : 0).toISOString(),
    sourceRefs: [...new Set([...c.outbound.sourceRefs, ...c.returnLeg.sourceRefs])],
  };
}

/**
 * When each leg of the best route ends (ISO), or null where nobody knows.
 *
 * `endsAt` used to carry the leg's `transferPointId`: a stop's name in a field
 * whose name says time, which the app printed as "there at —". No consumer reads
 * the stop, so it is no longer sent; the corridor keeps it for L68.
 *
 * A clock here is something a traveller may plan a flight around, so it is
 * stated only when departure plus minutes leaves nothing out:
 *   - the corridor is a forecast for its instant. Free-flow is not the traffic;
 *   - every leg is a walk or a drive that can be left part-way. A train, a bus
 *     or a ferry (a `committed` drive) leaves when it leaves, the adapter asks
 *     for no stop times, and the wait before it is in none of these numbers;
 *   - the LAST leg ends when the route does, by the route's own duration. The
 *     legs are free-flow, so their sum would be too early in traffic;
 *   - an EARLIER leg ends at the sum up to it only when the legs account for
 *     the whole duration. Otherwise the rest (traffic, or a wait at the change)
 *     falls somewhere nobody measured.
 *
 * The clock starts at `departAt`, or at `observedAt` when `departAt` had already
 * passed: the provider then priced the moment it answered (routeCorridorProvider).
 *
 * null, never a missing key: the app drops a whole route whose `endsAt` is
 * neither null nor a string.
 */
function legEndsOf(c: RouteCorridor, asked: TravelMode | undefined): Array<string | null> {
  const { legs, totalMinutes } = c.routes[0]!;
  const legMinutes = freeFlowOf(c.routes[0]!);
  const setsOff = Math.max(Date.parse(c.departAt), Date.parse(c.observedAt));
  const ownPace = legs.every((l) => (l.mode === "walk" || l.mode === "drive") && l.interruptibility === "interruptible");
  if (!isForecast(c, asked) || !ownPace || legMinutes === null || !Number.isFinite(setsOff + totalMinutes)) return legs.map(() => null);
  let sinceSetOff = 0;
  return legs.map((l, i) => {
    sinceSetOff += l.minutes;
    if (i === legs.length - 1) return new Date(setsOff + Math.max(totalMinutes, legMinutes) * 60_000).toISOString();
    return legMinutes >= totalMinutes ? new Date(setsOff + sinceSetOff * 60_000).toISOString() : null;
  });
}

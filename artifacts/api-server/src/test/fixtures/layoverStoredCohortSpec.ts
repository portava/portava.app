/**
 * The FIXED synthetic cohort for the stored-decision replay (layover-certification
 * R-2, census-layover L241's historical half). Synthetic travellers only.
 *
 * Every id is derived from a stable key, every instant is a constant, and no
 * value depends on the wall clock, so two generations on two empty databases
 * store byte-identical rows (the frozen cohort's sha256 says so).
 *
 * EACH SESSION IS A TIMELINE. A step is one decision the application would
 * make at `nowMs` from the facts as they were then; a step that changes a
 * session field is a disruption, and the writer updates the session row first,
 * exactly as an edit does before recertifying. The cases below are the
 * handoff's list, each mapped to the input the engine actually reads:
 *
 *   shortened departure        session.departureTime earlier          S03
 *   late arrival               session.arrivalTime later              S02
 *   changed terminal           session.{arrival,departure}TerminalId  S04 (timing evidence is terminal-scoped)
 *   baggage uncertainty        constraints.baggageMode UNKNOWN        S05
 *   immigration uncertainty    entry unresolved; live immigration     S06
 *   traffic delay              liveConditions.groundTransportExtraMin S07
 *   connection protection      clock past the hard return; boarding   S01, S03, S12
 *   overnight local date       cutoff after local midnight            S08
 *   DST spring / fall          America/New_York 2026-03-08 / 11-01    S09, S10
 *   stale evidence             timing evidence at/after its expiry;   S11
 *                              live conditions past their expiry
 *   exact cutoffs              clock exactly at RETURN_SOON, at the   S12
 *                              hard return, at arrival, at the cutoff
 *
 * The `previousWriter` sessions are written by the PREVIOUS engine's own build
 * (its `persistDecision`, its `certifySessionFeasibility`), from facts its input
 * contract can hold, so the cohort holds genuinely historical rows.
 */
import { createHash } from "node:crypto";
import type { FeasibilityAirport } from "../../services/airport/LayoverFeasibility.js";
import type { TimingEvidence } from "../../services/airport/layoverTimingEvidence.js";

export const COHORT_SPEC_VERSION = "2026-12-17.1";

/** UUID-shaped, stable: sha256 of the key, version nibble 4, variant 8. */
export function stableUuid(key: string): string {
  const h = createHash("sha256").update(`layover-stored-cohort|${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** 2026-10-01T02:00:00Z — the decision-diff corpus's epoch (10:00 Taipei). */
export const E = Date.UTC(2026, 9, 1, 2, 0, 0);
const MIN = 60_000;
const at = (base: number, min: number) => new Date(base + min * MIN).toISOString();

/** The engine's own constant (LayoverSafetyEngine RETURN_SOON_LEAD_MIN), restated so the spec reads no engine. */
export const RETURN_SOON_LEAD_MIN = 30;
/**
 * S01/S12's hard return: a 6h international layover at the generic TPE profile
 * departing at E+360 returns by E+178 (the decision-diff corpus pins it: s06).
 * The generator checks the stored value against this, so a drift is loud.
 */
export const S12_HARD_RETURN_MS = E + 178 * MIN;

export const GENERIC_TPE: FeasibilityAirport = {
  id: null, iataCode: "TPE", timezone: "Asia/Taipei", verified: false,
  domesticBufferMin: 60, internationalBufferMin: 120, immigrationExtraMin: 30, checkedBagsExtraMin: 15, trafficExtraMin: 20,
};
export const GENERIC_HND: FeasibilityAirport = { ...GENERIC_TPE, iataCode: "HND", timezone: "Asia/Tokyo" };
export const GENERIC_JFK: FeasibilityAirport = { ...GENERIC_TPE, iataCode: "JFK", timezone: "America/New_York" };

/** Anonymous synthetic stage samples, terminal-scoped (T1 → T1), official source. */
export function sinTimingEvidence(observedAtMs: number, expiresAtMs: number): TimingEvidence {
  const ramp = (from: number) => Array.from({ length: 20 }, (_, i) => from + i);
  return {
    factId: stableUuid("timing-fact-sin"),
    sourceKind: "official_airport",
    observedAt: new Date(observedAtMs).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    confidence: "MEDIUM",
    sourceRefs: ["https://example.test/synthetic-stage-samples"],
    context: { flightType: "international", immigrationRequired: true, checkedBags: false, arrivalTerminalId: "T1", departureTerminalId: "T1" },
    stages: [
      { stage: "deplane", samplesMinutes: ramp(8) },
      { stage: "arrival_immigration", samplesMinutes: ramp(25) },
      { stage: "airport_exit", samplesMinutes: ramp(10) },
      { stage: "security_reentry", samplesMinutes: ramp(40) },
    ],
    journeys: [],
  } as TimingEvidence;
}
const SIN_PROFILE = (evidence: TimingEvidence | null): FeasibilityAirport => ({
  id: stableUuid("airport-sin"), iataCode: "SIN", timezone: "Asia/Singapore", verified: false,
  domesticBufferMin: 60, internationalBufferMin: 120, immigrationExtraMin: 30, checkedBagsExtraMin: 15, trafficExtraMin: 20,
  ...(evidence ? { timingEvidence: evidence } : {}),
} as FeasibilityAirport);

const PERMITTED = { state: "permitted", status: "visa_free", corridor: { passportCountry: "US", destinationCountry: "TW" } } as const;
const PERMITTED_JP = { ...PERMITTED, corridor: { passportCountry: "US", destinationCountry: "JP" } } as const;
const PERMITTED_US = { ...PERMITTED, corridor: { passportCountry: "GB", destinationCountry: "US" } } as const;
const PERMITTED_SG = { ...PERMITTED, corridor: { passportCountry: "US", destinationCountry: "SG" } } as const;
const UNRESOLVED = { state: "unresolved", reason: "no_data_for_corridor" } as const;
const REFUSED = { state: "refused", status: "visa_required", corridor: { passportCountry: "XX", destinationCountry: "TW" } } as const;

export interface SessionFacts {
  arrivalTime: string;
  departureTime: string;
  boardingTime: string | null;
  flightType: "domestic" | "international";
  immigrationRequired: boolean;
  checkedBags: boolean;
  wantsToLeave: boolean;
  arrivalTerminalId?: string | null;
  departureTerminalId?: string | null;
}

export interface CohortStep {
  /** What this decision stands for, in the matrix. */
  label: string;
  nowMs: number;
  /** Overrides on the session's facts from this step on (a disruption). */
  session?: Partial<SessionFacts>;
  airport?: FeasibilityAirport;
  entry?: unknown;
  liveConditions?: unknown;
  landsideProbe?: unknown;
  /** A declared constraint context, `null` for none (legacy). */
  constraints?: unknown;
}

export interface CohortSession {
  key: string;
  /** Matrix case ids this session demonstrates. */
  cases: string[];
  traveller: string;
  airport: FeasibilityAirport;
  session: SessionFacts;
  entry: unknown;
  steps: CohortStep[];
  /** Written by the PREVIOUS engine's build, before the canonical switch existed. */
  previousWriter?: boolean;
}

const intl = (arriveMs: number, departMs: number, over: Partial<SessionFacts> = {}): SessionFacts => ({
  arrivalTime: new Date(arriveMs).toISOString(), departureTime: new Date(departMs).toISOString(), boardingTime: null,
  flightType: "international", immigrationRequired: true, checkedBags: false, wantsToLeave: true, ...over,
});
const live = (observedMs: number, expiresMs: number, m: { security?: number; immigration?: number; ground?: number }) => ({
  securityWaitExtraMin: m.security ?? 0, immigrationWaitExtraMin: m.immigration ?? 0, groundTransportExtraMin: m.ground ?? 0,
  reasonCodes: [], observedAt: new Date(observedMs).toISOString(), expiresAt: new Date(expiresMs).toISOString(),
});
const declared = (version: number, baggageMode: string, recheckRequired: boolean | null, airportChangeRequired: boolean | null) => ({
  read: "declared", set: { version, baggageMode, recheckRequired, airportChangeRequired, declaredAt: at(E, 0) }, entryForbidsLandside: false,
});

// DST anchors (America/New_York): spring 2026-03-08 07:00Z (02:00 EST → 03:00 EDT);
// fall 2026-11-01 06:00Z (02:00 EDT → 01:00 EST; 01:00–02:00 local happens twice).
const SPRING = Date.UTC(2026, 2, 8, 7, 0, 0);
const FALL = Date.UTC(2026, 10, 1, 6, 0, 0);
// Overnight anchor (Asia/Taipei, UTC+8): Friday 2026-10-02 22:30 local = 14:30Z.
const FRI_2230_TPE = Date.UTC(2026, 9, 2, 14, 30, 0);

export const COHORT_SESSIONS: readonly CohortSession[] = [
  { key: "S01-tpe-6h-ladder", cases: ["connection_protection", "return_ladder"], traveller: "traveller-01",
    airport: GENERIC_TPE, session: intl(E, E + 360 * MIN), entry: PERMITTED,
    steps: [
      { label: "normal, 20 min after touchdown", nowMs: E + 20 * MIN },
      { label: "RETURN_SOON: 25 min before the hard return", nowMs: E + 153 * MIN },
      { label: "RETURN_NOW: 4 min past the hard return", nowMs: E + 182 * MIN },
      { label: "CONNECTION_AT_RISK: well past the hard return", nowMs: E + 250 * MIN },
    ] },
  { key: "S02-late-arrival", cases: ["late_arrival", "older_decision_explainable"], traveller: "traveller-02",
    airport: GENERIC_TPE, session: intl(E, E + 360 * MIN), entry: PERMITTED,
    steps: [
      { label: "on time, 20 min after scheduled touchdown", nowMs: E + 20 * MIN },
      { label: "late arrival: touchdown moved 90 min later", nowMs: E + 110 * MIN, session: { arrivalTime: at(E, 90) } },
    ] },
  { key: "S03-shortened-departure", cases: ["shortened_departure", "connection_protection", "older_decision_explainable"], traveller: "traveller-03",
    airport: GENERIC_TPE, session: intl(E, E + 450 * MIN), entry: PERMITTED,
    steps: [
      { label: "7.5h layover as booked", nowMs: E + 20 * MIN },
      { label: "departure moved 120 min earlier", nowMs: E + 60 * MIN, session: { departureTime: at(E, 330) } },
      { label: "boarding time published 30 min before departure", nowMs: E + 70 * MIN, session: { boardingTime: at(E, 300) } },
      { label: "departure moved again: 3h20 layover", nowMs: E + 80 * MIN, session: { departureTime: at(E, 200), boardingTime: at(E, 175) } },
    ] },
  { key: "S04-changed-terminal", cases: ["changed_terminal"], traveller: "traveller-04",
    airport: SIN_PROFILE(sinTimingEvidence(E - 60 * MIN, E + 24 * 60 * MIN)),
    session: intl(E, E + 420 * MIN, { arrivalTerminalId: "T1", departureTerminalId: "T1" }), entry: PERMITTED_SG,
    steps: [
      { label: "terminal T1 → T1: measured stage evidence applies", nowMs: E + 20 * MIN },
      { label: "departure terminal changed to T2: evidence no longer applies", nowMs: E + 40 * MIN, session: { departureTerminalId: "T2" } },
      { label: "arrival terminal unknown", nowMs: E + 60 * MIN, session: { arrivalTerminalId: null } },
    ] },
  { key: "S05-baggage-uncertain", cases: ["baggage_uncertainty"], traveller: "traveller-05",
    airport: GENERIC_TPE, session: intl(E, E + 285 * MIN), entry: PERMITTED,
    steps: [
      { label: "baggage mode UNKNOWN", nowMs: E + 20 * MIN, constraints: declared(1, "UNKNOWN", false, false) },
      { label: "declared: collect and recheck", nowMs: E + 30 * MIN, constraints: declared(2, "COLLECT_RECHECK", true, false) },
      { label: "declared: checked through", nowMs: E + 40 * MIN, constraints: declared(3, "CHECKED_THROUGH", false, false) },
    ] },
  { key: "S06-immigration-uncertain", cases: ["immigration_uncertainty"], traveller: "traveller-06",
    airport: GENERIC_TPE, session: intl(E, E + 360 * MIN), entry: UNRESOLVED,
    steps: [
      { label: "entry permission unresolved", nowMs: E + 20 * MIN },
      { label: "entry permission resolved: visa free", nowMs: E + 30 * MIN, entry: PERMITTED },
      { label: "live immigration queue +35 min", nowMs: E + 40 * MIN, entry: PERMITTED, liveConditions: live(E + 35 * MIN, E + 55 * MIN, { immigration: 35 }) },
    ] },
  { key: "S07-traffic-delay", cases: ["traffic_delay", "older_decision_explainable"], traveller: "traveller-07",
    airport: GENERIC_HND, session: intl(E, E + 360 * MIN), entry: PERMITTED_JP,
    steps: [
      { label: "no live conditions", nowMs: E + 20 * MIN },
      { label: "ground transport +30 min", nowMs: E + 40 * MIN, liveConditions: live(E + 38 * MIN, E + 58 * MIN, { ground: 30 }) },
      { label: "ground transport +55 min", nowMs: E + 60 * MIN, liveConditions: live(E + 58 * MIN, E + 78 * MIN, { ground: 55 }) },
    ] },
  { key: "S08-overnight-friday", cases: ["overnight_local_date"], traveller: "traveller-08",
    airport: GENERIC_TPE, session: intl(FRI_2230_TPE, FRI_2230_TPE + 520 * MIN), entry: PERMITTED,
    steps: [
      { label: "Friday 22:50 local", nowMs: FRI_2230_TPE + 20 * MIN },
      { label: "Saturday 00:20 local (local date changed, UTC date not)", nowMs: FRI_2230_TPE + 110 * MIN },
    ] },
  { key: "S08b-cutoff-after-local-midnight", cases: ["overnight_local_date"], traveller: "traveller-08",
    airport: GENERIC_TPE, session: intl(FRI_2230_TPE - 270 * MIN, FRI_2230_TPE + 130 * MIN), entry: PERMITTED,
    steps: [
      { label: "departs Saturday 00:40 local, Friday 16:40 UTC", nowMs: FRI_2230_TPE - 250 * MIN },
    ] },
  // DST: every pair has the SAME absolute layover (300 min), so any difference between
  // them is the local-time band at the cutoff, never the clock change itself; the "c"
  // case spans the transition, where wall-clock and absolute minutes disagree by an hour.
  { key: "S09a-dst-spring-before-gap", cases: ["dst_spring"], traveller: "traveller-09",
    airport: GENERIC_JFK, session: intl(SPRING - 310 * MIN, SPRING - 10 * MIN), entry: PERMITTED_US,
    steps: [{ label: "cutoff 01:50 EST, ten minutes before the spring gap (300-min layover)", nowMs: SPRING - 290 * MIN }] },
  { key: "S09b-dst-spring-after-gap", cases: ["dst_spring"], traveller: "traveller-09",
    airport: GENERIC_JFK, session: intl(SPRING - 280 * MIN, SPRING + 20 * MIN), entry: PERMITTED_US,
    steps: [{ label: "cutoff 03:20 EDT, twenty minutes after the spring gap (300-min layover)", nowMs: SPRING - 260 * MIN }] },
  { key: "S09c-dst-spring-spans-gap", cases: ["dst_spring"], traveller: "traveller-09",
    airport: GENERIC_JFK, session: intl(SPRING - 90 * MIN, SPRING + 210 * MIN), entry: PERMITTED_US,
    steps: [
      { label: "00:30 EST → 06:30 EDT: six wall-clock hours, 300 real minutes", nowMs: SPRING - 70 * MIN },
      { label: "same layover, clock 03:10 EDT, just after the gap", nowMs: SPRING + 10 * MIN },
    ] },
  { key: "S10a-dst-fall-first-0130", cases: ["dst_fall"], traveller: "traveller-10",
    airport: GENERIC_JFK, session: intl(FALL - 330 * MIN, FALL - 30 * MIN), entry: PERMITTED_US,
    steps: [{ label: "cutoff 01:30 EDT, the first 01:30 (300-min layover)", nowMs: FALL - 310 * MIN }] },
  { key: "S10b-dst-fall-second-0130", cases: ["dst_fall"], traveller: "traveller-10",
    airport: GENERIC_JFK, session: intl(FALL - 270 * MIN, FALL + 30 * MIN), entry: PERMITTED_US,
    steps: [{ label: "cutoff 01:30 EST, the second 01:30, one hour later (300-min layover)", nowMs: FALL - 250 * MIN }] },
  { key: "S10c-dst-fall-spans-repeat", cases: ["dst_fall"], traveller: "traveller-10",
    airport: GENERIC_JFK, session: intl(FALL - 90 * MIN, FALL + 330 * MIN), entry: PERMITTED_US,
    steps: [
      { label: "00:30 EDT → 06:30 EST: six wall-clock hours, 420 real minutes", nowMs: FALL - 70 * MIN },
      { label: "same layover, clock inside the repeated hour (01:20 EST)", nowMs: FALL + 20 * MIN },
    ] },
  { key: "S11-stale-evidence", cases: ["stale_evidence", "exact_cutoff"], traveller: "traveller-11",
    airport: SIN_PROFILE(sinTimingEvidence(E - 60 * MIN, E + 60 * MIN)),
    session: intl(E, E + 420 * MIN, { arrivalTerminalId: "T1", departureTerminalId: "T1" }), entry: PERMITTED_SG,
    steps: [
      { label: "timing evidence fresh", nowMs: E + 20 * MIN },
      { label: "clock exactly at the evidence expiry", nowMs: E + 60 * MIN },
      { label: "evidence expired; live ground +30 observed earlier and already past its own expiry", nowMs: E + 90 * MIN, liveConditions: live(E + 50 * MIN, E + 70 * MIN, { ground: 30 }) },
    ] },
  { key: "S12-exact-cutoffs", cases: ["exact_cutoff", "connection_protection"], traveller: "traveller-12",
    airport: GENERIC_TPE, session: intl(E, E + 360 * MIN), entry: PERMITTED,
    steps: [
      { label: "clock exactly at touchdown", nowMs: E },
      { label: "clock exactly at hard return − RETURN_SOON lead", nowMs: S12_HARD_RETURN_MS - RETURN_SOON_LEAD_MIN * MIN },
      { label: "clock one millisecond before the hard return", nowMs: S12_HARD_RETURN_MS - 1 },
      { label: "clock exactly at the hard return", nowMs: S12_HARD_RETURN_MS },
      { label: "clock exactly at the flight cutoff", nowMs: E + 360 * MIN },
    ] },
  { key: "S12b-boarding-equals-departure", cases: ["exact_cutoff"], traveller: "traveller-12",
    airport: GENERIC_TPE, session: intl(E, E + 360 * MIN, { boardingTime: at(E, 360) }), entry: PERMITTED,
    steps: [{ label: "boarding time equal to departure", nowMs: E + 20 * MIN }] },
  { key: "S13a-2h-domestic", cases: ["verdict_coverage"], traveller: "traveller-13",
    airport: GENERIC_TPE, session: intl(E, E + 120 * MIN, { flightType: "domestic", immigrationRequired: false }), entry: PERMITTED,
    steps: [{ label: "2h domestic: airport only", nowMs: E + 20 * MIN }] },
  { key: "S13b-stay-airside", cases: ["verdict_coverage"], traveller: "traveller-13",
    airport: GENERIC_TPE, session: intl(E, E + 360 * MIN, { wantsToLeave: false }), entry: PERMITTED,
    steps: [{ label: "traveller stays airside", nowMs: E + 20 * MIN }] },
  { key: "S13c-entry-refused", cases: ["verdict_coverage", "immigration_uncertainty"], traveller: "traveller-13",
    airport: GENERIC_TPE, session: intl(E, E + 360 * MIN), entry: REFUSED,
    steps: [{ label: "entry refused", nowMs: E + 20 * MIN }] },
  { key: "S13d-landside-probe", cases: ["verdict_coverage"], traveller: "traveller-13",
    airport: GENERIC_TPE, session: intl(E, E + 360 * MIN), entry: PERMITTED,
    steps: [
      { label: "probe with an unmeasured leg", nowMs: E + 20 * MIN, landsideProbe: { title: "synthetic probe", travelTimeMin: null, activityTimeMin: 60, travelTimeSource: "unmeasured" } },
      { label: "probe with a traveller-stated leg", nowMs: E + 30 * MIN, landsideProbe: { title: "synthetic probe", travelTimeMin: 30, activityTimeMin: 60, travelTimeSource: "traveller_stated" } },
    ] },
  { key: "S14a-shared-flight", cases: ["owner_boundary"], traveller: "traveller-14",
    airport: GENERIC_TPE, session: intl(E, E + 360 * MIN), entry: PERMITTED,
    steps: [{ label: "same flight, traveller 14", nowMs: E + 20 * MIN }] },
  { key: "S14b-shared-flight", cases: ["owner_boundary"], traveller: "traveller-15",
    airport: GENERIC_TPE, session: intl(E, E + 360 * MIN), entry: PERMITTED,
    steps: [{ label: "same flight and instant, traveller 15", nowMs: E + 20 * MIN }] },
  { key: "S15-second-session-same-traveller", cases: ["owner_boundary"], traveller: "traveller-01",
    airport: GENERIC_TPE, session: intl(E, E + 360 * MIN), entry: PERMITTED,
    steps: [{ label: "traveller 01's second session, same facts as S01's first decision", nowMs: E + 20 * MIN }] },

  // ── written by the PREVIOUS engine's own build (historical rows) ──
  { key: "P01-prev-tpe-6h", cases: ["previous_writer", "return_ladder"], traveller: "traveller-16", previousWriter: true,
    airport: GENERIC_TPE, session: intl(E - 7 * 24 * 60 * MIN, E - 7 * 24 * 60 * MIN + 360 * MIN), entry: PERMITTED,
    steps: [
      { label: "previous build: 6h, 20 min in", nowMs: E - 7 * 24 * 60 * MIN + 20 * MIN },
      { label: "previous build: RETURN_SOON", nowMs: E - 7 * 24 * 60 * MIN + 153 * MIN },
    ] },
  { key: "P02-prev-traffic", cases: ["previous_writer", "traffic_delay"], traveller: "traveller-16", previousWriter: true,
    airport: GENERIC_HND, session: intl(E - 6 * 24 * 60 * MIN, E - 6 * 24 * 60 * MIN + 360 * MIN), entry: PERMITTED_JP,
    steps: [
      { label: "previous build: ground +30", nowMs: E - 6 * 24 * 60 * MIN + 40 * MIN, liveConditions: live(E - 6 * 24 * 60 * MIN + 38 * MIN, E - 6 * 24 * 60 * MIN + 58 * MIN, { ground: 30 }) },
    ] },
  { key: "P03-prev-baggage", cases: ["previous_writer", "baggage_uncertainty"], traveller: "traveller-17", previousWriter: true,
    airport: GENERIC_TPE, session: intl(E - 5 * 24 * 60 * MIN, E - 5 * 24 * 60 * MIN + 285 * MIN), entry: PERMITTED,
    steps: [
      { label: "previous build: baggage UNKNOWN", nowMs: E - 5 * 24 * 60 * MIN + 20 * MIN, constraints: declared(1, "UNKNOWN", false, false) },
      { label: "previous build: checked through", nowMs: E - 5 * 24 * 60 * MIN + 40 * MIN, constraints: declared(2, "CHECKED_THROUGH", false, false) },
    ] },
  { key: "P04-prev-dst-fall", cases: ["previous_writer", "dst_fall"], traveller: "traveller-17", previousWriter: true,
    airport: GENERIC_JFK, session: intl(FALL - 270 * MIN, FALL + 30 * MIN), entry: PERMITTED_US,
    steps: [{ label: "previous build: cutoff 01:30 EST, the second 01:30 (300-min layover)", nowMs: FALL - 250 * MIN }] },
];

/** The scope every cohort read uses. The route-written rows live in December, apart. */
export const COHORT_WINDOW = { fromIso: "2026-01-01T00:00:00.000Z", toIso: "2026-12-01T00:00:00.000Z" } as const;
export const ROUTE_WINDOW = { fromIso: "2026-12-01T00:00:00.000Z", toIso: "2027-01-01T00:00:00.000Z" } as const;

export const sessionIdOf = (s: CohortSession) => stableUuid(`session|${s.key}`);
export const travellerIdOf = (traveller: string) => stableUuid(`traveller|${traveller}`);

/** The facts of every step, resolved (each disruption carried forward). */
export function resolvedSteps(s: CohortSession): Array<{ step: CohortStep; index: number; session: SessionFacts; airport: FeasibilityAirport; entry: unknown; constraints: unknown; liveConditions: unknown; landsideProbe: unknown }> {
  let session = { ...s.session };
  let constraints: unknown = null;
  return s.steps.map((step, index) => {
    session = { ...session, ...(step.session ?? {}) };
    if (step.constraints !== undefined) constraints = step.constraints;
    return {
      step, index, session: { ...session },
      airport: step.airport ?? s.airport,
      entry: step.entry !== undefined ? step.entry : s.entry,
      constraints,
      liveConditions: step.liveConditions ?? null,
      landsideProbe: step.landsideProbe ?? null,
    };
  });
}

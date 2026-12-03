/**
 * LayoverSnapshot — the Layover domain's PUBLISHED contract, for lanes that are
 * not Layover.
 *
 * Spec §2.1 / census-layover L6: *"All surfaces consume the same certified
 * `LayoverSnapshot` / `RecommendationContract`; no duplicate time-budget
 * logic."*
 * Spec §25 / census-layover L269: *"Discovery — only show experiences from the
 * certified action universe in Layover mode."*
 *
 * ── WHAT THIS FILE IS, AND — MORE IMPORTANTLY — WHAT IT IS NOT ──────────────
 * IT CONTAINS NO ARITHMETIC. Not one buffer, not one threshold, not one
 * subtraction of a deadline from a clock. Every number below is read off a
 * `LayoverFeasibilityRecord` that `certifyFeasibility` produced, or off a
 * helper that already derives from one:
 *
 *   the deadline, window, verdict, confidence   `certifySessionFeasibility`
 *   the certification header                    `certificationHeader`
 *   the snapshot identity                       `snapshotIdFor`
 *   minutes to the hard return                  `safeReturnPosture`
 *   the exploration-collapse rule               `safeReturnPosture`
 *   the outer envelope                          `safeEnvelope`
 *   a candidate's band                          `bandCandidates`
 *   a candidate's pin state                     `candidateFeasibilityFrom`
 *   "does this fit the certified window?"       `candidateFits`
 *   "did anybody measure this?"                 `candidateIsUnmeasured`
 *   the §11.1 step-5 action universe            `actionUniverseOf`
 *
 * That list IS the point of the row. L6's defect was never that the tree had no
 * canonical derivation — it has had one since `LayoverFeasibility.ts`, and six
 * services already consume it. The defect is that the canonical derivation was
 * only reachable by a caller who ALREADY HELD an `AirportProfile` and a
 * `LayoverSession`, and the only code that assembled those was a PRIVATE helper
 * inside `routes/airport.ts` (`resolveAirportForSession`) — which now delegates
 * to this file's exported `resolveSessionAirport`, so the rule has ONE
 * implementation and the route is one of its callers. A lane like Discovery
 * holds neither. Its choices were to duplicate the loader and the time budget —
 * the second copy L6 forbids — or to gate on nothing, which is what
 * `GET /hidden-gems/layover-safe` does today when it takes `availableMinutes`
 * from a query string.
 *
 * So what is NEW here is a DOOR, not a rule. Two functions:
 *
 *   `certifiedLayoverSnapshot(db, userId, opts)`  →  the one snapshot
 *   `certifiedActionUniverse(snapshot, candidates)` → what may be shown
 *
 * ── FAIL CLOSED, IN THIS SURFACE'S OWN VOCABULARY ──────────────────────────
 * supabase-js RESOLVES on a database error, so an unguarded read turns a failed
 * query into a confident statement about the world. The two reads this file
 * performs refuse instead, using the `*_unreadable` reason vocabulary the rest
 * of `services/airport/` already uses (`AirportProfileService`'s
 * `airport_profiles_unreadable`, `LayoverSessionService`'s "refusing rather than
 * reporting 'not found'", `LayoverNotificationService`'s `push_token_unreadable`):
 *
 *   `layover_sessions_unreadable`   never "you are not in a layover"
 *   `airport_profiles_unreadable`   never a deadline computed from the GENERIC
 *                                   buffer defaults with nothing on screen
 *                                   saying so
 *
 * and a consumer that cannot get a snapshot MUST NOT fall back to an ungated
 * list. There is no such thing as a partial certification here: a refusal is
 * the answer, and `GET /airport/sessions/:id/*` already answers 503
 * `degraded_unavailable` for exactly these two.
 *
 * ── WHAT THE ACTION UNIVERSE MAY SAY ───────────────────────────────────────
 * `ADMITTED` is the only state that means "the certified window has room for
 * this", and it is reachable only from candidate terms the CALLER stated. The
 * envelope's lower bound is deliberately NOT fed into `candidateFits`: a
 * straight-line bound can REFUSE a journey and can never certify one
 * (`domain/trips/contracts/TravelTimeProvider.ts`, and census L47's three-valued
 * rule), so using it to admit a card would be the fabrication this census keeps
 * catching. On this tree, where no routed provider exists, a Discovery place
 * with no stated durations comes back `UNMEASURED` — not admitted, not refused,
 * and legibly so.
 *
 * ── THE FLAG ───────────────────────────────────────────────────────────────
 * Nothing in this file changes what a traveller sees: it has no route and no
 * caller. The lane that wires it does change what a traveller sees, so the flag
 * name it must gate on is published here rather than invented there —
 * `LAYOVER_DISCOVERY_MODE_FLAG`. It is FALSE-seeded by ABSENCE: `isFlagEnabled`
 * returns false for a missing row and false for an unreadable `feature_flags`
 * (`lib/featureFlags.ts:14-26`), so a flag nobody has inserted is off, which is
 * the same seeding `layover_safety_engine_enabled` and `layover_plans_enabled`
 * rely on.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { LAYOVER_RETURN_CORRIDOR_PROVIDER, layoverReturnRisk, type RouteCorridorProvider } from "./LayoverReturnCorridor.js";
import {
  airportRowToProfile,
  buildFallbackProfile,
  type AirportProfile,
} from "./AirportProfileService.js";
import {
  getActiveSession,
  getLiveLayoverSessionAt,
  getSession,
  type LayoverSession,
} from "./LayoverSessionService.js";
import {
  certificationHeader,
  certifySessionFeasibility,
  type EstimateConfidence,
  type LayoverFeasibilityRecord,
} from "./LayoverFeasibility.js";
import {
  bandCandidates,
  safeEnvelope,
  type EnvelopeBand,
  type SafeEnvelope,
} from "./LayoverEnvelope.js";
import {
  AIRSIDE_UNBANDED_REASON,
  NO_POSITION_UNBANDED_REASON,
  candidateFeasibilityFrom,
  unbandedCandidateFeasibility,
  type CandidateFeasibility,
} from "./layoverRankingFeasibility.js";
import {
  actionUniverseOf,
  candidateFits,
  candidateIsUnmeasured,
  type ActionUniverse,
  type ReplanCandidate,
} from "./LayoverEventReplanner.js";
import { snapshotIdFor } from "./layoverLedger.js"; import { resolveLayoverEntry, layoverAirportCountry } from "./layoverEntryGate.js";
import { safeReturnPosture, type SafeReturnPosture } from "./LayoverSafeReturnService.js"; import { isFlagEnabled } from "../../lib/featureFlags.js";
import { airportPoint, placePoint } from "./LayoverTravelTime.js"; import { landsideStatusOf, type LandsideCaution, type LandsideStatus } from "./LayoverConstraints.js";
import type { LayoverReasonCode, ReturnCorridorRisk } from "./LayoverSafetyEngine.js";
import {
  straightLineTravelTimeProvider,
  type GeoPoint,
  type TravelTimeProvider,
} from "../../domain/trips/contracts/TravelTimeProvider.js";

const logger = rootLogger.child({ service: "LayoverSnapshot" });

/**
 * Version of the CONTRACT's shape — what a consumer decoded, not what the
 * engine computed. The engine's own versions travel in `certification`.
 */
export const LAYOVER_SNAPSHOT_CONTRACT_VERSION = "2026.09.15-1";

/**
 * The flag a consuming lane must gate its Layover mode on. FALSE by absence;
 * see the header. Published here so two lanes cannot spell it differently.
 */
export const LAYOVER_DISCOVERY_MODE_FLAG = "layover_discovery_mode_enabled";

// ─────────────────────────────────────────────────────────────────────────────
// The snapshot
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Why there is no snapshot. The first two are REFUSALS — the server was not in
 * a position to answer — and a consumer must degrade rather than serve an
 * ungated list. The last two are ANSWERS: the statement ran and matched nothing.
 */
export type LayoverSnapshotRefusal =
  | "layover_sessions_unreadable"
  | "airport_profiles_unreadable"
  /** The live session WAS found, and certifying it threw (V-L6d F1): a layover whose verdict cannot be computed. */
  | "layover_verdict_uncomputable"
  | "session_not_found"
  | "no_live_layover_session";

/** TRUE for the three reasons that mean "we could not look" (or could not compute what we read). */
export function isDegradedRefusal(reason: LayoverSnapshotRefusal): boolean {
  return reason === "layover_sessions_unreadable" || reason === "airport_profiles_unreadable" || reason === "layover_verdict_uncomputable";
}

export interface LayoverSnapshot {
  contractVersion: string;
  /** `snapshotIdFor(sessionId, inputHash)` — the ledger's identity, not a second one. */
  snapshotId: string;
  sessionId: string;
  /** engine/feasibility versions, input hash, computed-at, verdict, confidence. */
  certification: ReturnType<typeof certificationHeader>;

  // ── the certified answer, read off the record ──────────────────────────────
  verdict: LayoverFeasibilityRecord["verdict"];
  confidence: EstimateConfidence;
  returnState: LayoverFeasibilityRecord["envelope"]["returnState"];
  tier: LayoverFeasibilityRecord["envelope"]["tier"];
  usableMinutes: number;
  /** ISO. The one deadline every surface shows. */
  hardReturnBy: string;
  /** `safeReturnPosture`'s figure, not a fourth `(deadline - now) / 60000`. */
  minutesToHardReturn: number;
  reasonCodes: LayoverReasonCode[];
  unknowns: string[];
  /** §15 consequences, so a consumer need not re-derive the escalation rules. */
  posture: SafeReturnPosture;

  // ── §8 geometry ───────────────────────────────────────────────────────────
  /** `null` when the airport has no usable coordinate. NOT a default disc. */
  envelope: SafeEnvelope | null;
  envelopeUnavailableReason: "no_airport_coordinate" | null;

  // ── may this traveller be offered anything landside at all? ───────────────
  /**
   * TRUE ONLY WHEN `landsideStatus === "open"` (since 2026-10-06): verdict `yes`
   * on a confirmed border, nothing closed it, exploration not collapsed. It used
   * to be true for a CAUTIONARY gate too, so a reader could not tell "you can
   * go" from "nobody has checked", and Compass was told "landside open" for both.
   * A reader that knows only this boolean now fails closed.
   */
  landsideOpen: boolean; /** `landsideStatusOf(record)`, with Safe Return's exploration rule folded in as `closed`. `caution` = NOT FORBIDDEN, NOT CONFIRMED: content may still be served (the owner's `layover_entry_forbid_landside_enabled` decides whether an unconfirmed border forbids), and nothing may be affirmed. */ landsideStatus: LandsideStatus; /** Why it is a caution, in the gate's own vocabulary. Empty unless `landsideStatus === "caution"`. */ landsideCautions: LandsideCaution[];
  landsideClosedReason: string | null;

  /**
   * The certified record this snapshot projects.
   *
   * A consumer does NOT need it — every figure it would want is above, and
   * `certifiedActionUniverse` reads this field so the caller never touches the
   * engine. It is carried rather than hidden because withholding it would push
   * a lane that wants one more field into calling `certifySessionFeasibility`
   * itself, which is the second certification this whole contract exists to
   * prevent.
   */
  certifiedRecord: LayoverFeasibilityRecord;
}

export type LayoverSnapshotResult =
  | { ok: true; snapshot: LayoverSnapshot }
  | { ok: false; reason: LayoverSnapshotRefusal; message: string };

/**
 * The fields the airport lookup reads, and nothing else.
 *
 * A full `LayoverSession` satisfies it. So does the PARTIAL `{ airportId }`
 * that `routes/airport.ts`'s admin buffer preview hands it — that call site
 * predates this type and used to be laundered through an `any` parameter, so
 * the shape is stated here rather than left to be discovered.
 */
export interface AirportLookupSession {
  id?: string | null;
  airportId?: string | null;
  manualIata?: string | null;
  manualCity?: string | null;
  manualCountry?: string | null;
  manualAirportName?: string | null;
}

/** Three answers. The third is not an airport. */
export type AirportLookupResult =
  | { ok: true; airport: AirportProfile }
  | { ok: false; message: string };

/**
 * Resolve the session's airport, refusing on an unreadable table.
 *
 * THE ONE IMPLEMENTATION OF THIS RULE. `routes/airport.ts`'s
 * `resolveAirportForSession` was a second copy of it, byte-comparable branch
 * for branch and differing only in one log string; it now delegates here. Two
 * copies of a lookup that decides a hard-return deadline drift, and the drift
 * is invisible until a traveller is served the wrong "head back at" time.
 *
 * Three answers rather than two: the profile row, the manual-field fallback
 * when there is genuinely no row, and "the table could not be read". Only the
 * first two are an airport. The row-to-profile mapping is
 * `AirportProfileService`'s own — this file does not hand-build a profile, which
 * is how `terminal_info` went missing from a route for two migrations.
 */
export async function resolveSessionAirport(
  db: SupabaseClient,
  session: AirportLookupSession,
): Promise<AirportLookupResult> {
  if (session.airportId) {
    // `error` is BOUND. supabase-js RESOLVES on a database error, so the old
    // `const { data } = await` read an unreadable `airport_profiles` as "this
    // airport has no profile row" and fell through to `buildFallbackProfile` —
    // a silent downgrade to the GENERIC buffers (60/90, 120/180, +30, +15,
    // +20). Every hard-return time downstream would then be computed from those
    // instead of the airport's admin-configured ones: the wrong "head back at"
    // time, with nothing on screen saying so. Callers get `ok: false` and
    // refuse.
    //
    // The `data == null` case is a DIFFERENT answer: the row genuinely is not
    // there, and the fallback profile built from the session's manual_* fields
    // is the honest best available. It stays a 200.
    const { data, error } = await db
      .from("airport_profiles")
      .select("*")
      .eq("id", session.airportId)
      .maybeSingle();
    if (error) {
      // One message for both doors. The two copies said "refusing rather than
      // certifying a snapshot" and "refusing rather than computing a return
      // deadline"; the refusal is the same refusal, and a log line that names
      // only one of the two callers was never true of the other.
      logger.warn(
        { err: error, airportId: session.airportId, sessionId: session.id },
        "airport profile unreadable — refusing rather than answering from the generic buffer defaults",
      );
      return { ok: false, message: String(error.message ?? "airport_profiles unreadable") };
    }
    if (data) return { ok: true, airport: airportRowToProfile(data) };
  }
  return {
    ok: true,
    airport: buildFallbackProfile({
      iataCode: session.manualIata ?? "UNK",
      city: session.manualCity ?? "Unknown",
      country: session.manualCountry ?? "Unknown",
      name: session.manualAirportName ?? "Unknown Airport",
    }),
  };
}

/**
 * THE DOOR. One certified snapshot of one session at one instant.
 *
 * `opts.sessionId` names a session; omitting it asks for the caller's live one
 * (`active` or `returning` — a traveller on their way back is still in a
 * layover, and is the traveller who needs the deadline most).
 *
 * A consumer wires it like this, and needs nothing else from this domain:
 *
 *   const snap = await certifiedLayoverSnapshot(sc, user.id);
 *   if (!snap.ok && isDegradedRefusal(snap.reason)) return sendError(res, "degraded_unavailable");
 *   if (!snap.ok) return <serve the ordinary, non-layover surface>;
 *   const universe = await certifiedActionUniverse(snap.snapshot, myCandidates);
 */
export async function certifiedLayoverSnapshot(
  db: SupabaseClient,
  userId: string,
  opts: { sessionId?: string | null; nowMs?: number; loaded?: LoadedLayoverSession; clockLive?: boolean } = {},
): Promise<LayoverSnapshotResult> {
  const nowMs = opts.nowMs ?? Date.now();

  // `clockLive` (lead ruling L-CL02c): with no session named, "live" is status-live
  // OR a terminal status whose departure is still ahead (LayoverSessionService
  // `layoverSessionIsLiveAt`). The Compass chat asks for it; other consumers keep
  // the status-only read.
  const read = opts.loaded ? { ok: true as const, session: opts.loaded.session } // census-discovery §81: a consumer that already holds the session
    : opts.sessionId ? await getSession(db, opts.sessionId, userId)
    : opts.clockLive ? await getLiveLayoverSessionAt(db, userId, nowMs)
    : await getActiveSession(db, userId);
  if (!read.ok) {
    return {
      ok: false,
      reason: "layover_sessions_unreadable",
      message: read.message,
    };
  }
  if (!read.session) {
    return opts.sessionId
      ? { ok: false, reason: "session_not_found", message: "no such layover session for this traveller" }
      : { ok: false, reason: "no_live_layover_session", message: "this traveller has no live layover" };
  }
  const session = read.session;

  // V-L6d F1: everything below runs only for a traveller whose live session was
  // FOUND. A throw from here on (the airport read, the entry read, the
  // certification, the posture or envelope arithmetic) is not "we could not tell
  // whether this is a layover" — it is a live layover whose verdict could not be
  // computed, and a consumer must refuse accordingly (L3-FC-3), never fall back
  // to the non-layover answer.
  try {
    return await certifyFoundLayoverSession(db, session, nowMs, opts);
  } catch (err) {
    logger.warn({ err, sessionId: session.id }, "certified layover snapshot: certification threw for a live session — refusing (verdict uncomputable)");
    return { ok: false, reason: "layover_verdict_uncomputable", message: String((err as any)?.message ?? err) };
  }
}

/** The certification of a session already found to be live. May throw; certifiedLayoverSnapshot catches it. */
async function certifyFoundLayoverSession(
  db: SupabaseClient,
  session: LayoverSession,
  nowMs: number,
  opts: { sessionId?: string | null; nowMs?: number; loaded?: LoadedLayoverSession },
): Promise<LayoverSnapshotResult> {
  const resolved = opts.loaded ? { ok: true as const, airport: opts.loaded.airport } : await resolveSessionAirport(db, session);
  if (!resolved.ok) {
    return { ok: false, reason: "airport_profiles_unreadable", message: resolved.message };
  }
  const airport = resolved.airport;

  // THE ONE CERTIFICATION. Everything below reads it.
  const record = await canonicalLayoverRecordOr(db, session, async () => certifySessionFeasibility(airport, session, { ...{ nowMs, entry: await resolveLayoverEntry(db, session.userId, layoverAirportCountry(airport)) }, liveConditions: await resolveLayoverLiveConditions(db, airport, session, nowMs) })); // lane B2-RECS-A (L6): the session's ACTIVE snapshot when it certifies the same decision, else this certification stored through the compare-and-swap (canonical switch ON; OFF = exactly this certification, foot of file). lane B2-LIVE: §10 live conditions are a NAMED INPUT of the one certification (null = nothing live, or the producer switched off — exactly the computation before); the spread keeps the cited `{ nowMs, entry: … }` text whole
  const posture = safeReturnPosture(record);
  const centre = airportPoint(airport);
  const envelope = safeEnvelope(record.envelope.usableMinutes, centre, record.confidence);

  // Read off the engine's verdict and Safe Return's own exploration rule.
  // EXHAUSTIVE ON PURPOSE. This used to be `verdict === "no" || === "stay_airside"`,
  // which reads any verdict it does not recognise as NOT forbidden — so adding
  // `entry_unverified` to the union without touching this line would have
  // opened landside on the one verdict that says we cannot confirm the border.
  //
  // `entry_unverified` is NOT forbidden here, and that is a judgement rather
  // than an oversight: it means "we could not check", not "you may not go". A
  // traveller whose corridor nobody has curated — which is every corridor until
  // one is curated, since `entry_requirements` has no INSERT in any migration —
  // would otherwise have Safe Return's landside exploration collapsed on them
  // by a data gap, which is a refusal we have no fact for. The advice they see
  // says plainly that entry is unconfirmed; the map does not also close.
  const forbidden: boolean = (() => {
    switch (record.verdict) {
      case "no":
      case "stay_airside":
        return true;
      case "yes":
      case "tight":
      case "entry_unverified":
        return landsideStatusOf(record) === "closed"; // the one gate read every surface shares: a closure always arrives as verdict `no` too, and this holds the two together by construction rather than by that coincidence
      default: {
        // A verdict added later and not considered here is forbidden, not open.
        const _exhaustive: never = record.verdict;
        return true;
      }
    }
  })();
  const landsideStatus: LandsideStatus = forbidden || posture.explorationCollapsed ? "closed" : landsideStatusOf(record); const landsideOpen = landsideStatus === "open"; // `open` is the verdict `yes` on a confirmed border and nothing else; a data gap is `caution` — not forbidden, not confirmed
  const landsideClosedReason = forbidden
    ? `the certified verdict for this layover is "${record.verdict}"`
    : posture.explorationCollapsed
      ? `this traveller is at ${posture.returnState} — exploration is collapsed in favour of the return`
      : null;

  return {
    ok: true,
    snapshot: rememberLayoverRoutesSession(session, {
      contractVersion: LAYOVER_SNAPSHOT_CONTRACT_VERSION,
      snapshotId: snapshotIdFor(session.id, record.inputHash),
      sessionId: session.id,
      certification: certificationHeader(record),
      verdict: record.verdict,
      confidence: record.confidence,
      returnState: record.envelope.returnState,
      tier: record.envelope.tier,
      usableMinutes: record.envelope.usableMinutes,
      hardReturnBy: record.deadline.hardReturnTime.toISOString(),
      minutesToHardReturn: posture.minutesToHardReturn,
      reasonCodes: record.reasonCodes,
      unknowns: record.unknowns,
      posture,
      envelope,
      envelopeUnavailableReason: envelope ? null : "no_airport_coordinate",
      landsideOpen, landsideStatus, landsideCautions: landsideStatus === "caution" ? [...(record.landsideGate.cautions ?? [])] : [],
      landsideClosedReason,
      certifiedRecord: record,
    }),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// The certified action universe
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A candidate as a consuming lane holds it: an identity, a position, and
 * whatever it knows about the time the action costs.
 *
 * THE TIME TERMS ARE NULLABLE AND DEFAULT TO NULL, and that is what makes the
 * contract fail closed for a caller who does not fill them in. `null` is "nobody
 * measured", not "zero" — census L47, and the exact defect
 * `layover_plan_stops.travel_min INTEGER NOT NULL DEFAULT 0` produced.
 */
export interface ActionUniverseCandidate {
  id: string;
  lat?: number | null;
  lng?: number | null;
  /** Inside the terminal: no landside leg exists to measure. Default false. */
  insideAirport?: boolean;
  /** One-way landside minutes, if the caller measured them. */
  travelTimeMin?: number | null;
  /**
   * The ride BACK, if the caller measured it SEPARATELY — §12.1's *"return
   * (future conditions, not symmetric)"*. Absent or `null` charges the outbound
   * twice, which is what this contract did for every caller before the field
   * existed. See `ReplanCandidate.returnTravelTimeMin` for why its absence is
   * not an unmeasured term.
   */
  returnTravelTimeMin?: number | null;
  /** Minutes the action itself takes, if the caller measured them. */
  activityTimeMin?: number | null;
}

/**
 * What the certified universe says about one candidate.
 *
 *   ADMITTED    the certified window has room for the terms the caller stated
 *   BLOCKED     the envelope PROVED this cannot fit at any speed — a refusal
 *   UNMEASURED  nobody stated the terms; not admitted and not refused
 *   CLOSED      this session may not go landside at all
 */
export type ActionAdmission = "ADMITTED" | "BLOCKED" | "UNMEASURED" | "CLOSED";

export interface CertifiedAction {
  id: string;
  /** TRUE only for `ADMITTED`. The one field a caller needs to filter on. */
  admitted: boolean;
  state: ActionAdmission;
  /** §13's band, straight off the envelope verdict. Never widened here. */
  band: EnvelopeBand;
  /** The §13 pin state, so a map need not be handed a second vocabulary. */
  feasibility: CandidateFeasibility;
  /** Why this state, in the words a surface may show. `null` when admitted. */
  reason: string | null;
}

export interface CertifiedActionUniverse {
  contractVersion: string;
  snapshotId: string;
  sessionId: string;
  certification: ReturnType<typeof certificationHeader>;
  landsideOpen: boolean; /** The snapshot's three-valued gate. Landside candidates are ADMITTED under `open` and `caution` and CLOSED under `closed`; a surface showing them under `caution` must not call that a yes. */ landsideStatus: LandsideStatus;
  /** §11.1 step 5's own object, computed by `actionUniverseOf`. */
  universe: ActionUniverse;
  actions: CertifiedAction[];
  /** Sorted. The ONLY ids §25 L269 permits a Layover-mode surface to show. */
  admittedIds: string[];
  /** Sorted. Ids a surface must NOT show: a proof, or a closed universe. */
  refusedIds: string[];
  /** Sorted. Neither admitted nor refused — nobody measured them. */
  unmeasuredIds: string[]; /** lane B1-R1 — §8's routed union (L66) over the candidates this universe routed, with its isochrone (L61); null with no airport coordinate. */ routedEnvelope?: RoutedSafeEnvelope | null; /** Each routed or routing-pre-filtered landside candidate's routed verdict (L60/L65/L68–L71/L260/L282). */ routed?: RoutedCandidate[];
}

/** The consumer's candidate, in the replanner's own vocabulary. */
function replanCandidate(c: ActionUniverseCandidate): ReplanCandidate {
  const insideAirport = c.insideAirport === true;
  return {
    id: c.id,
    // Inside the terminal a 0 is a FACT; outside it, an absent leg is `null`.
    travelTimeMin: insideAirport ? (c.travelTimeMin ?? 0) : (c.travelTimeMin ?? routedTermsFor(c)?.outboundMinutes ?? null), // L65: the routed outbound when the caller stated none
    // Carried rather than defaulted: `candidateFits` owns the symmetric
    // fallback, and a `?? c.travelTimeMin` here would be a second copy of it.
    returnTravelTimeMin: c.returnTravelTimeMin ?? routedTermsFor(c)?.conservativeReturnMinutes ?? null, // L65: §8's conservative_return_duration, routed at its own instant
    activityTimeMin: c.activityTimeMin ?? null,
    insideAirport,
  };
}

function pointOf(c: ActionUniverseCandidate): GeoPoint | null {
  if (c.insideAirport === true) return null;
  return placePoint({ lat: c.lat ?? null, lng: c.lng ?? null });
}

/**
 * Reduce a consuming lane's candidates to the certified action universe.
 *
 * NO ARITHMETIC OF ITS OWN. The band comes from `bandCandidates`, the fit from
 * `candidateFits`, the "did anybody measure this" from `candidateIsUnmeasured`,
 * and the whole §11.1 object from `actionUniverseOf` — this function only
 * decides which of those four answers a surface is allowed to act on.
 *
 * THE BOUND IS NEVER PROMOTED TO A MEASUREMENT. `bandCandidate` can tell us a
 * candidate is at least N minutes away; that refuses a journey and can never
 * certify one, so it is not fed into `candidateFits`. A caller that states no
 * durations gets `UNMEASURED` for every landside candidate, which on this tree
 * — where the routed provider's spend gate is closed — is the honest answer and
 * the same one every other layover surface gives.
 *
 * ── §8 L60 / L68 / L69 / L70 / L71 / L282: THE WAY BACK IS ASKED FOR ────────
 * A candidate that fits the window can still be one a traveller cannot reliably
 * get BACK from, and until this call nothing on the tree ever asked. The return
 * corridor is now asked for per landside candidate — in the return DIRECTION,
 * at the return INSTANT — and a corridor judged unreliable REFUSES admission
 * rather than lowering a score, because this list is the one a surface is
 * allowed to act on and there is no weaker state in its vocabulary that means
 * "shown, but you may not get home".
 *
 * IT CHANGES NOTHING TODAY AND SPENDS NOTHING. The provider refuses on every
 * deployment — both of its gates are closed and the enablement gate is asked
 * first, before any request is built — so `risk` is `null` for every candidate
 * and every admission is exactly what it was. The absence is PRODUCED by
 * asking rather than asserted by a comment, which is the whole point of the
 * port. When it is enabled it costs TWO billed requests per landside candidate;
 * that is an owner's purchase decision and not a deployment step.
 */
export async function certifiedActionUniverse(
  snapshot: LayoverSnapshot,
  candidates: ActionUniverseCandidate[],
  provider: TravelTimeProvider = straightLineTravelTimeProvider,
  /**
   * The route-shape port. Injectable for the same reason `provider` is — a
   * test proves the admission rule without a network and without touching
   * `process.env` — and defaulted to the one the layover surface names.
   */
  corridorProvider: RouteCorridorProvider = LAYOVER_RETURN_CORRIDOR_PROVIDER,
): Promise<CertifiedActionUniverse> {
  const record = snapshot.certifiedRecord;
  // ONE clock value for the whole answer, taken from the certified record
  // rather than read here: the bands, the corridor's staleness and the deadline
  // are then all measured against the same instant.
  const nowMs = certifiedPlanningInstant(record);
  const departAt = new Date(certifiedLandsideStart(record));

  const landside = candidates.filter((c) => c.insideAirport !== true);
  /**
   * L72 — the instant the return is priced at. The END of the certified usable
   * window: the last moment that window leaves the traveller out there, and so
   * the latest conditions the ride back has to survive. It is derived from the
   * CERTIFIED WINDOW and never from the outbound leg — `outbound + dwell` would
   * make the return corridor a function of the outbound one and restore the
   * `travelTimeMin * 2` symmetry this whole term exists to remove.
   */
  const returnDepartAt = record.deadline.hardReturnTime;
  const returnRisks = new Map<string, ReturnCorridorRisk>();
  // Sequential on purpose. Every iteration is two BILLED requests once the
  // spend gate is open, and `Promise.all` over a candidate list would turn one
  // traveller's page load into a burst against a vendor with no spend ceiling
  // anywhere in this repository. It costs nothing today: both gates refuse
  // before a request is built, so each iteration returns without any I/O.
  // Skipped entirely when landside is closed — those candidates are refused
  // below whatever the corridor says, so asking would only spend.
  const preBands = await bandCandidates(snapshot.envelope, landside.map((c) => ({ key: c.id, point: pointOf(c) })), departAt, provider); const plan = universeRoutingPlan({ record, centre: snapshot.envelope ? snapshot.envelope.centre : null, outerBound: snapshot.envelope, landside, pointOf, preBands }); for (const c of landside) routedPlanOfCandidate.set(c, plan); await layoverRoutesFor(snapshot, async () => { for (const c of landsideNotForbidden(snapshot) ? plan.toRoute : []) { /* L260: the straight-line proof and the stated terms pre-filter BEFORE anything is routed, and at most candidatesPerRead are routed */
    const point = pointOf(c);
    if (!point || !snapshot.envelope) continue;
    const outcome = await layoverReturnRisk(
      {
        airport: snapshot.envelope.centre,
        candidate: point,
        outboundDepartAt: plan.outboundDepartAt, mode: plan.modeOf(c), // L60: out at the window's start, walk or drive by distance
        returnDepartAt: plan.returnInstantFor(c, returnDepartAt), // L60/L72: back at THIS candidate's own arrival + dwell, not one instant for all
      },
      nowMs,
      layoverRoutesGuardedCorridor(corridorProvider),
    );
    // A refusal is an ABSENCE, never a pass and never a block: `outcome.risk`
    // is null and the candidate is judged on the window alone, exactly as it
    // was before this call existed.
    if (outcome.risk) returnRisks.set(c.id, outcome.risk); plan.record(c, outcome); // L65: the routed terms, judged by §8's formula
  } });
  const bands = plan.routedBands(preBands); // the routed verdict in place of the straight-line one wherever a candidate was routed
  // The straight-line banding that stood here is `preBands` above. It now runs FIRST, as the
  // envelope pre-filter (L260), with the same envelope, departure instant and provider, so a
  // candidate it PROVED unreachable is BLOCKED exactly as before and is never routed; a
  // candidate that was routed carries its routed band (SAFE / TIGHT / BLOCKED / UNCERTIFIED).
  //

  const actions: CertifiedAction[] = candidates.map((c) => {
    const insideAirport = c.insideAirport === true;
    const rc = replanCandidate(c);
    const verdict = insideAirport ? undefined : bands.get(c.id);
    const feasibility = insideAirport
      ? unbandedCandidateFeasibility(AIRSIDE_UNBANDED_REASON)
      : candidateFeasibilityFrom(verdict, NO_POSITION_UNBANDED_REASON);

    // 1. A PROOF outranks everything: the envelope measured this and it cannot
    //    fit at any speed. Published even when landside is closed, because a
    //    block explains itself and "closed" does not.
    if (feasibility.band === "BLOCKED") {
      return { id: c.id, admitted: false, state: "BLOCKED", band: feasibility.band, feasibility, reason: feasibility.reason };
    }
    // 2. The session may not go landside at all. NOT a block — nothing measured
    //    this place — so the band stays whatever the envelope said.
    if (!landsideNotForbidden(snapshot) && !insideAirport) {
      return {
        id: c.id,
        admitted: false,
        state: "CLOSED",
        band: feasibility.band,
        feasibility,
        reason: snapshot.landsideClosedReason,
      };
    }
    // 3. A term nobody stated. Named, never folded into "does not fit".
    if (candidateIsUnmeasured(rc)) {
      return {
        id: c.id,
        admitted: false,
        state: "UNMEASURED",
        band: feasibility.band,
        feasibility,
        reason: "nobody has measured how long this takes, so it cannot be certified against your window",
      };
    }
    // 4. §8 L282 — measured, fits, and the way BACK is not dependable. Placed
    //    after the unmeasured rung and before the window's arithmetic: it is a
    //    claim about a corridor that was measured, so it may not pre-empt "no
    //    one measured this", and it is independent evidence, so a candidate
    //    that also fails the window keeps the window's own reason below.
    const risk = returnRisks.get(c.id);
    if (risk?.returnRouteUnreliable === true) {
      return {
        id: c.id,
        admitted: false,
        state: "BLOCKED",
        band: feasibility.band,
        feasibility,
        reason:
          `the way back from here is not dependable enough to recommend ` +
          `(${risk.contributingFactors.join(", ") || "no factor named"})`,
      };
    }
    // 5. The certified window's own arithmetic, unchanged.
    if (!candidateFits(record, rc)) {
      return {
        id: c.id,
        admitted: false,
        state: "BLOCKED",
        band: feasibility.band,
        feasibility,
        reason: feasibility.reason
          ?? `needs more time than the ${record.envelope.usableMinutes} usable minutes this layover has`,
      };
    }
    return { id: c.id, admitted: true, state: "ADMITTED", band: feasibility.band, feasibility, reason: null };
  });

  const idsIn = (state: ActionAdmission | ActionAdmission[]): string[] => {
    const wanted = Array.isArray(state) ? state : [state];
    return actions.filter((a) => wanted.includes(a.state)).map((a) => a.id).sort();
  };

  return {
    contractVersion: LAYOVER_SNAPSHOT_CONTRACT_VERSION,
    snapshotId: snapshot.snapshotId,
    sessionId: snapshot.sessionId,
    certification: snapshot.certification,
    landsideOpen: snapshot.landsideOpen, landsideStatus: snapshot.landsideStatus,
    universe: actionUniverseOf(record, candidates.map(replanCandidate)),
    actions,
    admittedIds: idsIn("ADMITTED"),
    refusedIds: idsIn(["BLOCKED", "CLOSED"]),
    unmeasuredIds: idsIn("UNMEASURED"), routedEnvelope: plan.envelope(), routed: plan.results(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// census-discovery §81 (A13; register D-W10S2-1) — the consumers read THIS door
// ─────────────────────────────────────────────────────────────────────────────
//
// Layover `:66` — *"All surfaces consume the same certified LayoverSnapshot /
// RecommendationContract; no duplicate time-budget logic"* — and `:803` —
// *"One canonical LayoverSnapshot drives Trips, Compass, Discovery, Map and
// Safe Return"*. Discovery's Layover mode and Compass's tools already read
// `certifiedLayoverSnapshot`. The dashboard (Trips card, Map envelope), Safe
// Return, the recommendations, the buddy gate and the in-layover Compass answer
// each called `certifySessionFeasibility` themselves. §65 gave every one of
// them the snapshot's entry input, so the INPUTS agree; this section makes them
// read the snapshot itself, so there is one certification per request and one
// place a certified figure comes from.
//
// Appended rather than interleaved, so every line the censuses cite above
// keeps its number.
//
// WHAT MOVES AND WHAT DOES NOT. A consumer surface — a figure published about
// the traveller's CURRENT layover — reads the snapshot. A COUNTERFACTUAL
// certification is not a surface and stays on the engine: Compass's §12.1
// value-of-information flips (a session with one answer changed), Safe
// Return's `after` for a disruption (the session with its new departure),
// the replanner's before/after under an external event's live conditions,
// and the crew wrapper for OTHER travellers' sessions. Each of those asks
// "what would the engine certify for a session that is not this one", which
// no snapshot of this one can answer. `layoverSnapshotConsumers.test.ts`
// enumerates them and fails on any other inline certification.
//
// FLAG. With `layover_snapshot_consumers_enabled` OFF (the seed, migration
// 3465) or unreadable, `consumerLayoverSnapshot` answers null and every
// consumer takes its legacy arm, byte-identical. ON, every consumer except the
// Compass answer publishes the SAME record it did (same inputs through the
// same engine — the parity cases pin that); the Compass answer's usable
// minutes change from its own `cutoff − now − buffer` to the record's
// envelope figure, which differs early in a layover (before the exit delay
// has elapsed) — the visible change the flag exists for.

/** A session and its airport, as a consumer that has already loaded them holds them. */
export interface LoadedLayoverSession {
  session: LayoverSession;
  airport: AirportProfile;
}

/** Seeded FALSE by migration 3465. */
export const LAYOVER_SNAPSHOT_CONSUMERS_FLAG = "layover_snapshot_consumers_enabled";

/**
 * The snapshot a consumer surface reads for a session it already loaded, or
 * `null` when the consumers are not switched onto it (flag off or unreadable
 * — `isFlagEnabled` is fail-closed), in which case the caller takes its legacy
 * arm. With `loaded`, the snapshot reads neither `layover_sessions` nor
 * `airport_profiles`; its one read is the entry corridor, and
 * `resolveLayoverEntry` never refuses, so an ON flag always yields a snapshot.
 */
export async function consumerLayoverSnapshot(
  db: SupabaseClient,
  airport: AirportProfile,
  session: LayoverSession,
  nowMs: number,
): Promise<LayoverSnapshot | null> {
  if (!(await isFlagEnabled(db, LAYOVER_SNAPSHOT_CONSUMERS_FLAG)) && !(await isFlagEnabled(db, "layover_canonical_snapshot_enabled"))) return null; // L6 (lane B2-RECS-A): with the canonical snapshot ON every consumer reads the door's snapshot, whatever the consumers flag says
  const read = await certifiedLayoverSnapshot(db, session.userId, { nowMs, loaded: { session, airport } });
  return read.ok ? read.snapshot : null;
}

/** The snapshot's certified record, for a consumer that publishes record-shaped output. */
export async function consumerLayoverRecord(
  db: SupabaseClient,
  airport: AirportProfile,
  session: LayoverSession,
  nowMs: number,
): Promise<LayoverFeasibilityRecord | null> {
  return (await consumerLayoverSnapshot(db, airport, session, nowMs))?.certifiedRecord ?? (await liveConditionedLayoverRecord(db, airport, session, nowMs)); // lane B2-LIVE: with the consumers OFF, a session under LIVE conditions still certifies through this door (foot of file) — the legacy arm cannot see them
}

// ─────────────────────────────────────────────────────────────────────────────
// The three-valued landside gate, as a snapshot's consumers read it
// ─────────────────────────────────────────────────────────────────────────────
//
// Appended at the foot, so every line the censuses cite above keeps its number.

/**
 * May landside CONTENT be served at all — `open` or `caution`?
 *
 * The admission test `certifiedActionUniverse` uses. It is deliberately NOT
 * `landsideOpen`: that boolean is now strict, and using it here would withdraw
 * every landside card from every traveller whose corridor nobody has curated —
 * which is the owner's `layover_entry_forbid_landside_enabled` decision (ON
 * closes the gate, and this is then false), not one a field rename may make.
 *
 * Positive on the two known values rather than `!== "closed"`: a snapshot with
 * no status at all (built by hand, or by a build that predates the field) is
 * NOT served landside content.
 */
export function landsideNotForbidden(snapshot: Pick<LayoverSnapshot, "landsideStatus">): boolean {
  return snapshot.landsideStatus === "open" || snapshot.landsideStatus === "caution";
}

/**
 * The gate as one clause of a MODEL's context line.
 *
 * Three answers, and the middle one tells the model what it may not say. Before
 * this, the line read "landside open" for a cautionary gate, and a model told
 * that says "you can head out".
 */
export function landsideContextPhrase(
  snapshot: Pick<LayoverSnapshot, "landsideStatus" | "landsideCautions" | "landsideClosedReason">,
): string {
  switch (snapshot.landsideStatus) {
    case "open":
      return "open";
    case "caution":
      return `not forbidden, not confirmed (${snapshot.landsideCautions.join(", ") || "unconfirmed"}) — do NOT tell the traveller they can leave the airport; say what is unconfirmed`;
    case "closed":
      return `closed (${snapshot.landsideClosedReason ?? "unstated"})`;
    default:
      // A status this build does not know is not an open gate.
      return "closed (status unreadable)";
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// FINDING F1 — the Routes budget scope for a snapshot's reads.
//
// Appended at the TAIL so no cited line above moves; ESM hoists the imports.
//
// A snapshot names its session but deliberately not who a routed call is
// charged to: the person and the trip are not part of the certified answer, and
// widening the published contract to carry them would put a trip id on every
// consumer's copy. So the builder REMEMBERS them beside the object instead, and
// `layoverRoutesFor(snapshot, fn)` runs `fn` inside that session's
// `withLayoverRoutesBudget` scope. A snapshot this module did not build (a test
// fixture) has no session remembered and runs exactly as before — unscoped,
// which the provider refuses as it always has.
// ═══════════════════════════════════════════════════════════════════════════
import { withLayoverRoutesBudget, layoverRoutesGuardedCorridor, type LayoverRoutesSession } from "./LayoverTravelTime.js";

const routesSessionOf = new WeakMap<LayoverSnapshot, LayoverRoutesSession>();

/** Called where the snapshot is built: who its routed calls are charged to. */
function rememberLayoverRoutesSession(session: LayoverSession, snapshot: LayoverSnapshot): LayoverSnapshot {
  routesSessionOf.set(snapshot, { userId: session.userId, tripId: session.tripId ?? null, id: session.id }); // R5(a): charged to the SESSION and the person
  return snapshot;
}

/** The person and trip a snapshot's routed calls are charged to, or null for a snapshot built elsewhere. */
export function layoverSnapshotRoutesSession(snapshot: LayoverSnapshot): LayoverRoutesSession | null {
  return routesSessionOf.get(snapshot) ?? null;
}

/** Run one read of this snapshot's routed calls inside its session's Routes budget scope. */
export function layoverRoutesFor<T>(snapshot: LayoverSnapshot, fn: () => Promise<T>): Promise<T> {
  const session = layoverSnapshotRoutesSession(snapshot);
  return session ? withLayoverRoutesBudget(session, fn) : fn();
}

// ═══════════════════════════════════════════════════════════════════════════
// LAYOVER 165, lane B1-R1 — the universe reads ROUTED terms.
//
// Appended at the TAIL so every cited line above keeps its number.
//
// `certifiedActionUniverse` asks the return corridor per landside candidate
// (census §39). With Google Routes approved, what that loop now does with the
// answer is §8's formula rather than only a risk flag: `universeRoutingPlan`
// (LayoverRoutedFeasibility.ts) pre-filters (L260), picks the mode and the two
// instants (L60), judges each answer (L65, L68–L71, L282) and builds the routed
// union (L66) — and `replanCandidate` reads the routed outbound and the
// CONSERVATIVE return as the candidate's terms when the caller stated none, so
// `candidateFits` evaluates `outbound + dwell + conservative_return <= window`.
//
// Keyed by the caller's candidate OBJECTS (the ones `replanCandidate` is
// mapped over), so one universe's routed terms never reach another caller's.
// ═══════════════════════════════════════════════════════════════════════════
import { universeRoutingPlan, type RoutedCandidate, type RoutedFeasibilityTerms, type UniverseRoutingPlan } from "./LayoverRoutedFeasibility.js";
import type { RoutedSafeEnvelope } from "./LayoverEnvelope.js";

const routedPlanOfCandidate = new WeakMap<ActionUniverseCandidate, UniverseRoutingPlan<ActionUniverseCandidate>>();

/** The routed terms for one of the caller's candidates, when its universe routed it and both legs were forecasts. */
function routedTermsFor(c: ActionUniverseCandidate): RoutedFeasibilityTerms | null {
  return routedPlanOfCandidate.get(c)?.termsOf(c) ?? null;
}

// ═══════════════════════════════════════════════════════════════════════════
// LAYOVER 165, lane B2-LIVE — §10 live conditions reach EVERY consumer.
//
// Appended at the TAIL so every cited line above keeps its number; ESM hoists
// the import.
//
// The snapshot's one certification now takes `liveConditions` from the
// live-signal producer (layoverLiveSignals.ts), beside `entry`. With
// `layover_snapshot_consumers_enabled` ON every consumer reads that record.
// With it OFF (production today) each consumer took its LEGACY ARM —
// `consumerLayoverRecord(...) ?? certifySessionFeasibility(airport, session,
// { nowMs, entry })` — and a legacy arm cannot see live conditions, so the
// dashboard, /safety, the recommendations, Safe Return, the notifications and
// the constraint surfaces would each have certified as if no queue had ever
// been reported, while the snapshot certified with it.
//
// So when the consumers are OFF, `consumerLayoverRecord` asks the producer, and:
//   null (the producer is off, or nothing live exists) → null, and the caller
//     takes its legacy arm exactly as before — byte for byte;
//   live conditions → THIS door's certification of the same inputs the legacy
//     arm would use (`nowMs`, the traveller's entry corridor) PLUS the live
//     conditions, so every record-shaped consumer publishes the SAME certified
//     record, and none of them re-derives a deadline without the live term.
// The parity the consumers' suite proves (ON equals OFF) is what makes the
// substitution safe: the door's record IS the legacy arm's record, plus §10.
// ═══════════════════════════════════════════════════════════════════════════
import { resolveLayoverLiveConditions } from "./layoverLiveSignals.js";

/** The door's certification under live conditions, or null when there are none (the caller's legacy arm then stands). */
async function liveConditionedLayoverRecord(
  db: SupabaseClient,
  airport: AirportProfile,
  session: LayoverSession,
  nowMs: number,
): Promise<LayoverFeasibilityRecord | null> {
  const liveConditions = await resolveLayoverLiveConditions(db, airport, session, nowMs);
  if (!liveConditions) return null;
  return certifySessionFeasibility(airport, session, { nowMs, entry: await resolveLayoverEntry(db, session.userId, layoverAirportCountry(airport)), liveConditions });
}

// ═══════════════════════════════════════════════════════════════════════════
// LAYOVER 165, lane B2-RECS-A — §2.1 "All surfaces consume the same certified
// LayoverSnapshot" (census-layover L6): the door's ONE certification is the
// session's canonical, versioned snapshot.
//
// Appended at the TAIL so every cited line above keeps its number; ESM hoists
// the import. Two one-line call sites above:
//   - `certifyFoundLayoverSession`'s certification goes through
//     `canonicalLayoverRecordOr`: with `layover_canonical_snapshot_enabled` AND
//     `layover_decision_persistence_enabled` ON it serves the session's ACTIVE
//     snapshot (3828's pointer) when that certifies the same decision, and
//     otherwise stores this certification through 3873's compare-and-swap and
//     serves the stored one (services/layover/LayoverActiveSnapshot.ts). OFF:
//     the certification is exactly what it was.
//   - `consumerLayoverSnapshot` opens the door for every consumer when the
//     canonical switch is ON, whatever `layover_snapshot_consumers_enabled`
//     says — so the overview, /safety, the recommendations, Safe Return, the
//     notifications, the constraint surfaces and the flight-status recalculation
//     (all `consumerLayoverRecord` callers), and Compass and Discovery (direct
//     `certifiedLayoverSnapshot` callers), read ONE stored snapshot.
// ═══════════════════════════════════════════════════════════════════════════
import { canonicalLayoverRecordOr } from "../layover/LayoverActiveSnapshot.js";

import { certifiedLandsideStart, certifiedPlanningInstant } from "../layover/layoverCanonicalValidity.js";

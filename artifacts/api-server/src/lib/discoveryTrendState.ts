/**
 * discoveryTrendState — `03` §9's place-momentum stages, from the rows
 * lib/discoveryLocalMomentum already reads.
 *
 * THE REQUIREMENT, QUOTED
 * =======================
 * `docs/specs/discovery-v1/03_Trending.md` §9 (`:122`):
 *
 *   "Conceptual stages: unknown, emerging, trending, established, cooling,
 *    rediscovered."
 *
 * and §14's acceptance criteria — *"it can distinguish emerging vs
 * established"* and *"it can explain major trend reasons"*. §11 gives the shape
 * of an explanation: *"Rising quickly in Sukhumvit tonight."*
 *
 * census-discovery DV-28 (*"a scalar is not a lifecycle"*) and DV-33.
 *
 * WHY A SCALAR CANNOT ANSWER THIS, AND WHAT FIXES IT
 * ==================================================
 * `computeLocalMomentum` returns one number: recent activity against a single
 * 30-day baseline. Two places can produce the SAME number and mean opposite
 * things — one with no history and a little activity (emerging), one with a long
 * history and less activity than before (cooling). §9 exists precisely because
 * those deserve different sentences.
 *
 * What separates them is a THIRD window, and the rows already contain it. This
 * module reads the same `rank_events` rows, splits them into
 *
 *     recent  [now − 48 h, now]
 *     mid     [now − 7 d,  now − 48 h)
 *     prior   [now − 30 d, now − 7 d)
 *
 * and normalises each to a per-48-hour rate so the three are comparable. Nothing
 * new is read, nothing is persisted, and `computeLocalMomentum` is not touched:
 * a number the ranker already consumes must not move because a diagnostic was
 * added beside it.
 *
 * SIX STAGES, NOT `03` §4's SEVEN — AND THE DIFFERENCE IS NOT COSMETIC
 * ====================================================================
 * `03` §4 specifies a seven-state CONTENT lifecycle (emerging, growing, peak,
 * cooling, evergreen, rediscovered, inactive) and adds the rule that makes it a
 * different object: *"Trend lifecycle must depend on content type. A nightclub
 * event decays in hours. A temple guide may remain valuable for years."* A
 * place-scoped activity signal has no content-type dimension to decay
 * differently by, so implementing §4's list here would be seven labels over a
 * model that cannot distinguish them. §9's six are what this evidence supports,
 * and census-discovery DV-28 records the §4 lifecycle as still absent.
 *
 * ORDER OF EVALUATION IS PART OF THE CONTRACT
 * ===========================================
 * The states are not mutually exclusive by construction — a place can satisfy
 * "rediscovered" and "trending" at once — so the order below IS the ruling and is
 * pinned by tests:
 *
 *   1. below the evidence floor          → unknown  (never a claim)
 *   2. no history at all                 → emerging
 *   3. history, quiet middle, active now → rediscovered
 *   4. accelerating against the middle   → trending
 *   5. decelerating against the middle   → cooling
 *   6. otherwise sustained               → established
 *
 * `rediscovered` is checked before `trending` because a return after silence is
 * the more specific and more useful thing to say; `unknown` is checked first
 * because absence of evidence must never become evidence.
 */
// TYPE-ONLY, and that is load-bearing: lib/discoveryLocalMomentum imports this
// module to compute the stages beside its scalar, so a VALUE import back the
// other way would be a runtime cycle — and an ES-module cycle through a `const`
// fails at import time with "cannot access before initialization", which is a
// startup crash rather than a test failure. The two numeric constants this
// module needs are therefore declared here and pinned equal to the momentum
// module's by a test, not shared by an import.
import type { MomentumRow } from "./discoveryLocalMomentum.js"; import { tr, type MessageKey, type ServerLocale } from "../i18n/index.js";
// NOT type-only, and safe: lib/discoveryRankProvenance imports nothing, so it
// cannot close a cycle back through either of the two modules that use it.
import { derivedStoreProvenance, type DerivedStoreProvenance, type DerivedStoreVersions } from "./discoveryRankProvenance.js"; import { computeTrendStatesV2, type TrendContext, type TrendDriver, type TrendLifecycle } from "./discoveryTrendNormalised.js"; import type { PostAfterVisitInput } from "./discoveryTrendPostConvergence.js";  // §84 (W10-R1): v2, behind discovery_trend_normalised_enabled

/** `03` §9's stages, in the specification's own order. */
export const TREND_STATES = [
  "unknown",
  "emerging",
  "trending",
  "established",
  "cooling",
  "rediscovered",
] as const;

export type DiscoveryTrendState = (typeof TREND_STATES)[number];

const HOUR = 60 * 60 * 1_000;
export const TREND_RECENT_MS = 48 * HOUR;
export const TREND_MID_MS    = 7 * 24 * HOUR;
export const TREND_PRIOR_MS  = 30 * 24 * HOUR;

/**
 * Event weights. MUST equal `MOMENTUM_EVENT_WEIGHTS` in
 * lib/discoveryLocalMomentum — two modules weighing the same rows differently
 * would produce a stage and a scalar that disagree about the same place. Pinned
 * equal by a test rather than shared by an import; see the import note above.
 */
export const TREND_EVENT_WEIGHTS = { impression: 1, save: 3, outcome: 2 } as const;

/**
 * The per-48-hour activity rate below which a window counts as SILENT.
 *
 * MUST equal `MOMENTUM_MIN_RECENT_WEIGHT`, so the two modules cannot disagree
 * about whether a place is active — one calling it a surge while the other calls
 * it noise would be worse than either being wrong alone. Pinned by the same test.
 */
export const TREND_MIN_RATE = 3;

/** Recent must exceed the middle by this factor to be called acceleration. */
export const TREND_GROWTH_FACTOR = 1.5;
/** Recent must fall below the middle by this factor to be called cooling. */
export const TREND_DECLINE_FACTOR = 0.6;

export interface TrendEvidence {
  /** Weighted activity in the last 48 h. */
  recentRate: number;
  /** Weighted activity between 7 d and 48 h ago, normalised to a 48 h rate. */
  midRate: number;
  /** Weighted activity between 30 d and 7 d ago, normalised to a 48 h rate. */
  priorRate: number;
  /** Total weight seen across all three windows. 0 ⇒ nothing is known. */
  totalWeight: number;
}

export interface TrendReading {
  state: DiscoveryTrendState; /** §84 v2 only (absent on a v1 reading): `03` §4 lifecycle and the claim's driver. */ lifecycle?: TrendLifecycle; driver?: TrendDriver | null;
  evidence: TrendEvidence;
  /**
   * census-discovery DC-17 — what computed this reading, over which rows, when.
   *
   * On the READING rather than beside the map, because a reading is already a
   * record with room for a field and because a single reading is the unit that
   * travels: `readLocalTrendStates` hands one map out and a caller may keep one
   * entry of it, so a stage that has been separated from its map must still be
   * able to say which window produced it. Every reading from one call shares
   * one object by reference — one computation, one window, one clock.
   */
  provenance: DerivedStoreProvenance;
}

/**
 * Classify one place from its three window rates. Pure and total.
 *
 * Every branch is a claim about what the evidence supports, and the one that
 * matters most is the first: below the floor the answer is `unknown`, never
 * `cooling`. A place nobody has been served recently has not cooled — nothing
 * has been observed about it, and saying "cooling" would turn an absence of
 * evidence into a negative claim.
 */
export function classifyTrendState(e: TrendEvidence): DiscoveryTrendState {
  if (!e || e.totalWeight <= 0) return "unknown";
  if (e.recentRate < TREND_MIN_RATE) return "unknown";

  const hadMid   = e.midRate   >= TREND_MIN_RATE;
  const hadPrior = e.priorRate >= TREND_MIN_RATE;

  // `03` §3 Emerging — "Small absolute numbers, strong acceleration": active
  // now, and no history at all to accelerate away from.
  if (!hadMid && !hadPrior) return "emerging";

  // `03` §9 rediscovered — the QUIET MIDDLE is the whole state. Without it this
  // is just continued activity.
  if (hadPrior && !hadMid) return "rediscovered";

  if (e.recentRate > e.midRate * TREND_GROWTH_FACTOR) return "trending";
  if (e.recentRate < e.midRate * TREND_DECLINE_FACTOR) return "cooling";
  return "established";
}

function weightFor(outcome: string): number {
  if (outcome === "dismiss") return 0; if (outcome === "save") return TREND_EVENT_WEIGHTS.save; // §61.14 H1 (DV-25): a dismiss is not activity — zero, as 3417's SQL arm
  return TREND_EVENT_WEIGHTS.outcome;
}

/**
 * Rows → `place id → reading`, over the same `rank_events` projection
 * `computeLocalMomentum` reads and with the same exclusions: analytics rows are
 * ranker bookkeeping and are not activity, and an outcome is counted at its own
 * time as well as the impression at `served_at`.
 *
 * Every place that appears in the rows gets a reading, `unknown` included —
 * unlike the momentum map, which omits anything scoring zero. A caller asking
 * "what is the state of this place" needs "unknown" back, not a missing key that
 * it has to interpret.
 */
export function computeTrendStates(
  rows: readonly MomentumRow[],
  nowMs: number, opts: TrendModelOptions = {},  // §84: absent ⇒ v1, byte for byte (golden G2, G10)
): Record<string, TrendReading> { if (opts.model === "v2") return computeTrendStatesNormalised(rows, nowMs, opts.context ?? {}, opts.postAfterVisit);
  const recentSince = nowMs - TREND_RECENT_MS;
  const midSince    = nowMs - TREND_MID_MS;
  const priorSince  = nowMs - TREND_PRIOR_MS;

  // Normalisers: each window's length expressed in 48-hour units, so the three
  // rates are comparable. Without this a 23-day window always looks bigger than
  // a 2-day one and every place reads as "cooling".
  const midWindows   = (TREND_MID_MS - TREND_RECENT_MS) / TREND_RECENT_MS;
  const priorWindows = (TREND_PRIOR_MS - TREND_MID_MS) / TREND_RECENT_MS;

  const acc = new Map<string, { recent: number; mid: number; prior: number }>();
  const bucket = (id: string, atIso: string | null | undefined, w: number) => {
    if (!atIso) return;
    const at = Date.parse(atIso);
    if (!Number.isFinite(at) || at > nowMs || at < priorSince) return;
    const cur = acc.get(id) ?? { recent: 0, mid: 0, prior: 0 };
    if (at >= recentSince) cur.recent += w;
    else if (at >= midSince) cur.mid += w;
    else cur.prior += w;
    acc.set(id, cur);
  };

  for (const r of rows) {
    if (!r?.item_id || r.outcome === "analytics") continue;
    bucket(r.item_id, r.served_at, TREND_EVENT_WEIGHTS.impression);
    if (r.outcome !== "impression") bucket(r.item_id, r.outcome_at ?? null, weightFor(r.outcome));
  }

  // Stamped ONCE, outside the loop, and shared by every reading: the three
  // windows above are the same three windows for every place in this call, and
  // reading the clock per place would let one corpus carry several computation
  // times. `priorSince` is the oldest row that can survive the bucket filter,
  // so it IS the window start rather than a restatement of it.
  const provenance = derivedStoreProvenance({ kind: "bounded", startMs: priorSince, endMs: nowMs }, nowMs, TREND_STATE_VERSIONS);  // §68: the trend kernel's own versions

  const out: Record<string, TrendReading> = {};
  for (const [id, w] of acc) {
    const evidence: TrendEvidence = {
      recentRate: w.recent,
      midRate:    midWindows   > 0 ? w.mid   / midWindows   : 0,
      priorRate:  priorWindows > 0 ? w.prior / priorWindows : 0,
      totalWeight: w.recent + w.mid + w.prior,
    };
    out[id] = { state: classifyTrendState(evidence), evidence, provenance };
  }
  return out;
}

/**
 * `03` §11 — a plain-language trend reason.
 *
 * Fixed text, naming no place, no neighbourhood and no person. §11's own
 * examples interpolate ("Rising quickly in Sukhumvit tonight") and that shape is
 * deliberately not adopted: the neighbourhood of a place is exactly what the
 * sensitive-location policy governs, and there is no ruling here on which
 * locations are safe to name in a public explanation. Fixed text is the honest
 * amount of specificity until there is one — the same decision, for the same
 * reason, as lib/discoveryReasonCodes.
 *
 * `unknown` returns null. A state that is not a claim must not produce a
 * sentence that reads like one.
 */
const TREND_EXPLANATION: Readonly<Partial<Record<DiscoveryTrendState, MessageKey>>> = {
  emerging:     "trend.emerging",
  trending:     "trend.trending",
  established:  "trend.established",
  cooling:      "trend.cooling",
  rediscovered: "trend.rediscovered",
};

export function explainTrendState(state: DiscoveryTrendState, locale: ServerLocale = "en"): string | null {
  const key = TREND_EXPLANATION[state]; return key ? tr(locale, key) : null;
}

/**
 * census-discovery DV-33 / §58 — the CLOSED vocabulary of trend reasons.
 *
 * One machine-readable code per state that IS a claim, and nothing else. Each
 * code names what the classifier above actually compared, so a reason can never
 * say more than the evidence computed: `trend_accelerating` is "recent against
 * the middle window, above the growth factor", not "popular", and not "saved a
 * lot" — the windows sum impressions, saves and outcomes together, so which
 * signal drove a state is NOT computed and no code claims it.
 *
 * `unknown` has no code for the same reason it has no sentence.
 *
 * Appended at the foot of the file: several census citations anchor lines above.
 */
export const TREND_REASON_CODES = [
  "trend_new_activity",
  "trend_accelerating",
  "trend_sustained",
  "trend_slowing",
  "trend_returning",
] as const;
export type TrendReasonCode = (typeof TREND_REASON_CODES)[number];

const TREND_REASON_FOR_STATE: Readonly<Partial<Record<DiscoveryTrendState, TrendReasonCode>>> = {
  emerging:     "trend_new_activity",
  trending:     "trend_accelerating",
  established:  "trend_sustained",
  cooling:      "trend_slowing",
  rediscovered: "trend_returning",
};

/** The reason for a state: its code and its plain-language sentence, or null for `unknown`. */
export function trendReasonFor(state: DiscoveryTrendState, locale: ServerLocale = "en"): { code: TrendReasonCode; text: string } | null {
  const code = TREND_REASON_FOR_STATE[state];
  const text = explainTrendState(state, locale);
  return code && text ? { code, text } : null;
}

/** Is this one of `03` §9's six stages? A stored value outside them is not a state. */
export function isTrendState(v: unknown): v is DiscoveryTrendState {
  return typeof v === "string" && (TREND_STATES as readonly string[]).includes(v);
}

// ── census-discovery §68 (DC-17, lane P21): this kernel's own versions ────────
//
// Stamped on every `TrendReading.provenance` in place of the Compass ranker's
// pair. Before §68 the same computation said `discovery-trend-state-v1` when the
// SQL store ran it and `compass-discovery-2026-09` when this module did (§54.2).

/**
 * The trend ARITHMETIC: the three windows, the 48 h normalisation, the floor,
 * the growth and decline factors and the evaluation order of the six stages.
 * MUST equal `c_model` in `rebuild_place_momentum` (2892, 3410, 3417, 3435),
 * which is what `place_momentum.model_version` stores. Pinned by a test.
 */
export const TREND_STATE_MODEL_VERSION = "discovery-trend-state-v1";

/**
 * What one row contributes — the SAME definition as lib/discoveryLocalMomentum's
 * `LOCAL_MOMENTUM_FEATURE_VERSION` and 3435's `place_momentum.feature_version`
 * (dismiss 0 since §61.17 H1). Pinned equal to both by a test, not imported.
 */
export const TREND_FEATURE_VERSION = "discovery-row-activity-v2";  // §84: renamed from 3435's first spelling so no version NAME contains "weight" (B2); 3435 amended to match

const TREND_STATE_VERSIONS: DerivedStoreVersions = {
  modelVersion:   TREND_STATE_MODEL_VERSION,
  featureVersion: TREND_FEATURE_VERSION,
};

// ── census-discovery §84 (lane W10-R1): the exposure-normalised model ────────
//
// Behind `discovery_trend_normalised_enabled` (3475, seeded FALSE). A caller
// that does not pass `{ model: "v2" }` gets the v1 arithmetic above, unchanged.
// The v2 arithmetic lives in lib/discoveryTrendNormalised; this is its
// adapter to the `TrendReading` shape every consumer already reads.

/** Which trend arithmetic to run. */
export interface TrendModelOptions {
  model?: "v1" | "v2";
  /** v2 only: place context (creator, cell, Trails, age, content class). */
  context?: TrendContext; /** §95 (DV-34): the post-after-visit leg, passed only under discovery_trend_post_convergence_enabled. */ postAfterVisit?: PostAfterVisitInput;
}

/** v2's model: exposure-normalised, independence-capped, six normalisers. MUST equal 3477's `c_model`. */
export const TREND_STATE_MODEL_VERSION_V2 = "discovery-trend-state-v2";

/**
 * v2's per-row contribution: a served row is EXPOSURE (the denominator), an
 * outcome is activity (save 3, other positive 2, dismiss and analytics none),
 * capped per independence cluster. MUST equal 3477's `c_feature` and
 * lib/discoveryLocalMomentum `LOCAL_MOMENTUM_FEATURE_VERSION_V2`.
 */
export const TREND_FEATURE_VERSION_V2 = "discovery-exposure-activity-v3";

const TREND_STATE_VERSIONS_V2: DerivedStoreVersions = {
  modelVersion:   TREND_STATE_MODEL_VERSION_V2,
  featureVersion: TREND_FEATURE_VERSION_V2,
};

function computeTrendStatesNormalised(
  rows: readonly MomentumRow[], nowMs: number, context: TrendContext, postAfterVisit?: PostAfterVisitInput,
): Record<string, TrendReading> {
  const priorSince = nowMs - TREND_PRIOR_MS;
  const provenance = derivedStoreProvenance({ kind: "bounded", startMs: priorSince, endMs: nowMs }, nowMs, postAfterVisit?.status === "ok" ? TREND_STATE_VERSIONS_V2_POST : TREND_STATE_VERSIONS_V2);  // §95.9: the post leg is a different per-row contribution
  const out: Record<string, TrendReading> = {};
  for (const [id, r] of Object.entries(computeTrendStatesV2(rows, nowMs, postAfterVisit ? { context, postAfterVisit } : { context }))) {
    out[id] = { state: r.state, evidence: r.evidence, provenance, lifecycle: r.lifecycle, driver: r.driver };
  }
  return out;
}

/**
 * DV-33 (D-W10-R1-9, D-W10-R1-10): the v2 sentence — what drove the claim, and
 * the neighbourhood only when the caller has established that naming it is
 * allowed (lib/discoveryTrendExplanation's k-floor). Without a driver it is
 * v1's sentence. Mirrored, without the neighbourhood, by 3477's stored
 * `reason` (src/test/discoveryTrendNormalised.test.ts N-SQL).
 */
export function explainTrendReading(state: DiscoveryTrendState, driver: TrendDriver | null, neighbourhood: string | null = null, locale: ServerLocale = "en"): string | null {
  const say = (here: MessageKey, inArea: MessageKey) => (neighbourhood ? tr(locale, inArea, { area: neighbourhood }) : tr(locale, here));
  switch (state) {
    case "emerging":
      return driver === "trip_adds" ? say("trend.emergingTrips", "trend.emergingTripsIn")
        : driver === "saves" ? say("trend.emergingSaves", "trend.emergingSavesIn")
        : say("trend.emergingGroups", "trend.emergingGroupsIn");
    case "trending":
      return driver === "trip_adds" ? say("trend.trendingTrips", "trend.trendingTripsIn")
        : driver === "saves" ? say("trend.trendingSaves", "trend.trendingSavesIn")
        : say("trend.trendingGroups", "trend.trendingGroupsIn");
    case "established":
      return driver === "trip_adds" ? say("trend.establishedTrips", "trend.establishedTripsIn")
        : driver === "saves" ? say("trend.establishedSaves", "trend.establishedSavesIn")
        : say("trend.established", "trend.establishedIn");
    case "cooling":
      return say("trend.cooling", "trend.coolingIn");
    case "rediscovered":
      return driver === "trip_adds" ? say("trend.rediscoveredTrips", "trend.rediscoveredTripsIn")
        : driver === "saves" ? say("trend.rediscoveredSaves", "trend.rediscoveredSavesIn")
        : say("trend.rediscovered", "trend.rediscoveredIn");
    default:
      return null;
  }
}

/** DV-33: the closed driver vocabulary served beside a reason code. */
export const TREND_DRIVER_CODES = ["trend_driver_trip_adds", "trend_driver_saves", "trend_driver_independent_groups"] as const;
export type TrendDriverCode = (typeof TREND_DRIVER_CODES)[number];
export function trendDriverCode(driver: TrendDriver | null | undefined): TrendDriverCode | null {
  return driver === "trip_adds" ? "trend_driver_trip_adds" : driver === "saves" ? "trend_driver_saves"
    : driver === "independent_groups" ? "trend_driver_independent_groups" : null;
}

// ── census-discovery §93 (lane W11-X1): H-W10T-1 — a suppressed PLACE is not a trend claim ──
//
// `11` §8's trend integrity review (3486, D-W10T-11) records a verdict per
// subject; the newest is in force. A Trail's `suppressed` already reached
// GET …/trending (§86). A PLACE's did not reach the classifier. It does now:
// every reading that could publish something — a claim (any state but
// `unknown`), or a v2 reading the rediscovery retest could pick — is answered by
// services/trails/TrailService.readTrendReviewVerdicts(sc, "place", ids) in bounded batches, where
// each id is the trend store's own place key (rank_events.item_id =
// place_momentum.place_id, e.g. `db/<uuid>`, `node/<n>`), verbatim (D-W11X1-5).
//
//   suppressed  the reading is kept, as NO CLAIM: `unknown`, lifecycle
//               `inactive`, no driver — so trendReasonFor answers null (no
//               reason code, no sentence), no list names it, and the retest
//               never picks it (isRetestCandidate refuses `inactive`)
//   unread      FAIL CLOSED: the reading is removed — "not computed", never a
//               claim the review might have withdrawn (D-W10T-11: "an
//               unreadable review answers null, never a claim")
//   none        unchanged; when every answer is `none` the SAME object returns
//
// 3486 absent is `none` inside readTrendReviewVerdict (no review can exist).
// The reader is imported on call, not at the top: TrailService imports
// lib/discoveryLocalMomentum, which imports this module, so a static import
// would close a module cycle (see the note on the imports above).

export type PlaceTrendReviewVerdict = "suppressed" | "none" | "unread";
export type PlaceTrendReviewReader = (sc: any, subjectKind: "place", subjectId: string) => Promise<PlaceTrendReviewVerdict>;

/** The newest review's effect for each id; any throw from the reader reads `unread`. */
export async function readPlaceTrendReviews(
  sc: any, placeIds: readonly string[], read?: PlaceTrendReviewReader,
): Promise<Map<string, PlaceTrendReviewVerdict>> {
  const out = new Map<string, PlaceTrendReviewVerdict>();
  const ids = [...new Set(placeIds)];
  if (ids.length === 0) return out;
  if (!read) return readPlaceTrendReviewsBatched(sc, ids, out);
  await Promise.all(ids.map(async (id) => {
    let v: PlaceTrendReviewVerdict;
    try { v = sc ? await read(sc, "place", id) : "unread"; } catch { v = "unread"; }
    out.set(id, v === "suppressed" || v === "none" ? v : "unread");
  }));
  return out;
}

/** Could this reading publish anything — a claim, or a retest pick? */
function readingMayPublish(r: TrendReading): boolean {
  return r.state !== "unknown" || (r.lifecycle !== undefined && r.lifecycle !== "inactive");
}

/** H-W10T-1 on computed readings (the served modifiers and the retest pool). */
export async function applyPlaceTrendReviews(
  sc: any, readings: Record<string, TrendReading>, read?: PlaceTrendReviewReader,
): Promise<Record<string, TrendReading>> {
  const ids = Object.keys(readings).filter((id) => readingMayPublish(readings[id]!));
  if (ids.length === 0) return readings;
  const verdicts = await readPlaceTrendReviews(sc, ids, read);
  if ([...verdicts.values()].every((v) => v === "none")) return readings;
  const out: Record<string, TrendReading> = { ...readings };
  for (const [id, v] of verdicts) {
    if (v === "unread") delete out[id];
    else if (v === "suppressed") out[id] = { ...readings[id]!, state: "unknown", lifecycle: "inactive", driver: null };
  }
  return out;
}

/** The stored-row shape the trend API reads (`place_momentum`), as far as a review touches it. */
export interface ReviewablePlaceTrendRow { place_id: string; trend_state: string; lifecycle_state?: string | null; driver?: string | null }

/** H-W10T-1 on STORED rows (the trend API's explanations and lists), with the same three answers. */
export async function applyPlaceTrendReviewsToRows<R extends ReviewablePlaceTrendRow>(
  sc: any, rows: readonly R[], read?: PlaceTrendReviewReader,
): Promise<R[]> {
  const ids = rows.filter((r) => r.trend_state !== "unknown").map((r) => r.place_id);
  if (ids.length === 0) return [...rows];
  const verdicts = await readPlaceTrendReviews(sc, ids, read);
  const out: R[] = [];
  for (const r of rows) {
    const v = verdicts.get(r.place_id);
    if (v === "unread") continue;
    if (v === "suppressed") out.push({ ...r, trend_state: "unknown", ...("lifecycle_state" in r ? { lifecycle_state: "inactive" } : {}), ...("driver" in r ? { driver: null } : {}) });
    else out.push(r);
  }
  return out;
}

// ── census-discovery §95.9 (lane W11-X3): the post-after-visit leg's versions ──
//
// With discovery_trend_post_convergence_enabled ON (and the Memory read
// answered), the v2 reading also counts "visitors post afterward" (D-W11X3-2).
// That changes what a row contributes to convergence, so it is a different
// feature version — the in-process reading and 3497's stored rows both carry
// it. MUST equal 3497's `c_feature_post`. The model is unchanged.
export const TREND_FEATURE_VERSION_V2_POST = "discovery-exposure-activity-v3+post-after-visit-v1";

const TREND_STATE_VERSIONS_V2_POST: DerivedStoreVersions = {
  modelVersion:   TREND_STATE_MODEL_VERSION_V2,
  featureVersion: TREND_FEATURE_VERSION_V2_POST,
};

// Injected readers above keep their single-ID contract. The production
// path shares the Trail owner's bounded batches and newest-verdict rule.
async function readPlaceTrendReviewsBatched(
  sc: any, ids: readonly string[], out: Map<string, PlaceTrendReviewVerdict>,
): Promise<Map<string, PlaceTrendReviewVerdict>> {
  if (!sc) { for (const id of ids) out.set(id, "unread"); return out; }
  try {
    const m = await import("../services/trails/TrailService.js");
    const verdicts = await m.readTrendReviewVerdicts(sc, "place", ids);
    for (const id of ids) { const v = verdicts.get(id); out.set(id, v === "suppressed" || v === "none" ? v : "unread"); }
  } catch {
    for (const id of ids) out.set(id, "unread");
  }
  return out;
}

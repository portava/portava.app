/**
 * CompassPipeline — Phase 2 single-entry-point orchestrator.
 *
 * Runs the gates in strict order for a batch of items:
 *   1. Safety Filter    → hard-block (fail-CLOSED on exceptions)
 *   2. Eligibility      → soft-reject (fail-OPEN on exceptions)
 *   2b. Live constraints → IG-07: Live intel as HARD constraints BEFORE ranking
 *                          (exclude / demote, fail-closed, gated OFF by default;
 *                          see CompassLiveConstraints.ts). An excluded item is
 *                          never scored, so no score can override it (AT-14).
 *   2c. Safety attention → Trips §17: while a SEVERE SAFETY STATE holds the
 *                          traveller's attention (an active Safe Return
 *                          session), commercial and entertainment candidates
 *                          are withheld and only safety/logistics ones are
 *                          scored. UNGATED — no flag, no projection. See
 *                          CompassSafetyAttention.ts.
 *   3. Privacy Guard    → sanitise (strip GPS, hotel addr, admin notes, etc.)
 *   4. Scoring Engine   → rank (per-type weighted formula), plus the SHARED
 *                          platform projections for the turn in flight
 *                          (census-compass CCL-05): the nine-context kernel and,
 *                          behind its own flag, the opportunity projections,
 *                          as bounded named ranking factors. See the block at
 *                          `askProjections` below.
 *   5. Plan B           → next-best same-category alternative for every pick a
 *                          live constraint took out or displaced.
 *
 * Feature flags are loaded once per pipeline call and shared across all gates.
 *
 * Returns only items that passed all gates, sorted by finalScore descending.
 *
 * Injectable gate functions (via _overrides) allow unit tests to verify
 * orchestration order and gate interactions without real DB or external calls.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CompassItem, CompassProfile, CompassContext } from "./types.js";
import { runSafetyFilter } from "./CompassSafetyFilter.js";
import { runEligibilityCheck } from "./CompassEligibilityEngine.js";
import { sanitizeItem } from "./CompassPrivacyGuard.js";
import { kernelRankingForItem, scoreItem, writeScoreLogs, type ScoreLogRow, type ScoreResult } from "./CompassScoringEngine.js";
import { currentAskProjections, type AskRankingProjections } from "./CompassPlatformContext.js";
import {
  annotateCandidate,
  loadMemoryPreferenceTags,
  type RankingFactor,
} from "./CompassRecommendationEngine.js";
import { getCityWorldModel, worldModelBoostForItem } from "./CompassGraphEngine.js";
import {
  computePlanB,
  prepareLiveIntelStage,
  type LiveConstraintDecision,
  type LiveIntelAnnotation,
  type LiveIntelStageOverrides,
  type PlanBConstrainedCandidate,
  type PlanBEntry,
} from "./CompassLiveConstraints.js";
import {
  applySafetyAttention, attentionTermsOf,
  safetyAttentionFrom,
  safetyAttentionOnTheWire,
  SUPPRESSIBLE_ITEM_TYPES,
  type SafetyAttentionReading,
} from "./CompassSafetyAttention.js";
import { logger } from "../lib/logger.js";
import { fetchCompassFlags } from "./flags.js";

export interface PipelineResult {
  item:             CompassItem;
  finalScore:       number;
  safetyPassed:     true;
  eligiblePassed:   true;
  privacySanitized: true;
  /** Phase 7 — personal-fit score (0–100), independent of popularity. */
  compassMatch:     number;
  /** Phase 7 — community popularity score (0–100), viewer-independent. */
  communityScore:   number;
  /** Phase 7 — grounded factors that produced this ranking. */
  rankingFactors:   RankingFactor[];
  /**
   * IG-07 — live-intel annotation (constraint, forecasts, lines). Present only
   * when the live stage ran AND at least one qualifying envelope was served for
   * this item's canonical subject. Absent ⇒ "unknown", never "assumed fine".
   */
  liveIntel?:       LiveIntelAnnotation;
}

/** IG-07 decision-exposure record for a candidate a Live constraint excluded. */
export interface LiveExclusionRecord {
  itemId:   string;
  itemType: string;
  decision: LiveConstraintDecision;
}

/**
 * IG-07 — what the live stage did this call (§24 "recommendation candidates
 * before/after hard constraints"). `ran` is false when the gate was off, no DB,
 * or Live may not be served — in which case every list is empty and the
 * pipeline output is identical to the pre-IG-07 behaviour.
 */
export interface PipelineLiveConstraintsSummary {
  ran:             boolean; /** When the live claims that this page rests on were read; absent if it rests on none. */ readAt?: string;
  subjectsChecked: number;
  subjectsSkipped: number;
  excluded:        LiveExclusionRecord[];
  demoted:         Array<{ itemId: string; itemType: string; decision: LiveConstraintDecision }>;
  planB:           PlanBEntry[];
}

/**
 * CCL-05 — decision exposure for the shared projections, the same way
 * `liveConstraints` exposes the live stage. `consumed` false means no turn
 * established projections for this run (the feed, a job, a pre-CCL-05 caller):
 * every count is 0 and the ranking is byte-for-byte the pre-CCL-05 ranking.
 */
export interface PipelineSharedProjectionsSummary {
  consumed:          boolean;
  /** Candidates the kernel carried a subject for. */
  subjectsMatched:   number;
  /** Candidates the projections actually moved (boost > 0). */
  boosted:           number;
  /**
   * Opportunity projections available to the ranker — null when the caller's
   * `opportunity_engine_enabled` read did not admit them. Null ≠ 0.
   */
  opportunitiesSeen: number | null;
}

export interface PipelineSummary {
  inputCount:    number;
  blockedCount:  number;
  rejectedCount: number;
  passedCount:   number;
  results:       PipelineResult[];
  /** IG-07 — candidates a Live hard constraint excluded before ranking. */
  liveExcludedCount: number;
  liveConstraints:   PipelineLiveConstraintsSummary;
  /**
   * Trips §17 — the severe-safety switch as consulted for this viewer, and how
   * many commercial/entertainment candidates it withheld before scoring.
   */
  safetyAttention:   ReturnType<typeof safetyAttentionOnTheWire>;
  /** CCL-05 — what the shared platform projections contributed to this ranking. */
  sharedProjections: PipelineSharedProjectionsSummary;
}

/** Injectable gate overrides for testing (do not use in production). */
export interface PipelineTestOverrides {
  safetyFilter?: (
    item: CompassItem,
    profile: CompassProfile,
    db: SupabaseClient | null,
    flags: Record<string, boolean>,
  ) => { allowed: boolean; reason?: string };
  eligibilityCheck?: (
    item: CompassItem,
    profile: CompassProfile,
    context: CompassContext,
    db: SupabaseClient | null,
    flags: Record<string, boolean>,
  ) => { eligible: boolean; reason?: string };
  scoreItem?: (
    item: CompassItem,
    profile: CompassProfile,
    context: CompassContext,
    db: SupabaseClient | null,
  ) => ScoreResult;
  /** IG-07 — synthetic envelopes / fixed clock / tolerances for the live stage. */
  liveIntel?: LiveIntelStageOverrides;
}

/**
 * Load all COMPASS_ feature flags for this pipeline run.
 *
 * This used to be its own copy of the query, with its own `try/catch` that
 * never fired (supabase-js RESOLVES on a database error) and its own answer for
 * a failed read: an empty map, i.e. "every flag off". That is safe for the
 * capability flags and it is NOT safe for `COMPASS_<TYPE>_SAFETY_BLOCK`, which
 * rule 15 of runSafetyFilter — fed from this very map — reads as an emergency
 * stop. An empty map lifted every one of those stops.
 *
 * It now delegates to compass/flags.ts `fetchCompassFlags`, the single loader
 * shared with CompassFrontLoadEngine and this module's own `getFlags`, so all
 * three agree on what unreadable means. Deliberately the UNCACHED entry point:
 * the pipeline wants the live flag state for the batch it is about to score,
 * not a value up to 30 s old.
 */
async function loadFlags(db: SupabaseClient | null, unread?: Set<string>): Promise<Record<string, boolean>> {
  const load = await fetchCompassFlags(db);
  if (!load.ok) { unread?.add("switches");
    logger.warn(
      { err: load.error },
      "Compass feed: COMPASS_* feature flag lookup failed — degraded to the fail-safe answer " +
        "(see compass/flags.ts fetchCompassFlags)",
    );
  }
  return load.flags;
}

/**
 * Run the full Compass pipeline on a batch of items.
 *
 * @param items          Raw content items (unsanitized, unscored)
 * @param profile        The calling user's Compass profile (from Phase 1)
 * @param context        The resolved Compass context (from Phase 1)
 * @param db             Optional Supabase client for audit logging and flag loads
 * @param _testOverrides Injectable gate functions for unit tests only. `unread`, the last parameter, is filled with what could not be read and therefore holds candidates back
 * @returns              PipelineSummary with results sorted by finalScore descending
 */
export async function runPipeline(
  items: CompassItem[],
  profile: CompassProfile,
  context: CompassContext,
  db: SupabaseClient | null = null,
  _testOverrides?: PipelineTestOverrides,
  circleMemoryTags?: Set<string>, choices?: CompassChoices, unread?: Set<string>,
): Promise<PipelineSummary> { const asked = items.length; ({ items, profile } = await withChosen(items, profile, db, choices, unread)); // Gate 0: the Compass Preferences page, see the end of this file
  // Pre-load feature flags once for the whole batch
  const flags = await loadFlags(db, unread);

  // Phase 7 — load memory-derived preference tags once per pipeline call.
  // Callers may pass pre-gated circle-scoped group memory tags (group
  // recommendations); those are kept separate so hits ground a
  // group-specific factor label, while the boost stays bounded either way.
  const memoryTags = await loadMemoryPreferenceTags(db, profile.userId);

  // Phase 15 — load the Destination World Model for the viewer's city once
  // per pipeline call. Fail-soft: a missing model contributes zero boost.
  const worldModel = await getCityWorldModel(db, profile.currentCity ?? null);
  const now = new Date();

  // CCL-05 — the shared platform projections for the turn in flight.
  //
  // `docs/specs/upgrades-v2/01-COMPASS-v2.md:13` puts them BETWEEN context
  // assembly and this, the existing ranking owner; census-compass §26.3 held
  // the row open on exactly that gap ("The ranking owner, CompassPipeline,
  // still ranks without them"). `/compass/ask` establishes them around its
  // tool-calling loop (routes/compass.ts, `runWithAskProjections`), so they
  // arrive here without CompassTools — which merely forwards candidates — having
  // to carry a kernel it has no use for.
  //
  // Read ONCE per batch: every candidate in this run is ranked against the same
  // turn's world. A caller that established none reads null and ranks exactly as
  // it did before CCL-05 — no boost, and no invented factor.
  let askProjections: AskRankingProjections | null = null;
  try {
    askProjections = currentAskProjections();
  } catch (err) {
    // Not swallowed: the projections are an INPUT to the rank, so a failure to
    // read them is reported and then degraded honestly to "no projections".
    logger.warn({ err }, "Compass pipeline: shared projections unreadable — ranking without them (CCL-05)");
    askProjections = null;
  }
  let kernelSubjectsMatched = 0;
  let kernelBoosted = 0;

  const safetyFn     = _testOverrides?.safetyFilter     ?? runSafetyFilter;
  const eligibilityFn = _testOverrides?.eligibilityCheck ?? runEligibilityCheck;
  const scoreFn      = _testOverrides?.scoreItem         ?? scoreItem;

  let blockedCount  = 0;
  let rejectedCount = asked - items.length;
  const results: PipelineResult[] = [];

  // Gates 1 + 2 first, for the whole batch, so the live stage reads intel only
  // for candidates that are still in play.
  const survivors: CompassItem[] = [];
  for (const item of items) {
    // Gate 1: Safety Filter (fail-CLOSED)
    const safety = safetyFn(item, profile, db, flags);
    if (!safety.allowed) {
      blockedCount++;
      continue;
    }

    // Gate 2: Eligibility Engine (fail-OPEN)
    const eligibility = eligibilityFn(item, profile, context, db, flags);
    if (!eligibility.eligible) {
      rejectedCount++;
      continue;
    }
    survivors.push(item);
  }

  // Gate 2c (Trips §17, census-compass CT-11): while a severe safety state has
  // the traveller's attention, a commercial or entertainment candidate is
  // withheld HERE — before the live stage reads intel for it and before it is
  // sanitised or scored. It is never scored, so no score can put it back, which
  // is the same ordering rule AT-14 gives the live exclusions below.
  //
  // `profile.safeReturnActive` is the safe_return_sessions read the profile
  // already carries, so this stage adds no query. Only the "go out and spend"
  // item types are governed; a notification, a person or a trip passes.
  const safetyReading: SafetyAttentionReading = safetyAttentionFrom(profile.safeReturnActive === true);
  const safetyHeld = applySafetyAttention(
    survivors,
    safetyReading,
    // The descriptive fields a candidate adapter fills in. `type` is included
    // deliberately: a `hidden_gem` names no category of its own, and the type
    // word is the only term some adapters supply.
    //
    // The same words judge a list that was kept and a card on a screen
    // (`offeredDuring` in CompassSafetyAttention.ts), so that a card which this
    // gate withholds leaves those as well.
    //
    attentionTermsOf,
    { suppressible: (it) => SUPPRESSIBLE_ITEM_TYPES.has(it.type) },
  );
  const attended = safetyHeld.kept;

  // Gate 2b (IG-07): Live intel as HARD constraints, BEFORE privacy/scoring.
  // Null whenever the stage may not run (gate off / Live not servable) — then
  // nothing below changes. A stage failure is contained: it never throws into
  // the feed and never fabricates a claim.
  let liveStage: Awaited<ReturnType<typeof prepareLiveIntelStage>> = null;
  try {
    liveStage = await prepareLiveIntelStage(db, attended, profile, _testOverrides?.liveIntel);
  } catch (err) {
    logger.warn({ err }, "Compass pipeline: live-intel stage failed — continuing without live constraints");
    liveStage = null;
  }
  const liveExcluded: LiveExclusionRecord[] = [];
  const liveDemoted: PipelineLiveConstraintsSummary["demoted"] = [];

  const scoreLogs: ScoreLogRow[] = [];
  for (const item of attended) {
    const liveIntel = liveStage?.annotations.get(item.id);

    // A Live EXCLUSION removes the candidate here — before it is sanitised or
    // scored. scoreItem is never called for it (no audit row), and there is no
    // score for any later stage to add back. This is AT-14.
    if (liveIntel?.constraint?.kind === "exclude") {
      liveExcluded.push({ itemId: item.id, itemType: String(item.type), decision: liveIntel.constraint });
      continue;
    }

    // Gate 3: Privacy Guard
    const sanitized = sanitizeItem(item, profile, db);

    // Gate 4: Scoring Engine
    const scored = scoreFn(sanitized, profile, context, db, scoreLogs);

    // Phase 7 — Compass Match / Community Score / grounded ranking factors.
    // The memory-derived preference boost is bounded (0–5) so memories can
    // nudge but never dominate the rank.
    const annotation = annotateCandidate(sanitized, profile, memoryTags, circleMemoryTags);

    // Phase 15 — bounded, time-aware Destination World Model boost. The same
    // item ranks differently on a Friday night vs a Monday morning when the
    // city's graph history says its category peaks in the current time slice.
    const wm = worldModelBoostForItem(sanitized, worldModel, now);
    let rankingFactors = wm.factor
      ? [...annotation.factors, wm.factor, ...(wm.seasonFactor ? [wm.seasonFactor] : [])]  // census-discovery §47 (DV-18): the season addend is already IN wm.boost (CompassGraphEngine worldModelBoostForItem), so its factor is reported, not added — no score moves
      : [...annotation.factors, ...(wm.seasonFactor ? [wm.seasonFactor] : [])];

    // CCL-05 — the shared world / experience / forecast / opportunity
    // projections, valued for THIS candidate. Bounded and named, the same shape
    // the world-model boost above uses; zero and factor-less whenever the
    // kernel carries nothing about this candidate, could not look, or the
    // viewer declared no preference to rank by.
    const kernelRank = kernelRankingForItem(sanitized, askProjections);
    if (kernelRank.subjectId !== null) kernelSubjectsMatched++;
    if (kernelRank.boost > 0) {
      kernelBoosted++;
      rankingFactors = [...rankingFactors, ...kernelRank.factors];
    }

    // IG-07 — a Live DEMOTION (queue above tolerance, packed vs quiet intent)
    // and any 'emerging' soft influence subtract a documented, bounded penalty;
    // the grounded live factors join the "Why this" factors.
    let livePenalty = 0;
    if (liveIntel) {
      livePenalty = liveIntel.penalty;
      if (liveIntel.factors.length > 0) rankingFactors = [...rankingFactors, ...liveIntel.factors];
      if (liveIntel.constraint?.kind === "demote") {
        liveDemoted.push({ itemId: item.id, itemType: String(item.type), decision: liveIntel.constraint });
      }
    }

    const result: PipelineResult = {
      item:             sanitized,
      finalScore:       Math.max(0, scored.finalScore + annotation.memoryBoost + wm.boost + kernelRank.boost - livePenalty),
      safetyPassed:     true,
      eligiblePassed:   true,
      privacySanitized: true,
      compassMatch:     annotation.compassMatch,
      communityScore:   annotation.communityScore,
      rankingFactors,
    };
    if (liveIntel) result.liveIntel = liveIntel;
    results.push(result);
  }

  void writeScoreLogs(db, scoreLogs);

  // Sort by finalScore descending
  results.sort((a, b) => b.finalScore - a.finalScore);

  // Gate 5 (IG-07): Plan B — the next-best same-category alternative for each
  // pick a Live constraint excluded or displaced. Excluded candidates never had
  // a score (they were never scored); demoted ones carry their pre-penalty score
  // so "did the constraint change the pick?" is decided honestly.
  let planB: PlanBEntry[] = [];
  if (liveStage && (liveExcluded.length > 0 || liveDemoted.length > 0)) {
    const excludedItems = new Map(attended.map((i) => [i.id, i] as const));
    const constrained: PlanBConstrainedCandidate[] = [
      ...liveExcluded.map((e) => ({
        item: excludedItems.get(e.itemId)!,
        decision: e.decision,
        finalScore: null,
        unconstrainedScore: null,
      })),
      ...results
        .filter((r) => r.liveIntel?.constraint?.kind === "demote")
        .map((r) => ({
          item: r.item,
          decision: r.liveIntel!.constraint!,
          finalScore: r.finalScore,
          unconstrainedScore: r.finalScore + r.liveIntel!.penalty,
        })),
    ];
    planB = computePlanB(
      constrained,
      results.map((r) => ({ item: r.item, finalScore: r.finalScore, hasHardConstraint: !!r.liveIntel?.constraint })),
    );
    // §24 required log: candidates before/after hard constraints — counts and
    // reason codes only; no item content, no location, no identity.
    logger.info(
      {
        survivors: survivors.length,
        subjectsChecked: liveStage.subjectsChecked,
        excluded: liveExcluded.map((e) => e.decision.reasonCode),
        demoted: liveDemoted.map((d) => d.decision.reasonCode),
        planB: planB.length,
      },
      "Compass pipeline: live constraints applied",
    );
  }

  return {
    inputCount:   asked,
    blockedCount,
    rejectedCount,
    passedCount:  results.length,
    results,
    liveExcludedCount: liveExcluded.length,
    liveConstraints: {
      ran:             liveStage !== null, ...(liveStage?.annotations.size ? { readAt: liveStage.now.toISOString() } : {}),
      subjectsChecked: liveStage?.subjectsChecked ?? 0,
      subjectsSkipped: liveStage?.subjectsSkipped ?? 0,
      excluded:        liveExcluded,
      demoted:         liveDemoted,
      planB,
    },
    safetyAttention: safetyAttentionOnTheWire(safetyReading, safetyHeld.withheld),
    sharedProjections: {
      consumed:          askProjections !== null,
      subjectsMatched:   kernelSubjectsMatched,
      boosted:           kernelBoosted,
      // null ≠ 0: null is "the flag did not admit the opportunity half",
      // 0 is "it did, and nothing was promoted".
      opportunitiesSeen: askProjections?.opportunities ? askProjections.opportunities.length : null,
    },
  };
}

// Declared below so that no cited line above moves; ESM hoists imports.
import { choicesForRecommendations, keepRecommendations, type Recommended } from "../lib/recommendationChoices.js";
import { withChoices } from "./CompassProfileService.js"; import { CLOSED_CHOICES, type CompassChoices } from "../lib/compassChoices.js";

/**
 * What the person chose on the Compass Preferences page. Read on every run and
 * never from the cached profile: another server may just have saved it.
 * `known`: read a moment ago, for a search by name.
 */
async function withChosen(items: CompassItem[], profile: CompassProfile, db: SupabaseClient | null, known?: CompassChoices, unread?: Set<string>) {
  if (!db) return { items, profile };
  const choices = known ?? await choicesForRecommendations(db, profile.userId); if (choices === CLOSED_CHOICES) unread?.add("choices");
  const kept = await keepRecommendations(db, profile.userId, items, recommendedItem, { choices, notRead: () => unread?.add("authors") });
  return {
    profile: withChoices(profile, choices),
    // The language of a text counts only for somebody who chose languages.
    items: choices.preferredLanguages.length === 0 ? kept : kept.map((item) => {
      const written = item["originalLanguage"];
      return item.languageCode || typeof written !== "string" ? item : { ...item, languageCode: written.split("-")[0] };
    }),
  };
}

/** A candidate as the choices look at it. */
export function recommendedItem(item: CompassItem): Recommended {
  const data = (item["data"] ?? {}) as Record<string, unknown>, feedback = (item["feedback"] ?? {}) as Record<string, unknown>;
  return {
    kind: item.type, authorId: item.authorId ?? item.targetUserId ?? item["submittedBy"],
    // The category of a post or a gem without one is only the word for its type.
    labels: [item["category"] === item.type ? null : item["category"], item.interestTags, item["choiceTags"], feedback["category"]],
    title: item["title"], text: item.contentBody, visibility: data["visibility"],
    budgetStyle: (item["budgetStyle"] as Recommended["budgetStyle"]) ?? null,
  };
}

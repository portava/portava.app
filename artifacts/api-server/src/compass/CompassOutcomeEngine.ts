/**
 * CompassOutcomeEngine — Phase 14 outcome learning.
 *
 * Tracks the full recommendation outcome chain:
 *   recommended → viewed → saved → went → stayed → liked → invited →
 *   made_memory → returned
 *
 * Each realized stage is tied back to the originating recommendation record
 * in compass_served_recommendations (which persists the predicted Compass
 * Match at delivery time inside ranking_factors). Recording an outcome:
 *
 *   1. Resolves the originating served-recommendation row — either directly
 *      via the signed recommendationId token, or by (user, item) lookup for
 *      organic signals (saves, RSVPs, likes, stamps, invites, return visits)
 *      that arrive without a token.
 *   2. Inserts a deduplicated row into compass_outcome_events (one row per
 *      user + item + stage within the link window, whatever the receipt).
 *   3. Re-scores the realized outcome chain (0–100) against the predicted
 *      Compass Match, and when the |delta| crosses the feedback threshold,
 *      nudges the user's category weight for that item's category — the same
 *      per-user weight surface the ranking pipeline already consumes
 *      (compass_user_preferences.category_weights via profile.categoryWeights)
 *      — so prediction error feeds directly back into ranking.
 *
 * Value delivered (north-star aggregate):
 *   computeValueDelivered() aggregates the outcome chain into value points
 *   per stage. It is explicitly built from realized real-world outcomes
 *   (went, stayed, made_memory, returned…), NEVER from chat length or
 *   session time.
 *
 * All entry points are fail-soft: outcome recording must never break the
 * signal route that triggered it.
 */

import { useAtomicOutcomes, recordAtomicOutcome, withdrawAtomicOutcome } from "./CompassOutcomeTransition.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { probeSchemaReadiness } from "../lib/capability/schemaCapability.js"; import { readAllByIdKeyset } from "../lib/keysetRead.js";
import { COMPASS_CONVERSATION_PHASE1 } from "../services/compass/CompassConversationService.js";

// ── Outcome chain ─────────────────────────────────────────────────────────────

export const OUTCOME_STAGES = [
  "viewed",
  "saved",
  "went",
  "stayed",
  "liked",
  "invited",
  "made_memory",
  "returned",
] as const;

export type OutcomeStage = typeof OUTCOME_STAGES[number];

/**
 * Realized-fit value of each stage on the same 0–100 scale as the predicted
 * Compass Match. The realized score of a chain is the MAX stage value reached
 * — deeper stages indicate the recommendation delivered more real value.
 */
export const STAGE_FIT_VALUE: Record<OutcomeStage, number> = {
  viewed:      15,
  saved:       35,
  went:        65,
  stayed:      75,
  liked:       70,
  invited:     85,
  made_memory: 95,
  returned:    100,
};

/**
 * Value-delivered points per stage — the north-star aggregate is the sum of
 * these across all recorded outcomes. Weighted toward real-world outcomes
 * (going, staying, making memories, returning), not screen engagement.
 */
export const STAGE_VALUE_POINTS: Record<OutcomeStage, number> = {
  viewed:      1,
  saved:       3,
  went:        8,
  stayed:      10,
  liked:       5,
  invited:     8,
  made_memory: 10,
  returned:    12,
};

/** |realized − predicted| must reach this before a ranking-weight nudge fires. */
export const FIT_DELTA_THRESHOLD = 20;

/** Per-outcome weight nudge magnitude (bounded ±10 total, same as feedback). */
const WEIGHT_NUDGE_STEP = 1;

/** Only link organic signals to recommendations served within this window. */
const LINK_WINDOW_DAYS = 30;

// ── Types ─────────────────────────────────────────────────────────────────────

export interface RecordOutcomeRequest {
  /** Signed recommendation token (preferred — exact provenance). */
  recommendationId?: string;
  /** Entity id — used to find the most recent served recommendation. */
  itemId?: string;
  stage: OutcomeStage;
  /** Where the signal came from, e.g. "route:saves", "client". */
  source?: string;
}

export interface RecordOutcomeResult {
  recorded: boolean;
  reason?: "no_recommendation" | "duplicate" | "db_unavailable" | "error" | "revoked";
  recommendationId?: string;
  predictedMatch?: number | null;
  realizedScore?: number;
  fitDelta?: number | null;
  weightAdjusted?: boolean;
}

interface ServedRecRow {
  recommendation_id: string;
  item_id: string;
  item_type: string;
  ranking_factors: Record<string, unknown> | null;
}

// ── Recommendation resolution ─────────────────────────────────────────────────

/**
 * CPV2-11 — is the lineage schema (2997) applied here? Probed through
 * lib/capability (memoised per client). `revoked_at` and `weight_nudge` are
 * named only when this says yes; a build carrying 2997 runs unchanged against
 * a database without it, and revocation REFUSES rather than pretending.
 */
export async function lineageSchemaReady(db: SupabaseClient | any): Promise<boolean> {
  // The capability rides COMPASS_ENABLED (its `flag`); the probe is the guard.
  const r = await probeSchemaReadiness(db, COMPASS_CONVERSATION_PHASE1);
  return r.state === "ready";
}
/** The flag the lineage capability is registered under: "COMPASS_ENABLED". */
export const LINEAGE_CAPABILITY_FLAG: string = COMPASS_CONVERSATION_PHASE1.flag;

async function resolveServedRecommendation(
  db: SupabaseClient,
  userId: string,
  req: RecordOutcomeRequest,
  lineage: boolean,
): Promise<(ServedRecRow & { revoked_at?: string | null }) | null> {
  // Two literal column lists (the flag-schema ratchet reads them statically):
  // the lineage column is named only where the probe found it.
  if (req.recommendationId) {
    const { data } = lineage
      ? await db.from("compass_served_recommendations").select("recommendation_id, item_id, item_type, ranking_factors, revoked_at")
          .eq("user_id", userId).eq("recommendation_id", req.recommendationId).maybeSingle()
      : await db.from("compass_served_recommendations").select("recommendation_id, item_id, item_type, ranking_factors")
          .eq("user_id", userId).eq("recommendation_id", req.recommendationId).maybeSingle();
    return (data as ServedRecRow | null) ?? null;
  }

  if (req.itemId) {
    const cutoff = new Date(Date.now() - LINK_WINDOW_DAYS * 86_400_000).toISOString();
    const { data } = lineage
      ? await db.from("compass_served_recommendations").select("recommendation_id, item_id, item_type, ranking_factors, revoked_at")
          .eq("user_id", userId).eq("item_id", req.itemId).gte("created_at", cutoff).order("created_at", { ascending: false }).limit(1)
      : await db.from("compass_served_recommendations").select("recommendation_id, item_id, item_type, ranking_factors")
          .eq("user_id", userId).eq("item_id", req.itemId).gte("created_at", cutoff).order("created_at", { ascending: false }).limit(1);
    return ((data as ServedRecRow[] | null) ?? [])[0] ?? null;
  }

  return null;
}

export const REVOCATION_REASONS = ["user_withdrawn", "consent_withdrawn", "place_unavailable", "operator"] as const;
export type RevocationReason = (typeof REVOCATION_REASONS)[number];

export type RevokeResult =
  | { revoked: true; recommendationId: string; outcomesRemoved: number; weightsReversed: Record<string, number>; outcomesKept?: KeptOutcome[] }
  | { revoked: false; reason: "db_unavailable" | "schema_not_applied" | "no_recommendation" | "already_revoked" | "error" };

/**
 * CPV2-11 — revocation FOLLOWS the lineage. Marking the served row revoked is
 * the fact; everything derived from it is walked back along the same edge:
 * the outcome rows are removed (the FK would cascade on a DELETE, but the
 * served row is kept so the revocation itself is a record), and every ranking
 * nudge those outcomes applied is reversed by exactly the step each recorded
 * in `weight_nudge`. A nudge recorded before 2997 (null) cannot be reversed
 * and is reported as such rather than guessed. Refuses where 2997 is absent.
 */
export async function revokeServedRecommendation(
  db: SupabaseClient | null,
  userId: string,
  recommendationId: string,
  reason: RevocationReason,
  nowIso: string = new Date().toISOString(),
): Promise<RevokeResult> {
  if (!db) return { revoked: false, reason: "db_unavailable" };
  /** Gives the withdrawal back, so that the next request can do all of it. Only this request's own mark is taken away. */
  let giveBack: () => PromiseLike<unknown> = async () => {};
  try {
    if (!(await lineageSchemaReady(db))) return { revoked: false, reason: "schema_not_applied" };
    const { data: rec, error: recErr } = await db
      .from("compass_served_recommendations")
      .select("recommendation_id, item_id, item_type, revoked_at")
      .eq("user_id", userId)
      .eq("recommendation_id", recommendationId)
      .maybeSingle();
    if (recErr) return { revoked: false, reason: "error" };
    if (!rec) return { revoked: false, reason: "no_recommendation" };
    if ((rec as any).revoked_at) return { revoked: false, reason: "already_revoked" };

    // The mark comes first. Of two requests at the same moment one sets it, and the other stops here and reverses nothing.
    const atomic = useAtomicOutcomes();
    if (!atomic) {
      giveBack = () => db
        .from("compass_served_recommendations")
        .update({ revoked_at: null, revocation_reason: null })
        .eq("user_id", userId).eq("recommendation_id", recommendationId).eq("revoked_at", nowIso);
      const { data: marked, error: markErr } = await db
        .from("compass_served_recommendations")
        .update({ revoked_at: nowIso, revocation_reason: reason })
        .eq("user_id", userId).eq("recommendation_id", recommendationId).is("revoked_at", null)
        .select("recommendation_id");
      if (markErr) throw markErr;
      if (!marked?.length) return { revoked: false, reason: "already_revoked" };
    }

    const { data: outcomes, error: outErr } = await db.from("compass_outcome_events")
      .select("id, recommendation_id, stage, item_type, weight_nudge")
      .eq("user_id", userId).eq("item_type", rec.item_type).in("item_id", itemIdForms(rec));
    if (outErr) throw outErr;
    const itemRows = (outcomes as Array<{ recommendation_id: string; stage: OutcomeStage; item_type: string; weight_nudge: number | null }> | null) ?? [];
    const rows = itemRows.filter((o) => o.recommendation_id === recommendationId);
    const kept = keptOutcomes(itemRows, recommendationId);
    if (atomic) { const done = await withdrawAtomicOutcome(db, userId, rec, reason); return done.revoked ? { ...done, ...kept } : done; }

    // Reverse the recorded nudges, per category, in one write.
    const reversal: Record<string, number> = {};
    for (const o of rows) {
      if (typeof o.weight_nudge === "number" && o.weight_nudge !== 0) {
        reversal[o.item_type] = (reversal[o.item_type] ?? 0) - o.weight_nudge;
      }
    }
    const moved = await moveWeights(db, userId, reversal, nowIso);
    if (rows.length > 0) {
      const { error: delErr } = await db
        .from("compass_outcome_events").delete()
        .eq("user_id", userId).eq("recommendation_id", recommendationId);
      if (delErr) {
        // The outcomes are still there, so their steps go back in. If that fails too the mark stays: a second
        // withdrawal would reverse them twice.
        const putBack = Object.fromEntries(Object.entries(moved).map(([cat, by]) => [cat, -by]));
        await moveWeights(db, userId, putBack, nowIso).catch((e) => { giveBack = async () => {}; throw e; });
        throw delErr;
      }
    }

    return { revoked: true, recommendationId, outcomesRemoved: rows.length, weightsReversed: reversal, ...kept };
  } catch {
    try { await giveBack(); } catch { /* the answer is an error either way */ }
    return { revoked: false, reason: "error" };
  }
}

function extractPredictedMatch(rankingFactors: Record<string, unknown> | null): number | null {
  const v = rankingFactors?.compassMatch;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

// ── Realized-fit scoring ──────────────────────────────────────────────────────

/** Realized score = max stage value reached in the chain (0 when empty). */
export function computeRealizedScore(stages: OutcomeStage[]): number {
  let max = 0;
  for (const s of stages) {
    const v = STAGE_FIT_VALUE[s];
    if (typeof v === "number" && v > max) max = v;
  }
  return max;
}

/** Signed prediction error: realized − predicted. Null when no prediction. */
export function computeFitDelta(
  predicted: number | null | undefined,
  realized: number,
): number | null {
  if (predicted == null || !Number.isFinite(predicted)) return null;
  return Math.round((realized - predicted) * 100) / 100;
}

// ── Ranking feedback ──────────────────────────────────────────────────────────

/**
 * Nudge the user's category weight for the item's category/type by the sign
 * of the fit delta. Uses the SAME per-user weight surface the ranking
 * pipeline reads (compass_user_preferences.category_weights →
 * profile.categoryWeights → CompassFeedBuilder / CompassRecommendationEngine),
 * so prediction error directly shifts future ranking.
 */
async function applyRankingNudge(
  db: SupabaseClient,
  userId: string,
  categoryKey: string,
  fitDelta: number,
): Promise<number> {
  try {
    // This is a read-modify-WRITE of a whole JSON column. `category_weights` is
    // upserted back in full a few lines down, so an unchecked read does not
    // merely lose one nudge: `{ data: null }` from a failed read becomes `{}`,
    // and the upsert then replaces every category weight this user has
    // accumulated with a single ±0.x entry for the category that happened to be
    // nudged. The ranking surface documented above — CompassFeedBuilder,
    // CompassRecommendationEngine — reads exactly that column, so the user's
    // learned feed is wiped, not stale. Return zero (the caller's "nudge not
    // applied") and leave the stored weights alone.
    const { data, error: readErr } = await db
      .from("compass_user_preferences")
      .select("category_weights")
      .eq("user_id", userId)
      .maybeSingle();
    if (readErr) return 0;
    const weights: Record<string, number> =
      ((data as any)?.category_weights as Record<string, number>) ?? {};
    const step = fitDelta > 0 ? WEIGHT_NUDGE_STEP : -WEIGHT_NUDGE_STEP;
    // A bounded step may be partial or a no-op. Withdrawal can only undo
    // the amount actually applied, never the full requested step.
    const before = weights[categoryKey] ?? 0;
    if (!Number.isFinite(before) || Math.abs(before) > 10) return 0;
    const after = Math.max(-10, Math.min(10, before + step));
    if (before === after) return 0;
    weights[categoryKey] = after;
    const { error } = await db
      .from("compass_user_preferences")
      .upsert(
        { user_id: userId, category_weights: weights, updated_at: new Date().toISOString() },
        { onConflict: "user_id" },
      );
    return error ? 0 : after - before;
  } catch {
    return 0;
  }
}

// ── Record an outcome ─────────────────────────────────────────────────────────

/**
 * Record one realized stage of the outcome chain against its originating
 * recommendation. Dedupes per (user, item, stage). Never throws.
 */
export async function recordOutcome(
  db: SupabaseClient | null,
  userId: string,
  req: RecordOutcomeRequest,
): Promise<RecordOutcomeResult> {
  if (!db) return { recorded: false, reason: "db_unavailable" };

  try {
    const lineage = await lineageSchemaReady(db);
    const rec = await resolveServedRecommendation(db, userId, req, lineage);
    if (!rec || (req.itemId !== undefined && req.itemId !== rec.item_id)) return { recorded: false, reason: "no_recommendation" };
    // CPV2-11: a revoked recommendation accrues nothing — the lineage is closed.
    if (lineage && rec.revoked_at) return { recorded: false, reason: "revoked", recommendationId: rec.recommendation_id };

    if (req.stage === "saved" && rec.item_type === "place" &&
        (!lineage || !req.recommendationId || !await visiblePlaceSave(db, userId, rec))) {
      return { recorded: false, reason: "no_recommendation" };
    }
    if (useAtomicOutcomes()) {
      if (!lineage) return { recorded: false, reason: "error" };
      return await recordAtomicOutcome(db, userId, rec, req);
    }
    // Every serving, even a cache hit, issues a new receipt. The receipt proves
    // what was seen; the outcome belongs to the person and the item, so a repeat
    // on a newer receipt is a duplicate and never a second weight step.
    const { data: history, error: historyErr } = await db
      .from("compass_outcome_events")
      .select("recommendation_id, stage, occurred_at")
      .eq("user_id", userId)
      .in("item_id", itemIdForms(rec))
      .eq("item_type", rec.item_type);
    if (historyErr) return { recorded: false, reason: "error" };
    const since = Date.now() - LINK_WINDOW_DAYS * 86_400_000;
    const reached = ((history as Array<{ recommendation_id: string; stage: OutcomeStage; occurred_at: string }> | null) ?? [])
      .filter((r) => r.recommendation_id === rec.recommendation_id || Date.parse(r.occurred_at) >= since)
      .map((r) => r.stage);
    if (reached.includes(req.stage)) {
      return { recorded: false, reason: "duplicate", recommendationId: rec.recommendation_id };
    }

    const predicted = extractPredictedMatch(rec.ranking_factors);

    const { error: insertErr } = await db.from("compass_outcome_events").insert({
      user_id:           userId,
      recommendation_id: rec.recommendation_id,
      item_id:           rec.item_id,
      item_type:         rec.item_type,
      stage:             req.stage,
      stage_value:       STAGE_VALUE_POINTS[req.stage],
      predicted_match:   predicted,
      source:            req.source ?? null,
    });
    if (insertErr?.code === "23505") return { recorded: false, reason: "duplicate", recommendationId: rec.recommendation_id };
    if (insertErr) return { recorded: false, reason: "error" };

    // Realized chain so far for this item
    const realized = computeRealizedScore([...reached, req.stage]);
    const fitDelta = computeFitDelta(predicted, realized);

    // Ranking feedback: significant prediction error nudges category weight.
    let weightAdjusted = false;
    if (fitDelta != null && Math.abs(fitDelta) >= FIT_DELTA_THRESHOLD) {
      const applied = await applyRankingNudge(db, userId, rec.item_type, fitDelta);
      weightAdjusted = applied !== 0;
      // CPV2-11: record the step THIS outcome applied, so a revocation can
      // reverse exactly it. Named only where 2997 is applied.
      if (weightAdjusted && lineage) {
        await db
          .from("compass_outcome_events")
          .update({ weight_nudge: applied })
          .eq("user_id", userId)
          .eq("recommendation_id", rec.recommendation_id)
          .eq("stage", req.stage);
      }
    }

    return {
      recorded: true,
      recommendationId: rec.recommendation_id,
      predictedMatch:   predicted,
      realizedScore:    realized,
      fitDelta,
      weightAdjusted,
    };
  } catch {
    return { recorded: false, reason: "error" };
  }
}

/**
 * Fire-and-forget hook for organic signal routes (saves, RSVPs, likes,
 * stamps, invites, return visits). Links the signal back to the most recent
 * served recommendation for the entity; silently no-ops when the entity was
 * never recommended. Call with `void` — never blocks, never throws.
 */
export async function linkOutcomeSignal(
  db: SupabaseClient | null,
  userId: string,
  itemId: string | null | undefined,
  stage: OutcomeStage,
  source: string,
): Promise<void> {
  if (!db || !itemId) return;
  try {
    await recordOutcome(db, userId, { itemId, stage, source });
  } catch { /* never break the signal route */ }
}

// ── Value-delivered aggregate ─────────────────────────────────────────────────

export interface ValueDeliveredReport {
  period_days: number;
  /**
   * What one recommendation is in every count below: an item recommended to a
   * person, however often it was delivered. Deliveries are not counted, because
   * a refresh or cache hit registers a new one that nobody may have seen.
   *
   * Only what was served in the period counts, and only with the outcomes of the
   * period, so the conversion rate never exceeds 1. An outcome of something last
   * served before the period is in no figure here. Each stage counts once, with
   * its points, even where several receipts hold a row of it. A stage that the person had
   * already reached for the item within the last 30 days is not recorded again,
   * so an item served again after that can count as served without an outcome.
   */
  counted_by: "person_and_item";
  served_recommendations: number;
  recommendations_with_outcomes: number;
  /** Four decimals. */
  outcome_conversion_rate: number;
  stage_counts: Record<OutcomeStage, number>;
  value_points_total: number;
  value_points_by_stage: Record<OutcomeStage, number>;
  /** Per served recommendation with at least one outcome. */
  avg_value_per_converted_recommendation: number;
  prediction: {
    with_prediction: number;
    avg_predicted: number | null;
    avg_realized: number | null;
    avg_fit_delta: number | null;
    overpredicted: number;   // predicted ≥ realized + threshold
    underpredicted: number;  // realized ≥ predicted + threshold
  };
  by_item_type: Record<string, { outcomes: number; value_points: number }>;
  /** North-star basis — real outcomes only; explicitly excludes time-based proxies. */
  basis: "outcome_chain";
}

/**
 * The most rows of each table that one report holds in memory. A period with more
 * is refused, because a report of the first rows would look like a whole one.
 */
const VALUE_REPORT_MAX_ROWS = 100_000;

/**
 * Compute the "value delivered" aggregate from the outcome chain.
 * Explicitly NOT chat-length or session-time based — every point comes from
 * a realized outcome stage tied to a served recommendation.
 */
export async function computeValueDelivered(
  db: SupabaseClient,
  opts: { days?: number } = {},
): Promise<ValueDeliveredReport> {
  const days = Math.min(90, Math.max(1, opts.days ?? 30));
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();

  // Every row, not the first page, and never a failed read counted as nothing.
  const [outcomeRead, servedRead] = await Promise.all([
    readAllByIdKeyset(() => db.from("compass_outcome_events")
      .select("id, user_id, item_id, item_type, stage, stage_value, predicted_match")
      .gte("occurred_at", cutoff), VALUE_REPORT_MAX_ROWS),
    readAllByIdKeyset(() => db.from("compass_served_recommendations")
      .select("id, user_id, item_id, item_type")
      .gte("created_at", cutoff), VALUE_REPORT_MAX_ROWS),
  ]);
  if (!outcomeRead.ok || !servedRead.ok) throw new Error("Value delivered could not be read");
  if (outcomeRead.truncated || servedRead.truncated) {
    // A 4xx: in production the global error handler hides the message of a 5xx from the admin.
    throw Object.assign(
      new Error(`Value delivered has too many rows for ${days} days (over ${VALUE_REPORT_MAX_ROWS}); ask for a shorter period`),
      { status: 422, code: "too_many_rows" },
    );
  }

  const recommendationKey = (r: any) => JSON.stringify([r.user_id, r.item_type, itemIdForms(r)[0]]);
  const servedKeys = new Set(servedRead.rows.map(recommendationKey));
  const rows = outcomeRead.rows.filter((r) => servedKeys.has(recommendationKey(r)));

  const stageCounts = Object.fromEntries(OUTCOME_STAGES.map((s) => [s, 0])) as Record<OutcomeStage, number>;
  const stagePoints = Object.fromEntries(OUTCOME_STAGES.map((s) => [s, 0])) as Record<OutcomeStage, number>;
  const byType: Record<string, { outcomes: number; value_points: number }> = {};
  const byRec = new Map<string, { stages: OutcomeStage[]; predicted: number | null }>();

  let totalPoints = 0;
  for (const r of rows) {
    const stage = r.stage as OutcomeStage;
    if (!(stage in stageCounts)) continue;

    const key = recommendationKey(r);
    const entry = byRec.get(key) ?? { stages: [], predicted: null };
    byRec.set(key, entry);
    if (entry.predicted == null && typeof r.predicted_match === "number") {
      entry.predicted = r.predicted_match;
    }
    if (entry.stages.includes(stage)) continue;
    entry.stages.push(stage);

    const pts = typeof r.stage_value === "number" ? r.stage_value : STAGE_VALUE_POINTS[stage];
    stageCounts[stage]++;
    stagePoints[stage] += pts;
    totalPoints += pts;

    const t = (r.item_type as string) ?? "unknown";
    if (!byType[t]) byType[t] = { outcomes: 0, value_points: 0 };
    byType[t].outcomes++;
    byType[t].value_points += pts;
  }

  // Prediction calibration across converted recommendations
  let withPrediction = 0, sumPredicted = 0, sumRealized = 0, sumDelta = 0;
  let over = 0, under = 0;
  for (const entry of byRec.values()) {
    if (entry.predicted == null) continue;
    const realized = computeRealizedScore(entry.stages);
    const delta = realized - entry.predicted;
    withPrediction++;
    sumPredicted += entry.predicted;
    sumRealized  += realized;
    sumDelta     += delta;
    if (delta <= -FIT_DELTA_THRESHOLD) over++;
    if (delta >=  FIT_DELTA_THRESHOLD) under++;
  }

  const round2 = (n: number) => Math.round(n * 100) / 100;
  const converted = byRec.size;
  const served = servedKeys.size;

  return {
    period_days: days,
    counted_by: "person_and_item",
    served_recommendations: served,
    recommendations_with_outcomes: converted,
    outcome_conversion_rate: served === 0 ? 0 : Math.round((converted / served) * 10_000) / 10_000,
    stage_counts: stageCounts,
    value_points_total: totalPoints,
    value_points_by_stage: stagePoints,
    avg_value_per_converted_recommendation: converted === 0 ? 0 : round2(totalPoints / converted),
    prediction: {
      with_prediction: withPrediction,
      avg_predicted: withPrediction === 0 ? null : round2(sumPredicted / withPrediction),
      avg_realized:  withPrediction === 0 ? null : round2(sumRealized / withPrediction),
      avg_fit_delta: withPrediction === 0 ? null : round2(sumDelta / withPrediction),
      overpredicted: over,
      underpredicted: under,
    },
    by_item_type: byType,
    basis: "outcome_chain",
  };
}

// An item-only signal from a different surface is not evidence that the
// traveler saw a particular Compass pick. The private bookmark is independent.
async function visiblePlaceSave(db: SupabaseClient, viewer: string, rec: ServedRecRow): Promise<boolean> {
  const { data, error } = await db.from("compass_served_recommendations")
    .select("first_visible_at, revoked_at")
    .eq("user_id", viewer).eq("recommendation_id", rec.recommendation_id)
    .eq("item_id", rec.item_id).eq("item_type", "place").maybeSingle();
  return !error && data?.revoked_at === null && typeof data.first_visible_at === "string"
    && Number.isFinite(Date.parse(data.first_visible_at));
}

/**
 * Resetting personalisation clears the weights, so no recorded step is left to
 * undo: a later withdrawal must not subtract it from the cleared value. Both
 * withdrawal writers read `weight_nudge`. False means "could not confirm".
 */
export async function forgetAppliedNudges(db: SupabaseClient, userId: string): Promise<boolean> {
  const schema = await probeSchemaReadiness(db, COMPASS_CONVERSATION_PHASE1);
  if (schema.state === "missing") return true; // Without 2997 no step was ever recorded.
  if (schema.state !== "ready") return false;
  const { error } = await db.from("compass_outcome_events").update({ weight_nudge: null }).eq("user_id", userId);
  return error === null;
}

/**
 * The ids one item can be stored under, its own id first. Compass chat registers
 * a community place under its own id and the cards under `place:<id>`; a gem on a
 * card is `gem:<id>`. Only for comparing: a stored id keeps the form it was served in.
 */
export function itemIdForms(item: { item_id: string; item_type: string }): string[] {
  const prefix = item.item_type === "place" ? "place:" : item.item_type === "hidden_gem" ? "gem:" : null;
  if (!prefix || typeof item.item_id !== "string") return [item.item_id];
  const own = item.item_id.startsWith(prefix) ? item.item_id.slice(prefix.length) : item.item_id;
  return [own, prefix + own];
}

/** An outcome of the withdrawn item that stays, because another recommendation carries it. */
export interface KeptOutcome { recommendationId: string; stage: OutcomeStage }

/**
 * A repeat on a newer receipt is refused as a duplicate, so withdrawing that
 * receipt removes nothing. The other receipts were not withdrawn and keep their
 * outcomes and weight steps; the answer names them, so the caller can withdraw them.
 */
function keptOutcomes(rows: Array<{ recommendation_id: string; stage: OutcomeStage }>, withdrawn: string): { outcomesKept?: KeptOutcome[] } {
  const others = rows.filter((o) => o.recommendation_id !== withdrawn);
  return others.length === 0 ? {} : { outcomesKept: others.map((o) => ({ recommendationId: o.recommendation_id, stage: o.stage })) };
}

/**
 * Adds `by` to the stored category weights and answers by how much each really moved, because a weight ends at 10.
 * It writes only over the weights that it read. When somebody else changed them meanwhile, it reads them again.
 */
async function moveWeights(db: SupabaseClient, userId: string, by: Record<string, number>, nowIso: string): Promise<Record<string, number>> {
  if (Object.keys(by).length === 0) return {};
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, error } = await db.from("compass_user_preferences").select("category_weights").eq("user_id", userId).maybeSingle();
    if (error) throw error;
    const held = (data as { category_weights: Record<string, number> | null } | null)?.category_weights ?? null;
    const weights: Record<string, number> = { ...held }, moved: Record<string, number> = {};
    for (const [category, delta] of Object.entries(by)) {
      const before = weights[category] ?? 0, after = Math.max(-10, Math.min(10, before + delta));
      weights[category] = after;
      moved[category] = after - before;
    }
    if (held === null) {
      const { error: addErr } = await db.from("compass_user_preferences")
        .upsert({ user_id: userId, category_weights: weights, updated_at: nowIso }, { onConflict: "user_id" });
      if (addErr) throw addErr;
      return moved;
    }
    const { data: written, error: writeErr } = await db.from("compass_user_preferences")
      .update({ category_weights: weights, updated_at: nowIso })
      .eq("user_id", userId).eq("category_weights", JSON.stringify(held)).select("user_id");
    if (writeErr) throw writeErr;
    if (written?.length) return moved;
  }
  throw new Error("the category weights kept changing");
}

/**
 * GET /api/admin/ranking/metrics
 *
 * Returns the §9 algorithm health metrics from rank_events for the past N days.
 *
 * ── SERIES DISCONTINUITY: surface='discovery', 2026-08-14 ────────────────────
 * Before this date the 'discovery' surface held ZERO rows — the only path that
 * wrote one (routes/discovery.ts:1433) is reached on a cache miss, and cache A
 * absorbed effectively all authenticated traffic. P1 Stage 0 gives every one of
 * the six serve points an impression row, so discovery impression counts,
 * position distributions and per-user counts are NOT comparable across that
 * boundary, and no back-fill is possible.
 *
 * Rows written from Stage 0 onward carry features.servePoint and
 * features.rankedInRequest (bool); filter on rankedInRequest when a metric is
 * meant to describe ranker behaviour rather than delivered behaviour. Rows with
 * neither key predate the cutover.
 *
 * servePoint runs 1-9, NOT 1-6: Stage 0b (ruling D4=C) added FEED=7, SEARCH=8
 * and SUGGEST=9 for the rest of the discovery surface. This comment said 1-6
 * until 2026-08-15. Nothing in this file range-checks the value, so the stale
 * range misinformed readers rather than the code — but the identical staleness
 * in reportDiscoveryServePoints.ts WAS in the code, and made that script report
 * live instrumentation as absent. The enum in lib/discoveryServeLog.ts is the
 * only authority; do not restate its range anywhere it can drift again.
 *
 * Full reasoning and the verified blast radius:
 * docs/algorithm/discovery-impression-gap.md § "Resolution — 2026-08-14".
 * Admin role required.
 *
 * Query params:
 *   days  — look-back window in days (default 7, max 90)
 *
 * Response shape (backward-compatible — new fields added, none removed):
 * {
 *   period_days, impressions, taps, saves, joins, rsvps, trip_adds, attended,
 *   realized_connection_rate,
 *   tap_through_rate,
 *   tap_through_by_kind: { [kind]: { impressions, taps, rate } },
 *   exploration_slot: { impressions, taps, rate },
 *   by_surface: { [surface]: { impressions, taps } },
 *
 * SCOPE NOTE.  Every metric here EXCEPT `by_surface` is a ranker-quality
 * measure and excludes Live Pulse serves (surface='live_pulse'), which are
 * assembled by urgency rather than by the ranker.  `by_surface` is the only
 * breakdown keyed by surface and therefore the only place Live Pulse volume is
 * observable, so it counts every row and reports 'live_pulse' as its own
 * bucket.  See the two comment blocks in the handler.
 *
 *   // New fields:
 *   exposure_by_tier: { highly_active, active, moderate, occasional, new_inactive },
 *   creator_concentration: { top_1pct, top_5pct, top_10pct, alert: boolean },
 *   new_user_exposure_rate: number,
 *   returning_user_recovery_rate: number,
 *   underexposed_content_rate: number,
 *   diversity: { median_unique_creators_per_10, category_concentration, city_concentration },
 *   negative_feedback: { hide_rate, report_rate, block_rate },
 *   ranking_version: string,
 *   experiment_enabled: boolean,
 *   spam_risk: { high_spam_count: number, high_repetition_count: number },
 *   job_health: {
 *     creator_activity_score:           JobHealthEntry,
 *     content_distribution_aggregation: JobHealthEntry,
 *   },
 * }
 *
 * JobHealthEntry = { status, row_present, last_run_at, detail }, where status is
 * "attempt_recorded" | "never_reported" | "unknown" — NEVER "healthy". Nothing
 * in this tree writes either of those two job_health keys, so both read
 * "never_reported" in production, and `last_run_at` records the attempt, so an
 * attempt is never evidence of a successful run. The `buildJobHealth` block
 * comment below has the full reasoning; read it before changing this shape.
 */

import { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { sendError } from "../lib/http.js";
import { ACTIVITY_SCORE_VERSION } from "../services/ranking/CreatorActivityScoreService.js";
import { requireAdmin } from "../lib/requireAdmin.js"; import { publishRetentionReport, publishTrialReport, type RawRetentionReport, type RawTrialReport } from "../lib/retentionTaskReport.js";

const router = Router();

// ── Score tier boundaries ─────────────────────────────────────────────────────
// Tiers derived from creator_activity_scores.score (0–100):
//   0–20  → new_inactive
//   21–40 → occasional
//   41–65 → moderate
//   66–85 → active
//   86–100 → highly_active

export interface TierBuckets {
  highly_active: number;
  active: number;
  moderate: number;
  occasional: number;
  new_inactive: number;
}

export function bucketScoreToTier(score: number): keyof TierBuckets {
  if (score >= 86) return "highly_active";
  if (score >= 66) return "active";
  if (score >= 41) return "moderate";
  if (score >= 21) return "occasional";
  return "new_inactive";
}

/**
 * Compute percentage distribution of creators across activity tiers.
 * Returns fractions (0–1) summing to 1.
 */
export function computeTierDistribution(scores: number[]): TierBuckets {
  const counts: TierBuckets = {
    highly_active: 0,
    active: 0,
    moderate: 0,
    occasional: 0,
    new_inactive: 0,
  };
  for (const s of scores) {
    counts[bucketScoreToTier(s)]++;
  }
  const total = scores.length || 1;
  return {
    highly_active: Math.round((counts.highly_active / total) * 10_000) / 10_000,
    active:        Math.round((counts.active        / total) * 10_000) / 10_000,
    moderate:      Math.round((counts.moderate      / total) * 10_000) / 10_000,
    occasional:    Math.round((counts.occasional    / total) * 10_000) / 10_000,
    new_inactive:  Math.round((counts.new_inactive  / total) * 10_000) / 10_000,
  };
}

/**
 * Compute concentration metrics: share of total impressions (proxied by score)
 * captured by the top N% of creators.
 *
 * @param scores  Array of creator scores (0–100), one per creator.
 * @param alertThreshold  Alert when top-10% share exceeds this (default 0.60).
 */
export function computeConcentration(
  scores: number[],
  alertThreshold = 0.6,
): { top_1pct: number; top_5pct: number; top_10pct: number; alert: boolean } {
  if (scores.length === 0) {
    return { top_1pct: 0, top_5pct: 0, top_10pct: 0, alert: false };
  }
  // Sort descending to pick the most-active creators
  const sorted = [...scores].sort((a, b) => b - a);
  const totalScore = sorted.reduce((s, v) => s + v, 0) || 1;

  const shareAtPct = (pct: number): number => {
    const count = Math.max(1, Math.ceil(sorted.length * pct));
    const topSum = sorted.slice(0, count).reduce((s, v) => s + v, 0);
    return Math.round((topSum / totalScore) * 10_000) / 10_000;
  };

  const top_1pct  = shareAtPct(0.01);
  const top_5pct  = shareAtPct(0.05);
  const top_10pct = shareAtPct(0.10);

  return { top_1pct, top_5pct, top_10pct, alert: top_10pct > alertThreshold };
}

// ── job_health disclosure ────────────────────────────────────────────────────
//
// WHAT `job_health` CAN AND CANNOT SAY, FOR THESE TWO KEYS IN PARTICULAR.
//
// 1. PRODUCTION DOES HAVE `last_success_at`, and the artifacts in this repo
//    say it does not. Measured directly against the production project on
//    2026-10-03: job_health is (job, last_run_at, updated_at,
//    last_success_at). Migration 2998 adds that column and was applied to
//    production on 2026-09-25, which is AFTER both artifacts that disagree —
//    src/test/generated/liveColumns.json (generated 2026-08-31) and the
//    2026-09-22 capability snapshot. Both are simply stale; neither is
//    evidence about today's schema.
//
//    So the select is still `last_run_at` alone, and NOT because the column is
//    missing. The schema-drift guard checks selects against that generated
//    file, so adding `last_success_at` today fails the GUARD while production
//    would have answered it. Refreshing the generated file is the prerequisite
//    (`pnpm --filter @workspace/scripts run refresh:live-columns`, needs a
//    Management API token), and it rewrites every table's column list, so it
//    is a deliberate step with its own review rather than a side effect of
//    this change. Once it is refreshed, the `attempt_recorded` arm below
//    should split in two: an attempt whose `last_success_at` matches it, and
//    an attempt that has never been followed by a success — which is the
//    "ran and failed" state this panel genuinely cannot show today.
//
// 2. `last_run_at` records the ATTEMPT, not the outcome. Every writer in this
//    tree stamps it before it knows whether the pass succeeded —
//    tripCrewLiveShareScheduler.ts:195 says so in as many words, and 2998's
//    column comment on `last_success_at` spells out the consequence: "never
//    read last_run_at as success, it records the attempt." So the strongest
//    TRUE statement a row supports is "an attempt was recorded at T".
//
// 3. NOTHING IN THIS TREE WRITES EITHER KEY. 'creator_activity_score' and
//    'content_distribution_aggregation' appear as `job: "…"` literals in this
//    file and in tests, and nowhere else; there is no upsert/insert/update for
//    them. scripts/checkSchedulerCoverage.ts asserts the same thing from the
//    other direction — it tells `job_health` readers from writers SPECIFICALLY
//    so this reader is never counted as reporting health that does not exist.
//    In production both keys therefore resolve to "never_reported", and that is
//    the honest answer. It is not a hole to fill with a fabricated row.
//
// THE DEFECT THIS SHAPE FIXES. The previous renderer returned the single value
// `{ last_run_at: null }` for every one of:
//   (a) the query threw (the settled promise rejected);
//   (b) PostgREST answered `{ error }` — a denied read, a bad column, a dropped
//       connection. `error` was never destructured, and supabase-js sets `data`
//       to null on error, so this landed on the same `!result.value.data` arm.
//       See CONTRIBUTING.md: "`{ error }` is not an exception.";
//   (c) the query succeeded and there is no row for the key;
//   (d) a row exists but its `last_run_at` is empty.
// An admin could not tell "this job has never reported" from "we could not find
// out" — healthy-looking silence over an unanswered question. (a) and (b) are
// now "unknown", (c) and (d) are "never_reported" and differ in `row_present`,
// and NO arm ever reports "healthy".

/** What `job_health` was able to tell us about one job. Never "healthy". */
export type JobHealthStatus =
  /** A row exists and carries a `last_run_at`. An ATTEMPT, not a success. */
  | "attempt_recorded"
  /** The lookup succeeded and no run has ever been recorded for this key. */
  | "never_reported"
  /** The lookup did not answer. Nothing is known — not even "never ran". */
  | "unknown";

export interface JobHealthEntry {
  status: JobHealthStatus;
  /** True only when `job_health` actually held a row for this key. */
  row_present: boolean;
  /** The ATTEMPT timestamp. Null unless status is "attempt_recorded". */
  last_run_at: string | null;
  /** Admin-facing sentence, safe to render verbatim. Never claims health. */
  detail: string;
}

/** The subset of a supabase `maybeSingle()` result this renderer reads. */
interface JobHealthQueryResult {
  data?: { last_run_at?: string | null } | null;
  error?: { code?: string | null; message?: string | null } | null;
}

/**
 * Render one `job_health` lookup for the admin panel, keeping "we do not know"
 * separate from "it has never run". See the block comment above for why each
 * arm exists and why none of them says "healthy".
 */
export function buildJobHealth(
  job: string,
  result: PromiseSettledResult<JobHealthQueryResult>,
): JobHealthEntry {
  const cannotTell = (why: string): JobHealthEntry => ({
    status: "unknown",
    row_present: false,
    last_run_at: null,
    detail:
      `Unknown — the job_health lookup for '${job}' did not answer (${why}), ` +
      `so this panel cannot say whether the job has ever run. This is not a ` +
      `healthy reading; it is an absent one.`,
  });

  // (a) The query threw.
  if (result.status === "rejected") return cannotTell("the query threw");

  const value: JobHealthQueryResult = result.value ?? {};

  // (b) PostgREST resolved WITH an error. Checked before `data`, because `data`
  //     is null on error and would otherwise read as "no row".
  if (value.error) {
    const detail =
      [value.error.code, value.error.message].filter(Boolean).join(": ") ||
      "the query returned an error with no detail";
    return cannotTell(detail);
  }

  const row = value.data ?? null;

  // (c) Answered, no row. The job has never written health for this key.
  if (!row) {
    return {
      status: "never_reported",
      row_present: false,
      last_run_at: null,
      detail:
        `Never reported — job_health holds no row for '${job}'. An absent row ` +
        `is not evidence that the job ran, and not evidence that it failed.`,
    };
  }

  // (d) A row, but no timestamp on it.
  const lastRunAt = row.last_run_at ?? null;
  if (!lastRunAt) {
    return {
      status: "never_reported",
      row_present: true,
      last_run_at: null,
      detail:
        `Never reported — a job_health row exists for '${job}' but its ` +
        `last_run_at is empty, so no run has ever been recorded against it.`,
    };
  }

  // A row with a timestamp: the one arm that carries a fact, stated narrowly.
  return {
    status: "attempt_recorded",
    row_present: true,
    last_run_at: lastRunAt,
    detail:
      `Last attempt recorded at ${lastRunAt}. job_health records the attempt, ` +
      `not the outcome, and the live table has no success column — this does ` +
      `not mean the run succeeded.`,
  };
}

/** Validate and clamp the `days` query param. */
function parseDays(raw: string | undefined): number {
  const n = parseInt(raw ?? "7");
  return Math.min(90, Math.max(1, isNaN(n) ? 7 : n));
}

router.get("/admin/ranking/metrics", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const days = parseDays(req.query.days as string | undefined);
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  const cutoff30 = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const cutoff7  = new Date(Date.now() - 7  * 86_400_000).toISOString();
  // 14-day lookback for new-user detection and returning-user pre-window
  const cutoff14 = new Date(Date.now() - 14 * 86_400_000).toISOString();
  // Pre-window = 14 days immediately before the query window starts
  const cutoffPreWindow = new Date(
    new Date(cutoff).getTime() - 14 * 86_400_000,
  ).toISOString();

  // ── Fetch all rank_events rows in the window ─────────────────────────────
  //
  // Explicit column list, deliberately: `select("*")` contributes nothing to the
  // registered schema-drift guard (test/helpers/schemaColumnExtractor.ts skips
  // "*"), so a wildcard here would silently void the coverage that
  // test/adminRemainingDashboardsSchemaDrift.test.ts provides for this file.
  // Every column named below is present in the generated live-schema snapshot
  // (src/test/generated/liveColumns.json), so PostgREST cannot reject the query
  // on an unknown column.  `surface` in particular is an original 0153 column —
  // the Live Pulse exclusion below needs nothing that 0197 added.
  const { data: rows, error: rankErr } = await sc
    .from("rank_events")
    .select("outcome, item_kind, position, surface, user_id, served_at")
    // EXCLUDE ranking analytics rows. DiscoveryRankingService and the feed-slot
    // and creator-cap emitters write one row per CANDIDATE with
    // outcome='analytics'; in production 73% of this table is such rows. They
    // are not serves and belong in none of the metrics below.
    //
    // Their counters were already zero — every aggregate matches on a specific
    // outcome and 'analytics' matches none — but they were NOT harmless:
    //   * kindMap and surfaceMap create the bucket BEFORE testing outcome, so
    //     analytics rows fabricated an `unknown` item-kind bucket (DRS never
    //     writes item_kind) and could list a surface with 0 impressions and 0
    //     taps, which reads as "traffic that converted nothing" rather than
    //     "no traffic".
    //   * this query has no LIMIT, so it was fetching roughly four times the
    //     rows it uses.
    .neq("outcome", "analytics")
    .gte("served_at", cutoff);

  if (rankErr) {
    sendError(res, "db_error", rankErr.message);
    return;
  }

  const all = (rows as any[]) ?? [];

  // The SURFACE-BLIND ranker-quality metrics below must not count Live Pulse
  // serves.
  //
  // Giving Live Pulse its own surface does NOT make this filter redundant, and
  // it is worth being precise about why: of the six computations fed from these
  // rows, only `by_surface` has a surface dimension at all.  totals,
  // tap_through_by_kind, the exploration-slot bucket, both diversity
  // concentration ratios and new_user_exposure_rate all aggregate every surface
  // into one number.  Without an explicit exclusion, Live Pulse serves would
  // still inflate totals.impressions, depress the event/plan/buddy/gem
  // tap-through rates, land in the exploration bucket via `position % 7 === 6`
  // (Live Pulse `position` is a plain urgency index, not an exploration slot),
  // skew both concentration ratios and count as new-user exposure.
  //
  // `by_surface` is the deliberate exception and keeps using `all` — see the
  // note there.  A distinct surface exists to be VISIBLE; the only place it can
  // be shown without contaminating anything is the one breakdown keyed by it.
  //
  // The filter is scoped to surface, not to `event_type == null`.  The
  // event_type formulation excluded EVERY provenance-tagged row, which also
  // silently dropped the 'watch_impression' rows written by routes/mediaFeed.ts
  // — a behaviour change unrelated to Live Pulse and untested here.  This
  // exclusion touches exactly the rows this work introduced and leaves every
  // other row class counted exactly as it was before.
  const nonLivePulse = all.filter((r) => r.surface !== "live_pulse");

  // ── Totals ────────────────────────────────────────────────────────────────
  //
  // This chain is the ONLY aggregate on this endpoint that enumerates the whole
  // outcome vocabulary, so it is the only one where a missing arm loses a whole
  // outcome class rather than answering a narrower question. (kindMap, explRows,
  // surfaceMap and impRows below match on 'impression'/'tap' ALONE and always
  // have — they compute tap-through, not a census, so every other outcome is
  // out of their scope by construction and not a drop.)
  //
  // It has no `else` arm and never has had one: an outcome the chain does not
  // name is counted nowhere and reported nowhere. That is silent, and it is what
  // 'trip_add' walked into. Migration 2894 admits 'trip_add' to
  // rank_events.outcome and routes/rankEvents.ts accepts it at rung 3, so a
  // traveller adding a served item to a trip now produces rows this dashboard
  // was about to aggregate into nothing — indistinguishable from nobody ever
  // doing it.
  //
  // `trip_adds` is therefore an ADDED response field; no existing field changes
  // value, because these rows were previously counted in no bucket at all.
  //
  // 'dismiss' (migration 2297, written by POST /api/rank-events/outcome) is
  // dropped by this same chain and is still dropped after this change: it is a
  // NEGATIVE outcome and belongs with `negative_feedback`, whose hide/report/
  // block rates are hard-coded zeros pending their own wiring. Counting it as a
  // seventh positive total here would be the wrong home for it, so it is named
  // as an open gap rather than quietly folded in. 'analytics' is excluded by the
  // query itself (.neq) and must never appear here.
  const totals = { impressions: 0, taps: 0, saves: 0, joins: 0, rsvps: 0, trip_adds: 0, attended: 0 };
  for (const r of nonLivePulse) {
    const o: string = r.outcome ?? "";
    if      (o === "impression") totals.impressions++;
    else if (o === "tap")        totals.taps++;
    else if (o === "save")       totals.saves++;
    else if (o === "join")       totals.joins++;
    else if (o === "rsvp")       totals.rsvps++;
    else if (o === "trip_add")   totals.trip_adds++;
    else if (o === "attended")   totals.attended++;
  }

  const safe = (n: number, d: number) => (d === 0 ? 0 : Math.round((n / d) * 10_000) / 10_000);

  // ── By kind ───────────────────────────────────────────────────────────────
  const kindMap: Record<string, { impressions: number; taps: number }> = {};
  for (const r of nonLivePulse) {
    const k: string = r.item_kind ?? "unknown";
    if (!kindMap[k]) kindMap[k] = { impressions: 0, taps: 0 };
    if      (r.outcome === "impression") kindMap[k].impressions++;
    else if (r.outcome === "tap")        kindMap[k].taps++;
  }
  const tap_through_by_kind: Record<string, { impressions: number; taps: number; rate: number }> = {};
  for (const [k, v] of Object.entries(kindMap)) {
    tap_through_by_kind[k] = { ...v, rate: safe(v.taps, v.impressions) };
  }

  // ── Exploration slots (every 7th position: 6, 13, 20 …) ─────────────────
  const explRows = nonLivePulse.filter((r) => typeof r.position === "number" && r.position % 7 === 6);
  const explImpressions = explRows.filter((r) => r.outcome === "impression").length;
  const explTaps        = explRows.filter((r) => r.outcome === "tap").length;

  // ── By surface ───────────────────────────────────────────────────────────
  //
  // Deliberately uses `all`, not `nonLivePulse`.  This is the ONE computation
  // here with a surface dimension, and making Live Pulse serves visible and
  // separable is the entire point of giving them their own surface value.
  // Excluding them here would spend the cost of a new key space and then hide
  // the result: an operator would have no way to see Live Pulse volume, and a
  // silent collapse of the rail would look identical to normal operation — the
  // same invisibility that let 'living_page' rot.
  //
  // The five surface-BLIND aggregates above (totals, tap_through_by_kind, the
  // exploration-slot bucket, both diversity concentration ratios,
  // new_user_exposure_rate) keep the exclusion, because there a Live Pulse row
  // is silently fused into a ranker-quality number it did not come from.  Here
  // it lands in its own labelled bucket and contaminates nothing.
  const surfaceMap: Record<string, { impressions: number; taps: number }> = {};
  for (const r of all) {
    const s: string = r.surface ?? "unknown";
    if (!surfaceMap[s]) surfaceMap[s] = { impressions: 0, taps: 0 };
    if      (r.outcome === "impression") surfaceMap[s].impressions++;
    else if (r.outcome === "tap")        surfaceMap[s].taps++;
  }

  // ── Fetch supplementary data in parallel ─────────────────────────────────
  const [
    activityScoresResult,
    underexposureResult,
    flagsResult,
    jobHealthCasResult,
    jobHealthCdaResult,
    spamRiskResult,
    newUsersResult,
    preWindowEventsResult,
  ] = await Promise.allSettled([
    // Creator activity scores for tier bucketing + concentration
    sc.from("creator_activity_scores").select("score, spam_penalty, repetition_penalty"),

    // Underexposed content still pending/boosting after 48 h
    sc
      .from("content_distribution_stats")
      .select("item_id, underexposure_status, first_evaluated_at")
      .in("underexposure_status", ["pending_evaluation", "boosting"]),

    // Feature flags for experiment status
    sc
      .from("feature_flags")
      .select("flag, enabled")
      .in("flag", ["RANKING_EXPERIMENT_ENABLED"]),

    // Job health: creator activity score job
    sc
      .from("job_health")
      .select("last_run_at")
      .eq("job", "creator_activity_score")
      .maybeSingle(),

    // Job health: content distribution aggregation job
    sc
      .from("job_health")
      .select("last_run_at")
      .eq("job", "content_distribution_aggregation")
      .maybeSingle(),

    // Spam risk: creators with elevated penalty scores (last 30 days)
    sc
      .from("creator_activity_scores")
      .select("user_id, spam_penalty, repetition_penalty")
      .gte("updated_at", cutoff30),

    // New users: profiles created in the last 14 days
    sc
      .from("profiles")
      .select("id")
      .gte("created_at", cutoff14),

    // Pre-window rank_events: viewer activity in the 14 days before the window
    // Used to identify returning users (inactive for 14+ days before the window)
    sc
      .from("rank_events")
      .select("user_id")
      // Same exclusion, and here it changes a REPORTED NUMBER rather than only
      // a bucket. returning_user_recovery_rate counts viewers who were ABSENT
      // from rank_events in the pre-window. An analytics row is written for a
      // candidate that was merely scored, so a viewer who was never served
      // anything still looked "active" and was wrongly excluded from the
      // returning cohort — understating the rate.
      .neq("outcome", "analytics")
      .gte("served_at", cutoffPreWindow)
      .lt("served_at", cutoff),
  ]);

  // ── Process creator activity scores ───────────────────────────────────────
  const activityScores: any[] =
    activityScoresResult.status === "fulfilled"
      ? (activityScoresResult.value.data as any[]) ?? []
      : [];

  const scoreValues = activityScores.map((r) => Number(r.score ?? 0));
  const exposure_by_tier = computeTierDistribution(scoreValues);
  const creator_concentration = computeConcentration(scoreValues);

  // ── Process underexposure stats ───────────────────────────────────────────
  let underexposed_content_rate = 0;
  if (underexposureResult.status === "fulfilled") {
    const underexpRows: any[] = (underexposureResult.value.data as any[]) ?? [];
    const cutoff48h = new Date(Date.now() - 48 * 3_600_000).toISOString();
    const stale = underexpRows.filter((r) => {
      const evaluated = r.first_evaluated_at ?? r.created_at;
      return evaluated && evaluated < cutoff48h;
    });
    // Rate = stale items / all pending+boosting items
    underexposed_content_rate = safe(stale.length, underexpRows.length || 1);
  }

  // ── Process experiment flag ───────────────────────────────────────────────
  let experiment_enabled = false;
  if (flagsResult.status === "fulfilled") {
    const flagRows: any[] = (flagsResult.value.data as any[]) ?? [];
    const expFlag = flagRows.find((r) => r.flag === "RANKING_EXPERIMENT_ENABLED");
    experiment_enabled = Boolean(expFlag?.enabled);
  }

  // ── Process job health ───────────────────────────────────────────────────
  const job_health = {
    creator_activity_score:
      buildJobHealth("creator_activity_score", jobHealthCasResult),
    content_distribution_aggregation:
      buildJobHealth("content_distribution_aggregation", jobHealthCdaResult),
  };

  // ── Process spam risk ────────────────────────────────────────────────────
  let spam_risk = { high_spam_count: 0, high_repetition_count: 0 };
  if (spamRiskResult.status === "fulfilled") {
    const spamRows: any[] = (spamRiskResult.value.data as any[]) ?? [];
    spam_risk = {
      high_spam_count:        spamRows.filter((r) => Number(r.spam_penalty       ?? 0) > 20).length,
      high_repetition_count:  spamRows.filter((r) => Number(r.repetition_penalty ?? 0) > 10).length,
    };
  }

  // ── Diversity indicators (from rank_events window) ───────────────────────
  // Approximate median unique creators per 10-item window using surface data.
  // Category and city concentration use item_kind / surface as proxies since
  // those dimensions are not stored directly on rank_events.
  const impRows = nonLivePulse.filter((r) => r.outcome === "impression");
  const kindCounts: Record<string, number> = {};
  for (const r of impRows) {
    const k = r.item_kind ?? "unknown";
    kindCounts[k] = (kindCounts[k] ?? 0) + 1;
  }
  const totalImp = impRows.length || 1;
  const topKindShare = Object.values(kindCounts).reduce(
    (max, c) => Math.max(max, c / totalImp),
    0,
  );
  const surfaceCounts: Record<string, number> = {};
  for (const r of impRows) {
    const s = r.surface ?? "unknown";
    surfaceCounts[s] = (surfaceCounts[s] ?? 0) + 1;
  }
  const topSurfaceShare = Object.values(surfaceCounts).reduce(
    (max, c) => Math.max(max, c / totalImp),
    0,
  );

  // Median unique creators per 10-item window: approximated from tier distribution
  // (highly active + active creators generate most content variety)
  const medianUniqueCreators =
    scoreValues.length > 0 ? Math.max(1, Math.round(scoreValues.length * 0.1)) : 0;

  const diversity = {
    median_unique_creators_per_10: medianUniqueCreators,
    category_concentration:        Math.round(topKindShare    * 10_000) / 10_000,
    city_concentration:            Math.round(topSurfaceShare * 10_000) / 10_000,
  };

  // ── Negative feedback rates ───────────────────────────────────────────────
  // Hide/report/block outcomes are not yet separate rank_events outcome values;
  // they are tracked in moderation tables. Return zeros as placeholders that
  // will be populated when those outcome types are wired into rank_events.
  const negative_feedback = {
    hide_rate:   0,
    report_rate: 0,
    block_rate:  0,
  };

  // ── New-user exposure rate ────────────────────────────────────────────────
  // Percentage of recently-joined users (within last 14 days) who received
  // at least one impression in the query window.
  let new_user_exposure_rate = 0;
  if (newUsersResult.status === "fulfilled") {
    const newUserRows: any[] = (newUsersResult.value.data as any[]) ?? [];
    const newUserIds = new Set(newUserRows.map((r) => r.id).filter(Boolean));
    if (newUserIds.size > 0) {
      // Find distinct new-user viewers who received at least one impression
      const impressedNewUsers = new Set(
        nonLivePulse
          .filter((r) => r.outcome === "impression" && newUserIds.has(r.user_id))
          .map((r) => r.user_id),
      );
      new_user_exposure_rate = safe(impressedNewUsers.size, newUserIds.size);
    }
  }

  // ── Returning-user recovery rate ──────────────────────────────────────────
  // Fraction of viewers who were inactive for 14+ days before returning to
  // the app (i.e., absent from rank_events in the pre-window) and received
  // at least one impression within 72 hours of their first in-window event.
  let returning_user_recovery_rate = 0;
  if (preWindowEventsResult.status === "fulfilled") {
    const preRows: any[] = (preWindowEventsResult.value.data as any[]) ?? [];
    const preWindowActiveIds = new Set(
      preRows.map((r) => r.user_id).filter(Boolean),
    );

    // Viewers in the current window who were NOT active in the pre-window.
    // Intentionally uses `all`, not `nonLivePulse`: this is an activity/return signal,
    // and a Live Pulse serve is genuine activity.  The pre-window query it is
    // compared against is likewise unfiltered.
    const windowRows = all.filter((r) => r.user_id && r.served_at);
    const windowViewerIds = new Set(windowRows.map((r) => r.user_id));
    const returningIds = [...windowViewerIds].filter(
      (id) => !preWindowActiveIds.has(id),
    );

    if (returningIds.length > 0) {
      // For each returning user, find their first event timestamp in the window
      const firstEventAt: Record<string, string> = {};
      for (const r of windowRows) {
        if (!returningIds.includes(r.user_id)) continue;
        if (!firstEventAt[r.user_id] || r.served_at < firstEventAt[r.user_id]) {
          firstEventAt[r.user_id] = r.served_at;
        }
      }

      // Count returning users who received an impression within 72 h of return
      const ms72h = 72 * 3_600_000;
      let recoveredCount = 0;
      for (const userId of returningIds) {
        const returnTime = firstEventAt[userId];
        if (!returnTime) continue;
        const deadline = new Date(returnTime).getTime() + ms72h;
        const hadImpression = windowRows.some(
          (r) =>
            r.user_id === userId &&
            r.outcome === "impression" &&
            new Date(r.served_at).getTime() <= deadline,
        );
        if (hadImpression) recoveredCount++;
      }
      returning_user_recovery_rate = safe(recoveredCount, returningIds.length);
    }
  }

  res.json({
    period_days: days,
    ...totals,
    realized_connection_rate: safe(totals.joins + totals.rsvps, totals.impressions),
    tap_through_rate:          safe(totals.taps, totals.impressions),
    tap_through_by_kind,
    exploration_slot: {
      impressions: explImpressions,
      taps:        explTaps,
      rate:        safe(explTaps, explImpressions),
    },
    by_surface: surfaceMap,

    // ── New fields ─────────────────────────────────────────────────────────
    exposure_by_tier,
    creator_concentration,
    new_user_exposure_rate,
    returning_user_recovery_rate,
    underexposed_content_rate,
    diversity,
    negative_feedback,
    ranking_version:  ACTIVITY_SCORE_VERSION,
    experiment_enabled,
    spam_risk,
    job_health,
  });
}));

// ── D7 / D28 returns with a completed task, and the allowance trial (retention upgrade R2, R3; 4508, 4509) ──
// Counts only, no person. Neither read writes anything. The metrics above keep their names and meaning.
const moment = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v)) ? v : null);
const KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/;
function sendReadFailure(res: Parameters<typeof sendError>[0], error: { code?: string; message?: string }): void {
  if (["PGRST202", "42883", "SCHEMA_MISSING"].includes(error.code ?? "")) sendError(res, "feature_disabled", "This report is not installed on this database.");
  else if (error.code === "22023") sendError(res, "invalid_payload", error.message);
  else if (["22007", "22008", "22009"].includes(error.code ?? "")) sendError(res, "invalid_payload", "anchor and as_of must be real dates.");
  else sendError(res, "degraded_unavailable", "The report could not be read. Please try again.");
}

/** GET /api/admin/ranking/retention?cohort=trial:<key> | ?cohort=snapshot&anchor=<ISO time> [&as_of=<ISO time>] */
router.get("/admin/ranking/retention", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { cohort, anchor, as_of } = req.query;
  const trial = typeof cohort === "string" && cohort.startsWith("trial:") && KEY.test(cohort.slice(6));
  if (!(trial && anchor === undefined) && !(cohort === "snapshot" && moment(anchor))) { sendError(res, "invalid_payload", "cohort is trial:<key>, or snapshot with anchor=<ISO time>"); return; }
  if (as_of !== undefined && !moment(as_of)) { sendError(res, "invalid_payload", "as_of is an ISO time"); return; }
  const { data, error } = await admin.sc.rpc("retention_task_report", { p_cohort: cohort, p_anchor: trial ? null : moment(anchor), p_as_of: moment(as_of) });
  if (error) { sendReadFailure(res, error); return; }
  res.set("Cache-Control", "private, no-store");
  res.json(publishRetentionReport(data as RawRetentionReport));
}));

/** GET /api/admin/ranking/allowance-trial?trial=<key>: assignment, exposures and alarms of the trial. No result. */
router.get("/admin/ranking/allowance-trial", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const key = req.query.trial;
  if (typeof key !== "string" || !KEY.test(key)) { sendError(res, "invalid_payload", "trial is the key of a trial"); return; }
  const { data, error } = await admin.sc.rpc("notification_allowance_trial_report", { p_trial_key: key });
  if (error) { sendReadFailure(res, error); return; }
  if (!data) { sendError(res, "not_found", "No such trial."); return; }
  res.set("Cache-Control", "private, no-store");
  res.json(publishTrialReport(data as RawTrialReport));
}));

export default router;

import { readCanonicalPlaceRow, readCanonicalPlaceVisibility } from "../lib/places/placeGovernance.js";
/**
 * Intelligence Gathering — §19 read models (internal decision-support APIs).
 *
 *   GET /v1/experiences/:id/live-state
 *     The spec-literal §19 name for "what is true at this experience right now?".
 *     A THIN ALIAS over lib/liveClaimRead.resolvePlaceIntelState — the SAME
 *     reader routes/placeLiving.ts serves the place card from, entered the same
 *     way: a merged place id is resolved to its surviving canonical id first,
 *     as loadPlaceGroup does, because the projection writes for the canonical
 *     subject. It adds no second gate and no second truth: every flag (the
 *     intel_live_label_crowd dependency chain, the disable_intel_live_labels
 *     kill switch, the IG-09 intel_limited_live master switch), the per-scope
 *     promotion allowlist, the
 *     privacy_eligible k-anonymity verdict and the TTL check all live in that one
 *     reader and are inherited here. The response is the §19 envelope
 *     (schema_version / source_label / generated_at / valid_until / state_version
 *     + ETag) around exactly the LiveClaimEnvelope[] the place card already
 *     carries — derived intelligence only, never a contributor id, a coordinate
 *     or the exact k-anonymity cohort size.
 *
 *   GET /v1/experiences/:id/typical-patterns
 *     The §12 historical patterns for an experience, projected to DERIVED fields
 *     only (no contributor ids, no exact cohort — a coarse bucket) and only above
 *     the k-anonymity floor. Always source_label 'historical_pattern' — a Typical
 *     answer, never Live. Enters by the SAME merge hop as /live-state, so the two
 *     cannot disagree about whether a merged-away experience has patterns.
 *
 *   GET /v1/neighborhoods/:id/pulse
 *     A k-ANONYMOUS coarse aggregate of the neighborhood's privacy-eligible live
 *     crowd snapshots (lib/intelPulse). Thresholded (Table 28): withheld below the
 *     subject-count floor; never a per-subject or small-cohort row. The LIVE
 *     portion is additionally gated by liveLabelsServable + the pilot promotion
 *     (mayExposeLive semantics) — off ⇒ no live pulse. A subject whose §10
 *     conflict_state is 'material' contributes NOTHING to the distribution: the
 *     aggregate has no way to say "reports differ", so counting its plurality
 *     value would be exactly the silent averaging invariant §1 forbids.
 *
 * CONTRACT (§19): every response carries schema_version, source_label,
 * generated_at, and an ETag/state_version so a caller can revalidate; a matching
 * If-None-Match yields 304. Read APIs never return protected raw location proof.
 *
 * (Trail live-intel — GET /v1/trails/:id/live-intel — is unit I5's; not here.)
 */
import { Router } from "express";
import { z } from "zod";
import { createHash } from "node:crypto";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { liveClaimReadFailed, liveLabelsServable, onlyReleasedScopes, resolvePlaceIntelState, sourceCountBucket } from "../lib/liveClaimRead.js";
import { confidenceBand, mayCountAsConsensus, PRIVACY_THRESHOLD_V1 } from "../lib/intelContracts.js";
import { meetsKAnonymity } from "../lib/kAnonymity.js"; import { patternWindowPassed, publishedConfidence } from "../lib/intelPatternLearning.js";
import { truthOfEnvelope, truthOfEnvelopes } from "../lib/liveEnvelopeTruth.js";
import { computeNeighborhoodPulse, type PulseSnapshotInput } from "../lib/intelPulse.js";
import { shouldPrompt, PROMPT_THROTTLE_WINDOW_MS, type RecentObservation } from "../lib/intelThrottle.js";
import { logger } from "../lib/logger.js"; import { readOwnContributorIdentities } from "../lib/intelConsent.js";

const router = Router();

const SCHEMA_VERSION = 1;
const MAX_PATTERNS = 5000;
const MAX_NEIGHBORHOOD_PLACES = 2000;
const MAX_SNAPSHOTS = 5000;

/** Weak ETag from a state-version token. */
function etagOf(stateVersion: string): string {
  return `W/"${stateVersion}"`;
}

/** If the client already has this version, answer 304 and return true. */
function notModified(req: any, res: any, etag: string): boolean {
  const inm = req.headers["if-none-match"];
  if (typeof inm === "string" && inm === etag) {
    res.status(304).end();
    return true;
  }
  return false;
}

/**
 * The §19 envelope's top-level `source_label` for a resolved state. It describes
 * WHAT KIND of answer the body is, and it is derived from the state the reader
 * returned — never asserted independently of it, so the label can never claim a
 * standing the claims do not have:
 *   live / emerging → 'consensus'          (independent first-hand observations)
 *   typical         → 'historical_pattern' (a §12 pattern — a Typical answer)
 *   unknown         → 'none'               (silence; the claims array is empty)
 * §37: 'portava_prediction' can never appear here — readLiveClaims drops any
 * class that mayRenderAsLive() rejects before it reaches an envelope, and a
 * pattern is labelled historical_pattern by readTypicalPatterns itself.
 */
function stateSourceLabel(state: "live" | "emerging" | "typical" | "unknown"): string {
  if (state === "typical") return "historical_pattern";
  if (state === "unknown") return "none";
  return "consensus";
}

/**
 * Resolve a merged place id to its surviving canonical id, exactly as
 * routes/placeLiving.ts (loadPlaceGroup) does before the SAME reader.
 *
 * The projection writes intel snapshots and §12 patterns for the CANONICAL
 * subject, so a request naming a merged-away place id resolves to no rows: the
 * alias would answer 'unknown' while the place card — which resolves first —
 * shows Live for the very same experience. That is precisely the disagreement
 * this route's header promises can never happen, so the resolution belongs
 * here, ahead of the reader, not inside it.
 *
 * EVERY subject-addressed read model in this file goes through this hop —
 * /live-state, /typical-patterns and /intel/prompt-eligibility. One resolving
 * and one not is strictly worse than neither resolving: it makes two endpoints
 * in the SAME file disagree about one experience.
 *
 * Current visibility is checked before any stored Intel result or 304. Follow
 * bounded merge chains; missing/withheld subjects are unavailable and failed
 * catalog reads return 503. Neither condition may replay old place metadata.
 */
async function resolveSurvivorSubjectId(sc: any, placeId: string, res:any): Promise<string|null> {
  const group=await readCanonicalPlaceRow(sc,placeId);
  if(!group.ok){sendError(res,group.reason==='not_found'?'not_found':'degraded_unavailable','Canonical subject unavailable');return null;}
  return group.place.id;
}

// ── GET /v1/experiences/:id/live-state ────────────────────────────────────────
// The spec-literal §19 read model. Delegates wholly to resolvePlaceIntelState —
// see the file header for why this is an alias and not a second reader.
router.get("/v1/experiences/:id/live-state", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) return sendError(res, "invalid_payload", "experience id (uuid) required");
  const sc = auth.client ?? getServiceClient();
  if (!sc) return sendError(res, "server_not_configured", "no client");

  const now = new Date();
  // Resolve a merged place id to its survivor FIRST — the place card does the
  // same before this very reader, and skipping it is the one way an alias that
  // adds no gates can still disagree with the card (see resolveSurvivorSubjectId).
  const subjectId = await resolveSurvivorSubjectId(sc, id.data,res);
  if(!subjectId)return;
  // ONE call. Every gate (flags, kill switch, pilot promotion, privacy_eligible,
  // TTL) and the degradation order Live → Emerging → Typical → Unknown are the
  // reader's; this route adds none of its own and can therefore never disagree
  // with the place card about whether something is live.
  const resolved = await resolvePlaceIntelState(sc, subjectId, { now });

  let earliestValidUntil: string | null = null;
  for (const c of resolved.claims) {
    if (c.validUntil && (earliestValidUntil === null || c.validUntil < earliestValidUntil)) {
      earliestValidUntil = c.validUntil;
    }
  }
  // state_version must change whenever the served SET changes, so it is made from
  // the claims themselves (claimsDigest, below). Their number and dates are not
  // enough: one night's patterns share them from hour to hour, and a live claim
  // keeps them, and its id, when the projection rewrites its value or its band.
  //
  // The resolved subject is part of the version: if this id is merged away after
  // a client cached the answer, the survivor's state may coincidentally have the
  // same shape, and a stale 304 would keep serving the wrong subject_id.
  const stateVersion = `${subjectId}:${resolved.state}:${claimsDigest(resolved.claims)}${liveClaimReadFailed(resolved.claims) ? ":live_read_failed" : ""}`; // TM-live SEN-F08: a failed read never shares a real answer's ETag
  const etag = etagOf(stateVersion);
  if (notModified(req, res, etag)) return;
  res.set("ETag", etag);

  // §5.1 / census S49 — "every server-built state consumed by Map / Discovery /
  // Wall / Compass carries truth class, confidence, freshness AND coverage".
  // Derived by lib/liveEnvelopeTruth, the ONE derivation compassDecision,
  // crowdState, safetyCandidate, liveReference, wallMoments and contextKernelRead
  // already share, so this spec-literal read model cannot disagree with the
  // surfaces about what a claim's standing is. It is a RESTATEMENT, not a new
  // disclosure: `coverage` is coverageFromBucket(sourceCountBucket), and the
  // bucket is already in every served claim. Per claim AND composed for the
  // answer as a whole, because composition is fail-weak (weakest on every axis)
  // and a caller that reads only the top block must not be told the strongest
  // member's standing.
  //
  // AS-OF `generated_at`, NOT LIVE. `truth.freshness` is derived from the clock,
  // so it is a reading taken at the instant in `generated_at` and nothing more —
  // a client holding a 304'd body still holds the freshness of the response it
  // cached. `valid_until` is the field a client degrades on, exactly as before
  // this block existed; `state_version` deliberately does not vary with the
  // clock, or every poll would be a 200.
  const nowMs = now.getTime();
  const claims = resolved.claims.map((c) => ({ ...c, truth: truthOfEnvelope(c, nowMs) }));

  res.json({
    schema_version: SCHEMA_VERSION,
    source_label: stateSourceLabel(resolved.state),
    // The CANONICAL subject the claims describe. For an unmerged place this is
    // the requested id; for a merged-away one it is the survivor, so the caller
    // can see which experience answered rather than being told the merged id
    // carries claims of its own.
    subject_id: subjectId,
    state: resolved.state,
    state_version: stateVersion,
    generated_at: now.toISOString(),
    // §19 "valid_until where operational" — the earliest horizon in the set, i.e.
    // when this answer first stops being wholly current. Null when there is none.
    valid_until: earliestValidUntil,
    // The whole answer's standing: weakest on every axis over the served set,
    // and the floor (unknown / unknown) when the set is empty — "no coverage is
    // not quiet" (§2), stated rather than left to the caller to infer.
    truth: truthOfEnvelopes(resolved.claims, nowMs),
    claims, live_read_failed: liveClaimReadFailed(resolved.claims), // TM-live SEN-F08: the live rung could not be read — `unknown`/`typical` here is not "nothing live"
  });
}));

/**
 * A digest of the claims exactly as they are served, in whatever order they came:
 * every field of every claim moves it, and nothing that is withheld does. `truth`
 * is not in it, for the reason given above: it is derived from the clock.
 */
function claimsDigest(claims: readonly object[]): string {
  const served = claims.map((c) => JSON.stringify(c)).sort().join("\n");
  return createHash("sha256").update(served).digest("base64url").slice(0, 22);
}

// ── GET /v1/experiences/:id/typical-patterns ──────────────────────────────────
router.get("/v1/experiences/:id/typical-patterns", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) return sendError(res, "invalid_payload", "experience id (uuid) required");
  const sc = auth.client ?? getServiceClient();
  if (!sc) return sendError(res, "server_not_configured", "no client");

  // Same merge hop as /live-state, for the same reason and with the same
  // fail-safe fallback. §12 patterns are written for the CANONICAL subject, so
  // querying a merged-away id matches no rows. Without this hop the two §19
  // endpoints in THIS file disagree about one experience: /live-state resolves
  // and answers state 'typical' WITH patterns, while /typical-patterns does not
  // resolve and answers []. One subject, one answer — resolve here too.
  const subjectId = await resolveSurvivorSubjectId(sc, id.data,res);
  if(!subjectId)return;

  const { data, error } = await sc
    .from("intel_historical_patterns")
    .select("id, zone_id, claim_family, pattern_kind, time_band, dow, value_json, confidence, distinct_contributors, window_days, is_invalidation, computed_at, source_label")
    .eq("subject_id", subjectId)
    .order("computed_at", { ascending: false })
    .limit(MAX_PATTERNS);
  if (error) { logger.warn({ err: error }, "typical-patterns read failed"); return sendError(res, "db_error", "pattern read failed"); }

  // Latest row per scope (append-only supersession); a tombstone that is latest
  // means "no typical pattern" for that scope.
  const now = new Date();
  const seen = new Set<string>();
  const patterns: any[] = [];
  let maxComputedMs = 0;
  for (const row of (data as any[]) ?? []) {
    const scope = `${row.zone_id ?? ""}|${row.claim_family}|${row.pattern_kind}|${row.time_band}|${row.dow}`;
    if (seen.has(scope)) continue;
    seen.add(scope);
    if (row.is_invalidation === true) continue; // suppressed by superseding tombstone
    // k-anonymity floor — the one lib/liveClaimRead.readTypicalPatterns applies
    // to these same rows, for the reason given there: a row from before
    // the rule can stand on ONE person's eight visits, and stored rows never change. The
    // scope is already in `seen`, so an older row is not returned in its place. A
    // row without a contributor count reads as 0 and is withheld.
    const distinctContributors = typeof row.distinct_contributors === "number" ? row.distinct_contributors : 0;
    if (!meetsKAnonymity(distinctContributors, PRIVACY_THRESHOLD_V1.minUniqueActors)) continue;
    if (patternWindowPassed(row, now.getTime())) continue; // nothing in its window is left to describe
    // Only a returned row counts toward state_version: a version that moved with a
    // withheld row would still tell the caller that somebody comes here regularly.
    const cms = Date.parse(String(row.computed_at));
    if (!Number.isNaN(cms) && cms > maxComputedMs) maxComputedMs = cms;
    const confidence = publishedConfidence(row.confidence);
    patterns.push({
      claim_family: row.claim_family,
      pattern_kind: row.pattern_kind,
      time_band: row.time_band,
      dow: row.dow,
      value: row.value_json,
      confidence,
      band: confidenceBand(confidence),
      // A pattern is a many-contributor aggregate (consensus-eligible), so a coarse
      // bucket of its PEOPLE is honest; the exact count stays withheld.
      cohort_bucket: mayCountAsConsensus("historical_pattern")
        ? sourceCountBucket(distinctContributors)
        : null,
      source_label: "historical_pattern",
    });
  }

  // The resolved subject is part of the version for the same reason it is on
  // /live-state: if this id is merged away after a client cached the answer, the
  // survivor's pattern set may coincidentally have the same shape, and a stale
  // 304 would keep serving the wrong subject_id.
  const stateVersion = `${subjectId}:${patterns.length}:${maxComputedMs || "-"}`;
  const etag = etagOf(stateVersion);
  if (notModified(req, res, etag)) return;
  res.set("ETag", etag);
  res.json({
    schema_version: SCHEMA_VERSION,
    source_label: "historical_pattern",
    // The CANONICAL subject these patterns describe — the survivor for a
    // merged-away id, exactly as /live-state names it.
    subject_id: subjectId,
    state_version: stateVersion,
    generated_at: now.toISOString(),
    patterns,
  });
}));

// ── GET /v1/neighborhoods/:id/pulse ───────────────────────────────────────────
// :id is the neighborhood key matched against places.neighborhood.
router.get("/v1/neighborhoods/:id/pulse", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const neighborhood = z.string().min(1).max(200).safeParse(req.params.id);
  if (!neighborhood.success) return sendError(res, "invalid_payload", "neighborhood id required");
  const sc = auth.client ?? getServiceClient();
  if (!sc) return sendError(res, "server_not_configured", "no client");

  const generatedAt = new Date().toISOString();

  // The LIVE portion needs the global Live gates (flag chain + kill + pilot) — the
  // same mayExposeLive promotion gate the place read uses. Off ⇒ no live pulse.
  if (!(await liveLabelsServable(sc))) {
    const stateVersion = "0:-";
    const etag = etagOf(stateVersion);
    if (notModified(req, res, etag)) return;
    res.set("ETag", etag);
    return res.json({
      schema_version: SCHEMA_VERSION, source_label: "consensus", neighborhood: neighborhood.data,
      state_version: stateVersion, generated_at: generatedAt,
      pulse: { exposable: false, reason: "no_data", subjectCount: 0, levels: {} },
    });
  }

  // Resolve subjects (places) in the neighborhood.
  const { data: placeRows, error: placeErr } = await sc
    .from("places")
    .select("id")
    .eq("neighborhood", neighborhood.data)
    .limit(MAX_NEIGHBORHOOD_PLACES);
  if (placeErr) { logger.warn({ err: placeErr }, "pulse: place read failed"); return sendError(res, "db_error", "place read failed"); }
  const requestedIds = ((placeRows as any[]) ?? []).map((r) => String(r.id));
  const visibility=await readCanonicalPlaceVisibility(sc,requestedIds);
  if(!visibility.ok){sendError(res,'degraded_unavailable');return;}
  const subjectIds=requestedIds.filter(id=>visibility.visibleIds.has(id));

  let snapshots: PulseSnapshotInput[] = [];
  if (subjectIds.length > 0) {
    const now = new Date();
    const { data: snapData, error: snapErr } = await sc
      .from("intel_state_snapshots")
      // conflict_state is SELECTED: computeNeighborhoodPulse drops a materially
      // conflicted subject rather than fold its plurality value into the
      // distribution (§10). A column that is not read reads as "no conflict".
      .select("subject_id, zone_id, claim_type, value, observed_at, privacy_eligible, expires_at, conflict_state")
      .in("subject_id", subjectIds)
      .eq("claim_type", "crowd.level")
      .eq("privacy_eligible", true)
      .gt("expires_at", now.toISOString())
      .limit(MAX_SNAPSHOTS);
    if (snapErr) { logger.warn({ err: snapErr }, "pulse: snapshot read failed"); return sendError(res, "db_error", "snapshot read failed"); }
    const released = await onlyReleasedScopes(sc, (snapData as any[]) ?? [], now); if (released === null) return sendError(res, "db_error", "released scopes read failed"); // the switches above say whether live is on at all, this list for which zone
    snapshots = released.map((r) => ({
      subjectId: String(r.subject_id),
      claimType: String(r.claim_type),
      value: r.value,
      observedAt: String(r.observed_at),
      // Normalised inside computeNeighborhoodPulse through the shared helper —
      // passed through raw so there is only ever ONE conflict policy.
      conflictState: r.conflict_state,
    }));
  }

  const pulse = computeNeighborhoodPulse(snapshots);
  const etag = etagOf(pulse.stateVersion);
  if (notModified(req, res, etag)) return;
  res.set("ETag", etag);
  res.json({
    schema_version: SCHEMA_VERSION,
    source_label: "consensus",
    neighborhood: neighborhood.data,
    state_version: pulse.stateVersion,
    generated_at: generatedAt,
    pulse: {
      exposable: pulse.exposable,
      reason: pulse.reason,
      subjectCount: pulse.subjectCount,
      // Distribution only when exposable — never a per-subject or below-threshold row.
      levels: pulse.exposable ? pulse.levels : {},
    },
  });
}));

// ── GET /v1/intel/prompt-eligibility ──────────────────────────────────────────
// The PRODUCTION caller of lib/intelThrottle.shouldPrompt for the server-known
// signals (spec §6): the ≤1-unsolicited-prompt-per-45-min throttle (derived from
// this actor's recent intel_observations for the subject) and the fresh-qualifying-
// evidence gate (a live/emerging claim ⇒ no need to prompt). The CLIENT folds this
// with its own local gates — pause (session/category/permanent), Safe Return /
// emergency, and its own 45-minute throttle. Read-only; never writes an observation.
router.get("/v1/intel/prompt-eligibility", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const subjectId = z.string().uuid().safeParse(req.query.subjectId);
  if (!subjectId.success) return sendError(res, "invalid_payload", "subjectId (uuid) required");
  const followupRequired = req.query.followupRequired === "true" || req.query.followupRequired === "1";
  const sc = auth.client ?? getServiceClient();
  if (!sc) return sendError(res, "server_not_configured", "no client");

  const now = new Date();
  const windowIso = new Date(now.getTime() - PROMPT_THROTTLE_WINDOW_MS).toISOString();

  // Same merge hop as the two §19 read models above, and applied ONCE for every
  // signal below — observations, evidence and the throttle key must share one id
  // space or shouldPrompt's `o.subjectId !== args.subjectId` match silently fails
  // open (no match ⇒ "not throttled" ⇒ a prompt we already earned the right to
  // suppress). Resolving here keeps eligibility answering about the same
  // experience the place card and /live-state answer about.
  const canonicalSubjectId = await resolveSurvivorSubjectId(sc, subjectId.data,res);
  if(!canonicalSubjectId)return;

  // This actor's recent observations for this subject — the "recent prompt" signal.
  // They are stored under a contributor id that changes every week (migration
  // 3002), never under the account. Not knowing the ids is not "no report": it is
  // refused like the failed read below, or the throttle would fail open.
  const identities = await readOwnContributorIdentities(sc, auth.user.id);
  if (!identities.ok) { logger.warn({ reason: identities.reason }, "prompt-eligibility: contributor ids unreadable"); return sendError(res, "db_error", "observation read failed"); }
  const { data: obsData, error: obsErr } = await sc
    .from("intel_observations")
    .select("subject_id, observed_at")
    .eq("subject_id", canonicalSubjectId)
    .in("actor_id", identities.identities)
    .gte("observed_at", windowIso);
  if (obsErr) { logger.warn({ err: obsErr }, "prompt-eligibility: observation read failed"); return sendError(res, "db_error", "observation read failed"); }
  const recentObservations: RecentObservation[] = ((obsData as any[]) ?? []).map((r) => ({
    subjectId: String(r.subject_id),
    observedAt: String(r.observed_at),
  }));

  // Fresh qualifying evidence = a live/emerging claim exists (typical/unknown do NOT
  // count — a prompt is exactly how a stale/absent live family gets refreshed).
  const resolved = await resolvePlaceIntelState(sc, canonicalSubjectId, { now });
  const hasFreshQualifyingEvidence = resolved.state === "live" || resolved.state === "emerging";

  const decision = shouldPrompt({
    subjectId: canonicalSubjectId,
    recentObservations,
    hasFreshQualifyingEvidence,
    now,
    state: { followupRequired },
  });

  res.json({
    schema_version: SCHEMA_VERSION,
    // The CANONICAL subject the decision was made about, as on the read models.
    subject_id: canonicalSubjectId,
    prompt: decision.prompt,
    reason: decision.reason,
    throttle_window_ms: PROMPT_THROTTLE_WINDOW_MS,
    generated_at: now.toISOString(),
  });
}));

export default router;

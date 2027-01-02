/**
 * rankLog — fire-and-forget impression logger for the Portava rank_events table.
 *
 * Spec §7: every rankCandidates() call in Pulse, Discovery, and Events must log
 * one `impression` row per served item so the outcome funnel
 * (impression → tap → save/join/rsvp → attended) can be reconstructed for
 * fitting v2 weights.
 *
 * Spec §8 privacy rule: precise GPS coordinates must never be stored.  This
 * module strips any `distanceKm`-adjacent raw-coordinate keys from features
 * before insert.  The computed scalar `distance` feature (already a float
 * 0–1 produced by the distance kernel) is safe and is retained.
 */

import { randomUUID } from "node:crypto";
import { getServiceClient } from "./supabase";
import { logger } from "./logger.js";
import { LIVE_PULSE_SERVE_EVENT } from "../services/ranking/rankingAnalytics.js";
import { recordImpressionDistributionStats } from "../services/ranking/DiscoveryRankingService.js";
import type { ScoredCandidate, RankCandidate } from "./portavaRank";  import { canonicalServedAt } from "./discoveryRecommendationRecord.js";  /* §48 — the rest of this module's Discovery record helpers are imported at its foot's declarations; this line is shared on purpose (anchored citations below). */

// ── Fatigue tracking ──────────────────────────────────────────────────────────
// Fire-and-forget upsert into viewer_creator_fatigue for impression batches.
// Gated by the CREATOR_FATIGUE_ENABLED feature flag. An unreadable flag read is
// REPORTED and keeps the last known value — never cached as an answer (DV-01).
// Dedupes creator IDs per batch (at-most-once per session) to limit write amplification.

let _fatigueFlagCachedAt   = 0;
let _fatigueFlagEnabled    = false;
const FATIGUE_FLAG_TTL_MS  = 60_000; // 60 s TTL matching rankingConfig cache

async function isFatigueEnabled(sc: any): Promise<boolean> {
  if (Date.now() - _fatigueFlagCachedAt < FATIGUE_FLAG_TTL_MS) return _fatigueFlagEnabled;
  try {
    const { data, error } = await sc
      .from("feature_flags")
      .select("enabled")
      .eq("flag", "CREATOR_FATIGUE_ENABLED")
      .maybeSingle();
    if (error) { reportFatigueFlagReadFailure(error); return _fatigueFlagEnabled; } // uncached
    _fatigueFlagEnabled = Boolean((data as any)?.enabled); _fatigueFlagCachedAt = Date.now();
  } catch (err) { reportFatigueFlagReadFailure(err); }
  return _fatigueFlagEnabled;
}

function upsertCreatorFatigueAsync(
  sc:         any,
  viewerId:   string,
  creatorIds: string[],
): void {
  const unique = [...new Set(creatorIds.filter(Boolean))];
  if (unique.length === 0) return;
  // Validate UUIDs — the RPC parameter is UUID[]; non-UUID OSM IDs must be filtered.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const uuidIds = unique.filter((id) => UUID_RE.test(id));
  if (uuidIds.length === 0) return;

  void sc
    .rpc("increment_creator_fatigue_batch", {
      p_viewer_id:  viewerId,
      p_creator_ids: uuidIds,
    })
    .then((r: any) => { if (r?.error) reportFatigueWriteFailure(r.error); }, (e: unknown) => reportFatigueWriteFailure(e));
}

/** Feature keys that carry or could carry raw GPS coordinates — strip on log. */
const COORDINATE_KEYS = new Set(["lat", "lng", "latitude", "longitude", "distanceKm"]);

function stripCoordinateKeys(features: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(features)) {
    if (!COORDINATE_KEYS.has(k)) out[k] = v;
  }
  return out;
}

/**
 * Bulk-insert one `impression` row per scored candidate into `rank_events`.
 *
 * Fire-and-forget: call without `await` so a logging failure never blocks a
 * feed response.  Every failure is REPORTED (logger.warn), never rethrown, and
 * never silent — a PostgREST rejection resolves, so its `error` is bound below.
 * @param scored    Output of rankCandidates() — position is inferred from array order.
 * @param userId    Authenticated viewer.
 * @param surface   "pulse" | "discovery" | "events"
 * @param sessionId Optional session UUID for grouping a single open.
 * @param extraFeatures
 *   Merged into each row's `features` alongside the ranking features. Added for
 *   Stage 0 discovery instrumentation, which records which serve point answered
 *   the request. Callers that log through lib/discoveryServeLog.ts must NOT also
 *   call this function for the same serve — one impression row per served item.
 */
export async function logImpression(
  scored: ScoredCandidate<RankCandidate>[],
  userId: string,
  surface: "pulse" | "discovery" | "events",
  sessionId?: string,
  extraFeatures?: Record<string, string | number | boolean>,  /** §48 / DC-22 — the serve clock the route stamped its RESPONSE with, and the ids it served in order (so `position` is the served one); omitted ⇒ as before. */ served?: { servedAt?: string; servedIds?: readonly string[] },
): Promise<void> {
  try {
    const sc = getServiceClient();
    if (!sc || scored.length === 0) return;

    const servedAt = canonicalServedAt(served?.servedAt ?? new Date().toISOString()), positions = servedPositions(scored, served?.servedIds);
    // Generate one fallback session UUID for the whole batch so every row from
    // this invocation shares the same session_id — mirrors the "single open"
    // semantics callers rely on for funnel reconstruction.
    const effectiveSessionId = sessionId ?? randomUUID();

    const rows = scored.map((s, idx) => {
      const kind = s.candidate.kind;
      // Map CandidateKind → item_kind enum (collapse aliases)
      const itemKind: string =
        kind === "postcard" ? "post" :
        kind === "traveler" ? "buddy" :
        kind === "trip"     ? "plan" :
        kind;

      return {
        user_id:    userId,
        item_id:    s.candidate.id,
        item_kind:  itemKind,
        position:   positions[idx]!,  ...discoveryExposureColumns(surface, { userId, sessionId: effectiveSessionId, servedAt }, positions[idx]!, s.candidate.id),  // §48 DV-40: the stamped id as a COLUMN, on Discovery rows only
        features:   discoveryRecordFeatures(surface, { ...stripCoordinateKeys(s.features), ...(extraFeatures ?? {}) }, { userId, sessionId: effectiveSessionId, servedAt }, positions[idx]!, s, served?.servedIds?.length ?? scored.length),
        outcome:    "impression",
        served_at:  servedAt,
        surface,
        session_id: effectiveSessionId,
      };
    });  if (surface === "discovery") await logDiscoveryPdeServeRequest(sc, { userId, sessionId: effectiveSessionId, servedAt }, rows, extraFeatures, served?.servedIds);  // §48 DV-06 — this request's own row

    // The returned `error` MUST be inspected. A PostgREST-level rejection — a
    // CHECK or FK violation, say — does NOT throw, so relying on the catch below
    // alone loses it twice over: once because it never reaches the catch, and
    // once because the catch is silent. That blindness has a concrete cost:
    // "surface=discovery has only 13 rows" cannot distinguish "the ranked path
    // never ran" from "it ran and every insert was rejected", which is exactly
    // the question the Stage 0 baseline exists to answer.
    //
    // Still fire-and-forget: this warns and returns, it never throws into the
    // feed. logDiscoveryServe already does precisely this.
    const { error: insertError } = await sc.from("rank_events").insert(rows).then((r: any) => settleImpressionInsert(sc, surface, rows, r));  // §48: Discovery rows degrade without 2890/2891, and a replay is a duplicate, not a rejection (DV-37)
    if (insertError) {
      logger.warn(
        { err: insertError, surface, count: rows.length },
        "rankLog: impression insert rejected",
      );
    } else if (!REPLAYED_IMPRESSION_BATCHES.has(rows)) {  // a replayed batch already moved the denominator once
      // Exposure denominator — content_distribution_stats.eligible_impressions
      // mirrors the impression rows that landed, so it is incremented HERE, on
      // the impression path, and only when the insert was accepted. It used to
      // be incremented by the outcome route instead, which made it a count of
      // conversions (00_STATUS defect 4).
      await recordImpressionDistributionStats(sc, rows.map((r) => r.item_id), userId);
    }

    // Fatigue tracking — fire-and-forget, gated by feature flag
    const fatigueEnabled = !REPLAYED_IMPRESSION_BATCHES.has(rows) && await isFatigueEnabled(sc).catch(() => false);
    if (fatigueEnabled) {
      const creatorIds = scored
        .map((s) => s.candidate.authorId as string | null | undefined)
        .filter((id): id is string => typeof id === "string" && id.length > 0);
      upsertCreatorFatigueAsync(sc, userId, creatorIds);
    }
  } catch (err) {
    // Never throws into the feed. Note this catches only THROWN errors; a
    // PostgREST rejection returns an `error` object instead and is handled at
    // the insert above.
    logger.warn({ err }, "rankLog: impression logging threw");
  }
}

/**
 * Narrow a ranked candidate pool down to the items that were actually SERVED,
 * in served order.
 *
 * WHY THIS EXISTS
 * ---------------
 * routes/pulse.ts ranks posts + events + plans + buddies together (~60
 * candidates) and then serves only the posts (~20), after a DRS re-order, the
 * creator-frequency caps and the intent-mode overlays. It used to hand the whole
 * candidate pool to logImpression, so `rank_events` recorded an impression for
 * every candidate — including the events, plans and buddies the response strips
 * entirely, and including posts the overlays had filtered out.
 *
 * Those rows feed content_distribution_stats.eligible_impressions, the exposure
 * DENOMINATOR of the underexposure classification, so the denominator ran about
 * an order of magnitude high and every rate normalised by it was wrong. An
 * impression means "this was shown to this viewer". A candidate that never
 * reached the response was not shown.
 *
 * @param scored    The ranked candidates.
 * @param servedIds The ids in the response body, in the order they are served.
 * @returns One scored entry per served id that has one, in SERVED order. Ids
 *          with no scored counterpart are dropped (they were not ranked), and a
 *          repeated id yields one entry — `position` must be a function of the
 *          served list, and two rows for the same (user, item) would make the
 *          outcome lookup nondeterministic.
 */
export function selectServedImpressions(
  scored:    readonly ScoredCandidate<RankCandidate>[],
  servedIds: readonly string[],
): ScoredCandidate<RankCandidate>[] {
  const byId = new Map<string, ScoredCandidate<RankCandidate>>();
  for (const s of scored) {
    const id = (s.candidate as { id?: unknown }).id;
    if (typeof id === "string" && id.length > 0 && !byId.has(id)) byId.set(id, s);
  }

  const out: ScoredCandidate<RankCandidate>[] = [];
  const emitted = new Set<string>();
  for (const id of servedIds) {
    if (typeof id !== "string" || id.length === 0) continue;
    if (emitted.has(id)) continue;
    const hit = byId.get(id);
    if (!hit) continue;
    emitted.add(id);
    out.push(hit);
  }
  return out;
}

/**
 * Maps raw Compass item.type strings to the item_kind values allowed by the
 * rank_events CHECK constraint ('post','event','plan','buddy','place','gem').
 *
 * Types absent from this map (e.g. 'safety_tip', 'language_tip') are static
 * appended items, not ML-ranked candidates — they are filtered out before
 * insert so they never cause a constraint violation.
 */
const COMPASS_ITEM_KIND: Record<string, string> = {
  event:    "event",
  post:     "post",
  postcard: "post",     // Compass alias for post
  plan:     "plan",
  trip:     "plan",     // Compass alias for plan
  buddy:    "buddy",
  traveler: "buddy",    // Compass alias for buddy
  place:    "place",
  gem:      "gem",
};

/**
 * Log Compass recommendation impressions into rank_events.
 *
 * Accepts the lighter-weight Compass item shape (id + type) rather than the
 * full ScoredCandidate used by the portavaRank pipeline.  item.type values are
 * normalised to the schema-valid item_kind set; static items without a mapping
 * (safety_tip, language_tip, …) are silently skipped.
 *
 * Calls rank_events.insert unconditionally (even when all items are filtered
 * out) so that fire-and-forget behaviour can be verified in timing tests.
 *
 * Fire-and-forget: call without `await` so a logging failure never blocks the
 * recommendations response.  Every failure is REPORTED (logger.warn), never
 * rethrown — the insert's `error` is bound below, exactly as in logImpression.
 * @param items     Served recommendations — id + type from the Compass feed.
 * @param userId    Authenticated viewer.
 * @param sessionId Optional session UUID for grouping a single open.
 */
export async function logCompassImpression(
  items: Array<{ id: string; type: string }>,
  userId: string,
  sessionId?: string,
): Promise<void> {
  try {
    const sc = getServiceClient();
    if (!sc) return;

    const servedAt = new Date().toISOString();

    const rows = items.flatMap((item, idx) => {
      const itemKind = COMPASS_ITEM_KIND[item.type];
      if (!itemKind) return []; // static / unknown type — skip
      return [{
        user_id:    userId,
        item_id:    item.id,
        item_kind:  itemKind,
        position:   idx,
        features:   {},
        outcome:    "impression",
        served_at:  servedAt,
        surface:    "compass",
        session_id: sessionId ?? null,
      }];
    });

    const { error: insertError } = await sc.from("rank_events").insert(rows);
    if (insertError) {
      logger.warn(
        { err: insertError, surface: "compass", count: rows.length },
        "rankLog: compass impression insert rejected",
      );
    } else {
      // Exposure denominator — same rule as logImpression: one increment per
      // distinct item whose impression row landed. Static items were already
      // filtered out above, so they never reach the counter either.
      await recordImpressionDistributionStats(sc, rows.map((r) => r.item_id), userId);
    }
  } catch (err) {
    // Never throws into the feed. Note this catches only THROWN errors; a
    // PostgREST rejection returns an `error` object instead and is handled at
    // the insert above.
    logger.warn({ err }, "rankLog: impression logging threw");
  }
}

// ── Live Pulse serve logging ──────────────────────────────────────────────────
//
// Live Pulse (GET /api/pulse/live) assembles its rail by *urgency*, not by the
// ranker.  There is no ScoredCandidate and no feature vector, so logImpression
// must never be used for it and features must never be fabricated.  What these
// rows do record is a true fact: the item was served to the viewer at this
// position on the Live Pulse rail.
//
// They are written as outcome='impression' + surface='live_pulse'.  The surface
// value is the load-bearing part.  The outcome funnel in routes/rankEvents.ts
// resolves an outcome to an impression with
//
//   .eq("user_id").eq("item_id").eq("surface").eq("outcome","impression")
//   .order("served_at", desc).limit(1)      [ + .eq("session_id") IF sent ]
//
// so writing these rows on surface='pulse' — the ranked /pulse writer's key
// space, with the same canonical entity ids — made the newer Live Pulse row
// steal outcomes belonging to genuine ranked impressions.  session_id does not
// fix that: the filter is skipped entirely whenever the client omits it, so the
// hijack would persist permanently, not just during rollout.  A separate
// surface is a separate key space, so the collision cannot occur at all and the
// ranked corpus is untouched.  session_id is still written and still narrows
// the match when the client echoes it — belt and braces, not the mechanism.
//
// REQUIRES migration 0199_rank_events_live_pulse_surface.sql to be applied LIVE
// before this code ships.  rank_events.surface carries a CHECK constraint and
// this insert is fire-and-forget (see logLivePulseServe): a rejected row is
// reported to onError and nothing else, so shipping first loses 100% of the
// signal while looking identical to working — the exact state 'living_page' is
// in today.
//
// The rows are additionally tagged event_type='live_pulse_serve' as provenance,
// so a consumer fitting ranker weights can select the ranked corpus with
// `event_type IS NULL` without needing to know the surface vocabulary.

/**
 * Live Pulse `item_type` → rank_events `item_kind`.
 *
 * Only the four existing CHECK-constraint values are used ('event','plan',
 * 'buddy','gem'); no aliases and no new vocabulary.  A type mapped to
 * `undefined` — or any type absent from the table — emits NO row at all.
 * Excluded on purpose:
 *
 *   circle        — item_id is a trips.id but the action is navigate_circle;
 *                   there is no rankable circle entity.
 *   safe_return   — a safety session, not a recommendation.
 *   compass       — excluded by product decision (its item_id is a real
 *                   hidden_gems.id, so this drops genuine gem impressions).
 *   buddy_request — item_id is a buddy_bookings PK, NOT a buddy entity id.
 *                   There is no permitted item_kind for a booking, and
 *                   mislabelling booking PKs as 'buddy' would merge two entity
 *                   namespaces into one (user_id, item_id) key space.  The
 *                   booking rows do carry a buddy_id / traveler_id, but the
 *                   *served* entity is the booking, not the buddy: emitting the
 *                   counterparty's id would claim an impression of a person the
 *                   rail never actually recommended.  A known gap is preferable
 *                   to permanently wrong data.
 */
const LIVE_PULSE_ITEM_KIND: Record<string, string | undefined> = {
  event:           "event",  // pulse.ts hosted / rsvp'd / saved — events.id
  trip:            "plan",   // pulse.ts trip_members  — trips.id
  trip_request:    "plan",   // pulse.ts join requests — trips.id, navigate_trip
  hidden_gem:      "gem",    // pulse.ts hidden gems   — hidden_gems.id
  // Buddy cards: the rail's item_id is rent_buddy_profiles.id, but rank_events
  // must store the buddy's user_id to match the ranked /pulse writer — the
  // route supplies it via _rankItemId, and without it no row is emitted.
  available_buddy: "buddy",

  circle:          undefined,
  safe_return:     undefined,
  compass:         undefined,
  buddy_request:   undefined,
};

/**
 * Pure mapping from a Live Pulse item_type to the rank_events item_kind.
 *
 * Returns `null` for every excluded or unknown type — including any
 * LivePulseItemType added later that nobody remembers to map.  Fail-closed:
 * an unmapped type produces no row rather than a CHECK-constraint violation
 * that would fail the whole batch.
 */
export function livePulseItemKind(itemType: string): string | null {
  // hasOwnProperty guard: a bare index would resolve inherited keys such as
  // "constructor" / "toString" to Object.prototype members.
  if (!Object.prototype.hasOwnProperty.call(LIVE_PULSE_ITEM_KIND, itemType)) return null;
  return LIVE_PULSE_ITEM_KIND[itemType] ?? null;
}

/**
 * Shape this module needs from a served Live Pulse rail item.
 *
 * `_rankItemId` is the route's internal override for the id the entity is known
 * by in rank_events, used when the rail's client-facing `item_id` is a
 * different id for the same thing (available_buddy: rail carries
 * rent_buddy_profiles.id, rank_events must carry the buddy's user_id).  It is
 * stripped from the HTTP response in routes/pulse.ts.
 */
export interface LivePulseServeInput {
  item_type:    string;
  item_id:      string;
  id?:          string;
  _rankItemId?: string | null;
}

/**
 * item_kinds whose id namespace is fixed by the ranked writer, and which may
 * therefore only be emitted with an explicit `_rankItemId`.
 *
 * 'buddy': the ranked /pulse writer builds buddy candidates as `id: b.user_id`
 * (routes/pulse.ts) and logImpression stores that as item_id, so every
 * item_kind='buddy' row in the corpus is keyed by user_id.  surface='live_pulse'
 * gives these rows their own key space, so a rent_buddy_profiles.id here could
 * no longer collide with a ranked row — but it would still be the wrong id:
 * every cross-surface join, every per-entity rollup, and any future comparison
 * of live_pulse against pulse exposure would silently miss.  One entity, one
 * id, everywhere.  Fail closed: no override, no row.
 */
const RANK_ID_REQUIRED_KINDS = new Set<string>(["buddy"]);

/** One rank_events row describing a served Live Pulse rail item. */
export interface LivePulseServeRow {
  recommendation_id: string;
  user_id:      string;
  item_id:      string;
  item_kind:    string;
  position:     number;
  outcome:      "impression";
  served_at:    string;
  /**
   * Live Pulse's own surface key space — NOT 'pulse'.  Permitted live only by
   * migration 0199_rank_events_live_pulse_surface.sql.  Changing this back to
   * 'pulse' re-opens the outcome-attribution hijack described at the top of
   * this section.
   */
  surface:      "live_pulse";
  session_id:   string;
  event_type:   string;
  content_type: string;
}

/**
 * Pure row builder for Live Pulse serve telemetry — exported for direct testing.
 *
 * Invariants this function is responsible for:
 *  • `item_id` is ALWAYS a canonical entity id: `item._rankItemId` when the
 *    route supplied one, otherwise `item.item_id`.  The presentation key
 *    `item.id` is the composite `${item_type}:${entity}` and would join to
 *    nothing; it is never read here.
 *  • An item_kind in RANK_ID_REQUIRED_KINDS emits NOTHING unless
 *    `_rankItemId` is a non-empty string, because for those kinds the
 *    rail's own `item_id` belongs to a different namespace than the one the
 *    ranked writer uses for the same entity.
 *  • `surface` is always 'live_pulse'.  Never 'pulse' — see the section
 *    header; that is the whole reason this writer exists separately.
 *  • `features` is absent from every row.  The column is NOT NULL DEFAULT
 *    '{}'::jsonb, so the database supplies the empty object.  Writing a
 *    synthetic feature vector for un-ranked items is forbidden.
 *  • `position` is the index in the SERVED array (post urgency-sort).  Excluded
 *    types consume an index without producing a row, so the emitted sequence
 *    has gaps — that is correct, the item really did occupy that slot.
 *  • At most one row per (item_kind, item_id) per response.  addItem() in
 *    pulse.ts dedups on `${item_type}:${item_id}`, so the same trips.id can
 *    legitimately arrive as both 'trip' and 'trip_request'; both map to 'plan',
 *    and two rows sharing (user_id, item_id, surface, served_at) would make the
 *    "most recent impression for user+item" outcome lookup nondeterministic.
 *    The first occurrence (lowest position = highest urgency) wins.
 *
 * @param items     Served items, in served order. `id` is accepted only so the
 *                  full LivePulseItem can be passed; it is deliberately unused.
 * @param userId    Authenticated viewer.
 * @param sessionId Session UUID shared by every row of one response.
 * @param servedAt  ISO timestamp shared by every row of one response.
 */
export function buildLivePulseServeRows(
  items:     LivePulseServeInput[],
  userId:    string,
  sessionId: string,
  servedAt:  string,
  receipts?: Map<LivePulseServeInput, string>,
): LivePulseServeRow[] {
  const emitted = new Map<string, { displayId: string; token: string }>();

  return items.flatMap((item, idx) => {
    const itemKind = livePulseItemKind(item.item_type);
    if (!itemKind) return [];                 // excluded / unknown type — skip

    // Namespace resolution.  For most kinds the rail's item_id already IS the
    // id the ranker uses; where it is not, the route must say so explicitly.
    const override = item._rankItemId;
    const hasOverride = typeof override === "string" && override.length > 0;
    if (RANK_ID_REQUIRED_KINDS.has(itemKind) && !hasOverride) return [];
    const itemId = hasOverride ? override : item.item_id;
    // item_id is NOT NULL in rank_events; a blank id would fail the whole batch.
    if (typeof itemId !== "string" || itemId.length === 0) return [];

    const key = `${itemKind}:${itemId}`;
    const previous = emitted.get(key);
    if (previous) {
      // The trip and request cards are separate ways to see the same plan.
      if (previous.displayId === item.item_id) receipts?.set(item, previous.token);
      return [];
    }
    const token = livePulseExposureId(userId, sessionId, servedAt, idx, itemId, item.item_id);
    emitted.set(key, { displayId: item.item_id, token });
    receipts?.set(item, token);

    return [{
      recommendation_id: token,
      user_id:      userId,
      item_id:      itemId,                   // canonical entity id — never item.id
      item_kind:    itemKind,
      position:     idx,                      // index in the served array; gaps kept
      outcome:      "impression" as const,
      served_at:    servedAt,
      surface:      "live_pulse" as const,
      session_id:   sessionId,
      event_type:   LIVE_PULSE_SERVE_EVENT,
      content_type: item.item_type,           // finer provenance item_kind collapses
      // features intentionally omitted — DB default '{}'. These items are
      // urgency-assembled, never ranker-scored: there is no feature vector.
    }];
  });
}

/**
 * Log Live Pulse serve rows into rank_events.
 *
 * Fire-and-forget: call with `void` and never `await` it — GET /api/pulse/live
 * must respond regardless of what rank_events does.  This function never
 * throws and never rejects; failures are reported through `onError` only.
 *
 * Unlike logCompassImpression this early-returns when nothing is emittable,
 * rather than issuing an empty insert: /pulse/live is polled continuously, and
 * a pointless round trip per poll is not worth the test convenience.
 *
 * @param rows      The same prepared batch whose tokens the rail received.
 * @param onError   Optional non-fatal error sink (e.g. req.log.warn).
 */
export async function logLivePulseServe(
  rows: LivePulseServeRow[],
  onError?:  (err: unknown) => void,
): Promise<void> {
  try {
    const sc = getServiceClient();
    if (!sc) return;

    if (rows.length === 0) return;

    const { error } = await sc.from("rank_events").insert(rows);
    if (error) onError?.(error);
  } catch (err) {
    // Never rethrow — a logging failure must not surface as an unhandled
    // rejection on the response path.
    try { onError?.(err); } catch { /* the error sink itself failed — swallow */ }
  }
}

// ── Fatigue-tracking error sinks (census DV-01) ───────────────────────────────
//
// DECLARED AT THE FOOT OF THE MODULE ON PURPOSE. Their only callers are
// isFatigueEnabled and upsertCreatorFatigueAsync at the very top of the file,
// which sits ABOVE every anchored doc citation into it (`lib/rankLog.ts:9-12`,
// `:81`, `:142`, `:143-148`, `:154`, `:255`, `:298`). A declaration inserted up
// there would move all seven. Function declarations hoist, so the call sites
// bind to these regardless of position, and the citations stay where they are.
//
// WHY THESE EXIST AT ALL. supabase-js RESOLVES a failed read: a statement
// timeout, a dropped connection pooled away, an RLS denial and a missing row
// all arrive as the SAME `{ data: null }` once `error` is discarded. The flag
// read below the header used to discard it and then CACHE the fabricated
// `false` for the full 60 s TTL, so an outage did not merely look like "the
// flag is off" — it HELD the flag off for a minute, in a process where nothing
// had been read. Binding the error is what makes the two distinguishable; not
// caching it is what stops one unreadable read from deciding the next minute.

/**
 * An unreadable CREATOR_FATIGUE_ENABLED read.
 *
 * Fail-closed in the sense that matters here: the caller returns the LAST KNOWN
 * value (initially `false`, i.e. the gate stays shut) and leaves the TTL cache
 * untouched, so the next call re-reads rather than serving an answer nobody
 * obtained. Never throws — `logImpression` is on the feed path.
 */
function reportFatigueFlagReadFailure(err: unknown): void {
  logger.warn(
    { err, flag: "CREATOR_FATIGUE_ENABLED" },
    "rankLog: CREATOR_FATIGUE_ENABLED read failed — flag value not refreshed, not cached",
  );
}

/**
 * A rejected `increment_creator_fatigue_batch`.
 *
 * The call is voided rather than awaited, and it used to be `.then(() => {},
 * () => {})` — which discards the resolved `{ error }` AND the rejection, so a
 * dropped RPC and a successful one were byte-identical from outside. Reported
 * here at warn level; the impression path continues either way.
 */
function reportFatigueWriteFailure(err: unknown): void {
  logger.warn(
    { err, rpc: "increment_creator_fatigue_batch" },
    "rankLog: creator fatigue upsert rejected",
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// census-discovery §48 — the Discovery record on the two PDE serve paths
// ═════════════════════════════════════════════════════════════════════════════
//
// `GET /discovery`'s cache-A PDE cohort and its cold fetch log through
// `logImpression`, not `logDiscoveryServe`, because they carry the ranker's
// real feature vector. Before §48 those rows had NO recommendation id, no model
// version, no reason codes and a session and clock of their own — so the
// `recommendationId` the route put on its RESPONSE joined to no row at all on
// exactly the two paths that rank per viewer (DV-40 "2 of 6 serve points mint
// nothing", DV-46). These helpers complete the record for `surface ===
// "discovery"` ONLY: pulse and events rows are byte-identical to what they were.
//
// Declared at the foot for the reason the fatigue sinks above give: the
// citations into this file sit at fixed lines.

import { livePulseExposureId } from "./discoveryRecommendationId.js";
import { servedRecommendationId, serveIdFor, screenFeaturesForStorage, discoveryExposureRowIdFor, isDuplicateDiscoveryExposureRow, DISCOVERY_EVENT_SCHEMA_VERSION, DISCOVERY_EVENT_PRIVACY_CLASS, type ServeExposure } from "./discoveryRecommendationRecord.js";
import { isMissingRecommendationIdSchema, noteRecommendationIdAbsent, recommendationIdSchemaAbsent } from "./rankEventsProvenance.js";
import { DISCOVERY_PDE_MODEL_VERSION, pdeFeatureProvenanceFeatures } from "./discoveryRankProvenance.js";
import { reasonCodesFromSignals } from "./discoveryReasonCodes.js";
import { logDiscoveryServeRequest, type DiscoveryServePointId } from "./discoveryServeLog.js";

/** This module's name where it latches the shared schema state. */
const RANK_LOG_WRITER = "lib/rankLog.ts";

/**
 * Batches whose insert was refused WHOLE as a replay of rows already written
 * (23505 on 2891's exposure index). They landed once already, so they must not
 * move `eligible_impressions` a second time. A WeakSet keyed by the batch array:
 * nothing is retained after the call.
 */
const REPLAYED_IMPRESSION_BATCHES = new WeakSet<object>();

/**
 * The columns a Discovery exposure row carries beyond the pre-§48 shape:
 * 2891's `recommendation_id` and 2890's `schema_version` / `privacy_class`.
 * Omitted entirely (not nulled) off Discovery, and wherever the shared latch
 * says this database lacks them.
 */
function discoveryExposureColumns(
  surface: string, e: ServeExposure, position: number, itemId: string,
): Record<string, string | number> {
  if (surface !== "discovery" || recommendationIdSchemaAbsent()) return {};
  return {
    recommendation_id: servedRecommendationId(e, position, itemId), id: discoveryExposureRowIdFor(servedRecommendationId(e, position, itemId)),
    schema_version:    DISCOVERY_EVENT_SCHEMA_VERSION,
    privacy_class:     DISCOVERY_EVENT_PRIVACY_CLASS,
  };
}

/**
 * A Discovery row's `features`: screened (an unclassified key is refused, by
 * name — DV-39) and completed with the record's own keys, written AFTER the
 * caller's so no caller can restate them.
 *
 * Reason codes are the ones the ranker's own POSITIVE contributions ground,
 * strongest first, through DV-18's vocabulary — the same mapping the Compass
 * path uses, so a PDE row never claims a reason the score did not earn and a
 * guardrailed signal (trust, seenPenalty) never becomes one.
 */
function discoveryRecordFeatures(
  surface: string,
  features: Record<string, string | number | boolean>,
  e: ServeExposure,
  position: number,
  scored: ScoredCandidate<RankCandidate>,
  servedCount: number,
): Record<string, unknown> {
  if (surface !== "discovery") return features;
  const screened = screenFeaturesForStorage(features);
  const signals = Object.entries(scored.features ?? {})
    .filter(([, v]) => typeof v === "number" && Number.isFinite(v) && v > 0)
    .sort((a, b) => (b[1] as number) - (a[1] as number))
    .map(([k]) => k);
  return {
    ...screened.kept,
    recommendationId: servedRecommendationId(e, position, scored.candidate.id),
    modelVersion:     DISCOVERY_PDE_MODEL_VERSION,  ...pdeFeatureProvenanceFeatures(scored),  // §75 (DC-17, H-P21-2): featureVersion, rankedAt, sourceWindow, momentumProvenance — the record's own keys, after the screen like modelVersion; none when no PDE run scored this candidate
    reasonCodes:      reasonCodesFromSignals(signals),
    schemaVersion:    DISCOVERY_EVENT_SCHEMA_VERSION,
    privacyClass:     DISCOVERY_EVENT_PRIVACY_CLASS,
    serveId:          serveIdFor(e),
    servedCount,
    ...(screened.refused.length > 0 ? { privacyRefused: screened.refused } : {}),
  };
}

/**
 * Settle a Discovery impression insert:
 *   - a replay of this exact batch (23505 on 2891's index) is a DUPLICATE —
 *     reported as success, remembered so the denominator does not move twice;
 *   - a database without 2890/2891 (42703 / PGRST204 / 42P10) latches the
 *     shared state and the batch is redone ONCE without the three columns,
 *     so adding the join key never costs the rows it was added to join;
 *   - anything else is returned untouched for the caller's existing warn.
 * Off Discovery the result passes through unchanged.
 */
async function settleImpressionInsert(
  sc: any, surface: string, rows: Array<Record<string, unknown>>, result: any,
): Promise<{ error: unknown }> {
  const error = result?.error ?? null;
  if (surface !== "discovery" || !error) return { error };
  if (isDuplicateDiscoveryExposureRow(error, rows)) {
    REPLAYED_IMPRESSION_BATCHES.add(rows);
    return { error: null };
  }
  if (!isMissingRecommendationIdSchema(error)) return { error };
  if (noteRecommendationIdAbsent(RANK_LOG_WRITER)) {
    logger.warn(
      { err: error, migration: "2891_rank_events_recommendation_id.sql" },
      "rankLog: rank_events.recommendation_id / schema_version / privacy_class unavailable — " +
      "Discovery exposures written WITHOUT a join key until 2890/2891 are applied here",
    );
  }
  // Spelled out, never spread-minus-keys: check:write-path-columns must be able
  // to read the column list of every write into this table.
  const legacy = rows.map((r) => ({
    user_id:    r["user_id"],
    item_id:    r["item_id"],
    item_kind:  r["item_kind"],
    position:   r["position"],
    features:   r["features"],
    outcome:    r["outcome"],
    served_at:  r["served_at"],
    surface:    r["surface"],
    session_id: r["session_id"],
  }));
  const retry = await sc.from("rank_events").insert(legacy);
  return { error: retry?.error ?? null };
}

/**
 * The SERVED position of each scored row.
 *
 * `logImpression`'s callers hand it the scored subset of a served page, in
 * served order, but a served item the ranker said nothing about is filtered out
 * of that subset — so the subset's index is not the served position, and an id
 * derived from it is not the id the RESPONSE carried for that item. Given the
 * served ids, each scored row takes the next served slot holding its id
 * (repeats included, in order). Without them, the historical index — every
 * pulse and events caller, unchanged.
 */
function servedPositions(
  scored: ReadonlyArray<ScoredCandidate<RankCandidate>>,
  servedIds?: readonly string[],
): number[] {
  if (!servedIds || servedIds.length === 0) return scored.map((_, i) => i);
  const out: number[] = [];
  let cursor = 0;
  for (let i = 0; i < scored.length; i++) {
    const id = scored[i]!.candidate.id;
    let j = cursor;
    while (j < servedIds.length && servedIds[j] !== id) j++;
    if (j < servedIds.length) { out.push(j); cursor = j + 1; }
    else out.push(i);   // not on the served page at all: keep the old index rather than invent one
  }
  return out;
}

/** DV-06 — the per-request row for a PDE-ranked Discovery serve. Never throws. */
async function logDiscoveryPdeServeRequest(
  sc: any,
  e: ServeExposure,
  rows: ReadonlyArray<{ item_id: string; item_kind: string }>,
  extraFeatures?: Record<string, string | number | boolean>,
  servedIds?: readonly string[],
): Promise<void> {
  const servePoint = extraFeatures?.["servePoint"];
  if (typeof servePoint !== "number") return;
  const { kept } = screenFeaturesForStorage(extraFeatures ?? {});
  await logDiscoveryServeRequest(sc, {
    userId:     e.userId,
    sessionId:  e.sessionId,
    servedAt:   e.servedAt,
    servePoint: servePoint as DiscoveryServePointId,
    route:      typeof extraFeatures?.["route"] === "string" ? (extraFeatures["route"] as string) : "GET /discovery", modelVersion: DISCOVERY_PDE_MODEL_VERSION,
    // The REQUEST served every id on its page, scored or not; the denominator
    // is the page, not the ranked subset.
    items:      servedIds && servedIds.length > 0
      ? servedIds.map((id) => ({ id }))
      : rows.map((r) => ({ id: r.item_id, kind: r.item_kind as any })),
    context:    kept,
  });
}

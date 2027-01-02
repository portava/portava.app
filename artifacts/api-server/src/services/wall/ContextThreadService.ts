/**
 * ContextThreadService — the Wall's bridge from a social object to Portava's
 * surrounding functions (spec §8/§9).
 *
 * OWNS: the DECISION of whether a compact Context Thread earns its place beneath
 * a feed object, and the SHAPE of that thread. DOES NOT OWN: any of the
 * contextual truth — every fact it emits is read from a canonical system through
 * that system's own gated read path, never invented here:
 *
 *   live_place       → lib/liveClaimRead.readLiveClaimEnvelopes (self-gating;
 *                       fail-closed; the live-label truth boundary is enforced
 *                       there, so a stale / prediction / below-floor claim never
 *                       reaches a thread).
 *   trip_relevance   → the viewer's OWN trips (owner_id = viewer) — never another
 *                       user's trip, so this leaks nothing.
 *   social_presence  → PUBLIC posts at the place by people the viewer follows —
 *                       a disclosure-safe signal (they publicly posted about being
 *                       there). Exact person location is NEVER inferred (spec §23).
 *   hidden_gem       → hidden_gems + lib/hiddenGemState derivation, behind the
 *                       gem's disclosure policy (only a gem that is public in
 *                       sensitivity and visibility is named under a post, §20).
 *   buddy            → rent_buddy_profiles availability at CITY granularity only —
 *                       never a precise Buddy coordinate (spec §19). Behind BOTH
 *                       wall_rab_integration_enabled AND the RAB master
 *                       rent_buddy_enabled, fail-closed.
 *
 * THE DEFAULT IS "NO THREAD" (spec §9). Contextual intelligence earns space; it
 * does not receive space merely because data exists. `shouldAttachContextThread`
 * returns false by default and every one of its eight conditions must hold. The
 * service gathers candidate facts fail-soft, runs the §9 gate on each, and
 * attaches AT MOST ONE thread — the single most useful survivor — because the
 * Context Thread is a compact attachment, not a panel of annotations.
 *
 * Everything here is fail-soft: any canonical read that throws yields NO
 * candidate rather than an error, so a Context Thread hiccup can never collapse
 * the feed (spec §34). The whole surface is behind wall_context_threads_enabled
 * (fail-closed) — off, no object ever carries a thread.
 */
import { tripHasEnded } from "../../domain/trips/invariants/tripStatus.js";
import type {
  ContextThread,
  ContextThreadKind,
  FreshnessState,
  WallAction,
  WallProjection,
} from "../../lib/wallProjection.js";
import {
  coverageFromBucket,
  deriveWallTruthClass,
  promotionLabelFor,
} from "../../lib/wallProjection.js";
import { readLiveClaimEnvelopes, type LiveClaimEnvelope } from "../../lib/liveClaimRead.js";
import { deriveGemProjection } from "../hiddenGems/HiddenGemContributionService.js"; import { mayDiscloseGemIdentity } from "../hiddenGems/HiddenGemPrivacyGuard.js"; // one line: this file is cited by line
import { isFlagEnabled } from "../../lib/featureFlags.js";
import { isRentBuddyMasterEnabled } from "./wallRabGate.js";
import { logger } from "../../lib/logger.js"; import { onlySuggestable } from "../../lib/chosenVisibility.js"; import { keepFor, recommendedBuddy, recommendedGem, type AskedFor } from "../../lib/recommendationChoices.js";

// ── Policy (spec §9 thresholds) ──────────────────────────────────────────────

/**
 * The §9 policy. `maxAgeMs` is the freshness horizon: a contextual fact older
 * than this is suppressed (`freshness <= policy.maxAge`). `minConfidence` and
 * `minUtility` are the earn-your-space floors. Deliberately conservative — the
 * default outcome of the gate should often be false (spec §9).
 */
export interface ContextThreadPolicy {
  minConfidence: number;
  maxAgeMs: number;
  minUtility: number;
}

export const DEFAULT_CONTEXT_THREAD_POLICY: ContextThreadPolicy = {
  minConfidence: 0.55,
  maxAgeMs: 6 * 60 * 60 * 1000, // 6h — a "context" fact older than this is stale
  minUtility: 0.5,
};

// ── The §9 eligibility gate ──────────────────────────────────────────────────

/**
 * The input to the §9 gate. Every field is a resolved decision-signal about ONE
 * candidate thread. `freshnessAgeMs` is the AGE of the underlying fact in
 * milliseconds (0 for a structural fact like the viewer's own trip); the gate
 * compares it against policy.maxAgeMs (spec §9: `freshness <= policy.maxAge`).
 */
export interface ContextThreadGateInput {
  /** The viewer is authorized to see this contextual fact (spec §9/§23). */
  viewerAuthorized: boolean;
  /** The fact is contextually relevant to THIS object (not merely present). */
  contextRelevant: boolean;
  /** 0..1 confidence in the fact. */
  confidence: number;
  /** Age of the fact in ms (lower is fresher). */
  freshnessAgeMs: number;
  /** The fact would disclose a sensitive/protected subject (spec §20/§23). */
  sensitiveDisclosure: boolean;
  /** The fact already appears in the Live For You strip (spec §4/§15). */
  duplicatesLiveStrip: boolean;
  /** Too many threads already in the visible window (spec §15 visualOverload). */
  visualOverload: boolean;
  /** 0..1 expected usefulness of surfacing this thread. */
  expectedUtility: number;
}

/**
 * The §9 eligibility gate. Returns false BY DEFAULT — a Context Thread is
 * attached only when every one of the eight conditions holds. This is a pure
 * function of its inputs and the policy, so the "does contextual intelligence
 * earn space here?" decision is fully testable without any I/O.
 */
export function shouldAttachContextThread(
  input: ContextThreadGateInput,
  policy: ContextThreadPolicy = DEFAULT_CONTEXT_THREAD_POLICY,
): boolean {
  return (
    input.viewerAuthorized &&
    input.contextRelevant &&
    input.confidence >= policy.minConfidence &&
    input.freshnessAgeMs <= policy.maxAgeMs &&
    !input.sensitiveDisclosure &&
    !input.duplicatesLiveStrip &&
    !input.visualOverload &&
    input.expectedUtility >= policy.minUtility
  );
}

// ── §4 live-strip signal identity ─────────────────────────────────────────────

/**
 * The key under which a Live For You strip item's (subject, kind) pair is
 * recorded for §4 dedup. Built from `LiveForYouItem.subjectId` +
 * `LiveForYouItem.liveObjectType` on the route side, and looked up here.
 *
 * The separator cannot occur inside a uuid subject id or a `LiveObjectType`
 * token, so two different pairs can never collide into one key.
 */
export function liveStripSignalKey(subjectId: string, liveObjectType: string): string {
  return `${subjectId}::${liveObjectType}`;
}

/**
 * The strip kind a Context Thread of this kind would RESTATE (§4: "never repeat
 * a live signal that already appears in the strip").
 *
 * `live_place` is deliberately absent: it is deduped at SUBJECT level instead,
 * because a strip item of any kind on that place already carries the place's
 * current state. `map`, `memory` and `compass` are absent because they are not
 * live signals at all — a "you saved this in March" thread does not repeat
 * anything the strip said, so suppressing it would lose information rather than
 * remove a duplicate.
 */
const THREAD_KIND_TO_LIVE_OBJECT_TYPE: Partial<Record<ContextThreadKind, string>> = {
  hidden_gem: "hidden_gem",
  social_presence: "social_presence",
  buddy: "buddy",
  trip_relevance: "trip_signal",
};

/**
 * True when the strip already shows THIS kind of live signal about THIS place.
 *
 * Before this existed, `duplicatesLiveStrip` was hardcoded `false` in six of the
 * seven candidate builders, so the §9 gate's dedup condition could only ever
 * fire for `live_place`: a `hidden_gem` strip item and a `hidden_gem` thread on
 * the same place both rendered, and §4 was enforced for one kind out of five.
 */
export function threadDuplicatesLiveStrip(
  kind: ContextThreadKind,
  placeId: string | null | undefined,
  viewer: Pick<ContextThreadViewerContext, "liveStripSignals">,
): boolean {
  if (!placeId) return false;
  const liveObjectType = THREAD_KIND_TO_LIVE_OBJECT_TYPE[kind];
  if (!liveObjectType) return false;
  return viewer.liveStripSignals?.has(liveStripSignalKey(placeId, liveObjectType)) ?? false;
}

// ── Candidates ────────────────────────────────────────────────────────────────

/** A proposed thread plus the §9 gate input that decides whether it renders. */
export interface ContextThreadCandidate {
  thread: ContextThread;
  gate: ContextThreadGateInput;
}

/**
 * Kind priority for tie-breaking when two candidates pass the gate with equal
 * expected utility. Live > social > trip > gem > buddy > map > memory > compass —
 * the most decision-relevant, time-sensitive facts win the single slot.
 */
const KIND_PRIORITY: Record<ContextThreadKind, number> = {
  live_place: 8,
  social_presence: 7,
  trip_relevance: 6,
  hidden_gem: 5,
  buddy: 4,
  map: 3,
  memory: 2,
  compass: 1,
};

/**
 * Select AT MOST ONE thread from the candidates: the highest-expected-utility
 * survivor of the §9 gate (tie-break on kind priority). Pure and fully testable.
 * `windowSaturated` folds the cross-item §15 context-thread cap into every
 * candidate's `visualOverload`, so a saturated window yields no thread.
 */
export function selectContextThread(
  candidates: ContextThreadCandidate[],
  policy: ContextThreadPolicy = DEFAULT_CONTEXT_THREAD_POLICY,
  opts: { windowSaturated?: boolean } = {},
): ContextThread | undefined {
  const survivors: ContextThreadCandidate[] = [];
  for (const c of candidates) {
    const gate: ContextThreadGateInput = {
      ...c.gate,
      visualOverload: c.gate.visualOverload || opts.windowSaturated === true,
    };
    if (shouldAttachContextThread(gate, policy)) survivors.push(c);
  }
  if (survivors.length === 0) return undefined;
  survivors.sort((a, b) => {
    if (b.gate.expectedUtility !== a.gate.expectedUtility) {
      return b.gate.expectedUtility - a.gate.expectedUtility;
    }
    return KIND_PRIORITY[b.thread.kind] - KIND_PRIORITY[a.thread.kind];
  });
  return survivors[0].thread;
}

// ── Viewer context ────────────────────────────────────────────────────────────

export interface ContextThreadViewerContext {
  viewerId: string; /** The viewer's Compass choices: a thread about a gem or a Buddy is a suggestion. */ asked?: AskedFor;
  followedCreatorIds?: Set<string>;
  viewerTripIds?: Set<string>;
  currentCity?: string | null;
  /** Subjects already shown in the Live For You strip (dedup, spec §4/§15). */
  liveStripSubjectIds?: Set<string>;
  /**
   * The strip's (subject, live-object-type) pairs, keyed by
   * `liveStripSignalKey`. §4 forbids repeating a live signal that already
   * appears in the strip; `liveStripSubjectIds` alone can only express "this
   * place is in the strip somehow", which is the right rule for the `live_place`
   * thread (it restates the strip's place-state claim whatever kind won the
   * slot) but far too coarse for the others — a `hidden_gem` thread must be
   * suppressed by a `hidden_gem` strip item on the same place, not by a
   * `buddy` one.
   *
   * Optional: when it is absent, only the `live_place` subject-level rule
   * applies, which is exactly the behaviour that existed before.
   */
  liveStripSignals?: ReadonlySet<string>;
  /** True when the per-window context-thread cap is already reached (§15). */
  windowSaturated?: boolean;
  /**
   * wall_rab_integration_enabled — NECESSARY but not sufficient for the buddy
   * candidate reader, which also re-reads the RAB master `rent_buddy_enabled`
   * itself (fail-closed) so it can never advertise a disabled product.
   */
  rabEnabled?: boolean;
  /** wall_compass_handoff_enabled — gates the compass candidate reader (§21:
   *  Compass is opt-in per object, never a permanent panel). */
  compassHandoffEnabled?: boolean;
  now?: Date;
}

// ── freshness helpers ────────────────────────────────────────────────────────

function ageMs(iso: string | null | undefined, now: Date): number {
  if (!iso) return Number.POSITIVE_INFINITY;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return Number.POSITIVE_INFINITY;
  return Math.max(0, now.getTime() - t);
}

function freshnessFromEnvelope(env: LiveClaimEnvelope, now: Date): FreshnessState {
  const valid = Date.parse(env.validUntil);
  if (!Number.isNaN(valid) && valid <= now.getTime()) return "stale";
  return env.state === "live" ? "live" : "recent";
}

/** A crowd-level string from a live claim value, if present. */
function crowdLabel(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const lvl = (value as any).level;
    if (typeof lvl === "string") return lvl;
  }
  return null;
}

const CROWD_PHRASE: Record<string, string> = {
  quiet: "Quiet right now",
  low: "Quiet right now",
  moderate: "Moderately busy right now",
  medium: "Moderately busy right now",
  busy: "Busy right now",
  high: "Busy right now",
  very_busy: "Very busy right now",
  very_high: "Very busy right now",
};

// ── Canonical readers (each fail-soft: any error ⇒ null, never throws) ────────

/**
 * live_place — the current, gated live state of the object's place. Reuses the
 * canonical Live Intelligence read path, which is itself fully gated and
 * fail-closed, so a stale / below-floor / prediction claim never reaches here.
 */
async function readLivePlaceCandidate(
  sc: any,
  projection: WallProjection,
  viewer: ContextThreadViewerContext,
): Promise<ContextThreadCandidate | null> {
  const place = projection.place;
  if (!place?.placeId) return null;
  const now = viewer.now ?? new Date();
  try {
    const envelopes = await readLiveClaimEnvelopes(sc, place.placeId, { now });
    const env = envelopes[0]; // best/current first
    if (!env) return null;
    const freshness = freshnessFromEnvelope(env, now);
    if (freshness === "stale") return null;
    const crowd = crowdLabel(env.value);
    const phrase = crowd ? CROWD_PHRASE[crowd] ?? `${crowd} right now` : "Live now";
    const confidence = typeof env.confidence === "number" ? env.confidence : 0;
    const duplicatesLiveStrip = viewer.liveStripSubjectIds?.has(place.placeId) ?? false;
    const action: WallAction = {
      type: "see_place",
      label: "See place",
      targetType: "place",
      targetId: place.placeId,
    };
    // A live, confident fact is highly useful; a merely-recent one less so.
    const expectedUtility = freshness === "live" ? 0.85 : 0.6;
    return {
      thread: {
        kind: "live_place",
        label: phrase,
        freshness,
        confidence,
        reason: "Live now",
        // §108: carried from the CANONICAL intel envelope — source class, §10
        // conflict state, freshness and the coarse cohort bucket. Nothing here
        // can promote a prediction into an observation.
        truthClass: deriveWallTruthClass({
          sourceClass: env.sourceClass,
          conflictState: env.conflictState,
          freshness,
          coverage: coverageFromBucket(env.sourceCountBucket),
        }),
        coverage: coverageFromBucket(env.sourceCountBucket),
        // §37: the SAME sourceClass that just downgraded the truth class also
        // produces the viewer-facing disclosure. Spreading the field means a
        // non-promotional claim carries no key at all (absence ≠ "Organic").
        ...(promotionLabelFor(env.sourceClass) !== null
          ? { promotionLabel: promotionLabelFor(env.sourceClass) as string }
          : {}),
        action,
      },
      gate: {
        viewerAuthorized: true, // the read path already applied privacy gates
        contextRelevant: true,
        confidence,
        freshnessAgeMs: ageMs(env.observedAt, now),
        sensitiveDisclosure: false,
        duplicatesLiveStrip,
        visualOverload: false,
        expectedUtility,
      },
    };
  } catch (err) {
    logger.warn({ err }, "contextThread: live_place read failed");
    return null;
  }
}

/**
 * trip_relevance — the viewer is heading to this place's city. Reads only the
 * viewer's OWN trips (owner_id = viewer), so nothing about anyone else leaks.
 */
async function readTripRelevanceCandidate(
  sc: any,
  projection: WallProjection,
  viewer: ContextThreadViewerContext,
): Promise<ContextThreadCandidate | null> {
  const place = projection.place;
  if (!place?.city || !sc) return null;
  const now = viewer.now ?? new Date();
  try {
    const { data, error } = await sc
      .from("trips")
      .select("id, destination_city, destination_country, start_date, status, end_date, timezone")
      .eq("owner_id", viewer.viewerId)
      .in("status", ["planning", "upcoming", "active"])
      .limit(50);
    if (error || !Array.isArray(data)) return null;
    const wantCity = place.city.trim().toLowerCase();
    let best: { id: string; startMs: number | null; city: string } | null = null;
    for (const row of data as any[]) {
      if (tripHasEnded(row, now)) continue;
      const city = String(row.destination_city ?? "").trim().toLowerCase();
      if (!city || city !== wantCity) continue;
      const startMs = row.start_date ? Date.parse(String(row.start_date)) : NaN;
      const start = Number.isNaN(startMs) ? null : startMs;
      // Prefer the SOONEST upcoming trip (smallest non-negative days-until).
      if (!best) {
        best = { id: String(row.id), startMs: start, city: String(row.destination_city ?? place.city) };
      } else if (start != null && (best.startMs == null || start < best.startMs)) {
        best = { id: String(row.id), startMs: start, city: String(row.destination_city ?? place.city) };
      }
    }
    if (!best) return null;

    const cityName = best.city;
    let label: string;
    let expectedUtility: number;
    if (best.startMs != null) {
      const days = Math.round((best.startMs - now.getTime()) / (24 * 60 * 60 * 1000));
      if (days > 0) {
        label = `You're going to ${cityName} in ${days} day${days === 1 ? "" : "s"}`;
        // Sooner trips are more actionable; taper utility with distance in time.
        expectedUtility = days <= 14 ? 0.8 : days <= 45 ? 0.65 : 0.55;
      } else {
        // Trip is active / already started.
        label = `You're in ${cityName} on this trip`;
        expectedUtility = 0.75;
      }
    } else {
      label = `You have a trip to ${cityName}`;
      expectedUtility = 0.6;
    }
    const action: WallAction = {
      type: "add_to_trip",
      label: "Save to Trip",
      targetType: "trip",
      targetId: best.id,
      params: { placeId: place.placeId },
    };
    return {
      thread: {
        kind: "trip_relevance",
        label,
        // A structural fact about the viewer's own plan — always "fresh".
        freshness: "recent",
        confidence: 0.95,
        reason: "From your trips",
        // §108: the viewer's OWN canonical trip row — a directly observed fact
        // about them, from exactly one authoritative source.
        truthClass: "observed",
        coverage: "few",
        action,
      },
      gate: {
        viewerAuthorized: true, // the viewer's own trip
        contextRelevant: true,
        confidence: 0.95,
        freshnessAgeMs: 0,
        sensitiveDisclosure: false,
        duplicatesLiveStrip: threadDuplicatesLiveStrip("trip_relevance", place.placeId, viewer),
        visualOverload: false,
        expectedUtility,
      },
    };
  } catch (err) {
    logger.warn({ err }, "contextThread: trip_relevance read failed");
    return null;
  }
}

/** Days a "were here recently" social-presence window looks back. */
const SOCIAL_PRESENCE_DAYS = 30;
/** Minimum distinct followed people before "people you follow were here" shows
 *  (a small k-anonymity floor so a single person's movement is never surfaced). */
const SOCIAL_PRESENCE_MIN = 2;

/**
 * social_presence — "N people you follow were here recently". Built ONLY from
 * PUBLIC posts those people themselves published at the place (a disclosure-safe
 * fact — they chose to post it publicly). Exact person location is never
 * inferred from a private signal (spec §23), and blocked users never appear
 * because the follow set already excludes them.
 */
async function readSocialPresenceCandidate(
  sc: any,
  projection: WallProjection,
  viewer: ContextThreadViewerContext,
): Promise<ContextThreadCandidate | null> {
  const place = projection.place;
  const followed = viewer.followedCreatorIds;
  if (!place?.placeId || !sc || !followed || followed.size === 0) return null;
  const now = viewer.now ?? new Date();
  try {
    const cutoff = new Date(now.getTime() - SOCIAL_PRESENCE_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await readByIds([...followed].slice(0, 500), (authors) => sc
      .from("posts")
      .select("id, author_id, created_at, location_privacy_mode, post_status, published_at, pulse_geo_tags(location_visibility, hotel_blur_applied)") // census-media MD79: published_at, the released place window; census-media §43: the owner's mode (and the release state it reads), so a post whose place mapPublicPost withholds is not counted AT this place
      .eq("canonical_place_id", place.placeId)
      .eq("visibility", "public")
      .eq("status", "active")
      // "Published" is load-bearing (comment above): a delayed-geotag post is
      // status='active' with post_status='pending_location_exit' precisely so
      // the author's presence at the place stays hidden until they have left.
      // Counting it here would surface that presence through the thread.
      .eq("post_status", "published")
      .in("author_id", authors)
      .gte("created_at", cutoff)
      .limit(200));
    if (error || !Array.isArray(data)) return null;
    const distinct = new Set<string>();
    let newestMs = 0;
    for (const row of await withPlaceWords<any>(sc, data as any[], viewer.viewerId, { settings: data.length ? settingsOfFollowed(sc, followed) : undefined })) {
      const a = String(row.author_id ?? "");
      // Exclude the viewer's own posts from "people you follow".
      if (!a || a === viewer.viewerId || postPlaceWithheld(row)) continue; // census-media §43: a post whose owner withheld its place does not place its author here (the viewer's own posts were never counted)
      distinct.add(a);
      const t = Date.parse(String(row.created_at ?? ""));
      if (!Number.isNaN(t) && t > newestMs) newestMs = t;
    }
    const count = distinct.size;
    if (count < SOCIAL_PRESENCE_MIN) return null;
    const action: WallAction = {
      type: "see_who",
      label: "See who",
      targetType: "place",
      targetId: place.placeId,
    };
    // More corroborating friends ⇒ more useful, saturating quickly.
    const expectedUtility = Math.min(0.85, 0.5 + 0.12 * count);
    return {
      thread: {
        kind: "social_presence",
        label: `${count} ${count === 1 ? "person" : "people"} you follow ${
          count === 1 ? "was" : "were"
        } here recently`,
        freshness: "recent",
        confidence: 0.8,
        reason: "From people you follow",
        // §108: ≥2 independent authors each disclosed this publicly themselves.
        truthClass: "corroborated",
        coverage: count >= 5 ? "many" : count >= 3 ? "several" : "few",
        action,
      },
      gate: {
        viewerAuthorized: true, // the viewer follows them; content was public
        contextRelevant: true,
        confidence: 0.8,
        freshnessAgeMs: newestMs > 0 ? Math.max(0, now.getTime() - newestMs) : Number.POSITIVE_INFINITY,
        sensitiveDisclosure: false,
        duplicatesLiveStrip: threadDuplicatesLiveStrip("social_presence", place.placeId, viewer),
        visualOverload: false,
        expectedUtility,
      },
    };
  } catch (err) {
    logger.warn({ err }, "contextThread: social_presence read failed");
    return null;
  }
}

// Which gems may have a thread (spec §20/§23): only those public in sensitivity
// AND visibility. The thread stands under a post and its action opens the post's
// exact place, so "a Hidden Gem" there says that THIS place is the gem. For an
// approximate or reveal-after-* gem that is more than its own page tells, and the
// gem list of the town supplies the name. The rule is mayDiscloseGemIdentity for
// a stranger, the one the media screens use; it is asked in the query and again
// on the row, where a missing value counts as not public.

const GEM_STATE_PHRASE: Record<string, string> = {
  recently_confirmed: "Hidden Gem · recently confirmed",
  still_hidden: "Hidden Gem · still under the radar",
  quiet_now: "Hidden Gem · quiet right now",
  getting_discovered: "Hidden Gem · getting discovered",
  seasonal: "Hidden Gem · seasonal",
  hard_to_find: "Hidden Gem · hard to find",
};

/**
 * hidden_gem — the object's place is a Hidden Gem. Derives the semantic state +
 * confidence from the canonical hiddenGemState layer, and applies the gem's
 * DISCLOSURE POLICY: the query takes public gems only, and a row that is not
 * public all the same produces a candidate whose gate flag `sensitiveDisclosure`
 * is set, so the §9 gate suppresses it. Gem exposure is never optimized for
 * virality (spec §20): utility is capped and popularity is not a confidence
 * input (enforced inside hiddenGemState).
 */
async function readHiddenGemCandidate(
  sc: any,
  projection: WallProjection,
  viewer: ContextThreadViewerContext,
): Promise<ContextThreadCandidate | null> {
  const place = projection.place;
  if (!place?.placeId || !sc) return null;
  const now = viewer.now ?? new Date();
  try {
    const { data, error } = await sc
      .from("hidden_gems")
      // hidden_gems has NO confirmation_count and NO days_since_last_confirmation
      // column, and never did. Naming them here failed the WHOLE read with
      // PGRST100, so `if (error || !data) return null` fired on every call and
      // this branch has never produced a candidate in production. The columns
      // below are each verified present in the live schema.
      .select(
        "id, name, category, vibe_tags, price_range, submitted_by, moderation_status, sensitivity_level, visibility, verification_level, status, crowd_level, " +
          "save_count, visit_count, updated_at, canonical_place_id, " +
          "latitude, longitude, approx_latitude, approx_longitude, image_url",
      )
      .eq("canonical_place_id", place.placeId)
      .eq("status", "active").eq("visibility", "public").eq("sensitivity_level", "public")
      .limit(1)
      .maybeSingle();
    if (error || !data || (await keepFor(viewer.asked, [data as any], recommendedGem)).length === 0) return null;
    const row = data as any;

    // Confirmations are an AGGREGATE, not a column: deriveGemProjection folds
    // hidden_gem_verifications and hidden_gem_contributions into the confirmation
    // count and the days-since-last-confirmation this state machine wants. The
    // two invented columns above were a denormalised shortcut to data that lives
    // in those two tables, and it never existed.
    //
    // Delegating also stops this being a second, weaker copy of the derivation.
    // The hand-rolled call it replaces passed four signals; the shared producer
    // passes eleven — distinct confirmers, suspicious-visit ratio, positive and
    // negative contributions, coords, media and paid-promotion all reach
    // deriveGemConfidence now, and hasCanonicalPlace is read from the row rather
    // than hardcoded true.
    //
    // Cost: three extra reads for one gem on this path. Worth stating plainly —
    // but the path it replaces performed one read that always failed, so this is
    // three queries where there were previously zero useful ones.
    const projection = await deriveGemProjection(sc, row, now.getTime());
    const state = projection.gemState;
    const confidence = projection.gemConfidence.score;

    // Named to a stranger, whoever is reading: the thread is about the place.
    const sensitiveDisclosure = !mayDiscloseGemIdentity(row, null);

    const label = GEM_STATE_PHRASE[state] ?? "Hidden Gem";
    const action: WallAction = {
      type: "explore",
      label: "Explore",
      targetType: "place",
      targetId: place.placeId,
    };
    return {
      thread: {
        kind: "hidden_gem",
        label,
        freshness: state === "recently_confirmed" ? "recent" : "aging",
        confidence,
        reason: "Hidden Gem",
        // §108: a gem STATE is derived from contributor evidence about the gem,
        // not observed conditions right now.
        truthClass: "inferred",
        coverage: "unknown",
        action,
      },
      gate: {
        viewerAuthorized: !sensitiveDisclosure,
        contextRelevant: true,
        confidence,
        // Freshness of the gem's evidence (last update) — an ancient gem row is
        // aging context, not current.
        freshnessAgeMs: ageMs(row.updated_at ?? null, now),
        sensitiveDisclosure,
        duplicatesLiveStrip: threadDuplicatesLiveStrip("hidden_gem", place.placeId, viewer),
        visualOverload: false,
        // Capped — never optimize gem exposure for virality (spec §20).
        expectedUtility: state === "recently_confirmed" ? 0.6 : 0.5,
      },
    };
  } catch (err) {
    logger.warn({ err }, "contextThread: hidden_gem read failed");
    return null;
  }
}

/**
 * buddy — a Rent-a-Buddy is available in this place's AREA (city granularity
 * only, spec §19: never a precise Buddy coordinate). Paid promotion cannot
 * manufacture this thread — it reads only the honest `available_now` flag.
 *
 * BOTH FLAGS, FAIL-CLOSED. `viewer.rabEnabled` carries the Wall's own
 * `wall_rab_integration_enabled` from the caller; that is NECESSARY BUT NOT
 * SUFFICIENT. The RAB master `rent_buddy_enabled` is re-read HERE rather than
 * trusted from the caller's boolean, because this reader must not advertise a
 * globally disabled product no matter which caller wires it up — the same
 * contract loadContextualOpportunityCandidates already holds. The master read
 * sits after the cheap guards, so it costs nothing on the (current) OFF path
 * and at most one extra flag read where a buddy read was going to happen anyway.
 */
async function readBuddyCandidate(
  sc: any,
  projection: WallProjection,
  viewer: ContextThreadViewerContext,
): Promise<ContextThreadCandidate | null> {
  if (!viewer.rabEnabled) return null;
  const place = projection.place;
  if (!place?.city || !sc) return null;
  if (!(await isRentBuddyMasterEnabled(sc))) return null;
  try {
    const { data, error } = await whereAvailableNow(sc
      .from("rent_buddy_profiles")
      .select("id, user_id, categories")
      .eq("status", "active")
      .eq("admin_status", "active"))
      // while the time that the Buddy chose runs
      .eq("city", place.city)
      .limit(10 * 5); // ten are used, once those who do not want to be recommended are out
    const buddies = error || !Array.isArray(data) ? [] : (await onlySuggestable(sc, "", await keepFor(viewer.asked, data as any[], recommendedBuddy), (one) => ({ type: "buddy", personId: one.user_id }))).slice(0, 10); if (buddies.length === 0) return null;
    let nightlife = false;
    for (const row of buddies) {
      const cats: string[] = Array.isArray(row.categories) ? row.categories : [];
      if (cats.includes("nightlife")) nightlife = true;
    }
    const label = nightlife
      ? "Nightlife Buddy available in this area"
      : "Buddy available in this area";
    const action: WallAction = {
      type: "book_buddy",
      label: "See Buddy",
      targetType: "place",
      targetId: place.placeId,
      // City-level only — NEVER a precise coordinate (spec §19).
      params: { area: place.city },
    };
    return {
      thread: {
        kind: "buddy",
        label,
        freshness: "live", // available_now is a current flag
        confidence: 0.7,
        reason: "Rent a Buddy",
        // §108: a Buddy's own availability flag — firsthand about themselves,
        // one non-independent party, so never corroborated.
        truthClass: "observed",
        coverage: "few",
        action,
      },
      gate: {
        viewerAuthorized: true,
        contextRelevant: true,
        confidence: 0.7,
        freshnessAgeMs: 0,
        sensitiveDisclosure: false,
        duplicatesLiveStrip: threadDuplicatesLiveStrip("buddy", place.placeId, viewer),
        visualOverload: false,
        // The lowest-priority contextual option; only shows when nothing more
        // decision-relevant is present, and never a flood.
        expectedUtility: 0.5,
      },
    };
  } catch (err) {
    logger.warn({ err }, "contextThread: buddy read failed");
    return null;
  }
}

/**
 * map — the object's place can be opened on the canonical Map (spec §22: Wall
 * objects may link into canonical Map and Place surfaces; the Wall must not
 * implement a second place-state system, so this only NAVIGATES). It earns its
 * place only when the SPATIAL frame is relevant to the viewer: the place is in
 * the viewer's current city, so "see it on the map" locates it relative to where
 * they are — otherwise the generic see_place action on the object already
 * suffices. A low-utility bridge that never dominates a live/social/trip fact.
 */
async function readMapCandidate(
  sc: any,
  projection: WallProjection,
  viewer: ContextThreadViewerContext,
): Promise<ContextThreadCandidate | null> {
  const place = projection.place;
  if (!place?.placeId || !place.city) return null;
  const here = (viewer.currentCity ?? "").trim().toLowerCase();
  if (!here || here !== place.city.trim().toLowerCase()) return null; // spatial frame not relevant
  const action: WallAction = {
    type: "open_map",
    label: "See on map",
    targetType: "place",
    targetId: place.placeId,
  };
  return {
    thread: {
      kind: "map",
      label: `${place.name} · see it on the map`,
      // A structural navigation affordance about a canonical place — no live fact.
      freshness: "recent",
      confidence: 0.9,
      reason: "On the map",
      // §108: canonical place identity, asserted by the Places system itself.
      truthClass: "observed",
      coverage: "few",
      action,
    },
    gate: {
      viewerAuthorized: true, // public place identity + the viewer's own city
      contextRelevant: true,
      confidence: 0.9,
      freshnessAgeMs: 0,
      sensitiveDisclosure: false,
      duplicatesLiveStrip: false,
      visualOverload: false,
      // Deliberately modest — it must lose to any live/social/trip/gem fact and
      // only surface when nothing more decision-relevant is present.
      expectedUtility: 0.55,
    },
  };
}

/**
 * memory — the viewer has been to this place before (spec §8 memory kind; §24
 * Memory as a canonical input). Reads the viewer's OWN passport_memories for the
 * place (user_id = viewer), so nothing about anyone else is disclosed — it is the
 * viewer's private record surfaced back to them ("You've been here before"). The
 * Memory system OWNS the fact; this only reads it and offers to reopen it.
 */
async function readMemoryCandidate(
  sc: any,
  projection: WallProjection,
  viewer: ContextThreadViewerContext,
): Promise<ContextThreadCandidate | null> {
  const place = projection.place;
  if (!place?.placeId || !sc) return null;
  try {
    const { data, error } = await sc
      .from("passport_memories")
      .select("id, title, earned_at, created_at")
      .eq("user_id", viewer.viewerId)
      .eq("place_id", place.placeId)
      .eq("status", "active")
      .order("earned_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    const row = data as any;
    const memoryId = row.id ? String(row.id) : null;
    const action: WallAction = memoryId
      ? { type: "open_object", label: "Revisit", targetType: "memory", targetId: memoryId }
      : { type: "see_place", label: "See place", targetType: "place", targetId: place.placeId };
    return {
      thread: {
        kind: "memory",
        label: "You've been here before",
        // The viewer's own record — structurally "fresh" as a fact about them,
        // regardless of how long ago the visit was.
        freshness: "recent",
        confidence: 0.95,
        reason: "From your memories",
        // §108: the viewer's OWN canonical memory row.
        truthClass: "observed",
        coverage: "few",
        action,
      },
      gate: {
        viewerAuthorized: true, // the viewer's OWN memory
        contextRelevant: true,
        confidence: 0.95,
        freshnessAgeMs: 0,
        sensitiveDisclosure: false,
        duplicatesLiveStrip: false,
        visualOverload: false,
        // A personal "you were here" is a warm, useful bridge — above the map
        // affordance but below a live/social fact.
        expectedUtility: 0.65,
      },
    };
  } catch (err) {
    logger.warn({ err }, "contextThread: memory read failed");
    return null;
  }
}

/**
 * compass — an Ask Compass handoff from a place-linked object (spec §21). Behind
 * wall_compass_handoff_enabled (opt-in per object; Compass is never a permanent
 * panel). It never asserts inference as fact — it only offers to ASK. The lowest-
 * priority, lowest-utility bridge: it surfaces only when the flag is on and no
 * live/social/trip/gem/buddy/map/memory fact earned the single slot.
 */
async function readCompassCandidate(
  sc: any,
  projection: WallProjection,
  viewer: ContextThreadViewerContext,
): Promise<ContextThreadCandidate | null> {
  if (!viewer.compassHandoffEnabled) return null;
  const place = projection.place;
  if (!place?.placeId || !place.city) return null; // a real place to ask about
  const action: WallAction = {
    type: "ask_compass",
    label: "Ask Compass",
    targetType: "place",
    targetId: place.placeId,
  };
  return {
    thread: {
      kind: "compass",
      label: `Ask Compass about ${place.name}`,
      freshness: "recent",
      confidence: 0.7,
      reason: "Ask Compass",
      // §108/§21: an offer to ASK is not a claim about the world. It asserts
      // nothing, so it carries no observation — `unknown`, never `observed`.
      truthClass: "unknown",
      coverage: "unknown",
      action,
    },
    gate: {
      viewerAuthorized: true,
      contextRelevant: true,
      confidence: 0.7,
      freshnessAgeMs: 0,
      sensitiveDisclosure: false,
      duplicatesLiveStrip: false,
      visualOverload: false,
      // At the utility floor: the last-resort bridge, never a dominant thread.
      expectedUtility: 0.5,
    },
  };
}

// ── §21 cluster interpretation ───────────────────────────────────────────────

/**
 * The thread kinds that are CLAIMS ABOUT THE WORLD or about the viewer's real
 * situation, as opposed to navigation affordances. Only these count toward a
 * "cluster of social signals" (spec §21). `map` is a link, `memory` is a private
 * record, and `compass` is the interpretation itself — none is a signal.
 */
const CLUSTER_SIGNAL_KINDS: ReadonlySet<ContextThreadKind> = new Set<ContextThreadKind>([
  "live_place",
  "social_presence",
  "trip_relevance",
  "hidden_gem",
  "buddy",
]);

/** How many independent, individually-eligible signals make a "cluster". */
export const CLUSTER_MIN_SIGNALS = 2;

/**
 * Human phrase per signal kind, used to say WHAT the cluster is made of without
 * saying what it MEANS. "3 people you follow were here + it is busy right now"
 * is a list of facts; "this place is popping" would be an assertion, and §21
 * forbids presenting inference as verified fact.
 */
const CLUSTER_SIGNAL_PHRASE: Partial<Record<ContextThreadKind, string>> = {
  live_place: "live activity",
  social_presence: "people you follow",
  trip_relevance: "your trip",
  hidden_gem: "a Hidden Gem",
  buddy: "a Buddy nearby",
};

/**
 * spec §21: *"Interpret a cluster of social signals only when evidence and
 * privacy rules allow."*
 *
 * Compass's per-object affordance is a bare prompt about one place. This turns it
 * into an interpretation over a SET of signals — but only when the set genuinely
 * exists and every member of it independently cleared the §9 evidence and
 * privacy gate. The two conditions the spec names are enforced literally:
 *
 *   EVIDENCE — a member must pass `shouldAttachContextThread` ON ITS OWN. A
 *     candidate that was gathered but would not have earned a thread by itself
 *     (below the confidence floor, past the freshness horizon, not contextually
 *     relevant) contributes nothing. Two or more such members are required, from
 *     DISTINCT kinds, so one system talking twice is not a cluster.
 *   PRIVACY — a member carrying `sensitiveDisclosure`, or one the viewer is not
 *     authorized for, is excluded before it is counted. It cannot be laundered
 *     into the cluster by the presence of other signals, and the cluster label
 *     names only the KIND of each signal, never its content, so the interpretation
 *     discloses strictly less than the individual threads it is built from.
 *
 * The result never asserts the interpretation. It says which signals are present
 * and offers to ASK — the truth class is `inferred`, and the confidence is the
 * WEAKEST member's, so a cluster can never be more confident than its worst
 * evidence. Returns null when there is no cluster, leaving the bare Compass
 * prompt (or nothing) exactly as before.
 */
export function buildCompassClusterCandidate(
  base: ContextThreadCandidate | null,
  others: ContextThreadCandidate[],
  policy: ContextThreadPolicy = DEFAULT_CONTEXT_THREAD_POLICY,
): ContextThreadCandidate | null {
  if (!base || base.thread.kind !== "compass") return null;

  const byKind = new Map<ContextThreadKind, ContextThreadCandidate>();
  for (const c of others) {
    const kind = c.thread.kind;
    if (!CLUSTER_SIGNAL_KINDS.has(kind)) continue;
    // PRIVACY, before anything else: an unauthorized or sensitive signal is not
    // evidence the viewer may be told about, in aggregate or otherwise.
    if (!c.gate.viewerAuthorized || c.gate.sensitiveDisclosure) continue;
    // EVIDENCE: it must have earned a thread in its own right. `visualOverload`
    // and `duplicatesLiveStrip` are PRESENTATION constraints, not evidence ones —
    // a fact that is real but already on screen is still real — so they are
    // neutralised for this test while every evidence condition is kept.
    const passesOnItsOwn = shouldAttachContextThread(
      { ...c.gate, visualOverload: false, duplicatesLiveStrip: false },
      policy,
    );
    if (!passesOnItsOwn) continue;
    if (!byKind.has(kind)) byKind.set(kind, c);
  }
  const members = [...byKind.values()];
  if (members.length < CLUSTER_MIN_SIGNALS) return null;

  const phrases = members
    .map((m) => CLUSTER_SIGNAL_PHRASE[m.thread.kind])
    .filter((x): x is string => !!x);
  if (phrases.length < CLUSTER_MIN_SIGNALS) return null;
  const listed =
    phrases.length === 2
      ? `${phrases[0]} and ${phrases[1]}`
      : `${phrases.slice(0, -1).join(", ")} and ${phrases[phrases.length - 1]}`;

  // The weakest member bounds the cluster: confidence, freshness and coverage.
  const confidence = Math.min(...members.map((m) => m.gate.confidence));
  const freshnessAgeMs = Math.max(...members.map((m) => m.gate.freshnessAgeMs));

  return {
    thread: {
      kind: "compass",
      // A LIST of what is present, then an offer. Never a conclusion.
      label: `${listed} here right now — ask Compass what it means`,
      freshness: base.thread.freshness,
      confidence,
      reason: `${members.length} signals here`,
      // §108: an interpretation over signals is INFERRED, never observed, and
      // the client renders it as such.
      truthClass: "inferred",
      coverage: members.length >= 3 ? "several" : "few",
      action: base.thread.action,
    },
    gate: {
      viewerAuthorized: true, // every member was authorized; see the loop above
      contextRelevant: true,
      confidence,
      freshnessAgeMs,
      sensitiveDisclosure: false, // sensitive members were excluded, not merged
      duplicatesLiveStrip: false, // the cluster is not any one strip signal
      visualOverload: base.gate.visualOverload,
      // Above the bare Compass prompt (0.5) because a real cluster is genuinely
      // more useful — and deliberately BELOW a live fact (0.85) and a strong
      // social-presence fact (0.8), so an interpretation never outranks the
      // concrete observation it was built from.
      expectedUtility: 0.72,
    },
  };
}

// ── Orchestrator ──────────────────────────────────────────────────────────────

/**
 * Gather + select the single most useful Context Thread for one projection, or
 * undefined — WITHOUT the feature-flag check (the caller is responsible for
 * gating). Gathers candidate facts from the canonical systems fail-soft (in
 * parallel), then the pure §9 gate picks at most one. Never throws.
 *
 * Used by attachContextThreads (WallProjectionService), which reads the flag
 * ONCE per request rather than once per item.
 */
export async function gatherContextThread(
  sc: any,
  projection: WallProjection,
  viewer: ContextThreadViewerContext,
  policy: ContextThreadPolicy = DEFAULT_CONTEXT_THREAD_POLICY,
): Promise<ContextThread | undefined> {
  if (!sc) return undefined;
  // Every thread kind is place-anchored (live/trip/social/gem/buddy AND the
  // map/memory/compass bridges all key off the object's place), so an object with
  // no place can carry none — short-circuit before any read.
  if (!projection.place?.placeId) return undefined;

  const settled = await Promise.allSettled([
    readLivePlaceCandidate(sc, projection, viewer),
    readTripRelevanceCandidate(sc, projection, viewer),
    readSocialPresenceCandidate(sc, projection, viewer),
    readHiddenGemCandidate(sc, projection, viewer),
    readBuddyCandidate(sc, projection, viewer),
    readMapCandidate(sc, projection, viewer),
    readMemoryCandidate(sc, projection, viewer),
    readCompassCandidate(sc, projection, viewer),
  ]);
  const candidates: ContextThreadCandidate[] = [];
  for (const r of settled) {
    if (r.status === "fulfilled" && r.value) candidates.push(r.value);
  }
  // spec §21: where a genuine cluster of independently-eligible, privacy-clean
  // social signals exists, the Compass candidate becomes an INTERPRETATION over
  // that set instead of a bare per-object prompt. It replaces the bare prompt
  // rather than joining it, so the object still carries at most one thread.
  const bare = candidates.find((c) => c.thread.kind === "compass") ?? null;
  const cluster = buildCompassClusterCandidate(
    bare,
    candidates.filter((c) => c.thread.kind !== "compass"),
    policy,
  );
  const finalCandidates = cluster
    ? [...candidates.filter((c) => c.thread.kind !== "compass"), cluster]
    : candidates;
  return selectContextThread(finalCandidates, policy, { windowSaturated: viewer.windowSaturated });
}

/**
 * Build the single most useful Context Thread for one projection, or undefined.
 *
 * Behind wall_context_threads_enabled (fail-closed). Thin wrapper over
 * gatherContextThread that adds the per-call flag gate — convenient for callers
 * (and tests) that build a thread for a single object. Never throws.
 */
export async function buildContextThread(
  sc: any,
  projection: WallProjection,
  viewer: ContextThreadViewerContext,
  policy: ContextThreadPolicy = DEFAULT_CONTEXT_THREAD_POLICY,
): Promise<ContextThread | undefined> {
  if (!sc) return undefined;
  try {
    if (!(await isFlagEnabled(sc, "wall_context_threads_enabled"))) return undefined;
  } catch {
    return undefined; // fail-closed
  }
  return gatherContextThread(sc, projection, viewer, policy);
}

// Test seam — the pure decision helpers, exercised directly by the gate tests.
export const _internal = {
  freshnessFromEnvelope,
  crowdLabel,
  ageMs,
  readLivePlaceCandidate,
  readTripRelevanceCandidate,
  readSocialPresenceCandidate,
  readHiddenGemCandidate,
  readBuddyCandidate,
  readMapCandidate,
  readMemoryCandidate,
  readCompassCandidate,
  buildCompassClusterCandidate,
};

// census-media §43 — appended at the tail so no cited line above moves; ESM hoists imports.
import { postPlaceWithheld } from "../../lib/postSchemas.js"; import { readPlaceSettings, withPlaceWords } from "../../lib/postPlaceWordRead.js";
/** One read for a page: every item on it asks about the same people (the follow set is loaded anew for each request). */
const followedSettings = new WeakMap<ReadonlySet<string>, ReturnType<typeof readPlaceSettings>>();
function settingsOfFollowed(sc: any, followed: ReadonlySet<string>): ReturnType<typeof readPlaceSettings> {
  const known = followedSettings.get(followed) ?? readPlaceSettings(sc, [...followed].slice(0, 500));
  followedSettings.set(followed, known);
  return known;
}

import { readByIds } from "../../lib/idParts.js";

import { whereAvailableNow } from "../../lib/buddyAvailableNow.js";
